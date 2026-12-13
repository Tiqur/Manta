import { test, expect } from '@playwright/test'
import Fastify from 'fastify'
import serveStatic from '@fastify/static'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerChat } from '../../src/server/chat.ts'
import type { tutorModels } from '../../src/server/runtime.ts'

test('personal composer: Stop, reload, retry and Hint use durable turns only', async ({ page }) => {
  const app = Fastify()
  app.register(serveStatic, { root: resolve('dist') })
  app.get('/api/providers', async () => ({
    catalog: { 'openai-codex': { connected: true, models: ['test'] } },
    login: 'idle',
  }))
  const prompts: string[][] = []
  registerChat(
    app,
    registerStudy(app, mkdtempSync(join(tmpdir(), 'personal-'))),
    { getModel: () => true, checkAuth: async () => true } as unknown as ReturnType<
      typeof tutorModels
    >,
    async (_, chat, signal, emit) => {
      if (chat.scratch) {
        emit('side answer')
        return
      }
      prompts.push(chat.messages.map((m) => m.text))
      if (prompts.length === 1) {
        emit('partial answer')
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      } else emit('saved answer')
    },
  )
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  try {
    await page.goto(url)
    const draft = page.getByLabel('Message tutor')
    await draft.fill('question')
    await draft.press('Enter')
    await expect(page.getByText('partial answer')).toBeVisible()
    await page.getByRole('button', { name: 'Stop' }).click()
    await expect(page.getByText('Turn stopped.')).toBeVisible()
    await page.reload()
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByText('saved answer')).toBeVisible()
    await page.getByTitle('Scratch chat (Ctrl+J)').click()
    await page.getByLabel('Scratch message').fill('private marker')
    await page.getByLabel('Scratch message').press('Enter')
    await expect(page.getByText('side answer')).toBeVisible()
    await page.getByText('Discard').click()
    await draft.fill('hidden work')
    await page.getByRole('button', { name: 'Hint', exact: true }).click()
    await expect(page.getByText('saved answer')).toHaveCount(2)
    await page.reload()
    await expect(draft).toHaveValue('hidden work')
    await expect(page.getByText('saved answer')).toHaveCount(2)
    expect(prompts).toEqual([
      ['question'],
      ['question'],
      ['question', 'saved answer', 'Give me one small hint.'],
    ])
    const workspace = (await app.inject('/api/workspace')).json()
    expect(JSON.stringify(workspace)).not.toContain('private marker')
    expect(workspace.turns).toHaveLength(3)
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})
