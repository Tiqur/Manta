import type { DatabaseSync } from 'node:sqlite'
import {coverage,coverageLine} from './readiness.ts'
import type { Deadline, Plan } from '../shared/course-plan.ts'
import { allSchedules, dayNumber, studyDayKey, type TargetSchedule } from './reviews.ts'

type Topic = { id: string; courseId: string; title: string; kind: string }
const label = (s: string) => Array.from(s.replace(/\s+/g, ' ')).slice(0, 80).join('')

function strategy(kind: Deadline['kind'], days: number) {
  if (kind === 'homework') return 'Optional homework: check remaining work and deadline'
  if (days <= 1) return 'Consolidate with brief recall; avoid new material by default'
  if (kind === 'quiz')
    return days <= 4 ? 'Focused quiz practice and repair' : 'Regular learning and retention'
  if (days <= 3) return 'Timed mixed practice and targeted repair'
  if (days <= 7) return 'Close high-value gaps and increase difficulty'
  if (days <= 14) return 'Map scope and find coverage gaps'
  return 'Regular learning and retention'
}

// Compare only completed single-target cards of the same course and target kind.
export function measuredMinutes(db: DatabaseSync) {
  const rows = db
    .prepare(
      `SELECT t.courseId,t.kind,b.elapsedMs FROM blocks b
    JOIN card_links l ON l.blockId=b.id JOIN targets t ON t.id=json_extract(l.targetIds,'$[0]')
    WHERE b.status='finished' AND b.archivedAt IS NULL AND b.elapsedMs>0
      AND json_array_length(l.targetIds)=1 ORDER BY b.elapsedMs`,
    )
    .all()
  const samples = new Map<string, number[]>()
  for (const row of rows) {
    const key = `${row.courseId}:${row.kind}`
    const list = samples.get(key) ?? []
    list.push(Number(row.elapsedMs) / 60000)
    samples.set(key, list)
  }
  return (topic: Topic) => {
    const list = samples.get(`${topic.courseId}:${topic.kind}`)
    if (!list || list.length < 2) return null
    const trim = Math.floor(list.length / 4)
    return { low: list[trim], high: list[list.length - 1 - trim] }
  }
}

function fit(db: DatabaseSync, topics: Topic[], minutes?: number) {
  const measure = measuredMinutes(db)
  const known = minutes !== undefined && Number.isFinite(minutes) && minutes >= 0
  const cost = (active: number) => Math.ceil(active) + 5 * Math.max(0, Math.ceil(active / 25) - 1)
  let low = 0,
    high = 0,
    used = 0
  const picked: string[] = [],
    deferred: string[] = [],
    unknown: string[] = []
  for (const topic of topics) {
    const range = measure(topic)
    const title = label(topic.title)
    if (!range) {
      unknown.push(title)
      continue
    }
    low += range.low
    high += range.high
    if (known && cost(used + range.high) > minutes) deferred.push(title)
    else {
      used += range.high
      picked.push(title)
    }
  }
  const lines = [
    known
      ? `Today: ${minutes} min; future capacity unknown.`
      : 'Today and future capacity unknown.',
  ]
  if (high) {
    const min = cost(low),
      max = cost(high)
    const result = !known
      ? ''
      : minutes >= max
        ? ' Fits today.'
        : ` ${minutes < min ? 'Shortfall' : 'Possible shortfall'}: ${Math.max(0, min - minutes)}–${max - minutes} min today.`
    lines.push(
      `One pass on measured topics only: ~${min}–${max} min (same course/kind, 5 min breaks after 25).${result}`,
    )
  }
  if (picked.length)
    lines.push(`${known ? 'Suggested today' : 'Priority order'}: ${picked.join(', ')}`)
  if (deferred.length) lines.push(`Deferred for time: ${deferred.join(', ')}`)
  if (unknown.length) lines.push(`Time unknown (need comparable work): ${unknown.join(', ')}`)
  return lines
}

