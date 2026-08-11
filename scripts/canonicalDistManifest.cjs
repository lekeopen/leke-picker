'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const manifestFormat = 'leke-picker-dist-manifest-v1'

function createCanonicalDistManifest(distRoot, fileSystem = fs) {
  const normalizedRoot = path.resolve(distRoot)
  const rootStats = fileSystem.lstatSync(normalizedRoot)
  if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
    throw new Error('Dist manifest root must be a real directory, not a link')
  }

  const realpath = fileSystem.realpathSync.native ?? fileSystem.realpathSync
  const realRoot = path.resolve(realpath(normalizedRoot))
  const files = []

  visitDirectory(normalizedRoot)
  files.sort((left, right) => left.path === right.path ? 0 : left.path < right.path ? -1 : 1)

  const canonicalText = `${JSON.stringify({ format: manifestFormat, files })}\n`
  const totalBytes = files.reduce((total, file) => total + file.bytes, 0)
  return {
    canonicalText,
    files,
    sha256: sha256(Buffer.from(canonicalText, 'utf8')),
    totalBytes,
  }

  function visitDirectory(directory) {
    const entries = fileSystem.readdirSync(directory, { withFileTypes: true })
      .map((entry) => entry.name)
      .sort((left, right) => left === right ? 0 : left < right ? -1 : 1)

    for (const entryName of entries) {
      const entryPath = path.join(directory, entryName)
      const stats = fileSystem.lstatSync(entryPath)
      if (stats.isSymbolicLink()) throw new Error('Dist manifest must not contain links')

      const realEntry = path.resolve(realpath(entryPath))
      if (!isPathInside(realRoot, realEntry)) {
        throw new Error('Dist manifest entry resolves outside the dist root')
      }

      if (stats.isDirectory()) {
        visitDirectory(entryPath)
        continue
      }
      if (!stats.isFile()) throw new Error('Dist manifest supports only regular files and directories')

      const contents = fileSystem.readFileSync(entryPath)
      files.push({
        path: toCanonicalRelativePath(normalizedRoot, entryPath),
        bytes: contents.length,
        sha256: sha256(contents),
      })
    }
  }
}

function renderCanonicalDistManifestReport(result) {
  return `${JSON.stringify({
    format: manifestFormat,
    manifestSha256: result.sha256,
    totalBytes: result.totalBytes,
    files: result.files,
  })}\n`
}

function toCanonicalRelativePath(root, candidate) {
  const relative = path.relative(root, candidate)
  if (!relative
    || relative === '..'
    || relative.startsWith(`..${path.sep}`)
    || path.isAbsolute(relative)) {
    throw new Error('Dist manifest entry must have a relative path inside the dist root')
  }
  return relative.split(path.sep).join('/')
}

function isPathInside(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative !== ''
    && relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative)
}

function sha256(contents) {
  return crypto.createHash('sha256').update(contents).digest('hex')
}

if (require.main === module) {
  if (process.argv.length > 3) {
    process.stderr.write('Usage: node scripts/canonicalDistManifest.cjs [dist-directory]\n')
    process.exitCode = 2
  } else {
    try {
      process.stdout.write(renderCanonicalDistManifestReport(
        createCanonicalDistManifest(process.argv[2] ?? 'dist'),
      ))
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    }
  }
}

module.exports = Object.freeze({
  createCanonicalDistManifest,
  renderCanonicalDistManifestReport,
})
