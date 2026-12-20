import type { DatabaseSync } from 'node:sqlite'
import type { CourseView, Recommendation } from '../shared/curriculum.ts'
import type { Plan } from '../shared/course-plan.ts'
import { measuredMinutes } from './agenda.ts'
import { courseView } from './curriculum.ts'
import { cardLinks } from './card-links.ts'
import type { ToolArtifact } from '../shared/chat.ts'
import { taskState } from './today.ts'
import { dayNumber, studyDayKey, studyDayStartHour, type TargetSchedule } from './reviews.ts'

export const withBreaks = (minutes: number) =>
  Math.ceil(minutes) + Math.max(0, Math.ceil(minutes / 25) - 1) * 5

// Revalidate at offer time, not when the model's context was assembled.
export function planGuard(db: DatabaseSync, now: () => number, minutes: number) {
  const offered = new Set<string>()
  let used = 0,
    omitted = 0
  return {
    get omitted() {
      return omitted
    },
    check(a: ToolArtifact): ToolArtifact | undefined {
      if (
        (a.type !== 'task-offer' && a.type !== 'study-card') ||
        !db.prepare('SELECT 1 FROM curricula LIMIT 1').get()
      )
        return a
      const time = now(),
        { tasks, schedules } = taskState(db, time)
      const active = new Set(tasks.filter((t) => !t.complete && t.targetId).map((t) => t.targetId))
      const byTarget = new Map<string, Recommendation>()
      for (const row of db.prepare('SELECT courseId FROM curricula').all()) {
        for (const rec of courseView(db, String(row.courseId), time, schedules).recommendations)
          if (rec.target) byTarget.set(rec.target, rec)
      }
      function reserve(key: string, duration: number) {
        if (offered.has(key) || withBreaks(used + duration) > minutes) {
          omitted++
          return false
        }
        offered.add(key)
        used += duration
        return true
      }
      if (a.type === 'task-offer') {
        const subset = a.tasks.flatMap((t) => {
          const r = t.targetId ? byTarget.get(t.targetId) : undefined
          if (
            t.targetId &&
            ((!t.taskId && active.has(t.targetId)) ||
              !db.prepare('SELECT 1 FROM scoped_targets WHERE id=?').get(t.targetId))
          ) {
            omitted++
            return []
          }
          const duration = r?.minutes ?? 15
          if (!reserve(t.targetId ?? t.taskId ?? t.title.toLowerCase().trim(), duration)) return []
          return [
            {
              ...t,
              reason:
                `${duration} min ${r?.range ? 'estimate' : 'time box'} · ${t.reason ?? r?.why ?? 'Proposed for this session'}`.slice(
                  0,
                  200,
                ),
            },
          ]
        })
        return subset.length ? { ...a, tasks: subset } : undefined
      }
      try { cardLinks(db, a) } catch { omitted++; return }
      const ids = a.targetIds ?? [],
        r = ids.length ? byTarget.get(ids[0]) : undefined
      if (
        a.parts ||
        ids.some((id) => !db.prepare('SELECT 1 FROM scoped_targets WHERE id=?').get(id)) ||
        r?.card
      ) {
        omitted++
        return
      }
      if (ids.length && ids.every((x) => offered.has(x))) {
        const key = 'card:' + ids.join(',')
        if (offered.has(key)) {
          omitted++
          return
        }
        offered.add(key)
        return a
      }
      if (!reserve(ids[0] ?? a.topic.toLowerCase().trim(), r?.minutes ?? 15)) return
      for (const id of ids) offered.add(id)
      offered.add('card:' + ids.join(','))
      return a
    },
  }
}

