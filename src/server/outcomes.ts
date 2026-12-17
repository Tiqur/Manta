import type { DatabaseSync } from 'node:sqlite'
import type { Basis, Level, TargetKind } from '../shared/evidence.ts'
import type {
  CourseOutcomes,
  OutcomeEvidence,
  OutcomeIntervention,
  RecoveryMetric,
  RecoveryOpportunity,
  RecurringFailureEvidence,
  RecurringFailureMode,
  RetentionMetric,
  RetentionOpportunity,
} from '../shared/readiness.ts'
import { exerciseKey } from './difficulty.ts'
import {
  addStudyDays,
  dayNumber,
  retires,
  studyDayKey,
  type ScheduleFormat,
} from './reviews.ts'

export type OutcomeEvent = {
  targetId: string
  targetTitle: string
  kind: TargetKind
  attemptId: string
  blockId: string
  blockTitle: string
  submittedAt: number
  revision: number
  taskKey: string
  format: ScheduleFormat
  outcome: string
  help: string
  failureMode: string | null
  basis?: Basis | null
}

export type OutcomeLessonIntervention = {
  targetId: string
  blockId: string
  blockTitle: string
  submittedAt: number
}

const levelRank: Record<Level, number> = { foundational: 1, standard: 2, exam: 3 }

function clip(value: string, max: number) {
  const chars = Array.from(value.replace(/\s+/g, ' ').trim())
  return chars.length <= max ? chars.join('') : chars.slice(0, max - 1).join('') + '…'
}

function validBasis(event: OutcomeEvent): event is OutcomeEvent & { basis: Basis } {
  return (
    !!event.basis &&
    event.basis.production !== false &&
    Object.hasOwn(levelRank, event.basis.level)
  )
}

function targetOf(value: unknown): TargetKind {
  return value as TargetKind
}

export function loadOutcomeEvents(db: DatabaseSync, targetIds: string[]): OutcomeEvent[] {
  if (!targetIds.length) return []
  const ids = JSON.stringify(targetIds)
  const rows = db
    .prepare(
      `SELECT o.targetId AS targetId,g.title AS targetTitle,g.kind AS kind,o.attemptId AS attemptId,
        a.blockId AS blockId,substr(b.title,1,200) AS blockTitle,a.submittedAt AS submittedAt,
        a.promptAsShown AS taskKey,o.revision AS revision,o.outcome AS outcome,o.help AS help,
        o.failureMode AS failureMode,
        coalesce(f.format,CASE WHEN c.kind='check' THEN 'recall' ELSE 'written' END) AS format,
        CASE WHEN t.ordinal=1 THEN cb.bases END AS bases
       FROM observations o
       JOIN assessments s ON s.id=o.assessmentId AND s.effective=1
       JOIN attempts a ON a.id=o.attemptId
       JOIN blocks b ON b.id=a.blockId
       LEFT JOIN focus f ON f.blockId=a.blockId
       LEFT JOIN study_cards c ON c.blockId=a.blockId
       LEFT JOIN card_basis cb ON cb.blockId=a.blockId AND cb.statement=a.promptAsShown
       JOIN attempt_work w ON w.attemptId=a.id AND w.revision=0
       JOIN turns t ON t.id=w.turnId AND t.status='complete'
       JOIN targets g ON g.id=o.targetId
       WHERE o.revision=0 AND o.targetId IN (SELECT value FROM json_each(a.intended))
         AND o.targetId IN (SELECT value FROM json_each(?))
       ORDER BY a.submittedAt,o.attemptId,o.id`,
    )
    .all(ids) as (Omit<OutcomeEvent, 'kind' | 'format' | 'basis'> & {
    kind: string
    format: string
    bases: string | null
  })[]
  return rows.map(({ bases, kind, format, ...row }) => {
    const data = bases ? JSON.parse(String(bases)) : null
    const basis =
      data && Object.hasOwn(data, String(row.targetId)) ? (data[String(row.targetId)] as Basis) : null
    return {
      ...row,
      kind: targetOf(kind),
      format: (format || 'written') as ScheduleFormat,
      basis,
    }
  })
}

export function loadLessonInterventions(
  db: DatabaseSync,
  targetIds: string[],
): OutcomeLessonIntervention[] {
  if (!targetIds.length) return []
  return db
    .prepare(
      `SELECT j.value AS targetId,b.id AS blockId,substr(b.title,1,200) AS blockTitle,b.updatedAt AS submittedAt
       FROM blocks b JOIN card_links l ON l.blockId=b.id JOIN json_each(l.targetIds) j
       WHERE b.mode='learn' AND b.status IN ('finished','paused')
         AND EXISTS(SELECT 1 FROM turns t WHERE t.blockId=b.id AND t.status='complete')
         AND j.value IN (SELECT value FROM json_each(?))
       ORDER BY b.updatedAt,b.id`,
    )
    .all(JSON.stringify(targetIds)) as OutcomeLessonIntervention[]
}

