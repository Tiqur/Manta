import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { outcomes, skillLevels, targetKinds, type SkillLevel } from '../shared/evidence.ts'
import { allSchedules, studyDayStartHour, type TargetSchedule } from './reviews.ts'
import { makeHistory } from './history.ts'
import { validMemory } from '../shared/memory.ts'
import { buildCourseReadiness } from './course-readiness.ts'
import { statementDemand } from '../shared/statement.ts'

export const HISTORY_BACKFILL_SQL = `
INSERT INTO history_fts(body,blockId,refId,kind,targetId,createdAt)
SELECT userText || ' ' || coalesce(tutorText,''),blockId,id,'turn',NULL,createdAt FROM turns WHERE status='complete';
INSERT INTO history_fts(body,blockId,refId,kind,targetId,createdAt)
SELECT question,blockId,id,'parked',NULL,createdAt FROM parked;
INSERT INTO history_fts(body,blockId,refId,kind,targetId,createdAt)
SELECT title || ' ' || problem,id,id,'block',NULL,updatedAt FROM blocks;
INSERT INTO history_fts(body,blockId,refId,kind,targetId,createdAt)
SELECT o.reason,a.blockId,o.id,'observation',o.targetId,o.createdAt FROM observations o
JOIN attempts a ON a.id=o.attemptId JOIN assessments s ON s.id=o.assessmentId WHERE s.effective=1;`
// Imported turns/blocks/observations fire the history triggers, but a legacy archive
// may restore rows in an order that double-counts; a clean rebuild is simplest.
export function rebuildHistory(db: DatabaseSync) {
  db.exec('DELETE FROM history_fts;' + HISTORY_BACKFILL_SQL)
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_digests'")
      .get()
  )
    return
  db.prepare(
    `INSERT INTO history_fts(body,blockId,refId,kind,targetId,createdAt)
     SELECT trim(title || ' ' || coalesce(narrative,'') || ' ' || coalesce(openThreads,'') || ' ' ||
       coalesce(nextCue,'') || ' ' || summaryJson),
       sessionId,sessionId,'session',NULL,createdAt
     FROM session_digests`,
  ).run()
}

export const EVIDENCE_SQL = `CREATE TABLE IF NOT EXISTS targets (
  id TEXT PRIMARY KEY,
  courseId TEXT REFERENCES courses(id),
  kind TEXT NOT NULL CHECK(kind IN ('definition','theorem','procedure','problem_family','proof','connection')),
  title TEXT NOT NULL,
  action TEXT NOT NULL,
  countsWhen TEXT NOT NULL,
  sourceFileId TEXT REFERENCES files(id) ON DELETE SET NULL,
  sourcePage INTEGER,
  createdAt INTEGER NOT NULL,
  excluded INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS targets_course ON targets(courseId, kind);

CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY,
  blockId TEXT NOT NULL REFERENCES blocks(id),
  promptAsShown TEXT NOT NULL,
  intended TEXT NOT NULL CHECK(json_type(intended)='array'),       -- JSON array of target IDs
  submittedAt INTEGER NOT NULL,
  mode TEXT NOT NULL,
  assessmentStatus TEXT NOT NULL DEFAULT 'pending'
    CHECK(assessmentStatus IN ('pending','assessed','disputed'))
) STRICT;
CREATE INDEX IF NOT EXISTS attempts_block ON attempts(blockId, submittedAt);

CREATE TABLE IF NOT EXISTS assessments (
  id TEXT PRIMARY KEY,
  attemptId TEXT NOT NULL REFERENCES attempts(id),
  turnId TEXT REFERENCES turns(id),
  source TEXT NOT NULL CHECK(source IN ('tutor','user_override')),
  effective INTEGER NOT NULL CHECK(effective IN (0, 1)),
  supersedesId TEXT REFERENCES assessments(id),
  note TEXT,
  createdAt INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX assessment_owner ON assessments(id,attemptId);
CREATE UNIQUE INDEX IF NOT EXISTS one_effective_assessment
  ON assessments(attemptId) WHERE effective = 1;
CREATE UNIQUE INDEX IF NOT EXISTS assessment_turn_idempotent
  ON assessments(attemptId, turnId) WHERE turnId IS NOT NULL;

CREATE TABLE IF NOT EXISTS observations (
  id TEXT PRIMARY KEY,
  attemptId TEXT NOT NULL REFERENCES attempts(id),
  assessmentId TEXT NOT NULL REFERENCES assessments(id),
  targetId TEXT NOT NULL REFERENCES targets(id),
  revision INTEGER NOT NULL CHECK(revision >= 0),
  sourceRef TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('correct','partial','missed','unclear')),
  help TEXT NOT NULL CHECK(help IN ('independent','assisted','unknown')),
  failureMode TEXT CHECK(failureMode IS NULL OR failureMode IN (
    'recall','recognition','execution','proof_gap','variation','pacing'
  )),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  createdAt INTEGER NOT NULL,
  FOREIGN KEY(assessmentId,attemptId) REFERENCES assessments(id,attemptId),
  FOREIGN KEY(attemptId,revision) REFERENCES attempt_work(attemptId,revision),
  UNIQUE(assessmentId,targetId,revision)
) STRICT;
CREATE INDEX IF NOT EXISTS obs_attempt ON observations(attemptId, assessmentId);
CREATE INDEX IF NOT EXISTS obs_target ON observations(targetId, createdAt);

CREATE TABLE attempt_work(
 turnId TEXT PRIMARY KEY REFERENCES turns(id),attemptId TEXT NOT NULL REFERENCES attempts(id),
 revision INTEGER NOT NULL CHECK(revision>=0),files TEXT NOT NULL DEFAULT '[]' CHECK(json_type(files)='array'),
 UNIQUE(attemptId,revision)) STRICT;
CREATE TABLE assistance_events(id TEXT PRIMARY KEY,blockId TEXT NOT NULL REFERENCES blocks(id),
 afterOrdinal INTEGER NOT NULL,createdAt INTEGER NOT NULL) STRICT;
CREATE INDEX help_block ON assistance_events(blockId,afterOrdinal);
PRAGMA user_version=8;`

