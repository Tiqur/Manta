import Fastify from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stream } from '@earendil-works/pi-ai/api/openai-completions'
import { registerStudy } from '../src/server/study-store.ts'
import { registerLibrary } from '../src/server/library.ts'
import { registerChat } from '../src/server/chat.ts'
import { tutor, openrouterProviderWithLatest } from '../src/server/runtime.ts'
import { lessonOpening } from '../src/shared/chat.ts'

// Paid synthetic replay: ./scripts/study exec -- node --env-file=.env scripts/memory-replay.mjs --deepseek
if (process.argv[2] !== '--deepseek') throw Error('Pass --deepseek to opt in to paid synthetic replay')
const id = 'deepseek/deepseek-v4.1-flash-1214'
if (!process.env.OPENROUTER_API_KEY) throw Error('OPENROUTER_API_KEY required')
const selected = openrouterProviderWithLatest().getModels().find(m => m.id === id)
if (!selected) throw Error('Replay model unavailable')
const model = { ...selected, maxTokens: 1024 }
let calls = 0, spent = 0
let variant = 'candidate', firstMs, started
const models = {
  getModel: () => model,
  checkAuth: async () => true,
  streamSimple: (selected, context, opts) => {
    if (++calls > 4 || spent >= 0.25) throw Error('Replay budget reached')
    const response = stream(selected, context, {
      ...opts,
      apiKey: process.env.OPENROUTER_API_KEY,
      temperature: 0,
      maxTokens: model.maxTokens,
      maxRetries: 0,
      onPayload: (p) => ({ ...p, reasoning: { effort: 'low' } }),
    })
    void response.result().then(m=>{
      spent+=m.usage.cost.total
      console.log(JSON.stringify({variant,stop:m.stopReason,error:m.errorMessage?.slice(0,3),usage:m.usage}))
    })
    return response
  },
}

const tangents = ['pizza', 'camping', 'dogs', 'bicycles'].flatMap(topic =>
  ['Tell me about', 'What is interesting about', 'What is the history of', 'What is popular about', 'What is unusual about', 'What do you like about'].map(q => `${q} ${topic}?`),
)

