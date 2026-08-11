'use strict'

const path = require('node:path')
const {
  createPackagedFileAllowlist: createDefaultPackagedFileAllowlist,
  isAllowedNavigation,
  isAllowedRequest,
  isSafeTxtFilename,
  validateSavePayload,
} = require('./securityPolicy.cjs')

const DEV_SERVER_URL = 'http://127.0.0.1:5173'
const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
].join('; ')
const textFileFilters = [{ name: 'UTF-8 文本名单', extensions: ['txt'] }]

function createMainRuntime(dependencies) {
  const {
    app,
    BrowserWindow,
    dialog,
    ipcMain,
    fsPromises,
    electronRoot,
    appRoot,
    createPackagedFileAllowlist = createDefaultPackagedFileAllowlist,
  } = dependencies
  const distRoot = path.join(appRoot, 'dist')
  let mainWindow = null
  let requestPolicy = null

  function installSessionSecurity(window) {
    const { session } = window.webContents

    function isAllowedPermission(webContents, permission) {
      return permission === 'fullscreen'
        && Boolean(mainWindow)
        && webContents === mainWindow.webContents
        && isAllowedRequest(webContents.getURL(), requestPolicy)
    }

    session.setPermissionCheckHandler(isAllowedPermission)
    session.setPermissionRequestHandler((webContents, permission, callback) => {
      callback(isAllowedPermission(webContents, permission))
    })
    session.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !isAllowedRequest(details.url, requestPolicy) })
    })

    if (app.isPackaged) {
      session.webRequest.onHeadersReceived((details, callback) => {
        if (!isAllowedRequest(details.url, requestPolicy)) {
          callback({ cancel: true })
          return
        }

        callback({
          responseHeaders: {
            ...details.responseHeaders,
            'Content-Security-Policy': [PRODUCTION_CSP],
          },
        })
      })
    }
  }

  function assertTrustedIpcSender(event) {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      throw new Error('Untrusted IPC sender')
    }
    if (event.senderFrame !== event.sender.mainFrame) {
      throw new Error('IPC is only allowed from the main frame')
    }
    if (!isAllowedRequest(event.sender.getURL(), requestPolicy)) {
      throw new Error('IPC sender is outside the application boundary')
    }
  }

  function registerRosterIpc() {
    ipcMain.handle('roster:open', async (event) => {
      assertTrustedIpcSender(event)
      const selection = await dialog.showOpenDialog(mainWindow, {
        properties: ['openFile'],
        filters: textFileFilters,
      })
      if (selection.canceled || selection.filePaths.length !== 1) return { status: 'cancelled' }

      const filePath = selection.filePaths[0]
      const filename = path.basename(filePath)
      if (!isSafeTxtFilename(filename)) throw new TypeError('Selected file must be a safe .txt file')

      return {
        status: 'selected',
        filename,
        text: await fsPromises.readFile(filePath, 'utf8'),
      }
    })

    ipcMain.handle('roster:save', async (event, rawPayload) => {
      assertTrustedIpcSender(event)
      const { filename, text } = validateSavePayload(rawPayload)
      const selection = await dialog.showSaveDialog(mainWindow, {
        defaultPath: filename,
        filters: textFileFilters,
      })
      if (selection.canceled || !selection.filePath) return 'cancelled'
      if (!isSafeTxtFilename(path.basename(selection.filePath))) {
        throw new TypeError('Save destination must be a safe .txt file')
      }

      await fsPromises.writeFile(selection.filePath, text, 'utf8')
      return 'saved'
    })
  }

  function createWindow() {
    const allowedFileUrls = app.isPackaged
      ? createPackagedFileAllowlist(distRoot)
      : undefined
    requestPolicy = Object.freeze({
      isPackaged: app.isPackaged,
      distRoot,
      devServerUrl: DEV_SERVER_URL,
      ...(allowedFileUrls ? { allowedFileUrls } : {}),
    })

    const window = new BrowserWindow({
      width: 1100,
      height: 820,
      minWidth: 800,
      minHeight: 600,
      title: '乐可点名',
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: path.join(electronRoot, 'preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    })

    mainWindow = window
    installSessionSecurity(window)

    window.webContents.on('will-navigate', (event, targetUrl) => {
      if (!isAllowedNavigation(targetUrl, window.webContents.getURL(), requestPolicy)) {
        event.preventDefault()
      }
    })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.once('ready-to-show', () => window.show())
    window.on('closed', () => {
      if (mainWindow === window) mainWindow = null
    })

    if (app.isPackaged) {
      void window.loadFile(path.join(distRoot, 'index.html'))
    } else {
      void window.loadURL(DEV_SERVER_URL)
    }
  }

  function start() {
    app.on('web-contents-created', (_event, contents) => {
      contents.on('will-attach-webview', (event) => event.preventDefault())
    })
    app.on('window-all-closed', () => app.quit())

    return app.whenReady().then(() => {
      registerRosterIpc()
      createWindow()

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow()
      })
    })
  }

  return Object.freeze({ start })
}

module.exports = Object.freeze({ createMainRuntime })
