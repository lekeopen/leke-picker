import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

import viteConfig, { createViteConfig } from '../../vite.config'

const packageMetadata = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))

describe('lekeopen web distribution', () => {
  it('builds the online app for its fixed same-origin subpath', () => {
    expect(typeof viteConfig).toBe('object')

    const config = createViteConfig(true)

    expect(config.base).toBe('/products/leke-picker/app/')
    expect(config.build.outDir).toBe('dist-lekeopen')
    expect(packageMetadata.scripts['build:web:lekeopen']).toBe(
      'node scripts/buildWebDistribution.cjs && node scripts/verifyWebDistribution.cjs dist-lekeopen',
    )
  })

  it('adds crawler exclusion only to the online distribution', () => {
    const onlineConfig = createViteConfig(true)
    const desktopConfig = createViteConfig(false)
    const onlinePlugins = onlineConfig.plugins.flat(Infinity) as unknown as Array<{
      name?: string
      transformIndexHtml?: (html: string) => string
    }>
    const desktopPlugins = desktopConfig.plugins.flat(Infinity) as unknown as Array<{ name?: string }>
    const onlineHtmlPlugin = onlinePlugins.find((plugin) => plugin.name === 'lekeopen-web-noindex')

    expect(onlineHtmlPlugin?.transformIndexHtml?.('<head></head>')).toContain(
      '<meta name="robots" content="noindex, nofollow" />',
    )
    expect(desktopPlugins.some((plugin) => plugin.name === 'lekeopen-web-noindex')).toBe(false)
  })

  it('produces a verified artifact without analytics or machine-specific data', () => {
    const result = spawnSync('npm', ['run', 'build:web:lekeopen'], { encoding: 'utf8' })

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)

    const html = readFileSync(resolve('dist-lekeopen/index.html'), 'utf8')
    const bundle = readFileSync(resolve('dist-lekeopen', html.match(/assets\/[^"']+\.js/u)?.[0] ?? ''), 'utf8')
    const combined = `${html}\n${bundle}`

    expect(html).toContain('<meta name="robots" content="noindex, nofollow" />')
    expect(html).toContain('/products/leke-picker/app/assets/')
    expect(combined).not.toMatch(/clarity\.ms|uupelkp00u/u)
    expect(combined).not.toMatch(/(?:\/Users\/|\/private\/|\/Volumes\/|[A-Za-z]:\\Users\\)/u)

    const manifest = JSON.parse(readFileSync(resolve('dist-lekeopen/distribution-manifest.json'), 'utf8'))
    expect(manifest.base).toBe('/products/leke-picker/app/')
    expect(manifest.version).toBe('1.1.0')
    expect(manifest.files).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'index.html', sha256: expect.stringMatching(/^[a-f0-9]{64}$/u) }),
    ]))
  })
})
