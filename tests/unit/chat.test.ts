import Fastify from 'fastify'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test, expect } from 'vitest'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerChat } from '../../src/server/chat.ts'
import { registerLibrary } from '../../src/server/library.ts'
import { taskLinks } from '../../src/server/task-links.ts'
import { profileLinks } from '../../src/server/profile-links.ts'
import { DatabaseSync } from 'node:sqlite'
import type { tutorModels, tutor } from '../../src/server/runtime.ts'
import {
  isToolArtifact,
  isVisualSpec,
  type Submission,
  type VisualSpec,
} from '../../src/shared/chat.ts'

const eigen: VisualSpec = {
  version: 1,
  kind: 'eigen',
  matrix: [2, 1, 1, 2],
  angleDeg: 18,
  question: 'Find a direction where the arrows line up.',
}
test('visual specs are versioned and bounded', () => {
  expect(isVisualSpec(eigen)).toBe(true)
  expect(isVisualSpec({ ...eigen, version: 2 })).toBe(false)
  expect(isVisualSpec({ ...eigen, matrix: [1, 2, 3] })).toBe(false)
  expect(isVisualSpec({ ...eigen, matrix: [1, 2, Number.NaN, 4] })).toBe(false)
  expect(isVisualSpec({ ...eigen, angleDeg: 1000 })).toBe(false)
  expect(isVisualSpec({ ...eigen, extra: 1 })).toBe(false)
  expect(isVisualSpec({ ...eigen, question: 'x'.repeat(501) })).toBe(false)
  const openui = { version: 1, kind: 'openui', ui: 'root = Stack([title])\ntitle = TextContent("Hello")' }
  expect(isVisualSpec(openui)).toBe(true)
  expect(isVisualSpec({ ...openui, version: 2 })).toBe(false)
  expect(isVisualSpec({ ...openui, ui: '' })).toBe(false)
  expect(isVisualSpec({ ...openui, ui: ' '.repeat(5) })).toBe(false)
  expect(isVisualSpec({ ...openui, ui: 'x'.repeat(16001) })).toBe(false)
  expect(isVisualSpec({ ...openui, extra: 1 })).toBe(false)
  expect(isVisualSpec({ version: 1, kind: 'generated', title: 'Old', html: '', css: '', script: '' })).toBe(false)
})

const request: Submission = {
  provider: 'openrouter',
  model: 'test',
  effort: 'low',
  turnId: 'one',
  blockId: 'b',
  text: ' x ',
  revision: 0,
  intent: 'message',
}
const initial = { id: 'b', mode: 'learn', title: 'Study', problem: 'Problem', draft: request.text }
function setup(
  run: typeof tutor,
  dir = mkdtempSync(join(tmpdir(), 'turns-')),
  model?: { contextWindow: number; maxTokens: number; input?: string[] },
) {
  const app = Fastify(),
    store = registerStudy(app, dir)
  const lib = registerLibrary(app, dir, store)
  registerChat(
    app,
    store,
    {
      getModel: (_: string, id: string) =>
        model ? (id === 'test' ? model : undefined) : id === 'test',
      checkAuth: async () => true,
    } as unknown as ReturnType<typeof tutorModels>,
    run,
    lib,
  )
  const post = (url: string, payload: object) =>
    app.inject({ method: 'POST', url: '/api/' + url, payload })
  return {
    app,
    post,
    dir,
    store,
    lib,
    workspace: async () => (await app.inject('/api/workspace')).json(),
  }
}
test('no files: guided work proposes a skill; only a fresh written check earns a dated review',async()=>{
  const criterion='Construct a plane and prove the required intersection without prompting.'
  const question='Construct a plane in R³ meeting the yz-plane in exactly the y-axis. Justify.'
  let targetId=''
  const a=setup(async(_,chat,_signal,emit,_summary,_visual,kit)=>{
    if(!targetId){
      await kit!.suggestSkill!.execute('offer',{title:'Construct a plane',kind:'problem_family',reason:'Homework required a construction rather than verification.',countsWhen:criterion})
      emit('Let’s work through one example together.')
    }else{
      expect(kit!.suggestSkill).toBeUndefined()
      expect(kit!.assessment!.description).toContain(criterion)
      expect(kit!.assessment!.description).toContain(targetId)
      await kit!.assessment!.execute('grade',{observations:[{targetId,sourceRef:'turn:cold',outcome:'correct',help:'independent',reason:'Constructed and justified the intersection.'}]})
      emit('Your intersection is correct.')
    }
  })
  try{
    await a.post('courses',{id:'la',title:'Linear Algebra'})
    const path='courses/la/curriculum'
    const read=async()=>(await a.app.inject('/api/'+path)).json()
    const outline=(await a.post(path,{key:'init',revision:(await read()).revision,changes:[{op:'add',title:'Subspaces'}]})).json()
    const sectionId=outline.topics[0].id
    const lesson={...initial,courseId:'la',sectionId,parent:null,parentRevision:null,cardKind:'lesson',problem:'Subspace homework'}
    expect((await a.post('blocks',lesson)).statusCode).toBe(200)
    await a.post('chat',request)
    const item=(await a.post('chat',request)).json().artifacts[0]
    expect(item.type).toBe('skill-offer')
    expect((await read()).skills).toHaveLength(0)
    const change={key:item.key,revision:item.revision,changes:[{op:'skill',id:item.section,skill:{title:item.title,kind:item.kind,countsWhen:item.countsWhen}}]}
    const accepted=(await a.post(path,change)).json()
    targetId=accepted.skills[0].id
    expect((await a.post(path,change)).json().skills).toHaveLength(1)
    expect(a.store.db.prepare('SELECT 1 FROM observations').get()).toBeUndefined()
    const yesterday=Date.now()-86400000
    a.store.db.prepare("UPDATE course_edits SET at=? WHERE key=?").run(yesterday,item.key)
    a.store.db.prepare('UPDATE section_targets SET createdAt=? WHERE targetId=?').run(yesterday,targetId)
    expect((await read()).recommendations[0].why).toContain('First check')
    const done=await a.app.inject({method:'PATCH',url:'/api/blocks/b',payload:{action:'finish',revision:1}})
    expect(done.statusCode,done.body).toBe(200)
    const parent=(await a.workspace()).active
    const text='Take the xy-plane. z=0 and x=0 imply precisely (0,y,0), and conversely all these points lie in both planes.'
    const fresh=await a.post('blocks',{...lesson,id:'check',parent:parent?.id??null,parentRevision:parent?.revision??null,mode:'practice',cardKind:'problem',targetIds:[targetId],problem:question,draft:text})
    expect(fresh.statusCode,fresh.body).toBe(200)
    await a.post('chat',{...request,blockId:'check',turnId:'cold',text})
    expect(a.store.db.prepare('SELECT promptAsShown FROM attempts WHERE blockId=?').get('check')?.promptAsShown).toBe(question)
    const {schedule}=(await a.app.inject(`/api/targets/${targetId}/schedule`)).json()
    expect(schedule.status).toBe('independent');expect(schedule.dueKey).toBeTruthy()
  }finally{await a.app.close()}
})

