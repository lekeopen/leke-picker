/// <reference types="node" />

import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'

const temporaryRoots: string[] = []

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('authoritative direct-node Electron build entry', () => {
  it('never executes dangling malicious npm pre/post Electron hooks', () => {
    const root = mkdtempSync(join(tmpdir(), 'leke-direct-electron-build-'))
    temporaryRoots.push(root)
    cpSync(resolve('electron'), join(root, 'electron'), { recursive: true })
    cpSync(resolve('scripts'), join(root, 'scripts'), { recursive: true })

    const marker = join(root, 'npm-hook-executed')
    const packageMetadata = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))
    packageMetadata.scripts['preelectron:package:win7:x64'] = createMarkerCommand(marker)
    packageMetadata.scripts['postelectron:package:win7:x64'] = createMarkerCommand(marker)
    writeFileSync(join(root, 'package.json'), JSON.stringify(packageMetadata))

    const result = spawnSync(
      process.execPath,
      [join(root, 'scripts/buildElectronWin7.cjs'), 'x64', 'unpacked'],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, NODE_PATH: resolve('node_modules') },
      },
    )

    expect(result.status).not.toBe(0)
    expect(`${result.stdout}\n${result.stderr}`).toContain('forbidden npm lifecycle script')
    expect(existsSync(marker)).toBe(false)
  })
})

function createMarkerCommand(marker: string) {
  return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`,
  )}`
}