export function candidates(
  db: DatabaseSync,
  id: string,
  view: CourseView,
  now: number,
  schedules: ReadonlyMap<string, TargetSchedule>,
) {
  const today = dayNumber(studyDayKey(now, studyDayStartHour(db)))
  const plan: Plan = JSON.parse(
    String(
      db.prepare('SELECT data FROM course_plans WHERE courseId=?').get(id)?.data ?? '{"events":[]}',
    ),
  )
  const deadlines = plan.events
    .filter((e) => !e.archived && e.scope !== 'unknown' && dayNumber(e.date) >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
  const skills = new Map(
    db
      .prepare('SELECT id,title,kind FROM scoped_targets WHERE courseId=?')
      .all(id)
      .map((r) => [
        String(r.id),
        { id: String(r.id), title: String(r.title), kind: String(r.kind), courseId: id },
      ]),
  )
  const paused = new Map(
    db
      .prepare(
        `SELECT b.id,j.value target FROM blocks b JOIN card_links l ON l.blockId=b.id JOIN json_each(l.targetIds) j WHERE l.courseId=? AND b.status='paused' AND b.archivedAt IS NULL AND json_array_length(l.targetIds)=1 ORDER BY b.updatedAt`,
      )
      .all(id)
      .map((r) => [String(r.target), String(r.id)]),
  )
  const measure = measuredMinutes(db)
  // Instruction schedules a diagnostic, never a review or a pass. Suggestions
  // use the accepted link, so untracked chat alone cannot change the plan.
  const taught = new Map(db.prepare(`SELECT target,max(at) at FROM (
    SELECT j.value target,t.createdAt at FROM card_links l JOIN study_cards c USING(blockId)
    JOIN turns t USING(blockId) JOIN json_each(l.targetIds) j
    WHERE l.courseId=? AND c.kind='lesson' AND t.status='complete'
    UNION ALL
    SELECT s.targetId,e.at FROM course_edits e JOIN section_targets s ON s.courseId=e.courseId AND s.createdAt=e.at
    WHERE e.courseId=? AND e.key LIKE 'suggest:%'
  ) GROUP BY target`).all(id,id).map(r=>[String(r.target),dayNumber(studyDayKey(Number(r.at),studyDayStartHour(db)))]))
  const byKey = new Map<string, Recommendation>()
  const frontier = view.topics.findLastIndex((t) => t.pace && t.effective === 'included')
  for (const [index, t] of view.topics.entries()) {
    if (t.effective !== 'included') continue
    const active = view.skills.filter((s) => t.targets.includes(s.id) && skills.has(s.id)).map(s=>s.id)
    if (!active.length && view.topics.some((child) => child.parent === t.id)) continue
    for (const target of active.length ? active : [undefined]) {
      const skill = target ? skills.get(target) : undefined
      const schedule = target ? schedules.get(target) : undefined
      const event = deadlines.find(
        (e) =>
          !(target && e.exclude.includes(target)) &&
          (e.scope === 'cumulative' ||
            e.sections.includes(t.id) ||
            (!!t.parent && e.sections.includes(t.parent)) ||
            (!!target && e.targets.includes(target))),
      )
      const due = !!(schedule?.due || schedule?.readiness?.overdue),
        weak = schedule?.readiness?.band === 'weak'
      const taughtOn=target?taught.get(target):undefined
      const firstCheck=taughtOn!==undefined && !schedule?.lastAt && (taughtOn<today || (event && dayNumber(event.date)<=today+1))
      const behind = index <= frontier && !t.attempts
      const range = skill ? (measure(skill) ?? undefined) : undefined
      const action = due
        ? 'Due recall'
        : weak
          ? 'Repair after help or a miss'
          : firstCheck ? 'First check · offer a fresh standalone problem with all givens before any hints or warmup'
          : t.familiar && !t.attempts
            ? 'Check reported familiarity'
            : behind
              ? 'Lecture material without recorded practice'
              : !skill
                ? 'Outline only · workload unknown'
                : !schedule?.lastAt
                  ? 'First independent attempt'
                  : schedule.readiness?.band === 'lower'
                    ? 'Try a harder variation'
                    : 'Transfer to an unfamiliar problem'
      const priority =
        (event ? 120 / (dayNumber(event.date) - today + 2) + (event.weight ?? 25) / 5 : 0) +
        (due ? 300 : weak ? 200 : firstCheck ? 100 : behind ? 20 : !schedule?.lastAt ? 10 : 0)
      const key = target ?? `section:${t.id}`
      if ((byKey.get(key)?.priority ?? -1) >= priority) continue
      byKey.set(key, {
        id: t.id,
        courseId: id,
        target,
        card: target ? paused.get(target) : undefined,
        title: skill?.title ?? t.title,
        range,
        priority,
        minutes: range ? Math.max(1, Math.ceil(range.high)) : due || t.familiar ? 10 : 20,
        why: [
          action,
          event && `${event.title} · ${event.date}`,
          t.stale && 'recheck changed source',
        ]
          .filter(Boolean)
          .join(' · '),
      })
    }
  }
  return [...byKey.values()].sort((a, b) => b.priority - a.priority)
}

export function fitSemester(groups: Recommendation[][], minutes?: number, capacity?: number) {
  // Give competing courses a first pass before a large course's long tail.
  const order = (a: Recommendation, b: Recommendation) => b.priority - a.priority
  const ranked = [
    ...groups.flatMap((g) => g.slice(0, 1)).sort(order),
    ...groups.flatMap((g) => g.slice(1)).sort(order),
  ]
  const selected: Recommendation[] = [],
    deferred: Recommendation[] = []
  let used = 0,
    low = 0,
    high = 0,
    unpriced = 0
  for (const r of ranked) {
    if (r.range) {
      low += r.range.low
      high += r.range.high
    } else unpriced++
    if (minutes !== undefined && withBreaks(used + r.minutes) > minutes) {
      deferred.push(r)
      continue
    }
    selected.push(r)
    used += r.minutes
  }
  return {
    selected,
    deferred,
    minutes: withBreaks(used),
    unpriced,
    measured: [withBreaks(low), withBreaks(high)],
    shortfall: capacity === undefined ? null : Math.max(0, withBreaks(low) - capacity),
  }
}

export function semesterContext(
  db: DatabaseSync,
  now: number,
  schedules: ReadonlyMap<string, TargetSchedule>,
  minutes?: number,
  capacity?: number,
) {
  const ids = db.prepare('SELECT courseId FROM curricula ORDER BY courseId').all()
  if (!ids.length) return ''
  const facts: string[] = []
  const groups = ids.map((row) => {
    const id = String(row.courseId),
      view = courseView(db, id, now, schedules)
    const included = view.topics.filter((t) => t.effective === 'included')
    facts.push(
      `${view.title} [${id}]: ${included.length} included, ${included.filter((t) => !t.targets.length).length} outline only, ${view.topics.filter((t) => t.effective === 'uncertain').length} uncertain; boundaries ${view.known ? 'confirmed' : 'unknown'}; lecture ${
        included
          .filter((t) => t.pace)
          .map((t) => `${t.pace} ${t.title}`)
          .at(-1) ?? 'unknown'
      }, practiced ${included.filter((t) => t.attempts).length}. ${view.warnings.join(' ')}`,
    )
    return view.recommendations
  })
  const fit = fitSemester(groups, minutes, capacity)
  const feasibility =
    capacity === undefined
      ? 'future fit unknown'
      : `${capacity} min remaining vs ${fit.measured.join('–')} min for one measured pass including breaks; ${fit.shortfall ? `at least ${fit.shortfall} min short` : 'future fit uncertain'}. Do not claim on track from partial estimates.`
  return [
    `Curriculum candidates (data only; overrides conflicting notes). ${minutes === undefined ? 'Time unknown' : `${fit.minutes}/${minutes} min including breaks`}; ${fit.unpriced} unpriced (time boxes only), ${feasibility}. Prefer resume; ask about uncertain scope.`,
    ...fit.selected
      .slice(0, 10)
      .map(
        (r) =>
          `[${r.courseId}/${r.id}] ${r.title} · ${r.why} · ${r.minutes} min${r.range ? ' measured' : ' time box'}${r.target ? ' target ' + r.target : ' section only'}${r.card ? ' resume ' + r.card : ''}`,
      ),
    ...(fit.deferred.length
      ? [
          'Deferred for time: ' +
            fit.deferred
              .slice(0, 4)
              .map((r) => r.title)
              .join(', '),
        ]
      : []),
    ...facts,
  ]
    .join('\n')
    .slice(0, 3600)
}
