import { describe, expect, it } from 'vitest'
import Fastify from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerLibrary } from '../../src/server/library.ts'
import {
  registerSessions,
  parseNarrativeJson,
  compileDeterministicSession,
  type NarrativeCompileInput,
  type NarrativeCompileOutput,
} from '../../src/server/sessions.ts'
import { buildSemesterDossier } from '../../src/server/dossier.ts'
import { makeHistory } from '../../src/server/history.ts'
import { isSubmission, isToolArtifact } from '../../src/shared/chat.ts'
import { pacing } from '../../src/shared/pacing.ts'
import { planningMemory } from '../../src/server/memory.ts'

it('expires notes and offers rollover at the local boundary without racing another tab or losing drafts',async()=>{
  const ctx=setup(undefined,{start:new Date(2026,2,8,4,59).getTime()})
  const {app,store}=ctx
  const post=(path:string,payload:object)=>app.inject({method:'POST',url:`/api/${path}`,payload})
  try {
    addBlock(ctx,'old','Old','active')
    addBlock(ctx,'legacy','Legacy','paused')
    addTurn(ctx,'old','t',1,'test','ok')
    const note=await post('study-memory',{revision:'',text:'temporary note',expiresOn:'2026-03-08'})
    expect(note.statusCode).toBe(200)
    expect(planningMemory(store.db,store.clock()).prompt).toContain('temporary note')
    expect(store.workspace().staleDay).toBeUndefined()
    ctx.advance(60000)
    expect(store.workspace().staleDay).toBe('2026-03-07')
    expect(planningMemory(store.db,store.clock()).prompt).not.toContain('temporary note')
    const restore={revision:(await app.inject('/api/study-memory')).json().revision,index:0,action:'restore'}
    expect((await post('study-memory',restore)).statusCode).toBe(400)
    expect((await post('study-memory',{...restore,expiresOn:'2026-03-10'})).json().entries[0].text).toBe('temporary note')
    store.db.exec("UPDATE blocks SET draft='unsent' WHERE id='old'")
    const roll={rollover:'old',revision:0}
    expect((await post('sessions/start',roll)).statusCode).toBe(409)
    expect(store.workspace().active?.draft).toBe('unsent')
    store.db.exec("UPDATE blocks SET draft='' WHERE id='old'")
    const tabs=await Promise.all([post('sessions/start',roll),post('sessions/start',roll)])
    expect(tabs.map(r=>r.statusCode).sort()).toEqual([200,409])
    expect(store.workspace().blocks.find(b=>b.id==='legacy')?.status).toBe('paused')
  } finally {await ctx.cleanup()}
})

it('stages three notes against one revision, rejects a fourth and preserves a concurrent edit',async()=>{
  const ctx=setup()
  try {
    const {store}=ctx
    const batch=planningMemory(store.db,store.clock(),'three separate facts')
    for (const text of ['one','two','three','four']) await batch.tool!.execute(text,{text})
    expect(batch.saved).toEqual(['one','two','three'])
    expect(planningMemory(store.db,store.clock()).prompt).not.toContain('three')
    await ctx.app.inject({method:'POST',url:'/api/study-memory',payload:{revision:'',text:'manual'}})
    expect(batch.commit).toThrow('Study memory changed')
    expect((await ctx.app.inject('/api/study-memory')).json().entries).toMatchObject([{text:'manual'}])
  } finally {await ctx.cleanup()}
})

it.each([15,45,120,480,720])('allocates %i minutes including breaks and adapts after a slow phase',minutes=>{
  const full=pacing(minutes,false)
  expect(full.phases.reduce((n,p)=>n+p.study+p.pause,0)).toBe(minutes)
  const later=pacing(minutes,false,65,true)
  expect(later.next).toBeLessThanOrEqual(Math.max(0,minutes-65))
  expect(later.steps).toBeLessThan(full.steps)
  if (minutes>60) expect(full.phases[0].pause).toBeGreaterThan(0)
})

