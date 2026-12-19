import Fastify from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { ImageContent } from '@earendil-works/pi-ai'
import { test, expect } from 'vitest'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerRelay, isValidBbox } from '../../src/server/relay.ts'
import { registerLibrary } from '../../src/server/library.ts'
import { registerChat } from '../../src/server/chat.ts'
import type { tutor, tutorModels } from '../../src/server/runtime.ts'
import type { Chat } from '../../src/shared/chat.ts'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const PNG2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6])

function stubWorker(owner?: string) {
  const app = Fastify()
  const pending: { id: string; payload: Record<string, unknown>; receiver?: string }[] = []
  const ackAttempts: string[] = []
  let currentOwner = owner
  let claims = 0
  let failAcks = 0
  let failListens = 0
  app.addHook('onRequest', async (req, res) => {
    if (req.headers.authorization !== 'Bearer test-token') return res.code(401).send()
  })
  app.get('/events', async () => ({
    receiver: currentOwner ? currentOwner.slice(0, 8) : null,
    listening: false,
    queued: pending.length,
  }))
  app.post('/claim', async (req, res) => {
    claims++
    currentOwner = (req.query as { receiver: string }).receiver
    return res.code(204).send()
  })
  app.post('/listen', async (req, res) => {
    if (failListens > 0) {
      failListens--
      return res.code(503).send()
    }
    const q = req.query as { receiver: string; ack?: string }
    if (currentOwner !== q.receiver) return res.code(currentOwner ? 409 : 410).send()
    const item = pending[0]
    if (!item) return res.code(204).send()
    item.receiver = q.receiver
    return res.send({ deliveryId: item.id, attempt: 1, queuedMs: 5, ...item.payload })
  })
  app.post('/ack', async (req, res) => {
    const q = req.query as { receiver: string; id: string }
    ackAttempts.push(q.id)
    if (failAcks > 0) {
      failAcks--
      return res.code(500).send()
    }
    const idx = pending.findIndex((p) => p.id === q.id)
    if (idx >= 0 && pending[idx].receiver === q.receiver) pending.splice(idx, 1)
    else if (idx >= 0) return res.code(409).send()
    return res.code(204).send()
  })
  app.post('/release', async (_req, res) => {
    currentOwner = undefined
    return res.code(204).send()
  })
  return {
    app,
    ackAttempts,
    pending,
    get claims() {
      return claims
    },
    queue(id: string, payload: Record<string, unknown>) {
      pending.push({ id, payload })
    },
    setOwner(v?: string) {
      currentOwner = v
    },
    setFailAcks(n: number) {
      failAcks = n
    },
    setFailListens(n: number) {
      failListens = n
    },
  }
}

type FakeModel = {
  id: string
  input: string[]
  contextWindow?: number
  maxTokens?: number
}

function fakeModels(
  catalog: Record<string, { connected: boolean; models: FakeModel[] }>,
): ReturnType<typeof tutorModels> {
  return {
    getModel: (provider: string, id: string) => catalog[provider]?.models.find((m) => m.id === id),
    getModels: (provider: string) => catalog[provider]?.models ?? [],
    checkAuth: async (provider: string) => Boolean(catalog[provider]?.connected),
  } as unknown as ReturnType<typeof tutorModels>
}

async function waitFor(fn: () => boolean | Promise<boolean>, label: string) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw Error('Timed out waiting for ' + label)
}

const ask = (
  captureId: string,
  pngB64: string = PNG.toString('base64'),
  extra: Record<string, unknown> = {},
) => ({
  type: 'ask',
  captureId,
  pagePngBase64: pngB64,
  noteName: 'Algebra',
  pageKey: 'note-alg-1',
  pageNum: 3,
  ...extra,
})

test('receiver never steals an owned room', async ({ onTestFinished }) => {
  const stub = stubWorker('someone-else-uuid')
  const dir = mkdtempSync(join(tmpdir(), 'manta-relay-'))
  const app = Fastify()
  const store = registerStudy(app, dir)
  registerRelay(app, dir, store, {
    url: await stub.app.listen({ port: 0, host: '127.0.0.1' }),
    room: 'testroom',
    token: 'test-token',
  })
  onTestFinished(async () => {
    await app.close()
    await stub.app.close()
    rmSync(dir, { recursive: true })
  })
  await waitFor(async () => {
    const status = await app.inject('/api/relay/status').then((r) => r.json())
    return status.phase === 'conflict'
  }, 'conflict phase')
  expect(stub.claims).toBe(0)
  // Explicit Connect force-claims, like the userscript does on interaction.
  await app.inject({ method: 'POST', url: '/api/relay/start', payload: {} })
  await waitFor(async () => {
    const status = await app.inject('/api/relay/status').then((r) => r.json())
    return status.phase === 'polling'
  }, 'polling after force claim')
  expect(stub.claims).toBeGreaterThan(0)
  // The previous conflict error must not linger once this receiver is polling.
  const status = await app.inject('/api/relay/status').then((r) => r.json())
  expect(status.lastError).toBeNull()
})

