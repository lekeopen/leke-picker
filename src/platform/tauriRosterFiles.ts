import { open, save } from '@tauri-apps/plugin-dialog'
import { readTextFile, writeTextFile } from '@tauri-apps/plugin-fs'
import type { RosterFilePort } from './rosterFiles'

interface TauriDialogFilter {
  name: string
  extensions: string[]
}

interface TauriOpenDialogOptions {
  multiple: false
  filters: TauriDialogFilter[]
}

interface TauriSaveDialogOptions {
  defaultPath: string
  filters: TauriDialogFilter[]
}

export interface TauriRosterFileDependencies {
  open(options: TauriOpenDialogOptions): Promise<string | null>
  save(options: TauriSaveDialogOptions): Promise<string | null>
  readTextFile(path: string): Promise<string>
  writeTextFile(path: string, text: string): Promise<void>
}

const textRosterFilter = [{ name: '文本名单', extensions: ['txt'] }]

function hasTxtExtension(path: string) {
  return /\.txt$/i.test(path)
}

const tauriRosterFileDependencies: TauriRosterFileDependencies = {
  open: (options) => open(options),
  save: (options) => save(options),
  readTextFile,
  writeTextFile,
}

export function createTauriRosterFiles(
  dependencies: TauriRosterFileDependencies = tauriRosterFileDependencies,
): RosterFilePort {
  return {
    async openText() {
      const path = await dependencies.open({
        multiple: false,
        filters: textRosterFilter,
      })
      if (!path) return { status: 'cancelled' }
      if (!hasTxtExtension(path)) throw new TypeError('选择的名单必须是 .txt 文件')

      return {
        status: 'selected',
        filename: path.split(/[\\/]/).at(-1) || '名单.txt',
        text: await dependencies.readTextFile(path),
      }
    },
    async saveText(filename, text) {
      const path = await dependencies.save({
        defaultPath: filename,
        filters: textRosterFilter,
      })
      if (!path) return 'cancelled'
      if (!hasTxtExtension(path)) throw new TypeError('保存位置必须使用 .txt 扩展名')

      await dependencies.writeTextFile(path, text)
      return 'saved'
    },
  }
}

export const tauriRosterFiles = createTauriRosterFiles()
