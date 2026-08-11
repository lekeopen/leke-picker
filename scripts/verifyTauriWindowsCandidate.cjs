'use strict'

const childProcess = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { createCanonicalDistManifest } = require('./canonicalDistManifest.cjs')
const { serializeCandidateEvidence } = require('./createWindowsCandidateEvidence.cjs')
const {
  createCandidatePackage,
  stageContentAddressedFile,
  verifyCandidatePackage,
  verifyContentAddressedFile,
} = require('./contentAddressedCandidate.cjs')
const {
  findDesktopVersionViolations,
  readProjectVersionMetadata,
} = require('./verifyDesktopVersions.cjs')

const projectRoot = path.resolve(__dirname, '..')
const expectedInstallerDirectory = path.join(
  projectRoot,
  'src-tauri',
  'target',
  'x86_64-pc-windows-msvc',
  'release',
  'bundle',
  'nsis',
)
const candidateEvidenceRoot = path.join(projectRoot, 'release', 'windows', 'candidate-evidence')
const expectedVerificationPath = path.join(candidateEvidenceRoot, 'modern-x64-verification.json')
const expectedEvidencePath = path.join(candidateEvidenceRoot, 'modern-x64.json')
const allowedInstallRoot = path.join(projectRoot, 'release', 'tauri-candidate')
const installerStagingRoot = path.join(allowedInstallRoot, 'staging', 'installer')
const executableAuditRoot = path.join(allowedInstallRoot, 'staging', 'installed-executable')
const packageBuildRoot = path.join(allowedInstallRoot, 'package-build')
const candidatePackageRoot = path.join(projectRoot, 'release', 'windows', 'candidate-packages')
const candidateModeArgument = '--leke-audit-embedded-assets'

function readPortableExecutableArchitecture(executablePath) {
  return readPortableExecutableIdentity(executablePath).architecture
}

function readPortableExecutableIdentity(executablePath) {
  assertRegularFile(executablePath, 'Installed application executable')
  const descriptor = fs.openSync(executablePath, 'r')
  try {
    const dosHeader = Buffer.alloc(64)
    readExact(descriptor, dosHeader, 0)
    if (dosHeader.subarray(0, 2).toString('ascii') !== 'MZ') {
      throw new Error('Installed application executable is not a PE file')
    }
    const peOffset = dosHeader.readUInt32LE(0x3c)
    const stats = fs.fstatSync(descriptor)
    if (peOffset < 64 || peOffset > stats.size - 6) {
      throw new Error('Installed application executable has an invalid PE header offset')
    }
    const peHeader = Buffer.alloc(6)
    readExact(descriptor, peHeader, peOffset)
    if (!peHeader.subarray(0, 4).equals(Buffer.from('PE\0\0', 'binary'))) {
      throw new Error('Installed application executable has an invalid PE signature')
    }
    const machine = peHeader.readUInt16LE(4)
    const architecture = machine === 0x8664
      ? 'x64'
      : machine === 0x014c
        ? 'ia32'
        : machine === 0xaa64
          ? 'arm64'
          : 'unknown'
    return Object.freeze({ architecture, machine: `0x${machine.toString(16).padStart(4, '0')}` })
  } finally {
    fs.closeSync(descriptor)
  }
}