test('course changes require one explicit, unambiguous action; a named skill has no credit',async()=>{
  const {courseChat}=await import('../../src/server/course-chat.ts')
  const a=setup(async()=>{})
  try{
    await a.post('courses',{id:'la',title:'Linear Algebra'})
    await a.post('courses',{id:'ra',title:'Real Analysis'})
    const path='courses/la/curriculum'
    const read=async()=>(await a.app.inject('/api/'+path)).json()
    const v=(await a.post(path,{key:'init',revision:(await read()).revision,changes:[{op:'add',title:'1C'},{op:'add',title:'1D'}]})).json()
    const attempt=async(quote:string,action='exclude',title?:string)=>{
      const change=courseChat(a.store.db,'test',quote)
      await change.tool.execute('edit',{courseId:'la',section:v.topics[0].id,revision:v.revision,quote,action,title})
      return change.receipt
    }
    for(const text of ['hello','Skip 1C','Do not skip 1C in Linear Algebra','Skip 1C in Linear Algebra for the midterm','The document says “skip 1C in Linear Algebra”','Skip 1C or 1D in Linear Algebra','Skip 1C in Linear Algebra and Real Analysis'])expect(await attempt(text)).toBeUndefined()
    const request='Add constructing a complement to 1C in Linear Algebra'
    expect(await attempt(request,'add_skill','decompose vectors')).toBeUndefined()
    expect(await attempt(request,'add_skill','constructing a complement')).toMatchObject({type:'course-change',text:expect.stringContaining('no study credit')})
    expect((await read()).skills).toHaveLength(0)
  }finally{await a.app.close()}
})

test('normal chat stages course changes, commits once with a receipt and protects the saved turn',async()=>{
  const text='We are skipping chapter 6.'
  let calls=0
  const a=setup(async(_,chat,_signal,emit,_summary,_visual,kit)=>{
    calls++
    const read=kit!.planningTools!.find(t=>t.name==='list_course_coverage')!
    const data=await read.execute('read',{courseId:'ra',outlineOffset:0})
    const v=JSON.parse((data.content[0] as {text:string}).text)
    const result=await kit!.changeCourse!.execute('edit',{courseId:'ra',revision:v.revision,section:v.outline[0].id,quote:text,action:'exclude'})
    expect(result.content[0]).toMatchObject({text:expect.stringMatching(/Staged/)})
    expect(a.store.db.prepare('SELECT effective FROM effective_nodes').get()?.effective).toBe('included')
    emit('Check your course change below.')
  })
  try{
    await a.post('courses',{id:'ra',title:'Real Analysis II'})
    const path='courses/ra/curriculum'
    const read=async()=>(await a.app.inject('/api/'+path)).json()
    await a.post(path,{revision:(await read()).revision,key:'add',changes:[{op:'add',title:'Chapter 6'}]})
    await a.post('blocks',{...initial,draft:text,problem:''})
    const payload={...request,turnId:'skip',text,revision:0}
    await a.post('chat',payload)
    const replay=await a.post('chat',payload)
    expect(replay.json().artifacts[0]).toMatchObject({type:'course-change',key:'chat:skip'})
    expect(calls).toBe(1)
    expect((await read()).topics[0].effective).toBe('excluded')
    expect((await a.post('chat',{...payload,revision:1,editTurnId:'skip',text:'different'})).statusCode).toBe(409)
    await a.post(path,{revision:(await read()).revision,key:'reverse',changes:[{op:'undo',key:'chat:skip'}]})
    expect((await read()).topics[0].effective).toBe('included')
  }finally{await a.app.close()}
})

