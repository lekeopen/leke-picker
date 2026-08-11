'use strict'

const fs = require('node:fs')
const path = require('node:path')
const asar = require('@electron/asar')
const {
  approvedRuntimeShellPaths,
  findElectronShellFileApprovalViolations,
} = require('./shellFileApproval.cjs')

const approvedElectronArchiveFiles = Object.freeze([
  'electron/legacy-package.json',
  ...approvedRuntimeShellPaths,
].sort())

const portableExecutableMachines = Object.freeze({
  ia32: 0x14c,
  x64: 0x8664,
})

function verifyPackagedElectronShell(packageDirectory, approvalManifest) {
  const resourcesDirectory = path.join(packageDirectory, 'resources')
  const appAsar = path.join(resourcesDirectory, 'app.asar')
  assertRegularFile(appAsar, 'packaged resources/app.asar')
  assertNoUnpackedShell(resourcesDirectory)

  const archiveEntries = listArchiveEntries(appAsar)
  const archiveEntryByCanonicalPath = new Map(archiveEntries.map((entry) => [
    entry.canonicalPath,
    entry,
  ]))
  const packagedElectronFiles = archiveEntries
    .map((entry) => entry.canonicalPath)
    .filter((canonicalPath) => canonicalPath.startsWith('electron/'))
    .sort()
  const inventoryViolations = []
  for (const expectedPath of approvedElectronArchiveFiles) {
    if (!packagedElectronFiles.includes(expectedPath)) {
      inventoryViolations.push(`missing packaged runtime shell file: ${expectedPath}`)
    }
  }
  for (const archivePath of packagedElectronFiles) {
    if (!approvedElectronArchiveFiles.includes(archivePath)) {
      inventoryViolations.push(`unexpected packaged electron file: ${archivePath}`)
    }
  }

  const packageEntry = archiveEntryByCanonicalPath.get('package.json')
  if (!packageEntry) {
    throw new Error('Packaged package.json is missing or invalid JSON: missing from ASAR listing')
  }
  const packageMetadata = readArchiveJson(appAsar, packageEntry)
  if (packageMetadata.main !== 'electron/main.cjs') {
    inventoryViolations.push(`packaged package.json main must be electron/main.cjs; found ${String(packageMetadata.main)}`)
  }

  const packagedSources = Object.fromEntries(approvedRuntimeShellPaths.flatMap((runtimePath) => {
    const entry = archiveEntryByCanonicalPath.get(runtimePath)
    return entry
      ? [[runtimePath, extractArchiveEntry(appAsar, entry)]]
      : []
  }))
  const approvalViolations = findElectronShellFileApprovalViolations(
    packagedSources,
    approvalManifest,
  )
  const violations = [...new Set([...inventoryViolations, ...approvalViolations])].sort()
  if (violations.length > 0) {
    throw new Error(`Packaged Electron shell approval failed:\n${violations.join('\n')}`)
  }

  return {
    main: packageMetadata.main,
    runtimePaths: [...approvedRuntimeShellPaths],
  }
}

function verifyPackagedElectronPayloadArchitecture(packageDirectory, expectedArchitecture) {
  const expectedMachine = portableExecutableMachines[expectedArchitecture]
  if (expectedMachine === undefined) {
    throw new Error(`Unsupported Electron payload architecture: ${String(expectedArchitecture)}`)
  }

  const executable = path.join(packageDirectory, '乐可点名.exe')
  assertRegularFile(executable, 'packaged Electron payload executable')
  const contents = fs.readFileSync(executable)
  const machine = readPortableExecutableMachine(contents, executable)
  if (machine !== expectedMachine) {
    throw new Error(
      `Packaged Electron payload architecture mismatch: expected ${architectureLabel(expectedMachine)}, found ${architectureLabel(machine)}`,
    )
  }
  return Object.freeze({
    architecture: expectedArchitecture,
    executable,
    machine: `0x${machine.toString(16)}`,
  })
}

function extractPackagedElectronDist(packageDirectory, extractedDistPath) {
  const appAsar = path.join(packageDirectory, 'resources', 'app.asar')
  assertRegularFile(appAsar, 'packaged resources/app.asar')
  assertNewRealDirectory(extractedDistPath, 'Packaged dist extraction directory')

  const extractionRoot = path.resolve(extractedDistPath)
  const distEntries = listArchiveEntries(appAsar)
    .filter((entry) => entry.canonicalPath.startsWith('dist/'))
    .sort((left, right) => left.canonicalPath.localeCompare(right.canonicalPath))
  if (distEntries.length === 0) throw new Error('Packaged app.asar contains no dist files')

  for (const entry of distEntries) {
    const relativePath = entry.canonicalPath.slice('dist/'.length)
    if (!isSafeRelativePath(relativePath)) {
      throw new Error(`Packaged dist path is unsafe: ${entry.canonicalPath}`)
    }
    const destination = path.resolve(extractionRoot, ...relativePath.split('/'))
    if (!isPathInside(extractionRoot, destination)) {
      throw new Error(`Packaged dist path escapes extraction root: ${entry.canonicalPath}`)
    }
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.writeFileSync(destination, extractArchiveEntry(appAsar, entry))
  }
  return extractedDistPath
}

