'use strict'

const fs = require('node:fs')
const path = require('node:path')

const expectedElectronVersion = '22.3.27'
const expectedElectronBuilderVersion = '26.15.3'

function findDesktopVersionViolations(metadata) {
  const violations = []
  const packageVersion = metadata?.packageMetadata?.version
  if (typeof packageVersion !== 'string' || packageVersion.length === 0) {
    return ['package.json version must be a non-empty string']
  }

  const applicationVersions = [
    ['package-lock.json version', metadata?.packageLockMetadata?.version],
    ['package-lock.json root package version', metadata?.packageLockMetadata?.packages?.['']?.version],
    ['src-tauri/tauri.conf.json version', metadata?.tauriConfig?.version],
    ['src-tauri/Cargo.toml package version', readCargoPackageVersion(metadata?.cargoToml)],
    ['electron/legacy-package.json version', metadata?.legacyMetadata?.version],
  ]
  for (const [label, actual] of applicationVersions) {
    if (actual !== packageVersion) {
      violations.push(`${label} must equal package.json version ${packageVersion}; found ${String(actual)}`)
    }
  }

  const runtimePins = [
    ['package.json Electron dependency', metadata?.packageMetadata?.devDependencies?.electron, expectedElectronVersion],
    ['package-lock.json Electron package', metadata?.packageLockMetadata?.packages?.['node_modules/electron']?.version, expectedElectronVersion],
    ['electron-builder runtime version', metadata?.packageMetadata?.build?.electronVersion, expectedElectronVersion],
    ['legacy Electron engine', metadata?.legacyMetadata?.engines?.electron, expectedElectronVersion],
    ['package.json electron-builder dependency', metadata?.packageMetadata?.devDependencies?.['electron-builder'], expectedElectronBuilderVersion],
    ['package-lock.json electron-builder package', metadata?.packageLockMetadata?.packages?.['node_modules/electron-builder']?.version, expectedElectronBuilderVersion],
  ]
  for (const [label, actual, expected] of runtimePins) {
    if (actual !== expected) {
      violations.push(`${label} must be exactly ${expected}; found ${String(actual)}`)
    }
  }

  return violations.sort()
}

function readCargoPackageVersion(cargoToml) {
  if (typeof cargoToml !== 'string') return undefined
  const packageStart = cargoToml.search(/^\[package\]\s*$/m)
  if (packageStart < 0) return undefined
  const afterHeader = cargoToml.slice(packageStart).replace(/^\[package\]\s*$/m, '')
  const nextSection = afterHeader.search(/^\[/m)
  const packageSection = nextSection < 0 ? afterHeader : afterHeader.slice(0, nextSection)
  return packageSection?.match(/^version\s*=\s*"([^"]+)"\s*$/m)?.[1]
}

function readProjectVersionMetadata(projectRoot) {
  return {
    packageMetadata: readJson(path.join(projectRoot, 'package.json')),
    packageLockMetadata: readJson(path.join(projectRoot, 'package-lock.json')),
    tauriConfig: readJson(path.join(projectRoot, 'src-tauri/tauri.conf.json')),
    cargoToml: fs.readFileSync(path.join(projectRoot, 'src-tauri/Cargo.toml'), 'utf8'),
    legacyMetadata: readJson(path.join(projectRoot, 'electron/legacy-package.json')),
  }
}

function readJson(filename) {
  return JSON.parse(fs.readFileSync(filename, 'utf8'))
}

if (require.main === module) {
  const projectRoot = path.resolve(__dirname, '..')
  const violations = findDesktopVersionViolations(readProjectVersionMetadata(projectRoot))
  if (violations.length > 0) {
    throw new Error(`Desktop version policy failed:\n${violations.join('\n')}`)
  }
  process.stdout.write('Verified shared desktop version metadata and exact legacy runtime/tooling pins.\n')
}

module.exports = Object.freeze({
  findDesktopVersionViolations,
  readProjectVersionMetadata,
})