test('stages deliveries once, quarantines malformed, survives restart redelivery', async ({
  onTestFinished,
}) => {
  const stub = stubWorker()
  const stubUrl = await stub.app.listen({ port: 0, host: '127.0.0.1' })
  const dir = mkdtempSync(join(tmpdir(), 'manta-relay-'))
  let app = Fastify()
  const start = () => {
    const fresh = Fastify()
    const store = registerStudy(fresh, dir)
    registerLibrary(fresh, dir, store)
    registerRelay(fresh, dir, store, { url: stubUrl, room: 'testroom', token: 'test-token' })
    return fresh
  }
  app = start()
  onTestFinished(async () => {
    await app.close()
    await stub.app.close()
    rmSync(dir, { recursive: true })
  })
  stub.queue('delivery-000001', ask('capture-000001'))
  stub.queue('delivery-000002', { ...ask('capture-000002'), type: 'attach' })
  stub.queue('delivery-000001', ask('capture-000001'))
  stub.queue(
    'delivery-000003',
    ask('capture-000003', Buffer.from('not an image').toString('base64')),
  )
  const receipts = async () => app.inject('/api/relay/receipts').then((r) => r.json())
  await waitFor(async () => (await receipts()).length === 3, 'three receipts')
  const rows = await receipts()
  expect(rows.map((r: { state: string }) => r.state).sort()).toEqual(['failed', 'staged', 'staged'])
  expect(stub.ackAttempts.filter((id) => id === 'delivery-000001')).toHaveLength(2)
  const staged = rows.find(
    (r: { payloadType: string; state: string }) => r.payloadType === 'ask' && r.state === 'staged',
  )
  expect(staged.fileId).toBeTruthy()
  const original = await app.inject(`/api/files/${staged.fileId}/original`)
  expect(original.statusCode).toBe(200)
  expect(original.rawPayload.equals(PNG)).toBe(true)
  const block = await app
    .inject({
      method: 'POST',
      url: '/api/blocks',
      payload: { id: 'blk1', title: 'Study', mode: 'learn', problem: '', draft: '' },
    })
    .then((r) => r.json())
  const associated = await app
    .inject({
      method: 'POST',
      url: `/api/relay/receipts/testroom/${staged.deliveryId}/associate`,
      payload: { blockId: block.id },
    })
    .then((r) => r.json())
  expect(associated.targetBlockId).toBe('blk1')
  await app.inject({ method: 'POST', url: '/api/relay/stop', payload: {} })
  const stopped = await app.inject('/api/relay/status').then((r) => r.json())
  expect(stopped.phase).toBe('stopped')
  await app.close()
  app = start()
  stub.queue('delivery-000001', ask('capture-000001'))
  await waitFor(
    () => stub.ackAttempts.filter((id) => id === 'delivery-000001').length >= 3,
    're-ack after restart',
  )
  expect(await receipts()).toHaveLength(3)
}, 15000)

test('staged page received before a sole active block is associated on restart', async ({
  onTestFinished,
}) => {
  const stub = stubWorker()
  const stubUrl = await stub.app.listen({ port: 0, host: '127.0.0.1' })
  const dir = mkdtempSync(join(tmpdir(), 'manta-relay-reconcile-'))
  const start = () => {
    const app = Fastify()
    const store = registerStudy(app, dir)
    registerRelay(app, dir, store, { url: stubUrl, room: 'testroom', token: 'test-token' })
    return app
  }
  let app = start()
  onTestFinished(async () => {
    await app.close()
    await stub.app.close()
    rmSync(dir, { recursive: true })
  })
  stub.queue('delivery-orphan01', { ...ask('capture-orphan01'), type: 'attach' })
  const receipts = async () => app.inject('/api/relay/receipts').then((r) => r.json())
  await waitFor(async () => (await receipts()).length === 1, 'orphan staged')
  expect((await receipts())[0]).toMatchObject({ state: 'staged', targetBlockId: null })

  await app.inject({
    method: 'POST',
    url: '/api/blocks',
    payload: { id: 'blk1', title: 'Calc', mode: 'learn', problem: 'Integrate x.', draft: '' },
  })
  await app.close()
  app = start()
  expect((await receipts())[0]).toMatchObject({ state: 'staged', targetBlockId: 'blk1' })
})

