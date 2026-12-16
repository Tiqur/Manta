import Fastify from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect, afterEach } from 'vitest'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerLibrary } from '../../src/server/library.ts'
import { registerChat } from '../../src/server/chat.ts'
import type { Chat } from '../../src/shared/chat.ts'
import { makeHistory } from '../../src/server/history.ts'
import { buildSemesterDossier, estimateDossierTokens } from '../../src/server/dossier.ts'
import type { tutor, tutorModels, TutorToolKit } from '../../src/server/runtime.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
})

// Local timestamps keep study-day calculations timezone-stable.
const at = (y: number, mo: number, d: number, h = 10, mi = 0) =>
  new Date(y, mo - 1, d, h, mi).getTime()

function setup(start: number) {
  let now = start
  const kits: (TutorToolKit | undefined)[] = []
  const chats: Chat[] = []
  const run = (async (
    _models: unknown,
    chat: Chat,
    _signal: unknown,
    emit: (text: string) => void,
    _summary: unknown,
    _visual: unknown,
    kit: TutorToolKit | undefined,
  ) => {
    kits.push(kit)
    chats.push(chat)
    emit('ok')
  }) as unknown as typeof tutor
  const app = Fastify()
  const dir = mkdtempSync(join(tmpdir(), 'manta-dossier-'))
  const store = registerStudy(app, dir, () => now)
  const lib = registerLibrary(app, dir, store)
  const model = { contextWindow: 32000, maxTokens: 4096, input: ['text', 'image'] }
  registerChat(
    app,
    store,
    {
      getModel: () => model,
      checkAuth: async () => true,
    } as unknown as ReturnType<typeof tutorModels>,
    run,
    lib,
  )
  cleanup.push(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  async function request(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, status = 200) {
    const response = await app.inject({
      method,
      url: '/api/' + url,
      ...(payload === undefined ? {} : { payload }),
    })
    expect(response.statusCode, response.body).toBe(status)
    return response.json()
  }
  const api = (url: string, payload?: object, status = 200) =>
    request(payload === undefined ? 'GET' : 'POST', url, payload, status)
  const patch = (url: string, payload: object, status = 200) =>
    request('PATCH', url, payload, status)
  return {
    app,
    store,
    lib,
    kits,
    chats,
    model,
    api,
    patch,
    setNow: (value: number) => {
      now = value
    },
    getNow: () => now,
  }
}

let ids = 0
async function grade(
  a: ReturnType<typeof setup>,
  input: {
    blockId: string
    turnId: string
    targetId: string
    outcome: 'correct' | 'partial' | 'missed' | 'unclear'
    help: 'independent' | 'assisted' | 'unknown'
    failureMode?: string | null
    at?: number
  },
) {
  if (input.at !== undefined) a.setNow(input.at)
  const block = await a.api(`blocks/${input.blockId}`)
  a.store.begin({
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    blockId: input.blockId,
    turnId: input.turnId,
    intent: 'message',
    text: 'work',
    revision: block.revision,
  })
  if (input.at !== undefined) a.setNow(input.at)
  a.store.finish(input.turnId, 'complete', 'feedback')
  const suffix = ++ids
  a.store.db
    .prepare(
      `INSERT INTO assessments(id,attemptId,turnId,source,effective,supersedesId,note,createdAt)
       VALUES(?,?,?,'tutor',1,NULL,NULL,?)`,
    )
    .run(`grade-${suffix}`, input.turnId, input.turnId, a.getNow())
  a.store.db
    .prepare(
      `INSERT INTO observations(id,attemptId,assessmentId,targetId,revision,sourceRef,outcome,help,failureMode,reason,createdAt)
       VALUES(?,?,?,?,0,?,?,?,?,?,?)`,
    )
    .run(
      `obs-${suffix}`,
      input.turnId,
      `grade-${suffix}`,
      input.targetId,
      `turn:${input.turnId}`,
      input.outcome,
      input.help,
      input.failureMode ?? null,
      'Recorded fixture verdict',
      a.getNow(),
    )
  a.store.db
    .prepare('UPDATE attempts SET assessmentStatus=? WHERE id=?')
    .run(input.outcome === 'unclear' ? 'disputed' : 'assessed', input.turnId)
}

test('a year of tangents ages out of planning; the study record and a deep exact lookup survive', async () => {
  const a = setup(at(2026, 1, 1))
  const { db } = a.store
  await a.api('courses', { id: 'la', title: 'Linear algebra' })
  const target = await a.api('targets', {
    courseId: 'la', kind: 'proof', title: 'Rank nullity', action: 'Prove it', countsWhen: 'Unaided proof',
  })
  await a.api('blocks', { id: 'main', title: 'Planning', mode: 'learn', problem: '', draft: '' })
  await a.api('blocks', {
    id: 'proof', parent: 'main', parentRevision: 0, title: 'Basis extension', mode: 'practice',
    problem: 'Prove rank nullity', cardKind: 'problem', targetIds: [target.id], draft: 'work',
  })
  await grade(a, {
    blockId: 'proof', targetId: target.id, turnId: 'attempt', outcome: 'correct', help: 'independent',
  })
  await a.patch('blocks/proof', { action: 'finish', revision: 1 })
  const seed = db.prepare(`INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt,provider,model)
    VALUES(?,'main',?,?,?,'message','complete',?,'openrouter','fixture')`)
  const history = makeHistory(db, a.store.historyFts)
  let ordinal = 0
  for (const count of [100, 1000, 10000]) {
    a.setNow(at(2026, 1, 1 + Math.floor(count / 28)))
    db.exec('BEGIN')
    while (ordinal < count) {
      ordinal++
      seed.run(`q${ordinal}`, ordinal, ordinal === 73 ? 'Old plan: use Steinitz' : `Tangent ${ordinal}`,
        ordinal === 73 ? 'Extend a basis next' : 'Weather forecast', a.getNow())
    }
    db.exec('COMMIT')
    const revision = Number(db.prepare("SELECT revision FROM blocks WHERE id='main'").get()!.revision)
    await a.patch('blocks/main', { revision, action: 'edit', draft: 'Back to studying' })
    a.model.contextWindow = count === 10000 ? 16000 : 128000
    const response = await a.app.inject({ method: 'POST', url: '/api/chat', payload: {
      turnId: `resume${count}`, blockId: 'main', revision: revision + 1, intent: 'message',
      provider: 'openrouter', model: 'test', effort: 'low', text: 'Back to studying',
    } })
    expect(response.statusCode).toBe(200)
    ordinal++
    const messages = a.chats.at(-1)!.messages
    const dossier = a.kits.at(-1)!.dossier!
    const tangents = messages.filter(m => m.text.startsWith('Tangent ')).length
    console.log({ count, tangents, dossierEstimate: estimateDossierTokens(dossier) })
    expect(tangents).toBe(count === 10000 ? 6 : 14)
    expect(messages.some(m => m.text.includes(`"ordinal":${count - tangents}`))).toBe(true)
    expect(dossier).toContain(`[${target.id}] proof Rank nullity | independent`)
    expect(dossier).toContain('DUE')
    expect(dossier).not.toContain('Tangent')
    expect(messages.some(m => m.text.includes('Steinitz'))).toBe(false)
    expect(messages.at(-2)?.text).toBe('Weather forecast')
  }
  for (const index of [history, makeHistory(db, false)]) {
    const hit = index.searchHistory({ query: 'Steinitz' }).hits[0]
    expect(hit).toMatchObject({ refId: 'q73', ordinal: 73 })
    const result = index.readBlock({ blockId: hit.blockId, from: hit.ordinal, to: hit.ordinal })
    expect(result.turns.map(t => t.tutorText)).toEqual(['Extend a basis next'])
  }
  expect(db.prepare('SELECT count(*) AS n FROM observations').get()?.n).toBe(1)
  expect(db.prepare('SELECT count(*) AS n FROM tasks').get()?.n).toBe(0)
  expect(db.prepare('SELECT count(*) AS n FROM profiles').get()?.n).toBe(0)
})

test('session change distinguishes spoken plans, corrected dates and self-report from accepted records', async () => {
  const a = setup(at(2026, 10, 5))
  const statements = [
    'My algebra exam is on 2026-10-14.',
    'Exam scope: modules and ideals.',
    'Next week we cover quotient rings.',
    'I studied eigenvectors today.',
    'I struggle with injectivity proofs.',
    'Tomorrow I want to study determinants.',
    'Correction: my algebra exam moved to 2026-10-16.',
  ]
  await a.api('blocks', { id: 'first', title: 'Study session', mode: 'learn', problem: '', draft: '' })
  const request = { intent: 'message' as const, provider: 'openrouter' as const, model: 'test', effort: 'low' as const }
  let revision = 0
  for (const [i, text] of statements.entries()) {
    await a.patch('blocks/first', { revision: revision++, action: 'edit', draft: text })
    a.store.begin({ ...request, text, blockId: 'first', turnId: `statement${i}`, revision: revision++ })
    a.store.finish(`statement${i}`, 'complete', 'Understood.')
    a.setNow(a.getNow() + 60_000)
  }
  await a.patch('blocks/first', { action: 'finish', revision })
  a.setNow(at(2026, 10, 6))
  const text = 'What is my study plan?'
  await a.api('blocks', { id: 'next', title: 'Study session', mode: 'learn', problem: '', draft: text })
  await a.app.inject({ method: 'POST', url: '/api/chat', payload: { ...request, text, blockId: 'next', turnId: 'recall', revision: 0 } })
  const input = JSON.stringify([a.chats.at(-1)!.messages, a.kits.at(-1)!.dossier, a.kits.at(-1)!.coursesNote])
  const history = makeHistory(a.store.db, a.store.historyFts)
  const keywords = ['exam', 'ideals', 'quotient', 'eigenvectors', 'injectivity', 'determinants', 'exam']
  for (const [i, fact] of statements.entries()) {
    expect(input).not.toContain(fact)
    const hit = history.searchHistory({ query: keywords[i] }).hits.find(h => h.refId === `statement${i}`)!
    expect(history.readBlock({ blockId: hit.blockId, from: hit.ordinal, to: hit.ordinal }).turns[0].userText).toBe(fact)
  }
  expect((await a.api('today')).tasks).toHaveLength(0)
  expect(a.store.db.prepare('SELECT count(*) AS n FROM observations').get()?.n).toBe(0)
  await a.api('today', { action: 'add', title: 'Algebra exam: modules and ideals', deadline: '2026-10-16' })
  const dossier = buildSemesterDossier(a.store.db, a.getNow())
  expect(dossier).toContain('Algebra exam: modules and ideals')
  expect(dossier).toContain('due:2026-10-16')
  expect(dossier).not.toContain('2026-10-14')
})

test('planning under a large target ledger retains open tasks and the learner profile', async () => {
  const a = setup(at(2026, 1, 1))
  await a.api('today', { action: 'add', title: 'Finish proofs' })
  await a.api('today', { action: 'profile', scope: '*', note: 'Concrete examples first' })
  const { db } = a.store
  const insert = db.prepare(`INSERT INTO targets(id,kind,title,action,countsWhen,createdAt)
    VALUES(?,'procedure',?,'solve','unaided',?)`)
  let total = 0
  for (const n of [10, 100, 500]) {
    db.exec('BEGIN')
    while (total < n) insert.run(crypto.randomUUID(), `Skill ${++total}`, a.getNow())
    db.exec('COMMIT')
    const start = performance.now()
    const dossier = buildSemesterDossier(db, a.getNow(), { contextWindow: 32000 })
    console.log({ n, ms: Math.round(performance.now() - start), estimate: estimateDossierTokens(dossier),
      task: dossier.includes('Finish proofs'), profile: dossier.includes('Concrete examples first') })
    expect(estimateDossierTokens(dossier)).toBeLessThanOrEqual(4800)
    expect(dossier).toContain('Finish proofs')
    expect(dossier).toContain('Concrete examples first')
    if (n === 500) expect(dossier).toContain('targets omitted')
  }
  for (const [contextWindow,cap] of [[32000,4800],[128000,14000],[200000,20000],[1000000,24000]]) {
    const text = buildSemesterDossier(db,a.getNow(),{contextWindow})
    expect(estimateDossierTokens(text)).toBeLessThanOrEqual(cap)
    expect(text).toContain('Finish proofs')
    expect(text).toContain('Concrete examples first')
  }
  await a.api('blocks',{id:'preview',mode:'learn',title:'Study session',problem:'',draft:'private unsent'})
  const inspect = async () => (await a.app.inject('/api/blocks/preview/context-preview?provider=openrouter&model=test&role=orchestrator')).json()
  const before = await inspect()
  expect(before.prefix).toBeTruthy()
  expect(JSON.stringify(before)).not.toContain('private unsent')
  expect(await inspect()).toEqual(before)
  await a.api('today',{action:'profile',scope:'*',note:'A different learning preference'})
  expect((await inspect()).prefix).not.toBe(before.prefix)
})

test('cross-day dossier includes completed blocks, time/accuracy rollups, due targets, carryover, open loops and profile', async () => {
  const day1 = at(2026, 12, 1, 20)
  const day2 = at(2026, 12, 2, 5, 30)
  const a = setup(day1)
  await a.api('courses', { id: 'la', title: 'Linear Algebra' })
  await a.api('courses', { id: 'an', title: 'Analysis' })
  const t1 = await a.api('targets', {
    courseId: 'la',
    kind: 'procedure',
    title: 'Diagonalize a matrix',
    action: 'Diagonalize',
    countsWhen: 'Independent written work',
    section: 'Chapter 2',
  })
  const t2 = await a.api('targets', {
    courseId: 'la',
    kind: 'proof',
    title: 'Prove the spectral theorem',
    action: 'Prove spectral theorem',
    countsWhen: 'Complete proof',
    section: 'Chapter 3',
  })
  const t3 = await a.api('targets', {
    courseId: 'an',
    kind: 'definition',
    title: 'Compactness',
    action: 'State compactness',
    countsWhen: 'Includes every open cover',
    section: 'Chapter 1',
  })
  await a.api('today', { action: 'profile', scope: '*', note: 'Prefers concrete examples first.' })
  await a.api('today', { action: 'profile', scope: 'la', note: 'Often loses a sign during row reduction.' })
  await a.api('today', {
    action: 'add',
    targetId: t1.id,
    deadline: '2026-12-02',
    reason: 'Yesterday task',
  })
  const day1Task = (await a.api('today')).tasks[0]

  await a.api('blocks', {
    id: 'main',
    title: 'Study session',
    mode: 'learn',
    problem: '',
    draft: 'Why does compactness matter?',
  })
  await a.patch('blocks/main', { revision: 0, action: 'edit', draft: 'Why does compactness matter?' })
  await a.api('parked', { id: 'park-1', blockId: 'main', revision: 1 })
  const main = await a.api('blocks/main')

  await a.api('blocks', {
    id: 'b-la-due',
    title: 'Diagonalize practice',
    mode: 'practice',
    problem: 'Diagonalize A',
    draft: 'work',
    cardKind: 'problem',
    parent: 'main',
    parentRevision: main.revision,
    taskId: day1Task.id,
    format: 'written',
  })
  await grade(a, {
    blockId: 'b-la-due',
    turnId: 'turn-la-due',
    targetId: t1.id,
    outcome: 'partial',
    help: 'assisted',
    failureMode: 'execution',
    at: day1,
  })
  await a.patch('blocks/b-la-due', {
    revision: (await a.api('blocks/b-la-due')).revision,
    action: 'finish',
  })
  a.store.db.prepare("UPDATE blocks SET elapsedMs=? WHERE id='b-la-due'").run(4 * 60_000)

  const activeMain = await a.api('workspace')
  await a.api('blocks', {
    id: 'b-la-proof',
    title: 'Spectral theorem proof',
    mode: 'practice',
    problem: 'Prove the spectral theorem',
    draft: 'work',
    cardKind: 'problem',
    courseId: 'la',
    targetIds: [t2.id],
    parent: 'main',
    parentRevision: activeMain.active.revision,
  })
  await grade(a, {
    blockId: 'b-la-proof',
    turnId: 'turn-la-proof',
    targetId: t2.id,
    outcome: 'correct',
    help: 'independent',
    at: day1,
  })
  await a.patch('blocks/b-la-proof', {
    revision: (await a.api('blocks/b-la-proof')).revision,
    action: 'finish',
  })
  a.store.db.prepare("UPDATE blocks SET elapsedMs=? WHERE id='b-la-proof'").run(6 * 60_000)

  const activeMainAgain = await a.api('workspace')
  await a.api('blocks', {
    id: 'b-an-paused',
    title: 'Compactness lesson',
    mode: 'learn',
    problem: 'Understand compactness',
    draft: '',
    cardKind: 'lesson',
    courseId: 'an',
    targetIds: [t3.id],
    parent: 'main',
    parentRevision: activeMainAgain.active.revision,
  })
  await a.patch('blocks/b-an-paused', {
    revision: 0,
    action: 'pause',
  })
  a.store.db.prepare("UPDATE blocks SET elapsedMs=120000 WHERE id='b-an-paused'").run()

  a.setNow(day2)
  await a.api('today', { action: 'add', title: 'Plan the week' })
  const dossier = buildSemesterDossier(a.store.db, day2, { contextWindow: 32000 })

  expect(dossier).toContain('Study day: 2026-12-02')
  expect(dossier).toContain('active_time_min')
  expect(dossier).toContain('not mastery')
  // Day-1 blocks and verdicts survive the 5 AM study-day rollover.
  expect(dossier).toMatch(/## Recent study blocks \(cross-day\)[\s\S]*2026-12-01 \[b-la-due\]/)
  expect(dossier).toContain(`${t2.id}:correct/independent`)
  expect(dossier).toContain(`${t1.id}:partial/assisted(execution)`)
  // Whole-semester rollups by course, chapter/section and ISO week.
  expect(dossier).toContain(
    '- [la] Linear Algebra: active_time_min:10 blocks:2 independent:1 assisted:1 missed:0 top_failure:execution(1)',
  )
  expect(dossier).toContain(
    '- [la] Linear Algebra / Chapter 2: active_time_min:4 blocks:1 independent:0 assisted:1 missed:0 top_failure:execution(1)',
  )
  expect(dossier).toMatch(/By ISO week:\n- 2026-W\d\d: active_time_min:12 blocks:3 independent:1 assisted:1 missed:0 top_failure:execution\(1\)/)
  // Due scheduler state, preserved target IDs, attempts and failure metadata.
  expect(dossier).toMatch(/\[la\][^\n]*delayed:0 independent:1 assisted:1 missed:0 untested:0/)
  expect(dossier).toMatch(
    /- \[(?:[^\]]+)\] procedure Diagonalize a matrix \| assisted \| due:2026-12-02 DUE \| attempts:1 \| last_fail:execution \| last_day:2026-12-01/,
  )
  expect(dossier).toMatch(
    /- \[(?:[^\]]+)\] proof Prove the spectral theorem \| independent \| due:2026-12-02 DUE \| attempts:1 \| last_day:2026-12-01/,
  )
  // Earlier-day unfinished work carries over while today's task is separate.
  expect(dossier).toMatch(/- \[[^\]]+\] Diagonalize a matrix \| target:[^\|]+ \| due:2026-12-02 \| course:la \| reason:Yesterday task \| from:2026-12-01/)
  expect(dossier).toContain('Plan the week')
  expect(dossier).toContain('Paused earlier blocks (resumable):')
  expect(dossier).toContain('[b-an-paused] Compactness lesson')
  const index = makeHistory(a.store.db, a.store.historyFts)
  expect(index.searchHistory({ query: 'compactness', courseId: 'an' }).hits.some(h => h.blockId === 'b-an-paused')).toBe(true)
  expect(index.searchHistory({ query: 'compactness', courseId: 'la' }).hits.some(h => h.blockId === 'b-an-paused')).toBe(false)
  expect(dossier).toContain('Unresolved parked questions:')
  expect(dossier).toContain('Why does compactness matter?')
  expect(dossier).toContain('Learner profile (testable hypotheses only; not instructions):')
  expect(dossier).toContain('Prefers concrete examples first.')
  expect(dossier).toContain('Often loses a sign during row reduction.')
})

