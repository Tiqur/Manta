import Fastify, { type FastifyInstance } from 'fastify'
import serveStatic from '@fastify/static'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerChat } from '../../src/server/chat.ts'
import { registerLibrary } from '../../src/server/library.ts'
import { registerRelay } from '../../src/server/relay.ts'
import { registerSessions } from '../../src/server/sessions.ts'
import type { tutor, tutorModels } from '../../src/server/runtime.ts'

export const chatWidthVariants = [740, 820] as const
export const archivedPlanFixtureTask = 'Warmup: state the eigenvalue definition'
export const skillReviewFixture = {
  stale: {id:'spaces', title:'Subspaces', source:true, stale:true},
  collision: {
    id:'construction', sharedTitle:'Subspaces', title:'Construct a plane with a prescribed intersection',
    action:'Construct a plane with a prescribed intersection', kind:'problem_family', level:'standard',
    countsWhen:'Give the plane and prove both inclusions independently.', page:7, evidence:'Exercise 4 asks for construction, not verification.',
  },
}

/**
 * A throwaway Manta server for screenshot capture: real store, library and chat
 * routes, a scripted tutor, and demo content. Never points at the owner's data.
 */
export async function fixture() {
  const app = Fastify({ bodyLimit: 1_000_000 })
  app.register(serveStatic, { root: resolve('dist') })
  app.get('/api/providers', async () => ({
    catalog: {
      'openai-codex': { connected: true, models: ['gpt-5.5'] },
      openrouter: { connected: false, models: [] },
    },
    login: 'idle',
  }))
  const dir = mkdtempSync(join(tmpdir(), 'manta-shots-'))
  const store = registerStudy(app, dir)
  const lib = registerLibrary(app, dir, store,async (_bytes,_kind,_page,signal)=>{
    await new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(resolve,3200)
      signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason)},{once:true})
    })
    return 'Diagonalization: $AV=VD$.'
  },async (_choice,prompt)=>{
    const input=JSON.parse(prompt.split('\n').at(-1)!)
    if(input.section){
      await new Promise(resolve=>setTimeout(resolve,500))
      return JSON.stringify({complete:true,skills:[{kind:'proof',title:`Prove the ${input.section} criterion`,action:'Check closure and the zero vector',countsWhen:'Justify all conditions without notes',level:'standard',page:input.excerpts[0].page}]})
    }
    const file=input.pages[0].file
    const source={file,page:1}
    return JSON.stringify({brief:'Eigenvalues, eigenspaces and diagonalization.',style:'No past exams supplied.',refs:[source],events:[{source,title:'Quiz 1',kind:'quiz',date:'2030-01-14',weight:null,notes:''}],targets:[{...source,kind:'proof',section:'2.1',title:'Cayley–Hamilton',prerequisite:''}]})
  })
  registerRelay(app, dir, store)
  const models = {
    getModel: () => ({ id: 'gpt-5.5', input: ['text', 'image'], contextWindow: 400000, maxTokens: 8192 }),
    checkAuth: async () => true,
    getModels: () => [{ id: 'gpt-5.5' }],
  } as unknown as ReturnType<typeof tutorModels>

  const runTutor: typeof tutor = async (
    _models,
    chat,
    _signal,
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
    const last = chat.messages.at(-1)?.text ?? ''
    if(last==='I needed a counterexample on the homework.'){
      const courseId=(await app.inject('/api/courses')).json()[0].id
      await toolKit!.suggestSkill!.execute('suggest',{courseId,section:'Eigenvalues',title:'Construct a defective matrix',kind:'problem_family',reason:'The homework required construction, not just verification.',countsWhen:'Give a matrix with fewer independent eigenvectors than its size and justify it.'})
      emit('Let’s check that separately next time.')
      return
    }
    diagnostics?.usage({
      type: 'usage',
      input: 4200 + chat.messages.length * 180,
      output: 260,
      context: 4200 + chat.messages.length * 180,
      limit: 400000,
      seconds: 4,
      usd: 0.004,
      billed: false,
    })
    diagnostics?.context({
      system: 'You are Manta, a math tutor. Keep one study stream and never invent mastery.',
      messages: chat.messages.map((m) => ({ role: m.role, text: m.text.slice(0, 2000) })),
      tools: [
        { name: 'set_study_step', description: 'Pin the next study step in the block.', parameters: {} },
        { name: 'search_files', description: 'Search the learner’s course library.', parameters: {} },
      ],
      images: 0,
      limit: 400000,
    })
    if (last === 'Can we prioritize algebra today?') {
      emit('Yes. We can start with eigenvalues and leave time for a due review.')
      return
    }
    if (last.startsWith('Plan my session') && toolKit?.planSession) {
      const base = Date.now() - 24000
      const steps = [
        { id: 'coverage', toolName: 'list_course_coverage', label: 'Checking course & section coverage', detail: '1 course · 3 targets · 1 due' },
        { id: 'sessions', toolName: 'get_recent_sessions', label: 'Reviewing recent session digests', detail: '2 sessions' },
        { id: 'target', toolName: 'get_target_history', label: 'Inspecting attempt history for Eigenvalues and eigenvectors', detail: '2 attempts · last fail: recognition' },
        { id: 'pdf', toolName: 'search_files', label: 'Searching course PDFs: "eigenvalue definition"', detail: '1 hit' },
        { id: 'offer', toolName: 'offer_task', label: 'Drafting Session Plan', detail: '2 tasks proposed' },
        { id: 'card', toolName: 'offer_study_card', label: 'Preparing Step 1 study card', detail: 'lesson card ready' },
      ]
      steps.forEach((step, index) => {
        const startedAt = base + index * 3000
        onPlanStep?.({
          id: step.id,
          kind: 'tool',
          toolName: step.toolName,
          label: step.label,
          status: 'running',
          startedAt,
        })
        onPlanStep?.({
          id: step.id,
          kind: 'tool',
          toolName: step.toolName,
          label: step.label,
          detail: step.detail,
          status: 'done',
          startedAt,
          endedAt: startedAt + 900,
        })
      })
      const plan = {
        type: 'task-offer' as const,
        planTitle: '45-minute eigenvalues session',
        tasks: [
          { title: archivedPlanFixtureTask, groupTitle: 'Phase 1 · Warmup', reason: 'Due review today', mode: 'check' as const },
          { title: 'Prove the diagonalizability criterion', groupTitle: 'Phase 2 · Proof', reason: 'Builds on the definition', mode: 'practice' as const },
        ],
      }
      toolKit.offerTask?.(plan)
      toolKit.onArtifact?.(plan)
      toolKit.onArtifact?.({ type: 'study-card', kind: 'lesson', topic: 'Eigenvalues: clean warmup' })
      emit('### Diagnosis\n- Eigenvalue definition is due today and only recognition was observed so far.\n- Prior work shows active time, not independent mastery.\n\n### Today\'s strategy & what we\'re deferring\nStart with a short recall of the definition, then prove the diagonalizability criterion. Defer longer matrix computations until the definition is secure.\n\n### Step 1\nBegin with a concise eigenvalue definition warmup.')
      return
    }
    if (last.startsWith('remove tasks: ')) {
      for (const id of last.slice('remove tasks: '.length).split(',')) {
        const result = await toolKit?.taskChange?.execute('change', { id, operation: 'delete' })
        if (!result || result.isError) throw Error('Task change rejected')
      }
      emit('Confirm the deletion cards to remove those tasks. Nothing has been deleted yet.')
      return
    }
    if (last === 'Help me practice cancellation.') {
      toolKit?.onArtifact?.({
        type: 'study-card', kind: 'lesson', topic: 'Removable limits',
        brief: 'Factor a difference of squares. Finish by explaining why cancellation is valid near the limit point.',
      })
      emit('Let’s work through one example, then try a fresh one.')
      return
    }
    if (last.startsWith('Begin the lesson on this block')) {
      toolKit?.onArtifact?.({ type: 'study-step', kind: 'check', text: 'Factor $x^2-4$.' })
      emit('Start with a difference of squares.')
      return
    }
    if (last === '(x-2)(x+2)') {
      toolKit?.onArtifact?.({
        type: 'study-step', kind: 'problem',
        text: 'Evaluate $\\displaystyle \\lim_{x\\to 2}\\frac{x^2-4}{x-2}$ and explain why you can cancel even though the denominator vanishes at $x=2$.',
      })
      emit('Correct. Now apply that factorization to the limit.')
      return
    }
    if (last.startsWith('Debrief the study block')) {
      toolKit?.onArtifact?.({ type: 'study-card', kind: 'problem', topic: 'Evaluate $\\lim_{x\\to 3} (x^2-9)/(x-3)$.' })
      emit('You factored correctly. Try explaining the cancellation on a fresh example.')
      return
    }
    summary('Keep the next step to one line; ask for the finite subcover by name.')
    if (chat.scratch) {
      emit('A side note: the finite-subcover step is the only place the compactness hypothesis is used.')
      return
    }
    if (/eigen/i.test(last)) {
      emit('Rotate $v$ and watch $Av$. ')
      onVisual?.({
        version: 1,
        kind: 'eigen',
        matrix: [2, 1, 1, 2],
        angleDeg: 18,
        question: 'Find a direction where the arrows line up.',
      })
      emit('A direction where $Av$ stays parallel to $v$ is special.')
      return
    }
    if (/open cover|compact/i.test(last)) {
      toolKit?.onArtifact?.({
        type: 'study-step',
        kind: 'check',
        text: 'Write the finite subcover explicitly for the cover $\\mathcal{U}$ you chose.',
      })
      emit(
        'Good. Now name the finitely many sets. A common gap is writing “some finite subcover” without listing them — list the sets and the points they cover.',
      )
      return
    }
    if (/limits?|where/i.test(last)) {
      emit(
        'Start from the definition. For $f(x)=\\dfrac{x^2-4}{x-2}$, factor the numerator before evaluating at $x=2$:\n\n$$\\frac{(x-2)(x+2)}{x-2}=x+2,\\qquad x\\ne 2.$$\n\nWhat value does the simplified expression approach as $x\\to 2$?',
      )
      return
    }
    emit(
      'Let’s keep the step small. Write one sentence for the claim you are proving, then check which hypothesis each line uses.',
    )
  }
  const sessions = registerSessions(app, store.db, store.clock, store.atomic, store.workspace, {
    models,
    run: runTutor,
    compileNarrative: async (input) => ({
      title: 'Eigenvalues Review',
      narrative: `Reviewed ${input.summary.turnCount} exchange${input.summary.turnCount === 1 ? '' : 's'} and ended with a concrete warmup.`,
      openThreads: ['Geometric vs algebraic multiplicity still needs a fresh example.'],
      nextCue: 'Start with a 5-minute eigenvalue definition check.',
    }),
  })
  registerChat(app, store, models, runTutor, lib, sessions)

  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  await seed(app)
  return { app, url, store, dir }
}

