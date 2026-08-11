'use strict'

const childProcess = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { createCanonicalDistManifest } = require('./canonicalDistManifest.cjs')

const projectRoot = path.resolve(__dirname, '..')
const knownTargets = new Set(['modern-x64', 'win7-x64', 'win7-ia32'])

function createCandidateEvidence(input) {
  assertCandidateInput(input)
  assertCleanTrackedWorktree()

  const artifact = hashRegularFile(input.artifactPath)
  const sourceDist = createCanonicalDistManifest(input.sourceDistPath)
  const packagedDist = createCanonicalDistManifest(input.extractedDistPath)
  if (sourceDist.sha256 !== packagedDist.sha256) {
    throw new Error('Packaged canonical dist does not match source dist')
  }

  return Object.freeze({
    schemaVersion: 1,
    target: input.target,
    commit: readExactHead(),
    version: readDesktopVersion(),
    artifact,
    sourceDist,
    packagedDist,
  })
}

function serializeCandidateEvidence(evidence) {
  return `${JSON.stringify(normalizeCandidateEvidence(evidence))}\n`
}

function writeCandidateEvidence(outputPath, evidence) {
  assertWritableEvidenceOutput(outputPath)
  fs.writeFileSync(outputPath, serializeCandidateEvidence(evidence), 'utf8')
}

function hashRegularFile(artifactPath) {
  let stats
  try {
    stats = fs.lstatSync(artifactPath)
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new Error(`Installer is missing: ${artifactPath}`)
    }
    throw error
  }

  if (stats.isSymbolicLink()) throw new Error('Installer must not be a symbolic link')
  if (!stats.isFile()) throw new Error('Installer must be a regular file')

  const contents = fs.readFileSync(artifactPath)
  return Object.freeze({
    bytes: contents.length,
    sha256: crypto.createHash('sha256').update(contents).digest('hex'),
  })
}

function readExactHead() {
  const head = runGit(['rev-parse', '--verify', 'HEAD']).trim()
  if (!/^[a-f0-9]{40}$/.test(head)) {
    throw new Error('Git HEAD must be an exact 40-character SHA-1 commit')
  }
  return head
}

function readDesktopVersion() {
  const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
  if (typeof packageJson.version !== 'string' || !packageJson.version) {
    throw new Error('package.json must contain a desktop version')
  }
  return packageJson.version
}

