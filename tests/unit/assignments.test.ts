import Fastify from 'fastify'
import { test, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerLibrary } from '../../src/server/library.ts'
import { registerChat } from '../../src/server/chat.ts'
import { buildContextChat } from '../../src/server/chat.ts'
import type { tutor, tutorModels } from '../../src/server/runtime.ts'
import { isToolArtifact, type Chat } from '../../src/shared/chat.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
})

function setup(start = new Date(2026, 11, 14, 10).getTime()) {
  let now = start
  const chats: Chat[] = []
  const run = (async (
    _models: unknown,
    chat: Chat,
    _signal: unknown,
    emit: (text: string) => void,
  ) => {
    chats.push(chat)
    emit('ok')
  }) as unknown as typeof tutor
  const app = Fastify()
  const dir = mkdtempSync(join(tmpdir(), 'manta-assignment-'))
  const store = registerStudy(app, dir, () => now)
  const lib = registerLibrary(app, dir, store)
  registerChat(
    app,
    store,
    {
      getModel: () => ({ contextWindow: 32000, maxTokens: 4096 }),
      checkAuth: async () => true,
    } as unknown as ReturnType<typeof tutorModels>,
    run,
    lib,
  )
  cleanup.push(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  async function request(
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    payload?: object,
    status = 200,
  ) {
    const response = await app.inject({
      method,
      url: '/api/' + url,
      ...(payload === undefined ? {} : { payload }),
    })
    expect(response.statusCode, response.body).toBe(status)
    return response.json()
  }
  const api = (url: string, payload?: object, status = 200) =>
    request(payload === undefined ? 'GET' : 'POST', url, payload, status)
  const patch = (url: string, payload: object, status = 200) =>
    request('PATCH', url, payload, status)
  return {
    app,
    store,
    chats,
    api,
    patch,
    setNow: (value: number) => {
      now = value
    },
    getNow: () => now,
  }
}

async function seedParent(a: ReturnType<typeof setup>) {
  await a.api('blocks', {
    id: 'main',
    title: 'Study chat',
    mode: 'learn',
    problem: '',
    draft: 'plan',
  })
  a.store.begin({
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    blockId: 'main',
    turnId: 'plan-turn',
    intent: 'message',
    text: 'plan',
    revision: 0,
  } as never)
  a.store.finish('plan-turn', 'complete', 'ok')
  return (await a.api('blocks/main')).revision as number
}

async function seedSource(a: ReturnType<typeof setup>) {
  await a.api('courses', { id: 'la', title: 'Linear Algebra' })
  a.store.db
    .prepare(
      `INSERT INTO files(id,courseId,name,kind,role,status,hash,storageKey,createdAt)
       VALUES('file1','la','notes.pdf','pdf','material','ready','hash','file1',?)`,
    )
    .run(a.getNow())
  a.store.db
    .prepare(`INSERT INTO pages(fileId,number,text) VALUES('file1',4,'Diagonalize by cofactors')`)
    .run()
  const t1 = await a.api('targets', {
    courseId: 'la',
    kind: 'procedure',
    title: 'Diagonalize a matrix',
    action: 'Diagonalize',
    countsWhen: 'Independent written diagonalization',
    sourceFileId: 'file1',
    sourcePage: 4,
    section: 'Chapter 2',
  })
  const t2 = await a.api('targets', {
    courseId: 'la',
    kind: 'proof',
    title: 'Prove the spectral theorem',
    action: 'Prove spectral theorem',
    countsWhen: 'Complete proof',
    section: 'Chapter 3',
  })
  return { t1: t1.id as string, t2: t2.id as string }
}

async function recordTurn(
  a: ReturnType<typeof setup>,
  input: {
    blockId: string
    turnId: string
    targetId: string
    outcome?: 'correct' | 'partial' | 'missed' | 'unclear'
    help?: 'independent' | 'assisted' | 'unknown'
    failureMode?: string | null
    reason?: string
  },
) {
  let block = await a.api(`blocks/${input.blockId}`)
  await a.patch(`blocks/${input.blockId}`, {
    revision: block.revision,
    action: 'edit',
    draft: 'work',
  })
  block = await a.api(`blocks/${input.blockId}`)
  const started = a.store.begin({
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    blockId: input.blockId,
    turnId: input.turnId,
    intent: 'message',
    text: 'work',
    revision: block.revision,
  } as never)
  expect(started.existing).toBeUndefined()
  a.store.finish(input.turnId, 'complete', 'feedback')
  const outcome = input.outcome ?? 'correct'
  const help = input.help ?? 'independent'
  a.store.db
    .prepare(
      `INSERT INTO assessments(id,attemptId,turnId,source,effective,supersedesId,note,createdAt)
       VALUES(?,?,?,'tutor',1,NULL,NULL,?)`,
    )
    .run('grade-' + input.turnId, input.turnId, input.turnId, a.getNow())
  a.store.db
    .prepare(
      `INSERT INTO observations(id,attemptId,assessmentId,targetId,revision,sourceRef,outcome,help,failureMode,reason,createdAt)
       VALUES(?,?,?,?,0,?,?,?,?,?,?)`,
    )
    .run(
      'obs-' + input.turnId,
      input.turnId,
      'grade-' + input.turnId,
      input.targetId,
      `turn:${input.turnId}`,
      outcome,
      help,
      input.failureMode ?? null,
      input.reason ?? 'Recorded verdict',
      a.getNow(),
    )
  a.store.db
    .prepare('UPDATE attempts SET assessmentStatus=? WHERE id=?')
    .run(outcome === 'unclear' ? 'disputed' : 'assessed', input.turnId)
}

test('multi-part assignment: atomic start, one active part, idempotent retry, early close incomplete', async () => {
  const a = setup()
  const { t1, t2 } = await seedSource(a)
  const revision = await seedParent(a)
  const payload = {
    id: 'set1',
    title: 'Limits practice',
    courseId: 'la',
    parent: 'main',
    parentRevision: revision,
    parts: [
      { id: 'p1', title: 'Part one', problem: 'Prove A', targetIds: [t1] },
      { id: 'p2', title: 'Part two', problem: 'Prove B', targetIds: [t2] },
      { id: 'p3', title: 'Part three', problem: 'Prove C' },
    ],
  }
  const started = await a.api('assignments', payload)
  expect(started.active).toMatchObject({ id: 'p1', mode: 'practice', status: 'active' })
  expect((await a.api('blocks/main')).status).toBe('paused')
  expect((await a.api('blocks/p2')).status).toBe('paused')
  expect((await a.api('blocks/p3')).status).toBe('paused')
  expect(started.assignments).toHaveLength(1)
  expect(started.assignments[0]).toMatchObject({
    id: 'set1',
    title: 'Limits practice',
    parentId: 'main',
    afterOrdinal: 1,
    status: 'active',
    complete: false,
    verified: 0,
    total: 3,
  })
  expect(started.assignments[0].parts.map((p: { ordinal: number }) => p.ordinal)).toEqual([0, 1, 2])
  expect(started.cards.find((c: { blockId: string }) => c.blockId === 'p1')).toMatchObject({
    assignmentId: 'set1',
    partOrdinal: 0,
  })
  const cards = a.store.db
    .prepare('SELECT blockId,parentId,afterOrdinal,kind FROM study_cards WHERE parentId=? ORDER BY rowid')
    .all('main')
  expect(cards).toEqual([
    { blockId: 'p1', parentId: 'main', afterOrdinal: 1, kind: 'problem' },
    { blockId: 'p2', parentId: 'main', afterOrdinal: 1, kind: 'problem' },
    { blockId: 'p3', parentId: 'main', afterOrdinal: 1, kind: 'problem' },
  ])
  // Retry is idempotent; a conflicting payload with the same ID is rejected.
  expect((await a.api('assignments', payload)).active.id).toBe('p1')
  expect(
    a.store.db.prepare('SELECT count(*) AS n FROM assignments').get(),
  ).toEqual({ n: 1 })
  await a.api('assignments', { ...payload, title: 'Changed' }, 409)
  // Finishing the first part saves it, returns to the parent and leaves the set incomplete.
  const p1 = await a.api('blocks/p1')
  const finished = await a.patch('blocks/p1', { revision: p1.revision, action: 'finish' })
  expect(finished.status).toBe('finished')
  const afterFinish = await a.api('workspace')
  expect(afterFinish.active.id).toBe('main')
  expect(afterFinish.assignments[0]).toMatchObject({
    status: 'paused',
    complete: false,
    verified: 0,
    total: 3,
  })
  expect(afterFinish.assignments[0].parts[0]).toMatchObject({
    blockId: 'p1',
    status: 'finished',
    verified: false,
  })
  // Remaining parts stay paused and resumable one at a time.
  const p2 = await a.api('blocks/p2')
  await a.patch('blocks/p2', { revision: p2.revision, action: 'resume' })
  expect((await a.api('blocks/p2')).status).toBe('active')
  expect((await a.api('blocks/main')).status).toBe('paused')
})

test('per-part eligible evidence verifies same-target siblings, feeds briefs, disputes revert, and closing early stays incomplete', async () => {
  const a = setup()
  const { t1, t2 } = await seedSource(a)
  const revision = await seedParent(a)
  await a.api('assignments', {
    id: 'set2',
    title: 'Spectral practice',
    courseId: 'la',
    parent: 'main',
    parentRevision: revision,
    parts: [
      { id: 'q1', title: 'Cofactor expansion', problem: 'Expand along a row', targetIds: [t1] },
      { id: 'q2', title: 'Second diagonalization', problem: 'Diagonalize another matrix', targetIds: [t1] },
      { id: 'q3', title: 'Spectral proof', problem: 'Prove the theorem', targetIds: [t2] },
    ],
  })
  await recordTurn(a, { blockId: 'q1', turnId: 'turn-q1', targetId: t1, reason: 'Correct cofactors' })
  a.store.db.prepare("UPDATE blocks SET elapsedMs=? WHERE id='q1'").run(6 * 60_000)
  let workspace = await a.api('workspace')
  expect(workspace.assignments[0]).toMatchObject({ verified: 1, total: 3, complete: false })
  await a.patch('blocks/q1', {
    revision: (await a.api('blocks/q1')).revision,
    action: 'finish',
  })
  let p2 = await a.api('blocks/q2')
  await a.patch('blocks/q2', { revision: p2.revision, action: 'resume' })
  await recordTurn(a, { blockId: 'q2', turnId: 'turn-q2', targetId: t1, reason: 'Correct second matrix' })
  workspace = await a.api('workspace')
  // Same target, same study day: both distinct parts verify through their own attempts.
  expect(workspace.assignments[0]).toMatchObject({ verified: 2, total: 3, complete: false })
  expect(workspace.assignments[0].parts[1].verified).toBe(true)
  await a.patch('blocks/q2', {
    revision: (await a.api('blocks/q2')).revision,
    action: 'finish',
  })
  let p3 = await a.api('blocks/q3')
  await a.patch('blocks/q3', { revision: p3.revision, action: 'resume' })
  // A non-finished part brief covers only its own block, never a sibling's observations.
  const coldBrief = await a.api('blocks/q3')
  expect(coldBrief.brief.problems).toHaveLength(1)
  expect(coldBrief.brief.problems[0]).toMatchObject({
    blockId: 'q3',
    measuredTime: false,
    verified: false,
    observations: [],
  })
  await recordTurn(a, {
    blockId: 'q3',
    turnId: 'turn-q3',
    targetId: t2,
    outcome: 'partial',
    help: 'assisted',
    failureMode: 'proof_gap',
    reason: 'Missing spectral step',
  })
  await a.patch('blocks/q3', {
    revision: (await a.api('blocks/q3')).revision,
    action: 'finish',
  })
  workspace = await a.api('workspace')
  expect(workspace.assignments[0]).toMatchObject({
    status: 'incomplete',
    complete: false,
    verified: 2,
    total: 3,
  })
  const brief = await a.api('blocks/q1')
  expect(brief.brief.assignment).toMatchObject({
    id: 'set2',
    position: 1,
    total: 3,
    verified: 2,
    complete: false,
    status: 'incomplete',
  })
  expect(brief.brief.problems).toHaveLength(3)
  expect(brief.brief.problems[0]).toMatchObject({
    blockId: 'q1',
    elapsedMs: 360000,
    measuredTime: true,
    verified: true,
  })
  expect(brief.brief.problems[0].targets[0]).toMatchObject({
    id: t1,
    source: { fileId: 'file1', name: 'notes.pdf', page: 4 },
  })
  expect(brief.brief.problems[1].measuredTime).toBe(false)
  expect(brief.brief.problems[2]).toMatchObject({
    verified: false,
    measuredTime: false,
  })
  expect(brief.brief.strengths.map((o: { reason: string }) => o.reason)).toEqual([
    'Correct cofactors',
    'Correct second matrix',
  ])
  expect(brief.brief.stickingPoints[0]).toMatchObject({
    outcome: 'partial',
    help: 'assisted',
    failureMode: 'proof_gap',
    reason: 'Missing spectral step',
    blockId: 'q3',
  })
  // Finish recap carries the structured brief and source-linked problem data.
  const parent = await a.api('blocks/main')
  const recap = a.store.begin({
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    blockId: 'main',
    turnId: 'recap-q3',
    intent: 'message',
    text: 'debrief',
    revision: parent.revision,
    followupCard: 'q3',
  } as never)
  if (recap.existing) throw Error('unexpected replay')
  expect(recap.finishedStudy!.brief!.problems).toHaveLength(3)
  expect(recap.finishedStudy!.brief!.problems[0].targets[0].source).toMatchObject({
    fileId: 'file1',
    page: 4,
  })
  expect(recap.finishedStudy!.brief!.stickingPoints[0].reason).toBe('Missing spectral step')
  a.store.finish('recap-q3', 'complete', 'recap ok')
  // Recent normal Orchestrator context also carries the bounded brief, but a graded attempt does not.
  const parentNow = await a.api('blocks/main')
  await a.patch('blocks/main', { revision: parentNow.revision, action: 'edit', draft: 'next' })
  const normal = a.store.begin({
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    blockId: 'main',
    turnId: 'normal-main',
    intent: 'message',
    text: 'next',
    revision: (await a.api('blocks/main')).revision,
  } as never)
  if (normal.existing) throw Error('unexpected replay')
  expect(normal.recentStudy!.length).toBeGreaterThan(0)
  expect(JSON.stringify(normal.recentStudy)).toContain('"problems"')
  a.store.finish('normal-main', 'stopped')
  const parentGraded = await a.api('blocks/main')
  await a.patch('blocks/main', {
    revision: parentGraded.revision,
    action: 'edit',
    draft: 'graded answer',
  })
  const graded = a.store.begin({
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    blockId: 'main',
    turnId: 'graded-main',
    intent: 'message',
    text: 'graded answer',
    revision: (await a.api('blocks/main')).revision,
    evidence: { targetIds: [t2] },
  } as never)
  if (graded.existing) throw Error('unexpected replay')
  expect(graded.recentStudy).toEqual([])
  const context = buildContextChat(
    { contextWindow: 32000, maxTokens: 4096 },
    { ...graded, dossier: 'D' },
    { provider: 'openrouter', model: 'test', effort: 'low', text: 'graded answer' },
  )
  expect(JSON.stringify(context.messages)).not.toContain('Missing spectral step')
  a.store.finish('graded-main', 'stopped')
  // Disputing one verified observation removes that part's verification and completion.
  await a.api('attempts/turn-q1/override', {
    observationId: 'obs-turn-q1',
    outcome: 'unclear',
    reason: 'Misread my own work',
  })
  workspace = await a.api('workspace')
  expect(workspace.assignments[0]).toMatchObject({
    status: 'incomplete',
    complete: false,
    verified: 1,
    total: 3,
  })
})

test('assignment shape and request validation reject malformed sets and interrupted work never verifies', async () => {
  const a = setup()
  const { t1 } = await seedSource(a)
  const revision = await seedParent(a)
  const valid = {
    id: 'vset',
    title: 'Validated set',
    courseId: 'la',
    parent: 'main',
    parentRevision: revision,
    parts: [
      { id: 'g1', title: 'First', problem: 'Do first', targetIds: [t1] },
      { id: 'g2', title: 'Second', problem: 'Do second' },
    ],
  }
  await a.api('assignments', { ...valid, parts: [valid.parts[0]] }, 400)
  await a.api('assignments', { ...valid, parts: [valid.parts[0], { ...valid.parts[0] }] }, 400)
  await a.api(
    'assignments',
    { ...valid, parts: [valid.parts[0], { ...valid.parts[1], targetIds: ['missing-target'] }] },
    400,
  )
  await a.api('assignments', valid)
  expect(
    isToolArtifact({
      type: 'study-card',
      kind: 'problem',
      topic: 'Set',
      parts: [{ topic: 'One' }, { topic: 'Two' }],
    }),
  ).toBe(true)
  expect(
    isToolArtifact({
      type: 'study-card',
      kind: 'problem',
      topic: 'Set',
      parts: [{ topic: 'One' }],
    }),
  ).toBe(false)
  expect(
    isToolArtifact({
      type: 'study-card',
      kind: 'problem',
      topic: 'Set',
      taskId: 'task',
      parts: [{ topic: 'One' }, { topic: 'Two' }],
    }),
  ).toBe(false)
  expect(
    isToolArtifact({
      type: 'study-card',
      kind: 'lesson',
      topic: 'Set',
      parts: [{ topic: 'One' }, { topic: 'Two' }],
    }),
  ).toBe(false)

  const block = await a.api('blocks/g1')
  await a.patch('blocks/g1', { revision: block.revision, action: 'edit', draft: 'work' })
  a.store.begin({
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    blockId: 'g1',
    turnId: 'interrupted-turn',
    intent: 'message',
    text: 'work',
    revision: (await a.api('blocks/g1')).revision,
  } as never)
  a.store.finish('interrupted-turn', 'interrupted')
  a.store.db
    .prepare(
      `INSERT INTO assessments(id,attemptId,turnId,source,effective,supersedesId,note,createdAt)
       VALUES('grade-interrupted','interrupted-turn','interrupted-turn','tutor',1,NULL,NULL,?)`,
    )
    .run(a.getNow())
  a.store.db
    .prepare(
      `INSERT INTO observations(id,attemptId,assessmentId,targetId,revision,sourceRef,outcome,help,failureMode,reason,createdAt)
       VALUES('obs-interrupted','interrupted-turn','grade-interrupted',?,0,'turn:interrupted-turn','correct','independent',NULL,'staged even if forged',?)`,
    )
    .run(t1, a.getNow())
  const workspace = await a.api('workspace')
  expect(workspace.assignments[0]).toMatchObject({ verified: 0, total: 2, complete: false })
  expect(workspace.assignments[0].parts[0].verified).toBe(false)
})

test('assignment export/import preserves parts and validates ownership; legacy archive still imports', async () => {
  const a = setup()
  const { t1, t2 } = await seedSource(a)
  const revision = await seedParent(a)
  await a.api('assignments', {
    id: 'set3',
    title: 'Export set',
    courseId: 'la',
    parent: 'main',
    parentRevision: revision,
    parts: [
      { id: 'e1', title: 'Export one', problem: 'Do one', targetIds: [t1] },
      { id: 'e2', title: 'Export two', problem: 'Do two', targetIds: [t2] },
    ],
  })
  await recordTurn(a, { blockId: 'e1', turnId: 'turn-e1', targetId: t1, reason: 'Verified export' })
  const archive = await a.api('export')
  expect(archive.evidence.assignments).toHaveLength(1)
  expect(archive.evidence.assignment_parts).toHaveLength(2)

  const b = setup()
  await b.api('import', archive)
  await b.api('import', archive)
  const imported = await b.api('workspace')
  expect(imported.assignments).toHaveLength(1)
  expect(imported.assignments[0]).toMatchObject({
    id: 'set3',
    title: 'Export set',
    parentId: 'main',
    afterOrdinal: 1,
    verified: 1,
    total: 2,
    complete: false,
    status: 'active',
  })
  expect(imported.assignments[0].parts.map((p: { blockId: string; verified: boolean }) => [p.blockId, p.verified])).toEqual([
    ['e1', true],
    ['e2', false],
  ])

  const legacy = structuredClone(archive)
  delete legacy.evidence.assignments
  delete legacy.evidence.assignment_parts
  const c = setup()
  await c.api('import', legacy)
  expect(await c.api('workspace')).toMatchObject({ assignments: [] })

  const tampered = structuredClone(archive)
  tampered.evidence.assignment_parts[1].blockId = 'e1'
  const d = setup()
  await d.api('import', tampered, 400)
  expect(d.store.db.prepare('SELECT count(*) AS n FROM assignments').get()).toEqual({ n: 0 })
})
