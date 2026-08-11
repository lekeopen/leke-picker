/// <reference types="node" />

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createCandidatePackage,
  stageContentAddressedFile,
  verifyCandidatePackage,
  verifyContentAddressedFile,
} from '../../scripts/contentAddressedCandidate.cjs'

describe('content-addressed Windows candidate files', () => {
  it('stages immutable bytes under their SHA even if the original path is replaced and restored', () => {
    const root = mkdtempSync(join(tmpdir(), 'leke-candidate-stage-'))
    const originalPath = join(root, 'original.exe')
    const replacementPath = join(root, 'replacement.exe')
    const stagingRoot = join(root, 'staging')
    let stagedPath: string | undefined
    writeFileSync(originalPath, 'installer bytes\n')
    try {
      const staged = stageContentAddressedFile({
        sourcePath: originalPath,
        stagingRoot,
        filename: 'installer.exe',
        label: 'Installer',
      })
      stagedPath = staged.path

      writeFileSync(replacementPath, 'temporary replacement')
      renameSync(originalPath, join(root, 'saved-original.exe'))
      renameSync(replacementPath, originalPath)
      rmSync(originalPath)
      renameSync(join(root, 'saved-original.exe'), originalPath)

      expect(staged).toMatchObject({
        bytes: 16,
        sha256: '8ebefffc1c2d7bc25ac5b5031fb4b7058ad7bbbbdeadd4dafb1e01491683713a',
      })
      expect(basename(dirname(staged.path))).toBe(
        'sha256-8ebefffc1c2d7bc25ac5b5031fb4b7058ad7bbbbdeadd4dafb1e01491683713a',
      )
      expect(basename(staged.path)).toBe('installer.exe')
      expect(readFileSync(staged.path, 'utf8')).toBe('installer bytes\n')
      expect(() => stageContentAddressedFile({
        sourcePath: originalPath,
        stagingRoot,
        filename: 'installer.exe',
        label: 'Installer',
      })).toThrow(/already exists/i)
      expect(readFileSync(staged.path, 'utf8')).toBe('installer bytes\n')
    } finally {
      if (stagedPath) chmodSync(dirname(stagedPath), 0o700)
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a staging root whose parent chain is not made only of real directories', () => {
    const root = mkdtempSync(join(tmpdir(), 'leke-candidate-stage-root-'))
    const sourcePath = join(root, 'original.exe')
    const invalidParent = join(root, 'not-a-directory')
    writeFileSync(sourcePath, 'installer bytes\n')
    writeFileSync(invalidParent, 'blocking file')
    try {
      expect(() => stageContentAddressedFile({
        sourcePath,
        stagingRoot: join(invalidParent, 'staging'),
        filename: 'installer.exe',
        label: 'Installer',
      })).toThrow(/real directory/i)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not create a missing staging root while revalidating a recorded file', () => {
    const root = mkdtempSync(join(tmpdir(), 'leke-candidate-stage-verify-'))
    const stagingRoot = join(root, 'missing-staging')
    const sha256 = '8ebefffc1c2d7bc25ac5b5031fb4b7058ad7bbbbdeadd4dafb1e01491683713a'
    try {
      expect(() => verifyContentAddressedFile({
        path: join(stagingRoot, `sha256-${sha256}`, 'installer.exe'),
        bytes: 16,
        sha256,
      }, stagingRoot, 'installer.exe', 'Installer')).toThrow()
      expect(existsSync(stagingRoot)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a symlink or Windows junction in place of the recorded SHA directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'leke-candidate-stage-link-'))
    const sourcePath = join(root, 'original.exe')
    const stagingRoot = join(root, 'staging')
    const savedDirectory = join(root, 'saved-sha-directory')
    writeFileSync(sourcePath, 'installer bytes\n')
    let stagedDirectory: string | undefined
    try {
      const staged = stageContentAddressedFile({
        sourcePath,
        stagingRoot,
        filename: 'installer.exe',
        label: 'Installer',
      })
      stagedDirectory = dirname(staged.path)
      chmodSync(stagedDirectory, 0o700)
      renameSync(stagedDirectory, savedDirectory)
      symlinkSync(
        savedDirectory,
        stagedDirectory,
        process.platform === 'win32' ? 'junction' : 'dir',
      )

      expect(() => verifyContentAddressedFile(
        staged,
        stagingRoot,
        'installer.exe',
        'Installer',
      )).toThrow(/real directory|link|reparse/i)
    } finally {
      if (existsSync(savedDirectory)) chmodSync(savedDirectory, 0o700)
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('single content-addressed Windows candidate package', () => {
  it('packages exactly installer, evidence, verification and a non-self-referential manifest', () => {
    const fixture = createPackageFixture()
    try {
      const candidate = createCandidatePackage({
        installerPath: fixture.installerPath,
        evidencePath: fixture.evidencePath,
        verificationPath: fixture.verificationPath,
        buildRoot: fixture.buildRoot,
        packageRoot: fixture.packageRoot,
      })

      expect(candidate.bundleHash).toBe(
        'd8b494224309afdedd12c7ea045bcadd9ea89b57b40b8cc53e2137c69e50876f',
      )
      expect(basename(candidate.path)).toBe(
        'leke-picker-modern-x64-d8b494224309afdedd12c7ea045bcadd9ea89b57b40b8cc53e2137c69e50876f.tgz',
      )
      expect(verifyCandidatePackage(candidate.path)).toMatchObject({
        path: candidate.path,
        bundleHash: candidate.bundleHash,
        files: [
          { path: 'evidence.json', bytes: 15 },
          { path: 'installer.exe', bytes: 16 },
          { path: 'verification.json', bytes: 19 },
        ],
      })
    } finally {
      fixture.cleanup()
    }
  })

  it('fails upload verification if the completed package is replaced', () => {
    const fixture = createPackageFixture()
    try {
      const candidate = createCandidatePackage({
        installerPath: fixture.installerPath,
        evidencePath: fixture.evidencePath,
        verificationPath: fixture.verificationPath,
        buildRoot: fixture.buildRoot,
        packageRoot: fixture.packageRoot,
      })
      chmodSync(candidate.path, 0o600)
      writeFileSync(candidate.path, 'replacement archive')

      expect(() => verifyCandidatePackage(candidate.path)).toThrow(/candidate package/i)
    } finally {
      fixture.cleanup()
    }
  })

  it('rejects a duplicate package without deleting the already completed archive', () => {
    const fixture = createPackageFixture()
    try {
      const candidate = createCandidatePackage({
        installerPath: fixture.installerPath,
        evidencePath: fixture.evidencePath,
        verificationPath: fixture.verificationPath,
        buildRoot: fixture.buildRoot,
        packageRoot: fixture.packageRoot,
      })
      rmSync(join(fixture.buildRoot, `sha256-${candidate.bundleHash}`), {
        recursive: true,
        force: true,
      })

      expect(() => createCandidatePackage({
        installerPath: fixture.installerPath,
        evidencePath: fixture.evidencePath,
        verificationPath: fixture.verificationPath,
        buildRoot: fixture.buildRoot,
        packageRoot: fixture.packageRoot,
      })).toThrow(/already exists/i)
      expect(verifyCandidatePackage(candidate.path).bundleHash).toBe(candidate.bundleHash)
    } finally {
      fixture.cleanup()
    }
  })
})

function createPackageFixture() {
  const root = mkdtempSync(join(tmpdir(), 'leke-candidate-package-'))
  const installerPath = join(root, 'installer.exe')
  const evidencePath = join(root, 'evidence.json')
  const verificationPath = join(root, 'verification.json')
  const buildRoot = join(root, 'build')
  const packageRoot = join(root, 'packages')
  mkdirSync(root, { recursive: true })
  writeFileSync(installerPath, 'installer bytes\n')
  writeFileSync(evidencePath, '{"evidence":1}\n')
  writeFileSync(verificationPath, '{"verification":1}\n')
  return {
    installerPath,
    evidencePath,
    verificationPath,
    buildRoot,
    packageRoot,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}
