/// <reference types="node" />

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createDirectProductionBuildCommands,
  createElectronBuilderPlan,
  findExactInstallerArtifact,
  invalidateInstallerEvidenceForCli,
  runElectronInstallerCandidate,
  runElectronBuildPrepackage,
} from '../../scripts/buildElectronWin7.cjs'

const packageMetadata = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))

describe('Electron Windows build wrapper', () => {
  it('runs the fixed production build only through direct Node child processes', () => {
    const reviewedProject = resolve('/reviewed/project')
    const reviewedNodeModules = join(resolve('/reviewed'), 'node_modules')
    const resolvedModules: Record<string, string> = {
      'typescript/bin/tsc': join(reviewedNodeModules, 'typescript', 'bin', 'tsc'),
      'vite/package.json': join(reviewedNodeModules, 'vite', 'package.json'),
    }

    expect(createDirectProductionBuildCommands(reviewedProject, (specifier) => (
      resolvedModules[specifier]
    ))).toEqual([
      {
        label: 'desktop version policy',
        args: [join(reviewedProject, 'scripts', 'verifyDesktopVersions.cjs')],
      },
      {
        label: 'TypeScript build',
        args: [join(reviewedNodeModules, 'typescript', 'bin', 'tsc'), '-b'],
      },
      {
        label: 'Vite production build',
        args: [join(reviewedNodeModules, 'vite', 'bin', 'vite.js'), 'build'],
      },
      {
        label: 'dist and shell verification',
        args: [join(reviewedProject, 'electron', 'verifyDist.cjs')],
      },
    ])
  })

  it.each([
    ['x64', '乐可点名-Win7-x64-Offline.exe'],
    ['ia32', '乐可点名-Win7-x86-Offline.exe'],
  ])('uses an explicit public architecture label for %s installer', (arch, expectedName) => {
    const plan = createElectronBuilderPlan(packageMetadata, [arch, 'installer'])

    expect(plan.artifactName).toBe(expectedName)
    expect(plan.builderArgs).toContain('nsis')
    expect(plan.environment.LEKE_PICKER_WINDOWS_ARCH).toBe(arch === 'ia32' ? 'x86' : 'x64')
    expect(plan.builderArgs).not.toContain(expect.stringContaining('--config'))
  })

  it('rejects a missing exact installer instead of accepting another output file', () => {
    const outputDirectory = mkdtempSync(join(tmpdir(), 'leke-installer-output-'))
    try {
      writeFileSync(join(outputDirectory, 'unrelated.exe'), 'not the candidate')

      expect(() => findExactInstallerArtifact(outputDirectory, '乐可点名-Win7-x64-Offline.exe'))
        .toThrow(/expected installer is missing/i)
    } finally {
      rmSync(outputDirectory, { recursive: true, force: true })
    }
  })

  it('rejects duplicate exact installer names anywhere in the builder output', () => {
    const outputDirectory = mkdtempSync(join(tmpdir(), 'leke-installer-output-'))
    const artifactName = '乐可点名-Win7-x64-Offline.exe'
    try {
      writeFileSync(join(outputDirectory, artifactName), 'candidate')
      mkdirSync(join(outputDirectory, 'stale'), { recursive: true })
      writeFileSync(join(outputDirectory, 'stale', artifactName), 'stale candidate')

      expect(() => findExactInstallerArtifact(outputDirectory, artifactName))
        .toThrow(/expected installer is not unique/i)
    } finally {
      rmSync(outputDirectory, { recursive: true, force: true })
    }
  })

  it.each([
    ['shell approval', () => {
      throw new Error('packaged shell approval failed')
    }],
    ['canonical dist consistency', undefined],
  ])('does not write evidence when %s verification fails', (_label, shellFailure) => {
    const outputDirectory = mkdtempSync(join(tmpdir(), 'leke-installer-output-'))
    const artifactName = '乐可点名-Win7-x64-Offline.exe'
    const evidencePath = join(outputDirectory, 'candidate-evidence.json')
    writeFileSync(join(outputDirectory, artifactName), 'candidate')
    try {
      expect(() => runElectronInstallerCandidate({
        artifactName,
        evidencePath,
        outputDirectory,
        packageDirectory: join(outputDirectory, 'win-unpacked'),
        sourceDistManifest: { sha256: 'source-dist' },
        sourceDistPath: join(outputDirectory, 'dist'),
        target: 'win7-x64',
      }, {
        createCandidateEvidence() {
          throw new Error('evidence must not be created')
        },
        createDistManifest() {
          return { sha256: 'different-packaged-dist' }
        },
        extractPackagedDist() {},
        verifyPayloadArchitecture() {},
        verifyPackagedShell: shellFailure ?? (() => {}),
        writeEvidenceAtomically() {
          writeFileSync(evidencePath, 'must not write')
        },
      })).toThrow(shellFailure ? /shell approval failed/i : /canonical dist does not match/i)
      expect(existsSync(evidencePath)).toBe(false)
    } finally {
      rmSync(outputDirectory, { recursive: true, force: true })
    }
  })

  it.each([
    ['builder', (_fixture: ReturnType<typeof createEvidenceFixture>) => runElectronBuildPrepackage({
      cliArgs: ['x64', 'installer'],
      packageMetadata,
      runBuildPipeline() {
        throw new Error('builder failed')
      },
      readPackageMetadata: () => packageMetadata,
      verifySourceApproval() {},
      createDistManifest() {
        throw new Error('must not reach manifest')
      },
    })],
    ['post-package shell', (fixture: ReturnType<typeof createEvidenceFixture>) => runCandidateFailure(fixture, {
      verifyPackagedShell() {
        throw new Error('shell failed')
      },
    })],
    ['payload PE', (fixture: ReturnType<typeof createEvidenceFixture>) => runCandidateFailure(fixture, {
      verifyPayloadArchitecture() {
        throw new Error('PE failed')
      },
    })],
    ['canonical dist', (fixture: ReturnType<typeof createEvidenceFixture>) => runCandidateFailure(fixture, {
      createDistManifest() {
        return { sha256: 'mismatched-dist' }
      },
    })],
  ])('invalidates only x64 evidence before a %s failure', (_stage, failBuild) => {
    const fixture = createEvidenceFixture()
    try {
      const invalidation = invalidateInstallerEvidenceForCli(['x64', 'installer'], fixture.root)
      if (invalidation === null) throw new Error('installer evidence must be established')
      const { evidencePath } = invalidation

      expect(evidencePath).toBe(fixture.x64EvidencePath)
      expect(existsSync(fixture.x64EvidencePath)).toBe(false)
      expect(JSON.parse(readFileSync(fixture.x86EvidencePath, 'utf8')).target).toBe('win7-ia32')
      expect(() => failBuild(fixture)).toThrow()
      expect(existsSync(fixture.x64EvidencePath)).toBe(false)
      expect(JSON.parse(readFileSync(fixture.x86EvidencePath, 'utf8')).target).toBe('win7-ia32')
    } finally {
      fixture.cleanup()
    }
  })

  it.each(
    (process.platform === 'win32'
      ? ['junction', 'directory']
      : ['symlink', 'directory', 'pipe']) as Array<'junction' | 'symlink' | 'directory' | 'pipe'>,
  )(
    'refuses unsafe existing installer evidence %s',
    (kind) => {
      const fixture = createEvidenceFixture()
      try {
        rmSync(fixture.x64EvidencePath)
        if (kind === 'symlink') symlinkSync(fixture.x86EvidencePath, fixture.x64EvidencePath)
        if (kind === 'junction') {
          const junctionTarget = join(fixture.root, 'unsafe-evidence-junction-target')
          mkdirSync(junctionTarget)
          symlinkSync(junctionTarget, fixture.x64EvidencePath, 'junction')
        }
        if (kind === 'directory') mkdirSync(fixture.x64EvidencePath)
        if (kind === 'pipe') execFileSync('mkfifo', [fixture.x64EvidencePath])

        expect(() => invalidateInstallerEvidenceForCli(['x64', 'installer'], fixture.root))
          .toThrow(/existing candidate evidence must be a regular non-link file/i)
        expect(existsSync(fixture.x86EvidencePath)).toBe(true)
      } finally {
        fixture.cleanup()
      }
    },
  )

  it('runs direct build between initial policy and final source/dist approval', () => {
    const events: string[] = []
    const result = runElectronBuildPrepackage({
      cliArgs: ['x64', 'unpacked'],
      packageMetadata,
      runBuildPipeline() {
        events.push('build:direct')
      },
      readPackageMetadata() {
        events.push('package:reload')
        return packageMetadata
      },
      verifySourceApproval() {
        events.push('source:approve')
      },
      createDistManifest() {
        events.push('dist:manifest')
        return { sha256: 'test', files: [], totalBytes: 0, canonicalText: '' }
      },
    })

    expect(events).toEqual([
      'source:approve',
      'build:direct',
      'package:reload',
      'source:approve',
      'dist:manifest',
    ])
    expect(result.distManifest.sha256).toBe('test')
  })

  it('fails after rebuild when package metadata gained a lifecycle hook', () => {
    const mutated = structuredClone(packageMetadata)
    mutated.scripts.postbuild = 'node scripts/unreviewed-hook.cjs'

    expect(() => runElectronBuildPrepackage({
      cliArgs: ['x64', 'unpacked'],
      packageMetadata,
      runBuildPipeline() {},
      readPackageMetadata: () => mutated,
      verifySourceApproval() {},
      createDistManifest() {
        throw new Error('must not reach dist approval')
      },
    })).toThrow('forbidden npm lifecycle script postbuild')
  })
})