export function agenda(
  db: DatabaseSync,
  now: number,
  availableMinutes?: number,
  schedules?: ReadonlyMap<string, TargetSchedule>,
  nearScope?: Set<string>,
  hasCurriculumPlan=false,
): string {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='course_plans'").get())
    return ''
  const today = dayNumber(studyDayKey(now, 0))
  const plans = db
    .prepare(
      `SELECT courseId,title,data FROM course_plans JOIN courses ON courses.id=courseId
    ORDER BY courseId`,
    )
    .all() as { courseId: string; title: string; data: string }[]
  const events = plans.flatMap((row) =>
    (JSON.parse(row.data) as Plan).events
      .map((event) => ({ event, course: row, days: dayNumber(event.date) - today }))
      .filter(({ event, days }) => !event.archived && days >= 0),
  )
  if (!events.length) return ''
  const evidence = schedules ?? allSchedules(db, now)
  const excluded = db
    .prepare('PRAGMA table_info(targets)')
    .all()
    .some((c) => c.name === 'excluded')
  const visible = db.prepare('PRAGMA table_info(targets)').all().some(c=>c.name==='sourceFileId')
    ? `NOT EXISTS (SELECT 1 FROM files f WHERE f.id=targets.sourceFileId AND f.role='solutions')` : '1'
  const scoped = !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='scoped_targets'").get()
  const topics = db
    .prepare(
      `SELECT id,courseId,title,kind FROM ${scoped?'scoped_targets':'targets'} targets
    WHERE ${visible} ${excluded ? 'AND coalesce(excluded,0)=0' : ''} ORDER BY id`,
    )
    .all() as Topic[]
  const sections = new Map<string, Set<string>>()
  for (const { targetId, section } of db
    .prepare(
      scoped ? `SELECT targetId,selector section FROM scoped_sections UNION SELECT targetId,parent FROM scoped_sections WHERE parent IS NOT NULL` : `SELECT targetId,section FROM section_targets s
    JOIN targets t ON s.targetId=t.id AND s.courseId=t.courseId`,
    )
    .all() as { targetId: string; section: string }[]) {
    const set = sections.get(targetId) ?? new Set()
    set.add(section)
    sections.set(targetId, set)
  }
  const count = new Map<string, number>()
  const scopedEvents = events.map(({ event, course, days }) => {
    const targets = topics.filter(
      (t) =>
        t.courseId === course.courseId &&
        !event.exclude.includes(t.id) &&
        (event.scope === 'cumulative' ||
          (event.scope === 'selected' &&
            (event.targets.includes(t.id) ||
              event.sections.some((s) => sections.get(t.id)?.has(s))))),
    )
    if (event.kind !== 'homework')
      for (const t of targets) {
        count.set(t.id, (count.get(t.id) ?? 0) + 1)
        if(days<=14)nearScope?.add(t.id)
      }
    return { event, course, days, targets }
  })
  const ranked = new Map<Topic, number>()
  const lines = scopedEvents
    .map(({ event, course, days, targets }) => {
      let weak = 0,
        unseen = 0,
        comfortable = 0,
        shared = 0
      // A missing weight is neutral; urgency dominates distant high-weight events.
      const base = 100 / (days + 2) + (event.weight ?? 25) / 5
      for (const topic of targets) {
        const s = evidence.get(topic.id)
        const overlap = (count.get(topic.id) ?? 0) > 1
        if (overlap) shared++
        const fresh = !s || s.status === 'untested'
        let boost = 0
        if (fresh) {
          unseen++
          boost = 8
        } else if (s.status !== 'independent') {
          weak++
          boost = 15
        } else if (s.due) boost = 10
        else if(s.readiness?.overdue)boost=10
        else if (s.retainedDays && s.readiness?.band==='delayed') {
          comfortable++
          boost = -10
        } else if(s.readiness?.band==='once')boost=4
        else if(s.readiness?.band==='lower'||s.readiness?.band==='unknown')boost=6
        if (event.kind === 'homework' || (days <= 1 && fresh)) continue
        const score = base + boost + (overlap ? 8 : 0)
        ranked.set(topic, Math.max(score, ranked.get(topic) ?? -Infinity))
      }
      const score =
        base + (15 * weak + 8 * (unseen + shared) - 10 * comfortable) / Math.max(1, targets.length)
      const scope =
        event.scope === 'unknown'
          ? 'scope unknown; confirm'
          : `${event.scope}: ${targets.length} mapped, ${weak} weak, ${unseen} untested, ${comfortable} delayed & not due, ${shared} shared`
      const detail = `${label(course.title)} · ${label(event.title)} (${event.kind}, ${event.date}, ${days}d, ${event.weight == null ? 'weight unknown' : event.weight + '%'})`
      const readiness=event.scope==='unknown'?'':targets.length?coverageLine(coverage(targets,evidence)):'No mapped targets; confirm scope'
      return { score, days, text: `${detail}: ${strategy(event.kind, days)}. ${scope}. ${readiness}` }
    })
    .sort((a, b) => b.score - a.score || a.days - b.days)
  const order = [...ranked].sort((a, b) => b[1] - a[1]).map(([topic]) => topic)
  return [
    'Proposed priorities: nearer dates, weight (unknown neutral), weak or shared topics first; ease off delayed successes. Keep brief old-material retention daily.',
    ...(hasCurriculumPlan?[]:fit(db, order, availableMinutes)),
    ...lines.map((l) => l.text),
  ].join('\n')
}
