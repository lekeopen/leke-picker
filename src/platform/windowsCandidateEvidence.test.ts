/// <reference types="node" />

import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { serializeCandidateEvidence } from '../../scripts/createWindowsCandidateEvidence.cjs'
import type { CandidateEvidence } from '../../scripts/createWindowsCandidateEvidence.cjs'

describe('Windows candidate evidence', () => {
  it('rejects a missing installer', () => {
    const fixture = createFixture()
    try {
      expect(() => createEvidence(fixture, {
        artifactPath: join(fixture.dataRoot, 'missing-installer.exe'),
      })).toThrow(/installer.*missing/i)
    } finally {
      fixture.cleanup()
    }
  })

  it('records matching source and packaged dist manifests with an installer hash', () => {
    const fixture = createFixture()
    try {
      const evidence = createEvidence(fixture)

      expect(evidence.sourceDist.sha256).toBe(evidence.packagedDist.sha256)
      expect(evidence.artifact.sha256).toMatch(/^[a-f0-9]{64}$/)
      expect(evidence.target).toBe('win7-x64')
      expect(evidence.schemaVersion).toBe(1)
    } finally {
      fixture.cleanup()
    }
  })

  it('rejects an unknown target before creating evidence', () => {
    const fixture = createFixture()
    try {
      expect(() => createEvidence(fixture, { target: 'windows-98' })).toThrow(/unknown target/i)
    } finally {
      fixture.cleanup()
    }
  })

  it('rejects a dirty tracked worktree even when a caller supplies a forged Git runner', () => {
    const fixture = createFixture()
    try {
      appendFileSync(join(fixture.repositoryRoot, 'package.json'), '\n')
      const assertionScript = join(fixture.repositoryRoot, 'assert-public-api.cjs')
      writeFileSync(assertionScript, [
        "'use strict'",
        "const { createCandidateEvidence } = require('./scripts/createWindowsCandidateEvidence.cjs')",
        "createCandidateEvidence(JSON.parse(process.env.CANDIDATE_EVIDENCE_INPUT), (argumentsList) => argumentsList[0] === 'status' ? '' : '0000000000000000000000000000000000000000\\n')",
      ].join('\n'))

      const result = spawnSync(process.execPath, [assertionScript], {
        cwd: fixture.repositoryRoot,
        encoding: 'utf8',
        env: {
          ...process.env,
          CANDIDATE_EVIDENCE_INPUT: JSON.stringify(createInput(fixture)),
        },
      })

      expect(result.status).toBe(1)
      expect(result.stderr).toMatch(/tracked worktree is dirty/i)
    } finally {
      fixture.cleanup()
    }
  })

  it.each(['sourceDistPath', 'extractedDistPath'] as const)(
    'rejects a symbolic-link or non-directory %s',
    (property) => {
      const fixture = createFixture()
      try {
        const linkPath = join(fixture.dataRoot, `${property}-link`)
        createDirectoryLink(fixture[property], linkPath)

        expect(() => createEvidence(fixture, { [property]: linkPath })).toThrow(
          /dist manifest root must be a real directory, not a link/i,
        )
        expect(() => createEvidence(fixture, { [property]: fixture.installerPath })).toThrow(
          /dist manifest root must be a real directory, not a link/i,
        )
      } finally {
        fixture.cleanup()
      }
    },
  )

  it('rejects an installer symbolic link and non-regular installer', () => {
    const fixture = createFixture()
    try {
      const installerLink = join(fixture.dataRoot, 'installer-link.exe')
      const installerDirectory = join(fixture.dataRoot, 'installer-directory.exe')
      mkdirSync(installerDirectory)
      if (process.platform === 'win32') {
        const linkTarget = join(fixture.dataRoot, 'installer-junction-target')
        mkdirSync(linkTarget)
        createDirectoryLink(linkTarget, installerLink)
      } else {
        symlinkSync(fixture.installerPath, installerLink)
      }

      expect(() => createEvidence(fixture, { artifactPath: installerLink })).toThrow(/installer.*link/i)
      expect(() => createEvidence(fixture, { artifactPath: installerDirectory })).toThrow(/installer.*regular file/i)
    } finally {
      fixture.cleanup()
    }
  })

  it('rejects mismatched packaged dist files', () => {
    const fixture = createFixture()
    try {
      writeFileSync(join(fixture.extractedDistPath, 'assets', 'app.js'), 'changed')

      expect(() => createEvidence(fixture)).toThrow('Packaged canonical dist does not match source dist')
    } finally {
      fixture.cleanup()
    }
  })

  it.each(
    (process.platform === 'win32'
      ? ['junction', 'directory']
      : ['link', 'directory', 'pipe']) as Array<'junction' | 'link' | 'directory' | 'pipe'>,
  )(
    'rejects an existing %s evidence output path',
    (kind) => {
      const fixture = createFixture()
      try {
        const outputPath = join(fixture.dataRoot, `candidate-evidence-${kind}.json`)
        if (kind === 'link') symlinkSync(fixture.installerPath, outputPath)
        if (kind === 'junction') {
          const linkTarget = join(fixture.dataRoot, 'evidence-junction-target')
          mkdirSync(linkTarget)
          createDirectoryLink(linkTarget, outputPath)
        }
        if (kind === 'directory') mkdirSync(outputPath)
        if (kind === 'pipe') execFileSync('mkfifo', [outputPath])

        expect(() => createEvidence(fixture, { outputPath })).toThrow(
          /evidence output must be a regular file path, not a link/i,
        )
      } finally {
        fixture.cleanup()
      }
    },
  )

  it('writes canonical JSON with a terminal newline', () => {
    const fixture = createFixture()
    try {
      const outputPath = join(fixture.dataRoot, 'candidate-evidence.json')
      const evidence = createEvidence(fixture, { outputPath })
      const serialized = serializeCandidateEvidence(evidence)

      expect(readFileSync(outputPath, 'utf8')).toBe(serialized)
      expect(serialized).toMatch(/^\{.*\}\n$/s)
    } finally {
      fixture.cleanup()
    }
  })

  it('serializes equivalent nested object key orders to identical bytes', () => {
    const fixture = createFixture()
    try {
      const evidence = createEvidence(fixture)
      const reordered: CandidateEvidence = {
        packagedDist: reorderManifest(evidence.packagedDist),
        artifact: { sha256: evidence.artifact.sha256, bytes: evidence.artifact.bytes },
        version: evidence.version,
        sourceDist: reorderManifest(evidence.sourceDist),
        commit: evidence.commit,
        target: evidence.target,
        schemaVersion: evidence.schemaVersion,
      }

      expect(serializeCandidateEvidence(reordered)).toBe(serializeCandidateEvidence(evidence))
    } finally {
      fixture.cleanup()
    }
  })

  it('rejects an extra nested evidence field', () => {
    const fixture = createFixture()
    try {
      const evidence = createEvidence(fixture)

      expect(() => serializeCandidateEvidence({
        ...evidence,
        artifact: { ...evidence.artifact, injected: true } as never,
      })).toThrow(/artifact must contain exactly/i)
    } finally {
      fixture.cleanup()
    }
  })

  it('rejects manifest records that are not sorted by canonical path', () => {
    const fixture = createFixture()
    try {
      const evidence = createEvidence(fixture)
      const files = [...evidence.sourceDist.files].reverse()
      const canonicalText = `${JSON.stringify({
        format: 'leke-picker-dist-manifest-v1',
        files,
      })}\n`
      const nonCanonicalManifest = {
        canonicalText,
        files,
        sha256: evidence.sourceDist.sha256,
        totalBytes: evidence.sourceDist.totalBytes,
      }

      expect(() => serializeCandidateEvidence({
        ...evidence,
        sourceDist: nonCanonicalManifest,
        packagedDist: nonCanonicalManifest,
      })).toThrow(/non-canonical file ordering/i)
    } finally {
      fixture.cleanup()
    }
  })
})

