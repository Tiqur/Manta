import { createHash } from 'node:crypto'
import { assessmentFor } from './assessment.ts'
import {
  buildSemesterDossier,
  estimateDossierTokens,
} from './dossier.ts'
import { mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ImageContent } from '@earendil-works/pi-ai'
import type { FastifyInstance } from 'fastify'
import {
  isVisualSpec,
  providers,
  type Effort,
  type Provider,
  type ToolArtifact,
  type VisualSpec,
} from '../shared/chat.ts'
import { buildContextChat, IMAGE_TOKEN_ESTIMATE } from './chat.ts'
import { access, guided } from './access.ts'
import type { registerLibrary } from './library.ts'
import type { tutor, tutorModels } from './runtime.ts'
import type { registerStudy } from './study-store.ts'

type Store = ReturnType<typeof registerStudy>
type Library = ReturnType<typeof registerLibrary>
type Models = ReturnType<typeof tutorModels>

export type RelayConfig = { url: string; room: string; token: string }
export type RelaySubmitDeps = {
  models: Models
  run: typeof tutor
  lib?: Library
  modelOverride?: string
  effort?: Effort
  track?: (turnId: string, controller: AbortController | null) => void
}

const RECEIVER_ID = 'manta-receiver-v1'
const CAPTURE_ID = /^[a-z0-9-]{12,64}$/
const CAPTURE_COURSE = 'notebook-captures'
const STALE_MS = 15_000
const MAX_CONTEXT_PAGES = 6
const DEFAULT_PROMPT = 'Check my handwriting on this page.'
const MAX_PROMPT_CHARS = 280

export function relayPrompt(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_PROMPT
  const collapsed = value.replace(/\s+/g, ' ').trim()
  return collapsed ? collapsed.slice(0, MAX_PROMPT_CHARS) : DEFAULT_PROMPT
}

type ModelLike = {
  id: string
  input?: unknown
  contextWindow?: number
  maxTokens?: number
}

function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode })
}
function id(value: unknown) {
  if (typeof value !== 'string' || value.length > 128 || !/^[\w-]+$/.test(value))
    fail(400, 'Invalid ID')
  return value
}
function imageMime(buf: Buffer): 'image/png' | 'image/jpeg' | null {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
    return 'image/png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  return null
}
export function isValidBbox(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value !== 'object' || Array.isArray(value)) return false
  const b = value as Record<string, unknown>
  const nums = [b.left, b.top, b.right, b.bottom]
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return false
  const [left, top, right, bottom] = nums as [number, number, number, number]
  return left >= 0 && top >= 0 && right <= 1 && bottom <= 1 && right > left && bottom > top
}
function storedBbox(value: unknown): string | null {
  if (!isValidBbox(value) || !value || typeof value !== 'object') return null
  const b = value as Record<string, unknown>
  return JSON.stringify({ left: b.left, top: b.top, right: b.right, bottom: b.bottom })
}
function supportsVision(model: unknown): model is ModelLike {
  if (!model || typeof model !== 'object') return false
  const input = (model as { input?: unknown }).input
  return Array.isArray(input) && input.includes('image')
}

