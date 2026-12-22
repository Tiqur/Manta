import Fastify from 'fastify'
import { test, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerLibrary } from '../../src/server/library.ts'
import { makePlanningTools } from '../../src/server/planning-tools.ts'
import { buildSemesterDossier } from '../../src/server/dossier.ts'
import { computeOutcomes, type OutcomeEvent } from '../../src/server/outcomes.ts'
import { exerciseKey } from '../../src/server/difficulty.ts'
import {fitSemester,planGuard} from '../../src/server/semester.ts'
import { targetBucket } from '../../src/shared/evidence.ts'
import { blankEvent, type Plan } from '../../src/shared/course-plan.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
})

const at = (day: number, hour = 10, minute = 0) =>
  new Date(2026, 0, day, hour, minute).getTime()

function setup(now = at(21, 12)) {
  const dir = mkdtempSync(join(tmpdir(), 'manta-readiness-'))
  const app = Fastify()
  const store = registerStudy(app, dir, () => now)
  registerLibrary(app, dir, store)
  cleanup.push(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  async function api(url: string, payload?: object, method?: string) {
    const reqMethod = method ?? (payload === undefined ? 'GET' : 'POST')
    const res = await app.inject({
      url: '/api/' + url,
      method: reqMethod,
      ...(payload === undefined ? {} : { payload: payload as never }),
    })
    expect(res.statusCode, res.body).toBeLessThan(300)
    return res.body ? res.json() : undefined
  }
  return { app, store, dir, api, now }
}

const baseTarget = {
  action: 'Solve independently',
  countsWhen: 'Independent written work',
}

let seq = 0
function seedAttempt(
  store: ReturnType<typeof setup>['store'],
  opts: {
    targetId: string
    task: string
    submittedAt: number
    outcome?: string
    help?: string
    failureMode?: string | null
    level?: 'foundational' | 'standard' | 'exam'
    production?: boolean
    title?: string
  },
) {
  const db = store.db
  const n = ++seq
  const attemptId = `turn-${n}`
  const blockId = `block-${n}`
  db.prepare(
    `INSERT OR IGNORE INTO blocks(id,title,mode,problem,draft,status,elapsedMs,updatedAt,creationHash)
     VALUES('parent','Study chat','learn','','','paused',0,?, 'parent')`,
  ).run(opts.submittedAt)
  db.prepare(
    `INSERT INTO blocks(id,title,mode,problem,draft,status,elapsedMs,updatedAt,creationHash)
     VALUES(?,?,?,?,?,'paused',0,?,?)`,
  ).run(
    blockId,
    opts.title ?? `Block ${n}`,
    'practice',
    opts.task,
    '',
    opts.submittedAt,
    blockId,
  )
  db.prepare(
    "INSERT INTO study_cards(blockId,parentId,afterOrdinal,kind) VALUES(?, 'parent', 0, 'problem')",
  ).run(blockId)
  db.prepare('INSERT INTO card_links(blockId,courseId,targetIds) VALUES(?,?,?)').run(
    blockId,
    (db.prepare('SELECT courseId FROM targets WHERE id=?').get(opts.targetId) as {
      courseId: string | null
    }).courseId,
    JSON.stringify([opts.targetId]),
  )
  const level = opts.level ?? 'exam'
  db.prepare('INSERT INTO card_basis(blockId,intent,statement,bases) VALUES(?,?,?,?)').run(
    blockId,
    level,
    opts.task,
    JSON.stringify({
      [opts.targetId]: {
        file: 'book',
        page: 1,
        key: exerciseKey(opts.task),
        level,
        production: opts.production ?? true,
      },
    }),
  )
  const turnId = `turn-${n}`
  db.prepare(
    `INSERT INTO turns(id,blockId,ordinal,userText,intent,status,createdAt)
     VALUES(?,?,1,'work','message','complete',?)`,
  ).run(turnId, blockId, opts.submittedAt)
  db.prepare(
    `INSERT INTO attempts(id,blockId,promptAsShown,intended,submittedAt,mode,assessmentStatus)
     VALUES(?,?,?,?,?,'practice','assessed')`,
  ).run(attemptId, blockId, opts.task, JSON.stringify([opts.targetId]), opts.submittedAt)
  db.prepare(
    "INSERT INTO attempt_work(turnId,attemptId,revision,files) VALUES(?,?,0,'[]')",
  ).run(turnId, attemptId)
  const assessmentId = `assess-${n}`
  db.prepare(
    `INSERT INTO assessments(id,attemptId,source,effective,supersedesId,note,createdAt)
     VALUES(?,?,'tutor',1,NULL,NULL,?)`,
  ).run(assessmentId, attemptId, opts.submittedAt)
  const observationId = `obs-${n}`
  db.prepare(
    `INSERT INTO observations(id,attemptId,assessmentId,targetId,revision,sourceRef,outcome,help,failureMode,reason,createdAt)
     VALUES(?,?,?,?,0,?,?,?,?,?,?)`,
  ).run(
    observationId,
    attemptId,
    assessmentId,
    opts.targetId,
    `turn:${turnId}`,
    opts.outcome ?? 'correct',
    opts.help ?? 'independent',
    opts.failureMode ?? null,
    'Recorded for readiness test',
    opts.submittedAt,
  )
  return { attemptId, blockId, observationId, assessmentId }
}

test('shared section scope survives replay, stale Undo, chapter exclusion and archive',async()=>{
  const {api,app}=setup()
  await api('courses',{id:'ra',title:'Real Analysis II'})
  const path='courses/ra/curriculum'
  const target=await api('targets',{...baseTarget,courseId:'ra',kind:'proof',title:'Uniform limit'})
  let state=await api(path)
  const write=async(key:string,...changes:object[])=>state=await api(path,{revision:state.revision,key,changes})
  await write('add',{op:'add',title:'Chapter 4'})
  const parent=state.topics[0].id
  await write('children',...['4.1','4.2'].map(title=>({op:'add',title,parent})))
  const [,a,b]=state.topics
  await write('link',...[a,b].map(t=>({op:'link',id:t.id,target:target.id})))
  const change={revision:state.revision,key:'exclude',changes:[{op:'edit',id:b.id,scope:'excluded'}]}
  state=await api(path,change)
  expect(await api(path,change)).toEqual(state)
  expect((await api('courses/ra/readiness')).total).toBe(1)
  await write('parent',{op:'edit',id:parent,scope:'excluded'})
  expect((await api('courses/ra/readiness')).total).toBe(0)
  expect((await app.inject({url:'/api/'+path,method:'POST',payload:{key:'stale',revision:state.revision,changes:[{op:'undo',key:'exclude'}]}})).statusCode).toBe(409)
  await write('undo',{op:'undo',key:'parent'})
  const other=setup()
  await other.api('import',await api('export'))
  expect((await other.api(path)).topics.slice(1)).toMatchObject([{targets:[target.id],effective:'included'},{targets:[target.id],effective:'excluded'}])
  expect((await other.api('courses/ra/readiness')).total).toBe(1)
})

test('semester time boxes reserve breaks, split attention, defer work and name unknown capacity',()=>{
  const item=(courseId:string,minutes:number)=>({id:courseId,courseId,title:'Practice',why:'Due',minutes,priority:1})
  const groups=[[item('ra',15),item('ra',30),item('ra',15)],[item('la',15)]]
  const plan=fitSemester(groups,90)
  expect(plan.minutes).toBe(85)
  expect(plan.selected[1].courseId).toBe('la')
  expect(plan.shortfall).toBeNull()
  expect(fitSemester(groups,25)).toMatchObject({minutes:15,unpriced:4,deferred:[{courseId:'la'},{courseId:'ra'},{courseId:'ra'}]})
  expect(fitSemester([[{...item('a',1500),range:{low:1500,high:1600}}]],90,720).shortfall).toBeGreaterThanOrEqual(780)
})

test('week six: deadlines compete with unmapped sections; scope follows rename through import',async()=>{
  const {api,now,store}=setup(at(20,12))
  for(const id of ['ra','la']){
    await api('courses',{id,title:id==='ra'?'Real Analysis II':'Linear Algebra'})
    const path=`courses/${id}/curriculum`
    const titles=id==='ra'?['Cauchy','Uniform convergence','Chapter 6','Late untouched section']:['Eigenvalues']
    const state=await api(path,{revision:(await api(path)).revision,key:'outline',changes:titles.map(title=>({op:'add',title}))})
    const changes=state.topics.slice(0,id==='ra'?3:1).map((t:{id:string;title:string})=>({op:'skill',id:t.id,skill:{kind:'proof',title:t.title+' proof'}}))
    await api(path,{revision:state.revision,key:'detail',changes})
    const snapshot=await api(`courses/${id}/plan`)
    const event={...blankEvent(),scope:'selected',sections:[state.topics[id==='ra'?1:0].id],title:id==='ra'?'Uniform assignment':'Algebra quiz',kind:id==='ra'?'homework':'quiz',date:id==='ra'?'2026-01-23':'2026-01-22'}
    await api(`courses/${id}/plan`,{revision:snapshot.revision,plan:{...snapshot.plan,events:[event]},targets:[]})
  }
  const path='courses/ra/curriculum'
  const before=await api(path)
  const [cauchy,uniform,skip]=before.topics
  seedAttempt(store,{targetId:cauchy.targets[0],task:'Cauchy proof 1',submittedAt:at(12)})
  const after=await api(path,{revision:before.revision,key:'week6',changes:[{op:'edit',id:skip.id,scope:'excluded'},{op:'edit',id:uniform.id,title:'Uniform limit theorem',pace:'through'},{op:'add',parent:uniform.id,title:'Arzelà–Ascoli'}]})
  expect((await api('courses/ra/readiness')).gaps.titles).toEqual(['Late untouched section','Arzelà–Ascoli'])
  expect(after.recommendations.map((r:{id:string})=>r.id)).not.toContain(skip.id)
  expect(after.recommendations).toEqual(expect.arrayContaining([expect.objectContaining({id:uniform.id,why:expect.stringContaining('Uniform assignment')}),expect.objectContaining({id:cauchy.id,why:expect.stringContaining('Due recall')})]))
  const dossier=buildSemesterDossier(store.db,now,{availableMinutes:90})
  for(const fact of ['Algebra quiz','Uniform assignment','Late untouched section','Arzelà–Ascoli'])expect(dossier).toContain(fact)
  const guard=planGuard(store.db,()=>now,25)
  const lesson={type:'study-card' as const,kind:'lesson' as const,courseId:'ra',topic:'Outline only'}
  const scopeGuard=planGuard(store.db,()=>now,90)
  expect(scopeGuard.check(lesson)).toBeUndefined()
  expect(scopeGuard.check({...lesson,sectionId:skip.id})).toBeUndefined()
  expect(scopeGuard.check({...lesson,targetIds:[(await api('courses/la/curriculum')).skills[0].id]})).toBeUndefined()
  expect(scopeGuard.check({...lesson,sectionId:before.topics[3].id})).toBeTruthy()
  const offer=guard.check({type:'task-offer',tasks:[cauchy,cauchy,uniform,skip].map(t=>({title:t.title,targetId:t.targets[0]}))})
  expect(offer).toMatchObject({tasks:[{targetId:cauchy.targets[0]}]});expect(guard.omitted).toBe(3)
  const restored=setup(now)
  await restored.api('import',await api('export'))
  expect((await restored.api(path)).topics).toEqual(after.topics)
  expect((await restored.api('courses/ra/readiness')).milestones[0].counts.total).toBe(1)
  expect((await restored.api(path)).history[0].canUndo).toBe(true)
})

test('assessment pacing respects shared scope, exclusions, weight, rollover and partial lessons', async () => {
  const {api,store,now}=setup(at(20))
  await api('courses',{id:'alg',title:'Algebra'})
  const path='courses/alg/curriculum'
  const outline=await api(path,{revision:(await api(path)).revision,key:'outline',
    changes:['Sets','Relations','Operations'].map(title=>({op:'add',title}))})
  const changes=outline.topics.map((t:{id:string;title:string})=>({op:'skill',id:t.id,skill:{kind:'proof',title:t.title+' proof'}}))
  const state=await api(path,{revision:outline.revision,key:'detail',changes})
  const [a,b,c]=state.topics.map((t:{targets:string[]})=>t.targets[0])
  const mid={...blankEvent(),scope:'selected',targets:[a,b],title:'Midterm',kind:'midterm',weight:30,date:'2026-01-25'}
  const final={...mid,scope:'cumulative',targets:[],exclude:[a],title:'Final',kind:'final',weight:60,date:'2026-03-25'}
  const other={...mid,targets:[c],title:'Other',weight:10}
  const set=async (events:object[])=>{
    const snap=await api('courses/alg/plan')
    await api('courses/alg/plan',{revision:snap.revision,plan:{...snap.plan,events},targets:[]})
    return api(path)
  }
  const plan=await set([mid,final,other,{...other,title:'Unknown',scope:'unknown',weight:100}])
  expect(plan.recommendations.map((r:{target:string})=>r.target)).toEqual([b,a,c])
  expect(plan.recommendations[0].why).toMatch(/Midterm.*Final/)
  expect(plan.recommendations[1].why).not.toContain('Final')
  expect(plan.assessmentPace[0].detail).toContain('2/2 need first pass or repair')
  expect(plan.assessmentPace[2].detail).toContain('scope unknown')
  const dossier=buildSemesterDossier(store.db,now,{availableMinutes:45,capacity:60})
  // Three unique skills, two shared, 20+10 min each and three 5-min breaks.
  expect(dossier).toContain('shared work once): 105 min')
  expect(dossier).toContain('estimated 45 min short')
  const fit=fitSemester([plan.recommendations],15)
  expect(fit).toMatchObject({selected:[],intro:{target:b},minutes:15})
  const guard=planGuard(store.db,()=>now,15)
  const task={title:'Introduction',targetId:b}
  expect(guard.check({type:'task-offer',tasks:[{...task,mode:'practice'}]})).toBeUndefined()
  expect(guard.check({type:'task-offer',tasks:[{...task,mode:'first-pass'}]})).toBeTruthy()
  const card={type:'study-card' as const,courseId:'alg',targetIds:[b],topic:'Relations'}
  expect(guard.check({...card,kind:'problem'})).toBeUndefined()
  expect(guard.check({...card,kind:'lesson'})).toBeTruthy()
  expect((await api('courses/alg/readiness')).untested).toBe(3)
  const shifted=await set([{...mid,date:'2026-01-19'},final,{...other,archived:true}])
  expect(shifted.assessmentPace).toHaveLength(1)
  expect(shifted.recommendations.at(-1).target).toBe(a)
  expect(shifted.recommendations[0].why).not.toContain('Midterm')
  const heavier=await set([mid,{...other,weight:90}])
  expect(heavier.recommendations[0].target).toBe(c)
})

test('target bucket mapping is explicit', () => {
  expect(targetBucket('definition')).toBe('theory')
  expect(targetBucket('theorem')).toBe('theory')
  expect(targetBucket('proof')).toBe('theory')
  expect(targetBucket('connection')).toBe('theory')
  expect(targetBucket('procedure')).toBe('computation')
  expect(targetBucket('problem_family')).toBe('computation')
})

test('v21 databases upgrade to v22 with exclusion and section ordering columns', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'manta-v21-'))
  let app = Fastify()
  let store = registerStudy(app, dir)
  registerLibrary(app, dir, store)
  const create = async (url: string, payload: object) => {
    const res = await app.inject({ url: '/api/' + url, method: 'POST', payload })
    expect(res.statusCode, res.body).toBe(200)
    return res.json()
  }
  await create('courses', { id: 'old', title: 'Old Course' })
  const target = (await create('targets', {
    ...baseTarget,
    courseId: 'old',
    kind: 'procedure',
    title: 'Old target',
    section: 'Chapter 1',
    subsection: '1.1',
    sortOrder: 4,
  })) as { id: string }
  store.db.exec(
    'DROP VIEW scoped_targets; DROP VIEW scoped_sections; ALTER TABLE targets DROP COLUMN excluded; ALTER TABLE section_targets DROP COLUMN subsection; ALTER TABLE section_targets DROP COLUMN sortOrder; PRAGMA user_version=21',
  )
  await app.close()

  app = Fastify()
  store = registerStudy(app, dir)
  registerLibrary(app, dir, store)
  cleanup.push(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  expect(store.db.prepare('PRAGMA user_version').get()?.user_version).toBe(26)
  expect(
    (store.db.prepare('PRAGMA table_info(targets)').all() as { name: string }[]).some(
      (column) => column.name === 'excluded',
    ),
  ).toBe(true)
  const sectionColumns = (
    store.db.prepare('PRAGMA table_info(section_targets)').all() as { name: string }[]
  ).map((column) => column.name)
  expect(sectionColumns).toEqual(expect.arrayContaining(['subsection', 'sortOrder']))
  expect(
    store.db.prepare('SELECT subsection,sortOrder FROM section_targets WHERE targetId=?').get(target.id),
  ).toEqual({ subsection: null, sortOrder: null })
  const readinessRes = await app.inject({ url: '/api/courses/old/readiness', method: 'GET' })
  expect(readinessRes.statusCode, readinessRes.body).toBe(200)
  expect(readinessRes.json()).toMatchObject({
    total: 1,
    excluded: 0,
    sections: [{ section: 'Chapter 1', subsections: [{ subsection: 'General' }] }],
  })
})

