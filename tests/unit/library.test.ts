import Fastify from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test, expect, vi } from 'vitest'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerLibrary } from '../../src/server/library.ts'
import { courseContext, type Compile } from '../../src/server/course-plan.ts'
import { blankEvent } from '../../src/shared/course-plan.ts'
import { visionModel, visionModels } from '../../src/shared/sources.ts'
import { rasterSession, visionConversion, type Convert } from '../../src/server/transcribe.ts'

function makePdf(text: string, count = 1) {
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`
  const objs = [
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Kids[3 0 R ${Array.from({ length: count - 1 }, (_, i) => `${6 + i} 0 R`).join(' ')}]/Count ${count}>>`,
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ]
  for (let i = 1; i < count; i++) objs.push(objs[2])
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((body, i) => {
    offsets.push(pdf.length)
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) pdf += `${String(o).padStart(10, '0')} 00000 n \n`
  pdf += `trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(pdf, 'latin1')
}
function setup(
  dir = mkdtempSync(join(tmpdir(), 'manta-library-')),
  convert?: Convert,
  compile?: Compile,
) {
  const app = Fastify()
  const store = registerStudy(app, dir)
  const lib = registerLibrary(app, dir, store, convert, compile)
  const upload = async (courseId: string, name: string, data: Buffer, role = 'material') => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/courses/${courseId}/files?name=${encodeURIComponent(name)}&role=${role}`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: data,
    })
    expect(res.statusCode, res.body).toBe(200)
    return res.json()
  }
  return { app, dir, lib, store, upload }
}

test('preparation stream announces dispatch and completion without blocking pause', async ({
  onTestFinished,
}) => {
  let answer!: () => void
  const reply = new Promise<void>((r) => (answer = r))
  const a = setup(undefined, undefined, () =>
    reply.then(() =>
      JSON.stringify({
        complete: true,
        skills: [
          {
            title: 'Prove basis',
            action: 'Prove basis',
            countsWhen: 'Independent proof',
            kind: 'proof',
            page: 2,
            level: 'standard',
          },
        ],
      }),
    ),
  )
  onTestFinished(async () => {
    answer()
    await a.app.close()
    rmSync(a.dir, { recursive: true, force: true })
  })
  const path = '/api/courses/la/curriculum'
  const post = (url: string, payload: object) => a.app.inject({ method: 'POST', url, payload })
  await post('/api/courses', { id: 'la', title: 'Algebra' })
  const f = await a.upload('la', 'book.txt', Buffer.from('First\fSecond'), 'textbook')
  const v = (await a.app.inject(path)).json()
  const added = await post(path, {
    key: 'add',
    revision: v.revision,
    changes: [
      {
        op: 'add',
        title: 'Bases',
        source: { file: f.id, stamp: v.files[0].stamp, from: 2, to: 2 },
      },
    ],
  })
  const doc = (await a.app.inject(path)).json()
  const section = doc.topics[0].id
  const q = (
    await post(path + '/prepare/estimate', {
      provider: 'openrouter',
      model: 'mock',
      effort: 'high',
      revision: doc.revision,
      sections: [section],
    })
  ).json()
  const start = await post(path + '/prepare/start', { key: q.key })
  expect(start.statusCode, start.body).toBe(202)
  const address = await a.app.listen({ port: 0, host: '127.0.0.1' })
  const controller = new AbortController()
  const res = await fetch(`${address}${path}/prepare/progress?key=${q.key}`, {
    signal: controller.signal,
  })
  expect(res.headers.get('content-type')).toContain('text/event-stream')
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  async function receive() {
    for (;;) {
      const end = buffer.indexOf('\n\n')
      if (end >= 0) {
        const raw = buffer.slice(0, end).trim()
        buffer = buffer.slice(end + 2)
        if (!raw.startsWith('data: ')) continue
        return JSON.parse(raw.slice(6))
      }
      const { value, done } = await reader.read()
      if (done) throw Error('Stream closed')
      buffer += value
    }
  }
  await expect
    .poll(async () => {
      const e = await receive()
      return e.preparation?.activity.state
    })
    .toBe('waiting')
  await post(path + '/prepare/pause', { key: q.key, paused: true })
  await expect
    .poll(async () => {
      const e = await receive()
      return e.preparation?.activity.state
    })
    .toBe('paused')
  answer()
  await post(path + '/prepare/pause', { key: q.key, paused: false })
  await expect
    .poll(async () => {
      for (let n = 0; n < 5; n++) {
        const e = await receive()
        if (e.preparation?.activity.state === 'completed') return 'completed'
      }
    })
    .toBe('completed')
  expect((await a.app.inject(path)).json().proposal.batch).toHaveLength(1)
  controller.abort()
})

test('preparation lists waiting sections and records response activity without exposing text', async ({
  onTestFinished,
}) => {
  let finish!: () => void
  const waiting = new Promise<void>((r) => (finish = r))
  const a = setup(
    undefined,
    undefined,
    async (_choice, prompt, _signal, beforeSend, onProgress) => {
      if (!prompt.includes('Return JSON')) throw Error('Unexpected input')
      const marker = prompt.split('\n').find((line) => line.startsWith('section:'))
      if (marker)
        return JSON.stringify({
          complete: true,
          skills: [
            {
              title: 'Prove basis',
              action: 'Prove basis',
              countsWhen: 'Independent proof',
              kind: 'proof',
              page: 1,
              level: 'standard',
            },
          ],
        })
      onProgress?.({ kind: 'reasoning', characters: 64 })
      onProgress?.({ kind: 'writing', characters: 16 })
      await waiting
      return JSON.stringify({ complete: true, skills: [] })
    },
  )
  onTestFinished(async () => {
    finish()
    controller.abort()
    await a.app.close()
    rmSync(a.dir, { recursive: true, force: true })
  })
  const controller = new AbortController()
  const path = '/api/courses/la/curriculum',
    address = await a.app.listen({ port: 0, host: '127.0.0.1' }),
    base = address
  await a.app.inject({
    method: 'POST',
    url: '/api/courses',
    payload: { id: 'la', title: 'Algebra' },
  })
  const post = async (url: string, payload: object) =>
    (await a.app.inject({ method: 'POST', url, payload })).json()
  const f = await a.upload(
    'la',
    'book.txt',
    Buffer.from('Basis\f' + 'Basis details '.repeat(2000) + '\fDimension\fExamples\fProof'),
    'textbook',
  )
  expect(f.id).toBeTruthy()
  const baseDoc = (await a.app.inject(path)).json()
  const staged = await post(path, {
    key: 'add',
    revision: baseDoc.revision,
    changes: ['Bases', 'Dimension'].map((title, i) => ({
      op: 'add',
      title,
      source: { file: f.id, stamp: baseDoc.files[0].stamp, from: i ? 3 : 1, to: i ? 3 : 2 },
    })),
  })
  expect(staged.topics, JSON.stringify(staged)).toHaveLength(2)
  const ids = staged.topics.map((t: { id: string }) => t.id)
  const q = await post(path + '/prepare/estimate', {
    provider: 'openrouter',
    model: 'mock',
    effort: 'high',
    revision: staged.revision,
    sections: ids,
  })
  expect(q.sectionCalls[ids[0]], JSON.stringify(q)).toBe(1)
  expect(q.sectionCalls[ids[1]], JSON.stringify(q)).toBe(1)
  const exit = () => controller.abort()
  const start = await post(path + '/prepare/start', { key: q.key })
  expect(start.key, JSON.stringify(start)).toBe(q.key)
  await expect
    .poll(async () => {
      const x = (await a.app.inject(path)).json()
      return x.job?.progress.preparation?.activity?.stream?.kind
    })
    .toBe('writing')
  const state = (await a.app.inject(path)).json()
  if (!state.job)
    throw Error(JSON.stringify({ warnings: state.warnings, proposal: state.proposal }))
  const prep = state.job.progress.preparation
  expect(prep.sections).toEqual(ids)
  expect(prep.sectionsDone).toEqual([])
  expect(prep.trace.map((s: { id: string }) => s.id)).toEqual([
    'source',
    'vision',
    'analysis:' + ids[0],
    'analysis:' + ids[1],
    'ready',
  ])
  expect(prep.trace.find((s: { id: string }) => s.id === 'source')).toMatchObject({
    status: 'done',
    detail: '2 sections · 3 pages to analyze',
  })
  expect(prep.trace.find((s: { id: string }) => s.id === 'vision')).toMatchObject({
    status: 'done',
    detail: '3 pages to analyze already readable; no vision needed',
  })
  const runningAnalysis = prep.trace.find(
    (s: { id: string }) => s.id === 'analysis:' + ids[0],
  ) as { detail?: string }
  expect(runningAnalysis.detail).toContain('Page group 1 of 1')
  expect(prep.trace.filter((s: { id: string }) => s.id.startsWith('analysis:')).map((s: { status: string }) => s.status)).toEqual(['running', 'queued'])
  expect(prep.sectionsAnalyzed).toBe(0)
  expect(JSON.stringify(prep.trace)).not.toContain('PRIVATE_MODEL_TEXT')
  finish()
  await expect.poll(async () => (await a.app.inject(path)).json().proposal?.batch?.length).toBe(2)
  const ready = (await a.app.inject(path)).json()
  expect(ready.proposal?.batch, JSON.stringify(ready)).toBeTruthy()
  expect(ready.proposal.batch).toHaveLength(2)
  exit()
})

