import type { DatabaseSync } from 'node:sqlite'
import type { TargetKind } from '../shared/evidence.ts'
import { targetKinds } from '../shared/evidence.ts'
import type {
  CoverageCounts,
  CoverageWithBuckets,
  CourseReadiness,
  ExcludedTarget,
  KindReadiness,
  MilestoneScopeReadiness,
  PrerequisiteChip,
  ReadinessLevel,
  SectionReadiness,
  SubsectionReadiness,
  TargetAttempt,
  TargetReadiness,
} from '../shared/readiness.ts'
import {
  kindMeta,
  readinessLevelLabels,
  readinessLevelLong,
} from '../shared/readiness.ts'
import { computeOutcomes, loadLessonInterventions, loadOutcomeEvents } from './outcomes.ts'
import {courseRevision,inventory,readOutline,staleSource} from './curriculum.ts'
import { coverage } from './readiness.ts'
import {
  allSchedules,
  dayNumber,
  studyDayKey,
  studyDayStartHour,
  type TargetSchedule,
} from './reviews.ts'

type TargetRow = {
  id: string
  courseId: string | null
  kind: TargetKind
  title: string
  action: string
  countsWhen: string
  sourceFileId: string | null
  sourcePage: number | null
  sourceName: string | null
  createdAt: number
  excluded: number
}

type SectionRow = {
  selector:string
  parent:string|null
  targetId: string
  section: string
  subsection: string | null
  sortOrder: number | null
}

type AttemptRow = TargetAttempt & { targetId: string }

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

function hasColumn(db: DatabaseSync, table: string, column: string) {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(
    (row) => row.name === column,
  )
}

function untested(id: string): TargetSchedule {
  return {
    targetId: id,
    status: 'untested',
    intervalIndex: null,
    dueKey: null,
    due: false,
    lastFailureMode: null,
    lastAt: null,
    advances: 0,
  }
}

function plainCounts(counts: CoverageWithBuckets): CoverageCounts {
  const { theory: _theory, computation: _computation, imbalance: _imbalance, ...plain } = counts
  return plain
}

function minOrder(values: (number | null | undefined)[]): number | null {
  const numbers = values.filter(
    (value): value is number => typeof value === 'number' && Number.isSafeInteger(value),
  )
  return numbers.length ? Math.min(...numbers) : null
}

export function readinessLevel(schedule?: TargetSchedule): ReadinessLevel {
  if (!schedule?.readiness) return 0
  const band = schedule.readiness.band
  if (band === 'unknown') return 0
  if (
    band === 'weak' ||
    schedule.status === 'missed' ||
    schedule.status === 'assisted'
  )
    return 1
  if (band === 'delayed')
    return 4
  if (band === 'once') return 3
  if (band === 'lower') return 2
  if (schedule.status === 'independent') return 2
  return 0
}

function readinessLabel(schedule?: TargetSchedule, level?: ReadinessLevel) {
  const value = level ?? readinessLevel(schedule)
  if (value === 0 && schedule?.readiness?.unknownDifficulty) return 'Unknown'
  return readinessLevelLabels[value]
}

function sectionAssignment(rows: SectionRow[]) {
  const distinct = [...new Set(rows.map((row) => row.section))]
  if (distinct.length > 1)
    return {
      section: 'Mixed sections',
      subsection: 'General',
      sortOrder: null as number | null,
      rawSections: distinct,
    }
  if (distinct.length === 1) {
    const row = rows[0]
    return {
      section: row.section,
      subsection: row.subsection?.trim() || 'General',
      sortOrder: row.sortOrder ?? null,
      rawSections: distinct,
    }
  }
  return {
    section: 'No section',
    subsection: 'General',
    sortOrder: null as number | null,
    rawSections: [] as string[],
  }
}

function sectionLabelOf(rows: SectionRow[]) {
  const distinct = [...new Set(rows.map((row) => row.section))]
  if (distinct.length > 1) return 'Mixed sections'
  if (distinct.length === 1) return rows[0].section
  return 'No section'
}

