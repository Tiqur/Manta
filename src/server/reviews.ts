import type { DatabaseSync } from 'node:sqlite'
import type { TargetKind } from '../shared/evidence.ts'
import type { Basis, Readiness } from '../shared/evidence.ts'
import { readinessFold } from './readiness.ts'
import { exerciseKey } from './difficulty.ts'

// One deterministic review policy (M9). Pure fold over effective first-performance
// observations: no model calls, no writes. Disputing a grade replaces its effective
// observation with 'unclear', so the false grade's scheduling effect disappears here.

export const GAPS = [1, 3, 7, 14, 30, 60] as const

export type ScheduleFormat = 'written' | 'mcq' | 'recall'

export type ScheduleEvent = {
  basis?: Basis
  targetId: string
  kind: TargetKind
  attemptId: string
  submittedAt: number
  revision: number
  taskKey?: string
  bypassed?: boolean
  outcome: string
  help: string
  failureMode?: string | null
  // How the answer was produced. Every current attempt is written work; MCQ and
  // blank-page recall formats (M11b/M12) must pass their format through here.
  format?: ScheduleFormat
}

export type TargetSchedule = {
  readiness?: Readiness
  targetId: string
  status: 'untested' | 'assisted' | 'missed' | 'independent'
  intervalIndex: number | null
  dueKey: string | null
  due: boolean
  lastFailureMode: string | null
  lastAt: number | null
  advances: number
  retainedDays?: number
}

// Local study-day key (YYYY-MM-DD). Times before studyDayStartHour (default 5 AM)
// belong to the previous study day, so late-night work stays on one study day.
export function studyDayKey(ts: number, startHour = 5): string {
  const d = new Date(ts)
  const day =
    d.getHours() < startHour ? new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1) : d
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
}

export function dayNumber(key: string): number {
  const [y, m, d] = key.split('-').map(Number)
  return Date.UTC(y, m - 1, d) / 86_400_000
}

