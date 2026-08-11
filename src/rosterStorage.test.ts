import { describe, expect, it } from 'vitest'
import { getRosterPersistenceView, persistRoster } from './rosterStorage'

describe('persistRoster', () => {
  it('reports saved only after writing the current roster', () => {
    const writes: Array<[string, string]> = []
    const storage = {
      setItem(key: string, value: string) {
        writes.push([key, value])
      },
    }

    expect(persistRoster(storage, 'roster', ['王伟', '李明'])).toBe('saved')
    expect(writes).toEqual([['roster', '["王伟","李明"]']])
  })

  it('reports failed when storage rejects the current write', () => {
    const storage = {
      setItem() {
        throw new DOMException('Quota exceeded', 'QuotaExceededError')
      },
    }

    expect(persistRoster(storage, 'roster', ['王伟'])).toBe('failed')
  })
})

describe('getRosterPersistenceView', () => {
  it('never presents a failed current write as saved', () => {
    expect(getRosterPersistenceView('failed', true)).toEqual({
      showSavedHint: false,
      showWarning: true,
    })
  })

  it('shows the saved hint only for a roster with a confirmed current write', () => {
    expect(getRosterPersistenceView('saved', true)).toEqual({
      showSavedHint: true,
      showWarning: false,
    })
    expect(getRosterPersistenceView('pending', true)).toEqual({
      showSavedHint: false,
      showWarning: false,
    })
    expect(getRosterPersistenceView('saved', false).showSavedHint).toBe(false)
  })
})
