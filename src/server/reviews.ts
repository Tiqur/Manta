import type { DatabaseSync } from 'node:sqlite'
import type { TargetKind } from '../shared/evidence.ts'

// One deterministic review policy (M9). Pure fold over effective first-performance
// observations: no model calls, no writes. Disputing a grade replaces its effective
// observation with 'unclear', so the false grade's scheduling effect disappears here.

export const GAPS = [1, 3, 7, 14, 30, 60] as const

export type ScheduleFormat = 'written' | 'mcq' | 'recall'

export type ScheduleEvent = {
  targetId: string
  kind: TargetKind
  attemptId: string
  submittedAt: number
  revision: number
  outcome: string
  help: string
  failureMode?: string | null
  // How the answer was produced. Every current attempt is written work; MCQ and
  // blank-page recall formats (M11b/M12) must pass their format through here.
  format?: ScheduleFormat
}

export type TargetSchedule = {
  targetId: string
  status: 'untested' | 'assisted' | 'missed' | 'independent'
  intervalIndex: number | null
  dueKey: string | null
  due: boolean
  lastFailureMode: string | null
  lastAt: number | null
  advances: number
}

// Local study-day key (YYYY-MM-DD). Times before studyDayStartHour (default 5 AM)
// belong to the previous study day, so late-night work stays on one study day.
export function studyDayKey(ts: number, startHour = 5): string {
  const d = new Date(ts)
  const day =
    d.getHours() < startHour
      ? new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1)
      : d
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
  if (format === 'mcq') return kind === 'definition' || kind === 'theorem' || kind === 'connection'
  return kind === 'definition' || kind === 'theorem' // blank-page recall
}

export function foldSchedules(
  events: ScheduleEvent[],
  now: number,
  startHour = 5,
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
    list.sort((a, b) => a.submittedAt - b.submittedAt || (a.attemptId < b.attemptId ? -1 : a.attemptId > b.attemptId ? 1 : 0))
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
    for (const e of list) {
      if (e.revision !== 0) continue // repairs never move the schedule
      if (e.outcome === 'unclear' || e.help === 'unknown') continue
      if (!retires(e.kind, e.format)) continue
      const day = dayNumber(studyDayKey(e.submittedAt, startHour))
      state.lastAt = e.submittedAt
      state.lastFailureMode = e.failureMode ?? null
      if (e.help === 'assisted' || e.outcome !== 'correct') {
        // Miss, partial, or assisted: check again tomorrow, restart the interval.
        state.intervalIndex = 0
        dueDay = day + GAPS[0]
        state.status = e.help === 'assisted' ? 'assisted' : 'missed'
      } else if (dueDay === null) {
        // First independent success: due in 1 day.
        state.intervalIndex = 0
        dueDay = day + GAPS[0]
        state.status = 'independent'
        state.advances += 1
      } else if (day >= dueDay) {
        // Independent pass on/after the due date: next interval, capped at 60.
        // (Pacing flags ride along in lastFailureMode; they never block this.)
        state.intervalIndex = Math.min((state.intervalIndex ?? 0) + 1, GAPS.length - 1)
        dueDay = day + GAPS[state.intervalIndex]
        state.status = 'independent'
        state.advances += 1
      } else {
        // Early practice: logged above, the delayed check does not move. This is
        // also what stops same-day repetitions extending the interval repeatedly.
        state.status = 'independent'
      }
    }
    state.dueKey = dueDay === null ? null : addStudyDays('1970-01-01', dueDay - dayNumber('1970-01-01'))
    // (dayNumber/addStudyDays are exact inverses over UTC calendar days.)
    state.due = dueDay !== null && today >= dueDay
    out.set(targetId, state)
  }
  return out
}

export function studyDayStartHour(db: DatabaseSync): number {
  const row = db.prepare("SELECT value FROM settings WHERE key='studyDayStartHour'").get() as
    | { value: string }
    | undefined
  const hour = row ? Number(row.value) : 5
  return Number.isSafeInteger(hour) && hour >= 0 && hour <= 23 ? hour : 5
}

// Effective observations only: exactly one assessment per attempt is effective, so a
// correction or dispute is already reflected before folding.
export function loadScheduleEvents(db: DatabaseSync): ScheduleEvent[] {
  return db
    .prepare(
      `SELECT o.targetId AS targetId,g.kind AS kind,o.attemptId AS attemptId,a.submittedAt AS submittedAt,
       o.revision AS revision,o.outcome AS outcome,o.help AS help,o.failureMode AS failureMode
       FROM observations o
       JOIN assessments s ON s.id=o.assessmentId AND s.effective=1
       JOIN attempts a ON a.id=o.attemptId
       JOIN targets g ON g.id=o.targetId
       ORDER BY a.submittedAt,o.attemptId`,
    )
    .all() as ScheduleEvent[]
}

export function allSchedules(db: DatabaseSync, now = Date.now()): Map<string, TargetSchedule> {
  return foldSchedules(loadScheduleEvents(db), now, studyDayStartHour(db))
}
