import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { createHash, randomUUID } from 'node:crypto'
import { studyDayKey, studyDayStartHour } from './reviews.ts'
import type { Effort, Provider, SessionDigest, SessionDigestSummary } from '../shared/chat.ts'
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
  compiledAt INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS session_digests_created ON session_digests(createdAt DESC);
`

export type NarrativeCompileInput = {
  sessionId: string
  day: string
  summary: SessionDigestSummary
  turns: { ordinal: number; userText: string; tutorText: string | null }[]
  parked: string[]
}

export type NarrativeCompileOutput = {
  title: string
  narrative: string
  openThreads: string[]
  nextCue: string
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
  state: 'ending' | 'ready' = 'ready',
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
          `SELECT o.outcome, o.help, o.failureMode
           FROM observations o
           JOIN assessments s ON s.id=o.assessmentId AND s.effective=1
           JOIN attempts a ON a.id=o.attemptId
           WHERE o.revision=0 AND a.blockId IN (${placeholders})`,
        )
        .all(...blockIds) as { outcome: string; help: string; failureMode: string | null }[])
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
      (sessionId, state, day, title, summaryJson, narrative, openThreads, nextCue, createdAt, compiledAt)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
  ).run(sessionId, state, day, title, JSON.stringify(summary), now, compiledAt)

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

export function parseNarrativeJson(raw: string): NarrativeCompileOutput | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>
    const title = clip(parsed.title, 70)
    const narrative = clip(parsed.narrative, 420)
    const nextCue = clip(parsed.nextCue, 220)
    const openThreads = Array.isArray(parsed.openThreads)
      ? parsed.openThreads
          .map((item) => clip(item, 180))
          .filter(Boolean)
          .slice(0, 4)
      : []
    if (!title || !narrative) return null
    return { title, narrative, openThreads, nextCue }
  } catch {
    return null
  }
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
    const prompt = [
      'Compile a concise, evidence-grounded handoff for this closed Manta math study session.',
      'Return ONLY valid JSON with keys: "title" (3-6 words, no quotes), "narrative" (1-3 crisp sentences of recorded work only; NEVER claim mastery), "openThreads" (array of 0-3 short strings describing concrete friction, misconceptions, or unfinished work), "nextCue" (1 short sentence telling the next session Orchestrator what to focus on first).',
      `Session day: ${input.day}`,
      `Deterministic summary: ${JSON.stringify(input.summary)}`,
      input.parked.length ? `Unresolved parked questions: ${JSON.stringify(input.parked)}` : '',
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
    return parseNarrativeJson(text)
  }

  function startAsyncCompile(
    sessionId: string,
    choice: { provider: Provider; model: string; effort: Effort },
  ) {
    const compiler = opts.compileNarrative ?? defaultCompileNarrative
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 25000)

    const job = (async () => {
      try {
        const digest = getSessionDigest(db, sessionId)
        if (!digest) return
        const turns = db
          .prepare(
            "SELECT ordinal, userText, tutorText FROM turns WHERE blockId=? AND status='complete' ORDER BY ordinal",
          )
          .all(sessionId) as { ordinal: number; userText: string; tutorText: string | null }[]
        const out = await compiler(
          {
            sessionId,
            day: digest.day,
            summary: digest.summary,
            turns,
            parked: digest.summary.parkedQuestions,
          },
          choice,
          controller.signal,
        )
        const now = clock()
        atomic(() => {
          const current = getSessionDigest(db, sessionId)
          if (!current) return
          if (out) {
            db.prepare(
              `UPDATE session_digests
               SET state='ready', title=?, narrative=?, openThreads=?, nextCue=?, compiledAt=?
               WHERE sessionId=?`,
            ).run(
              out.title,
              out.narrative,
              JSON.stringify(out.openThreads),
              out.nextCue || null,
              now,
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
          } else {
            db.prepare("UPDATE session_digests SET state='ready', compiledAt=? WHERE sessionId=?").run(
              now,
              sessionId,
            )
          }
        })
      } catch {
        atomic(() => {
          db.prepare("UPDATE session_digests SET state='failed', compiledAt=? WHERE sessionId=?").run(
            clock(),
            sessionId,
          )
        })
      } finally {
        clearTimeout(timer)
        compiling.delete(sessionId)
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

  app.post('/api/sessions/start', async (req) => {
    const b = ((req.body ?? {}) as Record<string, unknown>)
    const newId =
      typeof b.id === 'string' && /^[\w-]{1,128}$/.test(b.id) ? b.id : randomUUID()
    const hasChoice =
      (b.provider === 'openai-codex' || b.provider === 'openrouter') &&
      typeof b.model === 'string' &&
      b.model.length > 0 &&
      (b.effort === 'low' || b.effort === 'medium' || b.effort === 'high')
    const choice = hasChoice
      ? {
          provider: b.provider as Provider,
          model: b.model as string,
          effort: b.effort as Effort,
        }
      : undefined
    const canRunLlm =
      !!choice &&
      (!!opts.compileNarrative ||
        (!!opts.models &&
          !!opts.run &&
          !!opts.models.getModel(choice.provider, choice.model) &&
          !!(await opts.models.checkAuth(choice.provider))))

    const result = atomic(() => {
      const now = clock()
      // Flush active timer on any active block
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
        if (hasTurns || hasChildren) {
          // Only run async LLM compile on the most recent non-empty session; older legacy paused ones close deterministically
          const queueLlm = canRunLlm && toCompile.length === 0
          compileDeterministicSession(db, session.id, now, queueLlm ? 'ending' : 'ready')
          if (queueLlm) toCompile.push(session.id)
        }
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