function resolveTauriMainBinaryName(tauriConfig, cargoToml) {
  const configuredName = tauriConfig?.mainBinaryName
  const binaryName = configuredName == null ? readCargoPackageName(cargoToml) : configuredName
  if (typeof binaryName !== 'string' || !binaryName
    || /[\\/:*?"<>|]/.test(binaryName)
    || /[. ]$/.test(binaryName)
    || path.basename(binaryName) !== binaryName) {
    throw new Error('Tauri main binary name must be a safe non-empty filename')
  }
  return binaryName
}

function verifyEmbeddedAssetRecord(record, sourceDistPath, expectedVersion) {
  assertExactObjectKeys(record, ['schemaVersion', 'mode', 'version', 'embeddedAssets'], 'Embedded asset record')
  if (record.schemaVersion !== 1 || record.mode !== 'tauri-asset-resolver') {
    throw new Error('Embedded asset record must use schema 1 and tauri-asset-resolver mode')
  }
  if (record.version !== expectedVersion) {
    throw new Error(`Embedded asset record version must equal ${expectedVersion}; found ${String(record.version)}`)
  }
  const embeddedAssets = normalizeDistManifest(record.embeddedAssets, 'embeddedAssets')
  const sourceDist = createCanonicalDistManifest(sourceDistPath)
  if (embeddedAssets.sha256 !== sourceDist.sha256
    || embeddedAssets.canonicalText !== sourceDist.canonicalText) {
    throw new Error('Embedded canonical dist does not match source dist')
  }
  return Object.freeze({
    schemaVersion: 1,
    mode: 'tauri-asset-resolver',
    version: expectedVersion,
    embeddedAssets,
  })
}

function parseEmbeddedAssetAuditOutput(stdout) {
  if (typeof stdout !== 'string') {
    throw new Error('Installed Tauri embedded asset audit stdout must contain one JSON line')
  }
  const match = stdout.match(/^([^\r\n]+)\r?\n$/)
  if (!match) {
    throw new Error('Installed Tauri embedded asset audit stdout must contain exactly one JSON line')
  }
  let record
  try {
    record = JSON.parse(match[1])
  } catch (error) {
    throw new Error(
      `Installed Tauri embedded asset audit stdout is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  return record
}

function withStableArtifact(artifactPath, staleOutputPaths, operation) {
  return withStableFile(artifactPath, 'Installer', staleOutputPaths, operation)
}

function withStableFile(filePath, label, staleOutputPaths, operation) {
  if (!Array.isArray(staleOutputPaths) || staleOutputPaths.some((candidate) => typeof candidate !== 'string')) {
    throw new Error('Stale candidate output paths must be an array of paths')
  }
  for (const outputPath of staleOutputPaths) invalidatePreviousOutput(outputPath)
  assertRegularFile(filePath, label)
  const descriptor = fs.openSync(filePath, 'r')
  try {
    const before = snapshotFileDescriptor(descriptor)
    const fileIdentity = recordFileIdentity(before.identity)
    const result = operation(before.artifact, fileIdentity)
    const afterHandle = snapshotFileDescriptor(descriptor)
    const afterPath = snapshotRegularFile(filePath, label)
    if (!sameFileSnapshot(before, afterHandle) || !sameFileSnapshot(before, afterPath)) {
      throw new Error(`${label} changed during verification`)
    }
    return Object.freeze({
      artifact: before.artifact,
      fileIdentity,
      result,
    })
  } catch (error) {
    for (const outputPath of staleOutputPaths) invalidatePreviousOutput(outputPath)
    throw error
  } finally {
    fs.closeSync(descriptor)
  }
}

function verifyCandidate(input) {
  for (const stalePath of [expectedVerificationPath, expectedEvidencePath]) {
    invalidatePreviousOutput(stalePath)
  }
  const outputPath = assertExactPath(input.outputPath, expectedVerificationPath, 'Verification output path')
  const sourceDistPath = assertExactSourceDist(input.sourceDistPath)
  const installRoot = assertAllowedNewPath(input.installRoot, allowedInstallRoot, 'NSIS install root')
  const originalInstallerPath = assertExactCandidateInstaller(input.installerPath)
  const metadata = readVerifiedProjectMetadata()
  if (process.platform !== 'win32') {
    throw new Error('Tauri NSIS installed-package verification requires Windows')
  }
  const stagedInstaller = stageContentAddressedFile({
    sourcePath: originalInstallerPath,
    stagingRoot: installerStagingRoot,
    filename: 'installer.exe',
    label: 'Tauri NSIS installer',
  })
  const installerPath = stagedInstaller.path

  const transaction = withStableArtifact(
    installerPath,
    [outputPath, expectedEvidencePath],
    (artifact) => {
      fs.mkdirSync(path.dirname(installRoot), { recursive: true })
      runNsisSilentInstall(installerPath, installRoot)
      const binaryName = resolveTauriMainBinaryName(metadata.tauriConfig, metadata.cargoToml)
      const executablePath = assertPathInside(
        assertRealDirectory(installRoot, 'NSIS install root'),
        path.join(installRoot, `${binaryName}.exe`),
        'Installed application executable',
      )
      const auditedExecutable = stageContentAddressedFile({
        sourcePath: executablePath,
        stagingRoot: executableAuditRoot,
        filename: 'application.exe',
        label: 'Installed application executable',
      })
      return withStableFile(
        auditedExecutable.path,
        'Installed application executable',
        [outputPath, expectedEvidencePath],
        (executableArtifact, executableFileIdentity) => {
          const executableIdentity = readPortableExecutableIdentity(auditedExecutable.path)
          if (executableIdentity.architecture !== 'x64'
            || executableIdentity.machine !== '0x8664') {
            throw new Error(
              `Installed application executable must be x64 machine 0x8664; found ${executableIdentity.machine}`,
            )
          }
          const installedProductVersion = readWindowsProductVersion(auditedExecutable.path)
          assertInstalledProductVersion(installedProductVersion, metadata.packageMetadata.version)
          const auditRecord = runEmbeddedAssetAudit(auditedExecutable.path)
          const embeddedRecord = verifyEmbeddedAssetRecord(
            auditRecord,
            sourceDistPath,
            metadata.packageMetadata.version,
          )
          const verification = {
            schemaVersion: 1,
            method: 'nsis-silent-install+tauri-asset-resolver',
            artifact: {
              path: toProjectRelativePath(installerPath),
              bytes: artifact.bytes,
              sha256: artifact.sha256,
            },
            commit: readExactHeadAndAssertClean(),
            version: metadata.packageMetadata.version,
            machine: executableIdentity.machine,
            architecture: executableIdentity.architecture,
            installedExecutable: {
              path: toProjectRelativePath(auditedExecutable.path),
              bytes: executableArtifact.bytes,
              sha256: executableArtifact.sha256,
              fileIdentity: executableFileIdentity,
            },
            embeddedManifest: embeddedRecord.embeddedAssets,
          }
          writeJsonAtomically(outputPath, verification)
          return verification
        },
      ).result
    },
  )
  return transaction.result
}

function createEvidenceFromVerification(verificationPath, evidencePath) {
  invalidatePreviousOutput(expectedEvidencePath)
  const exactVerificationPath = assertExactPath(
    verificationPath,
    expectedVerificationPath,
    'Verification record path',
  )
  const exactEvidencePath = assertExactPath(evidencePath, expectedEvidencePath, 'Candidate evidence path')
  const verificationTransaction = withStableFile(
    exactVerificationPath,
    'Verification record',
    [exactEvidencePath],
    () => {
      const verification = normalizeVerificationRecord(
        readJsonRegularFile(exactVerificationPath, 'Verification record'),
      )
      const metadata = readVerifiedProjectMetadata()
      const sourceDistPath = assertExactSourceDist(path.join(projectRoot, 'dist'))
      const stagedInstaller = verifyContentAddressedFile(
        { ...verification.artifact, path: path.resolve(projectRoot, verification.artifact.path) },
        installerStagingRoot,
        'installer.exe',
        'Staged installer',
      )
      const auditedExecutable = verifyContentAddressedFile(
        {
          ...verification.installedExecutable,
          path: path.resolve(projectRoot, verification.installedExecutable.path),
        },
        executableAuditRoot,
        'application.exe',
        'Audited installed executable',
      )
      const installerPath = stagedInstaller.path
      const installedExecutablePath = auditedExecutable.path

      const installerTransaction = withStableArtifact(
        installerPath,
        [exactEvidencePath],
        (installerIdentity) => {
          if (!sameArtifact(installerIdentity, verification.artifact)) {
            throw new Error('Installer does not match the verification record')
          }
          const commit = readExactHeadAndAssertClean()
          if (commit !== verification.commit || metadata.packageMetadata.version !== verification.version) {
            throw new Error('Verification record commit or version does not match the current candidate')
          }

          verifyEmbeddedAssetRecord(
            {
              schemaVersion: 1,
              mode: 'tauri-asset-resolver',
              version: verification.version,
              embeddedAssets: verification.embeddedManifest,
            },
            sourceDistPath,
            verification.version,
          )
          return withStableFile(
            installedExecutablePath,
            'Installed application executable',
            [exactEvidencePath],
            (executableArtifact, executableFileIdentity) => {
              assertStableFileRecord(
                verification.installedExecutable,
                executableArtifact,
                executableFileIdentity,
                'Installed application executable',
              )
              const executableIdentity = readPortableExecutableIdentity(installedExecutablePath)
              if (executableIdentity.machine !== verification.machine
                || executableIdentity.architecture !== verification.architecture) {
                throw new Error('Installed executable identity changed after candidate verification')
              }
              assertInstalledProductVersion(
                readWindowsProductVersion(installedExecutablePath),
                verification.version,
              )
              const evidence = createCandidateEvidenceRecord(
                verification,
                createCanonicalDistManifest(sourceDistPath),
              )
              writeTextAtomically(exactEvidencePath, serializeCandidateEvidence(evidence))
              return evidence
            },
          ).result
        },
      )
      return installerTransaction.result
    },
  )
  return verificationTransaction.result
}

function createPackagedCandidate(verificationPath, evidencePath) {
  const exactVerificationPath = assertExactPath(
    verificationPath,
    expectedVerificationPath,
    'Verification record path',
  )
  const exactEvidencePath = assertExactPath(
    evidencePath,
    expectedEvidencePath,
    'Candidate evidence path',
  )
  const verificationText = readTextRegularFile(exactVerificationPath, 'Verification record')
  const rawVerification = JSON.parse(verificationText)
  if (`${JSON.stringify(rawVerification)}\n` !== verificationText) {
    throw new Error('Verification record is not canonical JSON')
  }
  const verification = normalizeVerificationRecord(rawVerification)
  const evidenceText = readTextRegularFile(exactEvidencePath, 'Candidate evidence')
  const evidence = normalizeCandidateEvidenceRecord(JSON.parse(evidenceText), evidenceText)
  assertVerificationEvidenceAgreement(verification, evidence)
  const stagedInstaller = verifyContentAddressedFile(
    { ...verification.artifact, path: path.resolve(projectRoot, verification.artifact.path) },
    installerStagingRoot,
    'installer.exe',
    'Staged installer',
  )
  verifyContentAddressedFile(
    {
      ...verification.installedExecutable,
      path: path.resolve(projectRoot, verification.installedExecutable.path),
    },
    executableAuditRoot,
    'application.exe',
    'Audited installed executable',
  )
  assertCurrentCandidateIdentity(verification)
  return createCandidatePackage({
    installerPath: stagedInstaller.path,
    evidencePath: exactEvidencePath,
    verificationPath: exactVerificationPath,
    buildRoot: packageBuildRoot,
    packageRoot: candidatePackageRoot,
  })
}

function verifyPackagedCandidateForUpload(packagePath) {
  const packageRoot = assertRealDirectory(candidatePackageRoot, 'Candidate package directory')
  const exactPackagePath = assertPathInside(packageRoot, packagePath, 'Candidate package')
  const candidate = verifyCandidatePackage(exactPackagePath)
  const { verification } = verifyPackagedCandidateRecords(candidate)
  assertCurrentCandidateIdentity(verification)
  const stagedInstaller = verifyContentAddressedFile(
    { ...verification.artifact, path: path.resolve(projectRoot, verification.artifact.path) },
    installerStagingRoot,
    'installer.exe',
    'Staged installer',
  )
  verifyContentAddressedFile(
    {
      ...verification.installedExecutable,
      path: path.resolve(projectRoot, verification.installedExecutable.path),
    },
    executableAuditRoot,
    'application.exe',
    'Audited installed executable',
  )
  const packageInstaller = candidate.files.find((file) => file.path === 'installer.exe')
  if (!packageInstaller || !sameArtifact(packageInstaller, stagedInstaller)) {
    throw new Error('Packaged installer does not match the content-addressed staged installer')
  }
  const externalEvidence = hashRegularFile(expectedEvidencePath, 'Candidate evidence')
  const externalVerification = hashRegularFile(expectedVerificationPath, 'Verification record')
  const packagedEvidence = candidate.files.find((file) => file.path === 'evidence.json')
  const packagedVerification = candidate.files.find((file) => file.path === 'verification.json')
  if (!packagedEvidence || !sameArtifact(packagedEvidence, externalEvidence)
    || !packagedVerification || !sameArtifact(packagedVerification, externalVerification)) {
    throw new Error('Packaged records do not match the final external verification records')
  }
  return candidate
}

function verifyPackagedCandidateRecords(candidate) {
  if (!candidate || typeof candidate !== 'object') {
    throw new Error('Verified candidate package is required')
  }
  const verification = normalizeVerificationRecord(candidate.verification)
  const evidence = normalizeCandidateEvidenceRecord(candidate.evidence, candidate.evidenceText)
  if (`${JSON.stringify(candidate.verification)}\n` !== candidate.verificationText) {
    throw new Error('Packaged verification record is not canonical JSON')
  }
  assertVerificationEvidenceAgreement(verification, evidence)
  return Object.freeze({ verification, evidence })
}

function createCandidateEvidenceRecord(verificationRecord, sourceDistManifest) {
  const verification = normalizeVerificationRecord(verificationRecord)
  const sourceDist = normalizeDistManifest(sourceDistManifest, 'candidate sourceDist')
  if (sourceDist.sha256 !== verification.embeddedManifest.sha256
    || sourceDist.canonicalText !== verification.embeddedManifest.canonicalText) {
    throw new Error('Candidate source dist does not match the verified embedded manifest')
  }
  return Object.freeze({
    schemaVersion: 1,
    target: 'modern-x64',
    commit: verification.commit,
    version: verification.version,
    artifact: Object.freeze({
      bytes: verification.artifact.bytes,
      sha256: verification.artifact.sha256,
    }),
    sourceDist,
    packagedDist: verification.embeddedManifest,
  })
}

function normalizeCandidateEvidenceRecord(value, originalText) {
  const canonicalText = serializeCandidateEvidence(value)
  if (canonicalText !== originalText) throw new Error('Candidate evidence is not canonical JSON')
  return JSON.parse(canonicalText)
}

function assertVerificationEvidenceAgreement(verification, evidence) {
  if (evidence.commit !== verification.commit
    || evidence.version !== verification.version
    || !sameArtifact(evidence.artifact, verification.artifact)
    || evidence.packagedDist.sha256 !== verification.embeddedManifest.sha256
    || evidence.packagedDist.canonicalText !== verification.embeddedManifest.canonicalText) {
    throw new Error('Candidate evidence does not match the verification record')
  }
}

function assertCurrentCandidateIdentity(verification) {
  const metadata = readVerifiedProjectMetadata()
  const commit = readExactHeadAndAssertClean()
  if (commit !== verification.commit || metadata.packageMetadata.version !== verification.version) {
    throw new Error('Candidate commit or version changed after verification')
  }
}

function normalizeVerificationRecord(record) {
  assertExactObjectKeys(record, [
    'schemaVersion',
    'method',
    'artifact',
    'commit',
    'version',
    'machine',
    'architecture',
    'installedExecutable',
    'embeddedManifest',
  ], 'Verification record')
  if (record.schemaVersion !== 1 || record.method !== 'nsis-silent-install+tauri-asset-resolver') {
    throw new Error('Verification record method or schema is invalid')
  }
  const artifact = normalizePathArtifact(record.artifact, 'verification artifact')
  const installedExecutable = normalizeStablePathArtifact(
    record.installedExecutable,
    'verification installed executable',
  )
  const expectedInstalledExecutablePath = toProjectRelativePath(path.join(
    executableAuditRoot,
    `sha256-${installedExecutable.sha256}`,
    'application.exe',
  ))
  if (!/^[a-f0-9]{40}$/.test(record.commit)
    || typeof record.version !== 'string' || !record.version
    || record.machine !== '0x8664'
    || record.architecture !== 'x64') {
    throw new Error('Verification record candidate identity is invalid')
  }
  if (installedExecutable.path !== expectedInstalledExecutablePath) {
    throw new Error(
      `Verification installed executable path must be ${expectedInstalledExecutablePath}`,
    )
  }
  return {
    schemaVersion: 1,
    method: record.method,
    artifact,
    commit: record.commit,
    version: record.version,
    machine: '0x8664',
    architecture: 'x64',
    installedExecutable,
    embeddedManifest: normalizeDistManifest(record.embeddedManifest, 'verification embeddedManifest'),
  }
}

function normalizePathArtifact(value, label) {
  assertExactObjectKeys(value, ['path', 'bytes', 'sha256'], label)
  if (typeof value.path !== 'string' || !isCanonicalRelativePath(value.path)
    || !Number.isSafeInteger(value.bytes) || value.bytes < 0
    || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) {
    throw new Error(`${label} is invalid`)
  }
  return { path: value.path, bytes: value.bytes, sha256: value.sha256 }
}

function normalizeStablePathArtifact(value, label) {
  assertExactObjectKeys(value, ['path', 'bytes', 'sha256', 'fileIdentity'], label)
  const artifact = normalizePathArtifact({
    path: value.path,
    bytes: value.bytes,
    sha256: value.sha256,
  }, label)
  return { ...artifact, fileIdentity: normalizeFileIdentity(value.fileIdentity, label) }
}

function normalizeFileIdentity(value, label) {
  const keys = ['device', 'inode', 'mode', 'links', 'modified', 'changed', 'created']
  assertExactObjectKeys(value, keys, `${label} fileIdentity`)
  if (keys.some((key) => typeof value[key] !== 'string' || !/^\d+$/.test(value[key]))) {
    throw new Error(`${label} fileIdentity is invalid`)
  }
  return Object.fromEntries(keys.map((key) => [key, value[key]]))
}

function runNsisSilentInstall(installerPath, installRoot) {
  if (/\s/.test(installRoot)) throw new Error('NSIS verification install root must not contain whitespace')
  const result = childProcess.spawnSync(installerPath, ['/S', `/D=${installRoot}`], {
    cwd: projectRoot,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10 * 60 * 1000,
  })
  assertSuccessfulProcess(result, 'NSIS installer')
}

function runEmbeddedAssetAudit(executablePath) {
  const result = childProcess.spawnSync(executablePath, [candidateModeArgument], {
    cwd: projectRoot,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 2 * 60 * 1000,
  })
  assertSuccessfulProcess(result, 'Installed Tauri embedded asset audit')
  return parseEmbeddedAssetAuditOutput(result.stdout)
}

function assertSuccessfulProcess(result, label) {
  if (result.error) throw new Error(`${label} could not execute: ${result.error.message}`)
  if (result.signal) throw new Error(`${label} was terminated by ${result.signal}`)
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${String(result.status)}: ${String(result.stderr).trim()}`)
  }
}

function readWindowsProductVersion(executablePath) {
  assertRegularFile(executablePath, 'Installed application executable')
  const result = childProcess.spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    '$ErrorActionPreference = "Stop"; [Console]::Out.Write((Get-Item -LiteralPath $env:TAURI_VERIFY_EXECUTABLE).VersionInfo.ProductVersion)',
  ], {
    cwd: projectRoot,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, TAURI_VERIFY_EXECUTABLE: executablePath },
  })
  assertSuccessfulProcess(result, 'Installed product version reader')
  const productVersion = result.stdout.trim()
  if (!productVersion) throw new Error('Installed product version is empty')
  return productVersion
}

