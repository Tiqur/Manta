import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { createHash, randomUUID } from 'node:crypto'
import { foldSchedules, loadScheduleEvents, studyDayKey, studyDayStartHour } from './reviews.ts'
import { taskState } from './today.ts'
import { buildStudyBrief } from './assignments.ts'
import type {
  Effort,
  Provider,
  SessionChildHighlight,
  SessionDigest,
  SessionDigestContext,
  SessionDigestSummary,
  SessionSourceRef,
  SessionTaskSnapshot,
  SessionTaskState,
} from '../shared/chat.ts'
import type { tutor, tutorModels } from './runtime.ts'

export const SESSIONS_SQL = `
CREATE TABLE IF NOT EXISTS session_digests(
  sessionId TEXT PRIMARY KEY REFERENCES blocks(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK(state IN ('ending','ready','failed')),
  day TEXT NOT NULL,
  title TEXT NOT NULL,
  summaryJson TEXT NOT NULL,
  narrative TEXT,
  openThreads TEXT,
  nextCue TEXT,
  createdAt INTEGER NOT NULL,
  compiledAt INTEGER,
  contextJson TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS session_digests_created ON session_digests(createdAt DESC);
`

// Bounded close-time capture. These ceilings keep the retry snapshot and the
// compiled handoff small regardless of session length.
const MAX_TASK_TITLES = 10
const MAX_HIGHLIGHTS = 6
const HIGHLIGHT_BUDGET_CHARS = 2500
const MAX_PARENT_TURNS = 10
const MAX_WRAP_CHARS = 300
const MAX_EXCHANGE_CHARS = 300
const MAX_HIGHLIGHT_TITLE = 80

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  try {
    return !!db
      .prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`)
      .get(column)
  } catch {
    return false
  }
}

export type NarrativeCompileInput = {
  sessionId: string
  day: string
  summary: SessionDigestSummary
  turns: { turnId?: string; ordinal: number; userText: string; tutorText: string | null }[]
  parked: string[]
  // Verified, bounded child-block evidence. Never raw transcripts.
  highlights: SessionChildHighlight[]
  omittedHighlights: number
}

export type NarrativeCompileOutput = {
  title: string
  narrative: string
  openThreads: string[]
  nextCue: string
  threadSources?: (SessionSourceRef | null)[]
}

function clip(value: unknown, max: number): string {
  const s = String(value ?? '')
    .toWellFormed()
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(s)
  return chars.length <= max ? s : chars.slice(0, max - 1).join('') + '…'
}

function exchangeHash(learner: string, tutor: string | null): string {
  return createHash('sha256').update(`${learner}\u0000${tutor ?? ''}`).digest('hex')
}

function emptyContext(): SessionDigestContext {
  return { highlights: [], omittedHighlights: 0, turns: [], threadSources: [] }
}

export function readSessionContext(value: unknown): SessionDigestContext {
  const base = emptyContext()
  if (typeof value !== 'string' || !value) return base
  try {
    const parsed = JSON.parse(value) as Partial<SessionDigestContext>
    const compileError = ['timeout', 'invalid', 'unavailable', 'error', 'interrupted'].includes(
      String(parsed.compileError),
    )
      ? (parsed.compileError as SessionDigestContext['compileError'])
      : undefined
    return {
      highlights: Array.isArray(parsed.highlights)
        ? parsed.highlights.map((highlight) => ({
            ...highlight,
            exchanges: Array.isArray(highlight.exchanges) ? highlight.exchanges : [],
          }))
        : [],
      omittedHighlights: Number.isSafeInteger(parsed.omittedHighlights)
        ? Math.max(0, Number(parsed.omittedHighlights))
        : 0,
      turns: Array.isArray(parsed.turns) ? parsed.turns : [],
      threadSources: Array.isArray(parsed.threadSources) ? parsed.threadSources : [],
      ...(compileError ? { compileError } : {}),
    }
  } catch {
    return base
  }
}

function artifactsOf(raw: unknown): Record<string, unknown>[] {
  if (typeof raw !== 'string' || !raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      : []
  } catch {
    return []
  }
}

function wrapForBlock(db: DatabaseSync, blockId: string): string | null {
  const rows = db
    .prepare(
      `SELECT artifacts FROM turns
       WHERE blockId=? AND status='complete' AND artifacts LIKE '%"study-step"%'
       ORDER BY ordinal DESC LIMIT 6`,
    )
    .all(blockId) as { artifacts: string | null }[]
  for (const row of rows) {
    for (const artifact of artifactsOf(row.artifacts)) {
      if (artifact.type === 'study-step' && artifact.kind === 'wrap' && typeof artifact.text === 'string')
        return clip(artifact.text, MAX_WRAP_CHARS) || null
    }
  }
  return null
}

type StoredExchange = {
  turnId: string
  ordinal: number
  learner: string
  tutor: string
  hash: string
}

function exchangesForBlock(db: DatabaseSync, blockId: string): StoredExchange[] {
  const rows = db
    .prepare(
      `SELECT id, ordinal, userText, tutorText FROM turns
       WHERE blockId=? AND status='complete' ORDER BY ordinal DESC LIMIT 2`,
    )
    .all(blockId) as {
    id: string
    ordinal: number
    userText: string
    tutorText: string | null
  }[]
  return rows.reverse().map((row) => ({
    turnId: row.id,
    ordinal: row.ordinal,
    learner: clip(row.userText, MAX_EXCHANGE_CHARS),
    tutor: clip(row.tutorText ?? '', MAX_EXCHANGE_CHARS),
    hash: exchangeHash(row.userText, row.tutorText),
  }))
}

function taskSnapshot(
  db: DatabaseSync,
  now: number,
  day: string,
  sessionBlockIds: string[],
  sessionId: string,
): SessionTaskState {
  const state = taskState(db, now)
  const credited = new Set<string>()
  foldSchedules(loadScheduleEvents(db), now, studyDayStartHour(db), credited)
  const here = db
    .prepare(
      `SELECT DISTINCT blockId FROM attempts WHERE blockId IN (${sessionBlockIds
        .map(() => '?')
        .join(',')})`,
    )
    .all(...sessionBlockIds) as { blockId: string }[]
  const hereBlocks = new Set(here.map((row) => row.blockId))
  const creditedHere = db.prepare(
    `SELECT a.id, a.blockId, k.targetId FROM focus f
     JOIN tasks k ON k.id=f.taskId JOIN attempts a ON a.blockId=f.blockId
     WHERE f.taskId=?`,
  )
  const toSnapshot = (task: {
    id: string
    title: string
    targetId: string | null
    groupTitle?: string | null
    complete: boolean
  }): SessionTaskSnapshot => {
    let completedHere = false
    if (task.complete && task.targetId) {
      const rows = creditedHere.all(task.id) as {
        id: string
        blockId: string
        targetId: string
      }[]
      completedHere = rows.some(
        (row) =>
          hereBlocks.has(row.blockId) &&
          credited.has(JSON.stringify([row.id, row.targetId])),
      )
    }
    return {
      id: task.id,
      title: clip(task.title, 100),
      group: task.groupTitle ? clip(task.groupTitle, 80) : null,
      complete: task.complete,
      completedHere,
    }
  }
  const byId = new Map(state.tasks.map(task=>[String(task.id),task]))
  const all = (db.prepare('SELECT taskId FROM session_plan_tasks WHERE sessionId=? ORDER BY position,rowid').all(sessionId)
    .flatMap(row=>byId.get(String(row.taskId)) ?? [])) as unknown as {
    id: string
    title: string
    targetId: string | null
    groupTitle?: string | null
    complete: boolean
  }[]
  const openAll = all.filter((task) => !task.complete)
  const completeAll = all.filter((task) => task.complete)
  const open = openAll.slice(0, MAX_TASK_TITLES).map(toSnapshot)
  const complete = completeAll.slice(0, MAX_TASK_TITLES).map(toSnapshot)
  return {
    day,
    scope: 'session',
    open,
    complete,
    omittedOpen: Math.max(0, openAll.length - open.length),
    omittedComplete: Math.max(0, completeAll.length - complete.length),
  }
}

function childHighlights(
  db: DatabaseSync,
  now: number,
  children: {
    id: string
    title: string
    kind: string
    status: string
  }[],
  observations: {
    blockId: string
    outcome: string
    help: string
    failureMode: string | null
  }[],
): { highlights: SessionChildHighlight[]; omitted: number } {
  if (!children.length) return { highlights: [], omitted: 0 }
  const placeholders = children.map(() => '?').join(',')
  const linkRows = db
    .prepare(`SELECT blockId, targetIds FROM card_links WHERE blockId IN (${placeholders})`)
    .all(...children.map((c) => c.id)) as { blockId: string; targetIds: string }[]
  const links = new Map<string, string[]>()
  for (const row of linkRows) {
    try {
      const ids = JSON.parse(row.targetIds)
      if (Array.isArray(ids))
        links.set(
          row.blockId,
          ids.filter((id) => typeof id === 'string').slice(0, 5),
        )
    } catch {}
  }
  const attemptTargets = new Map<string, string[]>()
  const attemptRows = db
    .prepare(
      `SELECT a.blockId, j.value AS targetId FROM attempts a JOIN json_each(a.intended) j
       WHERE a.blockId IN (${placeholders}) ORDER BY a.submittedAt, a.rowid`,
    )
    .all(...children.map((c) => c.id)) as { blockId: string; targetId: string }[]
  for (const row of attemptRows) {
    if (typeof row.targetId !== 'string') continue
    const list = attemptTargets.get(row.blockId) ?? []
    if (!list.includes(row.targetId) && list.length < 5) list.push(row.targetId)
    attemptTargets.set(row.blockId, list)
  }
  const targetExists = new Set<string>()
  const referencedTargets = [
    ...new Set([...links.values()].flat().concat([...attemptTargets.values()].flat())),
  ]
  if (referencedTargets.length) {
    const rows = db
      .prepare(
        `SELECT id FROM targets WHERE id IN (${referencedTargets.map(() => '?').join(',')})`,
      )
      .all(...referencedTargets) as { id: string }[]
    for (const row of rows) targetExists.add(row.id)
  }
  const checkpoints = new Map<string, string>()
  if (hasColumn(db, 'blocks', 'checkpoint')) {
    const rows = db
      .prepare(
        `SELECT id, checkpoint FROM blocks WHERE id IN (${placeholders}) AND checkpoint IS NOT NULL`,
      )
      .all(...children.map((c) => c.id)) as { id: string; checkpoint: string | null }[]
    for (const row of rows) {
      const value = clip(row.checkpoint, 140)
      if (value) checkpoints.set(row.id, value)
    }
  }

  const candidates = children.map((child, index) => {
    const obs = observations.filter((o) => o.blockId === child.id)
    let outcome: SessionChildHighlight['outcome'] = 'untested'
    const failures = new Map<string, number>()
    for (const o of obs) {
      if (o.outcome === 'unclear' || o.help === 'unknown') continue
      if (o.help === 'assisted') {
        if (outcome !== 'missed') outcome = 'assisted'
      } else if (o.outcome === 'correct') {
        if (outcome === 'untested') outcome = 'independent'
      } else outcome = 'missed'
      if (o.failureMode) failures.set(o.failureMode, (failures.get(o.failureMode) ?? 0) + 1)
    }
    const wrap = wrapForBlock(db, child.id)
    const struggling = child.status !== 'finished' || outcome === 'missed' || outcome === 'assisted'
    const exchanges = !wrap && struggling ? exchangesForBlock(db, child.id) : []
    const targetIds = (links.get(child.id) ?? attemptTargets.get(child.id) ?? []).filter((id) =>
      targetExists.has(id),
    )
    const brief = buildStudyBrief(db, child.id, now)
    const assignment = brief?.assignment
    const priority =
      child.status !== 'finished'
        ? 0
        : outcome === 'missed'
          ? 1
          : outcome === 'assisted'
            ? 2
            : wrap || exchanges.length
              ? 3
              : outcome === 'untested'
                ? 4
                : 5
    const highlight: SessionChildHighlight = {
      blockId: child.id,
      title: clip(child.title, MAX_HIGHLIGHT_TITLE),
      kind: child.kind,
      status: child.status,
      targetIds,
      outcome,
      failureModes: [...failures.entries()]
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
        .map(([mode, count]) => `${mode}(${count})`),
      wrap,
      exchanges: exchanges.map((exchange) => ({
        turnId: exchange.turnId,
        ordinal: exchange.ordinal,
        learner: exchange.learner,
        tutor: exchange.tutor,
        hash: exchange.hash,
      })),
      ...(checkpoints.has(child.id) ? { checkpoint: checkpoints.get(child.id) } : {}),
      ...(brief
        ? {
            measured: {
              elapsedMs: Math.max(0, Number(brief.elapsedMs ?? 0)),
              measuredTime: !!brief.measuredTime,
            },
          }
        : {}),
      ...(assignment
        ? {
            assignment: {
              title: clip(assignment.title, 80),
              position: assignment.position,
              total: assignment.total,
              verified: assignment.verified,
            },
          }
        : {}),
    }
    const cost = JSON.stringify(highlight).length
    return { index, highlight, priority, cost }
  })

  // Reserve the budget for unresolved or weak work before routine successes.
  // Chosen highlights stay in their original block order for readable context.
  const ordered = [...candidates].sort(
    (a, b) => a.priority - b.priority || a.index - b.index,
  )
  const chosen = new Set<string>()
  let used = 0
  for (const candidate of ordered) {
    if (chosen.size >= MAX_HIGHLIGHTS) break
    if (chosen.size > 0 && used + candidate.cost > HIGHLIGHT_BUDGET_CHARS) continue
    chosen.add(candidate.highlight.blockId)
    used += candidate.cost
  }
  const highlights = candidates
    .filter((candidate) => chosen.has(candidate.highlight.blockId))
    .map((candidate) => candidate.highlight)
  return { highlights, omitted: candidates.length - highlights.length }
}

export function indexSessionDigestFts(
  db: DatabaseSync,
  sessionId: string,
  title: string,
  summary: SessionDigestSummary,
  narrative: string | null,
  openThreads: string[],
  nextCue: string | null,
  createdAt: number,
) {
  const hasFts = !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='history_fts'")
    .get()
  if (!hasFts) return
  db.prepare("DELETE FROM history_fts WHERE kind='session' AND refId=?").run(sessionId)
  const parts = [
    title,
    narrative ?? '',
    openThreads.join(' '),
    nextCue ?? '',
    summary.childBlocks.map((b) => `${b.kind} ${b.title} ${b.status}`).join(' '),
    summary.failureModes.join(' '),
    summary.parkedQuestions.join(' '),
  ]
    .map((p) => p.trim())
    .filter(Boolean)
  if (!parts.length) return
  db.prepare(
    'INSERT INTO history_fts(body,blockId,refId,kind,targetId,createdAt) VALUES(?,?,?,?,?,?)',
  ).run(parts.join(' | '), sessionId, sessionId, 'session', null, createdAt)
}

export function compileDeterministicSession(
  db: DatabaseSync,
  sessionId: string,
  now: number,
  state: 'ending' | 'ready' | 'failed' = 'ready',
  compileError?: SessionDigestContext['compileError'],
): SessionDigest {
  const startHour = studyDayStartHour(db)
  const day = studyDayKey(now, startHour)
  const sessionBlock = db
    .prepare('SELECT id, title, elapsedMs, updatedAt FROM blocks WHERE id=?')
    .get(sessionId) as { id: string; title: string; elapsedMs: number; updatedAt: number } | undefined

  const childRows = db
    .prepare(
      `SELECT b.id, b.title, sc.kind, b.status, b.elapsedMs
       FROM study_cards sc JOIN blocks b ON b.id=sc.blockId
       WHERE sc.parentId=?
       ORDER BY sc.afterOrdinal, sc.rowid`,
    )
    .all(sessionId) as {
    id: string
    title: string
    kind: string
    status: string
    elapsedMs: number
  }[]

  const turnCount = Number(
    (
      db
        .prepare("SELECT count(*) AS n FROM turns WHERE blockId=? AND status='complete'")
        .get(sessionId) as { n: number } | undefined
    )?.n ?? 0,
  )

  const blockIds = [sessionId, ...childRows.map((c) => c.id)]
  const placeholders = blockIds.map(() => '?').join(',')

  const obsRows = blockIds.length
    ? (db
        .prepare(
          `SELECT a.blockId, o.outcome, o.help, o.failureMode
           FROM observations o
           JOIN assessments s ON s.id=o.assessmentId AND s.effective=1
           JOIN attempts a ON a.id=o.attemptId
           WHERE o.revision=0 AND a.blockId IN (${placeholders})`,
        )
        .all(...blockIds) as {
        blockId: string
        outcome: string
        help: string
        failureMode: string | null
      }[])
    : []

  let independent = 0
  let assisted = 0
  let missed = 0
  const failureCounts = new Map<string, number>()
  for (const obs of obsRows) {
    if (obs.outcome === 'unclear' || obs.help === 'unknown') continue
    if (obs.help === 'assisted') assisted += 1
    else if (obs.outcome === 'correct') independent += 1
    else missed += 1
    if (obs.failureMode) {
      failureCounts.set(obs.failureMode, (failureCounts.get(obs.failureMode) ?? 0) + 1)
    }
  }
  const failureModes = [...failureCounts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([mode, count]) => `${mode}(${count})`)

  const parkedRows = blockIds.length
    ? (db
        .prepare(
          `SELECT question FROM parked WHERE restoredAt IS NULL AND blockId IN (${placeholders}) ORDER BY createdAt DESC LIMIT 5`,
        )
        .all(...blockIds) as { question: string }[])
    : []
  const parkedQuestions = parkedRows.map((p) => clip(p.question, 140))

  const elapsedMs =
    Math.max(0, Number(sessionBlock?.elapsedMs ?? 0)) +
    childRows.reduce((sum, c) => sum + Math.max(0, Number(c.elapsedMs ?? 0)), 0)

  const summary: SessionDigestSummary = {
    turnCount,
    elapsedMs,
    childBlocks: childRows.map((c) => ({
      blockId: c.id,
      title: clip(c.title, 100),
      kind: c.kind,
      status: c.status,
      elapsedMs: Math.max(0, Number(c.elapsedMs ?? 0)),
    })),
    observations: { independent, assisted, missed },
    failureModes,
    parkedQuestions,
    tasks: taskSnapshot(db, now, day, blockIds, sessionId),
  }

  const { highlights, omitted } = childHighlights(db, now, childRows, obsRows)
  const parentTurns = db
    .prepare(
      `SELECT id, ordinal, userText, tutorText FROM turns
       WHERE blockId=? AND status='complete' ORDER BY ordinal DESC LIMIT ?`,
    )
    .all(sessionId, MAX_PARENT_TURNS) as {
    id: string
    ordinal: number
    userText: string
    tutorText: string | null
  }[]
  const context: SessionDigestContext = {
    highlights,
    omittedHighlights: omitted,
    turns: parentTurns
      .slice()
      .reverse()
      .map((turn) => ({
        turnId: turn.id,
        ordinal: turn.ordinal,
        hash: exchangeHash(turn.userText, turn.tutorText),
        learner: clip(turn.userText, 300),
        tutor: clip(turn.tutorText ?? '', 350),
      })),
    threadSources: [],
    ...(compileError ? { compileError } : {}),
  }

  let title = sessionBlock?.title?.trim() || 'Study session'
  if (title === 'Study session' || title === 'Study chat') {
    if (childRows.length) {
      const firstTitle = clip(childRows[0].title, 44)
      title = childRows.length > 1 ? `${firstTitle} (+${childRows.length - 1})` : firstTitle
    } else {
      const firstTurn = db
        .prepare(
          "SELECT userText FROM turns WHERE blockId=? AND status='complete' ORDER BY ordinal LIMIT 1",
        )
        .get(sessionId) as { userText: string } | undefined
      title = firstTurn?.userText ? clip(firstTurn.userText, 48) : `Session ${day}`
    }
  }

  const compiledAt = state === 'ready' ? now : null
  db.prepare(
    `INSERT OR REPLACE INTO session_digests
      (sessionId, state, day, title, summaryJson, narrative, openThreads, nextCue, createdAt, compiledAt, contextJson)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)`,
  ).run(sessionId, state, day, title, JSON.stringify(summary), now, compiledAt, JSON.stringify(context))

  if (
    sessionBlock &&
    (sessionBlock.title === 'Study session' || sessionBlock.title === 'Study chat') &&
    title !== sessionBlock.title
  ) {
    db.prepare('UPDATE blocks SET title=? WHERE id=?').run(title, sessionId)
  }

  indexSessionDigestFts(db, sessionId, title, summary, null, [], null, now)

  return {
    sessionId,
    state,
    day,
    title,
    summary,
    narrative: null,
    openThreads: [],
    nextCue: null,
    createdAt: now,
    compiledAt,
    context,
  }
}

function rowToDigest(row: Record<string, unknown>): SessionDigest {
  let summary: SessionDigestSummary = {
    turnCount: 0,
    elapsedMs: 0,
    childBlocks: [],
    observations: { independent: 0, assisted: 0, missed: 0 },
    failureModes: [],
    parkedQuestions: [],
  }
  try {
    summary = JSON.parse(String(row.summaryJson)) as SessionDigestSummary
  } catch {}
  let openThreads: string[] = []
  try {
    const parsed = row.openThreads ? JSON.parse(String(row.openThreads)) : []
    if (Array.isArray(parsed)) openThreads = parsed.map((x) => String(x)).filter(Boolean)
  } catch {}
  return {
    sessionId: String(row.sessionId),
    state: row.state as SessionDigest['state'],
    day: String(row.day),
    title: String(row.title),
    summary,
    narrative: typeof row.narrative === 'string' && row.narrative ? row.narrative : null,
    openThreads,
    nextCue: typeof row.nextCue === 'string' && row.nextCue ? row.nextCue : null,
    createdAt: Number(row.createdAt),
    compiledAt: row.compiledAt === null || row.compiledAt === undefined ? null : Number(row.compiledAt),
    context: readSessionContext(row.contextJson),
  }
}

export function getSessionDigest(db: DatabaseSync, sessionId: string): SessionDigest | null {
  const hasTable = !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_digests'")
    .get()
  if (!hasTable) return null
  const row = db.prepare('SELECT * FROM session_digests WHERE sessionId=?').get(sessionId) as
    | Record<string, unknown>
    | undefined
  return row ? rowToDigest(row) : null
}

export function latestSessionHandoff(db: DatabaseSync): SessionDigest | null {
  const hasTable = !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_digests'")
    .get()
  if (!hasTable) return null
  const row = db
    .prepare('SELECT * FROM session_digests ORDER BY createdAt DESC, rowid DESC LIMIT 1')
    .get() as Record<string, unknown> | undefined
  return row ? rowToDigest(row) : null
}

export function listSessionDigests(
  db: DatabaseSync,
  query?: string,
  limit = 40,
): SessionDigest[] {
  const hasTable = !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_digests'")
    .get()
  if (!hasTable) return []
  const cap = Math.min(Math.max(1, Math.floor(limit)), 100)
  const q = typeof query === 'string' ? query.trim() : ''
  if (!q) {
    return (
      db
        .prepare('SELECT * FROM session_digests ORDER BY createdAt DESC, rowid DESC LIMIT ?')
        .all(cap) as Record<string, unknown>[]
    ).map(rowToDigest)
  }
  const like = `%${q.replaceAll('%', '\\%').replaceAll('_', '\\_')}%`
  return (
    db
      .prepare(
        `SELECT * FROM session_digests
         WHERE title LIKE ? ESCAPE '\\'
            OR coalesce(narrative,'') LIKE ? ESCAPE '\\'
            OR coalesce(openThreads,'') LIKE ? ESCAPE '\\'
            OR coalesce(nextCue,'') LIKE ? ESCAPE '\\'
            OR summaryJson LIKE ? ESCAPE '\\'
         ORDER BY createdAt DESC, rowid DESC LIMIT ?`,
      )
      .all(like, like, like, like, like, cap) as Record<string, unknown>[]
  ).map(rowToDigest)
}

export type NarrativeSourceAllowlist = {
  blockIds?: Iterable<string>
  turnIds?: Iterable<string>
  sources?: SessionSourceRef[]
  targetIds?: Iterable<string>
}

export function compileSourceAllowlist(input: NarrativeCompileInput): NarrativeSourceAllowlist {
  return {
    sources: [
      ...input.turns.map(t=>({blockId:input.sessionId,turnId:t.turnId,ordinal:t.ordinal})),
      ...input.highlights.flatMap(h=>h.exchanges.map(t=>({blockId:h.blockId,turnId:t.turnId,ordinal:t.ordinal}))),
    ],
    blockIds: [
      input.sessionId,
      ...input.summary.childBlocks.map((block) => block.blockId),
      ...input.highlights.map((highlight) => highlight.blockId),
    ],
    turnIds: [
      ...input.turns.flatMap((turn) => (turn.turnId ? [turn.turnId] : [])),
      ...input.highlights.flatMap((highlight) =>
        highlight.exchanges.map((exchange) => exchange.turnId),
      ),
    ],
    targetIds: input.highlights.flatMap((highlight) => highlight.targetIds),
  }
}

function validRefId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,128}$/.test(value)
}

// Sanitize model- or archive-authored narrative output against the supplied
// source set. Only known IDs survive; bounds are enforced on every string.
export function sanitizeNarrativeOutput(
  raw: unknown,
  allowed?: NarrativeSourceAllowlist,
): NarrativeCompileOutput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  if (typeof value.title !== 'string' || typeof value.narrative !== 'string') return null
  const title = clip(value.title, 70)
  const narrative = clip(value.narrative, 420)
  const nextCue = typeof value.nextCue === 'string' ? clip(value.nextCue, 220) : ''
  if (!title || !narrative) return null
  if (value.openThreads !== undefined && !Array.isArray(value.openThreads)) return null
  const items = Array.isArray(value.openThreads) ? value.openThreads : []
  const blockIds = allowed?.blockIds ? new Set(allowed.blockIds) : undefined
  const turnIds = allowed?.turnIds ? new Set(allowed.turnIds) : undefined
  const targetIds = allowed?.targetIds ? new Set(allowed.targetIds) : undefined
  const openThreads: string[] = []
  const threadSources: (SessionSourceRef | null)[] = []
  for (const item of items) {
    if (openThreads.length >= 4) break
    let text = ''
    let source: SessionSourceRef | null = null
    if (typeof item === 'string') text = item
    else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const entry = item as Record<string, unknown>
      text = typeof entry.text === 'string' ? entry.text : ''
      const ref: SessionSourceRef = {}
      if (
        validRefId(entry.blockId) &&
        (!blockIds ? true : blockIds.has(entry.blockId))
      )
        ref.blockId = entry.blockId
      if (
        validRefId(entry.turnId) &&
        (!turnIds ? true : turnIds.has(entry.turnId))
      )
        ref.turnId = entry.turnId
      if (
        Number.isSafeInteger(entry.ordinal) &&
        Number(entry.ordinal) >= 0 &&
        Number(entry.ordinal) <= 1_000_000
      )
        ref.ordinal = Number(entry.ordinal)
      if (
        validRefId(entry.targetId) &&
        (!targetIds ? true : targetIds.has(entry.targetId))
      )
        ref.targetId = entry.targetId
      if (Object.keys(ref).length && (!allowed?.sources || (!ref.turnId && !ref.ordinal) ||
        allowed.sources.some(s=>(!ref.blockId || ref.blockId===s.blockId) && (!ref.turnId || ref.turnId===s.turnId) && (ref.ordinal===undefined || ref.ordinal===s.ordinal)))) source = ref
    }
    text = clip(text, 180)
    if (!text) continue
    openThreads.push(text)
    threadSources.push(source)
  }
  return {
    title,
    narrative,
    openThreads,
    nextCue,
    ...(threadSources.some(Boolean) ? { threadSources } : {}),
  }
}

export function parseNarrativeJson(
  raw: string,
  allowed?: NarrativeSourceAllowlist,
): NarrativeCompileOutput | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim()
  if (!cleaned) return null
  const candidates: string[] = []
  const fenced = [...cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)]
    .map((match) => match[1].trim())
    .filter(Boolean)
  // Ambiguous multi-block fenced output is not a valid single compile result.
  if (fenced.length > 1) return null
  candidates.push(...fenced)
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start !== -1 && end > start) candidates.push(cleaned.slice(start, end + 1))
  candidates.push(cleaned)
  let parsed: unknown = null
  for (const candidate of new Set(candidates)) {
    try {
      parsed = JSON.parse(candidate)
      break
    } catch {
      // Models occasionally emit one trailing comma before a closing brace.
      try {
        parsed = JSON.parse(candidate.replace(/,\s*([}\]])/g, '$1'))
        break
      } catch {}
    }
  }
  return sanitizeNarrativeOutput(parsed, allowed)
}

export function registerSessions(
  app: FastifyInstance,
  db: DatabaseSync,
  clock: () => number,
  atomic: <T>(fn: () => T) => T,
  workspaceFn: () => unknown,
  opts: {
    models?: ReturnType<typeof tutorModels>
    run?: typeof tutor
    compileNarrative?: (
      input: NarrativeCompileInput,
      choice: { provider: Provider; model: string; effort: Effort },
      signal: AbortSignal,
    ) => Promise<NarrativeCompileOutput | null>
    compileTimeoutMs?: number
  } = {},
) {
  const compiling = new Map<string, Promise<void>>()

  async function defaultCompileNarrative(
    input: NarrativeCompileInput,
    choice: { provider: Provider; model: string; effort: Effort },
    signal: AbortSignal,
  ): Promise<NarrativeCompileOutput | null> {
    if (!opts.models || !opts.run) return null
    if (!opts.models.getModel(choice.provider, choice.model)) return null
    if (!(await opts.models.checkAuth(choice.provider))) return null
    let text = ''
    const highlightLines = input.highlights.map((h) => {
      const parts = [`- [${h.blockId}] ${h.title} · ${h.kind} · ${h.status} · ${h.outcome}`]
      if (h.failureModes.length) parts.push(`failure: ${h.failureModes.join(', ')}`)
      if (h.targetIds.length) parts.push(`targets: ${h.targetIds.join(', ')}`)
      if (h.checkpoint) parts.push(`checkpoint: ${h.checkpoint}`)
      if (h.measured?.measuredTime) parts.push(`active_min: ${Math.round(h.measured.elapsedMs / 60000)}`)
      if (h.assignment)
        parts.push(
          `practice set ${h.assignment.position}/${h.assignment.total}, verified ${h.assignment.verified}`,
        )
      if (h.wrap) parts.push(`debrief: ${h.wrap}`)
      for (const exchange of h.exchanges)
        parts.push(
          `exchange #${exchange.ordinal} learner: ${exchange.learner} | tutor: ${exchange.tutor}`,
        )
      if (h.sourceUnavailable) parts.push('original exchange changed; not used')
      return parts.join(' | ')
    })
    const tasks = input.summary.tasks
    const taskLine = tasks
      ? `Day task snapshot (${tasks.day}) — open: ${tasks.open
          .map((t) => `${t.title}${t.group ? ` (${t.group})` : ''}`)
          .join('; ') || 'none'}${
          tasks.omittedOpen ? ` (+${tasks.omittedOpen} more)` : ''
        } | completed: ${tasks.complete
          .map((t) => `${t.title}${t.completedHere ? ' [here]' : ''}`)
          .join('; ') || 'none'}${tasks.omittedComplete ? ` (+${tasks.omittedComplete} more)` : ''}`
      : ''
    const prompt = [
      'Compile a concise, evidence-grounded handoff for this closed Manta math study session.',
      'Return ONLY valid JSON with keys: "title" (3-6 words, no quotes), "narrative" (1-3 crisp sentences of recorded work only; NEVER claim mastery), "openThreads" (array of 0-3 items describing concrete friction, misconceptions, or unfinished work), "nextCue" (1 short sentence telling the next session Orchestrator what to focus on first).',
      'Each openThreads item may be a string or an object {"text": "...", "blockId"?, "turnId"?, "ordinal"?, "targetId"?}. Use only IDs that appear in the evidence below; never invent links. Prefer objects when a thread came from a specific study block or exchange.',
      'Child-block evidence is verified recorded work, not mastery. Do not infer grades or claim retention.',
      `Session day: ${input.day}`,
      `Deterministic summary: ${JSON.stringify({ ...input.summary, tasks: undefined })}`,
      taskLine,
      input.parked.length ? `Unresolved parked questions: ${JSON.stringify(input.parked)}` : '',
      highlightLines.length
        ? `Child-block highlights (bounded, ${input.highlights.length} of ${input.highlights.length + input.omittedHighlights}):\n${highlightLines.join('\n')}`
        : '',
      input.turns.length
        ? `Session turns:\n${input.turns
            .slice(-10)
            .map(
              (t) =>
                `#${t.ordinal} Learner: ${clip(t.userText, 300)}\n#${t.ordinal} Orchestrator: ${clip(t.tutorText ?? '', 350)}`,
            )
            .join('\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n')

    await opts.run(
      opts.models,
      {
        provider: choice.provider,
        model: choice.model,
        effort: 'low',
        topic: 'Session handoff compile',
        scratch: true,
        messages: [{ role: 'user', text: prompt }],
      },
      signal,
      (delta) => {
        text += delta
      },
      () => {},
    )
    return parseNarrativeJson(text, compileSourceAllowlist(input))
  }

  const compileTokens = new Map<string, string>()

  // A compile that was running when the process stopped can never finish, so it
  // must not stay "ending" (and block the planner barrier) forever.
  for (const row of db
    .prepare("SELECT sessionId FROM session_digests WHERE state='ending'")
    .all() as { sessionId: string }[]) {
    atomic(() => markCompileFailed(row.sessionId, 'interrupted'))
  }

  function parseChoice(b: Record<string, unknown>) {
    return (b.provider === 'openai-codex' || b.provider === 'openrouter') &&
      typeof b.model === 'string' &&
      b.model.length > 0 &&
      (b.effort === 'low' || b.effort === 'medium' || b.effort === 'high')
      ? {
          provider: b.provider as Provider,
          model: b.model as string,
          effort: b.effort as Effort,
        }
      : undefined
  }

  async function canCompile(choice: { provider: Provider; model: string; effort: Effort }) {
    return (
      !!opts.compileNarrative ||
      (!!opts.models &&
        !!opts.run &&
        !!opts.models.getModel(choice.provider, choice.model) &&
        !!(await opts.models.checkAuth(choice.provider)))
    )
  }

  function compileInput(sessionId: string, digest: SessionDigest): NarrativeCompileInput {
    const context = digest.context ?? emptyContext()
    // New digests carry the close-time selection. Resolve only those completed
    // versions: newer turns, resumed cards and edited text never enter a retry.
    const turns = context.turns.length
      ? context.turns.flatMap((ref) => {
          const row = db
            .prepare('SELECT blockId, status, userText, tutorText FROM turns WHERE id=?')
            .get(ref.turnId) as
            | { blockId: string; status: string; userText: string; tutorText: string | null }
            | undefined
          if (
            !row ||
            row.status !== 'complete' ||
            row.blockId !== sessionId ||
            exchangeHash(row.userText, row.tutorText) !== ref.hash
          )
            return []
          return [{ turnId: ref.turnId, ordinal: ref.ordinal, userText: ref.learner, tutorText: ref.tutor }]
        })
      : // Legacy digest: no close-time snapshot, so use the recorded turns of the
        // already closed block.
        (
          db
            .prepare(
              `SELECT id, ordinal, userText, tutorText FROM turns
               WHERE blockId=? AND status='complete' ORDER BY ordinal DESC LIMIT ?`,
            )
            .all(sessionId, MAX_PARENT_TURNS) as {
            id: string
            ordinal: number
            userText: string
            tutorText: string | null
          }[]
        )
          .reverse()
          .map((turn) => ({
            turnId: turn.id,
            ordinal: turn.ordinal,
            userText: turn.userText,
            tutorText: turn.tutorText,
          }))
    const highlights = context.highlights.map((rawHighlight) => {
      const highlight: SessionChildHighlight = {
        ...rawHighlight,
        exchanges: Array.isArray(rawHighlight.exchanges) ? rawHighlight.exchanges : [],
      }
      if (!highlight.exchanges.length) return highlight
      const kept = highlight.exchanges.filter((exchange) => {
        if (!exchange.hash || !validRefId(exchange.turnId)) return false
        const row = db
          .prepare('SELECT blockId, status, userText, tutorText FROM turns WHERE id=?')
          .get(exchange.turnId) as
          | { blockId: string; status: string; userText: string; tutorText: string | null }
          | undefined
        return (
          !!row &&
          row.status === 'complete' &&
          row.blockId === highlight.blockId &&
          exchangeHash(row.userText, row.tutorText) === exchange.hash
        )
      })
      const changed = kept.length !== highlight.exchanges.length
      return {
        ...highlight,
        exchanges: kept,
        ...(changed ? { sourceUnavailable: true } : {}),
      }
    })
    return {
      sessionId,
      day: digest.day,
      summary: digest.summary,
      turns,
      parked: digest.summary.parkedQuestions,
      highlights,
      omittedHighlights: context.omittedHighlights,
    }
  }

  function markCompileFailed(
    sessionId: string,
    error: NonNullable<SessionDigestContext['compileError']>,
  ) {
    const current = getSessionDigest(db, sessionId)
    if (!current || current.state !== 'ending') return
    db.prepare(
      "UPDATE session_digests SET state='failed', compiledAt=?, contextJson=? WHERE sessionId=?",
    ).run(
      clock(),
      JSON.stringify({ ...(current.context ?? emptyContext()), compileError: error }),
      sessionId,
    )
  }

  function startAsyncCompile(
    sessionId: string,
    choice: { provider: Provider; model: string; effort: Effort },
  ) {
    const compiler = opts.compileNarrative ?? defaultCompileNarrative
    const controller = new AbortController()
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const token = randomUUID()
    compileTokens.set(sessionId, token)
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
      atomic(() => {
        if (compileTokens.get(sessionId) !== token) return
        // Invalidate the job before recovery: a late result must never overwrite
        // the failed digest or a later retry.
        compileTokens.delete(sessionId)
        compiling.delete(sessionId)
        markCompileFailed(sessionId, 'timeout')
      })
    }, opts.compileTimeoutMs ?? 25000)
    const currentTimer = timer

    const job = (async () => {
      try {
        const digest = getSessionDigest(db, sessionId)
        if (!digest || digest.state !== 'ending') return
        const input = compileInput(sessionId, digest)
        const raw = await compiler(input, choice, controller.signal)
        const out = sanitizeNarrativeOutput(raw, compileSourceAllowlist(input))
        const now = clock()
        atomic(() => {
          if (compileTokens.get(sessionId) !== token) return
          const current = getSessionDigest(db, sessionId)
          if (!current || current.state !== 'ending') return
          if (!out) {
            markCompileFailed(sessionId, timedOut ? 'timeout' : 'invalid')
            return
          }
          const context: SessionDigestContext = {
            ...(current.context ?? emptyContext()),
            highlights: input.highlights,
            threadSources: (out.threadSources ?? []).slice(0, out.openThreads.length),
          }
          delete context.compileError
          db.prepare(
            `UPDATE session_digests
             SET state='ready', title=?, narrative=?, openThreads=?, nextCue=?, compiledAt=?, contextJson=?
             WHERE sessionId=?`,
          ).run(
            out.title,
            out.narrative,
            JSON.stringify(out.openThreads),
            out.nextCue || null,
            now,
            JSON.stringify(context),
            sessionId,
          )
          db.prepare('UPDATE blocks SET title=? WHERE id=?').run(out.title, sessionId)
          indexSessionDigestFts(
            db,
            sessionId,
            out.title,
            current.summary,
            out.narrative,
            out.openThreads,
            out.nextCue || null,
            current.createdAt,
          )
        })
      } catch {
        atomic(() => {
          if (compileTokens.get(sessionId) !== token) return
          markCompileFailed(sessionId, timedOut || controller.signal.aborted ? 'timeout' : 'error')
        })
      } finally {
        clearTimeout(currentTimer)
        if (compileTokens.get(sessionId) === token) {
          compileTokens.delete(sessionId)
          compiling.delete(sessionId)
        }
      }
    })()

    compiling.set(sessionId, job)
  }

  async function awaitCompiling(timeoutMs = 18000, signal?: AbortSignal): Promise<void> {
    if (!compiling.size || signal?.aborted) return
    const pending = Promise.allSettled([...compiling.values()])
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    try {
      await Promise.race([
        pending,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.max(50, timeoutMs))
        }),
        ...(signal
          ? [
              new Promise<void>((resolve) => {
                onAbort = resolve
                signal.addEventListener('abort', onAbort, { once: true })
              }),
            ]
          : []),
      ])
    } finally {
      if (timer) clearTimeout(timer)
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
    }
  }

  app.post('/api/sessions/start', async (req,reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const newId =
      typeof b.id === 'string' && /^[\w-]{1,128}$/.test(b.id) ? b.id : randomUUID()
    const choice = parseChoice(b)
    const canRunLlm = !!choice && (await canCompile(choice))

    const result = atomic(() => {
      const now = clock()
      // Flush active timer on any active block
      if (db.prepare(`SELECT 1 FROM blocks b JOIN settings s ON s.key='session-phase:'||b.id WHERE b.status='active' AND s.value='planning'`).get()) return null
      if (db.prepare("SELECT 1 FROM turns t JOIN blocks b ON b.id=t.blockId WHERE t.status='pending' AND b.status='active'").get()) return null
      if (b.rollover !== undefined) {
        const active=db.prepare("SELECT id,revision,draft FROM blocks WHERE status='active'").get()
        if (!active || active.id!==b.rollover || active.revision!==b.revision || active.draft ||
          db.prepare('SELECT 1 FROM study_cards WHERE blockId=?').get(active.id) ||
          db.prepare("SELECT 1 FROM relay_receipts WHERE state='staged' AND targetBlockId=?").get(active.id)) return null
      }
      const activeRows = db
        .prepare("SELECT id, activeSince FROM blocks WHERE status='active'")
        .all() as { id: string; activeSince: number | null }[]
      for (const row of activeRows) {
        const add =
          typeof row.activeSince === 'number'
            ? Math.min(Math.max(now - row.activeSince, 0), 15000)
            : 0
        db.prepare(
          'UPDATE blocks SET elapsedMs=elapsedMs+?, activeSince=NULL WHERE id=?',
        ).run(add, row.id)
      }

      // Close all open Orchestrator sessions (active or paused learn blocks without study_cards/card_links)
      const openSessions = db
        .prepare(
          `SELECT id, title FROM blocks
           WHERE status IN ('active','paused') AND mode='learn'
             AND NOT EXISTS (SELECT 1 FROM study_cards sc WHERE sc.blockId=blocks.id)
             AND NOT EXISTS (SELECT 1 FROM card_links cl WHERE cl.blockId=blocks.id)
           ORDER BY updatedAt DESC, rowid DESC`,
        )
        .all() as { id: string; title: string }[]

      const endedSessionIds: string[] = []
      const toCompile: string[] = []

      for (const session of openSessions) {
        if (b.rollover!==undefined && session.id!==b.rollover) continue
        db.prepare(
          "UPDATE blocks SET status='finished', activeSince=NULL, revision=revision+1, updatedAt=? WHERE id=?",
        ).run(now, session.id)
        const hasTurns = !!db
          .prepare("SELECT 1 FROM turns WHERE blockId=? AND status='complete' LIMIT 1")
          .get(session.id)
        const hasChildren = !!db
          .prepare('SELECT 1 FROM study_cards WHERE parentId=? LIMIT 1')
          .get(session.id)
        endedSessionIds.push(session.id)
        const hasPlan = !!db.prepare('SELECT 1 FROM session_plan_tasks WHERE sessionId=? LIMIT 1').get(session.id)
        if (hasTurns || hasChildren) {
          // Only run async LLM compile on the most recent non-empty session; older
          // legacy paused sessions close deterministically. A requested compile
          // whose provider is unavailable fails explicitly so it stays retryable.
          const queueLlm = canRunLlm && toCompile.length === 0
          if (queueLlm) {
            compileDeterministicSession(db, session.id, now, 'ending')
            toCompile.push(session.id)
          } else if (choice && toCompile.length === 0) {
            compileDeterministicSession(db, session.id, now, 'failed', 'unavailable')
          } else {
            compileDeterministicSession(db, session.id, now, 'ready')
          }
        } else if (hasPlan) compileDeterministicSession(db, session.id, now, 'ready')
      }

      // Pause any active child study block so the new Orchestrator session can be the unique active block
      db.prepare(
        "UPDATE blocks SET status='paused', activeSince=NULL, revision=revision+1, updatedAt=? WHERE status='active'",
      ).run(now)

      const creationHash = createHash('sha256')
        .update(JSON.stringify(['Study session', 'learn', '', null, '']))
        .digest('hex')
      db.prepare(
        "INSERT INTO blocks(id,title,mode,problem,cardBrief,draft,status,updatedAt,creationHash) VALUES(?,?,?,?,?,?,'active',?,?)",
      ).run(newId, 'Study session', 'learn', '', null, '', now, creationHash)

      return { endedSessionIds, toCompile }
    })
    if (!result) return reply.code(409).send({error:'Session changed. Reload before rollover.'})

    if (choice) {
      for (const sessionId of result.toCompile) {
        startAsyncCompile(sessionId, choice)
      }
    }

    return {
      workspace: atomic(workspaceFn),
      endedSessionIds: result.endedSessionIds,
      compilingIds: [...compiling.keys()],
    }
  })

  app.post('/api/sessions/:id/recompile', async (req, reply) => {
    const id = (req.params as { id?: string }).id
    if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id))
      return reply.code(400).send({ error: 'Invalid session' })
    const choice = parseChoice((req.body ?? {}) as Record<string, unknown>)
    if (!choice || !(await canCompile(choice)))
      return reply.code(400).send({ error: 'Model unavailable' })
    const digest = getSessionDigest(db, id)
    if (!digest) return reply.code(404).send({ error: 'Unknown session' })
    if (digest.state === 'ready') return reply.code(409).send({ error: 'Already compiled' })
    if (digest.state === 'ending' || compiling.has(id))
      return reply.code(409).send({ error: 'Compile in progress' })
    const block = db.prepare('SELECT status FROM blocks WHERE id=?').get(id) as
      | { status: string }
      | undefined
    if (!block || block.status !== 'finished')
      return reply.code(409).send({ error: 'Session is not closed' })
    const claimed = atomic(() => {
      const res = db
        .prepare(
          "UPDATE session_digests SET state='ending', compiledAt=NULL WHERE sessionId=? AND state='failed'",
        )
        .run(id)
      if (res.changes !== 1) return false
      const current = getSessionDigest(db, id)
      if (current) {
        const context = current.context ?? emptyContext()
        delete context.compileError
        db.prepare('UPDATE session_digests SET contextJson=? WHERE sessionId=?').run(
          JSON.stringify(context),
          id,
        )
      }
      return true
    })
    if (!claimed) return reply.code(409).send({ error: 'Compile in progress' })
    startAsyncCompile(id, choice)
    return { state: 'ending', compilingIds: [...compiling.keys()] }
  })

  app.get('/api/sessions/digests', async (req) => {
    const q = (req.query as Record<string, string>)?.q
    return {
      digests: listSessionDigests(db, q),
      compilingIds: [...compiling.keys()],
    }
  })

  app.get('/api/sessions/status', async () => ({
    compilingIds: [...compiling.keys()],
  }))

  return {
    awaitCompiling,
    compilingIds: () => [...compiling.keys()],
    startAsyncCompile,
  }
}
