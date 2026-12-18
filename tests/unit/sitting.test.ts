import { expect, test } from 'vitest'
import { startSitting, transition } from '../../src/server/sitting.ts'

const save = { op: 'save', phase: 'sitting', question: 'b', version: 0, text: 'proof' } as const
const submit = { op: 'submit', phase: 'sitting', revision: 1 } as const

test.each([15, 180])('%i min: cutoff wins on the first write or read after reload', (minutes) => {
  const initial = startSitting(['a', 'b'], minutes, 1000)
  const end = 1000 + minutes * 60_000
  const { state } = transition(initial, save, end - 1)
  const late = transition(
    JSON.parse(JSON.stringify(state)),
    { ...save, version: 1, text: 'late' },
    end,
  )
  expect(late).toMatchObject({
    error: 'closed',
    state: { phase: 'frozen', frozenAt: end, timed: [{ text: 'proof', version: 1 }] },
  })
  expect(transition(state, { op: 'read' }, end + 9000).state).toEqual(late.state)
  expect(transition(late.state, submit, end + 1)).toEqual({ state: late.state })
  const review = transition(late.state, { op: 'review' }, end + 2).state
  expect(transition(review, { op: 'extend', minutes: 5 }, end + 3).error).toBe('closed')
})

test('concurrent submit, phase replay and extension work preserve both timed versions', () => {
  const first = transition(startSitting(['a', 'b'], 15, 0), save, 1).state
  expect(transition(first, { ...save, question: 'foreign' }, 2).error).toBe('invalid')
  expect(transition(first, save, 2).error).toBe('stale')
  const second = transition(first, { ...save, version: 1, text: 'revised' }, 3).state
  expect(transition(second, submit, 4).error).toBe('stale')
  const finish = { ...submit, revision: 2 }
  const frozen = transition(second, finish, 5).state
  const extra = transition(frozen, { op: 'extend', minutes: 5 }, 6).state
  expect(transition(extra, finish, 7)).toEqual({ state: extra })
  expect(transition(extra, save, 8).error).toBe('closed')
  const revised = transition(extra, { ...save, phase: 'extension', text: 'recovered' }, 9).state
  const review = transition(revised, { op: 'read' }, 300006).state
  expect(review).toMatchObject({
    phase: 'review',
    frozenAt: 5,
    reviewAt: 300006,
    extension: [{ text: 'recovered' }],
  })
  expect(review.timed.map((a) => a.text)).toEqual(['proof', 'revised'])
})
