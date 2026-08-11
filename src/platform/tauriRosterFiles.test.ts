import { describe, expect, it } from 'vitest'
import { createTauriRosterFiles } from './tauriRosterFiles'

describe('Tauri roster files', () => {
  it('returns cancelled when the native open dialog is cancelled', async () => {
    const dependencies = createFakeTauriDependencies({ openPath: null })
    const files = createTauriRosterFiles(dependencies)

    await expect(files.openText()).resolves.toEqual({ status: 'cancelled' })
    expect(dependencies.readPaths).toEqual([])
  })

  it('reads the selected txt file through the native filesystem port', async () => {
    const dependencies = createFakeTauriDependencies({
      openPath: 'C:\\名单\\一年级.txt',
      text: '王伟\n李明',
    })
    const files = createTauriRosterFiles(dependencies)

    await expect(files.openText()).resolves.toEqual({
      status: 'selected',
      filename: '一年级.txt',
      text: '王伟\n李明',
    })
    expect(dependencies.openOptions).toEqual({
      multiple: false,
      filters: [{ name: '文本名单', extensions: ['txt'] }],
    })
    expect(dependencies.readPaths).toEqual(['C:\\名单\\一年级.txt'])
  })

  it('propagates native text read failures', async () => {
    const dependencies = createFakeTauriDependencies({
      openPath: '/名单/一年级.txt',
      readError: new Error('read failed'),
    })

    await expect(createTauriRosterFiles(dependencies).openText()).rejects.toThrow('read failed')
  })

  it.each([
    'C:\\名单\\一年级.csv',
    'C:\\名单\\一年级.txt.exe',
    '/名单/无扩展名',
  ])('rejects a non-txt open selection before reading: %s', async (openPath) => {
    const dependencies = createFakeTauriDependencies({ openPath })

    await expect(createTauriRosterFiles(dependencies).openText())
      .rejects.toThrow('选择的名单必须是 .txt 文件')
    expect(dependencies.readPaths).toEqual([])
  })

  it('accepts an uppercase txt extension returned by the open dialog', async () => {
    const dependencies = createFakeTauriDependencies({
      openPath: 'C:\\名单\\一年级.TXT',
      text: '王伟',
    })

    await expect(createTauriRosterFiles(dependencies).openText()).resolves.toMatchObject({
      status: 'selected',
      filename: '一年级.TXT',
    })
  })

  it('returns cancelled when the native save dialog is cancelled', async () => {
    const dependencies = createFakeTauriDependencies({ savePath: null })
    const files = createTauriRosterFiles(dependencies)

    await expect(files.saveText('乐可点名-名单.txt', '王伟\n')).resolves.toBe('cancelled')
    expect(dependencies.writeCalls).toEqual([])
  })

  it('reports saved only after the native text write completes', async () => {
    let finishWrite: () => void = () => undefined
    const dependencies = createFakeTauriDependencies({
      savePath: 'C:\\名单\\乐可点名-名单.txt',
      writePromise: new Promise<void>((resolve) => {
        finishWrite = resolve
      }),
    })
    const files = createTauriRosterFiles(dependencies)
    let saveSettled = false
    const saveResult = files.saveText('乐可点名-名单.txt', '王伟\n李明\n').then((result) => {
      saveSettled = true
      return result
    })

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(saveSettled).toBe(false)
    finishWrite()
    await expect(saveResult).resolves.toBe('saved')
    expect(dependencies.saveOptions).toEqual({
      defaultPath: '乐可点名-名单.txt',
      filters: [{ name: '文本名单', extensions: ['txt'] }],
    })
    expect(dependencies.writeCalls).toEqual([{
      path: 'C:\\名单\\乐可点名-名单.txt',
      text: '王伟\n李明\n',
    }])
  })

  it('propagates native text write failures instead of claiming a save', async () => {
    const dependencies = createFakeTauriDependencies({
      savePath: '/名单/乐可点名-名单.txt',
      writeError: new Error('write failed'),
    })

    await expect(
      createTauriRosterFiles(dependencies).saveText('乐可点名-名单.txt', '王伟\n'),
    ).rejects.toThrow('write failed')
  })

  it.each([
    'C:\\名单\\乐可点名-名单.csv',
    'C:\\名单\\乐可点名-名单.txt.exe',
    '/名单/无扩展名',
  ])('rejects a non-txt save destination before writing: %s', async (savePath) => {
    const dependencies = createFakeTauriDependencies({ savePath })

    await expect(
      createTauriRosterFiles(dependencies).saveText('乐可点名-名单.txt', '王伟\n'),
    ).rejects.toThrow('保存位置必须使用 .txt 扩展名')
    expect(dependencies.writeCalls).toEqual([])
  })

  it('accepts an uppercase txt extension returned by the save dialog', async () => {
    const dependencies = createFakeTauriDependencies({
      savePath: 'C:\\名单\\乐可点名-名单.TXT',
    })

    await expect(
      createTauriRosterFiles(dependencies).saveText('乐可点名-名单.txt', '王伟\n'),
    ).resolves.toBe('saved')
  })
})

function createFakeTauriDependencies(options: {
  openPath?: string | null
  savePath?: string | null
  text?: string
  readError?: Error
  writeError?: Error
  writePromise?: Promise<void>
} = {}) {
  return {
    openOptions: undefined as unknown,
    saveOptions: undefined as unknown,
    readPaths: [] as string[],
    writeCalls: [] as Array<{ path: string; text: string }>,
    async open(dialogOptions: unknown) {
      this.openOptions = dialogOptions
      return options.openPath ?? null
    },
    async save(dialogOptions: unknown) {
      this.saveOptions = dialogOptions
      return options.savePath ?? null
    },
    async readTextFile(path: string) {
      this.readPaths.push(path)
      if (options.readError) throw options.readError
      return options.text ?? ''
    },
    async writeTextFile(path: string, text: string) {
      if (options.writeError) throw options.writeError
      await options.writePromise
      this.writeCalls.push({ path, text })
    },
  }
}
