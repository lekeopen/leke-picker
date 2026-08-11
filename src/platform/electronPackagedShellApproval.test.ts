/// <reference types="node" />

import { createPackage, extractAll, uncache } from '@electron/asar'
import { createRequire } from 'node:module'
import {
  afterEach,
  describe,
  expect,
  it,
} from 'vitest'
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { finished } from 'node:stream/promises'
import {
  extractPackagedElectronDist,
  verifyPackagedElectronPayloadArchitecture,
  verifyPackagedElectronShell,
} from '../../electron/packagedShellApproval.cjs'

const runtimePaths = [
  'electron/main.cjs',
  'electron/mainRuntime.cjs',
  'electron/preload.cjs',
  'electron/securityPolicy.cjs',
]
const approvalManifest = JSON.parse(readFileSync(resolve('electron/shell-file-approval.json'), 'utf8'))
const temporaryRoots: string[] = []
const asarModule = createRequire(import.meta.url)('@electron/asar') as typeof import('@electron/asar')

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function createPackagedFixture(
  mutateSource?: (sourceRoot: string) => void,
) {
  const root = mkdtempSync(join(tmpdir(), 'leke-packaged-shell-test-'))
  temporaryRoots.push(root)
  const sourceRoot = join(root, 'source')
  const packageDirectory = join(root, 'win-unpacked')
  const resourcesDirectory = join(packageDirectory, 'resources')
  mkdirSync(join(sourceRoot, 'electron'), { recursive: true })
  mkdirSync(resourcesDirectory, { recursive: true })
  writeFileSync(join(sourceRoot, 'package.json'), JSON.stringify({
    name: 'leke-picker-packaged-shell-fixture',
    version: '1.0.1',
    main: 'electron/main.cjs',
  }))
  mkdirSync(join(sourceRoot, 'dist', 'assets'), { recursive: true })
  writeFileSync(join(sourceRoot, 'dist', 'index.html'), '<div id="root"></div>\n')
  writeFileSync(join(sourceRoot, 'dist', 'assets', 'app.js'), 'packaged frontend')
  for (const runtimePath of runtimePaths) {
    const destination = join(sourceRoot, ...runtimePath.split('/'))
    mkdirSync(dirname(destination), { recursive: true })
    cpSync(resolve(runtimePath), destination)
  }
  cpSync(resolve('electron/legacy-package.json'), join(sourceRoot, 'electron/legacy-package.json'))
  mutateSource?.(sourceRoot)
  await createAsar(sourceRoot, join(resourcesDirectory, 'app.asar'))
  writePortableExecutable(join(packageDirectory, '乐可点名.exe'), 0x8664)
  return { packageDirectory, root }
}

