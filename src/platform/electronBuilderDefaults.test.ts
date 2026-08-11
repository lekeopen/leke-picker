/// <reference types="node" />

import {
  afterEach,
  describe,
  expect,
  it,
} from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  computeDefaultAppDirectory,
  getConfig,
} from 'app-builder-lib/out/util/config/config.js'
import { findElectronBuilderPreflightViolations } from '../../electron/verifyShellPolicy.cjs'

const packageMetadata = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))
const temporaryRoots: string[] = []

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function createProject(metadata: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), 'leke-electron-builder-defaults-'))
  temporaryRoots.push(root)
  writeFileSync(join(root, 'package.json'), JSON.stringify(metadata))
  return root
}

describe('Electron builder defaults freeze', () => {
  it('pins the official Electron Windows archive checksums without disabling validation', () => {
    expect(packageMetadata.build.electronDownload).toEqual({
      unsafelyDisableChecksums: false,
      checksums: {
        'electron-v22.3.27-win32-ia32.zip': '1119ac7112590cb9c10a8c9b0bb5be65c0e11648a4f1311e6b7a5a00e497c2ce',
        'electron-v22.3.27-win32-x64.zip': 'ad723ed7dad32f9459f7a9de1fd6d718cf713c4809c2431503bea62ce8f786e6',
      },
    })
    expect(packageMetadata.build.electronDownload.unsafelyDisableChecksums).toBe(false)
  })

  it.each([
    ['missing extends', (metadata: Record<string, any>) => {
      delete metadata.build.extends
    }, 'build.extends must be explicitly null'],
    ['non-null extends', (metadata: Record<string, any>) => {
      metadata.build.extends = 'react-cra'
    }, 'build.extends must be explicitly null'],
    ['missing directories.app', (metadata: Record<string, any>) => {
      delete metadata.build.directories.app
    }, 'build.directories.app must be "."'],
    ['different directories.app', (metadata: Record<string, any>) => {
      metadata.build.directories.app = 'app'
    }, 'build.directories.app must be "."'],
  ])('fails preflight actionably for %s', (_caseName, mutate, expectedMessage) => {
    const metadata = structuredClone(packageMetadata)
    mutate(metadata)

    expect(findElectronBuilderPreflightViolations(metadata, ['x64', 'unpacked']))
      .toContainEqual(expect.stringContaining(expectedMessage))
  })

  it.each([
    ['react-scripts', 'dependencies'],
    ['electron-webpack', 'devDependencies'],
  ])('keeps implicit %s presets disabled when the dependency is later added', async (dependency, section) => {
    const metadata = structuredClone(packageMetadata)
    metadata[section] = { ...metadata[section], [dependency]: '0.0.0-test' }
    const root = createProject(metadata)

    expect(findElectronBuilderPreflightViolations(metadata, ['x64', 'unpacked'])).toEqual([])
    await expect(getConfig(root, null, null)).resolves.toMatchObject({ extends: null })
  })

  it.each(['app', 'www'])('keeps the repository root as the app directory when %s/package.json exists', async (nestedDirectory) => {
    const root = createProject(packageMetadata)
    mkdirSync(join(root, nestedDirectory))
    writeFileSync(join(root, nestedDirectory, 'package.json'), JSON.stringify({
      name: `unrelated-${nestedDirectory}`,
      version: '0.0.0',
    }))
    const effectiveConfig = await getConfig(root, null, null)

    await expect(computeDefaultAppDirectory(root, effectiveConfig.directories?.app))
      .resolves.toBe(root)
  })
})
