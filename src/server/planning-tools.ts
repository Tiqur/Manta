import type { DatabaseSync } from 'node:sqlite'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { allSchedules, type TargetSchedule } from './reviews.ts'
import { listSessionDigests } from './sessions.ts'
import { coverage } from './readiness.ts'
import { diagnoseStudyCardLinks } from './card-links.ts'
import type { CoverageCounts as CoverageSplit, CoverageWithBuckets } from '../shared/readiness.ts'

type TargetRow = {
  action: string
  countsWhen: string
  level: string
  id: string
  courseId: string | null
  kind: string
  title: string
  sourceFileId: string | null
  sourcePage: number | null
  sourceName: string | null
}

type SectionRow = { targetId: string; section: string }
type FailureRow = { targetId: string; failureMode: string; count: number }

type CoverageCounts = {
  delayed: number
  independent: number
  assisted: number
  missed: number
  untested: number
  dueCount: number
}

type CountedFailure = { mode: string; count: number }

type PriorityTarget = {
  action: string
  countsWhen: string
  level: string
  examBand?:string
  targetId: string
  title: string
  kind: string
  section: string
  status: TargetSchedule['status']
  due: boolean
  dueKey: string | null
  lastFailureMode: string | null
  source: { fileId: string; name: string; page: number } | null
}

type CoverageSection = CoverageCounts & {
  section: string
  totalTargets: number
  topFailureModes: CountedFailure[]
  theory: CoverageSplit
  computation: CoverageSplit
  imbalance: CoverageWithBuckets['imbalance']
}

type CoverageCourse = CoverageCounts & {
  examCoverage: CoverageWithBuckets
  courseId: string
  title: string
  totalTargets: number
  topFailureModes: CountedFailure[]
  theory: CoverageSplit
  computation: CoverageSplit
  imbalance: CoverageWithBuckets['imbalance']
  sections: CoverageSection[]
  priorityTargets: PriorityTarget[]
}

function clip(value: string, max: number) {
  const chars = Array.from(value.toWellFormed().replace(/\s+/g, ' ').trim())
  return chars.length <= max ? chars.join('') : chars.slice(0, max - 1).join('') + '…'
}

function emptyCounts(): CoverageCounts {
  return { delayed: 0, independent: 0, assisted: 0, missed: 0, untested: 0, dueCount: 0 }
}

function category(schedule?: TargetSchedule): keyof CoverageCounts {
  if (!schedule || schedule.status === 'untested') return 'untested'
  if (schedule.status === 'independent') return schedule.retainedDays ? 'delayed' : 'independent'
  return schedule.status
}

function addCounts(counts: CoverageCounts, schedule?: TargetSchedule) {
  counts[category(schedule)] += 1
  if (schedule?.due) counts.dueCount += 1
}

function topFailures(rows: FailureRow[], targetIds?: Set<string>) {
  const map = new Map<string, number>()
  for (const row of rows) {
    if (row.failureMode && (!targetIds || targetIds.has(row.targetId)))
      map.set(row.failureMode, (map.get(row.failureMode) ?? 0) + row.count)
  }
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, 5)
    .map(([mode, count]) => ({ mode, count }))
}

function priorityScore(target: TargetRow, schedule?: TargetSchedule) {
  let score = 0
  if (schedule?.due) score += 100
  if (schedule?.status === 'missed') score += 60
  else if (schedule?.status === 'assisted') score += 40
  else if (schedule?.status === 'independent') score += 10
  else if (schedule?.status === 'untested') score += 15
  if (schedule?.lastFailureMode) score += 15
  if (target.sourceFileId) score += 2
  return score
}

