import type { FastifyInstance } from 'fastify'
import type { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHAT_UPLOADS_COURSE } from '../shared/chat.ts'
import { roles, reserveCents, visionModel, type Conversion } from '../shared/sources.ts'
import { validTranscript, type Convert } from './transcribe.ts'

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
  const jobs = new Map<string, AbortController>()
  const policy = (): Conversion =>
    JSON.parse(
      String(db.prepare('SELECT config FROM conversion_policy WHERE id=1').get()?.config ?? 'null'),
    ) ?? { enabled: false, provider: 'openrouter', model: visionModel, pages: 15, cents: 300, used: 0 }
  const save = (p: Conversion) =>
    db.prepare('INSERT OR REPLACE INTO conversion_policy VALUES(1,?)').run(JSON.stringify(p))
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
    const job = jobs.get(id)
    if (!job) return
    jobs.delete(id)
    job.abort()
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
  function start(id: string, range?: number[]) {
    const f = get(id),
      config = policy()
    if (
      !convert ||
      !config.enabled ||
      f.role === 'solutions' ||
      f.kind === 'text' ||
      f.status !== 'ready'
    )
      return false
    if (jobs.has(id)) reject('Conversion already running', 409)
    const all = list(id)
    if (!range && all.length > 15) return false
    const selected = all.filter((p) => !range || range.includes(Number(p.number)))
    if (range && selected.length !== range.length) reject('Invalid page selection')
    const todo = selected.filter((p) => p.status === 'raw' || p.status === 'failed')
    if (!todo.length || config.used >= Math.min(config.pages, Math.floor(config.cents / reserveCents)))
      return false
    const job = new AbortController()
    jobs.set(id, job)
    async function run() {
      for (const p of todo) {
        if (jobs.get(id) !== job) break
        const n = Number(p.number)
        const claimed = atomic(() => {
          const limit = policy()
          if (
            !limit.enabled ||
            limit.used >= limit.pages ||
            (limit.used + 1) * reserveCents > limit.cents ||
            get(id).role === 'solutions'
          )
            return false
          save({ ...limit, used: limit.used + 1 })
          write.run(id, n, 'running', null, visionModel, null)
          return true
        })
        if (!claimed) break
        try {
          const signal = AbortSignal.any([job.signal, AbortSignal.timeout(90000)])
          const result = await convert!(
            readFileSync(join(filesDir, String(f.storageKey))),
            String(f.kind),
            n,
            signal,
          )
          signal.throwIfAborted()
          if (!validTranscript(result)) throw Error('Invalid math')
          atomic(() => {
            write.run(id, n, 'ready', result, visionModel, null)
            index(id)
          })
        } catch {
          if (jobs.get(id) === job)
            write.run(id, n, 'failed', null, visionModel, 'Conversion failed or invalid math')
        }
      }
    }
    void run()
      .catch(() => cancel(id))
      .finally(() => {
        if (jobs.get(id) === job) jobs.delete(id)
      })
    return true
  }
  app.get('/api/conversion', async () => policy())
  app.post('/api/conversion', async (req) => {
    const p = req.body as Conversion
    if (
      typeof p?.enabled !== 'boolean' ||
      p.provider !== 'openrouter' ||
      p.model !== visionModel ||
      !Number.isSafeInteger(p.pages) ||
      p.pages < 0 ||
      p.pages > 10000 ||
      !Number.isSafeInteger(p.cents) ||
      p.cents < 0 ||
      p.cents > 100000
    )
      reject('Invalid limits')
    for (const id of jobs.keys()) cancel(id)
    save({ ...policy(), enabled: p.enabled, pages: p.pages, cents: p.cents })
    return policy()
  })
  type Params = { Params: { id: string } }
  app.get<Params>('/api/files/:id/source', async (req) => {
    const { id } = req.params,
      f = get(id)
    return { role: f.category, professor: f.professor, pages: list(id), running: jobs.has(id) }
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
      case 'convert':
        if (
          !Array.isArray(b.pages) ||
          !b.pages.length ||
          b.pages.length > 1000 ||
          !b.pages.every(Number.isSafeInteger) ||
          f.role === 'solutions'
        )
          reject('Select eligible pages')
        if (!start(id, b.pages)) reject('Check opt-in, remaining budget and unfinished pages', 409)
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
  return { cancel, classify, start, restore, page }
}
