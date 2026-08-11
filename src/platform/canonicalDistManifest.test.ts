/// <reference types="node" />

import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createCanonicalDistManifest } from '../../scripts/canonicalDistManifest.cjs'

const expectedCanonicalText = '{"format":"leke-picker-dist-manifest-v1","files":[{"path":"assets/app.js","bytes":1,"sha256":"df7e70e5021544f4834bbee64a9e3789febc4be81470df629cad6ddb03320a5c"},{"path":"index.html","bytes":2,"sha256":"06f961b802bc46ee168555f066d28f4f0e9afdf3f88174c1ee6f9de004fc30a0"},{"path":"品牌.svg","bytes":3,"sha256":"3abcf23ccaaa045ccc1630a6e246be0afd7a0187c2b8aa221d28601b68e82da5"}]}\n'

describe('canonical dist manifest', () => {
  it('uses sorted relative paths, logical byte sizes, and file SHA-256 values', () => {
    const fixture = createFixture()
    try {
      const result = createCanonicalDistManifest(fixture.distRoot)

      expect(result.canonicalText).toBe(expectedCanonicalText)
      expect(result.sha256).toBe('c5fe0d4aa739e4051d7f1c970ddddcb6ee2713b0064452c4324cd527ce3003d9')
      expect(result.totalBytes).toBe(6)
      expect(result.files).toHaveLength(3)
      expect(result.canonicalText).not.toContain(fixture.root)
    } finally {
      fixture.cleanup()
    }
  })

  it('is independent of the absolute extraction directory', () => {
    const first = createFixture()
    const second = createFixture()
    try {
      expect(createCanonicalDistManifest(first.distRoot).sha256).toBe(
        'c5fe0d4aa739e4051d7f1c970ddddcb6ee2713b0064452c4324cd527ce3003d9',
      )
      expect(createCanonicalDistManifest(first.distRoot)).toEqual(
        createCanonicalDistManifest(second.distRoot),
      )
    } finally {
      first.cleanup()
      second.cleanup()
    }
  })

  it('changes the manifest hash when one packaged byte changes', () => {
    const fixture = createFixture()
    try {
      writeFileSync(join(fixture.distRoot, 'assets', 'app.js'), 'C')

      expect(createCanonicalDistManifest(fixture.distRoot).sha256).toBe(
        'f3e7f4c378dffa8d6c5fbb2914709b10c06d31cbe8dc13f8ba6576a15777e052',
      )
    } finally {
      fixture.cleanup()
    }
  })
})

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), 'leke-dist-manifest-'))
  const distRoot = join(root, 'dist')
  mkdirSync(join(distRoot, 'assets'), { recursive: true })
  writeFileSync(join(distRoot, '品牌.svg'), '骰')
  writeFileSync(join(distRoot, 'index.html'), 'A\n')
  writeFileSync(join(distRoot, 'assets', 'app.js'), 'B')

  return {
    root,
    distRoot,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}