test('M5c: fresh ask auto-submits once with image, preserves unsent draft, and next typed turn omits image', async ({
  onTestFinished,
}) => {
  const stub = stubWorker()
  const stubUrl = await stub.app.listen({ port: 0, host: '127.0.0.1' })
  const dir = mkdtempSync(join(tmpdir(), 'manta-relay-m5c-'))
  const app = Fastify()
  const store = registerStudy(app, dir)
  const lib = registerLibrary(app, dir, store)
  const models = fakeModels({
    'openai-codex': { connected: false, models: [{ id: 'codex-v', input: ['text', 'image'] }] },
    openrouter: {
      connected: true,
      models: [
        { id: 'text-only', input: ['text'] },
        { id: 'vision-1', input: ['text', 'image'], contextWindow: 32000, maxTokens: 4096 },
      ],
    },
  })
  const calls: { chat: Chat; images?: ImageContent[] }[] = []
  const run: typeof tutor = async (_m, chat, _sig, emit, _s, _v, kit, images) => {
    calls.push({ chat, images })
    if (images?.length && kit?.assessment) {
      expect(kit.searchFiles).toBeUndefined()
      expect(kit.readPages).toBeUndefined()
      const file = store.db.prepare('SELECT fileId FROM relay_receipts WHERE turnId IS NOT NULL').get()!
      await kit.assessment.execute('grade', { observations: [{
        targetId, sourceRef: `file:${file.fileId}`, outcome: 'correct', help: 'independent', reason: 'Correct roots',
      }] })
    }
    emit('Checked your step.')
  }
  const chatCtrl = registerChat(app, store, models, run, lib)
  registerRelay(app, dir, store, { url: stubUrl, room: 'testroom', token: 'test-token' }, fetch, {
    models,
    run,
    lib,
    track: chatCtrl.track,
  })
  onTestFinished(async () => {
    await app.close()
    await stub.app.close()
    rmSync(dir, { recursive: true })
  })

  const targetId = (await app.inject({ method: 'POST', url: '/api/targets', payload: {
    title: 'Eigenvalues', kind: 'procedure', action: 'Solve', countsWhen: 'Without cues',
  } })).json().id
  await app.inject({ method: 'POST', url: '/api/today', payload: { action: 'add', targetId } })
  const task = async () => (await app.inject('/api/today')).json().tasks[0]
  await app.inject({
    method: 'POST',
    url: '/api/blocks',
    payload: {
      id: 'blk1',
      title: 'Eigenvalues',
      cardKind: 'problem', parent: null, parentRevision: null, taskId: (await task()).id, format: 'written',
      mode: 'practice',
      problem: 'Find eigenvalues of A.',
      cardBrief: 'SECRET_SOLUTION_42',
      draft: 'unsent private draft',
    },
  })
  stub.queue('delivery-auto01', {
    ...ask('capture-auto01'),
    prompt: '',
    bbox: { left: 0.1, top: 0.2, right: 0.8, bottom: 0.9 },
  })
  await waitFor(async () => {
    const ws = await app.inject('/api/workspace').then((r) => r.json())
    return ws.turns.length === 1 && ws.turns[0].status === 'complete'
  }, 'auto-submitted turn complete')

  expect(calls).toHaveLength(1)
  expect(calls[0].chat.provider).toBe('openrouter')
  expect(calls[0].chat.model).toBe('vision-1')
  expect(calls[0].chat.messages.map((m) => m.text)).toEqual([
    'Find eigenvalues of A.',
    'Check my handwriting on this page.',
  ])
  expect(calls[0].chat.messages.map((m) => m.text).join(' ')).not.toContain('unsent private draft')
  expect(calls[0].images).toEqual([
    { type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' },
  ])

  const ws = await app.inject('/api/workspace').then((r) => r.json())
  expect(ws.active.draft).toBe('unsent private draft')
  expect((await task()).complete).toBe(true)
  expect(ws.turns[0]).toMatchObject({
    blockId: 'blk1',
    userText: 'Check my handwriting on this page.',
    tutorText: 'Checked your step.',
    intent: 'message',
    status: 'complete',
  })
  const rows = await app.inject('/api/relay/receipts').then((r) => r.json())
  expect(rows[0]).toMatchObject({
    deliveryId: 'delivery-auto01',
    state: 'submitted',
    targetBlockId: 'blk1',
    turnId: ws.turns[0].id,
  })
  // No base64 stored in turns table.
  const rawTurn = store.db
    .prepare('SELECT userText,tutorText FROM turns WHERE id=?')
    .get(ws.turns[0].id) as {
    userText: string
    tutorText: string
  }
  expect(rawTurn.userText).not.toContain(PNG.toString('base64'))

  // Next typed turn does not re-send the image.
  const nextRes = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      provider: 'openrouter',
      model: 'vision-1',
      effort: 'low',
      blockId: 'blk1',
      turnId: 'typed-2',
      revision: ws.active.revision,
      text: 'unsent private draft',
      intent: 'message',
    },
  })
  expect(store.db.prepare('SELECT attemptId,revision FROM attempt_work WHERE turnId=?').get('typed-2'))
    .toEqual({ attemptId: ws.turns[0].id, revision: 1 })
  expect(nextRes.statusCode).toBe(200)
  expect(calls).toHaveLength(2)
  expect(calls[1].images).toBeUndefined()
  expect(calls[1].chat.messages[0].text).toContain('Find eigenvalues of A.')
  expect(calls[1].chat.messages.slice(1).map((m) => m.text)).toEqual([
    'Check my handwriting on this page.',
    'Checked your step.',
    'unsent private draft',
  ])
})