function listCourseCoverage(db: DatabaseSync, now: number, args: { courseId?: unknown }) {
  const requested =
    typeof args.courseId === 'string' && args.courseId.trim() ? args.courseId.trim() : null
  const courseRows = db
    .prepare(
      "SELECT id,title FROM courses WHERE id != 'chat-uploads' ORDER BY title,id",
    )
    .all() as { id: string; title: string }[]
  if (requested && !courseRows.some((c) => c.id === requested))
    return { error: 'unknown-course' as const, courses: [] as CoverageCourse[] }

  const courses = requested ? courseRows.filter((c) => c.id === requested) : courseRows
  const courseIds = new Set(courses.map((c) => c.id))
  const targets = (
    db
      .prepare(
        `SELECT g.id,g.courseId,g.kind,g.title,g.action,g.countsWhen,g.level,g.sourceFileId,g.sourcePage,f.name AS sourceName
         FROM scoped_targets g LEFT JOIN files f ON f.id=g.sourceFileId AND f.role!='solutions'
         WHERE coalesce(g.excluded,0)=0 AND (g.sourceFileId IS NULL OR f.id IS NOT NULL)
         ORDER BY coalesce(g.courseId,''), g.kind, g.title, g.id`,
      )
      .all() as TargetRow[]
  ).filter((t) => t.courseId && courseIds.has(t.courseId))
  // Mirror dossier.ts rollupSection: a target spanning sections rolls up
  // under 'Mixed sections' so coverage totals reconcile with the dossier.
  const sectionsByTarget = new Map<string, string[]>()
  for (const row of db
    .prepare('SELECT targetId,section FROM scoped_sections ORDER BY targetId,section')
    .all() as SectionRow[]) {
    const list = sectionsByTarget.get(row.targetId) ?? []
    list.push(row.section)
    sectionsByTarget.set(row.targetId, list)
  }
  const sections = new Map<string, string>()
  for (const [targetId, list] of sectionsByTarget) {
    if (list.length > 1) sections.set(targetId, 'Mixed sections')
    else if (list.length === 1) sections.set(targetId, clip(list[0], 60))
  }
  const failureRows = db
    .prepare(
      `SELECT o.targetId AS targetId,o.failureMode AS failureMode,count(*) AS count
       FROM observations o
       JOIN assessments a ON a.id=o.assessmentId AND a.effective=1
       WHERE o.failureMode IS NOT NULL AND o.revision=0
       GROUP BY o.targetId,o.failureMode`,
    )
    .all() as FailureRow[]
  const schedules = allSchedules(db, now)

  const result: CoverageCourse[] = courses.map((course) => {
    const view = course.id !== 'notebook-captures' && db.prepare(
      'SELECT 1 FROM curricula WHERE courseId=? UNION SELECT 1 FROM course_plans WHERE courseId=?',
    ).get(course.id,course.id) ? courseView(db, course.id, now, schedules) : undefined
    const order = new Map(view?.recommendations.map((r,i) => [r.target, {i, why:r.why}]))
    const courseTargets = targets.filter((t) => t.courseId === course.id)
    const courseIdsForTargets = new Set(courseTargets.map((t) => t.id))
    const totals = emptyCounts()
    const sectionMap = new Map<
      string,
      { counts: CoverageCounts; ids: Set<string>; targets: TargetRow[] }
    >()
    const priorityTargets: (PriorityTarget & { score: number })[] = []
    for (const target of courseTargets) {
      const schedule = schedules.get(target.id)
      const section = sections.get(target.id) ?? 'No section'
      addCounts(totals, schedule)
      const bucket = sectionMap.get(section) ?? {
        counts: emptyCounts(),
        ids: new Set(),
        targets: [],
      }
      addCounts(bucket.counts, schedule)
      bucket.ids.add(target.id)
      bucket.targets.push(target)
      sectionMap.set(section, bucket)
      priorityTargets.push({
        examBand:schedule?.readiness?.band??'unknown',
        targetId: target.id,
        title: target.title,
        action: target.action,
        countsWhen: target.countsWhen,
        level: target.level,
        kind: target.kind,
        section,
        status: schedule?.status ?? 'untested',
        due: !!schedule?.due,
        dueKey: schedule?.dueKey ?? null,
        lastFailureMode: schedule?.lastFailureMode ?? null,
        source:
          target.sourceFileId && target.sourceName && typeof target.sourcePage === 'number'
            ? { fileId: target.sourceFileId, name: target.sourceName, page: target.sourcePage }
            : null,
        score: priorityScore(target, schedule),
      })
    }
    const courseSections: CoverageSection[] = [...sectionMap.entries()]
      .map(([section, bucket]) => {
        const sectionCoverage = coverage(bucket.targets, schedules)
        return {
          section,
          ...bucket.counts,
          totalTargets: bucket.ids.size,
          topFailureModes: topFailures(failureRows, bucket.ids),
          theory: sectionCoverage.theory,
          computation: sectionCoverage.computation,
          imbalance: sectionCoverage.imbalance,
        }
      })
      .sort((a, b) => {
        const aRisk = a.dueCount * 100 + a.missed * 50 + a.assisted * 30 + a.untested * 5
        const bRisk = b.dueCount * 100 + b.missed * 50 + b.assisted * 30 + b.untested * 5
        return bRisk - aRisk || a.section.localeCompare(b.section)
      })
    const examCoverage = coverage(courseTargets, schedules)
    return {
      courseId: course.id,
      title: course.title,
      ...totals,
      totalTargets: courseTargets.length,
      assessmentPace: view?.assessmentPace?.slice(0, 6),
      examCoverage,
      theory: examCoverage.theory,
      computation: examCoverage.computation,
      imbalance: examCoverage.imbalance,
      topFailureModes: topFailures(failureRows, courseIdsForTargets),
      sections: courseSections,
      priorityTargets: priorityTargets
        .sort(
          (a, b) =>
            (order.get(a.targetId)?.i ?? Infinity) - (order.get(b.targetId)?.i ?? Infinity) ||
            b.score - a.score ||
            (a.dueKey ?? '9999').localeCompare(b.dueKey ?? '9999') ||
            a.title.localeCompare(b.title) ||
            a.targetId.localeCompare(b.targetId),
        )
        .slice(0, 15)
        .map(({ score: _score, ...target }) => ({...target, why:order.get(target.targetId)?.why})),
    }
  })
  return {
    courses: result,
    totalTargets: result.reduce((sum, course) => sum + course.totalTargets, 0),
    dueCount: result.reduce((sum, course) => sum + course.dueCount, 0),
  }
}