function courseMilestones(
  db: DatabaseSync,
  courseId: string,
  today: string,
  included: TargetRow[],
  sectionsByTarget: Map<string, SectionRow[]>,
  schedules: ReadonlyMap<string, TargetSchedule>,
): MilestoneScopeReadiness[] {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='course_plans'")
      .get()
  )
    return []
  const row = db.prepare('SELECT data FROM course_plans WHERE courseId=?').get(courseId) as
    | { data: string }
    | undefined
  if (!row) return []
  let plan: { events?: unknown }
  try {
    plan = JSON.parse(String(row.data))
  } catch {
    return []
  }
  if (!Array.isArray(plan.events)) return []
  const todayNumber = dayNumber(today)
  return plan.events
    .filter((event): event is Record<string, unknown> => !!event && typeof event === 'object')
    .filter((event) => {
      if (!event.title || typeof event.title !== 'string') return false
      if (!event.date || typeof event.date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(event.date))
        return false
      const parsed = Date.parse(event.date + 'T00:00:00Z')
      if (Number.isNaN(parsed) || !new Date(parsed).toISOString().startsWith(event.date)) return false
      if (event.archived === true) return false
      return dayNumber(event.date) >= todayNumber
    })
    .sort((a, b) => compare(String(a.date), String(b.date)) || compare(String(a.title), String(b.title)))
    .map((event) => {
      const date = String(event.date)
      const kind = typeof event.kind === 'string' ? event.kind : 'assessment'
      const scope =
        event.scope === 'cumulative' || event.scope === 'selected' ? event.scope : 'unknown'
      const base = {
        title: String(event.title),
        date,
        kind,
        days: dayNumber(date) - todayNumber,
      }
      if (scope === 'unknown')
        return {
          ...base,
          scope,
          counts: null,
          theory: null,
          computation: null,
          imbalance: null,
        }
      const excluded = new Set(
        Array.isArray(event.exclude)
          ? event.exclude.filter((value): value is string => typeof value === 'string')
          : [],
      )
      const targetIds = new Set(
        Array.isArray(event.targets)
          ? event.targets.filter((value): value is string => typeof value === 'string')
          : [],
      )
      const sectionNames = new Set(
        Array.isArray(event.sections)
          ? event.sections.filter((value): value is string => typeof value === 'string')
          : [],
      )
      const scoped = included.filter((target) => {
        if (excluded.has(target.id)) return false
        if (scope === 'cumulative') return true
        if (targetIds.has(target.id)) return true
        return (sectionsByTarget.get(target.id) ?? []).some((row) => sectionNames.has(row.selector) || (row.parent && sectionNames.has(row.parent)))
      })
      const countsWithBuckets = coverage(
        scoped.map((target) => ({ id: target.id, kind: target.kind })),
        schedules,
      )
      const { theory, computation, imbalance, ...counts } = countsWithBuckets
      return { ...base, scope, counts, theory, computation, imbalance }
    })
}