test('preparation sees other course skills and skips duplicates suggested across sections', async ({
  onTestFinished,
}) => {
  const prompts: {
    existing?: { title: string }[]
    pendingSkills?: { title: string }[]
    excerpts: { page: number }[]
  }[] = []
  const a = setup(undefined, undefined, async (_choice, prompt) => {
    const body = JSON.parse(prompt.split('\n').at(-1)!)
    prompts.push(body)
    return JSON.stringify({
      complete: true,
      skills: [
        {
          title: 'Prove basis',
          action: 'Prove basis',
          countsWhen: 'Independent proof',
          kind: 'proof',
          page: body.excerpts[0].page,
          level: 'standard',
        },
      ],
    })
  })
  onTestFinished(async () => {
    await a.app.close()
    rmSync(a.dir, { recursive: true, force: true })
  })
  const path = '/api/courses/la/curriculum'
  const post = (url: string, payload: object) => a.app.inject({ method: 'POST', url, payload })
  await post('/api/courses', { id: 'la', title: 'Algebra' })
  const book = await a.upload('la', 'book.txt', Buffer.from('Basis page\fDimension page'), 'textbook')
  const notes = await a.upload('la', 'notes.txt', Buffer.from('Lecture notes'), 'material')
  const created = await post('/api/targets', {
    courseId: 'la',
    kind: 'proof',
    title: 'State the basis theorem',
    action: 'State the basis theorem',
    countsWhen: 'Exact theorem',
    sourceFileId: notes.id,
    sourcePage: 1,
  })
  expect(created.statusCode, created.body).toBe(200)
  const doc = (await a.app.inject(path)).json()
  const bookMeta = doc.files.find((f: { id: string }) => f.id === book.id)
  const staged = (
    await post(path, {
      key: 'add',
      revision: doc.revision,
      changes: [
        {
          op: 'add',
          title: 'Bases',
          source: { file: book.id, stamp: bookMeta.stamp, from: 1, to: 1 },
        },
        {
          op: 'add',
          title: 'Dimension',
          source: { file: book.id, stamp: bookMeta.stamp, from: 2, to: 2 },
        },
      ],
    })
  ).json()
  const sections = staged.topics.map((t: { id: string }) => t.id)
  const quote = (
    await post(path + '/prepare/estimate', {
      provider: 'openrouter',
      model: 'mock',
      effort: 'high',
      revision: staged.revision,
      sections,
    })
  ).json()
  await post(path + '/prepare/start', { key: quote.key })
  await expect
    .poll(async () => (await a.app.inject(path)).json().proposal?.batch?.length, { timeout: 5000 })
    .toBe(2)
  const proposal = (await a.app.inject(path)).json().proposal
  expect(prompts).toHaveLength(2)
  expect(prompts[0].existing?.some((s) => s.title === 'State the basis theorem')).toBe(true)
  expect(prompts[1].pendingSkills?.some((s) => s.title === 'Prove basis')).toBe(true)
  expect(proposal.batch[0].skills).toHaveLength(1)
  expect(proposal.batch[1].skills).toHaveLength(0)
  expect(proposal.batch[1].gaps.join()).toContain('duplicate suggestion')
})