test('M5c: quick-check full-page ask uses a bounded prompt, defaults empty prompt, and keeps guards', async ({
  onTestFinished,
}) => {
  const stub = stubWorker()
  const stubUrl = await stub.app.listen({ port: 0, host: '127.0.0.1' })
  const dir = mkdtempSync(join(tmpdir(), 'manta-relay-quick-'))
  const app = Fastify()
  const store = registerStudy(app, dir)
  const lib = registerLibrary(app, dir, store)
  const models = fakeModels({
    openrouter: {
      connected: true,
      models: [{ id: 'vision-1', input: ['text', 'image'], contextWindow: 32000, maxTokens: 4096 }],
    },
  })
  const prompts: string[] = []
  const hold = Promise.withResolvers<void>()
  let holdNext = false
  const run: typeof tutor = async (_m, chat, _s, emit) => {
    prompts.push(chat.messages.at(-1)?.text ?? '')
    if (holdNext) {
      holdNext = false
      await hold.promise
    }
    emit('ok')
  }
  registerRelay(app, dir, store, { url: stubUrl, room: 'testroom', token: 'test-token' }, fetch, {
    models,
    run,
    lib,
  })
  onTestFinished(async () => {
    hold.resolve()
    await app.close()
    await stub.app.close()
    rmSync(dir, { recursive: true })
  })

  await app.inject({
    method: 'POST',
    url: '/api/blocks',
    payload: {
      id: 'blkq',
      title: 'Quick check',
      mode: 'practice',
      problem: 'Solve x + 2 = 5.',
      draft: 'unsent quick-check draft',
    },
  })
  const receipts = async () => app.inject('/api/relay/receipts').then((r) => r.json())
  const block = async () => app.inject('/api/blocks/blkq').then((r) => r.json())
  const waitForTurn = async (n: number) =>
    waitFor(async () => {
      const b = await block()
      return b.turns.length === n && b.turns[n - 1].status === 'complete'
    }, `turn ${n} complete`)

  // Full-page (bbox: null) ask auto-submits the chosen prompt.
  stub.queue('delivery-quick01', {
    ...ask('capture-quick01'),
    bbox: null,
    prompt: '  How   is\nthis so far?  ',
  })
  await waitForTurn(1)
  expect(prompts[0]).toBe('How is this so far?')
  expect((await block()).turns[0]).toMatchObject({
    userText: 'How is this so far?',
    tutorText: 'ok',
    status: 'complete',
  })

  // Empty prompt falls back to the existing default.
  stub.queue('delivery-quick02', { ...ask('capture-quick02'), bbox: null, prompt: ' \n\t ' })
  await waitForTurn(2)
  expect(prompts[1]).toBe('Check my handwriting on this page.')

  // Overlong prompt collapses whitespace and clamps to 280 characters.
  const longPrompt = 'step '.repeat(80).trim()
  const expectedLong = longPrompt.slice(0, 280)
  stub.queue('delivery-quick03', { ...ask('capture-quick03'), prompt: longPrompt })
  await waitForTurn(3)
  expect(prompts[2]).toBe(expectedLong)
  expect(prompts[2]).toHaveLength(280)

  // Stale and retried asks with prompts stay staged.
  stub.queue('delivery-qstale1', {
    ...ask('capture-qstale1'),
    prompt: 'STALE_PROMPT',
    queuedMs: 15_001,
  })
  stub.queue('delivery-qretry1', {
    ...ask('capture-qretry1'),
    prompt: 'RETRY_PROMPT',
    attempt: 2,
  })
  await waitFor(async () => {
    const rows = await receipts()
    return ['delivery-qstale1', 'delivery-qretry1'].every((id) =>
      rows.some((r: { deliveryId: string; state: string }) => r.deliveryId === id && r.state === 'staged'),
    )
  }, 'stale and retry staged')
  expect(prompts).toHaveLength(3)

  // A quick-check ask arriving while a turn is pending stays staged.
  holdNext = true
  stub.queue('delivery-qhold01', { ...ask('capture-qhold01'), prompt: 'HOLD_PROMPT' })
  await waitFor(() => prompts.length === 4, 'held quick-check dispatch')
  stub.queue('delivery-qbusy01', { ...ask('capture-qbusy01'), prompt: 'BUSY_PROMPT' })
  await waitFor(async () => {
    const row = (await receipts()).find(
      (r: { deliveryId: string }) => r.deliveryId === 'delivery-qbusy01',
    )
    return row?.state === 'staged'
  }, 'busy quick-check staged')
  expect(prompts).toHaveLength(4)
  hold.resolve()
  await waitForTurn(4)

  // Exam-mode target stages even with an otherwise valid quick-check prompt.
  store.db.prepare("UPDATE blocks SET mode='exam' WHERE id='blkq'").run()
  stub.queue('delivery-qexam01', { ...ask('capture-qexam01'), prompt: 'EXAM_PROMPT' })
  await waitFor(async () => {
    const row = (await receipts()).find(
      (r: { deliveryId: string }) => r.deliveryId === 'delivery-qexam01',
    )
    return row?.state === 'staged'
  }, 'exam quick-check staged')
  expect(prompts).toHaveLength(4)
  expect((await block()).draft).toBe('unsent quick-check draft')
}, 15000)

