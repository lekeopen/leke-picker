'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const {
  inspectElectronShellApprovalManifestText,
} = require('../electron/shellFileApproval.cjs')
const {
  extractPackagedElectronDist,
  verifyPackagedElectronPayloadArchitecture,
  verifyPackagedElectronShell,
} = require('../electron/packagedShellApproval.cjs')
const {
  findElectronBuilderPreflightViolations,
  verifyElectronShellPolicy,
} = require('../electron/verifyShellPolicy.cjs')
const { createCanonicalDistManifest } = require('./canonicalDistManifest.cjs')
const {
  createCandidateEvidence,
  serializeCandidateEvidence,
} = require('./createWindowsCandidateEvidence.cjs')

const projectRoot = path.resolve(__dirname, '..')

function createElectronBuilderPlan(packageMetadata, cliArgs, environment = process.env) {
  const violations = findElectronBuilderPreflightViolations(packageMetadata, cliArgs)
  if (violations.length > 0) throwPreflight(violations)

  const [arch, mode] = cliArgs
  if (!['x64', 'ia32'].includes(arch) || !['unpacked', 'installer'].includes(mode)) {
    throwPreflight([`wrapper requires x64|ia32 and unpacked|installer; received ${cliArgs.join(' ')}`])
  }

  const publicArchitecture = arch === 'ia32' ? 'x86' : 'x64'
  const electronBuilderCli = require.resolve('electron-builder/out/cli/cli.js')
  const builderArgs = [electronBuilderCli]
  if (mode === 'unpacked') builderArgs.push('--dir')
  builderArgs.push('--win')
  if (mode === 'installer') builderArgs.push('nsis')
  builderArgs.push(arch === 'x64' ? '--x64' : '--ia32')

  return Object.freeze({
    artifactName: `乐可点名-Win7-${publicArchitecture}-Offline.exe`,
    builderArgs: Object.freeze(builderArgs),
    environment: Object.freeze({
      ...environment,
      LEKE_PICKER_WINDOWS_ARCH: publicArchitecture,
    }),
    packageDirectory: path.join(
      projectRoot,
      packageMetadata.build.directories.output,
      arch === 'x64' ? 'win-unpacked' : 'win-ia32-unpacked',
    ),
    outputDirectory: path.join(projectRoot, packageMetadata.build.directories.output),
    architecture: arch,
  })
}

function runElectronBuildPrepackage(dependencies) {
  assertPreflight(dependencies.packageMetadata, dependencies.cliArgs)
  dependencies.verifySourceApproval()
  dependencies.runBuildPipeline()

  const packageMetadata = dependencies.readPackageMetadata()
  assertPreflight(packageMetadata, dependencies.cliArgs)
  dependencies.verifySourceApproval()
  const distManifest = dependencies.createDistManifest()
  return Object.freeze({ packageMetadata, distManifest })
}

function invalidateInstallerEvidenceForCli(cliArgs, root = projectRoot) {
  const target = installerTargetForCli(cliArgs)
  if (target === null) return null

  const releaseDirectory = path.join(root, 'release')
  const windowsDirectory = path.join(releaseDirectory, 'windows')
  const evidenceDirectory = path.join(windowsDirectory, 'candidate-evidence')
  const evidencePath = path.join(evidenceDirectory, `${target}.json`)
  assertRealDirectoryIfPresent(releaseDirectory, 'Release directory')
  assertRealDirectoryIfPresent(windowsDirectory, 'Windows release directory')
  assertRealDirectoryIfPresent(evidenceDirectory, 'Candidate evidence directory')

  let existing
  try {
    existing = fs.lstatSync(evidencePath)
  } catch (error) {
    if (error && error.code === 'ENOENT') return Object.freeze({ evidencePath, target })
    throw error
  }
  if (!existing.isFile() || existing.isSymbolicLink()) {
    throw new Error(`Existing candidate evidence must be a regular non-link file: ${evidencePath}`)
  }
  fs.unlinkSync(evidencePath)
  return Object.freeze({ evidencePath, target })
}

function installerTargetForCli(cliArgs) {
  if (!Array.isArray(cliArgs) || cliArgs[1] !== 'installer') return null
  if (cliArgs[0] === 'x64') return 'win7-x64'
  if (cliArgs[0] === 'ia32') return 'win7-ia32'
  return null
}

