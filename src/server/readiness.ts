import type { Proof, Readiness } from '../shared/evidence.ts'
import type { ScheduleEvent, TargetSchedule } from './reviews.ts'

const rank = { foundational: 1, standard: 2, exam: 3 }
export function readinessFold() {
  const states = new Map<
    string,
    { view: Readiness; supported: Proof[]; delayed: boolean; weak: boolean }
  >()
  function record(e: ScheduleEvent, decision: 'first' | 'due' | 'reset', fresh: boolean, dueKey:string) {
    const s = states.get(e.targetId) ?? {
      view: { band: 'unknown', unknownDifficulty: false, overdue: false, asOf: null } as Readiness,
      supported: [] as Proof[],
      delayed: false,
      weak: false,
    }
    states.set(e.targetId, s)
    const v = s.view
    const basis = e.basis
    if (
      decision !== 'reset' &&
      (!fresh || !e.taskKey?.trim() || e.format === 'mcq' || basis?.production === false)
    )
      return
    v.unknownDifficulty = !basis
    v.asOf = e.submittedAt
    if (decision === 'reset') {
      s.supported = s.supported.filter((p) => basis && rank[p.level] < rank[basis.level])
      s.delayed = false
      delete v.examDueKey
      s.weak = true
      return
    }
    if (!basis) return
    const proof = { ...basis, attemptId: e.attemptId, at: e.submittedAt }
    if (!v.peak || rank[proof.level] >= rank[v.peak.level]) v.peak = proof
    if (proof.level === 'exam') {
      v.lastExam = proof
      if (
        decision === 'due' &&
        s.supported.some((p) => p.level === 'exam' && p.key !== proof.key)
      ) {
        v.lastDelayedExam = proof
        v.examDueKey=dueKey
        s.delayed = true
      }
    }
    s.supported = s.supported.filter((p) => p.level !== proof.level)
    s.supported.push(proof)
    s.weak = false
  }
  function apply(schedules: Map<string, TargetSchedule>, today: string) {
    for (const [id, s] of states) {
      const schedule = schedules.get(id)!
      const v = s.view
      v.current = s.supported.sort((a, b) => rank[b.level] - rank[a.level])[0]
      v.overdue = (v.examDueKey??schedule.dueKey??today)<today
      v.band = s.weak
        ? 'weak'
        : s.delayed
          ? 'delayed'
          : v.current?.level === 'exam'
            ? 'once'
            : v.current
              ? 'lower'
              : 'unknown'
      schedule.readiness = v
    }
  }
  return { record, apply }
}

export function coverage(
  targets: { id: string }[],
  schedules: ReadonlyMap<string, TargetSchedule>,
) {
  const counts = {
    unknown: 0,
    weak: 0,
    lower: 0,
    once: 0,
    delayed: 0,
    overdue: 0,
    due: 0,
    unknownDifficulty: 0,
    ready: 0,
    total: targets.length,
    latest: 0,
  }
  for (const { id } of targets) {
    const s = schedules.get(id),
      v = s?.readiness
    counts[v?.band ?? 'unknown']++
    if (s?.due) counts.due++
    if (!v || v.unknownDifficulty) counts.unknownDifficulty++
    if (v?.overdue) counts.overdue++
    else if (v?.band === 'delayed') counts.ready++
    counts.latest = Math.max(counts.latest, v?.asOf ?? 0)
  }
  return counts
}
export function coverageLine(c: ReturnType<typeof coverage>) {
  return `Delayed exam coverage ${c.ready}/${c.total} mapped · ${c.unknown} unknown, ${c.weak} weak, ${c.lower} lower level, ${c.once} exam once, ${c.delayed} delayed · ${c.due} due (${c.overdue} overdue) · ${c.unknownDifficulty} difficulty unknown · latest evidence ${c.latest ? new Date(c.latest).toLocaleDateString('en-CA') : 'none'}`
}
