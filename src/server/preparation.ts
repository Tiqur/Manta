import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance } from 'fastify'
import { providers, type Choice } from '../shared/chat.ts'
import type {
  Analysis,
  Change,
  JobProgress,
  PreparationQuote,
  Skill,
  PreparationStep,
} from '../shared/curriculum.ts'
import type { analyze as analyzeSection, CourseModel } from './course-build.ts'
import type { Compile } from './course-plan.ts'
import type { registerSources } from './sources.ts'
import {
  applyCourse,
  courseRevision,
  courseView,
  finalizePrerequisites,
  inventory,
  readOutline,
  requireValid as check,
  type SkillApplySession,
} from './curriculum.ts'

type Sources = ReturnType<typeof registerSources>
type Ticket = {
  id: string
  quote: PreparationQuote
  expires: number
  choice: Choice
  sections: string[]
  tokens: Map<string, string>
}
type Params = { id: string }
type Control = { Params: Params; Body: { key: string } }

// Called inside the transcript write. A conversion changes the file-wide stamp,
// even for sibling sections that didn't use this page. Never revalidate older edits.
function advanceSource(db: DatabaseSync, id: string, file: string, old: string, page: number) {
  const doc = readOutline(db, id),
    stamp = inventory(db, id).find((f) => f.id === file)!.stamp
  for (const t of doc.topics) {
    for (const r of [...(t.source ? [t.source] : []), ...(t.dependencies ?? [])]) {
      if (r.file !== file || r.stamp !== old) continue
      r.stamp = stamp
      if (page >= r.from && page <= r.to && t.detail) t.detail = 'partial'
    }
    if (t.covered)
      t.covered = t.covered.flatMap((r) => {
        if (r.file !== file || r.stamp !== old) return [r]
        if (page < r.from || page > r.to) return [{ ...r, stamp }]
        return [
          { ...r, stamp, to: page - 1 },
          { ...r, stamp, from: page + 1 },
        ].filter((x) => x.from <= x.to)
      })
  }
  db.prepare('INSERT OR REPLACE INTO curricula VALUES(?,?)').run(id, JSON.stringify(doc))
  return stamp
}

