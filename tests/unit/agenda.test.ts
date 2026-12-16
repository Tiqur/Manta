import { DatabaseSync } from 'node:sqlite'
import { test, expect } from 'vitest'
import { agenda } from '../../src/server/agenda.ts'
import { addStudyDays, type TargetSchedule } from '../../src/server/reviews.ts'
import { blankEvent, type Deadline } from '../../src/shared/course-plan.ts'

const now = new Date(2026, 2, 8, 1).getTime()
function fixture() {
  const db = new DatabaseSync(':memory:')
  expect(agenda(db, now)).toBe('')
  db.exec(`CREATE TABLE course_plans(courseId TEXT PRIMARY KEY,data TEXT);
    CREATE TABLE courses(id,title); INSERT INTO courses VALUES('a','Math'),('b','Physics');
    CREATE TABLE targets(id,courseId,title,kind,excluded);
    INSERT INTO targets VALUES('1','a','Limits','proof',0),('2','a','Series','proof',0),
      ('3','a','Hidden','proof',1),('4','b','Velocity','procedure',0);
    CREATE TABLE section_targets(targetId,section,courseId);
    INSERT INTO section_targets VALUES('2','Intro','a');
    CREATE TABLE blocks(id,status,elapsedMs,archivedAt);
    CREATE TABLE card_links(blockId,targetIds);`)
  function save(events: Partial<Deadline>[], course = 'a') {
    db.prepare('REPLACE INTO course_plans VALUES(?,?)').run(
      course,
      JSON.stringify({
        events: events.map((e) => ({ ...blankEvent(), date: '2026-03-10', ...e })),
      }),
    )
  }
  const schedules = new Map<string, TargetSchedule>()
  return { db, save, schedules, show: (minutes?: number) => agenda(db, now, minutes, schedules) }
}

test('busy calendars retain time tradeoffs in a bounded prompt',()=>{
 const {db,save,show}=fixture()
 db.exec(`INSERT INTO blocks VALUES('a','finished',1200000,NULL),('b','finished',1200000,NULL);
 INSERT INTO card_links VALUES('a','["1"]'),('b','["1"]');`)
 save(Array.from({length:40},(_,i)=>({title:`Quiz ${i}`,scope:'cumulative' as const})))
 expect(show(20).slice(0,550)).toContain('Shortfall: 25–25')
 expect(show(20).slice(0,550)).toContain('Deferred for time: Series')
})

test('calendar ramps across spring DST before the study day starts, edits and archives', () => {
  const { save, show } = fixture()
  for (const kind of ['midterm', 'final', 'quiz'] as const) {
    for (const days of [-1, 0, 1, 2, 3, 4, 5, 7, 8, 14, 15]) {
      save([{ kind, date: addStudyDays('2026-03-08', days) }])
      if (days < 0) expect(show()).toBe('')
      else {
        expect(show()).toContain(`${days}d,`)
        expect(show()).toContain(
          days <= 1
            ? 'Consolidate'
            : kind === 'quiz'
              ? days <= 4
                ? 'Focused quiz'
                : 'Regular'
              : days <= 3
                ? 'Timed mixed'
                : days <= 7
                  ? 'Close high-value'
                  : days <= 14
                    ? 'Map scope'
                    : 'Regular',
        )
      }
    }
  }
  save([{ archived: true }])
  expect(show()).toBe('')
  save([{ kind: 'homework' }])
  expect(show()).toContain('Optional homework')
  expect(show()).not.toContain('Timed mixed')
})

test('competing events, unknown scope and weight, section union, exclusions and overlap', () => {
  const { show, save } = fixture()
  save([
    { scope: 'selected', sections: ['Intro'], targets: ['1', '2', '4'] },
    { scope: 'cumulative', exclude: ['2'] },
    { scope: 'unknown', weight: 0, title: 'Small' },
  ])
  save([{ title: 'Big', weight: 90, scope: 'cumulative' }], 'b')
  const text = show()
  expect(text).toBe(show())
  expect(text.indexOf('Big')).toBeLessThan(text.indexOf('Math'))
  expect(text.indexOf('weight unknown')).toBeLessThan(text.indexOf('Small'))
  expect(text).toContain('scope unknown')
  expect(text).toMatch(/selected: 2 mapped.*1 shared/)
  expect(text).toMatch(/cumulative: 1 mapped.*1 shared/)
  expect(text).not.toContain('Hidden')
  expect(text.match(/Limits/g)).toHaveLength(1)
})

test('measured shortfall includes breaks, shifts focus after recovery and leaves future unknown', () => {
  const { db, save, schedules, show } = fixture()
  save([{ scope: 'cumulative' }])
  db.exec(`INSERT INTO blocks VALUES('a','finished',37500000,NULL),('b','finished',37800000,NULL);
    INSERT INTO card_links VALUES('a','["1"]'),('b','["2"]');`)
  const weak: TargetSchedule = {
    targetId: '2',
    status: 'missed',
    due: true,
    advances: 0,
    intervalIndex: null,
    dueKey: null,
    lastAt: now,
    lastFailureMode: null,
  }
  schedules.set('2', weak)
  expect(show(720)).toContain('Shortfall: 775–790 min')
  expect(show(720)).toContain('Deferred for time: Series, Limits')
  expect(show(760)).toContain('Suggested today: Series\nDeferred for time: Limits')
  schedules.set('2', { ...weak, status: 'independent', advances: 2, due: false })
  expect(show(760)).toContain('Suggested today: Limits\nDeferred for time: Series')
  expect(show(720)).toContain('future capacity unknown')
  expect(show(1600)).toContain('Fits today')
  expect(show()).not.toContain('Fits today')
})
