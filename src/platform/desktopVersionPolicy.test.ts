/// <reference types="node" />

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findDesktopVersionViolations } from '../../scripts/verifyDesktopVersions.cjs'

const metadata = {
  packageMetadata: JSON.parse(readFileSync(resolve('package.json'), 'utf8')),
  packageLockMetadata: JSON.parse(readFileSync(resolve('package-lock.json'), 'utf8')),
  tauriConfig: JSON.parse(readFileSync(resolve('src-tauri/tauri.conf.json'), 'utf8')),
  cargoToml: readFileSync(resolve('src-tauri/Cargo.toml'), 'utf8'),
  legacyMetadata: JSON.parse(readFileSync(resolve('electron/legacy-package.json'), 'utf8')),
}

describe('desktop metadata version policy', () => {
  it('accepts one shared application version and the exact legacy toolchain pins', () => {
    expect(findDesktopVersionViolations(metadata)).toEqual([])
  })

  it.each([
    ['package-lock top level', (candidate: typeof metadata) => {
      candidate.packageLockMetadata.version = '9.9.9'
    }],
    ['package-lock root package', (candidate: typeof metadata) => {
      candidate.packageLockMetadata.packages[''].version = '9.9.9'
    }],
    ['Tauri config', (candidate: typeof metadata) => {
      candidate.tauriConfig.version = '9.9.9'
    }],
    ['Cargo package', (candidate: typeof metadata) => {
      candidate.cargoToml = candidate.cargoToml.replace('version = "1.1.0"', 'version = "9.9.9"')
    }],
    ['legacy Electron metadata', (candidate: typeof metadata) => {
      candidate.legacyMetadata.version = '9.9.9'
    }],
  ])('rejects application version drift in %s', (_caseName, mutate) => {
    const candidate = structuredClone(metadata)
    mutate(candidate)

    expect(findDesktopVersionViolations(candidate))
      .toContainEqual(expect.stringContaining('must equal package.json version 1.1.0'))
  })

  it.each([
    ['Electron dependency range', (candidate: typeof metadata) => {
      candidate.packageMetadata.devDependencies.electron = '^22.3.27'
    }],
    ['electron-builder version', (candidate: typeof metadata) => {
      candidate.packageMetadata.devDependencies['electron-builder'] = '26.0.12'
    }],
    ['Electron builder runtime', (candidate: typeof metadata) => {
      candidate.packageMetadata.build.electronVersion = '23.0.0'
    }],
    ['legacy Electron engine', (candidate: typeof metadata) => {
      candidate.legacyMetadata.engines.electron = '23.0.0'
    }],
  ])('rejects legacy runtime/tooling drift in %s', (_caseName, mutate) => {
    const candidate = structuredClone(metadata)
    mutate(candidate)

    expect(findDesktopVersionViolations(candidate)).not.toEqual([])
  })
})
