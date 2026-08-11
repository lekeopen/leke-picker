'use strict'

const { app, BrowserWindow, dialog, ipcMain } = require('electron')
const fsPromises = require('node:fs/promises')
const path = require('node:path')
const { createMainRuntime } = require('./mainRuntime.cjs')

const runtime = createMainRuntime({
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  fsPromises,
  electronRoot: __dirname,
  appRoot: path.join(__dirname, '..'),
})

void runtime.start()
