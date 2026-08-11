/// <reference types="node" />

import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('public repository governance', () => {
  it('accepts the checked-in open-source and brand governance contract', () => {
    const output = execFileSync(
      process.execPath,
      [resolve('scripts/verifyPublicGovernance.cjs')],
      { encoding: 'utf8' },
    )

    expect(output.trim()).toBe('Verified public repository governance contract.')
  })
})