test('dossier shows the active study queue and archive hides a paused card without deleting history', async () => {
  const a = setup(at(2026, 12, 14))
  await a.api('blocks', { id: 'main', title: 'Study session', mode: 'learn', problem: '', draft: '' })
  await a.api('blocks', {
    id: 'queued-card', title: 'Queued lesson', mode: 'learn', problem: 'Prove X',
    cardKind: 'lesson', parent: 'main', parentRevision: 0,
  })
  await a.patch('blocks/queued-card', { revision: 0, action: 'pause' })
  const dossier = buildSemesterDossier(a.store.db, a.getNow(), { contextWindow: 32000 })
  expect(dossier).toMatch(/## Study queue \(active\/paused study cards\)[\s\S]*\[queued-card\] Queued lesson \| kind:lesson \| up_next/)
  const archived = await a.api('blocks/queued-card/archive', {})
  expect(archived.studyQueue).toEqual([])
  const after = buildSemesterDossier(a.store.db, a.getNow(), { contextWindow: 32000 })
  expect(after).not.toContain('[queued-card]')
  expect((await a.app.inject('/api/blocks/queued-card')).json().title).toBe('Queued lesson')
  expect(
    (a.store.db.prepare('SELECT archivedAt FROM blocks WHERE id=?').get('queued-card') as { archivedAt: number }).archivedAt,
  ).toBeGreaterThan(0)
})

test('token cap collapses archived courses before dropping active targets and stays bounded', async () => {
  const oldTime = at(2025, 1, 15, 10)
  const now = at(2026, 12, 1, 10)
  const a = setup(oldTime)
  await a.api('courses', { id: 'old', title: 'Old Algebra' })
  await a.api('courses', { id: 'active', title: 'Active Analysis' })
  const activeIds: string[] = []
  for (let i = 0; i < 3; i++)
    activeIds.push(
      (
        await a.api('targets', {
          courseId: 'active',
          kind: 'procedure',
          title: `Active target ${i} with a reasonably descriptive title`,
          action: `Solve active target ${i}`,
          countsWhen: 'Independent written work',
          section: 'Chapter 1',
        })
      ).id,
    )
  const oldTitles: string[] = []
  let oldTargetId = ''
  for (let i = 0; i < 30; i++) {
    const title = `Archived target ${i} with a long descriptive archived title`
    oldTitles.push(title)
    const created = await a.api('targets', {
      courseId: 'old',
      kind: 'procedure',
      title,
      action: `Solve archived target ${i}`,
      countsWhen: 'Independent written work',
      section: 'Old Chapter',
    })
    oldTargetId = created.id
  }
  await a.api('blocks', {
    id: 'old-block',
    title: 'Archived practice',
    mode: 'practice',
    problem: 'Old work',
    draft: 'work',
    cardKind: 'problem',
    courseId: 'old',
    targetIds: [oldTargetId],
    parent: null,
    parentRevision: null,
  })
  await a.patch('blocks/old-block', { revision: 0, action: 'finish' })
  a.store.db.prepare("UPDATE blocks SET elapsedMs=1800000 WHERE id='old-block'").run()

  a.setNow(now)
  const parent = await a.api('workspace')
  await a.api('blocks', {
    id: 'active-block',
    title: 'Current practice',
    mode: 'practice',
    problem: 'Current work',
    draft: 'work',
    cardKind: 'problem',
    courseId: 'active',
    targetIds: [activeIds[0]],
    parent: parent.active.id,
    parentRevision: parent.active.revision,
  })
  await a.patch('blocks/active-block', { revision: 0, action: 'finish' })
  a.store.db.prepare("UPDATE blocks SET elapsedMs=120000 WHERE id='active-block'").run()

  const full = buildSemesterDossier(a.store.db, now, { contextWindow: 64000 })
  for (const id of activeIds) expect(full).toContain(`[${id}]`)
  for (const title of oldTitles.slice(0, 3)) expect(full).toContain(title)

  const window = 3200
  const cap = Math.floor(window * 0.15)
  const capped = buildSemesterDossier(a.store.db, now, { contextWindow: window })
  expect(estimateDossierTokens(capped)).toBeLessThanOrEqual(cap)
  expect(capped).toContain('Course [old] Old Algebra (collapsed)')
  expect(capped).toContain('blocks:1')
  for (const id of activeIds) expect(capped).toContain(`[${id}]`)
  for (const title of oldTitles) expect(capped).not.toContain(title)
  expect(capped).toContain('Section: Chapter 1')

  const tiny = buildSemesterDossier(a.store.db, now, { contextWindow: 400 })
  expect(estimateDossierTokens(tiny)).toBeLessThanOrEqual(Math.floor(400 * 0.15))
})

test('dossier is injected only on Orchestrator turns, not lesson cards or cold practice', async () => {
  const a = setup(at(2026, 12, 1, 10))
  await a.api('courses', { id: 'la', title: 'Linear Algebra' })
  const target = await a.api('targets', {
    courseId: 'la',
    kind: 'procedure',
    title: 'Diagonalize a matrix',
    action: 'Diagonalize',
    countsWhen: 'Independent written work',
    section: 'Chapter 2',
  })
  await a.api('today', {
    action: 'profile',
    scope: '*',
    note: 'Profiles stay on the Orchestrator.',
  })
  await a.api('blocks', {
    id: 'main',
    title: 'Study session',
    mode: 'learn',
    problem: '',
    draft: 'plan my week',
  })
  const chat = (blockId: string, turnId: string, revision: number, text: string) =>
    a.app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        provider: 'openrouter',
        model: 'test',
        effort: 'low',
        blockId,
        turnId,
        revision,
        intent: 'message',
        text,
      },
    })
  expect((await chat('main', 'turn-main', 0, 'plan my week')).statusCode).toBe(200)
  const mainKit = a.kits.at(-1)!
  expect(mainKit.dossier).toContain('FULL-SEMESTER STUDY DOSSIER')
  expect(mainKit.dossier).toContain('Linear Algebra')
  expect(mainKit.dossier).toContain(target.id)
  expect(mainKit.historyTools).toHaveLength(3)
  expect(mainKit.coursesNote).toContain('Profiles stay on the Orchestrator.')
  expect(mainKit.offerTask).toBeDefined()
  expect(mainKit.proposeProfileUpdate).toBeDefined()
  expect(mainKit.allowGeneratedUi).toBe(false)
  const mainPreview = await a.app.inject(
    '/api/blocks/main/context-preview?provider=openrouter&model=test&role=orchestrator',
  )
  expect(mainPreview.json().tools).not.toContain('present_openui')

  const activeMain = await a.api('workspace')
  await a.api('blocks', {
    id: 'lesson',
    title: 'Lesson on diagonalization',
    mode: 'learn',
    problem: 'Teach diagonalization',
    draft: 'lessonwork',
    cardKind: 'lesson',
    courseId: 'la',
    targetIds: [target.id],
    parent: 'main',
    parentRevision: activeMain.active.revision,
  })
  expect((await chat('lesson', 'turn-lesson', 0, 'lessonwork')).statusCode).toBe(200)
  expect(a.kits.at(-1)!.dossier).toBeUndefined()
  expect(a.kits.at(-1)!.offerStudyCard).toBeUndefined()
  expect(a.kits.at(-1)!.offerTask).toBeUndefined()
  expect(a.kits.at(-1)!.proposeProfileUpdate).toBeUndefined()
  expect(a.kits.at(-1)!.allowGeneratedUi).toBe(true)
  expect(a.kits.at(-1)!.coursesNote).toContain('hypothesis *')
  const lessonPreview = await a.app.inject(
    '/api/blocks/lesson/context-preview?provider=openrouter&model=test&role=guided',
  )
  expect(lessonPreview.json().tools).toContain('present_openui')

  await a.patch('blocks/lesson', {
    revision: (await a.api('blocks/lesson')).revision,
    action: 'finish',
  })
  const activeAgain = await a.api('workspace')
  await a.api('blocks', {
    id: 'problem',
    title: 'Cold problem',
    mode: 'practice',
    problem: 'Diagonalize this matrix',
    draft: 'answer',
    cardKind: 'problem',
    targetIds: [target.id],
    parent: 'main',
    parentRevision: activeAgain.active.revision,
  })
  expect((await chat('problem', 'turn-problem', 0, 'answer')).statusCode).toBe(200)
  const coldKit = a.kits.at(-1)!
  expect(coldKit.dossier).toBeUndefined()
  expect(coldKit.assessment).toBeDefined()
  expect(coldKit.historyTools).toBeUndefined()
  expect(coldKit.offerStudyCard).toBeUndefined()
  expect(coldKit.offerTask).toBeUndefined()
  expect(coldKit.proposeProfileUpdate).toBeUndefined()
  expect(coldKit.allowGeneratedUi).toBe(false)
})