test('M5c: eligibility gates (attach, stale, retried, dryRun, no active block, busy, no vision model, provider error)', async ({
  onTestFinished,
}) => {
  const stub = stubWorker()
  const stubUrl = await stub.app.listen({ port: 0, host: '127.0.0.1' })
  const dir = mkdtempSync(join(tmpdir(), 'manta-relay-gates-'))
  const app = Fastify()
  const store = registerStudy(app, dir)
  const lib = registerLibrary(app, dir, store)
  let visionEnabled = false
  let failNext = false
  const hold = Promise.withResolvers<void>()
  let holdNext = false
  let dispatches = 0
  const models = {
    getModel: (_p: string, id: string) =>
      id === 'v1' ? { id: 'v1', input: visionEnabled ? ['text', 'image'] : ['text'] } : undefined,
    getModels: (p: string) =>
      p === 'openrouter' ? [{ id: 'v1', input: visionEnabled ? ['text', 'image'] : ['text'] }] : [],
    checkAuth: async (p: string) => p === 'openrouter',
  } as unknown as ReturnType<typeof tutorModels>
  const run: typeof tutor = async (_m, _c, _s, emit) => {
    dispatches++
    if (failNext) {
      failNext = false
      throw Error('provider down')
    }
    if (holdNext) {
      holdNext = false
      await hold.promise
    }
    emit('ok')
  }
  registerRelay(app, dir, store, { url: stubUrl, room: 'testroom', token: 'test-token' }, fetch, {
    models,
    run,
    lib,
  })
  onTestFinished(async () => {
    hold.resolve()
    await app.close()
    await stub.app.close()
    rmSync(dir, { recursive: true })
  })

  const receipts = async () => app.inject('/api/relay/receipts').then((r) => r.json())

  // 1. No active block => stage only.
  stub.queue('delivery-noactive', ask('capture-noactive'))
  await waitFor(async () => (await receipts()).length === 1, 'no-active receipt')
  expect(dispatches).toBe(0)

  // Create active block.
  await app.inject({
    method: 'POST',
    url: '/api/blocks',
    payload: { id: 'blk1', title: 'Calc', mode: 'learn', problem: 'Integrate x.', draft: '' },
  })

  // 2. Non-vision model => stage only, targetBlockId recorded.
  stub.queue('delivery-novision', ask('capture-novision'))
  await waitFor(async () => (await receipts()).length === 2, 'novision receipt')
  expect(
    (await receipts()).find((r: { deliveryId: string }) => r.deliveryId === 'delivery-novision'),
  ).toMatchObject({
    state: 'staged',
    targetBlockId: 'blk1',
  })
  expect(dispatches).toBe(0)

  // Enable vision.
  visionEnabled = true

  // 3. attach, stale (>15s), retried (attempt=2), dryRun => all stage only, 0 dispatches.
  stub.queue('delivery-attach01', { ...ask('capture-attach01'), type: 'attach' })
  stub.queue('delivery-stale001', { ...ask('capture-stale001'), queuedMs: 15_001 })
  stub.queue('delivery-retry001', { ...ask('capture-retry001'), attempt: 2 })
  stub.queue('delivery-dryrun01', { ...ask('capture-dryrun01'), dryRun: true })
  await waitFor(async () => (await receipts()).length === 6, 'gate receipts')
  expect(dispatches).toBe(0)
  // Staged pages pre-associate with the sole active block so the next typed
  // send can attach them without a manual "+" click; they still never auto-submit.
  const stagedGates = (await receipts()).filter(
    (r: { deliveryId: string }) =>
      ['delivery-attach01', 'delivery-stale001', 'delivery-retry001', 'delivery-dryrun01'].includes(
        r.deliveryId,
      ),
  )
  expect(stagedGates).toHaveLength(4)
  for (const row of stagedGates)
    expect(row).toMatchObject({ state: 'staged', targetBlockId: 'blk1' })

  // 4. Provider error => turn interrupted, receipt stays staged with targetBlockId, no retry loop.
  failNext = true
  stub.queue('delivery-fail0001', ask('capture-fail0001'))
  await waitFor(async () => {
    const ws = await app.inject('/api/workspace').then((r) => r.json())
    return ws.turns.length === 1 && ws.turns[0].status === 'interrupted'
  }, 'failed dispatch turn interrupted')
  await waitFor(async () => {
    const r = (await receipts()).find(
      (x: { deliveryId: string }) => x.deliveryId === 'delivery-fail0001',
    )
    return r?.state === 'staged'
  }, 'failed receipt reverted to staged')
  expect(dispatches).toBe(1)
  expect(
    (await receipts()).find((x: { deliveryId: string }) => x.deliveryId === 'delivery-fail0001'),
  ).toMatchObject({ state: 'staged', targetBlockId: 'blk1' })

  // 5. Busy block: first ask holds in flight, second ask arrives while pending => stage only.
  holdNext = true
  stub.queue('delivery-busy0001', ask('capture-busy0001'))
  await waitFor(() => dispatches === 2, 'first busy dispatch started')
  stub.queue('delivery-busy0002', ask('capture-busy0002'))
  await waitFor(async () => (await receipts()).length === 9, 'second busy receipt staged')
  expect(dispatches).toBe(2)
  expect(
    (await receipts()).find((x: { deliveryId: string }) => x.deliveryId === 'delivery-busy0002'),
  ).toMatchObject({ state: 'staged', targetBlockId: 'blk1' })
  hold.resolve()
  await waitFor(async () => {
    const ws = await app.inject('/api/workspace').then((r) => r.json())
    return ws.turns.some((t: { status: string }) => t.status === 'complete')
  }, 'held turn completes')
  expect(dispatches).toBe(2)
})

