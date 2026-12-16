import type { DatabaseSync } from 'node:sqlite'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { allSchedules } from './reviews.ts'

// M10d history recall: FTS5 over past blocks/turns/observations, mirrored on
// search_files/read_pages. The caller (chat.ts) withholds these tools from cold
// attempts, Scratch and demo turns. Results are pointers plus short snippets;
// read_block fetches the exact exchange on demand.

export type HistoryHit = {
  blockId: string
  refId: string
  kind: string
  ordinal: number | null
  snippet: string
  createdAt: number
}

function termsOf(query: string) {
  return query
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((t) => t.length > 0)
    .slice(0, 16)
}

const validId = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 1 && v.length <= 128 && !v.includes('\0')

export function makeHistory(db: DatabaseSync, fts: boolean) {
  function searchHistory(args: { query: unknown; courseId?: unknown; limit?: unknown }) {
    if (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 500)
      return { error: 'invalid-query', hits: [] as HistoryHit[] }
    const courseId = typeof args.courseId === 'string' && args.courseId ? args.courseId : null
    if (courseId && !db.prepare('SELECT 1 FROM courses WHERE id=?').get(courseId))
      return { error: 'unknown-course', hits: [] as HistoryHit[] }
    const terms = termsOf(args.query)
    const cap = Math.min(Math.max(typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.floor(args.limit) : 10, 1), 20)
    const courseClause = courseId
      ? `AND (h.targetId IN (SELECT id FROM targets WHERE courseId=?)
           OR h.blockId IN (SELECT blockId FROM card_links WHERE courseId=?)
           OR h.blockId IN (SELECT a.blockId FROM attempts a
             JOIN json_each(a.intended) j JOIN targets t ON t.id=j.value WHERE t.courseId=?))`
      : ''
    const courseParams = courseId ? [courseId, courseId, courseId] : []
    // read_block is addressed by ordinal, not the refId in the search index.
    const ordinal = `CASE WHEN h.kind='turn' THEN (SELECT ordinal FROM turns WHERE id=h.refId) END AS ordinal`
    const literal = args.query.trim()
    if (!terms.length || /[\p{Sm}_\\^]/u.test(literal)) {
      const hits=db.prepare(`SELECT h.blockId,h.refId,h.kind,${ordinal},substr(h.body,max(1,instr(lower(h.body),lower(?))-72),240) snippet,h.createdAt
        FROM history_fts h WHERE instr(lower(h.body),lower(?))>0 ${courseClause} ORDER BY h.createdAt DESC LIMIT ?`).all(literal,literal,...courseParams,cap) as HistoryHit[]
      if(hits.length || !terms.length || /[\p{Sm}_\\^]/u.test(literal)) return {hits}
    }
    if (fts) {
      const tokens = terms.map(t=>`"${t}"`)
      const find=db
          .prepare(
            `SELECT h.blockId AS blockId,h.refId AS refId,h.kind AS kind,${ordinal},
             snippet(history_fts,0,'<mark>','</mark>','…',16) AS snippet,h.createdAt AS createdAt
             FROM history_fts h WHERE history_fts MATCH ? ${courseClause}
             ORDER BY (instr(lower(h.body),lower(?))>0) DESC,bm25(history_fts) LIMIT ?`,
          )
      for(const match of new Set([tokens.join(' AND '),tokens.join(' OR '),tokens.map(t=>t+'*').join(' AND ')])) {
        const hits=find.all(match,...courseParams,literal,cap) as HistoryHit[]
        if(hits.length) return {hits}
      }
      return {hits:[] as HistoryHit[]}
    }
    const like = `%${terms[0].replaceAll('%', '\\%').replaceAll('_', '\\_')}%`
    return {
      hits: db
        .prepare(
          `SELECT h.blockId AS blockId,h.refId AS refId,h.kind AS kind,${ordinal},substr(h.body,1,240) AS snippet,h.createdAt AS createdAt
           FROM history_fts h WHERE h.body LIKE ? ESCAPE '\\' ${courseClause}
           ORDER BY h.createdAt DESC LIMIT ?`,
        )
        .all(like, ...courseParams, cap) as HistoryHit[],
    }
  }

  function readBlock(args: { blockId?: unknown; from?: unknown; to?: unknown }) {
    if (!validId(args.blockId)) return { error: 'invalid-block', turns: [] }
    const block = db
      .prepare('SELECT id,title,mode,problem,status FROM blocks WHERE id=?')
      .get(args.blockId)
    if (!block) return { error: 'unknown-block', turns: [] }
    const from = Math.max(1, typeof args.from === 'number' && Number.isFinite(args.from) ? Math.floor(args.from) : 1)
    const last = (
      db.prepare('SELECT max(ordinal) AS m FROM turns WHERE blockId=?').get(args.blockId) as {
        m: number | null
      }
    ).m
    if (last === null) return { block, turns: [] }
    const to = Math.min(
      last,
      Math.max(from, typeof args.to === 'number' && Number.isFinite(args.to) ? Math.floor(args.to) : from + 9),
      from + 49,
    )
    const turns = (
      db
        .prepare(
          "SELECT id,ordinal,intent,status,userText,tutorText FROM turns WHERE blockId=? AND status='complete' AND ordinal BETWEEN ? AND ? ORDER BY ordinal",
        )
        .all(args.blockId, from, to) as {
        id: string
        ordinal: number
        intent: string
        status: string
        userText: string
        tutorText: string | null
      }[]
    ).map((t) => ({
      id: t.id,
      ordinal: t.ordinal,
      intent: t.intent,
      status: t.status,
      userText: t.userText.slice(0, 2000),
      tutorText: t.tutorText?.slice(0, 2000) ?? null,
    }))
    return { block, from, to, turns }
  }

  function getTargetHistory(args: { targetId?: unknown }, forTutor = false) {
    if (!validId(args.targetId)) return { error: 'invalid-target' }
    const target = db.prepare(`SELECT * FROM targets WHERE id=? AND NOT EXISTS (SELECT 1 FROM files f WHERE f.id=targets.sourceFileId AND f.role='solutions')`).get(args.targetId)
    if (!target) return { error: 'unknown-target' }
    const attempts = db
      .prepare(
        `SELECT a.id,a.blockId,${forTutor ? 'substr(a.promptAsShown,1,300)' : 'a.promptAsShown'} AS promptAsShown,a.submittedAt,a.mode,a.assessmentStatus FROM attempts a
         JOIN json_each(a.intended) j ON j.value=? JOIN turns t ON t.id=a.id
         ${forTutor ? "WHERE t.status='complete' ORDER BY a.submittedAt DESC,a.id DESC LIMIT 10" : 'ORDER BY a.submittedAt,a.id'}`,
      )
      .all(args.targetId)
    const observations = db
      .prepare(
        `SELECT o.id,o.attemptId,a.blockId,o.revision,o.sourceRef,o.outcome,o.help,o.failureMode,o.reason,o.createdAt
         FROM observations o JOIN assessments s ON s.id=o.assessmentId AND s.effective=1
         JOIN attempts a ON a.id=o.attemptId WHERE o.targetId=?
         ${forTutor ? 'ORDER BY a.submittedAt DESC,o.attemptId DESC,o.revision DESC LIMIT 10' : 'ORDER BY a.submittedAt,o.attemptId,o.revision'}`,
      )
      .all(args.targetId)
    return { target, attempts, observations, schedule: allSchedules(db).get(args.targetId) ?? null }
  }

  return { searchHistory, readBlock, getTargetHistory }
}

