import { test, expect } from 'vitest'
import {retentionSlot} from '../../src/server/retention.ts'
import { exerciseKey } from '../../src/server/difficulty.ts'
import { coverage } from '../../src/server/readiness.ts'
import {
  foldSchedules,
  retentionEvidence,
  studyDayKey,
  addStudyDays,
  retires,
  type ScheduleEvent,
} from '../../src/server/reviews.ts'

// Local times: build timestamps from local components so tests are timezone-stable.
const at = (y: number, mo: number, d: number, h = 10, mi = 0) =>
  new Date(y, mo - 1, d, h, mi).getTime()

let seq = 0
function ev(partial: Partial<ScheduleEvent>): ScheduleEvent {
  seq += 1
  return {
    targetId: 't1',
    kind: 'procedure',
    attemptId: `a${seq}`,
    submittedAt: at(2026, 1, 5, 10),
    revision: 0,
    outcome: 'correct',
    help: 'independent',
    ...partial,
  }
}

test('retention reports observed gaps, resets after misses and replays disputes without changing credit', () => {
  const pass = (day: number, key: string) => ev({ submittedAt: at(2026, 1, day), taskKey: key })
  const first = pass(1, 'A'),
    delayed = pass(5, 'B'),
    miss = { ...pass(6, 'C'), outcome: 'incorrect' }
  const events = [first, delayed, miss, pass(7, 'D'), pass(8, 'E'), pass(11, 'D')]
  const project = (list: ScheduleEvent[]) => {
    const now = at(2026, 1, 12)
    const result = retentionEvidence(list, now)
    expect(new Map([...result.schedules].map(([key, { readiness, ...s }]) => [key, s]))).toEqual(
      foldSchedules(list, now),
    )
    return result.evidence.get('t1')
  }
  expect(project([first, delayed])?.delayed?.elapsedDays).toBe(4)
  expect(project(events)?.delayed).toBeUndefined()
  expect(project([...events, pass(12, 'F')])?.delayed?.elapsedDays).toBe(5)
  expect(project([first, delayed, { ...miss, outcome: 'unclear' }])?.delayed?.elapsedDays).toBe(4)
  expect(project([pass(1, ''), delayed])?.delayed).toBeUndefined()
})

test('exam readiness requires distinct due work, resets and recovers independently of lifetime peak', () => {
  function task(day: number, key: string, level: 'exam' | 'standard' | 'foundational' = 'exam') {
    return ev({
      taskKey: key,
      submittedAt: at(2026, 1, day),
      basis: { level, key: exerciseKey(key), production: true, file: 'book', page: day },
    })
  }
  const one = task(1, 'Question 3. Prove the lemma')
  const repeat = task(2, 'Review: Question 3. Prove the lemma')
  const two = task(2, 'Prove the next lemma')
  const project = (list: ScheduleEvent[], day = 2) =>
    retentionEvidence(list, at(2026, 1, day)).schedules
  const view = (list: ScheduleEvent[], day = 2) => project(list, day).get('t1')?.readiness
  expect(view([one, repeat])?.band).toBe('once')
  for (const patch of [
    { help: 'unknown' },
    { revision: 1 },
    { bypassed: true },
    { format: 'mcq' as const },
    { outcome: 'unclear' },
    { submittedAt: one.submittedAt },
  ])
    expect(view([one, { ...two, ...patch }])?.band).toBe('once')
  expect(view([one, two])?.band).toBe('delayed')
  const ids = [{ id: 't1' }, { id: 'other' }]
  const easy=project([one,two,task(6,'practice exercise','foundational')],6)
  expect(easy.get('t1')?.due).toBe(true)
  const basic=task(5,'easy variation','standard')
  const full=task(6,'another full problem')
  expect(project([one,two,basic],5).get('t1')).toMatchObject({due:true,dueKey:'2026-01-05'})
  expect(view([one,two,basic,full],6)?.lastExam?.attemptId).toBe(full.attemptId)
  expect(project([one,task(2,'short drill','standard')],3).get('t1')?.dueKey).toBe('2026-01-02')
  const sibling={...one,targetId:'other'}
  expect(view([sibling,two,task(3,one.taskKey!)],3)?.band).toBe('once')
  expect(coverage(ids,easy)).toMatchObject({ready:0,overdue:1})
  expect(coverage(ids, project([one, two], 5))).toMatchObject({
    ready: 1,
    total: 2,
    unknown: 1,
    due: 1,
    overdue: 0,
  })
  expect(coverage(ids, project([one, two], 6))).toMatchObject({
    ready: 0,
    total: 2,
    delayed: 1,
    overdue: 1,
  })
  const miss = { ...task(3, 'C'), outcome: 'missed' }
  const weak = [one, two, miss]
  expect(view(weak, 3)).toMatchObject({
    band: 'weak',
    peak: { level: 'exam' },
    lastDelayedExam: { attemptId: two.attemptId },
  })
  expect(view([one, two, { ...miss, outcome: 'unclear' }], 3)?.band).toBe('delayed')
  const easier = [...weak, task(4, 'D', 'foundational')]
  expect(view(easier, 4)).toMatchObject({ band: 'lower', current: { level: 'foundational' } })
  const recovery = [...easier, task(7, 'E')]
  expect(view(recovery, 7)?.band).toBe('once')
  expect(view([...recovery, task(14, 'F')], 14)?.band).toBe('delayed')
  expect(view([{ ...one, basis: undefined }])?.band).toBe('unknown')
  expect(
    view([
      { ...one, format: 'recall', kind: 'definition', basis: { ...one.basis!, production: false } },
    ])?.band,
  ).toBe('unknown')
  expect(view([{ ...one, format: 'recall', kind: 'proof' }])).toBeUndefined()
  const mixed = project([
    one,
    two,
    { ...one, targetId: 'other', basis: { ...one.basis!, level: 'standard' } },
  ])
  expect(coverage(ids, mixed)).toMatchObject({ ready: 1, total: 2, lower: 1 })
})