test('M5c: model selection uses block recent turn, else MANTA_RELAY_MODEL override', async ({
  onTestFinished,
}) => {
  const stub = stubWorker()
  const stubUrl = await stub.app.listen({ port: 0, host: '127.0.0.1' })
  const dir = mkdtempSync(join(tmpdir(), 'manta-relay-model-'))
  const app = Fastify()
  const store = registerStudy(app, dir)
  const lib = registerLibrary(app, dir, store)
  const models = fakeModels({
    'openai-codex': {
      connected: true,
      models: [{ id: 'codex-v', input: ['text', 'image'] }],
    },
    openrouter: {
      connected: true,
      models: [
        { id: 'anthropic/claude-v', input: ['text', 'image'] },
        { id: 'google/gemini-v', input: ['text', 'image'] },
      ],
    },
  })
  const used: { provider: string; model: string }[] = []
  const run: typeof tutor = async (_m, chat, _s, emit) => {
    used.push({ provider: chat.provider, model: chat.model })
    emit('ok')
  }
  registerChat(app, store, models, run, lib)
  registerRelay(app, dir, store, { url: stubUrl, room: 'testroom', token: 'test-token' }, fetch, {
    models,
    run,
    lib,
    modelOverride: 'openrouter/anthropic/claude-v',
  })
  onTestFinished(async () => {
    await app.close()
    await stub.app.close()
    rmSync(dir, { recursive: true })
  })

  // Fresh block with no prior turns -> uses MANTA_RELAY_MODEL override (split on first '/').
  await app.inject({
    method: 'POST',
    url: '/api/blocks',
    payload: { id: 'b1', title: 'B1', mode: 'learn', problem: 'P1', draft: '' },
  })
  stub.queue('delivery-mod0001', ask('capture-mod0001'))
  await waitFor(() => used.length === 1, 'override dispatch')
  expect(used[0]).toEqual({ provider: 'openrouter', model: 'anthropic/claude-v' })

  // New block with a prior turn on google/gemini-v -> uses block's most recent turn model.
  await app.inject({
    method: 'POST',
    url: '/api/blocks',
    payload: { id: 'b2', title: 'B2', mode: 'learn', problem: 'P2', draft: 'hi' },
  })
  await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      provider: 'openrouter',
      model: 'google/gemini-v',
      effort: 'low',
      blockId: 'b2',
      turnId: 'seed-1',
      revision: 0,
      text: 'hi',
      intent: 'message',
    },
  })
  stub.queue('delivery-mod0002', ask('capture-mod0002'))
  await waitFor(() => used.length === 3, 'recent turn model dispatch')
  expect(used[2]).toEqual({ provider: 'openrouter', model: 'google/gemini-v' })
})

test('M5d: lost ACK + task switch + duplicate captureId + crash between submit and ACK', async ({
  onTestFinished,
}) => {
  const stub = stubWorker()
  const stubUrl = await stub.app.listen({ port: 0, host: '127.0.0.1' })
  const dir = mkdtempSync(join(tmpdir(), 'manta-relay-m5d-ack-'))
  const models = fakeModels({
    openrouter: { connected: true, models: [{ id: 'v1', input: ['text', 'image'] }] },
  })
  let dispatches = 0
  const run: typeof tutor = async (_m, _c, _s, emit) => {
    dispatches++
    emit('answer-a')
  }
  const makeApp = () => {
    const app = Fastify()
    const store = registerStudy(app, dir)
    const lib = registerLibrary(app, dir, store)
    registerRelay(app, dir, store, { url: stubUrl, room: 'testroom', token: 'test-token' }, fetch, {
      models,
      run,
      lib,
    })
    return { app, store }
  }
  let current = makeApp()
  onTestFinished(async () => {
    await current.app.close()
    await stub.app.close()
    rmSync(dir, { recursive: true })
  })

  // Block A is active.
  await current.app.inject({
    method: 'POST',
    url: '/api/blocks',
    payload: { id: 'blkA', title: 'Block A', mode: 'learn', problem: 'Prob A', draft: '' },
  })

  // Drop the first two ACK attempts (covers the 2-attempt retry in ack()) so delivery-lost01 stays un-ACKed on worker.
  stub.setFailAcks(2)
  stub.queue('delivery-lost01', ask('capture-lost01'))
  await waitFor(async () => {
    const blkA = await current.app.inject('/api/blocks/blkA').then((r) => r.json())
    return blkA.turns.length === 1 && blkA.turns[0].status === 'complete'
  }, 'Block A turn completed despite lost ACK')

  // Task switch to Block B!
  await current.app.inject({
    method: 'POST',
    url: '/api/blocks',
    payload: { id: 'blkB', title: 'Block B', mode: 'learn', problem: 'Prob B', draft: '' },
  })

  // Worker redelivers the un-ACKed delivery + a duplicate send with a NEW deliveryId but SAME captureId.
  stub.queue('delivery-dup002', ask('capture-lost01'))
  await waitFor(
    () =>
      stub.ackAttempts.includes('delivery-dup002') &&
      stub.ackAttempts.filter((id) => id === 'delivery-lost01').length >= 3,
    'redelivery and duplicate captureId re-ACKed',
  )

  // Restart server and redeliver again (simulates crash between submit and ACK).
  await current.app.close()
  current = makeApp()
  stub.queue('delivery-lost01', ask('capture-lost01'))
  await waitFor(
    () => stub.ackAttempts.filter((id) => id === 'delivery-lost01').length >= 4,
    'post-restart redelivery re-ACKed',
  )

  const blkA = await current.app.inject('/api/blocks/blkA').then((r) => r.json())
  const blkB = await current.app.inject('/api/blocks/blkB').then((r) => r.json())
  const rows = await current.app.inject('/api/relay/receipts').then((r) => r.json())
  const files = current.store.db.prepare('SELECT id FROM files').all()
  expect(dispatches).toBe(1)
  expect(files).toHaveLength(1)
  expect(rows).toHaveLength(1)
  expect(blkA.turns).toHaveLength(1)
  expect(blkB.turns).toHaveLength(0)
}, 15000)