const tables = [
  'targets',
  'assistance_events',
  'attempts',
  'attempt_work',
  'assessments',
  'observations',
  'section_targets',
  'target_links',
  'settings',
  'tasks',
  'session_plan_tasks',
  'focus',
  'profiles',
  'study_cards',
  'card_links',
  'card_basis',
  'assignments',
  'assignment_parts',
  'turn_edits',
  'chat_uploads',
  'session_digests',
] as const
// Added in v9/v14: older archives legitimately lack these.
const optionalTables: readonly string[] = [
  'section_targets',
  'target_links',
  'settings',
  'tasks',
  'session_plan_tasks',
  'focus',
  'profiles',
  'study_cards',
  'card_links',
  'card_basis',
  'assignments',
  'assignment_parts',
  'turn_edits',
  'chat_uploads',
  'session_digests',
]
export function exportEvidence(db: DatabaseSync) {
  return { ...Object.fromEntries(
    tables.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]),
  ), conditionsVersion: 1 }
}
// Called inside the archive transaction, after restoring the owning turns.
export function importEvidence(db: DatabaseSync, value: unknown) {
  if (value === undefined) return // legacy v1 archive
  const data = object(value)
  const importedCards=new Set<string>()
  try {
    for (const table of tables) {
      let rows = data[table]
      if (!Array.isArray(rows) && optionalTables.includes(table)) rows = []
      if (!Array.isArray(rows)) invalid('Incomplete evidence archive')
      const columns = db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((c) => String(c.name))
      const pk = columns[0]
      const insert = db.prepare(`INSERT INTO ${table} VALUES(${columns.map(() => '?').join(',')})`)
      for (const item of rows) {
        const row = object(item),
          key = field(row[pk], 128),
          // section_targets has a composite key; the first column alone is not unique.
          existing =
            table === 'section_targets'
              ? db
                  .prepare('SELECT * FROM section_targets WHERE targetId=? AND section=?')
                  .get(key, String(row.section))
              : table === 'session_plan_tasks'
                ? db.prepare('SELECT * FROM session_plan_tasks WHERE sessionId=? AND taskId=?').get(key,field(row.taskId,128))
              : table === 'assignment_parts'
                ? db
                    .prepare('SELECT * FROM assignment_parts WHERE assignmentId=? AND ordinal=?')
                    .get(key, Number(row.ordinal))
                : db.prepare(`SELECT * FROM ${table} WHERE ${pk}=?`).get(key)
        if (table === 'attempts') {
          if (row.conditions === undefined && data.conditionsVersion === undefined) row.conditions = null
          if (row.conditions !== null) {
            const intended = JSON.parse(String(row.intended))
            const frozen = object(JSON.parse(String(row.conditions)))
            if (!Array.isArray(intended) || Object.keys(frozen).length !== intended.length ||
              intended.some(id => !Object.hasOwn(frozen,id) || !['early','statement','ordinary','unsupported'].includes(String(frozen[id]))))
              invalid('Invalid attempt conditions')
          }
        }
        if (table === 'tasks' && row.dismissed === undefined) row.dismissed = 0
        if (table === 'card_links') {
          row.sectionId ??= null
          if (row.sectionId !== null) field(row.sectionId,200)
        }
        if (table === 'tasks' && row.groupTitle === undefined) row.groupTitle = null
        if (table === 'tasks' && row.position === undefined) row.position = null
        if (table === 'tasks' && row.mode === undefined) row.mode = null
        if (table === 'study_cards') {
          row.sourceBlockId ??= null
          row.carryAction ??= null
          if (row.sourceBlockId !== null || row.carryAction !== null) {
            const source = db.prepare('SELECT parentId,kind FROM study_cards WHERE blockId=?').get(field(row.sourceBlockId,128))
            if (!source || source.parentId === row.parentId || (row.carryAction !== 'adapt' && (row.carryAction !== 'resume' || source.kind !== 'lesson' || row.kind !== 'lesson')))
              invalid('Invalid study card carryover')
          }
        }
        if (table === 'targets' && row.excluded === undefined) row.excluded = 0
        if (table === 'targets') {
          if (row.level === undefined) row.level = 'standard'
          if (!skillLevels.includes(row.level as SkillLevel)) invalid('Invalid skill level')
        }
        if (table === 'section_targets' && row.subsection === undefined) row.subsection = null
        if (table === 'section_targets' && row.sortOrder === undefined) row.sortOrder = null
        if (table === 'targets' && row.excluded !== 0 && row.excluded !== 1)
          invalid('Invalid target exclusion')
        if (
          table === 'section_targets' &&
          ((row.subsection !== null &&
            (typeof row.subsection !== 'string' || row.subsection.length > 200)) ||
            (row.sortOrder !== null &&
              (typeof row.sortOrder !== 'number' || !Number.isSafeInteger(row.sortOrder))))
        )
          invalid('Invalid section ordering')
        if (table === 'session_digests') {
          row.contextJson = sessionContext(db, String(row.sessionId ?? ''), row.contextJson)
          // A running provider job is never restored from an archive.
          if (row.state === 'ending') {
            row.state = 'failed'
            if (row.compiledAt === null || row.compiledAt === undefined)
              row.compiledAt = Number.isSafeInteger(row.createdAt) ? row.createdAt : 0
          }
        }
        if (
          table === 'tasks' &&
          row.groupTitle !== null &&
          (typeof row.groupTitle !== 'string' ||
            !row.groupTitle.trim() ||
            row.groupTitle.length > 120)
        )
          invalid('Invalid task group')
        if (
          table === 'tasks' &&
          row.mode !== null &&
          row.mode !== 'first-pass' &&
          row.mode !== 'practice' &&
          row.mode !== 'check'
        )
          invalid('Invalid task mode')
        if (table === 'settings' && key === 'studyMemory') {
          if (!validMemory(JSON.parse(String(row.value))) || db.prepare("SELECT 1 FROM turns WHERE status='pending'").get())
            invalid('Invalid study memory or turn in progress')
        }
        if (existing) {
          if (columns.some((c) => existing[c] !== row[c])) invalid('Conflicting evidence')
          continue
        }
        if(table==='study_cards')importedCards.add(key)
        if(table==='card_basis'){
          if(!importedCards.has(key)||!db.prepare('SELECT 1 FROM blocks WHERE id=? AND problem=?').get(key,String(row.statement)))invalid('Invalid difficulty snapshot')
          const bases=object(JSON.parse(String(row.bases)))
          const links=JSON.parse(String(db.prepare('SELECT targetIds FROM card_links WHERE blockId=?').get(key)?.targetIds??'[]'))
          for(const [id,item] of Object.entries(bases)){
            const basis=object(item)
            if(!links.includes(id)||!['foundational','standard','exam'].includes(String(basis.level))||typeof basis.production!=='boolean'||typeof basis.file!=='string'||!Number.isSafeInteger(basis.page)||typeof basis.key!=='string')invalid('Invalid difficulty evidence')
          }
        }
        insert.run(
          ...columns.map((c) => {
            const v = row[c]
            if (v === null || typeof v === 'string' || typeof v === 'number') return v
            return invalid('Invalid archive field')
          }),
        )
      }
    }
    if (
      db
        .prepare(
          `SELECT 1 FROM attempts a LEFT JOIN attempt_work w ON w.attemptId=a.id AND w.revision=0 WHERE w.turnId IS NULL OR w.turnId!=a.id LIMIT 1`,
        )
        .get() ||
      db
        .prepare(
          `SELECT 1 FROM attempt_work w JOIN attempts a ON a.id=w.attemptId JOIN turns t ON t.id=w.turnId WHERE t.blockId!=a.blockId OR t.intent!='message' LIMIT 1`,
        )
        .get() ||
      db
        .prepare(
          `SELECT 1 FROM assignments a
           WHERE NOT EXISTS (SELECT 1 FROM blocks b WHERE b.id=a.parentId AND b.mode='learn')
              OR EXISTS (SELECT 1 FROM study_cards c WHERE c.blockId=a.parentId)
              OR (SELECT count(*) FROM assignment_parts p WHERE p.assignmentId=a.id) NOT BETWEEN 2 AND 12
              OR EXISTS (
                SELECT 1 FROM assignment_parts p
                WHERE p.assignmentId=a.id AND NOT EXISTS (
                  SELECT 1 FROM blocks b JOIN study_cards c ON c.blockId=b.id
                  WHERE b.id=p.blockId AND b.mode='practice' AND c.parentId=a.parentId
                    AND c.afterOrdinal=a.afterOrdinal AND c.kind='problem'
                )
              )
              OR EXISTS (
                SELECT 1 FROM assignment_parts p
                WHERE p.assignmentId=a.id AND (p.ordinal < 0
                   OR p.ordinal >= (SELECT count(*) FROM assignment_parts q WHERE q.assignmentId=a.id))
              )
           LIMIT 1`,
        )
        .get()
    )
      invalid('Invalid assignment ownership')
  } catch {
    invalid('Invalid or conflicting evidence archive')
  }
}

