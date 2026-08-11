export interface Student {
  id: string
  name: string
  displayName: string
}

export interface DuplicateSummary {
  name: string
  count: number
}

export interface PreparedRoster {
  names: string[]
  students: Student[]
  pickedIds: string[]
  changed: boolean
}

const CLEAR_ROSTER_CONFIRMATION =
  '确定要清空全部名单吗？这将删除当前浏览器中保存的名单，且无法撤销。'

export function parseNames(text: string): string[] {
  return text
    .split('\n')
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
}

export function createStudents(names: readonly string[]): Student[] {
  const totals = new Map<string, number>()
  const occurrences = new Map<string, number>()

  for (const name of names) {
    totals.set(name, (totals.get(name) ?? 0) + 1)
  }

  return names.map((name) => {
    const occurrence = (occurrences.get(name) ?? 0) + 1
    occurrences.set(name, occurrence)

    return {
      id: `${name}::${occurrence}`,
      name,
      displayName: (totals.get(name) ?? 0) > 1 ? `${name}（${occurrence}）` : name,
    }
  })
}

export function findDuplicates(students: readonly Student[]): DuplicateSummary[] {
  const counts = new Map<string, number>()

  for (const student of students) {
    counts.set(student.name, (counts.get(student.name) ?? 0) + 1)
  }

  return [...counts]
    .filter(([, count]) => count > 1)
    .map(([name, count]) => ({ name, count }))
}

export function pickRandom<T>(
  items: readonly T[],
  count: number,
  random: () => number = Math.random,
): T[] {
  const shuffled = [...items]

  for (let index = shuffled.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(random() * (index + 1))
    ;[shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]]
  }

  return shuffled.slice(0, Math.min(Math.max(0, count), shuffled.length))
}

export function prepareRosterForPick(
  inputText: string,
  currentNames: readonly string[],
  currentPickedIds: readonly string[],
): PreparedRoster {
  const names = parseNames(inputText)
  const changed = names.length !== currentNames.length
    || names.some((name, index) => name !== currentNames[index])

  return {
    names,
    students: createStudents(names),
    pickedIds: changed ? [] : [...currentPickedIds],
    changed,
  }
}

export function requestRosterClear(confirm: (message: string) => boolean): boolean {
  return confirm(CLEAR_ROSTER_CONFIRMATION)
}