test('course readiness reconciles chapters, subsections, theory split, exclusion, unknown and milestones', async () => {
  const ctx = setup(at(21, 12))
  await ctx.api('courses', { id: 'mix', title: 'Mixed Course' })
  const makeTarget = async (body: Record<string, unknown>) =>
    ctx.api('targets', { ...baseTarget, courseId: 'mix', ...body }) as Promise<{ id: string }>
  const definition = await makeTarget({
    kind: 'definition',
    title: 'Eigenvalue definition',
    section: 'Chapter 1',
    subsection: '1.1 Basics',
    sortOrder: 3,
  })
  const proof = await makeTarget({
    kind: 'proof',
    title: 'Diagonalizability proof',
    section: 'Chapter 1',
    subsection: '1.2 Proofs',
    sortOrder: 2,
  })
  const unknownTheorem = await makeTarget({
    kind: 'theorem',
    title: 'Unknown theorem',
    section: 'Chapter 1',
    subsection: '1.1 Basics',
    sortOrder: 3,
  })
  const procedure = await makeTarget({
    kind: 'procedure',
    title: 'Gaussian elimination',
    section: 'Chapter 2',
    subsection: '2.1 Methods',
    sortOrder: 1,
  })
  const problemFamily = await makeTarget({
    kind: 'problem_family',
    title: 'Matrix powers',
    section: 'Chapter 2',
    subsection: '2.1 Methods',
    sortOrder: 1,
  })
  const excluded = await makeTarget({
    kind: 'proof',
    title: 'Ignore me',
    section: 'Chapter 0',
    sortOrder: 0,
  })
  await ctx.api(`targets/${excluded.id}/exclude`, { excluded: true })

  // Two separate exam-level successes: first Jan 1, delayed due check Jan 20
  // (19 days retained -> heatmap level 4).
  seedAttempt(ctx.store, {
    targetId: procedure.id,
    task: 'Question 1: row reduce a 3x3 matrix',
    submittedAt: at(1),
  })
  seedAttempt(ctx.store, {
    targetId: procedure.id,
    task: 'Question 2: solve a linear system by elimination',
    submittedAt: at(20),
  })
  // One miss: balanced? weak band, heatmap level 1.
  seedAttempt(ctx.store, {
    targetId: proof.id,
    task: 'Question 1: prove diagonalizability criterion',
    submittedAt: at(19),
    outcome: 'missed',
    failureMode: 'proof_gap',
  })

  // Milestone scope data stored with the existing calendar plan.
  ctx.store.db.exec(
    'CREATE TABLE IF NOT EXISTS course_plans(courseId TEXT PRIMARY KEY REFERENCES courses(id),data TEXT NOT NULL)',
  )
  const plan: Plan = {
    notes: '',
    brief: '',
    style: '',
    refs: [],
    stamp: 'test',
    events: [
      { ...blankEvent(), title: 'Final', date: '2026-01-24', kind: 'final', scope: 'cumulative' },
      {
        ...blankEvent(),
        title: 'Chapter 2 quiz',
        date: '2026-01-26',
        kind: 'quiz',
        scope: 'selected',
        sections: ['Chapter 2'],
        exclude: [procedure.id],
      },
      {
        ...blankEvent(),
        title: 'Unknown scope exam',
        date: '2026-01-27',
        kind: 'midterm',
        scope: 'unknown',
      },
    ],
  }
  ctx.store.db
    .prepare('INSERT INTO course_plans VALUES(?,?)')
    .run('mix', JSON.stringify(plan))

  const readiness = await ctx.api('courses/mix/readiness')
  expect(readiness).toMatchObject({
    total: 5,
    ready: 1,
    examReady: 1,
    unknown: 3,
    weak: 1,
    due: 1,
    overdue: 1,
    excluded: 1,
    imbalance: 'theory',
    theory: { total: 3, ready: 0 },
    computation: { total: 2, ready: 1 },
  })
  expect(readiness.excludedTargets).toEqual([
    { id: excluded.id, title: 'Ignore me', kind: 'proof', section: 'Chapter 0' },
  ])
  expect(readiness.sections.map((section: { section: string }) => section.section)).toEqual([
    'Chapter 2',
    'Chapter 1',
  ])
  const ch1 = readiness.sections[1]
  expect(ch1.subsections.map((sub: { subsection: string }) => sub.subsection)).toEqual([
    '1.2 Proofs',
    '1.1 Basics',
  ])
  expect(ch1.byKind.definition.total).toBe(1)
  expect(ch1.byKind.theorem.total).toBe(1)
  expect(ch1.byKind.proof.total).toBe(1)
  expect(ch1.counts.total).toBe(3)
  expect(readiness.sections.reduce((sum: number, s: { counts: { total: number } }) => sum + s.counts.total, 0)).toBe(5)
  const ch2 = readiness.sections[0]
  expect(ch2.byKind.procedure.total).toBe(1)
  expect(ch2.byKind.problem_family.total).toBe(1)
  const allTargets = readiness.sections.flatMap((s: { subsections: { targets: { id: string; readinessLevel: number; readinessLabel: string; bucket: string }[] }[] }) =>
    s.subsections.flatMap((sub) => sub.targets),
  )
  const byId = new Map(allTargets.map((t: { id: string }) => [t.id, t]))
  expect(byId.get(procedure.id)).toMatchObject({
    readinessLevel: 4,
    readinessLabel: 'Delayed',
    bucket: 'computation',
    maxIndependentDifficulty: 'exam',
  })
  expect(byId.get(proof.id)).toMatchObject({ readinessLevel: 1, readinessLabel: 'Weak' })
  expect(byId.get(definition.id)).toMatchObject({
    readinessLevel: 0,
    readinessLabel: 'Untested',
    bucket: 'theory',
  })
  expect(byId.has(excluded.id)).toBe(false)

  // Milestones reconcile with the same counts, and unknown scope stays unknown.
  expect(readiness.milestones).toHaveLength(3)
  expect(readiness.milestones[0]).toMatchObject({
    title: 'Final',
    scope: 'cumulative',
    counts: { total: 5, ready: 1 },
    theory: { total: 3, ready: 0 },
    computation: { total: 2, ready: 1 },
    imbalance: 'theory',
  })
  expect(readiness.milestones[1]).toMatchObject({
    title: 'Chapter 2 quiz',
    scope: 'selected',
    counts: { total: 1, ready: 0 },
  })
  expect(readiness.milestones[2]).toMatchObject({ title: 'Unknown scope exam', counts: null })

  // Same projection feeds planning tools and the dossier.
  const tool = makePlanningTools(ctx.store.db, () => ctx.now).find(
    (candidate) => candidate.name === 'list_course_coverage',
  )!
  const toolResult = (await tool.execute('t', { courseId: 'mix' })) as {
    content: { text: string }[]
  }
  const parsed = JSON.parse(toolResult.content[0].text)
  const course = parsed.courses[0]
  expect(course).toMatchObject({
    totalTargets: 5,
    imbalance: 'theory',
    theory: { total: 3, ready: 0 },
    computation: { total: 2, ready: 1 },
  })
  expect(course.examCoverage.total).toBe(5)
  expect(
    course.sections.reduce((sum: number, s: { totalTargets: number }) => sum + s.totalTargets, 0),
  ).toBe(5)
  const dossier = buildSemesterDossier(ctx.store.db, ctx.now)
  expect(dossier).toContain('Section: Chapter 1 | Theory 0/3 · Computation 0/0')
  expect(dossier).toContain('Theory 0/3, Computation 1/2 (Theory gap)')

  // Export/import keeps subsection ordering, exclusion and readiness identical.
  const archive = await ctx.api('export')
  const restored = setup(at(21, 12))
  await restored.api('import', archive)
  expect(await restored.api('courses/mix/readiness')).toEqual(readiness)
})

