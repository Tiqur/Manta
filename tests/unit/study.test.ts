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