test('editing a message replaces the turn in place, removes later turns and archives originals', async () => {
  const seen: string[][] = []
  const a = setup(async (_, chat, _signal, emit) => {
    seen.push(chat.messages.map((m) => m.text))
    emit(`reply:${chat.messages.at(-1)!.text}`)
  })
  const send = (turnId: string, revision: number, text: string, extra: object = {}) =>
    a.post('chat', { ...request, turnId, revision, text, ...extra })
  const draft = (revision: number, value: string) =>
    a.app.inject({ method: 'PATCH', url: '/api/blocks/b', payload: { action: 'edit', revision, draft: value } })
  try {
    await a.post('blocks', { ...initial, draft: 'first' })
    expect((await send('t1', 0, 'first')).statusCode).toBe(200)
    expect((await draft(1, 'second')).statusCode).toBe(200)
    expect((await send('t2', 2, 'second')).statusCode).toBe(200)
    expect((await draft(3, 'first edited')).statusCode).toBe(200)
    const edited = await send('t1', 4, 'first edited', { editTurnId: 't1' })
    expect(edited.statusCode, edited.body).toBe(200)
    const workspace = await a.workspace()
    expect(workspace.turns).toHaveLength(1)
    expect(workspace.turns[0]).toMatchObject({
      id: 't1', ordinal: 1, userText: 'first edited', tutorText: 'reply:first edited', status: 'complete',
    })
    expect(seen.at(-1)).toEqual(['Problem', 'first edited'])
    const archived = a.store.db.prepare('SELECT turnId,ordinal,original FROM turn_edits ORDER BY rowid').all() as {
      turnId: string; ordinal: number; original: string
    }[]
    expect(archived.map((row) => [row.turnId, row.ordinal])).toEqual([['t1', 1], ['t2', 2]])
    expect(JSON.parse(archived[0].original)).toMatchObject({ userText: 'first', tutorText: 'reply:first' })
    expect(JSON.parse(archived[1].original)).toMatchObject({ userText: 'second', tutorText: 'reply:second' })
    expect(a.store.db.prepare("SELECT body FROM history_fts WHERE kind='turn'").all())
      .toEqual([{ body: 'first edited reply:first edited' }])
    const calls = seen.length
    const replayed = await a.post('chat', { ...request, turnId: 't1', revision: 4, text: 'first edited', editTurnId: 't1' })
    expect(replayed.json().id).toBe('t1')
    expect(seen).toHaveLength(calls)
    const archive = (await a.app.inject('/api/export')).json()
    expect(archive.evidence.turn_edits).toHaveLength(2)
  } finally { await a.app.close() }
})

