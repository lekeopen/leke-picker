import type { RosterFilePort, RosterFileSelection, RosterSaveResult } from './rosterFiles'

export interface ElectronRosterFilesBridge {
  openText(): Promise<RosterFileSelection>
  saveText(filename: string, text: string): Promise<Exclude<RosterSaveResult, 'started'>>
}

export function createElectronRosterFiles(bridge: ElectronRosterFilesBridge): RosterFilePort {
  return {
    openText: () => bridge.openText(),
    saveText: (filename, text) => bridge.saveText(filename, text),
  }
}