function setup(
  compileNarrative?: NonNullable<Parameters<typeof registerSessions>[5]>['compileNarrative'],
  opts: { start?: number; compileTimeoutMs?: number } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'manta-sessions-'))
  let now = opts.start ?? Date.UTC(2026, 11, 14, 20, 0, 0)
  const app = Fastify()
  const store = registerStudy(app, dir, () => now)
  registerLibrary(app, dir, store)
  const sessions = registerSessions(app, store.db, store.clock, store.atomic, store.workspace, {
    compileNarrative,
    ...(opts.compileTimeoutMs ? { compileTimeoutMs: opts.compileTimeoutMs } : {}),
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

let fixtureId = 0
function addTarget(ctx: ReturnType<typeof setup>, id: string, kind = 'theorem') {
  ctx.store.db
    .prepare(
      "INSERT INTO targets(id,courseId,kind,title,action,countsWhen,createdAt) VALUES(?,NULL,?,?,?,?,?)",
    )
    .run(id, kind, `Target ${id}`, 'Prove it', 'Unaided work', ctx.store.clock())
}

function addBlock(
  ctx: ReturnType<typeof setup>,
  id: string,
  title: string,
  status: 'active' | 'paused' | 'finished',
  extra: { elapsedMs?: number; mode?: string } = {},
) {
  ctx.store.db
    .prepare(
      `INSERT INTO blocks(id,title,mode,problem,cardBrief,draft,status,elapsedMs,updatedAt,creationHash)
       VALUES(?,?,?,?,NULL,'',?,?,?,'fixture')`,
    )
    .run(
      id,
      title,
      extra.mode ?? 'learn',
      '',
      status,
      extra.elapsedMs ?? 0,
      ctx.store.clock(),
    )
}

function addChild(
  ctx: ReturnType<typeof setup>,
  id: string,
  parentId: string,
  title: string,
  status: 'paused' | 'finished',
  afterOrdinal: number,
  kind: 'lesson' | 'problem' | 'check' = 'problem',
  elapsedMs = 0,
  targets?: string[],
) {
  addBlock(ctx, id, title, status, { mode: 'practice', elapsedMs })
  ctx.store.db
    .prepare('INSERT INTO study_cards(blockId,parentId,afterOrdinal,kind) VALUES(?,?,?,?)')
    .run(id, parentId, afterOrdinal, kind)
  if (targets)
    ctx.store.db
      .prepare('INSERT INTO card_links(blockId,courseId,targetIds) VALUES(?,NULL,?)')
      .run(id, JSON.stringify(targets))
}

function addTurn(
  ctx: ReturnType<typeof setup>,
  blockId: string,
  id: string,
  ordinal: number,
  userText: string,
  tutorText: string | null,
  extra: { status?: 'complete' | 'pending' | 'stopped'; artifacts?: string } = {},
) {
  ctx.store.db
    .prepare(
      `INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt,artifacts)
       VALUES(?,?,?,?,?,'message',?,?,?)`,
    )
    .run(
      id,
      blockId,
      ordinal,
      userText,
      tutorText,
      extra.status ?? 'complete',
      ctx.store.clock(),
      extra.artifacts ?? null,
    )
}

it('links adapted work without copying draft or context and rejects duplicate guided continuations', async () => {
  const ctx = setup()
  const {app,store} = ctx
  const post = (payload: object) => app.inject({method:'POST',url:'/api/blocks',payload})
  try {
    addBlock(ctx,'old','Old','finished')
    addBlock(ctx,'new','New','active')
    addChild(ctx,'lesson','old','Old guided work','paused',0,'lesson')
    addChild(ctx,'solved','old','Old completed work','finished',0)
    store.db.exec("UPDATE blocks SET draft='private draft',problem='Original prompt',mode='learn' WHERE id='lesson'")
    addTurn(ctx,'lesson','original-turn',1,'original question','original answer')
    expect(store.workspace().studyQueue).toEqual([])
    const payload = {title:'New objective',problem:'New prompt',mode:'learn',cardKind:'lesson',parent:'new',parentRevision:0}
    const adapt = await post({...payload,id:'adapted',carryover:{action:'adapt',blockId:'solved'}})
    expect(adapt.statusCode, adapt.body).toBe(200)
    expect(adapt.json()).toMatchObject({problem:'New prompt',draft:''})
    expect(store.contextRows('adapted',false,store.clock()).history).toEqual([])
    await app.inject({method:'PATCH',url:'/api/blocks/adapted',payload:{action:'finish',revision:0}})
    const next = () => ({...payload,parentRevision:store.workspace().active?.revision,carryover:{action:'resume',blockId:'lesson'}})
    const request = {...next(),id:'continued'}
    const resume = await post(request)
    expect(resume.statusCode, resume.body).toBe(200)
    expect(resume.json()).toMatchObject({problem:'Original prompt',draft:'private draft',assistanceUsed:1})
    expect((await post(request)).statusCode).toBe(200)
    await app.inject({method:'PATCH',url:'/api/blocks/continued',payload:{action:'pause',revision:0}})
    expect((await post({...next(),id:'duplicate'})).statusCode).toBe(409)
    expect(store.db.prepare("SELECT parentId FROM study_cards WHERE blockId='lesson'").get()?.parentId).toBe('old')
  } finally { await ctx.cleanup() }
})

function observe(
  ctx: ReturnType<typeof setup>,
  row: {
    blockId: string
    turnId: string
    targetId: string
    outcome: 'correct' | 'partial' | 'missed' | 'unclear'
    help: 'independent' | 'assisted' | 'unknown'
    failureMode?: string | null
    attemptId?: string
    task?: { id: string; format?: 'written' | 'recall' }
  },
) {
  const suffix = ++fixtureId
  const attemptId = row.attemptId ?? row.turnId
  const assessmentId = `assess-${suffix}`
  ctx.store.db
    .prepare(
      `INSERT INTO attempts(id,blockId,promptAsShown,intended,submittedAt,mode,assessmentStatus)
       VALUES(?,?,?,?,?,'practice','assessed')`,
    )
    .run(attemptId, row.blockId, `prompt-${suffix}`, JSON.stringify([row.targetId]), ctx.store.clock())
  ctx.store.db
    .prepare('INSERT INTO attempt_work(turnId,attemptId,revision,files) VALUES(?,?,0,?)')
    .run(row.turnId, attemptId, '[]')
  ctx.store.db
    .prepare(
      `INSERT INTO assessments(id,attemptId,turnId,source,effective,supersedesId,note,createdAt)
       VALUES(?,?,?,'tutor',1,NULL,NULL,?)`,
    )
    .run(assessmentId, attemptId, row.turnId, ctx.store.clock())
  ctx.store.db
    .prepare(
      `INSERT INTO observations(id,attemptId,assessmentId,targetId,revision,sourceRef,outcome,help,failureMode,reason,createdAt)
       VALUES(?,?,?,?,0,?,?,?,?,'Fixture verdict',?)`,
    )
    .run(
      `obs-${suffix}`,
      attemptId,
      assessmentId,
      row.targetId,
      `turn:${row.turnId}`,
      row.outcome,
      row.help,
      row.failureMode ?? null,
      ctx.store.clock(),
    )
  if (row.task)
    ctx.store.db
      .prepare('INSERT OR REPLACE INTO focus(blockId,taskId,format) VALUES(?,?,?)')
      .run(row.blockId, row.task.id, row.task.format ?? 'written')
}

describe('session orchestration, lifecycle & nested Session Plan', () => {
  it('reuses persistent task IDs, rejects stale agenda writes and does not partially accept a proposal', async()=>{
    const ctx=setup()
    const post=(url:string,payload:object)=>ctx.app.inject({method:'POST',url:`/api/${url}`,payload})
    const state=async()=>(await ctx.app.inject('/api/today')).json()
    try {
      await post('sessions/start',{id:'first-plan'})
      await post('today',{action:'add',title:'Retained task',mode:'practice'})
      const [{id}]=(await state()).plan
      await post('sessions/start',{id:'next-plan'})
      expect((await state()).plan).toEqual([])
      expect((await post('today',{action:'schedule',sessionId:'first-plan',id})).statusCode).toBe(409)
      expect((await post('today',{action:'accept-plan',sessionId:'next-plan',tasks:[{title:'Half a batch'},{title:'Bad ID',taskId:'missing'}]})).statusCode).toBe(400)
      expect((await state()).tasks).toHaveLength(1)
      expect((await post('today',{action:'accept-plan',sessionId:'next-plan',tasks:[{title:'Do not rewrite',taskId:id}]})).statusCode).toBe(200)
      expect((await state()).plan).toMatchObject([{id,title:'Retained task',mode:'practice'}])
      expect((await post('today',{action:'unschedule',sessionId:'next-plan',id})).statusCode).toBe(200)
      expect((await state()).unscheduled).toMatchObject([{id,title:'Retained task'}])
    } finally {await ctx.cleanup()}
  })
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
          mode: 'first-pass',
        },
      })
      expect(addRes.statusCode).toBe(200)

      const todayRes = await ctx.app.inject({ method: 'GET', url: '/api/today' })
      const task = todayRes.json().tasks[0]
      expect(task.groupTitle).toBe('Phase 1 · Eigenvalues')
      expect(task.reason).toBe('Due review with prior recognition miss')
      expect(task.mode).toBe('first-pass')

      // Shared validators accept groupTitle and mode in task-offer and planSession in Submission
      expect(
        isToolArtifact({
          type: 'task-offer',
          tasks: [{ title: 'Step 1', groupTitle: 'Phase 1', reason: 'Warmup', mode: 'practice' }],
        }),
      ).toBe(true)
      expect(
        isToolArtifact({
          type: 'task-offer',
          tasks: [{ title: 'Step 1', mode: 'cram' }],
        }),
      ).toBe(false)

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

      const attachments = Array.from({ length: 50 }, (_, i) => `upload-${i}`)
      const base = {
        provider: 'openrouter' as const,
        model: 'deepseek/deepseek-v4.1-flash-1214',
        effort: 'high' as const,
        blockId: 'b1',
        turnId: 't1',
        revision: 0,
        text: 'Attached files',
        intent: 'message' as const,
      }
      expect(isSubmission({ ...base, uploadIds: attachments })).toBe(true)
      expect(isSubmission({ ...base, uploadIds: [...attachments, 'upload-50'] })).toBe(false)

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
          mode: 'practice',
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
      expect(archive.evidence.tasks[0].mode).toBe('practice')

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
        mode: 'practice',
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
        delete task.mode
      }
      const legacyImport = await c.app.inject({ method: 'POST', url: '/api/import', payload: legacy })
      expect(legacyImport.statusCode, legacyImport.body).toBe(200)
      expect((await c.app.inject('/api/sessions/digests')).json().digests).toEqual([])
      expect((await c.app.inject('/api/today')).json().tasks[0]).toMatchObject({
        title: 'Review eigen-definitions',
        groupTitle: null,
        mode: null,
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
          mode: 'practice',
        },
      })
      expect(edited.statusCode).toBe(200)
      let tasks = (await ctx.app.inject('/api/today')).json().tasks
      expect(tasks.find((t: { id: string }) => t.id === first.id)).toMatchObject({
        title: 'First step revised',
        groupTitle: 'Phase 2 · Practice',
        deadline: '2026-12-24',
        mode: 'practice',
      })

      const cleared = await ctx.app.inject({
        method: 'POST',
        url: '/api/today',
        payload: { action: 'edit', id: second.id, groupTitle: '', deadline: null, mode: null },
      })
      expect(cleared.statusCode).toBe(200)
      tasks = (await ctx.app.inject('/api/today')).json().tasks
      expect(tasks.find((t: { id: string }) => t.id === second.id)).toMatchObject({
        groupTitle: null,
        deadline: null,
        mode: null,
      })

      for (const bad of [
        { action: 'edit', id: first.id, title: '   ' },
        { action: 'edit', id: first.id, deadline: '2026-02-31' },
        { action: 'edit', id: first.id, mode: 'cram' },
        { action: 'add', title: 'Bad mode task', mode: 'cram' },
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

  it('captures child-block friction, task snapshot, and bounded narrative inputs at close', async () => {
    const calls: NarrativeCompileInput[] = []
    const ctx = setup(async (input) => {
      calls.push(input)
      return {
        title: 'Uniform Convergence Review',
        narrative: 'Worked through uniform vs pointwise convergence; quantifiers remain unresolved.',
        openThreads: [
          {
            text: 'Quantifier order in uniform convergence is still unresolved',
            blockId: 'card-paused',
            turnId: 'child-paused-t2',
            ordinal: 2,
            targetId: 'tgt-conv',
          },
          {
            text: 'Invented source should be dropped',
            blockId: 'ghost-block',
            turnId: 'ghost-turn',
            targetId: 'ghost-target',
          },
        ] as unknown as string[],
        nextCue: 'Finish the uniform convergence proof quantifiers.',
      }
    })
    try {
      for (const id of ['tgt-conv', 'tgt-done', 'tgt-open', 'tgt-other', 'tgt-routine'])
        addTarget(ctx, id)

      addBlock(ctx, 'sess-mp1', 'Study session', 'active')
      addTurn(ctx, 'sess-mp1', 'parent-t1', 1, 'Start eigenvalues', 'Let us map the plan.')

      // Paused child with two completed exchanges plus excluded incomplete work.
      addChild(
        ctx,
        'card-paused',
        'sess-mp1',
        'Uniform vs pointwise convergence',
        'paused',
        1,
        'problem',
        2_400_000,
        ['tgt-conv'],
      )
      addTurn(
        ctx,
        'card-paused',
        'child-paused-t1',
        1,
        'I need a proof strategy for the quantifiers ' + 'a'.repeat(400),
        'Check the order: for every epsilon there exists N first. ' + 'b'.repeat(400),
      )
      addTurn(
        ctx,
        'card-paused',
        'child-paused-t2',
        2,
        'I think one N works for all x, so the quantifiers never matter. ' + 'c'.repeat(400),
        'The quantifiers differ; uniform convergence needs one N for all x. ' + 'd'.repeat(400),
      )
      addTurn(ctx, 'card-paused', 'child-paused-draft', 3, 'draft-only-secret', null, {
        status: 'pending',
      })
      addTurn(ctx, 'card-paused', 'child-paused-stopped', 4, 'stopped-secret', null, {
        status: 'stopped',
      })
      observe(ctx, {
        blockId: 'card-paused',
        turnId: 'child-paused-t2',
        targetId: 'tgt-conv',
        outcome: 'missed',
        help: 'independent',
        failureMode: 'proof_gap',
      })

      // Finished child carrying a wrap debrief and credited task completion.
      addChild(
        ctx,
        'card-wrap',
        'sess-mp1',
        'Convergence debrief',
        'finished',
        2,
        'problem',
        1_200_000,
        ['tgt-done'],
      )
      addTurn(ctx, 'card-wrap', 'wrap-t1', 1, 'Finished the debrief', 'You checked the limit steps.', {
        artifacts: JSON.stringify([
          { type: 'study-step', kind: 'wrap', text: 'Wrap debrief: the epsilon placement is still shaky.' },
        ]),
      })
      observe(ctx, {
        blockId: 'card-wrap',
        turnId: 'wrap-t1',
        targetId: 'tgt-done',
        outcome: 'correct',
        help: 'independent',
      })

      // Many routine siblings should never push unresolved work out of the budget.
      for (let i = 0; i < 8; i++)
        addChild(
          ctx,
          `routine-${i}`,
          'sess-mp1',
          `Routine drill ${i}`,
          'finished',
          3 + i,
          'problem',
          60_000,
          ['tgt-routine'],
        )

      // Another session's completed task must not be attributed to this session.
      addBlock(ctx, 'other-session', 'Older session', 'finished')
      addTurn(ctx, 'other-session', 'other-t1', 1, 'Worked elsewhere', 'Recorded.')
      observe(ctx, {
        blockId: 'other-session',
        turnId: 'other-t1',
        targetId: 'tgt-other',
        outcome: 'correct',
        help: 'independent',
      })

      const addTask = async (payload: Record<string, unknown>) => {
        const res = await ctx.app.inject({ method: 'POST', url: '/api/today', payload })
        expect(res.statusCode, res.body).toBe(200)
      }
      await addTask({ action: 'add', title: 'Draft task', targetId: 'tgt-done', groupTitle: 'Phase 1 · Convergence' })
      await addTask({ action: 'add', title: 'Open convergence task', targetId: 'tgt-open', groupTitle: 'Phase 2 · Practice' })
      await addTask({ action: 'add', title: 'Other session task', targetId: 'tgt-other', groupTitle: 'Phase 1 · Convergence' })
      for (let i = 0; i < 11; i++) {
        const long = i === 0 ? `Open task ${i} ${'x'.repeat(130)}` : `Open task ${i}`
        await addTask({ action: 'add', title: long })
      }
      for (let i = 0; i < 9; i++) await addTask({ action: 'add', title: `Done task ${i}` })
      const tasks = (await ctx.app.inject('/api/today')).json().tasks as {
        id: string
        title: string
        targetId: string | null
        groupTitle?: string | null
      }[]
      const doneTask = tasks.find((task) => task.targetId === 'tgt-done')!
      const openTask = tasks.find((task) => task.targetId === 'tgt-open')!
      const otherTask = tasks.find((task) => task.targetId === 'tgt-other')!
      for (const task of tasks.filter(
        (task) => !task.targetId && task.title.startsWith('Done task'),
      )) {
        // Standalone manual tasks complete day-level but belong to no session.
        ctx.store.db.prepare('UPDATE tasks SET done=1 WHERE id=?').run(task.id)
      }
      // Credit tgt-done inside the closing session's child block.
      ctx.store.db.prepare('INSERT INTO focus(blockId,taskId,format) VALUES(?,?,?)').run('card-wrap', doneTask.id, 'written')
      ctx.store.db.prepare('INSERT INTO focus(blockId,taskId,format) VALUES(?,?,?)').run('other-session', otherTask.id, 'written')

      const start = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/start',
        payload: {
          id: 'sess-mp1-next',
          provider: 'openrouter',
          model: 'test-model',
          effort: 'low',
        },
      })
      expect(start.statusCode, start.body).toBe(200)
      expect(start.json().compilingIds).toEqual(['sess-mp1'])
      await ctx.sessions.awaitCompiling(5000)
      expect(calls).toHaveLength(1)

      const input = calls[0]
      expect(input.turns).toHaveLength(1)
      expect(input.turns[0].turnId).toBe('parent-t1')
      expect(input.highlights.length).toBeLessThanOrEqual(6)
      expect(input.highlights.length + input.omittedHighlights).toBe(10)
      expect(JSON.stringify(input.highlights).length).toBeLessThanOrEqual(2500)

      const paused = input.highlights.find((highlight) => highlight.blockId === 'card-paused')
      expect(paused).toBeDefined()
      expect(paused).toMatchObject({
        kind: 'problem',
        status: 'paused',
        outcome: 'missed',
        targetIds: ['tgt-conv'],
        wrap: null,
      })
      expect(paused!.failureModes).toContain('proof_gap(1)')
      expect(paused!.exchanges).toHaveLength(2)
      expect(paused!.exchanges.map((exchange) => exchange.ordinal)).toEqual([1, 2])
      expect(paused!.exchanges[1].learner).toContain('quantifiers')
      expect(paused!.exchanges[1].learner.length).toBeLessThanOrEqual(300)
      expect(paused!.exchanges[1].tutor.length).toBeLessThanOrEqual(300)
      expect(paused!.exchanges.every((exchange) => exchange.hash?.length === 64)).toBe(true)

      const debrief = input.highlights.find((highlight) => highlight.blockId === 'card-wrap')
      expect(debrief).toBeDefined()
      expect(debrief!.wrap).toContain('epsilon placement')
      expect(debrief!.exchanges).toEqual([])
      expect(debrief!.measured).toMatchObject({ elapsedMs: 1_200_000, measuredTime: true })

      const serialized = JSON.stringify(input)
      expect(serialized).not.toContain('draft-only-secret')
      expect(serialized).not.toContain('stopped-secret')
      expect(serialized).not.toContain('ghost-block')

      const snapshot = input.summary.tasks!
      expect(snapshot.day).toBe(calls[0].day)
      expect(snapshot.open).toHaveLength(10)
      expect(snapshot.omittedOpen).toBeGreaterThan(0)
      expect(snapshot.complete).toHaveLength(10)
      expect(snapshot.omittedComplete).toBeGreaterThan(0)
      expect(snapshot.open.every((task) => task.title.length <= 100)).toBe(true)
      expect(snapshot.complete.every((task) => task.title.length <= 100)).toBe(true)
      expect(snapshot.open.find((task) => task.id === openTask.id)).toMatchObject({
        title: 'Target tgt-open',
        group: 'Phase 2 · Practice',
        complete: false,
      })
      expect(snapshot.complete.find((task) => task.id === doneTask.id)).toMatchObject({
        title: 'Target tgt-done',
        group: 'Phase 1 · Convergence',
        completedHere: true,
      })
      expect(snapshot.complete.find((task) => task.id === otherTask.id)).toMatchObject({
        completedHere: false,
      })

      const digest = (await ctx.app.inject(`/api/blocks/sess-mp1`)).json().sessionDigest
      expect(digest.state).toBe('ready')
      expect(digest.title).toBe('Uniform Convergence Review')
      expect(digest.openThreads[0]).toBe(
        'Quantifier order in uniform convergence is still unresolved',
      )
      expect(digest.context.threadSources[0]).toMatchObject({
        blockId: 'card-paused',
        turnId: 'child-paused-t2',
        ordinal: 2,
        targetId: 'tgt-conv',
      })
      expect(digest.context.threadSources[1]).toBeNull()
      expect(JSON.stringify(digest.summary)).not.toContain('quantifiers never matter')
    } finally {
      await ctx.cleanup()
    }
  })

  it('retries reuse the close-time task snapshot and selected sources across the 05:00 boundary', async () => {
    let now = new Date(2026, 11, 15, 4, 50, 0).getTime()
    const calls: NarrativeCompileInput[] = []
    let mode: 'fail' | 'ok' = 'fail'
    const ctx = setup(
      async (input) => {
        calls.push(input)
        if (mode === 'fail') return null
        return {
          title: 'Uniform Convergence Retry',
          narrative: 'Retry narrative from the saved snapshot.',
          openThreads: ['Quantifier issue from the saved exchange'],
          nextCue: 'Return to uniform convergence.',
        }
      },
      { start: now },
    )
    try {
      addTarget(ctx, 'tgt-uniform')
      addBlock(ctx, 'sess-retry', 'Study session', 'active')
      addTurn(ctx, 'sess-retry', 'retry-parent-t1', 1, 'Help with convergence', 'Let us start.')
      addChild(
        ctx,
        'card-retry',
        'sess-retry',
        'Uniform convergence proof',
        'paused',
        1,
        'problem',
        1_200_000,
        ['tgt-uniform'],
      )
      addTurn(ctx, 'card-retry', 'retry-t1', 1, 'Old learner line', 'Old tutor line')
      addTurn(ctx, 'card-retry', 'retry-t2', 2, 'Old stuck line', 'Old hint line')
      observe(ctx, {
        blockId: 'card-retry',
        turnId: 'retry-t2',
        targetId: 'tgt-uniform',
        outcome: 'correct',
        help: 'assisted',
        failureMode: 'recognition',
      })
      const added = await ctx.app.inject({
        method: 'POST',
        url: '/api/today',
        payload: { action: 'add', title: 'Carryover task before close', groupTitle: 'Phase 1' },
      })
      expect(added.statusCode).toBe(200)
      const originalTask = ((await ctx.app.inject('/api/today')).json().tasks as { id: string }[])[0]
      expect(originalTask).toBeDefined()

      // Cross the 5 AM study-day boundary before closing.
      const closeAt = new Date(2026, 11, 15, 5, 15, 0).getTime()
      ctx.advance(closeAt - now)
      const choice = { provider: 'openrouter', model: 'm', effort: 'low' }
      const start = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/start',
        payload: { id: 'sess-retry-next', ...choice },
      })
      expect(start.statusCode, start.body).toBe(200)
      await ctx.sessions.awaitCompiling(5000)
      expect(calls).toHaveLength(1)
      let digest = (await ctx.app.inject('/api/blocks/sess-retry')).json().sessionDigest
      expect(digest.state).toBe('failed')
      expect(digest.day).toBe('2026-12-15')
      expect(digest.summary.tasks).toMatchObject({ day: '2026-12-15' })
      expect(digest.summary.tasks.open).toContainEqual(
        expect.objectContaining({
          id: originalTask.id,
          title: 'Carryover task before close',
        }),
      )
      expect(digest.context.compileError).toBe('invalid')

      // Mutate tasks after close: the retry must keep the historical snapshot.
      await ctx.app.inject({
        method: 'POST',
        url: '/api/today',
        payload: {
          action: 'edit',
          id: originalTask.id,
          title: 'Changed after close',
          groupTitle: 'Changed group',
        },
      })
      await ctx.app.inject({
        method: 'POST',
        url: '/api/today',
        payload: { action: 'add', title: 'Brand new task after close' },
      })

      // Resume the child, add newer work, and edit an exchange that was captured.
      ctx.store.db
        .prepare("UPDATE blocks SET status='paused' WHERE id='sess-retry-next'")
        .run()
      ctx.store.db.prepare("UPDATE blocks SET status='active' WHERE id='card-retry'").run()
      addTurn(ctx, 'card-retry', 'retry-t3', 3, 'newer-after-close-secret', 'newer-after-close tutor')
      ctx.store.db
        .prepare("UPDATE turns SET userText='edited-away-secret', tutorText='edited-away tutor' WHERE id='retry-t2'")
        .run()

      mode = 'ok'
      const retry = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/sess-retry/recompile',
        payload: choice,
      })
      expect(retry.statusCode, retry.body).toBe(200)
      expect(retry.json().state).toBe('ending')
      await ctx.sessions.awaitCompiling(5000)
      expect(calls).toHaveLength(2)

      const first = calls[0]
      const second = calls[1]
      expect(second.summary.tasks).toEqual(first.summary.tasks)
      expect(second.summary.tasks!.open).toContainEqual(
        expect.objectContaining({
          id: originalTask.id,
          title: 'Carryover task before close',
          group: 'Phase 1',
        }),
      )
      expect(JSON.stringify(second.summary.tasks)).not.toContain('Changed after close')
      expect(JSON.stringify(second.summary.tasks)).not.toContain('Brand new task')

      const highlight = second.highlights.find((item) => item.blockId === 'card-retry')!
      expect(highlight.sourceUnavailable).toBe(true)
      expect(highlight.exchanges).toHaveLength(1)
      expect(highlight.exchanges[0].turnId).toBe('retry-t1')
      const serialized = JSON.stringify(second)
      expect(serialized).not.toContain('edited-away-secret')
      expect(serialized).not.toContain('newer-after-close-secret')
      expect(serialized).not.toContain('retry-t3')

      digest = (await ctx.app.inject('/api/blocks/sess-retry')).json().sessionDigest
      expect(digest.state).toBe('ready')
      expect(digest.narrative).toBe('Retry narrative from the saved snapshot.')
      expect(digest.summary.tasks.open).toContainEqual(
        expect.objectContaining({ id: originalTask.id, title: 'Carryover task before close' }),
      )
      // Recompile never moves the active block or mutates tasks.
      const workspace = (await ctx.app.inject('/api/workspace')).json()
      expect(workspace.activeId).toBe('card-retry')
      const today = (await ctx.app.inject('/api/today')).json().tasks as { title: string }[]
      expect(today.map((task) => task.title)).toContain('Changed after close')
    } finally {
      await ctx.cleanup()
    }
  })

  it('retrying an older failed digest never makes it the latest handoff', async () => {
    const calls: NarrativeCompileInput[] = []
    let call = 0
    const ctx = setup(async (input) => {
      calls.push(input)
      call += 1
      if (call === 1) return null
      return {
        title: call === 2 ? 'Newer Session' : 'Older Retry',
        narrative: call === 2 ? 'Newer narrative.' : 'Older retry narrative.',
        openThreads: [],
        nextCue: 'Continue.',
      }
    })
    try {
      const choice = { provider: 'openrouter', model: 'm', effort: 'low' }
      addBlock(ctx, 'older-sess', 'Study session', 'active')
      addTurn(ctx, 'older-sess', 'older-t1', 1, 'older work', 'older reply')
      let res = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/start',
        payload: { id: 'mid-sess', ...choice },
      })
      expect(res.statusCode, res.body).toBe(200)
      await ctx.sessions.awaitCompiling(5000)
      expect((await ctx.app.inject('/api/blocks/older-sess')).json().sessionDigest.state).toBe('failed')

      addTurn(ctx, 'mid-sess', 'mid-t1', 1, 'newer work', 'newer reply')
      ctx.advance(1000)
      res = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/start',
        payload: { id: 'latest-sess', ...choice },
      })
      expect(res.statusCode, res.body).toBe(200)
      await ctx.sessions.awaitCompiling(5000)
      expect(calls).toHaveLength(2)

      ctx.advance(1000)
      res = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/older-sess/recompile',
        payload: choice,
      })
      expect(res.statusCode, res.body).toBe(200)
      await ctx.sessions.awaitCompiling(5000)
      expect(calls).toHaveLength(3)

      const digests = (await ctx.app.inject('/api/sessions/digests')).json().digests as {
        sessionId: string
        state: string
        title: string
      }[]
      expect(digests.map((item) => item.sessionId).slice(0, 2)).toEqual(['mid-sess', 'older-sess'])
      expect(digests.find((item) => item.sessionId === 'older-sess')).toMatchObject({
        state: 'ready',
        title: 'Older Retry',
      })
      const dossier = buildSemesterDossier(ctx.store.db, ctx.store.clock())
      expect(dossier).toContain('Newer Session')
      expect(dossier).toContain('Older Retry')
      expect(dossier).toMatch(/Last session handoff: .*Newer Session/)
      expect(dossier).not.toMatch(/Last session handoff: .*Older Retry/)
    } finally {
      await ctx.cleanup()
    }
  })

  it('accepts fenced narrative JSON with commentary and rejects malformed or ambiguous output', () => {
    const out = parseNarrativeJson(
      'Here is the handoff:\n```json\n' +
        JSON.stringify({
          title: 'Fenced Handoff',
          narrative: 'Fenced narrative.',
          openThreads: [
            { text: 'Valid thread', blockId: 'b-1', turnId: 't-2', targetId: 'tg-1' },
            { text: 'Untrusted refs', blockId: 'evil', turnId: 'ghost', targetId: 'bad' },
          ],
          nextCue: 'Next cue.',
        }) +
        '\n```\nHope this helps.',
      { blockIds: ['b-1'], turnIds: ['t-2'], targetIds: ['tg-1'] },
    )
    expect(out).toMatchObject({
      title: 'Fenced Handoff',
      narrative: 'Fenced narrative.',
      openThreads: ['Valid thread', 'Untrusted refs'],
      nextCue: 'Next cue.',
    })
    expect(out!.threadSources).toEqual([
      { blockId: 'b-1', turnId: 't-2', targetId: 'tg-1' },
      null,
    ])

    expect(parseNarrativeJson('{not valid json')).toBeNull()
    expect(
      parseNarrativeJson(
        '```json\n{"title":"A","narrative":"A."}\n```\n```json\n{"title":"B","narrative":"B."}\n```',
      ),
    ).toBeNull()
    expect(
      parseNarrativeJson('{"title":123,"narrative":"N."}'),
    ).toBeNull()
    expect(
      parseNarrativeJson('{"title":"T","narrative":"N.","openThreads":"not an array"}'),
    ).toBeNull()
    expect(
      parseNarrativeJson('{"title":"T","narrative":"N."} {"title":"U","narrative":"U."}'),
    ).toBeNull()
  })

  it('distinguishes deterministic offline close from an unavailable requested compile', async () => {
    const ctx = setup()
    try {
      addBlock(ctx, 'offline-sess', 'Study session', 'active')
      addTurn(ctx, 'offline-sess', 'offline-t1', 1, 'Offline help', 'Recorded offline.')
      let res = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/start',
        payload: { id: 'offline-next' },
      })
      expect(res.statusCode, res.body).toBe(200)
      expect(res.json().compilingIds).toEqual([])
      await ctx.sessions.awaitCompiling(1000)
      let digest = (await ctx.app.inject('/api/blocks/offline-sess')).json().sessionDigest
      expect(digest.state).toBe('ready')
      expect(digest.narrative).toBeNull()
      expect(digest.context.compileError).toBeUndefined()
      expect(digest.summary.turnCount).toBe(1)

      // Requested compile with no usable provider is failed (retryable), not silent success.
      addTurn(ctx, 'offline-next', 'offline-t2', 1, 'Requested help', 'Recorded.')
      res = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/start',
        payload: {
          id: 'after-offline',
          provider: 'openrouter',
          model: 'missing-model',
          effort: 'low',
        },
      })
      expect(res.statusCode, res.body).toBe(200)
      expect(res.json().compilingIds).toEqual([])
      digest = (await ctx.app.inject('/api/blocks/offline-next')).json().sessionDigest
      expect(digest.state).toBe('failed')
      expect(digest.context.compileError).toBe('unavailable')
      expect(digest.narrative).toBeNull()
      expect(digest.summary.turnCount).toBe(1)
      const retry = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/offline-next/recompile',
        payload: {
          provider: 'openrouter',
          model: 'missing-model',
          effort: 'low',
        },
      })
      expect(retry.statusCode).toBe(400)
      expect(ctx.sessions.compilingIds()).toEqual([])
    } finally {
      await ctx.cleanup()
    }
  })

  it('times out promptly and ignores a late compile result after a successful retry', async () => {
    let dispatched = 0
    const ctx = setup(
      async () => {
        dispatched += 1
        if (dispatched === 1) {
          await new Promise((resolve) => setTimeout(resolve, 160))
          return {
            title: 'Late Result',
            narrative: 'Late narrative must be ignored.',
            openThreads: [],
            nextCue: 'Late cue.',
          }
        }
        return {
          title: 'Recovered Title',
          narrative: 'Recovered narrative.',
          openThreads: [],
          nextCue: 'Recovered cue.',
        }
      },
      { compileTimeoutMs: 30 },
    )
    try {
      addBlock(ctx, 'timeout-sess', 'Study session', 'active')
      addTurn(ctx, 'timeout-sess', 'timeout-t1', 1, 'Timeout help', 'Saved deterministic reply.')
      const choice = { provider: 'openrouter', model: 'm', effort: 'low' }
      const startedAt = Date.now()
      await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/start',
        payload: { id: 'timeout-next', ...choice },
      })
      await ctx.sessions.awaitCompiling(2000)
      expect(Date.now() - startedAt).toBeLessThan(1000)
      expect(ctx.sessions.compilingIds()).toEqual([])
      let digest = (await ctx.app.inject('/api/blocks/timeout-sess')).json().sessionDigest
      expect(digest.state).toBe('failed')
      expect(digest.context.compileError).toBe('timeout')
      expect(digest.summary.turnCount).toBe(1)
      expect(digest.narrative).toBeNull()

      const retry = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/timeout-sess/recompile',
        payload: choice,
      })
      expect(retry.statusCode, retry.body).toBe(200)
      await ctx.sessions.awaitCompiling(2000)
      digest = (await ctx.app.inject('/api/blocks/timeout-sess')).json().sessionDigest
      expect(digest.state).toBe('ready')
      expect(digest.title).toBe('Recovered Title')
      expect(digest.narrative).toBe('Recovered narrative.')

      // Let the first, timed-out provider call resolve late.
      await new Promise((resolve) => setTimeout(resolve, 220))
      digest = (await ctx.app.inject('/api/blocks/timeout-sess')).json().sessionDigest
      expect(digest.state).toBe('ready')
      expect(digest.title).toBe('Recovered Title')
      expect(digest.narrative).toBe('Recovered narrative.')
      expect(dispatched).toBe(2)
    } finally {
      await ctx.cleanup()
    }
  })

  it('recovers an orphaned ending compile after restart as retryable without dispatch', async () => {
    const ctx = setup()
    let app2: ReturnType<typeof Fastify> | undefined
    let dispatched = 0
    try {
      addBlock(ctx, 'orphan-sess', 'Study session', 'finished')
      addTurn(ctx, 'orphan-sess', 'orphan-t1', 1, 'Interrupted help', 'Saved.')
      compileDeterministicSession(ctx.store.db, 'orphan-sess', ctx.store.clock(), 'ending')
      expect(
        (ctx.store.db.prepare("SELECT state FROM session_digests WHERE sessionId='orphan-sess'").get() as {
          state: string
        }).state,
      ).toBe('ending')
      await ctx.app.close()

      app2 = Fastify()
      const store2 = registerStudy(app2, ctx.dir, () => ctx.store.clock())
      const sessions2 = registerSessions(
        app2,
        store2.db,
        store2.clock,
        store2.atomic,
        store2.workspace,
        {
          compileNarrative: async () => {
            dispatched += 1
            return {
              title: 'Recovered After Restart',
              narrative: 'Retry works after restart.',
              openThreads: [],
              nextCue: 'Continue.',
            }
          },
        },
      )
      const digest = (await app2.inject('/api/blocks/orphan-sess')).json().sessionDigest
      expect(digest.state).toBe('failed')
      expect(digest.context.compileError).toBe('interrupted')
      expect(digest.summary.turnCount).toBe(1)
      expect(sessions2.compilingIds()).toEqual([])
      await sessions2.awaitCompiling(1000)
      expect(dispatched).toBe(0)

      const retry = await app2.inject({
        method: 'POST',
        url: '/api/sessions/orphan-sess/recompile',
        payload: { provider: 'openrouter', model: 'm', effort: 'low' },
      })
      expect(retry.statusCode, retry.body).toBe(200)
      await sessions2.awaitCompiling(2000)
      expect(dispatched).toBe(1)
      const ready = (await app2.inject('/api/blocks/orphan-sess')).json().sessionDigest
      expect(ready.state).toBe('ready')
      expect(ready.title).toBe('Recovered After Restart')
    } finally {
      if (app2) await app2.close()
      else await ctx.app.close()
      rmSync(ctx.dir, { recursive: true, force: true })
    }
  })

  it('claims only one concurrent retry, rejects duplicate or post-success retries and keeps FTS unique', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    let mode: 'fail' | 'hold' = 'fail'
    const ctx = setup(async () => {
      calls += 1
      if (mode === 'fail') return null
      await gate
      return {
        title: 'Claimed Retry Title',
        narrative: 'Unique searchableclaim token zyxretry.',
        openThreads: ['Saved savedthread item'],
        nextCue: 'Continue from claimed retry.',
      }
    })
    try {
      addBlock(ctx, 'claim-sess', 'Study session', 'active')
      addTurn(ctx, 'claim-sess', 'claim-t1', 1, 'Claim help', 'Recorded reply.')
      const choice = { provider: 'openrouter', model: 'm', effort: 'low' }
      await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/start',
        payload: { id: 'claim-next', ...choice },
      })
      await ctx.sessions.awaitCompiling(2000)
      expect(calls).toBe(1)
      expect((await ctx.app.inject('/api/blocks/claim-sess')).json().sessionDigest.state).toBe('failed')

      mode = 'hold'
      const [first, second] = await Promise.all([
        ctx.app.inject({
          method: 'POST',
          url: '/api/sessions/claim-sess/recompile',
          payload: choice,
        }),
        ctx.app.inject({
          method: 'POST',
          url: '/api/sessions/claim-sess/recompile',
          payload: choice,
        }),
      ])
      expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409])
      expect(calls).toBe(2)
      expect(ctx.sessions.compilingIds()).toEqual(['claim-sess'])

      const during = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/claim-sess/recompile',
        payload: choice,
      })
      expect(during.statusCode).toBe(409)
      expect(calls).toBe(2)

      release()
      await ctx.sessions.awaitCompiling(2000)
      const digest = (await ctx.app.inject('/api/blocks/claim-sess')).json().sessionDigest
      expect(digest.state).toBe('ready')
      expect(digest.title).toBe('Claimed Retry Title')
      expect(digest.narrative).toBe('Unique searchableclaim token zyxretry.')

      const afterSuccess = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/claim-sess/recompile',
        payload: choice,
      })
      expect(afterSuccess.statusCode).toBe(409)
      expect(calls).toBe(2)

      const missing = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/no-such-session/recompile',
        payload: choice,
      })
      expect(missing.statusCode).toBe(404)
      expect(calls).toBe(2)

      const badBody = await ctx.app.inject({
        method: 'POST',
        url: '/api/sessions/claim-sess/recompile',
        payload: {},
      })
      expect(badBody.statusCode).toBe(400)
      expect(calls).toBe(2)

      const hits = makeHistory(ctx.store.db, ctx.store.historyFts).searchHistory({
        query: 'zyxretry',
      }).hits
      expect(hits.filter((hit) => hit.kind === 'session' && hit.blockId === 'claim-sess')).toHaveLength(1)
      const block = ctx.store.db.prepare("SELECT title FROM blocks WHERE id='claim-sess'").get() as {
        title: string
      }
      expect(block.title).toBe('Claimed Retry Title')
    } finally {
      release()
      await ctx.cleanup()
    }
  })

  it('round-trips new digest context, keeps legacy defaults, omits unsafe refs and rejects malformed context', async () => {
    const a = setup(async () => ({
      title: 'Importable Retry Title',
      narrative: 'Imported narrative for continuity.',
      openThreads: [
        {
          text: 'Imported open thread',
          blockId: 'card-import',
          turnId: 'child-import-t2',
          ordinal: 2,
          targetId: 'tgt-import',
        },
      ] as unknown as string[],
      nextCue: 'Imported next cue.',
    }))
    const b = setup()
    const c = setup()
    const d = setup()
    const e = setup()
    const f = setup()
    try {
      addTarget(a, 'tgt-import')
      addBlock(a, 'sess-import', 'Study session', 'active')
      addTurn(a, 'sess-import', 'import-parent-t1', 1, 'Import parent work', 'Recorded.')
      addChild(a, 'card-import', 'sess-import', 'Importable child', 'paused', 1, 'problem', 5000, ['tgt-import'])
      addTurn(a, 'card-import', 'child-import-t1', 1, 'first', 'first reply')
      addTurn(a, 'card-import', 'child-import-t2', 2, 'stuck', 'reply')
      observe(a, {
        blockId: 'card-import',
        turnId: 'child-import-t2',
        targetId: 'tgt-import',
        outcome: 'missed',
        help: 'independent',
        failureMode: 'proof_gap',
      })
      await a.app.inject({
        method: 'POST',
        url: '/api/today',
        payload: { action: 'add', title: 'Imported open task' },
      })
      await a.app.inject({
        method: 'POST',
        url: '/api/sessions/start',
        payload: {
          id: 'import-next',
          provider: 'openrouter',
          model: 'm',
          effort: 'low',
        },
      })
      await a.sessions.awaitCompiling(2000)
      const archive = (await a.app.inject('/api/export')).json()
      const row = archive.evidence.session_digests[0]
      expect(row.state).toBe('ready')
      const ctxJson = JSON.parse(row.contextJson)
      expect(ctxJson.highlights[0].exchanges[0].hash).toMatch(/^[a-f0-9]{64}$/)
      expect(ctxJson.threadSources[0]).toMatchObject({
        blockId: 'card-import',
        turnId: 'child-import-t2',
        ordinal: 2,
        targetId: 'tgt-import',
      })
      expect(JSON.parse(row.summaryJson).tasks.open[0].title).toBe('Imported open task')

      // New archive round-trip: links and tasks survive.
      let res = await b.app.inject({ method: 'POST', url: '/api/import', payload: structuredClone(archive) })
      expect(res.statusCode, res.body).toBe(200)
      let digest = (await b.app.inject('/api/sessions/digests')).json().digests[0]
      expect(digest).toMatchObject({
        sessionId: 'sess-import',
        state: 'ready',
        title: 'Importable Retry Title',
        narrative: 'Imported narrative for continuity.',
        openThreads: ['Imported open thread'],
        nextCue: 'Imported next cue.',
      })
      expect(digest.context.threadSources[0]).toEqual({
        blockId: 'card-import',
        turnId: 'child-import-t2',
        ordinal: 2,
        targetId: 'tgt-import',
      })
      expect(digest.context.highlights[0].exchanges).toHaveLength(2)
      expect(digest.summary.tasks.open[0].title).toBe('Imported open task')

      // Legacy archive without contextJson or tasks keeps optional fields absent/empty.
      const legacy = structuredClone(archive)
      const legacyRow = legacy.evidence.session_digests[0]
      delete legacyRow.contextJson
      const legacySummary = JSON.parse(legacyRow.summaryJson)
      delete legacySummary.tasks
      legacyRow.summaryJson = JSON.stringify(legacySummary)
      res = await c.app.inject({ method: 'POST', url: '/api/import', payload: legacy })
      expect(res.statusCode, res.body).toBe(200)
      digest = (await c.app.inject('/api/sessions/digests')).json().digests[0]
      expect(digest.summary.tasks).toBeUndefined()
      expect(digest.context.highlights).toEqual([])
      expect(digest.context.turns).toEqual([])
      expect(digest.context.threadSources).toEqual([])

      // Unsafe references are omitted while valid ones survive.
      const tampered = structuredClone(archive)
      const tamperedRow = tampered.evidence.session_digests[0]
      const tamperedCtx = JSON.parse(tamperedRow.contextJson)
      tamperedCtx.highlights[0].targetIds = ['tgt-import', 'ghost-target']
      tamperedCtx.threadSources = [
        { blockId: 'card-import', turnId: 'child-import-t2', ordinal: 2, targetId: 'tgt-import' },
        { blockId: 'ghost-block', turnId: 'ghost-turn', targetId: 'ghost-target' },
      ]
      tamperedRow.contextJson = JSON.stringify(tamperedCtx)
      res = await d.app.inject({ method: 'POST', url: '/api/import', payload: tampered })
      expect(res.statusCode, res.body).toBe(200)
      digest = (await d.app.inject('/api/sessions/digests')).json().digests[0]
      expect(digest.context.threadSources[0]).toEqual({
        blockId: 'card-import',
        turnId: 'child-import-t2',
        ordinal: 2,
        targetId: 'tgt-import',
      })
      expect(digest.context.threadSources[1]).toBeNull()
      expect(digest.context.highlights[0].targetIds).toEqual(['tgt-import'])

      // Malformed context JSON rejects the import without partial writes.
      const malformed = structuredClone(archive)
      malformed.evidence.session_digests[0].contextJson = '{broken'
      res = await e.app.inject({ method: 'POST', url: '/api/import', payload: malformed })
      expect(res.statusCode).toBe(400)
      expect(e.store.db.prepare('SELECT count(*) AS n FROM session_digests').get()).toEqual({ n: 0 })
      expect(e.store.db.prepare('SELECT count(*) AS n FROM blocks').get()).toEqual({ n: 0 })

      // An imported in-progress compile is never restored as a running job.
      const ending = structuredClone(archive)
      ending.evidence.session_digests[0].state = 'ending'
      ending.evidence.session_digests[0].compiledAt = null
      res = await f.app.inject({ method: 'POST', url: '/api/import', payload: ending })
      expect(res.statusCode, res.body).toBe(200)
      digest = (await f.app.inject('/api/sessions/digests')).json().digests[0]
      expect(digest.state).toBe('failed')
      expect(f.store.db.prepare("SELECT count(*) AS n FROM session_digests WHERE state='ending'").get()).toEqual({ n: 0 })
    } finally {
      await a.cleanup()
      await b.cleanup()
      await c.cleanup()
      await d.cleanup()
      await e.cleanup()
      await f.cleanup()
    }
  })
})
