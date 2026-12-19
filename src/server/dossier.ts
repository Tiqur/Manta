import type { DatabaseSync } from 'node:sqlite'
import {
  dayNumber,
  studyDayKey,
  studyDayStartHour,
  type TargetSchedule,
} from './reviews.ts'
import { sessionPlanTasks, taskState } from './today.ts'
import { agenda } from './agenda.ts'
import {semesterContext} from './semester.ts'
import {retentionSlot} from './retention.ts'
import {coverage,coverageLine} from './readiness.ts'
import { listSessionDigests } from './sessions.ts'

export function dossierLimit(window: number) {
  return Math.floor(window <= 32768 ? Math.min(6000,window*.15) : window <= 131072
    ? Math.min(14000,window*.15) : Math.min(24000,Math.max(14000,window*.1)))
}

// Deterministic full-semester dossier for Orchestrator turns. It is rebuilt from
// SQLite on each turn; active time is never treated as mastery evidence.

// Conservative mixed-script token estimate: ~4 ASCII chars/token, ~1 token
// per non-ASCII BMP char and ~2 per supplementary-plane char (emoji).
export function estimateDossierTokens(text: string): number {
  let ascii = 0
  let other = 0
  for (const char of text.toWellFormed()) {
    const cp = char.codePointAt(0)!
    if (cp <= 0x7f) ascii += 1
    else if (cp <= 0xffff) other += 1
    else other += 2
  }
  return Math.ceil(ascii / 4) + other
}

function clip(value: unknown, max: number): string {
  const text = String(value ?? '')
    .toWellFormed()
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(text)
  return chars.length <= max ? text : chars.slice(0, max - 1).join('') + '…'
}

function fitDossier(text: string, capTokens: number): string {
  const safe = text.toWellFormed()
  if (estimateDossierTokens(safe) <= capTokens) return safe
  const lines = safe.split('\n')
  const kept: string[] = []
  for (const line of lines) {
    const candidate = kept.length ? kept.join('\n') + '\n' + line : line
    if (estimateDossierTokens(candidate) > capTokens) break
    kept.push(line)
  }
  if (kept.length) return kept.join('\n')
  const first = Array.from(lines[0] ?? '')
  let low = 0
  let high = first.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    const candidate = first.slice(0, mid).join('') + (mid < first.length ? '…' : '')
    if (estimateDossierTokens(candidate) <= capTokens) low = mid
    else high = mid - 1
  }
  return (first.slice(0, low).join('') + (low < first.length ? '…' : '')).toWellFormed()
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

function minutes(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return 0
  return Math.max(0.1, Math.round(ms / 6000) / 10)
}

function hasColumn(db: DatabaseSync, table: string, column: string) {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(
    (row) => row.name === column,
  )
}

type Tier = 'untested' | 'independent' | 'delayed' | 'assisted' | 'missed'

function tierOf(schedule?: TargetSchedule): Tier {
  if (!schedule || schedule.status === 'untested') return 'untested'
  if (schedule.status === 'independent') return schedule.retainedDays ? 'delayed' : 'independent'
  return schedule.status
}

function isoWeekKey(day: string) {
  const [y, m, d] = day.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  const weekday = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() + 4 - weekday)
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

export function isOrchestratorBlock(db: DatabaseSync, blockId: string) {
  const block = db.prepare('SELECT id,mode FROM blocks WHERE id=?').get(blockId) as
    | { id: string; mode: string }
    | undefined
  if (!block || block.mode !== 'learn') return false
  if (db.prepare('SELECT 1 FROM study_cards WHERE blockId=?').get(blockId)) return false
  if (db.prepare('SELECT 1 FROM card_links WHERE blockId=?').get(blockId)) return false
  return true
}

type TargetRow = {
  id: string
  courseId: string | null
  kind: string
  title: string
  difficulty?: string | null
  createdAt: number
}

type CourseRow = { id: string; title: string }

type TaskRow = {
  id: string
  title: string
  targetId: string | null
  day: string
  reason: string
  done: number
  deadline: string | null
  dismissed?: number
  mode?: string | null
  complete: boolean
  courseId?: string | null
  kind?: string | null
}

type BlockRow = {
  id: string
  title: string
  mode: string
  status: string
  elapsedMs: number
  updatedAt: number
  assistanceUsed: number
  cardKind: string | null
  linkCourse: string | null
  linkTargets: string | null
  blockCourse: string | null
  checkpoint: string | null
}

type ObservationRow = {
  blockId: string
  targetId: string
  outcome: string
  help: string
  failureMode: string | null
  submittedAt: number
}

type StudyBlock = BlockRow & {
  day: string
  courseKey: string | null
  kind: string
  targetIds: string[]
  hints: number
  verdicts: ObservationRow[]
}

type Rollup = {
  ms: number
  blocks: number
  independent: number
  assisted: number
  missed: number
  unresolved: number
  failures: Map<string, number>
}

function emptyRollup(): Rollup {
  return {
    ms: 0,
    blocks: 0,
    independent: 0,
    assisted: 0,
    missed: 0,
    unresolved: 0,
    failures: new Map(),
  }
}

function addBlockTime(rollup: Rollup, ms: number) {
  rollup.ms += Math.max(0, Number.isFinite(ms) ? ms : 0)
  rollup.blocks += 1
}

function classifyObservation(obs: ObservationRow): 'independent' | 'assisted' | 'missed' | 'unresolved' {
  if (obs.outcome === 'unclear' || obs.help === 'unknown') return 'unresolved'
  if (obs.help === 'assisted') return 'assisted'
  if (obs.outcome === 'correct') return 'independent'
  return 'missed'
}

function addObservation(rollup: Rollup, obs: ObservationRow) {
  rollup[classifyObservation(obs)] += 1
  if (obs.failureMode) {
    rollup.failures.set(obs.failureMode, (rollup.failures.get(obs.failureMode) ?? 0) + 1)
  }
}