test('study day rolls over at 5 AM, and day addition crosses months', () => {
  expect(studyDayKey(at(2026, 1, 6, 4, 30))).toBe('2026-01-05')
  expect(studyDayKey(at(2026, 1, 6, 5, 0))).toBe('2026-01-06')
  expect(studyDayKey(at(2026, 1, 6, 4, 30), 0)).toBe('2026-01-06')
  expect(addStudyDays('2026-01-31', 1)).toBe('2026-02-01')
  expect(addStudyDays('2026-12-31', 3)).toBe('2027-01-03')
  // US spring-forward 2026-03-08: calendar-day math is DST-immune.
  expect(addStudyDays(studyDayKey(at(2026, 3, 7, 23)), 1)).toBe('2026-03-08')
  expect(addStudyDays(studyDayKey(at(2026, 3, 8, 1, 30)), 1)).toBe('2026-03-08') // 1:30 AM is still Mar 7 study day
})

test('acceptance: help Monday, repair Monday, independent Tuesday -> due Friday; Thursday repeat cannot move it', () => {
  const mon = at(2026, 1, 5, 10) // Monday
  const tue = at(2026, 1, 6, 10)
  const thu = at(2026, 1, 8, 10)
  const fri = at(2026, 1, 9, 10)
  const events = [
    ev({ submittedAt: mon, outcome: 'partial', help: 'assisted', attemptId: 'mon-first' }),
    ev({
      submittedAt: mon,
      outcome: 'correct',
      help: 'independent',
      revision: 1,
      attemptId: 'mon-repair',
    }),
    ev({ submittedAt: tue, attemptId: 'tue' }),
  ]
  const afterTue = foldSchedules(events, tue).get('t1')!
  expect(afterTue).toMatchObject({ status: 'independent', intervalIndex: 1, dueKey: '2026-01-09' })
  const afterThu = foldSchedules([...events, ev({ submittedAt: thu, attemptId: 'thu' })], thu).get(
    't1',
  )!
  expect(afterThu.dueKey).toBe('2026-01-09') // early repeat logs only
  expect(afterThu.due).toBe(false)
  const onFri = foldSchedules(events, fri).get('t1')!
  expect(onFri.due).toBe(true) // missing Friday does not move the check, only urgency
})

test('first independent success is due in 1 day; same-day repeats cannot extend repeatedly; cap at 60', () => {
  const day = at(2026, 2, 2, 10)
  const one = foldSchedules([ev({ submittedAt: day })], day).get('t1')!
  expect(one).toMatchObject({ intervalIndex: 0, dueKey: '2026-02-03', advances: 1 })
  const sameDay = [
    ev({ submittedAt: day }),
    ev({ submittedAt: day + 60_000 }),
    ev({ submittedAt: day + 120_000 }),
  ]
  expect(foldSchedules(sameDay, day).get('t1')!.dueKey).toBe('2026-02-03')
  let events = [ev({ submittedAt: at(2026, 1, 1, 10) })]
  let cursor = at(2026, 1, 1, 10)
  for (let i = 0; i < 10; i++) {
    const s = foldSchedules(events, cursor).get('t1')!
    const [y, m, d] = s.dueKey!.split('-').map(Number)
    cursor = at(y, m, d, 10)
    events = [...events, ev({ submittedAt: cursor })]
  }
  const capped = foldSchedules(events, cursor).get('t1')!
  expect(capped.intervalIndex).toBe(5)
  expect(capped.dueKey).toBe(addStudyDays(studyDayKey(cursor), 60))
})

