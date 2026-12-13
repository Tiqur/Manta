import Fastify from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test, expect } from 'vitest'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerRelay } from '../../src/server/relay.ts'
import { registerLibrary } from '../../src/server/library.ts'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
function stubWorker(owner?: string) {
  const app = Fastify()
  const pending: { id: string; payload: Record<string, unknown>; receiver?: string }[] = []
  const ackAttempts: string[] = []
  let currentOwner = owner
  let claims = 0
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
    get claims() {
      return claims
    },
    queue(id: string, payload: Record<string, unknown>) {
      pending.push({ id, payload })
    },
    setOwner(v?: string) {
      currentOwner = v
    },
  }
}
async function waitFor(fn: () => boolean | Promise<boolean>, label: string) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw Error('Timed out waiting for ' + label)
}
const ask = (captureId: string, pngB64: string = PNG.toString('base64')) => ({
  type: 'ask',
  captureId,
  pagePngBase64: pngB64,
  noteName: 'Algebra',
  pageNum: 3,
  prompt: 'why?',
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
  const staged = rows.find((r: { payloadType: string; state: string }) => r.payloadType === 'ask' && r.state === 'staged')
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
