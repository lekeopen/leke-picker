export type RosterPersistenceStatus = 'pending' | 'saved' | 'failed'
export type RosterWriteResult = Exclude<RosterPersistenceStatus, 'pending'>

export interface RosterPersistenceView {
  showSavedHint: boolean
  showWarning: boolean
}

export interface RosterStoragePort {
  setItem(key: string, value: string): void
}

export function persistRoster(
  storage: RosterStoragePort,
  key: string,
  names: readonly string[],
): RosterWriteResult {
  try {
    storage.setItem(key, JSON.stringify(names))
    return 'saved'
  } catch {
    return 'failed'
  }
}

export function getRosterPersistenceView(
  status: RosterPersistenceStatus,
  hasRoster: boolean,
): RosterPersistenceView {
  return {
    showSavedHint: status === 'saved' && hasRoster,
    showWarning: status === 'failed',
  }
}
