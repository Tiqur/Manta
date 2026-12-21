import { describe, expect, it } from 'vitest'
import Fastify from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerLibrary } from '../../src/server/library.ts'
import { registerChat } from '../../src/server/chat.ts'
import { registerSessions, compileDeterministicSession } from '../../src/server/sessions.ts'
import { makePlanningTools, makePlanStepDescriber } from '../../src/server/planning-tools.ts'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'
import {
  tutor as runTutorRuntime,
  type tutor,
  type tutorModels,
  type TutorToolKit,
} from '../../src/server/runtime.ts'
import {
  parseArtifacts,
  type Chat,
  type PlanStepEvent,
  type Submission,
  type ToolArtifact,
} from '../../src/shared/chat.ts'

type Run = typeof tutor

function setup(opts: {
  compileNarrative?: NonNullable<Parameters<typeof registerSessions>[5]>['compileNarrative']
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'manta-planner-'))
  const now = new Date(2026, 11, 14, 12, 0, 0).getTime()
  const app = Fastify({ bodyLimit: 1_000_000 })
  const store = registerStudy(app, dir, () => now)
  const lib = registerLibrary(app, dir, store)
  let runner: Run = async () => {
    throw Error('No test runner configured')
  }
  const runTutor: Run = (...args) => runner(...args)
  const model = { id: 'planner-test', input: ['text', 'image'], contextWindow: 32000, maxTokens: 4096 }
  const models = {
    getModel: (_provider: string, id: string) => (id === 'planner-test' ? model : undefined),
    checkAuth: async () => true,
  } as unknown as ReturnType<typeof tutorModels>
  const sessions = registerSessions(app, store.db, store.clock, store.atomic, store.workspace, {
    ...(opts.compileNarrative ? { compileNarrative: opts.compileNarrative } : {}),
  })
  registerChat(app, store, models, runTutor, lib, sessions)
  const request = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => {
    const res = await app.inject({
      method,
      url: '/api/' + url,
      ...(payload === undefined ? {} : { payload: payload as never }),
    })
    return res
  }
  const api = async (url: string, payload?: object) => {
    const res = await request(payload === undefined ? 'GET' : 'POST', url, payload)
    expect(res.statusCode, res.body).toBe(200)
    return res.json()
  }
  return {
    app,
    dir,
    store,
    lib,
    sessions,
    now,
    setRun(fn: Run) {
      runner = fn
    },
    request,
    api,
    async cleanup() {
      await app.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

function parseSse(body: string) {
  return body
    .split('\n\n')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      expect(part.startsWith('data: '), part.slice(0, 60)).toBe(true)
      return JSON.parse(part.slice(6)) as Record<string, unknown>
    })
}

const planSubmission = (blockId: string, turnId: string, revision: number): Submission => ({
  provider: 'openrouter',
  model: 'planner-test',
  effort: 'high',
  blockId,
  turnId,
  revision,
  text: 'Plan my session (45m, fresh)',
  intent: 'message',
  planSession: { minutes: 45, energy: 'fresh' },
})

