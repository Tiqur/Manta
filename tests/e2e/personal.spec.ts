import { test, expect } from '@playwright/test'
import Fastify from 'fastify'
import serveStatic from '@fastify/static'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerChat } from '../../src/server/chat.ts'
import { registerLibrary } from '../../src/server/library.ts'
import type { tutorModels } from '../../src/server/runtime.ts'

async function setup() {
  const app = Fastify()
  app.register(serveStatic, { root: resolve('dist') })
  app.get('/api/providers', async () => ({
    catalog: { 'openai-codex': { connected: true, models: ['test'] } },
    login: 'idle',
  }))
  const prompts: string[][] = []
  const dir = mkdtempSync(join(tmpdir(), 'personal-'))
  const store = registerStudy(app, dir)
  const lib = registerLibrary(app, dir, store)
  let grading: { targetId: string; turnId: string } | undefined
  registerChat(
    app,
    store,
    { getModel: () => true, checkAuth: async () => true } as unknown as ReturnType<
      typeof tutorModels
    >,
    async (_, chat, signal, emit, summary, onVisual, toolKit) => {
      if (chat.scratch) {
        emit('side answer')
        return
      }
      prompts.push(chat.messages.map((m) => m.text))
      const last = chat.messages.at(-1)?.text ?? ''
      if (last === 'start topology lesson') {
        if (!toolKit?.offerStudyCard) throw Error('Study card offer not enabled')
        summary('Provider-supplied study planning summary')
        toolKit.onArtifact?.({ type: 'study-card', kind: 'lesson', topic: 'Topology' })
        emit('Open the card to start.')
        return
      }
      if (last === 'show thinking') {
        summary('Provider-supplied thinking preview')
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
        return
      }
      if (grading && toolKit?.assessment) {
        await toolKit.assessment.execute('grade', {
          observations: [
            {
              targetId: grading.targetId,
              sourceRef: `turn:${grading.turnId}`,
              outcome: 'partial',
              help: 'unknown',
              reason: 'Missing justification',
            },
          ],
        })
        emit('Here is my assessment.')
        return
      }
      if (last.includes('stop-visual')) {
        emit('working')
        onVisual?.({
          version: 1,
          kind: 'eigen',
          matrix: [2, 1, 1, 2],
          angleDeg: 18,
          question: 'Find a direction where the arrows line up.',
        })
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
        return
      }
      if (last.includes('eigenvector')) {
        emit('Rotate v and watch Av. ')
        onVisual?.({ bogus: true } as never)
        onVisual?.({
          version: 1,
          kind: 'eigen',
          matrix: [2, 1, 1, 2],
          angleDeg: 18,
          question: 'Find a direction where the arrows line up.',
        })
        emit('A direction where Av stays parallel is special.')
        return
      }
      if (last.includes('search my notes')) {
        const found = toolKit!.searchFiles({ query: 'diagonalization' })
        toolKit!.onArtifact?.({ type: 'search', query: 'diagonalization', hits: found.hits })
        emit('I found it in your notes.')
        return
      }
      if (prompts.length === 1 && chat.messages.at(-1)?.text === 'question') {
        emit('partial answer')
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      } else emit('saved answer')
    },
    lib,
  )
  return {
    app,
    prompts,
    grade: (input: typeof grading) => {
      grading = input
    },
    url: await app.listen({ host: '127.0.0.1', port: 0 }),
  }
}

test('detour records help before feedback and queues work without replacing the draft', async ({
  page,
}) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    const draft = page.getByLabel('Message tutor')
    await draft.fill('unfinished step')
    await expect(page.getByText('Draft saved')).toBeVisible()
    const workspace = async () => (await app.inject('/api/workspace')).json()
    const { active } = await workspace()
    await page.getByRole('button', { name: 'Detour', exact: true }).click()
    await page.getByText('Start 5-minute detour').click()
    await expect(page.getByLabel('Detour message')).toBeVisible()
    await page.reload()
    await expect(draft).toHaveValue('unfinished step')
    const dialog = page.getByRole('dialog', { name: 'Prerequisite detour' })
    await dialog.getByLabel('Detour message').fill('Explain the lemma')
    await dialog.getByText('Send', { exact: true }).click()
    await expect(dialog.getByText('side answer')).toBeVisible()
    expect((await workspace()).active.assistanceUsed).toBe(1)
    await dialog.getByText('Escalate prerequisite').click()
    await expect(dialog).toBeHidden()
    const result = await workspace()
    expect(result.active).toMatchObject({ id: active.id, draft: 'unfinished step' })
    expect(result.blocks).toContainEqual(expect.objectContaining({ status: 'paused' }))
  } finally {
    await app.close()
  }
})