// Close-time digest context is optional (pre-v21 archives); when present, keep
// only references that resolve to imported rows so a handoff can never point at
// a block, turn or target that does not exist.
function sessionContext(db: DatabaseSync, sessionId: string, value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length > 200_000) invalid('Invalid session context')
  let parsed: Record<string, unknown>
  try {
    parsed = object(JSON.parse(value))
  } catch {
    invalid('Invalid session context')
  }
  const childBlock = db.prepare('SELECT 1 FROM study_cards WHERE blockId=? AND parentId=?')
  const blockExists = db.prepare('SELECT 1 FROM blocks WHERE id=?')
  const turnBlock = db.prepare('SELECT blockId FROM turns WHERE id=?')
  const targetExists = db.prepare('SELECT 1 FROM targets WHERE id=?')
  const objects = (list: unknown) =>
    (Array.isArray(list) ? list : []).filter(
      (item): item is Record<string, unknown> =>
        !!item && typeof item === 'object' && !Array.isArray(item),
    )
  const safeId = (v: unknown): v is string =>
    typeof v === 'string' && /^[\w-]{1,128}$/.test(v)
  const short = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : null)
  const highlights = objects(parsed.highlights)
    .filter((item) => safeId(item.blockId) && !!childBlock.get(item.blockId, sessionId))
    .slice(0, 8)
    .map((item) => {
      const blockId = String(item.blockId)
      const targetIds = Array.isArray(item.targetIds)
        ? item.targetIds.filter((id): id is string => safeId(id) && !!targetExists.get(id)).slice(0, 5)
        : []
      const exchanges = objects(item.exchanges)
        .filter((exchange) => {
          if (!safeId(exchange.turnId)) return false
          const row = turnBlock.get(exchange.turnId) as { blockId: string } | undefined
          return !!row && row.blockId === blockId
        })
        .slice(-2)
        .map((exchange) => ({
          turnId: String(exchange.turnId),
          ordinal:
            Number.isSafeInteger(exchange.ordinal) && Number(exchange.ordinal) >= 0
              ? Number(exchange.ordinal)
              : 0,
          learner: short(exchange.learner, 300) ?? '',
          tutor: short(exchange.tutor, 300) ?? '',
          ...(typeof exchange.hash === 'string' && /^[a-f0-9]{64}$/.test(exchange.hash)
            ? { hash: exchange.hash }
            : {}),
        }))
      return {
        blockId,
        title: short(item.title, 80) ?? blockId,
        kind: short(item.kind, 20) ?? 'problem',
        status: ['active', 'paused', 'finished'].includes(String(item.status))
          ? String(item.status)
          : 'finished',
        targetIds,
        outcome: ['missed', 'assisted', 'independent', 'untested'].includes(String(item.outcome))
          ? String(item.outcome)
          : 'untested',
        failureModes: Array.isArray(item.failureModes)
          ? item.failureModes.filter((m): m is string => typeof m === 'string').slice(0, 8)
          : [],
        wrap: short(item.wrap, 300),
        exchanges,
        ...(short(item.checkpoint, 140) ? { checkpoint: short(item.checkpoint, 140) } : {}),
        ...(item.measured && typeof item.measured === 'object' && !Array.isArray(item.measured)
          ? {
              measured: {
                elapsedMs: Math.max(0, Number((item.measured as Record<string, unknown>).elapsedMs) || 0),
                measuredTime: !!(item.measured as Record<string, unknown>).measuredTime,
              },
            }
          : {}),
        ...(item.assignment && typeof item.assignment === 'object' && !Array.isArray(item.assignment)
          ? {
              assignment: {
                title: short((item.assignment as Record<string, unknown>).title, 80) ?? '',
                position: Number((item.assignment as Record<string, unknown>).position) || 0,
                total: Number((item.assignment as Record<string, unknown>).total) || 0,
                verified: Number((item.assignment as Record<string, unknown>).verified) || 0,
              },
            }
          : {}),
        ...(item.sourceUnavailable === true ? { sourceUnavailable: true } : {}),
      }
    })
  const turns = objects(parsed.turns)
    .filter((item) => {
      if (!safeId(item.turnId)) return false
      const row = turnBlock.get(item.turnId) as { blockId: string } | undefined
      return !!row && row.blockId === sessionId
    })
    .slice(0, 20)
    .map((item) => ({
      turnId: String(item.turnId),
      ordinal:
        Number.isSafeInteger(item.ordinal) && Number(item.ordinal) >= 0 ? Number(item.ordinal) : 0,
      hash: typeof item.hash === 'string' && /^[a-f0-9]{64}$/.test(item.hash) ? item.hash : '',
      learner: short(item.learner, 300) ?? '',
      tutor: short(item.tutor, 350) ?? '',
    }))
  const threadSources = (Array.isArray(parsed.threadSources) ? parsed.threadSources : [])
    .slice(0, 8)
    .map((source) => {
      if (!source || typeof source !== 'object' || Array.isArray(source)) return null
      const ref = source as Record<string, unknown>
      const out: Record<string, unknown> = {}
      if (safeId(ref.blockId) && (ref.blockId===sessionId || childBlock.get(ref.blockId,sessionId))) out.blockId = ref.blockId
      else if (ref.blockId!==undefined) return null
      if (ref.turnId!==undefined || ref.ordinal!==undefined) {
        const pool=[...turns.map(t=>({...t,blockId:sessionId})),...highlights.flatMap(h=>h.exchanges.map(t=>({...t,blockId:h.blockId})))]
        const selected=pool.find(t=>(!out.blockId || t.blockId===out.blockId) && (ref.turnId===undefined || ref.turnId===t.turnId) && (ref.ordinal===undefined || ref.ordinal===t.ordinal))
        if (!selected || !db.prepare("SELECT 1 FROM turns WHERE id=? AND ordinal=? AND blockId=? AND status='complete'").get(selected.turnId,selected.ordinal,selected.blockId)) return null
        if (ref.turnId) out.turnId=ref.turnId
      }
      if (
        Number.isSafeInteger(ref.ordinal) &&
        Number(ref.ordinal) >= 0 &&
        Number(ref.ordinal) <= 1_000_000
      )
        out.ordinal = Number(ref.ordinal)
      if (safeId(ref.targetId) && targetExists.get(ref.targetId)) out.targetId = ref.targetId
      return Object.keys(out).length ? out : null
    })
  const compileError = ['timeout', 'invalid', 'unavailable', 'error', 'interrupted'].includes(
    String(parsed.compileError),
  )
    ? String(parsed.compileError)
    : undefined
  return JSON.stringify({
    highlights,
    omittedHighlights:
      Number.isSafeInteger(parsed.omittedHighlights) && Number(parsed.omittedHighlights) >= 0
        ? Number(parsed.omittedHighlights)
        : 0,
    turns,
    threadSources,
    ...(compileError ? { compileError } : {}),
  })
}