async function seedInvestigationData(ctx: ReturnType<typeof setup>) {
  await ctx.api('courses', { id: 'la', title: 'Linear Algebra' })
  const notes = Buffer.from(
    'Diagonalizability criterion: a matrix is diagonalizable when every eigenspace has full geometric multiplicity. Eigenvector definition: Av = lambda v.',
  )
  const upload = await ctx.app.inject({
    method: 'POST',
    url: '/api/courses/la/files?name=linear-algebra-notes.txt&role=material',
    headers: { 'content-type': 'application/octet-stream' },
    payload: notes,
  })
  expect(upload.statusCode, upload.body).toBe(200)
  const file = upload.json() as { id: string; duplicate?: boolean; pageCount: number }
  expect(file.pageCount).toBeGreaterThanOrEqual(1)
  const first = await ctx.api('targets', {
    courseId: 'la',
    kind: 'theorem',
    title: 'Diagonalizability criterion',
    action: 'State when a matrix is diagonalizable.',
    countsWhen: 'The geometric multiplicity criterion, unaided.',
    section: 'Eigenvalues',
    sourceFileId: file.id,
    sourcePage: 1,
  })
  const second = await ctx.api('targets', {
    courseId: 'la',
    kind: 'definition',
    title: 'Eigenvector definition',
    action: 'State the definition of an eigenvector.',
    countsWhen: 'A correct definition from memory.',
    section: 'Eigenvalues',
  })
  const third = await ctx.api('targets', {
    courseId: 'la',
    kind: 'proof',
    title: 'Cayley-Hamilton for 2x2 matrices',
    action: 'Prove Cayley-Hamilton.',
    countsWhen: 'A complete proof.',
    section: 'Cayley-Hamilton',
  })

  const study = await ctx.api('blocks', {
    id: 'study',
    title: 'Eigenvalues practice',
    mode: 'practice',
    problem: 'Find the eigenvalues of a 2x2 matrix.',
    draft: '',
  })
  const main = await ctx.api('blocks', {
    id: 'main',
    title: 'Study session',
    mode: 'learn',
    problem: '',
    draft: '',
  })
  ctx.store.db
    .prepare(
      "INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt) VALUES('past-turn','main',1,?,?, 'message','complete',?)",
    )
    .run('Diagonalizability question from last time', 'Let us revisit the criterion.', ctx.now - 86_400_000)
  const submittedAt = ctx.now - 2 * 86_400_000
  ctx.store.db
    .prepare(
      "INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt) VALUES('attempt-turn','study',1,?,?, 'message','complete',?)",
    )
    .run('My proof attempt', 'Your proof skipped a case.', submittedAt)
  ctx.store.db
    .prepare(
      "INSERT INTO attempts(id,blockId,promptAsShown,intended,submittedAt,mode,assessmentStatus) VALUES('attempt-1','study',?,?,?,'practice','assessed')",
    )
    .run('State when a matrix is diagonalizable.', JSON.stringify([first.id]), submittedAt)
  ctx.store.db
    .prepare("INSERT INTO attempt_work(turnId,attemptId,revision,files) VALUES('attempt-turn','attempt-1',0,'[]')")
    .run()
  ctx.store.db
    .prepare(
      "INSERT INTO assessments(id,attemptId,turnId,source,effective,supersedesId,note,createdAt) VALUES('assessment-1','attempt-1',NULL,'tutor',1,NULL,NULL,?)",
    )
    .run(submittedAt)
  ctx.store.db
    .prepare(
      "INSERT INTO observations(id,attemptId,assessmentId,targetId,revision,sourceRef,outcome,help,failureMode,reason,createdAt) VALUES('obs-1','attempt-1','assessment-1',?,0,'turn:attempt-turn','missed','independent','proof_gap','Proof skipped the converse case.',?)",
    )
    .run(first.id, submittedAt)
  compileDeterministicSession(ctx.store.db, 'study', ctx.now, 'ready')
  ctx.store.db
    .prepare(
      "UPDATE session_digests SET narrative=?, openThreads=?, nextCue=? WHERE sessionId='study'",
    )
    .run(
      'Worked on diagonalizability and skipped the converse case.',
      JSON.stringify(['Converse direction of diagonalizability']),
      'Start with a short eigenvalue recall check.',
    )
  return { first, second, third, file, main, study }
}