function assertInstalledProductVersion(installedVersion, expectedVersion) {
  if (typeof installedVersion !== 'string' || typeof expectedVersion !== 'string'
    || !expectedVersion || ![expectedVersion, `${expectedVersion}.0`].includes(installedVersion.trim())) {
    throw new Error(`Installed product version must equal ${String(expectedVersion)}; found ${String(installedVersion)}`)
  }
}

function readVerifiedProjectMetadata() {
  const metadata = readProjectVersionMetadata(projectRoot)
  const violations = findDesktopVersionViolations(metadata)
  if (violations.length > 0) throw new Error(`Desktop version policy failed:\n${violations.join('\n')}`)
  return metadata
}

function readExactHeadAndAssertClean() {
  const status = runGit(['status', '--porcelain', '--untracked-files=no'])
  if (status !== '') throw new Error('Tracked worktree is dirty; candidate verification requires a clean commit')
  const head = runGit(['rev-parse', '--verify', 'HEAD']).trim()
  if (!/^[a-f0-9]{40}$/.test(head)) throw new Error('Git HEAD must be an exact 40-character SHA-1 commit')
  return head
}

function runGit(argumentsList) {
  try {
    return childProcess.execFileSync('git', argumentsList, {
      cwd: projectRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    throw new Error(`Unable to read Git candidate metadata: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function assertExactCandidateInstaller(installerPath) {
  const normalizedInstaller = path.resolve(installerPath)
  const normalizedDirectory = assertRealDirectory(expectedInstallerDirectory, 'Tauri NSIS bundle directory')
  assertPathInside(normalizedDirectory, normalizedInstaller, 'Tauri NSIS installer')
  assertRegularFile(normalizedInstaller, 'Tauri NSIS installer')
  if (path.extname(normalizedInstaller).toLowerCase() !== '.exe') {
    throw new Error('Tauri NSIS installer must have an .exe extension')
  }
  const installers = fs.readdirSync(normalizedDirectory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && path.extname(entry.name).toLowerCase() === '.exe')
    .map((entry) => path.join(normalizedDirectory, entry.name))
  if (installers.length !== 1 || !sameRealPath(installers[0], normalizedInstaller)) {
    throw new Error(`Tauri NSIS bundle directory must identify exactly one installer; found ${installers.length}`)
  }
  return normalizedInstaller
}

function assertExactSourceDist(sourceDistPath) {
  const expected = assertRealDirectory(path.join(projectRoot, 'dist'), 'Source canonical dist')
  const actual = assertRealDirectory(sourceDistPath, 'Source canonical dist')
  if (!samePath(expected, actual)) throw new Error('Source canonical dist must be the current project dist directory')
  return actual
}

function assertAllowedNewPath(candidate, allowedRoot, label) {
  if (typeof candidate !== 'string' || !candidate) throw new Error(`${label} is required`)
  const normalized = path.resolve(candidate)
  assertLexicalPathInside(allowedRoot, normalized, label)
  if (fs.existsSync(normalized)) throw new Error(`${label} must not already exist`)
  return normalized
}

function assertExactPath(candidate, expected, label) {
  if (typeof candidate !== 'string' || !candidate || !samePath(candidate, expected)) {
    throw new Error(`${label} must be ${expected}`)
  }
  return path.resolve(expected)
}

function hashRegularFile(filePath, label) {
  return snapshotRegularFile(filePath, label).artifact
}

function snapshotRegularFile(filePath, label) {
  assertRegularFile(filePath, label)
  const descriptor = fs.openSync(filePath, 'r')
  try {
    return snapshotFileDescriptor(descriptor)
  } finally {
    fs.closeSync(descriptor)
  }
}

function snapshotFileDescriptor(descriptor) {
  const stats = fs.fstatSync(descriptor, { bigint: true })
  if (!stats.isFile()) throw new Error('Installer file handle must identify a regular file')
  const expectedBytes = Number(stats.size)
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0) {
    throw new Error('Installer byte size is not a safe integer')
  }
  const hasher = crypto.createHash('sha256')
  const buffer = Buffer.alloc(64 * 1024)
  let bytes = 0
  while (bytes < expectedBytes) {
    const bytesRead = fs.readSync(descriptor, buffer, 0, Math.min(buffer.length, expectedBytes - bytes), bytes)
    if (bytesRead <= 0) throw new Error('Installer file handle ended before its recorded size')
    hasher.update(buffer.subarray(0, bytesRead))
    bytes += bytesRead
  }
  return Object.freeze({
    artifact: Object.freeze({ bytes, sha256: hasher.digest('hex') }),
    identity: Object.freeze({
      device: stats.dev,
      inode: stats.ino,
      mode: stats.mode,
      links: stats.nlink,
      modified: stats.mtimeNs,
      changed: stats.ctimeNs,
      created: stats.birthtimeNs,
    }),
  })
}

function sameArtifact(left, right) {
  return left.bytes === right.bytes && left.sha256 === right.sha256
}

function sameFileSnapshot(left, right) {
  return sameArtifact(left.artifact, right.artifact)
    && Object.keys(left.identity).every((key) => left.identity[key] === right.identity[key])
}

function recordFileIdentity(identity) {
  return Object.freeze(Object.fromEntries(
    Object.entries(identity).map(([key, value]) => [key, value.toString(10)]),
  ))
}

function assertStableFileRecord(record, currentArtifact, currentFileIdentity, label) {
  if (!sameArtifact(record, currentArtifact)
    || !sameRecordedFileIdentity(record.fileIdentity, currentFileIdentity)) {
    throw new Error(`${label} changed after candidate verification`)
  }
}

function sameRecordedFileIdentity(left, right) {
  return left && right
    && Object.keys(left).length === Object.keys(right).length
    && Object.keys(left).every((key) => left[key] === right[key])
}

function readJsonRegularFile(filePath, label) {
  return JSON.parse(readTextRegularFile(filePath, label))
}

function readTextRegularFile(filePath, label) {
  assertRegularFile(filePath, label)
  return fs.readFileSync(filePath, 'utf8')
}

function writeJsonAtomically(outputPath, value) {
  writeTextAtomically(outputPath, `${JSON.stringify(value)}\n`)
}

function writeTextAtomically(outputPath, text) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
  const temporaryPath = `${outputPath}.tmp-${process.pid}`
  try {
    fs.writeFileSync(temporaryPath, text, { encoding: 'utf8', flag: 'wx' })
    fs.renameSync(temporaryPath, outputPath)
  } catch (error) {
    try { fs.unlinkSync(temporaryPath) } catch (cleanupError) {
      if (!cleanupError || cleanupError.code !== 'ENOENT') throw cleanupError
    }
    throw error
  }
}

function invalidatePreviousOutput(outputPath) {
  try {
    const stats = fs.lstatSync(outputPath)
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error('Previous candidate output must be a regular file, not a link')
    }
    fs.unlinkSync(outputPath)
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
}

function normalizeDistManifest(manifest, property) {
  assertExactObjectKeys(manifest, ['canonicalText', 'files', 'sha256', 'totalBytes'], property)
  if (typeof manifest.canonicalText !== 'string' || !Array.isArray(manifest.files)
    || typeof manifest.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.sha256)
    || !Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes < 0) {
    throw new Error(`${property} must be a canonical dist manifest`)
  }
  const files = manifest.files.map((file) => normalizeDistFile(file, property))
  for (let index = 1; index < files.length; index += 1) {
    if (files[index - 1].path >= files[index].path) throw new Error(`${property} paths are not canonical`)
  }
  const canonicalText = `${JSON.stringify({ format: 'leke-picker-dist-manifest-v1', files })}\n`
  const sha256 = crypto.createHash('sha256').update(canonicalText).digest('hex')
  const totalBytes = files.reduce((total, file) => total + file.bytes, 0)
  if (!Number.isSafeInteger(totalBytes)
    || manifest.canonicalText !== canonicalText
    || manifest.sha256 !== sha256
    || manifest.totalBytes !== totalBytes) {
    throw new Error(`${property} must contain canonical manifest output`)
  }
  return { canonicalText, files, sha256, totalBytes }
}

function normalizeDistFile(file, property) {
  assertExactObjectKeys(file, ['path', 'bytes', 'sha256'], `${property} file`)
  if (typeof file.path !== 'string' || !isCanonicalRelativePath(file.path)
    || !Number.isSafeInteger(file.bytes) || file.bytes < 0
    || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) {
    throw new Error(`${property} contains a non-canonical file`)
  }
  return { path: file.path, bytes: file.bytes, sha256: file.sha256 }
}

function isCanonicalRelativePath(candidate) {
  return !candidate.startsWith('/') && !candidate.includes('\\')
    && candidate.split('/').every((segment) => segment && segment !== '.' && segment !== '..')
}

function assertExactObjectKeys(value, expectedKeys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`${label} must be a plain object`)
  }
  const actualKeys = Object.keys(value).sort()
  const sortedExpected = [...expectedKeys].sort()
  if (actualKeys.length !== sortedExpected.length
    || actualKeys.some((key, index) => key !== sortedExpected[index])) {
    throw new Error(`${label} must contain exactly: ${expectedKeys.join(', ')}`)
  }
}

function readCargoPackageName(cargoToml) {
  if (typeof cargoToml !== 'string') return undefined
  const packageStart = cargoToml.search(/^\[package\]\s*$/m)
  if (packageStart < 0) return undefined
  const afterHeader = cargoToml.slice(packageStart).replace(/^\[package\]\s*$/m, '')
  const nextSection = afterHeader.search(/^\[/m)
  const packageSection = nextSection < 0 ? afterHeader : afterHeader.slice(0, nextSection)
  return packageSection.match(/^name\s*=\s*"([^"]+)"\s*$/m)?.[1]
}

function assertRegularFile(candidate, label) {
  let stats
  try { stats = fs.lstatSync(candidate) } catch (error) {
    if (error && error.code === 'ENOENT') throw new Error(`${label} is missing: ${candidate}`)
    throw error
  }
  if (stats.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link`)
  if (!stats.isFile()) throw new Error(`${label} must be a regular file`)
  return path.resolve(candidate)
}

function assertRealDirectory(candidate, label) {
  let stats
  try { stats = fs.lstatSync(candidate) } catch (error) {
    if (error && error.code === 'ENOENT') throw new Error(`${label} is missing: ${candidate}`)
    throw error
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(`${label} must be a real directory, not a link`)
  }
  return path.resolve(fs.realpathSync(candidate))
}

function assertPathInside(root, candidate, label) {
  const regularCandidate = assertRegularFile(candidate, label)
  const realCandidate = path.resolve(fs.realpathSync(regularCandidate))
  assertLexicalPathInside(root, realCandidate, label)
  return realCandidate
}

function assertLexicalPathInside(root, candidate, label) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${label} must be inside ${path.resolve(root)}`)
  }
}

function sameRealPath(left, right) {
  return samePath(fs.realpathSync(left), fs.realpathSync(right))
}

function samePath(left, right) {
  const normalize = (candidate) => {
    const normalized = path.resolve(candidate)
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized
  }
  return normalize(left) === normalize(right)
}

function toProjectRelativePath(candidate) {
  const relative = path.relative(projectRoot, candidate).split(path.sep).join('/')
  if (!isCanonicalRelativePath(relative)) throw new Error('Candidate artifact path escaped the project root')
  return relative
}

function readExact(descriptor, buffer, position) {
  const bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, position)
  if (bytesRead !== buffer.length) throw new Error('Installed application executable has a truncated PE header')
}

if (require.main === module) {
  try {
    const mode = process.argv[2]
    if (mode === 'verify' && process.argv.length === 7) {
      const [, , , installerPath, sourceDistPath, installRoot, outputPath] = process.argv
      const result = verifyCandidate({ installerPath, sourceDistPath, installRoot, outputPath })
      process.stdout.write(`Verified ${result.installedExecutable.path} ${result.version} ${result.machine} from the installed Tauri asset resolver.\n`)
    } else if (mode === 'evidence' && process.argv.length === 5) {
      const [, , , verificationPath, evidencePath] = process.argv
      createEvidenceFromVerification(verificationPath, evidencePath)
      process.stdout.write('Created modern-x64 candidate evidence from the stable verification record.\n')
    } else if (mode === 'package' && process.argv.length === 5) {
      const [, , , verificationPath, evidencePath] = process.argv
      const candidate = createPackagedCandidate(verificationPath, evidencePath)
      process.stdout.write(`${candidate.path}\n`)
    } else if (mode === 'upload-check' && process.argv.length === 4) {
      const [, , , packagePath] = process.argv
      const candidate = verifyPackagedCandidateForUpload(packagePath)
      process.stdout.write(`${candidate.path}\n`)
    } else {
      process.stderr.write('Usage:\n  node scripts/verifyTauriWindowsCandidate.cjs verify <installer> <source-dist> <install-root> <verification-json>\n  node scripts/verifyTauriWindowsCandidate.cjs evidence <verification-json> <evidence-json>\n  node scripts/verifyTauriWindowsCandidate.cjs package <verification-json> <evidence-json>\n  node scripts/verifyTauriWindowsCandidate.cjs upload-check <candidate-package>\n')
      process.exitCode = 2
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}

module.exports = Object.freeze({
  assertStableFileRecord,
  createCandidateEvidenceRecord,
  normalizeVerificationRecord,
  parseEmbeddedAssetAuditOutput,
  readPortableExecutableArchitecture,
  resolveTauriMainBinaryName,
  verifyEmbeddedAssetRecord,
  verifyPackagedCandidateRecords,
  withStableArtifact,
})
