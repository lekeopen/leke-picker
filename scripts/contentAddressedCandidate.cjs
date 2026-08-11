'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const tar = require('tar')

const bundleFormat = 'leke-picker-modern-x64-candidate-bundle-v1'
const packagePrefix = 'leke-picker-modern-x64-'
const packageSuffix = '.tgz'
const packagedFiles = Object.freeze([
  'bundle-manifest.json',
  'evidence.json',
  'installer.exe',
  'verification.json',
])

function stageContentAddressedFile(input) {
  assertStageInput(input)
  const sourcePath = assertRegularFile(input.sourcePath, input.label)
  const stagingRoot = ensureRealDirectory(input.stagingRoot, `${input.label} staging root`)
  const sourceDescriptor = fs.openSync(sourcePath, 'r')
  let stagedDirectory
  let stagedDirectoryCreated = false
  try {
    const before = snapshotFileDescriptor(sourceDescriptor, input.label)
    stagedDirectory = path.join(stagingRoot, `sha256-${before.artifact.sha256}`)
    createNewRealDirectory(stagedDirectory, `${input.label} content-addressed directory`)
    stagedDirectoryCreated = true
    const stagedPath = path.join(stagedDirectory, input.filename)
    copyDescriptorToNewFile(sourceDescriptor, before.artifact.bytes, stagedPath, input.label)
    const afterHandle = snapshotFileDescriptor(sourceDescriptor, input.label)
    const afterPath = snapshotRegularFile(sourcePath, input.label)
    if (!sameSnapshot(before, afterHandle) || !sameSnapshot(before, afterPath)) {
      throw new Error(`${input.label} changed while it was staged`)
    }
    const staged = snapshotRegularFile(stagedPath, `Staged ${input.label}`)
    if (!sameArtifact(before.artifact, staged.artifact)) {
      throw new Error(`Staged ${input.label} does not match its source bytes`)
    }
    fs.chmodSync(stagedPath, 0o444)
    fs.chmodSync(stagedDirectory, 0o555)
    return Object.freeze({
      path: stagedPath,
      bytes: staged.artifact.bytes,
      sha256: staged.artifact.sha256,
    })
  } catch (error) {
    if (stagedDirectoryCreated) removeNewDirectory(stagedDirectory)
    throw error
  } finally {
    fs.closeSync(sourceDescriptor)
  }
}

function createCandidatePackage(input) {
  assertPackageInput(input)
  const sources = [
    ['evidence.json', input.evidencePath, 'Candidate evidence'],
    ['installer.exe', input.installerPath, 'Staged installer'],
    ['verification.json', input.verificationPath, 'Candidate verification record'],
  ]
  const files = sources.map(([archivePath, sourcePath, label]) => ({
    path: archivePath,
    ...snapshotRegularFile(assertRegularFile(sourcePath, label), label).artifact,
  }))
  const canonicalText = createBundleCanonicalText(files)
  const bundleHash = sha256Hex(Buffer.from(canonicalText, 'utf8'))
  const manifest = Object.freeze({
    schemaVersion: 1,
    format: bundleFormat,
    bundleHash,
    canonicalText,
    files,
  })
  const buildRoot = ensureRealDirectory(input.buildRoot, 'Candidate package build root')
  const packageRoot = ensureRealDirectory(input.packageRoot, 'Candidate package output root')
  const buildDirectory = path.join(buildRoot, `sha256-${bundleHash}`)
  createNewRealDirectory(buildDirectory, 'Candidate package build directory')
  let packageCreated = false
  try {
    for (const [archivePath, sourcePath, label] of sources) {
      copyRegularFileToNewPath(sourcePath, path.join(buildDirectory, archivePath), label)
    }
    writeNewFile(
      path.join(buildDirectory, 'bundle-manifest.json'),
      `${JSON.stringify(manifest)}\n`,
      'Candidate bundle manifest',
    )
    const temporaryArchive = path.join(buildDirectory, 'candidate-package.tgz')
    tar.c({
      cwd: buildDirectory,
      file: temporaryArchive,
      gzip: true,
      noMtime: true,
      portable: true,
      sync: true,
    }, packagedFiles)
    const packagePath = path.join(
      packageRoot,
      `${packagePrefix}${bundleHash}${packageSuffix}`,
    )
    if (fs.existsSync(packagePath)) {
      throw new Error(`Candidate package already exists: ${packagePath}`)
    }
    copyRegularFileToNewPath(temporaryArchive, packagePath, 'Candidate package')
    packageCreated = true
    fs.chmodSync(packagePath, 0o444)
    const archive = snapshotRegularFile(packagePath, 'Candidate package').artifact
    return Object.freeze({
      path: packagePath,
      bundleHash,
      archive,
      files,
    })
  } catch (error) {
    const packagePath = path.join(
      packageRoot,
      `${packagePrefix}${bundleHash}${packageSuffix}`,
    )
    if (packageCreated) removeNewFile(packagePath)
    removeNewDirectory(buildDirectory)
    throw error
  }
}

