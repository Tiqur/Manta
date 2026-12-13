import Fastify from 'fastify'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test, expect } from 'vitest'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerChat } from '../../src/server/chat.ts'
import { registerLibrary } from '../../src/server/library.ts'
import type { tutorModels, tutor } from '../../src/server/runtime.ts'
import { isVisualSpec, type Submission, type VisualSpec } from '../../src/shared/chat.ts'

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
  model?: { contextWindow: number; maxTokens: number },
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