export function addStudyDays(key: string, days: number): string {
  const [y, m, d] = key.split('-').map(Number)
  const next = new Date(Date.UTC(y, m - 1, d + days))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`
}

// countsWhen guard (M9b): a recognition format cannot retire a production target.
// Written work satisfies any target.
export function retires(kind: TargetKind, format: ScheduleFormat = 'written'): boolean {
  if (format === 'written') return true
  return (format === 'mcq' || format === 'recall') && (kind === 'definition' || kind === 'theorem')
}

export function foldSchedules(
  events: ScheduleEvent[],
  now: number,
  startHour = 5,
  credited?: Set<string>,
  record?: (event: ScheduleEvent, decision: 'reset' | 'first' | 'due', fresh: boolean, due: number) => void,
): Map<string, TargetSchedule> {
  const today = dayNumber(studyDayKey(now, startHour))
  const byTarget = new Map<string, ScheduleEvent[]>()
  for (const e of events) {
    const list = byTarget.get(e.targetId) ?? []
    list.push(e)
    byTarget.set(e.targetId, list)
  }
  const out = new Map<string, TargetSchedule>()
  for (const [targetId, list] of byTarget) {
    // Stable tie-breaker for equal timestamps.
    list.sort(
      (a, b) =>
        a.submittedAt - b.submittedAt ||
        (a.attemptId < b.attemptId ? -1 : a.attemptId > b.attemptId ? 1 : 0),
    )
    const state: TargetSchedule = {
      targetId,
      status: 'untested',
      intervalIndex: null,
      dueKey: null,
      due: false,
      lastFailureMode: null,
      lastAt: null,
      advances: 0,
    }
    let dueDay: number | null = null
    const seen = new Set<string>()
    const presented = record ? new Set<string>() : undefined
    for (const e of list) {
      if (e.revision !== 0) continue // repairs never move the schedule
      const task = (e.taskKey ?? e.attemptId).trim().replace(/\s+/g, ' ')
      const fresh = !!task && !seen.has(task)
      // Preserve M9 credit semantics, but a re-labelled or previously rehearsed
      // exercise cannot supply new evidence, even after a dispute or early pass.
      const canonical = presented ? exerciseKey(task) : ''
      const novel = fresh && !presented?.has(canonical)
      presented?.add(canonical)
      if (task) seen.add(task)
      if (e.bypassed) continue
      if (e.outcome === 'unclear' || e.help === 'unknown') continue
      if (!retires(e.kind, e.format)) continue
      const day = dayNumber(studyDayKey(e.submittedAt, startHour))
      if (dueDay !== null && !fresh && e.outcome === 'correct' && e.help === 'independent') continue
      state.lastAt = e.submittedAt
      state.lastFailureMode = e.failureMode ?? null
      if (e.help === 'assisted' || e.outcome !== 'correct') {
        // Miss, partial, or assisted: check again tomorrow, restart the interval.
        state.intervalIndex = 0
        dueDay = day + GAPS[0]
        state.status = e.help === 'assisted' ? 'assisted' : 'missed'
        record?.(e, 'reset', novel, dueDay)
      } else if (dueDay === null) {
        // First independent success: due in 1 day.
        state.intervalIndex = 0
        dueDay = day + GAPS[0]
        state.status = 'independent'
        state.advances += 1
        credited?.add(JSON.stringify([e.attemptId, targetId]))
        record?.(e, 'first', novel, dueDay)
      } else if (day >= dueDay) {
        // Independent pass on/after the due date: next interval, capped at 60.
        // (Pacing flags ride along in lastFailureMode; they never block this.)
        state.intervalIndex = Math.min((state.intervalIndex ?? 0) + 1, GAPS.length - 1)
        dueDay = day + GAPS[state.intervalIndex]
        state.status = 'independent'
        state.advances += 1
        credited?.add(JSON.stringify([e.attemptId, targetId]))
        record?.(e, 'due', novel, dueDay)
      } // Early practice cannot certify recovery or advance an interval.
    }
    state.dueKey = dueDay === null ? null : addStudyDays('1970-01-01', dueDay)
    state.due = dueDay !== null && today >= dueDay
    out.set(targetId, state)
  }
  return out
}

// A due pass after a miss starts recovery; it cannot itself prove retention.
export function retentionEvidence(
  events: ScheduleEvent[],
  now: number,
  startHour = 5,
  credited?: Set<string>,
) {
  const projection = readinessFold()
  type Source = { attemptId: string; submittedAt: number }
  const evidence = new Map<
    string,
    { last: Source; delayed?: { prior: Source; elapsedDays: number } }
  >()
  const schedules = foldSchedules(events, now, startHour, credited, (event, decision, fresh, due) => {
    projection.record(event, decision, fresh, addStudyDays('1970-01-01',due))
    const { targetId, attemptId, submittedAt } = event
    if (decision === 'reset') {
      evidence.delete(targetId)
      return
    }
    if (
      !fresh ||
      !event.taskKey?.trim() ||
      event.format === 'mcq' ||
      event.basis?.production === false
    )
      return
    const prior = evidence.get(targetId)?.last
    const last = { attemptId, submittedAt }
    if (prior && decision === 'due') {
      const elapsedDays =
        dayNumber(studyDayKey(submittedAt, startHour)) -
        dayNumber(studyDayKey(prior.submittedAt, startHour))
      evidence.set(targetId, { last, delayed: { prior, elapsedDays } })
    } else evidence.set(targetId, { last })
  })
  projection.apply(schedules, studyDayKey(now, startHour))
  return { schedules, evidence }
}

export function studyDayStartHour(db: DatabaseSync): number {
  const row = db.prepare("SELECT value FROM settings WHERE key='studyDayStartHour'").get() as
    { value: string } | undefined
  const hour = row ? Number(row.value) : 5
  return Number.isSafeInteger(hour) && hour >= 0 && hour <= 23 ? hour : 5
}

// Effective observations only: exactly one assessment per attempt is effective, so a
// correction or dispute is already reflected before folding.
export function loadScheduleEvents(db: DatabaseSync): ScheduleEvent[] {
  return db
    .prepare(
      `SELECT o.targetId AS targetId,g.kind AS kind,o.attemptId AS attemptId,a.submittedAt AS submittedAt,
        coalesce(f.format,CASE WHEN c.kind='check' THEN 'recall' ELSE 'written' END) format,a.promptAsShown AS taskKey,o.revision AS revision,o.outcome AS outcome,o.help AS help,o.failureMode AS failureMode
       ,CASE WHEN t.ordinal=1 THEN cb.bases END bases FROM observations o
       JOIN assessments s ON s.id=o.assessmentId AND s.effective=1
       JOIN attempts a ON a.id=o.attemptId
        LEFT JOIN focus f ON f.blockId=a.blockId
        LEFT JOIN study_cards c ON c.blockId=a.blockId
        LEFT JOIN card_basis cb ON cb.blockId=a.blockId AND cb.statement=a.promptAsShown
       JOIN attempt_work w ON w.attemptId=a.id AND w.revision=0
       JOIN turns t ON t.id=w.turnId AND t.status='complete'
       JOIN targets g ON g.id=o.targetId
       WHERE o.revision=0 AND o.targetId IN (SELECT value FROM json_each(a.intended))
       ORDER BY a.submittedAt,o.attemptId`,
    )
    .all()
    .map(({ bases, ...row }) => {
      const data = bases ? JSON.parse(String(bases)) : null
      return data && Object.hasOwn(data, String(row.targetId))
        ? { ...row, basis: data[String(row.targetId)] }
        : row
    }) as ScheduleEvent[]
}

export function allSchedules(
  db: DatabaseSync,
  now = Date.now(),
  credited?: Set<string>,
): Map<string, TargetSchedule> {
  const { schedules, evidence } = retentionEvidence(
    loadScheduleEvents(db),
    now,
    studyDayStartHour(db),
    credited,
  )
  for (const [id, proof] of evidence) {
    if (proof.delayed) schedules.get(id)!.retainedDays = proof.delayed.elapsedDays
  }
  return schedules
}
