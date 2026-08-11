/// <reference types="node" />

import { describe, expect, it } from 'vitest'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createMainRuntime } from '../../electron/mainRuntime.cjs'

const harnessAppRoot = resolve('/app')
const harnessElectronRoot = join(harnessAppRoot, 'electron')
const harnessDistRoot = join(harnessAppRoot, 'dist')
const harnessApplicationUrl = pathToFileURL(join(harnessDistRoot, 'index.html')).href
const harnessRosterPath = join(resolve('/名单'), '名单.txt')

describe('Electron main runtime window security', () => {
  it('installs every security hook before loading with fixed BrowserWindow preferences', async () => {
    const harness = createMainHarness()

    await harness.runtime.start()

    expect(harness.windowOptions).toEqual({
      width: 1100,
      height: 820,
      minWidth: 800,
      minHeight: 600,
      title: '乐可点名',
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: join(harnessElectronRoot, 'preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    })
    expect(harness.events).toEqual([
      'app:web-contents-created',
      'app:window-all-closed',
      'app:ready',
      'ipc:roster:open',
      'ipc:roster:save',
      `allowlist:${harnessDistRoot}`,
      'window:construct',
      'permission:check',
      'permission:request',
      'request:before',
      'response:headers',
      'contents:will-navigate',
      'contents:window-open',
      'window:ready-to-show',
      'window:closed',
      `window:load-file:${join(harnessDistRoot, 'index.html')}`,
      'app:activate',
    ])
    expect(harness.permissionCheckHandler?.(harness.webContents, 'fullscreen')).toBe(true)
    expect(harness.permissionCheckHandler?.(harness.webContents, 'media')).toBe(false)
    expect(harness.permissionCheckHandler?.({}, 'fullscreen')).toBe(false)
    let permissionGranted: boolean | undefined
    harness.permissionRequestHandler?.(harness.webContents, 'fullscreen', (granted: boolean) => {
      permissionGranted = granted
    })
    expect(permissionGranted).toBe(true)
  })

  it('injects the approved packaged CSP response header before load', async () => {
    const harness = createMainHarness()
    await harness.runtime.start()

    let response: unknown
    harness.headersReceivedHandler?.({
      url: harness.applicationUrl,
      responseHeaders: { Existing: ['value'] },
    }, (value: unknown) => {
      response = value
    })

    expect(response).toEqual({
      responseHeaders: {
        Existing: ['value'],
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
          + "font-src 'self'; connect-src 'none'; base-uri 'none'; object-src 'none'; "
          + "frame-src 'none'; form-action 'none'",
        ],
      },
    })
  })
})

describe('Electron main runtime IPC', () => {
  it('rejects an unexpected sender and a child frame before opening a dialog', async () => {
    const harness = createMainHarness()
    await harness.runtime.start()
    const open = harness.handlers.get('roster:open')
    expect(open).toBeDefined()

    await expect(open?.({ sender: {}, senderFrame: {} })).rejects.toThrow('Untrusted IPC sender')
    await expect(open?.({
      sender: harness.webContents,
      senderFrame: {},
    })).rejects.toThrow('IPC is only allowed from the main frame')
    expect(harness.openDialogCalls).toBe(0)
  })

  it('returns cancelled without reading or writing when either dialog is cancelled', async () => {
    const harness = createMainHarness({
      openResult: { canceled: true, filePaths: [] },
      saveResult: { canceled: true },
    })
    await harness.runtime.start()

    await expect(harness.handlers.get('roster:open')?.(harness.trustedEvent)).resolves.toEqual({
      status: 'cancelled',
    })
    await expect(harness.handlers.get('roster:save')?.(
      harness.trustedEvent,
      { filename: '名单.txt', text: '王伟\n' },
    )).resolves.toBe('cancelled')
    expect(harness.readCalls).toEqual([])
    expect(harness.writeCalls).toEqual([])
  })

  it('does not report saved before the UTF-8 write completes', async () => {
    let finishWrite: () => void = () => undefined
    const writePromise = new Promise<void>((resolve) => {
      finishWrite = resolve
    })
    const harness = createMainHarness({
      saveResult: { canceled: false, filePath: harnessRosterPath },
      writePromise,
    })
    await harness.runtime.start()
    let settled = false

    const result = harness.handlers.get('roster:save')?.(
      harness.trustedEvent,
      { filename: '名单.txt', text: '王伟\n' },
    ).then((value) => {
      settled = true
      return value
    })
    await Promise.resolve()
    expect(settled).toBe(false)

    finishWrite()
    await expect(result).resolves.toBe('saved')
    expect(harness.writeCalls).toEqual([{
      path: harnessRosterPath,
      text: '王伟\n',
      encoding: 'utf8',
    }])
  })

  it('propagates write errors instead of reporting saved', async () => {
    const writeError = new Error('disk full')
    const harness = createMainHarness({
      saveResult: { canceled: false, filePath: harnessRosterPath },
      writeError,
    })
    await harness.runtime.start()

    await expect(harness.handlers.get('roster:save')?.(
      harness.trustedEvent,
      { filename: '名单.txt', text: '王伟\n' },
    )).rejects.toBe(writeError)
  })
})

type IpcHandler = (event: Record<string, unknown>, payload?: unknown) => Promise<unknown>

function createMainHarness(options: {
  openResult?: { canceled: boolean; filePaths: string[] }
  saveResult?: { canceled: boolean; filePath?: string }
  writePromise?: Promise<void>
  writeError?: Error
} = {}) {
  const events: string[] = []
  const handlers = new Map<string, IpcHandler>()
  const mainFrame = {}
  const applicationUrl = harnessApplicationUrl
  const openResult = options.openResult ?? { canceled: true, filePaths: [] }
  const saveResult = options.saveResult ?? { canceled: true }
  const readCalls: string[] = []
  const writeCalls: Array<{ path: string; text: string; encoding: string }> = []
  const appHandlers = new Map<string, (...args: unknown[]) => void>()
  const windowHandlers = new Map<string, (...args: unknown[]) => void>()
  const contentsHandlers = new Map<string, (...args: unknown[]) => void>()
  let windowOptions: unknown
  let openDialogCalls = 0
  let permissionCheckHandler: ((contents: unknown, permission: unknown) => boolean) | undefined
  let permissionRequestHandler:
    | ((contents: unknown, permission: unknown, callback: (granted: boolean) => void) => void)
    | undefined
  let headersReceivedHandler:
    | ((details: Record<string, unknown>, callback: (response: unknown) => void) => void)
    | undefined

  const webContents = {
    mainFrame,
    session: {
      setPermissionCheckHandler(handler: typeof permissionCheckHandler) {
        events.push('permission:check')
        permissionCheckHandler = handler
      },
      setPermissionRequestHandler(handler: typeof permissionRequestHandler) {
        events.push('permission:request')
        permissionRequestHandler = handler
      },
      webRequest: {
        onBeforeRequest() {
          events.push('request:before')
        },
        onHeadersReceived(handler: typeof headersReceivedHandler) {
          events.push('response:headers')
          headersReceivedHandler = handler
        },
      },
    },
    getURL() {
      return applicationUrl
    },
    on(name: string, handler: (...args: unknown[]) => void) {
      events.push(`contents:${name}`)
      contentsHandlers.set(name, handler)
    },
    setWindowOpenHandler(handler: (...args: unknown[]) => unknown) {
      events.push('contents:window-open')
      contentsHandlers.set('window-open', handler)
    },
  }

  const mainWindow = {
    webContents,
    once(name: string, handler: (...args: unknown[]) => void) {
      events.push(`window:${name}`)
      windowHandlers.set(name, handler)
    },
    on(name: string, handler: (...args: unknown[]) => void) {
      events.push(`window:${name}`)
      windowHandlers.set(name, handler)
    },
    loadFile(filePath: string) {
      events.push(`window:load-file:${filePath}`)
      return Promise.resolve()
    },
    loadURL(url: string) {
      events.push(`window:load-url:${url}`)
      return Promise.resolve()
    },
    show() {},
  }

  function BrowserWindow(optionsValue: unknown) {
    events.push('window:construct')
    windowOptions = optionsValue
    return mainWindow
  }
  BrowserWindow.getAllWindows = () => [mainWindow]

  const app = {
    isPackaged: true,
    whenReady() {
      events.push('app:ready')
      return Promise.resolve()
    },
    on(name: string, handler: (...args: unknown[]) => void) {
      events.push(`app:${name}`)
      appHandlers.set(name, handler)
    },
    quit() {},
  }

  const runtime = createMainRuntime({
    app,
    BrowserWindow,
    dialog: {
      async showOpenDialog() {
        openDialogCalls += 1
        return openResult
      },
      async showSaveDialog() {
        return saveResult
      },
    },
    ipcMain: {
      handle(channel: string, handler: IpcHandler) {
        events.push(`ipc:${channel}`)
        handlers.set(channel, handler)
      },
    },
    fsPromises: {
      async readFile(filePath: string) {
        readCalls.push(filePath)
        return '王伟\n'
      },
      async writeFile(filePath: string, text: string, encoding: string) {
        if (options.writeError) throw options.writeError
        await options.writePromise
        writeCalls.push({ path: filePath, text, encoding })
      },
    },
    electronRoot: harnessElectronRoot,
    appRoot: harnessAppRoot,
    createPackagedFileAllowlist(distRoot: string) {
      events.push(`allowlist:${distRoot}`)
      return new Set([applicationUrl])
    },
  })

  return {
    applicationUrl,
    events,
    handlers,
    mainFrame,
    get openDialogCalls() {
      return openDialogCalls
    },
    get permissionCheckHandler() {
      return permissionCheckHandler
    },
    get permissionRequestHandler() {
      return permissionRequestHandler
    },
    get headersReceivedHandler() {
      return headersReceivedHandler
    },
    readCalls,
    runtime,
    trustedEvent: { sender: webContents, senderFrame: mainFrame },
    webContents,
    get windowOptions() {
      return windowOptions
    },
    writeCalls,
  }
}