function createFixture() {
  const repositoryRoot = mkdtempSync(join(tmpdir(), 'leke-candidate-repository-'))
  const dataRoot = mkdtempSync(join(tmpdir(), 'leke-candidate-data-'))
  const scriptsPath = join(repositoryRoot, 'scripts')
  const sourceDistPath = join(dataRoot, 'source-dist')
  const extractedDistPath = join(dataRoot, 'extracted-dist')
  const installerPath = join(dataRoot, '乐可点名-Win7-x64-Offline.exe')

  mkdirSync(scriptsPath)
  cpSync(resolve('scripts/createWindowsCandidateEvidence.cjs'), join(scriptsPath, 'createWindowsCandidateEvidence.cjs'))
  cpSync(resolve('scripts/canonicalDistManifest.cjs'), join(scriptsPath, 'canonicalDistManifest.cjs'))
  writeFileSync(join(repositoryRoot, 'package.json'), JSON.stringify({ version: '1.0.1' }))
  for (const distPath of [sourceDistPath, extractedDistPath]) {
    mkdirSync(join(distPath, 'assets'), { recursive: true })
    writeFileSync(join(distPath, 'assets', 'app.js'), 'same packaged frontend')
    writeFileSync(join(distPath, 'index.html'), '<div id="root"></div>\n')
  }
  writeFileSync(installerPath, 'Windows installer fixture')
  execFileSync('git', ['init', '--quiet'], { cwd: repositoryRoot })
  execFileSync('git', ['add', '.'], { cwd: repositoryRoot })
  execFileSync('git', [
    '-c', 'user.name=Candidate Evidence Test',
    '-c', 'user.email=candidate-evidence@example.test',
    'commit', '--quiet', '-m', 'fixture',
  ], { cwd: repositoryRoot })

  return {
    repositoryRoot,
    dataRoot,
    installerPath,
    sourceDistPath,
    extractedDistPath,
    scriptPath: join(scriptsPath, 'createWindowsCandidateEvidence.cjs'),
    cleanup: () => {
      rmSync(repositoryRoot, { recursive: true, force: true })
      rmSync(dataRoot, { recursive: true, force: true })
    },
  }
}