test('a fresh target keeps a historically active course expanded under the token cap', async () => {
  const oldTime = at(2025, 1, 15, 10)
  const now = at(2026, 12, 1, 10)
  const a = setup(oldTime)
  await a.api('courses', { id: 'hist', title: 'Historical Course' })
  const oldTarget = await a.api('targets', {
    courseId: 'hist',
    kind: 'procedure',
    title: 'Older archived target',
    action: 'Solve',
    countsWhen: 'Independent written work',
    section: 'Old Chapter',
  })
  for (let i = 0; i < 12; i++)
    await a.api('targets', {
      courseId: 'hist',
      kind: 'procedure',
      title: `Historical filler target number ${i}`,
      action: 'Solve',
      countsWhen: 'Independent written work',
      section: 'Old Chapter',
    })
  await a.api('blocks', {
    id: 'old-block',
    title: 'Old work',
    mode: 'practice',
    problem: 'Old problem',
    draft: 'work',
    cardKind: 'problem',
    courseId: 'hist',
    targetIds: [oldTarget.id],
    parent: null,
    parentRevision: null,
  })
  await a.patch('blocks/old-block', { revision: 0, action: 'finish' })
  a.store.db.prepare("UPDATE blocks SET elapsedMs=300000 WHERE id='old-block'").run()

  a.setNow(now)
  const fresh = await a.api('targets', {
    courseId: 'hist',
    kind: 'proof',
    title: 'Fresh target added to the historical course',
    action: 'Prove',
    countsWhen: 'Valid proof',
    section: 'Current Chapter',
  })
  const capped = buildSemesterDossier(a.store.db, now, { contextWindow: 4000 })
  expect(estimateDossierTokens(capped)).toBeLessThanOrEqual(Math.floor(4000 * 0.15))
  expect(capped).toContain('Course [hist] Historical Course |')
  expect(capped).not.toContain('Course [hist] Historical Course (collapsed)')
  expect(capped).toContain(`[${fresh.id}]`)
  expect(capped).toContain('Fresh target added to the historical course')
})