test('outcomes measure retention, recovery and recurring failures from comparable opportunities', () => {
  let n = 0
  const event = (
    targetId: string,
    task: string,
    day: number,
    overrides: Partial<OutcomeEvent> = {},
  ): OutcomeEvent => {
    n++
    const submittedAt = overrides.submittedAt ?? at(day)
    return {
      targetId,
      targetTitle: `Target ${targetId}`,
      kind: 'procedure',
      attemptId: `a${n}`,
      blockId: `b${n}`,
      blockTitle: `Block ${n}`,
      submittedAt,
      revision: 0,
      taskKey: task,
      format: 'written',
      outcome: 'correct',
      help: 'independent',
      failureMode: null,
      basis: {
        level: 'exam',
        key: exerciseKey(task),
        file: 'book',
        page: 1,
        production: true,
      },
      ...overrides,
    }
  }

  expect(computeOutcomes([
    event('x','A',1),event('x','B',2,{outcome:'unclear'}),event('x','B',9),
    event('y','C',1,{outcome:'missed',failureMode:'execution'}),
    event('y','D',2,{outcome:'missed',failureMode:'execution',help:'assisted'}),
  ],{now:at(25)})).toMatchObject({retention:{denominator:0},recurringFailures:[]})
  const retentionEvents: OutcomeEvent[] = [
    // Seven-day retention: pass, fail, duplicate task ignored, missing and pending.
    event('t1', 'Retention A', 1),
    event('t1', 'Retention A', 2),
    event('t1', 'Retention B', 9),
    event('t2', 'Retention C', 1),
    event('t2', 'Retention D', 10, { outcome: 'missed', failureMode: 'execution' }),
    event('t3', 'Retention E', 1),
    event('t4', 'Retention F', 20),
    event('t5', 'Retention G', 1),
    // A lower-level check is not comparable to an exam-level success.
    event('t5', 'Retention H', 8, {
      outcome: 'missed',
      basis: { level: 'standard', key: 'h', file: 'book', page: 1, production: true },
    }),
  ]
  const retention = computeOutcomes(retentionEvents, {
    now: at(25, 12),
    startHour: 5,
  }).retention
  // t1: A passes via B (+8d); B itself now has an absent follow-up.
  expect(retention).toMatchObject({
    numerator: 1,
    denominator: 2,
    failed: 1,
    missing: 3,
    pending: 1,
    sampleSize: 2,
    rate: 0.5,
    window: { fromDays: 7, toDays: 14 },
  })
  const retentionStatuses = retention.opportunities.map((item) => [
    item.targetId,
    item.status,
    item.success.task,
  ])
  expect(retentionStatuses).toEqual([
    ['t1', 'passed', 'Retention A'],
    ['t2', 'failed', 'Retention C'],
    ['t3', 'missing-follow-up', 'Retention E'],
    ['t5', 'missing-follow-up', 'Retention G'],
    ['t1', 'missing-follow-up', 'Retention B'],
    ['t4', 'pending-window', 'Retention F'],
  ])
  expect(retention.opportunities[0].followUp?.days).toBe(8)
  expect(retention.opportunities).toHaveLength(6)

  const recoveryEvents: OutcomeEvent[] = [
    event('r1', 'Recovery A', 1, { help: 'assisted' }),
    event('r1', 'Recovery A', 1, { help: 'assisted', submittedAt: at(1, 11) }),
    event('r1', 'Recovery same day', 1, { submittedAt: at(1, 12) }),
    event('r1', 'Recovery B', 3),
    event('r2', 'Recovery C', 1, { help: 'assisted' }),
    event('r2', 'Recovery D', 2, { help: 'assisted' }),
    event('r3', 'Recovery E', 1, { help: 'assisted' }),
    event('r3', 'Recovery F', 2, { outcome: 'missed', failureMode: 'execution' }),
    event('r4', 'Recovery G', 1, { help: 'assisted' }),
    event('r5', 'Recovery H', 25, { help: 'assisted' }),
  ]
  const recovery = computeOutcomes(recoveryEvents, {
    now: at(25, 12),
    startHour: 5,
  }).recovery
  expect(recovery).toMatchObject({
    numerator: 1,
    denominator: 3,
    independentRecovered: 1,
    assistedRecovered: 1,
    notRecovered: 1,
    missing: 2,
    pending: 1,
    sampleSize: 3,
  })
  const recoveryBySource = new Map(
    recovery.opportunities.map((item) => [`${item.targetId}:${item.source.task}`, item.status]),
  )
  expect(recoveryBySource.get('r1:Recovery A')).toBe('independent')
  expect(recoveryBySource.get('r2:Recovery C')).toBe('assisted')
  expect(recoveryBySource.get('r2:Recovery D')).toBe('missing-follow-up')
  expect(recoveryBySource.get('r3:Recovery E')).toBe('not-recovered')
  expect(recoveryBySource.get('r4:Recovery G')).toBe('missing-follow-up')
  expect(recoveryBySource.get('r5:Recovery H')).toBe('pending-window')
  expect(recovery.opportunities.filter((item) => item.targetId === 'r1')).toHaveLength(1)

  const recurringEvents: OutcomeEvent[] = [
    // Recurring failure after an intervening observation.
    event('f1', 'Failure A', 1, { outcome: 'missed', failureMode: 'execution' }),
    event('f1', 'Failure A', 2, { outcome: 'missed', failureMode: 'execution' }),
    event('f1', 'Intervention B', 3),
    event('f1', 'Failure C', 5, { outcome: 'partial', failureMode: 'execution' }),
    // Two failures without intervention are not recurring after intervention.
    event('f2', 'Failure D', 1, { outcome: 'missed', failureMode: 'execution' }),
    event('f2', 'Failure E', 4, { outcome: 'missed', failureMode: 'execution' }),
    // A lesson block counts as an intervention too.
    event('f3', 'Failure F', 1, { outcome: 'missed', failureMode: 'proof_gap' }),
    event('f3', 'Failure G', 5, { outcome: 'missed', failureMode: 'proof_gap' }),
    // Unclear verdicts do not count as failures.
    event('f4', 'Failure H', 1, { outcome: 'unclear', failureMode: 'execution' }),
    event('f4', 'Failure I', 5, { outcome: 'unclear', failureMode: 'execution' }),
  ]
  const recurringOutcomes = computeOutcomes(recurringEvents, {
    now: at(25, 12),
    startHour: 5,
    interventions: [
      {
        targetId: 'f3',
        blockId: 'lesson-block',
        blockTitle: 'Proof lesson',
        submittedAt: at(3),
      },
    ],
  })
  const modes = new Map(recurringOutcomes.recurringFailures.map((item) => [item.mode, item]))
  expect([...modes.keys()].sort()).toEqual(['execution', 'proof_gap'])
  expect(modes.get('execution')).toMatchObject({
    targetCount: 1,
    taskCount: 2,
    repeatedFailures: 1,
  })
  const execution = modes.get('execution')!
  expect(execution.evidence).toHaveLength(2)
  expect(execution.evidence[0].afterIntervention).toBe(false)
  expect(execution.evidence[1]).toMatchObject({
    afterIntervention: true,
    targetId: 'f1',
    intervention: { type: 'observation', outcome: 'correct' },
  })
  expect(modes.get('proof_gap')?.evidence[1].intervention).toMatchObject({
    type: 'lesson',
    blockTitle: 'Proof lesson',
  })
  expect(recurringOutcomes.observationWindow).toMatchObject({
    from: at(1),
    to: at(5),
    today: '2026-01-25',
  })
  expect(recurringOutcomes.calibration.available).toBe(false)
})

