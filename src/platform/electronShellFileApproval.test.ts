/// <reference types="node" />

import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createElectronShellApprovalManifest,
  findElectronShellFileApprovalViolations,
  inspectElectronShellApprovalManifestText,
  serializeElectronShellApprovalManifest,
} from '../../electron/shellFileApproval.cjs'
import {
  findElectronBuilderPreflightViolations,
  getConfiguredElectronRuntimeShellPaths,
} from '../../electron/verifyShellPolicy.cjs'

const runtimePaths = [
  'electron/main.cjs',
  'electron/mainRuntime.cjs',
  'electron/preload.cjs',
  'electron/securityPolicy.cjs',
]
const runtimeSources = Object.fromEntries(runtimePaths.map((runtimePath) => [
  runtimePath,
  readFileSync(resolve(runtimePath)),
]))
const trackedApprovalText = readFileSync(resolve('electron/shell-file-approval.json'), 'utf8')
const trackedApproval = JSON.parse(trackedApprovalText)
const packageMetadata = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))

describe('Electron runtime shell file approval', () => {
  it('checks out approval-sensitive source and manifest bytes with LF endings', () => {
    const approvalSensitivePaths = [
      ...runtimePaths,
      'electron/shell-file-approval.json',
    ]
    const attributes = execFileSync(
      'git',
      ['check-attr', 'eol', '--', ...approvalSensitivePaths],
      { encoding: 'utf8' },
    ).trim().split(/\r?\n/u)

    expect(attributes).toEqual(approvalSensitivePaths.map((filename) => `${filename}: eol: lf`))
  })

  it('accepts exactly the four currently approved runtime files', () => {
    expect(findElectronShellFileApprovalViolations(runtimeSources, trackedApproval)).toEqual([])
  })

  it.each(runtimePaths)('rejects any byte change in %s', (runtimePath) => {
    expect(findElectronShellFileApprovalViolations({
      ...runtimeSources,
      [runtimePath]: Buffer.concat([runtimeSources[runtimePath], Buffer.from('\n')]),
    }, trackedApproval)).toContainEqual(expect.stringContaining(`hash mismatch for ${runtimePath}`))
  })

  it('rejects a missing approved runtime file', () => {
    const incompleteSources = { ...runtimeSources }
    delete incompleteSources['electron/preload.cjs']

    expect(findElectronShellFileApprovalViolations(incompleteSources, trackedApproval))
      .toContainEqual(expect.stringContaining('missing runtime shell file: electron/preload.cjs'))
  })

  it('rejects a newly added runtime shell file', () => {
    expect(findElectronShellFileApprovalViolations({
      ...runtimeSources,
      'electron/unreviewed.cjs': Buffer.from("'use strict'\n"),
    }, trackedApproval)).toContainEqual(expect.stringContaining('unapproved runtime shell file: electron/unreviewed.cjs'))
  })

  it('rejects a runtime path replacement', () => {
    const replacedSources = { ...runtimeSources }
    replacedSources['electron/replacement.cjs'] = replacedSources['electron/main.cjs']
    delete replacedSources['electron/main.cjs']

    const violations = findElectronShellFileApprovalViolations(replacedSources, trackedApproval)
    expect(violations).toContainEqual(expect.stringContaining('missing runtime shell file: electron/main.cjs'))
    expect(violations).toContainEqual(expect.stringContaining('unapproved runtime shell file: electron/replacement.cjs'))
  })

  it.each([
    ['null manifest', null],
    ['wrong format', { ...trackedApproval, format: 'unknown' }],
    ['non-array files', { ...trackedApproval, files: {} }],
    ['extra manifest key', { ...trackedApproval, generatedAt: 'now' }],
    ['duplicate path', {
      ...trackedApproval,
      files: [trackedApproval.files[0], ...trackedApproval.files],
    }],
    ['invalid hash', {
      ...trackedApproval,
      files: trackedApproval.files.map((entry: { path: string; sha256: string }, index: number) => (
        index === 0 ? { ...entry, sha256: 'not-a-sha256' } : entry
      )),
    }],
    ['replaced manifest path', {
      ...trackedApproval,
      files: trackedApproval.files.map((entry: { path: string; sha256: string }, index: number) => (
        index === 0 ? { ...entry, path: 'electron/replacement.cjs' } : entry
      )),
    }],
  ])('rejects manifest anomaly: %s', (_caseName, manifest) => {
    expect(findElectronShellFileApprovalViolations(runtimeSources, manifest))
      .toContainEqual(expect.stringContaining('approval manifest'))
  })

  it.each([
    ['invalid JSON', '{'],
    ['non-canonical whitespace', `${trackedApprovalText}\n`],
    ['duplicate JSON key', trackedApprovalText.replace(
      '"format": "leke-picker-electron-shell-file-approval-v1",',
      '"format": "leke-picker-electron-shell-file-approval-v1",\n  "format": "leke-picker-electron-shell-file-approval-v1",',
    )],
  ])('rejects serialized approval anomaly: %s', (_caseName, approvalText) => {
    expect(inspectElectronShellApprovalManifestText(approvalText).violations)
      .toContainEqual(expect.stringContaining('approval manifest'))
  })

  it('accepts only the tracked canonical serialized approval', () => {
    expect(inspectElectronShellApprovalManifestText(trackedApprovalText)).toEqual({
      manifest: trackedApproval,
      violations: [],
    })
  })

  it('generates the tracked approval deterministically without writing it', () => {
    const reversedSources = Object.fromEntries(Object.entries(runtimeSources).reverse())
    const expectedManifest = createElectronShellApprovalManifest(runtimeSources)

    expect(createElectronShellApprovalManifest(reversedSources)).toEqual(expectedManifest)
    expect(serializeElectronShellApprovalManifest(expectedManifest)).toBe(trackedApprovalText)
  })

  it('derives the exact runtime shell inventory from electron-builder configuration', () => {
    expect(getConfiguredElectronRuntimeShellPaths(packageMetadata)).toEqual(runtimePaths)
  })

  it('rejects replacement of the Electron main entrypoint path', () => {
    const configuredPaths = getConfiguredElectronRuntimeShellPaths({
      ...packageMetadata,
      main: 'electron/preload.cjs',
    })

    expect(configuredPaths).not.toEqual(runtimePaths)
  })

  it.each([
    ['extraMetadata.main', (metadata: Record<string, any>) => {
      metadata.build.extraMetadata = { main: 'electron/replacement.cjs' }
    }],
    ['directories.app', (metadata: Record<string, any>) => {
      metadata.build.directories.app = '../replacement-app'
    }],
    ['extends', (metadata: Record<string, any>) => {
      metadata.build.extends = './electron-builder.yml'
    }],
    ['beforePack hook', (metadata: Record<string, any>) => {
      metadata.build.beforePack = './scripts/beforePack.cjs'
    }],
    ['afterPack hook', (metadata: Record<string, any>) => {
      metadata.build.afterPack = './scripts/afterPack.cjs'
    }],
    ['afterSign hook', (metadata: Record<string, any>) => {
      metadata.build.afterSign = './scripts/afterSign.cjs'
    }],
    ['extraResources', (metadata: Record<string, any>) => {
      metadata.build.extraResources = ['replacement-shell/**']
    }],
  ])('rejects electron-builder config bypass: %s', (_caseName, mutate) => {
    const metadata = structuredClone(packageMetadata)
    mutate(metadata)

    expect(findElectronBuilderPreflightViolations(metadata, ['x64', 'unpacked']))
      .toContainEqual(expect.stringContaining('unapproved electron-builder configuration'))
  })

  it.each([
    ['--config', './electron-builder.yml'],
    ['x64', 'unpacked', '--config.directories.app=../replacement-app'],
    ['x64', 'unpacked', '--config.extraResources=../replacement-shell'],
  ])('rejects unapproved wrapper/CLI arguments: %s', (...cliArgs) => {
    expect(findElectronBuilderPreflightViolations(packageMetadata, cliArgs))
      .toContainEqual(expect.stringContaining('unapproved Electron build arguments'))
  })

  it.each([
    ['x64', 'unpacked'],
    ['ia32', 'unpacked'],
    ['x64', 'installer'],
    ['ia32', 'installer'],
  ])('accepts one fixed wrapper target: %s %s', (arch, mode) => {
    expect(findElectronBuilderPreflightViolations(packageMetadata, [arch, mode])).toEqual([])
  })

  it('does not expose authoritative Windows packaging through npm lifecycle scripts', () => {
    expect(Object.keys(packageMetadata.scripts).filter((scriptName) => (
      /^electron:(?:package|build):win7(?::|$)/u.test(scriptName)
    ))).toEqual([])
  })

  it.each([
    'electron:package:win7',
    'electron:package:win7:x64',
    'electron:package:win7:x86',
    'electron:build:win7:x64',
    'electron:build:win7:x86',
  ])('rejects reintroducing authoritative npm packaging entry: %s', (scriptName) => {
    const metadata = structuredClone(packageMetadata)
    metadata.scripts[scriptName] = 'node scripts/buildElectronWin7.cjs x64 unpacked'

    expect(findElectronBuilderPreflightViolations(metadata, ['x64', 'unpacked']))
      .toContainEqual(expect.stringContaining(`forbidden authoritative npm packaging script ${scriptName}`))
  })

  it.each([
    'prebuild',
    'postbuild',
    'predist:manifest',
    'postdist:manifest',
    'preelectron:package:win7:x64',
    'postelectron:package:win7:x86',
    'preelectron:build:win7:x64',
    'postelectron:policy',
    'preelectron:unreviewed',
  ])('rejects lifecycle hook that can mutate Electron build inputs: %s', (scriptName) => {
    const metadata = structuredClone(packageMetadata)
    metadata.scripts[scriptName] = 'node scripts/unreviewed-hook.cjs'

    expect(findElectronBuilderPreflightViolations(metadata, ['x64', 'unpacked']))
      .toContainEqual(expect.stringContaining(`forbidden npm lifecycle script ${scriptName}`))
  })

  it.each([
    ['added path', [...packageMetadata.build.files, 'electron/unreviewed.cjs']],
    ['missing path', packageMetadata.build.files.filter((entry: string) => entry !== 'electron/preload.cjs')],
    ['replacement path', packageMetadata.build.files.map((entry: string) => (
      entry === 'electron/main.cjs' ? 'electron/replacement.cjs' : entry
    ))],
    ['broad path', packageMetadata.build.files.map((entry: string) => (
      entry === 'electron/main.cjs' ? 'electron/**' : entry
    ))],
    ['negated approved path', [...packageMetadata.build.files, '!electron/preload.cjs']],
    ['repository-wide glob', [...packageMetadata.build.files, '**/*']],
    ['electron-builder FileSet', [...packageMetadata.build.files, { from: 'electron', to: 'electron' }]],
    ['duplicate runtime path', [...packageMetadata.build.files, 'electron/main.cjs']],
    ['reordered build files', [...packageMetadata.build.files].reverse()],
  ])('preserves an anomalous configured inventory for default-deny validation: %s', (_caseName, files) => {
    const configuredPaths = getConfiguredElectronRuntimeShellPaths({
      ...packageMetadata,
      build: { ...packageMetadata.build, files },
    })
    const configuredSources = Object.fromEntries(configuredPaths.map((runtimePath) => [
      runtimePath,
      runtimeSources[runtimePath] ?? Buffer.from('unapproved or unreadable runtime entry'),
    ]))

    expect(configuredPaths).not.toEqual(runtimePaths)
    expect(findElectronShellFileApprovalViolations(configuredSources, trackedApproval)).not.toEqual([])
  })
})
