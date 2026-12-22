// Offline selection experiment. No tutor calls or personal data.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { registerStudy } from '../src/server/study-store.ts'
import { registerLibrary } from '../src/server/library.ts'
import { courseView } from '../src/server/curriculum.ts'
import { fitSemester } from '../src/server/semester.ts'
import { foldSchedules, dayNumber, studyDayKey } from '../src/server/reviews.ts'

if (process.argv.includes('--semester')) {
  await import('./semester-replay.mjs')
} else await compareTies()

async function compareTies() {

const dir = mkdtempSync(join(tmpdir(), 'manta-pacing-'))
const app = Fastify()
const noon = day => new Date(2027, 0, 4 + day, 12).getTime()
const sizes = [39, 26, 21]

function seed(db) {
  db.exec("INSERT INTO courses VALUES('math','Synthetic algebra')")
  const topics = ['Sets', 'Examples', 'Operations'].map((title, i) => ({
    id: `s${i}`, title, scope: 'included',
  }))
  db.prepare("INSERT INTO curricula VALUES('math',?)").run(JSON.stringify({topics, known:true}))
  const insert = db.prepare(`INSERT INTO targets(id,courseId,kind,title,action,countsWhen,createdAt)
    VALUES(?,'math','proof',?,'Prove','Give an independent general proof',?)`)
  const link = db.prepare("INSERT INTO section_targets(targetId,section,courseId,createdAt) VALUES(?,?,'math',?)")
  for (const [i, size] of sizes.entries()) {
    for (let j = 0; j < size; j++) {
      const id = `s${i}-${String(j).padStart(2,'0')}`
      insert.run(id, id, j)
      link.run(id, topics[i].id, j)
    }
  }
}

// Experimental tie-break only: preserve priority and the order within each
// section. Rank untouched targets by their position in the original section.
function interleave(rows, schedules, positions) {
  const fresh = rows.filter(r => !schedules.has(r.target)).sort((a,b) =>
    b.priority - a.priority || positions.get(a.target) - positions.get(b.target))
  let i = 0
  return rows.map(r => schedules.has(r.target) ? r : fresh[i++])
}

function replay(db, minutes, scenario, policy) {
  const exam = scenario !== 'daily'
  db.prepare("INSERT OR REPLACE INTO course_plans VALUES('math',?)").run(JSON.stringify({
    events: exam ? [{id:'exam', title:'Exam', date:'2027-02-02', weight:50,
      kind:'midterm', scope:scenario === 'last' ? 'selected' : 'cumulative', sections:['s2'], targets:[], exclude:[]}] : [],
  }))
  const events = [], first = new Map(), positions = new Map(), trace = [], exposures = new Map()
  let late = 0, empty = 0, intros = 0
  for (let day = 1; day <= (exam ? 28 : 56); day++) {
    const now = noon(day), schedules = foldSchedules(events, now)
    const rows = courseView(db, 'math', now, schedules).recommendations
    if (day === 1) {
      assert.equal(new Set(rows.map(r => r.target)).size, 86)
      for (const r of rows) positions.set(r.target, Number(r.target.split('-')[1]))
    }
    // Reconstruct only the old section-first tie order on this fixed fixture.
    const section = [...rows].sort((a,b) => b.priority-a.priority || a.target.localeCompare(b.target))
    const ranked = policy === 'current' ? rows : policy === 'new' ? interleave(section, schedules, positions) : section
    assert.deepEqual(ranked.map(r => r.priority), rows.map(r => r.priority))
    const away = scenario === 'week' && day >= 8 && day <= 14
    const fit = fitSemester([ranked], away ? 0 : minutes)
    assert.ok(fit.minutes <= minutes)
    if (fit.intro) intros++ // Offer only; never simulate an independent pass for it.
    if (!away && !fit.selected.length && !fit.intro) empty++
    trace.push(fit.selected.map(r => r.target).join(','))
    for (const {target:id} of fit.selected) {
      if (!first.has(id)) first.set(id, day)
      const n = events.length + 1
      const exposure = (exposures.get(id) ?? 0) + 1
      exposures.set(id, exposure)
      const miss = (scenario === 'week' && (positions.get(id) + exposure) % 3 === 0) ||
        (scenario === 'third' && n % 3 === 0) ||
        (scenario === 'stuck' && ['s0-00','s0-01'].includes(id))
      events.push({targetId:id, attemptId:`a${n}`, taskKey:`variant ${n} for ${id}`,
        kind:'proof', submittedAt:now, revision:0, format:'written', help:'independent',
        outcome:miss ? 'incorrect' : 'correct'})
    }
    for (const s of foldSchedules(events, now).values()) {
      if (s.dueKey) late = Math.max(late, dayNumber(studyDayKey(now)) - dayNumber(s.dueKey))
    }
  }
  const bySection = sizes.map((_,i) => [...first.keys()].filter(id => id.startsWith(`s${i}-`)).length)
  const delayed = [...foldSchedules(events,noon(trace.length)).values()].filter(s => s.advances >= 2).length
  return {trace, summary:{scenario, minutes, policy,
    day28:[...first.values()].filter(d => d <= 28).length, end:bySection.join('/'), delayed, late, empty, intros}}
}

try {
  const store = registerStudy(app, dir, () => noon(1))
  registerLibrary(app, dir, store)
  seed(store.db)
  const results = []
  for (const scenario of ['daily','perfect','third','stuck','last','week']) {
    for (const minutes of scenario === 'daily' ? [15,45,90,120] : [45]) {
      const baseline = replay(store.db, minutes, scenario, 'section')
      results.push(baseline.summary)
      for (const policy of ['new','current']) {
        const variant = replay(store.db, minutes, scenario, policy)
        const diff = baseline.trace.findIndex((row,i) => row !== variant.trace[i])
        results.push({...variant.summary, firstDiff:diff < 0 ? '-' : diff+1})
      }
    }
  }
  console.table(results)
} finally {
  await app.close()
  rmSync(dir, {recursive:true, force:true})
}
}