test('M5d: invalid crop, two tabs/contexts, context overflow, page queue & attach isolation, disconnect recovery', async ({
  onTestFinished,
}) => {
  expect(isValidBbox({ left: 0.1, top: 0.1, right: 0.9, bottom: 0.9 })).toBe(true)
  expect(isValidBbox({ left: 0.5, top: 0.1, right: 0.5, bottom: 0.9 })).toBe(false)
  expect(isValidBbox({ left: -0.1, top: 0.1, right: 0.9, bottom: 0.9 })).toBe(false)
  expect(isValidBbox({ left: 0.1, top: 0.1, right: 1.2, bottom: 0.9 })).toBe(false)
  expect(isValidBbox({ left: Number.NaN, top: 0.1, right: 0.9, bottom: 0.9 })).toBe(false)

  const stub = stubWorker()
  const stubUrl = await stub.app.listen({ port: 0, host: '127.0.0.1' })
  const dir = mkdtempSync(join(tmpdir(), 'manta-relay-m5d-all-'))
  const app = Fastify()
  const store = registerStudy(app, dir)
  const lib = registerLibrary(app, dir, store)
  // Small context window: 3800 - 500 reserve - 800 sys - ~1000 primary = ~1500 -> fits at most 1 extra page image.
  const models = fakeModels({
    openrouter: {
      connected: true,
      models: [{ id: 'small-v', input: ['text', 'image'], contextWindow: 3800, maxTokens: 500 }],
    },
  })
  const seen: { blockTopic: string; messages: string[]; imageCount: number }[] = []
  const run: typeof tutor = async (_m, chat, _s, emit, _sm, _v, _tk, images) => {
    seen.push({
      blockTopic: chat.topic,
      messages: chat.messages.map((m) => m.text),
      imageCount: images?.length ?? 0,
    })
    emit('ok')
  }
  registerRelay(app, dir, store, { url: stubUrl, room: 'testroom', token: 'test-token' }, fetch, {
    models,
    run,
    lib,
  })
  onTestFinished(async () => {
    await app.close()
    await stub.app.close()
    rmSync(dir, { recursive: true })
  })

  // Two tabs: Tab 1 creates Block A (rev 0), Tab 2 switches to Block B.
  await app.inject({
    method: 'POST',
    url: '/api/blocks',
    payload: { id: 'tabA', title: 'Tab A', mode: 'learn', problem: 'Prob A', draft: '' },
  })
  await app.inject({
    method: 'POST',
    url: '/api/blocks',
    payload: { id: 'tabB', title: 'Tab B', mode: 'learn', problem: 'Prob B', draft: '' },
  })
  // Tab 1 stale edit gets 409.
  const staleEdit = await app.inject({
    method: 'PATCH',
    url: '/api/blocks/tabA',
    payload: { revision: 0, action: 'edit', draft: 'stale' },
  })
  expect(staleEdit.statusCode).toBe(409)

  // Invalid crop preserves immutable full original as staged only (0 dispatches).
  stub.queue('delivery-badcrop1', {
    ...ask('capture-badcrop1'),
    bbox: { left: 0.8, top: 0.2, right: 0.2, bottom: 0.9 },
  })
  // Ask explicitly targeting paused Tab A -> stage only.
  stub.queue('delivery-paused01', { ...ask('capture-paused01'), targetBlockId: 'tabA' })
  const receipts = async () => app.inject('/api/relay/receipts').then((r) => r.json())
  await waitFor(async () => (await receipts()).length === 2, 'badcrop and paused staged')
  const badCropRow = (await receipts()).find(
    (r: { deliveryId: string }) => r.deliveryId === 'delivery-badcrop1',
  )
  expect(badCropRow.state).toBe('staged')
  const orig = await app.inject(`/api/files/${badCropRow.fileId}/original`)
  expect(orig.statusCode).toBe(200)
  expect(orig.rawPayload.equals(PNG)).toBe(true)
  expect(seen).toHaveLength(0)

  // Seed long history on Tab B to test context overflow trimming.
  for (let i = 0; i < 4; i++) {
    const rev = (await app.inject('/api/blocks/tabB').then((r) => r.json())).revision
    await app.inject({
      method: 'PATCH',
      url: '/api/blocks/tabB',
      payload: { revision: rev, action: 'edit', draft: 'q' + i },
    })
    store.begin({
      provider: 'openrouter',
      model: 'small-v',
      effort: 'low',
      blockId: 'tabB',
      turnId: 'hist-' + i,
      revision: rev + 1,
      text: 'q' + i,
      intent: 'message',
    })
    store.finish('hist-' + i, 'complete', 'a' + i + 'z'.repeat(2400))
  }

  // Queue 8 edited pages for note-alg-1 (with page 1 replaced once) + 2 from another notebook + 1 attach.
  for (let p = 1; p <= 8; p++) {
    stub.queue(`delivery-page000${p}`, {
      type: 'page',
      pageKey: 'note-alg-1',
      noteName: 'Algebra',
      pageNum: p,
      pagePngBase64: PNG.toString('base64'),
    })
  }
  // Replace page 1 with newer snapshot.
  stub.queue('delivery-page1rep', {
    type: 'page',
    pageKey: 'note-alg-1',
    noteName: 'Algebra',
    pageNum: 1,
    pagePngBase64: PNG2.toString('base64'),
  })
  // Different notebook pages must never cross notebooks.
  stub.queue('delivery-other001', {
    type: 'page',
    pageKey: 'note-other-9',
    noteName: 'Topology',
    pageNum: 1,
    pagePngBase64: PNG2.toString('base64'),
  })
  // Attach never submits and never consumes the page queue.
  stub.queue('delivery-attach99', { ...ask('capture-attach99'), type: 'attach' })

  await waitFor(async () => (await receipts()).length === 13, 'pages and attach staged')
  expect(seen).toHaveLength(0)

  // Simulate transient disconnect (/listen 503) followed by recovery and fresh ask on Tab B.
  stub.setFailListens(1)
  stub.queue('delivery-askfinal', ask('capture-askfinal', PNG.toString('base64'), { pageNum: 9 }))
  await waitFor(() => seen.length === 1, 'recovered ask auto-submitted on Tab B')

  expect(seen[0].blockTopic).toBe('Tab B')
  // Problem and current prompt preserved; old overflowing history dropped; extra images bounded by context window (<= 2 total).
  expect(seen[0].messages[0]).toBe('Prob B')
  expect(seen[0].messages.at(-1)).toBe('Check my handwriting on this page.')
  expect(seen[0].messages.join('\n')).not.toContain('a0')
  expect(seen[0].imageCount).toBeGreaterThanOrEqual(1)
  expect(seen[0].imageCount).toBeLessThanOrEqual(2)
  // Attach never submitted.
  expect(
    (await receipts()).find((r: { deliveryId: string }) => r.deliveryId === 'delivery-attach99')
      .state,
  ).toBe('staged')
}, 15000)