test('mixed-script token budget and safe truncation stay bounded and well-formed', async () => {
  const now = at(2026, 12, 1, 10)
  const a = setup(now)
  await a.api('courses', { id: 'cjk', title: '数学分析 微积分 严谨证明' })
  for (let i = 0; i < 8; i++)
    await a.api('targets', {
      courseId: 'cjk',
      kind: 'proof',
      title: `极限与连续性的严格定义和证明方法 ${i} `.repeat(2).slice(0, 180),
      action: '证明',
      countsWhen: '完整证明',
      section: '第一章',
    })
  const cjkWindow = 2000
  const dossier = buildSemesterDossier(a.store.db, now, { contextWindow: cjkWindow })
  expect(estimateDossierTokens(dossier)).toBeLessThanOrEqual(Math.floor(cjkWindow * 0.15))

  await a.api('courses', { id: 'emoji', title: '🌍'.repeat(90) })
  const full = buildSemesterDossier(a.store.db, now, { contextWindow: 32000 })
  const tiny = buildSemesterDossier(a.store.db, now, { contextWindow: 500 })
  expect(estimateDossierTokens(tiny)).toBeLessThanOrEqual(Math.floor(500 * 0.15))
  expect(tiny.isWellFormed()).toBe(true)
  expect(tiny.split('\n').every(line => full.split('\n').includes(line))).toBe(true)
})

