'use strict'

const fs = require('node:fs')
const path = require('node:path')
const {
  approvedRuntimeShellPaths,
  findElectronShellFileApprovalViolations,
  inspectElectronShellApprovalManifestText,
} = require('./shellFileApproval.cjs')
const { findElectronShellSourceViolations } = require('./shellSourcePolicy.cjs')

const approvedBuildFiles = Object.freeze([
  'dist/**',
  ...approvedRuntimeShellPaths,
  'electron/legacy-package.json',
  '!node_modules/**',
])
const approvedBuildConfiguration = Object.freeze({
  extends: null,
  appId: 'com.lekeopen.leke-picker',
  productName: '乐可点名',
  electronVersion: '22.3.27',
  electronDownload: {
    unsafelyDisableChecksums: false,
    checksums: {
      'electron-v22.3.27-win32-ia32.zip': '1119ac7112590cb9c10a8c9b0bb5be65c0e11648a4f1311e6b7a5a00e497c2ce',
      'electron-v22.3.27-win32-x64.zip': 'ad723ed7dad32f9459f7a9de1fd6d718cf713c4809c2431503bea62ce8f786e6',
    },
  },
  asar: true,
  artifactName: '乐可点名-Win7-${env.LEKE_PICKER_WINDOWS_ARCH}-Offline.${ext}',
  directories: { app: '.', output: 'release/windows' },
  files: approvedBuildFiles,
  win: { icon: 'build/icon.ico', target: 'nsis' },
  nsis: {
    oneClick: false,
    perMachine: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
  },
})
const approvedBuildScripts = Object.freeze({
  build: 'node scripts/verifyDesktopVersions.cjs && tsc -b && vite build && node electron/verifyDist.cjs',
  'desktop:versions': 'node scripts/verifyDesktopVersions.cjs',
  'electron:policy': 'node electron/verifyShellPolicy.cjs',
  'electron:policy:calculate': 'node scripts/calculateElectronShellApproval.cjs',
})
const approvedWrapperArguments = new Set([
  '',
  'x64\u0000unpacked',
  'ia32\u0000unpacked',
  'x64\u0000installer',
  'ia32\u0000installer',
])

function findElectronBuilderPreflightViolations(packageMetadata, cliArgs = []) {
  const violations = []
  if (packageMetadata?.build?.extends !== null) {
    violations.push('electron-builder build.extends must be explicitly null to disable automatic react-cra/electron-webpack presets')
  }
  if (packageMetadata?.build?.directories?.app !== '.') {
    violations.push('electron-builder build.directories.app must be "." to pin the application root to the repository root')
  }
  if (!isPlainObject(packageMetadata)
    || stableJson(packageMetadata.build) !== stableJson(approvedBuildConfiguration)) {
    violations.push('unapproved electron-builder configuration; package.json#build must match the reviewed embedded configuration exactly')
  }
  for (const [scriptName, approvedCommand] of Object.entries(approvedBuildScripts)) {
    if (packageMetadata?.scripts?.[scriptName] !== approvedCommand) {
      violations.push(`unapproved Electron build script ${scriptName}; fixed wrapper command required`)
    }
  }
  for (const scriptName of Object.keys(packageMetadata?.scripts ?? {}).sort()) {
    if (/^electron:(?:package|build):win7(?::|$)/u.test(scriptName)) {
      violations.push(`forbidden authoritative npm packaging script ${scriptName}; use the reviewed direct-node wrapper command`)
    }
    if (/^(?:pre|post)(?:build|dist(?::|$)|electron(?::|$))/u.test(scriptName)) {
      violations.push(`forbidden npm lifecycle script ${scriptName}; Electron build inputs must not be mutated by npm pre/post hooks`)
    }
  }
  const argumentKey = Array.isArray(cliArgs) && cliArgs.every((value) => typeof value === 'string')
    ? cliArgs.join('\u0000')
    : '<invalid>'
  if (!approvedWrapperArguments.has(argumentKey)) {
    violations.push(`unapproved Electron build arguments: ${Array.isArray(cliArgs) ? cliArgs.join(' ') : '<invalid>'}; external config and passthrough overrides are forbidden`)
  }
  return violations
}

