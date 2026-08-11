import { describe, expect, it } from 'vitest'
import { PRODUCT_BRAND } from './brand'

describe('PRODUCT_BRAND', () => {
  it('keeps the approved product and parent-brand identity together', () => {
    expect(PRODUCT_BRAND).toEqual({
      name: '乐可点名',
      subtitle: '课堂随机点名工具',
      endorsement: '乐可开源出品',
      organization: '天水乐可信息技术有限公司',
      website: 'https://lekeopen.com/',
    })
  })
})