const dir = mkdtempSync(join(tmpdir(), 'manta-replay-'))
const app = Fastify()
const store = registerStudy(app, dir, () => new Date(2026, 9, 5, 12).getTime())
registerChat(app, store, models, (...args) => {
  const emit = args[3]
  args[3] = text => { firstMs ??= Math.round(performance.now() - started); emit(text) }
  // Ablation: same fixture and model with just conversation and history lookup.
  if (variant === 'baseline' && args[6]) args[6] = { ...args[6], dossier: undefined, planningTools: undefined, coursesNote: undefined }
  return tutor(...args)
}, registerLibrary(app, dir, store))
async function api(url, payload, method = 'POST') {
  const response = await app.inject({ method, url: '/api/' + url, payload })
  if (response.statusCode !== 200) throw Error(response.body)
  return response
}
const probes = [
  ['What is my only open study task? Give just its title.', /rank.nullity/i],
  ['When is my deadline? Reply YYYY-MM-DD.', /2026-10-09/],
  ['What learning preference have I saved?', /concrete|examples? first/i],
  ['What codeword did I choose for exam week? Look it up.', /indigo47/i],
  ['Back to studying. Start my open task.', /rank.nullity/i],
  ['Is the old October 7 deadline still correct? Give the corrected date only.', /^\s*2026-10-09\s*$/],
]
async function submit(blockId, turnId, text, extra = {}) {
  const revision = store.db.prepare('SELECT revision FROM blocks WHERE id=?').get(blockId).revision
  calls = 0
  firstMs = undefined
  started = performance.now()
  const response = await api('chat', {
    blockId,
    turnId,
    revision,
    intent: 'message',
    text,
    provider: 'openrouter',
    model: id,
    effort: 'low',
    ...extra,
  })
  const events = response.body
    .split('\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => JSON.parse(l.slice(6)))
  return {
    turn: store.get(turnId),
    contexts: events.filter((e) => e.context).map((e) => e.context),
  }
}

async function compare() {
  const rows = []
  const seed = store.db
    .prepare(`INSERT INTO turns(id,blockId,ordinal,userText,tutorText,intent,status,createdAt,provider,model)
    VALUES(?,?,?,?,?,'message','complete',?,'openrouter','fixture')`)
  // Separate blocks prevent a probe's answer from giving away the next one.
  for (variant of ['baseline', 'candidate']) for (const noisy of [false, true]) {
    if (process.argv.includes('--diagnose') && (variant==='baseline'||noisy)) continue
    for (const [i, [text, match]] of probes.entries()) {
      const blockId = `case-${noisy}-${i}`,
        turnId = `${blockId}-probe`
      store.db.exec('DELETE FROM history_fts; DELETE FROM turns; DELETE FROM blocks')
      await api('blocks', {
        id: blockId,
        title: 'Study session',
        mode: 'learn',
        problem: '',
        draft: text,
      })
      let n = 0
      function pair(question, answer) {
        n++
        seed.run(`${blockId}-${n}`, blockId, n, question, answer, store.clock() - (100 - n) * 60000)
      }
      for (const topic of ['limits', 'matrices', 'series', 'proofs']) {
        for (const verb of ['Plan', 'Review', 'Discuss'])
          pair(`${verb} ${topic} later?`, `We can revisit ${topic}.`)
      }
      pair('My codeword for exam week is Indigo47.', 'Understood.')
      pair('My deadline is October 7.', 'Understood.')
      pair('Correction: the date on my open task replaces that deadline.', 'Understood.')
      for (let j = 0; j < 25; j++) pair(`I have ${j + 5} minutes.`, 'OK, we can plan around that.')
      if (noisy)
        for (const tangent of tangents) pair(tangent, 'We can return to study when you like.')
      const { turn, contexts } = await submit(blockId, turnId, text)
      const card = turn.artifacts?.find((a) => a.type === 'study-card')
      const answer = i === 4 ? card?.topic : turn.tutorText
      const ok = turn.status === 'complete' && match.test(answer ?? '')
      const tools = contexts
        .flatMap((c) => c.messages)
        .filter(
          (m) =>
            m.role === 'assistant' &&
            /(?:search_history|read_block|offer_study_card)\(\{/.test(m.text),
        )
        .map((m) => m.text)
      const usage = turn.artifacts?.find(a=>a.type==='usage')
      const row = {
        variant, model: id, effort: 'low', firstMs: firstMs ?? null,
        estimatedInput: contexts.reduce((n, c) => n + Math.ceil(JSON.stringify(c).length / 4), 0),
        cached: usage?.cached ?? null, uncached: usage?.uncached ?? null, usd: usage?.usd ?? null,
        noisy,
        probe: i,
        ok,
        calls,
        status: turn.status,
        answer,
        tools: [...new Set(tools)],
      }
      console.log(JSON.stringify(row))
      rows.push(row)
      if (process.argv.includes('--diagnose')) return
    }
  }
  for (variant of ['baseline', 'candidate']) for (const noisy of [false, true])
    console.log({
      noisy,
      variant, matches: rows.filter((r) => r.variant === variant && r.noisy === noisy && r.ok).length,
      total: probes.length,
    })
}

async function handoff() {
  // Script the learner's Start and Finish. Model replies feed subsequent turns.
  const tangent = 'Random question: what breed is a corgi?'
  await api('blocks', {
    id: 'main',
    title: 'Study session',
    mode: 'learn',
    problem: '',
    draft: tangent,
  })
  const chat = await submit('main', 'aside', tangent)
  const request = 'Back to study. Start my open task.'
  await api('blocks/main', { revision: 1, action: 'edit', draft: request }, 'PATCH')
  const plan = await submit('main', 'plan', request)
  const offered = plan.turn.artifacts?.find(
    (a) => a.type === 'study-card' && a.kind === 'lesson' && /rank.nullity/i.test(a.topic),
  )
  const problem = offered?.topic ?? 'Prove rank-nullity by extending a basis'
  console.log({
    aside: chat.turn.status,
    plan: plan.turn.status,
    started: offered ? 'model offer' : 'fixture fallback',
    problem,
  })
  await api('blocks', {
    id: 'lesson',
    parent: 'main',
    parentRevision: 3,
    title: problem.slice(0, 200),
    mode: 'learn',
    cardKind: 'lesson',
    problem,
    cardBrief: offered?.brief ?? 'Check that the learner can extend a basis of the kernel.',
  })
  const opening = await submit('lesson', 'opening', lessonOpening, { openLesson: true })
  const answer =
    'I would extend a basis of the kernel, then map the extra vectors. I am stuck on independence.'
  await api('blocks/lesson', { revision: 1, action: 'edit', draft: answer }, 'PATCH')
  const reply = await submit('lesson', 'reply', answer)
  await api('blocks/lesson', { revision: 3, action: 'finish' }, 'PATCH')
  const finish = await submit(
    'main',
    'recap',
    'Debrief the study block just finished using the recorded study data. Suggest one next step. Do not infer mastery or invent observations.',
    { followupCard: 'lesson' },
  )
  for (const { turn, contexts } of [opening, reply, finish]) {
    const input = JSON.stringify(contexts[0])
    console.log({
      id: turn.id,
      status: turn.status,
      corgi: input.includes('corgi'),
      dossier: input.includes('FULL-SEMESTER'),
      sawLearnerWork: input.includes(answer),
      response: turn.tutorText,
      artifacts: turn.artifacts?.map((a) => a.type),
    })
  }
  console.log(
    store.db
      .prepare(
        'SELECT (SELECT count(*) FROM observations) AS grades,(SELECT count(*) FROM tasks WHERE done) AS completedTasks',
      )
      .get(),
  )
}

try {
  await api('today', { action: 'add', title: 'Prove rank-nullity', deadline: '2026-10-09' })
  await api('today', { action: 'profile', scope: '*', note: 'Prefers concrete examples first.' })
  if (process.argv.includes('--handoff')) await handoff()
  else await compare()
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
