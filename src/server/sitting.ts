// Server-only MP10 transitions. Apply under the store write lock with server time.
// Persist the returned state even on rejection: the request may have hit cutoff.
type Phase = 'sitting' | 'extension'
type Answer = Readonly<{ question: string; text: string; version: number; at: number }>
export type Sitting = Readonly<{
  phase: Phase | 'frozen' | 'review'
  questions: readonly string[]
  startedAt: number
  deadline: number
  frozenAt?: number
  extensionDeadline?: number
  reviewAt?: number
  timed: readonly Answer[]
  extension: readonly Answer[]
}>

type Command =
  | { op: 'read' }
  | { op: 'save'; phase: Phase; question: string; version: number; text: string }
  | { op: 'submit'; phase: Phase; revision: number }
  | { op: 'extend'; minutes: number }
  | { op: 'review' }

function deadline(now: number, minutes: number) {
  const end = now + minutes * 60_000
  if (!Number.isSafeInteger(minutes) || minutes <= 0 || !Number.isSafeInteger(end))
    throw Error('Invalid sitting duration')
  return end
}

export function startSitting(questions: readonly string[], minutes: number, now: number): Sitting {
  if (
    !questions.length ||
    questions.some((id) => !id.trim()) ||
    new Set(questions).size !== questions.length
  )
    throw Error('Expected unique question IDs')
  return {
    phase: 'sitting',
    questions: [...questions],
    startedAt: now,
    deadline: deadline(now, minutes),
    timed: [],
    extension: [],
  }
}

function expire(s: Sitting, now: number): Sitting {
  if (s.phase === 'sitting' && now >= s.deadline)
    return { ...s, phase: 'frozen', frozenAt: s.deadline }
  if (s.phase === 'extension' && now >= s.extensionDeadline!)
    return { ...s, phase: 'review', reviewAt: s.extensionDeadline }
  return s
}

export function transition(
  previous: Sitting,
  command: Command,
  now: number,
): {
  state: Sitting
  error?: 'closed' | 'stale' | 'invalid'
} {
  const state = expire(previous, now)
  switch (command.op) {
    case 'read':
      return { state }
    case 'extend':
      if (state.phase !== 'frozen') return { state, error: 'closed' }
      return {
        state: { ...state, phase: 'extension', extensionDeadline: deadline(now, command.minutes) },
      }
    case 'review':
      if (state.phase !== 'frozen') return { state, error: 'closed' }
      return { state: { ...state, phase: 'review', reviewAt: now } }
    case 'submit':
    case 'save': {
      if (command.phase !== 'sitting' && command.phase !== 'extension')
        return { state, error: 'invalid' }
      const timed = command.phase === 'sitting'
      const key = timed ? 'timed' : 'extension'
      const log = state[key]
      if (command.op === 'submit') {
        // A retry from another tab must never submit the next phase.
        if (
          timed
            ? state.frozenAt !== undefined
            : state.extensionDeadline !== undefined && state.phase === 'review'
        )
          return { state }
        if (state.phase !== command.phase) return { state, error: 'closed' }
        if (command.revision !== log.length) return { state, error: 'stale' }
        return {
          state: timed
            ? { ...state, phase: 'frozen', frozenAt: now }
            : { ...state, phase: 'review', reviewAt: now },
        }
      }
      if (state.phase !== command.phase) return { state, error: 'closed' }
      const { question, text, version } = command
      if (!state.questions.includes(question) || typeof text !== 'string' || text.length > 50_000)
        return { state, error: 'invalid' }
      const latest = log.findLast((a) => a.question === question)
      if ((latest?.version ?? 0) !== version) return { state, error: 'stale' }
      return {
        state: { ...state, [key]: [...log, { question, text, version: version + 1, at: now }] },
      }
    }
  }
}