describe('agentic session planner', () => {
  it('streams ordered planStep events for 10+ tools and preserves plan-trace plus offers on reload', async () => {
    const ctx = setup()
    try {
      const { first, second, file } = await seedInvestigationData(ctx)
      const planStepsSeen: PlanStepEvent[] = []
      const toolResults: Record<string, unknown> = {}
      ctx.setRun(async (
        _models,
        _chat,
        _signal,
        emit,
        summary,
        _visual,
        kit,
        _images,
        _notebook,
        _ids,
        diagnostics,
        _uploaded,
        onPlanStep,
      ) => {
        expect(kit?.planSession).toEqual({ minutes: 45, energy: 'fresh' })
        const planning = kit?.planningTools ?? []
        expect(planning.map((tool) => tool.name)).toEqual(['list_course_coverage', 'get_recent_sessions'])
        const history = kit?.historyTools ?? []
        expect(history.map((tool) => tool.name)).toEqual(
          expect.arrayContaining(['search_history', 'read_block', 'get_target_history']),
        )
        const describer = kit!.planStepDescriber!
        let n = 0
        const callTool = async (toolName: string, args: Record<string, unknown>, execute: () => Promise<unknown> | unknown) => {
          const id = `step-${++n}`
          const label = describer.label(toolName, args)
          const start: PlanStepEvent = {
            id,
            kind: 'tool',
            toolName,
            label,
            status: 'running',
            startedAt: ctx.now + n,
          }
          onPlanStep?.(start)
          planStepsSeen.push(start)
          const res = (await execute()) as { content: { type: string; text: string }[]; isError?: boolean }
          const detail = describer.detail(toolName, args, res, !!res.isError)
          const done: PlanStepEvent = {
            ...start,
            ...(detail ? { detail } : {}),
            status: res.isError ? 'error' : 'done',
            endedAt: start.startedAt + 5,
          }
          onPlanStep?.(done)
          planStepsSeen.push(done)
          toolResults[id] = JSON.parse(res.content[0].text)
          return res
        }
        const planningTool = (name: string) => planning.find((tool) => tool.name === name)!
        const historyTool = (name: string) => history.find((tool) => tool.name === name)!

        await callTool('list_course_coverage', { courseId: 'la' }, () =>
          planningTool('list_course_coverage').execute('c1', { courseId: 'la' }),
        )
        await callTool('get_recent_sessions', { limit: 5 }, () =>
          planningTool('get_recent_sessions').execute('c2', { limit: 5 }),
        )
        await callTool('search_history', { query: 'Diagonalizability' }, () =>
          historyTool('search_history').execute('c3', { query: 'Diagonalizability' }),
        )
        await callTool('get_target_history', { targetId: first.id }, () =>
          historyTool('get_target_history').execute('c4', { targetId: first.id }),
        )
        const query = 'Diagonalizability'
        await callTool('search_files', { query }, async () => {
          const res = kit!.searchFiles!({ courseId: 'la', query })
          kit!.onArtifact?.({
            type: 'search',
            query,
            hits: res.hits,
          })
          const hits = res.hits
          toolResults.searchFilesHits = hits as unknown
          return { content: [{ type: 'text', text: JSON.stringify(res) }], details: {} }
        })
        await callTool('read_pages', { fileId: file.id, from: 1, to: 1 }, async () => {
          const res = kit!.readPages!({ fileId: file.id, from: 1, to: 1 })
          kit!.onArtifact?.({
            type: 'read',
            fileId: file.id,
            name: res.name ?? 'notes',
            from: res.from ?? 1,
            to: res.to ?? 1,
            excerpts: res.excerpts,
          })
          return { content: [{ type: 'text', text: JSON.stringify(res) }], details: {} }
        })
        await callTool('read_block', { blockId: 'main', from: 1, to: 1 }, () =>
          historyTool('read_block').execute('c7', { blockId: 'main', from: 1, to: 1 }),
        )
        await callTool('search_history', { query: 'eigenvector' }, () =>
          historyTool('search_history').execute('c8', { query: 'eigenvector' }),
        )
        await callTool('get_target_history', { targetId: second.id }, () =>
          historyTool('get_target_history').execute('c9', { targetId: second.id }),
        )
        await callTool('list_course_coverage', {}, () =>
          planningTool('list_course_coverage').execute('c10', {}),
        )
        await callTool('search_history', { query: 'converse case' }, () =>
          historyTool('search_history').execute('c11', { query: 'converse case' }),
        )
        await callTool('search_files', { query: 'eigenvector' }, async () => {
          const res = kit!.searchFiles!({ query: 'eigenvector' })
          kit!.onArtifact?.({
            type: 'search',
            query: 'eigenvector',
            hits: res.hits,
          })
          return { content: [{ type: 'text', text: JSON.stringify(res) }], details: {} }
        })
        expect(n).toBeGreaterThanOrEqual(10)

        const offerStart: PlanStepEvent = {
          id: 'offer-task',
          kind: 'tool',
          toolName: 'offer_task',
          label: describer.label('offer_task', {}),
          status: 'running',
          startedAt: ctx.now + 100,
        }
        onPlanStep?.(offerStart)
        planStepsSeen.push(offerStart)
        const plan: ToolArtifact = {
          type: 'task-offer',
          planTitle: '45-minute eigenvalues session',
          tasks: [
            { title: 'Review eigenvalues definition', groupTitle: 'Phase 1 · Warmup', reason: 'Due today' },
            { title: 'Prove diagonalizability criterion', groupTitle: 'Phase 2 · Proof', reason: 'Failed probe' },
          ],
        }
        kit!.offerTask?.(plan)
        kit!.onArtifact?.(plan)
        const offerDone: PlanStepEvent = {
          ...offerStart,
          detail: describer.detail('offer_task', { tasks: plan.tasks }, {}, false),
          status: 'done',
          endedAt: ctx.now + 110,
        }
        onPlanStep?.(offerDone)
        planStepsSeen.push(offerDone)

        const cardStart: PlanStepEvent = {
          id: 'offer-card',
          kind: 'tool',
          toolName: 'offer_study_card',
          label: describer.label('offer_study_card', {}),
          status: 'running',
          startedAt: ctx.now + 120,
        }
        onPlanStep?.(cardStart)
        planStepsSeen.push(cardStart)
        const card: ToolArtifact = {
          type: 'study-card',
          kind: 'lesson',
          topic: 'Eigenvalue definition warmup',
        }
        kit!.offerStudyCard?.(card)
        kit!.onArtifact?.(card)
        const cardDone: PlanStepEvent = {
          ...cardStart,
          detail: describer.detail('offer_study_card', { kind: 'lesson' }, {}, false),
          status: 'done',
          endedAt: ctx.now + 130,
        }
        onPlanStep?.(cardDone)
        planStepsSeen.push(cardDone)

        summary('Checking due eigenvalues and the prior proof gap.')
        emit('### Diagnosis\n- Eigenvalue definition is due.\n\n### Strategy\nReview eigenvalues first.\n\n### Step 1\nStart with a short warmup.')
        diagnostics?.usage({
          type: 'usage',
          input: 2000,
          output: 300,
          context: 2300,
          limit: 32000,
          seconds: 4,
          usd: 0.01,
          billed: false,
        })
      })

      const main = ctx.store.db.prepare("SELECT revision FROM blocks WHERE id='main'").get() as { revision: number }
      const res = await ctx.request('POST', 'chat', planSubmission('main', 'plan-1', main.revision))
      expect(res.statusCode, res.body).toBe(200)
      const frames = parseSse(res.body)
      const streamed = frames.filter((frame) => frame.planStep).map((frame) => frame.planStep as PlanStepEvent)
      expect(streamed.length).toBe(planStepsSeen.length)
      expect(streamed.map((step) => [step.id, step.status])).toEqual(
        planStepsSeen.map((step) => [step.id, step.status]),
      )
      // Every investigative/action step streams running before done.
      const byId = new Map<string, PlanStepEvent[]>()
      for (const step of streamed) {
        const list = byId.get(step.id) ?? []
        list.push(step)
        byId.set(step.id, list)
      }
      expect([...byId.values()].filter((list) => list.length === 2).length).toBeGreaterThanOrEqual(12)
      for (const [id, list] of byId) {
        expect(list[0].status, id).toBe('running')
        expect(list.at(-1)!.status, id).toBe('done')
        expect(list.at(-1)!.endedAt, id).toBeGreaterThanOrEqual(list[0].startedAt)
      }
      expect(streamed.some((step) => step.label === 'Checking course & section coverage')).toBe(true)
      expect(streamed.some((step) => step.label === 'Reviewing recent session digests')).toBe(true)
      expect(streamed.some((step) => step.label.includes('Diagonalizability criterion'))).toBe(true)
      expect(streamed.some((step) => step.label === 'Searching course PDFs: "Diagonalizability"')).toBe(true)
      expect(streamed.some((step) => step.label === 'Reading linear-algebra-notes.txt pp. 1–1')).toBe(true)
      expect(streamed.some((step) => step.label === 'Drafting Session Plan' && step.detail === '2 tasks proposed')).toBe(true)
      expect(streamed.some((step) => step.label === 'Preparing Step 1 study card')).toBe(true)
      const coverage = toolResults[Object.keys(toolResults).find((key) => key.startsWith('step-'))!] as {
        courses: {
          courseId: string
          missed: number
          dueCount: number
          topFailureModes: { mode: string; count: number }[]
          sections: { section: string; missed: number; dueCount: number }[]
          priorityTargets: { targetId: string; section: string; lastFailureMode: string; due: boolean; source: { fileId: string; name: string; page: number } | null }[]
        }[]
        dueCount: number
      }
      expect(coverage.courses[0]).toMatchObject({
        courseId: 'la',
        missed: 1,
        dueCount: 1,
        topFailureModes: [{ mode: 'proof_gap', count: 1 }],
      })
      expect(coverage.courses[0].priorityTargets[0]).toMatchObject({
        targetId: first.id,
        ...ctx.store.db.prepare('SELECT action,countsWhen,level FROM targets WHERE id=?').get(first.id),
        section: 'Eigenvalues',
        lastFailureMode: 'proof_gap',
        due: true,
        source: { fileId: file.id, name: 'linear-algebra-notes.txt', page: 1 },
      })
      expect(coverage.courses[0].sections.map((section) => section.section)).toEqual(
        expect.arrayContaining(['Eigenvalues', 'Cayley-Hamilton']),
      )
      const sessionResult = toolResults['step-2'] as {
        sessions: { title: string; narrative: string; openThreads: string[]; nextCue: string; failureModes: unknown }[]
      }
      expect(sessionResult.sessions[0]).toMatchObject({
        title: 'Eigenvalues practice',
        narrative: 'Worked on diagonalizability and skipped the converse case.',
        openThreads: ['Converse direction of diagonalizability'],
        nextCue: 'Start with a short eigenvalue recall check.',
      })
      expect(sessionResult.sessions[0].failureModes).toEqual(['proof_gap(1)'])

      const done = frames.find((frame) => frame.done)?.turn as { artifacts: ToolArtifact[]; tutorText: string }
      const artifactTypes = done.artifacts.map((artifact) => artifact.type)
      expect(artifactTypes).toEqual(
        expect.arrayContaining(['task-offer', 'study-card', 'plan-trace', 'thinking', 'usage']),
      )
      expect(artifactTypes).not.toContain('search')
      expect(artifactTypes).not.toContain('read')
      expect(done.artifacts).toHaveLength(5)
      const trace = done.artifacts.find((artifact) => artifact.type === 'plan-trace')
      expect(trace).toMatchObject({ type: 'plan-trace', minutes: 45, energy: 'fresh' })
      if (trace?.type === 'plan-trace') {
        expect(trace.durationMs).toBeGreaterThanOrEqual(0)
        expect(trace.steps.length).toBeGreaterThanOrEqual(14)
        expect(trace.steps.length).toBeLessThanOrEqual(32)
      }

      const reloaded = (await ctx.request('GET', 'turns/plan-1')).json() as { artifacts: ToolArtifact[]; status: string }
      expect(reloaded.status).toBe('complete')
      expect(reloaded.artifacts.map((artifact) => artifact.type)).toEqual(
        expect.arrayContaining(['task-offer', 'study-card', 'plan-trace', 'thinking', 'usage']),
      )
      const raw = (ctx.store.db.prepare("SELECT artifacts FROM turns WHERE id='plan-1'").get() as { artifacts: string }).artifacts
      const parsed = parseArtifacts(raw)
      expect(parsed?.map((artifact) => artifact.type)).toEqual(
        expect.arrayContaining(['task-offer', 'study-card', 'plan-trace', 'thinking', 'usage']),
      )
      // Today/Session Plan is untouched by planning until the learner accepts the offer.
      const today = await ctx.api('today')
      expect(today.tasks).toEqual([])
    } finally {
      await ctx.cleanup()
    }
  })

  it('emits barrier planStep running/done before the model and includes the compiled handoff in the dossier', async () => {
    let releaseCompile!: () => void
    const compileGate = new Promise<void>((resolve) => {
      releaseCompile = resolve
    })
    const ctx = setup({
      compileNarrative: async () => {
        await compileGate
        return {
          title: 'Eigenvalues & Multiplicity',
          narrative: 'Worked through 2x2 eigenvalues and missed geometric multiplicity.',
          openThreads: ['Defective matrices'],
          nextCue: 'Start with a 5-minute eigenvalue Quick Check.',
        }
      },
    })
    let runStarted = false
    let dossierSeen = ''
    ctx.setRun(async (
      _models,
      _chat,
      _signal,
      emit,
      _summary,
      _visual,
      kit,
      _images,
      _notebook,
      _ids,
      _diagnostics,
      _uploaded,
      onPlanStep,
    ) => {
      runStarted = true
      dossierSeen = kit?.dossier ?? ''
      const step: PlanStepEvent = {
        id: 'coverage',
        kind: 'tool',
        toolName: 'list_course_coverage',
        label: 'Checking course & section coverage',
        status: 'running',
        startedAt: ctx.now,
      }
      onPlanStep?.(step)
      onPlanStep?.({ ...step, status: 'done', endedAt: ctx.now + 1 })
      emit('### Diagnosis\n- Prior session closed with geometric multiplicity friction.\n\n### Step 1\nBegin with a short eigenvalue check.')
    })
    let url = ''
    try {
      await ctx.api('blocks', {
        id: 'old-session',
        title: 'Study session',
        mode: 'learn',
        problem: '',
        draft: '',
      })
      ctx.store.db
        .prepare(
          "INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt) VALUES('old-turn','old-session',1,?,?, 'message','complete',?)",
        )
        .run('Eigenvalues help', 'Let us check multiplicity.', ctx.now)
      const start = await ctx.api('sessions/start', {
        id: 'new-session',
        provider: 'openrouter',
        model: 'planner-test',
        effort: 'high',
      })
      expect(start.compilingIds).toEqual(['old-session'])
      url = await ctx.app.listen({ host: '127.0.0.1', port: 0 })
      const response = await fetch(url + '/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-manta': '1' },
        body: JSON.stringify(planSubmission('new-session', 'plan-barrier', 0)),
      })
      expect(response.status).toBe(200)
      const reader = response.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      const frames: Record<string, unknown>[] = []
      const readUntil = async (predicate: (frame: Record<string, unknown>) => boolean) => {
        while (true) {
          const { done, value } = await reader.read()
          if (done) throw Error('Stream ended before expected frame')
          buffer += decoder.decode(value, { stream: true })
          const parts = buffer.split('\n\n')
          buffer = parts.pop()!
          for (const part of parts) {
            const frame = JSON.parse(part.trim().slice(6)) as Record<string, unknown>
            frames.push(frame)
            if (predicate(frame)) return frame
          }
        }
      }
      const barrierRunning = await readUntil(
        (frame) =>
          !!frame.planStep &&
          (frame.planStep as PlanStepEvent).id === 'barrier' &&
          (frame.planStep as PlanStepEvent).status === 'running',
      )
      expect((barrierRunning.planStep as PlanStepEvent).label).toBe('Wrapping up previous session…')
      expect(runStarted).toBe(false)
      expect(ctx.sessions.compilingIds()).toEqual(['old-session'])
      releaseCompile()
      // Continue reading until done.
      while (true) {
        const frame = await readUntil((item) => !!item.done)
        if (frame.done) break
      }
      const steps = frames.filter((frame) => frame.planStep).map((frame) => frame.planStep as PlanStepEvent)
      const barrier = steps.filter((step) => step.id === 'barrier')
      expect(barrier.map((step) => step.status)).toEqual(['running', 'done'])
      expect(steps.findIndex((step) => step.id === 'barrier' && step.status === 'done')).toBeLessThan(
        steps.findIndex((step) => step.id === 'coverage'),
      )
      expect(runStarted).toBe(true)
      expect(dossierSeen).toContain('Last session handoff:')
      expect(dossierSeen).toContain('Eigenvalues & Multiplicity')
      expect(dossierSeen).toContain('Start with a 5-minute eigenvalue Quick Check.')
    } finally {
      releaseCompile()
      if (url) ctx.app.server.closeAllConnections()
      await ctx.cleanup()
    }
  })

  it('never exposes deep planning tools on normal turns, cold practice, study cards, Scratch or demo', async () => {
    const ctx = setup()
    try {
      const seen: { label: string; toolKit: TutorToolKit | undefined; chat: Chat }[] = []
      ctx.setRun(async (_models, chat, _signal, emit, _summary, _visual, kit) => {
        const last = chat.messages.at(-1)?.text ?? ''
        seen.push({ label: last, toolKit: kit, chat })
        emit('ok')
      })
      const check = (label: string) => {
        const call = [...seen].reverse().find((entry) => entry.label === label)
        expect(call, label).toBeDefined()
        expect(call!.toolKit?.planSession, label).toBeUndefined()
        expect(call!.toolKit?.planningTools, label).toBeUndefined()
      }

      await ctx.api('courses', { id: 'la', title: 'Linear Algebra' })
      const target = await ctx.api('targets', {
        courseId: 'la',
        kind: 'theorem',
        title: 'Diagonalizability criterion',
        action: 'State the criterion.',
        countsWhen: 'Unaided.',
      })
      const orch = await ctx.api('blocks', {
        id: 'orch',
        title: 'Study session',
        mode: 'learn',
        problem: '',
        draft: 'regular message',
      })
      const normal = await ctx.request('POST', 'chat', {
        provider: 'openrouter',
        model: 'planner-test',
        effort: 'low',
        blockId: 'orch',
        turnId: 'normal-turn',
        revision: orch.revision,
        text: 'regular message',
        intent: 'message',
      })
      expect(normal.statusCode, normal.body).toBe(200)
      expect(seen[0].toolKit?.planningTools?.map(t => t.name).sort()).toEqual(['get_recent_sessions','list_course_coverage'])
      expect(seen[0].toolKit?.planSession).toBeUndefined()

      const workspaceAfterNormal = await ctx.api('workspace')
      const active = workspaceAfterNormal.active as { id: string; revision: number }
      const card = await ctx.request('POST', 'blocks', {
        id: 'lesson-card',
        title: 'Lesson card',
        mode: 'learn',
        cardKind: 'lesson',
        problem: 'Learn diagonalizability.',
        parent: active.id,
        parentRevision: active.revision,
        draft: '',
      })
      expect(card.statusCode, card.body).toBe(200)
      const cardBody = await ctx.request('POST', 'chat', planSubmission('lesson-card', 'card-plan', 0))
      expect(cardBody.statusCode, cardBody.body).toBe(200)
      check('Plan my session (45m, fresh)')
      const cardCall = seen.at(-1)!
      expect(cardCall.toolKit?.planSession).toBeUndefined()
      expect(cardCall.toolKit?.planningTools).toBeUndefined()

      // Cold practice attempt: no completed turns and not an Orchestrator block.
      const freshMain = await ctx.api('blocks', {
        id: 'orch-cold',
        title: 'Study session',
        mode: 'learn',
        problem: '',
        draft: '',
      })
      const practice = await ctx.request('POST', 'blocks', {
        id: 'cold-practice',
        title: 'Cold problem',
        mode: 'practice',
        cardKind: 'problem',
        problem: 'Prove the criterion.',
        parent: 'orch-cold',
        parentRevision: freshMain.revision,
        format: 'written',
        targetIds: [target.id],
        draft: '',
      })
      expect(practice.statusCode, practice.body).toBe(200)
      const coldBody = await ctx.request('POST', 'chat', planSubmission('cold-practice', 'cold-plan', 0))
      expect(coldBody.statusCode, coldBody.body).toBe(200)
      expect(seen.at(-1)!.toolKit?.searchFiles).toBeUndefined()
      expect(seen.at(-1)!.toolKit?.readPages).toBeUndefined()
      check('Plan my session (45m, fresh)')
      expect(seen.at(-1)!.toolKit?.planningTools).toBeUndefined()

      const scratch = await ctx.request('POST', 'scratch', {
        provider: 'openrouter',
        model: 'planner-test',
        effort: 'low',
        topic: 'Scratch',
        scratch: true,
        messages: [{ role: 'user', text: 'scratch-check' }],
      })
      expect(scratch.statusCode, scratch.body).toBe(200)
      check('scratch-check')
      expect(seen.at(-1)!.toolKit).toBeUndefined()

      const demo = await ctx.request('POST', 'demo', {
        provider: 'openrouter',
        model: 'planner-test',
        effort: 'low',
        topic: 'Demo',
        scratch: false,
        messages: [{ role: 'user', text: 'demo-check' }],
      })
      expect(demo.statusCode, demo.body).toBe(200)
      check('demo-check')
      expect(seen.at(-1)!.toolKit).toBeUndefined()

      // Planning tools themselves are registered only through makePlanningTools when wired.
      expect(makePlanningTools(ctx.store.db, ctx.store.clock).map((tool) => tool.name)).toEqual([
        'list_course_coverage',
        'get_recent_sessions',
      ])
    } finally {
      await ctx.cleanup()
    }
  })

  it('runtime maps real Pi tool execution events to human planStep labels and details', async () => {
    const ctx = setup()
    try {
      await ctx.api('courses', { id: 'la', title: 'Linear Algebra' })
      const fakeModel = {
        id: 'planner-test',
        name: 'Planner Test',
        api: 'openai-responses',
        provider: 'openrouter',
        baseUrl: 'https://example.invalid',
        reasoning: false,
        input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 32000,
        maxTokens: 4096,
      }
      let call = 0
      const models = {
        getModel: () => fakeModel,
        checkAuth: async () => true,
        streamSimple: () => {
          const stream = createAssistantMessageEventStream()
          const turn = call++
          queueMicrotask(() => {
            const base = {
              role: 'assistant' as const,
              api: fakeModel.api,
              provider: fakeModel.provider,
              model: fakeModel.id,
              usage: {
                input: 1,
                output: 1,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 2,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              timestamp: Date.now(),
            }
            if (turn === 0) {
              const toolCall = {
                type: 'toolCall' as const,
                id: 'call-1',
                name: 'list_course_coverage',
                arguments: { courseId: 'la' },
              }
              const msg = { ...base, content: [toolCall], stopReason: 'toolUse' as const }
              stream.push({ type: 'start', partial: { ...msg, content: [] } })
              stream.push({ type: 'done', reason: 'toolUse', message: msg })
              stream.end(msg)
            } else {
              const msg = {
                ...base,
                content: [{ type: 'text' as const, text: 'Planned.' }],
                stopReason: 'stop' as const,
              }
              stream.push({ type: 'start', partial: msg })
              stream.push({ type: 'text_delta', contentIndex: 0, delta: 'Planned.', partial: msg })
              stream.push({ type: 'done', reason: 'stop', message: msg })
              stream.end(msg)
            }
          })
          return stream
        },
      } as unknown as ReturnType<typeof tutorModels>
      const steps: PlanStepEvent[] = []
      let answer = ''
      await runTutorRuntime(
        models,
        {
          provider: 'openrouter',
          model: 'planner-test',
          effort: 'high',
          topic: 'Plan',
          scratch: false,
          messages: [{ role: 'user', text: 'Plan my session' }],
        },
        new AbortController().signal,
        (text) => {
          answer += text
        },
        () => {},
        undefined,
        {
          planSession: { minutes: 45, energy: 'fresh' },
          planningTools: makePlanningTools(ctx.store.db, ctx.store.clock),
          planStepDescriber: makePlanStepDescriber(ctx.store.db),
          searchFiles: () => ({ hits: [] }),
          readPages: () => ({ excerpts: [] }),
          onArtifact: () => {},
        },
        undefined,
        false,
        undefined,
        undefined,
        0,
        (step) => steps.push(step),
      )
      expect(answer).toBe('Planned.')
      expect(steps.map((step) => [step.toolName, step.status])).toEqual([
        ['list_course_coverage', 'running'],
        ['list_course_coverage', 'done'],
      ])
      expect(steps[0]).toMatchObject({
        kind: 'tool',
        label: 'Checking course & section coverage',
        status: 'running',
      })
      expect(steps[1].detail).toMatch(/^1 course · 0 targets/)
      expect(steps[1].endedAt).toBeGreaterThanOrEqual(steps[1].startedAt)
      // Real search_files/read_pages tools return plain text plus count details, not JSON.
      const describer = makePlanStepDescriber(ctx.store.db)
      expect(
        describer.detail(
          'search_files',
          { query: 'eigen' },
          { content: [{ type: 'text', text: 'notes.txt p.1: eigen' }], details: { hits: 2 } },
          false,
        ),
      ).toBe('2 hits')
      expect(
        describer.detail(
          'read_pages',
          { fileId: 'missing-file', from: 2, to: 4 },
          { content: [{ type: 'text', text: '--- notes p.2 ---' }], details: { pages: 3 } },
          false,
        ),
      ).toBe('pp. 2–4')
    } finally {
      await ctx.cleanup()
    }
  })

  it('Stop mid-planning marks the turn stopped and leaves Session Plan untouched', async () => {
    const ctx = setup()
    try {
      const block = await ctx.api('blocks', {
        id: 'plan-stop',
        title: 'Study session',
        mode: 'learn',
        problem: '',
        draft: '',
      })
      await ctx.api('today', { action: 'add', title: 'Existing task', reason: 'Manual' })
      const before = await ctx.api('today')
      let releaseStarted!: () => void
      const started = new Promise<void>((resolve) => {
        releaseStarted = resolve
      })
      ctx.setRun(async (
        _models,
        _chat,
        signal,
        emit,
        _summary,
        _visual,
        kit,
        _images,
        _notebook,
        _ids,
        _diagnostics,
        _uploaded,
        onPlanStep,
      ) => {
        const step: PlanStepEvent = {
          id: 'coverage',
          kind: 'tool',
          toolName: 'list_course_coverage',
          label: 'Checking course & section coverage',
          status: 'running',
          startedAt: ctx.now,
        }
        onPlanStep?.(step)
        kit?.offerTask?.({
          type: 'task-offer',
          tasks: [{ title: 'Should not be saved', reason: 'Aborted' }],
        })
        kit?.onArtifact?.({ type: 'task-offer', tasks: [{ title: 'Should not be saved', reason: 'Aborted' }] })
        releaseStarted()
        await new Promise<void>((_resolve, reject) => {
          if (signal.aborted) {
            reject(Error('Aborted'))
            return
          }
          signal.addEventListener('abort', () => reject(Error('Aborted')), { once: true })
        })
        emit('never reached')
      })
      const pendingResponse = ctx.request('POST', 'chat', planSubmission('plan-stop', 'plan-stop-turn', block.revision))
      await started
      expect((await ctx.api('turns/plan-stop-turn')).status).toBe('pending')
      const stopped = await ctx.api('turns/plan-stop-turn/stop', {})
      expect(stopped.status).toBe('stopped')
      const response = await pendingResponse
      expect(response.statusCode).toBe(200)
      const turn = await ctx.api('turns/plan-stop-turn')
      expect(turn.status).toBe('stopped')
      expect(turn.artifacts ?? []).toEqual([])
      const after = await ctx.api('today')
      expect(after.tasks).toEqual(before.tasks)
      const raw = ctx.store.db.prepare("SELECT status,artifacts FROM turns WHERE id='plan-stop-turn'").get() as {
        status: string
        artifacts: string | null
      }
      expect(raw.status).toBe('stopped')
      expect(raw.artifacts).toBeNull()
    } finally {
      await ctx.cleanup()
    }
  })

  it('Stop during the compile barrier ends the planning turn promptly without running the tutor', async () => {
    let releaseCompile!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseCompile = resolve
    })
    const ctx = setup({
      compileNarrative: async () => {
        await gate
        return {
          title: 'Previous Session',
          narrative: 'Previous session narrative.',
          openThreads: [],
          nextCue: 'Continue.',
        }
      },
    })
    try {
      await ctx.api('blocks', {
        id: 'barrier-old',
        title: 'Study session',
        mode: 'learn',
        problem: '',
        draft: '',
      })
      ctx.store.db
        .prepare(
          "INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt) VALUES('barrier-old-turn','barrier-old',1,'Help','Answer.','message','complete',?)",
        )
        .run(ctx.now)
      const started = await ctx.api('sessions/start', {
        id: 'barrier-new',
        provider: 'openrouter',
        model: 'planner-test',
        effort: 'low',
      })
      expect(started.compilingIds).toEqual(['barrier-old'])
      const revision = (
        ctx.store.db.prepare('SELECT revision FROM blocks WHERE id=?').get('barrier-new') as {
          revision: number
        }
      ).revision
      let ran = false
      ctx.setRun(async () => {
        ran = true
        throw Error('tutor must not run after Stop during the barrier')
      })
      const pendingResponse = ctx.request(
        'POST',
        'chat',
        planSubmission('barrier-new', 'barrier-turn', revision),
      )
      for (let i = 0; i < 100; i++) {
        const probe = await ctx.request('GET', 'turns/barrier-turn')
        if (probe.statusCode === 200 && probe.json().status === 'pending') break
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect((await ctx.api('turns/barrier-turn')).status).toBe('pending')
      const stopStartedAt = Date.now()
      const stopped = await ctx.api('turns/barrier-turn/stop', {})
      expect(stopped.status).toBe('stopped')
      const response = await pendingResponse
      expect(Date.now() - stopStartedAt).toBeLessThan(5000)
      expect(response.statusCode).toBe(200)
      expect(ran).toBe(false)
      expect((await ctx.api('turns/barrier-turn')).status).toBe('stopped')
    } finally {
      releaseCompile()
      await ctx.cleanup()
    }
  })

  it('list_course_coverage rolls multi-section targets under Mixed sections like the dossier', async () => {
    const ctx = setup()
    try {
      const { first } = await seedInvestigationData(ctx)
      ctx.store.db
        .prepare(
          "INSERT INTO section_targets(targetId,section,courseId,createdAt) VALUES(?,'Diagonalization','la',?)",
        )
        .run(first.id, ctx.now)
      const tool = makePlanningTools(ctx.store.db, ctx.store.clock).find(
        (candidate) => candidate.name === 'list_course_coverage',
      )!
      const res = (await tool.execute('coverage-1', { courseId: 'la' })) as {
        content: { text: string }[]
      }
      const parsed = JSON.parse(res.content[0].text) as {
        courses: {
          courseId: string
          totalTargets: number
          sections: { section: string; totalTargets: number }[]
          priorityTargets: { targetId: string; section: string }[]
        }[]
      }
      const course = parsed.courses.find((candidate) => candidate.courseId === 'la')!
      const mixed = course.sections.find((section) => section.section === 'Mixed sections')
      expect(mixed?.totalTargets).toBe(1)
      expect(
        course.priorityTargets.find((target) => target.targetId === first.id)?.section,
      ).toBe('Mixed sections')
      expect(course.sections.find((section) => section.section === 'Eigenvalues')?.totalTargets).toBe(1)
      expect(course.sections.reduce((sum, section) => sum + section.totalTargets, 0)).toBe(
        course.totalTargets,
      )
    } finally {
      await ctx.cleanup()
    }
  })
})