test('invalid citation is explained without losing valid skills from the same group', async ({
  onTestFinished,
}) => {
  const a = setup(undefined, undefined, async (_choice, prompt) => {
    const v = JSON.parse(prompt.split('\n').at(-1)!)
    return JSON.stringify({
      complete: true,
      skills: [
        {
          title: 'Prove basis',
          action: 'Prove basis',
          countsWhen: 'Independent proof',
          kind: 'proof',
          page: v.excerpts[0].page,
          level: 'standard',
        },
        {
          title: 'Fake citation',
          action: 'Fake citation',
          countsWhen: 'Independent proof',
          kind: 'proof',
          page: 99,
          level: 'standard',
        },
      ],
    })
  })
  onTestFinished(async () => {
    await a.app.close()
    rmSync(a.dir, { recursive: true, force: true })
  })
  const path = '/api/courses/la/curriculum',
    post = (url: string, payload: object) => a.app.inject({ method: 'POST', url, payload })
  await post('/api/courses', { id: 'la', title: 'Algebra' })
  const f = await a.upload('la', 'book.txt', Buffer.from('Basis theorem'), 'textbook')
  const v = (await a.app.inject(path)).json()
  const doc = (
    await post(path, {
      key: 'add',
      revision: v.revision,
      changes: [
        {
          op: 'add',
          title: 'Basis',
          source: { file: f.id, stamp: v.files[0].stamp, from: 1, to: 1 },
        },
      ],
    })
  ).json()
  const q = (
    await post(path + '/prepare/estimate', {
      provider: 'openrouter',
      model: 'mock',
      effort: 'high',
      revision: doc.revision,
      sections: [doc.topics[0].id],
    })
  ).json()
  await post(path + '/prepare/start', { key: q.key })
  await expect
    .poll(
      async () => {
        const x = (await a.app.inject(path)).json()
        return x.proposal?.batch?.length
      },
      { timeout: 4000 },
    )
    .toBe(1)
  const done = (await a.app.inject(path)).json()
  expect(done.proposal.batch[0].skills).toHaveLength(1)
  expect(done.proposal.batch[0].gaps[0]).toContain('page citation outside the selected pages')
})
test('a wholly invalid citation message identifies the page mismatch', async ({
  onTestFinished,
}) => {
  const a = setup(undefined, undefined, async () =>
    JSON.stringify({
      complete: true,
      skills: [
        {
          title: 'Prove',
          action: 'Prove',
          countsWhen: 'Independent proof',
          kind: 'proof',
          page: 99,
          level: 'standard',
        },
      ],
    }),
  )
  onTestFinished(async () => {
    await a.app.close()
    rmSync(a.dir, { recursive: true, force: true })
  })
  const path = '/api/courses/la/curriculum',
    post = (url: string, payload: object) => a.app.inject({ method: 'POST', url, payload })
  await post('/api/courses', { id: 'la', title: 'Algebra' })
  const f = await a.upload('la', 'book.txt', Buffer.from('Basis theorem'), 'textbook')
  const v = (await a.app.inject(path)).json()
  const doc = (
    await post(path, {
      key: 'add',
      revision: v.revision,
      changes: [
        {
          op: 'add',
          title: 'Basis',
          source: { file: f.id, stamp: v.files[0].stamp, from: 1, to: 1 },
        },
      ],
    })
  ).json()
  const q = (
    await post(path + '/prepare/estimate', {
      provider: 'openrouter',
      model: 'mock',
      effort: 'high',
      revision: doc.revision,
      sections: [doc.topics[0].id],
    })
  ).json()
  await post(path + '/prepare/start', { key: q.key })
  await expect
    .poll(
      async () => {
        const x = (await a.app.inject(path)).json()
        return x.warnings[0]
      },
      { timeout: 4000 },
    )
    .toContain('page citation outside the selected pages')
})
test('preparation pins vision scope, pauses before analysis and atomically accepts multiple sections', async ({
  onTestFinished,
}) => {
  const sent: number[] = [],
    prompts: string[] = []
  let release!: () => void
  const wait = new Promise<void>((done) => (release = done))
  const a = setup(
    undefined,
    async (_, __, page, _signal, _model, _doc, tail) => {
      sent.push(page)
      expect(tail).toBeUndefined()
      await wait
      return 'Basis theorem proof'
    },
    async (_, prompt) => {
      prompts.push(prompt)
      const { section, excerpts } = JSON.parse(prompt.split('\n').at(-1)!)
      return JSON.stringify({
        complete: true,
        skills: [
          {
            title: section + ' proof',
            action: 'Prove ' + section,
            countsWhen: 'Complete proof',
            kind: 'proof',
            page: excerpts[0].page,
            level: 'standard',
          },
        ],
      })
    },
  )
  onTestFinished(async () => {
    release()
    await a.app.close()
    rmSync(a.dir, { recursive: true, force: true })
  })
  const path = '/api/courses/la/curriculum'
  const post = (url: string, payload: object) => a.app.inject({ method: 'POST', url, payload })
  const read = async () => (await a.app.inject(path)).json()
  await post('/api/courses', { id: 'la', title: 'Algebra' })
  const f = await a.upload('la', 'book.pdf', makePdf('original', 3), 'textbook')
  for (const [number, markdown] of [
    [1, 'PRIVATE_SENTINEL'],
    [3, 'Subspace proof'],
  ])
    await post(`/api/files/${f.id}/source`, { action: 'correct', number, markdown })
  const doc = await read()
  const add = await post(path, {
    key: 'add',
    revision: doc.revision,
    changes: ['Bases', 'Spaces'].map((title, i) => ({
      op: 'add',
      title,
      source: { file: f.id, stamp: doc.files[0].stamp, from: i + 2, to: i + 2 },
    })),
  })
  expect(add.statusCode).toBe(200)
  const v = await read(),
    sections = v.topics.map((t: { id: string }) => t.id)
  const prep = (step: string, payload: object) => post(path + '/prepare/' + step, payload)
  const quote = await prep('estimate', {
    provider: 'openrouter',
    model: 'mock',
    effort: 'low',
    revision: v.revision,
    sections,
  })
  expect(quote.json().files[0]).toMatchObject({ reuse: 1, vision: { pageNumbers: [2] } })
  expect(sent).toEqual([])
  const { key } = quote.json()
  expect((await prep('start', { key })).statusCode).toBe(202)
  expect((await prep('start', { key })).statusCode).toBe(409)
  await expect.poll(() => sent.length).toBe(1)
  await prep('pause', { key, paused: true })
  release()
  await expect.poll(async () => (await read()).job.progress.preparation.done).toBe(1)
  const pausedPrep = (await read()).job.progress.preparation
  expect(pausedPrep.trace.map((s: { id: string; status: string }) => [s.id, s.status])).toEqual([
    ['source', 'done'],
    ['vision', 'done'],
    ['analysis:' + sections[0], 'queued'],
    ['analysis:' + sections[1], 'queued'],
    ['ready', 'queued'],
  ])
  expect(pausedPrep.trace[1].detail).toBe('1 missing page transcribed')
  expect(pausedPrep.sectionsAnalyzed).toBe(0)
  expect(prompts).toEqual([])
  await prep('pause', { key, paused: false })
  await expect.poll(async () => (await read()).running).toBe(false)
  const ready = await read()
  expect(ready.proposal?.batch, JSON.stringify(ready.warnings)).toHaveLength(2)
  expect(prompts.join()).not.toContain('PRIVATE_SENTINEL')
  expect(prompts[0]).toContain('Basis theorem proof')
  expect(sent).toEqual([2])
  const groups = ready.proposal.batch.map((x: { section: string; skills: unknown[] }) => ({
    id: x.section,
    skills: x.skills,
  }))
  const bad = structuredClone(groups)
  bad[1].skills[0].id = 'invalid'
  expect((await prep('accept', { key, sections: bad })).statusCode).toBe(400)
  expect((await read()).skills).toHaveLength(0)
  const result = await prep('accept', { key, sections: groups })
  expect(result.statusCode, result.body).toBe(200)
  expect(result.json().skills).toHaveLength(2)
  for (const t of result.json().topics)
    expect(t).toMatchObject({ stale: false, detail: 'mapped', attempts: 0 })
  expect((await prep('accept', { key, sections: groups })).statusCode).toBe(409)
})

