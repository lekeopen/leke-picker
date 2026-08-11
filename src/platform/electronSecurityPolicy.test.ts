/// <reference types="node" />

import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  createPackagedFileAllowlist,
  isAllowedNavigation,
  isAllowedRequest,
  isSafeTxtFilename,
  validateSavePayload,
} from '../../electron/securityPolicy.cjs'

const packagedAppRoot = resolve('/opt/乐可点名/resources/app.asar')
const packagedDistRoot = join(packagedAppRoot, 'dist')
const packagedIndexUrl = pathToFileURL(join(packagedDistRoot, 'index.html')).href
const packagedAssetUrl = pathToFileURL(join(packagedDistRoot, 'assets', 'index.js')).href
const packagedBrandUrl = pathToFileURL(join(packagedDistRoot, 'brand', 'mark.svg')).href

const packagedPolicy = {
  isPackaged: true,
  distRoot: packagedDistRoot,
  devServerUrl: 'http://127.0.0.1:5173',
  allowedFileUrls: new Set([
    packagedIndexUrl,
    packagedAssetUrl,
    packagedBrandUrl,
  ]),
}

describe('Electron save payload validation', () => {
  it('returns a validated UTF-8 txt save payload', () => {
    const payload = { filename: '一年级名单.txt', text: '王伟\n李明\n' }

    expect(validateSavePayload(payload)).toEqual(payload)
  })

  it.each([
    null,
    [],
    {},
    { filename: '名单.txt' },
    { filename: '名单.txt', text: 42 },
    { filename: '名单.csv', text: '' },
    { filename: '.txt', text: '' },
    { filename: '../名单.txt', text: '' },
    { filename: 'C:\\名单.txt', text: '' },
    { filename: '名单.txt/副本.txt', text: '' },
    { filename: '名单\u0000.txt', text: '' },
    { filename: '名单.txt', text: '', unexpected: true },
    { filename: 'CON.backup.txt', text: '' },
    { filename: 'com1.roster.txt', text: '' },
    { filename: 'LPT9.anything.txt', text: '' },
    { filename: 'COM¹.txt', text: '' },
    { filename: 'lpt².backup.txt', text: '' },
    { filename: 'COM³.roster.txt', text: '' },
  ])('rejects an unsafe or malformed save payload: %j', (payload) => {
    expect(() => validateSavePayload(payload)).toThrow(TypeError)
  })

  it.each(['console.txt', 'COM0.txt', 'COM10.txt', 'LPT⁴.txt'])(
    'does not over-reject a non-reserved Windows basename: %s',
    (filename) => {
      expect(isSafeTxtFilename(filename)).toBe(true)
    },
  )
})

describe('packaged dist allowlist', () => {
  it('enumerates only regular files in deterministic URL order', () => {
    const fixture = createDistFixture()
    try {
      mkdirSync(join(fixture.distRoot, 'assets'))
      writeFileSync(join(fixture.distRoot, 'index.html'), '<main></main>')
      writeFileSync(join(fixture.distRoot, 'assets', 'app.js'), 'export {}')

      expect([...createPackagedFileAllowlist(fixture.distRoot)]).toEqual([
        pathToFileURL(join(fixture.distRoot, 'assets', 'app.js')).href,
        pathToFileURL(join(fixture.distRoot, 'index.html')).href,
      ])
    } finally {
      fixture.cleanup()
    }
  })

  it('fails closed when a dist entry is a symbolic link', () => {
    const distRoot = resolve('/app/dist')
    const fakeFileSystem = {
      realpathSync: Object.assign((filePath: string) => filePath, {
        native: (filePath: string) => filePath,
      }),
      readdirSync() {
        return [{ name: 'escape.txt' }]
      },
      lstatSync(filePath: string) {
        if (filePath === distRoot) {
          return {
            isSymbolicLink: () => false,
            isDirectory: () => true,
            isFile: () => false,
          }
        }
        return {
          isSymbolicLink: () => true,
          isDirectory: () => false,
          isFile: () => false,
        }
      },
    }

    expect(() => createPackagedFileAllowlist(distRoot, fakeFileSystem)).toThrow(
      'Packaged dist must not contain symbolic links or junctions',
    )
  })

  it('fails closed when realpath escapes even if lstat does not report a link', () => {
    const distRoot = resolve('/app/dist')
    const outsideFile = resolve('/outside/escape.txt')
    const fakeFileSystem = {
      realpathSync: Object.assign(
        (filePath: string) => filePath.endsWith('escape.txt') ? outsideFile : filePath,
        { native: (filePath: string) => filePath.endsWith('escape.txt') ? outsideFile : filePath },
      ),
      readdirSync() {
        return [{ name: 'escape.txt' }]
      },
      lstatSync(filePath: string) {
        if (filePath === distRoot) {
          return {
            isSymbolicLink: () => false,
            isDirectory: () => true,
            isFile: () => false,
          }
        }
        return {
          isSymbolicLink: () => false,
          isDirectory: () => false,
          isFile: () => true,
        }
      },
    }

    expect(() => createPackagedFileAllowlist(distRoot, fakeFileSystem)).toThrow(
      'Packaged dist entry resolves outside dist',
    )
  })
})