function findExactInstallerArtifact(outputDirectory, artifactName) {
  const expectedPath = path.join(outputDirectory, artifactName)
  const matches = findFilesNamed(outputDirectory, artifactName)
  if (matches.length === 0) {
    throw new Error(`Expected installer is missing: ${expectedPath}`)
  }
  if (matches.length !== 1 || matches[0] !== expectedPath) {
    throw new Error(`Expected installer is not unique: ${artifactName}`)
  }
  assertRegularFile(expectedPath, 'Expected installer')
  return expectedPath
}

function runElectronInstallerCandidate(candidate, dependencies = {}) {
  const implementation = {
    createCandidateEvidence,
    createDistManifest: createCanonicalDistManifest,
    extractPackagedDist: extractPackagedElectronDist,
    verifyPackagedShell: verifyPackagedElectronShell,
    verifyPayloadArchitecture: verifyPackagedElectronPayloadArchitecture,
    writeEvidenceAtomically,
    ...dependencies,
  }
  const artifactPath = findExactInstallerArtifact(candidate.outputDirectory, candidate.artifactName)
  implementation.verifyPackagedShell(candidate.packageDirectory, candidate.approvalManifest)
  implementation.verifyPayloadArchitecture(candidate.packageDirectory, candidate.architecture)

  const extractedDistPath = fs.mkdtempSync(path.join(os.tmpdir(), 'leke-packaged-dist-'))
  try {
    implementation.extractPackagedDist(candidate.packageDirectory, extractedDistPath)
    const packagedDistManifest = implementation.createDistManifest(extractedDistPath)
    if (candidate.sourceDistManifest.sha256 !== packagedDistManifest.sha256) {
      throw new Error('Packaged canonical dist does not match source dist')
    }
    const evidence = implementation.createCandidateEvidence({
      artifactPath,
      extractedDistPath,
      sourceDistPath: candidate.sourceDistPath,
      target: candidate.target,
    })
    implementation.writeEvidenceAtomically(candidate.evidencePath, evidence)
    return Object.freeze({ artifactPath, evidence, packagedDistManifest })
  } finally {
    fs.rmSync(extractedDistPath, { recursive: true, force: true })
  }
}

function writeEvidenceAtomically(outputPath, evidence) {
  const outputDirectory = path.dirname(outputPath)
  assertRealDirectory(outputDirectory, 'Candidate evidence directory', true)
  try {
    const existing = fs.lstatSync(outputPath)
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error(`Candidate evidence output must be a regular file path: ${outputPath}`)
    }
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }

  const temporaryPath = path.join(
    outputDirectory,
    `.${path.basename(outputPath)}.${process.pid}.${Date.now()}.tmp`,
  )
  try {
    fs.writeFileSync(temporaryPath, serializeCandidateEvidence(evidence), {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    })
    fs.renameSync(temporaryPath, outputPath)
  } finally {
    fs.rmSync(temporaryPath, { force: true })
  }
}

function findFilesNamed(directory, filename) {
  const entries = fs.readdirSync(directory, { withFileTypes: true })
  return entries.flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) return findFilesNamed(entryPath, filename)
    return entry.name === filename ? [entryPath] : []
  })
}

function assertRegularFile(filename, label) {
  let stats
  try {
    stats = fs.lstatSync(filename)
  } catch {
    throw new Error(`${label} is missing: ${filename}`)
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error(`${label} must be a regular non-link file: ${filename}`)
  }
}

function assertRealDirectory(directory, label, createIfMissing) {
  try {
    const stats = fs.lstatSync(directory)
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error(`${label} must be a real directory: ${directory}`)
    }
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
    if (!createIfMissing) throw new Error(`${label} is missing: ${directory}`)
    fs.mkdirSync(directory, { recursive: true })
  }
}

function assertRealDirectoryIfPresent(directory, label) {
  try {
    const stats = fs.lstatSync(directory)
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error(`${label} must be a real directory: ${directory}`)
    }
  } catch (error) {
    if (error && error.code === 'ENOENT') return
    throw error
  }
}

