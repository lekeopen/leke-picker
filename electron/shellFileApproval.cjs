'use strict'

const { createHash } = require('node:crypto')

const approvalFormat = 'leke-picker-electron-shell-file-approval-v1'
const approvedRuntimeShellPaths = Object.freeze([
  'electron/main.cjs',
  'electron/mainRuntime.cjs',
  'electron/preload.cjs',
  'electron/securityPolicy.cjs',
])

function createElectronShellApprovalManifest(sources) {
  const inventoryViolations = findSourceInventoryViolations(sources)
  if (inventoryViolations.length > 0) {
    throw new Error(`Cannot calculate Electron shell approval:\n${inventoryViolations.join('\n')}`)
  }

  return {
    format: approvalFormat,
    files: approvedRuntimeShellPaths.map((runtimePath) => ({
      path: runtimePath,
      sha256: sha256(sources[runtimePath]),
    })),
  }
}

function serializeElectronShellApprovalManifest(manifest) {
  const violations = findApprovalManifestViolations(manifest)
  if (violations.length > 0) {
    throw new Error(`Cannot serialize invalid Electron shell approval manifest:\n${violations.join('\n')}`)
  }
  return `${JSON.stringify(manifest, null, 2)}\n`
}

function inspectElectronShellApprovalManifestText(serialized) {
  if (typeof serialized !== 'string') {
    return { manifest: undefined, violations: ['approval manifest must be serialized UTF-8 text'] }
  }
  let manifest
  try {
    manifest = JSON.parse(serialized)
  } catch (error) {
    return { manifest: undefined, violations: [`approval manifest must be valid JSON: ${error.message}`] }
  }
  const violations = findApprovalManifestViolations(manifest)
  if (violations.length === 0 && serializeElectronShellApprovalManifest(manifest) !== serialized) {
    violations.push('approval manifest must use the canonical deterministic JSON serialization')
  }
  return { manifest, violations }
}

function findElectronShellFileApprovalViolations(sources, manifest) {
  const violations = [
    ...findSourceInventoryViolations(sources),
    ...findApprovalManifestViolations(manifest),
  ]
  if (violations.length > 0) return [...new Set(violations)].sort()

  for (const entry of manifest.files) {
    const actual = sha256(sources[entry.path])
    if (actual !== entry.sha256) {
      violations.push(
        `hash mismatch for ${entry.path}: approved ${entry.sha256}, actual ${actual}; review the shell change and explicitly update electron/shell-file-approval.json`,
      )
    }
  }
  return violations.sort()
}

function findSourceInventoryViolations(sources) {
  if (!isPlainObject(sources)) return ['runtime shell sources must be a path-to-bytes object']
  const actualPaths = Object.keys(sources).sort()
  const violations = []
  for (const runtimePath of approvedRuntimeShellPaths) {
    if (!Object.hasOwn(sources, runtimePath)) {
      violations.push(`missing runtime shell file: ${runtimePath}`)
    }
  }
  for (const runtimePath of actualPaths) {
    if (!approvedRuntimeShellPaths.includes(runtimePath)) {
      violations.push(`unapproved runtime shell file: ${runtimePath}`)
    } else if (!isBytes(sources[runtimePath])) {
      violations.push(`runtime shell file is not readable bytes: ${runtimePath}`)
    }
  }
  return violations
}

function findApprovalManifestViolations(manifest) {
  if (!isPlainObject(manifest)) return ['approval manifest must be a JSON object']
  const violations = []
  if (!sameStrings(Object.keys(manifest).sort(), ['files', 'format'])) {
    violations.push('approval manifest keys must be exactly files and format')
  }
  if (manifest.format !== approvalFormat) {
    violations.push(`approval manifest format must be ${approvalFormat}`)
  }
  if (!Array.isArray(manifest.files)) {
    violations.push('approval manifest files must be an array')
    return violations
  }

  const manifestPaths = []
  for (const [index, entry] of manifest.files.entries()) {
    if (!isPlainObject(entry)) {
      violations.push(`approval manifest files[${index}] must be an object`)
      continue
    }
    if (!sameStrings(Object.keys(entry).sort(), ['path', 'sha256'])) {
      violations.push(`approval manifest files[${index}] keys must be exactly path and sha256`)
    }
    if (typeof entry.path !== 'string') {
      violations.push(`approval manifest files[${index}].path must be a string`)
    } else {
      manifestPaths.push(entry.path)
    }
    if (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      violations.push(`approval manifest files[${index}].sha256 must be a lowercase SHA-256`)
    }
  }
  if (!sameStrings(manifestPaths, approvedRuntimeShellPaths)) {
    violations.push(`approval manifest paths must be exactly ${approvedRuntimeShellPaths.join(', ')} in canonical order`)
  }
  return violations
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isBytes(value) {
  return typeof value === 'string' || Buffer.isBuffer(value) || value instanceof Uint8Array
}

function sameStrings(actual, expected) {
  return actual.length === expected.length && actual.every((value, index) => value === expected[index])
}

module.exports = Object.freeze({
  approvedRuntimeShellPaths,
  createElectronShellApprovalManifest,
  findElectronShellFileApprovalViolations,
  inspectElectronShellApprovalManifestText,
  serializeElectronShellApprovalManifest,
})