function readPortableExecutableMachine(contents, filename) {
  if (contents.length < 0x40 || contents.subarray(0, 2).toString('ascii') !== 'MZ') {
    throw new Error(`Packaged Electron payload is not a PE file: ${filename}`)
  }
  const peOffset = contents.readUInt32LE(0x3c)
  if (peOffset > contents.length - 6 || contents.subarray(peOffset, peOffset + 4).toString('ascii') !== 'PE\0\0') {
    throw new Error(`Packaged Electron payload has an invalid PE header: ${filename}`)
  }
  return contents.readUInt16LE(peOffset + 4)
}

function architectureLabel(machine) {
  if (machine === portableExecutableMachines.ia32) return 'x86'
  if (machine === portableExecutableMachines.x64) return 'x64'
  return `unknown PE machine 0x${machine.toString(16)}`
}

function listArchiveEntries(appAsar) {
  const entries = createAsarEntries(asar.listPackage(appAsar))
  return Object.freeze(entries.flatMap((entry) => {
    const stat = statArchiveEntry(appAsar, entry)
    return stat.files ? [] : [entry]
  }))
}

function createAsarEntries(lookupPaths) {
  if (!Array.isArray(lookupPaths)) {
    throw new Error('Invalid ASAR listing entry: listPackage must return an array')
  }
  const lookupPathByCanonicalPath = new Map()
  const entries = lookupPaths.map((lookupPath) => {
    const entry = createAsarEntry(lookupPath)
    const previousLookupPath = lookupPathByCanonicalPath.get(entry.canonicalPath)
    if (previousLookupPath !== undefined) {
      if (previousLookupPath === entry.lookupPath) {
        throw new Error(`Duplicate canonical ASAR path: ${entry.canonicalPath}`)
      }
      throw new Error(`Multiple ASAR lookup paths map to canonical path: ${entry.canonicalPath}`)
    }
    lookupPathByCanonicalPath.set(entry.canonicalPath, entry.lookupPath)
    return entry
  })
  return Object.freeze(entries)
}

function createAsarEntry(lookupPath) {
  if (typeof lookupPath !== 'string'
    || lookupPath.includes('\0')
    || /^[A-Za-z]:/u.test(lookupPath)
    || (lookupPath[0] !== '/' && lookupPath[0] !== '\\')
    || lookupPath[1] === '/'
    || lookupPath[1] === '\\') {
    throw new Error('Invalid ASAR listing entry: expected one archive-root separator and a relative path')
  }

  const relativeLookupPath = lookupPath.slice(1)
  if (/^[A-Za-z]:/u.test(relativeLookupPath)) {
    throw new Error('Invalid ASAR listing entry: drive paths are forbidden')
  }
  const segments = relativeLookupPath.split(/[\\/]/u)
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new Error('Invalid ASAR listing entry: empty, dot, and traversal segments are forbidden')
  }

  return Object.freeze({
    canonicalPath: segments.join('/'),
    lookupPath: relativeLookupPath,
  })
}

function statArchiveEntry(appAsar, entry) {
  try {
    return asar.statFile(appAsar, entry.lookupPath)
  } catch {
    throw new Error(`Packaged ASAR entry cannot be inspected: ${entry.canonicalPath}`)
  }
}

function extractArchiveEntry(appAsar, entry) {
  try {
    return asar.extractFile(appAsar, entry.lookupPath)
  } catch {
    throw new Error(`Packaged ASAR entry cannot be extracted: ${entry.canonicalPath}`)
  }
}

function readArchiveJson(appAsar, entry) {
  try {
    return JSON.parse(extractArchiveEntry(appAsar, entry).toString('utf8'))
  } catch (error) {
    throw new Error(`Packaged ${entry.canonicalPath} is missing or invalid JSON: ${error.message}`)
  }
}

function assertRegularFile(filename, label) {
  let stat
  try {
    stat = fs.lstatSync(filename)
  } catch {
    throw new Error(`${label} is missing: ${filename}`)
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`${label} must be a regular non-link file: ${filename}`)
  }
}

function assertNewRealDirectory(directory, label) {
  try {
    const stats = fs.lstatSync(directory)
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error(`${label} must be a new real directory: ${directory}`)
    }
    if (fs.readdirSync(directory).length !== 0) {
      throw new Error(`${label} must be empty: ${directory}`)
    }
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
    fs.mkdirSync(directory, { recursive: true })
  }
}

function isSafeRelativePath(candidate) {
  return candidate !== ''
    && !candidate.includes('\\')
    && candidate.split('/').every((segment) => segment && segment !== '.' && segment !== '..')
}

function isPathInside(root, candidate) {
  const relativePath = path.relative(root, candidate)
  return relativePath !== ''
    && relativePath !== '..'
    && !relativePath.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relativePath)
}

function assertNoUnpackedShell(resourcesDirectory) {
  for (const relativePath of [
    'app/electron',
    'app.asar.unpacked/electron',
    'electron',
  ]) {
    if (fs.existsSync(path.join(resourcesDirectory, ...relativePath.split('/')))) {
      throw new Error(`unpacked Electron shell content is forbidden: resources/${relativePath}`)
    }
  }
}

module.exports = Object.freeze({
  extractPackagedElectronDist,
  verifyPackagedElectronPayloadArchitecture,
  verifyPackagedElectronShell,
})
