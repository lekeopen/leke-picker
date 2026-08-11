import {
  createElectronRosterFiles,
  type ElectronRosterFilesBridge,
} from './electronRosterFiles'
import { tauriRosterFiles } from './tauriRosterFiles'

export type RosterFileSelection =
  | { status: 'selected'; filename: string; text: string }
  | { status: 'cancelled' }

export type RosterSaveResult = 'saved' | 'cancelled' | 'started'

export interface RosterFilePort {
  openText(): Promise<RosterFileSelection>
  saveText(filename: string, text: string): Promise<RosterSaveResult>
}

export interface RosterFileEnvironment {
  electron: boolean
  tauri: boolean
}

export interface RosterFilePorts {
  browser: RosterFilePort
  tauri: RosterFilePort
  electron?: RosterFilePort
}

export interface BrowserUrlPort {
  createObjectURL(object: Blob): string
  revokeObjectURL(url: string): void
}

interface BrowserWritableFile {
  write(data: Blob): Promise<void>
  close(): Promise<void>
}

interface BrowserFileHandle {
  createWritable(): Promise<BrowserWritableFile>
}

interface BrowserSavePickerOptions {
  suggestedName?: string
  types?: Array<{
    description?: string
    accept: Record<string, string[]>
  }>
}

export interface BrowserSavePickerPort {
  showSaveFilePicker?(options: BrowserSavePickerOptions): Promise<BrowserFileHandle>
}

export function createBrowserRosterFiles(
  documentRef: Document = document,
  urlRef: BrowserUrlPort = URL,
  savePickerRef: BrowserSavePickerPort = globalThis as BrowserSavePickerPort,
): RosterFilePort {
  return {
    openText() {
      return new Promise((resolve, reject) => {
        const input = documentRef.createElement('input')
        input.type = 'file'
        input.accept = '.txt,text/plain'
        input.hidden = true

        const cleanup = () => {
          input.removeEventListener('change', onChange)
          input.removeEventListener('cancel', onCancel)
          input.remove()
        }

        const onCancel = () => {
          cleanup()
          resolve({ status: 'cancelled' })
        }

        const onChange = () => {
          const file = input.files?.[0]
          if (!file) {
            onCancel()
            return
          }

          cleanup()
          void file.text().then((text) => {
            resolve({ status: 'selected', filename: file.name, text })
          }, reject)
        }

        input.addEventListener('change', onChange)
        input.addEventListener('cancel', onCancel)
        try {
          documentRef.body.append(input)
          input.click()
        } catch (error) {
          cleanup()
          reject(error)
        }
      })
    },
    async saveText(filename, text) {
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })

      if (savePickerRef.showSaveFilePicker) {
        try {
          const handle = await savePickerRef.showSaveFilePicker({
            suggestedName: filename,
            types: [{
              description: 'UTF-8 文本名单',
              accept: { 'text/plain': ['.txt'] },
            }],
          })
          const writable = await handle.createWritable()
          await writable.write(blob)
          await writable.close()
          return 'saved'
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
          throw error
        }
      }

      let objectUrl: string | null = null
      let link: HTMLAnchorElement | null = null

      try {
        objectUrl = urlRef.createObjectURL(blob)
        link = documentRef.createElement('a')
        link.href = objectUrl
        link.download = filename
        link.hidden = true
        documentRef.body.append(link)
        link.click()
        return 'started'
      } finally {
        link?.remove()
        if (objectUrl !== null) urlRef.revokeObjectURL(objectUrl)
      }
    },
  }
}

export const browserRosterFiles: RosterFilePort = {
  openText: () => createBrowserRosterFiles().openText(),
  saveText: (filename, text) => createBrowserRosterFiles().saveText(filename, text),
}

export function selectRosterFilePort(
  environment: RosterFileEnvironment,
  ports: RosterFilePorts,
): RosterFilePort {
  if (environment.electron) return ports.electron ?? ports.browser
  if (environment.tauri) return ports.tauri
  return ports.browser
}

export function getRosterFilePort(): RosterFilePort {
  const runtime = globalThis as typeof globalThis & {
    lekeDesktopFiles?: ElectronRosterFilesBridge
    __TAURI_INTERNALS__?: unknown
  }
  const electronBridge = runtime.lekeDesktopFiles

  return selectRosterFilePort(
    {
      electron: electronBridge !== undefined,
      tauri: runtime.__TAURI_INTERNALS__ !== undefined,
    },
    {
      browser: browserRosterFiles,
      tauri: tauriRosterFiles,
      electron: electronBridge ? createElectronRosterFiles(electronBridge) : undefined,
    },
  )
}
