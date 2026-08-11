export interface AutosaveCoordinator {
  schedule(task: () => void): void
  suspend(): number
  resume(transaction: number): void
  complete(transaction: number): boolean
  discardPending(): void
}

export function createAutosaveCoordinator(delayMs: number): AutosaveCoordinator {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pendingTask: (() => void) | null = null
  let generation = 0
  let nextTransaction = 0
  let activeTransaction: number | null = null

  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  const arm = () => {
    if (!pendingTask || activeTransaction !== null) return

    clearTimer()
    const scheduledGeneration = ++generation
    timer = setTimeout(() => {
      if (scheduledGeneration !== generation || activeTransaction !== null) return

      const task = pendingTask
      pendingTask = null
      timer = null
      task?.()
    }, delayMs)
  }

  return {
    schedule(task) {
      pendingTask = task
      clearTimer()
      generation++
      arm()
    },
    suspend() {
      clearTimer()
      generation++
      activeTransaction = ++nextTransaction
      return activeTransaction
    },
    resume(transaction) {
      if (activeTransaction !== transaction) return
      activeTransaction = null
      arm()
    },
    complete(transaction) {
      if (activeTransaction !== transaction) return false
      activeTransaction = null
      pendingTask = null
      clearTimer()
      generation++
      return true
    },
    discardPending() {
      pendingTask = null
      clearTimer()
      generation++
    },
  }
}