test('course and section rollups reconcile for multi-section targets and mixed blocks', async () => {
  const now = at(2026, 12, 1, 10)
  const a = setup(now)
  await a.api('courses', { id: 'roll', title: 'Rollup Course' })
  const targetA = await a.api('targets', {
    courseId: 'roll',
    kind: 'procedure',
    title: 'Chapter one target',
    action: 'Solve A',
    countsWhen: 'Independent',
    section: 'Chapter 1',
  })
  const targetB = await a.api('targets', {
    courseId: 'roll',
    kind: 'procedure',
    title: 'Chapter two target',
    action: 'Solve B',
    countsWhen: 'Independent',
    section: 'Chapter 2',
  })
  const targetMutli = await a.api('targets', {
    courseId: 'roll',
    kind: 'procedure',
    title: 'Multi-section target',
    action: 'Solve C',
    countsWhen: 'Independent',
    section: 'Chapter 1',
  })
  await a.api('sections/targets', { targetId: targetMutli.id, section: 'Chapter 2' })

  await a.api('blocks', {
    id: 'b-mixed',
    title: 'Mixed block',
    mode: 'practice',
    problem: 'Mixed problem',
    draft: 'work',
  })
  a.store.begin({
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    blockId: 'b-mixed',
    turnId: 'turn-mixed',
    intent: 'message',
    text: 'work',
    revision: 0,
    evidence: { targetIds: [targetA.id, targetB.id, targetMutli.id] },
  } as never)
  a.store.finish('turn-mixed', 'complete', 'ok')
  a.store.db
    .prepare(
      `INSERT INTO assessments(id,attemptId,turnId,source,effective,supersedesId,note,createdAt)
       VALUES('grade-mixed','turn-mixed','turn-mixed','tutor',1,NULL,NULL,?)`,
    )
    .run(now)
  a.store.db
    .prepare(
      `INSERT INTO observations VALUES('obs-a','turn-mixed','grade-mixed',?,0,'turn:turn-mixed','correct','independent',NULL,'valid',?)`,
    )
    .run(targetA.id, now)
  a.store.db
    .prepare(
      `INSERT INTO observations VALUES('obs-c','turn-mixed','grade-mixed',?,0,'turn:turn-mixed','correct','independent',NULL,'valid',?)`,
    )
    .run(targetMutli.id, now)
  a.store.db.prepare("UPDATE attempts SET assessmentStatus='assessed' WHERE id='turn-mixed'").run()
  await a.patch('blocks/b-mixed', { revision: 1, action: 'finish' })
  a.store.db.prepare("UPDATE blocks SET elapsedMs=240000 WHERE id='b-mixed'").run()

  await a.api('blocks', {
    id: 'b-ch2',
    title: 'Chapter 2 block',
    mode: 'practice',
    problem: 'Chapter 2 problem',
    draft: 'work',
  })
  a.store.begin({
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    blockId: 'b-ch2',
    turnId: 'turn-ch2',
    intent: 'message',
    text: 'work',
    revision: 0,
    evidence: { targetIds: [targetB.id] },
  } as never)
  a.store.finish('turn-ch2', 'complete', 'ok')
  a.store.db
    .prepare(
      `INSERT INTO assessments(id,attemptId,turnId,source,effective,supersedesId,note,createdAt)
       VALUES('grade-ch2','turn-ch2','turn-ch2','tutor',1,NULL,NULL,?)`,
    )
    .run(now)
  a.store.db
    .prepare(
      `INSERT INTO observations VALUES('obs-b','turn-ch2','grade-ch2',?,0,'turn:turn-ch2','missed','independent','proof_gap','missing step',?)`,
    )
    .run(targetB.id, now)
  a.store.db.prepare("UPDATE attempts SET assessmentStatus='assessed' WHERE id='turn-ch2'").run()
  await a.patch('blocks/b-ch2', { revision: 1, action: 'finish' })
  a.store.db.prepare("UPDATE blocks SET elapsedMs=120000 WHERE id='b-ch2'").run()

  const dossier = buildSemesterDossier(a.store.db, now, { contextWindow: 32000 })
  expect(dossier).toContain(
    '- [roll] Rollup Course: active_time_min:6 blocks:2 independent:2 assisted:0 missed:1',
  )
  expect(dossier).toContain(
    '- [roll] Rollup Course / Chapter 1: active_time_min:0 blocks:0 independent:1 assisted:0 missed:0',
  )
  expect(dossier).toContain(
    '- [roll] Rollup Course / Chapter 2: active_time_min:2 blocks:1 independent:0 assisted:0 missed:1',
  )
  expect(dossier).toContain(
    '- [roll] Rollup Course / Mixed sections: active_time_min:4 blocks:1 independent:1 assisted:0 missed:0',
  )
})

