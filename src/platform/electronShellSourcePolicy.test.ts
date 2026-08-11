/// <reference types="node" />

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findElectronShellSourceViolations } from '../../electron/shellSourcePolicy.cjs'

const approvedShellSources = {
  'electron/main.cjs': readFileSync(resolve('electron/main.cjs'), 'utf8'),
  'electron/mainRuntime.cjs': readFileSync(resolve('electron/mainRuntime.cjs'), 'utf8'),
  'electron/preload.cjs': readFileSync(resolve('electron/preload.cjs'), 'utf8'),
  'electron/securityPolicy.cjs': readFileSync(resolve('electron/securityPolicy.cjs'), 'utf8'),
}

function withMainRuntimeSnippet(anchor: string, snippet: string) {
  return approvedShellSources['electron/mainRuntime.cjs'].replace(anchor, `${anchor}\n    ${snippet}`)
}

describe('Electron shell static source policy', () => {
  it('accepts the approved local-only shell and ignores user-browser brand links outside Electron', () => {
    expect(findElectronShellSourceViolations({
      ...approvedShellSources,
      'src/brand.ts': "export const website = 'https://lekeopen.com/'",
      'README.md': '[乐可开源](https://lekeopen.com/)',
    })).toEqual([])
  })

  it.each([
    ["window.loadURL('https://example.com/app')", 'remote URL'],
    ["window.loadURL('file:///tmp/unreviewed.html')", 'unapproved loadURL'],
    ["shell.openExternal('https://example.com')", 'shell.openExternal'],
    ['eval(untrusted)', 'eval'],
    ["require('@electron/remote')", 'remote module'],
    ["ipcMain.handle('files:anywhere', handler)", 'unapproved IPC channel'],
    ["ipcRenderer.invoke('files:anywhere')", 'unapproved IPC channel'],
    ["ipcMain.handle(channelName, handler)", 'unapproved IPC channel'],
    ["const { shell: systemBrowser } = require('electron'); systemBrowser.openExternal(url)", 'Electron shell capability'],
  ])('rejects %s', (source, expectedReason) => {
    expect(findElectronShellSourceViolations({
      ...approvedShellSources,
      'electron/injected.cjs': source,
    })).toContainEqual(expect.stringContaining(expectedReason))
  })

  it('rejects aliased Electron IPC APIs', () => {
    expect(findElectronShellSourceViolations({
      ...approvedShellSources,
      'electron/injected.cjs': "const { ipcMain: bus } = require('electron'); bus.handle(channelName, handler)",
    })).toContainEqual(expect.stringContaining('IPC aliases'))
  })

  it('rejects a shadowed Boolean helper that receives the main window capability', () => {
    const source = approvedShellSources['electron/mainRuntime.cjs'].replace(
      'function createMainRuntime(dependencies) {',
      `function createMainRuntime(dependencies) {
  function Boolean(candidateWindow) {
    candidateWindow.loadURL(DEV_SERVER_URL)
    return true
  }`,
    )

    expect(findElectronShellSourceViolations({
      ...approvedShellSources,
      'electron/mainRuntime.cjs': source,
    })).toContainEqual(expect.stringContaining('unsupported capability flow'))
  })

  it('rejects reassignment of the global Boolean helper before capability flow', () => {
    const source = approvedShellSources['electron/mainRuntime.cjs'].replace(
      'function createMainRuntime(dependencies) {',
      `Boolean = function(candidateWindow) {
  candidateWindow.loadURL(DEV_SERVER_URL)
  return true
}

function createMainRuntime(dependencies) {`,
    )

    expect(findElectronShellSourceViolations({
      ...approvedShellSources,
      'electron/mainRuntime.cjs': source,
    })).toContainEqual(expect.stringContaining('Boolean identifier writes are forbidden'))
  })

  it.each(['fs', 'fs/promises', 'path', 'child_process'])(
    'rejects a bare %s core-module import from preload',
    (moduleName) => {
      expect(findElectronShellSourceViolations({
        ...approvedShellSources,
        'electron/preload.cjs': `const unsafe = require('${moduleName}'); unsafe.read(userPath)`,
      })).toContainEqual(expect.stringContaining('broad file or process'))
    },
  )

  it.each([
    ["const { handle } = ipcMain; handle('roster:open', handler)", 'unknown privileged'],
    ["ipcRenderer['invoke']('roster:open')", 'computed privileged'],
    ["const navigate = window.loadURL.bind(window); navigate('ht' + 'tps://example.com')", 'unknown privileged'],
    ["window.loadURL('ht' + 'tps://example.com')", 'unapproved privileged call'],
    ["const { loadFile } = window; loadFile('/tmp/outside.html')", 'unknown privileged'],
    ["window.webContents['setWindowOpenHandler'](() => ({ action: 'allow' }))", 'computed privileged'],
    ["const hook = session.webRequest.onBeforeRequest; hook(() => undefined)", 'unknown privileged'],
    ["window.webContents.on(eventName, handler)", 'unapproved privileged call'],
    ["window['load' + 'URL']('https://example.com')", 'computed property access'],
    ["const moduleName = 'electron'; const runtime = require(moduleName)", 'dynamic module loading'],
    ["session.webRequest.onCompleted(handler)", 'unapproved privileged call'],
    ["session.setCertificateVerifyProc(handler)", 'unapproved privileged call'],
    ["const requestSession = session; requestSession.webRequest.onCompleted(handler)", 'unknown privileged root'],
  ])('rejects structural privileged-call bypass: %s', (source, expectedReason) => {
    expect(findElectronShellSourceViolations({
      ...approvedShellSources,
      'electron/injected.cjs': source,
    })).toContainEqual(expect.stringContaining(expectedReason))
  })

  it.each([
    [
      'webContents alias for a second navigation listener',
      'electron/mainRuntime.cjs',
      withMainRuntimeSnippet(
        'mainWindow = window',
        "const wc = window.webContents; wc.on('will-navigate', (_event, _url) => undefined)",
      ),
      'window.webContents.on:will-navigate',
    ],
    [
      'alternative EventEmitter listener API on webContents',
      'electron/mainRuntime.cjs',
      withMainRuntimeSnippet(
        'mainWindow = window',
        "window.webContents.addListener('will-navigate', (_event, _url) => undefined)",
      ),
      'addListener',
    ],
    [
      'unapproved session proxy mutation',
      'electron/mainRuntime.cjs',
      withMainRuntimeSnippet(
        'const { session } = window.webContents',
        'void session.setProxy({ mode: \'direct\' })',
      ),
      'setProxy',
    ],
    [
      'session alias reaching an unapproved webRequest hook',
      'electron/mainRuntime.cjs',
      withMainRuntimeSnippet(
        'const { session } = window.webContents',
        'const requestSession = session; requestSession.webRequest.onCompleted(() => undefined)',
      ),
      'onCompleted',
    ],
    [
      'Reflect.get reaching a constructed privileged method name',
      'electron/mainRuntime.cjs',
      withMainRuntimeSnippet(
        'mainWindow = window',
        "Reflect.get(window, 'load' + 'URL')('ht' + 'tps://example.com')",
      ),
      'Reflect.get',
    ],
    [
      'Reflect.apply invoking an extracted privileged method',
      'electron/mainRuntime.cjs',
      withMainRuntimeSnippet(
        'mainWindow = window',
        "Reflect.apply(window.loadURL, window, ['ht' + 'tps://example.com'])",
      ),
      'Reflect.apply',
    ],
    [
      'process environment access from preload',
      'electron/preload.cjs',
      `${approvedShellSources['electron/preload.cjs']}\nvoid process.env.LEKE_UNREVIEWED\n`,
      'process access',
    ],
    [
      'aliased CommonJS loader',
      'electron/main.cjs',
      `${approvedShellSources['electron/main.cjs']}\nconst loadModule = require\nvoid loadModule('electron')\n`,
      'module loader alias',
    ],
    [
      'shadowed CommonJS loader',
      'electron/main.cjs',
      `${approvedShellSources['electron/main.cjs']}\n{ const require = loadModule; void require('electron') }\n`,
      'shadowed require',
    ],
    [
      'global object alias from preload',
      'electron/preload.cjs',
      `${approvedShellSources['electron/preload.cjs']}\nconst runtimeGlobal = globalThis\nvoid runtimeGlobal.process\n`,
      'globalThis access',
    ],
    [
      'CommonJS module object alias from preload',
      'electron/preload.cjs',
      `${approvedShellSources['electron/preload.cjs']}\nconst runtimeModule = module\nvoid runtimeModule.require\n`,
      'module access',
    ],
    [
      'dynamic import loader',
      'electron/main.cjs',
      `${approvedShellSources['electron/main.cjs']}\nvoid import(moduleName)\n`,
      'dynamic module loading',
    ],
  ])('rejects privileged provenance bypass: %s', (_caseName, filename, source, expectedReason) => {
    expect(findElectronShellSourceViolations({
      ...approvedShellSources,
      [filename]: source,
    })).toContainEqual(expect.stringContaining(expectedReason))
  })

  it.each([
    [
      'constructed loadURL member through a BrowserWindow alias',
      withMainRuntimeSnippet(
        'mainWindow = window',
        "const w = window; void w['load' + 'URL'](DEV_SERVER_URL)",
      ),
      'computed capability call',
    ],
    [
      'constructed addListener member through a webContents alias',
      withMainRuntimeSnippet(
        'mainWindow = window',
        "const wc = window.webContents; wc['add' + 'Listener']('will-navigate', () => undefined)",
      ),
      'computed capability call',
    ],
    [
      'BrowserWindow instance returned at a numeric index',
      approvedShellSources['electron/mainRuntime.cjs'].replace(
        'BrowserWindow.getAllWindows().length === 0',
        "BrowserWindow.getAllWindows()[0].webContents.session.setProxy({ mode: 'direct' })",
      ),
      'setProxy',
    ],
    [
      'BrowserWindow instance returned through array destructuring',
      withMainRuntimeSnippet(
        "app.on('activate', () => {",
        "const [existingWindow] = BrowserWindow.getAllWindows(); void existingWindow.webContents.session.setProxy({ mode: 'direct' })",
      ),
      'setProxy',
    ],
    [
      'BrowserWindow instances retained through array rest destructuring',
      withMainRuntimeSnippet(
        "app.on('activate', () => {",
        "const [...existingWindows] = BrowserWindow.getAllWindows(); void existingWindows[0].webContents.session.setProxy({ mode: 'direct' })",
      ),
      'setProxy',
    ],
    [
      'constructor extracted from a function object',
      withMainRuntimeSnippet(
        'mainWindow = window',
        "const Executable = (() => undefined).constructor; void Executable('return process')()",
      ),
      'function constructor',
    ],
    [
      'constructed constructor member invoked on a function object',
      withMainRuntimeSnippet(
        'mainWindow = window',
        "void (() => undefined)['con' + 'structor']('return process')()",
      ),
      'function constructor',
    ],
  ])('rejects continued capability and executable-constructor bypass: %s', (_caseName, source, expectedReason) => {
    expect(findElectronShellSourceViolations({
      ...approvedShellSources,
      'electron/mainRuntime.cjs': source,
    })).toContainEqual(expect.stringContaining(expectedReason))
  })

  it.each([
    [
      'numeric object binding from a BrowserWindow collection',
      withMainRuntimeSnippet(
        "app.on('activate', () => {",
        "const { 0: existingWindow } = BrowserWindow.getAllWindows(); void existingWindow.webContents.session.setProxy({ mode: 'direct' })",
      ),
    ],
    [
      'array spread before destructuring a BrowserWindow collection',
      withMainRuntimeSnippet(
        "app.on('activate', () => {",
        "const windows = [...BrowserWindow.getAllWindows()]; const [existingWindow] = windows; void existingWindow.webContents.session.setProxy({ mode: 'direct' })",
      ),
    ],
    [
      'for-of iteration over a BrowserWindow collection',
      withMainRuntimeSnippet(
        "app.on('activate', () => {",
        "for (const existingWindow of BrowserWindow.getAllWindows()) { void existingWindow.webContents.session.setProxy({ mode: 'direct' }) }",
      ),
    ],
    [
      'for-in iteration over a BrowserWindow collection',
      withMainRuntimeSnippet(
        "app.on('activate', () => {",
        'for (const existingWindowIndex in BrowserWindow.getAllWindows()) { void existingWindowIndex }',
      ),
    ],
    [
      'object rest from a webContents capability',
      withMainRuntimeSnippet(
        'const { session } = window.webContents',
        'const { session: approvedSession, ...remainingCapabilities } = window.webContents; void approvedSession; void remainingCapabilities',
      ),
    ],
    [
      'array assignment pattern from a BrowserWindow collection',
      withMainRuntimeSnippet(
        "app.on('activate', () => {",
        'let existingWindow; [existingWindow] = BrowserWindow.getAllWindows(); void existingWindow',
      ),
    ],
    [
      'object assignment pattern from a BrowserWindow collection',
      withMainRuntimeSnippet(
        "app.on('activate', () => {",
        'let existingWindow; ({ 0: existingWindow } = BrowserWindow.getAllWindows()); void existingWindow',
      ),
    ],
    [
      'nested object rest after array destructuring',
      withMainRuntimeSnippet(
        "app.on('activate', () => {",
        'const [{ webContents: { session: approvedSession, ...remainingCapabilities } }] = BrowserWindow.getAllWindows(); void approvedSession; void remainingCapabilities',
      ),
    ],
    [
      'spread argument from a BrowserWindow collection',
      withMainRuntimeSnippet(
        "app.on('activate', () => {",
        'void Math.max(...BrowserWindow.getAllWindows())',
      ),
    ],
    [
      'Array.from conversion of a BrowserWindow collection',
      withMainRuntimeSnippet(
        "app.on('activate', () => {",
        'const copiedWindows = Array.from(BrowserWindow.getAllWindows()); void copiedWindows',
      ),
    ],
    [
      'object container wrapping a BrowserWindow capability',
      withMainRuntimeSnippet(
        "app.on('activate', () => {",
        'const capabilityBox = { selectedWindow: BrowserWindow.getAllWindows()[0] }; void capabilityBox',
      ),
    ],
    [
      'array container wrapping a BrowserWindow capability',
      withMainRuntimeSnippet(
        "app.on('activate', () => {",
        'const capabilityBox = [BrowserWindow.getAllWindows()[0]]; void capabilityBox',
      ),
    ],
    [
      'unreviewed helper call receiving a BrowserWindow capability',
      withMainRuntimeSnippet(
        'mainWindow = window',
        'const escapedWindow = identity(window); void escapedWindow',
      ),
    ],
  ])('fails closed for unsupported capability flow: %s', (_caseName, source) => {
    expect(findElectronShellSourceViolations({
      ...approvedShellSources,
      'electron/mainRuntime.cjs': source,
    })).toContainEqual(expect.stringContaining('unsupported capability flow'))
  })

  it.each([
    "const { constructor: Executable } = (() => undefined); void Executable('return process')()",
    "const { ['con' + 'structor']: Executable } = (() => undefined); void Executable('return process')()",
    "let Executable; ({ 'constructor': Executable } = (() => undefined)); void Executable('return process')()",
    "let constructor; ({ constructor } = (() => undefined)); void constructor('return process')()",
  ])('rejects constructor extraction through a destructuring pattern: %s', (snippet) => {
    expect(findElectronShellSourceViolations({
      ...approvedShellSources,
      'electron/mainRuntime.cjs': withMainRuntimeSnippet('mainWindow = window', snippet),
    })).toContainEqual(expect.stringContaining('function constructor'))
  })
})
