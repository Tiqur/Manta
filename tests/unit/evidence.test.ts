import Fastify from 'fastify'
import { test, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerLibrary } from '../../src/server/library.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
})
function setup(dir = mkdtempSync(join(tmpdir(), 'manta-evidence-'))) {
  const app = Fastify(),
    store = registerStudy(app, dir)
  registerLibrary(app, dir, store)
  cleanup.push(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  async function api(url: string, payload?: object, status = 200) {
    const r = await app.inject({ url: '/api/' + url, method: payload ? 'POST' : 'GET', payload })
    expect(r.statusCode, r.body).toBe(status)
    return r.json()
  }
  return { api, app, store, dir }
}
const block = { id: 'b', mode: 'practice', title: 'Test', problem: 'Factor', draft: 'x' }
const send = {
  blockId: 'b',
  turnId: 'one',
  intent: 'message',
  text: 'x',
  revision: 0,
  model: 'mock',
  provider: 'openrouter',
  effort: 'low',
} as const
const target = {
  kind: 'procedure',
  title: 'Factor',
  action: 'Factor quadratic',
  countsWhen: 'Unprompted',
}
test('upgrade v7 with a saved draft, reject invalid targets and preserve work before dispatch', async () => {
  const old = setup()
  await old.api('blocks', block)
  old.store.db.exec(
    'DROP TABLE observations; DROP TABLE assessments; DROP TABLE attempt_work; DROP TABLE attempts; DROP TABLE targets; DROP TABLE assistance_events; PRAGMA user_version=7',
  )
  await old.app.close()
  const { store, api } = setup(old.dir)
  expect(store.db.prepare('PRAGMA user_version').get()?.user_version).toBe(13)
  await api('targets', { ...target, sourcePage: 1 }, 400)
  expect(() => store.begin({ ...send, evidence: { targetIds: ['fake'] } })).toThrow()
  expect((await api('workspace')).active.draft).toBe('x')
  const t = await api('targets', target)
  expect(await api('targets?kind=procedure')).toEqual([t])
  const submission = { ...send, evidence: { targetIds: [t.id] } }
  store.begin(submission)
  expect(await api('blocks/b/attempts')).toMatchObject([
    {
      promptAsShown: 'Factor',
      originalRefs: ['turn:one'],
      assessmentStatus: 'pending',
      intended: [t.id],
    },
  ])
  store.finish('one', 'interrupted')
  store.begin(submission)
  expect(await api('blocks/b/attempts')).toHaveLength(1)
})
test('repairs keep original and help chronology through export and restore', async () => {
  const { store, api, app } = setup()
  await api('blocks', block)
  store.begin(send)
  store.finish('one', 'complete', 'ok')
  await api('blocks/b/assistance', { private: 'secret transcript' })
  store.begin({ ...send, turnId: 'hint', intent: 'hint', revision: 1 })
  store.finish('hint', 'complete', 'help')
  const edit = await app.inject({
    url: '/api/blocks/b',
    method: 'PATCH',
    payload: { action: 'edit', draft: 'y', revision: 2 },
  })
  expect(edit.statusCode).toBe(200)
  store.begin({ ...send, text: 'y', turnId: 'two', revision: 3, evidence: { repairOf: 'one' } })
  store.finish('two', 'complete', 'ok')
  const [a] = await api('blocks/b/attempts')
  expect(a.revisions).toEqual([['turn:one'], ['turn:two']])
  expect(a.helpRefs).toEqual([])
  expect(a.steps[1].helpRefs).toEqual([expect.stringMatching(/^scratch:/), 'turn:hint'])
  const t = await api('targets', target)
  store.db.exec(`INSERT INTO assessments VALUES('grade','one','two','tutor',1,NULL,NULL,1);
 UPDATE attempts SET assessmentStatus='assessed';`)
  store.db
    .prepare(
      "INSERT INTO observations VALUES('obs','one','grade',?,0,'turn:one','partial','independent','execution','sign',1)",
    )
    .run(t.id)
  const archive = await api('export')
  expect(JSON.stringify(archive)).not.toContain('secret transcript')
  const dest = setup()
  await dest.api('import', archive)
  await dest.api('import', archive)
  expect(await dest.api('blocks/b/attempts')).toEqual(await api('blocks/b/attempts'))
})