function recentSessions(db: DatabaseSync, args: { limit?: unknown }) {
  const raw = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.floor(args.limit) : 5
  const limit = Math.min(10, Math.max(1, raw))
  const sessions = listSessionDigests(db, undefined, limit).map((digest) => ({
    sessionId: digest.sessionId,
    day: digest.day,
    state: digest.state,
    title: digest.title,
    narrative: digest.narrative,
    openThreads: digest.openThreads,
    nextCue: digest.nextCue,
    turnCount: digest.summary.turnCount,
    elapsedMs: digest.summary.elapsedMs,
    childBlocks: digest.summary.childBlocks.map(({ title, kind, status }) => ({
      title,
      kind,
      status,
    })),
    observations: digest.summary.observations,
    failureModes: digest.summary.failureModes,
  }))
  return { sessions }
}

function contentText(result: unknown) {
  if (!result || typeof result !== 'object') return ''
  const content = (result as { content?: unknown }).content
  if (!Array.isArray(content)) return ''
  const first = content.find(
    (part) => part && typeof part === 'object' && (part as { type?: unknown }).type === 'text',
  ) as { text?: unknown } | undefined
  return typeof first?.text === 'string' ? first.text : ''
}

function parsedResult(result: unknown): Record<string, unknown> | undefined {
  const text = contentText(result)
  if (!text) return undefined
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

export type PlanStepDescriber = {
  label: (toolName: string, args: Record<string, unknown>) => string
  detail: (
    toolName: string,
    args: Record<string, unknown>,
    result: unknown,
    isError: boolean,
  ) => string | undefined
}

function safeArgs(args: unknown): Record<string, unknown> {
  return args && typeof args === 'object' && !Array.isArray(args)
    ? (args as Record<string, unknown>)
    : {}
}

export function makePlanStepDescriber(db: DatabaseSync): PlanStepDescriber {
  const targetTitle = (value: unknown) => {
    if (typeof value !== 'string' || !value) return undefined
    const row = db.prepare('SELECT title FROM targets WHERE id=?').get(value) as
      | { title: string }
      | undefined
    return row?.title ? clip(row.title, 70) : undefined
  }
  const blockTitle = (value: unknown) => {
    if (typeof value !== 'string' || !value) return undefined
    const row = db.prepare('SELECT title FROM blocks WHERE id=?').get(value) as
      | { title: string }
      | undefined
    return row?.title ? clip(row.title, 70) : undefined
  }
  const fileName = (value: unknown) => {
    if (typeof value !== 'string' || !value) return undefined
    const row = db.prepare('SELECT name FROM files WHERE id=?').get(value) as
      | { name: string }
      | undefined
    return row?.name ? clip(row.name, 60) : undefined
  }
  return {
    label(toolName, rawArgs) {
      const args = safeArgs(rawArgs)
      const query = typeof args.query === 'string' ? clip(args.query, 60) : ''
      if (toolName === 'get_recent_sessions') return 'Reviewing recent session digests'
      if (toolName === 'list_course_coverage') return 'Checking course & section coverage'
      if (toolName === 'get_target_history') {
        const title = targetTitle(args.targetId)
        return title ? `Inspecting attempt history for ${title}` : 'Inspecting attempt history for target'
      }
      if (toolName === 'search_history') return `Searching past work: "${query}"`
      if (toolName === 'read_block') {
        const title = blockTitle(args.blockId)
        return title ? `Reading past study block: ${title}` : 'Reading past study block'
      }
      if (toolName === 'search_files') return `Searching course PDFs: "${query}"`
      if (toolName === 'read_pages') {
        const name = fileName(args.fileId) ?? 'course document'
        const from = Number.isFinite(Number(args.from)) ? Math.max(1, Math.floor(Number(args.from))) : 1
        const to = Number.isFinite(Number(args.to)) ? Math.max(from, Math.floor(Number(args.to))) : from
        return `Reading ${name} pp. ${from}–${to}`
      }
      if (toolName === 'offer_task') return 'Drafting Session Plan'
      if (toolName === 'offer_study_card') return 'Preparing Step 1 study card'
      if (toolName === 'propose_profile_update') return 'Checking learner profile'
      if (toolName === 'save_study_memory') return 'Recording study memory'
      if (toolName === 'offer_task_change') return 'Preparing task change'
      if (toolName === 'offer_card_archive') return 'Checking study queue archive'
      return toolName.replaceAll('_', ' ')
    },
    detail(toolName, rawArgs, rawResult, isError) {
      const args = safeArgs(rawArgs)
      if (isError) {
        const text = clip(contentText(rawResult), 100)
        if (toolName === 'offer_study_card' && (!text || /^(?:error:\s*)?(?:invalid study card.*|tool failed)$/i.test(text))) {
          const hint = diagnoseStudyCardLinks(db, args)
          if (hint) return hint.message
        }
        return text || 'Tool failed'
      }
      if (toolName === 'offer_task') {
        const tasks = Array.isArray(args.tasks) ? args.tasks.length : 0
        return `${tasks} task${tasks === 1 ? '' : 's'} proposed`
      }
      if (toolName === 'offer_study_card') {
        const kind = typeof args.kind === 'string' ? args.kind : 'study'
        return `${kind} card ready`
      }
      if (toolName === 'propose_profile_update') return 'Profile hypothesis proposed'
      const details = (rawResult as { details?: Record<string, unknown> } | undefined)?.details
      if (toolName === 'search_files') {
        const parsed = parsedResult(rawResult)
        const hits = parsed && Array.isArray(parsed.hits) ? parsed.hits.length : undefined
        const n = typeof hits === 'number' ? hits : typeof details?.hits === 'number' ? details.hits : undefined
        if (n !== undefined) return `${n} hit${n === 1 ? '' : 's'}`
      }
      if (toolName === 'read_pages') {
        const parsed = parsedResult(rawResult)
        const from =
          parsed && typeof parsed.from === 'number'
            ? parsed.from
            : Number.isFinite(Number(args.from))
              ? Math.max(1, Math.floor(Number(args.from)))
              : 1
        const to =
          parsed && typeof parsed.to === 'number'
            ? parsed.to
            : Number.isFinite(Number(args.to))
              ? Math.max(from, Math.floor(Number(args.to)))
              : from
        return `pp. ${from}–${to}`
      }
      const parsed = parsedResult(rawResult)
      if (!parsed) {
        if (details && typeof details.count === 'number') return `${details.count} result(s)`
        if (details && typeof details.hits === 'number') return `${details.hits} hit${details.hits === 1 ? '' : 's'}`
        return undefined
      }
      if (toolName === 'search_history' || toolName === 'search_files') {
        const n = Array.isArray(parsed.hits) ? parsed.hits.length : 0
        return `${n} hit${n === 1 ? '' : 's'}`
      }
      if (toolName === 'read_block') {
        const n = Array.isArray(parsed.turns) ? parsed.turns.length : 0
        return `${n} exchange${n === 1 ? '' : 's'}`
      }
      if (toolName === 'get_target_history') {
        const attempts = Array.isArray(parsed.attempts) ? parsed.attempts.length : 0
        const obs = Array.isArray(parsed.observations) ? parsed.observations : []
        const schedule = (parsed.schedule ?? {}) as { lastFailureMode?: unknown }
        const lastFail =
          typeof schedule.lastFailureMode === 'string' && schedule.lastFailureMode
            ? schedule.lastFailureMode
            : (obs as { failureMode?: unknown }[])
                .map((o) => o.failureMode)
                .find((mode): mode is string => typeof mode === 'string' && !!mode)
        return `${attempts} attempt${attempts === 1 ? '' : 's'} · last fail: ${lastFail ?? 'none'}`
      }
      if (toolName === 'list_course_coverage') {
        const n = Array.isArray(parsed.courses) ? parsed.courses.length : 0
        const targets = typeof parsed.totalTargets === 'number' ? parsed.totalTargets : 0
        const due = typeof parsed.dueCount === 'number' ? parsed.dueCount : 0
        return `${n} course${n === 1 ? '' : 's'} · ${targets} target${targets === 1 ? '' : 's'}${due ? ` · ${due} due` : ''}`
      }
      if (toolName === 'get_recent_sessions') {
        const n = Array.isArray(parsed.sessions) ? parsed.sessions.length : 0
        return `${n} session${n === 1 ? '' : 's'}`
      }
      return undefined
    },
  }
}

const result = (value: unknown, details: Record<string, unknown> = {}) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  details,
})

