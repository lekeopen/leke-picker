'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { fileURLToPath, pathToFileURL } = require('node:url')

const windowsReservedName = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/iu

function validateSavePayload(payload) {
  if (!isPlainRecord(payload)) throw new TypeError('Save payload must be an object')
  if (Object.keys(payload).sort().join(',') !== 'filename,text') {
    throw new TypeError('Save payload must contain only filename and text')
  }
  if (!isSafeTxtFilename(payload.filename)) {
    throw new TypeError('Filename must be a safe .txt basename')
  }
  if (typeof payload.text !== 'string') throw new TypeError('Text must be a string')

  return { filename: payload.filename, text: payload.text }
}

function isSafeTxtFilename(filename) {
  if (typeof filename !== 'string' || filename.length > 240 || filename !== filename.trim()) {
    return false
  }
  if (!/\.txt$/i.test(filename) || filename.length === 4) return false
  if (/[<>:"/\\|?*]/u.test(filename) || /[. ]$/u.test(filename)) return false
  if ([...filename].some((character) => character.codePointAt(0) <= 0x1f)) return false

  const deviceBasename = filename.slice(0, -4).split('.', 1)[0]
  return !windowsReservedName.test(deviceBasename)
}

function createPackagedFileAllowlist(distRoot, fileSystem = fs) {
  const normalizedRoot = path.resolve(distRoot)
  const rootStats = fileSystem.lstatSync(normalizedRoot)
  if (rootStats.isSymbolicLink()) {
    throw new Error('Packaged dist must not contain symbolic links or junctions')
  }
  if (!rootStats.isDirectory()) throw new Error('Packaged dist root must be a directory')

  const realpath = fileSystem.realpathSync.native ?? fileSystem.realpathSync
  const realRoot = path.resolve(realpath(normalizedRoot))
  const fileUrls = []

  visitDirectory(normalizedRoot)
  return new Set(fileUrls.sort())

  function visitDirectory(directory) {
    const entries = fileSystem.readdirSync(directory, { withFileTypes: true })
      .map((entry) => entry.name)
      .sort((left, right) => left === right ? 0 : left < right ? -1 : 1)

    for (const entryName of entries) {
      const entryPath = path.join(directory, entryName)
      const stats = fileSystem.lstatSync(entryPath)
      if (stats.isSymbolicLink()) {
        throw new Error('Packaged dist must not contain symbolic links or junctions')
      }

      const realEntry = path.resolve(realpath(entryPath))
      if (!isPathInside(realRoot, realEntry)) {
        throw new Error('Packaged dist entry resolves outside dist')
      }

      if (stats.isDirectory()) {
        visitDirectory(entryPath)
      } else if (stats.isFile()) {
        fileUrls.push(pathToFileURL(path.resolve(entryPath)).href)
      } else {
        throw new Error('Packaged dist must contain only regular files and directories')
      }
    }
  }
}

function isAllowedRequest(requestUrl, policy) {
  if (!isRequestPolicy(policy) || typeof requestUrl !== 'string') return false
  return policy.isPackaged
    ? isPackagedDistRequest(requestUrl, policy)
    : isDevelopmentServerRequest(requestUrl, policy.devServerUrl)
}

function isAllowedNavigation(targetUrl, currentUrl, policy) {
  return targetUrl === currentUrl && isAllowedRequest(targetUrl, policy)
}

function isPackagedDistRequest(requestUrl, policy) {
  let parsed
  let candidatePath
  try {
    parsed = new URL(requestUrl)
    if (parsed.protocol !== 'file:' || parsed.host !== '') return false
    candidatePath = path.resolve(fileURLToPath(parsed))
  } catch {
    return false
  }

  const normalizedRoot = path.resolve(policy.distRoot)
  const relative = path.relative(normalizedRoot, candidatePath)
  if (relative === ''
    || relative === '..'
    || relative.startsWith(`..${path.sep}`)
    || path.isAbsolute(relative)) {
    return false
  }

  parsed.search = ''
  parsed.hash = ''
  return policy.allowedFileUrls.has(parsed.href)
}

function isDevelopmentServerRequest(requestUrl, devServerUrl) {
  let request
  let devServer
  try {
    request = new URL(requestUrl)
    devServer = new URL(devServerUrl)
  } catch {
    return false
  }

  if (!isFixedLoopbackHttpOrigin(devServer)) return false
  if (request.username || request.password) return false

  if (request.protocol === 'http:') return request.origin === devServer.origin
  return request.protocol === 'ws:' && request.host === devServer.host
}

function isFixedLoopbackHttpOrigin(url) {
  return url.protocol === 'http:'
    && url.hostname === '127.0.0.1'
    && url.port !== ''
    && url.username === ''
    && url.password === ''
    && url.pathname === '/'
    && url.search === ''
    && url.hash === ''
}

function isRequestPolicy(policy) {
  return isPlainRecord(policy)
    && typeof policy.isPackaged === 'boolean'
    && typeof policy.distRoot === 'string'
    && typeof policy.devServerUrl === 'string'
    && (!policy.isPackaged || policy.allowedFileUrls instanceof Set)
}

function isPathInside(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative !== ''
    && relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative)
}

function isPlainRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

module.exports = Object.freeze({
  createPackagedFileAllowlist,
  isAllowedNavigation,
  isAllowedRequest,
  isSafeTxtFilename,
  validateSavePayload,
})
