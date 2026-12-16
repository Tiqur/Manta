import { targetBucket, type Proof, type Readiness, type TargetBucket } from '../shared/evidence.ts'
import type { CoverageCounts, CoverageWithBuckets } from '../shared/readiness.ts'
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

export function emptyCoverage(total = 0): CoverageCounts {
  return {
    unknown: 0,
    weak: 0,
    lower: 0,
    once: 0,
    delayed: 0,
    overdue: 0,
    due: 0,
    unknownDifficulty: 0,
    ready: 0,
    total,
    latest: 0,
  }
}

export function imbalanceOf(
  theory: CoverageCounts,
  computation: CoverageCounts,
): TargetBucket | null {
  if (!theory.total || !computation.total) return null
  const tRate = theory.ready / theory.total
  const cRate = computation.ready / computation.total
  if (tRate >= 0.5 && cRate === 0) return 'computation'
  if (cRate >= 0.5 && tRate === 0) return 'theory'
  return null
}

export function coverage(
  targets: { id: string; kind?: string }[],
  schedules: ReadonlyMap<string, TargetSchedule>,
): CoverageWithBuckets {
  const counts: CoverageWithBuckets = {
    ...emptyCoverage(targets.length),
    theory: emptyCoverage(),
    computation: emptyCoverage(),
    imbalance: null,
  }
  const kinds = new Set<string>()
  for (const target of targets) {
    const s = schedules.get(target.id),
      v = s?.readiness
    const bucket = v?.band ?? 'unknown'
    counts[bucket]++
    if (s?.due) counts.due++
    if (!v || v.unknownDifficulty) counts.unknownDifficulty++
    if (v?.overdue) counts.overdue++
    else if (v?.band === 'delayed') counts.ready++
    counts.latest = Math.max(counts.latest, v?.asOf ?? 0)
    if (typeof target.kind === 'string' && target.kind) {
      const side = targetBucket(target.kind)
      const bucketCounts = counts[side]
      bucketCounts.total++
      bucketCounts[bucket]++
      if (s?.due) bucketCounts.due++
      if (!v || v.unknownDifficulty) bucketCounts.unknownDifficulty++
      if (v?.overdue) bucketCounts.overdue++
      else if (v?.band === 'delayed') bucketCounts.ready++
      bucketCounts.latest = Math.max(bucketCounts.latest, v?.asOf ?? 0)
      kinds.add(target.kind)
    }
  }
  if (kinds.size) {
    counts.imbalance = imbalanceOf(counts.theory, counts.computation)
  }
  return counts
}

export function coverageLine(c: CoverageCounts & Partial<CoverageWithBuckets>) {
  const split =
    c.theory && c.computation && c.theory.total + c.computation.total === c.total && c.total
      ? ` · Theory ${c.theory.ready}/${c.theory.total}, Computation ${c.computation.ready}/${c.computation.total}${c.imbalance ? ` (${c.imbalance === 'theory' ? 'Theory' : 'Computation'} gap)` : ''}`
      : ''
  return `Delayed exam coverage ${c.ready}/${c.total} mapped · ${c.unknown} unknown, ${c.weak} weak, ${c.lower} lower level, ${c.once} exam once, ${c.delayed} delayed${split} · ${c.due} due (${c.overdue} overdue) · ${c.unknownDifficulty} difficulty unknown · latest evidence ${c.latest ? new Date(c.latest).toLocaleDateString('en-CA') : 'none'}`
}
