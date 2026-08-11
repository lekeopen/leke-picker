import { describe, expect, it } from 'vitest'
import { getRosterSaveNotice } from './rosterSaveNotice'

describe('getRosterSaveNotice', () => {
  it('distinguishes a completed save from an unobservable browser download', () => {
    expect(getRosterSaveNotice('saved')).toBe('✅ 名单已导出')
    expect(getRosterSaveNotice('started')).toBe('⬇️ 已开始下载')
  })

  it('stays silent when the user cancels', () => {
    expect(getRosterSaveNotice('cancelled')).toBeNull()
  })
})