test('unclear, unknown help and later revisions never change the schedule; a dispute removes the effect', () => {
  const day = at(2026, 3, 2, 10)
  const pass = ev({ submittedAt: day })
  const skipped = foldSchedules(
    [
      pass,
      ev({ submittedAt: day + 86_400_000, outcome: 'unclear' }),
      ev({ submittedAt: day + 2 * 86_400_000, help: 'unknown' }),
      ev({ submittedAt: day + 3 * 86_400_000, revision: 2, outcome: 'missed' }),
    ],
    day,
  ).get('t1')!
  expect(skipped).toMatchObject({ intervalIndex: 0, dueKey: '2026-03-03', advances: 1 })
  // Disputed: the effective observation is now 'unclear', so folding sees no pass.
  const disputed = foldSchedules([ev({ submittedAt: day, outcome: 'unclear' })], day).get('t1')!
  expect(disputed).toMatchObject({ status: 'untested', intervalIndex: null, dueKey: null })
})

test('miss, partial and assisted restart at the 1-day interval; pacing does not block an independent pass', () => {
  const mon = at(2026, 4, 6, 10)
  const base = [ev({ submittedAt: mon }), ev({ submittedAt: at(2026, 4, 7, 10) })] // interval 1, due +3
  for (const bad of [
    { outcome: 'missed', help: 'independent' },
    { outcome: 'partial', help: 'independent', failureMode: 'execution' },
    { outcome: 'correct', help: 'assisted' },
  ]) {
    const s = foldSchedules([...base, ev({ submittedAt: at(2026, 4, 10, 10), ...bad })], mon).get(
      't1',
    )!
    expect(s.intervalIndex).toBe(0)
    expect(s.dueKey).toBe('2026-04-11')
    expect(s.status).toBe(bad.help === 'assisted' ? 'assisted' : 'missed')
    if (bad.failureMode) expect(s.lastFailureMode).toBe('execution')
  }
  const paced = foldSchedules(
    [ev({ submittedAt: mon }), ev({ submittedAt: at(2026, 4, 7, 10), failureMode: 'pacing' })],
    mon,
  ).get('t1')!
  expect(paced).toMatchObject({
    intervalIndex: 1,
    status: 'independent',
    lastFailureMode: 'pacing',
  })
})

test('countsWhen guard: recognition formats cannot retire production targets', () => {
  expect(retires('proof', 'mcq')).toBe(false)
  expect(retires('procedure', 'mcq')).toBe(false)
  expect(retires('definition', 'mcq')).toBe(true)
  expect(retires('problem_family', 'recall')).toBe(false)
  expect(retires('procedure', 'recall')).toBe(false)
  expect(retires('theorem', 'recall')).toBe(true)
  expect(retires('proof', 'written')).toBe(true)
  const day = at(2026, 5, 4, 10)
  const mcqPass = foldSchedules([ev({ submittedAt: day, kind: 'proof', format: 'mcq' })], day).get(
    't1',
  )!
  expect(mcqPass.status).toBe('untested')
})

test('a delayed pass needs a fresh task, not a new attempt ID or an unverified task', () => {
  const original = ev({ taskKey: 'Prove A', help: 'assisted' })
  const later = ev({ submittedAt: at(2026, 1, 6), taskKey: 'Prove B' })
  for (const event of [
    { ...later, taskKey: ' Prove  A ' },
    { ...later, taskKey: '' },
    { ...later, bypassed: true },
  ]) {
    expect(foldSchedules([original, event], later.submittedAt).get('t1')).toMatchObject({
      due: true,
      status: 'assisted',
      advances: 0,
    })
  }
  expect(foldSchedules([original, later], later.submittedAt).get('t1')?.dueKey).toBe('2026-01-09')
})

test('equal timestamps fold in stable attempt order', () => {
  const day = at(2026, 6, 1, 10)
  const a = ev({ submittedAt: day, attemptId: 'a-same', outcome: 'missed' })
  const b = ev({ submittedAt: day, attemptId: 'b-same', outcome: 'correct' })
  const forward = foldSchedules([a, b], day).get('t1')!
  const reverse = foldSchedules([b, a], day).get('t1')!
  expect(forward).toEqual(reverse)
})
test('review budget follows the study day across sessions',()=>{
 const list=[ev({taskKey:'A'})],targets=[{id:'t1'}]
 const slot=(minutes:number)=>{
   const {schedules,evidence}=retentionEvidence(list,at(2026,1,6))
   schedules.get('t1')!.retainedDays=evidence.get('t1')?.delayed?.elapsedDays
   return retentionSlot(targets,schedules,new Set(),'2026-01-06',5,minutes)
 }
 expect(slot(30)).toContain('5 min')
 expect(slot(2)).toContain('no eligible')
 list.push(ev({taskKey:'B',submittedAt:at(2026,1,6)}))
 expect(slot(60)).toContain('already covered')
})