function main() {
  const cliArgs = process.argv.slice(2)
  const installerEvidence = invalidateInstallerEvidenceForCli(cliArgs)
  const initialPackageMetadata = readJson(path.join(projectRoot, 'package.json'))
  const result = runElectronBuildPrepackage({
    cliArgs,
    packageMetadata: initialPackageMetadata,
    runBuildPipeline: runDirectProductionBuild,
    readPackageMetadata: () => readJson(path.join(projectRoot, 'package.json')),
    verifySourceApproval: () => verifyElectronShellPolicy(projectRoot, cliArgs),
    createDistManifest: () => createCanonicalDistManifest(path.join(projectRoot, 'dist')),
  })
  process.stdout.write(
    `Pre-package approved canonical dist ${result.distManifest.sha256} (${result.distManifest.files.length} files).\n`,
  )

  const plan = createElectronBuilderPlan(result.packageMetadata, cliArgs)
  runChecked(process.execPath, plan.builderArgs, { env: plan.environment })

  const approvalPath = path.join(projectRoot, 'electron/shell-file-approval.json')
  const approvalInspection = inspectElectronShellApprovalManifestText(
    fs.readFileSync(approvalPath, 'utf8'),
  )
  if (approvalInspection.violations.length > 0) {
    throw new Error(`Electron shell approval manifest failed after packaging:\n${approvalInspection.violations.join('\n')}`)
  }

  if (cliArgs[1] === 'installer') {
    if (installerEvidence === null) throw new Error('Installer evidence target was not established before build')
    const { target, evidencePath } = installerEvidence
    const candidate = runElectronInstallerCandidate({
      approvalManifest: approvalInspection.manifest,
      architecture: plan.architecture,
      artifactName: plan.artifactName,
      evidencePath,
      outputDirectory: plan.outputDirectory,
      packageDirectory: plan.packageDirectory,
      sourceDistManifest: result.distManifest,
      sourceDistPath: path.join(projectRoot, 'dist'),
      target,
    })
    process.stdout.write(`Verified installer ${candidate.artifactPath}; evidence: ${evidencePath}\n`)
  } else {
    const verification = verifyPackagedElectronShell(
      plan.packageDirectory,
      approvalInspection.manifest,
    )
    process.stdout.write(
      `Post-package verified ${plan.packageDirectory}: ${verification.main}, ${verification.runtimePaths.length} approved runtime shell files.\n`,
    )
  }
}

function runDirectProductionBuild() {
  for (const command of createDirectProductionBuildCommands()) {
    runChecked(process.execPath, command.args)
  }
}

function createDirectProductionBuildCommands(root = projectRoot, resolveModule = require.resolve) {
  const viteRoot = path.dirname(resolveModule('vite/package.json'))
  return Object.freeze([
    Object.freeze({
      label: 'desktop version policy',
      args: Object.freeze([path.join(root, 'scripts/verifyDesktopVersions.cjs')]),
    }),
    Object.freeze({
      label: 'TypeScript build',
      args: Object.freeze([resolveModule('typescript/bin/tsc'), '-b']),
    }),
    Object.freeze({
      label: 'Vite production build',
      args: Object.freeze([path.join(viteRoot, 'bin/vite.js'), 'build']),
    }),
    Object.freeze({
      label: 'dist and shell verification',
      args: Object.freeze([path.join(root, 'electron/verifyDist.cjs')]),
    }),
  ])
}

function runChecked(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: projectRoot,
    env: options.env ?? process.env,
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function assertPreflight(packageMetadata, cliArgs) {
  const violations = findElectronBuilderPreflightViolations(packageMetadata, cliArgs)
  if (violations.length > 0) throwPreflight(violations)
}

function throwPreflight(violations) {
  throw new Error(`Electron package preflight failed:\n${violations.join('\n')}`)
}

function readJson(filename) {
  try {
    return JSON.parse(fs.readFileSync(filename, 'utf8'))
  } catch (error) {
    throw new Error(`Cannot read Electron package configuration ${filename}: ${error.message}`)
  }
}

if (require.main === module) main()

module.exports = Object.freeze({
  createDirectProductionBuildCommands,
  createElectronBuilderPlan,
  findExactInstallerArtifact,
  invalidateInstallerEvidenceForCli,
  runElectronInstallerCandidate,
  runElectronBuildPrepackage,
  writeEvidenceAtomically,
})