function getConfiguredElectronRuntimeShellPaths(packageMetadata) {
  const files = packageMetadata?.build?.files
  if (!Array.isArray(files)) return []
  const runtimeEntries = files.filter((entry) => (
    typeof entry === 'string'
    && (entry.startsWith('electron/') || entry.startsWith('!electron/'))
    && entry !== 'electron/legacy-package.json'
  ))
  if (packageMetadata.main !== 'electron/main.cjs') {
    runtimeEntries.push('<package.json main must be electron/main.cjs>')
  }
  if (!sameBuildFiles(files, approvedBuildFiles)) {
    runtimeEntries.push('<electron-builder build.files differs from the reviewed exact configuration>')
  }
  return runtimeEntries
}

function sameBuildFiles(actual, expected) {
  return actual.length === expected.length && actual.every((entry, index) => entry === expected[index])
}

function verifyElectronShellPolicy(projectRoot, cliArgs = []) {
  const packagePath = path.join(projectRoot, 'package.json')
  const approvalPath = path.join(projectRoot, 'electron', 'shell-file-approval.json')
  const packageMetadata = readJson(packagePath, 'electron-builder package configuration')
  const approvalInspection = inspectElectronShellApprovalManifestText(
    readText(approvalPath, 'Electron shell approval manifest'),
  )
  const approvalManifest = approvalInspection.manifest
  const configuredPaths = getConfiguredElectronRuntimeShellPaths(packageMetadata)
  const runtimeShellSources = Object.fromEntries(configuredPaths.map((runtimePath) => {
    const absolutePath = path.join(projectRoot, ...runtimePath.split('/'))
    return [runtimePath, readBytesOrUndefined(absolutePath)]
  }))

  const fileApprovalViolations = [...new Set([
    ...findElectronBuilderPreflightViolations(packageMetadata, cliArgs),
    ...approvalInspection.violations,
    ...findElectronShellFileApprovalViolations(runtimeShellSources, approvalManifest),
  ])].sort()
  if (fileApprovalViolations.length > 0) {
    throw new Error([
      'Electron runtime shell file approval failed:',
      ...fileApprovalViolations,
      'If the shell change is intentional, run npm run electron:policy:calculate, review the complete shell diff, and explicitly update electron/shell-file-approval.json in the reviewed change.',
    ].join('\n'))
  }

  const shellSourceViolations = findElectronShellSourceViolations(
    Object.fromEntries(Object.entries(runtimeShellSources).map(([runtimePath, bytes]) => [
      runtimePath,
      bytes.toString('utf8'),
    ])),
  )
  if (shellSourceViolations.length > 0) {
    throw new Error(`Electron shell AST defense-in-depth policy failed:\n${shellSourceViolations.join('\n')}`)
  }

  return Object.freeze({
    approvedPaths: Object.freeze([...configuredPaths]),
    approvalManifest,
  })
}

function readJson(filename, label) {
  try {
    return JSON.parse(fs.readFileSync(filename, 'utf8'))
  } catch (error) {
    throw new Error(`${label} is unreadable or invalid JSON at ${filename}: ${error.message}`)
  }
}

function readText(filename, label) {
  try {
    return fs.readFileSync(filename, 'utf8')
  } catch (error) {
    throw new Error(`${label} is unreadable at ${filename}: ${error.message}`)
  }
}

function readBytesOrUndefined(filename) {
  try {
    return fs.readFileSync(filename)
  } catch {
    return undefined
  }
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

if (require.main === module) {
  const projectRoot = path.resolve(__dirname, '..')
  const result = verifyElectronShellPolicy(projectRoot)
  process.stdout.write(
    `Verified ${result.approvedPaths.length} Electron runtime shell files against explicit SHA-256 approvals and the AST defense-in-depth policy.\n`,
  )
}

module.exports = Object.freeze({
  findElectronBuilderPreflightViolations,
  getConfiguredElectronRuntimeShellPaths,
  verifyElectronShellPolicy,
})
