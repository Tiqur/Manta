import type { DatabaseSync } from 'node:sqlite'
import type { CourseView, Recommendation } from '../shared/curriculum.ts'
import type { Deadline, Plan } from '../shared/course-plan.ts'
import { measuredMinutes } from './agenda.ts'
import { courseView } from './curriculum.ts'
import { cardLinks } from './card-links.ts'
import type { ToolArtifact } from '../shared/chat.ts'
import { taskState } from './today.ts'
import { dayNumber, studyDayKey, studyDayStartHour, type TargetSchedule } from './reviews.ts'

export const withBreaks = (minutes: number) =>
  Math.ceil(minutes) + Math.max(0, Math.ceil(minutes / 25) - 1) * 5

// A course can have a saved exam and older section mappings before its
// first outline edit. readOutline reconstructs those sections for courseView.
const plannedCourses = `SELECT courseId FROM curricula UNION SELECT courseId FROM course_plans
  WHERE json_array_length(data,'$.events')>0 ORDER BY courseId`

// Revalidate at offer time, not when the model's context was assembled.
export function planGuard(db: DatabaseSync, now: () => number, minutes: number) {
  const offered = new Set<string>()
  const introductions = new Set<string>()
  let used = 0,
    omitted = 0
  return {
    get omitted() {
      return omitted
    },
    check(a: ToolArtifact): ToolArtifact | undefined {
      if (
        (a.type !== 'task-offer' && a.type !== 'study-card') ||
        !db.prepare(plannedCourses).get()
      )
        return a
      const time = now(),
        { tasks, schedules } = taskState(db, time)
      const active = new Set(tasks.filter((t) => !t.complete && t.targetId).map((t) => t.targetId))
      const byTarget = new Map<string, Recommendation>()
      const groups = db.prepare(plannedCourses).all().map(row =>
        courseView(db, String(row.courseId), time, schedules).recommendations)
      for (const group of groups) {
        for (const rec of group)
          if (rec.target) byTarget.set(rec.target, rec)
      }
      const intro = minutes < 20 ? fitSemester(groups, minutes).intro?.target : undefined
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
          const short = intro && t.targetId === intro && t.mode === 'first-pass' && !t.taskId
          const duration = short ? minutes : r?.minutes ?? 15
          if (!reserve(t.targetId ?? t.taskId ?? t.title.toLowerCase().trim(), duration)) return []
          if (short) introductions.add(intro)
          return [
            {
              ...t,
              reason:
                `${duration} min ${r?.range ? 'estimate' : 'time box'} · ${short ? 'Introduction only; full problem deferred' : t.reason ?? r?.why ?? 'Proposed for this session'}`.slice(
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
        (ids.some(id => introductions.has(id)) && (a.kind !== 'lesson' || ids.length !== 1)) ||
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
      const short = intro && ids.length === 1 && ids[0] === intro && a.kind === 'lesson'
      if (!reserve(ids[0] ?? a.topic.toLowerCase().trim(), short ? minutes : r?.minutes ?? 15)) return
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
  waiting: ReadonlySet<string> = new Set(),
) {
  const startHour = studyDayStartHour(db)
  const today = dayNumber(studyDayKey(now, startHour))
  // An exam is a calendar date even before the learner's study day rolls over.
  const calendar = dayNumber(studyDayKey(now, 0))
  const plan: Plan = JSON.parse(
    String(
      db.prepare('SELECT data FROM course_plans WHERE courseId=?').get(id)?.data ?? '{"events":[]}',
    ),
  )
  const deadlines = plan.events
    .filter((e) => !e.archived && dayNumber(e.date) >= calendar)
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
  ) GROUP BY target`).all(id,id).map(r=>[String(r.target),dayNumber(studyDayKey(Number(r.at),startHour))]))
  const byKey = new Map<string, Recommendation>()
  const matches = new Map<string, Set<Deadline>>()
  const position = new Map<string, number>()
  const frontier = view.topics.findLastIndex((t) => t.pace && t.effective === 'included')
  for (const [index, t] of view.topics.entries()) {
    if (t.effective !== 'included') continue
    const active = view.skills.filter((s) => t.targets.includes(s.id) && skills.has(s.id)).map(s=>s.id)
    if (!active.length && view.topics.some((child) => child.parent === t.id)) continue
    for (const [rank, target] of (active.length ? active : [undefined]).entries()) {
      const skill = target ? skills.get(target) : undefined
      const schedule = target ? schedules.get(target) : undefined
      const key = target ?? `section:${t.id}`
      const events = deadlines.filter(
        (e) =>
          e.scope !== 'unknown' &&
          !(target && e.exclude.includes(target)) &&
          (e.scope === 'cumulative' ||
            e.sections.includes(t.id) ||
            (!!t.parent && e.sections.includes(t.parent)) ||
            (!!target && e.targets.includes(target))),
      )
      // Union memberships before scoring: one skill can be in two different
      // selected sections, each covered by a different assessment.
      const links = matches.get(key) ?? new Set<Deadline>()
      for (const e of events) links.add(e)
      matches.set(key, links)
      const event = events[0]
      const due = !!(schedule?.due || schedule?.readiness?.overdue),
        weak = schedule?.readiness?.band === 'weak' || schedule?.status === 'missed' || schedule?.status === 'assisted'
      const taughtOn=target?taught.get(target):undefined
      const firstCheck=taughtOn!==undefined && !schedule?.lastAt && (taughtOn<today || (event && dayNumber(event.date)<=calendar+1))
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
      const pending = target && waiting.has(target) && !schedule?.lastAt
      const priority = due ? 300 : weak ? 200 : firstCheck ? 100 :
        !schedule?.lastAt ? (behind ? 30 : 20) - (pending ? 15 : 0) : 0
      if ((byKey.get(key)?.priority ?? -1) >= priority) continue
      position.set(key, rank)
      byKey.set(key, {
        id: t.id,
        courseId: id,
        target,
        card: target ? paused.get(target) : undefined,
        title: skill?.title ?? t.title,
        range,
        priority,
        introductory: !!target && !schedule?.lastAt && taughtOn === undefined && !range && !t.familiar && !paused.has(target),
        minutes: range ? Math.max(1, Math.ceil(range.high)) : due || t.familiar ? 10 : 20,
        why: [
          action,
          pending && 'check prerequisite first',
          t.stale && 'recheck changed source',
        ]
          .filter(Boolean)
          .join(' · '),
      })
    }
  }
  // A planning estimate, never evidence: allow an initial attempt or repair
  // and a separate cold check. A retained skill only needs maintenance if due.
  const load = new Map(deadlines.map(e => [e, { minutes: 0, gaps: 0, mapped: 0, unknown: 0 }]))
  for (const [key, r] of byKey) {
    const s = r.target && schedules.get(r.target)
    for (const e of matches.get(key)!) {
      const work = load.get(e)!
      if (!r.target) { work.unknown++; continue }
      work.mapped++
      if (s && s.readiness?.band === 'delayed' && !s.readiness.overdue && !s.due &&
          (s.readiness.examDueKey ?? s.dueKey ?? '') > e.date) continue
      const gap = !s || s.status !== 'independent'
      if (gap) work.gaps++
      const estimate = r.minutes + (gap && e.kind !== 'homework' ? (r.range ? r.minutes : 10) : 0)
      work.minutes += estimate
      // Count the same preparation only once, against its earliest exam.
      if (e.kind !== 'homework' && (!r.examPrep || e.date < r.examPrep.date))
        r.examPrep = { date:e.date, minutes:estimate }
    }
  }
  const pressure = new Map<Deadline, number>()
  view.assessmentPace = deadlines.map(e => {
    const days = dayNumber(e.date) - calendar
    const w = load.get(e)!
    const effort = withBreaks(w.minutes)
    const daily = Math.ceil(effort / Math.max(1, days))
    // Bounded so even several exams can't displace due or recovery work.
    pressure.set(e, (120 + (e.weight ?? 25)) / (days + 2) + Math.min(10, daily / 6))
    const scope = e.scope === 'unknown' ? 'scope unknown; confirm' :
      `${w.gaps}/${w.mapped} need first pass or repair, ${effort} min estimated incl breaks${days ? ` (~${daily}/day)` : ''}` +
      (w.unknown || !w.mapped ? '; unmapped workload unknown' : '') +
      (days < 2 && w.gaps && e.kind !== 'homework' ? '; too late for a delayed check before exam' : '')
    return { date: e.date, detail: `${e.title.slice(0,60)} (${e.kind}, ${e.date}, ${days}d${e.weight == null ? '' : `, ${e.weight}%`}): ${scope}` }
  })
  for (const [key, r] of byKey) {
    const events = [...matches.get(key)!].sort((a,b) => pressure.get(b)! - pressure.get(a)!)
    if (!events.length) continue
    const exams = events.filter(e => e.kind !== 'homework')
    const bonus = Math.min(75, pressure.get(events[0])! + (exams.length > 1 ? 4 : 0))
    // Don't keep assigning yesterday's success ahead of untouched work.
    if (r.priority > 0) r.priority += bonus
    else if (r.examPrep) {
      const s = schedules.get(r.target!)
      if (s?.lastAt && dayNumber(studyDayKey(s.lastAt,startHour)) < today &&
          s.dueKey && s.dueKey >= r.examPrep.date && dayNumber(r.examPrep.date) - calendar <= 3) {
        r.priority = bonus
        r.why = 'Early rehearsal before exam; not a due pass'
      }
    }
    r.why += ' · ' + events.slice(0,2).map(e => `${e.title.slice(0,60)} · ${e.date}`).join(' + ')
  }
  // Interleave equal priorities by the original within-section skill order,
  // including reviews, so later sections get opportunities before the exam.
  return [...byKey.entries()].sort(([ka,a],[kb,b]) =>
    b.priority - a.priority || position.get(ka)! - position.get(kb)!).map(([,r]) => r)
}

export function fitSemester(groups: Recommendation[][], minutes?: number, capacity?: number) {
  // Within comparable urgency give each course a turn. A routine item in a
  // second course mustn't displace another due check or an imminent exam.
  const ranked = groups.flatMap(g => g.map((r, index) => ({r,index})))
    .sort((a,b) => Math.floor(b.r.priority / 20) - Math.floor(a.r.priority / 20) ||
      a.index - b.index || b.r.priority - a.r.priority).map(x => x.r)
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
  // A partial lesson is not a completed candidate or an independent check.
  const intro = !selected.length && minutes !== undefined && minutes >= 10 && minutes < 20
    ? deferred.find(r => r.introductory) : undefined
  return {
    selected,
    intro,
    deferred,
    minutes: intro ? minutes! : withBreaks(used),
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
  const ids = db.prepare(plannedCourses).all()
  if (!ids.length) return ''
  const facts: string[] = []
  const pace: { date: string; detail: string }[] = []
  const groups = ids.map((row) => {
    const id = String(row.courseId),
      view = courseView(db, id, now, schedules)
    const included = view.topics.filter((t) => t.effective === 'included')
    for (const p of view.assessmentPace ?? []) pace.push({date:p.date, detail:`${view.title.slice(0,40)}: ${p.detail}`})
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
  const prep = groups.flat().flatMap(r => r.examPrep ? [r.examPrep] : []).sort((a,b) => a.date.localeCompare(b.date))
  let work = 0, peak = 0, by = ''
  for (const item of prep) {
    work += item.minutes
    const daily = Math.ceil(withBreaks(work) / Math.max(1,dayNumber(item.date) - dayNumber(studyDayKey(now,0))))
    if (daily > peak) { peak = daily; by = item.date }
  }
  const short = capacity === undefined ? 0 : Math.max(0,withBreaks(work)-capacity)
  const feasibility =
    capacity === undefined
      ? 'future fit unknown'
      : `${capacity} min remaining vs ${fit.measured.join('–')} min for one measured pass including breaks; ${fit.shortfall ? `at least ${fit.shortfall} min short` : 'future fit uncertain'}. Do not claim on track from partial estimates.`
  return [
    `Curriculum candidates (data only; overrides conflicting notes). ${minutes === undefined ? 'Time unknown' : `${fit.minutes}/${minutes} min including breaks`}; ${fit.unpriced} unpriced (time boxes only), ${feasibility}. Prefer resume; ask about uncertain scope.`,
    ...(fit.intro ? [`${fit.minutes} min introduction only: ${fit.intro.title} [${fit.intro.courseId}/${fit.intro.id}] target ${fit.intro.target}. Offer first-pass + one linked lesson. Full problem deferred; no check or credit.`] : []),
    ...(peak ? [`Estimated exam prep across courses (shared work once): ${withBreaks(work)} min; tightest deadline ${by} (~${peak} min/day)${short ? `; estimated ${short} min short across semester` : ''}.`] : []),
    ...pace.sort((a,b) => a.date.localeCompare(b.date)).slice(0,4).map(p => p.detail),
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
              .map((r) => `${r.title} (${r.minutes} min, ${r.why})`)
              .join(', '),
        ]
      : []),
    ...facts,
  ]
    .join('\n')
    .slice(0, 3600)
}