describe.sequential('packaged Electron shell approval', () => {
  it('preserves Windows ASAR lookup paths while emitting canonical dist paths', async () => {
    const { packageDirectory, root } = await createPackagedFixture()
    const extractedDist = join(root, 'windows-extracted-dist')
    const adapter = createWindowsAsarAdapter()

    await withPatchedAsarOperations(adapter.operations, () => {
      expect(verifyPackagedElectronShell(packageDirectory, approvalManifest)).toEqual({
        main: 'electron/main.cjs',
        runtimePaths,
      })
      extractPackagedElectronDist(packageDirectory, extractedDist)

      expect(readFileSync(join(extractedDist, 'index.html'), 'utf8')).toBe('<div id="root"></div>\n')
      expect(readFileSync(join(extractedDist, 'assets', 'app.js'), 'utf8')).toBe('packaged frontend')
      expect(adapter.statPaths).toContain('dist\\assets\\app.js')
      expect(adapter.extractPaths).toContain('dist\\assets\\app.js')
      expect(adapter.statPaths.every((entry) => !entry.startsWith('\\') && !entry.includes('/'))).toBe(true)
      expect(adapter.extractPaths.every((entry) => !entry.startsWith('\\') && !entry.includes('/'))).toBe(true)
    })
  })

  it.each([
    ['duplicate lookup', ['/dist/assets/app.js', '/dist/assets/app.js'], /duplicate canonical ASAR path: dist\/assets\/app\.js/i],
    ['alternate lookup', ['/dist/assets/app.js', '\\dist\\assets\\app.js'], /multiple ASAR lookup paths map to canonical path: dist\/assets\/app\.js/i],
  ])('rejects %s entries mapping to one canonical path', async (_label, entries, expectedError) => {
    const { packageDirectory } = await createPackagedFixture()

    await withPatchedAsarOperations(createRejectingListAdapter(entries), () => {
      expect(() => verifyPackagedElectronShell(packageDirectory, approvalManifest))
        .toThrow(expectedError)
    })
  })

  it.each([
    ['unrooted', 'dist/assets/app.js'],
    ['traversal', '/dist/../electron/main.cjs'],
    ['drive absolute', String.raw`C:\dist\assets\app.js`],
    ['rooted drive absolute', String.raw`\C:\dist\assets\app.js`],
    ['UNC', String.raw`\\server\share\app.js`],
    ['NUL', '/dist/\0app.js'],
    ['empty segment', '/dist//app.js'],
    ['dot segment', '/dist/./app.js'],
  ])('rejects an unsafe %s ASAR listing entry', async (_label, entry) => {
    const { packageDirectory } = await createPackagedFixture()

    await withPatchedAsarOperations(createRejectingListAdapter([entry]), () => {
      expect(() => verifyPackagedElectronShell(packageDirectory, approvalManifest))
        .toThrow(/invalid ASAR listing entry/i)
    })
  })

  it('reports a nested Windows archive hash mismatch with its canonical path', async () => {
    const { packageDirectory } = await createPackagedFixture((sourceRoot) => {
      appendFileSync(join(sourceRoot, 'electron/mainRuntime.cjs'), '\n')
    })
    const adapter = createWindowsAsarAdapter()
    let caught: unknown

    await withPatchedAsarOperations(adapter.operations, () => {
      try {
        verifyPackagedElectronShell(packageDirectory, approvalManifest)
      } catch (error) {
        caught = error
      }

      expect(caught).toBeInstanceOf(Error)
      expect((caught as Error).message).toContain('hash mismatch for electron/mainRuntime.cjs')
      expect((caught as Error).message).not.toContain('electron\\mainRuntime.cjs')
      expect(adapter.extractPaths).toContain('electron\\mainRuntime.cjs')
    })
  })

  it('does not let a third argument replace the locked ASAR implementation', async () => {
    const { packageDirectory, root } = await createPackagedFixture()
    const extractedDist = join(root, 'fixed-adapter-extracted-dist')
    const maliciousOperations: AsarOperations = {
      listPackage() {
        throw new Error('untrusted listPackage was invoked')
      },
      statFile() {
        throw new Error('untrusted statFile was invoked')
      },
      extractFile() {
        throw new Error('untrusted extractFile was invoked')
      },
    }
    const unsafeVerify = verifyPackagedElectronShell as unknown as (
      packagePath: string,
      manifest: unknown,
      operations: AsarOperations,
    ) => ReturnType<typeof verifyPackagedElectronShell>
    const unsafeExtract = extractPackagedElectronDist as unknown as (
      packagePath: string,
      destination: string,
      operations: AsarOperations,
    ) => string

    expect(unsafeVerify(packageDirectory, approvalManifest, maliciousOperations)).toEqual({
      main: 'electron/main.cjs',
      runtimePaths,
    })
    expect(unsafeExtract(packageDirectory, extractedDist, maliciousOperations)).toBe(extractedDist)
    expect(readFileSync(join(extractedDist, 'assets', 'app.js'), 'utf8')).toBe('packaged frontend')
  })

  it('declares only the fixed public verifier and extractor parameters', () => {
    type Equal<Left, Right> = (
      (<Value>() => Value extends Left ? 1 : 2) extends
      (<Value>() => Value extends Right ? 1 : 2) ? true : false
    )
    type Assert<Condition extends true> = Condition
    type VerifyHasFixedParameters = Assert<Equal<
      Parameters<typeof verifyPackagedElectronShell>,
      [packageDirectory: string, approvalManifest: unknown]
    >>
    type ExtractHasFixedParameters = Assert<Equal<
      Parameters<typeof extractPackagedElectronDist>,
      [packageDirectory: string, extractedDistPath: string]
    >>
    const verifyHasFixedParameters: VerifyHasFixedParameters = true
    const extractHasFixedParameters: ExtractHasFixedParameters = true

    expect({ verifyHasFixedParameters, extractHasFixedParameters }).toEqual({
      verifyHasFixedParameters: true,
      extractHasFixedParameters: true,
    })
  })

  it('restores every patched ASAR operation when the patched assertion path throws', async () => {
    const originals = {
      listPackage: asarModule.listPackage,
      statFile: asarModule.statFile,
      extractFile: asarModule.extractFile,
    }
    const sentinel = new Error('intentional assertion-path failure')

    await expect(withPatchedAsarOperations(
      createWindowsAsarAdapter().operations,
      () => {
        throw sentinel
      },
    )).rejects.toBe(sentinel)
    expect(asarModule.listPackage).toBe(originals.listPackage)
    expect(asarModule.statFile).toBe(originals.statFile)
    expect(asarModule.extractFile).toBe(originals.extractFile)
  })

  it('accepts an app.asar containing exactly the approved runtime shell', async () => {
    const { packageDirectory } = await createPackagedFixture()

    expect(verifyPackagedElectronShell(packageDirectory, approvalManifest)).toEqual({
      main: 'electron/main.cjs',
      runtimePaths,
    })
  })

  it.each(runtimePaths)('rejects packaged byte tampering in %s', async (runtimePath) => {
    const { packageDirectory, root } = await createPackagedFixture()
    const appAsar = join(packageDirectory, 'resources/app.asar')
    const extracted = join(root, 'tampered')
    extractAll(appAsar, extracted)
    appendFileSync(join(extracted, ...runtimePath.split('/')), '\n')
    unlinkSync(appAsar)
    await createAsar(extracted, appAsar)
    uncache(appAsar)

    expect(() => verifyPackagedElectronShell(packageDirectory, approvalManifest))
      .toThrow(`hash mismatch for ${runtimePath}`)
  })

  it('rejects an extra packaged shell file', async () => {
    const { packageDirectory } = await createPackagedFixture((sourceRoot) => {
      writeFileSync(join(sourceRoot, 'electron/unreviewed.cjs'), "'use strict'\n")
    })

    expect(() => verifyPackagedElectronShell(packageDirectory, approvalManifest))
      .toThrow('unexpected packaged electron file: electron/unreviewed.cjs')
  })

  it('rejects a missing or replaced packaged shell path', async () => {
    const { packageDirectory } = await createPackagedFixture((sourceRoot) => {
      cpSync(
        join(sourceRoot, 'electron/mainRuntime.cjs'),
        join(sourceRoot, 'electron/replacement.cjs'),
      )
      unlinkSync(join(sourceRoot, 'electron/mainRuntime.cjs'))
    })

    expect(() => verifyPackagedElectronShell(packageDirectory, approvalManifest))
      .toThrow('missing packaged runtime shell file: electron/mainRuntime.cjs')
  })

  it('rejects a packaged package.json main override', async () => {
    const { packageDirectory } = await createPackagedFixture((sourceRoot) => {
      writeFileSync(join(sourceRoot, 'package.json'), JSON.stringify({
        name: 'leke-picker-packaged-shell-fixture',
        version: '1.0.1',
        main: 'electron/preload.cjs',
      }))
    })

    expect(() => verifyPackagedElectronShell(packageDirectory, approvalManifest))
      .toThrow('packaged package.json main must be electron/main.cjs')
  })

  it('rejects unpacked shell content alongside app.asar', async () => {
    const { packageDirectory } = await createPackagedFixture()
    const unpackedShell = join(packageDirectory, 'resources/app.asar.unpacked/electron/extra.cjs')
    mkdirSync(dirname(unpackedShell), { recursive: true })
    writeFileSync(unpackedShell, "'use strict'\n")

    expect(() => verifyPackagedElectronShell(packageDirectory, approvalManifest))
      .toThrow('unpacked Electron shell content is forbidden')
  })

  it('extracts the final packaged dist and verifies the payload PE architecture', async () => {
    const { packageDirectory, root } = await createPackagedFixture()
    const extractedDist = join(root, 'extracted-dist')

    expect(verifyPackagedElectronPayloadArchitecture(packageDirectory, 'x64')).toEqual({
      architecture: 'x64',
      executable: join(packageDirectory, '乐可点名.exe'),
      machine: '0x8664',
    })
    extractPackagedElectronDist(packageDirectory, extractedDist)
    expect(readFileSync(join(extractedDist, 'index.html'), 'utf8')).toBe('<div id="root"></div>\n')
    expect(readFileSync(join(extractedDist, 'assets', 'app.js'), 'utf8')).toBe('packaged frontend')
  })

  it('rejects an Electron payload whose PE architecture does not match the selected installer', async () => {
    const { packageDirectory } = await createPackagedFixture()

    expect(() => verifyPackagedElectronPayloadArchitecture(packageDirectory, 'ia32'))
      .toThrow(/expected x86.*found x64/i)
  })
})

