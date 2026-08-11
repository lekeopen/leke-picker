import { describe, expect, it } from 'vitest'
import {
  createStudents,
  findDuplicates,
  parseNames,
  pickRandom,
  prepareRosterForPick,
  requestRosterClear,
} from './picker'

describe('parseNames', () => {
  it('trims names and ignores empty lines without removing duplicates', () => {
    expect(parseNames(' 王伟 \n\n李明\n王伟\n')).toEqual(['王伟', '李明', '王伟'])
  })
})

describe('createStudents', () => {
  it('keeps unique names unchanged', () => {
    expect(createStudents(['王伟', '李明'])).toEqual([
      { id: '王伟::1', name: '王伟', displayName: '王伟' },
      { id: '李明::1', name: '李明', displayName: '李明' },
    ])
  })

  it('creates independent identities and numbered labels for duplicate names', () => {
    expect(createStudents(['王伟', '李明', '王伟'])).toEqual([
      { id: '王伟::1', name: '王伟', displayName: '王伟（1）' },
      { id: '李明::1', name: '李明', displayName: '李明' },
      { id: '王伟::2', name: '王伟', displayName: '王伟（2）' },
    ])
  })
})

describe('findDuplicates', () => {
  it('returns duplicate names and counts in first appearance order', () => {
    const students = createStudents(['王伟', '李明', '王伟', '李明', '李明'])

    expect(findDuplicates(students)).toEqual([
      { name: '王伟', count: 2 },
      { name: '李明', count: 3 },
    ])
  })
})

describe('pickRandom', () => {
  it('uses Fisher-Yates deterministically without mutating the input', () => {
    const input = ['A', 'B', 'C', 'D']
    const values = [0.75, 0, 0]
    const result = pickRandom(input, 4, () => values.shift() ?? 0)

    expect(result).toEqual(['B', 'C', 'A', 'D'])
    expect(input).toEqual(['A', 'B', 'C', 'D'])
  })

  it('limits the result to the candidate pool', () => {
    expect(pickRandom(['A', 'B'], 5, () => 0)).toHaveLength(2)
    expect(pickRandom(['A', 'B'], 0, () => 0)).toEqual([])
  })

  it('keeps duplicate-name students as independent candidates', () => {
    const students = createStudents(['王伟', '王伟'])

    expect(pickRandom(students, 2, () => 0).map((student) => student.id).sort()).toEqual([
      '王伟::1',
      '王伟::2',
    ])
  })
})

describe('prepareRosterForPick', () => {
  it('uses the latest text and resets picked ids when the roster changed', () => {
    expect(prepareRosterForPick('新同学\n另一位', ['旧同学'], ['旧同学::1'])).toEqual({
      names: ['新同学', '另一位'],
      students: [
        { id: '新同学::1', name: '新同学', displayName: '新同学' },
        { id: '另一位::1', name: '另一位', displayName: '另一位' },
      ],
      pickedIds: [],
      changed: true,
    })
  })

  it('preserves picked ids when the roster did not change', () => {
    expect(prepareRosterForPick('王伟\n李明', ['王伟', '李明'], ['王伟::1']).pickedIds).toEqual([
      '王伟::1',
    ])
  })
})

describe('requestRosterClear', () => {
  it('keeps the roster when confirmation is declined', () => {
    expect(requestRosterClear(() => false)).toBe(false)
  })

  it('allows clearing only after showing the destructive warning', () => {
    let receivedMessage = ''

    const allowed = requestRosterClear((message) => {
      receivedMessage = message
      return true
    })

    expect(allowed).toBe(true)
    expect(receivedMessage).toContain('清空全部名单')
    expect(receivedMessage).toContain('无法撤销')
  })
})