const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  details: {},
})

export function makeHistoryTools(db: DatabaseSync, fts: boolean): AgentTool[] {
  const history = makeHistory(db, fts)
  return [
    {
      name: 'search_history',
      label: 'Search past study',
      description:
        'Search past study blocks, turns and graded observations by keywords (optionally within one course). For a turn hit, call read_block with its blockId and from=to=ordinal to read just that exchange.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Keywords to search past study work for.' },
          courseId: { type: 'string', description: 'Optional course ID; omit to search all study.' },
          limit: { type: 'number', description: 'Optional maximum hits (1-20, default 10).' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      execute: async (_id: string, params: unknown) => {
        const p = params as Record<string, unknown>
        const result = history.searchHistory({
          query: p.query,
          ...(typeof p.courseId === 'string' && p.courseId ? { courseId: p.courseId } : {}),
          ...(typeof p.limit === 'number' ? { limit: p.limit } : {}),
        })
        return result.error
          ? { content: [{ type: 'text' as const, text: `search_history failed: ${result.error}` }], details: { error: result.error }, isError: true }
          : text(result)
      },
    } satisfies AgentTool,
    {
      name: 'read_block',
      label: 'Read a past block',
      description:
        'Read completed text exchanges by blockId and ordinal range. Use a narrow range around a search hit. Up to 50 turns, first 2000 characters per speaker; no images or tool artifacts.',
      parameters: {
        type: 'object',
        properties: {
          blockId: { type: 'string' },
          from: { type: 'number', description: 'First turn ordinal (1-based, default 1).' },
          to: { type: 'number', description: 'Last turn ordinal (default from+9).' },
        },
        required: ['blockId'],
        additionalProperties: false,
      },
      execute: async (_id: string, params: unknown) => {
        const p = params as Record<string, unknown>
        const result = history.readBlock(p)
        return 'error' in result
          ? { content: [{ type: 'text' as const, text: `read_block failed: ${result.error}` }], details: { error: result.error }, isError: true }
          : text(result)
      },
    } satisfies AgentTool,
    {
      name: 'get_target_history',
      label: 'Target history',
      description:
        'Show the latest 10 completed attempts and latest 10 effective observations for one target, plus the review schedule.',
      parameters: {
        type: 'object',
        properties: { targetId: { type: 'string' } },
        required: ['targetId'],
        additionalProperties: false,
      },
      execute: async (_id: string, params: unknown) => {
        const p = params as Record<string, unknown>
        const result = history.getTargetHistory(p, true)
        return 'error' in result
          ? { content: [{ type: 'text' as const, text: `get_target_history failed: ${result.error}` }], details: { error: result.error }, isError: true }
          : text(result)
      },
    } satisfies AgentTool,
  ]
}