function invalid(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 400 })
}
function field(v: unknown, max = 500) {
  if (typeof v !== 'string' || !v.trim() || v.length > max || !v.isWellFormed() || v.includes('\0'))
    invalid('Invalid field')
  return v.trim()
}
function object(v: unknown) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) invalid('Expected object')
  return v as Record<string, unknown>
}
function sectionMeta(b: Record<string, unknown>) {
  const subsection =
    b.subsection === undefined ? undefined : b.subsection === null ? null : field(b.subsection, 200)
  let sortOrder: number | null | undefined = undefined
  if (b.sortOrder !== undefined) {
    if (b.sortOrder === null) sortOrder = null
    else if (typeof b.sortOrder === 'number' && Number.isSafeInteger(b.sortOrder))
      sortOrder = b.sortOrder
    else invalid('Invalid sort order')
  }
  return { subsection, sortOrder }
}

// Inside the same transaction as the pending user turn. Only persisted turns can be sources.
export function captureWork(db: DatabaseSync, turnId: string, input?: unknown) {
  const t = db
    .prepare(
      `SELECT blockId,problem,mode,createdAt FROM turns JOIN blocks ON blocks.id=turns.blockId WHERE turns.id=?`,
    )
    .get(turnId)!
  if (input === undefined && t.mode !== 'practice') return
  // Both typed and relay submissions reach here after saving the original turn.
  // Older focused cards predate card_links and only have the task association.
  if (t.mode === 'practice') {
    const link = db.prepare(`SELECT coalesce(l.targetIds,json_array(k.targetId)) AS ids
      FROM study_cards c LEFT JOIN card_links l ON l.blockId=c.blockId
      LEFT JOIN focus f ON f.blockId=c.blockId LEFT JOIN tasks k ON k.id=f.taskId
      WHERE c.blockId=? AND (l.blockId IS NOT NULL OR k.targetId IS NOT NULL)`).get(t.blockId)
    const ids = link && JSON.parse(String(link.ids))
    if (ids?.length) {
      const prior = db.prepare(`SELECT id FROM attempts WHERE blockId=?
        AND json_array_length(intended)>0 ORDER BY rowid LIMIT 1`).get(t.blockId)
      input = prior ? { repairOf: prior.id } : { targetIds: ids }
    }
  }
  const spec = input === undefined ? { targetIds: [] } : object(input)
  if (Object.keys(spec).length !== 1) invalid('Expected targetIds or repairOf')
  let attemptId = turnId,
    revision = 0
  if ('repairOf' in spec) {
    attemptId = field(spec.repairOf, 128)
    const prior = db
      .prepare(
        `SELECT max(revision) AS last FROM attempt_work JOIN attempts ON attempts.id=attemptId WHERE attemptId=? AND blockId=?`,
      )
      .get(attemptId, t.blockId)
    if (typeof prior?.last !== 'number') invalid('Unknown attempt in this block')
    revision = prior.last + 1
    // A repair has its own turn status. Keep the effective grade (including
    // disputes) until a replacement assessment actually commits.
  } else {
    const ids = spec.targetIds
    if (!Array.isArray(ids) || ids.length > 32 || new Set(ids).size !== ids.length)
      invalid('Invalid targets')
    const exists = db.prepare('SELECT 1 FROM targets WHERE id=?')
    for (const id of ids) if (typeof id !== 'string' || !exists.get(id)) invalid('Unknown target')
    // Capture before dispatch: a dispute while grading must never promote an
    // early rehearsal to a due test. The assessment still has to pass its audit.
    const schedules = ids.length ? allSchedules(db,Number(t.createdAt)) : new Map<string,TargetSchedule>()
    const recall = db.prepare(`SELECT 1 FROM study_cards c LEFT JOIN focus f USING(blockId)
      WHERE c.blockId=? AND c.kind='check' AND coalesce(f.format,'recall')='recall'`).get(t.blockId)
    const conditions = Object.fromEntries(ids.map(id => {
      const s = schedules.get(id)
      if (s?.dueKey && !s.due && !s.readiness?.overdue) return [id,'early']
      if (!recall) return [id,'ordinary']
      const g = db.prepare('SELECT kind,title,action,countsWhen FROM scoped_targets WHERE id=?').get(id)
      const prompt = String(t.problem).trim().toLowerCase()
      const production = g && statementDemand(String(g.kind),String(g.action),String(g.countsWhen)) &&
        prompt.includes(String(g.title).trim().toLowerCase()) &&
        /^(state|give|define|recall|reconstruct|write|provide|recite)\b/.test(prompt) &&
        !/\b(choose|select|true or false|which|fill in|hint|answer|prove|apply)\b|[=⇒→]|\(a\).*\(b\)/.test(prompt)
      return [id,production?'statement':'unsupported']
    }))
    db.prepare(
      `INSERT INTO attempts(id,blockId,promptAsShown,intended,submittedAt,mode,conditions) VALUES(?,?,?,?,?,?,?)`,
    ).run(turnId, t.blockId, t.problem, JSON.stringify(ids), t.createdAt, t.mode,JSON.stringify(conditions))
  }
  db.prepare('INSERT INTO attempt_work(turnId,attemptId,revision) VALUES(?,?,?)').run(
    turnId,
    attemptId,
    revision,
  )
  snapshotFiles(db, turnId)
}
export function snapshotFiles(db: DatabaseSync, turnId: string) {
  db.prepare(
    `UPDATE attempt_work SET files=(SELECT json_group_array(fileId) FROM relay_receipts WHERE turnId=? AND fileId IS NOT NULL) WHERE turnId=?`,
  ).run(turnId, turnId)
}