function assertCleanTrackedWorktree() {
  const status = runGit(['status', '--porcelain', '--untracked-files=no'])
  if (status !== '') {
    throw new Error('Tracked worktree is dirty; candidate evidence requires a clean commit')
  }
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

function assertCandidateInput(input) {
  if (!input || typeof input !== 'object') throw new Error('Candidate evidence input is required')
  if (!knownTargets.has(input.target)) throw new Error(`Unknown target: ${String(input.target)}`)
  for (const property of ['artifactPath', 'sourceDistPath', 'extractedDistPath']) {
    if (typeof input[property] !== 'string' || !input[property]) {
      throw new Error(`Candidate evidence input requires ${property}`)
    }
  }
}

function normalizeCandidateEvidence(evidence) {
  assertExactObjectKeys(evidence, [
    'schemaVersion',
    'target',
    'commit',
    'version',
    'artifact',
    'sourceDist',
    'packagedDist',
  ], 'Candidate evidence')
  if (evidence.schemaVersion !== 1) throw new Error('Candidate evidence schemaVersion must be 1')
  if (!knownTargets.has(evidence.target)) throw new Error(`Unknown target: ${String(evidence.target)}`)
  if (!/^[a-f0-9]{40}$/.test(evidence.commit)) throw new Error('Candidate evidence commit must be an exact Git HEAD')
  if (typeof evidence.version !== 'string' || !evidence.version) throw new Error('Candidate evidence version is required')
  const artifact = normalizeArtifact(evidence.artifact)
  const sourceDist = normalizeDistManifest(evidence.sourceDist, 'sourceDist')
  const packagedDist = normalizeDistManifest(evidence.packagedDist, 'packagedDist')
  if (sourceDist.sha256 !== packagedDist.sha256) {
    throw new Error('Packaged canonical dist does not match source dist')
  }
  return {
    schemaVersion: 1,
    target: evidence.target,
    commit: evidence.commit,
    version: evidence.version,
    artifact,
    sourceDist,
    packagedDist,
  }
}

function normalizeArtifact(artifact) {
  assertExactObjectKeys(artifact, ['bytes', 'sha256'], 'Candidate evidence artifact')
  if (!Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0
    || typeof artifact.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(artifact.sha256)) {
    throw new Error('Candidate evidence artifact must be a canonical regular-file hash')
  }
  return {
    bytes: artifact.bytes,
    sha256: artifact.sha256,
  }
}

function normalizeDistManifest(manifest, property) {
  assertExactObjectKeys(manifest, ['canonicalText', 'files', 'sha256', 'totalBytes'], `Candidate evidence ${property}`)
  if (typeof manifest.canonicalText !== 'string'
    || !Array.isArray(manifest.files)
    || typeof manifest.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.sha256)
    || !Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes < 0) {
    throw new Error(`Candidate evidence ${property} must be a canonical dist manifest`)
  }

  const files = manifest.files.map((file) => normalizeDistFile(file, property))
  let previousPath = null
  for (const file of files) {
    if (previousPath !== null && previousPath >= file.path) {
      throw new Error(`Candidate evidence ${property} contains non-canonical file ordering`)
    }
    previousPath = file.path
  }
  const canonicalText = `${JSON.stringify({
    format: 'leke-picker-dist-manifest-v1',
    files,
  })}\n`
  const manifestHash = crypto.createHash('sha256').update(canonicalText).digest('hex')
  const totalBytes = files.reduce((total, file) => total + file.bytes, 0)
  if (!Number.isSafeInteger(totalBytes)) {
    throw new Error(`Candidate evidence ${property} has an unsafe logical byte total`)
  }
  if (manifest.canonicalText !== canonicalText
    || manifest.sha256 !== manifestHash
    || manifest.totalBytes !== totalBytes) {
    throw new Error(`Candidate evidence ${property} must have canonical manifest output`)
  }
  return {
    canonicalText,
    files,
    sha256: manifestHash,
    totalBytes,
  }
}

function normalizeDistFile(file, property) {
  assertExactObjectKeys(file, ['path', 'bytes', 'sha256'], `Candidate evidence ${property} file record`)
  if (typeof file.path !== 'string' || !isCanonicalRelativePath(file.path)
    || !Number.isSafeInteger(file.bytes) || file.bytes < 0
    || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) {
    throw new Error(`Candidate evidence ${property} contains a non-canonical file record`)
  }
  return {
    path: file.path,
    bytes: file.bytes,
    sha256: file.sha256,
  }
}

function isCanonicalRelativePath(candidate) {
  return !candidate.startsWith('/')
    && !candidate.includes('\\')
    && candidate.split('/').every((segment) => segment && segment !== '.' && segment !== '..')
}

function assertExactObjectKeys(value, expectedKeys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`${label} must be a plain object`)
  }
  const actualKeys = Object.keys(value).sort()
  const sortedExpectedKeys = [...expectedKeys].sort()
  if (actualKeys.length !== sortedExpectedKeys.length
    || actualKeys.some((key, index) => key !== sortedExpectedKeys[index])) {
    throw new Error(`${label} must contain exactly: ${expectedKeys.join(', ')}`)
  }
}

function assertWritableEvidenceOutput(outputPath) {
  if (typeof outputPath !== 'string' || !outputPath) throw new Error('Evidence output path is required')
  try {
    const stats = fs.lstatSync(outputPath)
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error('Evidence output must be a regular file path, not a link')
    }
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
}

if (require.main === module) {
  if (process.argv.length !== 7) {
    process.stderr.write('Usage: node scripts/createWindowsCandidateEvidence.cjs <installer-path> <target> <source-dist-path> <extracted-dist-path> <evidence-json-path>\n')
    process.exitCode = 2
  } else {
    try {
      const [, , artifactPath, target, sourceDistPath, extractedDistPath, outputPath] = process.argv
      writeCandidateEvidence(outputPath, createCandidateEvidence({
        artifactPath,
        target,
        sourceDistPath,
        extractedDistPath,
      }))
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    }
  }
}

module.exports = Object.freeze({
  createCandidateEvidence,
  serializeCandidateEvidence,
  writeCandidateEvidence,
})
