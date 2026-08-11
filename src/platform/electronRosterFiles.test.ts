import { describe, expect, it } from 'vitest'
import { createElectronRosterFiles } from './electronRosterFiles'

describe('Electron roster files', () => {
  it('propagates a selected text roster unchanged', async () => {
    const bridge = createFakeBridge({
      openResult: { status: 'selected', filename: '一年级.txt', text: '王伟\n李明' },
    })

    await expect(createElectronRosterFiles(bridge).openText()).resolves.toEqual({
      status: 'selected',
      filename: '一年级.txt',
      text: '王伟\n李明',
    })
  })

  it('propagates native open cancellation unchanged', async () => {
    const bridge = createFakeBridge({ openResult: { status: 'cancelled' } })

    await expect(createElectronRosterFiles(bridge).openText()).resolves.toEqual({
      status: 'cancelled',
    })
  })

  it('propagates open errors without replacing their identity', async () => {
    const openError = new Error('open failed')
    const bridge = createFakeBridge({ openError })

    await expect(createElectronRosterFiles(bridge).openText()).rejects.toBe(openError)
  })

  it('passes the filename and text through and propagates saved', async () => {
    const bridge = createFakeBridge({ saveResult: 'saved' })

    await expect(
      createElectronRosterFiles(bridge).saveText('乐可点名-名单.txt', '王伟\n李明\n'),
    ).resolves.toBe('saved')
    expect(bridge.saveCalls).toEqual([{
      filename: '乐可点名-名单.txt',
      text: '王伟\n李明\n',
    }])
  })

  it('propagates native save cancellation unchanged', async () => {
    const bridge = createFakeBridge({ saveResult: 'cancelled' })

    await expect(createElectronRosterFiles(bridge).saveText('名单.txt', '')).resolves.toBe(
      'cancelled',
    )
  })

  it('propagates save errors without replacing their identity', async () => {
    const saveError = new Error('save failed')
    const bridge = createFakeBridge({ saveError })

    await expect(createElectronRosterFiles(bridge).saveText('名单.txt', '王伟')).rejects.toBe(
      saveError,
    )
  })
})

function createFakeBridge(options: {
  openResult?: { status: 'selected'; filename: string; text: string } | { status: 'cancelled' }
  saveResult?: 'saved' | 'cancelled'
  openError?: Error
  saveError?: Error
} = {}) {
  return {
    saveCalls: [] as Array<{ filename: string; text: string }>,
    async openText() {
      if (options.openError) throw options.openError
      return options.openResult ?? { status: 'cancelled' as const }
    },
    async saveText(filename: string, text: string) {
      this.saveCalls.push({ filename, text })
      if (options.saveError) throw options.saveError
      return options.saveResult ?? 'cancelled'
    },
  }
}
