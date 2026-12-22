import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import type {
  Analysis,
  CourseView,
  CourseWrite,
  FileRead,
  Outline,
  Range,
  Scope,
  Topic,
} from '../shared/curriculum.ts'
import { defaultCriterion,targetKinds } from '../shared/evidence.ts'
import type { Plan } from '../shared/course-plan.ts'
import { allSchedules, studyDayKey, type TargetSchedule } from './reviews.ts'
import { savedOutline } from './outline.ts'
import { candidates } from './semester.ts'

export const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex')
export function requireValid(
  ok: unknown,
  message = 'Invalid curriculum change',
  statusCode = 400,
): asserts ok {
  if (!ok) throw Object.assign(Error(message), { statusCode })
}
const label = (x: unknown): x is string => typeof x === 'string' && !!x.trim() && x.length <= 200
const scopes = ['included', 'excluded', 'uncertain']
export function inventory(db: DatabaseSync, id: string) {
  return db
    .prepare(
      `SELECT f.id,f.name,f.hash,coalesce(m.role,f.role) role,m.professor,
    (SELECT count(*) FROM pages WHERE fileId=f.id) pages,
    (SELECT group_concat(number||':'||version||':'||status||':'||coalesce(markdown,''),',' ORDER BY number) FROM transcripts WHERE fileId=f.id) edits
    FROM files f LEFT JOIN source_meta m ON f.id=m.fileId WHERE f.courseId=? AND f.role!='solutions' ORDER BY f.id`,
    )
    .all(id)
    .map((row) => ({
      id: String(row.id),
      name: String(row.name),
      role: String(row.role),
      professor: String(row.professor),
      pages: Number(row.pages),
      stamp: hash(row),
    }))
}
export function readOutline(db: DatabaseSync, id: string): Outline {
  const row = db.prepare('SELECT data FROM curricula WHERE courseId=?').get(id)
  const doc: Outline = row ? JSON.parse(String(row.data)) : { known: false, topics: [] }
  for (const { section } of db
    .prepare(
      `SELECT section FROM section_targets s JOIN targets t ON t.id=s.targetId WHERE s.courseId=? AND t.id NOT IN (SELECT targetId FROM restricted_targets) AND NOT EXISTS(SELECT 1 FROM files WHERE id=t.sourceFileId AND role='solutions') GROUP BY section ORDER BY min(sortOrder),section`,
    )
    .all(id)) {
    if (!doc.topics.some((t) => t.id === section))
      doc.topics.push({
        id: String(section),
        title: String(section),
        scope: 'included',
        reason: 'Existing skill mapping',
      })
  }
  return doc
}
export function defaultOutline(files: CourseView['files']) {
  return files.find(f => f.role === 'lecture' || /script/i.test(f.name)) ??
    files.find(f => f.role === 'textbook') ?? files.toSorted((a,b)=>b.pages-a.pages)[0]
}
export function courseRevision(db: DatabaseSync, id: string) {
  return hash([
    readOutline(db, id),
    inventory(db, id),
    db.prepare('SELECT * FROM targets WHERE courseId=? ORDER BY id').all(id),
    db.prepare('SELECT * FROM section_targets WHERE courseId=? ORDER BY section,targetId').all(id),
    db.prepare('SELECT data FROM course_plans WHERE courseId=?').get(id),
    db.prepare('SELECT key FROM course_edits WHERE courseId=? ORDER BY rowid DESC LIMIT 1').get(id),
  ])
}
function checkDoc(doc: Outline) {
  requireValid(
    typeof doc?.known === 'boolean' && Array.isArray(doc.topics) && doc.topics.length <= 2000,
  )
  const ids = new Set<string>()
  if (doc.analyzed !== undefined)
    requireValid(
      doc.analyzed &&
        typeof doc.analyzed === 'object' &&
        !Array.isArray(doc.analyzed) &&
        Object.entries(doc.analyzed).every(([k, v]) => label(k) && label(v)),
    )
  for (const t of doc.topics) {
    requireValid(
      label(t.id) &&
        !ids.has(t.id) &&
        label(t.title) &&
        label(t.reason) &&
        scopes.includes(t.scope),
    )
    ids.add(t.id)
    if (t.parent !== undefined) requireValid(doc.topics.some((p) => p.id === t.parent && !p.parent))
    if (t.pace !== undefined) requireValid(['partial', 'through'].includes(t.pace))
    if (t.reported !== undefined)
      requireValid(typeof t.reported === 'string' && /^\d{4}-\d\d-\d\d$/.test(t.reported))
    requireValid(
      t.dependencies === undefined ||
        (Array.isArray(t.dependencies) && t.dependencies.length <= 100),
    )
    requireValid(t.covered === undefined || (Array.isArray(t.covered) && t.covered.length <= 2000))
    for (const r of [...(t.covered ?? []), ...(t.dependencies ?? []), ...(t.source ? [t.source] : [])])
      requireValid(
        label(r.file) &&
          label(r.stamp) &&
          Number.isSafeInteger(r.from) &&
          Number.isSafeInteger(r.to) &&
          r.from > 0 &&
          r.to >= r.from,
      )
    requireValid(t.detail === undefined || ['partial', 'mapped'].includes(t.detail))
    for (const flag of [t.familiar, t.locked])
      requireValid(flag === undefined || typeof flag === 'boolean')
  }
}
export function restoreEdit(db: DatabaseSync, r: Record<string, unknown>) {
  const { courseId, key, hash, note, at, previous, afterHash, turnId } = r
  requireValid(
    label(courseId) &&
      label(key) &&
      label(hash) &&
      label(afterHash) &&
      typeof note === 'string' &&
      note.length <= 500 &&
      typeof at === 'number' &&
      Number.isSafeInteger(at),
  )
  requireValid(previous === null || (typeof previous === 'string' && previous.length <= 4000000))
  if (previous) checkDoc(JSON.parse(previous))
  requireValid(
    turnId === null ||
      (label(turnId) &&
        db.prepare("SELECT 1 FROM turns WHERE id=? AND status='complete'").get(turnId)),
  )
  db.prepare('INSERT OR IGNORE INTO course_edits VALUES(?,?,?,?,?,?,?,?)').run(
    courseId,
    key,
    hash,
    note,
    at,
    previous,
    afterHash,
    turnId,
  )
}
export function restoreOutline(db: DatabaseSync, id: string, raw: string) {
  const doc: Outline = JSON.parse(raw)
  checkDoc(doc)
  for (const t of doc.topics)
    for (const r of [...(t.dependencies ?? []), ...(t.source ? [t.source] : [])]) {
      const owner = db.prepare('SELECT courseId FROM files WHERE id=?').get(r.file)
      requireValid(!owner || owner.courseId === id)
      if (owner)
        requireValid(
          db
            .prepare('SELECT count(*) n FROM pages WHERE fileId=? AND number BETWEEN ? AND ?')
            .get(r.file, r.from, r.to)?.n ===
            r.to - r.from + 1,
        )
    }
  db.prepare('INSERT OR IGNORE INTO curricula VALUES(?,?)').run(id, raw)
}
function orderSkills(db: DatabaseSync, id: string, skills: CourseView['skills'], schedules: ReadonlyMap<string,TargetSchedule>) {
  const waiting = new Set(db.prepare(`SELECT l.fromId,l.toId FROM target_links l JOIN scoped_targets p ON p.id=l.fromId
    JOIN scoped_targets t ON t.id=l.toId WHERE l.relation='prerequisite' AND t.courseId=? AND p.courseId=t.courseId`).all(id)
    .filter(e=>schedules.get(String(e.fromId))?.status !== 'independent').map(e=>String(e.toId)))
  const kinds = ['definition','theorem','procedure','problem_family','proof','connection']
  const levels = ['foundational','standard','exam']
  skills.sort((a,b)=>Number(waiting.has(a.id))-Number(waiting.has(b.id)) || levels.indexOf(a.level)-levels.indexOf(b.level) ||
    (a.sourceFileId??'').localeCompare(b.sourceFileId??'') || (a.sourcePage??Infinity)-(b.sourcePage??Infinity) ||
    kinds.indexOf(a.kind)-kinds.indexOf(b.kind) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
  return waiting
}
export function staleSource(t: Topic, files: CourseView['files']) {
  const changed = (r: Range) => !files.some(f=>f.id===r.file && f.stamp===r.stamp)
  return !!(t.source && changed(t.source)) || !!t.dependencies?.some(changed)
}

export function courseView(
  db: DatabaseSync,
  id: string,
  now = Date.now(),
  schedules?: ReadonlyMap<string, TargetSchedule>,
): CourseView {
  const course = db.prepare('SELECT title FROM courses WHERE id=?').get(id)
  requireValid(course && !['chat-uploads', 'notebook-captures'].includes(id), 'Unknown course', 404)
  const doc = readOutline(db, id),
    revision = courseRevision(db, id),
    files: CourseView['files'] = inventory(db, id).map((f) => {
      const counts = db
        .prepare(
          `SELECT count(*) total, sum(CASE WHEN t.status IN ('ready','manual') THEN 1 ELSE 0 END) transcribed
           FROM pages p LEFT JOIN transcripts t USING(fileId,number) WHERE p.fileId=?`,
        )
        .get(f.id) as { total: number; transcribed: number | null } | undefined
      const total = Number(counts?.total ?? 0),
        transcribed = Number(counts?.transcribed ?? 0)
      const saved = savedOutline(db, f.id)
      const toc = saved?.source === 'toc_vision' && saved.sections.length ? saved.sections.length : 0
      return {
        ...f,
        read: {
          total,
          transcribed,
          text:
            total > 0 && transcribed === total
              ? ('vision' as const)
              : transcribed > 0
                ? ('partial' as const)
                : ('raw' as const),
          toc,
          outline: saved?.sections.length ? saved.source : ('headings' as const),
          analyzed: f.pages > 0 && doc.analyzed?.[f.id] === f.stamp,
        },
      }
    })
  const skills = db
    .prepare(
      `SELECT id,title,kind,level,action,countsWhen,sourceFileId,sourcePage,id IN (SELECT id FROM scoped_targets) active FROM targets WHERE courseId=? AND id NOT IN (SELECT targetId FROM restricted_targets) AND NOT EXISTS(SELECT 1 FROM files WHERE id=targets.sourceFileId AND role='solutions')`,
    )
    .all(id) as CourseView['skills']
  schedules ??= allSchedules(db,now)
  const waiting = orderSkills(db,id,skills,schedules)
  const members = db
    .prepare('SELECT targetId,section FROM section_targets WHERE courseId=?')
    .all(id)
  const practice = db
    .prepare(
      `SELECT DISTINCT s.section,b.id blockId,b.title,a.id FROM attempts a JOIN json_each(a.intended) j JOIN section_targets s ON s.targetId=j.value JOIN blocks b ON b.id=a.blockId WHERE s.courseId=? ORDER BY a.submittedAt`,
    )
    .all(id)
  const states = new Map(
    db
      .prepare('SELECT id,effective FROM effective_nodes WHERE courseId=?')
      .all(id)
      .map((r) => [r.id, r.effective as Scope]),
  )
  const warnings: string[] = []
  const topics = doc.topics.map((t) => {
    const file = t.source && files.find((f) => f.id === t.source?.file)
    const blocked =
      (t.source && !file) || t.dependencies?.some((r) => !files.some((f) => f.id === r.file))
    const stale = staleSource(t, files)
    const history = practice.filter((r) => r.section === t.id)
    const targets = members
      .filter((r) => r.section === t.id && skills.some((s) => s.id === r.targetId))
      .map((r) => String(r.targetId))
    return {
      ...t,
      ...(blocked
        ? {
            title: 'Source unavailable',
            reason: 'Check source permissions',
            source: undefined,
            dependencies: undefined,
          }
        : {}),
      effective: states.get(t.id) ?? t.scope,
      stale,
      targets,
      attempts: history.length,
      history: history
        .slice(-5)
        .map((r) => ({ blockId: String(r.blockId), title: String(r.title) })),
    }
  })
  const plan: Plan = JSON.parse(
    String(
      db.prepare('SELECT data FROM course_plans WHERE courseId=?').get(id)?.data ?? '{"events":[]}',
    ),
  )
  for (const e of plan.events)
    if (
      !e.archived &&
      (e.targets.some((x) => !skills.some((s) => s.id === x && s.active)) ||
        e.sections.some((x) => !topics.some((t) => t.id === x && t.effective === 'included')))
    )
      warnings.push(`${e.title}: scope conflict — check Calendar`)
  if (
    db
      .prepare(
        `SELECT 1 FROM tasks k JOIN targets t ON k.targetId=t.id WHERE t.courseId=? AND k.dismissed=0 AND t.id NOT IN (SELECT id FROM scoped_targets) UNION SELECT 1 FROM card_links l JOIN blocks b ON b.id=l.blockId JOIN json_each(l.targetIds) j WHERE l.courseId=? AND b.status!='finished' AND j.value NOT IN (SELECT id FROM scoped_targets)`,
      )
      .get(id, id)
  )
    warnings.push(
      'Previously accepted work is outside current scope. Check Today and the study queue.',
    )
  const restricted = topics.some((t) => t.title === 'Source unavailable')
  const history = db
    .prepare(
      'SELECT key,note,at,previous IS NOT NULL reversible,afterHash FROM course_edits WHERE courseId=? ORDER BY rowid DESC LIMIT 20',
    )
    .all(id)
    .map((r) => ({
      key: String(r.key),
      note: restricted ? 'Course change · source unavailable' : String(r.note),
      at: Number(r.at),
      canUndo: !!r.reversible && revision === r.afterHash,
    }))
  const nextEvent = plan.events
    .filter((e) => !e.archived && e.date >= studyDayKey(now))
    .sort((a, b) => a.date.localeCompare(b.date))[0]
  const view: CourseView = {
    title: String(course.title),
    revision,
    known: doc.known && topics.length > 0,
    topics,
    skills,
    history,
    warnings,
    recommendations: [],
    files,
    primary: defaultOutline(files.filter((f) => f.pages && doc.analyzed?.[f.id] !== f.stamp))?.name,
    nextEvent,
  }
  view.recommendations = candidates(db, id, view, now, schedules, waiting)
  return view
}

export type SkillApplySession = {
  skillIds: Map<string, string>
  prerequisites: PendingPrerequisite[]
}
export type PendingPrerequisite = { prerequisite: string; target: string }

/** Resolve and insert prerequisite links after every proposed skill has a real target row. */
export function finalizePrerequisites(
  db: DatabaseSync,
  session: SkillApplySession,
  activeIds: Set<string>,
  now: number,
) {
  for (const { prerequisite, target } of session.prerequisites) {
    const prereqId = session.skillIds.get(prerequisite) ?? prerequisite
    requireValid(
      session.skillIds.has(prerequisite) || activeIds.has(prereqId),
      'Choose a valid prerequisite for this skill.',
    )
    db.prepare("INSERT INTO target_links VALUES(?,?,'prerequisite',?,NULL,NULL,?)").run(
      randomUUID(),
      prereqId,
      target,
      now,
    )
  }
  session.prerequisites = []
}

// Called inside the caller's SQLite transaction, including turn completion.
export function applyCourse(
  db: DatabaseSync,
  id: string,
  body: CourseWrite,
  now: number,
  turnId?: string,
  analysis?: Analysis,
  session?: SkillApplySession,
) {
  requireValid(
    label(body?.key) &&
      Array.isArray(body.changes) &&
      (body.changes.length > 0 || !!analysis?.section) &&
      body.changes.length <= 500,
  )
  const requestHash = hash([body, turnId])
  const prior = db
    .prepare('SELECT hash,note FROM course_edits WHERE key=? AND courseId=?')
    .get(body.key, id)
  if (prior) {
    requireValid(prior.hash === requestHash, 'Operation already used', 409)
    return String(prior.note)
  }
  const view = courseView(db, id, now)
  requireValid(
    body.revision === view.revision,
    'Course changed. Refresh to compare the latest revision.',
    409,
  )
  let doc = readOutline(db, id),
    previous: string | null = JSON.stringify(doc)
  const files = inventory(db, id)
  function source(r: Range) {
    requireValid(
      files.some((f) => f.id === r.file && f.stamp === r.stamp) &&
        Number.isSafeInteger(r.from) &&
        Number.isSafeInteger(r.to) &&
        r.from > 0 &&
        r.to >= r.from &&
        db
          .prepare('SELECT count(*) n FROM pages WHERE fileId=? AND number BETWEEN ? AND ?')
          .get(r.file, r.from, r.to)?.n ===
          r.to - r.from + 1,
      'Check source range',
    )
    return { file: r.file, stamp: r.stamp, from: r.from, to: r.to }
  }
  const notes: string[] = []
  const proposalIds = new Map(analysis?.topics.filter((t) => !t.existing).map((t) => [t.id, randomUUID()]))
  const proposalSkillIds = session?.skillIds ?? new Map<string, string>()
  const ownPrerequisites: PendingPrerequisite[] = []
  for (const c of body.changes)
    if (c.op === 'skill' && c.skill.id && !proposalSkillIds.has(c.skill.id))
      proposalSkillIds.set(c.skill.id, randomUUID())
  for (const c of body.changes) {
    if (c.op === 'undo') {
      const edit = db
        .prepare('SELECT previous,afterHash FROM course_edits WHERE courseId=? AND key=?')
        .get(id, c.key)
      requireValid(
        body.changes.length === 1 && edit?.previous && edit.afterHash === body.revision,
        'Later changes prevent Undo',
        409,
      )
      doc = JSON.parse(String(edit.previous))
      const restore = (doc as Outline & {undoSkill?:{target:string;section:string;created:boolean}}).undoSkill
      if(restore){
        const {target,section,created}=restore
        requireValid(label(target)&&label(section)&&typeof created==='boolean')
        requireValid(!db.prepare(`SELECT 1 FROM card_links,json_each(targetIds) j WHERE j.value=?
          UNION SELECT 1 FROM attempts,json_each(intended) j WHERE j.value=?
          UNION SELECT 1 FROM observations WHERE targetId=? UNION SELECT 1 FROM tasks WHERE targetId=?
          UNION SELECT 1 FROM target_links WHERE fromId=? OR toId=?`).get(target,target,target,target,target,target),'Skill already in use',409)
        requireValid(db.prepare('DELETE FROM section_targets WHERE courseId=? AND targetId=? AND section=?').run(id,target,section).changes,'Link changed',409)
        if(created)requireValid(db.prepare(`DELETE FROM targets WHERE id=? AND courseId=? AND NOT EXISTS(SELECT 1 FROM section_targets WHERE targetId=?)`).run(target,id,target).changes,'Skill already used elsewhere',409)
        delete (doc as Outline & {undoSkill?:unknown}).undoSkill
      }
      db.prepare("UPDATE course_edits SET note='Undone · ' || substr(note,1,490) WHERE courseId=? AND key=?").run(id,c.key)
      notes.push('Restored previous outline')
      previous = null
    } else if (c.op === 'boundaries') {
      requireValid(!c.known || doc.topics.length, 'Add or accept an outline first')
      doc.known = c.known
      notes.push(c.known ? 'Confirmed course boundaries' : 'Course boundaries unknown')
    } else if (c.op === 'add') {
      requireValid(label(c.title))
      const inferred = analysis?.topics.find((t) => t.source?.from === c.source?.from)
      doc.topics.push({
        id: (inferred && proposalIds.get(inferred.id)) || randomUUID(),
        title: c.title.trim(),
        scope: c.scope ?? 'included',
        parent: c.parent && (proposalIds.get(c.parent) ?? c.parent),
        source: c.source && source(c.source),
        dependencies: inferred?.dependencies,
        reason: c.reason ?? (turnId ? 'Learner correction in chat' : 'Added by learner'),
        locked:
          !c.source || (!!inferred && (inferred.scope !== c.scope || inferred.title !== c.title)),
      })
      notes.push(`Added ${c.title}`)
    } else {
      const t = doc.topics.find((t) => t.id === c.id)
      requireValid(t, 'Unknown section')
      if (c.op==='regroup') {
        requireValid(!t.locked&&!t.parent&&t.source&&!doc.topics.some(child=>child.parent===t.id))
        if(c.excludeFurniture){
          requireValid(t.scope==='uncertain')
          t.scope='excluded';t.reason='Front/back matter · excluded automatically'
        }else{
          const parent=doc.topics.find(p=>p.id===c.parent)
          requireValid(parent&&parent!==t&&!parent.parent&&parent.source?.file===t.source.file)
          t.parent=parent.id
        }
        notes.push(`Regrouped ${t.title}`)
      } else if (c.op === 'edit') {
        const before = t.title
        if (c.title !== undefined) t.title = c.title.trim()
        if (c.scope) t.scope = c.scope
        const update = analysis?.topics.find((p) => p.existing === t.id)
        if (c.source) {
          if(JSON.stringify(c.source)!==JSON.stringify(t.source))delete t.covered
          t.source = source(c.source)
          t.dependencies = update?.dependencies ?? []
          t.detail = 'partial'
          t.reason = update?.reason ?? 'Source selected by learner'
        }
        if (c.pace) {
          t.pace = c.pace === 'unknown' ? undefined : c.pace
          t.reported = studyDayKey(now)
        }
        if (c.familiar !== undefined) {
          requireValid(typeof c.familiar === 'boolean')
          t.familiar = c.familiar
        }
        if (c.move !== undefined) {
          requireValid(Number.isSafeInteger(c.move))
          doc.topics.splice(doc.topics.indexOf(t), 1)
          doc.topics.splice(Math.max(0, c.move), 0, t)
        }
        t.locked = update
          ? c.title !== update.title || c.scope !== update.scope
          : c.release
            ? false
            : t.locked || c.title !== undefined || c.scope !== undefined
        notes.push(
          `${before}: ${c.title ?? c.scope ?? c.pace ?? (c.familiar !== undefined ? 'familiarity updated' : c.release ? 'released override' : 'updated')}`,
        )
      } else {
        requireValid(c.op === 'link' || c.op === 'skill')
        previous = null
        let key: string
        if (c.op === 'link') {
          requireValid(view.skills.some((s) => s.id === c.target))
          key = c.target
          if (c.proposalId) proposalSkillIds.set(c.proposalId, key)
        } else {
          const s = c.skill
          requireValid(
            label(s.title) &&
              (s.action === undefined || label(s.action)) &&
              (s.countsWhen === undefined || label(s.countsWhen)) &&
              (s.level === undefined || ['foundational', 'standard', 'exam'].includes(s.level)) &&
              targetKinds.includes(s.kind) &&
              !db
                .prepare(
                  'SELECT 1 FROM targets WHERE courseId=? AND trim(title)=trim(?)',
                )
                .get(id, s.title),
            'Duplicate or invalid skill. Link an existing skill instead.',
          )
          const r = s.page !== undefined && t.source ? source(t.source) : null
          requireValid(
            s.page === undefined ||
              (r && Number.isSafeInteger(s.page) && s.page >= r.from && s.page <= r.to),
          )
          key = (s.id && proposalSkillIds.get(s.id)) || randomUUID()
          db.prepare(
            `INSERT INTO targets(id,courseId,kind,title,action,countsWhen,sourceFileId,sourcePage,createdAt,level,excluded) VALUES(?,?,?,?,?,?,?,?,?,?,0)`,
          ).run(
            key,
            id,
            s.kind,
            s.title.trim(),
             s.action?.trim() ?? s.title,
             s.countsWhen?.trim() ?? defaultCriterion(s.kind),
            r?.file ?? null,
            s.page ?? null,
            now,
            s.level ?? 'standard',
          )
          if (s.id) proposalSkillIds.set(s.id, key)
          if (s.prerequisite)
            (session?.prerequisites ?? ownPrerequisites).push({ prerequisite: s.prerequisite, target: key })
        }
        const linked = db.prepare(
          'INSERT OR IGNORE INTO section_targets(targetId,section,courseId,createdAt) VALUES(?,?,?,?)',
        ).run(key, t.id, id, now)
        if(!analysis && linked.changes && body.changes.length===1 && (c.op==='link'||!c.skill.prerequisite)){
          previous=JSON.stringify({...doc,undoSkill:{target:key,section:t.id,created:c.op==='skill'}})
        }
        notes.push(`Linked skill to ${t.title}`)
      }
    }
  }
  if (analysis && !analysis.section)
    doc.analyzed = {
      ...doc.analyzed,
      ...Object.fromEntries(analysis.ranges.map((r) => [r.file, r.stamp])),
    }
  if (analysis?.section) {
    const topic = doc.topics.find((t) => t.id === analysis.section)!
    const source = topic.source!
    const matches = (r: Range) => r.file === source.file && r.stamp === source.stamp && r.from >= source.from && r.to <= source.to
    const accepted = new Set(body.changes.map(c=>c.op==='skill'?c.skill.id:c.op==='link'?c.proposalId:undefined))
    // A skipped demand reopens its page even if an earlier scan covered it.
    const skipped = [...new Set(analysis.skills.filter(s=>!accepted.has(s.id)).map(s=>s.page!))].sort((a,b)=>a-b)
    const covered = [...(topic.covered ?? []), ...analysis.ranges].filter(matches)
      .flatMap(range => {
        const parts: Range[] = []
        let from = range.from
        for (const page of skipped) {
          if (page < from || page > range.to) continue
          if (from < page) parts.push({...range, from, to:page-1})
          from = page + 1
        }
        if (from <= range.to) parts.push({...range, from})
        return parts
      })
      .sort((a,b) => a.from-b.from)
    const spans: Range[] = []
    for (const range of covered) {
      const last = spans.at(-1)
      if (last && last.to + 1 >= range.from) last.to = Math.max(last.to, range.to)
      else spans.push({ ...range })
    }
    topic.covered = spans
    const mapped = spans.length === 1 && spans[0].from === source.from && spans[0].to === source.to
    topic.detail = mapped && !skipped.length && (analysis.complete || topic.detail === 'mapped') ? 'mapped' : 'partial'
  }
  if (!session && ownPrerequisites.length)
    finalizePrerequisites(
      db,
      { skillIds: proposalSkillIds, prerequisites: ownPrerequisites },
      new Set(view.skills.filter((s) => s.active).map((s) => s.id)),
      now,
    )
  checkDoc(doc)
  db.prepare('INSERT OR REPLACE INTO curricula VALUES(?,?)').run(id, JSON.stringify(doc))
  const note = notes.join(' · ').slice(0, 500)
  db.prepare('UPDATE course_edits SET previous=NULL WHERE courseId=? AND previous IS NOT NULL').run(
    id,
  )
  db.prepare('INSERT INTO course_edits VALUES(?,?,?,?,?,?,NULL,?)').run(
    id,
    body.key,
    requestHash,
    note,
    now,
    previous,
    turnId ?? null,
  )
  db.prepare('UPDATE course_edits SET afterHash=? WHERE courseId=? AND key=?').run(
    courseRevision(db, id),
    id,
    body.key,
  )
  return note
}
export function registerCurriculum(
  app: FastifyInstance,
  db: DatabaseSync,
  atomic: <T>(fn: () => T) => T,
  clock = Date.now,
) {
  const path = '/api/courses/:id/curriculum'
  app.get<{ Params: { id: string } }>(path, async (req) => {
    const data = courseView(db, req.params.id, clock())
    const missing=db.prepare(`SELECT p.number FROM pages p JOIN files f ON f.id=p.fileId
      LEFT JOIN transcripts t ON p.fileId=t.fileId AND p.number=t.number
      WHERE p.fileId=? AND f.kind IN ('pdf','image') AND f.role!='solutions' AND (t.status IS NULL OR t.status NOT IN ('ready','manual')) ORDER BY p.number`)
    for(const file of data.files)file.visionPending=missing.all(file.id).map(p=>Number(p.number))
    const job = db
      .prepare(
        `SELECT * FROM course_jobs WHERE courseId=? AND (revision=? OR state='running') ORDER BY state='running' DESC,rowid DESC LIMIT 1`,
      )
      .get(req.params.id, data.revision)
    if (job && ['failed', 'interrupted'].includes(String(job.state)))
      data.warnings.push(
        `Analysis ${job.state}. ${job.result || 'No proposal was saved.'} No automatic retry. You can use headings offline.`,
      )
    return {
      ...data,
      running: job?.state === 'running',
      job: job?.state === 'running' && job.result
        ? { key: job.key, state:'running', progress: JSON.parse(String(job.result), (key,value)=>key==='checkpoint'?undefined:value) }
        : undefined,
      proposal: job?.state === 'ready' ? JSON.parse(String(job.result)) : undefined,
    }
  })
  app.post<{ Params: { id: string }; Body: CourseWrite }>(path, async (req) =>
    atomic(() => {
      applyCourse(db, req.params.id, req.body, clock())
      return courseView(db, req.params.id, clock())
    }),
  )
}