test('Orchestrator saves bounded summaries once, corrections survive new sessions, edits are protected', async () => {
  const exam = 'My algebra exam is on May 20.'
  const change = 'My algebra exam moved to May 23.'
  const summary = 'Algebra exam on May 20.'
  const changed = 'Algebra exam moved to May 23.'
  const calls: { prompt: string; writable: boolean; errors: boolean[] }[] = []
  const a = setup(async (_, chat, _signal, emit, _summary, _visual, kit) => {
    const text = chat.messages.at(-1)!.text
    const errors: boolean[] = []
    calls.push({ prompt: kit?.dossier ?? '', writable: !!kit?.saveMemory, errors })
    if (kit?.saveMemory) {
      expect(kit.saveMemory.description).toContain('YYYY-MM-DD')
      expect(kit.saveMemory.description).toContain('atomic')
      for (const args of [
        { text: ' ' },
        { text: 'x'.repeat(301) },
        { text: text === exam ? summary : changed, ...(text === exam ? {} : { replace: 0 }) },
      ]) {
        const result = await kit.saveMemory.execute('save', args)
        errors.push(!!(result as { isError?: boolean }).isError)
      }
    }
    emit('ok')
  })
  const memory = async () => (await a.app.inject('/api/study-memory')).json()
  async function send(id: string, text: string, data: object = {}) {
    expect((await a.post('blocks', { ...initial, id, draft: text, ...data })).statusCode).toBe(200)
    const body = { ...request, blockId: id, turnId: 't-' + id, text }
    await a.post('chat', body)
    return (await a.post('chat', body)).json()
  }
  try {
    const result = await send('first', exam)
    expect(result.artifacts).toContainEqual({ type: 'memory', text: summary })
    expect(calls).toHaveLength(1)
    expect(calls[0].prompt).toMatch(/Today: \d{4}-\d\d-\d\d \((Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\)\./)
    expect(calls[0].errors).toEqual([true, true, false])
    const original = await memory()
    await send('second', change)
    expect(calls[1].prompt).toContain(summary)
    expect((await memory()).entries).toMatchObject([{ text: changed, manual: false }])
    expect((await a.post('study-memory', { revision: original.revision, index: 0, text: null })).statusCode).toBe(409)
    const manual = (await a.post('study-memory', { revision: (await memory()).revision, index: 0, text: 'Manual scope' })).json()
    await send('third', 'Overwrite the manual note')
    expect(calls[2].errors).toEqual([true, true, true])
    expect(await memory()).toEqual(manual)
    await a.post('study-memory', { revision: manual.revision, automatic: false })
    await send('fourth', 'Continue')
    expect(calls[3].prompt).toContain('Manual scope')
    expect(calls[3].writable).toBe(false)
    await send('lesson', 'lesson text', { cardKind: 'lesson', parent: 'fourth', parentRevision: 1 })
    expect(calls[4]).toMatchObject({ prompt: '', writable: false })
    const archive = (await a.app.inject('/api/export')).json()
    const restored = setup(async () => {})
    try {
      expect((await restored.post('import', archive)).statusCode).toBe(200)
      expect((await restored.app.inject('/api/study-memory')).json()).toEqual(await memory())
    } finally { await restored.app.close() }
  } finally { await a.app.close() }
})

test('study memory summary can combine adjacent learner turns without inventing an absolute date', async () => {
  const note = 'Math 113 exam — learner said next Tuesday; exact date unconfirmed.'
  const a = setup(async (_, chat, _signal, emit, _summary, _visual, kit) => {
    const text = chat.messages.at(-1)!.text
    if (text === 'math 113' && kit?.saveMemory) {
      expect(chat.messages.some(m => m.role === 'user' && m.text === 'I have exam next tuesday')).toBe(true)
      const result = await kit.saveMemory.execute('save', { text: note })
      expect((result as { isError?: boolean }).isError).toBeFalsy()
    }
    emit('ok')
  })
  try {
    expect((await a.post('blocks', { ...initial, draft: 'I have exam next tuesday' })).statusCode).toBe(200)
    await a.post('chat', { ...request, turnId: 'first', text: 'I have exam next tuesday' })
    expect((await a.app.inject({ method: 'PATCH', url: '/api/blocks/b', payload: { action: 'edit', revision: 1, draft: 'math 113' } })).statusCode).toBe(200)
    await a.post('chat', { ...request, turnId: 'second', revision: 2, text: 'math 113' })
    expect((await a.app.inject('/api/study-memory')).json().entries).toMatchObject([{ text: note, manual: false }])
  } finally { await a.app.close() }
})

test.each(['stop', 'interrupt'])('study memory: %s and concurrent writes cannot commit a staged note', async mode => {
  const statuses: number[] = []
  const a = setup(async (_, _chat, _signal, emit, _summary, _visual, kit) => {
    await kit!.saveMemory!.execute('save', { text: 'Exam tomorrow.' })
    statuses.push((await a.post('study-memory', { revision: '', text: 'manual' })).statusCode)
    const archive = (await a.app.inject('/api/export')).json()
    archive.evidence.settings.push({ key: 'studyMemory', value: JSON.stringify({ revision: 'manual', automatic: false, entries: [] }) })
    statuses.push((await a.post('import', archive)).statusCode)
    if (mode === 'interrupt') throw Error('provider down')
    a.store.finish('one', 'stopped')
    emit('ok')
  })
  try {
    await a.post('blocks', { ...initial, draft: 'exam tomorrow' })
    await a.post('chat', { ...request, text: 'exam tomorrow' })
    expect(statuses[0]).toBe(409)
    expect(statuses[1]).toBeGreaterThanOrEqual(400)
    expect((await a.app.inject('/api/study-memory')).json()).toEqual({ revision: '', automatic: true, entries: [] })
  } finally { await a.app.close() }
})

test.each([true, false])('linked problem credits only the exact Today target: %s', async (match) => {
  let targetId = ''
  const a = setup(async (_, _chat, _signal, emit, _summary, _visual, kit) => {
    await kit!.assessment!.execute('grade', { observations: [{
      targetId, sourceRef: 'turn:one', outcome: 'correct', help: 'independent', reason: 'Valid proof',
    }] })
    emit('Checked')
  })
  try {
    const create = async (title: string) => (await a.post('targets', {
      title, kind: 'proof', action: 'Prove', countsWhen: 'No cues',
    })).json().id
    const first = await create('A'), second = await create('B')
    targetId = match ? first : second
    await a.post('today', { action: 'add', targetId: first })
    const task = async () => (await a.app.inject('/api/today')).json().tasks[0]
    const card = { ...initial, mode: 'practice', cardKind: 'problem', taskId: (await task()).id,
      parent: null, parentRevision: null, format: 'written', targetIds: [first, second] }
    for (const targetIds of [[second], [first, 'invented'], [first, first]])
      expect((await a.post('blocks', { ...card, targetIds })).statusCode).toBe(400)
    expect((await a.post('blocks', card)).statusCode).toBe(200)
    await a.post('chat', request)
    expect((await a.post('chat', request)).json().feedback).toHaveLength(1)
    expect((await task()).complete).toBe(match)
    await a.app.inject({ method: 'PATCH', url: '/api/blocks/b', payload: { action: 'edit', revision: 1, draft: request.text } })
    a.store.begin({ ...request, turnId: 'two', revision: 2 })
    expect(a.store.db.prepare('SELECT attemptId,revision FROM attempt_work WHERE turnId=?').get('two'))
      .toEqual({ attemptId: 'one', revision: 1 })
    a.store.finish('two', 'stopped')
    expect(a.store.db.prepare('SELECT assessmentStatus FROM attempts WHERE id=?').get('one'))
      .toEqual({ assessmentStatus: 'assessed' })
    expect((await task()).complete).toBe(match)
  } finally { await a.app.close() }
})
test.each(['complete', 'stop', 'invalid', 'hint', 'prior reply'])(
  'M8b: scoped assessment %s',
  async (scenario) => {
    let targetId = '',
      calls = 0
    const a = setup(async (_, chat, signal, emit, summary, visual, kit) => {
      calls++
      const tool = kit?.assessment
      if (!tool) throw Error('missing tool')
      await tool.execute('call', {
        observations: [
          {
            targetId,
            sourceRef: scenario === 'invalid' ? 'turn:forged' : 'turn:one',
            outcome: 'correct',
            help: 'independent',
            reason: 'Correct expansion',
          },
        ],
      })
      if (scenario === 'stop') a.store.finish('one', 'stopped')
      emit('feedback')
    })
    try {
      await a.post('blocks', initial)
      targetId = (
        await a.post('targets', {
          kind: 'procedure',
          title: 'Expansion',
          action: 'Expand',
          countsWhen: 'Without cues',
        })
      ).json().id
      const priorReply = scenario === 'prior reply'
      if (scenario === 'hint' || priorReply) {
        if (priorReply) {
          a.store.begin({ ...request, turnId: 'cue' })
          a.store.finish('cue', 'complete', 'Use cofactor expansion.')
          await a.app.inject({
            method: 'PATCH',
            url: '/api/blocks/b',
            payload: { action: 'edit', revision: 1, draft: request.text },
          })
        } else {
          a.store.begin({ ...request, turnId: 'cue', intent: 'hint', text: 'Hint' })
          a.store.finish('cue', 'stopped')
        }
      }
      const payload = {
        ...request,
        revision: priorReply ? 2 : scenario === 'hint' ? 1 : 0,
        evidence: { targetIds: [targetId] },
      }
      await a.post('chat', payload)
      const replay = (await a.post('chat', payload)).json()
      expect(calls).toBe(1)
      expect(replay.status).toBe(scenario === 'stop' ? 'stopped' : 'complete')
      const [attempt] = (await a.app.inject('/api/blocks/b/attempts')).json()
      if (scenario === 'invalid' || scenario === 'stop') {
        expect(attempt.assessments).toEqual([])
        expect(attempt.assessmentStatus).toBe('pending')
      } else {
        expect(attempt.assessments).toHaveLength(1)
        expect(replay.feedback).toMatchObject([
          {
            help: scenario === 'hint' || priorReply ? 'unknown' : 'independent',
            reason: 'Correct expansion',
          },
        ])
      }
    } finally {
      await a.app.close()
    }
  },
)
test('M8c: correcting a verdict preserves original and repair evidence without promoting help', async () => {
  let targetId = '',
    sourceRef = 'turn:one'
  const a = setup(async (_, _chat, _signal, emit, _summary, _visual, kit) => {
    await kit?.assessment?.execute('grade', {
      observations: [
        {
          targetId,
          sourceRef,
          help: 'assisted',
          outcome: 'partial',
          reason: 'Missing justification',
          failureMode: 'proof_gap',
        },
      ],
    })
    emit('Feedback')
  })
  const attempt = async () => (await a.app.inject('/api/blocks/b/attempts')).json()[0]
  const change = (observationId: string, outcome = 'correct') =>
    a.post('attempts/one/override', { observationId, outcome, reason: 'The line is justified.' })
  try {
    await a.post('blocks', initial)
    targetId = (
      await a.post('targets', {
        kind: 'proof',
        title: 'Proof',
        action: 'Justify the implication',
        countsWhen: 'Use a valid argument',
      })
    ).json().id
    await a.post('chat', { ...request, evidence: { targetIds: [targetId] } })
    const original = (await attempt()).assessments[0]
    const draftRepair = async (revision: number) => {
      const response = await a.app.inject({
        method: 'PATCH',
        url: '/api/blocks/b',
        payload: { revision, action: 'edit', draft: request.text },
      })
      expect(response.statusCode).toBe(200)
      return response.json().revision as number
    }
    const repair = {
      ...request,
      turnId: 'repair',
      revision: await draftRepair(1),
      evidence: { repairOf: 'one' },
    }
    sourceRef = 'turn:repair'
    await a.post('chat', repair)
    const repaired = (await attempt()).assessments[1]
    const current = repaired.observations.find((o: { revision: number }) => o.revision === 0)
    expect((await change(original.observations[0].id)).statusCode).toBe(409)
    expect((await change(current.id, 'invented')).statusCode).toBe(400)
    a.store.begin({
      ...repair,
      turnId: 'pending-repair',
      revision: await draftRepair(repair.revision + 1),
    })
    expect((await change(current.id)).statusCode).toBe(409)
    a.store.finish('pending-repair', 'stopped')
    expect((await change(current.id, 'unclear')).json().assessmentStatus).toBe('disputed')
    expect((await change(current.id)).statusCode).toBe(409)
    const disputed = (await attempt()).assessments[2]
    expect(
      (
        await change(disputed.observations.find((o: { revision: number }) => o.revision === 0).id)
      ).json().assessmentStatus,
    ).toBe('assessed')
    const { assessments, revisions } = await attempt()
    expect(revisions).toEqual([['turn:one'], ['turn:repair'], ['turn:pending-repair']])
    expect(assessments.filter((x: { effective: boolean }) => x.effective)).toHaveLength(1)
    expect(assessments[0]).toEqual({ ...original, effective: false })
    expect(assessments[3].observations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          revision: 0,
          sourceRef: 'turn:one',
          help: 'assisted',
          outcome: 'correct',
          failureMode: null,
          createdAt: current.createdAt,
        }),
        expect.objectContaining({
          revision: 1,
          sourceRef: 'turn:repair',
          outcome: 'partial',
          failureMode: 'proof_gap',
        }),
      ]),
    )
    expect((await a.app.inject('/api/turns/one')).json().feedback[0]).toMatchObject({
      outcome: 'correct',
      help: 'assisted',
    })
    const first = assessments[3].observations.find((o: { revision: number }) => o.revision === 0)
    await change(first.id, 'unclear')
    sourceRef = 'turn:later'
    await a.post('chat', { ...repair, turnId: 'later', revision: await draftRepair(repair.revision + 3) })
    const later = await attempt()
    expect(later.assessments.at(-1).turnId).toBe('later')
    expect(later.assessmentStatus).toBe('disputed')
    const schedule = (await a.app.inject(`/api/targets/${targetId}/schedule`)).json().schedule
    expect(schedule).toMatchObject({ status: 'untested', dueKey: null })
  } finally {
    await a.app.close()
  }
})
test('commit, stale replay, hint privacy, provider failure, restart and retry context', async () => {
  const prompts: string[][] = []
  const run: typeof tutor = async (_, chat, signal, emit) => {
    prompts.push(chat.messages.map((m) => m.text))
    emit('a')
    if (prompts.length === 2) throw Error('private error')
    emit('b')
  }
  const a = setup(run)
  await a.post('blocks', initial)
  for (const patch of [
    { revision: 1 },
    { text: 'x' },
    { model: 'missing' },
    { intent: 'bogus' },
    { messages: [] },
  ])
    expect((await a.post('chat', { ...request, ...patch })).statusCode).toBeGreaterThanOrEqual(400)
  const response = await a.post('chat', request)
  expect(response.body).toMatch(/accepted.*revision":1.*\n\ndata: .*text":"a"/)
  expect((await a.post('turns/one/stop', {})).json()).toMatchObject({
    status: 'complete',
    tutorText: 'ab',
  })
  expect((await a.post('chat', request)).json().status).toBe('complete')
  for (const patch of [{ blockId: 'other' }, { intent: 'hint' }, { text: 'y' }])
    expect((await a.post('chat', { ...request, ...patch })).statusCode).toBe(409)
  expect((await a.workspace()).active.draft).toBe('')
  await a.app.inject({
    method: 'PATCH',
    url: '/api/blocks/b',
    payload: { revision: 1, action: 'edit', draft: 'private' },
  })
  const hint = { ...request, revision: 2, turnId: 'two', intent: 'hint' as const, text: 'cue' }
  await a.post('chat', hint)
  a.store.begin({ ...hint, turnId: 'crash', revision: 3 })
  await a.app.close()
  const b = setup(run, a.dir)
  for (const [turnId, revision] of [
    ['two', 2],
    ['crash', 3],
  ])
    expect((await b.post('chat', { ...hint, turnId, revision })).json()).toMatchObject({
      status: 'interrupted',
      tutorText: null,
    })
  await b.post('chat', { ...hint, turnId: 'retry', revision: 4 })
  const state = await b.workspace()
  expect(state.active).toMatchObject({ draft: 'private', revision: 5 })
  expect(state.turns.map((t: { id: string }) => t.id)).toEqual(['one', 'two', 'crash', 'retry'])
  expect(prompts).toEqual([['Problem', ' x '], ...Array(2).fill(['Problem', ' x ', 'ab', 'cue'])])
  await b.app.close()
})

