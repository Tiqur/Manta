import { registerSources, sourceRole } from './sources.ts'
import { extractPdfBookmarks, outline, type PdfOutlineNode, type Section } from './outline.ts'
import type { Convert } from './transcribe.ts'
import { createHash, randomUUID } from 'node:crypto'
import { exportEvidence, importEvidence, rebuildHistory } from './evidence.ts'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import {registerPlans,type Compile} from './course-plan.ts'
import {registerCurriculum,restoreEdit,restoreOutline} from './curriculum.ts'
import {registerBuild,type CourseModel} from './course-build.ts'
import { CHAT_UPLOADS_COURSE, type SearchHit } from '../shared/chat.ts'
import type { registerStudy } from './study-store.ts'

type Store = ReturnType<typeof registerStudy>
type FileRow = {
  id: string
  courseId: string
  name: string
  kind: 'pdf' | 'text' | 'image'
  role: 'material' | 'solutions'
  status: 'ready' | 'failed'
  hash: string
  storageKey: string
  createdAt: number
}
const MAX_BYTES = 256_000_000
const MAX_CHAT_UPLOAD = 8_000_000

function imageMime(buf: Buffer) {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
    return 'image/png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buf.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'image/webp'
  return null
}

function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode })
}
function body(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'Expected object')
  return value as Record<string, unknown>
}
function text(value: unknown, max = 16000) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || !value.isWellFormed())
    fail(400, 'Invalid text')
  return value
}
function id(value: unknown) {
  const key = text(value, 128)
  if (!/^[\w-]+$/.test(key)) fail(400, 'Invalid ID')
  return key
}
function detectKind(buf: Buffer): FileRow['kind'] | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf'
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
    return 'image'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image'
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf)
    return 'text'
  } catch {
    return null
  }
}
function chunkText(raw: string): string[] {
  const parts = raw.split('\f').flatMap((part) => {
    if(!part.length)return [''] // preserve blank page numbers for citations
    const out: string[] = []
    for (let i = 0; i < part.length; i += 6000) out.push(part.slice(i, i + 6000))
    return out
  })
  return parts.length ? parts : ['']
}
async function extract(
  kind: FileRow['kind'],
  buf: Buffer,
): Promise<{ pages: string[]; status: 'ready' | 'failed'; bookmarks: Section[] }> {
  try {
    if (kind === 'image') return { pages: [''], status: 'ready', bookmarks: [] }
    if (kind === 'text')
      return {
        pages: chunkText(new TextDecoder('utf-8', { fatal: true }).decode(buf)),
        status: 'ready',
        bookmarks: [],
      }
    const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as {
      getDocument: (opts: { data: Uint8Array; standardFontDataUrl?: string }) => {
        promise: Promise<{
          numPages: number
          getPage: (n: number) => Promise<{
            getTextContent: () => Promise<{ items: { str: string; hasEOL?: boolean }[] }>
          }>
          getOutline?: () => Promise<PdfOutlineNode[] | null>
          getDestination?: (dest: string) => Promise<unknown[] | null>
          getPageIndex?: (ref: unknown) => Promise<number>
        }>
      }
    }
    let standardFontDataUrl: string | undefined
    try {
      standardFontDataUrl = new URL('../../node_modules/pdfjs-dist/standard_fonts/', import.meta.url)
        .href
    } catch {}
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), standardFontDataUrl }).promise
    const pages: string[] = []
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const tc = await page.getTextContent()
      pages.push(tc.items.map((i) => (i.hasEOL ? i.str + '\n' : i.str)).join(' '))
    }
    const bookmarks = await extractPdfBookmarks(doc)
    return { pages: pages.length ? pages : [''], status: 'ready', bookmarks }
  } catch {
    return { pages: [], status: 'failed', bookmarks: [] }
  }
}