function createEvidenceFixture() {
  const root = mkdtempSync(join(tmpdir(), 'leke-installer-evidence-'))
  const outputDirectory = join(root, 'release', 'windows')
  const evidenceDirectory = join(outputDirectory, 'candidate-evidence')
  const x64EvidencePath = join(evidenceDirectory, 'win7-x64.json')
  const x86EvidencePath = join(evidenceDirectory, 'win7-ia32.json')
  mkdirSync(evidenceDirectory, { recursive: true })
  writeFileSync(x64EvidencePath, createValidEvidence('win7-x64'))
  writeFileSync(x86EvidencePath, createValidEvidence('win7-ia32'))
  writeFileSync(join(outputDirectory, '乐可点名-Win7-x64-Offline.exe'), 'candidate')
  return {
    root,
    outputDirectory,
    x64EvidencePath,
    x86EvidencePath,
    cleanup() {
      rmSync(root, { recursive: true, force: true })
    },
  }
}

function runCandidateFailure(
  fixture: ReturnType<typeof createEvidenceFixture>,
  dependencies: Record<string, () => unknown>,
) {
  return runElectronInstallerCandidate({
    architecture: 'x64',
    artifactName: '乐可点名-Win7-x64-Offline.exe',
    evidencePath: fixture.x64EvidencePath,
    outputDirectory: fixture.outputDirectory,
    packageDirectory: join(fixture.outputDirectory, 'win-unpacked'),
    sourceDistManifest: { sha256: 'source-dist' },
    sourceDistPath: join(fixture.root, 'dist'),
    target: 'win7-x64',
  }, {
    createCandidateEvidence() {
      throw new Error('evidence must not be created')
    },
    createDistManifest() {
      return { sha256: 'source-dist' }
    },
    extractPackagedDist() {},
    verifyPackagedShell() {},
    verifyPayloadArchitecture() {},
    writeEvidenceAtomically() {
      throw new Error('evidence must not be written')
    },
    ...dependencies,
  })
}

function createValidEvidence(target: 'win7-x64' | 'win7-ia32') {
  const canonicalText = '{"format":"leke-picker-dist-manifest-v1","files":[]}\n'
  const manifest = {
    canonicalText,
    files: [],
    sha256: createHash('sha256').update(canonicalText).digest('hex'),
    totalBytes: 0,
  }
  return `${JSON.stringify({
    schemaVersion: 1,
    target,
    commit: '0'.repeat(40),
    version: '1.0.1',
    artifact: { bytes: 1, sha256: '1'.repeat(64) },
    sourceDist: manifest,
    packagedDist: manifest,
  })}\n`
}
