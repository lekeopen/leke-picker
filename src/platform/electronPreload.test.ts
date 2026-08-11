/// <reference types="node" />

import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

describe('Electron preload bridge', () => {
  it('exposes one frozen bridge backed by exactly the two roster IPC channels', async () => {
    const exposed: Array<{ name: string; api: unknown }> = []
    const invocations: Array<{ channel: string; payload?: unknown }> = []
    const source = readFileSync(new URL('../../electron/preload.cjs', import.meta.url), 'utf8')

    vm.runInNewContext(source, {
      require(specifier: string) {
        if (specifier !== 'electron') throw new Error(`Unexpected preload dependency: ${specifier}`)
        return {
          contextBridge: {
            exposeInMainWorld(name: string, api: unknown) {
              exposed.push({ name, api })
            },
          },
          ipcRenderer: {
            invoke(channel: string, payload?: unknown) {
              invocations.push({ channel, ...(payload === undefined ? {} : { payload }) })
              return Promise.resolve(channel === 'roster:open' ? { status: 'cancelled' } : 'saved')
            },
          },
        }
      },
    }, { filename: 'electron/preload.cjs' })

    expect(exposed).toHaveLength(1)
    expect(exposed[0].name).toBe('lekeDesktopFiles')
    const api = exposed[0].api as {
      openText(): Promise<unknown>
      saveText(filename: string, text: string): Promise<unknown>
    }
    expect(Object.keys(api)).toEqual(['openText', 'saveText'])
    expect(Object.isFrozen(api)).toBe(true)
    await expect(api.openText()).resolves.toEqual({ status: 'cancelled' })
    await expect(api.saveText('名单.txt', '王伟\n')).resolves.toBe('saved')
    expect(invocations).toEqual([
      { channel: 'roster:open' },
      { channel: 'roster:save', payload: { filename: '名单.txt', text: '王伟\n' } },
    ])
  })
})