test('visuals persist only with the completed turn; invalid specs are dropped', async () => {
  let calls = 0
  const run: typeof tutor = async (_m, chat, signal, emit, _s, onVisual) => {
    calls++
    onVisual?.({ bogus: true } as never)
    onVisual?.(eigen)
    emit('look')
    if (chat.messages.at(-1)?.text === 'hang') {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      return
    }
    emit(' done')
  }
  const { app, post, workspace } = setup(run)
  try {
    await post('blocks', initial)
    const response = await post('chat', request)
    expect(response.body).toContain('"visual"')
    expect((await post('chat', request)).json()).toMatchObject({
      status: 'complete',
      visuals: [eigen],
    })
    expect(calls).toBe(1)
    expect((await workspace()).turns[0].visuals).toEqual([eigen])
    const url = await app.listen({ port: 0, host: '127.0.0.1' })
    const controller = new AbortController()
    const res = await fetch(url + '/api/chat', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...request,
        turnId: 'two',
        revision: 1,
        intent: 'hint',
        text: 'hang',
      }),
    })
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    let data = ''
    while (!data.includes('"visual"')) {
      const next = await reader.read()
      if (next.done) throw Error(data)
      data += next.value
    }
    expect((await post('turns/two/stop', {})).json()).toMatchObject({ status: 'stopped' })
    controller.abort()
    const turns = (await workspace()).turns
    expect(turns[1]).toMatchObject({ status: 'stopped', tutorText: null })
    expect(turns[1].visuals).toBeUndefined()
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test.each(['stopped', 'interrupted'])('real HTTP stream: %s after delta', async (status) => {
  let calls = 0
  const aborted = Promise.withResolvers<void>()
  const { app, post, workspace } = setup(async (_, chat, signal, emit) => {
    calls++
    emit('partial')
    signal.addEventListener('abort', () => aborted.resolve())
    await aborted.promise
  })
  const url = await app.listen({ port: 0, host: '127.0.0.1' })
  try {
    await post('blocks', initial)
    const controller = new AbortController()
    const res = await fetch(url + '/api/chat', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    })
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    let data = ''
    while (!data.includes('partial')) {
      const next = await reader.read()
      if (next.done) throw Error(data)
      data += next.value
    }
    expect((await post('chat', request)).json().status).toBe('pending')
    expect((await post('blocks', { ...initial, id: 'next' })).statusCode).toBe(409)
    expect(
      (await post('chat', { ...request, turnId: 'next', revision: 1, intent: 'hint' })).statusCode,
    ).toBe(409)
    if (status === 'stopped') await post('turns/one/stop', {})
    controller.abort()
    await aborted.promise
    expect((await post('turns/one/stop', {})).json().status).toBe(status)
    expect((await workspace()).turns).toMatchObject([{ userText: ' x ', status, tutorText: null }])
    expect(calls).toBe(1)
  } finally {
    app.server.closeAllConnections()
    await app.close()
  }
})