export function registerEvidence(
  app: FastifyInstance,
  db: DatabaseSync,
  clock: () => number,
  atomic: <T>(fn: () => T) => T,
) {
  app.post<{ Params: { id: string } }>('/api/attempts/:id/override', async (req, res) => {
    const attemptId = field(req.params.id, 128)
    const body = object(req.body)
    const observationId = field(body.observationId, 128)
    const outcome = field(body.outcome)
    const reason = field(body.reason)
    if (Object.keys(body).length !== 3 || !outcomes.some((value) => value === outcome))
      invalid('Expected an observation, verdict and reason')
    return atomic(() => {
      if (!db.prepare('SELECT 1 FROM attempts WHERE id=?').get(attemptId))
        return res.code(404).send({ error: 'Unknown attempt' })
      const current = db
        .prepare(
          `SELECT o.assessmentId FROM observations o
        JOIN assessments a ON a.id=o.assessmentId AND a.effective=1
        WHERE o.id=? AND o.attemptId=?`,
        )
        .get(observationId, attemptId)
      if (!current)
        return res.code(409).send({ error: 'This assessment has changed. Reload before editing.' })
      if (
        db
          .prepare(
            `SELECT 1 FROM attempt_work w JOIN turns t ON t.id=w.turnId
        WHERE w.attemptId=? AND t.status='pending' LIMIT 1`,
          )
          .get(attemptId)
      )
        return res.code(409).send({ error: 'Wait for the current attempt to finish.' })
      const assessmentId = randomUUID()
      db.prepare('UPDATE assessments SET effective=0 WHERE id=?').run(current.assessmentId)
      db.prepare(
        `INSERT INTO assessments(id,attemptId,source,effective,supersedesId,createdAt)
        VALUES(?,?,'user_override',1,?,?)`,
      ).run(assessmentId, attemptId, current.assessmentId, clock())
      db.prepare(
        `INSERT INTO observations(id,attemptId,assessmentId,targetId,revision,sourceRef,outcome,help,failureMode,reason,createdAt)
        SELECT lower(hex(randomblob(16))),attemptId,?,targetId,revision,sourceRef,
          CASE WHEN id=? THEN ? ELSE outcome END,help,
          CASE WHEN id=? THEN NULL ELSE failureMode END,
          CASE WHEN id=? THEN ? ELSE reason END,createdAt
        FROM observations WHERE assessmentId=?`,
      ).run(
        assessmentId,
        observationId,
        outcome,
        observationId,
        observationId,
        reason,
        current.assessmentId,
      )
      const disputed = db
        .prepare("SELECT 1 FROM observations WHERE assessmentId=? AND outcome='unclear' LIMIT 1")
        .get(assessmentId)
      const assessmentStatus = disputed ? 'disputed' : 'assessed'
      db.prepare('UPDATE attempts SET assessmentStatus=? WHERE id=?').run(
        assessmentStatus,
        attemptId,
      )
      return { assessmentId, assessmentStatus }
    })
  })
  app.post('/api/targets', async (req) => atomic(() => {
    const b = object(req.body),
      kind = field(b.kind),
      id = randomUUID()
    if (!targetKinds.some((k) => k === kind)) invalid('Invalid target kind')
    const level=b.level===undefined?'standard':b.level
    if(!skillLevels.includes(level as SkillLevel)) invalid('Invalid skill level')
    let course = b.courseId === undefined ? null : field(b.courseId, 128)
    const file = b.sourceFileId === undefined ? null : field(b.sourceFileId, 128)
    if (file) {
      const source = db.prepare('SELECT courseId FROM files WHERE id=?').get(file)
      if (!source || (course && source.courseId !== course)) invalid('Invalid course source')
      course = String(source.courseId)
    }
    if (course && !db.prepare('SELECT 1 FROM courses WHERE id=?').get(course))
      invalid('Unknown course')
    let section = b.section === undefined ? undefined : field(b.section, 200)
    if (b.sectionId !== undefined) {
      if (!course || section !== undefined) invalid('Choose one course section')
      section = field(b.sectionId, 200)
      if (!db.prepare("SELECT 1 FROM effective_nodes WHERE courseId=? AND id=? AND effective='included'").get(course,section))
        invalid('Section is no longer included')
    } else if (course && section) {
      // Legacy callers and the new-section field supply a name. Never let it
      // become a second, implicitly included selector for a real outline row.
      const matches = db.prepare(`SELECT id,effective FROM effective_nodes WHERE courseId=?
        AND (id=? OR lower(trim(title))=lower(?))`).all(course,section,section)
      if (matches.length > 1) invalid('Select the specific section in the outline')
      if (matches.length) {
        if (matches[0].effective !== 'included') invalid('Section is not included')
        section = String(matches[0].id)
      }
    }
    const page = b.sourcePage
    if (
      page !== undefined &&
      (!file ||
        typeof page !== 'number' ||
        !Number.isSafeInteger(page) ||
        page < 1 ||
        !db.prepare('SELECT 1 FROM pages WHERE fileId=? AND number=?').get(file, page))
    )
      invalid('Invalid source page')
    db.prepare(
      'INSERT INTO targets(id,courseId,kind,title,action,countsWhen,sourceFileId,sourcePage,createdAt,level,excluded) VALUES(?,?,?,?,?,?,?,?,?,?,0)',
    ).run(
      id,
      course,
      kind,
      field(b.title, 200),
      field(b.action,200),
      field(b.countsWhen,200),
      file,
      page ?? null,
      clock(),
      level as SkillLevel,
    )
    if (section !== undefined) {
      const meta = sectionMeta(b)
      db.prepare(
        'INSERT INTO section_targets(targetId,section,courseId,createdAt,subsection,sortOrder) VALUES(?,?,?,?,?,?)',
      ).run(id, section, course, clock(), meta.subsection ?? null, meta.sortOrder ?? null)
    }
    return db.prepare('SELECT * FROM targets WHERE id=?').get(id)
  }))
  app.post<{ Params: { id: string } }>('/api/targets/:id/exclude', async (req, res) => {
    const key = field(req.params.id, 128)
    if (!db.prepare('SELECT 1 FROM targets WHERE id=?').get(key))
      return res.code(404).send({ error: 'Unknown target' })
    const b = object(req.body)
    if (Object.keys(b).length !== 1 || typeof b.excluded !== 'boolean')
      invalid('Expected excluded boolean')
    db.prepare('UPDATE targets SET excluded=? WHERE id=?').run(b.excluded ? 1 : 0, key)
    return db.prepare('SELECT * FROM targets WHERE id=?').get(key)
  })
  app.get('/api/targets', async (req) => {
    const q = object(req.query),
      course = q.courseId === undefined ? null : field(q.courseId, 128),
      kind = q.kind === undefined ? null : field(q.kind)
    return db
      .prepare(
        'SELECT * FROM targets WHERE (? IS NULL OR courseId=?) AND (? IS NULL OR kind=?) ORDER BY createdAt,rowid',
      )
      .all(course, course, kind, kind)
  })
  app.get<{ Params: { id: string } }>('/api/blocks/:id/attempts', async (req, res) => {
    const key = req.params.id
    if (!db.prepare('SELECT 1 FROM blocks WHERE id=?').get(key)) return res.code(404).send()
    const work = db.prepare(
      'SELECT w.*,t.ordinal,t.status FROM attempt_work w JOIN turns t ON t.id=w.turnId WHERE attemptId=? ORDER BY revision',
    )
    const help = db.prepare(
      `SELECT 'turn:'||id ref,ordinal position FROM turns WHERE blockId=? AND intent='hint' AND ordinal<? UNION ALL SELECT 'scratch:'||id,afterOrdinal FROM assistance_events WHERE blockId=? AND afterOrdinal<? ORDER BY position`,
    )
    const assessments = db.prepare(
      'SELECT * FROM assessments WHERE attemptId=? ORDER BY createdAt,rowid',
    )
    const observations = db.prepare('SELECT * FROM observations WHERE assessmentId=?')
    return db
      .prepare('SELECT * FROM attempts WHERE blockId=? ORDER BY submittedAt,rowid')
      .all(key)
      .map((a) => {
        const steps = work.all(a.id).map((w) => ({
          ...w,
          refs: [
            `turn:${w.turnId}`,
            ...JSON.parse(String(w.files)).map((f: string) => `file:${f}`),
          ],
          helpRefs: help.all(key, w.ordinal, key, w.ordinal).map((h) => h.ref),
        }))
        return {
          ...a,
          intended: JSON.parse(String(a.intended)),
          originalRefs: steps[0].refs,
          helpRefs: steps[0].helpRefs,
          revisions: steps.map((s) => s.refs),
          steps,
          assessments: assessments
            .all(a.id)
            .map((r) => ({ ...r, effective: !!r.effective, observations: observations.all(r.id) })),
        }
      })
  })

  // --- M9/M10: settings, schedules, coverage, sections, links ---

  app.get('/api/settings', async () => ({ studyDayStartHour: studyDayStartHour(db) }))
  app.post('/api/settings', async (req) =>
    atomic(() => {
      const b = object(req.body)
      if (Object.keys(b).length !== 1 || b.studyDayStartHour === undefined)
        invalid('Expected studyDayStartHour')
      const hour = b.studyDayStartHour
      if (typeof hour !== 'number' || !Number.isSafeInteger(hour) || hour < 0 || hour > 23)
        invalid('Study day must start at hour 0-23')
      db.prepare(
        'INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      ).run('studyDayStartHour', String(hour))
      return { studyDayStartHour: hour }
    }),
  )

  const untested = (targetId: string): TargetSchedule => ({
    targetId,
    status: 'untested',
    intervalIndex: null,
    dueKey: null,
    due: false,
    lastFailureMode: null,
    lastAt: null,
    advances: 0,
  })

  app.get<{ Params: { id: string } }>('/api/targets/:id/schedule', async (req, res) => {
    const targetId = field(req.params.id, 128)
    const target = db.prepare('SELECT * FROM targets WHERE id=?').get(targetId)
    if (!target) return res.code(404).send({ error: 'Unknown target' })
    return { target, schedule: allSchedules(db, clock()).get(targetId) ?? untested(targetId) }
  })

  app.get<{ Params: { id: string } }>('/api/targets/:id/history', async (req, res) => {
    const targetId = field(req.params.id, 128)
    const result = makeHistory(db, false).getTargetHistory({ targetId })
    if ('error' in result) return res.code(404).send({ error: result.error })
    return result
  })

  app.get<{ Params: { id: string } }>('/api/courses/:id/readiness', async (req) =>
    buildCourseReadiness(db, field(req.params.id, 128), clock()),
  )

  app.get('/api/coverage', async (req) => {
    const q = object(req.query),
      course = q.courseId === undefined ? null : field(q.courseId, 128),
      byType = q.group === 'type',
      dueOnly = q.due === '1'
    const schedules = allSchedules(db, clock())
    const sectionRows = db.prepare('SELECT targetId,section FROM scoped_sections').all() as {
      targetId: string
      section: string
    }[]
    const sectionsOf = new Map<string, string[]>()
    for (const r of sectionRows)
      sectionsOf.set(r.targetId, [...(sectionsOf.get(r.targetId) ?? []), r.section])
    const targets = db
      .prepare(
        `SELECT * FROM scoped_targets WHERE (? IS NULL OR courseId=?) ORDER BY kind,title`,
      )
      .all(course, course)
    const rows = []
    for (const t of targets as Record<string, unknown>[]) {
      const schedule = schedules.get(String(t.id)) ?? untested(String(t.id))
      if (dueOnly && !schedule.due) continue
      const base = { ...t, schedule, sections: sectionsOf.get(String(t.id)) ?? [] }
      if (byType) rows.push({ ...base, group: String(t.kind) })
      else
        for (const section of base.sections.length ? base.sections : ['No section'])
          rows.push({ ...base, group: section })
    }
    return rows
  })

  app.post('/api/sections/targets', async (req) =>
    atomic(() => {
      const b = object(req.body)
      if (
        !Object.keys(b).length ||
        Object.keys(b).some((key) => !['targetId', 'section', 'subsection', 'sortOrder'].includes(key)) ||
        b.targetId === undefined ||
        b.section === undefined
      )
        invalid('Expected targetId and section')
      const targetId = field(b.targetId, 128),
        section = field(b.section, 200),
        meta = sectionMeta(b)
      const target = db.prepare('SELECT courseId FROM targets WHERE id=?').get(targetId) as
        { courseId: string | null } | undefined
      if (!target) invalid('Unknown target')
      const existing = db
        .prepare('SELECT subsection,sortOrder FROM section_targets WHERE targetId=? AND section=?')
        .get(targetId, section) as { subsection: string | null; sortOrder: number | null } | undefined
      const subsection =
        meta.subsection !== undefined ? meta.subsection : (existing?.subsection ?? null)
      const sortOrder =
        meta.sortOrder !== undefined ? meta.sortOrder : (existing?.sortOrder ?? null)
      if (existing) {
        db.prepare(
          'UPDATE section_targets SET subsection=?,sortOrder=?,courseId=? WHERE targetId=? AND section=?',
        ).run(subsection, sortOrder, target.courseId, targetId, section)
      } else {
        db.prepare(
          'INSERT INTO section_targets(targetId,section,courseId,createdAt,subsection,sortOrder) VALUES(?,?,?,?,?,?)',
        ).run(targetId, section, target.courseId, clock(), subsection, sortOrder)
      }
      return { targetId, section, subsection, sortOrder }
    }),
  )

  const linkRelations = ['prerequisite', 'related', 'implication', 'part_of'] as const
  app.post('/api/target-links', async (req) =>
    atomic(() => {
      const b = object(req.body)
      const fromId = field(b.fromId, 128),
        toId = field(b.toId, 128),
        relation = field(b.relation)
      if (fromId === toId || !linkRelations.some((r) => r === relation)) invalid('Invalid link')
      for (const targetId of [fromId, toId])
        if (!db.prepare('SELECT 1 FROM targets WHERE id=?').get(targetId)) invalid('Unknown target')
      const id = randomUUID()
      db.prepare('INSERT INTO target_links VALUES(?,?,?,?,?,?,?)').run(
        id,
        fromId,
        relation,
        toId,
        b.conditions === undefined ? null : field(b.conditions),
        b.sourceRef === undefined ? null : field(b.sourceRef),
        clock(),
      )
      return db.prepare('SELECT * FROM target_links WHERE id=?').get(id)
    }),
  )
  app.get('/api/target-links', async (req) => {
    const q = object(req.query)
    if (q.targetId === undefined)
      return db.prepare('SELECT * FROM target_links ORDER BY createdAt,rowid').all()
    const targetId = field(q.targetId, 128)
    return db
      .prepare('SELECT * FROM target_links WHERE fromId=? OR toId=? ORDER BY createdAt,rowid')
      .all(targetId, targetId)
  })
}
