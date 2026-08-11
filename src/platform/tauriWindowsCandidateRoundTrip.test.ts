/// <reference types="node" />

import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createCanonicalDistManifest } from '../../scripts/canonicalDistManifest.cjs'
import {
  createCandidatePackage,
  verifyCandidatePackage,
} from '../../scripts/contentAddressedCandidate.cjs'
import { serializeCandidateEvidence } from '../../scripts/createWindowsCandidateEvidence.cjs'
import {
  createCandidateEvidenceRecord,
  normalizeVerificationRecord,
  verifyPackagedCandidateRecords,
} from '../../scripts/verifyTauriWindowsCandidate.cjs'

const executableSha256 = 'a'.repeat(64)
const expectedExecutablePath = [
  'release',
  'tauri-candidate',
  'staging',
  'installed-executable',
  `sha256-${executableSha256}`,
  'application.exe',
].join('/')

describe('Tauri Windows candidate record round trip', () => {
  it('normalizes the generated audit path through evidence, package and upload record verification', () => {
    const root = mkdtempSync(join(tmpdir(), 'leke-tauri-round-trip-'))
    const distPath = join(root, 'dist')
    const installerPath = join(root, 'installer.exe')
    const evidencePath = join(root, 'evidence.json')
    const verificationPath = join(root, 'verification.json')
    try {
      mkdirSync(join(distPath, 'assets'), { recursive: true })
      writeFileSync(join(distPath, 'assets', 'app.js'), 'round-trip frontend')
      writeFileSync(join(distPath, 'index.html'), '<main>round trip</main>\n')
      const installerBytes = Buffer.from('round-trip installer\n')
      writeFileSync(installerPath, installerBytes)
      const manifest = createCanonicalDistManifest(distPath)
      const verification = normalizeVerificationRecord(createVerificationRecord({
        artifactSha256: createHash('sha256').update(installerBytes).digest('hex'),
        artifactBytes: installerBytes.length,
        embeddedManifest: manifest,
      }))
      const evidence = createCandidateEvidenceRecord(verification, manifest)
      writeFileSync(verificationPath, `${JSON.stringify(verification)}\n`)
      writeFileSync(evidencePath, serializeCandidateEvidence(evidence))

      const created = createCandidatePackage({
        installerPath,
        evidencePath,
        verificationPath,
        buildRoot: join(root, 'build'),
        packageRoot: join(root, 'packages'),
      })
      const uploaded = verifyPackagedCandidateRecords(verifyCandidatePackage(created.path))

      expect(uploaded.verification.installedExecutable.path).toBe(expectedExecutablePath)
      expect(uploaded.evidence.artifact).toEqual({
        bytes: installerBytes.length,
        sha256: createHash('sha256').update(installerBytes).digest('hex'),
      })
      expect(uploaded.evidence.packagedDist.sha256).toBe(manifest.sha256)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each([
    ['basename only', 'application.exe'],
    [
      'other root',
      `release/other-root/sha256-${executableSha256}/application.exe`,
    ],
    [
      'parent traversal',
      `release/tauri-candidate/staging/installed-executable/sha256-${executableSha256}/../application.exe`,
    ],
    ['separator variant', expectedExecutablePath.replaceAll('/', '\\')],
    [
      'hash directory mismatch',
      `release/tauri-candidate/staging/installed-executable/sha256-${'b'.repeat(64)}/application.exe`,
    ],
    [
      'filename mismatch',
      `release/tauri-candidate/staging/installed-executable/sha256-${executableSha256}/renamed.exe`,
    ],
  ])('rejects a %s installed executable record path', (_label, installedExecutablePath) => {
    expect(() => normalizeVerificationRecord(createVerificationRecord({
      installedExecutablePath,
    }))).toThrow(/installed executable/i)
  })
})

function createVerificationRecord(overrides: {
  installedExecutablePath?: string
  artifactSha256?: string
  artifactBytes?: number
  embeddedManifest?: ReturnType<typeof createCanonicalDistManifest>
} = {}) {
  const emptyManifestText = '{"format":"leke-picker-dist-manifest-v1","files":[]}\n'
  const embeddedManifest = overrides.embeddedManifest ?? {
    canonicalText: emptyManifestText,
    files: [],
    sha256: createHash('sha256').update(emptyManifestText).digest('hex'),
    totalBytes: 0,
  }
  const artifactSha256 = overrides.artifactSha256 ?? 'c'.repeat(64)
  return {
    schemaVersion: 1,
    method: 'nsis-silent-install+tauri-asset-resolver',
    artifact: {
      path: `release/tauri-candidate/staging/installer/sha256-${artifactSha256}/installer.exe`,
      bytes: overrides.artifactBytes ?? 1,
      sha256: artifactSha256,
    },
    commit: 'd'.repeat(40),
    version: '1.0.1',
    machine: '0x8664',
    architecture: 'x64',
    installedExecutable: {
      path: overrides.installedExecutablePath ?? expectedExecutablePath,
      bytes: 128,
      sha256: executableSha256,
      fileIdentity: {
        device: '1',
        inode: '2',
        mode: '3',
        links: '1',
        modified: '4',
        changed: '5',
        created: '6',
      },
    },
    embeddedManifest,
  }
}
