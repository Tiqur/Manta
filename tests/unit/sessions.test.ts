import { describe, expect, it } from 'vitest'
import Fastify from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerLibrary } from '../../src/server/library.ts'
import { registerSessions, parseNarrativeJson } from '../../src/server/sessions.ts'
import { buildSemesterDossier } from '../../src/server/dossier.ts'
import { makeHistory } from '../../src/server/history.ts'
import { isSubmission, isToolArtifact } from '../../src/shared/chat.ts'

function setup(
  compileNarrative?: NonNullable<Parameters<typeof registerSessions>[5]>['compileNarrative'],
) {
  const dir = mkdtempSync(join(tmpdir(), 'manta-sessions-'))
  let now = Date.UTC(2026, 11, 14, 20, 0, 0)
  const app = Fastify()
  const store = registerStudy(app, dir, () => now)
  registerLibrary(app, dir, store)
  const sessions = registerSessions(app, store.db, store.clock, store.atomic, store.workspace, {
    compileNarrative,
  })
  return {
    app,
    store,
    sessions,
    dir,
    advance(ms: number) {
      now += ms
    },
    async cleanup() {
      await app.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

describe('session orchestration, lifecycle & nested Session Plan', () => {
  it('closes open orchestrator sessions deterministically, discards empty ones, and indexes digests into history_fts', async () => {
    const ctx = setup()
    try {
      // 1. Create an active session with a completed turn and a child study card
      const s1Res = await ctx.app.inject({
        method: 'POST',
        url: '/api/blocks',
        payload: {
          id: 'sess-1',
          title: 'Study session',
          mode: 'learn',
          problem: '',
          draft: '',
        },
      })
      expect(s1Res.statusCode).toBe(200)

      ctx.store.db
        .prepare(
          "INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt) VALUES(?,?,1,?,?,'message','complete',?)",
        )
        .run('t-1', 'sess-1', 'Help me review eigenvalues', 'Let us start with 2x2 matrices.', ctx.store.clock())

      // Add a child study card block linked to sess-1
      ctx.store.db
        .prepare(
          "INSERT INTO blocks(id,title,mode,problem,draft,status,elapsedMs,updatedAt,creationHash) VALUES('card-1','Eigenvalues 2x2','practice','Find eigenvalues of [[2,1],[1,2]]','','finished',420000,?,'h1')",
        )
        .run(ctx.store.clock())
      ctx.store.db
        .prepare("INSERT INTO study_cards(blockId,parentId,afterOrdinal,kind) VALUES('card-1','sess-1',1,'problem')")
        .run()

      // Add a parked question in sess-1
      ctx.store.db
        .prepare("INSERT INTO parked(id,blockId,question,createdAt) VALUES('pk-1','sess-1','Why do similar matrices share eigenvalues?',?)")
        .run(ctx.store.clock())

      // Also create an empty paused legacy session that should be silently closed without creating a digest
      ctx.store.db
        .prepare(
          "INSERT INTO blocks(id,title,mode,problem,draft,status,updatedAt,creationHash) VALUES('sess-empty','Study session','learn','','','paused',?,'h-empty')",
        )
        .run(ctx.store.clock() - 1000)

      ctx.advance(60_000)

      // Start new session via POST /api/sessions/start
      const startRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/start',
        payload: { id: 'sess-2' },
      })
      expect(startRes.statusCode).toBe(200)
      const body = startRes.json()
      expect(body.endedSessionIds).toContain('sess-1')
      expect(body.endedSessionIds).toContain('sess-empty')
      expect(body.workspace.activeId).toBe('sess-2')

      // Empty session closed without a digest; non-empty sess-1 got a deterministic digest
      const digestsRes = await ctx.app.inject({
        method: 'GET',
        url: '/api/sessions/digests',
      })
      expect(digestsRes.statusCode).toBe(200)
      const { digests } = digestsRes.json()
      expect(digests).toHaveLength(1)
      expect(digests[0].sessionId).toBe('sess-1')
      expect(digests[0].state).toBe('ready')
      expect(digests[0].title).toBe('Eigenvalues 2x2')
      expect(digests[0].summary.childBlocks).toHaveLength(1)
      expect(digests[0].summary.parkedQuestions).toContain('Why do similar matrices share eigenvalues?')

      // Digest is searchable in history_fts
      const history = makeHistory(ctx.store.db, ctx.store.historyFts)
      const hits = history.searchHistory({ query: 'similar matrices' }).hits
      expect(hits.some((h) => h.kind === 'session' && h.blockId === 'sess-1')).toBe(true)

      // Search endpoint filters digests
      const searchRes = await ctx.app.inject({
        method: 'GET',
        url: '/api/sessions/digests?q=Eigenvalues',
      })
      expect(searchRes.json().digests).toHaveLength(1)
      const missRes = await ctx.app.inject({
        method: 'GET',
        url: '/api/sessions/digests?q=TopologyNonexistent',
      })
      expect(missRes.json().digests).toHaveLength(0)

      // GET /api/blocks/sess-1 returns sessionDigest for read-only view
      const viewRes = await ctx.app.inject({ method: 'GET', url: '/api/blocks/sess-1' })
      expect(viewRes.statusCode).toBe(200)
      expect(viewRes.json().sessionDigest.sessionId).toBe('sess-1')
    } finally {
      await ctx.cleanup()
    }
  })

  it('runs async LLM narrative compile, enforces awaitCompiling barrier, and surfaces handoff in dossier Priority signals', async () => {
    let releaseCompile!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseCompile = resolve
    })

    const ctx = setup(async () => {
      await gate
      return {
        title: 'Eigenvalues & Multiplicity',
        narrative: 'Worked through 2x2 eigenvalue setup; struggled on geometric multiplicity.',
        openThreads: ['Geometric vs algebraic multiplicity on defective matrices'],
        nextCue: 'Start with a 5-min Quick Check on eigenspace dimension.',
      }
    })

    try {
      await ctx.app.inject({
        method: 'POST',
        url: '/api/blocks',
        payload: { id: 'sess-a', title: 'Study session', mode: 'learn', problem: '', draft: '' },
      })
      ctx.store.db
        .prepare(
          "INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt) VALUES('ta-1','sess-a',1,'Eigenvalues help','Let us check multiplicity.','message','complete',?)",
        )
        .run(ctx.store.clock())

      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/start',
        payload: {
          id: 'sess-b',
          provider: 'openrouter',
          model: 'deepseek/deepseek-v4.1-flash-1214',
          effort: 'low',
        },
      })
      expect(res.statusCode).toBe(200)
      expect(res.json().compilingIds).toEqual(['sess-a'])

      // While compiling, DB state is 'ending'
      const midDigests = (await ctx.app.inject({ method: 'GET', url: '/api/sessions/digests' })).json().digests
      expect(midDigests[0].state).toBe('ending')

      // Start awaiting the barrier, then release the async compile
      const barrierPromise = ctx.sessions.awaitCompiling(5000)
      releaseCompile()
      await barrierPromise

      expect(ctx.sessions.compilingIds()).toEqual([])

      // Dossier now contains Priority signals + the freshly compiled Last session handoff
      const dossier = buildSemesterDossier(ctx.store.db, ctx.store.clock())
      expect(dossier).toContain('## Priority signals')
      expect(dossier).toContain('Last session handoff:')
      expect(dossier).toContain('Eigenvalues & Multiplicity')
      expect(dossier).toContain('Start with a 5-min Quick Check on eigenspace dimension.')
    } finally {
      await ctx.cleanup()
    }
  })

  it('awaitCompiling resolves promptly on abort instead of waiting out the timeout', async () => {
    let releaseCompile!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseCompile = resolve
    })
    const ctx = setup(async () => {
      await gate
      return {
        title: 'Gated Summary',
        narrative: 'Gated narrative.',
        openThreads: [],
        nextCue: 'Next.',
      }
    })

    try {
      await ctx.app.inject({
        method: 'POST',
        url: '/api/blocks',
        payload: { id: 'sess-gated', title: 'Study session', mode: 'learn', problem: '', draft: '' },
      })
      ctx.store.db
        .prepare(
          "INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt) VALUES('tg-1','sess-gated',1,'Help','Answer.','message','complete',?)",
        )
        .run(ctx.store.clock())
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/start',
        payload: {
          id: 'sess-next',
          provider: 'openrouter',
          model: 'deepseek/deepseek-v4.1-flash-1214',
          effort: 'low',
        },
      })
      expect(res.json().compilingIds).toEqual(['sess-gated'])

      const controller = new AbortController()
      const startedAt = Date.now()
      const barrier = ctx.sessions.awaitCompiling(25000, controller.signal)
      setTimeout(() => controller.abort(), 50)
      await barrier
      expect(Date.now() - startedAt).toBeLessThan(5000)
      expect(ctx.sessions.compilingIds()).toEqual(['sess-gated'])

      // Already-aborted signals return immediately too
      const aborted = new AbortController()
      aborted.abort()
      await ctx.sessions.awaitCompiling(25000, aborted.signal)

      releaseCompile()
      await ctx.sessions.awaitCompiling(5000)
      expect(ctx.sessions.compilingIds()).toEqual([])
    } finally {
      await ctx.cleanup()
    }
  })

  it('supports 1-level groupTitle nesting in Session Plan and validates planSession submissions', async () => {
    const ctx = setup()
    try {
      const addRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/today',
        payload: {
          action: 'add',
          title: 'Quick check: eigenvalue definition',
          groupTitle: 'Phase 1 · Eigenvalues',
          reason: 'Due review with prior recognition miss',
        },
      })
      expect(addRes.statusCode).toBe(200)

      const todayRes = await ctx.app.inject({ method: 'GET', url: '/api/today' })
      const task = todayRes.json().tasks[0]
      expect(task.groupTitle).toBe('Phase 1 · Eigenvalues')
      expect(task.reason).toBe('Due review with prior recognition miss')

      // Shared validators accept groupTitle in task-offer and planSession in Submission
      expect(
        isToolArtifact({
          type: 'task-offer',
          tasks: [{ title: 'Step 1', groupTitle: 'Phase 1', reason: 'Warmup' }],
        }),
      ).toBe(true)

      expect(
        isSubmission({
          provider: 'openrouter',
          model: 'deepseek/deepseek-v4.1-flash-1214',
          effort: 'high',
          blockId: 'b1',
          turnId: 't1',
          revision: 0,
          text: 'Plan my session',
          intent: 'message',
          planSession: { minutes: 45, energy: 'fresh' },
        }),
      ).toBe(true)

      expect(
        parseNarrativeJson(
          '```json\n{"title":"Limits Review","narrative":"Practiced factoring.","openThreads":["0/0 forms"],"nextCue":"Try conjugates"}\n```',
        ),
      ).toEqual({
        title: 'Limits Review',
        narrative: 'Practiced factoring.',
        openThreads: ['0/0 forms'],
        nextCue: 'Try conjugates',
      })
    } finally {
      await ctx.cleanup()
    }
  })

  it('exports and imports session digests and tasks.groupTitle with legacy defaults and validation', async () => {
    const a = setup()
    const b = setup()
    const c = setup()
    const d = setup()
    try {
      await a.app.inject({
        method: 'POST',
        url: '/api/blocks',
        payload: { id: 'exp-sess', title: 'Study session', mode: 'learn', problem: '', draft: '' },
      })
      a.store.db
        .prepare(
          "INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt) VALUES('exp-turn','exp-sess',1,'Worked eigenvalues','Nice work.','message','complete',?)",
        )
        .run(a.store.clock())
      await a.app.inject({
        method: 'POST',
        url: '/api/today',
        payload: {
          action: 'add',
          title: 'Review eigen-definitions',
          groupTitle: 'Phase 1 · Eigenvalues',
          deadline: '2026-12-20',
        },
      })
      const exportedTask = (await a.app.inject('/api/today')).json().tasks[0]
      const reorder = await a.app.inject({
        method: 'POST',
        url: '/api/today',
        payload: { action: 'reorder', ids: [exportedTask.id] },
      })
      expect(reorder.statusCode).toBe(200)
      const started = await a.app.inject({
        method: 'POST',
        url: '/api/sessions/start',
        payload: { id: 'exp-next' },
      })
      expect(started.statusCode).toBe(200)
      expect(started.json().workspace.sessionDigests[0].sessionId).toBe('exp-sess')

      const archive = (await a.app.inject('/api/export')).json()
      expect(archive.evidence.session_digests).toHaveLength(1)
      expect(archive.evidence.tasks[0].groupTitle).toBe('Phase 1 · Eigenvalues')
      expect(archive.evidence.tasks[0].position).toBe(0)

      const imported = await b.app.inject({ method: 'POST', url: '/api/import', payload: archive })
      expect(imported.statusCode, imported.body).toBe(200)
      const digests = (await b.app.inject('/api/sessions/digests')).json().digests
      expect(digests).toHaveLength(1)
      expect(digests[0]).toMatchObject({
        sessionId: 'exp-sess',
        state: 'ready',
        title: 'Worked eigenvalues',
      })
      expect(digests[0].summary.turnCount).toBe(1)
      const history = makeHistory(b.store.db, b.store.historyFts)
      expect(
        history.searchHistory({ query: 'eigenvalues' }).hits.some(
          (hit) => hit.kind === 'session' && hit.blockId === 'exp-sess',
        ),
      ).toBe(true)
      const tasks = (await b.app.inject('/api/today')).json().tasks
      expect(tasks).toHaveLength(1)
      expect(tasks[0]).toMatchObject({
        title: 'Review eigen-definitions',
        groupTitle: 'Phase 1 · Eigenvalues',
        deadline: '2026-12-20',
        position: 0,
      })
      const again = await b.app.inject({ method: 'POST', url: '/api/import', payload: archive })
      expect(again.statusCode).toBe(200)
      expect((await b.app.inject('/api/sessions/digests')).json().digests).toHaveLength(1)

      const legacy = structuredClone(archive)
      delete legacy.evidence.session_digests
      for (const task of legacy.evidence.tasks) {
        delete task.groupTitle
        delete task.position
      }
      const legacyImport = await c.app.inject({ method: 'POST', url: '/api/import', payload: legacy })
      expect(legacyImport.statusCode, legacyImport.body).toBe(200)
      expect((await c.app.inject('/api/sessions/digests')).json().digests).toEqual([])
      expect((await c.app.inject('/api/today')).json().tasks[0]).toMatchObject({
        title: 'Review eigen-definitions',
        groupTitle: null,
      })

      const tampered = structuredClone(archive)
      tampered.evidence.session_digests[0].state = 'broken'
      const rejected = await d.app.inject({ method: 'POST', url: '/api/import', payload: tampered })
      expect(rejected.statusCode).toBe(400)
      expect(d.store.db.prepare('SELECT count(*) AS n FROM session_digests').get()).toEqual({ n: 0 })
    } finally {
      await a.cleanup()
      await b.cleanup()
      await c.cleanup()
      await d.cleanup()
    }
  })

  it('edits Session Plan titles, groups and deadlines inline and persists task ordering', async () => {
    const ctx = setup()
    try {
      const add = async (title: string) =>
        ctx.app.inject({
          method: 'POST',
          url: '/api/today',
          payload: { action: 'add', title },
        })
      await add('First step')
      await add('Second step')
      await add('Third step')
      const initial = (await ctx.app.inject('/api/today')).json().tasks as {
        id: string
        title: string
        groupTitle?: string | null
        deadline: string | null
      }[]
      const [first, second, third] = initial
      expect(initial.map((t) => t.title)).toEqual(['First step', 'Second step', 'Third step'])

      const edited = await ctx.app.inject({
        method: 'POST',
        url: '/api/today',
        payload: {
          action: 'edit',
          id: first.id,
          title: 'First step revised',
          groupTitle: 'Phase 2 · Practice',
          deadline: '2026-12-24',
        },
      })
      expect(edited.statusCode).toBe(200)
      let tasks = (await ctx.app.inject('/api/today')).json().tasks
      expect(tasks.find((t: { id: string }) => t.id === first.id)).toMatchObject({
        title: 'First step revised',
        groupTitle: 'Phase 2 · Practice',
        deadline: '2026-12-24',
      })

      const cleared = await ctx.app.inject({
        method: 'POST',
        url: '/api/today',
        payload: { action: 'edit', id: second.id, groupTitle: '', deadline: null },
      })
      expect(cleared.statusCode).toBe(200)
      tasks = (await ctx.app.inject('/api/today')).json().tasks
      expect(tasks.find((t: { id: string }) => t.id === second.id)).toMatchObject({
        groupTitle: null,
        deadline: null,
      })

      for (const bad of [
        { action: 'edit', id: first.id, title: '   ' },
        { action: 'edit', id: first.id, deadline: '2026-02-31' },
        { action: 'edit', id: 'missing', title: 'Nope' },
        { action: 'reorder', ids: [first.id, second.id] },
        { action: 'reorder', ids: [first.id, first.id, third.id] },
      ]) {
        const res = await ctx.app.inject({ method: 'POST', url: '/api/today', payload: bad })
        expect(res.statusCode).toBe(400)
      }

      const reordered = await ctx.app.inject({
        method: 'POST',
        url: '/api/today',
        payload: { action: 'reorder', ids: [third.id, first.id, second.id] },
      })
      expect(reordered.statusCode).toBe(200)
      expect(
        ((await ctx.app.inject('/api/today')).json().tasks as { title: string }[]).map(
          (t) => t.title,
        ),
      ).toEqual(['Third step', 'First step revised', 'Second step'])
    } finally {
      await ctx.cleanup()
    }
  })
})