export function computeOutcomes(
  events: OutcomeEvent[],
  opts: { now: number; startHour?: number; interventions?: OutcomeLessonIntervention[] },
): CourseOutcomes {
  const startHour = opts.startHour ?? 5
  const now = opts.now
  const todayDay = dayNumber(studyDayKey(now, startHour))
  const today = studyDayKey(now, startHour)
  const dayOf = (ts: number) => dayNumber(studyDayKey(ts, startHour))
  const dayText = (ts: number) => studyDayKey(ts, startHour)

  const byTarget = new Map<string, { event: OutcomeEvent; index: number; canon: string }[]>()
  const sorted = [...events].sort(
    (a, b) =>
      a.submittedAt - b.submittedAt ||
      (a.attemptId < b.attemptId ? -1 : a.attemptId > b.attemptId ? 1 : 0),
  )
  let order = 0
  for (const event of sorted) {
    const task = event.taskKey.trim()
    const canon = task ? exerciseKey(task) : ''
    const list = byTarget.get(event.targetId) ?? []
    list.push({ event, index: order++, canon })
    byTarget.set(event.targetId, list)
  }

  const evidenceOf = (event: OutcomeEvent): OutcomeEvidence => ({
    targetId: event.targetId,
    targetTitle: event.targetTitle,
    blockId: event.blockId,
    blockTitle: event.blockTitle,
    attemptId: event.attemptId,
    submittedAt: event.submittedAt,
    date: dayText(event.submittedAt),
    outcome: event.outcome,
    help: event.help,
    failureMode: event.failureMode,
    level: event.basis?.level ?? null,
    task: clip(event.taskKey, 140),
  })

  const baseEligible = (event: OutcomeEvent) =>
    event.revision === 0 &&
    event.outcome !== 'unclear' &&
    event.help !== 'unknown' &&
    retires(event.kind, event.format) &&
    !!event.taskKey.trim()

  const retentionOpportunities: RetentionOpportunity[] = []
  const recoveryOpportunities: RecoveryOpportunity[] = []
  const recurringByMode = new Map<
    string,
    {
      targetIds: Set<string>
      taskCount: number
      repeatedFailures: number
      evidence: RecurringFailureEvidence[]
    }
  >()

  const lessonInterventions = opts.interventions ?? []

  for (const [targetId, entries] of byTarget) {
    const eligible = entries.filter(({event}) => baseEligible(event) && event.format !== 'mcq' && event.basis?.production !== false)
    const firstSeen = new Map<string, number>()
    for (const entry of entries) if (entry.event.revision === 0 && !firstSeen.has(entry.canon)) firstSeen.set(entry.canon, entry.index)
    const freshAt = (entry: { canon: string; index: number }) =>
      !!entry.canon && firstSeen.get(entry.canon) === entry.index

    // Seven-day retention: first fresh comparable check 7-14 days after an
    // eligible independent success. Each target + task opportunity is counted
    // once and a follow-up check is used at most once.
    const usedRetentionChecks = new Set<number>()
    for (const source of eligible) {
      const e = source.event
      if (e.outcome !== 'correct' || e.help !== 'independent') continue
      if (!validBasis(e) || !freshAt(source)) continue
      const sourceRank = levelRank[e.basis.level]
      const sourceDay = dayOf(e.submittedAt)
      let follow: (typeof eligible)[number] | undefined
      for (const check of eligible) {
        if (check.index <= source.index || usedRetentionChecks.has(check.index)) continue
        const c = check.event
        if (!validBasis(c)) continue
        if (check.canon === source.canon || !freshAt(check)) continue
        if (levelRank[c.basis.level] < sourceRank) continue
        const days = dayOf(c.submittedAt) - sourceDay
        if (days < 7 || days > 14) continue
        follow = check
        break
      }
      const windowEndDay = addStudyDays(dayText(e.submittedAt), 14)
      if (follow) {
        usedRetentionChecks.add(follow.index)
        const passed = follow.event.outcome === 'correct' && follow.event.help === 'independent'
        retentionOpportunities.push({
          status: passed ? 'passed' : 'failed',
          targetId,
          targetTitle: e.targetTitle,
          success: evidenceOf(e),
          followUp: {
            ...evidenceOf(follow.event),
            days: dayOf(follow.event.submittedAt) - sourceDay,
          },
          windowEndDay,
        })
      } else {
        const pending = todayDay <= sourceDay + 14
        retentionOpportunities.push({
          status: pending ? 'pending-window' : 'missing-follow-up',
          targetId,
          targetTitle: e.targetTitle,
          success: evidenceOf(e),
          followUp: null,
          windowEndDay,
        })
      }
    }

    // Recovery: after assisted work, classify the next fresh comparable check
    // made on a later study day. Assisted success is kept distinct from
    // independent recovery.
    const usedAssisted = new Set<string>()
    const usedRecoveryChecks = new Set<number>()
    for (const source of eligible) {
      const e = source.event
      if (e.help !== 'assisted' || !validBasis(e)) continue
      if (!source.canon || usedAssisted.has(source.canon)) continue
      usedAssisted.add(source.canon)
      const sourceRank = levelRank[e.basis.level]
      const sourceDay = dayOf(e.submittedAt)
      let follow: (typeof eligible)[number] | undefined
      for (const check of eligible) {
        if (check.index <= source.index || usedRecoveryChecks.has(check.index)) continue
        const c = check.event
        if (!validBasis(c)) continue
        if (check.canon === source.canon || !freshAt(check)) continue
        if (levelRank[c.basis.level] < sourceRank) continue
        const days = dayOf(c.submittedAt) - sourceDay
        if (days < 1) continue
        follow = check
        break
      }
      if (follow) {
        usedRecoveryChecks.add(follow.index)
        const c = follow.event
        const status =
          c.outcome === 'correct' && c.help === 'independent'
            ? 'independent'
            : c.outcome === 'correct' && c.help === 'assisted'
              ? 'assisted'
              : 'not-recovered'
        recoveryOpportunities.push({
          status,
          targetId,
          targetTitle: e.targetTitle,
          source: evidenceOf(e),
          followUp: {
            ...evidenceOf(c),
            days: dayOf(c.submittedAt) - sourceDay,
          },
        })
      } else {
        recoveryOpportunities.push({
          status: todayDay <= sourceDay ? 'pending-window' : 'missing-follow-up',
          targetId,
          targetTitle: e.targetTitle,
          source: evidenceOf(e),
          followUp: null,
        })
      }
    }

    // Recurring failures: repeated effective failures on different tasks after
    // an intervention (assisted work, a success, or a lesson block).
    const interventionMarkers: { at: number; marker: OutcomeIntervention }[] = []
    for (const entry of eligible) {
      const e = entry.event
      if (e.help === 'assisted' || e.outcome === 'correct')
        interventionMarkers.push({
          at: e.submittedAt,
          marker: {
            type: 'observation',
            attemptId: e.attemptId,
            blockId: e.blockId,
            blockTitle: e.blockTitle,
            submittedAt: e.submittedAt,
            date: dayText(e.submittedAt),
            help: e.help,
            outcome: e.outcome,
          },
        })
    }
    for (const lesson of lessonInterventions) {
      if (lesson.targetId !== targetId) continue
      interventionMarkers.push({
        at: lesson.submittedAt,
        marker: {
          type: 'lesson',
          blockId: lesson.blockId,
          blockTitle: lesson.blockTitle,
          submittedAt: lesson.submittedAt,
          date: dayText(lesson.submittedAt),
        },
      })
    }
    interventionMarkers.sort((a, b) => a.at - b.at)

    const failures = eligible.filter(
      ({ event }) =>
        event.outcome !== 'correct' && !!event.failureMode,
    )
    const modes = [...new Set(failures.map(({ event }) => event.failureMode!))]
    for (const mode of modes) {
      const distinct: typeof failures = []
      const seenTasks = new Set<string>()
      for (const failure of failures) {
        if (failure.event.failureMode !== mode) continue
        if (!failure.canon || seenTasks.has(failure.canon)) continue
        seenTasks.add(failure.canon)
        distinct.push(failure)
      }
      if (distinct.length < 2) continue
      const firstAt = distinct[0].event.submittedAt
      const evidence: RecurringFailureEvidence[] = []
      let repeated = 0
      for (const [index, failure] of distinct.entries()) {
        let intervention: OutcomeIntervention | null = null
        if (index > 0) {
          const found = [...interventionMarkers]
            .reverse()
            .find((item) => item.at > firstAt && item.at < failure.event.submittedAt)
          intervention = found?.marker ?? null
        }
        const afterIntervention = intervention !== null
        if (afterIntervention) repeated++
        evidence.push({
          ...evidenceOf(failure.event),
          afterIntervention,
          intervention,
        })
      }
      if (!repeated) continue
      const bucket = recurringByMode.get(mode) ?? {
        targetIds: new Set<string>(),
        taskCount: 0,
        repeatedFailures: 0,
        evidence: [],
      }
      bucket.targetIds.add(targetId)
      bucket.taskCount += distinct.length
      bucket.repeatedFailures += repeated
      bucket.evidence.push(...evidence)
      recurringByMode.set(mode, bucket)
    }
  }

  retentionOpportunities.sort(
    (a, b) =>
      a.success.submittedAt - b.success.submittedAt ||
      (a.targetId < b.targetId ? -1 : a.targetId > b.targetId ? 1 : 0),
  )
  recoveryOpportunities.sort(
    (a, b) =>
      a.source.submittedAt - b.source.submittedAt ||
      (a.targetId < b.targetId ? -1 : a.targetId > b.targetId ? 1 : 0),
  )

  const retentionPassed = retentionOpportunities.filter((item) => item.status === 'passed').length
  const retentionFailed = retentionOpportunities.filter((item) => item.status === 'failed').length
  const retentionMissing = retentionOpportunities.filter(
    (item) => item.status === 'missing-follow-up',
  ).length
  const retentionPending = retentionOpportunities.filter(
    (item) => item.status === 'pending-window',
  ).length
  const retentionDenominator = retentionPassed + retentionFailed
  const retention: RetentionMetric = {
    label: '7-day retention',
    rule: 'Eligible independent success with a fresh comparable check 7–14 days later; fraction passing that first check independently.',
    window: { fromDays: 7, toDays: 14 },
    numerator: retentionPassed,
    denominator: retentionDenominator,
    failed: retentionFailed,
    missing: retentionMissing,
    pending: retentionPending,
    sampleSize: retentionDenominator,
    rate: retentionDenominator ? retentionPassed / retentionDenominator : null,
    opportunities: retentionOpportunities,
  }

  const independentRecovered = recoveryOpportunities.filter(
    (item) => item.status === 'independent',
  ).length
  const assistedRecovered = recoveryOpportunities.filter((item) => item.status === 'assisted').length
  const notRecovered = recoveryOpportunities.filter(
    (item) => item.status === 'not-recovered',
  ).length
  const recoveryMissing = recoveryOpportunities.filter(
    (item) => item.status === 'missing-follow-up',
  ).length
  const recoveryPending = recoveryOpportunities.filter(
    (item) => item.status === 'pending-window',
  ).length
  const recoveryDenominator = independentRecovered + assistedRecovered + notRecovered
  const recovery: RecoveryMetric = {
    label: 'Recovery after assisted work',
    rule: 'After assisted work, the next fresh comparable check made on a later study day. Independent and assisted recovery are counted separately.',
    window: { minDays: 1 },
    numerator: independentRecovered,
    denominator: recoveryDenominator,
    independentRecovered,
    assistedRecovered,
    notRecovered,
    missing: recoveryMissing,
    pending: recoveryPending,
    sampleSize: recoveryDenominator,
    rate: recoveryDenominator ? independentRecovered / recoveryDenominator : null,
    opportunities: recoveryOpportunities,
  }

  const recurringFailures: RecurringFailureMode[] = [...recurringByMode.entries()]
    .map(([mode, bucket]) => ({
      mode,
      targetCount: bucket.targetIds.size,
      taskCount: bucket.taskCount,
      repeatedFailures: bucket.repeatedFailures,
      evidence: bucket.evidence.sort(
        (a, b) =>
          a.submittedAt - b.submittedAt ||
          (a.targetId < b.targetId ? -1 : a.targetId > b.targetId ? 1 : 0),
      ),
    }))
    .sort(
      (a, b) =>
        b.repeatedFailures - a.repeatedFailures ||
        b.taskCount - a.taskCount ||
        (a.mode < b.mode ? -1 : a.mode > b.mode ? 1 : 0),
    )

  const times = events.map((event) => event.submittedAt)
  return {
    observationWindow: {
      from: times.length ? Math.min(...times) : null,
      to: times.length ? Math.max(...times) : null,
      asOf: times.length ? Math.max(...times) : 0,
      today,
    },
    retention,
    recovery,
    recurringFailures,
    calibration: {
      available: false,
      note: 'Timed diagnostics and exam calibration arrive with MP10; no probability is estimated yet.',
    },
  }
}