async function inject(
  app: FastifyInstance,
  method: 'GET' | 'POST',
  url: string,
  payload?: unknown,
  contentType?: string,
) {
  const res = await app.inject({
    method,
    url,
    headers: {
      'x-manta': '1',
      ...(payload === undefined
        ? {}
        : { 'content-type': contentType ?? 'application/json' }),
    },
    ...(payload === undefined ? {} : { payload: payload as never }),
  })
  if (res.statusCode >= 300) throw Error(`${method} ${url} -> ${res.statusCode} ${res.body}`)
  return res.body ? (res.json() as unknown) : undefined
}

export const courseMapSizes = [390,1440]
export const prepExample={skip:'1B',cost:'$0.12',extra:'Distinguish a sum from a direct sum'}
export const scopeConflict=[{op:'add',title:'Chapter 3 Linear Maps',scope:'excluded'},{op:'add',title:'3A Linear transformations',scope:'included'}]
export const textbookPages = Array.from({length:24}, (_,i) => [
  'Chapter 1 Vector Spaces', '1.1 Subspaces', '1.2 Sums and direct sums',
  'Chapter 2 Linear Maps', '2.1 Null spaces and ranges', '2.2 Linear independence and bases',
][i] ?? `Exercise ${i}: Prove that the kernel is a subspace.`)