export function registerPreparation(
  app: FastifyInstance,
  db: DatabaseSync,
  atomic: <T>(fn: () => T) => T,
  sources: Sources,
  analyze: typeof analyzeSection,
  clock: () => number,
  compile?: Compile,
  modelFor?: CourseModel,
) {
  const path = '/api/courses/:id/curriculum/prepare/'
  const tickets = new Map<string, Ticket>()
  const active = new Map<
    string,
    {
      id: string
      controller: AbortController
      listeners: Set<(value: JobProgress) => void>
      pause: (paused: boolean) => void
    }
  >()
  app.addHook('preClose', async () => {
    for (const job of active.values()) job.controller.abort()
  })
  function available(id: string, revision: string) {
    check(courseRevision(db, id) === revision, 'The course changed. Review a new estimate.', 409)
    check(
      !db
        .prepare(
          "SELECT 1 FROM course_jobs WHERE courseId=? AND (state='running' OR (revision=? AND state='ready'))",
        )
        .get(id, revision),
      'Finish the current course review first.',
      409,
    )
  }
  app.post<{ Params: Params; Body: Choice & { sections: string[]; revision: string } }>(
    path + 'estimate',
    async (req) => {
      const { id } = req.params,
        { sections, revision, model, provider, effort } = req.body
      const choice = { model, provider, effort }
      check(
        compile &&
          providers.includes(provider) &&
          typeof model === 'string' &&
          model.trim() &&
          model.length <= 200 &&
          ['low', 'medium', 'high'].includes(effort),
        'Choose a connected skill extraction model in Settings.',
      )
      const info = modelFor?.(choice)
      check(!modelFor || info, 'Extraction model unavailable. Check Settings.')
      check(
        Array.isArray(sections) &&
          sections.length &&
          sections.length <= 100 &&
          new Set(sections).size === sections.length,
        'Choose 1–100 distinct sections.',
      )
      available(id, revision)
      const view = courseView(db, id, clock()),
        sets = new Map<string, Set<number>>()
      let calls = 0,
        planned = 0,
        input = 0
      const sectionCalls: Record<string, number> = {}
      const sizes =
        db.prepare(`SELECT p.number,CASE WHEN f.kind IN ('image','pdf') AND t.markdown IS NULL THEN 5400
   ELSE length(CAST(coalesce(t.markdown,p.text,'') AS BLOB)) END bytes
   FROM pages p JOIN files f ON f.id=p.fileId LEFT JOIN transcripts t USING(fileId,number)
   WHERE p.fileId=? AND p.number BETWEEN ? AND ? ORDER BY p.number`)
      for (const section of sections) {
        const t = view.topics.find((t) => t.id === section)
        check(
          t?.source && !t.stale && t.effective === 'included' && t.detail !== 'mapped',
          'Check the scope and page links for the selected sections.',
        )
        const { file, from, to, stamp } = t.source
        const pages = sets.get(file) ?? new Set<number>()
        let count = 0
        let bytes = 0,
          inChunk = 0,
          chunks = 0
        const beforeChunks = chunks
        for (const row of sizes.all(file, from, to)) {
          const n = Number(row.number)
          if (
            t.covered?.some((r) => r.file === file && r.stamp === stamp && n >= r.from && n <= r.to)
          )
            continue
          pages.add(n)
          count++
          if (!inChunk || inChunk === 6 || bytes + Number(row.bytes) > 20000) {
            chunks++
            inChunk = bytes = 0
          }
          inChunk++
          bytes += Number(row.bytes)
          if (chunks <= 12) input += Math.ceil(Number(row.bytes) / 3)
        }
        check(count, `${t.title} has no remaining pages. Use Edit course to rescan.`)
        planned += Math.min(12, chunks)
        calls += Math.min(12, chunks)
        sectionCalls[section] = Math.min(12, chunks)
        sets.set(file, pages)
      }
      const files: PreparationQuote['files'] = [],
        tokens = new Map<string, string>()
      // Match the section packer's rough sizes; pending vision assumes ~1800 tokens/page.
      const cost = info?.cost
      const analysisUsd =
        cost && info && (cost.input || cost.output)
          ? ((input + planned * 3500) * cost.input +
              planned * Math.min(8192, info.maxTokens) * cost.output) /
            1e6
          : null
      for (const [file, numbers] of sets) {
        const f = db
          .prepare(
            "SELECT name,kind FROM files WHERE id=? AND courseId=? AND role!='solutions' AND status='ready'",
          )
          .get(file, id)
        check(f, 'Source unavailable.')
        const pages = [...numbers].sort((a, b) => a - b)
        const ready = new Set(
          db
            .prepare(
              "SELECT number FROM transcripts WHERE fileId=? AND status IN ('ready','manual')",
            )
            .all(file)
            .map((p) => p.number),
        )
        const missing = ['pdf', 'image'].includes(String(f.kind))
          ? pages.filter((n) => !ready.has(n))
          : []
        const item: PreparationQuote['files'][number] = {
          file,
          name: String(f.name),
          pages,
          reuse: pages.length - missing.length,
        }
        if (missing.length) {
          const { token, ...vision } = await sources.estimate(file, sources.preferred(), missing)
          tokens.set(file, token)
          item.vision = vision
        }
        files.push(item)
      }
      available(id, revision)
      const key = randomUUID(),
        quote = {
          key,
          revision,
          files,
          calls,
          planned,
          analysisUsd,
          route: `${provider} / ${model} · ${effort}`,
          sectionCalls,
        }
      for (const [k, t] of tickets) if (t.id === id || t.expires < Date.now()) tickets.delete(k)
      tickets.set(key, { id, quote, choice, sections, tokens, expires: Date.now() + 300000 })
      return quote
    },
  )
  app.post<Control>(path + 'start', (req, reply) => {
    const { id } = req.params,
      { key } = req.body,
      t = tickets.get(key)
    check(
      t && t.id === id && t.expires > Date.now(),
      'Estimate expired. Review a fresh estimate.',
      409,
    )
    tickets.delete(key)
    const { quote, sections, choice } = t
    let revision = quote.revision
    available(id, revision)
    const offers = [...t.tokens].map(([file, token]) => ({
      file,
      offer: sources.claim(file, token),
    }))
    const prep: NonNullable<JobProgress['preparation']> = {
      sections,
      paused: false,
      activity: {
        state: 'idle' as const,
        label: 'Waiting to start',
      },
      sectionsDone: [],
      trace: [],
      vision: offers.reduce((n, x) => n + x.offer.numbers.length, 0),
      visionDone: 0,
      sectionsAnalyzed: 0,
      done: 0,
      steps: sections.length + offers.reduce((a, x) => a + x.offer.numbers.length, 0),
    }
    const progress: JobProgress = {
      version: 1,
      preparation: prep,
      startedAt: clock(),
      stage: 'scanning',
      label: 'Preparing pages',
      route: quote.route,
      dispatches: 0,
    }
    db.prepare("INSERT INTO course_jobs VALUES(?,?,?,'running',?)").run(
      id,
      key,
      revision,
      JSON.stringify(progress),
    )
    const controller = new AbortController(),
      { signal } = controller
    function guard() {
      signal.throwIfAborted()
      check(
        db
          .prepare("SELECT 1 FROM course_jobs WHERE courseId=? AND key=? AND state='running'")
          .get(id, key) && courseRevision(db, id) === revision,
        'Course changed. No more requests will be made.',
        409,
      )
    }
    const listeners = new Set<(value: JobProgress) => void>()
    const emit = () => {
      for (const listener of listeners) listener(JSON.parse(JSON.stringify(progress)))
    }
    function report(label = progress.label) {
      progress.label = label
      // Keep in-flight response counters in memory only. Completed page counts alone
      // are durable, so an interrupted stream never reports unfinished text as saved.
      const durable = {
        ...progress,
        preparation: prep && {
          ...prep,
          activity: {
            ...prep.activity,
            stream: prep.activity.stream ? { ...prep.activity.stream, characters: 0 } : undefined,
          },
        },
      }
      db.prepare(
        "UPDATE course_jobs SET revision=?,result=? WHERE courseId=? AND key=? AND state='running'",
      ).run(revision, JSON.stringify(durable), id, key)
      emit()
    }
    const waiters = new Set<() => void>()
    const wakeAll = () => {
      for (const wake of [...waiters]) wake()
      waiters.clear()
    }
    signal.addEventListener('abort', wakeAll, { once: true })
    active.set(key, {
      id,
      controller,
      listeners,
      pause(paused) {
        prep.paused = paused
        const section = prep.activity.section
        if (paused)
          prep.activity = { state: 'paused', label: 'Paused between steps', ...(section ? { section } : {}) }
        else if (progress.stage === 'extracting')
          prep.activity = { state: 'idle', label: 'Resuming the next step', ...(section ? { section } : {}) }
        if (!paused) wakeAll()
        report()
      },
    })
    async function gate() {
      signal.throwIfAborted()
      if (prep.paused) {
        const section = prep.activity.section
        prep.activity = { state: 'paused', label: 'Paused between steps', ...(section ? { section } : {}) }
        report()
      }
      while (prep.paused) {
        await new Promise<void>((resolve) => {
          const resume = () => {
            waiters.delete(resume)
            resolve()
          }
          waiters.add(resume)
        })
        signal.throwIfAborted()
      }
      guard()
    }
    const jobVisionFiles = (items: typeof offers, quote: PreparationQuote) => [
      ...new Set(
        items.map((x) => quote.files.find((f) => f.file === x.file)?.name).filter(Boolean),
      ),
    ]
    const trace = (id: string, phase: PreparationStep['phase'], label: string, detail?: string) => {
      const step: PreparationStep = { id, phase, label, detail, status: 'queued' }
      prep.trace.push(step)
      return step
    }
    function move(step: PreparationStep, status: PreparationStep['status'], detail?: string) {
      step.status = status
      if (detail !== undefined) step.detail = detail
      if (status === 'running') {
        step.startedAt = clock()
        step.endedAt = undefined
      } else if (['done', 'error', 'skipped'].includes(status))
        step.endedAt = Math.max(step.startedAt ?? clock(), clock())
      report()
    }
    const sourceStep = trace('source', 'source', 'Check selected pages'),
      readPages = quote.files.reduce((n, f) => n + f.pages.length, 0),
      visionStep = trace(
        'vision',
        'vision',
        offers.length ? 'Transcribe missing pages' : 'Check existing LaTeX',
      ),
      visionCount = offers.reduce((a, x) => a + x.offer.numbers.length, 0)
    const batch: Analysis[] = []
    const pending: { title: string; action: string; countsWhen: string; kind: Skill['kind'] }[] = []
    const cleanField = (text: string) => text.trim().replace(/\s+/g, ' ')
    const demandKey = (s: { title: string; action?: string; countsWhen?: string; kind: string }) =>
      JSON.stringify([
        s.kind,
        cleanField(s.title),
        cleanField(s.action ?? ''),
        cleanField(s.countsWhen ?? ''),
      ])
    const sectionTitles = new Map(
      sections.map((section) => [
        section,
        String(
          courseView(db, id, clock()).topics.find((t) => t.id === section)?.title ?? 'Section',
        ).replace(/[\r\n]/g, ' '),
      ]),
    )
    const analysisSteps = new Map(
      sections.map((section) => [
        section,
        trace('analysis:' + section, 'analyze', `Identify skills · ${sectionTitles.get(section)!}`),
      ]),
    )
    const reviewStep = trace(
      'ready',
      'review',
      'Ready for your review',
      'Nothing is saved until you accept the suggestions',
    )
    if (visionCount) {
      move(
        visionStep,
        'queued',
        `${visionCount} missing page${visionCount === 1 ? '' : 's'} to transcribe · ${jobVisionFiles(offers, quote).join(', ')}`,
      )
    } else {
      move(
        visionStep,
        'done',
        `${readPages} page${readPages === 1 ? '' : 's'} to analyze already readable; no vision needed`,
      )
    }
    function publish() {
      guard()
      const proposal: Analysis = {
        key,
        revision,
        batch,
        skills: [],
        topics: [],
        complete: batch.length === sections.length && batch.every((a) => a.complete),
        ranges: [],
        dispatches: progress.dispatches,
        gaps:
          batch.length === sections.length
            ? []
            : ['Preparation interrupted. Review completed sections before retrying the rest.'],
      }
      db.prepare(
        "UPDATE course_jobs SET state='ready',result=? WHERE courseId=? AND key=? AND state='running'",
      ).run(JSON.stringify(proposal), id, key)
    }
    async function startStep(_stage: 'vision' | 'analysis', label: string, request: string) {
      guard()
      prep.activity = {
        state: 'waiting',
        label,
        startedAt: clock(),
        request,
        ...(prep.activity.section ? { section: prep.activity.section } : {}),
      }
      report(label)
    }
    async function run() {
      move(sourceStep, 'running')
      move(
        sourceStep,
        'done',
        `${sections.length} section${sections.length === 1 ? '' : 's'} · ${readPages} page${readPages === 1 ? '' : 's'} to analyze`,
      )
      if (visionCount)
        move(
          visionStep,
          'running',
          `${visionCount} missing page${visionCount === 1 ? '' : 's'} · ${jobVisionFiles(offers, quote).join(', ')}`,
        )
      emit()
      let calls = 0
      let sectionCalls = 0
      for (const { file, offer } of offers) {
        await gate()
        let stamp = inventory(db, id).find((f) => f.id === file)!.stamp
        await sources.start(
          file,
          offer.quote.token,
          {
            signal,
            check: guard,
            async before(n) {
              await gate()
              progress.dispatches++
              await startStep(
                'vision',
                `Transcribing ${quote.files.find((f) => f.file === file)!.name} · p. ${n}`,
                'Waiting for vision transcription',
              )
              report(`Transcribing ${quote.files.find((f) => f.file === file)!.name} · p. ${n}`)
            },
            saved(page) {
              stamp = advanceSource(db, id, file, stamp, page)
              revision = courseRevision(db, id)
              prep.done++
              prep.visionDone++
              if (prep.visionDone === visionCount) {
                move(
                  visionStep,
                  'done',
                  `${visionCount} missing page${visionCount === 1 ? '' : 's'} transcribed`,
                )
                prep.activity = {
                  state: 'idle',
                  label: 'Saved page transcript; getting the next step ready',
                }
              } else {
                prep.activity = {
                  state: 'waiting',
                  label: `Transcribing missing pages · ${prep.visionDone}/${visionCount} saved`,
                  request: 'Waiting for vision transcription',
                  startedAt: prep.activity.startedAt ?? clock(),
                  ...(prep.activity.section ? { section: prep.activity.section } : {}),
                }
              }
              report()
            },
          },
          offer,
        )
      }
      for (const section of sections) {
        sectionCalls = 0
        let sectionTotal = 0
        let sectionChecked = 0
        const analysisStep = analysisSteps.get(section)!
        const sectionName = sectionTitles.get(section)!
        await gate()
        progress.stage = 'extracting'
        prep.activity = { state: 'idle', label: 'Preparing the pages for skill analysis', section }
        move(analysisStep, 'running', 'Preparing pages for analysis')
        let result: Analysis
        try {
          result = await analyze(
            db,
            id,
            { ...choice, notes: '', revision, key, section },
            async (c, prompt, _activitySignal, _allowed, active) => {
              await gate()
              check(++calls <= quote.calls, 'Request limit reached')
              progress.dispatches++
              sectionCalls++
              const request = sectionCalls
              const groupOf = sectionTotal ? ` of ${sectionTotal}` : ''
              analysisStep.detail = `Page group ${request}${groupOf} · waiting for the model to identify skills`
              await startStep(
                'analysis',
                `${sectionName} · page group ${request}${groupOf}`,
                'Waiting for the skill-analysis model to finish this response',
              )
              return compile!(c, prompt, signal, guard, (activity) => {
                // UI progress only: no model content is persisted here.
                if (prep.paused || activity.kind !== 'writing' || prep.activity.section !== section)
                  return
                const previous = prep.activity.stream
                // Intermediate tokens are activity only. Never expose or persist the model's reasoning.
                prep.activity.stream = {
                  kind: 'writing',
                  characters: (previous?.characters ?? 0) + activity.characters,
                  chunks: (previous?.chunks ?? 0) + 1,
                  at: clock(),
                }
                if ((previous?.characters ?? 0) === 0) report()
                emit()
              })
            },
            (update) => {
              guard()
              if (update.stage === 'extracting' && update.total) {
                sectionTotal = update.total
                sectionChecked = update.chunk ?? sectionChecked
              }
              if (update.stage === 'validating') {
                analysisStep.detail = 'Response received — validating citations and skill fields'
                prep.activity = {
                  state: 'validating',
                  label: 'Response received — checking citations and skill fields',
                  section,
                  request:
                    'Manta is checking the model’s suggestions against the selected pages; this can take a few seconds.',
                }
              }
              report(update.label)
            },
            modelFor?.(choice),
            { pending },
          )
        } catch (err) {
          const status =
            err && typeof err === 'object' && 'statusCode' in err ? Number(err.statusCode) : 0
          if (signal.aborted || !(status === 422 || status === 502)) throw err
          guard()
          const message = err instanceof Error ? err.message : 'The request failed.'
          result = {
            key,
            section,
            revision,
            topics: [],
            gaps: [`Extraction failed. ${message}`],
            notes: [],
            skills: [],
            complete: false,
            dispatches: 0,
            ranges: [],
          }
        }
        guard()
        const alreadySuggested = new Set(pending.map(demandKey))
        const pendingTitles = new Set(pending.map((x) => cleanField(x.title)))
        const duplicates = result.skills.filter((s) => alreadySuggested.has(demandKey(s)))
        if (duplicates.length) {
          result.skills = result.skills.filter((s) => !alreadySuggested.has(demandKey(s)))
          result.gaps.push(
            `${duplicates.length} duplicate suggestion${duplicates.length === 1 ? '' : 's'} from an earlier section skipped${duplicates.length === 1 ? `: ${duplicates[0].title}` : ''}.`,
          )
        }
        // Catch cross-section title collisions early so batch review can disambiguate them cleanly.
        for (const skill of result.skills) {
          if (skill.link) continue
          const titleKey = cleanField(skill.title)
          if (pendingTitles.has(titleKey)) {
            skill.sharedTitle = skill.sharedTitle ?? skill.title
            const base = cleanField(skill.action || skill.title)
            let candidate = base
            for (let n = 2; pendingTitles.has(candidate); n++) {
              const suffix = ` (${n})`
              candidate = base.slice(0, 200 - suffix.length) + suffix
            }
            skill.title = candidate
          }
          pendingTitles.add(cleanField(skill.title))
        }
        pending.push(
          ...result.skills
            .filter((s) => !s.link)
            .map((s) => ({
              title: s.title,
              action: s.action ?? '',
              countsWhen: s.countsWhen ?? '',
              kind: s.kind,
            })),
        )
        batch.push(result)
        if (prep.paused) await gate()
        const outcome = result.gaps.some((g) => g.startsWith('Extraction failed'))
          ? 'failed'
          : result.complete
            ? 'complete'
            : 'partial'
        prep.sectionsDone = [
          ...(prep.sectionsDone ?? []),
          { id: section, title: sectionTitles.get(section)!, outcome },
        ]
        const groups = sectionTotal || sectionChecked || sectionCalls
        if (outcome === 'failed')
          move(
            analysisStep,
            'error',
            result.gaps.find((g) => g.startsWith('Extraction failed')) ??
              'Could not complete this section — see error for details',
          )
        else
          move(
            analysisStep,
            'done',
            outcome === 'complete'
              ? `${groups} page group${groups === 1 ? '' : 's'} validated · ${result.skills.length} skill suggestion${result.skills.length === 1 ? '' : 's'}`
              : `${sectionChecked || sectionCalls} of ${groups} page group${groups === 1 ? '' : 's'} checked · ${result.skills.length} suggestion${result.skills.length === 1 ? '' : 's'} · some pages or fields need review`,
          )
        prep.done++
        prep.sectionsAnalyzed++
        prep.activity = {
          state: 'idle',
          label: `Received suggestions for ${sectionName}; ${prep.done < prep.steps ? 'continuing' : 'opening review'}`,
        }
        report()
        // Continue remaining sections even if one section failed so partial batches remain maximally useful.
      }
      const failedOnly = batch.filter((a) =>
        a.gaps.some((g) => g.startsWith('Extraction failed')),
      )
      if (failedOnly.length === batch.length && failedOnly.length)
        throw Object.assign(
          Error(
            (failedOnly[0].gaps.find((g) => g.startsWith('Extraction failed')) ?? '').replace(
              /^Extraction failed\. /,
              '',
            ) || 'Analysis failed.',
          ),
          { statusCode: 422 },
        )
      const suggested = batch.reduce((n, a) => n + a.skills.length, 0)
      const incomplete = batch.some((a) => !a.complete) || batch.length !== sections.length
      move(
        reviewStep,
        'done',
        `${suggested} suggested skill${suggested === 1 ? '' : 's'} across ${batch.length} of ${sections.length} sections · nothing saved yet${incomplete ? ' · some sections or pages need a retry' : ''}`,
      )
      prep.activity = {
        state: 'completed',
        label: 'Analysis complete — open the review to inspect and accept skills.',
      }
      report()
      publish()
    }
    setImmediate(
      () =>
        void run()
          .catch((err) => {
            if (signal.aborted) return
            const usable = batch.some(
              (a) => !a.gaps.some((g) => g.startsWith('Extraction failed')),
            )
            if (usable && courseRevision(db, id) === revision) {
              publish()
              return
            }
            const reason =
              err instanceof Error && 'statusCode' in err
                ? err.message
                : 'Could not complete the provider request.'
            for (const step of prep.trace)
              if (step.status === 'running') {
                step.status = 'error'
                step.detail = reason
                step.endedAt = Math.max(step.startedAt ?? clock(), clock())
              }
            if (!prep.trace.some((s) => s.status === 'error')) {
              const step = trace('failed', 'analyze', 'Preparation stopped')
              move(step, 'error', reason)
            }
            prep.activity = {
              state: 'failed',
              reason,
              label: `${reason} Completed work is saved. No automatic retry.`,
            }
            report()
            db.prepare(
              "UPDATE course_jobs SET state='failed',result=? WHERE courseId=? AND key=? AND state='running'",
            ).run(`${reason}`, id, key)
          })
          .finally(() => active.delete(key)),
    )
    reply.code(202).send({ key, progress })
  })
  app.get<{ Params: Params; Querystring: { key: string } }>(path + 'progress', async (req, res) => {
    res.hijack()
    let closed = false
    res.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    const send = (data: object) => {
      if (!closed) res.raw.write(`data: ${JSON.stringify(data)}\n\n`)
    }
    const row = db
      .prepare('SELECT state,result FROM course_jobs WHERE courseId=? AND key=?')
      .get(req.params.id, req.query.key)
    const activeJob = row?.state === 'running' ? active.get(req.query.key) : undefined
    if (!activeJob) {
      send({
        state: row?.state ?? 'missing',
        ...(!row?.result ? {} : JSON.parse(String(row.result))),
      })
      res.raw.end()
      return
    }
    const listener = (data: JobProgress) => send(data)
    activeJob.listeners.add(listener)
    // A new viewer joins with the live in-memory progress so request counters remain visible.
    send({ ...JSON.parse(String(row?.result)), state: 'running' })
    const ping = setInterval(() => {
      if (!closed) res.raw.write(': active\n\n')
    }, 10000)
    req.raw.once('close', () => {
      closed = true
      clearInterval(ping)
      activeJob.listeners.delete(listener)
    })
  })
  app.post<{ Params: Params; Body: { key: string; paused: boolean } }>(path + 'pause', (req) => {
    const job = active.get(req.body.key)
    check(
      job?.id === req.params.id && typeof req.body.paused === 'boolean',
      'Job already finished.',
      409,
    )
    job.pause(req.body.paused)
    return { ok: true }
  })
  app.post<{ Params: Params; Body: { key: string; sections: { id: string; skills: Skill[] }[] } }>(
    path + 'accept',
    (req) =>
      atomic(() => {
        const { id } = req.params,
          { key, sections } = req.body
        const job = db
          .prepare("SELECT * FROM course_jobs WHERE courseId=? AND key=? AND state='ready'")
          .get(id, key)
        check(
          job && job.revision === courseRevision(db, id),
          'Proposal changed or already applied.',
          409,
        )
        const saved: Analysis = JSON.parse(String(job.result))
        check(
          saved.batch &&
            Array.isArray(sections) &&
            sections.length &&
            new Set(sections.map((s) => s.id)).size === sections.length,
        )
        const skillSession: SkillApplySession = { skillIds: new Map(), prerequisites: [] }
        for (const group of sections) {
          const original = saved.batch.find((a) => a.section === group.id)
          check(original && Array.isArray(group.skills) && group.skills.length <= 150)
          const seen = new Set<string>()
          const changes: Change[] = group.skills.map((s) => {
            if (!s.id)
              return {
                op: 'skill',
                id: group.id,
                skill: {
                  title: s.title,
                  kind: 'problem_family',
                  level: s.level,
                  countsWhen: s.countsWhen,
                },
              }
            const source = original.skills.find((x) => x.id === s.id)
            check(source && !seen.has(s.id))
            seen.add(s.id)
            const targetLink = s.link ?? source.link
            if (targetLink) {
              check(
                typeof targetLink === 'string' &&
                  targetLink.trim() &&
                  targetLink.length <= 200 &&
                  db
                    .prepare('SELECT 1 FROM scoped_targets WHERE id=? AND courseId=?')
                    .get(targetLink, id),
              )
              return { op: 'link', id: group.id, proposalId: s.id, target: targetLink }
            }
            return {
              op: 'skill',
              id: group.id,
              skill: {
                ...source,
                title: s.title,
                countsWhen: s.countsWhen,
                level: s.level,
                action: s.action ?? source.action,
                prerequisite: s.prerequisite === '' ? undefined : (s.prerequisite ?? source.prerequisite),
              },
            }
          })
          applyCourse(
            db,
            id,
            { key: randomUUID(), revision: courseRevision(db, id), changes },
            clock(),
            undefined,
            original,
            skillSession,
          )
        }
        if (skillSession.prerequisites.length)
          finalizePrerequisites(
            db,
            skillSession,
            new Set(
              courseView(db, id, clock())
                .skills.filter((s) => s.active)
                .map((s) => s.id),
            ),
            clock(),
          )
        db.prepare(
          "UPDATE course_jobs SET state='accepted',result=NULL WHERE courseId=? AND key=?",
        ).run(id, key)
        return courseView(db, id, clock())
      }),
  )
  return {
    cancel(id: string, key: string) {
      const job = active.get(key)
      if (job?.id === id) job.controller.abort()
    },
  }
}
