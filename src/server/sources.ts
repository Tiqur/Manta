import type { FastifyInstance } from 'fastify'
import type { DatabaseSync } from 'node:sqlite'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CHAT_UPLOADS_COURSE } from '../shared/chat.ts'
import {outline} from './outline.ts'
import {
  roles,
  visionModel,
  visionModels,
  transcriptOutputLimit,
  type VisionModel,
  type ConversionQuote,
  type ConversionProgress,
} from '../shared/sources.ts'
import { rasterSession, validTranscript, type Convert } from './transcribe.ts'

function reject(message: string, statusCode = 400): never {
  throw Object.assign(Error(message), { statusCode })
}
export function sourceRole(role: unknown) {
  return roles.find((r) => r === role) ?? reject('Unknown file role')
}
export function registerSources(
  app: FastifyInstance,
  db: DatabaseSync,
  filesDir: string,
  atomic: <T>(fn: () => T) => T,
  index: (file: string) => void,
  convert?: Convert,
) {
  // Keep the original binary solution gate for older clients and readers.
  db.exec(`CREATE TABLE IF NOT EXISTS source_meta(fileId TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    role TEXT NOT NULL, professor TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS transcripts(fileId TEXT REFERENCES files(id) ON DELETE CASCADE,number INTEGER,
      status TEXT NOT NULL,markdown TEXT,model TEXT,error TEXT,version INTEGER NOT NULL,PRIMARY KEY(fileId,number)) STRICT;
    CREATE TABLE IF NOT EXISTS conversion_policy(id INTEGER PRIMARY KEY CHECK(id=1),config TEXT NOT NULL) STRICT;
    UPDATE transcripts SET status='failed',error='Interrupted' WHERE status='running'`)
  const jobs = new Map<string, { controller: AbortController; progress: ConversionProgress }>()
  const offers = new Map<
    string,
    { quote: ConversionQuote; numbers: number[]; expires: number; rate: VisionModel }
  >()
  const timings = new Map<string, number[]>()
  const preferred = () => {
    const config = JSON.parse(
      String(db.prepare('SELECT config FROM conversion_policy WHERE id=1').get()?.config ?? '{}'),
    )
    return visionModels.find((m) => m.id === config.model)?.id ?? visionModel
  }
  const get = (id: string) => {
    const row = db
      .prepare(
        `SELECT f.*,coalesce(m.role,f.role) category,coalesce(m.professor,'unknown') professor
      FROM files f LEFT JOIN source_meta m ON m.fileId=f.id WHERE f.id=? AND f.courseId NOT IN (?,?)`,
      )
      .get(id, CHAT_UPLOADS_COURSE, 'notebook-captures')
    if (!row) reject('Unknown course file', 404)
    return row
  }
  function cancel(id: string) {
    offers.delete(id)
    const job = jobs.get(id)
    if (!job) return
    job.progress.active = false
    job.controller.abort()
    db.prepare(
      "UPDATE transcripts SET status='failed',error='Cancelled' WHERE fileId=? AND status='running'",
    ).run(id)
  }
  app.addHook('onClose', async () => {
    for (const id of jobs.keys()) cancel(id)
  })
  function classify(id: string, role: unknown, professor: unknown) {
    const category = sourceRole(role)
    if (professor !== 'same' && professor !== 'other' && professor !== 'unknown')
      reject('Invalid provenance')
    db.prepare('INSERT OR REPLACE INTO source_meta VALUES(?,?,?)').run(id, category, professor)
    db.prepare('UPDATE files SET role=? WHERE id=?').run(
      category === 'solutions' ? 'solutions' : 'material',
      id,
    )
    index(id)
  }
  const page = db.prepare('SELECT * FROM transcripts WHERE fileId=? AND number=?')
  const write = db.prepare('INSERT OR REPLACE INTO transcripts VALUES(?,?,?,?,?,?,1)')
  const list = (id: string) =>
    db
      .prepare(
        `SELECT p.number,coalesce(t.status,'raw') status,t.model,t.error,t.version
    FROM pages p LEFT JOIN transcripts t USING(fileId,number) WHERE p.fileId=? ORDER BY p.number`,
      )
      .all(id)
  function eligible(id: string) {
    const f = get(id)
    if (
      f.role === 'solutions' ||
      !['pdf', 'image'].includes(String(f.kind)) ||
      f.status !== 'ready'
    )
      reject('This file is not eligible for vision transcription')
    return f
  }
  async function connected() {
    if (!convert || (convert.connected && !(await convert.connected())))
      reject('Connect OpenRouter in Settings to use vision transcription.', 409)
  }
  function unfinished(id: string, pages: unknown) {
    if (
      pages !== undefined &&
      (!Array.isArray(pages) || !pages.length || !pages.every(Number.isSafeInteger))
    )
      reject('Select valid pages')
    const range = pages === undefined ? undefined : new Set(pages as number[])
    const selected = list(id).filter((p) => !range || range.has(Number(p.number)))
    if (range && selected.length !== range.size) reject('Invalid page selection')
    return selected
      .filter((p) => p.status === 'raw' || p.status === 'failed')
      .map((p) => Number(p.number))
  }
  async function estimate(id: string, model: unknown, range: unknown) {
    await connected()
    eligible(id)
    if (jobs.size) reject('Wait for the current transcription to finish.', 409)
    const rate =
      visionModels.find((m) => m.id === (model ?? preferred())) ??
      reject('Unsupported vision model')
    const numbers = unfinished(id, range)
    if (!numbers.length) reject('No unfinished pages in this selection', 409)
    const samples = timings.get(rate.id) ?? []
    const seconds = samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : 20
    const pages = numbers.length
    const quote = {
      token: crypto.randomUUID(),
      model: rate.id,
      pages,
      estimateUsd: Math.ceil((pages * (3000 * rate.prompt + 1800 * rate.completion)) / 10000) / 100,
      ceilingUsd:
        Math.ceil(
          (pages * (rate.context * rate.prompt + transcriptOutputLimit * rate.completion)) / 10000,
        ) / 100,
      seconds: Math.ceil(pages * seconds),
      measured: samples.length,
    }
    offers.delete(id)
    if (offers.size >= 64) offers.delete(offers.keys().next().value!)
    offers.set(id, { quote, numbers, rate, expires: Date.now() + 5 * 60_000 })
    return quote
  }
  async function start(id: string, token: unknown) {
    await connected()
    const f = eligible(id)
    const offer = offers.get(id)
    if (!offer || offer.quote.token !== token || offer.expires < Date.now())
      reject('Estimate expired or changed. Review a new estimate.', 409)
    if (jobs.size) reject('Wait for the current transcription to finish.', 409)
    const { numbers, rate } = offer
    if (unfinished(id, numbers).length !== numbers.length)
      reject('Pages changed. Review a new estimate.', 409)
    offers.delete(id)
    db.prepare('INSERT OR REPLACE INTO conversion_policy VALUES(1,?)').run(
      JSON.stringify({ model: rate.id }),
    )
    const job = {
      controller: new AbortController(),
      progress: { active: true, total: numbers.length, done: 0, failed: 0 },
    }
    jobs.set(id, job)
    async function run() {
      let bytes: Buffer | undefined, doc: ReturnType<typeof rasterSession> | undefined
      try {
        for (const n of numbers) {
          if (jobs.get(id) !== job || job.controller.signal.aborted) break
          write.run(id, n, 'running', null, rate.id, null)
          try {
            const at = performance.now()
            const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(90000)])
            bytes ??= await readFile(join(filesDir, String(f.storageKey)), { signal })
            signal.throwIfAborted()
            doc ??= rasterSession(bytes, String(f.kind))
            const result = await convert!(bytes, String(f.kind), n, signal, rate, doc)
            signal.throwIfAborted()
            if (!validTranscript(result)) throw Error('Invalid math')
            atomic(() => {
              write.run(id, n, 'ready', result, rate.id, null)
              index(id)
            })
            timings.set(rate.id, [
              ...(timings.get(rate.id) ?? []).slice(-11),
              (performance.now() - at) / 1000,
            ])
            job.progress.done++
          } catch (error) {
            if (jobs.get(id) !== job || job.controller.signal.aborted) break
            write.run(id, n, 'failed', null, rate.id, 'Conversion failed or invalid math')
            job.progress.failed++
            // Don't run an entire book against a disconnected or unsupported route.
            if (!(error instanceof Error) || error.message !== 'Invalid math') break
          }
        }
      } finally {
        await doc?.close()
      }
    }
    void run()
      .catch(() => cancel(id))
      .finally(() => {
        if (jobs.get(id) === job) jobs.delete(id)
      })
  }
  type Params = { Params: { id: string } }
  app.get<Params>('/api/files/:id/source', async (req) => {
    const { id } = req.params,
      f = get(id)
    return {
      role: f.category,
      professor: f.professor,
      pages: list(id),
      running: jobs.has(id),
      outline: jobs.has(id)||f.role==='solutions'?[]:outline(db,id),
      progress: jobs.get(id)?.progress,
      model: preferred(),
    }
  })
  app.post<Params>('/api/files/:id/source', async (req) => {
    const { id } = req.params
    const f = get(id)
    const b = req.body as {
      action: string
      role: string
      professor: string
      pages: number[]
      number: number
      markdown: string
      model?: string
      token?: string
    }
    switch (b?.action) {
      case 'classify':
        cancel(id)
        atomic(() => classify(id, b.role, b.professor))
        break
      case 'cancel':
        cancel(id)
        break
      case 'correct':
        if (
          !validTranscript(b.markdown) ||
          !Number.isInteger(b.number) ||
          !db.prepare('SELECT 1 FROM pages WHERE fileId=? AND number=?').get(id, b.number)
        )
          reject('Invalid page or math')
        cancel(id)
        atomic(() => {
          write.run(id, b.number, 'manual', b.markdown, null, null)
          index(id)
        })
        break
      case 'estimate':
        return estimate(id, b.model, b.pages)
      case 'convert':
        await start(id, b.token)
        break
      default:
        reject('Unknown action')
    }
    return { ok: true }
  })
  function restore(rows: Record<string, unknown>[], newFiles: Set<string>) {
    for (const r of rows) {
      const id = String(r.fileId),
        n = Number(r.number)
      if (!newFiles.has(id)) continue
      get(id)
      if (
        !Number.isSafeInteger(n) ||
        !db.prepare('SELECT 1 FROM pages WHERE fileId=? AND number=?').get(id, n)
      )
        reject('Unknown transcript page')
      if (r.status === 'manual' || r.status === 'ready') {
        if (!validTranscript(r.markdown)) reject('Invalid transcript')
        write.run(
          id,
          n,
          r.status,
          r.markdown,
          typeof r.model === 'string' ? r.model.slice(0, 150) : null,
          null,
        )
      } else write.run(id, n, 'failed', null, null, 'Incomplete conversion')
    }
  }
  return { cancel, classify, restore, page }
}
