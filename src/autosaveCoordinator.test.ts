import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAutosaveCoordinator } from './autosaveCoordinator'

describe('autosave coordinator', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds a pending save during import and resumes it after cancellation', () => {
    vi.useFakeTimers()
    const saved: string[] = []
    const autosave = createAutosaveCoordinator(800)

    autosave.schedule(() => saved.push('edited roster'))
    const transaction = autosave.suspend()

    vi.advanceTimersByTime(1_600)
    expect(saved).toEqual([])

    autosave.resume(transaction)
    vi.advanceTimersByTime(799)
    expect(saved).toEqual([])
    vi.advanceTimersByTime(1)
    expect(saved).toEqual(['edited roster'])
  })

  it('keeps only the latest edit made while import is suspended', () => {
    vi.useFakeTimers()
    const saved: string[] = []
    const autosave = createAutosaveCoordinator(800)

    autosave.schedule(() => saved.push('first edit'))
    const transaction = autosave.suspend()
    autosave.schedule(() => saved.push('latest edit'))

    autosave.resume(transaction)
    vi.advanceTimersByTime(800)

    expect(saved).toEqual(['latest edit'])
  })

  it('discards the pending save only after a successful import', () => {
    vi.useFakeTimers()
    const saved: string[] = []
    const autosave = createAutosaveCoordinator(800)

    autosave.schedule(() => saved.push('edited roster'))
    const transaction = autosave.suspend()
    autosave.complete(transaction)
    vi.advanceTimersByTime(1_600)

    expect(saved).toEqual([])
  })

  it('ignores stale transaction exits when a newer import is active', () => {
    vi.useFakeTimers()
    const saved: string[] = []
    const autosave = createAutosaveCoordinator(800)

    autosave.schedule(() => saved.push('edited roster'))
    const staleTransaction = autosave.suspend()
    const activeTransaction = autosave.suspend()

    expect(autosave.complete(staleTransaction)).toBe(false)
    autosave.resume(staleTransaction)
    vi.advanceTimersByTime(800)
    expect(saved).toEqual([])

    autosave.resume(activeTransaction)
    vi.advanceTimersByTime(800)
    expect(saved).toEqual(['edited roster'])
  })
})
