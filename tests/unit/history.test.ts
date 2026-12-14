import Fastify from 'fastify'
import { test, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerLibrary } from '../../src/server/library.ts'
import { registerChat } from '../../src/server/chat.ts'
import { makeHistory } from '../../src/server/history.ts'
import type { tutorModels, tutor, TutorToolKit } from '../../src/server/runtime.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
})

function setup(dir = mkdtempSync(join(tmpdir(), 'manta-history-'))) {
  const kits: (TutorToolKit | undefined)[] = []
  const run = (async (
    _models: unknown,
    _chat: unknown,
    _signal: unknown,
    emit: (t: string) => void,
    _summary: unknown,
    _visual: unknown,
    kit: TutorToolKit | undefined,
  ) => {
    kits.push(kit)
    emit('ok')
  }) as unknown as typeof tutor
  const app = Fastify(),
    store = registerStudy(app, dir)
  const lib = registerLibrary(app, dir, store)
  registerChat(
    app,
    store,
    { getModel: () => true, checkAuth: async () => true } as unknown as ReturnType<
      typeof tutorModels
    >,
    run,
    lib,
  )
  cleanup.push(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  async function api(url: string, payload?: object, status = 200) {
    const r = await app.inject({ url: '/api/' + url, method: payload ? 'POST' : 'GET', payload })
    expect(r.statusCode, r.body).toBe(status)
    return r.json()
  }
  const chat = (over: object = {}) =>
    app.inject({
      url: '/api/chat',
      method: 'POST',
      payload: {
        provider: 'openrouter',
        model: 'test',
        effort: 'low',
        blockId: 'b',
        turnId: 't1',
        intent: 'message',
        text: 'diagonalizable eigenvalue work',
        revision: 0,
        ...over,
      },
    })
  return { api, app, store, dir, kits, chat }
}

const targetBody = {
  kind: 'procedure',
  title: 'Diagonalize',
  action: 'Diagonalize a matrix',
  countsWhen: 'Independent written diagonalization',
}

test('history FTS recalls turns across blocks and read_block clamps ranges', async () => {
  const { api, store, chat } = setup()
  await api('blocks', {
    id: 'b',
    mode: 'learn',
    title: 'Eigen deep dive',
    problem: 'Show the matrix has eigenvalue diagonalizable form',
    draft: 'diagonalizable eigenvalue work',
  })
  const r = await chat()
  expect(r.statusCode).toBe(200)
  const history = makeHistory(store.db, store.historyFts)
  const found = history.searchHistory({ query: 'diagonalizable eigenvalue' })
  expect(found.error).toBeUndefined()
  expect(found.hits.some((h) => h.blockId === 'b' && h.kind === 'turn')).toBe(true)
  expect(found.hits.some((h) => h.kind === 'block')).toBe(true)
  const range = history.readBlock({ blockId: 'b', from: 1, to: 999 })
  expect('error' in range).toBe(false)
  if (!('error' in range)) {
    expect(range.turns).toHaveLength(1)
    expect(range.turns[0].tutorText).toBe('ok')
  }
  expect(history.readBlock({ blockId: 'nope' })).toMatchObject({ error: 'unknown-block' })
  expect(history.searchHistory({ query: 'diagonalizable', courseId: 'ghost' })).toMatchObject({
    error: 'unknown-course',
  })
})

test('history tools are withheld from a cold practice attempt but present for learn and later practice', async () => {
  const { api, kits, chat } = setup()
  await api('blocks', {
    id: 'b',
    mode: 'practice',
    title: 'Cold',
    problem: 'Factor x^2-1',
    draft: 'diagonalizable eigenvalue work',
  })
  expect((await chat()).statusCode).toBe(200)
  expect(kits).toHaveLength(1)
  expect(kits.at(-1)?.historyTools).toBeUndefined() // cold first attempt
  expect((await chat({ turnId: 't3', intent: 'hint', revision: 1 })).statusCode).toBe(200)
  expect(kits).toHaveLength(2)
  expect(kits.at(-1)?.historyTools).toHaveLength(3)
  await api('blocks', {
    id: 'learn1',
    mode: 'learn',
    title: 'Learn',
    problem: 'Why eigenvectors',
    draft: 'diagonalizable eigenvalue work',
  })
  expect((await chat({ blockId: 'learn1', turnId: 't2' })).statusCode).toBe(200)
  expect(kits).toHaveLength(3)
  expect(kits.at(-1)?.historyTools?.map((t) => t.name)).toEqual([
    'search_history',
    'read_block',
    'get_target_history',
  ])
  const target = await api('targets', targetBody)
  await api('blocks', { id: 'graded', mode: 'learn', title: 'New', problem: '', draft: 'work' })
  expect(
    (
      await chat({
        blockId: 'graded',
        turnId: 't4',
        text: 'work',
        evidence: { targetIds: [target.id] },
      })
    ).statusCode,
  ).toBe(200)
  expect(kits).toHaveLength(4)
  expect(kits.at(-1)?.assessment).toBeDefined()
  expect(kits.at(-1)?.historyTools).toBeUndefined()
})

test('coverage shows due evidence, disputes drop out of the schedule, and links never certify', async () => {
  const { api, store } = setup()
  const course = await api('courses', { id: 'c1', title: 'LinAlg' })
  expect(course.id).toBe('c1')
  const t = await api('targets', { ...targetBody, courseId: 'c1', section: 'Chapter 2' })
  const other = await api('targets', {
    ...targetBody,
    title: 'Eigenbasis',
    courseId: 'c1',
    section: 'Chapter 2',
  })
  await api('blocks', {
    id: 'b',
    mode: 'practice',
    title: 'Practice',
    problem: 'Diagonalize',
    draft: 'work',
  })
  store.begin({
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    blockId: 'b',
    turnId: 'one',
    intent: 'message',
    text: 'work',
    revision: 0,
    evidence: { targetIds: [t.id] },
  } as never)
  store.finish('one', 'complete', 'ok')
  store.db.exec(`INSERT INTO assessments VALUES('grade','one','one','tutor',1,NULL,NULL,1);
    UPDATE attempts SET assessmentStatus='assessed', submittedAt=${Date.now() - 2 * 86_400_000};`)
  store.db
    .prepare(
      "INSERT INTO observations VALUES('obs','one','grade',?,0,'turn:one','correct','independent','execution','solid',1)",
    )
    .run(t.id)

  const coverage = await api('coverage?courseId=c1&group=section')
  const dueRow = coverage.find((r: { id: string }) => r.id === t.id)
  expect(dueRow).toMatchObject({
    group: 'Chapter 2',
    schedule: { status: 'independent', due: true, lastFailureMode: 'execution' },
  })
  expect(coverage.find((r: { id: string }) => r.id === other.id).schedule.status).toBe('untested')
  const dueOnly = await api('coverage?courseId=c1&due=1')
  expect(dueOnly.map((r: { id: string }) => r.id)).toEqual([t.id])
  const byType = await api('coverage?courseId=c1&group=type')
  expect(byType.find((r: { id: string }) => r.id === t.id).group).toBe('procedure')

  // Dispute the grade: the schedule effect disappears on the next fold.
  const recall = makeHistory(store.db, store.historyFts)
  expect(recall.searchHistory({ query: 'solid' }).hits).toHaveLength(1)
  const disputed = await api('attempts/one/override', {
    observationId: 'obs',
    outcome: 'unclear',
    reason: 'I misread my own work.',
  })
  expect(disputed.assessmentStatus).toBe('disputed')
  expect(recall.searchHistory({ query: 'solid' }).hits).toEqual([])
  expect(recall.searchHistory({ query: 'misread' }).hits).toHaveLength(1)
  const after = await api(`targets/${t.id}/schedule`)
  expect(after.schedule).toMatchObject({ status: 'untested', dueKey: null, due: false })

  // A prerequisite link suggests a diagnostic; it never certifies the linked target.
  await api('target-links', { fromId: t.id, toId: other.id, relation: 'prerequisite' })
  const linked = await api('coverage?courseId=c1')
  expect(linked.find((r: { id: string }) => r.id === other.id).schedule.status).toBe('untested')
  expect(await api(`target-links?targetId=${other.id}`)).toHaveLength(1)
  await api('target-links', { fromId: t.id, toId: t.id, relation: 'related' }, 400)
})

test('v9 upgrade, live updates and import index parked questions and completed turns exactly once', async () => {
  const old = setup()
  await old.api('blocks', {
    id: 'b',
    title: 'Linear',
    mode: 'learn',
    problem: '',
    draft: 'diagonalizable eigenvalue work',
  })
  await old.chat()
  old.store.db.exec(`INSERT INTO parked VALUES('park','b','CayleyHamilton',1,NULL,NULL);
    INSERT INTO turns(id,blockId,ordinal,userText,intent,status,createdAt) VALUES('abort','b',2,'unfinishedtoken','message','stopped',2);
    DELETE FROM history_fts; PRAGMA user_version=9`)
  await old.app.close()
  const migrated = setup(old.dir)
  migrated.store.db.exec("INSERT INTO parked VALUES('park2','b','JordanForm',3,NULL,NULL)")
  const archive = await migrated.api('export')
  const imported = setup()
  await imported.api('import', archive)
  await imported.api('import', archive)
  for (const { store } of [migrated, imported]) {
    const history = makeHistory(store.db, store.historyFts)
    for (const query of ['CayleyHamilton', 'JordanForm', 'eigenvalue'])
      expect(history.searchHistory({ query }).hits).toHaveLength(1)
    expect(history.searchHistory({ query: 'unfinishedtoken' }).hits).toEqual([])
    expect(history.readBlock({ blockId: 'b' }).turns).toHaveLength(1)
  }
})

test('Today: suggestions are opt-in, manual work cannot earn credit and disputes reopen checks', async () => {
  const { api, store } = setup()
  const proof = await api('targets', { ...targetBody, kind: 'proof' })
  const def = await api('targets', { ...targetBody, kind: 'definition' })
  const phone = await api('today?device=phone&minutes=15')
  expect(phone.tasks).toEqual([])
  expect(phone.suggestions.map((s: { id: string }) => s.id)).toEqual([def.id])
  expect((await api('today?device=paper&minutes=90')).suggestions).toHaveLength(2)
  await api('today', { action: 'add', title: 'Admin' })
  const manual = (await api('today')).tasks[0]
  await api('today', { action: 'toggle', id: manual.id })
  expect((await api(`targets/${proof.id}/schedule`)).schedule.status).toBe('untested')
  await api('today', { action: 'add', targetId: proof.id })
  const task = async () => (await api('today')).tasks[1]
  const id = (await task()).id
  await api('today', { action: 'toggle', id }, 400)
  store.db.exec("UPDATE tasks SET day='2000-01-01'")
  await api('today', { action: 'carry', id })
  expect((await task()).day).toBe((await api('today')).today)
  const block = {
    id: 'b',
    taskId: id,
    mode: 'practice',
    title: 'Check',
    problem: 'Prove A',
    draft: 'work',
    parent: null,
    parentRevision: null,
  }
  await api('blocks', { ...block, format: 'recall' }, 400)
  await api('blocks', { ...block, format: 'written' })
  store.begin({
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    blockId: 'b',
    turnId: 'one',
    intent: 'message',
    text: 'work',
    revision: 0,
  })
  store.finish('one', 'complete', 'ok')
  expect((await task()).complete).toBe(false)
  store.db.exec("INSERT INTO assessments VALUES('grade','one','one','tutor',1,NULL,NULL,1)")
  store.db
    .prepare(
      "INSERT INTO observations VALUES('obs','one','grade',?,0,'turn:one','correct','independent',NULL,'valid',1)",
    )
    .run(proof.id)
  expect((await task()).complete).toBe(true)
  await api('attempts/one/override', {
    observationId: 'obs',
    outcome: 'unclear',
    reason: 'dispute',
  })
  expect((await task()).complete).toBe(false)
})

test('settings round-trip and exports preserve sections, links and rebuilt history', async () => {
  const { api, store } = setup()
  expect(await api('settings')).toEqual({ studyDayStartHour: 5 })
  expect(await api('settings', { studyDayStartHour: 4 })).toEqual({ studyDayStartHour: 4 })
  expect(await api('settings', { studyDayStartHour: 24 }, 400)).toBeTruthy()
  const t = await api('targets', { ...targetBody, section: 'Chapter 1' })
  await api('sections/targets', { targetId: t.id, section: 'Chapter 3' })
  const u = await api('targets', { ...targetBody, title: 'Second' })
  await api('target-links', {
    fromId: t.id,
    toId: u.id,
    relation: 'prerequisite',
    conditions: 'needs basis',
  })
  await api('blocks', {
    id: 'b',
    mode: 'learn',
    title: 'Recall me',
    problem: 'eigenvalue diagonalizable',
    draft: 'eigenvalue diagonalizable attempt',
  })
  store.begin({
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    blockId: 'b',
    turnId: 'one',
    intent: 'message',
    text: 'eigenvalue diagonalizable attempt',
    revision: 0,
  } as never)
  store.finish('one', 'complete', 'eigenvalue diagonalizable feedback')

  const archive = await api('export')
  const dest = setup()
  await dest.api('import', archive)
  await dest.api('import', archive) // idempotent, including two sections on one target
  const coverage = await dest.api('coverage')
  expect(
    coverage
      .filter((r: { id: string }) => r.id === t.id)
      .map((r: { group: string }) => r.group)
      .sort(),
  ).toEqual(['Chapter 1', 'Chapter 3'])
  expect(await dest.api('target-links')).toHaveLength(1)
  expect(await dest.api('settings')).toEqual({ studyDayStartHour: 4 })
  const destHistory = makeHistory(dest.store.db, dest.store.historyFts)
  expect(
    destHistory.searchHistory({ query: 'eigenvalue diagonalizable' }).hits.length,
  ).toBeGreaterThan(0)
})