export function registerRelay(
  app: FastifyInstance,
  dir: string,
  store: Store,
  config?: RelayConfig,
  fetchFn: typeof fetch = fetch,
  submit?: RelaySubmitDeps,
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
  let userStopped = false
  let closing = false
  let aborter: AbortController | undefined
  const inFlight = new Set<AbortController>()
  const pageQueue = new Map<
    string,
    Map<number, { fileId: string; mimeType: 'image/png' | 'image/jpeg'; updatedAt: number }>
  >()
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

  async function selectVisionModel(
    blockId: string,
  ): Promise<{ provider: Provider; model: string; modelObj: ModelLike } | null> {
    if (!submit) return null
    const { models, modelOverride } = submit
    // 1. Block's most recent turn model, if it exists, is connected, and supports image input.
    const recent = store.lastModelForBlock(blockId)
    if (recent && providers.includes(recent.provider as Provider)) {
      const provider = recent.provider as Provider
      const m = models.getModel(provider, recent.model)
      if (supportsVision(m) && (await models.checkAuth(provider)))
        return { provider, model: recent.model, modelObj: m }
    }
    // 2. Explicit env override MANTA_RELAY_MODEL=provider/model (split on first '/').
    if (modelOverride && modelOverride.trim()) {
      const trimmed = modelOverride.trim()
      const slash = trimmed.indexOf('/')
      if (slash <= 0 || slash === trimmed.length - 1) return null
      const provider = trimmed.slice(0, slash) as Provider
      const modelId = trimmed.slice(slash + 1)
      if (!providers.includes(provider)) return null
      const m = models.getModel(provider, modelId)
      if (supportsVision(m) && (await models.checkAuth(provider)))
        return { provider, model: modelId, modelObj: m }
      return null
    }
    // If the block already had a turn on a non-vision or disconnected model and no override is set,
    // do not silently switch providers; stage for manual association instead.
    if (recent) return null
    // 3. First connected provider's first model that supports image input.
    for (const provider of providers) {
      if (!(await models.checkAuth(provider))) continue
      const candidate = models.getModels(provider).find((m) => supportsVision(m))
      if (candidate && supportsVision(candidate))
        return { provider, model: candidate.id, modelObj: candidate }
    }
    return null
  }

  function resolveTarget(delivery: Record<string, unknown>) {
    const activeBlocks = db
      .prepare("SELECT id,title,mode,problem,status,revision FROM blocks WHERE status='active'")
      .all() as {
      id: string
      title: string
      mode: string
      problem: string
      status: string
      revision: number
    }[]
    const requested =
      typeof delivery.targetBlockId === 'string' && /^[\w-]+$/.test(delivery.targetBlockId)
        ? delivery.targetBlockId
        : null
    if (requested) {
      const match = activeBlocks.find((b) => b.id === requested)
      return match ?? null
    }
    return activeBlocks.length === 1 ? activeBlocks[0] : null
  }

  // Stage receipts on the unambiguous active block so "Pages: on" rides the
  // next typed send, even when auto-submit is skipped (busy, attach, stale).
  // Existing unassociated staged pages are reconciled the same way on restart.
  const stagedTarget = (delivery: Record<string, unknown> = {}) => {
    const target = resolveTarget(delivery)
    return target && target.mode !== 'exam' ? target.id : null
  }
  try {
    const orphanTarget = stagedTarget()
    if (orphanTarget) {
      db.prepare(
        "UPDATE relay_receipts SET targetBlockId=?,updatedAt=? WHERE state='staged' AND targetBlockId IS NULL",
      ).run(orphanTarget, Date.now())
    }
  } catch {}

  async function maybeAutoSubmit(
    delivery: Record<string, unknown>,
    common: {
      room: string
      deliveryId: string
      payloadType: 'ask' | 'attach' | 'page'
      pageKey: string | null
      pageNum: number | null
      queuedMs: number | null
      attempt: number | null
    },
    b64: string,
    mimeType: 'image/png' | 'image/jpeg',
  ) {
    if (!submit) return
    // Rule 1: only 'ask' (lasso) auto-submits; 'attach' and 'page' never submit.
    if (common.payloadType !== 'ask') return
    // Rule 2: fresh first delivery only (attempt === 1, queuedMs <= 15s, not dryRun).
    if (common.attempt !== 1) return
    if (common.queuedMs === null || common.queuedMs < 0 || common.queuedMs > STALE_MS) return
    if (delivery.dryRun === true) return
    // Validate optional lasso crop box; invalid crop preserves full original as staged only.
    if (!isValidBbox(delivery.bbox)) return
    // Rule 3: exactly one unambiguous active target block.
    const target = resolveTarget(delivery)
    if (!target) return
    // Rule 6 (M12 exam guard): exams are not built yet; skip tutoring during any exam sitting.
    if (target.mode === 'exam') return
    // Rule 4: busy block (or any pending turn) => stage only.
    if (db.prepare("SELECT 1 FROM turns WHERE status='pending' LIMIT 1").get()) return
    // Rule 5: vision-capable authenticated model must be available server-side.
    const chosen = await selectVisionModel(target.id)
    if (!chosen) return
    const promptText = relayPrompt(delivery.prompt)
    const turnId = `relay-${crypto.randomUUID()}`
    const started = store.beginRelay({
      turnId,
      blockId: target.id,
      text: promptText,
      provider: chosen.provider,
      model: chosen.model,
      room: common.room,
      deliveryId: common.deliveryId,
    })
    if (!started) return
    const policy = access(db,target.id,turnId)
    const dossier = policy.planner
      ? buildSemesterDossier(db, store.clock(), { contextWindow: chosen.modelObj.contextWindow })
      : undefined

    // Gather up to 6 other edited pages from the SAME notebook (never cross notebooks),
    // bounded by the model's context budget.
    const images: ImageContent[] = [{ type: 'image', data: b64, mimeType }]
    const notebookIds: string[] = []
    const primary = db
      .prepare('SELECT fileId FROM relay_receipts WHERE room=? AND deliveryId=?')
      .get(common.room, common.deliveryId) as { fileId: string | null } | undefined
    if (primary?.fileId) notebookIds.push(primary.fileId)
    if (common.pageKey && !policy.cold) {
      const queued = pageQueue.get(common.pageKey)
      if (queued && queued.size > 0) {
        const estimate = estimateDossierTokens
        const contextWindow = chosen.modelObj.contextWindow ?? 32000
        const reserve = Math.min(chosen.modelObj.maxTokens ?? 4096, 8192)
        const availableForExtras =
          contextWindow -
          reserve -
          (policy.planner ? 6500 : 3500) -
          estimate(started.problem) -
          estimate(promptText) -
          estimateDossierTokens(dossier ?? '') -
          IMAGE_TOKEN_ESTIMATE
        const maxExtra = Math.min(
          MAX_CONTEXT_PAGES,
          Math.max(0, Math.floor(availableForExtras / IMAGE_TOKEN_ESTIMATE)),
        )
        const candidates = [...queued.entries()]
          .filter(([num]) => num !== common.pageNum)
          .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
          .slice(0, maxExtra)
          .sort((a, b) => a[0] - b[0])
        for (const [, entry] of candidates) {
          try {
            const extraB64 = readFileSync(join(filesDir, entry.fileId)).toString('base64')
            images.push({ type: 'image', data: extraB64, mimeType: entry.mimeType })
            notebookIds.push(entry.fileId)
          } catch {}
        }
        pageQueue.delete(common.pageKey)
      }
    }

    const chat = buildContextChat(
      chosen.modelObj,
      policy.cold ? {topic:started.topic,problem:policy.problem,history:[]} : { ...started, dossier },
      {
        provider: chosen.provider,
        model: chosen.model,
        effort: submit.effort ?? 'medium',
        text: promptText,
      },
      images.length,
    )

    const controller = new AbortController()
    inFlight.add(controller)
    submit.track?.(turnId, controller)
    void (async () => {
      let answer = ''
      const visuals: VisualSpec[] = []
      const artifacts: ToolArtifact[] = []
      try {
        const assessment = submit.lib ? assessmentFor(db, turnId) : undefined
        await submit.run(
          submit.models,
          chat,
          controller.signal,
          (text) => {
            answer += text
          },
          () => {},
          (spec) => {
            if (isVisualSpec(spec) && visuals.length < 4) visuals.push(spec)
          },
          submit.lib
            ? {
                dossier,
                searchFiles: policy.cold ? undefined : submit.lib.searchFiles,
                assessment: assessment?.tool,
                readPages: policy.cold ? undefined : submit.lib.readPages,
                coursesNote: policy.cold ? undefined : submit.lib.courseNote() + (policy.planner ? '' : '\n'+guided(db,target.id)),
                onArtifact: (artifact: ToolArtifact) => {
                  if (artifacts.length < 8) artifacts.push(artifact)
                },
              }
            : undefined,
          images,
          true,
          notebookIds.length ? notebookIds : undefined,
        )
        if (!answer.trim() || controller.signal.aborted) throw Error('Incomplete')
        if (!closing) store.finish(turnId, 'complete', answer, visuals, artifacts, assessment?.commit)
      } catch {
        if (!closing) {
          try {
            store.finish(turnId, 'interrupted')
            db.prepare(
              "UPDATE relay_receipts SET state='staged',updatedAt=? WHERE room=? AND deliveryId=?",
            ).run(Date.now(), common.room, common.deliveryId)
          } catch {}
        }
      } finally {
        inFlight.delete(controller)
        submit.track?.(turnId, null)
      }
    })()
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
      payloadType: type as 'ask' | 'attach' | 'page',
      noteName: typeof delivery.noteName === 'string' ? delivery.noteName.slice(0, 300) : null,
      pageKey: typeof delivery.pageKey === 'string' ? delivery.pageKey.slice(0, 80) : null,
      pageNum: Number.isSafeInteger(delivery.pageNum) ? (delivery.pageNum as number) : null,
      queuedMs: Number.isSafeInteger(delivery.queuedMs) ? (delivery.queuedMs as number) : null,
      attempt: Number.isSafeInteger(delivery.attempt) ? (delivery.attempt as number) : null,
      bbox: storedBbox(delivery.bbox),
    }
    if (receiptFor(common.room, deliveryId, captureId)) {
      await ack(deliveryId)
      return
    }
    const b64 = typeof delivery.pagePngBase64 === 'string' ? delivery.pagePngBase64 : ''
    const buf = b64 ? Buffer.from(b64, 'base64') : Buffer.alloc(0)
    const mimeType = b64 && b64.length <= 16_000_000 ? imageMime(buf) : null
    if (!mimeType) {
      atomic(() =>
        db
          .prepare(
            `INSERT OR IGNORE INTO relay_receipts(room,deliveryId,captureId,payloadType,fileId,state,targetBlockId,noteName,pageKey,pageNum,queuedMs,attempt,createdAt,updatedAt,bbox)
             VALUES(?,?,?,?,NULL,'failed',NULL,?,?,?,?,?,?,?,?)`,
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
            common.bbox,
          ),
      )
      await ack(deliveryId)
      return
    }
    const fileId = crypto.randomUUID()
    const hash = createHash('sha256').update(buf).digest('hex')
    const targetBlockId = stagedTarget(delivery)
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
        `INSERT OR IGNORE INTO relay_receipts(room,deliveryId,captureId,payloadType,fileId,state,targetBlockId,noteName,pageKey,pageNum,queuedMs,attempt,createdAt,updatedAt,bbox)
         VALUES(?,?,?,?,?,'staged',?,?,?,?,?,?,?,?,?)`,
      ).run(
        common.room,
        common.deliveryId,
        common.captureId,
        common.payloadType,
        fileId,
        targetBlockId,
        common.noteName,
        common.pageKey,
        common.pageNum,
        common.queuedMs,
        common.attempt,
        now,
        now,
        common.bbox,
      )
    })
    state.lastDeliveryAt = now
    if (type === 'page' && common.pageKey && common.pageNum !== null) {
      let pages = pageQueue.get(common.pageKey)
      if (!pages) {
        pages = new Map()
        pageQueue.set(common.pageKey, pages)
      }
      pages.set(common.pageNum, { fileId, mimeType, updatedAt: now })
    }
    // A delivery that arrived while a turn was pending stays staged even if
    // that turn completes during the ACK request. Never auto-submit stale work.
    const busyAtReceipt = !!db.prepare("SELECT 1 FROM turns WHERE status='pending' LIMIT 1").get()
    await ack(deliveryId)
    if (!busyAtReceipt) await maybeAutoSubmit(delivery, common, b64, mimeType)
  }
  async function claim(): Promise<boolean> {
    const res = await relayFetch(`/claim?${roomParam()}&${receiverParam()}`, { method: 'POST' })
    return res.status === 204
  }
  async function start(force = false) {
    if (!config || running) return
    running = true
    state.phase = 'checking'
    try {
      // Startup never steals an owned room. An explicit Connect (force) claims
      // immediately, like the userscript does on interaction: the worker kicks
      // the previous listener, which can reclaim the same way later.
      if (!force) {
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
      }
      if (!(await claim())) {
        state.phase = 'conflict'
        state.lastError = 'room owned by another receiver'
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
    state.lastError = undefined
    while (running) {
      aborter = new AbortController()
      try {
        const res = await relayFetch(`/listen?${roomParam()}&${receiverParam()}&ack=1`, {
          method: 'POST',
          signal: aborter.signal,
        })
        if (res.status === 200) {
          const delivery = JSON.parse(await res.text()) as Record<string, unknown>
          state.lastError = undefined
          await process(delivery)
          continue
        }
        if (res.status === 204) {
          state.lastError = undefined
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
            state.lastError = 'room owned by another receiver'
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
    userStopped = true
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
    closing = true
    running = false
    aborter?.abort()
    for (const c of inFlight) c.abort()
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
  app.delete<{ Params: { room: string; deliveryId: string } }>(
    '/api/relay/receipts/:room/:deliveryId',
    async (req, res) => {
      const room = id(req.params.room),
        deliveryId = id(req.params.deliveryId)
      const receipt = db
        .prepare('SELECT * FROM relay_receipts WHERE room=? AND deliveryId=?')
        .get(room, deliveryId) as { state: string; fileId: string | null } | undefined
      if (!receipt) return res.code(404).send({ error: 'Unknown receipt' })
      if (receipt.state !== 'staged')
        return res.code(409).send({ error: 'Only staged pages can be deleted' })
      atomic(() => {
        db.prepare('DELETE FROM relay_receipts WHERE room=? AND deliveryId=?').run(room, deliveryId)
        if (receipt.fileId) {
          db.prepare('DELETE FROM pages WHERE fileId=?').run(receipt.fileId)
          db.prepare('DELETE FROM files WHERE id=?').run(receipt.fileId)
        }
      })
      if (receipt.fileId) {
        try {
          rmSync(join(filesDir, receipt.fileId), { force: true })
        } catch {}
        for (const pages of pageQueue.values())
          for (const [num, entry] of pages) if (entry.fileId === receipt.fileId) pages.delete(num)
      }
      return { ok: true }
    },
  )
  app.post('/api/relay/stop', async () => {
    await stop()
    return { ok: true }
  })
  app.post('/api/relay/start', async (req) => {
    if (!config) fail(400, 'Relay receiver is not configured')
    // Interaction pokes (no force flag) reclaim the room like the userscript on
    // focus, unless the user explicitly disconnected in Settings. The Connect
    // button sends force:true and always reclaims.
    const force = (req.body as { force?: unknown })?.force === true
    if (force) userStopped = false
    if (!userStopped) void start(true)
    return { ok: true }
  })
  if (config) void start()
  return { start, stop, status: () => state }
}
