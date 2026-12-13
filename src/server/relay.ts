import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import type { registerStudy } from './study-store.ts'

type Store = ReturnType<typeof registerStudy>
export type RelayConfig = { url: string; room: string; token: string }
const RECEIVER_ID = 'manta-receiver-v1'
const CAPTURE_ID = /^[a-z0-9-]{12,64}$/
const CAPTURE_COURSE = 'notebook-captures'

function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode })
}
function id(value: unknown) {
  if (typeof value !== 'string' || value.length > 128 || !/^[\w-]+$/.test(value))
    fail(400, 'Invalid ID')
  return value
}
function imageKind(buf: Buffer): 'image' | null {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
    return 'image'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image'
  return null
}

export function registerRelay(
  app: FastifyInstance,
  dir: string,
  store: Store,
  config?: RelayConfig,
  fetchFn: typeof fetch = fetch,
) {
  const db = store.db
  const filesDir = join(dir, 'files')
  mkdirSync(filesDir, { recursive: true, mode: 0o700 })
  function atomic<T>(fn: () => T) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  // Reconcile orphans from a crash between writing an original and its receipt.
  try {
    const orphans = db
      .prepare(
        `SELECT f.id,f.storageKey FROM files f WHERE f.courseId=? AND NOT EXISTS
         (SELECT 1 FROM relay_receipts r WHERE r.fileId=f.id) AND NOT EXISTS
         (SELECT 1 FROM pages p WHERE p.fileId=f.id)`,
      )
      .all(CAPTURE_COURSE) as { id: string; storageKey: string }[]
    for (const o of orphans) {
      db.prepare('DELETE FROM files WHERE id=?').run(o.id)
      try {
        unlinkSync(join(filesDir, o.storageKey))
      } catch {}
    }
  } catch {}

  const state = {
    phase: (config ? 'checking' : 'disabled') as
      'disabled' | 'checking' | 'polling' | 'conflict' | 'error' | 'stopped',
    lastError: undefined as string | undefined,
    lastDeliveryAt: undefined as number | undefined,
  }
  let running = false
  let aborter: AbortController | undefined
  const base = config?.url.replace(/\/$/, '')
  const roomParam = () => `room=${encodeURIComponent(config!.room)}`
  const receiverParam = () => `receiver=${RECEIVER_ID}`
  async function relayFetch(path: string, init?: RequestInit) {
    return fetchFn(`${base}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${config!.token}`, ...(init?.headers ?? {}) },
    })
  }
  function receiptFor(room: string, deliveryId: string, captureId: string | null) {
    const byDelivery = db
      .prepare('SELECT * FROM relay_receipts WHERE room=? AND deliveryId=?')
      .get(room, deliveryId)
    if (byDelivery) return byDelivery
    if (captureId)
      return db
        .prepare('SELECT * FROM relay_receipts WHERE room=? AND captureId=?')
        .get(room, captureId)
    return undefined
  }
  async function ack(deliveryId: string) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await relayFetch(
          `/ack?${roomParam()}&${receiverParam()}&id=${encodeURIComponent(deliveryId)}`,
          { method: 'POST' },
        )
        if (res.status === 204) return true
        if (attempt === 0 && res.status >= 500) continue
        state.lastError = `ack ${res.status}`
        return false
      } catch {
        if (attempt === 1) return false
      }
    }
    return false
  }
  async function process(delivery: Record<string, unknown>) {
    const deliveryId = typeof delivery.deliveryId === 'string' ? delivery.deliveryId : ''
    const type = delivery.type === 'attach' || delivery.type === 'page' ? delivery.type : 'ask'
    const captureId =
      type !== 'page' &&
      typeof delivery.captureId === 'string' &&
      CAPTURE_ID.test(delivery.captureId)
        ? delivery.captureId
        : null
    if (!deliveryId || !CAPTURE_ID.test(deliveryId)) return
    const now = Date.now()
    const common = {
      room: config!.room,
      deliveryId,
      captureId,
      payloadType: type,
      noteName: typeof delivery.noteName === 'string' ? delivery.noteName.slice(0, 300) : null,
      pageKey: typeof delivery.pageKey === 'string' ? delivery.pageKey.slice(0, 80) : null,
      pageNum: Number.isSafeInteger(delivery.pageNum) ? (delivery.pageNum as number) : null,
      queuedMs: Number.isSafeInteger(delivery.queuedMs) ? (delivery.queuedMs as number) : null,
      attempt: Number.isSafeInteger(delivery.attempt) ? (delivery.attempt as number) : null,
    }
    if (receiptFor(common.room, deliveryId, captureId)) {
      await ack(deliveryId)
      return
    }
    const b64 = typeof delivery.pagePngBase64 === 'string' ? delivery.pagePngBase64 : ''
    const buf = b64 ? Buffer.from(b64, 'base64') : Buffer.alloc(0)
    if (!b64 || b64.length > 16_000_000 || !imageKind(buf)) {
      atomic(() =>
        db
          .prepare(
            `INSERT OR IGNORE INTO relay_receipts(room,deliveryId,captureId,payloadType,fileId,state,targetBlockId,noteName,pageKey,pageNum,queuedMs,attempt,createdAt,updatedAt)
             VALUES(?,?,?,?,NULL,'failed',NULL,?,?,?,?,?,?,?)`,
          )
          .run(
            common.room,
            common.deliveryId,
            common.captureId,
            common.payloadType,
            common.noteName,
            common.pageKey,
            common.pageNum,
            common.queuedMs,
            common.attempt,
            now,
            now,
          ),
      )
      await ack(deliveryId)
      return
    }
    const fileId = crypto.randomUUID()
    const hash = createHash('sha256').update(buf).digest('hex')
    const name = [
      common.noteName ?? 'Notebook',
      common.pageNum ? `p.${common.pageNum}` : null,
      type,
    ]
      .filter(Boolean)
      .join(' ')
    // Stage the immutable original locally first; only then commit + ACK.
    writeFileSync(join(filesDir, fileId), buf, { mode: 0o600 })
    atomic(() => {
      db.prepare('INSERT OR IGNORE INTO courses(id,title) VALUES(?,?)').run(
        CAPTURE_COURSE,
        'Notebook captures',
      )
      db.prepare(
        'INSERT INTO files(id,courseId,name,kind,role,status,hash,storageKey,createdAt) VALUES(?,?,?,?,?,?,?,?,?)',
      ).run(fileId, CAPTURE_COURSE, name, 'image', 'material', 'ready', hash, fileId, now)
      db.prepare('INSERT INTO pages(fileId,number,text) VALUES(?,?,?)').run(fileId, 1, '')
      db.prepare(
        `INSERT OR IGNORE INTO relay_receipts(room,deliveryId,captureId,payloadType,fileId,state,targetBlockId,noteName,pageKey,pageNum,queuedMs,attempt,createdAt,updatedAt)
         VALUES(?,?,?,?,?,'staged',NULL,?,?,?,?,?,?,?)`,
      ).run(
        common.room,
        common.deliveryId,
        common.captureId,
        common.payloadType,
        fileId,
        common.noteName,
        common.pageKey,
        common.pageNum,
        common.queuedMs,
        common.attempt,
        now,
        now,
      )
    })
    state.lastDeliveryAt = now
    await ack(deliveryId)
  }
  async function claim(): Promise<boolean> {
    const res = await relayFetch(`/claim?${roomParam()}&${receiverParam()}`, { method: 'POST' })
    return res.status === 204
  }
  async function start() {
    if (!config || running) return
    running = true
    state.phase = 'checking'
    try {
      const events = await relayFetch(`/events?${roomParam()}`)
      if (events.status === 401) {
        state.phase = 'error'
        state.lastError = 'unauthorized'
        running = false
        return
      }
      if (events.ok) {
        const body = (await events.json()) as { receiver?: string | null }
        if (body.receiver && body.receiver !== RECEIVER_ID.slice(0, 8)) {
          state.phase = 'conflict'
          state.lastError = 'room owned by another receiver'
          running = false
          return
        }
      }
      if (!(await claim())) {
        state.phase = 'conflict'
        running = false
        return
      }
    } catch (e) {
      state.phase = 'error'
      state.lastError = e instanceof Error ? e.message : 'relay unreachable'
      running = false
      return
    }
    state.phase = 'polling'
    while (running) {
      aborter = new AbortController()
      try {
        const res = await relayFetch(`/listen?${roomParam()}&${receiverParam()}&ack=1`, {
          method: 'POST',
          signal: aborter.signal,
        })
        if (res.status === 200) {
          const delivery = JSON.parse(await res.text()) as Record<string, unknown>
          await process(delivery)
          continue
        }
        if (res.status === 204) {
          await new Promise((r) => setTimeout(r, 200))
          continue
        }
        if (res.status === 409) {
          state.phase = 'conflict'
          state.lastError = 'room owned by another receiver'
          running = false
          break
        }
        if (res.status === 410) {
          if (!(await claim())) {
            state.phase = 'conflict'
            running = false
            break
          }
          continue
        }
        if (res.status === 401) {
          state.phase = 'error'
          state.lastError = 'unauthorized'
          running = false
          break
        }
        state.lastError = `listen ${res.status}`
        await new Promise((r) => setTimeout(r, 2000))
      } catch (e) {
        if (!running) break
        state.lastError = e instanceof Error ? e.message : 'relay unreachable'
        await new Promise((r) => setTimeout(r, 3000))
      }
    }
  }
  async function stop() {
    running = false
    aborter?.abort()
    if (config && state.phase !== 'disabled') {
      try {
        await relayFetch(`/release?${roomParam()}&${receiverParam()}`, { method: 'POST' })
      } catch {}
    }
    if (config) state.phase = 'stopped'
  }
  app.addHook('onClose', async () => {
    running = false
    aborter?.abort()
  })
  app.get('/api/relay/status', async () => {
    const counts = db
      .prepare('SELECT state,COUNT(*) AS n FROM relay_receipts GROUP BY state')
      .all() as { state: string; n: number }[]
    const byState = Object.fromEntries(counts.map((c) => [c.state, Number(c.n)]))
    return {
      enabled: !!config,
      phase: state.phase,
      room: config?.room ?? null,
      receiverId: RECEIVER_ID,
      lastError: state.lastError ?? null,
      lastDeliveryAt: state.lastDeliveryAt ?? null,
      receipts: byState,
    }
  })
  app.get('/api/relay/receipts', async () =>
    db.prepare('SELECT * FROM relay_receipts ORDER BY createdAt DESC,rowid DESC LIMIT 50').all(),
  )
  app.post<{ Params: { room: string; deliveryId: string } }>(
    '/api/relay/receipts/:room/:deliveryId/associate',
    async (req) => {
      const room = id(req.params.room),
        deliveryId = id(req.params.deliveryId)
      const blockId = id((req.body as { blockId?: unknown })?.blockId)
      if (!db.prepare('SELECT id FROM blocks WHERE id=?').get(blockId)) fail(404, 'Unknown block')
      const receipt = db
        .prepare('SELECT * FROM relay_receipts WHERE room=? AND deliveryId=?')
        .get(room, deliveryId)
      if (!receipt) fail(404, 'Unknown receipt')
      db.prepare(
        'UPDATE relay_receipts SET targetBlockId=?,updatedAt=? WHERE room=? AND deliveryId=?',
      ).run(blockId, Date.now(), room, deliveryId)
      return db
        .prepare('SELECT * FROM relay_receipts WHERE room=? AND deliveryId=?')
        .get(room, deliveryId)
    },
  )
  app.post('/api/relay/stop', async () => {
    await stop()
    return { ok: true }
  })
  app.post('/api/relay/start', async () => {
    if (!config) fail(400, 'Relay receiver is not configured')
    void start()
    return { ok: true }
  })
  if (config) void start()
  return { start, stop, status: () => state }
}
