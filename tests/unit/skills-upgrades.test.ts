// Regression & behavior tests for skill-generation reliability, context windowing,
// soft normalization, fuzzy duplicate suggestions, and intra-batch prerequisites.
import Fastify from 'fastify'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { test, expect, type TestContext } from 'vitest'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerLibrary } from '../../src/server/library.ts'
import type { Convert } from '../../src/server/transcribe.ts'

async function setup(t: TestContext, convert?: Convert) {
  const dir = mkdtempSync(join(tmpdir(), 'manta-skill-upg-'))
  const app = Fastify()
  const store = registerStudy(app, dir)
  t.onTestFinished(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  let responder: (body: any, index: number) => string = () =>
    JSON.stringify({ skills: [], complete: true })
  const prompts: any[] = []
  let serial = 0

  registerLibrary(app, dir, store, convert, async (_, prompt, signal, beforeSend) => {
    signal?.throwIfAborted()
    beforeSend?.()
    const body = JSON.parse(prompt.split('\n').at(-1)!)
    prompts.push(body)
    return responder(body, prompts.length - 1)
  })

  const path = 'courses/la/curriculum'
  const post = async (url: string, payload: any) => {
    const r = await app.inject({ method: 'POST', url: '/api/' + url, payload })
    expect(r.statusCode, r.body).toBeLessThan(300)
    return r.json()
  }
  const get = async (url: string) => (await app.inject('/api/' + url)).json()
  const read = () => get(path)

  await post('courses', { id: 'la', title: 'Linear Algebra' })
  const upload = async (name: string, pages: string[]) => {
    const r = await app.inject({
      method: 'POST',
      url: `/api/courses/la/files?name=${name}.txt&role=textbook`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from(pages.join('\f')),
    })
    expect(r.statusCode, r.body).toBe(200)
    return r.json()
  }

  const change = async (...changes: any[]) =>
    post(path, { key: `k${serial++}`, revision: (await read()).revision, changes })

  const scan = async (section: string, fn: (body: any, index: number) => string, revisit = false) => {
    responder = fn
    await post(path + '/analyze', {
      provider: 'openrouter',
      model: 'fixture',
      notes: '',
      section,
      key: `k${serial++}`,
      revision: (await read()).revision,
      revisit,
      local: false,
    })
    await expect.poll(async () => (await read()).running).toBe(false)
    return await read()
  }

  const accept = (p: any) => post(path + '/accept', p)

  const setResponder = (fn: (body: any, index: number) => string) => {
    responder = fn
  }
  return { app, store, path, post, get, read, upload, change, scan, accept, prompts, setResponder }
}

test('resilient JSON parsing + soft normalization + notes do not block mapped coverage', async (t) => {
  const a = await setup(t)
  await a.upload('book', [
    'Chapter 1 Subspaces. Definition of a subspace.',
    'Exercises: E1 Verify closure under addition and scalar multiplication.',
  ])
  const f = (await a.read()).files[0]
  const sectionId = (
    await a.change({
      op: 'add',
      title: '1.1 Subspaces',
      source: { file: f.id, stamp: f.stamp, from: 1, to: 2 },
    })
  ).topics[0].id

  const longCriterion =
    'Independently verify that the zero vector is in the subset, closure under vector addition holds, and closure under scalar multiplication holds for all scalars without being told which axiom fails.'

  const res = await a.scan(sectionId, () => {
    // Wrapped in prose preamble/postamble + string page + capitalized level + invalid prereq + >160 char countsWhen + informational notes
    return (
      'Here is the extracted JSON:\n' +
      JSON.stringify({
        skills: [
          {
            title: 'Verify a subspace',
            action: 'Determine whether a given subset of a vector space is a subspace',
            countsWhen: longCriterion,
            kind: 'problem_family',
            page: '2',
            level: 'Standard',
            prerequisite: 'nonexistent-prereq-id',
            evidence: 'Exercise E1 on p. 2',
          },
        ],
        complete: true,
        gaps: [],
        notes: ['Exercise E1 refers to standard R^n notation.'],
      }) +
      '\nHope this helps!'
    )
  })

  expect(res.proposal.skills).toHaveLength(1)
  expect(res.proposal.skills[0].page).toBe(2)
  expect(res.proposal.skills[0].level).toBe('standard')
  expect(res.proposal.skills[0].prerequisite).toBeUndefined()
  expect(res.proposal.notes).toEqual(['Exercise E1 refers to standard R^n notation.'])

  const accepted = await a.accept(res.proposal)
  expect(accepted.topics[0].detail).toBe('mapped')
  expect(accepted.skills).toHaveLength(1)
})

test('multi-chunk extraction passes full earlierSkills, 1-page contextOverlap, and resolves intra-section prerequisites', async (t) => {
  const a = await setup(t)
  // 8 pages forces 2 chunks (ANALYSIS_GROUP_PAGES = 6)
  const pages = Array.from({ length: 8 }, (_, i) => `Page ${i + 1}: Linear algebra content for page ${i + 1}.`)
  await a.upload('book', pages)
  const f = (await a.read()).files[0]
  const sectionId = (
    await a.change({
      op: 'add',
      title: '1.2 Span and Independence',
      source: { file: f.id, stamp: f.stamp, from: 1, to: 8 },
    })
  ).topics[0].id

  const res = await a.scan(sectionId, (body, idx) => {
    if (idx === 0) {
      return JSON.stringify({
        skills: [
          {
            title: 'State the definition of linear independence',
            action: 'Write the formal definition of linear independence for a finite list of vectors',
            countsWhen: 'Give the exact implication with quantifiers from memory',
            kind: 'definition',
            page: 1,
            level: 'foundational',
          },
        ],
        complete: true,
        gaps: [],
      })
    }
    // Chunk 2 should receive full earlierSkills object and contextOverlap from page 6
    const firstSkillId = body.earlierSkills?.[0]?.id
    return JSON.stringify({
      skills: [
        {
          title: 'Test a list of polynomials for linear independence',
          action: 'Determine whether a given list of polynomials is linearly independent',
          countsWhen: 'Set up the dependence equation and solve or exhibit a nontrivial relation',
          kind: 'problem_family',
          page: 7,
          level: 'standard',
          prerequisite: firstSkillId,
        },
      ],
      complete: true,
      gaps: [],
    })
  })

  expect(a.prompts).toHaveLength(2)
  expect(a.prompts[1].earlierSkills[0]).toMatchObject({
    title: 'State the definition of linear independence',
    kind: 'definition',
    page: 1,
  })
  expect(a.prompts[1].contextOverlap).toMatchObject({ page: 6 })
  expect(res.proposal.skills).toHaveLength(2)
  expect(res.proposal.skills[1].prerequisite).toBe(res.proposal.skills[0].id)

  const accepted = await a.accept(res.proposal)
  expect(accepted.skills).toHaveLength(2)
  const linkRow = a.store.db
    .prepare("SELECT fromId, toId FROM target_links WHERE relation='prerequisite'")
    .get()
  expect(linkRow).toBeTruthy()
})

test('fuzzy duplicate detection attaches suggestedLink without dropping distinct proposals', async (t) => {
  const a = await setup(t)
  await a.upload('book', ['Subspace verification exercises on page 1.'])
  const f = (await a.read()).files[0]
  const sectionId = (
    await a.change({
      op: 'add',
      title: '1.1 Subspaces',
      source: { file: f.id, stamp: f.stamp, from: 1, to: 1 },
    })
  ).topics[0].id

  const first = await a.scan(sectionId, () =>
    JSON.stringify({
      skills: [
        {
          title: 'Verify whether a subset is a subspace',
          action: 'Check closure under addition, scalar multiplication, and zero vector for a subset',
          countsWhen: 'Prove all three subspace axioms or provide a valid counterexample',
          kind: 'problem_family',
          page: 1,
          level: 'standard',
        },
      ],
      complete: true,
      gaps: [],
    }),
  )
  const accepted = await a.accept(first.proposal)
  const existingId = accepted.skills[0].id

  // Revisit with a paraphrased duplicate
  const second = await a.scan(
    sectionId,
    () =>
      JSON.stringify({
        skills: [
          {
            title: 'Determine whether a subset is a subspace',
            action: 'Check closure under addition, scalar multiplication, and zero vector for a subset',
            countsWhen: 'Prove all three subspace axioms or provide a counterexample',
            kind: 'problem_family',
            page: 1,
            level: 'standard',
          },
        ],
        complete: true,
        gaps: [],
      }),
    true,
  )

  expect(second.proposal.skills).toHaveLength(1)
  expect(second.proposal.skills[0].suggestedLink).toBe(existingId)
  expect(second.proposal.skills[0].suggestedLinkScore).toBeGreaterThanOrEqual(62)
})

test('accept resolves a forward prerequisite within one section', async (t) => {
  const a = await setup(t)
  await a.upload('book', ['Section content.'])
  const f = (await a.read()).files[0]
  const section = (
    await a.change({
      op: 'add',
      title: 'First',
      source: { file: f.id, stamp: f.stamp, from: 1, to: 1 },
    })
  ).topics[0]
  const result = await a.scan(section.id, () =>
    JSON.stringify({
      skills: [
        {
          title: 'Use the second idea',
          action: 'Apply the second idea',
          countsWhen: 'Correctly apply it independently',
          kind: 'procedure',
          page: 1,
          level: 'standard',
        },
        {
          title: 'Know the second idea',
          action: 'State the second idea',
          countsWhen: 'State it exactly',
          kind: 'definition',
          page: 1,
          level: 'foundational',
        },
      ],
      complete: true,
      gaps: [],
    }),
  )
  const [dependent, prerequisite] = result.proposal.skills
  await a.accept({
    ...result.proposal,
    skills: [{ ...dependent, prerequisite: prerequisite.id }, prerequisite],
  })
  expect(
    a.store.db
      .prepare(
        "SELECT t.title fromTitle, p.title toTitle FROM target_links l JOIN targets t ON t.id=l.fromId JOIN targets p ON p.id=l.toId WHERE l.relation='prerequisite'",
      )
      .get(),
  ).toEqual({ fromTitle: 'Know the second idea', toTitle: 'Use the second idea' })
})

test('prepared batch continues after a failed section and resolves cross-section prerequisites', async (t) => {
  const a = await setup(t)
  await a.post('courses', { id: 'batch', title: 'Batch' })
  const uploaded = await a.app.inject({
    method: 'POST',
    url: '/api/courses/batch/files?name=book.txt&role=textbook',
    headers: { 'content-type': 'application/octet-stream' },
    payload: Buffer.from('Alpha page\fBeta page\fGamma page'),
  })
  expect(uploaded.statusCode, uploaded.body).toBe(200)
  const path = '/api/courses/batch/curriculum'
  const before = await a.get('courses/batch/curriculum')
  const file = before.files[0]
  const added = (
    await a.app.inject({
      method: 'POST',
      url: path,
      payload: {
        key: 'add',
        revision: before.revision,
        changes: [
          { op: 'add', title: 'Alpha', source: { file: file.id, stamp: file.stamp, from: 1, to: 1 } },
          { op: 'add', title: 'Beta', source: { file: file.id, stamp: file.stamp, from: 2, to: 2 } },
          { op: 'add', title: 'Gamma', source: { file: file.id, stamp: file.stamp, from: 3, to: 3 } },
        ],
      },
    })
  ).json()
  const [alpha, beta, gamma] = added.topics
  a.setResponder((body) => {
    if (body.section === 'Beta') throw Error('Model request timed out')
    const isAlpha = body.section === 'Alpha'
    const title = isAlpha ? 'Use the gamma idea' : 'Know the gamma idea'
    return JSON.stringify({
      skills: [
        {
          title,
          action: title,
          countsWhen: `Independently ${title.toLowerCase()}`,
          kind: isAlpha ? 'procedure' : 'definition',
          page: body.excerpts[0].page,
          level: 'standard',
        },
      ],
      complete: true,
      gaps: [],
    })
  })
  const quote = await a.post('courses/batch/curriculum/prepare/estimate', {
    provider: 'openrouter',
    model: 'fixture',
    effort: 'high',
    revision: added.revision,
    sections: [alpha.id, beta.id, gamma.id],
  })
  await a.post('courses/batch/curriculum/prepare/start', { key: quote.key })
  await expect
    .poll(async () => (await a.get('courses/batch/curriculum')).proposal?.batch?.length, {
      timeout: 5000,
    })
    .toBe(3)
  const proposal = (await a.get('courses/batch/curriculum')).proposal
  const failed = proposal.batch.find((x: { section: string }) => x.section === beta.id)
  expect(failed.skills).toHaveLength(0)
  expect(failed.gaps.join()).toContain('Extraction failed')
  const alphaSkill = proposal.batch.find((x: { section: string }) => x.section === alpha.id).skills[0]
  const gammaSkill = proposal.batch.find((x: { section: string }) => x.section === gamma.id).skills[0]
  expect(gammaSkill.title).toBe('Know the gamma idea')
  const accepted = await a.app.inject({
    method: 'POST',
    url: '/api/courses/batch/curriculum/prepare/accept',
    payload: {
      key: proposal.key,
      sections: [
        { id: alpha.id, skills: [{ ...alphaSkill, prerequisite: gammaSkill.id }] },
        { id: gamma.id, skills: [gammaSkill] },
      ],
    },
  })
  expect(accepted.statusCode, accepted.body).toBe(200)
  expect(
    a.store.db
      .prepare(
        "SELECT t.title fromTitle, p.title toTitle FROM target_links l JOIN targets t ON t.id=l.fromId JOIN targets p ON p.id=l.toId WHERE l.relation='prerequisite'",
      )
      .get(),
  ).toEqual({ fromTitle: 'Know the gamma idea', toTitle: 'Use the gamma idea' })
  const topics = accepted.json().topics
  expect(topics.find((x: { id: string }) => x.id === alpha.id).detail).toBe('mapped')
  expect(topics.find((x: { id: string }) => x.id === gamma.id).detail).toBe('mapped')
})

function makePdf(text: string, count: number) {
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

test('preparation transcribes missing vision pages with bounded concurrency and consistent revisions', async (t) => {
  let active = 0,
    maxActive = 0,
    finished = 0
  const convert: Convert = async (_bytes, _kind, page, signal) => {
    active++
    maxActive = Math.max(maxActive, active)
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 40)
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            reject(signal.reason)
          },
          { once: true },
        )
      })
      finished++
      return `Page ${page} transcribed`
    } finally {
      active--
    }
  }
  const a = await setup(t, convert)
  const uploaded = await a.app.inject({
    method: 'POST',
    url: '/api/courses/la/files?name=book.pdf&role=textbook',
    headers: { 'content-type': 'application/octet-stream' },
    payload: makePdf('Page text for vision', 3),
  })
  expect(uploaded.statusCode, uploaded.body).toBe(200)
  const doc = await a.read()
  const file = doc.files.find((f: { name: string }) => f.name === 'book.pdf')
  const added = await a.change({
    op: 'add',
    title: 'Scanned chapter',
    source: { file: file.id, stamp: file.stamp, from: 1, to: 3 },
  })
  const section = added.topics[0].id
  const quote = await a.post('courses/la/curriculum/prepare/estimate', {
    provider: 'openrouter',
    model: 'fixture',
    effort: 'high',
    revision: added.revision,
    sections: [section],
  })
  await a.post('courses/la/curriculum/prepare/start', { key: quote.key })
  await expect
    .poll(async () => (await a.read()).proposal?.batch?.length, { timeout: 5000 })
    .toBe(1)
  expect(maxActive).toBe(3)
  expect(finished).toBe(3)
  const proposal = (await a.read()).proposal
  const accepted = await a.post('courses/la/curriculum/prepare/accept', {
    key: proposal.key,
    sections: [{ id: section, skills: [] }],
  })
  expect(accepted.topics[0].detail).toBe('mapped')
  expect(accepted.revision).toBeTruthy()
})
