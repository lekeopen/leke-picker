import type { RosterSaveResult } from './platform/rosterFiles'

export function getRosterSaveNotice(result: RosterSaveResult): string | null {
  switch (result) {
    case 'saved':
      return '✅ 名单已导出'
    case 'started':
      return '⬇️ 已开始下载'
    case 'cancelled':
      return null
  }
}
