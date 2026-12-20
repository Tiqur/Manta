// SK1–6 regressions. See docs/milestones/review-sk1-6.md.
import Fastify from 'fastify'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { test, expect, type TestContext } from 'vitest'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerLibrary } from '../../src/server/library.ts'
import { courseChat } from '../../src/server/course-chat.ts'
import { registerChat } from '../../src/server/chat.ts'
import { planGuard } from '../../src/server/semester.ts'
const verify = {
  kind: 'problem_family',
  page: 7,
  title: 'Subspaces',
  action: 'Verify a supplied subset is a subspace',
  countsWhen: 'Prove closure or give a counterexample',
  level: 'standard',
}
const construct = {
  ...verify,
  action: 'Construct a plane with a prescribed intersection',
  countsWhen: 'Construct the plane and justify the intersection',
}
const proof = {
  ...verify,
  kind: 'proof',
  title: 'Prove closure under intersection',
  action: 'Prove the intersection is a subspace',
  countsWhen: 'Derive closure from both hypotheses',
}
async function fixture(t: TestContext, auth?: () => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'sk-review-')),
    app = Fastify(),
    store = registerStudy(app, dir)
  t.onTestFinished(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  let stub: unknown = {},
    serial = 0
  const assessments: string[] = []
  const prompts: any[] = []
  const lib = registerLibrary(app, dir, store, undefined, async (_, prompt, signal, beforeSend) => {
    await auth?.()
    signal?.throwIfAborted()
    beforeSend?.()
    const body = JSON.parse(prompt.split('\n').at(-1)!)
    prompts.push(body)
    const pages = new Set((body.excerpts ?? []).map((x: { page: number }) => x.page))
    if (stub && Array.isArray((stub as { skills?: unknown[] }).skills))
      return JSON.stringify({
        ...(stub as object),
        skills: ((stub as { skills: { page?: number }[] }).skills).filter(
          (skill) => skill.page === undefined || pages.has(skill.page),
        ),
      })
    return JSON.stringify(stub)
  })
  registerChat(
    app,
    store,
    { getModel: () => true, checkAuth: async () => true } as any,
    async (_, chat, signal, emit, _s, _v, kit) => {
      if (kit?.assessment) {
        assessments.push(kit.assessment.description)
        const targetId = JSON.parse(
          String(store.db.prepare("SELECT intended FROM attempts WHERE id='cold'").get()?.intended),
        )[0]
        await kit.assessment.execute('test', {
          observations: [
            {
              targetId,
              sourceRef: 'turn:cold',
              outcome: 'correct',
              help: 'independent',
              reason: 'Correct work according to scripted grader',
            },
          ],
        })
      }
      emit('Done')
    },
    lib,
  )
  const path = 'courses/la/curriculum'
  const post = async (url: string, payload: any) => {
    const r = await app.inject({ method: 'POST', url: '/api/' + url, payload })
    expect(r.statusCode, r.body).toBeLessThan(300)
    return r.json()
  }
  const get = async (url: string) => (await app.inject('/api/' + url)).json()
  const read = () => get(path)
  await post('courses', { id: 'la', title: 'Linear Algebra' })
  const upload = async (name: string, text: string) => {
    const r = await app.inject({
      method: 'POST',
      url: `/api/courses/la/files?name=${name}.txt&role=textbook`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from(text),
    })
    expect(r.statusCode, r.body).toBe(200)
    return r.json()
  }
  await upload(
    'book',
    [
      'Chapter 1 Spaces',
      '1.1 Subspaces',
      'A subspace contains zero and is closed under addition and scalar multiplication.',
      'Proof of test',
      'Examples',
      'Problems',
      'E1–3 Verify these subsets. E4 Construct a plane in R³ meeting the xy-plane in the x-axis. E5 Prove closure under intersection.',
    ].join('\f'),
  )
  const f = (await read()).files[0],
    source = { file: f.id, stamp: f.stamp, from: 1, to: 7 }
  const change = async (...changes: any[]) =>
    post(path, { key: `k${serial++}`, revision: (await read()).revision, changes })
  const init = async () => (await change({ op: 'add', title: 'Subspaces', source })).topics[0].id
  const scan = async (section: string | undefined, skills: any[], revisit = false) => {
    stub = { skills, complete: true }
    await post(path + '/analyze', {
      provider: 'openrouter',
      model: 'fixture',
      notes: '',
      section,
      key: `k${serial++}`,
      revision: (await read()).revision,
      revisit,
      local: !section,
    })
    await expect.poll(async () => (await read()).running).toBe(false)
    return await read()
  }
  const accept = (p: any) => post(path + '/accept', p)
  const practice = async (target: string, problem: string, text: string) => {
    await post('blocks', {
      id: 'b',
      title: 'Practice',
      mode: 'practice',
      cardKind: 'problem',
      problem,
      parent: null,
      parentRevision: null,
      targetIds: [target],
      courseId: 'la',
      draft: text,
    })
    const result = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        provider: 'openrouter',
        model: 'fixture',
        effort: 'low',
        turnId: 'cold',
        blockId: 'b',
        intent: 'message',
        text,
        revision: 0,
      },
    })
    expect(result.statusCode, result.body).toBe(200)
    return (await get(`targets/${target}/schedule`)).schedule
  }
  return {
    app,
    store,
    path,
    get,
    post,
    read,
    init,
    change,
    scan,
    accept,
    source,
    prompts,
    upload,
    practice,
    assessments,
  }
}
test('distinct actions shared title', async (t) => {
  const a = await fixture(t),
    id = await a.init(),
    p = (await a.scan(id, [verify, construct, proof])).proposal
  expect(
    a.prompts.flatMap((p: any) => p.excerpts ?? []).find((p: any) => p.page === 7)?.text,
  ).toContain('E4')
  expect(p.skills.map((s: any) => s.action)).toContain(construct.action)
  const accepted = await a.accept(p)
  expect(new Set(accepted.skills.map((s:any)=>s.id)).size).toBe(3)
  expect(accepted.skills.find((s:any)=>s.action===construct.action).countsWhen).toBe(construct.countsWhen)
  const audit = await a.scan(id,[construct,verify,proof],true)
  expect(audit.proposal.skills).toEqual([])
})
test('an unresolved page splits old coverage without reopening its neighbors',async t=>{
  const a=await fixture(t),id=await a.init()
  await a.accept((await a.scan(id,[verify])).proposal)
  const {proposal}=await a.scan(id,[{...proof,page:4}],true)
  const accepted=await a.accept({...proposal,skills:[]})
  expect(accepted.topics[0].covered.map((r:any)=>[r.from,r.to])).toEqual([[1,3],[5,7]])
  const next=await a.scan(id,[{...proof,page:4}])
  expect(a.prompts.at(-1).excerpts.map((p:any)=>p.page)).toEqual([4])
  expect((await a.accept(next.proposal)).topics[0].detail).toBe('mapped')
})
test('continue after skipping a new row on audit', async (t) => {
  const a = await fixture(t),
    id = await a.init()
  await a.accept((await a.scan(id, [verify])).proposal)
  const p = (await a.scan(id, [{ ...construct, title: 'Construct a plane' }], true)).proposal
  await a.accept({ ...p, skills: [] })
  const next = await a.scan(id, [proof])
  expect(next.proposal, next.warnings.join()).toBeDefined()
  expect(a.prompts.at(-1).excerpts.map((x: any) => x.page)).toEqual([7])
})
test('negative course instruction', async (t) => {
  const a = await fixture(t),
    section = await a.init()
  for (const quote of [
    'We are not skipping Subspaces.',
    "We won't skip Subspaces.",
    'I want to skip the example in Subspaces.',
    "My notes read 'skip Subspaces'.",
  ]) {
    const c = courseChat(a.store.db, 'test', quote)
    await c.tool.execute('edit', {
      courseId: 'la',
      quote,
      action: 'exclude',
      revision: (await a.read()).revision,
      section,
    })
    expect.soft(c.receipt, quote).toBeUndefined()
  }
})
test('omitting an uncertain chapter must not silently promote a child', async (t) => {
  const a = await fixture(t),
    p = (await a.scan(undefined, [])).proposal
  expect(p.topics[0].scope).toBe('uncertain')
  const child = { ...p.topics[1], scope: 'included' }
  expect(child.parent).toBeTruthy()
  const result = await a.app.inject({
    method: 'POST',
    url: '/api/' + a.path + '/accept',
    payload: { ...p, topics: [child] },
  })
  expect([200, 400, 409]).toContain(result.statusCode)
  expect((await a.read()).topics.some((x: any) => x.effective === 'included')).toBe(false)
})
test('generic Readiness practice must not move schedule', async (t) => {
  const a = await fixture(t),
    id = await a.init(),
    v = await a.accept((await a.scan(id, [{ ...construct, title: 'Construct a plane' }])).proposal)
  const target = v.skills[0].id,
    text = 'The span of the first and third coordinate vectors works.'
  const s = await a.practice(target, 'Practice: Construct a plane', text)
  expect(s.status).not.toBe('independent')
})
test('scope change and carryover', async (t) => {
  const a = await fixture(t),
    sectionId = await a.init()
  const orig = {
    id: 'old',
    cardKind: 'lesson',
    title: 'Subspaces',
    mode: 'learn',
    problem: 'Subspaces',
    parent: null,
    parentRevision: null,
  }
  await a.post('blocks', { ...orig, sectionId, courseId: 'la' })
  const db = a.store.db
  db.exec("UPDATE blocks SET status=CASE id WHEN 'old' THEN 'paused' ELSE 'finished' END")
  await a.post('blocks', { id: 'new', title: 'Study', problem: '', mode: 'learn' })
  await a.change({ op: 'edit', id: sectionId, scope: 'excluded' })
  const g = planGuard(a.store.db, Date.now, 60)
  expect(
    g.check({ type: 'study-card', kind: 'lesson', courseId: 'la', topic: 'Subspaces', sectionId }),
  ).toBeUndefined()
  const resumed = await a.app.inject({
    method: 'POST',
    url: '/api/blocks',
    payload: {
      ...orig,
      id: 'continued',
      parent: 'new',
      parentRevision: 0,
      carryover: { action: 'resume', blockId: 'old' },
    },
  })
  expect([400, 409]).toContain(resumed.statusCode)
  await a.change({op:'edit',id:sectionId,scope:'included'})
  await a.post('blocks',{...orig,id:'valid',parent:'new',parentRevision:0,carryover:{action:'resume',blockId:'old'}})
  expect(db.prepare('SELECT courseId,sectionId FROM card_links WHERE blockId=?').get('valid')).toEqual({courseId:'la',sectionId})
})
test('ambiguous titles require an included selector and reject atomically',async t=>{
  const a=await fixture(t)
  const v=await a.change({op:'add',title:'Exercises'},{op:'add',title:'Exercises'})
  const body={...verify,courseId:'la'}
  const res=await a.app.inject({method:'POST',url:'/api/targets',payload:{...body,section:'Exercises'}})
  expect(res.statusCode).toBe(400)
  expect((await a.read()).skills).toHaveLength(0)
  const saved=await a.post('targets',{...body,sectionId:v.topics[1].id})
  expect((await a.read()).topics.map((s:any)=>s.targets)).toEqual([[],[saved.id]])
})
test('manual section ID resolution', async (t) => {
  const a = await fixture(t),
    id = await a.init()
  await a.post('targets', {
    ...verify,
    title: 'Verify a subset',
    courseId: 'la',
    section: 'Subspaces',
  })
  const v = await a.change({ op: 'edit', id, scope: 'excluded' })
  expect(v.recommendations).toHaveLength(0)
})
for (const tpath of ['plan', 'curriculum'])
  test(`classification while authenticating ${tpath}`, async (t) => {
    let enter!: () => void, resume!: () => void
    const ready = new Promise<void>((resolve) => {
        enter = resolve
      }),
      hold = new Promise<void>((resolve) => {
        resume = resolve
      })
    const a = await fixture(t, async () => {
        enter()
        await hold
      }),
      id = await a.init()
    const path = `courses/la/${tpath}`
    const pending = a.app
      .inject({
        method: 'POST',
        url: `/api/${path}/${tpath === 'plan' ? 'propose' : 'analyze'}`,
        payload: {
          model: 'fixture',
          provider: 'openrouter',
          notes: '',
          revision: (await a.get(path)).revision,
          key: 'k',
          section: id,
        },
      })
      .then((r) => r.statusCode)
    await ready
    await a.post(`files/${a.source.file}/source`, {
      action: 'classify',
      role: 'solutions',
      professor: 'same',
    })
    resume()
    await pending
    await expect.poll(async () => (await a.read()).running).toBe(false)
    expect(a.prompts).toHaveLength(0)
  })
