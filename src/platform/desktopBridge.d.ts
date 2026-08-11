import type { ElectronRosterFilesBridge } from './electronRosterFiles'

declare global {
  interface Window {
    readonly lekeDesktopFiles?: ElectronRosterFilesBridge
  }
}

export {}