export function buildCourseReadiness(
  db: DatabaseSync,
  courseId: string,
  now: number,
): CourseReadiness {
  const course = db.prepare('SELECT title FROM courses WHERE id=?').get(courseId) as
    | { title: string }
    | undefined
  const startHour = studyDayStartHour(db)
  const today = studyDayKey(now, startHour)
  const schedules = allSchedules(db, now)
  const hasExcluded = hasColumn(db, 'targets', 'excluded')
  const hasSubsection = hasColumn(db, 'section_targets', 'subsection')
  const hasSortOrder = hasColumn(db, 'section_targets', 'sortOrder')
  const targets = db
    .prepare(
      `SELECT t.id,t.courseId,t.kind,t.title,t.action,t.countsWhen,t.sourceFileId,t.sourcePage,
              f.name AS sourceName,t.createdAt,
              ${hasExcluded ? 'coalesce(t.excluded,0)' : '0'} AS excluded
       FROM targets t
       LEFT JOIN files f ON f.id=t.sourceFileId AND f.role!='solutions'
       WHERE t.courseId=? AND (t.sourceFileId IS NULL OR f.id IS NOT NULL) AND t.id NOT IN (SELECT targetId FROM restricted_targets)
         AND (t.excluded=1 OR t.id IN (SELECT id FROM scoped_targets))
       ORDER BY t.kind,t.title,t.id`,
    )
    .all(courseId) as TargetRow[]

  const sectionRows = db
    .prepare(
      `SELECT targetId,section,selector,parent,
              ${hasSubsection ? 'subsection' : 'NULL'} AS subsection,
              ${hasSortOrder ? 'sortOrder' : 'NULL'} AS sortOrder
       FROM scoped_sections
       ORDER BY targetId,section`,
    )
    .all() as SectionRow[]
  const sectionsByTarget = new Map<string, SectionRow[]>()
  for (const row of sectionRows) {
    const list = sectionsByTarget.get(row.targetId) ?? []
    list.push(row)
    sectionsByTarget.set(row.targetId, list)
  }

  const included = targets.filter((target) => !target.excluded)
  const excludedRows = targets.filter((target) => target.excluded)
  const includedIds = new Set(included.map((target) => target.id))
  const nodes=db.prepare('SELECT id,title,effective,parent FROM effective_nodes WHERE courseId=? ORDER BY position').all(courseId)
  const mapped=new Set(sectionRows.filter(r=>includedIds.has(r.targetId)).map(r=>r.selector))
  const files = inventory(db,courseId)
  const pending=db.prepare("SELECT 1 FROM course_jobs WHERE courseId=? AND state='ready' AND revision=?").get(courseId,courseRevision(db,courseId))
  const leaves=readOutline(db,courseId).topics.filter(t=>!nodes.some(c=>c.parent===t.id))
  const visible=leaves.filter(t=>nodes.some(n=>n.id===t.id && n.effective==='included'))
  const missing=visible.filter(t=>!mapped.has(t.id)||t.detail!=='mapped'||staleSource(t,files))
  // Legacy titles lists sections without any skill; sections also includes stale/partial maps.
  const titles=missing.filter(t=>!mapped.has(t.id)).map(t=>t.title)
  const nextSections=missing.sort((a,b)=>Number(!!b.pace)-Number(!!a.pace)).map(t=>({id:t.id,title:t.title,source:!!t.source,stale:staleSource(t,files)}))
  const sectionOptions = nodes.filter(n=>n.effective==='included').map(n=>{
    const parent = nodes.find(p=>p.id===n.parent)
    return {id:String(n.id),label:`${parent ? parent.title+' / ' : ''}${n.title}`}
  })
  const gaps:CourseReadiness['gaps']={titles,sections:nextSections,included:visible.length,mapped:visible.length-missing.length,partial:missing.filter(t=>mapped.has(t.id)||t.detail==='partial').length,uncertain:leaves.filter(t=>nodes.some(n=>n.id===t.id && n.effective==='uncertain')).length,
    known:nodes.length>0 && !!db.prepare("SELECT 1 FROM curricula WHERE courseId=? AND json_extract(data,'$.known')=1").get(courseId),
    next:pending?'Resume review':nodes.length?'Detail a section':db.prepare("SELECT 1 FROM files WHERE courseId=? AND role!='solutions'").get(courseId)?'Build course':'Add materials'}

  // Attempts (last 5 effective graded attempts per target).
  const attemptsByTarget = new Map<string, TargetAttempt[]>()
  if (included.length) {
    const rows = db
      .prepare(
        `SELECT o.targetId AS targetId,o.id AS observationId,o.assessmentId AS assessmentId,
                o.attemptId AS attemptId,a.blockId AS blockId,substr(b.title,1,200) AS blockTitle,
                a.submittedAt AS submittedAt,o.revision AS revision,o.outcome AS outcome,
                o.help AS help,o.failureMode AS failureMode,o.reason AS reason,
                o.sourceRef AS sourceRef,s.source AS assessmentSource
         FROM observations o
         JOIN assessments s ON s.id=o.assessmentId AND s.effective=1
         JOIN attempts a ON a.id=o.attemptId
         JOIN blocks b ON b.id=a.blockId
         WHERE o.targetId IN (SELECT value FROM json_each(?))
         ORDER BY a.submittedAt DESC,o.attemptId DESC,o.revision DESC`,
      )
      .all(JSON.stringify([...includedIds])) as AttemptRow[]
    for (const row of rows) {
      const list = attemptsByTarget.get(row.targetId) ?? []
      if (list.length >= 5) continue
      list.push({
        ...row,
        date: studyDayKey(row.submittedAt, startHour),
      })
      attemptsByTarget.set(row.targetId, list)
    }
  }

  // Prerequisite chips.
  const prerequisites = new Map<string, PrerequisiteChip[]>()
  if (included.length) {
    const rows = db
      .prepare(
        `SELECT l.toId AS toId,l.fromId AS id,l.relation AS relation,l.conditions AS conditions,
                g.title AS title,g.kind AS kind
         FROM target_links l JOIN targets g ON g.id=l.fromId
         WHERE l.relation='prerequisite' AND l.toId IN (SELECT value FROM json_each(?))
         ORDER BY l.toId,g.title,g.id`,
      )
      .all(JSON.stringify([...includedIds])) as {
      toId: string
      id: string
      relation: string
      conditions: string | null
      title: string
      kind: TargetKind
    }[]
    for (const row of rows) {
      if (!includedIds.has(row.id)) continue
      const schedule = schedules.get(row.id)
      const list = prerequisites.get(row.toId) ?? []
      list.push({
        id: row.id,
        title: row.title,
        kind: row.kind,
        relation: row.relation,
        conditions: row.conditions,
        status: schedule?.status ?? 'untested',
        band: schedule?.readiness?.band ?? 'unknown',
        due: schedule?.due ?? false,
      })
      prerequisites.set(row.toId, list)
    }
  }

  // Dominant failure mode per kind from effective graded failures.
  const failureModeByKind = new Map<string, string | null>()
  if (included.length) {
    const rows = db
      .prepare(
        `SELECT g.id AS targetId,g.kind AS kind,o.failureMode AS failureMode,count(*) AS count
         FROM observations o
         JOIN assessments s ON s.id=o.assessmentId AND s.effective=1
         JOIN scoped_targets g ON g.id=o.targetId
         WHERE o.revision=0 AND o.failureMode IS NOT NULL
           AND o.outcome IN ('missed','partial')
           AND g.courseId=? AND coalesce(g.excluded,0)=0
           AND NOT EXISTS (SELECT 1 FROM files f WHERE f.id=g.sourceFileId AND f.role='solutions')
         GROUP BY g.id,o.failureMode`,
      )
      .all(courseId) as { targetId:string;kind: string; failureMode: string; count: number }[]
    const byKind = new Map<string, Map<string, number>>()
    for (const row of rows) {
      const key=JSON.stringify([sectionLabelOf(sectionsByTarget.get(row.targetId)??[]),row.kind])
      const map = byKind.get(key) ?? new Map<string, number>()
      map.set(row.failureMode, (map.get(row.failureMode) ?? 0) + Number(row.count))
      byKind.set(key, map)
    }
    for (const [kind,map] of byKind) {
      const top =
        map &&
        [...map.entries()].sort(
          (a, b) => b[1] - a[1] || compare(a[0], b[0]),
        )[0]?.[0]
      failureModeByKind.set(kind, top ?? null)
    }
  }

  const targetDetails = new Map<string, TargetReadiness>()
  for (const target of included) {
    const schedule = schedules.get(target.id) ?? untested(target.id)
    const assignment = sectionAssignment(sectionsByTarget.get(target.id) ?? [])
    const level = readinessLevel(schedule)
    targetDetails.set(target.id, {
      id: target.id,
      title: target.title,
      kind: target.kind,
      bucket: kindMeta[target.kind].bucket,
      section: assignment.section,
      subsection: assignment.subsection,
      countsWhen: target.countsWhen,
      action: target.action,
      schedule: {
        status: schedule.status,
        intervalIndex: schedule.intervalIndex,
        dueKey: schedule.dueKey,
        due: schedule.due,
        lastFailureMode: schedule.lastFailureMode,
        lastAt: schedule.lastAt,
        advances: schedule.advances,
        ...(schedule.retainedDays !== undefined ? { retainedDays: schedule.retainedDays } : {}),
        ...(schedule.readiness ? { readiness: schedule.readiness } : {}),
      },
      readiness: schedule.readiness ?? null,
      readinessLevel: level,
      readinessLabel: readinessLabel(schedule, level),
      readinessDetail: `${
        level === 0 && schedule.readiness?.unknownDifficulty
          ? 'Unknown difficulty'
          : readinessLevelLong[level]
      }${schedule.readiness?.overdue ? ' · overdue' : ''}`,
      maxIndependentDifficulty: schedule.readiness?.peak?.level ?? null,
      source:
        target.sourceFileId && target.sourceName && typeof target.sourcePage === 'number'
          ? { fileId: target.sourceFileId, name: target.sourceName, page: target.sourcePage }
          : null,
      prerequisites: prerequisites.get(target.id) ?? [],
      attempts: attemptsByTarget.get(target.id) ?? [],
    })
  }

  const sectionOrderRows = new Map<string, (number | null)[]>()
  const sectionSubsectionOrderRows = new Map<string, Map<string, (number | null)[]>>()
  for (const target of included) {
    const assignment = sectionAssignment(sectionsByTarget.get(target.id) ?? [])
    const orders = sectionOrderRows.get(assignment.section) ?? []
    orders.push(assignment.sortOrder)
    sectionOrderRows.set(assignment.section, orders)
    const bySubsection =
      sectionSubsectionOrderRows.get(assignment.section) ?? new Map<string, (number | null)[]>()
    const subOrders = bySubsection.get(assignment.subsection) ?? []
    subsectionsPush(bySubsection, assignment.subsection, subOrders, assignment.sortOrder)
    sectionSubsectionOrderRows.set(assignment.section, bySubsection)
  }

  const sections: SectionReadiness[] = []
  for (const [section, orders] of sectionOrderRows) {
    const details = [...targetDetails.values()].filter((target) => target.section === section)
    const sectionCounts = coverage(
      details.map((target) => ({ id: target.id, kind: target.kind })),
      schedules,
    )
    const theory = plainCounts(
      coverage(
        details
          .filter((target) => target.bucket === 'theory')
          .map((target) => ({ id: target.id, kind: target.kind })),
        schedules,
      ),
    )
    const computation = plainCounts(
      coverage(
        details
          .filter((target) => target.bucket === 'computation')
          .map((target) => ({ id: target.id, kind: target.kind })),
        schedules,
      ),
    )
    const byKind = {} as Record<TargetKind, KindReadiness>
    for (const kind of targetKinds) {
      const kindTargets = details.filter((target) => target.kind === kind)
      const kindCounts = coverage(
        kindTargets.map((target) => ({ id: target.id, kind: target.kind })),
        schedules,
      )
      byKind[kind] = {
        kind,
        label: kindMeta[kind].label,
        short: kindMeta[kind].short,
        bucket: kindMeta[kind].bucket,
        total: kindCounts.total,
        ready: kindCounts.ready,
        examReady: kindCounts.ready,
        standardOnly: kindCounts.lower,
        weak: kindCounts.weak,
        untested: kindCounts.unknown,
        once: kindCounts.once,
        delayed: kindCounts.delayed,
        due: kindCounts.due,
        overdue: kindCounts.overdue,
        topFailureMode: failureModeByKind.get(JSON.stringify([section,kind])) ?? null,
      }
    }
    const subsectionOrders = sectionSubsectionOrderRows.get(section) ?? new Map()
    const subsections: SubsectionReadiness[] = [...subsectionOrders.entries()]
      .map(([subsection, subOrders]) => {
        const subTargets = details
          .filter((target) => target.subsection === subsection)
          .sort(
            (a, b) =>
              targetKinds.indexOf(a.kind) - targetKinds.indexOf(b.kind) ||
              compare(a.title, b.title) ||
              compare(a.id, b.id),
          )
        return {
          subsection,
          sortOrder: minOrder(subOrders),
          counts: plainCounts(
            coverage(
              subTargets.map((target) => ({ id: target.id, kind: target.kind })),
              schedules,
            ),
          ),
          targets: subTargets,
        }
      })
      .sort(
        (a, b) =>
          (a.sortOrder ?? 999999) - (b.sortOrder ?? 999999) ||
          compare(a.subsection, b.subsection),
      )
    sections.push({
      section,
      sortOrder: minOrder(orders),
      counts: plainCounts(sectionCounts),
      theory,
      computation,
      imbalance: sectionCounts.imbalance,
      byKind,
      subsections,
    })
  }
  sections.sort(
    (a, b) =>
      (a.sortOrder ?? 999999) - (b.sortOrder ?? 999999) || compare(a.section, b.section),
  )

  const courseCounts = coverage(
    included.map((target) => ({ id: target.id, kind: target.kind })),
    schedules,
  )
  const { theory, computation, imbalance, ...counts } = courseCounts

  const excludedTargets: ExcludedTarget[] = excludedRows.map((target) => ({
    id: target.id,
    title: target.title,
    kind: target.kind,
    section: sectionLabelOf(sectionsByTarget.get(target.id) ?? []),
  }))

  const ids = [...includedIds]
  const outcomes = computeOutcomes(loadOutcomeEvents(db, ids), {
    now,
    startHour,
    interventions: loadLessonInterventions(db, ids),
  })

  return {
    ...counts,
    courseId,
    title: course?.title ?? null,
    asOf: counts.latest,
    today,
    gaps, sectionOptions,
    examReady: counts.ready,
    standardOnly: counts.lower,
    untested: counts.unknown,
    excluded: excludedRows.length,
    excludedTargets,
    disclaimer:
      'Counts use mapped skills only and do not establish complete course coverage.',
    theory,
    computation,
    imbalance,
    sections,
    outcomes,
    milestones: courseMilestones(db, courseId, today, included, sectionsByTarget, schedules),
  }
}

function subsectionsPush(
  map: Map<string, (number | null)[]>,
  key: string,
  existing: (number | null)[],
  value: number | null,
) {
  existing.push(value)
  map.set(key, existing)
}