import {courseView} from './curriculum.ts'
export function makePlanningTools(db: DatabaseSync, clock: () => number = Date.now): AgentTool[] {
  return [
    {
      name: 'list_course_coverage',
      label: 'Course coverage',
      description:
        'Read-only course & section coverage from recorded targets and M9 schedules: assessment pace estimates, delayed/independent/assisted/missed/untested counts, theory/computation split with imbalance flag, dueCount, top failure modes, and up to 15 highest-priority target IDs per course with reasons, section and linked source PDF page.',
      parameters: {
        type: 'object',
        properties: {
          courseId: { type: 'string', description: 'Optional course ID to inspect one course.' },
          outlineOffset:{type:'integer',minimum:0,description:'With courseId: fetch 20 curriculum sections with stable IDs, scope, source ranges, lecture position and revision. Start at 0.'},
        },
        additionalProperties: false,
      },
      execute: async (_id: string, params: unknown) => {
        const args = (params ?? {}) as Record<string, unknown>
        const data = listCourseCoverage(db, clock(), args)
        if ('error' in data)
          return {
            content: [{ type: 'text' as const, text: `list_course_coverage failed: ${data.error}` }],
            details: { error: data.error },
            isError: true,
          }
        if(typeof args.courseId==='string'&&typeof args.outlineOffset==='number'&&Number.isSafeInteger(args.outlineOffset)&&args.outlineOffset>=0){
          const v=courseView(db,args.courseId,clock()),offset=args.outlineOffset
          Object.assign(data,{revision:v.revision,known:v.known,totalSections:v.topics.length,outline:v.topics.slice(offset,offset+20).map(({history,targets,...t})=>({...t,targets:targets.slice(0,12)}))})
        }
        return result(data, {
          courses: data.courses.length,
          targets: data.totalTargets,
          due: data.dueCount,
        })
      },
    } satisfies AgentTool,
    {
      name: 'get_recent_sessions',
      label: 'Recent session digests',
      description:
        'Read-only latest compiled session digests (default 5, max 10): day, title, narrative, open threads, next cue, child blocks, observations and failure modes for multi-session continuity.',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Number of recent sessions (1–10, default 5).' },
        },
        additionalProperties: false,
      },
      execute: async (_id: string, params: unknown) => {
        const args = (params ?? {}) as Record<string, unknown>
        const data = recentSessions(db, args)
        return result(data, { sessions: data.sessions.length })
      },
    } satisfies AgentTool,
  ]
}