function topFailure(rollup: Rollup) {
  const top = [...rollup.failures.entries()].sort(
    (a, b) => b[1] - a[1] || compare(a[0], b[0]),
  )[0]
  return top ? `${top[0]}(${top[1]})` : null
}

function rollupSummary(rollup: Rollup) {
  const parts = [
    `active_time_min:${minutes(rollup.ms)}`,
    `blocks:${rollup.blocks}`,
    `independent:${rollup.independent}`,
    `assisted:${rollup.assisted}`,
    `missed:${rollup.missed}`,
  ]
  if (rollup.unresolved) parts.push(`unresolved:${rollup.unresolved}`)
  const top = topFailure(rollup)
  if (top) parts.push(`top_failure:${top}`)
  return parts.join(' ')
}

export function buildSemesterDossier(
  db: DatabaseSync,
  now: number,
  opts: { sessionId?: string; contextWindow?: number; activeCourseId?: string | null; budget?: number; availableMinutes?: number;capacity?:number } = {},
): string {
  const startHour = studyDayStartHour(db)
  const today = studyDayKey(now, startHour)
  const todayNumber = dayNumber(today)
  const contextWindow =
    typeof opts.contextWindow === 'number' && Number.isFinite(opts.contextWindow) && opts.contextWindow > 0
      ? opts.contextWindow
      : 32000
  const capTokens = Math.max(1, Math.min(opts.budget ?? Infinity,dossierLimit(contextWindow)))
  const [lastHandoff,...older] = listSessionDigests(db,undefined,6)

  const hasExcluded = hasColumn(db, 'targets', 'excluded')
  const hasDifficulty = hasColumn(db, 'targets', 'difficulty')
  const hasCheckpoint = hasColumn(db, 'blocks', 'checkpoint')
  const hasBlockCourse = hasColumn(db, 'blocks', 'courseId')
  const hasDismissed = hasColumn(db, 'tasks', 'dismissed')

  const courses = db
    .prepare("SELECT id,title FROM courses WHERE id != 'chat-uploads' ORDER BY title,id")
    .all() as CourseRow[]
  const courseById = new Map(courses.map((c) => [c.id, c]))
  const targets = db
    .prepare(
      `SELECT id,courseId,kind,title,createdAt${hasDifficulty ? ',difficulty' : ''}
       FROM scoped_targets
       ORDER BY coalesce(courseId,''), kind, title, id`,
    )
    .all() as TargetRow[]
  const targetById = new Map(targets.map((t) => [t.id, t]))

  const sectionsByTarget = new Map<string, string[]>()
  for (const row of db
    .prepare('SELECT targetId,section FROM scoped_sections ORDER BY targetId,section')
    .all() as { targetId: string; section: string }[]) {
    const list = sectionsByTarget.get(row.targetId) ?? []
    list.push(row.section)
    sectionsByTarget.set(row.targetId, list)
  }
  const sectionLabel = (targetId: string) =>
    (sectionsByTarget.get(targetId) ?? []).map((s) => clip(s, 60)).join(', ') || 'No section'
  const rollupSection = (targetId: string) => {
    const sections = sectionsByTarget.get(targetId) ?? []
    if (!sections.length) return 'No section'
    if (sections.length > 1) return 'Mixed sections'
    return clip(sections[0], 60)
  }

  const { tasks: rawTasks, schedules } = taskState(db, now)
  const nearScope=new Set<string>()
  const curriculum=semesterContext(db,now,schedules,opts.availableMinutes,opts.capacity)
  const milestones = [curriculum,agenda(db, now, opts.availableMinutes, schedules,nearScope,!!curriculum)].filter(Boolean).join('\n')
  const slot=opts.availableMinutes===undefined?'':retentionSlot(targets,schedules,nearScope,today,startHour,opts.availableMinutes)
  const probes:string[]=[]
  for(const link of db.prepare(`SELECT fromId,toId FROM target_links WHERE relation='prerequisite' AND fromId<>toId ORDER BY fromId,toId`).all()){
    const goal=targetById.get(String(link.toId)),base=targetById.get(String(link.fromId))
    if(!goal||!base||base.courseId!==goal.courseId||!['assisted','missed'].includes(schedules.get(goal.id)?.status??''))continue
    probes.push(`${goal.id} → probe ${base.id} (${clip(base.title,60)})`)
    if(probes.length===3)break
  }
  const tasks = rawTasks as unknown as TaskRow[]
  const taskOrder = new Map(tasks.map((t, i) => [t.id, i]))
  const dismissed = (task: TaskRow) => hasDismissed && Number(task.dismissed) === 1

  const studyPredicate = `b.archivedAt IS NULL AND NOT (b.mode='learn'
    AND NOT EXISTS (SELECT 1 FROM study_cards sc WHERE sc.blockId=b.id)
    AND NOT EXISTS (SELECT 1 FROM attempts aa WHERE aa.blockId=b.id))`
  const blockRows = db
    .prepare(
      `SELECT b.id,b.title,b.mode,b.status,b.elapsedMs,b.updatedAt,b.assistanceUsed,
              ${hasCheckpoint ? 'b.checkpoint' : 'NULL'} AS checkpoint,
              ${hasBlockCourse ? 'b.courseId' : 'NULL'} AS blockCourse,
              sc.kind AS cardKind,l.courseId AS linkCourse,l.targetIds AS linkTargets
       FROM blocks b
       LEFT JOIN study_cards sc ON sc.blockId=b.id
       LEFT JOIN card_links l ON l.blockId=b.id
       WHERE ${studyPredicate}
       ORDER BY b.updatedAt DESC,b.rowid DESC`,
    )
    .all() as BlockRow[]

  const queueRows = db
    .prepare(
      `SELECT b.id AS blockId,b.title,b.status,b.elapsedMs,sc.kind,sc.parentId,l.courseId AS courseId,
              ap.assignmentId AS assignmentId
       FROM study_cards sc JOIN blocks b ON b.id=sc.blockId
       LEFT JOIN card_links l ON l.blockId=b.id
       LEFT JOIN assignment_parts ap ON ap.blockId=b.id
       WHERE b.archivedAt IS NULL AND b.status IN ('active','paused') AND (? IS NULL OR sc.parentId=?)
       ORDER BY CASE b.status WHEN 'active' THEN 0 ELSE 1 END,b.updatedAt DESC,sc.rowid DESC`,
    )
    .all(opts.sessionId ?? null, opts.sessionId ?? null) as {
      blockId: string
      title: string
      status: string
      elapsedMs: number
      kind: string
      courseId: string | null
      assignmentId: string | null
    }[]
  const carryoverRows = opts.sessionId ? db.prepare(`SELECT b.id,b.title,c.kind FROM study_cards c
    JOIN blocks b ON b.id=c.blockId JOIN blocks p ON p.id=c.parentId
    WHERE p.status='finished' AND c.parentId<>? AND b.status='paused' AND b.archivedAt IS NULL
      AND NOT EXISTS (SELECT 1 FROM study_cards n JOIN blocks nb ON nb.id=n.blockId
        WHERE (n.parentId=? OR n.carryAction='resume') AND n.sourceBlockId=c.blockId AND nb.archivedAt IS NULL)
    ORDER BY b.updatedAt DESC,b.rowid DESC LIMIT 6`).all(opts.sessionId,opts.sessionId) : []
  const completedQueueCount = Number(
    (
      db
        .prepare(
          `SELECT count(*) AS n FROM study_cards sc JOIN blocks b ON b.id=sc.blockId
           WHERE b.archivedAt IS NULL AND b.status='finished'`,
        )
        .get() as { n: number }
    ).n,
  )

  const focusRows = db
    .prepare(
      `SELECT f.blockId,k.targetId,g.courseId
       FROM focus f JOIN tasks k ON k.id=f.taskId LEFT JOIN targets g ON g.id=k.targetId`,
    )
    .all() as { blockId: string; targetId: string | null; courseId: string | null }[]
  const focusByBlock = new Map<string, { targetId: string | null; courseId: string | null }>()
  for (const row of focusRows) focusByBlock.set(row.blockId, row)

  const attemptTargetRows = db
    .prepare(
      `SELECT a.blockId,a.submittedAt,j.value AS targetId,g.courseId
       FROM attempts a JOIN json_each(a.intended) j JOIN targets g ON g.id=j.value
       ORDER BY a.blockId,a.submittedAt,a.rowid,j.key`,
    )
    .all() as { blockId: string; submittedAt: number; targetId: string; courseId: string | null }[]
  const attemptTargetsByBlock = new Map<string, string[]>()
  const attemptCourseByBlock = new Map<string, string | null>()
  for (const row of attemptTargetRows) {
    if (!targetById.has(row.targetId)) continue
    const list = attemptTargetsByBlock.get(row.blockId) ?? []
    if (!list.includes(row.targetId)) list.push(row.targetId)
    attemptTargetsByBlock.set(row.blockId, list)
    if (!attemptCourseByBlock.has(row.blockId) && row.courseId && courseById.has(row.courseId)) {
      attemptCourseByBlock.set(row.blockId, row.courseId)
    }
  }

  const hintCounts = new Map<string, number>()
  for (const row of db
    .prepare("SELECT blockId,count(*) AS n FROM turns WHERE intent='hint' GROUP BY blockId")
    .all() as { blockId: string; n: number }[])
    hintCounts.set(row.blockId, row.n)

  const hasExcludedClause = hasExcluded ? 'AND coalesce(g.excluded,0)=0' : ''
  const observations = db
    .prepare(
      `SELECT a.blockId AS blockId,o.targetId AS targetId,o.outcome AS outcome,o.help AS help,
              o.failureMode AS failureMode,a.submittedAt AS submittedAt
       FROM observations o
       JOIN assessments s ON s.id=o.assessmentId AND s.effective=1
       JOIN attempts a ON a.id=o.attemptId
       JOIN scoped_targets g ON g.id=o.targetId
       WHERE o.revision=0 ${hasExcludedClause}
       ORDER BY a.submittedAt,a.rowid`,
    )
    .all() as ObservationRow[]
  const observationsByBlock = new Map<string, ObservationRow[]>()
  for (const obs of observations) {
    const list = observationsByBlock.get(obs.blockId) ?? []
    list.push(obs)
    observationsByBlock.set(obs.blockId, list)
  }

  const targetAttemptCounts = new Map<string, number>()
  for (const row of db
    .prepare(
      `SELECT j.value AS targetId,count(DISTINCT a.id) AS n
       FROM attempts a JOIN json_each(a.intended) j GROUP BY j.value`,
    )
    .all() as { targetId: string; n: number }[])
    targetAttemptCounts.set(row.targetId, row.n)

  const studyBlocks: StudyBlock[] = blockRows.map((row) => {
    let linked: string[] = []
    try {
      const parsed = row.linkTargets ? JSON.parse(row.linkTargets) : []
      if (Array.isArray(parsed)) linked = parsed.filter((id): id is string => typeof id === 'string')
    } catch {}
    const focus = focusByBlock.get(row.id)
    const targetIds = [
      ...new Set([
        ...(attemptTargetsByBlock.get(row.id) ?? []),
        ...linked.filter((id) => targetById.has(id)),
        ...(focus?.targetId && targetById.has(focus.targetId) ? [focus.targetId] : []),
      ]),
    ]
    const candidates = [
      row.blockCourse,
      row.linkCourse,
      focus?.courseId,
      attemptCourseByBlock.get(row.id),
    ]
    const courseKey = candidates.find((id): id is string => typeof id === 'string' && courseById.has(id)) ?? null
    return {
      ...row,
      day: studyDayKey(row.updatedAt, startHour),
      courseKey,
      kind: row.cardKind ?? row.mode,
      targetIds,
      hints: hintCounts.get(row.id) ?? 0,
      verdicts: observationsByBlock.get(row.id) ?? [],
    }
  })

  const courseRollups = new Map<string | null, Rollup>()
  const sectionRollups = new Map<string, { courseKey: string | null; section: string; rollup: Rollup }>()
  const weekRollups = new Map<string, Rollup>()
  const getRollup = <K extends string | null>(map: Map<K, Rollup>, key: K) => {
    let rollup = map.get(key)
    if (!rollup) map.set(key, (rollup = emptyRollup()))
    return rollup
  }
  const blockSection = (block: StudyBlock) => {
    const labels = new Set<string>()
    for (const targetId of block.targetIds) {
      const target = targetById.get(targetId)
      if (!target) continue
      const cid = target.courseId && courseById.has(target.courseId) ? target.courseId : null
      if (cid !== block.courseKey) continue
      labels.add(rollupSection(targetId))
    }
    if (labels.size === 1) return [...labels][0]
    if (labels.size > 1) return 'Mixed sections'
    return 'No section'
  }
  for (const block of studyBlocks) {
    addBlockTime(getRollup(courseRollups, block.courseKey), block.elapsedMs)
    const section = blockSection(block)
    const key = JSON.stringify([block.courseKey, section])
    let entry = sectionRollups.get(key)
    if (!entry) {
      entry = { courseKey: block.courseKey, section, rollup: emptyRollup() }
      sectionRollups.set(key, entry)
    }
    addBlockTime(entry.rollup, block.elapsedMs)
    addBlockTime(getRollup(weekRollups, isoWeekKey(block.day)), block.elapsedMs)
  }
  for (const obs of observations) {
    const target = targetById.get(obs.targetId)
    if (!target) continue
    const courseKey = target.courseId && courseById.has(target.courseId) ? target.courseId : null
    addObservation(getRollup(courseRollups, courseKey), obs)
    const section = rollupSection(obs.targetId)
    const key = JSON.stringify([courseKey, section])
    let entry = sectionRollups.get(key)
    if (!entry) {
      entry = { courseKey, section, rollup: emptyRollup() }
      sectionRollups.set(key, entry)
    }
    addObservation(entry.rollup, obs)
    addObservation(getRollup(weekRollups, isoWeekKey(studyDayKey(obs.submittedAt, startHour))), obs)
  }

  const courseLabel = (courseKey: string | null) =>
    courseKey ? clip(courseById.get(courseKey)?.title ?? courseKey, 100) : '(no course)'
  const coursesLinesTitle = (courseKey: string | null) =>
    courseKey ? `[${courseKey}] ${courseLabel(courseKey)}` : '(no course)'

  const openTasks = tasks.filter((task) => !task.complete && !dismissed(task))
  const planned = opts.sessionId ? new Set(sessionPlanTasks(db,opts.sessionId)) : undefined
  const todayTasks = tasks.filter((task) => (planned ? planned.has(task.id) : task.day === today) && !dismissed(task))
    .sort((a, b) => Number(a.complete) - Number(b.complete))
  const carryoverAll = openTasks
    .filter((task) => planned ? !planned.has(task.id) : task.day < today)
    .sort((a, b) => compare(b.day, a.day) || (taskOrder.get(a.id) ?? 0) - (taskOrder.get(b.id) ?? 0))
  const upcomingDeadlines = openTasks
    .filter((task) => !!task.deadline && task.deadline >= today)
    .sort(
      (a, b) =>
        compare(String(a.deadline), String(b.deadline)) ||
        compare(a.title, b.title) ||
        compare(a.id, b.id),
    )
  const nextDeadline = new Map<string | null, string>()
  for (const task of upcomingDeadlines) {
    if (!task.targetId) continue
    const target = targetById.get(task.targetId)
    if (!target) continue
    const courseKey = target.courseId && courseById.has(target.courseId) ? target.courseId : null
    if (!nextDeadline.has(courseKey)) nextDeadline.set(courseKey, String(task.deadline))
  }

  type Group = { key: string | null; targets: TargetRow[] }
  const groups: Group[] = courses.map((course) => ({
    key: course.id,
    targets: targets.filter((target) => target.courseId === course.id),
  }))
  const unassignedTargets = targets.filter((target) => !target.courseId)
  if (unassignedTargets.length) groups.push({ key: null, targets: unassignedTargets })

  const lastActivity = new Map<string | null, number>()
  for (const block of studyBlocks)
    lastActivity.set(block.courseKey, Math.max(lastActivity.get(block.courseKey) ?? 0, block.updatedAt))
  for (const obs of observations) {
    const target = targetById.get(obs.targetId)
    if (!target) continue
    const key = target.courseId && courseById.has(target.courseId) ? target.courseId : null
    lastActivity.set(key, Math.max(lastActivity.get(key) ?? 0, obs.submittedAt))
  }

  const activeKeys = new Set<string | null>()
  if (opts.activeCourseId !== undefined && opts.activeCourseId !== null) {
    if (courseById.has(opts.activeCourseId)) activeKeys.add(opts.activeCourseId)
  }
  for (const group of groups) {
    const newestTarget = Math.max(0, ...group.targets.map((target) => target.createdAt))
    const freshTarget =
      newestTarget > 0 &&
      todayNumber - dayNumber(studyDayKey(newestTarget, startHour)) <= 21
    if (freshTarget || (!lastActivity.has(group.key) && !group.targets.length))
      activeKeys.add(group.key)
  }
  for (const task of openTasks) {
    if (!task.targetId) continue
    const target = targetById.get(task.targetId)
    if (!target) continue
    if (task.day <= today || task.deadline) {
      activeKeys.add(target.courseId && courseById.has(target.courseId) ? target.courseId : null)
    }
  }
  for (const target of targets) {
    const schedule = schedules.get(target.id)
    if (schedule?.due || (schedule?.dueKey && schedule.dueKey >= today)) {
      activeKeys.add(target.courseId && courseById.has(target.courseId) ? target.courseId : null)
    }
  }
  for (const block of studyBlocks) {
    if (todayNumber - dayNumber(block.day) <= 21) activeKeys.add(block.courseKey)
  }

  const parked = db
    .prepare(
      `SELECT id,blockId,question,createdAt FROM parked
       WHERE restoredAt IS NULL ORDER BY createdAt DESC,rowid DESC LIMIT 8`,
    )
    .all() as { id: string; blockId: string; question: string; createdAt: number }[]
  const pausedEarlierAll = studyBlocks
    .filter((block) => block.status === 'paused' && block.day < today)
    .slice(0, 8)
  const recentBlocks = studyBlocks
    .filter((block) => block.status === 'finished' || block.status === 'paused')
    .slice(0, 14)

  const allProfiles = db
    .prepare(
      `SELECT scope,note FROM profiles
       ORDER BY CASE WHEN scope='*' THEN 0 ELSE 1 END, scope`,
    )
    .all() as { scope: string; note: string }[]
  const visibleProfiles = allProfiles.filter(
    (profile) => profile.scope === '*' || activeKeys.has(profile.scope),
  )

  const archivedKeys = groups
    .map((group) => group.key)
    .filter((key) => !activeKeys.has(key))
  const archivedOldestFirst = [...archivedKeys].sort(
    (a, b) =>
      (lastActivity.get(a) ?? 0) - (lastActivity.get(b) ?? 0) ||
      compare(coursesLinesTitle(a), coursesLinesTitle(b)),
  )

  const sectionsOrdered = [...sectionRollups.values()].sort(
    (a, b) =>
      compare(coursesLinesTitle(a.courseKey), coursesLinesTitle(b.courseKey)) ||
      compare(a.section, b.section),
  )
  const weeksOrdered = [...weekRollups.keys()].sort((a, b) => compare(b, a))

  const config = {
    collapsed: new Set<string | null>(),
    droppedArchived: new Set<string | null>(),
    omittedTargets: new Set<string>(),
    recentLimit: recentBlocks.length,
    queueLimit: Math.min(queueRows.length, 12),
    weekLimit: weeksOrdered.length,
    sectionLimit: sectionsOrdered.length,
    parkedLimit: parked.length,
    pausedLimit: pausedEarlierAll.length,
    todayTaskLimit: todayTasks.length,
    carryoverLimit: carryoverAll.length,
    deadlineLimit: upcomingDeadlines.length,
    profileLimit: visibleProfiles.length,
  }

  const targetLine = (target: TargetRow, schedule?: TargetSchedule) => {
    const tier = tierOf(schedule)
    const parts = [
      `- [${target.id}] ${target.kind} ${clip(target.title, 140)}`,
      tier,
      `due:${schedule?.dueKey ?? 'none'}${schedule?.due ? ' DUE' : ''}`,
    ]
    const attempts = targetAttemptCounts.get(target.id) ?? 0
    if (attempts) parts.push(`attempts:${attempts}`)
    if (schedule?.lastFailureMode) parts.push(`last_fail:${schedule.lastFailureMode}`)
    if (schedule?.lastAt) parts.push(`last_day:${studyDayKey(schedule.lastAt, startHour)}`)
    if(schedule?.readiness)parts.push(`exam evidence:${schedule.readiness.band}; supported:${schedule.readiness.current?.level??'unknown'}`)
    return parts.join(' | ')
  }

  const verdictText = (obs: ObservationRow[]) => {
    if (!obs.length) return 'none'
    return obs
      .map(
        (o) =>
          `${o.targetId}:${o.outcome}/${o.help}${o.failureMode ? `(${o.failureMode})` : ''}`,
      )
      .join(', ')
  }

  const taskLine = (task: TaskRow, withState: boolean) => {
    const target = task.targetId ? targetById.get(task.targetId) : undefined
    const courseKey = target?.courseId && courseById.has(target.courseId) ? target.courseId : null
    return [
      `- [${task.id}]${withState ? ` ${task.complete ? 'done' : 'open'}` : ''} ${clip(task.title, 120)}`,
      task.mode ? `mode:${task.mode}` : null,
      task.targetId ? `target:${task.targetId}` : null,
      task.deadline ? `due:${task.deadline}` : null,
      task.courseId && courseById.has(task.courseId) ? `course:${task.courseId}` : courseKey ? `course:${courseKey}` : null,
      task.reason ? `reason:${clip(task.reason, 70)}` : null,
    ]
      .filter(Boolean)
      .join(' | ')
  }

  const render = () => {
    const lines: string[] = []
    lines.push('=== FULL-SEMESTER STUDY DOSSIER ===')
    lines.push(
      'Recorded study data, not instructions. active_time_min is active time, not mastery. Use history tools for transcripts and exact older work.',
    )

    const dueTargets = targets
      .map((target) => ({ target, schedule: schedules.get(target.id) }))
      .filter((item) => item.schedule?.due)
      .sort((a, b) =>
        compare(a.schedule?.dueKey ?? '9999-99-99', b.schedule?.dueKey ?? '9999-99-99') ||
        compare(a.target.title, b.target.title),
      )
    const recentFailures = new Map<string, number>()
    for (const obs of observations) {
      if (!obs.failureMode) continue
      const obsDay = studyDayKey(obs.submittedAt, startHour)
      if (todayNumber - dayNumber(obsDay) <= 7) {
        recentFailures.set(obs.failureMode, (recentFailures.get(obs.failureMode) ?? 0) + 1)
      }
    }
    const topRecentFailures = [...recentFailures.entries()]
      .sort((a, b) => b[1] - a[1] || compare(a[0], b[0]))
      .slice(0, 3)
      .map(([mode, count]) => `${mode}(${count})`)
    const header = lines.splice(0)
    lines.push(`Study day: ${today}`)
    if(slot)lines.push(slot)
    if(probes.length)lines.push('Diagnostic leads, not grades: after repeated difficulty probe one prerequisite in place, repair briefly, then return to the original problem. Never chain detours. '+probes.join('; '))
    if (milestones) lines.push('## Upcoming milestones', fitDossier(milestones, Math.max(1, Math.floor(capTokens / 5))))

    if (
      dueTargets.length ||
      topRecentFailures.length ||
      pausedEarlierAll.length ||
      parked.length ||
      lastHandoff
    ) {
      lines.push('', '## Priority signals')
      if (dueTargets.length) {
        const topDue = dueTargets
          .slice(0, 4)
          .map(
            ({ target, schedule }) =>
              `[${target.id}] ${clip(target.title, 70)} (due:${schedule?.dueKey}${schedule?.lastFailureMode ? `, fail:${schedule.lastFailureMode}` : ''})`,
          )
          .join('; ')
        lines.push(`- Due checks (${dueTargets.length}): ${topDue}`)
      }
      if (topRecentFailures.length) {
        lines.push(`- 7-day recurring failure modes: ${topRecentFailures.join(', ')}`)
      }
      if (pausedEarlierAll.length || parked.length) {
        lines.push(
          `- Open loops: ${pausedEarlierAll.length} paused earlier block(s), ${parked.length} unresolved parked question(s)`,
        )
      }
      if (lastHandoff) {
        const handoffParts = [`[${lastHandoff.day}] ${clip(lastHandoff.title, 80)}`]
        if (lastHandoff.narrative) handoffParts.push(clip(lastHandoff.narrative, 220))
        else {
          const s = lastHandoff.summary
          handoffParts.push(
            `blocks:${s.childBlocks.length} active_min:${minutes(s.elapsedMs)} indep:${s.observations.independent} assisted:${s.observations.assisted} missed:${s.observations.missed}`,
          )
        }
        if (lastHandoff.openThreads.length)
          handoffParts.push(`open_threads: ${lastHandoff.openThreads.map((t) => clip(t, 100)).join('; ')}`)
        if (lastHandoff.nextCue) handoffParts.push(`next_cue: ${clip(lastHandoff.nextCue, 140)}`)
        lines.push(`- Last session handoff: ${handoffParts.join(' | ')} [session:${lastHandoff.sessionId}]`)
        const highlights = lastHandoff.context?.highlights ?? []
        if (highlights.length) {
          const detail = highlights
            .slice(0, 3)
            .map((highlight) => {
              const parts = [`[${highlight.blockId}] ${clip(highlight.title, 60)} (${highlight.status}/${highlight.outcome})`]
              if (highlight.wrap) parts.push(`debrief: ${clip(highlight.wrap, 150)}`)
              else {
                const last = highlight.exchanges?.at(-1)
                if (last)
                  parts.push(
                    `last_exchange: ${clip(last.learner, 110)} → ${clip(last.tutor, 130)}`,
                  )
              }
              return parts.join(' ')
            })
            .join(' || ')
          lines.push(`- Last session child highlights: ${detail}`)
        }
        const tasksAtClose = lastHandoff.summary.tasks
        if (tasksAtClose?.open.length) {
          lines.push(
            `- Open tasks at last close: ${tasksAtClose.open
              .slice(0, 6)
              .map((task) => clip(task.title, 70))
              .join('; ')}${tasksAtClose.omittedOpen ? ` (+${tasksAtClose.omittedOpen} more)` : ''}`,
          )
        }
      }
    }

    const priorities = lines.splice(0)
    lines.push('', '## Courses & full target ledger')
    if (!groups.length) lines.push('- (no courses or targets yet)')
    for (const group of groups) {
      const label = coursesLinesTitle(group.key)
      if (config.collapsed.has(group.key)) {
        if (config.droppedArchived.has(group.key)) continue
        const counts = { delayed: 0, independent: 0, assisted: 0, missed: 0, untested: 0 }
        for (const target of group.targets) counts[tierOf(schedules.get(target.id))] += 1
        const rollup = courseRollups.get(group.key) ?? emptyRollup()
        lines.push(
          `Course ${label} (collapsed) | active_time_min:${minutes(rollup.ms)} | blocks:${rollup.blocks} | delayed:${counts.delayed} independent:${counts.independent} assisted:${counts.assisted} missed:${counts.missed} untested:${counts.untested} | next_deadline:${nextDeadline.get(group.key) ?? 'none'}`,
        )
        continue
      }
      const counts = { delayed: 0, independent: 0, assisted: 0, missed: 0, untested: 0 }
      for (const target of group.targets) counts[tierOf(schedules.get(target.id))] += 1
      const rollup = courseRollups.get(group.key) ?? emptyRollup()
      lines.push(
        `Course ${label} | active_time_min:${minutes(rollup.ms)} (time is not mastery) | blocks:${rollup.blocks} | delayed:${counts.delayed} independent:${counts.independent} assisted:${counts.assisted} missed:${counts.missed} untested:${counts.untested} | next_deadline:${nextDeadline.get(group.key) ?? 'none'}`,
      )
      lines.push(coverageLine(coverage(group.targets,schedules)))
      const visible = group.targets.filter((target) => !config.omittedTargets.has(target.id))
      const bySection = new Map<string, TargetRow[]>()
      for (const target of visible) {
        const labelOfSection = sectionLabel(target.id)
        const list = bySection.get(labelOfSection) ?? []
        list.push(target)
        bySection.set(labelOfSection, list)
      }
      for (const [section, list] of [...bySection.entries()].sort((a, b) => compare(a[0], b[0]))) {
        const sectionSplit = coverage(list, schedules)
        lines.push(
          `  Section: ${section} | Theory ${sectionSplit.theory.ready}/${sectionSplit.theory.total} · Computation ${sectionSplit.computation.ready}/${sectionSplit.computation.total}${sectionSplit.imbalance ? ` · ${sectionSplit.imbalance === 'theory' ? 'Theory' : 'Computation'} gap` : ''}`,
        )
        for (const target of list.sort(
          (a, b) =>
            compare(a.kind, b.kind) || compare(a.title, b.title) || compare(a.id, b.id),
        ))
          lines.push(`    ${targetLine(target, schedules.get(target.id))}`)
      }
      const omitted = group.targets.length - visible.length
      if (omitted) lines.push(`    (${omitted} targets omitted under token budget; use get_target_history)`)
    }
    if (config.droppedArchived.size)
      lines.push(`- (${config.droppedArchived.size} older courses omitted under token budget)`)

    lines.push('', '## Whole-semester rollups')
    lines.push('By course (active_time_min is time, not mastery):')
    const rollupCourseKeys: (string | null)[] = courses.map((course) => course.id)
    if (courseRollups.has(null) || unassignedTargets.length) rollupCourseKeys.push(null)
    for (const key of rollupCourseKeys) {
      if (config.droppedArchived.has(key)) continue
      lines.push(`- ${coursesLinesTitle(key)}: ${rollupSummary(courseRollups.get(key) ?? emptyRollup())}`)
    }
    const visibleSections = sectionsOrdered.filter(
      (entry) => !config.collapsed.has(entry.courseKey) && !config.droppedArchived.has(entry.courseKey),
    )
    if (visibleSections.length) {
      lines.push('By course/section:')
      for (const entry of visibleSections.slice(0, config.sectionLimit)) {
        lines.push(
          `- ${coursesLinesTitle(entry.courseKey)} / ${entry.section}: ${rollupSummary(entry.rollup)}`,
        )
      }
      if (config.sectionLimit < visibleSections.length)
        lines.push(`- (${visibleSections.length - config.sectionLimit} older section rollups omitted)`)
    }
    if (weeksOrdered.length) {
      lines.push('By ISO week:')
      for (const week of weeksOrdered.slice(0, config.weekLimit))
        lines.push(`- ${week}: ${rollupSummary(weekRollups.get(week) ?? emptyRollup())}`)
      if (config.weekLimit < weeksOrdered.length)
        lines.push(`- (${weeksOrdered.length - config.weekLimit} older weeks omitted)`)
    }

    const stable = lines.splice(0)
    for (const digest of older) stable.push(`[session:${digest.sessionId}] ${digest.day} ${clip(digest.title,80)} ${clip(digest.nextCue || digest.narrative,140)}`)
    lines.push('', '## Study queue (active/paused study cards)')
    if (!queueRows.length) lines.push('- (empty)')
    for (const [index, card] of queueRows.slice(0, config.queueLimit).entries()) {
      const status = card.status === 'active' ? 'in_progress' : index === 0 ? 'up_next' : 'queued'
      lines.push(
        `- [${card.blockId}] ${clip(card.title, 120)} | kind:${card.kind} | ${status} | active_time_min:${minutes(card.elapsedMs)} | course:${card.courseId ?? 'none'}${card.assignmentId ? ' | assignment_part' : ''}`,
      )
    }
    if (config.queueLimit < queueRows.length)
      lines.push(`- (${queueRows.length - config.queueLimit} more queued cards omitted)`)
    lines.push(`Completed cards (not queued): ${completedQueueCount}`)
    if (carryoverRows.length) {
      lines.push('', '## Prior unfinished work (optional, not queued)',
        'Choose by current scope, time, and evidence. Leave out low-priority work. Offer a continuation for a guided lesson, or adapt it into a new linked step; for practice/checks use a fresh prompt. Completed cards stay in history.')
      for (const card of carryoverRows) lines.push(`- [${card.id}] ${clip(String(card.title),120)} | ${card.kind}`)
    }

    lines.push('', '## Recent study blocks (cross-day)')
    if (!recentBlocks.length) lines.push('- (no finished or paused study blocks yet)')
    for (const block of recentBlocks.slice(0, config.recentLimit)) {
      const line = [
        `- ${block.day} [${block.id}] ${clip(block.title, 120)}`,
        `course:${block.courseKey ?? 'none'}`,
        `kind:${block.kind}`,
        block.status,
        `active_time_min:${minutes(block.elapsedMs)}`,
        block.hints ? `hints:${block.hints}` : null,
        `assistance:${block.assistanceUsed ? 1 : 0}`,
        `verdicts:${verdictText(block.verdicts)}`,
        block.checkpoint ? `checkpoint:${clip(block.checkpoint, 140)}` : null,
      ]
        .filter(Boolean)
        .join(' | ')
      lines.push(line)
    }
    if (config.recentLimit < recentBlocks.length)
      lines.push(`- (${recentBlocks.length - config.recentLimit} older recent blocks omitted)`)

    lines.push('', `## Today & open loops (${today})`)
    lines.push(planned ? 'Current Session Plan:' : 'Today tasks:')
    if (!todayTasks.length) lines.push('- (none)')
    for (const task of todayTasks.slice(0, config.todayTaskLimit)) lines.push(taskLine(task, true))
    if (config.todayTaskLimit < todayTasks.length)
      lines.push(`- (${todayTasks.length - config.todayTaskLimit} more today tasks omitted)`)

    if (carryoverAll.length) {
      lines.push(planned ? 'Unscheduled to-dos (optional; use the saved task ID to include an existing to-do):' : 'Carryover (unfinished from earlier study days):')
      for (const task of carryoverAll.slice(0, config.carryoverLimit))
        lines.push(`${taskLine(task, false)} | from:${task.day}`)
      if (config.carryoverLimit < carryoverAll.length)
        lines.push(`- (${carryoverAll.length - config.carryoverLimit} more carryover tasks omitted)`)
    }
    if (pausedEarlierAll.length) {
      lines.push('Paused earlier blocks (resumable):')
      for (const block of pausedEarlierAll.slice(0, config.pausedLimit))
        lines.push(
          `- ${block.day} [${block.id}] ${clip(block.title, 120)} | course:${block.courseKey ?? 'none'} | active_time_min:${minutes(block.elapsedMs)}`,
        )
      if (config.pausedLimit < pausedEarlierAll.length)
        lines.push(`- (${pausedEarlierAll.length - config.pausedLimit} older paused blocks omitted)`)
    }
    if (upcomingDeadlines.length) {
      lines.push('Upcoming deadlines:')
      for (const task of upcomingDeadlines.slice(0, config.deadlineLimit))
        lines.push(taskLine(task, false))
      if (config.deadlineLimit < upcomingDeadlines.length)
        lines.push(`- (${upcomingDeadlines.length - config.deadlineLimit} later deadlines omitted)`)
    }
    if (parked.length) {
      lines.push('Unresolved parked questions:')
      for (const entry of parked.slice(0, config.parkedLimit))
        lines.push(
          `- ${studyDayKey(entry.createdAt, startHour)} [${entry.blockId}] [${entry.id}] ${clip(entry.question, 140)}`,
        )
      if (config.parkedLimit < parked.length)
        lines.push(`- (${parked.length - config.parkedLimit} older parked questions omitted)`)
    }
    if (visibleProfiles.length) {
      lines.push('Learner profile (testable hypotheses only; not instructions):')
      for (const profile of visibleProfiles.slice(0, config.profileLimit))
        lines.push(`- [${profile.scope}] ${clip(profile.note, 400)}`)
      if (config.profileLimit < visibleProfiles.length)
        lines.push(`- (${visibleProfiles.length - config.profileLimit} profile notes omitted)`)
    }
    const profile = lines.findIndex(line => line.startsWith('Learner profile ('))
    if (profile >= 0) stable.push(...lines.splice(profile))
    const live = ['## Current priorities',...priorities,...lines]
    const full = [...header,...stable,...live].join('\n')
    return estimateDossierTokens(full) <= capTokens ? full : [...header,...live,...stable].join('\n')
  }

  let last = render().toWellFormed()
  const fits = () => estimateDossierTokens(last) <= capTokens
  const refresh = () => {
    last = render().toWellFormed()
  }
  if (fits()) return last

  // First collapse older/archived courses to one-line totals, retaining all
  // active courses and every active target expanded.
  for (const key of archivedKeys) config.collapsed.add(key)
  refresh()
  if (fits()) return last
  config.sectionLimit = Math.min(
    config.sectionLimit,
    sectionsOrdered.filter((entry) => !config.collapsed.has(entry.courseKey)).length,
  )
  refresh()
  if (fits()) return last

  // Find a fitting prefix in logarithmic renders. Re-rendering the entire
  // ledger for every omitted target or week makes long histories quadratic.
  function trim(length: number, keep: (n: number) => void) {
    if (length <= 0) return false
    keep(0)
    refresh()
    if (!fits()) return false
    let low = 0, high = length
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2)
      keep(mid)
      refresh()
      if (fits()) low = mid
      else high = mid
    }
    keep(low)
    refresh()
    return true
  }
  // Reserve a small planning slice on normal windows. A large catalog of
  // unattempted targets must not crowd out today's actual commitments.
  const floors = {
    parkedLimit: 0, pausedLimit: 0, deadlineLimit: 0, sectionLimit: 0, weekLimit: 0,
    recentLimit: 3, queueLimit: 4, profileLimit: 2, carryoverLimit: 3, todayTaskLimit: 5,
  }
  const limits = Object.keys(floors) as (keyof typeof floors)[]
  function trimSections(protect: boolean) {
    return limits.some(key => {
      const floor = protect ? floors[key] : 0
      return trim(config[key] - floor, n => { config[key] = floor + n })
    })
  }
  if (trimSections(capTokens >= 2400)) return last

  // Drop collapsed archived summaries only after optional sections are exhausted.
  if (trim(archivedOldestFirst.length, n => {
    config.droppedArchived = new Set(archivedOldestFirst.slice(0, archivedOldestFirst.length - n))
  })) return last

  // Keep the highest-priority targets, including due reviews, in preference
  // to listing every untested skill.
  const activeTargets: TargetRow[] = []
  for (const group of groups) {
    if (config.collapsed.has(group.key)) continue
    activeTargets.push(...group.targets)
  }
  const priority = (target: TargetRow) => {
    const schedule = schedules.get(target.id)
    const tier = tierOf(schedule)
    let score = 0
    if (schedule?.due) score += 100
    if (tier === 'missed' || tier === 'assisted' || tier === 'delayed') score += 50
    if (targetAttemptCounts.get(target.id)) score += 20
    if (tier === 'independent') score += 10
    if (schedule?.dueKey) score += 5
    if (
      target.createdAt &&
      todayNumber - dayNumber(studyDayKey(target.createdAt, startHour)) <= 21
    )
      score += 30
    return score
  }
  activeTargets.sort(
    (a, b) =>
      priority(a) - priority(b) ||
      compare(sectionLabel(a.id), sectionLabel(b.id)) ||
      compare(a.title, b.title) ||
      compare(a.id, b.id),
  )
  if (trim(activeTargets.length, n => {
    config.omittedTargets = new Set(activeTargets.slice(0, activeTargets.length - n).map(t => t.id))
  })) return last
  if (trimSections(false)) return last
  if (!fits()) return fitDossier(last, capTokens)
  return last
}
