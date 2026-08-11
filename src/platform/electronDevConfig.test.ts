/// <reference types="node" />

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import viteConfig from '../../vite.config'

describe('Electron development server configuration', () => {
  it('binds only the fixed loopback Vite port and fails when it is occupied', () => {
    expect(viteConfig.server).toEqual({
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
    })
  })

  it('starts Vite and waits on the same fixed origin', () => {
    const packageJson = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { scripts: Record<string, string> }

    expect(packageJson.scripts['electron:dev']).toBe(
      'concurrently --kill-others "vite --host 127.0.0.1 --port 5173 --strictPort" '
      + '"wait-on http-get://127.0.0.1:5173 && electron ."',
    )
  })

  it('uses the same fixed loopback origin in the Tauri development shell', () => {
    const tauriConfig = JSON.parse(
      readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
    ) as {
      build: { beforeDevCommand: string; devUrl: string }
      app: { security: { devCsp?: string } }
    }

    expect(tauriConfig.build.beforeDevCommand)
      .toBe('npm run dev -- --host 127.0.0.1 --port 5173 --strictPort')
    expect(tauriConfig.build.devUrl).toBe('http://127.0.0.1:5173')
    expect(tauriConfig.app.security.devCsp).toContain('ws://127.0.0.1:5173')
    expect(tauriConfig.app.security.devCsp).not.toContain('http://localhost:5173')
    expect(tauriConfig.app.security.devCsp).not.toContain('ws://localhost:5173')
  })
})
