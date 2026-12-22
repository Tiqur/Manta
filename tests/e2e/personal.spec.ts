import { test, expect } from '@playwright/test'
import { createCanvas } from '@napi-rs/canvas'
import Fastify from 'fastify'
import serveStatic from '@fastify/static'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerChat } from '../../src/server/chat.ts'
import { registerLibrary } from '../../src/server/library.ts'
import { registerRelay } from '../../src/server/relay.ts'
import { registerSessions, type NarrativeCompileInput } from '../../src/server/sessions.ts'
import { allSchedules } from '../../src/server/reviews.ts'
import { blankEvent } from '../../src/shared/course-plan.ts'
import type { tutor, tutorModels } from '../../src/server/runtime.ts'
import type { Convert } from '../../src/server/transcribe.ts'

async function setup(holdVisual?: Promise<void>, options: {
  planFromCoverage?: boolean
  holdCompile?: Promise<void>
  holdCompileOn?: number
  holdPlan?: Promise<void>
  holdPlanCall?: number
  compileFailCount?: number
  structuredCompile?: boolean
  analyze?:(prompt:string)=>string|Promise<string>
  convert?: Convert
  carryover?: import('../../src/shared/chat.ts').CardOffer
} = {}) {
  const app = Fastify()
  app.register(serveStatic, { root: resolve('dist') })
  app.get('/api/providers', async () => ({
    catalog: {
      'openai-codex': { connected: true, models: ['test'] },
      openrouter: { connected: false, models: [] },
    },
    login: 'idle',
  }))
  const prompts: string[][] = []
  const imageCounts: number[] = []
  const modelsSeen: { provider: string; model: string; effort: string; topic: string; scratch: boolean }[] = []
  const compileCalls: NarrativeCompileInput[] = []
  const planSessions: { minutes?: number; energy?: 'fresh' | 'tired' }[] = []
  const planningInputs: string[] = []
  const planningToolNames: (string[] | undefined)[] = []
  let planCallCount = 0
  const dir = mkdtempSync(join(tmpdir(), 'personal-'))
  const store = registerStudy(app, dir)
  const lib = registerLibrary(app, dir, store, options.convert,async(_,prompt)=>{
    if(options.analyze)return options.analyze(prompt)
    const {file,page}=JSON.parse(prompt.split('\n').at(-1)!).pages[0]
    return JSON.stringify({brief:'Proposed brief',style:'Unknown',refs:[{file,page}],targets:[],events:[]})
  })
  let grading:
    | {
        targetId: string
        turnId: string
        outcome?: 'correct' | 'partial' | 'missed' | 'unclear'
        help?: 'independent' | 'assisted' | 'unknown'
        failureMode?: string
        reason?: string
      }
    | undefined
  registerRelay(app, dir, store)
  const models = {
    getModel: () => ({
      id: 'test',
      input: ['text', 'image'],
      contextWindow: 32000,
      maxTokens: 4096,
    }),
    checkAuth: async () => true,
  } as unknown as ReturnType<typeof tutorModels>
  const runTutor: typeof tutor = async (
    _,
    chat,
    signal,
    emit,
    summary,
    onVisual,
    toolKit,
    _images,
    _notebook,
    _ids,
    diagnostics,
    _uploaded,
    onPlanStep,
  ) => {
      modelsSeen.push({
        provider: chat.provider,
        model: chat.model,
        effort: chat.effort,
        topic: chat.topic,
        scratch: !!chat.scratch,
      })
      if (!chat.scratch) planningToolNames.push(toolKit?.planningTools?.map((tool) => tool.name))
      if (chat.scratch) {
        emit('side answer')
        return
      }
      prompts.push(chat.messages.map((m) => m.text))
      imageCounts.push(_images?.length ?? 0)
      const last = chat.messages.at(-1)?.text ?? ''
      if(last==='That homework required a construction.'){
        const section=(await app.inject('/api/courses/la/curriculum')).json().topics[0].id
        await toolKit!.suggestSkill!.execute('suggest',{courseId:'la',section,title:'Construct a complement',kind:'problem_family',reason:'Homework asked for a construction.',countsWhen:'Give a direct sum and prove both conditions.'})
        emit('A fresh construction would test that separately.')
        return
      }
      if (last === 'Should I prioritize algebra?') {
        if(!toolKit?.discussing || toolKit.offerStudyCard || toolKit.offerTask || !toolKit.planningTools) throw Error('Wrong planning kit')
        emit('Let’s discuss priorities.')
        return
      }
      if (last.startsWith('Plan my session') && toolKit?.planSession) {
        planSessions.push(toolKit.planSession)
        planningInputs.push(toolKit.dossier ?? '')
        if (options.planFromCoverage) {
          const tool = toolKit.planningTools!.find(t => t.name === 'list_course_coverage')!
          const data = await tool.execute('coverage', {courseId:'algebra'})
          const first = JSON.parse((data.content[0] as {text:string}).text).courses[0].priorityTargets[0]
          const offer = {type:'task-offer' as const, tasks:[{title:first.title, targetId:first.targetId, mode:'first-pass' as const, reason:first.why}]}
          toolKit.offerTask?.(offer)
          toolKit.onArtifact?.(offer)
          const card = {type:'study-card' as const, kind:'lesson' as const, topic:first.title, courseId:'algebra', targetIds:[first.targetId]}
          toolKit.offerStudyCard?.(card)
          toolKit.onArtifact?.(card)
          emit(`### Diagnosis\n${first.why}\n\n### Step 1\n${first.title}`)
          return
        }
        planCallCount++
        const started = Date.now()
        const describer = toolKit.planStepDescriber
        const emitStep = (id: string, toolName: string, args: Record<string, unknown>, running: boolean, detail?: string) => {
          const label = describer?.label(toolName, args) ?? toolName
          onPlanStep?.({
            id,
            kind: 'tool',
            toolName,
            label,
            ...(detail ? { detail } : {}),
            status: running ? 'running' : 'done',
            startedAt: started,
            ...(running ? {} : { endedAt: Math.max(started, Date.now()) }),
          })
        }
        const planSteps: [string, string, Record<string, unknown>, string][] = [
          ['coverage', 'list_course_coverage', {}, '2 courses · 6 targets · 2 due'],
          ['recent', 'get_recent_sessions', { limit: 5 }, '2 sessions'],
          ['target', 'get_target_history', {}, '1 attempt · last fail: recognition'],
          ['pdf', 'search_files', { query: 'eigenvalue' }, '1 hit'],
        ]
        emitStep(planSteps[0][0], planSteps[0][1], planSteps[0][2], true)
        if (options.holdPlan && planCallCount === (options.holdPlanCall ?? 0)) {
          await options.holdPlan
        }
        for (const [id, toolName, args, detail] of planSteps) {
          if (id !== planSteps[0][0]) emitStep(id, toolName, args, true)
          emitStep(id, toolName, args, false, detail)
        }
        emitStep('offer', 'offer_task', {}, true)
        const plan = {
          type: 'task-offer' as const,
          planTitle: 'Today plan',
          tasks: [
            { title: 'Review eigenvalues', groupTitle: 'Phase 1 · Warmup', reason: 'Due review' },
            { title: 'Prove diagonalizability', groupTitle: 'Phase 2 · Proof', reason: 'Build on the criterion' },
          ],
        }
        toolKit.offerTask?.(plan)
        toolKit.onArtifact?.(plan)
        emitStep('offer', 'offer_task', {}, false, '2 tasks proposed')
        emitStep('card', 'offer_study_card', {}, true)
        if (options.carryover) toolKit.offerStudyCard?.(options.carryover)
        toolKit.onArtifact?.(options.carryover ?? { type: 'study-card', kind: 'lesson', topic: 'Eigenvalue warmup' })
        emitStep('card', 'offer_study_card', {}, false, 'lesson card ready')
        emit('### Diagnosis\n- Eigenvalue review is due and prior attempts show recognition friction.\n\n### Today\'s strategy & what we\'re deferring\nReview eigenvalues first, then prove diagonalizability; defer longer computations.\n\n### Step 1\nStart with a short eigenvalue warmup.')
        return
      }
      if (last === 'what is in this image') {
        emit('I see a test image.')
        return
      }
      if (last === 'Algebra exam on May 20 covers ideals.') {
        await toolKit!.saveMemory!.execute('remember', { text: last })
        emit('Exam noted.')
        return
      }
      if (last === 'What date is my exam?') {
        emit(toolKit?.dossier?.includes('Exam moved to May 23') ? 'May 23.' : 'Unknown.')
        return
      }
      if (last.startsWith('inspect this response')) {
        diagnostics?.context({ system: 'Fixture instructions', messages: chat.messages, tools: [], images: 0, limit: 32000 })
        diagnostics?.usage({ type: 'usage', input: 300, output: 80, context: 300, limit: 32000, seconds: 2, usd: 0.002, billed: false })
        emit('Response with stats.')
        return
      }
      if (last === 'show a parabola visual') {
        if (!toolKit?.allowGeneratedUi) throw Error('OpenUI tool not enabled outside Guided Tutor')
        toolKit?.onVisualPending?.(true)
        await holdVisual
        onVisual?.({
          version: 1,
          kind: 'openui',
          ui: `root = Stack([title, note, xSlider, readout, reset, ask])
title = MarkDownRenderer("**Explore a parabola**")
note = MarkDownRenderer("Move the slider to see how $f(x)=x^2$ changes.")
$x = [2]
xSlider = Slider("x", "continuous", -5, 5, 0.5, [2], "x value", null, $x)
readout = MarkDownRenderer("$f(" + @Round($x[0], 1) + ") = " + @Round($x[0] * $x[0], 2) + "$")
reset = Button("Reset to 2", @Set($x, [2]), "secondary")
ask = Button("Ask about this value", @ToAssistant("Why does the parabola change?"), "secondary")`,
        })
        emit('Explore the parabola with the slider.')
        return
      }
      if (last.startsWith('Begin the lesson on this block')) {
        if (!toolKit?.adaptiveLesson) throw Error('Missing in-block tutor')
        if (chat.messages.some(m => m.text === 'Factor removable limits')) {
          toolKit.onArtifact?.({ type: 'study-step', kind: 'check', text: 'Factor $x^2-4$.' })
          emit('Start with a difference of squares.')
          return
        }
        if (toolKit?.offerStudyCard) throw Error('Study card offers must not be enabled inside a card')
        if (toolKit?.offerTask) throw Error('Task offers must not be enabled inside a card')
        if (toolKit?.proposeProfileUpdate)
          throw Error('Profile update proposals must not be enabled inside a card')
        toolKit?.onArtifact?.({ type: 'study-card', kind: 'lesson', topic: 'Nested offer should stay hidden' })
        summary('Lesson opener thinking preview')
        emit('Lesson opener: try an open cover of a closed interval.')
        return
      }
      if (last === '(x-2)(x+2)' && toolKit?.adaptiveLesson) {
        if (!chat.messages.some(m => m.text.includes('Factor $x^2-4$.'))) throw Error('Missing previous question')
        toolKit.onArtifact?.({ type: 'study-step', kind: 'problem', text: 'Evaluate the limit at two.' })
        emit('Correct. Now apply it.')
        return
      }
      if (last === 'four' && toolKit?.adaptiveLesson) {
        toolKit.onArtifact?.({ type: 'study-step', kind: 'wrap', text: 'Factoring and cancellation covered.' })
        emit('Finish or try another.')
        return
      }
      if (last.startsWith('Debrief the study block')) {
        if (chat.messages.some((m) => m.text.includes('"title":"Compactness"'))) {
          if (!toolKit?.offerStudyCard) throw Error('Follow-up card tool not enabled')
          toolKit.onArtifact?.({ type: 'study-card', kind: 'problem', topic: 'Compactness follow-up' })
        }
        emit('Study debrief received.')
        return
      }
      if (last === 'remember that I prefer examples') {
        if (!toolKit?.proposeProfileUpdate) throw Error('Profile update tool not enabled')
        const offer = {
          type: 'profile-offer' as const,
          scope: '*',
          scopeTitle: 'Global',
          note: 'Prefers concrete examples first.',
        }
        toolKit.proposeProfileUpdate(offer)
        toolKit.onArtifact?.(offer)
        emit('I can remember that as a profile hypothesis.')
        return
      }
      if (last === 'add 10 tasks to test') {
        if (!toolKit?.offerTask) throw Error('Task offer tool not enabled')
        const offer = {
          type: 'task-offer' as const,
          planTitle: 'Ten task test',
          tasks: Array.from({ length: 10 }, (_, i) => ({
            title: `Test task ${i + 1}`,
            mode: (['first-pass', 'practice', 'check'] as const)[i % 3],
            reason: `Reason ${i + 1}`,
          })),
        }
        toolKit.offerTask(offer)
        toolKit.onArtifact?.(offer)
        emit('Review these tasks and choose which to add.')
        return
      }
      if (last.startsWith('mark test task done: ')) {
        const result = await toolKit?.taskChange?.execute('change', { id: last.split(': ')[1], operation: 'done' })
        if (!result || result.isError) throw Error('Task change rejected')
        emit('Confirm the task change.')
        return
      }
      if (last.startsWith('remove test tasks: ')) {
        for (const id of last.slice('remove test tasks: '.length).split(',')) {
          const result = await toolKit?.taskChange?.execute('change', { id, operation: 'delete' })
          if (!result || result.isError) throw Error('Task change rejected')
        }
        emit('Confirm the deletion cards to remove those tasks. Nothing has been deleted yet.')
        return
      }
      if (last.startsWith('remove queued lesson: ')) {
        if (!toolKit?.cardArchive) throw Error('Card archive tool not enabled')
        const result = await toolKit.cardArchive.execute('archive', {
          blockId: last.split(': ')[1],
        })
        if (!result || result.isError) throw Error('Card archive rejected')
        emit('Confirm the queued card removal.')
        return
      }
      if (last === 'start briefed lesson') {
        if (!toolKit?.offerStudyCard) throw Error('Study card offer not enabled')
        toolKit.onArtifact?.({
          type: 'study-card',
          kind: 'lesson',
          topic: 'Algebraic elements over Q',
          brief:
            'Objective: distinguish algebraic elements from non-algebraic ones.\n\nStopping check: give a nonzero polynomial in Q[x] with √2+√3 as a root, or explain the obstruction.',
        })
        emit('Open the card to start.')
        return
      }
      const offer = /^start (lesson|problem):\s*(.+)$/.exec(last.trim())
      if (offer && toolKit?.offerStudyCard) {
        toolKit.onArtifact?.({
          type: 'study-card',
          kind: offer[1] as 'lesson' | 'problem',
          topic: offer[2],
        })
        emit('Open the card to start.')
        return
      }
      if (last === 'start topology lesson') {
        if (!toolKit?.offerStudyCard) throw Error('Study card offer not enabled')
        summary('Provider-supplied study planning summary')
        toolKit.onArtifact?.({ type: 'study-card', kind: 'lesson', topic: 'Topology' })
        emit('Open the card to start.')
        return
      }
      const practiceSet = /^start practice set:\s*(.+)$/.exec(last.trim())
      if (practiceSet && toolKit?.offerStudyCard) {
        const rows = store.db
          .prepare('SELECT id FROM targets ORDER BY title,id LIMIT 2')
          .all() as { id: string }[]
        toolKit.onArtifact?.({
          type: 'study-card',
          kind: 'problem',
          topic: practiceSet[1],
          ...(rows.length >= 2
            ? {
                parts: [
                  { topic: 'Part one: expand by cofactors', targetIds: [rows[0].id] },
                  { topic: 'Part two: prove the claim', targetIds: [rows[1].id] },
                ],
              }
            : {
                parts: [
                  { topic: 'Part one: expand by cofactors' },
                  { topic: 'Part two: prove the claim' },
                ],
              }),
        })
        emit('Open the practice set to start.')
        return
      }
      if (last === 'show thinking') {
        summary('Provider-supplied thinking preview')
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
        return
      }
      if (last === 'wait before replying') {
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
        return
      }
      if (grading && toolKit?.assessment) {
        await toolKit.assessment.execute('grade', {
          observations: [
            {
              targetId: grading.targetId,
              sourceRef: `turn:${grading.turnId}`,
              outcome: grading.outcome ?? 'partial',
              help: grading.help ?? 'unknown',
              ...(grading.failureMode ? { failureMode: grading.failureMode } : {}),
              reason: grading.reason ?? 'Missing justification',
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
      if (last.includes('check my page') || last.includes('check both pages')) {
        await new Promise((resolve) => setTimeout(resolve, 700))
        if (signal.aborted) return
        const both = last.includes('check both pages')
        toolKit?.onArtifact?.({
          type: 'marks',
          pageId: 'pagefile1',
          marks: [
            { kind: 'correction', box: [0.1, 0.2, 0.5, 0.4], text: 'Check this line' },
            { kind: 'key', box: [0.5, 0.5, 0.8, 0.7], text: 'Key step' },
          ],
        })
        if (both) {
          toolKit?.onArtifact?.({
            type: 'marks',
            pageId: 'pagefile2',
            marks: [
              { kind: 'hint', box: [0.2, 0.3, 0.6, 0.5], text: 'Check second page' },
            ],
          })
        }
        emit(both ? 'Checked your pages.' : 'Checked your page.')
        return
      }
      if (last.includes('search my notes')) {
        const found = toolKit!.searchFiles!({ query: 'diagonalization' })
        toolKit!.onArtifact?.({ type: 'search', query: 'diagonalization', hits: found.hits })
        emit('I found it in your notes.')
        return
      }
      if (prompts.length === 1 && chat.messages.at(-1)?.text === 'question') {
        emit('partial answer')
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      } else emit('saved answer')
  }
  const sessions = registerSessions(app, store.db, store.clock, store.atomic, store.workspace, {
    models,
    run: runTutor,
    compileNarrative: async (input, _choice, signal) => {
      compileCalls.push(input)
      const callIndex = compileCalls.length
      if (options.holdCompile && callIndex === (options.holdCompileOn ?? 1)) {
        await Promise.race([
          options.holdCompile,
          new Promise<never>((_, reject) => {
            signal.addEventListener('abort', () => reject(new Error('Compile aborted')), {
              once: true,
            })
          }),
        ])
      }
      if (callIndex <= (options.compileFailCount ?? 0)) return null
      if (options.structuredCompile) {
        const highlight =
          input.highlights.find((item) => item.exchanges.length > 0) ?? input.highlights[0]
        return {
          title: 'Eigenvalues Review',
          narrative: 'Worked through eigenvalues and multiplicity.',
          openThreads: [
            {
              text: 'Geometric vs algebraic multiplicity',
              ...(highlight?.blockId ? { blockId: highlight.blockId } : {}),
              ...(highlight?.exchanges[0]
                ? {
                    turnId: highlight.exchanges[0].turnId,
                    ordinal: highlight.exchanges[0].ordinal,
                  }
                : {}),
            },
          ] as unknown as string[],
          nextCue: 'Start with a 5-minute eigenvalues Quick Check.',
        }
      }
      return {
        title: 'Eigenvalues Review',
        narrative: 'Worked through eigenvalues and multiplicity.',
        openThreads: ['Geometric vs algebraic multiplicity'],
        nextCue: 'Start with a 5-minute eigenvalues Quick Check.',
      }
    },
  })
  registerChat(app, store, models, runTutor, lib, sessions)
  return {
    app,
    store,
    dir,
    prompts,
    imageCounts,
    modelsSeen,
    compileCalls,
    planSessions,
    planningInputs,
    planningToolNames,
    grade: (input: typeof grading) => {
      grading = input
    },
    url: await app.listen({ host: '127.0.0.1', port: 0 }),
  }
}

async function seedProblem(app: Awaited<ReturnType<typeof setup>>['app']) {
  const response = await app.inject({ method: 'POST', url: '/api/blocks', payload: {
    id: 'practice', cardKind: 'problem', mode: 'practice', title: 'Practice', problem: 'Prove the lemma',
    parent: null, parentRevision: null, draft: '',
  } })
  expect(response.statusCode).toBe(200)
}

test('detour records help before feedback and queues work without replacing the draft', async ({
  page,
}) => {
  const { app, url } = await setup()
  try {
    await seedProblem(app)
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
    await seedProblem(app)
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
    await page.getByText('Retry', { exact: true }).click()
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
      ['Prove the lemma', 'question'],
      ['Prove the lemma', 'question'],
      ['Prove the lemma', 'question', 'saved answer', 'Give me one small hint.'],
    ])
    const workspace = (await app.inject('/api/workspace')).json()
    expect(JSON.stringify(workspace)).not.toContain('private marker')
    expect(workspace.turns).toHaveLength(3)
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('scratch chat works when active history contains artifact-only assistant messages', async ({
  page,
}) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    await page.getByLabel('Message tutor').fill('start topology lesson')
    await page.getByLabel('Message tutor').press('Enter')
    await expect(page.getByRole('article', { name: 'Suggested lesson: Topology' })).toBeVisible()
    await page.route('**/api/scratch', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 500))
      await route.continue()
    })
    await page.getByTitle('Scratch chat (Ctrl+J)').click()
    await page.getByLabel('Scratch message').fill('private side question')
    await page.getByLabel('Scratch message').press('Enter')
    await expect(page.locator('.scratch').getByRole('button', { name: 'Stop' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
    await expect(page.locator('.scratch')).toContainText('side answer')
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
    await expect(page.locator('.scratch')).not.toContainText('Could not start this turn')
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('pressing Enter moves the message into chat and shows thinking before the reply', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('wait before replying')
    await composer.press('Enter')
    await expect(composer).toHaveValue('')
    await expect(page.locator('.userTurn .user').last()).toHaveText('wait before replying')
    const details = page.locator('details.thinkingDetails')
    await expect(details.locator('summary.thinking')).toBeVisible()
    await expect(details).toHaveJSProperty('open', false)
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    await expect(page.getByText('Retry', { exact: true })).toBeVisible()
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
    await expect(page.getByText('Retry', { exact: true })).toBeVisible()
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
    await expect(page.locator('.activeStudyCard')).toContainText('Lesson opener: try an open cover')
    await expect(page.getByText(/^Begin the lesson on this block/)).toHaveCount(0)
    await expect(composer).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
    await expect(offer).toHaveCount(0)
    await expect(page.locator('.orchestratorPeekBody')).toBeHidden()
    await expect(page.getByRole('button', { name: 'Orchestrator · View plan' })).toBeVisible()
    await expect
      .poll(() =>
        page.locator('.activeStudyCard').evaluate((block) => {
          const pane = block.closest('main')!.getBoundingClientRect()
          const rect = block.getBoundingClientRect()
          return rect.top > pane.top && rect.height > pane.height * 0.7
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

test('recovery: autosave, new session, park and two-tab conflict', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    const draft = page.getByLabel('Message tutor')
    await draft.fill('first draft')
    await expect(page.getByText('Draft saved')).toBeVisible()
    await page.reload()
    await expect(draft).toHaveValue('first draft')
    await expect(page.getByText(/Session elapsed/)).toHaveCount(0)
    await page.getByRole('button', { name: 'Start without a plan' }).click()
    await page.getByRole('button', {name:'View usage and context'}).focus()
    await expect(page.getByText(/Session elapsed/)).toBeVisible()
    await expect(draft).toHaveValue('first draft')

    await page.getByRole('button', { name: 'New session' }).click()
    await expect(draft).toHaveValue('')
    await draft.fill('second draft')
    await expect(page.getByText('Draft saved')).toBeVisible()

    await page.getByRole('button', { name: 'Park question' }).click()
    await expect(draft).toHaveValue('')
    await page.getByRole('button', { name: /Parked/ }).click()
    await page.getByRole('button', { name: 'second draft' }).click()
    await expect(draft).toHaveValue('second draft')

    await draft.fill('block three')
    await expect(page.getByText('Draft saved')).toBeVisible()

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

test('response diagnostics, context, edit and retry', async ({ page }) => {
  const { app, url, prompts } = await setup()
  try {
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('inspect this response')
    await composer.press('Enter')
    await expect(page.getByText('40.0 tok/s', { exact: true })).toBeVisible()
    await expect(page.getByText('$0.002000 estimated')).toBeHidden()
    await page.getByLabel('Response stats', { exact: true }).hover()
    await expect(page.getByText('$0.002000 estimated')).toBeVisible()
    await expect(page.getByLabel('Current chat usage')).toContainText('Block total ≈$0.002000')
    await expect(page.getByLabel('Current chat usage')).toContainText('Context 300 / 32,000')
    await page.getByRole('button', { name: 'Context window' }).click()
    await expect(page.getByText('Preview · orchestrator')).toBeVisible()
    await expect(page.getByText('Last request · orchestrator')).toBeVisible()
    await page.getByText('System instructions', { exact: true }).click()
    await expect(page.getByText('Fixture instructions')).toBeVisible()
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(page.locator('.userTurnActions')).toHaveCSS('opacity', '0')
    await expect(page.getByRole('button', { name: 'Copy response' })).toBeVisible()
    await page.locator('.userTurn > .user').hover()
    await expect(page.locator('.userTurnActions')).toHaveCSS('opacity', '1')
    await page.getByRole('button', { name: 'Edit message' }).click()
    const inlineEdit = page.locator('.userEdit').getByRole('textbox', { name: 'Edit message' })
    await expect(inlineEdit).toHaveValue('inspect this response')
    await expect(composer).toHaveValue('')
    await inlineEdit.fill('inspect this response again')
    await page.getByRole('button', { name: 'Resend', exact: true }).click()
    await expect(page.getByText('Response with stats.', { exact: true })).toHaveCount(1)
    await expect(page.locator('.userTurn > .user')).toHaveText(['inspect this response again'])
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toEqual(['inspect this response again'])
    await page.getByRole('button', { name: 'Retry', exact: true }).last().click()
    await expect(page.getByText('Response with stats.', { exact: true })).toHaveCount(2)
    expect(prompts).toHaveLength(3)
    await page.reload()
    await expect(page.getByLabel('Response stats', { exact: true })).toHaveCount(2)
    await expect(page.getByLabel('Current chat usage')).toContainText('Block total ≈$0.004000')
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('OpenUI visual renders interactively and reloads without a model call', async ({ page }) => {
  const { promise, resolve } = Promise.withResolvers<void>()
  const { app, url, prompts } = await setup(promise)
  try {
    await page.goto(url)
    const draft = page.getByLabel('Message tutor')
    await draft.fill('start lesson: Parabolas')
    await draft.press('Enter')
    const offer = page.getByRole('article', { name: 'Suggested lesson: Parabolas' })
    await offer.getByRole('button', { name: 'Start lesson' }).click()
    await expect(page.locator('.activeStudyCard')).toContainText('Lesson opener')
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible()
    await draft.fill('show a parabola visual')
    await draft.press('Enter')
    await expect(page.getByText('Generating interactive visual…')).toBeVisible()
    resolve()
    const widget = page.locator('.openuiVisual')
    await expect(widget.getByText('Explore a parabola')).toBeVisible()
    await expect(widget.locator('iframe')).toHaveCount(0)
    await expect(widget).toContainText('f(2) = 4')
    await widget.locator('.openui-slider-block__input').fill('3')
    await expect(widget).toContainText('f(3) = 9')
    await widget.getByRole('button', { name: 'Reset to 2' }).click()
    await expect(widget).toContainText('f(2) = 4')
    await widget.getByRole('button', { name: 'Ask about this value' }).click()
    await expect(draft).toHaveValue('Why does the parabola change?')
    await expect(page.getByText('Generating interactive visual…')).toHaveCount(0)
    const promptCount = prompts.length
    await page.reload()
    await expect(widget.getByText('Explore a parabola')).toBeVisible()
    await expect(widget).toContainText('f(2) = 4')
    expect(prompts).toHaveLength(promptCount)
  } finally {
    resolve()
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
    await app.inject({method:'POST',url:'/api/sessions/start',payload:{id:'recall-session'}})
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
    await page.setViewportSize({ width: 1800, height: 900 })
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('Add review limits to my to-do list')
    await composer.press('Enter')
    await expect(page.getByRole('checkbox', { name: 'review limits' })).toBeVisible()
    await expect(composer).toHaveValue('')
    await composer.fill('add new task to do laundry')
    await composer.press('Enter')
    await expect(page.getByRole('checkbox', { name: 'do laundry' })).toBeVisible()
    await expect(composer).toHaveValue('')
    await page.getByLabel('Message tutor').fill('keep my draft')
    await expect(page.getByText('Draft saved')).toBeVisible()
    const planner = page.getByRole('region', { name: 'Session Plan' })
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
    await expect(page.getByTitle(/State Continuity from memory/)).toBeVisible()
    await expect(page.getByText('Includes every quantifier')).toHaveCount(0)
    await page.getByRole('button', { name: 'Pause', exact:true }).click()
    await expect(page.getByLabel('Message tutor')).toHaveValue('keep my draft')
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('ending a plan-only session archives its checklist and leaves its to-dos unscheduled',async ({page})=>{
  const {app,url}=await setup()
  try {
    await app.inject({method:'POST',url:'/api/sessions/start',payload:{id:'plan-only'}})
    await app.inject({method:'POST',url:'/api/today',payload:{action:'add',title:'Review subspaces'}})
    const taskId=(await app.inject('/api/today')).json().plan[0].id
    await page.setViewportSize({width:1850,height:900})
    await page.goto(url)
    const plan=page.getByRole('region',{name:'Session Plan'})
    await expect(plan.getByRole('checkbox',{name:'Review subspaces'})).toBeVisible()
    await page.getByRole('button',{name:'New session'}).click()
    await expect(plan.getByText(/No steps yet/)).toBeVisible()
    const saved=(await app.inject('/api/today')).json()
    expect(saved.plan).toEqual([])
    expect(saved.unscheduled).toMatchObject([{id:taskId,title:'Review subspaces'}])
    await page.getByText('Unscheduled to-dos').click()
    await page.getByRole('button',{name:'Add to plan: Review subspaces'}).click()
    await expect(plan.getByRole('checkbox',{name:'Review subspaces'})).toBeVisible()
    await plan.getByRole('checkbox',{name:'Review subspaces'}).click()
    await expect.poll(async()=>(await app.inject('/api/today')).json().tasks[0]).toMatchObject({id:taskId,complete:true})
    await page.getByRole('button',{name:'Past sessions',exact:true}).click()
    await page.getByRole('dialog',{name:'Past sessions',exact:true}).getByRole('button',{name:/Open session:/}).click()
    const summary=page.getByRole('region',{name:'Session summary'})
    await expect(summary.getByText(/Plan at close · 1 open/)).toBeVisible()
    await expect(summary.getByText('Review subspaces',{exact:true})).toBeVisible()
    expect((await app.inject('/api/blocks/plan-only')).json().sessionDigest.summary.tasks.open[0].complete).toBe(false)
  } finally {app.server.closeAllConnections();await app.close()}
})

test('Session Plan supports inline editing, deadline and group changes, and reordering', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await app.inject({method:'POST',url:'/api/sessions/start',payload:{id:'edit-plan-session'}})
    for (const title of ['First step', 'Second step', 'Third step']) {
      await app.inject({
        method: 'POST',
        url: '/api/today',
        payload: { action: 'add', title },
      })
    }
    await page.setViewportSize({ width: 1800, height: 900 })
    await page.goto(url)
    const planner = page.getByRole('region', { name: 'Session Plan' })
    const titles = async () =>
      planner.locator('.planItem .planTitleBtn').allTextContents()

    await expect(planner.getByText('First step', { exact: true })).toBeVisible()
    await planner.getByRole('button', { name: 'Edit First step' }).click()
    await planner.getByLabel('Task title').fill('First step revised')
    await planner.getByLabel('Task deadline').fill('2026-12-25')
    await planner.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(planner.getByText('First step revised', { exact: true })).toBeVisible()
    await expect(planner.getByText('Due 2026-12-25')).toBeVisible()

    await planner.getByRole('button', { name: 'Move First step revised down' }).click()
    await expect.poll(titles).toEqual(['Second step', 'First step revised', 'Third step'])
    await page.reload()
    await expect.poll(titles).toEqual(['Second step', 'First step revised', 'Third step'])

    await planner.getByRole('button', { name: 'Edit First step revised' }).click()
    await planner.getByLabel('Task group').fill('Phase 2 · Practice')
    await planner.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(planner.getByText('Phase 2 · Practice', { exact: true })).toBeVisible()
    await expect(planner.locator('.planGroup')).toContainText('First step revised')
    await page.reload()
    await expect(planner.locator('.planGroup')).toContainText('First step revised')
    await expect(planner.locator('.planGroup')).toContainText('Due 2026-12-25')

    const stored = (await app.inject('/api/today')).json().tasks
    expect(stored.find((task: { title: string }) => task.title === 'First step revised')).toMatchObject({
      groupTitle: 'Phase 2 · Practice',
      deadline: '2026-12-25',
    })
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('session orchestration: briefing plan, compile barrier, closed digest view and searchable memory', async ({
  page,
}) => {
  let releaseCompile!: () => void
  const holdCompile = new Promise<void>((resolve) => {
    releaseCompile = resolve
  })
  let releasePlan!: () => void
  const holdPlan = new Promise<void>((resolve) => {
    releasePlan = resolve
  })
  const { app, url, compileCalls, planSessions, modelsSeen, planningToolNames } = await setup(undefined, {
    holdCompile,
    holdPlan,
    holdPlanCall: 2,
  })
  try {
    await page.setViewportSize({ width: 1800, height: 900 })
    await page.goto(url)
    const briefing = page.getByRole('region', { name: 'Start session briefing' })
    await expect(briefing).toBeVisible()
    await page.setViewportSize({width:390,height:844})
    const slider=page.getByRole('slider',{name:'Session duration'})
    await slider.press('End')
    await expect(slider).toHaveValue('720')
    await slider.press('Home')
    await expect(slider).toHaveValue('15')
    await page.setViewportSize({width:1800,height:900})
    await page.getByRole('group', { name: 'Session time' }).getByRole('button', { name: '25m' }).click()
    await page.getByRole('group', { name: 'Energy level' }).getByRole('button', { name: 'Tired' }).click()
    await page.getByRole('button', { name: 'Plan my session', exact: true }).click()
    const planWidget = page.getByRole('region', { name: 'Deep session briefing' })
    await expect(planWidget).toContainText('Eigenvalue review is due')
    await expect(
      page.getByRole('article', { name: 'Suggested tasks: Today plan' }),
    ).toContainText('Review eigenvalues')
    await expect(page.getByRole('article', { name: 'Suggested lesson: Eigenvalue warmup' })).toBeVisible()
    expect(planSessions).toEqual([{ minutes: 25, energy: 'tired' }])
    expect(modelsSeen.at(-1)).toMatchObject({ model: 'test', effort: 'high' })
    expect(planningToolNames.at(-1)).toEqual(['list_course_coverage', 'get_recent_sessions'])
    await expect(planWidget.locator('details.briefingTrace')).not.toHaveAttribute('open', '')
    await expect(planWidget.locator('details.briefingTrace > summary')).toContainText(
      /Analyzed 1 target, 2 past sessions & 1 file lookup/,
    )
    await planWidget.locator('details.briefingTrace > summary').click()
    await expect(planWidget).toContainText('Checking course & section coverage')

    await page.reload()
    await expect(planWidget).toContainText('Eigenvalue review is due')
    await expect(planWidget.locator('details.briefingTrace')).not.toHaveAttribute('open', '')

    await page.getByRole('button', { name: 'New session' }).click()
    const confirmDialog = page.getByRole('alertdialog', { name: 'Start a new session?' })
    await expect(confirmDialog).toContainText('End the current session and start a new one?')
    await confirmDialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(confirmDialog).toBeHidden()
    await page.getByRole('button', { name: 'New session' }).click()
    const confirmDialog2 = page.getByRole('alertdialog', { name: 'Start a new session?' })
    await confirmDialog2.getByRole('button', { name: 'End & start new' }).click()
    await expect(briefing).toBeVisible()
    expect(compileCalls).toHaveLength(1)
    await page.getByRole('button', { name: 'Past sessions', exact: true }).click()
    const past = page.getByRole('dialog', { name: 'Past sessions', exact: true })
    await expect(past.getByText('compiling…', {exact:true})).toBeVisible()
    await past.getByRole('button', {name:'Back to chat'}).click()

    const planButton = page
      .locator('.briefingActions')
      .getByRole('button', { name: /^Plan my session/ })
    await expect(planButton).toContainText('wrapping up last session')
    const chatResponse = page.waitForResponse(
      (response) => response.url().endsWith('/api/chat') && response.request().method() === 'POST',
    )
    await planButton.click()
    const liveWidget = page.getByRole('region', { name: 'Deep session briefing' })
    await expect(liveWidget).toContainText('Planning your session…')
    await expect(liveWidget.locator('.briefingStep.status-running')).toContainText(
      'Wrapping up previous session…',
    )
    await page.waitForTimeout(150)
    expect(planSessions).toHaveLength(1)
    releaseCompile()
    await expect(liveWidget.locator('.briefingStep.status-running')).toContainText(
      'Checking course & section coverage…',
    )
    expect(planSessions).toHaveLength(2)
    releasePlan()
    await chatResponse
    await expect(liveWidget).toContainText('Eigenvalue review is due')
    await expect(liveWidget).not.toContainText('Planning your session…')
    await expect(liveWidget.locator('details.briefingTrace > summary')).toContainText(/Analyzed/)
    expect(planSessions).toHaveLength(2)

    const openClosedHistory = async () => {
      await page.getByRole('button', { name: 'Past sessions', exact: true }).click()
      await past.getByRole('button', { name: 'Open session: Eigenvalues Review' }).click()
    }
    await openClosedHistory()
    await expect(page.locator('.viewingHeader')).toContainText('Closed session (read-only)')
    const summary = page.getByRole('region', { name: 'Session summary' })
    await expect(summary).toContainText('Worked through eigenvalues and multiplicity.')
    await expect(summary).toContainText('Geometric vs algebraic multiplicity')
    await expect(summary).toContainText('Start with a 5-minute eigenvalues Quick Check.')
    await expect(page.getByLabel('Message tutor')).toBeDisabled()
    await page.getByRole('button', { name: 'Back to active session' }).click()
    await expect(page.getByLabel('Message tutor')).toBeEnabled()

    await openClosedHistory()
    await page.getByRole('button', { name: 'Bring into current session', exact: true }).click()
    const composer = page.getByLabel('Message tutor')
    await expect(composer).toBeEnabled()
    await expect(composer).toHaveValue('Start with a 5-minute eigenvalues Quick Check.')
    await openClosedHistory()
    await page
      .getByRole('button', {
        name: 'Bring into current session: Geometric vs algebraic multiplicity',
      })
      .click()
    await expect(composer).toHaveValue(
      'Start with a 5-minute eigenvalues Quick Check.\n\nGeometric vs algebraic multiplicity',
    )

    await page.getByRole('button', { name: 'Memory', exact: true }).click()
    const panel = page.getByRole('dialog', { name: 'Study memory' })
    const archive = panel.getByRole('region', { name: 'Searchable past sessions' })
    await expect(archive).toContainText('Eigenvalues Review')
    await expect(archive).toContainText('Worked through eigenvalues and multiplicity.')
    await panel.getByLabel('Search past sessions').fill('multiplicity')
    await expect(archive.locator('.memoryItem')).toHaveCount(1)
    await panel.getByLabel('Search past sessions').fill('no-such-session-token')
    await expect(archive).toContainText('No matching sessions found.')
  } finally {
    releaseCompile()
    releasePlan()
    app.server.closeAllConnections()
    await app.close()
  }
})

test('failed closed-session narrative retries from saved facts without touching evidence or drafts', async ({
  page,
}) => {
  let releaseRetry!: () => void
  const holdRetry = new Promise<void>((resolve) => {
    releaseRetry = resolve
  })
  const { app, url, store, compileCalls } = await setup(undefined, {
    compileFailCount: 1,
    holdCompile: holdRetry,
    holdCompileOn: 2,
    structuredCompile: true,
  })
  try {
    const now = store.clock()
    store.db
      .prepare(
        "INSERT INTO targets(id,courseId,kind,title,action,countsWhen,createdAt) VALUES('tgt-ui',NULL,'theorem','Uniform convergence','Prove it','Unaided',?)",
      )
      .run(now)
    let res = await app.inject({
      method: 'POST',
      url: '/api/blocks',
      payload: { id: 'ui-session', title: 'Study session', mode: 'learn', problem: '', draft: '' },
    })
    expect(res.statusCode, res.body).toBe(200)
    store.db
      .prepare(
        "INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt) VALUES('ui-parent-t1','ui-session',1,'Help with convergence','Let us start.','message','complete',?)",
      )
      .run(now)
    store.db
      .prepare(
        "INSERT INTO blocks(id,title,mode,problem,draft,status,elapsedMs,updatedAt,creationHash) VALUES('ui-child','Uniform convergence','practice','Prove uniform convergence','','paused',120000,?,'ui-child-hash')",
      )
      .run(now)
    store.db
      .prepare("INSERT INTO study_cards(blockId,parentId,afterOrdinal,kind) VALUES('ui-child','ui-session',1,'problem')")
      .run()
    store.db
      .prepare("INSERT INTO card_links(blockId,courseId,targetIds) VALUES('ui-child',NULL,?)")
      .run(JSON.stringify(['tgt-ui']))
    for (const [id, ordinal, learner, tutor] of [
      ['ui-child-t1', 1, 'I think one N works for all x.', 'Check the order of quantifiers.'],
      ['ui-child-t2', 2, 'The quantifier order is still confusing.', 'Keep the uniform quantifiers explicit.'],
    ] as const) {
      store.db
        .prepare(
          "INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt) VALUES(?,?,?,?,?,'message','complete',?)",
        )
        .run(id, 'ui-child', ordinal, learner, tutor, now)
    }
    store.db
      .prepare(
        "INSERT INTO attempts(id,blockId,promptAsShown,intended,submittedAt,mode,assessmentStatus) VALUES('ui-child-t2','ui-child','Prove uniform convergence',?,?,'practice','assessed')",
      )
      .run(JSON.stringify(['tgt-ui']), now)
    store.db
      .prepare("INSERT INTO attempt_work(turnId,attemptId,revision,files) VALUES('ui-child-t2','ui-child-t2',0,'[]')")
      .run()
    store.db
      .prepare(
        "INSERT INTO assessments(id,attemptId,turnId,source,effective,supersedesId,note,createdAt) VALUES('ui-assess','ui-child-t2','ui-child-t2','tutor',1,NULL,NULL,?)",
      )
      .run(now)
    store.db
      .prepare(
        "INSERT INTO observations(id,attemptId,assessmentId,targetId,revision,sourceRef,outcome,help,failureMode,reason,createdAt) VALUES('ui-obs','ui-child-t2','ui-assess','tgt-ui',0,'turn:ui-child-t2','missed','independent','proof_gap','Quantifier order missing',?)",
      )
      .run(now)
    res = await app.inject({
      method: 'POST',
      url: '/api/today',
      payload: { action: 'add', title: 'Finish uniform convergence proof' },
    })
    expect(res.statusCode, res.body).toBe(200)

    await page.setViewportSize({ width: 1800, height: 900 })
    await page.goto(url)
    await page.getByRole('button', { name: 'New session' }).click()
    const confirmDialog = page.getByRole('alertdialog', { name: 'Start a new session?' })
    const startResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/sessions/start') &&
        response.request().method() === 'POST',
    )
    await confirmDialog.getByRole('button', { name: 'End & start new' }).click()
    await startResponse
    expect(compileCalls).toHaveLength(1)
    const openArchive = async (title: string) => {
      await page.getByRole('button', { name: 'Past sessions', exact: true }).click()
      await page.getByRole('dialog', {name:'Past sessions',exact:true}).getByRole('button', { name: `Open session: ${title}` }).click()
    }
    const composer = page.getByLabel('Message tutor')
    await expect(composer).toBeEnabled()

    // The new active session can hold a draft that retry/view actions must not clear.
    await composer.fill('keep my active draft')
    await composer.blur()
    await expect(page.getByText('Draft saved')).toBeVisible()
    const activeId = (
      store.db.prepare("SELECT id FROM blocks WHERE status='active'").get() as { id: string }
    ).id
    const observationCount = (
      store.db.prepare('SELECT count(*) AS n FROM observations').get() as { n: number }
    ).n
    const scheduleBefore = JSON.stringify([...allSchedules(store.db, store.clock()).entries()])

    // Memory page surfaces the same failed state and retry affordance.
    await page.getByRole('button', { name: 'Memory', exact: true }).click()
    const memoryDialog = page.getByRole('dialog', { name: 'Study memory' })
    const archiveRegion = memoryDialog.getByRole('region', { name: 'Searchable past sessions' })
    await expect(archiveRegion).toContainText('Uniform convergence')
    await expect(archiveRegion).toContainText('Narrative compile failed')
    await expect(archiveRegion.getByRole('button', { name: 'Retry compile' })).toBeEnabled()
    await memoryDialog.getByRole('button', { name: /Back to chat/ }).click()
    await expect(memoryDialog).toBeHidden()

    await openArchive('Uniform convergence')
    const summary = page.getByRole('region', { name: 'Session summary' })
    await expect(summary).toContainText('The narrative did not compile')
    await expect(summary).toContainText('Finish uniform convergence proof')
    const retryButton = summary.getByRole('button', { name: 'Retry compile' })
    await expect(retryButton).toBeEnabled()

    // Slow the claim response just enough to observe the disabled retry state.
    await page.route('**/api/sessions/*/recompile', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      await route.continue()
    })
    await retryButton.click()
    await expect(summary.getByRole('button', { name: 'Retrying…' })).toBeDisabled()
    await expect(summary).not.toContainText('Worked through eigenvalues and multiplicity.')
    releaseRetry()
    await expect(summary).toContainText('Worked through eigenvalues and multiplicity.')
    await expect(summary).toContainText('Geometric vs algebraic multiplicity')
    const viewSource = summary.getByRole('button', {
      name: 'View source for unresolved item: Geometric vs algebraic multiplicity',
    })
    await expect(viewSource).toBeVisible()

    await page.getByRole('button', { name: 'Memory', exact: true }).click()
    await expect(archiveRegion).toContainText('Worked through eigenvalues and multiplicity.')
    await expect(archiveRegion).toContainText('Session Plan: 0/1 done')
    await memoryDialog.getByRole('button', { name: /Back to chat/ }).click()
    await expect(memoryDialog).toBeHidden()

    // Reload keeps the compiled digest and the active draft.
    await page.reload()
    await expect(composer).toHaveValue('keep my active draft')
    await openArchive('Eigenvalues Review')
    const summaryAfterReload = page.getByRole('region', { name: 'Session summary' })
    await expect(summaryAfterReload).toContainText('Worked through eigenvalues and multiplicity.')
    await summaryAfterReload
      .getByRole('button', {
        name: 'View source for unresolved item: Geometric vs algebraic multiplicity',
      })
      .click()
    await expect(page.locator('.viewingHeader')).toContainText('Uniform convergence')
    await expect(page.locator('.viewingHeader')).toContainText('paused')
    await expect(composer).toBeDisabled()

    expect(
      (store.db.prepare("SELECT status FROM blocks WHERE id='ui-child'").get() as { status: string })
        .status,
    ).toBe('paused')
    expect(
      (store.db.prepare('SELECT id FROM blocks WHERE status=\'active\'').get() as { id: string }).id,
    ).toBe(activeId)
    expect(
      (store.db.prepare('SELECT draft FROM blocks WHERE id=?').get(activeId) as { draft: string })
        .draft,
    ).toBe('keep my active draft')
    expect(
      (store.db.prepare('SELECT count(*) AS n FROM observations').get() as { n: number }).n,
    ).toBe(observationCount)
    expect(JSON.stringify([...allSchedules(store.db, store.clock()).entries()])).toBe(scheduleBefore)

    await page.getByRole('button', { name: 'Back to active session' }).click()
    await expect(composer).toBeEnabled()
    await expect(composer).toHaveValue('keep my active draft')
  } finally {
    releaseRetry()
    app.server.closeAllConnections()
    await app.close()
  }
})

test('discussion blocks starts across tabs until explicit skip, keeping the draft',async({page})=>{
  const {app,url}=await setup()
  try {
    await page.goto(url)
    await page.getByRole('button',{name:'Discuss first'}).click()
    await expect(page.locator('.planningFocus')).toBeVisible()
    const post=(url:string,payload:object)=>app.inject({method:'POST',url:'/api/'+url,payload})
    const {active}= (await app.inject('/api/workspace')).json()
    const request={id:'child',title:'Lesson',mode:'learn',problem:'Uniform limits',parent:active.id,parentRevision:active.revision,cardKind:'lesson'}
    expect((await post('blocks',request)).statusCode).toBe(409)
    expect((await post('sessions/start',{id:'other'})).statusCode).toBe(409)
    expect((await post('scratch',{})).statusCode).toBe(409)
    expect((await post(`blocks/${active.id}/heartbeat`,{})).json().activeSince).toBeNull()
    const composer=page.getByLabel('Message tutor')
    await composer.fill('Keep this draft')
    await page.getByRole('button',{name:'Start without a plan'}).click()
    await expect(page.locator('.planningFocus')).toHaveCount(0)
    await page.reload();await expect(composer).toHaveValue('Keep this draft')
    const begun=(await app.inject('/api/workspace')).json()
    expect(begun.sessionPhase).toBe('started')
    expect((await post('blocks',{...request,parentRevision:begun.active.revision})).statusCode).toBe(200)
  }finally{app.server.closeAllConnections();await app.close()}
})

test('discuss then plan with draft and PDF, preserve on rejection and replan after reload',async({page})=>{
  const {app,url,prompts,planSessions}=await setup()
  try{
    const pdfPage=await page.context().newPage()
    await pdfPage.setContent('<p>Problem three: prove compactness.</p>')
    const buffer=await pdfPage.pdf();await pdfPage.close()
    await page.setViewportSize({width:1800,height:900})
    await page.goto(url)
    await page.getByRole('button',{name:'Tired',exact:true}).click()
    await page.getByRole('button',{name:'Discuss first'}).click()
    await expect(page.locator('.planningFocus')).toBeVisible()
    const draft=page.getByLabel('Message tutor')
    await draft.fill('Should I prioritize algebra?');await draft.press('Enter')
    await expect(page.getByText('Let’s discuss priorities.')).toBeVisible()
    await page.reload()
    await expect(page.locator('.planningFocus')).toBeVisible()
    await expect(page.locator('.elapsed')).toHaveCount(0)
    const compact=page.locator('.quickPlanning')
    await compact.locator('summary').first().click()
    await compact.getByRole('button',{name:'Tired'}).click()
    await compact.getByRole('button',{name:'25m'}).click()
    await compact.locator('summary').first().click()
    await draft.fill('Focus on homework')
    await page.locator('.composer input[type=file]').setInputFiles({name:'sheet.pdf',mimeType:'application/pdf',buffer})
    const file=page.getByLabel('Remove sheet.pdf')
    await expect(file).toBeVisible()
    await page.route('**/api/chat',route=>route.fulfill({status:400}),{times:1})
    const plan=compact.getByRole('button',{name:'Build plan & begin'})
    await plan.click();await expect(plan).toBeEnabled()
    await expect(draft).toHaveValue('Focus on homework');await expect(file).toBeVisible()
    await plan.click()
    await expect(page.getByRole('region',{name:'Deep session briefing'})).toBeVisible()
    await expect(file).toHaveCount(0);await expect(draft).toHaveValue('')
    await expect.poll(()=>planSessions.length).toBe(1)
    await expect(page.locator('.planningFocus')).toHaveCount(0)
    expect((await app.inject('/api/workspace')).json().sessionPhase).toBe('started')
    expect(planSessions[0]).toMatchObject({minutes:25,energy:'tired'})
    for(const bit of ['Should I prioritize algebra?','Focus on homework','prove compactness'])expect(prompts.at(-1)?.join(' ')).toContain(bit)
    await page.reload();await page.getByRole('button',{name:'Replan',exact:true}).click()
    await draft.fill('Actually just ten problems');await compact.getByText('Update plan').click()
    await expect.poll(()=>planSessions.length).toBe(2)
  }finally{app.server.closeAllConnections();await app.close()}
})

test('exam scope changes reach Plan and Replan through coverage and linked offers', async ({page}) => {
  const {app,url,planningInputs} = await setup(undefined,{planFromCoverage:true})
  try {
    async function api(path:string, payload?:object) {
      const res = await app.inject({url:'/api/'+path,method:payload?'POST':'GET',payload})
      expect(res.statusCode,res.body).toBeLessThan(300)
      return res.json()
    }
    await api('courses',{id:'algebra',title:'Algebra'})
    const path = 'courses/algebra/curriculum'
    const outline = await api(path,{revision:(await api(path)).revision,key:'outline',
      changes:['Sets','Operations'].map(title=>({op:'add',title}))})
    const changes = outline.topics.map((t:{id:string;title:string})=>({op:'skill',id:t.id,skill:{kind:'proof',title:t.title+' proof'}}))
    const state = await api(path,{revision:outline.revision,key:'skills',changes})
    async function setScope(index:number) {
      const planPath='courses/algebra/plan', snap=await api(planPath)
      const event={...blankEvent(),kind:'midterm',title:'Algebra midterm',scope:'selected',sections:[state.topics[index].id],weight:40,
        date:new Date(Date.now()+7*86400000).toISOString().slice(0,10)}
      await api(planPath,{revision:snap.revision,plan:{...snap.plan,events:[event]},targets:[]})
    }
    await setScope(1)
    await page.goto(url)
    await page.getByRole('button',{name:'Plan my session',exact:true}).click()
    await expect(page.getByRole('article',{name:'Suggested lesson: Operations proof'})).toBeVisible()
    expect(planningInputs[0]).toMatch(/Operations proof · .*Algebra midterm/)
    await setScope(0)
    await page.reload()
    await page.getByRole('button',{name:'Session Plan',exact:true}).click()
    await page.getByRole('button',{name:'Replan',exact:true}).click()
    await page.locator('.quickPlanning').getByText('Update plan').click()
    await expect(page.getByRole('article',{name:'Suggested lesson: Sets proof'})).toBeVisible()
    expect(planningInputs[1]).toMatch(/Sets proof · .*Algebra midterm/)
  } finally {app.server.closeAllConnections(); await app.close()}
})

test('chat accepts uploaded and pasted images, removes pending ones and persists sent attachments', async ({ page }) => {
  const { app, url, imageCounts } = await setup()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  try {
    await page.setViewportSize({ width: 1800, height: 900 })
    await page.goto(url)
    const composerForm = page.locator('footer .composer')
    const heightBefore = (await composerForm.boundingBox())!.height
    await page.locator('.composer input[type="file"]').setInputFiles({
      name: 'one.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64'),
    })
    const tray = composerForm.getByLabel('Uploaded images')
    await expect(tray).toBeVisible()
    await expect.poll(async () => (await composerForm.boundingBox())!.height).toBeGreaterThan(heightBefore)
    const thumbs = tray.locator('.receiptThumb')
    await expect(thumbs).toHaveCount(1)
    await page.getByLabel('Message tutor').evaluate((el, data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      const file = new File([bytes], 'pasted.png', { type: 'image/png' })
      const transfer = new DataTransfer()
      transfer.items.add(file)
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
    }, png)
    await expect(thumbs).toHaveCount(2)
    await tray.getByRole('button', { name: 'Remove pasted.png' }).click()
    await expect(thumbs).toHaveCount(1)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('what is in this image')
    await composer.press('Enter')
    await expect(page.getByText('I see a test image.', { exact: true })).toBeVisible()
    expect(imageCounts.at(-1)).toBe(1)
    await expect(page.locator('.userTurn .userAttachment')).toHaveCount(1)
    await page.reload()
    await expect(page.locator('.userTurn .userAttachment')).toHaveCount(1)
    const turns = (await app.inject('/api/workspace')).json().turns
    expect(turns.at(-1).attachments).toEqual([
      expect.objectContaining({ noteName: 'one.png' }),
    ])
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('clicking an uploaded image opens a fit full-screen viewer with zoom and Esc to close', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.setViewportSize({ width: 1200, height: 800 })
    await page.goto(url)
    const canvas = createCanvas(1600, 900)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#336699'
    ctx.fillRect(0, 0, 1600, 900)
    const png = canvas.toBuffer('image/png')
    await page.locator('.composer input[type="file"]').setInputFiles({
      name: 'wide-shot.png',
      mimeType: 'image/png',
      buffer: png,
    })
    const tray = page.getByLabel('Uploaded images')
    await tray.getByRole('button', { name: 'Open wide-shot.png' }).click()
    const viewer = page.getByRole('dialog', { name: 'wide-shot.png' })
    await expect(viewer).toBeVisible()
    await expect(viewer.locator('.notebookCanvas')).toBeVisible()
    const fitBox = (await viewer.locator('.notebookCanvasWrap').boundingBox())!
    expect(fitBox.width).toBeLessThan(1200)
    expect(fitBox.height).toBeLessThan(800)
    expect(fitBox.width / fitBox.height).toBeCloseTo(1600 / 900, 2)
    const fitPercent = `${Math.round((fitBox.width / 1600) * 100)}%`
    await expect(viewer.locator('.notebookZoomValue')).toHaveText(fitPercent)
    await page.keyboard.press('Escape')
    await expect(viewer).toHaveCount(0)

    const composer = page.getByLabel('Message tutor')
    await composer.fill('what is in this image')
    await composer.press('Enter')
    await expect(page.getByText('I see a test image.', { exact: true })).toBeVisible()
    const attachment = page.locator('.userTurn').last().locator('.userAttachment')
    await attachment.click()
    const reopened = page.getByRole('dialog', { name: 'wide-shot.png' })
    await expect(reopened).toBeVisible()
    await expect(reopened.getByRole('link', { name: /Download wide-shot.png/ })).toHaveAttribute(
      'href',
      /^blob:/,
    )
    const before = (await reopened.locator('.notebookCanvasWrap').boundingBox())!
    await reopened.getByRole('button', { name: 'Zoom in' }).click()
    const zoomed = (await reopened.locator('.notebookCanvasWrap').boundingBox())!
    expect(zoomed.width).toBeGreaterThan(before.width)
    expect(zoomed.height).toBeGreaterThan(before.height)
    await expect(reopened.locator('.notebookZoomValue')).not.toHaveText(fitPercent)
    await reopened.getByRole('button', { name: 'Fit' }).click()
    const fitted = (await reopened.locator('.notebookCanvasWrap').boundingBox())!
    expect(fitted.width).toBeCloseTo(fitBox.width, 0)
    expect(fitted.height).toBeCloseTo(fitBox.height, 0)
    await reopened.getByRole('button', { name: 'Close notebook page' }).click()
    await expect(reopened).toHaveCount(0)
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('composer wraps many uploaded files, grows vertically and caps at 50', async ({ page }) => {
  const { app, url } = await setup()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  try {
    await page.setViewportSize({ width: 1800, height: 900 })
    await page.goto(url)
    const form = page.locator('footer .composer')
    const tray = form.getByLabel('Uploaded images')
    const input = page.locator('.composer input[type="file"]')
    const files = (start: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        name: `image-${start + i}.png`,
        mimeType: 'image/png',
        buffer: Buffer.from(png, 'base64'),
      }))
    const before = (await form.boundingBox())!.height
    await input.setInputFiles(files(0, 10))
    await expect(tray.locator('.receiptThumb')).toHaveCount(10)
    const first = (await tray.locator('.receiptThumb').first().boundingBox())!
    const last = (await tray.locator('.receiptThumb').last().boundingBox())!
    expect(last.y).toBeGreaterThan(first.y)
    expect(await tray.locator('.receiptList').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const wrappedHeight = (await form.boundingBox())!.height
    expect(wrappedHeight).toBeGreaterThan(before + 72)
    await input.setInputFiles(files(10, 40))
    await expect(tray.locator('.receiptThumb')).toHaveCount(50)
    expect((await form.boundingBox())!.height).toBeGreaterThan(wrappedHeight)
    await expect(page.getByRole('button', { name: 'Upload image or PDF' })).toBeDisabled()
    await input.setInputFiles(files(50, 1))
    await expect(page.getByRole('alert')).toContainText('Up to 50 files can be attached to one message.')
    await expect(tray.locator('.receiptThumb')).toHaveCount(50)
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('Orchestrator sees the study queue and archives a queued card only after confirmation', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.setViewportSize({ width: 1800, height: 900 })
    await app.inject({
      method: 'POST',
      url: '/api/blocks',
      payload: { id: 'main', title: 'Study session', mode: 'learn', problem: '', draft: '' },
    })
    const card = await app.inject({
      method: 'POST',
      url: '/api/blocks',
      payload: {
        id: 'queued-card',
        title: 'Queued lesson',
        problem: 'Prove the queued statement.',
        mode: 'learn',
        cardKind: 'lesson',
        parent: 'main',
        parentRevision: 0,
      },
    })
    expect(card.statusCode, card.body).toBe(200)
    const paused = await app.inject({
      method: 'PATCH',
      url: '/api/blocks/queued-card',
      payload: { revision: 0, action: 'pause' },
    })
    expect(paused.statusCode, paused.body).toBe(200)
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('remove queued lesson: queued-card')
    await composer.press('Enter')
    const confirm = page.getByLabel('Suggested card archive')
    await expect(confirm).toBeVisible()
    await expect(confirm).toContainText('Queued lesson')
    const planner = page.getByRole('region', { name: 'Session Plan' })
    await expect(planner.getByRole('region', { name: 'Study queue' })).toContainText('Queued lesson')
    const queue = await app.inject('/api/workspace')
    expect(queue.json().studyQueue.some((item: { blockId: string }) => item.blockId === 'queued-card')).toBe(true)
    await confirm.getByRole('button', { name: 'Archive card' }).click()
    await expect(confirm.getByText('Archived', { exact: true })).toBeVisible()
    await expect(planner.getByRole('region', { name: 'Study queue' })).toHaveCount(0)
    const after = await app.inject('/api/workspace')
    expect(after.json().studyQueue.some((item: { blockId: string }) => item.blockId === 'queued-card')).toBe(false)
    const block = await app.inject('/api/blocks/queued-card')
    expect(block.statusCode).toBe(200)
    expect(block.json().title).toBe('Queued lesson')
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('study queue removal uses the in-app confirmation dialog', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.setViewportSize({ width: 1800, height: 900 })
    await app.inject({
      method: 'POST',
      url: '/api/blocks',
      payload: { id: 'main-queue', title: 'Study session', mode: 'learn', problem: '', draft: '' },
    })
    const card = await app.inject({
      method: 'POST',
      url: '/api/blocks',
      payload: {
        id: 'remove-card',
        title: 'Removable lesson',
        problem: 'Prove the removable statement.',
        mode: 'learn',
        cardKind: 'lesson',
        parent: 'main-queue',
        parentRevision: 0,
      },
    })
    expect(card.statusCode, card.body).toBe(200)
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: '/api/blocks/remove-card',
          payload: { revision: 0, action: 'pause' },
        })
      ).statusCode,
    ).toBe(200)
    await page.goto(url)
    const queue = page.getByRole('region', { name: 'Study queue' })
    await expect(queue).toContainText('Removable lesson')
    await queue.getByRole('button', { name: 'Remove', exact: true }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Remove from study queue?' })
    await expect(dialog).toContainText(
      'Remove “Removable lesson” from the Study queue? Its transcript and study evidence are kept.',
    )
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    await expect(queue).toContainText('Removable lesson')
    await queue.getByRole('button', { name: 'Remove', exact: true }).click()
    await page.getByRole('alertdialog', { name: 'Remove from study queue?' }).getByRole('button', { name: 'Remove card' }).click()
    await expect(queue).toHaveCount(0)
    const after = (await app.inject('/api/workspace')).json()
    expect(after.studyQueue.some((item: { blockId: string }) => item.blockId === 'remove-card')).toBe(false)
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('study blocks stay in the Today queue and open in a focused workspace', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.setViewportSize({ width: 1800, height: 900 })
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    const anchor = (await composer.boundingBox())!
    await composer.fill('start lesson: Queue skill')
    await composer.press('Enter')
    await page.getByRole('article', { name: 'Suggested lesson: Queue skill' }).getByRole('button', { name: 'Start lesson', exact: true }).click()
    const active = page.locator('.activeStudyCard')
    await expect(active).toContainText('Queue skill')
    await expect(page.locator('.chatPane')).toHaveClass(/studyFocus/)
    await expect(page.getByText('● Tutor', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Orchestrator · View plan' })).toBeVisible()
    await expect(page.locator('.orchestratorPeekBody')).toBeHidden()
    await page.getByRole('button', { name: 'Orchestrator · View plan' }).click()
    await expect(page.locator('.orchestratorPeekBody')).toBeVisible()
    await expect(page.locator('.orchestratorPeekBody')).toContainText('Open the card to start.')
    const planner = page.getByRole('region', { name: 'Session Plan' })
    const queue = planner.getByRole('region', { name: 'Study queue' })
    await expect(page.getByRole('button', { name: 'Session Plan', exact: true })).toBeHidden()
    await page.setViewportSize({ width: 2400, height: 1000 })
    await expect.poll(async () => planner.evaluate(el => innerWidth - el.getBoundingClientRect().right)).toBeLessThan(40)
    await page.setViewportSize({ width: 1800, height: 900 })
    await expect(queue).toContainText('In progress')
    await expect(queue).toContainText('Queue skill')
    await expect(queue).toContainText('Current')
    const group=page.locator('.liveSession')
    await expect(group.locator(':scope > button.selected')).toHaveCount(1)
    await expect(group.locator('.sideChildItem')).toHaveCount(0)
    await expect(active).toContainText('Queue skill')
    expect((await composer.boundingBox())!.y).toBeCloseTo(anchor.y, 0)
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    await expect(page.locator('.chatPane')).not.toHaveClass(/studyFocus/)
    await expect(queue.getByRole('button', { name: /Resume/ })).toBeVisible()
    await expect(queue).toContainText('Up next')
    expect((await composer.boundingBox())!.y).toBeCloseTo(anchor.y, 0)
    await queue.getByRole('button', { name: /Resume/ }).click()
    await expect(active).toContainText('Queue skill')
    await expect(queue).toContainText('In progress')
    await page.getByRole('button', { name: 'Finish', exact: true }).click()
    await expect(page.getByText('Study debrief received.', { exact: true })).toBeVisible()
    await queue.getByText('Completed (1)').click()
    await expect(queue).toContainText('Queue skill')
    await expect(queue.getByRole('button', { name: 'Open' })).toBeVisible()
    await expect(group.locator('.sideChildItem')).toHaveCount(0)
    await page.reload()
    await expect(page.getByRole('region', { name: 'Session Plan' }).getByRole('region', { name: 'Study queue' })).toContainText('Completed (1)')
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('a new session has a clean queue and an accepted continuation restores the prior step without sending', async ({page}) => {
  const {app, url, store, prompts, planningInputs} = await setup(undefined, { carryover: {
    type: 'study-card', kind: 'lesson', topic: 'Cancel a factor', carryover: {blockId:'prior-lesson',action:'resume'},
  } })
  try {
    await page.setViewportSize({width:1800,height:900})
    const now = store.clock()
    const sourceDraft = 'Only when it is nonzero, right?'
    const insert = store.db.prepare(`INSERT INTO blocks(id,title,mode,problem,draft,status,updatedAt,creationHash) VALUES(?,?,'learn',?,?,?,?,'test')`)
    insert.run('prior-session','Previous algebra session','','','active',now)
    insert.run('prior-lesson','Cancel a factor','Practice canceling a factor',sourceDraft,'paused',now)
    store.db.exec("INSERT INTO study_cards(blockId,parentId,afterOrdinal,kind) VALUES('prior-lesson','prior-session',0,'lesson')")
    store.db.prepare(`INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt,artifacts)
      VALUES('prior-turn','prior-lesson',1,'Show me the next step.','Think about division.','message','complete',?,?)`)
      .run(now,JSON.stringify([{type:'study-step',kind:'check',text:'Why can we cancel this factor?'}]))
    await page.goto(url)
    const queue = page.getByRole('region', {name:'Study queue'})
    await expect(queue).toContainText('Cancel a factor')
    await page.getByRole('button',{name:'New session'}).click()
    await page.getByRole('button',{name:'End & start new'}).click()
    await expect(queue).toHaveCount(0)
    await expect(page.locator('aside')).not.toContainText('Cancel a factor')
    await page.getByRole('button',{name:'Past sessions',exact:true}).click()
    const archive = page.getByRole('dialog',{name:'Past sessions',exact:true})
    await archive.getByRole('button',{name:/Open session:/}).click()
    await page.getByText('Study blocks',{exact:true}).click()
    await page.getByRole('button',{name:/Cancel a factor/}).click()
    await expect(page.getByLabel('Message tutor')).toBeDisabled()
    await page.getByRole('button',{name:'Back to active session'}).click()
    await page.getByRole('button',{name:/^Plan my session/}).click()
    const continuation = page.getByRole('button',{name:'Continue lesson',exact:true})
    await expect(continuation).toBeEnabled()
    expect(planningInputs.at(-1)).toMatch(/Prior unfinished work[\s\S]*prior-lesson/)
    const beforeAccept = prompts.length
    await continuation.click()
    const composer = page.getByLabel('Message tutor')
    await expect(composer).toHaveValue(sourceDraft)
    await expect(page.locator('.pinnedStudyPrompt')).toContainText('Why can we cancel this factor?')
    await expect(queue).toContainText('Cancel a factor')
    expect(store.workspace().studyQueue).toHaveLength(1)
    expect(store.workspace().studyQueue[0].blockId).not.toBe('prior-lesson')
    expect(prompts).toHaveLength(beforeAccept)
    await composer.press('Enter')
    await expect.poll(() => prompts.length).toBe(beforeAccept + 1)
    expect(prompts.at(-1)?.join('\n')).toContain('Why can we cancel this factor?')
    expect(prompts.at(-1)?.at(-1)).toContain(sourceDraft)
    expect(store.db.prepare("SELECT draft FROM blocks WHERE id='prior-lesson'").get()?.draft).toBe(sourceDraft)
    expect(store.db.prepare('SELECT count(*) AS n FROM observations').get()?.n).toBe(0)
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('study block titles render math in the header and queue, and orchestrator outputs stand out', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.setViewportSize({ width: 1800, height: 900 })
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('start lesson: Eigenvalues for $Av=\\lambda v$')
    await composer.press('Enter')
    const start = page.getByRole('button', { name: 'Start lesson', exact: true })
    await expect(start).toBeVisible()
    const styles = await page.evaluate(() => {
      const orch = document.querySelector<HTMLElement>('.orchestratorTurn .prose')
      const main = document.querySelector<HTMLElement>('main') ?? document.body
      const card = document.querySelector<HTMLElement>('.studyCard')
      const button = document.querySelector<HTMLElement>('.studyCard button.primary')
      return {
        orch: orch ? getComputedStyle(orch).color : '',
        main: getComputedStyle(main).color,
        cardBg: card ? getComputedStyle(card).backgroundColor : '',
        buttonBg: button ? getComputedStyle(button).backgroundColor : '',
      }
    })
    expect(styles.orch).toBe(styles.main)
    expect(styles.cardBg).not.toBe('rgba(0, 0, 0, 0)')
    expect(styles.buttonBg).not.toBe('')
    expect(styles.buttonBg).not.toBe(styles.cardBg)
    await start.click()
    const active = page.locator('.activeStudyCard')
    const headerTitle = active.locator('.stickyStudyTask')
    await expect(headerTitle.locator('.katex')).toBeVisible()
    await expect(headerTitle).not.toContainText('$Av')
    const queue = page.getByRole('region', { name: 'Session Plan' }).getByRole('region', { name: 'Study queue' })
    await expect(queue.locator('.queueTitle .katex').first()).toBeVisible()
    await expect(queue).not.toContainText('$Av')
    await page.getByRole('button', { name: 'Orchestrator · View plan' }).click()
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('study card brief stays in a collapsed dropdown and reaches the tutor', async ({
  page,
}) => {
  const { app, url, prompts } = await setup()
  try {
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('start briefed lesson')
    await composer.press('Enter')
    const offer = page.getByRole('article', { name: 'Suggested lesson: Algebraic elements over Q' })
    await expect(offer).toBeVisible()
    const offerBrief = offer.locator('.studyBriefDropdown')
    await expect(offerBrief).toBeVisible()
    await expect(offerBrief).not.toHaveAttribute('open', '')
    await expect(offer.getByText(/Stopping check:/)).toBeHidden()
    await offerBrief.locator('summary').click()
    await expect(offerBrief).toHaveAttribute('open', '')
    await expect(offer.getByText(/Stopping check:/)).toBeVisible()
    await offer.getByRole('button', { name: 'Start lesson', exact: true }).click()
    const active = page.locator('.activeStudyCard')
    await expect(active).toContainText('Algebraic elements over Q')
    const headerBrief = active.locator('.studyRole .studyBriefDropdown')
    await expect(headerBrief).toBeVisible()
    await expect(headerBrief).not.toHaveAttribute('open', '')
    await expect(active.getByText(/Stopping check:/)).toBeHidden()
    await expect(active.locator('.stickyStudyTask')).toContainText('Algebraic elements over Q')
    await expect(active.locator('.pinnedStudyPrompt')).toContainText('Algebraic elements over Q')
    expect(prompts.at(-1)?.join('\n')).toContain('Study brief')
    expect(prompts.at(-1)?.join('\n')).toContain('Stopping check')
    await headerBrief.locator('summary').click()
    await expect(active.getByText(/Stopping check:/)).toBeVisible()
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('lesson and problem study cards return to the main draft and reopen after reload', async ({
  page,
}) => {
  const { app, url, prompts } = await setup()
  try {
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('Plan my session')
    await composer.press('Enter')
    await expect(page.getByText('saved answer', { exact: true })).toBeVisible()
    await composer.fill('start lesson: Compactness')
    await composer.press('Enter')
    const offer = page.getByRole('article', { name: 'Suggested lesson: Compactness' })
    await offer.getByRole('button', { name: 'Start lesson' }).click()
    await expect(composer).toHaveValue('')
    await expect(page.getByRole('region', { name: 'Orchestrator chat' })).toContainText(
      'saved answer',
    )
    await expect(page.locator('.orchestratorContext + .activeStudyCard')).toContainText(
      'Compactness',
    )
    await expect(page.locator('.activeStudyCard')).toContainText(
      'Lesson opener: try an open cover of a closed interval.',
    )
    await expect(page).toHaveURL(url + '/')
    await composer.fill('Why do we need an open cover?')
    await composer.press('Enter')
    await expect(page.locator('.activeStudyCard')).toContainText('saved answer')
    await expect(page.locator('.activeStudyCard .studyCard')).toHaveCount(0)
    const lessonThinking = page.locator('.activeStudyCard details.thinkingDetails > summary')
    await lessonThinking.click()
    await expect(page.getByText('Lesson opener thinking preview')).toBeVisible()
    await expect
      .poll(() =>
        page.locator('.activeStudyCard').evaluate((card) => {
          const header = card.querySelector<HTMLElement>('.studyRole')
          const summary =
            card.querySelector<HTMLElement>('details.thinkingDetails[open] > summary')
          if (!header || !summary) return false
          const style = getComputedStyle(summary)
          return (
            style.position === 'sticky' &&
            Math.abs(parseFloat(style.top) - header.getBoundingClientRect().height) < 1.5
          )
        }),
      )
      .toBe(true)
    await composer.fill('lesson draft')
    await page.getByRole('button', { name: 'Pause', exact: true }).click()
    const lesson = page.getByRole('article', { name: 'lesson: Compactness' })
    await expect(lesson).toBeVisible()
    await composer.fill('main draft')
    await page.getByText('Draft saved').waitFor()
    await page.reload()
    await lesson.getByRole('button', { name: 'Resume' }).click()
    await expect(composer).toHaveValue('lesson draft')
    await page.getByRole('button', { name: 'Finish', exact: true }).click()
    await expect(lesson).toContainText('finished')
    await expect(page.getByLabel('Study recap: Compactness')).toContainText('Active study time')
    await expect(page.getByText('Study debrief received.', { exact: true })).toBeVisible()
    await expect(page.getByRole('article', { name: 'Suggested problem: Compactness follow-up' })).toBeVisible()
    await expect(composer).toBeEnabled()
    expect(prompts.at(-1)?.join('\n')).toContain('"title":"Compactness"')
    expect(prompts.at(-1)?.join('\n')).toContain('"event":"learner_clicked_finish"')
    expect(prompts.at(-1)?.join('\n')).toContain('"source":"lesson_opening","learner":null')
    expect(prompts.at(-1)?.join('\n')).toContain('"learner":"Why do we need an open cover?"')
    expect(prompts.at(-1)?.join('\n')).toContain('"originatingRequest":"start lesson: Compactness"')
    await expect(page.getByText(/^Debrief the study block/)).toHaveCount(0)
    await expect(page.getByText(/^I just finished the lesson/)).toHaveCount(0)
    await expect(composer).toHaveValue('main draft')
    await composer.fill('start problem: Prove uniqueness of limits')
    await composer.press('Enter')
    const problemOffer = page.getByRole('article', {
      name: 'Suggested problem: Prove uniqueness of limits',
    })
    await expect(problemOffer).toBeVisible()
    const beforeProblem = prompts.length
    await problemOffer.getByRole('button', { name: 'Start problem' }).click()
    await expect(page.locator('.activeStudyCard')).toContainText('Prove uniqueness of limits')
    expect(prompts).toHaveLength(beforeProblem)
    expect(prompts.at(-1)?.join('\n')).toContain('Recorded finished study cards')
    expect(prompts.at(-1)?.join('\n')).toContain('"title":"Compactness"')
    await page.getByRole('button', { name: 'Finish', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Collapse', exact: true })).toBeVisible()
    await expect(page.getByText('Study block conversation', { exact: true })).toHaveCount(0)
    await expect(page.getByLabel('Study recap: Prove uniqueness of limits')).toContainText('Active study time')
    await expect(page.getByText(/^I just finished the problem/)).toHaveCount(0)
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('one skill stays in one adaptive block through checks, practice, reload and a single debrief', async ({ page }) => {
  const { app, url, prompts } = await setup()
  try {
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    const send = async (text: string) => {
      await composer.fill(text)
      await composer.press('Enter')
    }
    await send('start lesson: Factor removable limits')
    await page.getByRole('button', { name: 'Start lesson', exact: true }).click()
    const pin = page.getByRole('region', { name: 'Current problem' })
    await expect(pin.locator('.katex')).toBeVisible()
    await send('(x-2)(x+2)')
    await expect(pin).toContainText('Evaluate the limit')
    await page.reload()
    await expect(pin).toContainText('Evaluate the limit')
    await expect(page.getByLabel('Tutor step').last()).toContainText('Evaluate the limit')
    await send('four')
    await expect(pin).toContainText('Factoring and cancellation')
    await expect(page.getByLabel('Tutor step')).toHaveCount(3)
    expect((await app.inject('/api/workspace')).json().cards).toHaveLength(1)
    expect(prompts).toHaveLength(4)
    await page.getByRole('button', { name: 'Finish', exact: true }).click()
    await expect(page.getByText('Study debrief received.')).toBeVisible()
    expect(prompts).toHaveLength(5)
    expect(prompts.at(-1)?.join('\n')).toContain('"prompt":"Factor $x^2-4$."')
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('legacy practice set offers start one cold part at a time with tracker, shared header and rich briefs', async ({
  page,
}) => {
  const { app, url, prompts, grade } = await setup()
  try {
    const targets: { id: string }[] = []
    for (const title of ['Alpha target', 'Beta target']) {
      const created = await app.inject({
        method: 'POST',
        url: '/api/targets',
        payload: {
          kind: 'procedure',
          title,
          action: `Solve ${title}`,
          countsWhen: 'Independent written work',
        },
      })
      expect(created.statusCode).toBe(200)
      targets.push(created.json())
    }
    await page.route('**/api/chat', (route) => {
      const body = route.request().postDataJSON()
      if (body.text === 'work one')
        grade({
          targetId: targets[0].id,
          turnId: body.turnId,
          outcome: 'correct',
          help: 'independent',
          reason: 'Correct first move',
        })
      if (body.text === 'work two')
        grade({
          targetId: targets[1].id,
          turnId: body.turnId,
          outcome: 'correct',
          help: 'independent',
          reason: 'Complete proof',
        })
      return route.continue()
    })
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('start practice set: Limits set')
    await composer.press('Enter')
    const offer = page.getByRole('article', { name: 'Suggested practice set: Limits set' })
    await expect(offer).toContainText('2 parts')
    await offer.getByRole('button', { name: 'Start practice set' }).click()
    const active = page.locator('.activeStudyCard')
    await expect(active.locator('.blockHeaderTop')).toContainText('Problem')
    await expect(active.locator('.blockHeaderMeta')).toContainText('Part 1 of 2')
    const tracker = page.getByRole('article', { name: 'Practice set: Limits set' })
    await expect(tracker).toContainText('0 of 2 verified')
    await expect(tracker.getByRole('button', { name: 'Start part 2' })).toBeHidden()
    let workspace = (await app.inject('/api/workspace')).json()
    expect(workspace.assignments[0]).toMatchObject({
      verified: 0,
      total: 2,
      complete: false,
      status: 'active',
    })
    expect(workspace.blocks.find((b: { id: string }) => b.id === workspace.assignments[0].parts[1].blockId)).toMatchObject({ status: 'paused' })

    await composer.fill('work one')
    const problem = active.getByRole('region', { name: 'Current problem' })
    await expect(problem).toContainText('Part one: expand by cofactors')
    await expect(problem).toBeInViewport()
    await composer.press('Enter')
    await expect(tracker).toContainText('1 of 2 verified')
    await expect(problem).toBeInViewport()
    await expect(active.locator('.blockHeaderMeta')).toContainText('1 of 2 verified')
    await page.getByRole('button', { name: 'Finish', exact: true }).click()
    await expect(page.getByText('Study debrief received.', { exact: true })).toBeVisible()
    const recap = page.getByLabel('Study recap: Part one: expand by cofactors')
    const nextPart = page.getByRole('button', { name: 'Continue to part 2' })
    await expect(nextPart).toBeInViewport()
    await expect(recap).toBeHidden()
    await tracker.getByText('Practice parts and saved recaps').click()
    await expect(recap).toContainText('Active study time')
    await expect(recap).toContainText('Problems covered')
    await expect(recap).toContainText('Alpha target')
    await expect(recap).toContainText('Correct first move')
    await expect(recap).toContainText('Observed strengths')
    expect(prompts.at(-1)?.join('\n')).toContain('"brief"')
    expect(prompts.at(-1)?.join('\n')).toContain('"reason":"Correct first move"')
    workspace = (await app.inject('/api/workspace')).json()
    expect(workspace.active.mode).toBe('learn')
    expect(workspace.assignments[0]).toMatchObject({
      verified: 1,
      total: 2,
      complete: false,
      status: 'paused',
    })

    await nextPart.click()
    await expect(active.locator('.blockHeaderMeta')).toContainText('Part 2 of 2')
    await expect(active).toContainText('Part two: prove the claim')
    await composer.fill('work two')
    await composer.press('Enter')
    await expect(active.locator('.blockHeaderMeta')).toContainText('2 of 2 verified')
    await expect(tracker).toContainText('Complete — every part has verified independent evidence.')
    await page.getByRole('button', { name: 'Finish', exact: true }).click()
    workspace = (await app.inject('/api/workspace')).json()
    expect(workspace.assignments[0]).toMatchObject({
      verified: 2,
      total: 2,
      complete: true,
      status: 'complete',
    })
    await page.reload()
    await expect(page.getByRole('article', { name: 'Practice set: Limits set' })).toContainText(
      'Complete',
    )
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('model overrides apply per role and persist across reload', async ({
  page,
}) => {
  const { app, url, modelsSeen } = await setup()
  try {
    await page.route('**/api/providers', (route) =>
      route.fulfill({
        json: {
          catalog: {
            'openai-codex': {
              connected: true,
              models: ['base-model', 'planner-model', 'lesson-model', 'practice-model', 'scratch-model', 'detour-model'],
              environment: false,
            },
            openrouter: { connected: false, models: [], environment: false },
          },
          login: 'idle',
        },
      }),
    )
    await page.goto(url)
    await page.getByText('Settings').click()
    await page.getByRole('tab', { name: 'Models' }).click()
    const setRole = async (label: string, model: string) => {
      await page.getByLabel(`Custom model for ${label}`).check()
      await page.getByLabel(`${label} model`).fill(model)
      await page.getByLabel(`${label} model`).press('Enter')
      await expect(page.getByLabel(`${label} model`)).toHaveValue(model)
    }
    await setRole('Planner (Deep Briefing)', 'planner-model')
    await setRole('Lessons', 'lesson-model')
    await setRole('Problems & Quick Checks', 'practice-model')
    await setRole('Scratch', 'scratch-model')
    await setRole('Detour', 'detour-model')
    await page.keyboard.press('Escape')

    await page.reload()
    await page.getByText('Settings').click()
    await page.getByRole('tab', { name: 'Models' }).click()
    await expect(page.getByLabel('Custom model for Planner (Deep Briefing)')).toBeChecked()
    await expect(page.getByLabel('Planner (Deep Briefing) model')).toHaveValue('planner-model')
    await expect(page.getByLabel('Custom model for Lessons')).toBeChecked()
    await expect(page.getByLabel('Lessons model')).toHaveValue('lesson-model')
    await expect(page.getByLabel('Custom model for Scratch')).toBeChecked()
    await expect(page.getByLabel('Scratch model')).toHaveValue('scratch-model')
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: 'Plan my session', exact: true }).click()
    const planWidget = page.getByRole('region', { name: 'Deep session briefing' })
    await expect(planWidget).toContainText('Eigenvalue review is due')
    await expect(planWidget).toHaveClass(/briefingSettled/)
    await expect(page.getByLabel('Send')).toBeVisible()
    expect(modelsSeen.at(-1)).toMatchObject({ model: 'planner-model' })

    const composer = page.getByLabel('Message tutor')
    await composer.fill('Plan my session')
    await composer.press('Enter')
    await expect(page.getByText('saved answer', { exact: true })).toBeVisible()
    expect(modelsSeen.at(-1)?.model).toBe('base-model')

    await composer.fill('start lesson: Compactness')
    await composer.press('Enter')
    const offer = page.getByRole('article', { name: 'Suggested lesson: Compactness' })
    await offer.getByRole('button', { name: 'Start lesson' }).click()
    await expect(page.locator('.activeStudyCard')).toContainText(
      'Lesson opener: try an open cover of a closed interval.',
    )
    expect(modelsSeen.at(-1)?.model).toBe('lesson-model')
    await composer.fill('question in lesson')
    await composer.press('Enter')
    await expect(page.locator('.activeStudyCard')).toContainText('saved answer')
    expect(modelsSeen.at(-1)?.model).toBe('lesson-model')
    await page.getByRole('button', { name: 'Finish', exact: true }).click()
    await expect(page.getByText('Study debrief received.', { exact: true })).toBeVisible()
    expect(modelsSeen.at(-1)?.model).toBe('base-model')

    await composer.fill('start problem: Prove uniqueness of limits')
    await composer.press('Enter')
    const problemOffer = page.getByRole('article', {
      name: 'Suggested problem: Prove uniqueness of limits',
    })
    await problemOffer.getByRole('button', { name: 'Start problem' }).click()
    await expect(page.locator('.activeStudyCard')).toContainText('Prove uniqueness of limits')
    await composer.fill('my proof')
    await composer.press('Enter')
    await expect(page.locator('.activeStudyCard')).toContainText('saved answer')
    expect(modelsSeen.at(-1)?.model).toBe('practice-model')

    await page.getByTitle('Scratch chat (Ctrl+J)').click()
    await page.getByLabel('Scratch message').fill('side question')
    await page.getByLabel('Scratch message').press('Enter')
    await expect(page.locator('.scratch')).toContainText('side answer')
    expect(modelsSeen.at(-1)).toMatchObject({ model: 'scratch-model', scratch: true })
    await page.getByText('Discard').click()

    await page.getByRole('button', { name: 'Detour', exact: true }).click()
    await page.getByText('Start 5-minute detour').click()
    const detourDialog = page.getByRole('dialog', { name: 'Prerequisite detour' })
    await detourDialog.getByLabel('Detour message').fill('Explain the lemma')
    await detourDialog.getByText('Send', { exact: true }).click()
    await expect(detourDialog).toContainText('side answer')
    expect(modelsSeen.at(-1)).toMatchObject({ model: 'detour-model', scratch: true })
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('Orchestrator task offers show selectable tasks and add chosen ones to Today', async ({
  page,
}) => {
  const { app, url } = await setup()
  try {
    await page.setViewportSize({ width: 1800, height: 900 })
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('add 10 tasks to test')
    await composer.press('Enter')
    await expect(page.getByText('Review these tasks and choose which to add.')).toBeVisible()
    const card = page.getByLabel('Suggested tasks: Ten task test')
    await expect(card).toBeVisible()
    await expect(card.locator('.taskModeBadge').first()).toBeVisible()
    const badge = card.locator('.taskModeBadge').first()
    expect((await badge.boundingBox())!.width).toBeLessThan(150)
    await expect(card.getByRole('checkbox')).toHaveCount(10)
    await card.getByRole('checkbox', { name: 'Test task 1', exact: true }).uncheck()
    await card.getByRole('button', { name: 'Add selected (9)' }).click()
    await expect(card).toContainText('Added 9 tasks to Session Plan.')
    await expect(card.getByText('Test task 2', { exact: true })).toHaveCSS('text-decoration-line', 'none')
    const today = (await app.inject('/api/today')).json()
    expect(today.tasks.map((task: { title: string }) => task.title)).toEqual(
      Array.from({ length: 9 }, (_, i) => `Test task ${i + 2}`),
    )
    expect(today.tasks[0].mode).toBe('practice')
    const planner = page.getByRole('region', { name: 'Session Plan' })
    await expect(planner.getByText('Test task 2', { exact: true })).toBeVisible()
    const taskRow = planner.locator('li.planItem').filter({ hasText: 'Test task 2' })
    await expect(taskRow.locator('.taskModeBadge.mode-practice')).toHaveText('Practice')
    const titleColors = await taskRow.locator('.planTitleBtn').evaluate(el => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--text)'
      el.append(probe)
      const colors = { title: getComputedStyle(el).color, neutral: getComputedStyle(probe).color }
      probe.remove()
      return colors
    })
    expect(titleColors.title).toBe(titleColors.neutral)
    await taskRow.getByRole('button', { name: 'Test task 2', exact: true }).click()
    await expect(taskRow.getByText('Mode: Practice')).toBeVisible()
    const dock = (await planner.boundingBox())!
    const chat = (await page.locator('footer .column').boundingBox())!
    expect(dock.width).toBeGreaterThanOrEqual(300)
    expect(dock.x).toBeGreaterThan(chat.x + chat.width)
    await expect(planner.getByText('Test task 1', { exact: true })).toHaveCount(0)
    const task = today.tasks.find((item: { title: string }) => item.title === 'Test task 2')
    await composer.fill(`mark test task done: ${task.id}`)
    await composer.press('Enter')
    const change = page.getByLabel('Suggested task change')
    const checkbox = planner.getByRole('checkbox', { name: task.title, exact: true })
    await expect(change).toBeVisible()
    await expect(checkbox).not.toBeChecked()
    await change.getByRole('button', { name: 'Mark done' }).click()
    await expect(checkbox).toBeChecked()
    await checkbox.click()
    await expect(checkbox).not.toBeChecked()
    await planner.getByRole('button', { name: 'Remove Test task 2', exact: true }).click()
    const removeDialog = page.getByRole('alertdialog', { name: 'Remove task?' })
    await expect(removeDialog).toContainText('The to-do stays saved.')
    await removeDialog.getByRole('button', { name: 'Remove' }).click()
    await expect(checkbox).toHaveCount(0)
    await page.reload()
    await expect(planner.getByText('Test task 3', { exact: true })).toBeVisible()
    await expect(checkbox).toHaveCount(0)
    await planner.getByText('Unscheduled to-dos',{exact:false}).click()
    await expect(planner.getByRole('button',{name:'Add to plan: Test task 2'})).toBeVisible()
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('Multiple task changes combine into one selectable confirmation card', async ({
  page,
}) => {
  const { app, url } = await setup()
  try {
    const titles = ['Batch task 1', 'Batch task 2', 'Batch task 3', 'Batch task 4']
    for (const title of titles)
      await app.inject({ method: 'POST', url: '/api/today', payload: { action: 'add', title } })
    const before = (await app.inject('/api/today')).json()
    const ids = before.tasks.map((task: { id: string }) => task.id)
    expect(ids).toHaveLength(4)
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill(`remove test tasks: ${ids.join(',')}`)
    await composer.press('Enter')
    await expect(
      page.getByText(
        'Confirm the deletion cards to remove those tasks. Nothing has been deleted yet.',
      ),
    ).toBeVisible()
    const card = page.getByLabel('Suggested task changes')
    await expect(card).toBeVisible()
    await expect(page.getByLabel('Suggested task change', { exact: true })).toHaveCount(0)
    await expect(card.getByRole('checkbox')).toHaveCount(5)
    const selectAll = card.getByRole('checkbox', { name: 'Select All' })
    const boxes = titles.map((title) =>
      card.getByRole('checkbox', { name: `Remove task ${title}` }),
    )
    await expect(selectAll).toBeChecked()
    for (const box of boxes) await expect(box).toBeChecked()
    await expect(card.getByRole('button', { name: 'Remove selected (4)' })).toBeVisible()

    await boxes[1].uncheck()
    await expect(selectAll).not.toBeChecked()
    await expect(card.getByRole('button', { name: 'Remove selected (3)' })).toBeVisible()

    await selectAll.check()
    await expect(selectAll).toBeChecked()
    for (const box of boxes) await expect(box).toBeChecked()

    await selectAll.click()
    await expect(selectAll).toBeChecked()
    for (const box of boxes) await expect(box).toBeChecked()

    await boxes[1].uncheck()
    await expect(selectAll).not.toBeChecked()
    await card.getByRole('button', { name: 'Remove selected (3)' }).click()
    await expect(card.getByText('Applied', { exact: true })).toHaveCount(3)
    await expect(boxes[1]).not.toBeChecked()
    const remaining = (await app.inject('/api/today')).json()
    expect(remaining.tasks.map((task: { title: string }) => task.title)).toEqual(['Batch task 2'])

    await expect(selectAll).not.toBeChecked()
    await selectAll.check()
    await expect(selectAll).toBeChecked()
    await expect(boxes[1]).toBeChecked()
    await card.getByRole('button', { name: 'Remove selected (1)' }).click()
    await expect(card.getByRole('button', { name: 'Applied' })).toBeDisabled()
    expect((await app.inject('/api/today')).json().tasks).toEqual([])
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('Orchestrator profile proposals require acceptance and save the note', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('remember that I prefer examples')
    await composer.press('Enter')
    await expect(page.getByText('I can remember that as a profile hypothesis.')).toBeVisible()
    const card = page.getByLabel('Suggested profile update: Global')
    await expect(card).toBeVisible()
    await expect(card).toContainText('Prefers concrete examples first.')
    expect((await app.inject('/api/today')).json().profiles).toEqual([])
    await card.getByRole('button', { name: 'Update profile' }).click()
    await expect(card).toContainText('Profile updated')
    expect((await app.inject('/api/today')).json().profiles).toEqual([
      { scope: '*', note: 'Prefers concrete examples first.' },
    ])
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
    const planner = page.getByRole('region', { name: 'Session Plan' })
    const toggle = page.getByRole('button', { name: 'Session Plan', exact: true })
    await expect(toggle).toBeVisible()
    await expect(planner).toBeHidden()
    const column = (await page.locator('footer .column').boundingBox())!
    await toggle.click()
    await expect(planner).toBeVisible()
    const box = (await planner.boundingBox())!
    expect(box.x + box.width).toBeGreaterThan(480 - 20)
    expect(box.width).toBeGreaterThanOrEqual(400)
    expect(box.y).toBeLessThan(120)
    const shifted = (await page.locator('footer .column').boundingBox())!
    expect(shifted.x).toBeCloseTo(column.x, 0)
    expect(shifted.width).toBeCloseTo(column.width, 0)
    await expect(page.getByRole('button', { name: 'Close Session Plan' })).toBeVisible()
    await page.getByRole('button', { name: 'Close Session Plan' }).click()
    await expect(planner).toBeHidden()
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('study memory: automatic receipt, edit, new prompt, manual note and removal', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('Algebra exam on May 20 covers ideals.')
    await composer.press('Enter')
    await page.getByText('Saved to study memory').click()
    const open = async () => {
      await page.getByRole('button', { name: 'Memory', exact: true }).click()
      await expect(page).toHaveURL(/#memory$/)
    }
    await open()
    const panel = page.getByRole('dialog', { name: 'Study memory' })
    await expect(panel.getByText('Saved exchanges')).toBeVisible()
    await expect(panel.getByText('Algebra exam on May 20 covers ideals.')).toBeVisible()
    await panel.getByRole('button', { name: 'Edit' }).click()
    await panel.getByLabel('Study note').fill('Exam moved to May 23')
    await panel.getByText('Save note').click()
    await expect(panel.getByText('Exam moved to May 23')).toBeVisible()
    await page.reload()
    await expect(panel.getByText('Exam moved to May 23')).toBeVisible()
    await panel.getByText('Back to chat').click()
    await composer.fill('What date is my exam?')
    await composer.press('Enter')
    await expect(page.getByText('May 23.', { exact: true })).toBeVisible()
    await open()
    await panel.getByText('Add note').click()
    await panel.getByLabel('Study note').fill('Next week: quotient rings')
    await panel.getByLabel('Inactive from (optional)').fill('2099-12-31')
    await panel.getByText('Save note').click()
    await expect(panel.getByText('Next week: quotient rings')).toBeVisible()
    await panel.getByRole('button',{name:'Archive',exact:true}).last().click()
    await panel.getByText(/Archived & expired · 1/).click()
    await panel.getByRole('button',{name:'Restore',exact:true}).click()
    await expect(panel.getByText(/Archived & expired · 0/)).toBeVisible()
    await panel.locator('.memoryItem').filter({hasText:'Exam moved to May 23'}).getByRole('button',{name:'Remove'}).click()
    await expect(panel.getByText('Exam moved to May 23')).toHaveCount(0)
    await panel.getByRole('checkbox').click()
    await expect(panel.getByRole('checkbox')).not.toBeChecked()
    await page.setViewportSize({ width: 390, height: 844 })
    await panel.getByText('Back to chat').click()
    for (const label of ['Memory', 'Context window', 'Session Plan'])
      await expect(page.getByRole('button', { name: label, exact: true })).toBeInViewport({ ratio: 1 })
  } finally { await app.close() }
})

test('settings tabs switch sections and themes apply across reloads', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.route('**/api/providers', (route) =>
      route.fulfill({
        json: {
          catalog: {
            'openai-codex': { connected: true, models: ['base-model'], environment: false },
            openrouter: { connected: false, models: [], environment: false },
          },
          login: 'idle',
        },
      }),
    )
    await page.goto(url)
    await page.getByText('Settings').click()
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    const tabs = dialog.getByRole('tab')
    await expect(tabs).toHaveCount(5)
    await expect(dialog.getByRole('tab', { name: 'Connections' })).toHaveAttribute('aria-selected', 'true')
    await dialog.getByRole('tab', { name: 'Tutor' }).click()
    await expect(dialog.getByLabel('Smooth streamed replies')).toBeVisible()
    await expect(dialog.getByLabel('OpenRouter API key')).toHaveCount(0)
    await dialog.getByRole('tab', { name: 'Models' }).click()
    await expect(dialog.getByText('Models by role', { exact: true })).toBeVisible()
    await dialog.getByRole('tab', { name: 'Data' }).click()
    await expect(dialog.getByRole('button', { name: 'Export study data' })).toBeVisible()
    await dialog.getByRole('tab', { name: 'Appearance' }).click()
    await dialog.getByRole('button', { name: 'Use Dracula theme' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dracula')
    const colors = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement)
      return {
        main: root.getPropertyValue('--main').trim(),
        side: root.getPropertyValue('--side').trim(),
        accent: root.getPropertyValue('--accent').trim(),
        rail: getComputedStyle(document.querySelector('.orchestratorRole') ?? document.documentElement)
          .borderInlineStartColor,
        background: getComputedStyle(document.documentElement).backgroundColor,
        stored: localStorage.getItem('manta-theme'),
      }
    })
    expect(colors.main).toBe('#282a36')
    expect(colors.side).toBe('#282a36')
    expect(colors.accent).toBe('#ff79c6')
    expect(colors.background).toBe('rgb(40, 42, 54)')
    expect(colors.stored).toBe('dracula')
    expect(colors.rail).not.toBe('rgba(187, 113, 66, 0.28)')
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dracula')
    await page.getByText('Settings').click()
    await page.getByRole('tab', { name: 'Appearance' }).click()
    await expect(page.getByRole('button', { name: 'Use Dracula theme' })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Use Nord theme' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'nord')
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--main').trim()))
      .toBe('#2e3440')
    await page.getByRole('button', { name: 'Use Manta theme' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'manta')
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('staged notebook pages show as thumbnails and attach to the active block', async ({ page }) => {
  const { app, store, dir, url } = await setup()
  try {
    await app.inject({
      method: 'POST',
      url: '/api/blocks',
      payload: { id: 'blk1', title: 'Limits', mode: 'learn', problem: 'Find the limit.', draft: '' },
    })
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    )
    mkdirSync(join(dir, 'files'), { recursive: true })
    writeFileSync(join(dir, 'files', 'pagefile1'), png)
    store.db.prepare("INSERT INTO courses(id,title) VALUES('nb','Notebook captures')").run()
    store.db
      .prepare(
        "INSERT INTO files(id,courseId,name,kind,role,status,hash,storageKey,createdAt) VALUES('pagefile1','nb','Algebra.note p.3 attach','image','material','ready','h','pagefile1',1)",
      )
      .run()
    store.db.prepare("INSERT INTO pages(fileId,number,text) VALUES('pagefile1',1,'')").run()
    store.db
      .prepare(
        `INSERT INTO relay_receipts(room,deliveryId,captureId,payloadType,fileId,state,targetBlockId,noteName,pageKey,pageNum,queuedMs,attempt,createdAt,updatedAt)
         VALUES('r','d1','c1','attach','pagefile1','staged',NULL,'Algebra.note','k1',3,0,1,1,1)`,
      )
      .run()
    await page.goto(url)
    const tray = page.getByLabel('Staged notebook pages')
    await expect(tray).toBeVisible()
    await expect(tray.locator('.receiptThumbBox')).toHaveCSS('width', '42px')
    await expect(tray.locator('.receiptThumbBox')).toHaveCSS('height', '54px')
    await expect(tray.getByRole('button', { name: /Pages: on \(0 attached\)/ })).toBeVisible()
    await expect(tray).not.toContainText('Algebra.note')
    await expect(tray).not.toContainText('Remove')
    await expect(tray.locator('.receiptRemove')).toHaveCSS('opacity', '0')
    await tray.getByRole('button', { name: 'Attach Algebra.note · p.3 to this block' }).click()
    await expect(tray.getByRole('button', { name: /Pages: on \(1 attached\)/ })).toBeVisible()
    await expect(tray.getByRole('button', { name: 'Attach Algebra.note · p.3 to this block' })).toHaveCount(0)
    await tray.locator('.receiptThumb').hover()
    await expect(tray.locator('.receiptRemove')).toHaveCSS('opacity', '1')
    await tray.getByRole('button', { name: 'Delete staged page' }).click()
    await expect(tray).toHaveCount(0)
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('sent Supernote page shows in the message and annotated pages pop up bottom right', async ({
  page,
}) => {
  const { app, store, dir, url } = await setup()
  try {
    await app.inject({
      method: 'POST',
      url: '/api/blocks',
      payload: { id: 'blk1', title: 'Limits', mode: 'learn', problem: 'Find the limit.', draft: '' },
    })
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAADwAAACMCAIAAACvVF1QAAAAgUlEQVR42u3OQQkAAAgEsIvj0wD2z2UNhcECLNXzTqSlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaUvWEgd+U+fz3bdAAAAAElFTkSuQmCC',
      'base64',
    )
    mkdirSync(join(dir, 'files'), { recursive: true })
    writeFileSync(join(dir, 'files', 'pagefile1'), png)
    store.db.prepare("INSERT INTO courses(id,title) VALUES('nb','Notebook captures')").run()
    store.db
      .prepare(
        "INSERT INTO files(id,courseId,name,kind,role,status,hash,storageKey,createdAt) VALUES('pagefile1','nb','Algebra.note p.3 attach','image','material','ready','h','pagefile1',1)",
      )
      .run()
    store.db.prepare("INSERT INTO pages(fileId,number,text) VALUES('pagefile1',1,'')").run()
    store.db
      .prepare(
        `INSERT INTO relay_receipts(room,deliveryId,captureId,payloadType,fileId,state,targetBlockId,noteName,pageKey,pageNum,queuedMs,attempt,createdAt,updatedAt)
         VALUES('r','d1','c1','attach','pagefile1','staged','blk1','Algebra.note','k1',3,0,1,1,1)`,
      )
      .run()
    await page.goto(url)
    await expect(page.getByLabel('Staged notebook pages')).toContainText(/Pages: on \(1 attached\)/)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('check my page')
    await composer.press('Enter')
    await expect(composer).toHaveValue('')
    await expect(page.getByLabel('Staged notebook pages')).toHaveCount(0)
    const sent = page.locator('.userTurn').last()
    await expect(sent.locator('.userAttachments .receiptThumbBox')).toBeVisible()
    const popover = page.locator('.pagePopover')
    await expect(popover).toHaveCount(0)
    await expect(popover).toContainText('Check this line')
    await expect(popover).toContainText('Key step')
    await expect(popover.locator('.pagePopoverMark.correction')).toHaveCount(1)
    await expect(popover.locator('.pagePopoverMark.key')).toHaveCount(1)
    await expect(popover.locator('.pagePopoverCanvas')).toBeVisible()
    await expect(popover).toContainText('Algebra.note · p.3')
    await popover.locator('.pagePopoverMark.correction').click()
    await popover.getByRole('button', { name: 'Reference #1' }).click()
    await expect(composer).toHaveValue(/About annotation #1/)
    await expect(sent.locator('.user')).toHaveText('check my page')
    await expect(sent.locator('.userAttachments .receiptThumbBox')).toBeVisible()
    await expect(page.getByLabel('Staged notebook pages')).toHaveCount(0)
    await popover.getByRole('button', { name: 'Close page annotations' }).click()
    await expect(popover).toHaveCount(0)
    const reopen = page.locator('.annotationOpen')
    await expect(reopen).toHaveCount(1)
    await reopen.click()
    await expect(popover).toBeVisible()
    await expect(popover).toContainText('Check this line')
    await page.keyboard.press('Escape')
    await expect(popover).toHaveCount(0)
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('annotated pages across multiple sent pages navigate with arrows and page count', async ({
  page,
}) => {
  const { app, store, dir, url } = await setup()
  try {
    await app.inject({
      method: 'POST',
      url: '/api/blocks',
      payload: { id: 'blk1', title: 'Limits', mode: 'learn', problem: 'Find the limit.', draft: '' },
    })
    const pngs = [
      'iVBORw0KGgoAAAANSUhEUgAAADwAAACMCAIAAACvVF1QAAAAgUlEQVR42u3OQQkAAAgEsIvj0wD2z2UNhcECLNXzTqSlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaUvWEgd+U+fz3bdAAAAAElFTkSuQmCC',
      'iVBORw0KGgoAAAANSUhEUgAAAKAAAABaCAIAAACwpMoFAAAAo0lEQVR42u3RQQ0AAAjEsJPDEwH414UPaDIFa6pHh4sFgAVYgAVYgAVYgAELsAALsAALsAADFmABFmABFmABFmDAAizAAizAAizAgAVYgAVYgAVYgAELsAALsAALsAALMGABFmABFmABFmDAAizAAizAAizAgF0ALMACLMACLMACDFiABViABViABRiwAAuwAAuwAAuwAAMWYAEWYAEWYAH+1QKpkIbhJzltrQAAAABJRU5ErkJggg==',
    ]
    mkdirSync(join(dir, 'files'), { recursive: true })
    store.db.prepare("INSERT INTO courses(id,title) VALUES('nb','Notebook captures')").run()
    for (const [index, [id, pageNum]] of (
      [
        ['pagefile1', 3],
        ['pagefile2', 4],
      ] as const
    ).entries()) {
      writeFileSync(join(dir, 'files', id), Buffer.from(pngs[index], 'base64'))
      store.db
        .prepare(
          "INSERT INTO files(id,courseId,name,kind,role,status,hash,storageKey,createdAt) VALUES(?,'nb',?,'image','material','ready',?,?,1)",
        )
        .run(id, `Algebra.note p.${pageNum} attach`, id, id)
      store.db.prepare('INSERT INTO pages(fileId,number,text) VALUES(?,1,\'\')').run(id)
      store.db
        .prepare(
          `INSERT INTO relay_receipts(room,deliveryId,captureId,payloadType,fileId,state,targetBlockId,noteName,pageKey,pageNum,queuedMs,attempt,createdAt,updatedAt)
           VALUES('r',?,?,'attach',?,'staged','blk1','Algebra.note','k1',?,0,1,1,1)`,
        )
        .run(`d-${id}`, `c-${id}`, id, pageNum)
    }
    await page.route('**/api/files/pagefile2/original', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 500))
      await route.continue()
    })
    await page.goto(url)
    const composer = page.getByLabel('Message tutor')
    await composer.fill('check both pages')
    await composer.press('Enter')
    await expect(page.getByText('Checked your pages.', { exact: true })).toBeVisible()
    const sent = page.locator('.userTurn').last()
    await expect(sent.locator('.userAttachments .receiptThumbBox')).toHaveCount(2)
    const popover = page.locator('.pagePopover')
    await expect(popover).toBeVisible()
    await expect(popover.locator('.pagePopoverTitle')).toContainText('Algebra.note · p.3')
    await expect(popover.locator('.pagePopoverTitle')).toContainText('1 / 2')
    await expect(popover.locator('.pagePopoverNav')).toContainText('Page 1 of 2')
    await expect(popover).toContainText('Check this line')
    await expect(popover).toContainText('Key step')
    await expect(popover.locator('.pagePopoverMark.correction')).toHaveCount(1)
    const previewBox = popover.locator('.pagePopoverPreview')
    const beforeBox = (await popover.boundingBox())!
    const beforePreview = (await previewBox.boundingBox())!
    await page.evaluate(() => {
      const w = window as unknown as { __skeletonHits: number; __skeletonObs: MutationObserver }
      w.__skeletonHits = 0
      const obs = new MutationObserver((records) => {
        for (const record of records)
          for (const node of record.addedNodes)
            if (
              node instanceof HTMLElement &&
              (node.matches('.pagePopoverSkeletonFrame') ||
                node.querySelector('.pagePopoverSkeletonFrame'))
            )
              w.__skeletonHits++
      })
      obs.observe(document.body, { childList: true, subtree: true })
      w.__skeletonObs = obs
    })
    await page.keyboard.press('ArrowRight')
    await expect(popover.locator('.pagePopoverTitle')).toContainText('Algebra.note · p.4')
    await expect(popover.locator('.pagePopoverTitle')).toContainText('2 / 2')
    await expect(popover.locator('.pagePopoverNav')).toContainText('Page 2 of 2')
    await expect(popover).toContainText('Check second page')
    await expect(popover).not.toContainText('Check this line')
    await expect(popover.locator('.pagePopoverSkeletonFrame')).toHaveCount(0)
    const afterBox = (await popover.boundingBox())!
    const afterPreview = (await previewBox.boundingBox())!
    expect(Math.abs(afterBox.height - beforeBox.height)).toBeLessThan(1)
    expect(Math.abs(afterPreview.height - beforePreview.height)).toBeLessThan(1)
    await expect(popover.locator('.pagePopoverMark.hint')).toHaveCount(1)
    const markBox = (await popover.locator('.pagePopoverMark.hint').boundingBox())!
    const canvasBox = (await popover.locator('.pagePopoverCanvas').boundingBox())!
    expect(markBox.x).toBeGreaterThanOrEqual(canvasBox.x - 1)
    expect(markBox.x + markBox.width).toBeLessThanOrEqual(canvasBox.x + canvasBox.width + 1)
    expect(markBox.y).toBeGreaterThanOrEqual(canvasBox.y - 1)
    expect(markBox.y + markBox.height).toBeLessThanOrEqual(canvasBox.y + canvasBox.height + 1)
    expect(
      await page.evaluate(() => {
        const w = window as unknown as { __skeletonHits: number; __skeletonObs: MutationObserver }
        w.__skeletonObs.disconnect()
        return w.__skeletonHits
      }),
    ).toBe(0)
    await popover.getByRole('button', { name: 'Next annotated page' }).click()
    await expect(popover.locator('.pagePopoverNav')).toContainText('Page 1 of 2')
    await popover.getByRole('button', { name: 'Previous annotated page' }).click()
    await expect(popover.locator('.pagePopoverNav')).toContainText('Page 2 of 2')
    await page.keyboard.press('ArrowLeft')
    await expect(popover.locator('.pagePopoverNav')).toContainText('Page 1 of 2')
    await popover.getByRole('button', { name: 'Close page annotations' }).click()
    await expect(popover).toHaveCount(0)
    const reopenButtons = page.locator('.annotationOpen')
    await expect(reopenButtons).toHaveCount(2)
    await reopenButtons.last().click()
    await expect(popover).toBeVisible()
    await expect(popover.locator('.pagePopoverTitle')).toContainText('Algebra.note · p.4')
    await expect(popover.locator('.pagePopoverNav')).toContainText('Page 2 of 2')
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

test('readiness: course drill-down, heatmap modes, filters and scoped practice keep drafts', async ({
  page,
}) => {
  const { app, store, url } = await setup()
  try {
    await app.inject({
      method: 'POST',
      url: '/api/courses',
      payload: { id: 'c9', title: 'Readiness Course' },
    })
    const createTarget = async (payload: Record<string, unknown>) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/targets',
        payload: {
          action: 'Solve independently',
          countsWhen: 'Independent written work',
          courseId: 'c9',
          ...payload,
        },
      })
      expect(res.statusCode, res.body).toBe(200)
      return res.json() as { id: string }
    }
    const definition = await createTarget({
      kind: 'definition',
      title: 'Diagonalize a matrix',
      section: 'Chapter 1',
      subsection: '1.1 Basics',
      sortOrder: 2,
    })
    const theorem = await createTarget({
      kind: 'theorem',
      title: 'Spectral theorem',
      section: 'Chapter 1',
      subsection: '1.2 Proofs',
      sortOrder: 1,
    })
    const procedure = await createTarget({
      kind: 'procedure',
      title: 'Row reduction',
      section: 'Chapter 2',
      subsection: '2.1 Methods',
      sortOrder: 1,
    })
    const excluded = await createTarget({
      kind: 'proof',
      title: 'Excluded challenge proof',
      section: 'Chapter 3',
      sortOrder: 0,
    })
    const excludeRes = await app.inject({
      method: 'POST',
      url: `/api/targets/${excluded.id}/exclude`,
      payload: { excluded: true },
    })
    expect(excludeRes.statusCode).toBe(200)

    // Seed one recorded miss so the theorem is Weak and Due with original attempt evidence.
    const submittedAt = Date.now() - 2 * 86_400_000
    const problem = 'State and prove the spectral theorem.'
    store.db.prepare(
      `INSERT OR IGNORE INTO blocks(id,title,mode,problem,draft,status,elapsedMs,updatedAt,creationHash)
       VALUES('parent','Study chat','learn','','','paused',0,?,'parent')`,
    ).run(submittedAt)
    store.db
      .prepare(
        `INSERT INTO blocks(id,title,mode,problem,draft,status,elapsedMs,updatedAt,creationHash)
         VALUES('attempt-block','Spectral attempt','practice',?,'','paused',0,?,'attempt-block')`,
      )
      .run(problem, submittedAt)
    store.db
      .prepare(
        "INSERT INTO study_cards(blockId,parentId,afterOrdinal,kind) VALUES('attempt-block','parent',0,'problem')",
      )
      .run()
    store.db
      .prepare('INSERT INTO card_links(blockId,courseId,targetIds) VALUES(?,?,?)')
      .run('attempt-block', 'c9', JSON.stringify([theorem.id]))
    store.db
      .prepare('INSERT INTO card_basis(blockId,intent,statement,bases) VALUES(?,?,?,?)')
      .run(
        'attempt-block',
        'exam',
        problem,
        JSON.stringify({
          [theorem.id]: {
            file: 'book',
            page: 1,
            key: 'spectral-proof',
            level: 'exam',
            production: true,
          },
        }),
      )
    store.db
      .prepare(
        `INSERT INTO turns(id,blockId,ordinal,userText,intent,status,createdAt)
         VALUES('attempt-turn','attempt-block',1,'work','message','complete',?)`,
      )
      .run(submittedAt)
    store.db
      .prepare(
        `INSERT INTO attempts(id,blockId,promptAsShown,intended,submittedAt,mode,assessmentStatus)
         VALUES('attempt-turn','attempt-block',?,? ,?,'practice','assessed')`,
      )
      .run(problem, JSON.stringify([theorem.id]), submittedAt)
    store.db
      .prepare(
        "INSERT INTO attempt_work(turnId,attemptId,revision,files) VALUES('attempt-turn','attempt-turn',0,'[]')",
      )
      .run()
    store.db
      .prepare(
        `INSERT INTO assessments(id,attemptId,source,effective,supersedesId,note,createdAt)
         VALUES('attempt-assess','attempt-turn','tutor',1,NULL,NULL,?)`,
      )
      .run(submittedAt)
    store.db
      .prepare(
        `INSERT INTO observations(id,attemptId,assessmentId,targetId,revision,sourceRef,outcome,help,failureMode,reason,createdAt)
         VALUES('attempt-obs','attempt-turn','attempt-assess',?,0,'turn:attempt-turn','missed','independent','proof_gap','Missing hypothesis.',?)`,
      )
      .run(theorem.id, submittedAt)

    await page.goto(url)
    const draft = page.getByLabel('Message tutor')
    await draft.fill('unfinished draft before readiness')
    await expect(page.getByText('Draft saved')).toBeVisible()
    const before = (await app.inject('/api/workspace')).json()
    const originalBlockId = before.active.id

    await page.getByRole('button', { name: 'Courses' }).click()
    const drawer = page.getByRole('dialog', { name: 'Courses' })
    await expect(page.getByLabel('Current course')).toContainText('Readiness Course')
    await drawer.getByRole('button',{name:'Progress',exact:true}).click()
    await expect(drawer.getByRole('button', { name: 'Progress', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(drawer.getByText('Delayed exam coverage · 0/3')).toBeVisible()
    await expect(drawer.getByText(/Excluded 1 · not counted in totals/)).toBeVisible()
    await expect(drawer.getByText(/Counts use mapped skills only/)).toBeVisible()
    await expect(drawer.getByRole('heading', { name: 'Chapter 1' })).toBeVisible()
    await expect(drawer.getByText('Theory 0/2 · Comp 0/0')).toBeVisible()
    await expect(drawer.getByRole('button', { name: 'Practice weak' })).toBeEnabled()
    await expect(
      drawer.locator('.readinessActions').getByRole('button', { name: 'Recall', exact: true }),
    ).toBeEnabled()
    await expect(drawer.getByRole('heading', { name: 'Learning outcomes' })).toBeVisible()
    await expect(drawer.getByText('7-day retention')).toBeVisible()
    await expect(drawer.getByText(/Sample size n = 0/).first()).toBeVisible()
    await expect(drawer.getByText('Insufficient data', { exact: false }).first()).toBeVisible()
    await expect(drawer.getByText(/No repeated effective failure mode/)).toBeVisible()

    // Skill Tiles is the default; the missed theorem has a readable Weak/Due label.
    await expect(drawer.getByRole('button', { name: 'Skill Tiles' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    const weakTile = drawer.locator('button.skillTile[aria-label*="Spectral theorem"]')
    await expect(weakTile).toBeVisible()
    await expect(drawer.locator(`#rt-${theorem.id}`)).toContainText('Spectral theorem')
    await expect(
      drawer.locator('button.skillTile[aria-label*="Diagonalize a matrix"]'),
    ).toHaveAttribute('aria-label', /Untested/)

    // Type Matrix navigation selects the chapter, switches detail view and highlights the kind.
    await drawer.getByRole('button', { name: 'Type Matrix' }).click()
    await expect(drawer.getByRole('table', { name: 'Type Matrix heatmap' })).toBeVisible()
    const cell = drawer.getByRole('button', { name: /Chapter 2 Procedures: 0 of 1 exam-ready/ })
    await expect(cell).toBeVisible()
    await cell.click()
    await expect(drawer.getByRole('button', { name: 'By Problem Type' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(drawer.locator('.kindGroup.highlight')).toContainText('Procedures')

    // Filters reconcile counts with the mixed course and can be driven by keyboard.
    const filters = drawer.getByRole('group', { name: 'Readiness filters' })
    await filters.getByRole('button', { name: 'All' }).focus()
    await page.keyboard.press('ArrowRight')
    await expect(filters.getByRole('button', { name: 'Theory' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(drawer.getByText('Showing 2 of 3 mapped skills')).toBeVisible()
    await filters.getByRole('button', { name: 'Computation' }).click()
    await expect(drawer.getByText('Showing 1 of 3 mapped skills')).toBeVisible()
    await filters.getByRole('button', { name: 'Due' }).click()
    await expect(drawer.getByText('Showing 1 of 3 mapped skills')).toBeVisible()
    await filters.getByRole('button', { name: 'Weak' }).click()
    await expect(drawer.getByText('Showing 1 of 3 mapped skills')).toBeVisible()
    await filters.getByRole('button', { name: 'All' }).click()
    await expect(drawer.getByText('3 mapped skills')).toBeVisible()

    // Clicking a Skill Tile navigates to the target; its disclosure exposes rubric,
    // original attempt evidence and scoped actions.
    await drawer.getByRole('button', { name: 'Skill Tiles' }).click()
    await drawer.locator('button.skillTile[aria-label*="Spectral theorem"]').click()
    await expect(drawer.getByRole('heading', { name: 'Chapter 1' })).toBeVisible()
    const theoremRow = drawer.locator(`#rt-${theorem.id}`)
    await expect(theoremRow).toContainText('Counts when: Independent written work')
    await expect(theoremRow).toContainText('proof_gap')
    await theoremRow.getByRole('button', { name: 'Spectral attempt' }).click()
    await expect(page.getByRole('button', { name: 'Back to active session' })).toBeVisible()
    await page.getByRole('button', { name: 'Back to active session' }).click()
    await expect(draft).toHaveValue('unfinished draft before readiness')

    // Empty chapter under a filter stays explicit rather than looking like failure.
    await page.getByRole('button', { name: 'Courses' }).click()
    await drawer.getByRole('button',{name:'Progress',exact:true}).click()
    await drawer.getByRole('button', { name: /Ch 2/ }).click()
    await filters.getByRole('button', { name: 'Theory' }).click()
    await expect(drawer.getByText('No skills in this chapter match the current filter.')).toBeVisible()
    await filters.getByRole('button', { name: 'All' }).click()

    // + Plan adds a scoped target to Today and announces it.
    const procedureRow = drawer.locator(`#rt-${procedure.id}`)
    await procedureRow.getByRole('button', { name: '+ Plan' }).click()
    await expect(drawer.getByText('Added “Row reduction” to Today.')).toBeVisible()
    const today = (await app.inject('/api/today')).json()
    expect(today.tasks.some((task: { targetId?: string }) => task.targetId === procedure.id)).toBe(
      true,
    )

    // Scoped practice flushes the draft, starts a card, and preserves the old draft.
    await procedureRow.getByRole('button', { name: 'Practice', exact: true }).click()
    await expect(drawer).toHaveCount(0)
    await expect(page.getByText('Practice: Row reduction').first()).toBeVisible()
    const after = (await app.inject('/api/workspace')).json()
    expect(after.active.title).toBe('Practice: Row reduction')
    expect(after.active.mode).toBe('learn')
    const original = (
      await app.inject(`/api/blocks/${originalBlockId}`)
    ).json()
    expect(original.draft).toBe('unfinished draft before readiness')
    expect(original.status).toBe('paused')
    expect(anewCard(after, procedure.id)).toBe(true)

    function anewCard(workspace: { active: { id: string } }, targetId: string) {
      const row = store.db
        .prepare('SELECT targetIds FROM card_links WHERE blockId=?')
        .get(workspace.active.id) as { targetIds: string } | undefined
      return !!row && (JSON.parse(row.targetIds) as string[]).includes(targetId)
    }
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('readiness: recall starts a scoped blank-page check and empty course shows the mapping prompt', async ({
  page,
}) => {
  const { app, store, url } = await setup()
  try {
    await app.inject({
      method: 'POST',
      url: '/api/courses',
      payload: { id: 'empty', title: 'Empty Course' },
    })
    await app.inject({
      method: 'POST',
      url: '/api/courses',
      payload: { id: 'recall', title: 'Recall Course' },
    })
    const targetRes = await app.inject({
      method: 'POST',
      url: '/api/targets',
      payload: {
        kind: 'definition',
        title: 'Eigenvalue definition',
        action: 'State it',
        countsWhen: 'From memory',
        courseId: 'recall',
        section: 'Chapter 1',
      },
    })
    const target = targetRes.json() as { id: string }
    await page.goto(url)
    await page.getByRole('button', { name: 'Courses' }).click()
    // The first course is empty: choose the later course in the picker to test.
    await page.getByLabel('Current course').selectOption('empty')
    await page.getByRole('button', { name: 'Course Map', exact: true }).click()
    await page.getByRole('button', { name: 'Progress', exact: true }).click()
    await expect(page.getByText('No skills mapped for this course yet')).toBeVisible()
    await page.getByRole('button', { name: 'Add materials' }).click()
    await expect(page.getByLabel('Search course files')).toBeVisible()
    await page.getByLabel('Current course').selectOption('recall')
    const drawer = page.getByRole('dialog', { name: 'Courses' })
    await drawer.getByRole('button',{name:'Progress',exact:true}).click()
    await expect(drawer.getByRole('button', { name: 'Progress', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await drawer
      .locator(`#rt-${target.id}`)
      .getByRole('button', { name: 'Recall', exact: true })
      .click()
    await expect(drawer).toHaveCount(0)
    const workspace = (await app.inject('/api/workspace')).json()
    expect(workspace.active.problem).toBe('State Eigenvalue definition from memory, including all conditions.')
    const card = store.db
      .prepare('SELECT kind FROM study_cards WHERE blockId=?')
      .get(workspace.active.id) as { kind: string }
    expect(card.kind).toBe('check')
    const links = store.db
      .prepare('SELECT targetIds FROM card_links WHERE blockId=?')
      .get(workspace.active.id) as { targetIds: string }
    expect(JSON.parse(links.targetIds)).toEqual([target.id])
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('session duration switches to hours and minutes', async ({ page }) => {
  const { app, url } = await setup()
  try {
    await page.goto(url)
    await page.getByRole('button', { name: '8h', exact: true }).click()
    const slider = page.getByRole('slider', { name: 'Session duration' })
    await slider.press('End')
    await slider.press('ArrowLeft')
    await expect(page.locator('.sessionDuration')).toHaveText('Session time · 11h59m')
    await expect(slider).toHaveAttribute('aria-valuetext', '11 hours 59 minutes')
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('curriculum: 44 unmapped sections, manual action and separate extraction route', async ({
  page,
}) => {
  const { app, url } = await setup()
  try {
    const path = '/api/courses/la/curriculum'
    await app.inject({
      method: 'POST',
      url: '/api/courses',
      payload: { id: 'la', title: 'Linear Algebra' },
    })
    await app.inject({
      method: 'POST',
      url: '/api/courses/la/files?name=notes.txt&role=textbook',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('Chapter 1 Spaces\f1.1 Subspaces'),
    })
    const {
      revision,
      files: [file],
    } = (await app.inject(path)).json()
    const changes = Array.from({ length: 44 }, (_, i) => ({
      op: 'add',
      title: `Section ${i + 1} · Subspaces and linear independence`,
      source: { file: file.id, stamp: file.stamp, from: 1, to: 2 },
    }))
    const added = await app.inject({
      method: 'POST',
      url: path,
      payload: { key: 'init', revision, changes },
    })
    expect(added.statusCode).toBe(200)
    await page.route('**/api/providers', (r) =>
      r.fulfill({
        json: {
          catalog: {
            'openai-codex': { connected: true, models: ['base-model', 'extract-model'] },
            openrouter: { connected: false, models: [] },
          },
          login: 'idle',
        },
      }),
    )
    const calls: { model: string; effort: string; section?: string }[] = []
    await page.route('**/curriculum/analyze', (route) => {
      calls.push(route.request().postDataJSON())
      return route.fulfill({ status: 400, json: { message: 'Captured' } })
    })
    await page.route('**/plan/propose', (route) => {
      calls.push(route.request().postDataJSON())
      return route.fulfill({ status: 400, json: { message: 'Captured' } })
    })
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    await page.goto(url)
    await page.getByText('Settings').click()
    await page.getByRole('tab', { name: 'Models' }).click()
    const label = 'Course & Skill Extraction'
    await page.getByLabel(`Custom model for ${label}`).check()
    await page.getByLabel(`${label} model`).fill('extract-model')
    await page.getByLabel(`${label} model`).press('Enter')
    await page.getByLabel(`${label} reasoning effort`).selectOption('low')
    await page.reload()
    await click('Courses')
    await click('Progress')
    await expect(page.getByText('Show all 44 incomplete sections')).toBeVisible()
    const manual = page.getByRole('button', { name: '+ Add skill manually' })
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 780 })
      await expect(manual).toBeVisible()
      expect(
        await manual.evaluate((el) => {
          const r = document.createRange()
          r.selectNodeContents(el)
          return r.getClientRects().length
        }),
      ).toBe(1)
      expect(
        await page.locator('.drawer').evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1)
    }
    await click('+ Add skill manually')
    await expect(page.locator('.readiness form')).toBeVisible()
    const selected = added.json().topics[39].id
    await page
      .locator('.readiness form')
      .getByRole('combobox', { name: 'Existing section', exact: true })
      .selectOption(selected)
    await page.locator('.readiness form').getByLabel('Title', {exact:true}).fill('Find a linearly independent subset')
    await click('Add skill')
    await expect(page.getByText('Skill added.', {exact:true})).toBeVisible()
    const after = (await app.inject(path)).json()
    expect(after.topics).toHaveLength(44)
    expect(after.topics[39].targets).toEqual([after.skills[0].id])
    await page.setViewportSize({ width: 1440, height: 900 })
    await click('Edit course')
    expect(calls).toHaveLength(0)
    await page.locator('.courseUpdate summary').first().click()
    await click('Build course')
    await expect.poll(() => calls.length).toBe(1)
    await page.locator('.courseTopic > summary').first().click()
    await page.getByRole('button', { name: 'Map skills for study' }).first().click()
    await expect.poll(() => calls.length).toBe(2)
    await click('Materials')
    await click('Brief')
    await click('Build course')
    await expect.poll(() => calls.length).toBe(3)
    expect(calls[1].section).toBe(added.json().topics[0].id)
    for (const c of calls) expect(c).toMatchObject({ model: 'extract-model', effort: 'low' })
    await page.reload()
    await page.getByText('Settings').click()
    await page.getByRole('tab', { name: 'Models' }).click()
    await page.getByLabel(`Custom model for ${label}`).uncheck()
    await page.reload()
    await click('Courses')
    await click('Edit course')
    await page.locator('.courseUpdate summary').first().click()
    await click('Build course')
    await expect.poll(() => calls.length).toBe(4)
    expect(calls[3].model).toBe('base-model')
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('curriculum: failed build survives reload; running recovery never rebills or trusts missing citations',async({page})=>{
  let calls=0, release!:()=>void
  const hold=new Promise<void>(r=>{release=r})
  const {app,url}=await setup(undefined,{analyze:async prompt=>{
    const input=JSON.parse(prompt.split('\n').at(-1)!)
    expect(input.course).toBe('Real Analysis II')
    if(++calls===1)return '{'
    await hold
    return JSON.stringify({topics:input.headings.map((h:{from:number;title:string})=>({...h,file:input.primary,page:h.from===1?1:999,scope:'included',reason:'Script'}))})
  }})
  const click=(name:string)=>page.getByRole('button',{name,exact:true}).click()
  try{
    await page.goto(url);await click('Courses');await page.getByLabel('Course title').fill('Real Analysis II');await click('Add course')
    await page.locator('label.file',{hasText:'Add material'}).locator('input').setInputFiles({name:'script.txt',mimeType:'text/plain',buffer:Buffer.from('Chapter 1 Functions\fChapter 2 Sequences')})
    await expect(page.getByText('script.txt')).toBeVisible();await click('Review curriculum')
    await expect(page.getByLabel(/confirmed the course boundaries/)).toBeDisabled()
    await click('Build course');await expect(page.getByText(/invalid JSON/)).toBeVisible()
    await page.reload();await click('Courses');await click('Course Map');await click('Edit course')
    await expect(page.getByText(/Analysis failed.*invalid JSON/)).toBeVisible()
    await click('Build course');await expect.poll(()=>calls).toBe(2)
    await page.reload();await click('Courses');await click('Course Map');await click('Edit course')
    await expect(page.locator('.courseJob')).toBeVisible()
    await expect(page.getByRole('button',{name:'Build course'})).toBeDisabled()
    release()
    await expect(page.getByLabel('Scope of Chapter 2 Sequences')).toHaveValue('uncertain')
    await click('Accept outline')
    await expect(page.getByRole('heading',{name:'Curriculum · 1 included'})).toBeVisible()
    expect(calls).toBe(2)
  }finally{release();app.server.closeAllConnections();await app.close()}
})

test('curriculum: analyze materials once, recover pending review, map and launch one section',async({page})=>{
  const requests:number[][]=[]
  const {app,url,planningInputs}=await setup(undefined,{analyze:prompt=>{
    const body=JSON.parse(prompt.split('\n').at(-1)!)
    requests.push(body.excerpts.map((p:{page:number})=>p.page))
    return JSON.stringify(body.section?{complete:true,skills:[{title:'Prove uniform convergence',action:'Give a uniform bound',countsWhen:'Bound the error independently of the argument.',page:2,kind:'proof',level:'standard'}]}:{topics:body.headings.map((h:{title:string;from:number})=>({...h,file:body.primary,page:h.from,scope:'included',reason:'Required by script'}))})
  }})
  try{
    await page.goto(url)
    const click=(name:string)=>page.getByRole('button',{name,exact:true}).click()
    await click('Courses');await page.getByLabel('Course title').fill('Real Analysis II');await click('Add course')
    await expect(page.getByText('No course files yet.')).toBeVisible()
    await page.locator('label.file',{hasText:'Add material'}).locator('input').setInputFiles({name:'script.txt',mimeType:'text/plain',buffer:Buffer.from('Chapter 3 Sequences\fChapter 4 Uniform convergence\fChapter 6 Series')})
    await expect(page.getByText('script.txt')).toBeVisible()
    await click('Review curriculum');await click('Build course')
    await expect(page.getByLabel('Proposed title')).toHaveCount(3)
    await page.reload();await click('Courses');await click('Progress');await click('Resume review')
    await page.getByLabel('Scope of Chapter 6 Series').selectOption('excluded')
    await click('Accept outline')
    await expect(page.getByRole('heading',{name:'Curriculum · 2 included'})).toBeVisible()
    await page.reload()
    await click('Plan my session')
    await expect.poll(()=>planningInputs.length).toBe(1)
    expect(planningInputs[0]).toContain('Chapter 4 Uniform convergence')
    expect(planningInputs[0]).not.toContain('Chapter 6 Series')
    await click('Courses');await click('Edit course')
    await page.locator('.courseTopic > summary').nth(1).click()
    await expect(page.getByText(/1 planned request/)).toBeVisible()
    expect(requests).toEqual([[1,2,3]])
    await click('Map skills for study')
    await expect(page.getByLabel('Skill', { exact: true })).toHaveValue('Prove uniform convergence')
    await click('Accept & start studying')
    await expect(page.getByRole('dialog',{name:'Courses'})).toHaveCount(0)
    expect((await app.inject('/api/workspace')).json().active.title).toBe('Prove uniform convergence')
    await click('Courses');await click('Edit course')
    await expect(page.locator('.courseTopic > summary').nth(1)).toContainText('mapped')
    expect(requests).toEqual([[1,2,3],[2]])
  }finally{app.server.closeAllConnections();await app.close()}
})

test('curriculum: homework suggestion stays ungraded and acceptance survives reload and can be undone',async({page})=>{
  const {app,url}=await setup()
  try{
    await app.inject({method:'POST',url:'/api/courses',payload:{id:'la',title:'Linear Algebra'}})
    const path='/api/courses/la/curriculum'
    const read=async()=>(await app.inject(path)).json()
    await app.inject({method:'POST',url:path,payload:{revision:(await read()).revision,key:'seed',changes:[{op:'add',title:'Subspaces'}]}})
    await page.goto(url)
    const box=page.getByLabel('Message tutor')
    await box.fill('That homework required a construction.');await box.press('Enter')
    await expect(page.getByText(/Not tracked yet/)).toBeVisible()
    expect((await read()).skills).toHaveLength(0)
    await page.getByRole('button',{name:'Add skill',exact:true}).click()
    await expect(page.getByText(/No retroactive credit/)).toBeVisible()
    await page.reload()
    await expect(page.getByText(/No retroactive credit/)).toBeVisible()
    expect((await read()).skills).toHaveLength(1)
    await page.getByRole('button',{name:'Undo',exact:true}).click()
    await expect(page.getByText('Undone',{exact:true})).toBeVisible()
    await page.reload()
    await expect(page.getByText('Undone',{exact:true})).toBeVisible()
    expect((await read()).skills).toHaveLength(0)
  }finally{app.server.closeAllConnections();await app.close()}
})

test('curriculum: manual no-provider course, reload, exclude, Undo, start and preserve math draft',async({page})=>{
  const {app,url}=await setup()
  try{
    await page.goto(url)
    await page.getByLabel('Message tutor').fill('unfinished $x^2$')
    await expect(page.getByText('Draft saved')).toBeVisible()
    const parent=(await app.inject('/api/workspace')).json().active.id
    const click=(name:string)=>page.getByRole('button',{name,exact:true}).click()
    await click('Courses')
    await page.getByLabel('Course title').fill('Real Analysis II');await click('Add course')
    await click('Review curriculum')
    await page.getByLabel('New section').fill('Uniform convergence');await click('Add section')
    await page.locator('.courseTopic > summary').click()
    await page.getByText('Edit section & skills').click()
    await page.getByLabel('New skill').fill('Prove the uniform limit theorem')
    await page.getByLabel('Skill type').selectOption('proof');await click('Add skill')
    await expect(page.locator('.courseTopic')).toContainText('partly mapped')
    await page.reload();await click('Courses');await click('Edit course')
    await page.locator('.courseTopic > summary').click()
    await page.getByRole('combobox',{name:'Scope',exact:true}).selectOption('excluded')
    await expect(page.locator('.courseTopic > summary')).toContainText('excluded')
    await page.getByText('Change history').click();await click('Undo')
    await expect(page.locator('.courseTopic > summary')).toContainText('included')
    await click('Overview')
    await page.screenshot({path:'test-results/course-overview.png'})
    await click('Start studying')
    await expect(page.getByRole('dialog',{name:'Courses'})).toHaveCount(0)
    expect((await app.inject('/api/blocks/'+parent)).json().draft).toBe('unfinished $x^2$')
    expect((await app.inject('/api/workspace')).json().active.title).toBe('Prove the uniform limit theorem')
  }finally{app.server.closeAllConnections();await app.close()}
})

test('curriculum: batch review saves successful sections and pre-fills failed ones for retry', async ({ page }) => {
  const { app, url } = await setup(undefined, {
    analyze: (prompt) => {
      const body = JSON.parse(prompt.split('\n').at(-1)!)
      if (body.section === 'Beta') throw Error('Model request timed out')
      const title = body.section === 'Alpha' ? 'Use gamma' : 'Know gamma'
      return JSON.stringify({
        complete: true,
        gaps: [],
        skills: [
          {
            title,
            action: title,
            countsWhen: `Independently ${title.toLowerCase()}`,
            kind: body.section === 'Alpha' ? 'procedure' : 'definition',
            level: 'standard',
            page: body.excerpts[0].page,
          },
        ],
      })
    },
  })
  try {
    const course = await app.inject({
      method: 'POST',
      url: '/api/courses',
      payload: { id: 'retry', title: 'Retry Batch' },
    })
    expect(course.statusCode, course.body).toBe(200)
    const uploaded = await app.inject({
      method: 'POST',
      url: '/api/courses/retry/files?name=book.txt&role=textbook',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('Alpha content page\fBeta content page\fGamma content page'),
    })
    expect(uploaded.statusCode, uploaded.body).toBe(200)
    const path = '/api/courses/retry/curriculum'
    const before = (await app.inject(path)).json()
    const file = before.files[0]
    const add = await app.inject({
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
    expect(add.statusCode, add.body).toBe(200)
    const added = add.json()
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(url)
    await page.getByRole('button', { name: 'Courses', exact: true }).click()
    const drawer = page.getByRole('dialog', { name: 'Courses' })
    const click = (name: string) => drawer.getByRole('button', { name, exact: true }).click()
    await expect(drawer.getByLabel('Current course')).toContainText('Retry Batch')
    await click('Course Map')
    await click('Sections')
    await click('Prepare skills')
    for (const title of ['Alpha', 'Beta', 'Gamma'])
      await drawer.getByRole('checkbox', { name: title }).check()
    await click('Review estimate')
    await click('Approve & start')
    await expect(drawer.getByText('Review suggested skills')).toBeVisible({ timeout: 10000 })
    await expect(drawer.getByText(/Extraction failed/)).toBeVisible()
    await click('Retry failed sections')
    await expect(drawer.getByText(/Saved the successful sections/)).toBeVisible()
    await expect(drawer.getByRole('checkbox', { name: 'Beta' })).toBeChecked()
    await expect(drawer.getByRole('checkbox', { name: 'Alpha' })).not.toBeChecked()
    const after = (await app.inject(path)).json()
    expect(after.skills.map((s: { title: string }) => s.title).sort()).toEqual([
      'Know gamma',
      'Use gamma',
    ])
    expect(after.topics.find((t: { id: string }) => t.id === added.topics[1].id).detail).not.toBe(
      'mapped',
    )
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
    await page.getByRole('button',{name:'Brief',exact:true}).click()
    await page.getByText(/Course outline ·/).click()
    await page.locator('.bookOutline summary').last().click()
    await page.getByRole('button',{name:'Focus',exact:true}).click()
    await expect(page.getByText(/Focused excerpts:/)).toBeVisible()
    await page.screenshot({path:'test-results/outline.png'})
    await page.getByRole('button',{name:/Unsectioned · pp/}).click()
    await expect(page.getByLabel('Page Markdown')).toBeVisible()
    await page.getByRole('button',{name:'Back to draft'}).click()
    await page.getByLabel('Course brief').fill('My correction')
    await page.getByRole('button',{name:'Update course'}).click()
    const apply=page.getByRole('button',{name:'Use suggested brief and style'})
    await expect(apply).toBeDisabled()
    await expect(page.getByLabel('Course brief')).toHaveValue('My correction')
    await page.getByLabel('Replace my unsaved brief and style').check()
    await apply.click()
    await expect(page.getByLabel('Course brief')).toHaveValue('Proposed brief')
    await page.keyboard.press('Escape')
    const draft = page.getByLabel('Message tutor')
    await draft.fill('search my notes for diagonalization')
    await draft.press('Enter')
    await expect(page.getByText(/Searched “diagonalization”/)).toBeVisible()
    await page.getByText(/Searched “diagonalization”/).click()
    await page.getByRole('button', { name: /notes\.txt p\.1/ }).click()
    await expect(page.locator('.sourceCompare .prose').first()).toContainText('Diagonalization and eigenvectors')
    await page.getByLabel('Page Markdown').fill('Corrected characteristic polynomial $x^2-1$')
    await page.getByRole('button',{name:'Save correction'}).click()
    await expect(page.getByRole('status').filter({hasText:'Correction saved'})).toBeVisible()
    await page.getByLabel('File role').selectOption('solutions')
    await expect(page.getByText('Excluded from tutor search and conversion.')).toBeVisible()
    await page.keyboard.press('Escape')
    await page.reload()
    await expect(page.getByText(/Searched “diagonalization”/)).toBeVisible()
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('course vision: switch courses, review without spending, confirm, stop and resume', async ({page}, info) => {
  const calls:string[]=[]
  let finish!:()=>void
  const holder=new Promise<void>(resolve=>{finish=resolve})
  const {app,url}=await setup(undefined,{convert:async (_bytes,_kind,_n,signal,model)=>{
    calls.push(model.id)
    if(calls.length===1)await Promise.race([holder,new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))])
    return String.raw`Lecture notes \[\begin{aligned}x_1+x_2 &= 2 \\ x_1 &= 1\end{aligned}\]`
  }})
  try{
    await page.setViewportSize({width:390,height:844})
    await page.goto(url)
    await page.getByRole('button',{name:'Toggle sidebar'}).click()
    await page.getByRole('button',{name:'Courses',exact:true}).click()
    const panel=page.getByRole('dialog',{name:'Courses'})
    const button=(name:string)=>panel.getByRole('button',{name,exact:true})
    await panel.getByLabel('Course title').fill('Linear Algebra')
    await button('Add course').click()
    await expect(panel.getByLabel('Current course')).toContainText('Linear Algebra')
    await button('New course').click()
    await panel.getByLabel('Course title').fill('Real Analysis')
    await button('Add course').click()
    await expect(panel.getByLabel('Current course')).toContainText('Real Analysis')
    await panel.getByLabel('Current course').selectOption({label:'Linear Algebra'})
    const auto=panel.getByLabel('Auto-accept paid vision on upload')
    await expect(auto).toBeChecked()
    await auto.uncheck()
    await panel.locator('input[type=file]').first().setInputFiles({name:'Lecture 01 — eigenspaces and diagonalization.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64')})
    const vision=panel.getByRole('region',{name:'Vision transcription'})
    await vision.getByLabel('Vision model').selectOption('openai/gpt-4.1-mini')
    expect(calls).toEqual([])
    await button('Review estimate').click()
    await expect(vision.getByText('Estimated cost')).toBeVisible()
    await expect(vision.getByText('Estimated time')).toBeVisible()
    await expect(vision.getByText('GPT-4.1 Mini')).toBeVisible()
    await expect(button('Start paid transcription')).toBeInViewport()
    for(const theme of ['dracula','nord','gruvbox','manta']){
      await page.evaluate(t=>document.documentElement.dataset.theme=t,theme)
      await page.screenshot({path:info.outputPath(`vision-${theme}.png`),animations:'disabled'})
      expect(await panel.evaluate(d=>d.scrollWidth<=d.clientWidth+1)).toBe(true)
    }
    await button('Back').click()
    expect(calls).toEqual([])
    await button('Review estimate').click()
    await button('Start paid transcription').click()
    await expect(vision.getByRole('progressbar')).toBeVisible()
    await vision.screenshot({path:info.outputPath('vision-progress.png'),animations:'disabled'})
    await button('Stop transcription').click()
    await expect(vision.getByText(/1 not completed/)).toBeVisible()
    await button('Review estimate').click()
    await button('Start paid transcription').click()
    await expect(vision.getByText('1 of 1 pages transcribed')).toBeVisible()
    expect(calls).toEqual(['openai/gpt-4.1-mini','openai/gpt-4.1-mini'])
    await auto.check()
    const image={name:'automatic.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')}
    await panel.locator('input[type=file]').first().setInputFiles(image)
    await expect.poll(()=>calls.length).toBe(3)
    await expect(auto).toBeEnabled()
    const requests:string[]=[]
    page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/source'))requests.push(r.url())})
    await panel.locator('input[type=file]').first().setInputFiles({...image,name:'duplicate.png'})
    await expect(auto).toBeEnabled()
    expect(requests).toEqual([])
    await page.setViewportSize({width:1440,height:900})
    await panel.getByText('automatic.png').click()
    await expect(page.locator('.scanMath .katex-display')).toBeVisible()
    await page.screenshot({path:info.outputPath('rendered.png')})
  }finally{
    finish()
    app.server.closeAllConnections()
    await app.close()
  }
})

function makeMultiPagePdf(texts: string[]) {
  const esc = (s: string) => s.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)')
  const objs: string[] = []
  const count = texts.length
  const pageIds = Array.from({ length: count }, (_, i) => 4 + i * 2)
  objs.push('1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj')
  objs.push(`2 0 obj<< /Type /Pages /Count ${count} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>endobj`)
  objs.push('3 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>endobj')
  texts.forEach((line, i) => {
    const pid = 4 + i * 2
    const cid = pid + 1
    const stream = `BT /F1 12 Tf 40 700 Td (${esc(line)}) Tj ET`
    objs.push(`${pid} 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${cid} 0 R >>endobj`)
    objs.push(`${cid} 0 obj<< /Length ${stream.length} >>stream\n${stream}\nendstream endobj`)
  })
  let body = '%PDF-1.4\n'
  const offsets: number[] = [0]
  for (const obj of objs) {
    offsets.push(body.length)
    body += obj + '\n'
  }
  const xref = body.length
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets.slice(1)) body += `${String(off).padStart(10, '0')} 00000 n \n`
  body += `trailer<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body)
}

test('large PDF pauses auto-accept, shows persistent chapter list, scopes runs, and retries failed pages', async ({ page }) => {
  const calls: number[] = []
  let releaseCh2!: () => void
  let ch2Hold = new Promise<void>((r) => {
    releaseCh2 = r
  })
  const { app, url } = await setup(undefined, {
    convert: async (_bytes, _kind, n, signal) => {
      calls.push(n)
      if (n === 15) {
        await Promise.race([
          ch2Hold,
          new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          ),
        ])
      }
      if (n === 11) return '# Chapter 1 Vector Spaces\nTranscribed page 11'
      if (n === 12) return '# 1.1 Intro to Spaces\nTranscribed page 12'
      if (n === 14) return '# Chapter 2 Linear Maps\nTranscribed page 14'
      return `Transcribed page ${n}`
    },
  })
  try {
    await page.setViewportSize({ width: 1280, height: 844 })
    await page.goto(url)
    await page.getByRole('button', { name: 'Courses', exact: true }).click()
    const panel = page.getByRole('dialog', { name: 'Courses' })
    const button = (name: string) => panel.getByRole('button', { name, exact: true })
    await panel.getByLabel('Course title').fill('MATH 110')
    await button('Add course').click()
    await expect(panel.getByLabel('Current course')).toContainText('MATH 110')
    await expect(panel.getByLabel('Auto-accept paid vision on upload')).toBeChecked()

    // 1. Short 5-page PDF auto-starts
    const shortPages = Array.from({ length: 5 }, (_, i) => `Short sheet page ${i + 1}`)
    await panel.locator('input[type=file]').first().setInputFiles({
      name: 'hw1.pdf',
      mimeType: 'application/pdf',
      buffer: makeMultiPagePdf(shortPages),
    })
    await expect.poll(() => calls.length, { timeout: 10000 }).toBe(5)
    calls.length = 0

    // 2. Large 25-page PDF pauses auto-accept (0 calls) and opens chapter panel
    const bookPages = Array.from({ length: 25 }, (_, i) => {
      const p = i + 1
      if (p === 1) return 'Front cover'
      if (p === 11) return 'Chapter 1 Vector Spaces'
      if (p === 12) return '1.1 Intro to Spaces'
      if (p === 14) return 'Chapter 2 Linear Maps'
      return `Body text on page ${p}`
    })
    await panel.locator('input[type=file]').first().setInputFiles({
      name: 'textbook.pdf',
      mimeType: 'application/pdf',
      buffer: makeMultiPagePdf(bookPages),
    })
    const vision = panel.getByRole('region', { name: 'Vision transcription' })
    await expect(vision.getByRole('list', { name: 'Document chapters' })).toBeVisible()
    expect(calls).toEqual([])

    // Tree format: child section is visible by default, collapses/expands, and chapter checkbox cascades
    const sec11 = vision.getByLabel('Select 1.1 Intro to Spaces')
    await expect(sec11).toBeVisible()
    await vision.getByRole('button', { name: 'Collapse Chapter 1 Vector Spaces' }).click()
    await expect(sec11).toBeHidden()
    await vision.getByRole('button', { name: 'Expand Chapter 1 Vector Spaces' }).click()
    await expect(sec11).toBeVisible()

    // 3. Checking Chapter 1 selects all unfinished sections inside it (pp. 11–13)
    await vision.getByLabel('Select Chapter 1 Vector Spaces').check()
    await expect(sec11).toBeChecked()
    await expect(vision.getByText('3 unfinished pages selected')).toBeVisible()
    await button('Review estimate').click()
    await expect(sec11).toBeHidden()
    await button('Back').click()
    await expect(sec11).toBeChecked()
    await button('Review estimate').click()
    await expect(vision.getByText(/3 pages/)).toBeVisible()
    await button('Start paid transcription').click()
    await expect.poll(() => calls.slice().sort((a, b) => a - b), { timeout: 10000 }).toEqual([11, 12, 13])
    const ch1Row = vision.getByRole('listitem').filter({ hasText: 'Chapter 1 Vector Spaces' }).first()
    await expect(ch1Row.getByLabel('Transcribed', { exact: true }).first()).toBeVisible()
    await expect(vision.getByRole('list', { name: 'Document chapters' })).toBeVisible()

    // Clicking chapter title opens the document viewer at Chapter 1 start page (11)
    await ch1Row.getByRole('button', { name: 'Chapter 1 Vector Spaces', exact: true }).click()
    const docDialog = page.getByRole('dialog', { name: 'Document' })
    await expect(docDialog.getByLabel('PDF page')).toBeVisible()
    const editor = docDialog.locator('.pageEditor')
    const visionMode = editor.getByRole('button', { name: 'Vision transcription', exact: true })
    const rawMode = editor.getByRole('button', { name: 'Raw PDF text', exact: true })
    await expect(visionMode).toHaveAttribute('aria-pressed', 'true')
    await expect(editor.locator('.scanMath')).toContainText('Transcribed page 11')
    await rawMode.click()
    await expect(editor.getByLabel('Raw PDF text')).toContainText('Chapter 1 Vector Spaces')
    await visionMode.click()
    await expect(editor.locator('.scanMath')).toContainText('Transcribed page 11')
    const nextBtn = docDialog.getByRole('button', { name: 'Next', exact: true })
    await nextBtn.click()
    await expect(editor.locator('.scanMath')).toContainText('Transcribed page 12')
    await nextBtn.click()
    await expect(editor.locator('.scanMath')).toContainText('Transcribed page 13')
    await nextBtn.click()
    await expect(docDialog.getByText(/p\.14\s*\/\s*25/)).toBeVisible()
    await expect(editor.getByText('Page 14 has not been vision transcribed yet.')).toBeVisible()
    await editor.getByRole('button', { name: 'Show raw PDF text', exact: true }).click()
    await expect(editor.getByLabel('Raw PDF text')).toContainText('Chapter 2 Linear Maps')
    const viewerClose = docDialog.getByRole('button', { name: /Close|Done/i }).first()
    if (await viewerClose.isVisible()) await viewerClose.click()

    // Reopen Courses if closing the viewer closed the drawer
    if (!(await panel.isVisible())) {
      await page.getByRole('button', { name: 'Courses', exact: true }).click()
    }
    if (!(await vision.isVisible())) {
      await panel.getByRole('button', { name: 'Chapters & transcription' }).first().click()
    }

    // 4. Start Chapter 2 (pp. 14–25), cancel mid-run at p.15, reload, retry failed
    await vision.getByLabel('Select Chapter 2 Linear Maps').check()
    await button('Review estimate').click()
    await button('Start paid transcription').click()
    await expect.poll(() => calls.includes(15), { timeout: 10000 }).toBe(true)
    await button('Stop transcription').click()
    await expect(vision.getByText(/1 not completed/)).toBeVisible({ timeout: 10000 })

    // Reload and verify partial state persists
    await page.reload()
    await page.getByRole('button', { name: 'Courses', exact: true }).click()
    const reloadedPanel = page.getByRole('dialog', { name: 'Courses' })
    await reloadedPanel.getByRole('button', { name: 'Chapters & transcription' }).first().click()
    const reloadedVision = reloadedPanel.getByRole('region', { name: 'Vision transcription' })
    const ch2Row = reloadedVision.getByRole('listitem').filter({ hasText: 'Chapter 2 Linear Maps' }).first()
    await expect(ch2Row.getByLabel('Partially transcribed', { exact: true })).toBeVisible()
    await reloadedPanel.getByRole('button', { name: 'Retry failed (1)', exact: true }).click()
    await expect(reloadedVision.getByText(/1 page/)).toBeVisible()
  } finally {
    releaseCh2()
    app.server.closeAllConnections()
    await app.close()
  }
})