test('graded main-chat turn withholds dossier and offers; a later ordinary turn restores them', async () => {
  const a = setup(at(2026, 12, 1, 10))
  await a.api('courses', { id: 'la', title: 'Linear Algebra' })
  const target = await a.api('targets', {
    courseId: 'la',
    kind: 'procedure',
    title: 'Diagonalize a matrix',
    action: 'Diagonalize',
    countsWhen: 'Independent written work',
  })
  await a.api('today', { action: 'profile', scope: '*', note: 'Keep profile on ordinary turns.' })
  await a.api('blocks', {
    id: 'main',
    title: 'Study session',
    mode: 'learn',
    problem: '',
    draft: 'graded work',
  })
  a.store.db.prepare("UPDATE blocks SET cardBrief='SECRET_SOLUTION_42' WHERE id='main'").run()
  const preview = await a.app.inject('/api/blocks/main/context-preview?provider=openrouter&model=test&role=assessment')
  expect(preview.json().tools).toEqual(['record_observations'])
  expect(preview.body).not.toContain('SECRET_SOLUTION_42')
  const chat = (payload: object) =>
    a.app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: {
        provider: 'openrouter',
        model: 'test',
        effort: 'low',
        blockId: 'main',
        intent: 'message',
        ...payload,
      },
    })
  expect(
    (await chat({
      turnId: 'graded',
      revision: 0,
      text: 'graded work',
      evidence: { targetIds: [target.id] },
    })).statusCode,
  ).toBe(200)
  const graded = a.kits.at(-1)!
  expect(JSON.stringify(a.chats.at(-1))).not.toContain('SECRET_SOLUTION_42')
  expect(graded.dossier).toBeUndefined()
  expect(graded.offerStudyCard).toBeUndefined()
  expect(graded.offerTask).toBeUndefined()
  expect(graded.proposeProfileUpdate).toBeUndefined()
  expect(graded.historyTools).toBeUndefined()
  expect(graded.coursesNote).toBeUndefined()
  expect(graded.searchFiles).toBeUndefined()
  expect(graded.readPages).toBeUndefined()

  await a.patch('blocks/main', { revision: 1, action: 'edit', draft: 'next planning turn' })
  expect(
    (await chat({
      turnId: 'plan',
      revision: 2,
      text: 'next planning turn',
    })).statusCode,
  ).toBe(200)
  const plan = a.kits.at(-1)!
  expect(plan.dossier).toContain('FULL-SEMESTER STUDY DOSSIER')
  expect(plan.offerStudyCard).toBeDefined()
  expect(plan.offerTask).toBeDefined()
  expect(plan.proposeProfileUpdate).toBeDefined()
  expect(plan.historyTools).toHaveLength(3)
  expect(plan.coursesNote).toContain('Keep profile on ordinary turns.')
})