test('correct a grade and inspect the old verdict after reload', async ({ page }) => {
  const { app, grade, url } = await setup()
  try {
    const target = await app.inject({
      method: 'POST',
      url: '/api/targets',
      payload: {
        kind: 'proof',
        title: 'Justify a cancellation',
        action: 'Write the justification',
        countsWhen: 'Justifies cancellation',
      },
    })
    const targetId = target.json().id as string
    await page.route('**/api/chat', (route) => {
      grade({ targetId, turnId: route.request().postDataJSON().turnId })
      return route.continue()
    })
    await page.goto(url)
    await page.getByLabel('Assess this submission').selectOption(targetId)
    const draft = page.getByLabel('Message tutor')
    await draft.fill('The factor is nonzero, so cancellation is valid.')
    await draft.press('Enter')
    await page
      .getByText('Justify a cancellation · partial · help uncertain', { exact: true })
      .click()
    await page.getByRole('button', { name: 'Correct or dispute' }).click()
    await page.getByLabel('Verdict').selectOption('correct')
    await page
      .getByLabel('Reason', { exact: true })
      .fill('The work explicitly states the factor is nonzero.')
    await page.getByRole('button', { name: 'Save verdict' }).click()
    const updated = page.getByText('Justify a cancellation · correct · help uncertain', {
      exact: true,
    })
    await expect(updated).toBeVisible()
    await page.reload()
    await updated.click()
    await page.getByRole('button', { name: 'Grading history' }).click()
    await expect(page.getByText('partial: Missing justification')).toBeVisible()
    await expect(page.getByText('The factor is nonzero, so cancellation is valid.')).toBeVisible()
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('personal composer: Stop, reload, retry and Hint use durable turns only', async ({ page }) => {
  const { app, prompts, url } = await setup()
  try {
    await page.goto(url)
    const draft = page.getByLabel('Message tutor')
    await draft.fill('question')
    await draft.press('Enter')
    await expect(page.getByText('partial answer')).toBeVisible()
    await expect(draft).toBeFocused()
    await draft.fill('next message')
    await draft.press('Enter')
    await expect(page.getByText('partial answer')).toBeVisible()
    await page.getByRole('button', { name: 'Stop' }).click()
    await expect(page.getByText('Turn stopped.')).toBeVisible()
    await expect(draft).toBeFocused()
    await expect(draft).toHaveValue('next message')
    await expect(page.getByText('Draft saved')).toBeVisible()
    await page.reload()
    await expect(draft).toHaveValue('next message')
    await draft.fill('')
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

test('streamed thinking is animated and collapsed until opened', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    await page.getByLabel('Message tutor').fill('show thinking')
    await page.getByLabel('Message tutor').press('Enter')
    const thinking = page.locator('summary.thinking')
    const trace = page.getByText('Provider-supplied thinking preview')
    await expect(thinking).toBeVisible()
    await expect(trace).toBeHidden()
    await thinking.click()
    await expect(trace).toBeVisible()
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('tutor can offer a study card and thinking can reopen after reload', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('start topology lesson')
    await composer.press('Enter')
    const offer = page.getByRole('article', { name: 'Suggested lesson: Topology' })
    await expect(offer.getByRole('button', { name: 'Start lesson' })).toBeEnabled()
    await page.reload()
    await page.getByText('Thinking details', { exact: true }).click()
    await expect(page.getByText('Provider-supplied study planning summary')).toBeVisible()
    await offer.getByRole('button', { name: 'Start lesson' }).click()
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
    await expect(offer).toHaveCount(0)
    await expect
      .poll(() =>
        page.locator('.activeStudyCard').evaluate((block) => {
          const pane = block.closest('main')!.getBoundingClientRect()
          const rect = block.getBoundingClientRect()
          return Math.abs(rect.top - pane.top - 16) < 3 && rect.height > pane.height * 0.85
        }),
      )
      .toBe(true)
    await page.getByRole('button', { name: 'Finish', exact: true }).click()
    await expect(page.getByRole('article', { name: 'lesson: Topology' })).toContainText('finished')
    await expect(offer).toHaveCount(0)
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('empty chat hides problem controls until there is work', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    const draft = page.getByLabel('Message tutor')
    await draft.fill('temporary')
    await expect(page.getByText('Draft saved')).toBeVisible()
    await draft.fill('')
    await expect
      .poll(async () => (await (await app.inject('/api/workspace')).json()).active?.draft)
      .toBe('')
    await expect(page.getByText('Draft saved')).toHaveCount(0)
    await page.reload()
    await expect(page.getByRole('button', { name: 'Hint', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Detour', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Finish', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Park question' })).toHaveCount(0)
    await expect(page.getByText(/Session elapsed/)).toHaveCount(0)
    await draft.fill('real work')
    await expect(page.getByRole('button', { name: 'Park question' })).toBeVisible()
  } finally {
    await app.close()
  }
})

test('recovery: autosave, switch, park, finish, view and two-tab conflict', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    const draft = page.getByLabel('Message tutor')
    await draft.fill('first draft')
    await expect(page.getByText('Draft saved')).toBeVisible()
    await page.reload()
    await expect(draft).toHaveValue('first draft')
    await expect(page.getByText(/Session elapsed/)).toBeVisible()

    await page.getByRole('button', { name: 'New session' }).click()
    await expect(draft).toHaveValue('')
    await draft.fill('second draft')
    await expect(page.getByText('Draft saved')).toBeVisible()
    await page.getByRole('button', { name: /paused/ }).click()
    await expect(draft).toHaveValue('first draft')

    await page.getByRole('button', { name: 'Park question' }).click()
    await expect(draft).toHaveValue('')
    await page.getByRole('button', { name: /Parked/ }).click()
    await page.getByRole('button', { name: 'first draft' }).click()
    await expect(draft).toHaveValue('first draft')

    await page.getByRole('button', { name: 'Finish' }).click()
    await expect(page.getByRole('button', { name: 'Study session · finished' })).toBeVisible()
    await expect(draft).toBeDisabled()
    await page.getByRole('button', { name: 'Back to Today' }).click()
    await draft.fill('block three')
    await expect(page.getByText('Draft saved')).toBeVisible()

    await page.getByRole('button', { name: /finished/ }).click()
    await expect(page.getByRole('button', { name: 'Back to Today' })).toBeVisible()
    await page.getByRole('button', { name: 'Back to Today' }).click()
    await expect(draft).toHaveValue('block three')

    const other = await page.context().newPage()
    await other.goto(url)
    const otherDraft = other.getByLabel('Message tutor')
    await expect(otherDraft).toHaveValue('block three')
    await draft.fill('tab one text')
    await expect(page.getByText('Draft saved')).toBeVisible()
    await otherDraft.fill('tab two text')
    await expect(other.getByText(/changed in another tab/)).toBeVisible()
    await expect(otherDraft).toHaveValue('tab two text')
    await page.reload()
    await expect(draft).toHaveValue('tab one text')

    await page.getByTitle('Scratch chat (Ctrl+J)').click()
    await page.getByLabel('Scratch message').fill('scratch-only marker')
    await page.getByLabel('Scratch message').press('Enter')
    await expect(page.getByText('side answer')).toBeVisible()
    await page.getByText('Discard').click()
    await page.reload()
    const workspace = (await app.inject('/api/workspace')).json()
    expect(JSON.stringify(workspace)).not.toContain('scratch-only marker')

    await page.goto(url + '/?demo')
    const demoDraft = page.getByLabel('Message tutor')
    await demoDraft.fill('demo only question')
    await demoDraft.press('Enter')
    await expect(page.getByText('saved answer')).toBeVisible()
    const afterDemo = (await app.inject('/api/workspace')).json()
    expect(JSON.stringify(afterDemo)).not.toContain('demo only question')
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('visualize: eigen visual persists, resets, attaches values; Stop leaves no orphan', async ({
  page,
}) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    const draft = page.getByLabel('Message tutor')
    const slider = page.getByLabel('Vector angle')
    await draft.fill('What makes a vector an eigenvector?')
    await draft.press('Enter')
    await expect(slider).toBeVisible()
    await expect(page.getByText('Find a direction where the arrows line up.')).toBeVisible()
    await expect(page.getByText(/special/)).toBeVisible()
    await slider.fill('45')
    await expect(page.getByText(/Av ∥ v/)).toBeVisible()
    await page.getByRole('button', { name: 'Ask about these values' }).click()
    await expect(draft).toHaveValue(/\[visual: θ=45°/)
    await page.getByRole('button', { name: 'Reset' }).click()
    await expect(page.getByText('θ = 18°')).toBeVisible()
    await page.reload()
    await expect(slider).toBeVisible()
    await expect(page.getByText('θ = 18°')).toBeVisible()

    await draft.fill('eigenvector stop-visual')
    await draft.press('Enter')
    await expect(slider).toHaveCount(2)
    await page.getByRole('button', { name: 'Stop' }).click()
    await expect(page.getByText('Turn stopped.')).toBeVisible()
    await expect(slider).toHaveCount(1)
    const turns = (await app.inject('/api/workspace')).json().turns
    expect(turns[0].visuals).toEqual([
      {
        version: 1,
        kind: 'eigen',
        matrix: [2, 1, 1, 2],
        angleDeg: 18,
        question: 'Find a direction where the arrows line up.',
      },
    ])
    expect(turns[1]).toMatchObject({ status: 'stopped', tutorText: null })
    expect(turns[1].visuals).toBeUndefined()
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('Today saves the draft and starts a private focused recall check', async ({ page }) => {
  const { app, url } = await setup()
  try {
    const target = await app.inject({
      method: 'POST',
      url: '/api/targets',
      payload: {
        kind: 'definition',
        title: 'Continuity',
        action: 'State definition',
        countsWhen: 'Includes every quantifier',
      },
    })
    expect(target.statusCode).toBe(200)
    const task = await app.inject({
      method: 'POST',
      url: '/api/today',
      payload: { action: 'add', targetId: target.json().id },
    })
    expect(task.statusCode).toBe(200)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('Add review limits to my to-do list')
    await composer.press('Enter')
    await expect(page.getByRole('checkbox', { name: 'review limits' })).toBeVisible()
    await expect(composer).toHaveValue('')
    await page.getByLabel('Message tutor').fill('keep my draft')
    await expect(page.getByText('Draft saved')).toBeVisible()
    const planner = page.getByLabel('Today planner')
    await expect(planner).toBeVisible()
    await expect(page.getByRole('button', { name: /^(Plan|Collapse Today)$/ })).toHaveCount(0)
    const workspace = (await page.locator('.workspaceBody').boundingBox())!
    const column = (await page.locator('footer .column').boundingBox())!
    const list = (await planner.boundingBox())!
    expect(
      Math.abs(column.x + column.width / 2 - (workspace.x + workspace.width / 2)),
    ).toBeLessThan(1)
    expect(list.x).toBeGreaterThanOrEqual(column.x + column.width)
    await expect(planner.getByRole('textbox')).toHaveCount(0)
    await expect(planner.getByText('Learner profile')).toHaveCount(0)
    await planner.getByRole('button', { name: 'Quick Check' }).click()
    await expect(page.getByText(/State Continuity from memory/)).toBeVisible()
    await expect(page.getByText('Includes every quantifier')).toHaveCount(0)
    await page.getByRole('button', { name: /paused/ }).click()
    await expect(page.getByLabel('Message tutor')).toHaveValue('keep my draft')
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('lesson and problem study cards return to the main draft and reopen after reload', async ({
  page,
}) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('Plan my session')
    await composer.press('Enter')
    await expect(page.getByText('saved answer', { exact: true })).toBeVisible()
    await composer.fill('main draft')
    await page.getByText('Draft saved').waitFor()
    await page.getByRole('button', { name: 'Start lesson', exact: true }).click()
    await page.getByLabel('Lesson topic').fill('Compactness')
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect(composer).toHaveValue('')
    await expect(page.getByRole('region', { name: 'Orchestrator chat' })).toContainText(
      'saved answer',
    )
    await expect(page.locator('.orchestratorContext + .activeStudyCard')).toContainText(
      'Compactness',
    )
    await expect(page).toHaveURL(url + '/')
    await composer.fill('lesson draft')
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    const lesson = page.getByRole('article', { name: 'lesson: Compactness' })
    await expect(lesson).toBeVisible()
    await expect(composer).toHaveValue('main draft')
    await page.reload()
    await lesson.getByRole('button', { name: 'Resume' }).click()
    await expect(composer).toHaveValue('lesson draft')
    await page.getByRole('button', { name: 'Finish', exact: true }).click()
    await expect(lesson).toContainText('finished')
    await page.getByRole('button', { name: 'Start problem', exact: true }).click()
    await page.getByLabel('Problem statement').fill('Prove uniqueness of limits')
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await page.getByRole('button', { name: 'Finish', exact: true }).click()
    await expect(composer).toHaveValue('main draft')
    await page
      .getByRole('article', { name: 'problem: Prove uniqueness of limits' })
      .getByRole('button', { name: 'Open' })
      .click()
    await expect(page.getByRole('button', { name: 'Collapse', exact: true })).toBeVisible()
    await expect(page.locator('.inlineCardTranscript')).toContainText('No messages')
    await expect(page.getByText('Prove uniqueness of limits', { exact: true })).toHaveCount(1)
    await expect(composer).toHaveValue('main draft')
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('narrow screens show Today as a popup without shifting the chat', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await app.inject({
      method: 'POST',
      url: '/api/today',
      payload: { action: 'add', title: 'review limits' },
    })
    await page.setViewportSize({ width: 480, height: 800 })
    await page.goto(url)
    const planner = page.getByLabel('Today planner')
    const toggle = page.getByRole('button', { name: "Today's tasks" })
    await expect(toggle).toBeVisible()
    await expect(planner).toBeHidden()
    const column = (await page.locator('footer .column').boundingBox())!
    await toggle.click()
    await expect(planner).toBeVisible()
    const box = (await planner.boundingBox())!
    expect(box.x + box.width).toBeGreaterThan(480 - 20)
    expect(box.y).toBeLessThan(120)
    const shifted = (await page.locator('footer .column').boundingBox())!
    expect(shifted.x).toBeCloseTo(column.x, 0)
    expect(shifted.width).toBeCloseTo(column.width, 0)
    await expect(page.getByRole('button', { name: 'Close Today' })).toBeVisible()
    await page.getByRole('button', { name: 'Close Today' }).click()
    await expect(planner).toBeHidden()
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('relay button opens the relay drawer, not Settings', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    await page.getByRole('button', { name: /Relay/ }).click()
    await expect(page.getByRole('dialog', { name: 'Relay' })).toBeVisible()
    await expect(page.getByText(/is not configured on this server/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeDisabled()
    await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Relay' })).toHaveCount(0)
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('coverage: course panel lists targets by section with untested status', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await app.inject({
      method: 'POST',
      url: '/api/courses',
      payload: { id: 'c9', title: 'Coverage Course' },
    })
    await app.inject({
      method: 'POST',
      url: '/api/targets',
      payload: {
        kind: 'procedure',
        title: 'Diagonalize a matrix',
        action: 'Diagonalize',
        countsWhen: 'Independent written work',
        courseId: 'c9',
        section: 'Chapter 3',
      },
    })
    await page.goto(url)
    await page.getByRole('button', { name: 'Courses' }).click()
    await page.getByRole('button', { name: /Coverage Course/ }).click()
    await expect(page.getByRole('heading', { name: 'Coverage' })).toBeVisible()
    await expect(page.getByText('Chapter 3')).toBeVisible()
    await expect(page.getByText(/Diagonalize a matrix · procedure · Untested/)).toBeVisible()
    await page.getByLabel('Coverage grouping').selectOption('type')
    await expect(
      page.getByRole('dialog', { name: 'Courses' }).getByText('procedure', { exact: true }),
    ).toBeVisible()
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('library: upload in Courses, tutor citation opens the document viewer', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    await page.getByRole('button', { name: 'Courses' }).click()
    await page.getByLabel('Course title').fill('Linear Algebra')
    await page.getByRole('button', { name: 'Add course' }).click()
    await page
      .locator('label.file', { hasText: 'Add material' })
      .locator('input[type=file]')
      .setInputFiles({
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(
          'Diagonalization and eigenvectors\nA matrix is diagonalizable when it has a basis of eigenvectors.',
        ),
      })
    await expect(page.getByText('notes.txt')).toBeVisible()
    await page.keyboard.press('Escape')
    const draft = page.getByLabel('Message tutor')
    await draft.fill('search my notes for diagonalization')
    await draft.press('Enter')
    await expect(page.getByText(/Searched “diagonalization”/)).toBeVisible()
    await page.getByText(/Searched “diagonalization”/).click()
    await page.getByRole('button', { name: /notes\.txt p\.1/ }).click()
    await expect(page.getByText(/Diagonalization and eigenvectors/)).toBeVisible()
    await page.keyboard.press('Escape')
    await page.reload()
    await expect(page.getByText(/Searched “diagonalization”/)).toBeVisible()
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})
