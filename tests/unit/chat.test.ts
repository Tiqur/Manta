import Fastify from 'fastify'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test, expect } from 'vitest'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerChat } from '../../src/server/chat.ts'
import type { tutorModels, tutor } from '../../src/server/runtime.ts'
import type { Submission } from '../../src/shared/chat.ts'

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
function setup(run: typeof tutor, dir = mkdtempSync(join(tmpdir(), 'turns-'))) {
  const app = Fastify(),
    store = registerStudy(app, dir)
  registerChat(
    app,
    store,
    {
      getModel: (_: string, id: string) => id === 'test',
      checkAuth: async () => true,
    } as unknown as ReturnType<typeof tutorModels>,
    run,
  )
  const post = (url: string, payload: object) =>
    app.inject({ method: 'POST', url: '/api/' + url, payload })
  return {
    app,
    post,
    dir,
    store,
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