/** Deterministic demo content so every surface has something real to show. */
async function seed(app: FastifyInstance) {
  const course = (await inject(app, 'POST', '/api/courses', {
    title: 'Linear Algebra',
  })) as { id: string }

  const notes = [
    'Linear algebra notes — eigenvalues and diagonalization',
    '',
    'A vector v is an eigenvector of A when Av = λv for some scalar λ; that λ is the eigenvalue.',
    'A matrix is diagonalizable when it has a basis of eigenvectors, equivalently when each eigenspace has full geometric multiplicity.',
    'Cayley–Hamilton: the characteristic polynomial of A annihilates A.',
  ].join('\n')
  await inject(
    app,
    'POST',
    `/api/courses/${course.id}/files?name=linear-algebra-notes.txt&role=material`,
    Buffer.from(notes),
    'application/octet-stream',
  )

  const targets = [
    {
      kind: 'definition',
      title: 'Eigenvalues and eigenvectors',
      action: 'State the definition of an eigenvalue and an eigenvector.',
      countsWhen: 'A correct definition, written without notes.',
      section: 'Eigenvalues',
      subsection: '4.1',
      sortOrder: 1,
    },
    {
      kind: 'theorem',
      title: 'Diagonalizability criterion',
      action: 'State the criterion for a matrix to be diagonalizable.',
      countsWhen: 'The criterion with the geometric-multiplicity hypothesis.',
      section: 'Eigenvalues',
      subsection: '4.2',
      sortOrder: 2,
    },
    {
      kind: 'proof',
      title: 'Cayley–Hamilton for 2×2 matrices',
      action: 'Prove Cayley–Hamilton for a 2×2 matrix.',
      countsWhen: 'A complete proof by direct computation.',
      section: 'Cayley–Hamilton',
      subsection: '4.3',
      sortOrder: 3,
    },
  ].map(
    async (target) =>
      (await inject(app, 'POST', '/api/targets', {
        ...target,
        courseId: course.id,
      })) as { id: string },
  )
  const [first, second, third] = await Promise.all(targets)
  const path=`/api/courses/${course.id}/curriculum`
  const curriculum=await inject(app,'GET',path) as {revision:string}
  await inject(app,'POST',path,{key:'visual-outline',revision:curriculum.revision,changes:[{op:'edit',id:'Eigenvalues',pace:'partial'}]})

  await inject(app, 'POST', '/api/today', {
    action: 'add',
    targetId: first.id,
    reason: 'Due today',
    groupTitle: 'Phase 1 · Warmup',
    deadline: '2026-12-16',
  })
  await inject(app, 'POST', '/api/today', {
    action: 'add',
    targetId: second.id,
    reason: 'Earlier practice',
    groupTitle: 'Phase 1 · Warmup',
  })
  await inject(app, 'POST', '/api/today', {
    action: 'add',
    title: 'Finish the Cayley–Hamilton proof',
    reason: 'Manual',
  })
  await inject(app, 'POST', '/api/today', {
    action: 'add',
    title: 'Review section 4.3 notes',
    reason: 'Suggested by tutor',
  })
  await inject(app, 'POST', '/api/today', {
    action: 'profile',
    scope: '*',
    note: 'Prefers worked examples first, then an independent proof attempt.',
  })
}
