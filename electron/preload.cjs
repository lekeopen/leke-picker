'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('lekeDesktopFiles', Object.freeze({
  openText: () => ipcRenderer.invoke('roster:open'),
  saveText: (filename, text) => ipcRenderer.invoke('roster:save', { filename, text }),
}))
