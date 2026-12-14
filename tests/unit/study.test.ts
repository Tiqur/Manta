import { test, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import Fastify from 'fastify'
import { registerStudy } from '../../src/server/study-store.ts'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'manta-study-'))
  function start() {
    const server = Fastify()
    registerStudy(server, dir)
    return server
  }
  let app = start()
  return {
    async restart() {
      await app.close()
      app = start()
    },
    async close() {
      await app.close()
      rmSync(dir, { recursive: true })
    },
    async call(url: string, payload?: object, status = 200) {
      const response = await app.inject({
        url: '/api/' + url,
        method: !payload ? 'GET' : url.startsWith('blocks/') ? 'PATCH' : 'POST',
        payload,
      })
      expect(response.statusCode, response.body).toBe(status)
      return response.json()
    },
  }
}
const first = { id: 'a', problem: '', title: 'Study session', mode: 'learn', draft: 'proof' }
test('restart preserves drafts; stale writes and duplicate creation cannot switch blocks', async ({
  onTestFinished,
}) => {
  const f = fixture()
  onTestFinished(() => f.close())
  const { call } = f
  expect((await call('workspace')).blocks).toEqual([])
  await call('blocks', first)
  await call('blocks/a', { revision: 0, action: 'edit', draft: '∀ x\n  step 2' })
  await f.restart()
  expect((await call('workspace')).active.draft).toBe('∀ x\n  step 2')
  expect(
    (await call('blocks/a', { revision: 0, action: 'edit', draft: 'stale' }, 409)).current.revision,
  ).toBe(1)
  await call('blocks', { ...first, id: 'b' })
  expect((await call('blocks', first)).status).toBe('paused')
  await call('blocks', { ...first, draft: 'other' }, 409)
  expect((await call('workspace')).activeId).toBe('b')
  await call('blocks/a', { action: 'resume', revision: 2 })
  expect((await call('blocks/b')).status).toBe('paused')
  await call('blocks/a', { action: 'finish', revision: 3 })
  await call('blocks/a', { action: 'resume', revision: 4 }, 409)
  expect((await call('blocks/a')).turns).toEqual([])
})
test('workspace study queue groups active, paused and finished study blocks', async ({
  onTestFinished,
}) => {
  const f = fixture()
  onTestFinished(() => f.close())
  const { call } = f
  await call('blocks', first)
  await call('blocks', {
    id: 'skill',
    title: 'Factor limits',
    mode: 'learn',
    problem: 'Factor the expression.',
    cardKind: 'lesson',
    parent: 'a',
    parentRevision: 0,
  })
  let workspace = await call('workspace')
  expect(workspace.studyQueue).toMatchObject([
    { blockId: 'skill', parentId: 'a', kind: 'lesson', title: 'Factor limits', status: 'active' },
  ])
  await call('blocks/skill', { revision: 0, action: 'pause' })
  workspace = await call('workspace')
  expect(workspace.studyQueue).toMatchObject([{ blockId: 'skill', status: 'paused' }])
  await call('blocks/skill', { revision: 1, action: 'resume' })
  await call('blocks/skill', { revision: 2, action: 'finish' })
  workspace = await call('workspace')
  expect(workspace.studyQueue).toMatchObject([
    { blockId: 'skill', status: 'finished', title: 'Factor limits' },
  ])
  expect(workspace.studyQueue[0].elapsedMs).toBeGreaterThanOrEqual(0)
})

test('lost acknowledgments do not duplicate a park or restore into an existing draft', async ({
  onTestFinished,
}) => {
  const f = fixture()
  onTestFinished(() => f.close())
  const { call } = f
  await call('blocks', first)
  const park = { id: 'q', blockId: 'a', revision: 0 },
    restore = { blockId: 'b', revision: 0 }
  await call('parked', park)
  await f.restart()
  expect((await call('parked', park)).parked).toHaveLength(1)
  await call('blocks', { ...first, id: 'b', draft: 'existing' })
  await call('parked', { ...park, blockId: 'b' }, 409)
  await call('parked/q/restore', restore)
  await f.restart()
  expect(await call('parked/q/restore', restore)).toMatchObject({
    active: { draft: 'existing\nproof', revision: 1 },
    parked: [],
  })
  await call('parked/q/restore', { ...restore, blockId: 'a' }, 409)
  expect((await call('blocks/a')).draft).toBe('')
})
test('heartbeat checkpoints session elapsed once across tabs and caps long gaps', async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'manta-heartbeat-'))
  let nowMs = 1_000_000
  let app = Fastify()
  registerStudy(app, dir, () => nowMs)
  onTestFinished(async () => {
    await app.close()
    rmSync(dir, { recursive: true })
  })
  const call = async (method: string, url: string, payload?: object) => {
    const response = await app.inject({ method, url: '/api/' + url, payload })
    expect(response.statusCode, response.body).toBe(200)
    return response.json()
  }
  const heartbeat = () => call('POST', 'blocks/a/heartbeat', {})
  await call('POST', 'blocks', first)
  expect(await heartbeat()).toMatchObject({ elapsedMs: 0, activeSince: nowMs, revision: 0 })
  nowMs += 10_000
  expect((await heartbeat()).elapsedMs).toBe(10_000)
  nowMs += 5_000
  // A second tab shares the same cursor instead of counting the interval again.
  expect((await heartbeat()).elapsedMs).toBe(15_000)
  nowMs += 3_600_000
  expect((await heartbeat()).elapsedMs).toBe(30_000)
  expect(await call('PATCH', 'blocks/a', { revision: 0, action: 'pause' })).toMatchObject({
    activeSince: null,
    elapsedMs: 30_000,
  })
  nowMs += 10_000
  expect(await heartbeat()).toMatchObject({ activeSince: null, elapsedMs: 30_000 })
  expect(await call('PATCH', 'blocks/a', { revision: 1, action: 'resume' })).toMatchObject({
    activeSince: nowMs,
    revision: 2,
  })
  nowMs += 7_000
  expect(await heartbeat()).toMatchObject({ elapsedMs: 37_000, revision: 2 })
  await app.close()
  app = Fastify()
  registerStudy(app, dir, () => nowMs)
  expect((await call('GET', 'workspace')).active.activeSince).toBeNull()
  nowMs += 60_000
  expect((await heartbeat()).elapsedMs).toBe(37_000)
})