function writePortableExecutable(filename: string, machine: number) {
  const executable = Buffer.alloc(0x86)
  executable.write('MZ', 0, 'ascii')
  executable.writeUInt32LE(0x80, 0x3c)
  executable.write('PE\0\0', 0x80, 'ascii')
  executable.writeUInt16LE(machine, 0x84)
  writeFileSync(filename, executable)
}

async function createAsar(source: string, destination: string): Promise<void> {
  const archiveStream = await createPackage(source, destination)
  await finished(archiveStream)
}

type AsarOperations = Pick<typeof asarModule, 'listPackage' | 'statFile' | 'extractFile'>

function createWindowsAsarAdapter(): {
  operations: AsarOperations
  statPaths: string[]
  extractPaths: string[]
} {
  const realListPackage = asarModule.listPackage
  const realStatFile = asarModule.statFile
  const realExtractFile = asarModule.extractFile
  const originalPathByLookup = new Map<string, string>()
  const statPaths: string[] = []
  const extractPaths: string[] = []

  function originalPath(archivePath: string, lookupPath: string, operation: string): string {
    if (lookupPath.startsWith('\\') || lookupPath.includes('/')) {
      throw new Error(`${operation} was called with canonical instead of Windows lookup path: ${lookupPath}`)
    }
    const original = originalPathByLookup.get(`${archivePath}\0${lookupPath}`)
    if (original === undefined) {
      throw new Error(`${operation} was called with an entry absent from listPackage: ${lookupPath}`)
    }
    return original
  }

  return {
    operations: {
      listPackage(archivePath, options) {
        return realListPackage(archivePath, options).map((entry) => {
          const rawWindowsPath = entry.replaceAll('/', '\\')
          const lookupPath = rawWindowsPath.slice(1)
          originalPathByLookup.set(`${archivePath}\0${lookupPath}`, entry.slice(1))
          return rawWindowsPath
        })
      },
      statFile(archivePath, lookupPath, followLinks) {
        statPaths.push(lookupPath)
        return realStatFile(
          archivePath,
          originalPath(archivePath, lookupPath, 'statFile'),
          followLinks,
        )
      },
      extractFile(archivePath, lookupPath, followLinks) {
        extractPaths.push(lookupPath)
        return realExtractFile(
          archivePath,
          originalPath(archivePath, lookupPath, 'extractFile'),
          followLinks,
        )
      },
    },
    statPaths,
    extractPaths,
  }
}

function createRejectingListAdapter(entries: string[]): AsarOperations {
  return {
    listPackage() {
      return entries
    },
    statFile() {
      throw new Error('statFile must not run before the complete ASAR listing is validated')
    },
    extractFile() {
      throw new Error('extractFile must not run before the complete ASAR listing is validated')
    },
  }
}

async function withPatchedAsarOperations<Result>(
  operations: AsarOperations,
  action: () => Result | Promise<Result>,
): Promise<Result> {
  const originals = {
    listPackage: asarModule.listPackage,
    statFile: asarModule.statFile,
    extractFile: asarModule.extractFile,
  }

  try {
    asarModule.listPackage = operations.listPackage
    asarModule.statFile = operations.statFile
    asarModule.extractFile = operations.extractFile
    return await action()
  } finally {
    asarModule.listPackage = originals.listPackage
    asarModule.statFile = originals.statFile
    asarModule.extractFile = originals.extractFile
  }
}