function verifyCandidatePackage(packagePath) {
  const normalizedPackagePath = assertRegularFile(packagePath, 'Candidate package')
  const packageBefore = snapshotRegularFile(normalizedPackagePath, 'Candidate package')
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'leke-candidate-upload-check-'))
  try {
    const snapshotPath = path.join(temporaryRoot, 'candidate-package.tgz')
    copyRegularFileToNewPath(normalizedPackagePath, snapshotPath, 'Candidate package')
    const entryNames = []
    tar.t({
      file: snapshotPath,
      onentry(entry) {
        if (entry.type !== 'File') {
          throw new Error(`Candidate package contains a non-file entry: ${entry.path}`)
        }
        entryNames.push(entry.path)
      },
      strict: true,
      sync: true,
    })
    entryNames.sort()
    if (entryNames.length !== packagedFiles.length
      || entryNames.some((entry, index) => entry !== packagedFiles[index])) {
      throw new Error('Candidate package entries are not the exact approved file set')
    }
    const extractionRoot = path.join(temporaryRoot, 'extracted')
    fs.mkdirSync(extractionRoot)
    tar.x({
      cwd: extractionRoot,
      file: snapshotPath,
      preservePaths: false,
      strict: true,
      sync: true,
    })
    const manifest = normalizeBundleManifest(
      JSON.parse(readRegularFile(path.join(extractionRoot, 'bundle-manifest.json'), 'Bundle manifest')),
    )
    const files = manifest.files.map((file) => {
      const actual = snapshotRegularFile(
        path.join(extractionRoot, file.path),
        `Packaged ${file.path}`,
      ).artifact
      if (!sameArtifact(file, actual)) {
        throw new Error(`Candidate package file does not match its manifest: ${file.path}`)
      }
      return file
    })
    const evidenceText = readRegularFile(
      path.join(extractionRoot, 'evidence.json'),
      'Packaged evidence',
    )
    const verificationText = readRegularFile(
      path.join(extractionRoot, 'verification.json'),
      'Packaged verification',
    )
    const evidence = JSON.parse(evidenceText)
    const verification = JSON.parse(verificationText)
    const filenameHash = readPackageFilenameHash(normalizedPackagePath)
    if (filenameHash !== manifest.bundleHash) {
      throw new Error('Candidate package filename does not match its content bundle hash')
    }
    const packageAfter = snapshotRegularFile(normalizedPackagePath, 'Candidate package')
    if (!sameSnapshot(packageBefore, packageAfter)) {
      throw new Error('Candidate package changed during upload verification')
    }
    return Object.freeze({
      path: normalizedPackagePath,
      bundleHash: manifest.bundleHash,
      archive: packageBefore.artifact,
      files,
      evidence,
      evidenceText,
      verification,
      verificationText,
    })
  } catch (error) {
    throw new Error(
      `Candidate package verification failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true })
  }
}

function verifyContentAddressedFile(record, stagingRoot, filename, label) {
  if (!record || typeof record !== 'object'
    || typeof record.path !== 'string'
    || !Number.isSafeInteger(record.bytes) || record.bytes < 0
    || typeof record.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.sha256)) {
    throw new Error(`${label} content-addressed record is invalid`)
  }
  if (path.basename(filename) !== filename || /[\\/]/.test(filename)) {
    throw new Error(`${label} content-addressed filename is invalid`)
  }
  const realRoot = assertExistingRealDirectory(stagingRoot, `${label} content-addressed root`)
  const expectedDirectory = path.join(realRoot, `sha256-${record.sha256}`)
  const realDirectory = assertExistingRealDirectory(
    expectedDirectory,
    `${label} content-addressed directory`,
  )
  if (!samePath(realDirectory, expectedDirectory)) {
    throw new Error(`${label} content-addressed directory resolves outside its SHA path`)
  }
  const expectedPath = path.join(realDirectory, filename)
  if (!samePath(record.path, expectedPath)) {
    throw new Error(`${label} path does not match its content-addressed SHA directory`)
  }
  const actual = snapshotRegularFile(expectedPath, label).artifact
  if (!sameArtifact(record, actual)) {
    throw new Error(`${label} bytes do not match its content-addressed record`)
  }
  return Object.freeze({ path: expectedPath, bytes: actual.bytes, sha256: actual.sha256 })
}

function normalizeBundleManifest(value) {
  assertExactObjectKeys(
    value,
    ['schemaVersion', 'format', 'bundleHash', 'canonicalText', 'files'],
    'Bundle manifest',
  )
  if (value.schemaVersion !== 1 || value.format !== bundleFormat
    || !Array.isArray(value.files) || !/^[a-f0-9]{64}$/.test(value.bundleHash)) {
    throw new Error('Bundle manifest identity is invalid')
  }
  const files = value.files.map((file) => normalizeBundleFile(file))
  if (files.length !== 3
    || files.some((file, index) => file.path !== packagedFiles[index + 1])) {
    throw new Error('Bundle manifest file set is invalid')
  }
  const canonicalText = createBundleCanonicalText(files)
  const bundleHash = sha256Hex(Buffer.from(canonicalText, 'utf8'))
  if (value.canonicalText !== canonicalText || value.bundleHash !== bundleHash) {
    throw new Error('Bundle manifest canonical content is invalid')
  }
  return Object.freeze({
    schemaVersion: 1,
    format: bundleFormat,
    bundleHash,
    canonicalText,
    files,
  })
}

function normalizeBundleFile(value) {
  assertExactObjectKeys(value, ['path', 'bytes', 'sha256'], 'Bundle manifest file')
  if (!packagedFiles.slice(1).includes(value.path)
    || !Number.isSafeInteger(value.bytes) || value.bytes < 0
    || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) {
    throw new Error('Bundle manifest contains an invalid file')
  }
  return Object.freeze({ path: value.path, bytes: value.bytes, sha256: value.sha256 })
}

function createBundleCanonicalText(files) {
  return `${JSON.stringify({ format: bundleFormat, files })}\n`
}

function readPackageFilenameHash(packagePath) {
  const filename = path.basename(packagePath)
  const match = filename.match(/^leke-picker-modern-x64-([a-f0-9]{64})\.tgz$/)
  if (!match) throw new Error('Candidate package filename is not canonical')
  return match[1]
}

function copyRegularFileToNewPath(sourcePath, destinationPath, label) {
  const normalizedSource = assertRegularFile(sourcePath, label)
  const descriptor = fs.openSync(normalizedSource, 'r')
  try {
    const before = snapshotFileDescriptor(descriptor, label)
    copyDescriptorToNewFile(descriptor, before.artifact.bytes, destinationPath, label)
    const after = snapshotFileDescriptor(descriptor, label)
    const afterPath = snapshotRegularFile(normalizedSource, label)
    if (!sameSnapshot(before, after) || !sameSnapshot(before, afterPath)) {
      throw new Error(`${label} changed while it was copied`)
    }
    const copied = snapshotRegularFile(destinationPath, label)
    if (!sameArtifact(before.artifact, copied.artifact)) {
      throw new Error(`${label} copy does not match its source bytes`)
    }
  } finally {
    fs.closeSync(descriptor)
  }
}

function copyDescriptorToNewFile(sourceDescriptor, bytes, destinationPath, label) {
  const destinationDescriptor = fs.openSync(destinationPath, 'wx', 0o600)
  try {
    const buffer = Buffer.alloc(64 * 1024)
    let position = 0
    while (position < bytes) {
      const bytesRead = fs.readSync(
        sourceDescriptor,
        buffer,
        0,
        Math.min(buffer.length, bytes - position),
        position,
      )
      if (bytesRead <= 0) throw new Error(`${label} ended while it was copied`)
      let written = 0
      while (written < bytesRead) {
        written += fs.writeSync(
          destinationDescriptor,
          buffer,
          written,
          bytesRead - written,
          position + written,
        )
      }
      position += bytesRead
    }
    fs.fsyncSync(destinationDescriptor)
  } finally {
    fs.closeSync(destinationDescriptor)
  }
}

function snapshotRegularFile(filePath, label) {
  const normalized = assertRegularFile(filePath, label)
  const descriptor = fs.openSync(normalized, 'r')
  try {
    return snapshotFileDescriptor(descriptor, label)
  } finally {
    fs.closeSync(descriptor)
  }
}

function snapshotFileDescriptor(descriptor, label) {
  const stats = fs.fstatSync(descriptor, { bigint: true })
  if (!stats.isFile()) throw new Error(`${label} handle is not a regular file`)
  const bytes = Number(stats.size)
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error(`${label} size is invalid`)
  const hasher = crypto.createHash('sha256')
  const buffer = Buffer.alloc(64 * 1024)
  let position = 0
  while (position < bytes) {
    const bytesRead = fs.readSync(
      descriptor,
      buffer,
      0,
      Math.min(buffer.length, bytes - position),
      position,
    )
    if (bytesRead <= 0) throw new Error(`${label} ended while it was hashed`)
    hasher.update(buffer.subarray(0, bytesRead))
    position += bytesRead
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

function sameSnapshot(left, right) {
  return sameArtifact(left.artifact, right.artifact)
    && Object.keys(left.identity).every((key) => left.identity[key] === right.identity[key])
}

function sameArtifact(left, right) {
  return left.bytes === right.bytes && left.sha256 === right.sha256
}

function ensureRealDirectory(directory, label) {
  const normalized = path.resolve(directory)
  try {
    fs.mkdirSync(normalized, { recursive: true })
    return assertExistingRealDirectory(normalized, label)
  } catch (error) {
    throw new Error(
      `${label} must be a real directory: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function assertExistingRealDirectory(directory, label) {
  const normalized = path.resolve(directory)
  let stats
  try {
    stats = fs.lstatSync(normalized)
  } catch (error) {
    if (error && error.code === 'ENOENT') throw new Error(`${label} is missing: ${normalized}`)
    throw error
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error(`${label} must be a real directory, not a link or reparse point`)
  }
  return path.resolve(fs.realpathSync(normalized))
}

function createNewRealDirectory(directory, label) {
  try {
    fs.mkdirSync(directory, { recursive: false, mode: 0o700 })
  } catch (error) {
    if (error && error.code === 'EEXIST') throw new Error(`${label} already exists: ${directory}`)
    throw error
  }
  const stats = fs.lstatSync(directory)
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error(`${label} must be a new real directory`)
  }
}

function writeNewFile(filePath, text, label) {
  const descriptor = fs.openSync(filePath, 'wx', 0o600)
  try {
    fs.writeFileSync(descriptor, text, 'utf8')
    fs.fsyncSync(descriptor)
  } catch (error) {
    throw new Error(`${label} could not be written: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    fs.closeSync(descriptor)
  }
}

function readRegularFile(filePath, label) {
  assertRegularFile(filePath, label)
  return fs.readFileSync(filePath, 'utf8')
}

function assertRegularFile(filePath, label) {
  const normalized = path.resolve(filePath)
  let stats
  try {
    stats = fs.lstatSync(normalized)
  } catch (error) {
    if (error && error.code === 'ENOENT') throw new Error(`${label} is missing: ${normalized}`)
    throw new Error(
      `${label} could not be inspected: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error(`${label} must be a regular file, not a link or reparse point`)
  }
  return normalized
}

function assertStageInput(input) {
  if (!input || typeof input !== 'object') throw new Error('Content-addressed stage input is required')
  for (const property of ['sourcePath', 'stagingRoot', 'filename', 'label']) {
    if (typeof input[property] !== 'string' || !input[property]) {
      throw new Error(`Content-addressed stage input requires ${property}`)
    }
  }
  if (path.basename(input.filename) !== input.filename || /[\\/]/.test(input.filename)) {
    throw new Error('Content-addressed stage filename must be a canonical filename')
  }
}

function assertPackageInput(input) {
  if (!input || typeof input !== 'object') throw new Error('Candidate package input is required')
  for (const property of [
    'installerPath',
    'evidencePath',
    'verificationPath',
    'buildRoot',
    'packageRoot',
  ]) {
    if (typeof input[property] !== 'string' || !input[property]) {
      throw new Error(`Candidate package input requires ${property}`)
    }
  }
}

function assertExactObjectKeys(value, expectedKeys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`${label} must be a plain object`)
  }
  const actual = Object.keys(value).sort()
  const expected = [...expectedKeys].sort()
  if (actual.length !== expected.length
    || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`${label} fields are invalid`)
  }
}

function removeNewFile(filePath) {
  try {
    fs.chmodSync(filePath, 0o600)
    fs.unlinkSync(filePath)
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
}

function removeNewDirectory(directory) {
  try {
    fs.chmodSync(directory, 0o700)
    fs.rmSync(directory, { recursive: true, force: true })
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
}

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function samePath(left, right) {
  const normalize = (candidate) => {
    const normalized = path.resolve(candidate)
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized
  }
  return normalize(left) === normalize(right)
}

module.exports = Object.freeze({
  createCandidatePackage,
  stageContentAddressedFile,
  verifyCandidatePackage,
  verifyContentAddressedFile,
})