test('staged receipt can be deleted once; submitted/unknown cannot', async ({ onTestFinished }) => {
  const stub = stubWorker()
  const stubUrl = await stub.app.listen({ port: 0, host: '127.0.0.1' })
  const dir = mkdtempSync(join(tmpdir(), 'manta-relay-'))
  const app = Fastify()
  const store = registerStudy(app, dir)
  registerLibrary(app, dir, store)
  registerRelay(app, dir, store, { url: stubUrl, room: 'testroom', token: 'test-token' })
  onTestFinished(async () => {
    await app.close()
    await stub.app.close()
    rmSync(dir, { recursive: true })
  })
  stub.queue('delivery-del-1', { ...ask('capture-del-1'), type: 'attach' })
  const receipts = async () => app.inject('/api/relay/receipts').then((r) => r.json())
  await waitFor(async () => (await receipts()).length === 1, 'one staged receipt')
  const row = (await receipts())[0]
  const del = await app.inject({
    method: 'DELETE',
    url: '/api/relay/receipts/testroom/delivery-del-1',
  })
  expect(del.statusCode).toBe(200)
  expect(await receipts()).toEqual([])
  expect((await app.inject(`/api/files/${row.fileId}/original`)).statusCode).toBe(404)
  const again = await app.inject({
    method: 'DELETE',
    url: '/api/relay/receipts/testroom/delivery-del-1',
  })
  expect(again.statusCode).toBe(404)
})
