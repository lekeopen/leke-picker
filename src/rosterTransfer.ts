import { createStudents, findDuplicates, parseNames, type DuplicateSummary } from './picker'

export interface RosterImportPreview {
  names: string[]
  validCount: number
  duplicates: DuplicateSummary[]
}

export function serializeRoster(names: readonly string[]): string {
  return names.length === 0 ? '' : `${names.join('\n')}\n`
}

export function previewRosterImport(text: string): RosterImportPreview {
  const names = parseNames(text.replaceAll('\r\n', '\n').replaceAll('\r', '\n'))
  return { names, validCount: names.length, duplicates: findDuplicates(createStudents(names)) }
}

export function createImportConfirmation(preview: RosterImportPreview): string {
  const duplicateText = preview.duplicates.length === 0
    ? '未发现完全重名。'
    : `发现重名：${preview.duplicates.map(({ name, count }) => `${name} × ${count}`).join('、')}。`
  return `将导入 ${preview.validCount} 人。${duplicateText}\n确定替换当前名单吗？`
}
