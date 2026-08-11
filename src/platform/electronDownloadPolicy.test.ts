/// <reference types="node" />

import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const temporaryRoots: string[] = []
const packageMetadata = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('electron-builder download policy integration', () => {
  it('passes pinned checksums and enabled validation to the actual downloader for both Windows architectures', async () => {
    const root = mkdtempSync(join(tmpdir(), 'leke-electron-download-policy-'))
    temporaryRoots.push(root)
    const archive = join(root, 'electron.zip')
    writeFileSync(archive, 'download interception fixture')

    const appBuilderRequire = createRequire(resolve('node_modules/app-builder-lib/out/util/electronGet.js'))
    const electronGet = appBuilderRequire('@electron/get') as {
      downloadArtifact(options: Record<string, any>): Promise<string>
    }
    const originalDownloadArtifact = electronGet.downloadArtifact
    const calls: Array<Record<string, any>> = []
    electronGet.downloadArtifact = async (options) => {
      calls.push(options)
      return archive
    }

    try {
      const { downloadElectronArtifactZip } = appBuilderRequire(
        resolve('node_modules/app-builder-lib/out/util/electronGet.js'),
      ) as {
        downloadElectronArtifactZip(options: Record<string, any>): Promise<string>
      }
      for (const arch of ['x64', 'ia32']) {
        await downloadElectronArtifactZip({
          electronDownload: packageMetadata.build.electronDownload,
          arch,
          version: packageMetadata.build.electronVersion,
          platformName: 'win32',
          artifactName: 'electron',
          cacheDir: root,
        })
      }
    } finally {
      electronGet.downloadArtifact = originalDownloadArtifact
    }

    expect(calls).toHaveLength(2)
    for (const [index, arch] of ['x64', 'ia32'].entries()) {
      const call = calls[index]
      expect(call).toMatchObject({
        platform: 'win32',
        arch,
        version: '22.3.27',
        artifactName: 'electron',
        unsafelyDisableChecksums: false,
        checksums: packageMetadata.build.electronDownload.checksums,
      })
      expect(call.checksums[`electron-v22.3.27-win32-${arch}.zip`])
        .toMatch(/^[a-f0-9]{64}$/u)
    }
  })
})