test('changed source is not counted as mapped', async (t) => {
  const a = await fixture(t),
    section = await a.init()
  await a.accept((await a.scan(section, [verify])).proposal)
  await a.post(`files/${a.source.file}/source`, {
    action: 'classify',
    role: 'homework',
    professor: 'same',
  })
  const v = await a.read(),
    r = await a.get('courses/la/readiness')
  expect(v.topics[0].stale).toBe(true)
  expect(r.gaps.mapped).toBe(0)
})
test('distinct seven-page map round trip', async (t) => {
  const a = await fixture(t),
    section = await a.init()
  const v = await a.accept(
    (
      await a.scan(section, [
        verify,
        { ...construct, title: 'Construct a plane', level: 'exam' },
        proof,
      ])
    ).proposal,
  )
  expect(v.skills).toHaveLength(3)
  const dir = mkdtempSync(join(tmpdir(), 'sk-restore-')),
    app = Fastify(),
    store = registerStudy(app, dir)
  t.onTestFinished(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  registerLibrary(app, dir, store)
  const res = await app.inject({
    method: 'POST',
    url: '/api/import',
    payload: await a.get('export'),
  })
  expect(res.statusCode, res.body).toBe(200)
  const restored = (await app.inject('/api/' + a.path)).json()
  expect(restored.skills).toEqual(v.skills)
  expect(restored.topics).toEqual(v.topics)
})
test('verification binds its criterion without grading the construction or proof', async (t) => {
  const a = await fixture(t),
    section = await a.init()
  const v = await a.accept(
    (
      await a.scan(section, [
        { ...construct, title: 'Construct a plane', level: 'exam' },
        proof,
        verify,
      ])
    ).proposal,
  )
  const target = v.skills.find((s: any) => s.action === verify.action)
  expect(v.recommendations[0].target).toBe(target.id)
  const s = await a.practice(
    target.id,
    'Is the plane x=1 in R³ a subspace? Justify.',
    'No. It omits the zero vector.',
  )
  expect(a.assessments[0]).toContain(verify.countsWhen)
  expect(a.assessments[0]).not.toContain(construct.countsWhen)
  expect(s.status).toBe('independent')
  for (const other of v.skills.filter((x: any) => x.id !== target.id))
    expect((await a.get(`targets/${other.id}/schedule`)).schedule.status).toBe('untested')
})
test('a past-paper recall question cannot certify a construction on the same page', async (t) => {
  const a = await fixture(t),
    question = 'State the definition of a subspace.'
  const file = await a.upload(
    'exam',
    `Question 1. ${question}\nQuestion 2. Construct a plane with a given intersection.`,
  )
  await a.post(`files/${file.id}/source`, {
    action: 'classify',
    role: 'past_exam',
    professor: 'same',
  })
  const f = (await a.read()).files.find((x: any) => x.id === file.id)
  const v = await a.change({
    op: 'add',
    title: 'Exam questions',
    source: { file: file.id, stamp: f.stamp, from: 1, to: 1 },
  })
  const skill = { ...construct, title: 'Construct a plane', page: 1 }
  const mapped = await a.accept((await a.scan(v.topics[0].id, [skill])).proposal)
  const s = await a.practice(
    mapped.skills[0].id,
    question,
    'A subset that contains zero and is closed under addition and scalar multiplication.',
  )
  expect(s.readiness?.current?.level).not.toBe('exam')
  expect(s.status).toBe('untested')
  expect(a.store.db.prepare("SELECT bases FROM card_basis WHERE blockId='b'").get()?.bases).toBe('{}')
})