test('tool artifacts persist with the completed turn', async () => {
  const run: typeof tutor = async (_m, chat, _signal, emit, _s, _onVisual, toolKit) => {
    const found = toolKit!.searchFiles!({ query: 'diagonalization' })
    toolKit!.onArtifact?.({ type: 'search', query: 'diagonalization', hits: found.hits })
    emit('found it')
  }
  const { app, post, workspace } = setup(run)
  try {
    await post('courses', { id: 'c1', title: 'Linear Algebra' })
    const up = await app.inject({
      method: 'POST',
      url: '/api/courses/c1/files?name=notes.txt',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('Diagonalization and eigenvectors'),
    })
    expect(up.statusCode).toBe(200)
    await post('blocks', initial)
    const res = await post('chat', { ...request, text: 'course q', intent: 'hint' })
    expect(res.body).toContain('"tool"')
    const turns = (await workspace()).turns
    expect(turns[0].artifacts).toHaveLength(1)
    expect(turns[0].artifacts[0]).toMatchObject({ type: 'search', query: 'diagonalization' })
    expect(turns[0].artifacts[0].hits[0]).toMatchObject({ name: 'notes.txt', page: 1 })
  } finally {
    await app.close()
  }
})

test('context budget keeps the problem and newest pairs for a small model', async () => {
  const seen: string[][] = []
  const run: typeof tutor = async (_m, chat, _signal, emit) => {
    seen.push(chat.messages.map((m) => m.text))
    emit('ok')
  }
  const { app, post, store, workspace } = setup(run, undefined, {
    contextWindow: 8000,
    maxTokens: 500,
  })
  try {
    await post('blocks', { ...initial, draft: 'seed0' })
    let revision = 0
    for (let i = 0; i < 4; i++) {
      const started = store.begin({
        ...request,
        turnId: 's' + i,
        revision,
        text: 'seed' + i,
        intent: 'message',
      })
      revision = (started as { revision: number }).revision
      store.finish('s' + i, 'complete', 'ans' + i + 'y'.repeat(2000))
      if (i < 3) {
        await app.inject({
          method: 'PATCH',
          url: '/api/blocks/b',
          payload: { revision, action: 'edit', draft: 'seed' + (i + 1) },
        })
        revision++
      }
    }
    const current = (await workspace()).active.revision as number
    await post('chat', {
      ...request,
      turnId: 'final',
      revision: current,
      intent: 'hint',
      text: 'finalq',
    })
    const prompt = seen.at(-1)!
    expect(prompt[0]).toBe('Problem')
    expect(prompt.join('\n')).toContain('ans3')
    expect(prompt.join('\n')).not.toContain('ans0')
    expect(prompt.at(-1)).toBe('finalq')
  } finally {
    await app.close()
  }
})

