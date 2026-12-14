import Fastify from 'fastify'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test, expect } from 'vitest'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerChat } from '../../src/server/chat.ts'
import { registerLibrary } from '../../src/server/library.ts'
import type { tutorModels, tutor } from '../../src/server/runtime.ts'
import {
  isToolArtifact,
  isVisualSpec,
  type Submission,
  type VisualSpec,
} from '../../src/shared/chat.ts'

const eigen: VisualSpec = {
  version: 1,
  kind: 'eigen',
  matrix: [2, 1, 1, 2],
  angleDeg: 18,
  question: 'Find a direction where the arrows line up.',
}
test('visual specs are versioned and bounded', () => {
  expect(isVisualSpec(eigen)).toBe(true)
  expect(isVisualSpec({ ...eigen, version: 2 })).toBe(false)
  expect(isVisualSpec({ ...eigen, matrix: [1, 2, 3] })).toBe(false)
  expect(isVisualSpec({ ...eigen, matrix: [1, 2, Number.NaN, 4] })).toBe(false)
  expect(isVisualSpec({ ...eigen, angleDeg: 1000 })).toBe(false)
  expect(isVisualSpec({ ...eigen, extra: 1 })).toBe(false)
  expect(isVisualSpec({ ...eigen, question: 'x'.repeat(501) })).toBe(false)
})

const request: Submission = {
  provider: 'openrouter',
  model: 'test',
  effort: 'low',
  turnId: 'one',
  blockId: 'b',
  text: ' x ',
  revision: 0,
  intent: 'message',
}
const initial = { id: 'b', mode: 'learn', title: 'Study', problem: 'Problem', draft: request.text }
function setup(
  run: typeof tutor,
  dir = mkdtempSync(join(tmpdir(), 'turns-')),
  model?: { contextWindow: number; maxTokens: number; input?: string[] },
) {
  const app = Fastify(),
    store = registerStudy(app, dir)
  const lib = registerLibrary(app, dir, store)
  registerChat(
    app,
    store,
    {
      getModel: (_: string, id: string) =>
        model ? (id === 'test' ? model : undefined) : id === 'test',
      checkAuth: async () => true,
    } as unknown as ReturnType<typeof tutorModels>,
    run,
    lib,
  )
  const post = (url: string, payload: object) =>
    app.inject({ method: 'POST', url: '/api/' + url, payload })
  return {
    app,
    post,
    dir,
    store,
    lib,
    workspace: async () => (await app.inject('/api/workspace')).json(),
  }
}
test.each(['complete', 'stop', 'invalid', 'hint'])(
  'M8b: scoped assessment %s',
  async (scenario) => {
    let targetId = '',
      calls = 0
    const a = setup(async (_, chat, signal, emit, summary, visual, kit) => {
      calls++
      const tool = kit?.assessment
      if (!tool) throw Error('missing tool')
      await tool.execute('call', {
        observations: [
          {
            targetId,
            sourceRef: scenario === 'invalid' ? 'turn:forged' : 'turn:one',
            outcome: 'correct',
            help: 'independent',
            reason: 'Correct expansion',
          },
        ],
      })
      if (scenario === 'stop') a.store.finish('one', 'stopped')
      emit('feedback')
    })
    try {
      await a.post('blocks', initial)
      targetId = (
        await a.post('targets', {
          kind: 'procedure',
          title: 'Expansion',
          action: 'Expand',
          countsWhen: 'Without cues',
        })
      ).json().id
      if (scenario === 'hint') {
        a.store.begin({ ...request, turnId: 'cue', intent: 'hint', text: 'Hint' })
        a.store.finish('cue', 'stopped')
      }
      const payload = {
        ...request,
        revision: scenario === 'hint' ? 1 : 0,
        evidence: { targetIds: [targetId] },
      }
      await a.post('chat', payload)
      const replay = (await a.post('chat', payload)).json()
      expect(calls).toBe(1)
      expect(replay.status).toBe(scenario === 'stop' ? 'stopped' : 'complete')
      const [attempt] = (await a.app.inject('/api/blocks/b/attempts')).json()
      if (scenario === 'invalid' || scenario === 'stop') {
        expect(attempt.assessments).toEqual([])
        expect(attempt.assessmentStatus).toBe('pending')
      } else {
        expect(attempt.assessments).toHaveLength(1)
        expect(replay.feedback).toMatchObject([
          { help: scenario === 'hint' ? 'unknown' : 'independent', reason: 'Correct expansion' },
        ])
      }
    } finally {
      await a.app.close()
    }
  },
)
test('commit, stale replay, hint privacy, provider failure, restart and retry context', async () => {
  const prompts: string[][] = []
  const run: typeof tutor = async (_, chat, signal, emit) => {
    prompts.push(chat.messages.map((m) => m.text))
    emit('a')
    if (prompts.length === 2) throw Error('private error')
    emit('b')
  }
  const a = setup(run)
  await a.post('blocks', initial)
  for (const patch of [
    { revision: 1 },
    { text: 'x' },
    { model: 'missing' },
    { intent: 'bogus' },
    { messages: [] },
  ])
    expect((await a.post('chat', { ...request, ...patch })).statusCode).toBeGreaterThanOrEqual(400)
  const response = await a.post('chat', request)
  expect(response.body).toMatch(/accepted.*revision":1.*\n\ndata: .*text":"a"/)
  expect((await a.post('turns/one/stop', {})).json()).toMatchObject({
    status: 'complete',
    tutorText: 'ab',
  })
  expect((await a.post('chat', request)).json().status).toBe('complete')
  for (const patch of [{ blockId: 'other' }, { intent: 'hint' }, { text: 'y' }])
    expect((await a.post('chat', { ...request, ...patch })).statusCode).toBe(409)
  expect((await a.workspace()).active.draft).toBe('')
  await a.app.inject({
    method: 'PATCH',
    url: '/api/blocks/b',
    payload: { revision: 1, action: 'edit', draft: 'private' },
  })
  const hint = { ...request, revision: 2, turnId: 'two', intent: 'hint' as const, text: 'cue' }
  await a.post('chat', hint)
  a.store.begin({ ...hint, turnId: 'crash', revision: 3 })
  await a.app.close()
  const b = setup(run, a.dir)
  for (const [turnId, revision] of [
    ['two', 2],
    ['crash', 3],
  ])
    expect((await b.post('chat', { ...hint, turnId, revision })).json()).toMatchObject({
      status: 'interrupted',
      tutorText: null,
    })
  await b.post('chat', { ...hint, turnId: 'retry', revision: 4 })
  const state = await b.workspace()
  expect(state.active).toMatchObject({ draft: 'private', revision: 5 })
  expect(state.turns.map((t: { id: string }) => t.id)).toEqual(['one', 'two', 'crash', 'retry'])
  expect(prompts).toEqual([['Problem', ' x '], ...Array(2).fill(['Problem', ' x ', 'ab', 'cue'])])
  await b.app.close()
})