function createDirectoryLink(target: string, linkPath: string): void {
  if (process.platform === 'win32') {
    symlinkSync(target, linkPath, 'junction')
    return
  }
  symlinkSync(target, linkPath)
}

function createInput(fixture: ReturnType<typeof createFixture>) {
  return {
    artifactPath: fixture.installerPath,
    target: 'win7-x64',
    sourceDistPath: fixture.sourceDistPath,
    extractedDistPath: fixture.extractedDistPath,
  }
}

function createEvidence(
  fixture: ReturnType<typeof createFixture>,
  overrides: Partial<ReturnType<typeof createInput>> & { outputPath?: string } = {},
): CandidateEvidence {
  const outputPath = overrides.outputPath ?? join(fixture.dataRoot, 'candidate-evidence.json')
  const input = { ...createInput(fixture), ...overrides }
  const result = spawnSync(process.execPath, [
    fixture.scriptPath,
    input.artifactPath,
    input.target,
    input.sourceDistPath,
    input.extractedDistPath,
    outputPath,
  ], {
    cwd: fixture.repositoryRoot,
    encoding: 'utf8',
  })
  if (result.status !== 0) throw new Error(result.stderr)
  return JSON.parse(readFileSync(outputPath, 'utf8'))
}

function reorderManifest(manifest: CandidateEvidence['sourceDist']): CandidateEvidence['sourceDist'] {
  return {
    totalBytes: manifest.totalBytes,
    sha256: manifest.sha256,
    files: manifest.files.map((file) => ({
      sha256: file.sha256,
      path: file.path,
      bytes: file.bytes,
    })),
    canonicalText: manifest.canonicalText,
  }
}
