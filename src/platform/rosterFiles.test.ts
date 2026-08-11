import { afterEach, describe, expect, it } from 'vitest'
import {
  browserRosterFiles,
  createBrowserRosterFiles,
  getRosterFilePort,
  selectRosterFilePort,
  type RosterFilePort,
} from './rosterFiles'

describe('getRosterFilePort', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'lekeDesktopFiles')
    Reflect.deleteProperty(globalThis, '__TAURI_INTERNALS__')
  })

  it('uses the browser adapter when no desktop adapter is registered', () => {
    expect(getRosterFilePort()).toBe(browserRosterFiles)
  })

  it('selects the browser adapter for an explicit browser environment', () => {
    const ports = createRosterFilePorts()

    expect(selectRosterFilePort({ electron: false, tauri: false }, ports)).toBe(ports.browser)
  })

  it('selects the Tauri adapter for an explicit Tauri environment', () => {
    const ports = createRosterFilePorts()

    expect(selectRosterFilePort({ electron: false, tauri: true }, ports)).toBe(ports.tauri)
  })

  it('gives an injected Electron adapter priority over Tauri', () => {
    const ports = createRosterFilePorts()

    expect(selectRosterFilePort({ electron: true, tauri: true }, ports)).toBe(ports.electron)
  })

  it('does not fall through to Tauri when the Electron adapter is not registered yet', () => {
    const { electron: _electron, ...ports } = createRosterFilePorts()

    expect(selectRosterFilePort({ electron: true, tauri: true }, ports)).toBe(ports.browser)
  })

  it('uses the Electron bridge when both desktop globals are present', async () => {
    Object.assign(globalThis, {
      __TAURI_INTERNALS__: {},
      lekeDesktopFiles: {
        async openText() {
          return { status: 'selected' as const, filename: '电子名单.txt', text: '王伟\n' }
        },
        async saveText() {
          return 'saved' as const
        },
      },
    })

    await expect(getRosterFilePort().openText()).resolves.toEqual({
      status: 'selected',
      filename: '电子名单.txt',
      text: '王伟\n',
    })
  })
})

describe('browser roster files', () => {
  it('reads the selected plain-text file without using the real filesystem', async () => {
    const input = createFakeInput({ name: '名单.txt', text: async () => '王伟\n李明' })
    const files = createBrowserRosterFiles(createFakeDocument(input), createFakeUrl())

    await expect(files.openText()).resolves.toEqual({
      status: 'selected',
      filename: '名单.txt',
      text: '王伟\n李明',
    })
    expect(input.accept).toBe('.txt,text/plain')
    expect(input.hidden).toBe(true)
    expect(input.removed).toBe(true)
    expect(input.listenerCount).toBe(0)
  })

  it('returns cancelled when the file dialog is cancelled', async () => {
    const input = createFakeInput(null)
    const files = createBrowserRosterFiles(createFakeDocument(input), createFakeUrl())

    await expect(files.openText()).resolves.toEqual({ status: 'cancelled' })
    expect(input.removed).toBe(true)
    expect(input.listenerCount).toBe(0)
  })

  it('returns cancelled and cleans up when change has no selected file', async () => {
    const input = createFakeInput(null, { event: 'change' })
    const files = createBrowserRosterFiles(createFakeDocument(input), createFakeUrl())

    await expect(files.openText()).resolves.toEqual({ status: 'cancelled' })
    expect(input.removed).toBe(true)
    expect(input.listenerCount).toBe(0)
  })

  it.each(['append', 'click'] as const)(
    'rejects and cleans up when input %s throws synchronously',
    async (failure) => {
      const input = createFakeInput(null, failure === 'click' ? { clickError: new Error('click failed') } : {})
      const document = createFakeDocument(input, createFakeLink(), {
        appendError: failure === 'append' ? new Error('append failed') : undefined,
      })
      const files = createBrowserRosterFiles(document, createFakeUrl())

      await expect(files.openText()).rejects.toThrow(`${failure} failed`)
      expect(input.removed).toBe(true)
      expect(input.listenerCount).toBe(0)
    },
  )

  it('writes through the observable file picker before reporting saved', async () => {
    const picker = createFakeSavePicker()
    const files = createBrowserRosterFiles(
      createFakeDocument(createFakeInput(null)),
      createFakeUrl(),
      picker,
    )

    await expect(files.saveText('乐可点名-名单.txt', '王伟\n李明\n')).resolves.toBe('saved')

    expect(picker.suggestedName).toBe('乐可点名-名单.txt')
    expect(picker.writes).toHaveLength(1)
    await expect(picker.writes[0].text()).resolves.toBe('王伟\n李明\n')
    expect(picker.writes[0].type).toBe('text/plain;charset=utf-8')
    expect(picker.closed).toBe(true)
  })

  it('reports file-picker cancellation without claiming a save', async () => {
    const files = createBrowserRosterFiles(
      createFakeDocument(createFakeInput(null)),
      createFakeUrl(),
      {
        async showSaveFilePicker() {
          throw new DOMException('The user aborted a request.', 'AbortError')
        },
      },
    )

    await expect(files.saveText('乐可点名-名单.txt', '王伟\n')).resolves.toBe('cancelled')
  })

  it('starts an anchor download without claiming that the file was saved', async () => {
    const link = createFakeLink()
    const url = createFakeUrl()
    const files = createBrowserRosterFiles(createFakeDocument(createFakeInput(null), link), url)

    await expect(files.saveText('乐可点名-名单.txt', '王伟\n李明\n')).resolves.toBe('started')

    expect(link.download).toBe('乐可点名-名单.txt')
    expect(link.href).toBe('blob:roster')
    expect(link.clicked).toBe(true)
    expect(link.removed).toBe(true)
    expect(url.revoked).toEqual(['blob:roster'])
    expect(url.blobs).toHaveLength(1)
    await expect(url.blobs[0].text()).resolves.toBe('王伟\n李明\n')
    expect(url.blobs[0].type).toBe('text/plain;charset=utf-8')
  })

  it('revokes the object URL when anchor creation throws', async () => {
    const url = createFakeUrl()
    const document = createFakeDocument(createFakeInput(null), createFakeLink(), {
      anchorError: new Error('anchor failed'),
    })
    const files = createBrowserRosterFiles(document, url)

    await expect(files.saveText('名单.txt', '王伟\n')).rejects.toThrow('anchor failed')
    expect(url.revoked).toEqual(['blob:roster'])
  })

  it.each(['append', 'click'] as const)(
    'removes the anchor and revokes the URL when anchor %s throws',
    async (failure) => {
      const link = createFakeLink(failure === 'click' ? new Error('click failed') : undefined)
      const url = createFakeUrl()
      const document = createFakeDocument(createFakeInput(null), link, {
        appendError: failure === 'append' ? new Error('append failed') : undefined,
      })
      const files = createBrowserRosterFiles(document, url)

      await expect(files.saveText('名单.txt', '王伟\n')).rejects.toThrow(`${failure} failed`)
      expect(link.removed).toBe(true)
      expect(url.revoked).toEqual(['blob:roster'])
    },
  )
})