test('course outline sees late chapters, gates paid retries and maps just one accepted section', async () => {
  let calls = 0,
    chapter = '',
    sent: number[] = []
  const { app, dir, upload } = setup(undefined, undefined, async (_, prompt) => {
    calls++
    expect(prompt).not.toContain('secret solution')
    const body = JSON.parse(prompt.split('\n').at(-1)!)
    const pages = body.excerpts.map((x: { page: number }) => x.page)
    if (body.section) sent.push(...pages)
    if (body.section) {
      expect(prompt).toContain('exercise-only demands')
      if (!pages.includes(chapter)) return JSON.stringify({ skills: [], complete: true })
      return JSON.stringify({
        skills: [
          {
            kind: 'proof',
            title: 'Show uniform convergence',
            action: 'Prove uniform convergence',
            countsWhen: 'Give a valid common bound without hints',
            page: chapter,
            level: 'exam',
          },
          {
            kind: 'proof',
            title: 'Refute uniform convergence',
            action: 'Disprove uniform convergence',
            countsWhen: 'Find a violating sequence independently',
            page: chapter,
            level: 'exam',
          },
        ],
        complete: true,
      })
    }
    return JSON.stringify({
      topics: body.headings.map((h: { from: number; title: string }, i: number) => ({
        title: h.title,
        from: h.from,
        scope: [2, 3, 4, 5, 6, 7, 10].includes(i + 1) ? 'included' : 'excluded',
        file: body.primary,
        page: 1,
        reason: 'Explicit scope',
      })),
    })
  })
  try {
    await app.inject({
      method: 'POST',
      url: '/api/courses',
      payload: { id: 'ra', title: 'Analysis' },
    })
    const pages = Array.from({ length: 400 }, (_, i) =>
      i % 23 === 0 ? `Chapter ${i / 23 + 1} Analysis` : i === 40 ? '' : 'Lectures '.repeat(20),
    )
    await upload('ra', 'book.txt', Buffer.from(pages.join('\f')), 'textbook')
    await upload('ra', 'solutions.txt', Buffer.from('secret solution'), 'solutions')
    const url = '/api/courses/ra/curriculum'
    const read = async () => (await app.inject(url)).json()
    const post = (action: string, payload: object) =>
      app.inject({ method: 'POST', url: url + '/' + action, payload })
    const request = {
      revision: (await read()).revision,
      key: 'analysis',
      model: 'mock',
      provider: 'openrouter',
      notes: 'Only chapters 2 through 7 and 10.',
    }
    const response = await post('analyze', request)
    expect(response.statusCode, response.body).toBe(202)
    await expect.poll(async () => (await read()).proposal).toBeTruthy()
    const proposal = (await read()).proposal
    expect(proposal.topics).toHaveLength(18)
    expect(proposal.gaps.join()).toContain('41')
    expect((await read()).topics).toHaveLength(0)
    expect((await post('analyze', request)).statusCode).toBe(409)
    expect(calls).toBe(1)
    const accepted = await post('accept', proposal)
    expect(accepted.statusCode, accepted.body).toBe(200)
    const view = accepted.json()
    expect(view.topics.filter((t: { scope: string }) => t.scope === 'included')).toHaveLength(7)
    const late = view.topics[9]
    chapter = late.source.from
    const focused = await post('analyze', {
      ...request,
      key: 'focus',
      section: late.id,
      revision: view.revision,
    })
    expect(focused.statusCode, focused.body).toBe(202)
    await expect.poll(async () => (await read()).proposal).toBeTruthy()
    expect(sent[0]).toBe(late.source.from)
    expect(sent.at(-1)).toBe(late.source.to)
    const skillsProposal = (await read()).proposal
    const [first, second] = skillsProposal.skills
    expect(first.id).not.toBe(second.id)
    expect((await post('accept', { ...skillsProposal, skills: [first, first] })).statusCode).toBe(
      400,
    )
    const acceptedSkills = await post('accept', {
      ...skillsProposal,
      skills: [{ ...first, title: 'Establish uniform convergence' }],
    })
    expect(acceptedSkills.statusCode, acceptedSkills.body).toBe(200)
    expect((await read()).skills).toHaveLength(1)
    expect((await read()).topics.find((t: { id: string }) => t.id === late.id).detail).toBe(
      'partial',
    )
    expect((await app.inject('/api/targets')).json()[0]).toMatchObject({
      action: first.action,
      countsWhen: first.countsWhen,
    })
    expect(calls).toBe(5)
    expect((await app.inject('/api/courses/ra/readiness')).json().ready).toBe(0)
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('40-page mapping: cancel, keep two good chunks on failure, resume only remaining pages', async () => {
  const calls: number[][] = []
  let unblock!: () => void, signal: AbortSignal | undefined
  const hold = new Promise<void>((resolve) => {
    unblock = resolve
  })
  const { app, dir, upload } = setup(undefined, undefined, async (_, prompt, abort) => {
    const { excerpts, earlierSkills } = JSON.parse(prompt.split('\n').at(-1)!)
    const pages = excerpts.map((p: { page: number }) => p.page)
    calls.push(pages)
    if (calls.length === 2) {
      signal = abort
      await hold
    }
    if (calls.length === 5) throw Error('unexpected disconnect')
    if (calls.length === 4)
      expect(
        earlierSkills.some((skill: { title: string }) => skill.title === 'Construct a plane'),
      ).toBe(true)
    return JSON.stringify({
      skills: [
        {
          title: 'Construct a plane',
          page: pages[0],
          kind: 'problem_family',
          level: 'exam',
          action: 'Produce a new plane',
          countsWhen: 'Construct and justify the intersection without prompts.',
        },
      ],
      complete: true,
    })
  })
  try {
    await app.inject({
      method: 'POST',
      url: '/api/courses',
      payload: { id: 'la', title: 'Linear algebra' },
    })
    await upload(
      'la',
      'spaces.txt',
      Buffer.from(
        Array.from({ length: 40 }, (_, i) =>
          (i ? `page ${i + 1}` : 'Chapter 1 Spaces').padEnd(2250, 'x'),
        ).join('\f'),
      ),
      'textbook',
    )
    const path = '/api/courses/la/curriculum'
    const read = async () => (await app.inject(path)).json()
    const post = async (route: string, payload: object) =>
      (await app.inject({ method: 'POST', url: path + route, payload })).json()
    const view = await read(),
      file = view.files[0]
    const initial = await post('', {
      key: 'add',
      revision: view.revision,
      changes: [
        {
          op: 'add',
          title: 'Subspaces',
          source: { file: file.id, stamp: file.stamp, from: 1, to: 40 },
        },
      ],
    })
    const run = async (key: string, revision = initial.revision) =>
      post('/analyze', {
        section: initial.topics[0].id,
        key,
        revision,
        model: 'mock',
        provider: 'openrouter',
        notes: '',
      })
    expect(await run('cancel')).toMatchObject({ running: true })
    await expect.poll(() => calls.length).toBe(2)
    await post('/dismiss', { key: 'cancel' })
    expect(signal?.aborted).toBe(true)
    unblock()
    expect((await read()).revision).toBe(initial.revision)
    await run('partial')
    await expect.poll(async () => (await read()).proposal).toBeTruthy()
    const proposal = (await read()).proposal
    expect(calls.slice(2).map((c) => c.length)).toEqual([6, 6, 6])
    expect(calls.slice(2).flat()).toEqual(Array.from({ length: 18 }, (_, i) => i + 1))
    expect(proposal.skills).toHaveLength(1)
    expect(proposal.gaps.join()).toContain('13–18')
    expect(proposal.gaps.join()).toContain('19–40')
    const partial = await post('/accept', proposal)
    expect(partial.topics[0].detail).toBe('partial')
    await run('resume', partial.revision)
    await expect.poll(async () => (await read()).proposal).toBeTruthy()
    expect(calls.slice(5).map((c) => c.length)).toEqual([6, 6, 6, 6, 4])
    expect(calls.slice(5).flat()).toEqual(Array.from({ length: 28 }, (_, i) => i + 13))
    const complete = await post('/accept', (await read()).proposal)
    expect(complete.topics[0].detail).toBe('mapped')
    expect(complete.skills).toHaveLength(1)
  } finally {
    unblock()
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('solution classification invalidates an in flight build and deletion cannot launder a skill on import', async () => {
  let release!: () => void,
    started!: () => void,
    calls = 0
  const pending = new Promise<void>((resolve) => {
      release = resolve
    }),
    sent = new Promise<void>((resolve) => {
      started = resolve
    })
  const { app, dir, upload } = setup(undefined, undefined, async () => {
    calls++
    started()
    await pending
    return '{"topics":[]}'
  })
  const other = setup()
  try {
    const post = (url: string, payload: object) =>
      app.inject({ method: 'POST', url: '/api/' + url, payload })
    await post('courses', { id: 'ra', title: 'Analysis' })
    const f = await upload('ra', 'script.txt', Buffer.from('Chapter 1 Convergence'))
    const skill = await post('targets', {
      courseId: 'ra',
      kind: 'proof',
      title: 'Convergence test',
      action: 'Prove',
      countsWhen: 'Independent',
      sourceFileId: f.id,
      sourcePage: 1,
    })
    expect(skill.statusCode, skill.body).toBe(200)
    const path = 'courses/ra/curriculum',
      revision = (await app.inject('/api/' + path)).json().revision
    const work = post(path + '/analyze', {
      revision,
      key: 'one',
      model: 'stub',
      provider: 'openrouter',
      notes: '',
    }).then((r) => r)
    await sent
    const classified = await post(`files/${f.id}/source`, {
      action: 'classify',
      role: 'solutions',
      professor: 'same',
    })
    expect(classified.statusCode, classified.body).toBe(200)
    expect((await work).statusCode).toBe(202)
    release()
    expect(calls).toBe(1)
    await expect.poll(async () => (await app.inject('/api/' + path)).json().running).toBe(false)
    expect((await app.inject('/api/' + path)).json().proposal).toBeUndefined()
    expect((await app.inject({ method: 'DELETE', url: '/api/files/' + f.id })).statusCode).toBe(200)
    const archive = (await app.inject('/api/export')).json()
    const restored = await other.app.inject({
      method: 'POST',
      url: '/api/import',
      payload: archive,
    })
    expect(restored.statusCode, restored.body).toBe(200)
    expect((await other.app.inject('/api/courses/ra/readiness')).json().total).toBe(0)
    expect((await other.app.inject('/api/' + path)).json().skills).toEqual([])
  } finally {
    release()
    await app.close()
    await other.app.close()
    for (const d of [dir, other.dir]) rmSync(d, { recursive: true, force: true })
  }
})

test('late chapters, unsectioned pages, focused proposals and bounded tutor reads', async () => {
  let input: any
  const { app, dir, upload, lib } = setup(undefined, undefined, async (_, prompt) => {
    input = JSON.parse(prompt.split('\n').at(-1)!)
    return JSON.stringify({
      brief: 'Test',
      style: 'Unknown',
      refs: [input.pages.at(-1)],
      events: [],
      targets: [],
    })
  })
  try {
    await app.inject({ method: 'POST', url: '/api/courses', payload: { id: 'c', title: 'Math' } })
    const pages = [
      'Contents\n1.1 Fake ..... 3',
      'Chapter 1 Algebra',
      ...Array(72).fill('1.1 Spaces\nSample'),
      'Chapter 2 Maps',
      '2.1 Kernels',
      'subspace',
    ]
    const f = await upload('c', 'book.txt', Buffer.from(pages.join('\f')), 'textbook')
    const url = '/api/courses/c/plan'
    const snap = (await app.inject(url)).json()
    expect(snap.files[0].outline.map((x: any) => x.title)).toEqual([
      'Unsectioned',
      'Chapter 1 Algebra',
      '1.1 Spaces',
      'Chapter 2 Maps',
      '2.1 Kernels',
    ])
    const propose = (page?: number) =>
      app.inject({
        method: 'POST',
        url: url + '/propose',
        payload: {
          provider: 'openrouter',
          model: 'mock',
          notes: '',
          revision: snap.revision,
          focus: page ? { file: f.id, page } : undefined,
        },
      })
    expect((await propose()).statusCode).toBe(200)
    expect(input.pages.some((x: any) => x.page === 76)).toBe(true)
    expect((await propose(76)).statusCode).toBe(200)
    expect(input.pages.map((x: any) => x.page)).toEqual([76, 77])
    expect((await propose(77)).statusCode).toBe(400)
    expect(lib.searchFiles({ query: 'subspace' }).hits[0].snippet).toContain('2.1 Kernels pp.76–77')
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('course proposal is scoped, revision checked and only saved with confirmation', async () => {
  let response = '',
    prompt = ''
  const { app, store, dir, upload } = setup(undefined, undefined, async (_, p) => {
    prompt = p
    return response
  })
  const url = '/api/courses/c/plan'
  const post = (payload: object, path = url) => app.inject({ method: 'POST', url: path, payload })
  try {
    await post({ id: 'c', title: 'Algebra' }, '/api/courses')
    await upload('c', 'hidden.txt', Buffer.from('Private answers'), 'solutions')
    const f = await upload('c', 'first.txt', Buffer.from('Scope of quiz'))
    const snap = (await app.inject(url)).json()
    const source = { file: f.id, page: 1 }
    const target = {
      ...source,
      title: 'Basis',
      section: '1.1',
      kind: 'definition',
      prerequisite: '',
    }
    const event = { ...blankEvent(), title: 'Quiz 1', date: '2030-02-12', source }
    const proposal = {
      brief: 'Study vector spaces',
      style: 'Unknown',
      refs: [source],
      targets: [target],
      events: [event],
    }
    const req = {
      provider: 'openrouter',
      model: 'mock',
      revision: snap.revision,
      notes: 'New lecture',
    }
    expect((await post(req, url + '/propose')).statusCode).toBe(422)
    response = JSON.stringify(proposal)
    const result = await post(req, url + '/propose')
    expect(result.statusCode, result.body).toBe(200)
    expect(prompt).toContain('New lecture')
    expect(prompt).not.toContain('Private answers')
    expect((await app.inject(url)).json().plan.events).toEqual([])
    const payload = {
      revision: snap.revision,
      targets: [target],
      plan: { ...snap.plan, brief: proposal.brief, refs: [source], events: [event] },
    }
    expect((await post({ ...payload, targets: [{ ...target, page: 2 }] })).statusCode).toBe(400)
    expect((await post({ ...payload, targets: [target, target] })).statusCode).toBe(400)
    expect(
      (
        await post({
          ...payload,
          targets: [
            { ...target, prerequisite: 'Rank' },
            { ...target, title: 'Rank', prerequisite: 'Basis' },
          ],
        })
      ).statusCode,
    ).toBe(400)
    expect((await app.inject(url)).json().existing).toEqual([])
    expect(
      (await post({ ...payload, plan: { ...payload.plan, events: [event, event] } })).statusCode,
    ).toBe(400)
    const accepted = await post(payload)
    expect(accepted.statusCode, accepted.body).toBe(200)
    expect(accepted.json().existing).toHaveLength(1)
    expect(courseContext(store.db)).toContain(proposal.brief)
    expect((await post(payload)).statusCode).toBe(409)
    const archive = (await app.inject('/api/export')).json()
    const copy = setup()
    try {
      const restored = await copy.app.inject({
        method: 'POST',
        url: '/api/import',
        payload: archive,
      })
      expect(restored.statusCode, restored.body).toBe(200)
      expect(courseContext(copy.store.db)).toContain(proposal.brief)
    } finally {
      await copy.app.close()
      rmSync(copy.dir, { recursive: true, force: true })
    }
    await upload('c', 'added.txt', Buffer.from('Next chapter'))
    await post(
      { action: 'classify', role: 'solutions', professor: 'unknown' },
      `/api/files/${f.id}/source`,
    )
    const hidden = (await app.inject(url)).json()
    expect(hidden.existing).toEqual([])
    await post({ ...req, revision: hidden.revision }, url + '/propose')
    expect(prompt).not.toContain('Basis')
    await upload('c', 'tokens.txt', Buffer.from('separate\frating'))
    expect((await app.inject('/api/search?q=rate')).json().hits.map((h: any) => h.page)).toEqual([
      2,
    ])
    expect(courseContext(store.db)).not.toContain(proposal.brief)
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('course PDF beyond old 32 MB cap extracts and indexes', async () => {
  const { app, dir, upload, lib } = setup()
  try {
    await app.inject({
      method: 'POST',
      url: '/api/courses',
      payload: { id: 'large', title: 'Textbook' },
    })
    const data = Buffer.concat([makePdf('Electromagnetism'), Buffer.alloc(33_000_000, 32)])
    await upload('large', 'book.pdf', data)
    expect(lib.searchFiles({ courseId: 'large', query: 'Electromagnetism' }).hits).toHaveLength(1)
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an empty PDF render never goes to paid transcription', async ({ onTestFinished }) => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  onTestFinished(() => { vi.unstubAllGlobals() })
  const convert = visionConversion({ read: async () => ({ type: 'api_key', key: 'fixture' }) } as never)
  const bytes = makePdf('')
  const doc = rasterSession(bytes, 'pdf')
  try {
    await expect(convert(bytes, 'pdf', 1, new AbortController().signal, visionModels[0], doc)).rejects.toThrow('Blank PDF render')
    expect(send).not.toHaveBeenCalled()
  } finally {
    await doc.close()
  }
})

test('all 16 pages can be quoted with no dispatch; rasterize only confirmed pages and never resume on restart', async ({
  onTestFinished,
}) => {
  const fetchStub = vi.fn(async (_url: string, init: RequestInit) => {
    const payload = JSON.parse(String(init.body))
    expect(payload.messages[1].content[0].image_url.url).toMatch(/^data:image\/png;base64,/)
    expect(payload.provider.allow_fallbacks).toBe(false)
    expect(payload.model).toBe('openai/gpt-4.1-mini')
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'Converted $y=2x$' } }],
    })
  })
  vi.stubGlobal('fetch', fetchStub)
  vi.stubEnv('OPENROUTER_API_KEY', 'fixture')
  onTestFinished(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })
  const convert = visionConversion({ read: async () => undefined } as never)
  const a = setup(undefined, convert)
  const post = (url: string, payload: object) =>
    a.app.inject({ method: 'POST', url: '/api/' + url, payload })
  await post('courses', { id: 'math', title: 'Math' })
  const book = await a.upload('math', 'book.pdf', makePdf('raw page', 16), 'textbook')
  expect(book.pageCount).toBe(16)
  const path = `files/${book.id}/source`
  expect((await post(path, { action: 'estimate' })).json()).toMatchObject({
    pages: 16,
    model: visionModel,
    measured: 0,
  })
  const selected = (
    await post(path, { action: 'estimate', model: 'openai/gpt-4.1-mini', pages: [13] })
  ).json()
  expect(selected).toMatchObject({ pages: 1, ceilingUsd: 0.43 })
  expect((await post(path, { action: 'convert', pages: [13] })).statusCode).toBe(409)
  expect(fetchStub).not.toHaveBeenCalled()
  expect(
    (
      await post(path, {
        action: 'convert',
        token: selected.token,
        model: visionModel,
        pages: [1, 2],
      })
    ).statusCode,
  ).toBe(200)
  expect((await post(path, { action: 'convert', token: selected.token })).statusCode).toBe(409)
  await vi.waitFor(() => expect(a.lib.searchFiles({ query: 'y=2x' }).hits[0]?.page).toBe(13), {
    timeout: 5000,
  })
  expect(fetchStub).toHaveBeenCalledTimes(1)
  a.store.db.prepare("INSERT INTO transcripts VALUES(?,14,'running',NULL,NULL,NULL,1)").run(book.id)
  await a.app.close()
  const b = setup(a.dir, convert)
  onTestFinished(() => b.app.close())
  const source = (await b.app.inject(`/api/files/${book.id}/source`)).json()
  expect(source.pages[13].error).toBe('Interrupted')
  expect(source.pages[12].status).toBe('ready')
  expect(fetchStub).toHaveBeenCalledTimes(1)
})
test('conversion consent, concurrent deduplication, manual math, reclassification and archive', async ({
  onTestFinished,
}) => {
  const calls: number[] = []
  const convert: Convert = async (_, kind, n) => {
    calls.push(n)
    return 'Scanned polynomial $x^2-1$'
  }
  const a = setup(undefined, convert),
    b = setup(undefined, convert)
  onTestFinished(async () => {
    await a.app.close()
    await b.app.close()
  })
  const post = (url: string, payload: object) =>
    a.app.inject({ method: 'POST', url: '/api/' + url, payload })
  await post('courses', { id: 'math', title: 'Math' })
  const raw = await a.upload('math', 'no consent.pdf', makePdf('raw'))
  expect(calls).toEqual([])
  const [x, y] = await Promise.all(
    [1, 2].map(() => a.upload('math', 'sheet.pdf', makePdf('sheet'))),
  )
  expect(x.id).toBe(y.id)
  expect(calls).toEqual([])
  const path = `files/${x.id}/source`
  const stale = (await post(path, { action: 'estimate' })).json()
  await post(path, { action: 'classify', role: 'solutions', professor: 'other' })
  await post(path, { action: 'classify', role: 'material', professor: 'other' })
  expect((await post(path, { action: 'convert', token: stale.token })).statusCode).toBe(409)
  const quote = (await post(path, { action: 'estimate' })).json()
  expect((await post(path, { action: 'convert', token: quote.token })).statusCode).toBe(200)
  await vi.waitFor(() => expect(calls).toEqual([1]))
  expect(a.lib.searchFiles({ query: 'polynomials' }).hits[0].fileId).toBe(x.id)
  expect(a.lib.searchFiles({ query: 'polyno' }).hits[0].page).toBe(1)
  expect((await post(path, { action: 'correct', number: 1, markdown: '$x^' })).statusCode).toBe(400)
  expect(
    (await post(path, { action: 'correct', number: 1, markdown: '根 $x^2+1$ ∑' })).statusCode,
  ).toBe(200)
  expect(a.lib.searchFiles({ query: 'polynomial' }).hits).toEqual([])
  expect(a.lib.searchFiles({ query: 'x^2+1' }).hits[0].fileId).toBe(x.id)
  expect(a.lib.searchFiles({ query: '∑' }).hits[0].page).toBe(1)
  expect((await post(path, { action: 'estimate' })).statusCode).toBe(409)
  const hidden = await a.upload('math', 'unseen.pdf', makePdf('hidden'), 'solutions')
  expect((await post(`files/${hidden.id}/source`, { action: 'estimate' })).statusCode).toBe(400)
  expect(calls).toEqual([1])
  expect(a.lib.readPages({ fileId: raw.id, from: 1, to: 1 }).excerpts[0].text).toContain('raw')
  const data = (await a.app.inject('/api/export')).json()
  expect(
    (await b.app.inject({ method: 'POST', url: '/api/import', payload: data })).statusCode,
  ).toBe(200)
  expect(b.lib.searchFiles({ query: '根' }).hits[0].fileId).toBe(x.id)
  await post(path, { action: 'classify', role: 'solutions', professor: 'other' })
  expect(a.lib.searchFiles({ query: '根' }).hits).toEqual([])
  expect(a.lib.readPages({ fileId: x.id, from: 1, to: 1 }).excerpts).toEqual([])
})

test('cancel discards late scans; retries skip completed pages and recover malformed output', async ({
  onTestFinished,
}) => {
  let resolve!: (value: string) => void
  const calls: number[] = []
  const a = setup(undefined, async (_, kind, n) => {
    calls.push(n)
    if (calls.length === 1) return new Promise<string>((r) => (resolve = r))
    return calls.length === 2 ? '$x^{bad$' : 'valid $x$'
  })
  onTestFinished(async () => {
    await a.app.close()
  })
  const post = (url: string, payload: object) =>
    a.app.inject({ method: 'POST', url: '/api/' + url, payload })
  await post('courses', { id: 'math', title: 'Math' })
  const file = await a.upload('math', 'scan.png', Buffer.from('89504e470d0a1a0a0000000000', 'hex'))
  const path = `files/${file.id}/source`
  async function start() {
    const q = await post(path, { action: 'estimate' })
    expect(q.statusCode, q.body).toBe(200)
    expect((await post(path, { action: 'convert', token: q.json().token })).statusCode).toBe(200)
  }
  await start()
  await vi.waitFor(() => expect(calls).toHaveLength(1))
  await post(path, { action: 'cancel' })
  expect((await post(path, { action: 'estimate' })).statusCode).toBe(409)
  expect(calls).toHaveLength(1)
  resolve('late transcript')
  const state = async () => (await a.app.inject('/api/' + path)).json().pages[0]
  expect((await state()).error).toBe('Cancelled')
  await vi.waitFor(async () =>
    expect((await a.app.inject('/api/' + path)).json().running).toBe(false),
  )
  await start()
  await vi.waitFor(async () => expect((await state()).status).toBe('failed'))
  await start()
  await vi.waitFor(async () => expect((await state()).status).toBe('ready'))
  expect((await post(path, { action: 'estimate' })).statusCode).toBe(409)
  expect(calls).toEqual([1, 1, 1])
})

test('library: courses, dedupe, PDF extraction, solutions secrecy, clamping, deletion', async ({
  onTestFinished,
}) => {
  const { app, lib, upload } = setup()
  onTestFinished(async () => {
    await app.close()
  })
  const course = await app
    .inject({ method: 'POST', url: '/api/courses', payload: { id: 'c1', title: 'Linear Algebra' } })
    .then((r) => r.json())
  expect(course.title).toBe('Linear Algebra')
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/courses',
        payload: { id: 'c1', title: 'Other' },
      })
    ).statusCode,
  ).toBe(409)
  const text = await upload(
    'c1',
    'notes.txt',
    Buffer.from('Diagonalization intro\fEigenvectors and eigenvalues\fDeterminants'),
  )
  expect(text).toMatchObject({ status: 'ready', kind: 'text', pageCount: 3 })
  const dup = await upload(
    'c1',
    'notes-copy.txt',
    Buffer.from('Diagonalization intro\fEigenvectors and eigenvalues\fDeterminants'),
  )
  expect(dup).toMatchObject({ id: text.id, duplicate: true })
  const sameName = await upload('c1', 'notes.txt', Buffer.from('Completely different content'))
  expect(sameName.id).not.toBe(text.id)
  const pdf = await upload('c1', 'slides.pdf', makePdf('Hello diagonalization world'))
  expect(pdf).toMatchObject({ kind: 'pdf', status: 'ready', pageCount: 1 })
  const page = await app.inject({ url: `/api/files/${pdf.id}/pages/1` }).then((r) => r.json())
  expect(page.text).toContain('diagonalization')
  const corrupt = await upload('c1', 'broken.pdf', Buffer.from('%PDF-1.4 garbage'))
  expect(corrupt.status).toBe('failed')
  const retried = await app
    .inject({ method: 'POST', url: `/api/files/${corrupt.id}/retry`, payload: {} })
    .then((r) => r.json())
  expect(retried.status).toBe('failed')
  const solutions = await upload(
    'c1',
    'solutions.txt',
    Buffer.from('diagonalization worked solutions'),
    'solutions',
  )
  const hits = lib.searchFiles({ query: 'diagonalization' }).hits
  expect(hits.some((h) => h.fileId === text.id)).toBe(true)
  expect(hits.some((h) => h.fileId === solutions.id)).toBe(false)
  expect(lib.readPages({ fileId: solutions.id, from: 1, to: 1 }).error).toBe(
    'solutions-not-available',
  )
  expect(lib.readPages({ fileId: 'missing', from: 1, to: 1 }).error).toBe('unknown-file')
  expect(lib.searchFiles({ courseId: 'missing', query: 'x' }).error).toBe('unknown-course')
  const clamped = lib.readPages({ fileId: text.id, from: 2, to: 99 })
  expect(clamped.excerpts.map((e) => e.page)).toEqual([2, 3])
  expect((await app.inject({ method: 'DELETE', url: `/api/files/${text.id}` })).statusCode).toBe(
    200,
  )
  expect((await app.inject({ url: `/api/files/${text.id}` })).statusCode).toBe(404)
  expect(lib.searchFiles({ query: 'diagonalization' }).hits.some((h) => h.fileId === text.id)).toBe(
    false,
  )
})

test('export/import restores courses, files and search into a fresh install', async ({
  onTestFinished,
}) => {
  const a = setup()
  const b = setup()
  onTestFinished(async () => {
    await a.app.close()
    await b.app.close()
    rmSync(a.dir, { recursive: true })
    rmSync(b.dir, { recursive: true })
  })
  await a.app.inject({
    method: 'POST',
    url: '/api/courses',
    payload: { id: 'c1', title: 'Algebra' },
  })
  const pdf = await a.upload('c1', 'slides.pdf', makePdf('Restore this diagonalization page'))
  const exported = await a.app.inject({ url: '/api/export' }).then((r) => r.json())
  expect(exported.files).toHaveLength(1)
  expect(exported.files[0].dataBase64.length).toBeGreaterThan(0)
  const imported = await b.app
    .inject({ method: 'POST', url: '/api/import', payload: exported })
    .then((r) => r.json())
  expect(imported.counts).toMatchObject({ courses: 1, files: 1 })
  const restored = await b.app.inject({ url: `/api/files/${pdf.id}` }).then((r) => r.json())
  expect(restored.pageNumbers).toEqual([1])
  expect(b.lib.searchFiles({ query: 'diagonalization' }).hits).toHaveLength(1)
  const again = await b.app
    .inject({ method: 'POST', url: '/api/import', payload: exported })
    .then((r) => r.json())
  expect(again.counts.files).toBe(0)
})

test('cross-page prevTail skips failed pages and preserves manual edits', async ({
  onTestFinished,
}) => {
  const seen: { page: number; prevTail?: string }[] = []
  const convert: Convert = async (_bytes, _kind, page, _signal, _model, _doc, prevTail) => {
    seen.push({ page, prevTail })
    if (page === 1) return 'Start '.repeat(120) + 'END_OF_PAGE_1'
    if (page === 2) return '$x^{broken$'
    if (page === 3) return 'Proof continues with eigenvalue lemma $Ax=\\lambda x$.'
    return 'Page 4 conclusion.'
  }
  const a = setup(undefined, convert)
  onTestFinished(async () => {
    await a.app.close()
    rmSync(a.dir, { recursive: true, force: true })
  })
  const post = (url: string, payload: object) =>
    a.app.inject({ method: 'POST', url: '/api/' + url, payload })
  await post('courses', { id: 'math', title: 'Math' })
  const pdf = await a.upload('math', 'proofs.pdf', makePdf('raw', 4), 'textbook')
  const path = `files/${pdf.id}/source`
  const q1 = (await post(path, { action: 'estimate' })).json()
  expect((await post(path, { action: 'convert', token: q1.token })).statusCode).toBe(200)
  await vi.waitFor(
    async () => expect((await a.app.inject('/api/' + path)).json().running).toBe(false),
    { timeout: 5000 },
  )
  expect(seen).toHaveLength(4)
  expect(seen[0]).toMatchObject({ page: 1, prevTail: undefined })
  expect(seen[1].page).toBe(2)
  expect(seen[1].prevTail?.length).toBeLessThanOrEqual(500)
  expect(seen[1].prevTail?.endsWith('END_OF_PAGE_1')).toBe(true)
  expect(seen[2]).toMatchObject({ page: 3, prevTail: undefined })
  expect(seen[3].page).toBe(4)
  expect(seen[3].prevTail).toContain('eigenvalue lemma')

  expect(
    (await post(path, { action: 'correct', number: 2, markdown: 'Manual fix for page 2' }))
      .statusCode,
  ).toBe(200)
  const q2 = await post(path, { action: 'estimate', pages: [2, 3] })
  expect(q2.statusCode).toBe(409)

  // Clear page 3 transcript via DB to verify [2, 3] quotes only page 3 and skips manual page 2
  a.store.db.prepare('DELETE FROM transcripts WHERE fileId=? AND number=3').run(pdf.id)
  const q3 = (await post(path, { action: 'estimate', pages: [2, 3] })).json()
  expect(q3).toMatchObject({ pages: 1, skipped: 1 })
  expect((await post(path, { action: 'convert', token: q3.token })).statusCode).toBe(200)
  await vi.waitFor(
    async () => expect((await a.app.inject('/api/' + path)).json().running).toBe(false),
    { timeout: 5000 },
  )
  const p2 = (await a.app.inject(`/api/files/${pdf.id}/pages/2`)).json()
  expect(p2.transcript.status).toBe('manual')
  expect(p2.transcript.markdown).toBe('Manual fix for page 2')
})

test('outline reuses transcribed pages without calling vision again', async () => {
  let calls = 0
  let vision = 0
  const convert: Convert = async (_, __, n) => {
    vision++
    return n === 1 ? 'Chapter 1 Spaces' : `Transcribed page ${n}`
  }
  const { app, dir, upload } = setup(undefined, convert, async () => {
    calls++
    return '{"topics":[]}'
  })
  try {
    const post = (url: string, payload: object) =>
      app.inject({ method: 'POST', url: '/api/' + url, payload })
    await post('courses', { id: 'scan', title: 'Scanned' })
    const pdf = await upload('scan', 'book.pdf', makePdf('scanned page', 4), 'textbook')
    expect(typeof pdf.id).toBe('string')
    const source = `files/${pdf.id}/source`
    const quote = (await post(source, { action: 'estimate', pages: [1, 2, 3, 4] })).json()
    expect(quote).toMatchObject({ pages: 4, mode: 'pages' })
    expect((await post(source, { action: 'convert', token: quote.token })).statusCode).toBe(200)
    await vi.waitFor(
      async () => expect((await app.inject('/api/' + source)).json().running).toBe(false),
      { timeout: 5000 },
    )
    expect(vision).toBe(4)
    const path = '/api/courses/scan/curriculum'
    const view = (await app.inject(path)).json()
    expect(view.files[0].read).toMatchObject({ total: 4, transcribed: 4, text: 'vision' })
    const accepted = await post('courses/scan/curriculum/analyze', {
      key: 'scan-build',
      revision: view.revision,
      primary: pdf.id,
      notes: '',
      provider: 'openrouter',
      model: 'mock',
      local: false,
    })
    expect(accepted.statusCode, accepted.body).toBe(202)
    await expect
      .poll(async () => (await app.inject(path)).json().proposal, { timeout: 5000 })
      .toBeTruthy()
    expect(vision).toBe(4)
    expect(calls).toBe(1)
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('outline reuses a detected table of contents without calling a model', async () => {
  let calls = 0
  const convert: Convert = async () => 'unused'
  convert.probeToc = async () => ({
    tocPages: [2],
    entries: [
      { title: 'Ch 1', chapter: '', printedPage: 1 },
      { title: 'Ch 2', chapter: '', printedPage: 15 },
    ],
    firstBodyPdfPage: 6,
  })
  const { app, dir, upload } = setup(undefined, convert, async () => {
    calls++
    return '{"topics":[]}'
  })
  try {
    const post = (url: string, payload: object) =>
      app.inject({ method: 'POST', url: '/api/' + url, payload })
    await post('courses', { id: 'outline', title: 'Linear Algebra' })
    const pdf = await upload('outline', 'book.pdf', makePdf('', 30), 'textbook')
    const source = `files/${pdf.id}/source`
    const quote = (await post(source, { action: 'estimate', mode: 'toc-probe' })).json()
    expect((await post(source, { action: 'convert', token: quote.token })).statusCode).toBe(200)
    await vi.waitFor(
      async () => expect((await app.inject('/api/' + source)).json().running).toBe(false),
      { timeout: 5000 },
    )
    const path = '/api/courses/outline/curriculum'
    const view = (await app.inject(path)).json()
    expect(view.files[0].read).toMatchObject({ toc: 3, outline: 'toc_vision', transcribed: 0 })
    const accepted = await post('courses/outline/curriculum/analyze', {
      key: 'toc-build',
      revision: view.revision,
      primary: pdf.id,
      notes: '',
      provider: 'openrouter',
      model: 'mock',
    })
    expect(accepted.statusCode, accepted.body).toBe(202)
    await expect.poll(async () => (await app.inject(path)).json().proposal).toBeTruthy()
    const proposal = (await app.inject(path)).json().proposal
    expect(calls).toBe(0)
    expect(proposal.topics.map((t: any) => t.title)).toEqual(['Front matter', 'Ch 1', 'Ch 2'])
    expect(proposal.dispatches).toBe(0)
    expect(proposal.topics[2]).toMatchObject({ source: { from: 20, to: 30 }, scope: 'uncertain' })
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('toc-probe, manual calibration, archive round-trip, and solutions gate', async ({
  onTestFinished,
}) => {
  const convert: Convert = async () => 'unused'
  convert.probeToc = async () => ({
    tocPages: [2, 3],
    entries: [
      { title: 'Ch 1', chapter: '', printedPage: 1 },
      { title: 'Ch 2', chapter: '', printedPage: 15 },
    ],
    firstBodyPdfPage: null,
  })
  const a = setup(undefined, convert)
  const b = setup(undefined, convert)
  onTestFinished(async () => {
    await a.app.close()
    await b.app.close()
    rmSync(a.dir, { recursive: true, force: true })
    rmSync(b.dir, { recursive: true, force: true })
  })
  const post = (url: string, payload: object) =>
    a.app.inject({ method: 'POST', url: '/api/' + url, payload })
  await post('courses', { id: 'scan', title: 'Scanned Book' })
  const pdf = await a.upload('scan', 'scanned.pdf', makePdf('', 30), 'textbook')
  const path = `files/${pdf.id}/source`

  const before = (await a.app.inject('/api/' + path)).json()
  expect(before.hasTextLayer).toBe(false)

  const quote = (await post(path, { action: 'estimate', mode: 'toc-probe' })).json()
  expect(quote).toMatchObject({ mode: 'toc-probe', pages: 16 })
  expect((await post(path, { action: 'convert', token: quote.token })).statusCode).toBe(200)
  await vi.waitFor(
    async () => expect((await a.app.inject('/api/' + path)).json().running).toBe(false),
    { timeout: 5000 },
  )

  const probed = (await a.app.inject('/api/' + path)).json()
  expect(probed.tocCandidates).toHaveLength(2)
  expect(probed.pageOffset).toBeNull()

  const cal = await post(path, { action: 'calibrate-toc', printedPage: 1, pdfPage: 6 })
  expect(cal.statusCode, cal.body).toBe(200)
  const calibrated = (await a.app.inject('/api/' + path)).json()
  expect(calibrated.outlineSource).toBe('toc_vision')
  expect(calibrated.pageOffset).toBe(5)
  expect(calibrated.outline).toEqual([
    { title: 'Front matter', chapter: '', from: 1, to: 5 },
    { title: 'Ch 1', chapter: '', from: 6, to: 19 },
    { title: 'Ch 2', chapter: '', from: 20, to: 30 },
  ])

  const exported = (await a.app.inject('/api/export')).json()
  expect(
    (await b.app.inject({ method: 'POST', url: '/api/import', payload: exported })).statusCode,
  ).toBe(200)
  const restored = (await b.app.inject('/api/' + path)).json()
  expect(restored.outlineSource).toBe('toc_vision')
  expect(restored.outline).toEqual(calibrated.outline)

  await post(path, { action: 'classify', role: 'solutions', professor: 'unknown' })
  const hidden = (await a.app.inject('/api/' + path)).json()
  expect(hidden.outline).toEqual([])
  expect(hidden.tocCandidates).toEqual([])
  expect(
    (await post(path, { action: 'calibrate-toc', printedPage: 1, pdfPage: 6 })).statusCode,
  ).toBe(400)
})

test('search and read report text provenance for raw, vision, and manual pages', async ({
  onTestFinished,
}) => {
  const convert: Convert = async () => 'Vision text uniquevisionword'
  const a = setup(undefined, convert)
  onTestFinished(async () => {
    await a.app.close()
    rmSync(a.dir, { recursive: true, force: true })
  })
  const post = (url: string, payload: object) =>
    a.app.inject({ method: 'POST', url: '/api/' + url, payload })
  await post('courses', { id: 'prov', title: 'Provenance' })
  const pdf = await a.upload('prov', 'sheet.pdf', makePdf('Raw extract uniquerawword'), 'material')
  expect(a.lib.searchFiles({ query: 'uniquerawword' }).hits[0]).toMatchObject({
    page: 1,
    textSource: 'raw',
  })
  expect(a.lib.readPages({ fileId: pdf.id, from: 1, to: 1 }).excerpts[0]).toMatchObject({
    page: 1,
    textSource: 'raw',
  })
  const path = `files/${pdf.id}/source`
  const q = (await post(path, { action: 'estimate', pages: [1] })).json()
  expect((await post(path, { action: 'convert', token: q.token })).statusCode).toBe(200)
  await vi.waitFor(
    () =>
      expect(a.lib.searchFiles({ query: 'uniquevisionword' }).hits[0]?.textSource).toBe('vision'),
    { timeout: 5000 },
  )
  expect(a.lib.readPages({ fileId: pdf.id, from: 1, to: 1 }).excerpts[0]).toMatchObject({
    textSource: 'vision',
  })
  expect(
    (
      await post(path, {
        action: 'correct',
        number: 1,
        markdown: 'Manual text uniquemanualword',
      })
    ).statusCode,
  ).toBe(200)
  expect(a.lib.searchFiles({ query: 'uniquemanualword' }).hits[0]).toMatchObject({
    textSource: 'manual',
  })
  expect(a.lib.searchFiles({ query: 'uniquevisionword' }).hits).toEqual([])
  expect(a.lib.readPages({ fileId: pdf.id, from: 1, to: 1 }).excerpts[0]).toMatchObject({
    textSource: 'manual',
  })
})

test('per-page FTS5 indexing preserves hits from other pages', async ({ onTestFinished }) => {
  const convert: Convert = async (_bytes, _kind, page) => {
    if (page === 1) return 'UniqueTermAlpha on page one'
    if (page === 2) return 'UniqueTermBeta on page two'
    return 'UniqueTermGamma on page three'
  }
  const a = setup(undefined, convert)
  onTestFinished(async () => {
    await a.app.close()
    rmSync(a.dir, { recursive: true, force: true })
  })
  const post = (url: string, payload: object) =>
    a.app.inject({ method: 'POST', url: '/api/' + url, payload })
  await post('courses', { id: 'fts', title: 'FTS' })
  const pdf = await a.upload('fts', 'book.pdf', makePdf('raw', 3), 'textbook')
  const path = `files/${pdf.id}/source`
  const q12 = (await post(path, { action: 'estimate', pages: [1, 2] })).json()
  await post(path, { action: 'convert', token: q12.token })
  await vi.waitFor(
    async () => expect((await a.app.inject('/api/' + path)).json().running).toBe(false),
    { timeout: 5000 },
  )
  const q3 = (await post(path, { action: 'estimate', pages: [3] })).json()
  await post(path, { action: 'convert', token: q3.token })
  await vi.waitFor(
    async () => expect((await a.app.inject('/api/' + path)).json().running).toBe(false),
    { timeout: 5000 },
  )
  expect(a.lib.searchFiles({ query: 'UniqueTermAlpha' }).hits.map((h) => h.page)).toEqual([1])
  expect(a.lib.searchFiles({ query: 'UniqueTermBeta' }).hits.map((h) => h.page)).toEqual([2])
  expect(a.lib.searchFiles({ query: 'UniqueTermGamma' }).hits.map((h) => h.page)).toEqual([3])
})
