import type { FastifyInstance } from 'fastify'
import type { DatabaseSync } from 'node:sqlite'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CHAT_UPLOADS_COURSE } from '../shared/chat.ts'
import {
  buildSectionsFromToc,
  enrichSectionTitles,
  outlineWithSource,
  savedOutline,
  type Section,
} from './outline.ts'
import {
  roles,
  visionModel,
  visionModels,
  transcriptOutputLimit,
  type ConversionMode,
  type OutlineSource,
  type TocCandidate,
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
  indexPage: (file: string, number: number) => void,
  convert?: Convert,
) {
  // Keep the original binary solution gate for older clients and readers.
  db.exec(`CREATE TABLE IF NOT EXISTS source_meta(fileId TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    role TEXT NOT NULL, professor TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS transcripts(fileId TEXT REFERENCES files(id) ON DELETE CASCADE,number INTEGER,
      status TEXT NOT NULL,markdown TEXT,model TEXT,error TEXT,version INTEGER NOT NULL,PRIMARY KEY(fileId,number)) STRICT;
    CREATE TABLE IF NOT EXISTS conversion_policy(id INTEGER PRIMARY KEY CHECK(id=1),config TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS file_outlines(
      fileId TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK(source IN ('bookmarks','headings','toc_vision')),
      offset INTEGER,
      sectionsJson TEXT NOT NULL,
      tocCandidatesJson TEXT
    ) STRICT;
    UPDATE transcripts SET status='failed',error='Interrupted' WHERE status='running'`)
  const jobs = new Map<string, { controller: AbortController; progress: ConversionProgress }>()
  const offers = new Map<
    string,
    { quote: ConversionQuote; numbers: number[]; expires: number; rate: VisionModel; mode: ConversionMode }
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
  function saveOutline(
    fileId: string,
    source: OutlineSource,
    offset: number | null,
    sections: Section[],
    tocCandidates: TocCandidate[],
  ) {
    if (source === 'none') return
    const enriched = enrichSectionTitles(db, fileId, sections)
    db.prepare('INSERT OR REPLACE INTO file_outlines VALUES(?,?,?,?,?)').run(
      fileId,
      source,
      offset,
      JSON.stringify(enriched),
      tocCandidates.length ? JSON.stringify(tocCandidates) : null,
    )
  }
  for (const row of db
    .prepare(
      "SELECT fileId,offset,sectionsJson,tocCandidatesJson FROM file_outlines WHERE source='bookmarks'",
    )
    .all() as {
    fileId: string
    offset: number | null
    sectionsJson: string
    tocCandidatesJson: string | null
  }[]) {
    try {
      const sections = JSON.parse(row.sectionsJson) as Section[]
      if (Array.isArray(sections)) {
        saveOutline(row.fileId, 'bookmarks', row.offset, sections, [])
      }
    } catch {}
  }
  function classify(id: string, role: unknown, professor: unknown) {
    const category = sourceRole(role)
    if (professor !== 'same' && professor !== 'other' && professor !== 'unknown')
      reject('Invalid provenance')
    db.prepare('INSERT OR REPLACE INTO source_meta VALUES(?,?,?)').run(id, category, professor)
    db.prepare('UPDATE files SET role=? WHERE id=?').run(
      category === 'solutions' ? 'solutions' : 'material',
      id,
    )
    if (category === 'solutions') {
      db.prepare('DELETE FROM file_outlines WHERE fileId=?').run(id)
    }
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
  async function estimate(id: string, model: unknown, range: unknown, mode: unknown = 'pages') {
    if (mode !== 'pages' && mode !== 'toc-probe') reject('Invalid conversion mode')
    await connected()
    const f = eligible(id)
    if (jobs.size) reject('Wait for the current transcription to finish.', 409)
    const rate =
      visionModels.find((m) => m.id === (model ?? preferred())) ??
      reject('Unsupported vision model')
    let numbers: number[]
    let quote: ConversionQuote
    if (mode === 'toc-probe') {
      if (f.kind !== 'pdf' || !convert?.probeToc)
        reject('TOC detection unavailable for this file', 409)
      const allPages = list(id)
      numbers = allPages.slice(0, 16).map((p) => Number(p.number))
      if (!numbers.length) reject('No pages to scan', 409)
      quote = {
        token: crypto.randomUUID(),
        model: rate.id,
        pages: numbers.length,
        estimateUsd:
          Math.ceil((numbers.length * 800 * rate.prompt + 1200 * rate.completion) / 10000) / 100,
        ceilingUsd:
          Math.ceil((rate.context * rate.prompt + transcriptOutputLimit * rate.completion) / 10000) /
          100,
        seconds: 15,
        measured: 0,
        mode: 'toc-probe',
      }
    } else {
      numbers = unfinished(id, range)
      if (!numbers.length) reject('No unfinished pages in this selection', 409)
      const requestedCount = Array.isArray(range) ? new Set(range).size : list(id).length
      const skipped = Math.max(0, requestedCount - numbers.length)
      const samples = timings.get(rate.id) ?? []
      const seconds = samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : 20
      const pages = numbers.length
      quote = {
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
        mode: 'pages',
        skipped,
        pageNumbers: numbers,
      }
    }
    offers.delete(id)
    if (offers.size >= 64) offers.delete(offers.keys().next().value!)
    offers.set(id, { quote, numbers, rate, mode, expires: Date.now() + 5 * 60_000 })
    return quote
  }
  type Owner = {
    signal: AbortSignal
    before:(page:number)=>Promise<void>
    check:()=>void
    saved:(page:number)=>void
  }
  function claim(id:string,token:unknown){
    const offer=offers.get(id)
    if(!offer || offer.quote.token!==token || offer.expires<Date.now())reject('Estimate expired or changed. Review a new estimate.',409)
    offers.delete(id)
    return offer
  }
  async function start(id: string, token: unknown, owner?:Owner, reserved?:ReturnType<typeof claim>) {
    await connected()
    owner?.check()
    const f = eligible(id)
    const offer = reserved ?? claim(id,token)
    if (jobs.size) reject('Wait for the current transcription to finish.', 409)
    const { numbers, rate, mode } = offer
    if (mode === 'pages' && unfinished(id, numbers).length !== numbers.length)
      reject('Pages changed. Review a new estimate.', 409)
    db.prepare('INSERT OR REPLACE INTO conversion_policy VALUES(1,?)').run(
      JSON.stringify({ model: rate.id }),
    )
    const job: { controller: AbortController; progress: ConversionProgress } = {
      controller: new AbortController(),
      progress:
        mode === 'toc-probe'
          ? { active: true, total: 1, done: 0, failed: 0, mode: 'toc-probe' }
          : { active: true, total: numbers.length, done: 0, failed: 0, mode: 'pages' },
    }
    jobs.set(id, job)
    const stop=()=>job.controller.abort()
    owner?.signal.addEventListener('abort',stop,{once:true})
    async function run() {
      let bytes: Buffer | undefined, doc: ReturnType<typeof rasterSession> | undefined
      let opening: Promise<{ bytes: Buffer; doc: ReturnType<typeof rasterSession> }> | undefined
      const open = (signal: AbortSignal) => {
        opening ??= (async () => {
          bytes ??= await readFile(join(filesDir, String(f.storageKey)), { signal })
          doc ??= rasterSession(bytes, String(f.kind))
          return { bytes, doc }
        })()
        return opening
      }
      const transcribePage = async (n: number, signal: AbortSignal, active?: Owner) => {
        const opened = await open(signal)
        signal.throwIfAborted()
        let prevTail: string | undefined
        if (n > 1 && numbers.includes(n - 1)) {
          const prev = page.get(id, n - 1) as { status?: string; markdown?: string } | undefined
          if (
            (prev?.status === 'ready' || prev?.status === 'manual') &&
            typeof prev.markdown === 'string' &&
            prev.markdown.trim()
          ) {
            prevTail = prev.markdown.slice(-500)
          }
        }
        active?.check()
        const at = performance.now()
        const result = await convert!(
          opened.bytes,
          String(f.kind),
          n,
          signal,
          rate,
          opened.doc,
          prevTail,
        )
        signal.throwIfAborted()
        if (!validTranscript(result)) throw Error('Invalid math')
        atomic(() => {
          active?.check()
          write.run(id, n, 'ready', result, rate.id, null)
          indexPage(id, n)
          active?.saved(n)
        })
        timings.set(rate.id, [
          ...(timings.get(rate.id) ?? []).slice(-11),
          (performance.now() - at) / 1000,
        ])
        job.progress.done++
      }
      try {
        if (mode === 'toc-probe') {
          try {
            const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(90000)])
            bytes ??= await readFile(join(filesDir, String(f.storageKey)), { signal })
            signal.throwIfAborted()
            doc ??= rasterSession(bytes, String(f.kind))
            const result = await convert!.probeToc!(numbers, signal, rate, doc)
            signal.throwIfAborted()
            const candidates: TocCandidate[] = result.entries.map((e) => ({
              title: e.title,
              chapter: e.chapter ?? '',
              printedPage: e.printedPage,
            }))
            const totalPages = list(id).length
            if (
              candidates.length > 0 &&
              result.firstBodyPdfPage &&
              result.firstBodyPdfPage <= totalPages &&
              candidates[0].printedPage === 1
            ) {
              const offset = result.firstBodyPdfPage - 1
              const sections = buildSectionsFromToc(candidates, offset, totalPages)
              saveOutline(id, 'toc_vision', offset, sections, candidates)
            } else if (candidates.length) {
              saveOutline(id, 'toc_vision', null, [], candidates)
            } else {
              saveOutline(id, 'toc_vision', null, [], [])
            }
            job.progress.done++
          } catch {
            if (jobs.get(id) === job && !job.controller.signal.aborted) {
              job.progress.failed++
            }
          }
          return
        }
        if (owner) {
          // Preparation can overlap up to three pages; writes stay serialized in atomic()
          // and pause is enforced before each new page starts.
          const workers = Math.min(3, numbers.length)
          let next = 0
          let failure: unknown
          const worker = async () => {
            for (;;) {
              if (failure || jobs.get(id) !== job || job.controller.signal.aborted) return
              const index = next++
              if (index >= numbers.length) return
              const n = numbers[index]
              try {
                await owner.before(n)
                owner.check()
                if (failure || jobs.get(id) !== job || job.controller.signal.aborted) return
                job.progress.currentPage = n
                const signal = AbortSignal.any([
                  job.controller.signal,
                  AbortSignal.timeout(90000),
                ])
                await transcribePage(n, signal, owner)
              } catch (error) {
                if (!failure) failure = error
                return
              }
            }
          }
          await Promise.all(Array.from({ length: workers }, () => worker()))
          if (failure) throw failure
        } else {
          for (const n of numbers) {
            if (jobs.get(id) !== job || job.controller.signal.aborted) break
            job.progress.currentPage = n
            write.run(id, n, 'running', null, rate.id, null)
            try {
              const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(90000)])
              await transcribePage(n, signal)
            } catch (error) {
              if (jobs.get(id) !== job || job.controller.signal.aborted) break
              write.run(id, n, 'failed', null, rate.id, 'Conversion failed or invalid math')
              job.progress.failed++
              // Don't run an entire book against a disconnected or unsupported route.
              if (!(error instanceof Error) || error.message !== 'Invalid math') break
            }
          }
        }
      } finally {
        await doc?.close()
      }
    }
    if(owner){
      try {
        await run()
        if(job.progress.done!==numbers.length)reject('Transcription stopped. Review remaining pages before retrying.',409)
      }finally{
        owner.signal.removeEventListener('abort',stop)
        if(jobs.get(id)===job)jobs.delete(id)
      }
      return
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
    const isSolutions = f.role === 'solutions'
    const detected = isSolutions
      ? { source: 'none' as OutlineSource, sections: [] as Section[] }
      : outlineWithSource(db, id)
    const saved = isSolutions ? null : savedOutline(db, id)
    const hasTextLayer = isSolutions
      ? false
      : Boolean(
          db
            .prepare('SELECT 1 FROM pages WHERE fileId=? AND length(trim(text))>=50 LIMIT 1')
            .get(id),
        )
    return {
      role: f.category,
      professor: f.professor,
      pages: list(id),
      running: jobs.has(id),
      outline: detected.sections,
      outlineSource: detected.source,
      hasTextLayer,
      pageOffset: saved?.offset ?? null,
      tocCandidates: saved?.tocCandidates ?? [],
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
      mode?: ConversionMode
      printedPage?: number
      pdfPage?: number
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
          indexPage(id, b.number)
        })
        break
      case 'estimate':
        return estimate(id, b.model, b.pages, b.mode)
      case 'convert':
        await start(id, b.token)
        break
      case 'calibrate-toc': {
        eligible(id)
        if (jobs.has(id)) reject('Wait for the current transcription to finish.', 409)
        const printedPage = Number(b.printedPage)
        const pdfPage = Number(b.pdfPage)
        const totalPages = list(id).length
        if (
          !Number.isSafeInteger(printedPage) ||
          printedPage < 1 ||
          !Number.isSafeInteger(pdfPage) ||
          pdfPage < 1 ||
          pdfPage > totalPages
        )
          reject('Invalid page offset')
        const saved = savedOutline(db, id)
        if (!saved?.tocCandidates.length) reject('No detected Table of Contents to calibrate', 409)
        const offset = pdfPage - printedPage
        const sections = buildSectionsFromToc(saved.tocCandidates, offset, totalPages)
        if (!sections.length) reject('Could not build sections from that offset')
        atomic(() => saveOutline(id, 'toc_vision', offset, sections, saved.tocCandidates))
        break
      }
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
  function restoreOutlines(rows: Record<string, unknown>[], newFiles: Set<string>) {
    for (const r of rows) {
      const fileId = String(r.fileId)
      if (!newFiles.has(fileId)) continue
      const f = get(fileId)
      if (f.role === 'solutions') continue
      const src = String(r.source)
      if (!['bookmarks', 'headings', 'toc_vision'].includes(src))
        reject('Invalid outline source')
      const offset =
        r.offset === null || r.offset === undefined
          ? null
          : Number.isSafeInteger(r.offset)
            ? Number(r.offset)
            : reject('Invalid outline offset')
      const sections = JSON.parse(String(r.sectionsJson ?? '[]'))
      const tocCandidates = r.tocCandidatesJson ? JSON.parse(String(r.tocCandidatesJson)) : []
      if (!Array.isArray(sections) || !Array.isArray(tocCandidates))
        reject('Invalid outline data')
      saveOutline(fileId, src as OutlineSource, offset, sections, tocCandidates)
    }
  }
  return { cancel, classify, restore, page, saveOutline, restoreOutlines, estimate, preferred, claim, start }
}