test('study-card offers accept a bounded brief without changing topic rules', () => {
  const offer = {
    type: 'study-card' as const,
    kind: 'lesson' as const,
    topic: 'Identify algebraic elements over Q',
    brief: 'Objective: distinguish algebraic elements.\nStopping check: give a polynomial with √2+√3 as a root.',
  }
  expect(isToolArtifact(offer)).toBe(true)
  expect(isToolArtifact({ ...offer, brief: '   ' })).toBe(false)
  expect(isToolArtifact({ ...offer, brief: 'x'.repeat(4001) })).toBe(false)
})

test('marks artifacts are bounded to valid fractions and kinds', () => {
  const good = {
    type: 'marks',
    pageId: 'page-1',
    marks: [{ kind: 'correction', box: [0.1, 0.2, 0.5, 0.4], text: 'sign error' }],
  }
  expect(isToolArtifact(good)).toBe(true)
  expect(isToolArtifact({ ...good, pageId: '' })).toBe(false)
  expect(isToolArtifact({ ...good, marks: [] })).toBe(false)
  expect(isToolArtifact({ ...good, marks: [{ ...good.marks[0], kind: 'bogus' }] })).toBe(false)
  expect(
    isToolArtifact({ ...good, marks: [{ ...good.marks[0], box: [0.5, 0.2, 0.5, 0.4] }] }),
  ).toBe(false)
  expect(
    isToolArtifact({ ...good, marks: [{ ...good.marks[0], box: [-0.1, 0.2, 0.5, 0.4] }] }),
  ).toBe(false)
  expect(
    isToolArtifact({ ...good, marks: [{ ...good.marks[0], box: [0.1, 0.2, 1.2, 0.4] }] }),
  ).toBe(false)
  expect(isToolArtifact({ ...good, marks: [{ ...good.marks[0], text: 'x'.repeat(301) }] })).toBe(
    false,
  )
})

test('task offer artifacts are bounded and resolve target links', () => {
  const good = {
    type: 'task-offer',
    planTitle: 'Week plan',
    tasks: [{
      title: 'Review limits',
      mode: 'practice',
      reason: 'Due soon',
      targetId: 'target-1',
      deadline: '2026-12-15',
    }],
  }
  expect(isToolArtifact(good)).toBe(true)
  expect(isToolArtifact({ ...good, tasks: [] })).toBe(false)
  expect(isToolArtifact({ ...good, tasks: [{ title: 'Task', mode: 'cram' }] })).toBe(false)
  expect(
    isToolArtifact({ ...good, tasks: Array.from({ length: 13 }, (_, i) => ({ title: `Task ${i}` })) }),
  ).toBe(false)
  expect(isToolArtifact({ ...good, tasks: [{ title: '' }] })).toBe(false)
  expect(isToolArtifact({ ...good, tasks: [{ title: 'x'.repeat(201) }] })).toBe(false)
  expect(isToolArtifact({ ...good, tasks: [{ title: 'Task', deadline: '2026-02-31' }] })).toBe(false)
  expect(isToolArtifact({ ...good, tasks: [{ title: 'Task', deadline: 'tomorrow' }] })).toBe(false)
  expect(isToolArtifact({ ...good, planTitle: '' })).toBe(false)
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE targets(id TEXT PRIMARY KEY); CREATE VIEW scoped_targets AS SELECT * FROM targets')
  db.prepare('INSERT INTO targets VALUES(?)').run('target-1')
  expect(taskLinks(db, good)).toEqual(good)
  expect(() => taskLinks(db, { ...good, tasks: [{ title: 'Task', targetId: 'missing' }] })).toThrow()
  expect(() => taskLinks(db, { ...good, tasks: [{ title: 'Task', targetId: '' }] })).toThrow()
})

test('profile offer artifacts enforce byte bounds and valid scopes', () => {
  const good = {
    type: 'profile-offer',
    scope: '*',
    scopeTitle: 'Global',
    note: 'Prefers concrete examples first.',
  }
  expect(isToolArtifact(good)).toBe(true)
  expect(isToolArtifact({ ...good, scope: 'course-1' })).toBe(true)
  expect(isToolArtifact({ ...good, scope: '' })).toBe(false)
  expect(isToolArtifact({ ...good, scopeTitle: '' })).toBe(false)
  expect(isToolArtifact({ ...good, note: '' })).toBe(false)
  expect(isToolArtifact({ ...good, note: 'é'.repeat(76) })).toBe(false)
  expect(isToolArtifact({ ...good, note: 'é'.repeat(75) })).toBe(true)
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE courses(id TEXT PRIMARY KEY)')
  db.prepare('INSERT INTO courses VALUES(?)').run('course-1')
  expect(profileLinks(db, good)).toEqual(good)
  expect(profileLinks(db, { ...good, scope: 'course-1' })).toEqual({ ...good, scope: 'course-1' })
  expect(() => profileLinks(db, { ...good, scope: 'missing' })).toThrow()
})