describe('Electron request policy', () => {
  it.each([
    packagedIndexUrl,
    packagedAssetUrl,
    `${packagedBrandUrl}?cache=1`,
  ])('allows a normalized packaged resource inside dist: %s', (url) => {
    expect(isAllowedRequest(url, packagedPolicy)).toBe(true)
  })

  it.each([
    pathToFileURL(join(packagedAppRoot, 'electron', 'main.cjs')).href,
    new URL('../electron/main.cjs', `${pathToFileURL(packagedDistRoot).href}/`).href,
    pathToFileURL(resolve('/etc/passwd')).href,
    pathToFileURL(join(packagedDistRoot, 'unlisted.js')).href,
    'http://127.0.0.1:5173/',
    'https://example.com/roster',
    'ws://127.0.0.1:5173/',
    'wss://example.com/socket',
    'data:text/plain,roster',
    `blob:${packagedIndexUrl}`,
    'javascript:alert(1)',
    'custom://unexpected/resource',
  ])('denies packaged requests outside the local dist boundary: %s', (url) => {
    expect(isAllowedRequest(url, packagedPolicy)).toBe(false)
  })

  it.each([
    'http://127.0.0.1:5173/',
    'http://127.0.0.1:5173/src/main.tsx?t=1',
    'ws://127.0.0.1:5173/?token=development-only',
  ])('allows only the fixed loopback Vite origin during development: %s', (url) => {
    expect(isAllowedRequest(url, { ...packagedPolicy, isPackaged: false })).toBe(true)
  })

  it.each([
    'http://localhost:5173/',
    'http://127.0.0.1:4173/',
    'https://127.0.0.1:5173/',
    'wss://127.0.0.1:5173/',
    packagedIndexUrl,
  ])('denies every other development request target: %s', (url) => {
    expect(isAllowedRequest(url, { ...packagedPolicy, isPackaged: false })).toBe(false)
  })

  it('does not trust a non-loopback development server configuration', () => {
    expect(isAllowedRequest('http://example.com:5173/', {
      ...packagedPolicy,
      isPackaged: false,
      devServerUrl: 'http://example.com:5173',
    })).toBe(false)
  })
})

function createDistFixture() {
  const root = mkdtempSync(join(tmpdir(), 'leke-picker-dist-'))
  const distRoot = join(root, 'dist')
  mkdirSync(distRoot)
  return {
    root,
    distRoot,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

describe('Electron navigation policy', () => {
  const currentUrl = packagedIndexUrl

  it('allows only the exact current controlled application URL', () => {
    expect(isAllowedNavigation(currentUrl, currentUrl, packagedPolicy)).toBe(true)
  })

  it.each([
    pathToFileURL(join(packagedDistRoot, 'other.html')).href,
    'https://example.com/',
    'javascript:alert(1)',
  ])('denies navigation away from the current application URL: %s', (targetUrl) => {
    expect(isAllowedNavigation(targetUrl, currentUrl, packagedPolicy)).toBe(false)
  })
})
