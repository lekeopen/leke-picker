import { describe, expect, it } from 'vitest'
import { createImportConfirmation, previewRosterImport, serializeRoster } from './rosterTransfer'

describe('roster transfer', () => {
  it('exports one UTF-8 name per line while preserving duplicates and order', () => {
    expect(serializeRoster(['王伟', '李明', '王伟'])).toBe('王伟\n李明\n王伟\n')
  })

  it('exports an empty roster as an empty file', () => {
    expect(serializeRoster([])).toBe('')
  })

  it('previews valid names and duplicate counts', () => {
    expect(previewRosterImport(' 王伟 \r\n\r\n李明\r\n王伟')).toEqual({
      names: ['王伟', '李明', '王伟'],
      validCount: 3,
      duplicates: [{ name: '王伟', count: 2 }],
    })
  })

  it('ignores blank files and does not create extra names from CRLF line endings', () => {
    expect(previewRosterImport('  \r\n\r\n')).toMatchObject({ validCount: 0, names: [] })
    expect(previewRosterImport('王伟\r\n李明\r\n')).toMatchObject({
      validCount: 2,
      names: ['王伟', '李明'],
    })
  })

  it('creates an explicit replacement warning', () => {
    const message = createImportConfirmation(previewRosterImport('王伟\n王伟'))
    expect(message).toContain('2 人')
    expect(message).toContain('王伟 × 2')
    expect(message).toContain('替换当前名单')
  })
})