test('attached notebook pages ride one typed send with page ids; marks persist; toggle-off resends nothing', async () => {
  const seen: { images?: unknown; notebook?: unknown; ids?: unknown }[] = []
  const run: typeof tutor = async (
    _,
    _chat,
    _signal,
    emit,
    _summary,
    _onVisual,
    toolKit,
    images,
    notebook,
    ids,
  ) => {
    seen.push({ images, notebook, ids })
    if (images?.length) {
      toolKit!.onArtifact?.({
        type: 'marks',
        pageId: ids![0] as string,
        marks: [{ kind: 'hint', box: [0.1, 0.1, 0.4, 0.3], text: 'look here' }],
      })
    }
    emit('ok')
  }
  const a = setup(run, mkdtempSync(join(tmpdir(), 'turns-')), {
    contextWindow: 32000,
    maxTokens: 4096,
    input: ['text', 'image'],
  })
  await a.post('blocks', initial)
  mkdirSync(join(a.dir, 'files'), { recursive: true })
  writeFileSync(join(a.dir, 'files', 'pagefile1'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
  const db = a.store.db
  db.prepare("INSERT INTO courses(id,title) VALUES('nb','Notebook captures')").run()
  db.prepare(
    "INSERT INTO files(id,courseId,name,kind,role,status,hash,storageKey,createdAt) VALUES('pagefile1','nb','p.3 ask','image','material','ready','h','pagefile1',1)",
  ).run()
  db.prepare("INSERT INTO pages(fileId,number,text) VALUES('pagefile1',1,'')").run()
  db.prepare(
    `INSERT INTO relay_receipts(room,deliveryId,captureId,payloadType,fileId,state,targetBlockId,noteName,pageKey,pageNum,queuedMs,attempt,createdAt,updatedAt)
     VALUES('r','d1','c1','ask','pagefile1','staged','b','Algebra.note','k1',3,0,1,1,1)`,
  ).run()
  let rev = 0
  const send = async (turnId: string, attach: boolean) => {
    if (turnId !== 'armed-1') {
      const pr = await a.app.inject({
        method: 'PATCH',
        url: '/api/blocks/b',
        payload: { action: 'edit', revision: rev, draft: ' x ' },
      })
      expect(pr.statusCode).toBe(200)
      rev = pr.json().revision
    }
    const res = await a.app.inject({
      method: 'POST',
      url: '/api/chat',
      headers: { 'x-manta-attachments': attach ? '1' : '0' },
      payload: { ...request, turnId, revision: rev },
    })
    rev += 1
    return res
  }
  const r1 = await send('armed-1', true)
  expect(r1.statusCode).toBe(200)
  expect(seen[0].notebook).toBe(true)
  expect(seen[0].ids).toEqual(['pagefile1'])
  expect(seen[0].images).toHaveLength(1)
  expect((seen[0].images as { mimeType: string }[])[0].mimeType).toBe('image/png')
  const ws = await a.workspace()
  const turn = ws.turns.find((t: { id: string }) => t.id === 'armed-1')
  expect(turn.attachments).toEqual([
    { fileId: 'pagefile1', bbox: null, noteName: 'Algebra.note', pageNum: 3 },
  ])
  expect(turn.artifacts).toEqual([
    {
      type: 'marks',
      pageId: 'pagefile1',
      marks: [{ kind: 'hint', box: [0.1, 0.1, 0.4, 0.3], text: 'look here' }],
    },
  ])
  const receipt = db.prepare('SELECT state,turnId FROM relay_receipts').get() as {
    state: string
    turnId: string
  }
  expect(receipt.state).toBe('submitted')
  expect(receipt.turnId).toBe('armed-1')
  const r2 = await send('armed-2', true)
  expect(r2.statusCode).toBe(200)
  expect(seen[1].images ?? []).toHaveLength(0)
  const r3 = await send('armed-3', false)
  expect(r3.statusCode).toBe(200)
  expect(seen[2].images ?? []).toHaveLength(0)
})

test('history records executed annotation and task-offer events for later turns', async () => {
  let secondChat: { messages: { role: string; text?: string }[] } | undefined
  const run: typeof tutor = async (_m, chat, _s, emit, _summary, _visual, kit) => {
    const last = chat.messages.at(-1)?.text
    if (last === 'first') {
      kit?.onArtifact?.({
        type: 'marks',
        pageId: 'p1',
        marks: [{ kind: 'key', box: [0.1, 0.1, 0.2, 0.2], text: 'note' }],
      })
      kit?.onArtifact?.({ type: 'task-offer', tasks: [{ title: 'Task' }] })
      emit('Annotated and offered.')
      return
    }
    secondChat = chat
    emit('hi')
  }
  const a = setup(run)
  const created = await a.post('blocks', { ...initial, draft: 'first' })
  expect(created.statusCode, created.body).toBe(200)
  const first = await a.app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: { ...request, turnId: 't1', revision: 0, text: 'first' },
  })
  expect(first.statusCode, first.body).toBe(200)
  const edited = await a.app.inject({
    method: 'PATCH',
    url: '/api/blocks/b',
    payload: { revision: 1, action: 'edit', draft: 'second' },
  })
  expect(edited.statusCode, edited.body).toBe(200)
  const second = await a.app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      ...request,
      turnId: 't2',
      revision: 2,
      text: 'second',
    },
  })
  expect(second.statusCode, second.body).toBe(200)
  const history = secondChat!.messages.map((m) => m.text ?? '').join('\n')
  expect(history).toContain('[Manta event record: the annotate tool succeeded')
  expect(history).toContain('page(s) p1')
  expect(history).toContain('do not deny them')
  expect(history).toContain('[Manta event record: offer_task showed a proposal card with 1 task(s)')
})

test('scratch images forward to the tutor without notebook guidance; assistance flag sets once', async () => {
  const seen: { images?: unknown; notebook?: unknown }[] = []
  const run: typeof tutor = async (
    _,
    chat,
    _signal,
    emit,
    _summary,
    _onVisual,
    _toolKit,
    images,
    notebook,
  ) => {
    if (chat.scratch) seen.push({ images, notebook })
    emit('side')
  }
  const a = setup(run)
  await a.post('blocks', initial)
  const scratchChat = {
    provider: 'openrouter',
    model: 'test',
    effort: 'low',
    topic: 'Study',
    scratch: true,
    messages: [{ role: 'user', text: 'side question' }],
  }
  const res = await a.app.inject({
    method: 'POST',
    url: '/api/scratch',
    headers: {
      'x-manta-images': JSON.stringify([
        {
          type: 'image',
          data: Buffer.from([0x89, 0x50]).toString('base64'),
          mimeType: 'image/png',
        },
      ]),
    },
    payload: scratchChat,
  })
  expect(res.statusCode).toBe(200)
  expect(seen[0].notebook).toBeUndefined()
  expect(seen[0].images).toHaveLength(1)
  const flagged = await a.app.inject({
    method: 'POST',
    url: '/api/blocks/b/assistance',
    payload: {},
  })
  expect(flagged.statusCode).toBe(200)
  expect(flagged.json().assistanceUsed).toBe(1)
  const ws = await a.workspace()
  expect(ws.active.assistanceUsed).toBe(1)
})