test('corrected verdicts and disputes recompute readiness outcomes on the next read', async () => {
  const ctx = setup(at(25, 12))
  await ctx.api('courses', { id: 'mix', title: 'Mixed Course' })
  const target = (await ctx.api('targets', {
    ...baseTarget,
    courseId: 'mix',
    kind: 'procedure',
    title: 'Elimination',
    section: 'Chapter 2',
  })) as { id: string }
  seedAttempt(ctx.store, {
    targetId: target.id,
    task: 'Question 1: eliminate',
    submittedAt: at(1),
  })
  const check = seedAttempt(ctx.store, {
    targetId: target.id,
    task: 'Question 2: back substitute',
    submittedAt: at(9),
    outcome: 'missed',
    failureMode: 'execution',
  })

  let readiness = await ctx.api('courses/mix/readiness')
  expect(readiness.outcomes.retention).toMatchObject({
    numerator: 0,
    denominator: 1,
    failed: 1,
    missing: 0,
  })
  expect(readiness.sections[0].byKind.procedure.topFailureMode).toBe('execution')

  // Correct the grade: the follow-up check now passed independently.
  await ctx.api(`attempts/${check.attemptId}/override`, {
    observationId: check.observationId,
    outcome: 'correct',
    reason: 'I checked my own work; it was correct.',
  })
  readiness = await ctx.api('courses/mix/readiness')
  expect(readiness.outcomes.retention).toMatchObject({
    numerator: 1,
    denominator: 1,
    failed: 0,
    missing: 1,
  })
  expect(readiness.sections[0].byKind.procedure.topFailureMode).toBeNull()

  // Dispute the corrected verdict: the check falls out of the outcomes.
  const currentObservation = ctx.store.db
    .prepare(
      `SELECT o.id FROM observations o JOIN assessments a ON a.id=o.assessmentId AND a.effective=1 WHERE o.attemptId=?`,
    )
    .get(check.attemptId) as { id: string }
  await ctx.api(`attempts/${check.attemptId}/override`, {
    observationId: currentObservation.id,
    outcome: 'unclear',
    reason: 'Not enough to tell.',
  })
  readiness = await ctx.api('courses/mix/readiness')
  expect(readiness.outcomes.retention).toMatchObject({
    numerator: 0,
    denominator: 0,
    failed: 0,
    missing: 1,
  })
  expect(
    readiness.outcomes.retention.opportunities[0],
  ).toMatchObject({ status: 'missing-follow-up', followUp: null })
})