test('visuals persist only with the completed turn; invalid specs are dropped', async () => {
  let calls = 0
  const run: typeof tutor = async (_m, chat, signal, emit, _s, onVisual) => {
    calls++
    onVisual?.({ bogus: true } as never)
    onVisual?.(eigen)
    emit('look')
    if (chat.messages.at(-1)?.text === 'hang') {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      return
    }
    emit(' done')
  }
  const { app, post, workspace } = setup(run)
  try {
    await post('blocks', initial)
    const response = await post('chat', request)
    expect(response.body).toContain('"visual"')
    expect((await post('chat', request)).json()).toMatchObject({
      status: 'complete',
      visuals: [eigen],
    })
    expect(calls).toBe(1)
    expect((await workspace()).turns[0].visuals).toEqual([eigen])
    const url = await app.listen({ port: 0, host: '127.0.0.1' })
    const controller = new AbortController()
    const res = await fetch(url + '/api/chat', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...request,
        turnId: 'two',
        revision: 1,
        intent: 'hint',
        text: 'hang',
      }),
    })
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    let data = ''
    while (!data.includes('"visual"')) {
      const next = await reader.read()
      if (next.done) throw Error(data)
      data += next.value
    }
    expect((await post('turns/two/stop', {})).json()).toMatchObject({ status: 'stopped' })
    controller.abort()
    const turns = (await workspace()).turns
    expect(turns[1]).toMatchObject({ status: 'stopped', tutorText: null })
    expect(turns[1].visuals).toBeUndefined()
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test.each(['stopped', 'interrupted'])('real HTTP stream: %s after delta', async (status) => {
  let calls = 0
  const aborted = Promise.withResolvers<void>()
  const { app, post, workspace } = setup(async (_, chat, signal, emit) => {
    calls++
    emit('partial')
    signal.addEventListener('abort', () => aborted.resolve())
    await aborted.promise
  })
  const url = await app.listen({ port: 0, host: '127.0.0.1' })
  try {
    await post('blocks', initial)
    const controller = new AbortController()
    const res = await fetch(url + '/api/chat', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    })
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    let data = ''
    while (!data.includes('partial')) {
      const next = await reader.read()
      if (next.done) throw Error(data)
      data += next.value
    }
    expect((await post('chat', request)).json().status).toBe('pending')
    expect((await post('blocks', { ...initial, id: 'next' })).statusCode).toBe(409)
    expect(
      (await post('chat', { ...request, turnId: 'next', revision: 1, intent: 'hint' })).statusCode,
    ).toBe(409)
    if (status === 'stopped') await post('turns/one/stop', {})
    controller.abort()
    await aborted.promise
    expect((await post('turns/one/stop', {})).json().status).toBe(status)
    expect((await workspace()).turns).toMatchObject([{ userText: ' x ', status, tutorText: null }])
    expect(calls).toBe(1)
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('tool artifacts persist with the completed turn', async () => {
  const run: typeof tutor = async (_m, chat, _signal, emit, _s, _onVisual, toolKit) => {
    const found = toolKit!.searchFiles({ query: 'diagonalization' })
    toolKit!.onArtifact?.({ type: 'search', query: 'diagonalization', hits: found.hits })
    emit('found it')
  }
  const { app, post, workspace } = setup(run)
  try {
    await post('courses', { id: 'c1', title: 'Linear Algebra' })
    const up = await app.inject({
      method: 'POST',
      url: '/api/courses/c1/files?name=notes.txt',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('Diagonalization and eigenvectors'),
    })
    expect(up.statusCode).toBe(200)
    await post('blocks', initial)
    const res = await post('chat', { ...request, text: 'course q', intent: 'hint' })
    expect(res.body).toContain('"tool"')
    const turns = (await workspace()).turns
    expect(turns[0].artifacts).toHaveLength(1)
    expect(turns[0].artifacts[0]).toMatchObject({ type: 'search', query: 'diagonalization' })
    expect(turns[0].artifacts[0].hits[0]).toMatchObject({ name: 'notes.txt', page: 1 })
  } finally {
    await app.close()
  }
})

test('context budget keeps the problem and newest pairs for a small model', async () => {
  const seen: string[][] = []
  const run: typeof tutor = async (_m, chat, _signal, emit) => {
    seen.push(chat.messages.map((m) => m.text))
    emit('ok')
  }
  const { app, post, store, workspace } = setup(run, undefined, {
    contextWindow: 2000,
    maxTokens: 500,
  })
  try {
    await post('blocks', { ...initial, draft: 'seed0' })
    let revision = 0
    for (let i = 0; i < 4; i++) {
      const started = store.begin({
        ...request,
        turnId: 's' + i,
        revision,
        text: 'seed' + i,
        intent: 'message',
      })
      revision = (started as { revision: number }).revision
      store.finish('s' + i, 'complete', 'ans' + i + 'y'.repeat(2000))
      if (i < 3) {
        await app.inject({
          method: 'PATCH',
          url: '/api/blocks/b',
          payload: { revision, action: 'edit', draft: 'seed' + (i + 1) },
        })
        revision++
      }
    }
    const current = (await workspace()).active.revision as number
    await post('chat', {
      ...request,
      turnId: 'final',
      revision: current,
      intent: 'hint',
      text: 'finalq',
    })
    const prompt = seen.at(-1)!
    expect(prompt[0]).toBe('Problem')
    expect(prompt.join('\n')).toContain('ans3')
    expect(prompt.join('\n')).not.toContain('ans0')
    expect(prompt.at(-1)).toBe('finalq')
  } finally {
    await app.close()
  }
})

test('marks artifacts are bounded to valid fractions and kinds', () => {
  const good = {
    type: 'marks',
    pageId: 'page-1',
    marks: [{ kind: 'correction', box: [0.1, 0.2, 0.5, 0.4], text: 'sign error' }],
  }
  expect(isToolArtifact(good)).toBe(true)
  expect(isToolArtifact({ ...good, pageId: '' })).toBe(false)
  expect(isToolArtifact({ ...good, marks: [] })).toBe(false)
  expect(isToolArtifact({ ...good, marks: [{ ...good.marks[0], kind: 'bogus' }] })).toBe(false)
  expect(
    isToolArtifact({ ...good, marks: [{ ...good.marks[0], box: [0.5, 0.2, 0.5, 0.4] }] }),
  ).toBe(false)
  expect(
    isToolArtifact({ ...good, marks: [{ ...good.marks[0], box: [-0.1, 0.2, 0.5, 0.4] }] }),
  ).toBe(false)
  expect(
    isToolArtifact({ ...good, marks: [{ ...good.marks[0], box: [0.1, 0.2, 1.2, 0.4] }] }),
  ).toBe(false)
  expect(isToolArtifact({ ...good, marks: [{ ...good.marks[0], text: 'x'.repeat(301) }] })).toBe(
    false,
  )
})

test('attached notebook pages ride one typed send with page ids; marks persist; toggle-off resends nothing', async () => {
  const seen: { images?: unknown; notebook?: unknown; ids?: unknown }[] = []
  const run: typeof tutor = async (
    _,
    _chat,
    _signal,
    emit,
    _summary,
    _onVisual,
    toolKit,
    images,
    notebook,
    ids,
  ) => {
    seen.push({ images, notebook, ids })
    if (images?.length) {
      toolKit!.onArtifact?.({
        type: 'marks',
        pageId: ids![0] as string,
        marks: [{ kind: 'hint', box: [0.1, 0.1, 0.4, 0.3], text: 'look here' }],
      })
    }
    emit('ok')
  }
  const a = setup(run, mkdtempSync(join(tmpdir(), 'turns-')), {
    contextWindow: 32000,
    maxTokens: 4096,
    input: ['text', 'image'],
  })
  await a.post('blocks', initial)
  mkdirSync(join(a.dir, 'files'), { recursive: true })
  writeFileSync(join(a.dir, 'files', 'pagefile1'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
  const db = a.store.db
  db.prepare("INSERT INTO courses(id,title) VALUES('nb','Notebook captures')").run()
  db.prepare(
    "INSERT INTO files(id,courseId,name,kind,role,status,hash,storageKey,createdAt) VALUES('pagefile1','nb','p.3 ask','image','material','ready','h','pagefile1',1)",
  ).run()
  db.prepare("INSERT INTO pages(fileId,number,text) VALUES('pagefile1',1,'')").run()
  db.prepare(
    `INSERT INTO relay_receipts(room,deliveryId,captureId,payloadType,fileId,state,targetBlockId,noteName,pageKey,pageNum,queuedMs,attempt,createdAt,updatedAt)
     VALUES('r','d1','c1','ask','pagefile1','staged','b','Algebra.note','k1',3,0,1,1,1)`,
  ).run()
  let rev = 0
  const send = async (turnId: string, attach: boolean) => {
    if (turnId !== 'armed-1') {
      const pr = await a.app.inject({
        method: 'PATCH',
        url: '/api/blocks/b',
        payload: { action: 'edit', revision: rev, draft: ' x ' },
      })
      expect(pr.statusCode).toBe(200)
      rev = pr.json().revision
    }
    const res = await a.app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { 'x-manta-attachments': attach ? '1' : '0' },
      payload: { ...request, turnId, revision: rev },
    })
    rev += 1
    return res
  }
  const r1 = await send('armed-1', true)
  expect(r1.statusCode).toBe(200)
  expect(seen[0].notebook).toBe(true)
  expect(seen[0].ids).toEqual(['pagefile1'])
  expect(seen[0].images).toHaveLength(1)
  expect((seen[0].images as { mimeType: string }[])[0].mimeType).toBe('image/png')
  const ws = await a.workspace()
  const turn = ws.turns.find((t: { id: string }) => t.id === 'armed-1')
  expect(turn.artifacts).toEqual([
    {
      type: 'marks',
      pageId: 'pagefile1',
      marks: [{ kind: 'hint', box: [0.1, 0.1, 0.4, 0.3], text: 'look here' }],
    },
  ])
  const receipt = db.prepare('SELECT state,turnId FROM relay_receipts').get() as {
    state: string
    turnId: string
  }
  expect(receipt.state).toBe('submitted')
  expect(receipt.turnId).toBe('armed-1')
  const r2 = await send('armed-2', true)
  expect(r2.statusCode).toBe(200)
  expect(seen[1].images ?? []).toHaveLength(0)
  const r3 = await send('armed-3', false)
  expect(r3.statusCode).toBe(200)
  expect(seen[2].images ?? []).toHaveLength(0)
})

test('scratch images forward to the tutor without notebook guidance; assistance flag sets once', async () => {
  const seen: { images?: unknown; notebook?: unknown }[] = []
  const run: typeof tutor = async (
    _,
    chat,
    _signal,
    emit,
    _summary,
    _onVisual,
    _toolKit,
    images,
    notebook,
  ) => {
    if (chat.scratch) seen.push({ images, notebook })
    emit('side')
  }
  const a = setup(run)
  await a.post('blocks', initial)
  const scratchChat = {
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    topic: 'Study',
    scratch: true,
    messages: [{ role: 'user', text: 'side question' }],
  }
  const res = await a.app.inject({
    method: 'POST',
    url: '/api/scratch',
    headers: {
      'x-manta-images': JSON.stringify([
        {
          type: 'image',
          data: Buffer.from([0x89, 0x50]).toString('base64'),
          mimeType: 'image/png',
        },
      ]),
    },
    payload: scratchChat,
  })
  expect(res.statusCode).toBe(200)
  expect(seen[0].notebook).toBeUndefined()
  expect(seen[0].images).toHaveLength(1)
  const flagged = await a.app.inject({
    method: 'POST',
    url: '/api/blocks/b/assistance',
    payload: {},
  })
  expect(flagged.statusCode).toBe(200)
  expect(flagged.json().assistanceUsed).toBe(1)
  const ws = await a.workspace()
  expect(ws.active.assistanceUsed).toBe(1)
})