export function registerLibrary(app: FastifyInstance, dir: string, store: Store, convert?: Convert, compile?:Compile, modelFor?:CourseModel) {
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
  function fileRow(key: string) {
    return db.prepare('SELECT * FROM files WHERE id=?').get(key) as FileRow | undefined
  }
  function getFile(key: string) {
    return fileRow(key) ?? fail(404, 'Unknown file')
  }
  const sources = registerSources(app, db, filesDir, atomic, indexPages, indexPage, convert)
  const restorePlan=registerPlans(app,db,atomic,compile)
  registerCurriculum(app,db,atomic,store.clock)
  registerBuild(app,db,atomic,compile,store.clock,modelFor,sources)
  const effective = `SELECT coalesce(t.markdown,p.text) AS text,p.fileId,p.number FROM pages p
    JOIN files f ON f.id=p.fileId LEFT JOIN transcripts t USING(fileId,number)
    WHERE f.role!='solutions' AND f.courseId NOT IN (?,?)`
  function indexPages(fileId: string) {
    db.prepare('DELETE FROM pages_fts WHERE fileId=?').run(fileId)
    db.prepare(`INSERT INTO pages_fts(text,fileId,number) ${effective} AND p.fileId=?`).run(
      CHAT_UPLOADS_COURSE,
      'notebook-captures',
      fileId,
    )
  }
  function indexPage(fileId: string, number: number) {
    db.prepare('DELETE FROM pages_fts WHERE fileId=? AND number=?').run(fileId, number)
    db.prepare(
      `INSERT INTO pages_fts(text,fileId,number) ${effective} AND p.fileId=? AND p.number=?`,
    ).run(CHAT_UPLOADS_COURSE, 'notebook-captures', fileId, number)
  }
  atomic(() => {
    if (
      store.fts &&
      !String(db.prepare("SELECT sql FROM sqlite_master WHERE name='pages_fts'").get()?.sql).includes(
        'porter',
      )
    )
      db.exec(
        "DROP TABLE pages_fts; CREATE VIRTUAL TABLE pages_fts USING fts5(text,fileId UNINDEXED,number UNINDEXED, tokenize='porter unicode61')",
      )
    db.exec('DELETE FROM pages_fts')
    db.prepare(`INSERT INTO pages_fts(text,fileId,number) ${effective}`).run(
      CHAT_UPLOADS_COURSE,
      'notebook-captures',
    )
  })
  function replacePages(fileId: string, pages: string[]) {
    db.prepare('DELETE FROM pages WHERE fileId=?').run(fileId)
    const insert = db.prepare('INSERT INTO pages(fileId,number,text) VALUES(?,?,?)')
    pages.forEach((pageText, i) => insert.run(fileId, i + 1, pageText))
    indexPages(fileId)
  }
  function searchDb(courseId: string | null, query: string, limit = 10): SearchHit[] {
    const q = query.trim()
    if (!q) return []
    const terms = (q.match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 16).map((t) => `"${t}"`)
    const cap = Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 20)) : 10
    const base = `FROM pages_fts p JOIN files f ON f.id=p.fileId LEFT JOIN transcripts t ON t.fileId=p.fileId AND t.number=p.number WHERE f.role!='solutions' AND (? IS NULL OR f.courseId=?)`
    const textSource = `CASE t.status WHEN 'ready' THEN 'vision' WHEN 'manual' THEN 'manual' ELSE 'raw' END AS textSource`
    const literal = db
      .prepare(
        `SELECT p.fileId,f.name,p.number page,substr(p.text,max(1,instr(lower(p.text),lower(?))-70),240) snippet,${textSource}
      ${base} AND instr(lower(p.text),lower(?))>0 ORDER BY p.fileId,p.number LIMIT ?`,
      )
      .all(q, courseId, courseId, q, cap) as SearchHit[]
    if (!terms.length || /[\p{Sm}_\\^]/u.test(q)) return literal
    const boundary=new RegExp(`(?<![\\p{L}\\p{N}])${q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}(?![\\p{L}\\p{N}])`,'iu')
    const exact=literal.filter(h=>boundary.test(h.snippet))
    if(exact.length)return exact
    if (!store.fts) {
      const patterns = terms.map((t) => t.slice(1, -1).toLowerCase())
      return db
        .prepare(
          `SELECT p.fileId,f.name,p.number page,substr(p.text,1,240) snippet,${textSource} ${base} AND (${patterns.map(() => 'instr(lower(p.text),?)>0').join(' OR ')}) ORDER BY p.fileId,p.number LIMIT ?`,
        )
        .all(courseId, courseId, ...patterns, cap) as SearchHit[]
    }
    const find =
      db.prepare(`SELECT p.fileId,f.name,p.number page,snippet(pages_fts,0,'<mark>','</mark>','…',16) snippet,${textSource}
      ${base} AND pages_fts MATCH ? ORDER BY bm25(pages_fts),p.fileId,p.number LIMIT ?`)
    for (const match of new Set([
      terms.join(' AND '),
      terms.join(' OR '),
      terms.map((t) => t + '*').join(' AND '),
    ])) {
      const hits = find.all(courseId, courseId, match, cap) as SearchHit[]
      if (hits.length) return hits
    }
    return []
  }
  function searchFiles(args: { courseId?: string; query: string; limit?: number }) {
    if (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 500)
      return { error: 'invalid-query', hits: [] as SearchHit[] }
    if (args.courseId) {
      const course = db.prepare('SELECT id FROM courses WHERE id=?').get(args.courseId)
      if (!course) return { error: 'unknown-course', hits: [] as SearchHit[] }
    }
    const cache=new Map<string,ReturnType<typeof outline>>()
    return { hits: searchDb(args.courseId ?? null, args.query, args.limit).map(h=>{
      if(!cache.has(h.fileId))cache.set(h.fileId,outline(db,h.fileId))
      const part=cache.get(h.fileId)?.find(p=>p.from<=h.page&&p.to>=h.page)
      return part&&part.title!=='Unsectioned'?{...h,snippet:`${part.chapter} ${part.title} pp.${part.from}–${part.to}: ${h.snippet}`}:h
    }) }
  }
  function readPages(args: { fileId: string; from: number; to: number }) {
    const row = typeof args.fileId === 'string' ? fileRow(args.fileId) : undefined
    if (!row)
      return {
        error: 'unknown-file',
        excerpts: [] as { page: number; text: string; textSource: 'vision' | 'manual' | 'raw' }[],
      }
    if (row.role === 'solutions' || [CHAT_UPLOADS_COURSE, 'notebook-captures'].includes(row.courseId))
      return {
        error: 'solutions-not-available',
        excerpts: [] as { page: number; text: string; textSource: 'vision' | 'manual' | 'raw' }[],
      }
    const numbers = db
      .prepare('SELECT number FROM pages WHERE fileId=? ORDER BY number')
      .all(row.id) as { number: number }[]
    if (!numbers.length)
      return {
        name: row.name,
        excerpts: [] as { page: number; text: string; textSource: 'vision' | 'manual' | 'raw' }[],
      }
    const from = Math.max(1, Math.floor(args.from) || 1)
    const last = numbers.at(-1)!.number
    const to = Math.min(last, Math.max(from, Math.floor(args.to) || from), from + 4)
    const excerpts = db
      .prepare(
        `SELECT p.number,p.text,
          CASE t.status WHEN 'ready' THEN 'vision' WHEN 'manual' THEN 'manual' ELSE 'raw' END AS textSource
         FROM pages_fts p LEFT JOIN transcripts t ON t.fileId=p.fileId AND t.number=p.number
         WHERE p.fileId=? AND p.number BETWEEN ? AND ? ORDER BY p.number`,
      )
      .all(row.id, from, to) as { number: number; text: string; textSource: 'vision' | 'manual' | 'raw' }[]
    return {
      name: row.name,
      from,
      to,
      excerpts: excerpts.map((e) => ({
        page: e.number,
        text: e.text.slice(0, 2000),
        textSource: e.textSource,
      })),
    }
  }
  function courseNote() {
    const courses = db
      .prepare("SELECT id,title FROM courses WHERE id NOT IN (?,'notebook-captures') ORDER BY title")
      .all(CHAT_UPLOADS_COURSE) as {
      id: string
      title: string
    }[]
    return courses.length
      ? `Courses available to search_files (pass courseId or omit for all): ${courses.map((c) => `${c.id} (${c.title})`).join(', ')}.`
      : 'No course files have been uploaded yet.'
  }

  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer', bodyLimit: MAX_BYTES },
    (_req, body, done) => done(null, body),
  )

  app.get('/api/courses', async () =>
    db
      .prepare(
        "SELECT c.id,c.title,(SELECT COUNT(*) FROM files f WHERE f.courseId=c.id) AS fileCount FROM courses c WHERE c.id NOT IN (?,'notebook-captures') ORDER BY c.title",
      )
      .all(CHAT_UPLOADS_COURSE),
  )
  app.get('/api/message-files',async()=>db.prepare(`SELECT id,name,kind,courseId FROM files WHERE courseId IN (?,'notebook-captures') ORDER BY createdAt DESC`).all(CHAT_UPLOADS_COURSE))
  app.post('/api/courses', async (req) => {
    const b = body(req.body)
    const key = b.id === undefined ? randomUUID() : id(b.id)
    const title = text(b.title, 200)
    if (!title.trim()) fail(400, 'Invalid title')
    const existing = db.prepare('SELECT * FROM courses WHERE id=?').get(key)
    if (existing) {
      if (existing.title !== title) fail(409, 'ID already used')
      return existing
    }
    db.prepare('INSERT INTO courses(id,title) VALUES(?,?)').run(key, title)
    return db.prepare('SELECT * FROM courses WHERE id=?').get(key)
  })
  app.get<{ Params: { id: string } }>('/api/courses/:id/files', async (req) => {
    const course = db.prepare('SELECT id FROM courses WHERE id=?').get(id(req.params.id))
    if (!course) fail(404, 'Unknown course')
    return db
      .prepare(
        `SELECT f.*,coalesce(m.role,f.role) category,m.professor,
          (SELECT COUNT(*) FROM pages p WHERE p.fileId=f.id) AS pageCount,
          (SELECT COUNT(*) FROM transcripts t WHERE t.fileId=f.id AND t.status IN ('ready','manual')) AS transcribedCount,
          (SELECT COUNT(*) FROM transcripts t WHERE t.fileId=f.id AND t.status='failed') AS failedCount
         FROM files f LEFT JOIN source_meta m ON m.fileId=f.id WHERE f.courseId=? ORDER BY f.createdAt DESC`,
      )
      .all(req.params.id)
  })
  app.post<{ Params: { id: string }; Querystring: { name?: string; role?: string } }>(
    '/api/courses/:id/files',
    { bodyLimit: MAX_BYTES },
    async (req) => {
      const courseId = id(req.params.id)
      if (!db.prepare('SELECT id FROM courses WHERE id=?').get(courseId)) fail(404, 'Unknown course')
      const buf = req.body as Buffer
      if (!Buffer.isBuffer(buf) || !buf.length || buf.length > MAX_BYTES) fail(400, 'Invalid file')
      const kind = detectKind(buf)
      if (!kind) fail(400, 'Unsupported file type')
      if(kind!=='pdf'&&buf.length>32_000_000)fail(413,'Only PDFs can exceed 32 MB')
      const category = sourceRole(req.query.role ?? 'material')
      const role = category === 'solutions' ? 'solutions' : 'material'
      const name = (req.query.name ?? 'file').replaceAll(/[/\\]/g, ' ').slice(0, 300) || 'file'
      const hash = createHash('sha256').update(buf).digest('hex')
      const extracted = await extract(kind, buf)
      // No await after deduplication: concurrent PDF extraction cannot claim twice.
      const dup = db.prepare('SELECT * FROM files WHERE courseId=? AND hash=?').get(courseId, hash) as
        FileRow | undefined
      if (dup) {
        if (role === 'solutions' && dup.role !== 'solutions') {
          sources.cancel(dup.id)
          atomic(() => sources.classify(dup.id, 'solutions', 'unknown'))
        }
        return { ...fileRow(dup.id), duplicate: true }
      }
      const key = randomUUID()
      writeFileSync(join(filesDir, key), buf, { mode: 0o600 })
      const row: FileRow = {
        id: key,
        courseId,
        name,
        kind,
        role,
        status: extracted.status,
        hash,
        storageKey: key,
        createdAt: Date.now(),
      }
      atomic(() => {
        db.prepare(
          'INSERT INTO files(id,courseId,name,kind,role,status,hash,storageKey,createdAt) VALUES(?,?,?,?,?,?,?,?,?)',
        ).run(
          row.id,
          row.courseId,
          row.name,
          row.kind,
          row.role,
          row.status,
          row.hash,
          row.storageKey,
          row.createdAt,
        )
        sources.classify(row.id, category, 'unknown')
        replacePages(row.id, extracted.pages)
        if (extracted.bookmarks.length && role !== 'solutions') {
          sources.saveOutline(row.id, 'bookmarks', null, extracted.bookmarks, [])
        }
      })
      return { ...row, pageCount: extracted.pages.length }
    },
  )
  app.get<{ Params: { id: string } }>('/api/files/:id', async (req) => {
    const row = getFile(id(req.params.id))
    const pageNumbers = db
      .prepare('SELECT number FROM pages WHERE fileId=? ORDER BY number')
      .all(row.id) as { number: number }[]
    return { ...row, pageNumbers: pageNumbers.map((p) => p.number) }
  })
  app.get<{ Params: { id: string } }>('/api/files/:id/original', async (req, res) => {
    const row = getFile(id(req.params.id))
    const path = join(filesDir, row.storageKey)
    if (!existsSync(path)) fail(404, 'Original missing')
    const buf = readFileSync(path)
    const mime =
      row.kind === 'pdf'
        ? 'application/pdf'
        : row.kind === 'image'
          ? (imageMime(buf) ?? 'image/png')
          : 'text/plain; charset=utf-8'
    res.header('Content-Type', mime)
    return res.send(buf)
  })
  app.post('/api/chat-uploads', { bodyLimit: MAX_CHAT_UPLOAD + 1024 }, async (req) => {
    const buf = req.body as Buffer
    if (!Buffer.isBuffer(buf) || !buf.length || buf.length > MAX_CHAT_UPLOAD)
      fail(400, 'Image must be under 8 MB')
    const mime = imageMime(buf)
    const pdf = buf.subarray(0,5).toString() === '%PDF-'
    if (!mime && !pdf) fail(400, 'Upload an image or a text PDF')
    const pages = pdf ? (await extract('pdf',buf)).pages : ['']
    if (pdf && (!pages.length || pages.some(p=>!p.trim()) || pages.join('').length>12000 || pages.length>30))
      fail(400,'Use a readable PDF up to 30 pages and 12,000 characters, or attach screenshots.')
    const rawName =
      typeof req.query === 'object' && req.query && 'name' in req.query
        ? String((req.query as { name?: unknown }).name ?? '')
        : ''
    const base = rawName.replaceAll(/[/\\]/g, ' ').slice(0, 296).trim().replace(/\.pdf$/i,'')
    const name = pdf ? `${base || 'document'}.pdf` : base || 'uploaded-image'
    const key = randomUUID()
    const hash = createHash('sha256').update(buf).digest('hex')
    const now = Date.now()
    writeFileSync(join(filesDir, key), buf, { mode: 0o600 })
    atomic(() => {
      db.prepare('INSERT OR IGNORE INTO courses(id,title) VALUES(?,?)').run(
        CHAT_UPLOADS_COURSE,
        'Chat uploads',
      )
      db.prepare(
        `INSERT INTO files(id,courseId,name,kind,role,status,hash,storageKey,createdAt)
           VALUES(?,?,?,?,?,?,?,?,?)`,
      ).run(key, CHAT_UPLOADS_COURSE, name, pdf?'pdf':'image', 'material', 'ready', hash, key, now)
      replacePages(key,pages)
      db.prepare('INSERT INTO chat_uploads(fileId,name,createdAt) VALUES(?,?,?)').run(key, name, now)
    })
    return { fileId: key, name, mime: pdf?'application/pdf':mime }
  })
  app.delete<{ Params: { id: string } }>('/api/chat-uploads/:id', async (req) => {
    const fileId = id(req.params.id)
    const row = db.prepare('SELECT turnId FROM chat_uploads WHERE fileId=?').get(fileId) as
      { turnId: string | null } | undefined
    if (!row) fail(404, 'Unknown upload')
    if (row.turnId) fail(409, 'Upload was already sent')
    atomic(() => {
      db.prepare('DELETE FROM chat_uploads WHERE fileId=?').run(fileId)
      db.prepare('DELETE FROM pages WHERE fileId=?').run(fileId)
      db.prepare('DELETE FROM pages_fts WHERE fileId=?').run(fileId)
      db.prepare('DELETE FROM files WHERE id=?').run(fileId)
    })
    try {
      unlinkSync(join(filesDir, fileId))
    } catch {}
    return { ok: true }
  })
  app.get<{ Params: { id: string; n: string } }>('/api/files/:id/pages/:n', async (req) => {
    const row = getFile(id(req.params.id))
    const n = Number(req.params.n)
    if (!Number.isSafeInteger(n)) fail(400, 'Invalid page')
    const page = db.prepare('SELECT number,text FROM pages WHERE fileId=? AND number=?').get(row.id, n)
    if (!page) fail(404, 'Unknown page')
    return { ...page, transcript: sources.page.get(row.id, n) }
  })
  app.get<{ Querystring: { q?: string; courseId?: string } }>('/api/search', async (req) => {
    const q = req.query.q ?? ''
    if (q.length > 500) fail(400, 'Query too long')
    return { hits: searchDb(req.query.courseId ? id(req.query.courseId) : null, q) }
  })
  app.post<{ Params: { id: string } }>('/api/files/:id/retry', async (req) => {
    const row = getFile(id(req.params.id))
    if(row.status!=='failed')fail(409,'Only failed extraction can be retried')
    const path = join(filesDir, row.storageKey)
    if (!existsSync(path)) fail(404, 'Original missing')
    const extracted = await extract(row.kind, readFileSync(path))
    atomic(() => {
      db.prepare('UPDATE files SET status=? WHERE id=?').run(extracted.status, row.id)
      replacePages(row.id, extracted.pages)
      if (extracted.bookmarks.length && row.role !== 'solutions') {
        sources.saveOutline(row.id, 'bookmarks', null, extracted.bookmarks, [])
      }
    })
    return { ...fileRow(row.id), pageCount: extracted.pages.length }
  })
  app.delete<{ Params: { id: string } }>('/api/files/:id', async (req) => {
    const row = getFile(id(req.params.id))
    sources.cancel(row.id)
    atomic(() => {
      db.prepare('DELETE FROM pages WHERE fileId=?').run(row.id)
      db.prepare('DELETE FROM pages_fts WHERE fileId=?').run(row.id)
      db.prepare('DELETE FROM files WHERE id=?').run(row.id)
    })
    try {
      unlinkSync(join(filesDir, row.storageKey))
    } catch {}
    return { ok: true }
  })
  app.get('/api/export', async () => {
    const files = (db.prepare('SELECT * FROM files ORDER BY createdAt').all() as FileRow[]).map((f) => {
      const path = join(filesDir, f.storageKey)
      return { ...f, dataBase64: existsSync(path) ? readFileSync(path).toString('base64') : '' }
    })
    return {
      version: 1,
      exportedAt: Date.now(),
      evidence: exportEvidence(db),
      curricula:db.prepare('SELECT * FROM curricula').all(),
      courseEdits:db.prepare('SELECT * FROM course_edits ORDER BY rowid').all(),
      restrictedTargets:db.prepare('SELECT * FROM restricted_targets').all(),
      courses: db.prepare('SELECT * FROM courses').all(),
      coursePlans: db.prepare('SELECT courseId FROM course_plans').all().map(({courseId})=>({courseId,data:JSON.stringify(restorePlan.snapshot(String(courseId)).plan)})),
      files,
      sourceMeta: db.prepare('SELECT * FROM source_meta').all(),
      fileOutlines: db.prepare('SELECT * FROM file_outlines').all(),
      transcripts: db.prepare('SELECT * FROM transcripts').all(),
      pages: db.prepare('SELECT * FROM pages ORDER BY fileId,number').all(),
      blocks: db.prepare('SELECT * FROM blocks').all(),
      turns: db.prepare('SELECT * FROM turns ORDER BY blockId,ordinal').all(),
      parked: db.prepare('SELECT * FROM parked').all(),
    }
  })
  app.post('/api/import', { bodyLimit: 400_000_000 }, async (req) => {
    const b = body(req.body)
    if (b.version !== 1) fail(400, 'Unsupported export version')
    const arr = (key: string, max: number) => {
      const v = b[key]
      if (!Array.isArray(v) || v.length > max) fail(400, `Invalid ${key}`)
      return v as Record<string, unknown>[]
    }
    const courses = arr('courses', 200),
      files = arr('files', 1000),
      pages = arr('pages', 200000),
      blocks = arr('blocks', 10000),
      turns = arr('turns', 100000),
      parked = arr('parked', 10000)
    for (const c of courses) {
      id(c.id)
      text(c.title, 200)
    }
    for (const f of files) {
      id(f.id)
      id(f.courseId)
      text(f.name, 300)
      if (!['pdf', 'text', 'image'].includes(f.kind as string)) fail(400, 'Invalid file kind')
      if (!['material', 'solutions'].includes(f.role as string)) fail(400, 'Invalid file role')
      if (!['ready', 'failed'].includes(f.status as string)) fail(400, 'Invalid file status')
      text(f.hash, 128)
      if (typeof f.dataBase64 !== 'string' || f.dataBase64.length > Math.ceil(MAX_BYTES/3)*4)
        fail(400, 'Invalid file data')
      if (!Number.isSafeInteger(f.createdAt)) fail(400, 'Invalid file time')
    }
    for (const t of turns) {
      id(t.id)
      id(t.blockId)
      if (!['pending', 'complete', 'stopped', 'interrupted'].includes(t.status as string))
        fail(400, 'Invalid turn status')
    }
    if (
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_digests'").get() &&
      db.prepare("SELECT 1 FROM session_digests WHERE state='ending' LIMIT 1").get()
    )
      fail(409, 'Session compile in progress')
    const counts = { courses: 0, files: 0, blocks: 0, turns: 0, parked: 0 }
    atomic(() => {
      const insCourse = db.prepare('INSERT OR IGNORE INTO courses(id,title) VALUES(?,?)')
      for (const c of courses)
        counts.courses += Number(insCourse.run(c.id as string, c.title as string).changes)
      const insFile = db.prepare(
        'INSERT OR IGNORE INTO files(id,courseId,name,kind,role,status,hash,storageKey,createdAt) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      const added = new Set<string>()
      for (const f of files) {
        if (fileRow(String(f.id))) continue
        added.add(String(f.id))
        const storageKey = id(f.id)
        counts.files += Number(
          insFile.run(
            f.id as string,
            f.courseId as string,
            f.name as string,
            f.kind as string,
            f.role as string,
            f.status as string,
            f.hash as string,
            storageKey,
            f.createdAt as number,
          ).changes,
        )
        const path = join(filesDir, storageKey)
        if (!existsSync(path) && f.dataBase64)
          writeFileSync(path, Buffer.from(f.dataBase64 as string, 'base64'), { mode: 0o600 })
      }
      const insPage = db.prepare('INSERT OR IGNORE INTO pages(fileId,number,text) VALUES(?,?,?)')
      for (const p of pages) {
        if (!added.has(id(p.fileId)) || !Number.isSafeInteger(p.number) || Number(p.number) < 1) continue
        insPage.run(p.fileId as string, p.number as number, String(p.text ?? ''))
      }
      for (const m of b.sourceMeta === undefined ? [] : arr('sourceMeta', 1000)) {
        const key = id(m.fileId)
        if (added.has(key))
          sources.classify(key, fileRow(key)?.role === 'solutions' ? 'solutions' : m.role, m.professor)
      }
      sources.restore(b.transcripts === undefined ? [] : arr('transcripts', 200000), added)
      sources.restoreOutlines(
        b.fileOutlines === undefined ? [] : arr('fileOutlines', 1000),
        added,
      )
      for (const fileId of added) indexPages(fileId)
      const insBlock = db.prepare(
        `INSERT OR IGNORE INTO blocks(id,title,mode,problem,cardBrief,status,draft,elapsedMs,activeSince,revision,updatedAt,creationHash,assistanceUsed,archivedAt)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      for (const bl of blocks) {
        id(bl.id)
        counts.blocks += Number(
          insBlock.run(
            bl.id as string,
            bl.title as string,
            bl.mode as string,
            bl.problem as string,
            typeof bl.cardBrief === 'string' ? bl.cardBrief : null,
            bl.status as string,
            bl.draft as string,
            (bl.elapsedMs as number) ?? 0,
            (bl.activeSince as number) ?? null,
            (bl.revision as number) ?? 0,
            (bl.updatedAt as number) ?? 0,
            (bl.creationHash as string) ?? '',
            (bl.assistanceUsed as number) ?? 0,
            (bl.archivedAt as number) ?? null,
          ).changes,
        )
      }
      const insTurn = db.prepare(
        `INSERT OR IGNORE INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt,visuals,artifacts)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
      )
      for (const t of turns)
        counts.turns += Number(
          insTurn.run(
            t.id as string,
            t.blockId as string,
            t.ordinal as number,
            t.userText as string,
            (t.tutorText as string) ?? null,
            t.intent as string,
            t.status === 'pending' ? 'interrupted' : (t.status as string),
            t.createdAt as number,
            (t.visuals as string) ?? null,
            (t.artifacts as string) ?? null,
          ).changes,
        )
      const insParked = db.prepare(
        'INSERT OR IGNORE INTO parked(id,blockId,question,createdAt,restoredAt,restoredBlockId) VALUES(?,?,?,?,?,?)',
      )
      for (const p of parked) {
        id(p.id)
        id(p.blockId)
        counts.parked += Number(
          insParked.run(
            p.id as string,
            p.blockId as string,
            p.question as string,
            p.createdAt as number,
            (p.restoredAt as number) ?? null,
            (p.restoredBlockId as string) ?? null,
          ).changes,
        )
      }
      importEvidence(db, b.evidence)
      if(b.restrictedTargets)for(const row of arr('restrictedTargets',100000))db.prepare('INSERT OR IGNORE INTO restricted_targets VALUES(?)').run(id(row.targetId))
      if(b.curricula)for(const row of arr('curricula',200))restoreOutline(db,id(row.courseId),String(row.data))
      if(b.courseEdits)for(const row of arr('courseEdits',100000))restoreEdit(db,row)
      if(db.prepare('SELECT 1 FROM section_targets s JOIN targets t ON s.targetId=t.id WHERE s.courseId IS NOT t.courseId LIMIT 1').get())fail(400,'Cross-course section link')
      if(b.coursePlans)for(const row of arr('coursePlans',200))restorePlan.restore(id(row.courseId),String(row.data))
      rebuildHistory(db)
    })
    return { ok: true, counts }
  })

  return { searchFiles, readPages, courseNote, searchDb }
}
