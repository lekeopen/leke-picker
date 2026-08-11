import { describe, expect, it } from 'vitest'
import { getProductMarkUrl } from './brandAssets'

describe('getProductMarkUrl', () => {
  it('keeps the packaged Logo relative to the current file URL', () => {
    expect(getProductMarkUrl('./')).toBe('./brand/leke-picker-mark.svg')
  })

  it('keeps the development Logo rooted at the configured web base', () => {
    expect(getProductMarkUrl('/')).toBe('/brand/leke-picker-mark.svg')
  })
})