function createFakeInput(
  file: { name: string; text: () => Promise<string> } | null,
  options: { event?: 'change' | 'cancel'; clickError?: Error } = {},
) {
  const listeners = new Map<string, () => void>()
  return {
    accept: '',
    hidden: false,
    files: file ? [file] : null,
    removed: false,
    get listenerCount() {
      return listeners.size
    },
    addEventListener(type: string, listener: () => void) {
      listeners.set(type, listener)
    },
    removeEventListener(type: string) {
      listeners.delete(type)
    },
    click() {
      if (options.clickError) throw options.clickError
      listeners.get(options.event ?? (file ? 'change' : 'cancel'))?.()
    },
    remove() {
      this.removed = true
    },
  }
}

function createFakeLink(clickError?: Error) {
  return {
    href: '',
    download: '',
    clicked: false,
    removed: false,
    click() {
      if (clickError) throw clickError
      this.clicked = true
    },
    remove() {
      this.removed = true
    },
  }
}

function createFakeDocument(
  input: ReturnType<typeof createFakeInput>,
  link = createFakeLink(),
  options: { appendError?: Error; anchorError?: Error } = {},
) {
  return {
    body: {
      append() {
        if (options.appendError) throw options.appendError
      },
    },
    createElement(tagName: string) {
      if (tagName === 'input') return input
      if (options.anchorError) throw options.anchorError
      return link
    },
  } as unknown as Document
}

function createFakeUrl() {
  return {
    blobs: [] as Blob[],
    revoked: [] as string[],
    createObjectURL(blob: Blob) {
      this.blobs.push(blob)
      return 'blob:roster'
    },
    revokeObjectURL(url: string) {
      this.revoked.push(url)
    },
  }
}

function createFakeSavePicker() {
  return {
    suggestedName: '',
    writes: [] as Blob[],
    closed: false,
    async showSaveFilePicker(options: { suggestedName?: string }) {
      this.suggestedName = options.suggestedName ?? ''
      return {
        createWritable: async () => ({
          write: async (blob: Blob) => {
            this.writes.push(blob)
          },
          close: async () => {
            this.closed = true
          },
        }),
      }
    },
  }
}

function createRosterFilePorts() {
  return {
    browser: createStubRosterFilePort(),
    tauri: createStubRosterFilePort(),
    electron: createStubRosterFilePort(),
  }
}

function createStubRosterFilePort(): RosterFilePort {
  return {
    async openText() {
      return { status: 'cancelled' }
    },
    async saveText() {
      return 'cancelled'
    },
  }
}
