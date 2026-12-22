import Fastify from 'fastify'
import { test, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerLibrary } from '../../src/server/library.ts'
import { assessmentFor } from '../../src/server/assessment.ts'
import { allSchedules } from '../../src/server/reviews.ts'
import { planGuard } from '../../src/server/semester.ts'
import { makePlanningTools } from '../../src/server/planning-tools.ts'
import { buildSemesterDossier } from '../../src/server/dossier.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
})
function setup(dir = mkdtempSync(join(tmpdir(), 'manta-evidence-')),clock = Date.now) {
  const app = Fastify(),
    store = registerStudy(app, dir,clock)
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
test.each(['identical','disputed','pending'])('S2 stored statement retrieval: %s', async branch => {
  let day=5
  const clock=()=>new Date(2027,0,day,12).getTime()
  const {api,store,app}=setup(undefined,clock)
  const {db}=store
  await api('courses',{id:'analysis',title:'Analysis'})
  const path='courses/analysis/curriculum'
  const outline=await api(path,{revision:(await api(path)).revision,key:'outline',changes:[{op:'add',title:'Continuity'}]})
  const criterion='One radius for every pair of points at each tolerance.'
  const state=await api(path,{revision:outline.revision,key:'skill',changes:[{op:'skill',id:outline.topics[0].id,
    skill:{kind:'definition',title:'Uniform continuity',action:'State the definition',countsWhen:criterion}}]})
  const id=state.skills[0].id
  const dossier=()=>buildSemesterDossier(db,clock(),{availableMinutes:45})
  expect(dossier()).toContain(id)
  const tool=makePlanningTools(db,clock)[0]
  const data=await tool.execute('coverage',{courseId:'analysis'})
  expect(JSON.parse((data.content[0] as {text:string}).text).courses[0].priorityTargets[0]).toMatchObject({targetId:id,countsWhen:criterion})
  const original='State uniform continuity from memory, including all conditions.'
  async function dispute(){
    const observationId=db.prepare("SELECT id FROM observations WHERE sourceRef='turn:turn-6'").get()!.id
    await api('attempts/turn-6/override',{observationId,outcome:'unclear',reason:'Disputed aid'})
  }
  async function attempt(problem:string){
    const turnId=`turn-${day}`,blockId=`block-${day}`
    const card={type:'study-card' as const,kind:'check' as const,courseId:'analysis',topic:problem,targetIds:[id]}
    expect(planGuard(db,clock,45).check(card)).toEqual(card)
    const text='For f:D→R, D⊆R, for every ε>0 there exists δ>0 such that for all x,y in D, |x-y|<δ implies |f(x)-f(y)|<ε.'
    const {active}=await api('workspace')
    await api('blocks',{...block,id:blockId,draft:text,problem,cardKind:card.kind,parent:active?.id??null,parentRevision:active?.revision??null,targetIds:card.targetIds})
    store.begin({...send,blockId,turnId,text})
    if(day===7 && branch==='pending') await dispute()
    const grade=assessmentFor(db,turnId)!
    await grade.tool.execute('grade',{observations:[{targetId:id,sourceRef:`turn:${turnId}`,outcome:'correct',help:'independent',reason:'Correct dependencies',audit:{domain:'met',hypotheses:'met',quantifiers:'met',conclusion:'met',edgeCase:'na'}}]})
    store.finish(turnId,'complete','Correct',undefined,undefined,grade.commit)
    expect(db.prepare('SELECT promptAsShown FROM attempts WHERE id=?').get(turnId)?.promptAsShown).toBe(problem)
    const done=await app.inject({method:'PATCH',url:`/api/blocks/${blockId}`,payload:{action:'finish',revision:1}})
    expect(done.statusCode,done.body).toBe(200)
  }
  await attempt(original)
  day=6
  expect(allSchedules(db,clock()).get(id)?.dueKey).toBe('2027-01-06')
  expect(dossier()).toContain('Due recall')
  await attempt(branch==='identical'?original:'Give the full definition of uniform continuity.')
  if(branch!=='identical'){
    expect(allSchedules(db,clock()).get(id)?.dueKey).toBe('2027-01-09')
    day=7
    await attempt('Reconstruct the definition of uniform continuity from memory.')
    day=8
    if(branch==='disputed') await dispute()
  }
  const restored=setup(undefined,clock)
  await restored.api('import',await api('export'))
  const schedule=allSchedules(db,clock()).get(id)
  expect(allSchedules(restored.store.db,clock()).get(id)).toEqual(schedule)
  expect(schedule?.dueKey).toBe(branch==='identical'?'2027-01-09':'2027-01-06')
  expect(schedule?.advances).toBe(branch==='identical'?2:1)
  expect(schedule?.retainedDays).toBe(branch==='identical'?1:undefined)
})
test('linked past exam evidence freezes at presentation, survives restore and respects disputes', async () => {
  const { api, app, store } = setup()
  await api('courses', { id: 'math', title: 'Math' })
  const problem = 'Factor the quadratic polynomial x^2 - 9.'
  const file = (
    await app.inject({
      method: 'POST',
      url: '/api/courses/math/files?name=exam.txt',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from(problem),
    })
  ).json()
  const classify = (professor: string) =>
    api(`files/${file.id}/source`, { action: 'classify', role: 'past_exam', professor })
  await classify('same')
  const t = await api('targets', { ...target, sourceFileId: file.id, sourcePage: 1 })
  const other = await api('targets', { ...target, title: 'Unlinked', courseId: 'math' })
  await api('blocks', {
    ...block,
    problem,
    cardKind: 'problem',
    difficulty: 'exam',
    parent: null,
    parentRevision: null,
    targetIds: [t.id, other.id],
  })
  await classify('other')
  store.begin(send)
  const grader = assessmentFor(store.db, 'one')!
  await grader.tool.execute('finding', {
    observations: [t, other].map((x) => ({
      targetId: x.id,
      sourceRef: 'turn:one',
      outcome: 'correct',
      help: 'independent',
      reason: 'shown',
    })),
  })
  store.finish('one', 'complete', 'ok', undefined, undefined, grader.commit)
  const path = 'courses/math/readiness'
  expect(await api(path)).toMatchObject({ once: 1, unknown: 1, ready: 0, total: 2 })
  const restored = setup()
  await restored.api('import', await api('export'))
  expect(await restored.api(path)).toEqual(await api(path))
  const row = (await api('coverage?courseId=math')).find((x: any) => x.id === t.id)
  expect(row.schedule.readiness.lastExam).toMatchObject({
    file: file.id,
    page: 1,
    attemptId: 'one',
  })
  const observationId = store.db
    .prepare('SELECT id FROM observations WHERE targetId=?')
    .get(t.id)!.id
  await api('attempts/one/override', {
    observationId,
    outcome: 'unclear',
    reason: 'Not my own solution',
  })
  expect(await api(path)).toMatchObject({ once: 0, unknown: 2, ready: 0, total: 2 })
})
test('upgrade v7 with a saved draft, reject invalid targets and preserve work before dispatch', async () => {
  const old = setup()
  await old.api('blocks', block)
  old.store.db.exec(
    'DROP TABLE observations; DROP TABLE assessments; DROP TABLE attempt_work; DROP TABLE attempts; DROP TABLE targets; DROP TABLE assistance_events; PRAGMA user_version=7',
  )
  await old.app.close()
  const { store, api } = setup(old.dir)
  expect(store.db.prepare('PRAGMA user_version').get()?.user_version).toBe(26)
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
test('mixed cold recall: omitted target and missing hypotheses cannot earn credit',async()=>{
 const {api,store}=setup()
 const ids=[]
 for(const title of ['A','B','C'])ids.push((await api('targets',{...target,kind:'theorem',title})).id)
 await api('blocks',{...block,cardKind:'check',parent:null,parentRevision:null,targetIds:ids})
 store.begin(send)
 const grade=assessmentFor(store.db,'one')!
 await grade.tool.execute('recall',{observations:ids.slice(0,2).map((targetId,i)=>({targetId,sourceRef:'turn:one',outcome:'correct',help:'independent',reason:'shown',audit:{domain:'met',hypotheses:i?'missing':'met',quantifiers:'met',conclusion:'met',edgeCase:'na'}}))})
 store.finish('one','complete','feedback',undefined,undefined,grade.commit)
 expect(store.db.prepare('SELECT outcome FROM observations ORDER BY rowid').all().map(x=>x.outcome)).toEqual(['correct','unclear','unclear'])
})
