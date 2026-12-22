// S1: policy inputs are ordinary course views and effective observations.
// Only the simulator knows the learner's future availability and answers.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { registerStudy } from '../src/server/study-store.ts'
import { registerLibrary } from '../src/server/library.ts'
import { courseView } from '../src/server/curriculum.ts'
import { fitSemester, withBreaks } from '../src/server/semester.ts'
import { retentionEvidence, studyDayKey, dayNumber } from '../src/server/reviews.ts'
import { blankEvent } from '../src/shared/course-plan.ts'

const noon = d => new Date(2027,0,4+d,12).getTime()
const date = d => studyDayKey(noon(d))
const courses = ['Algebra','Analysis']
const kinds = ['definition','theorem','proof']
const units = [
  ['Sets','Relations','Operations','Groups','Subgroups','Cosets','Homomorphisms','Quotients','Rings','Ideals'],
  ['Bounds','Sequences','Limits','Continuity','Uniform continuity','Derivatives','Mean value','Series','Integration','Convergence'],
]
// Independent inventory. A missing row still counts. Each unit has three
// distinct demands; the permitted reference isn't a closed-book requirement.
const inventory = courses.flatMap((course,c) => units[c].flatMap((title,i) => kinds.map(kind => ({
  id:`${c}-${i}-${kind}`, course, kind, title:`${title} ${kind}`, section:`s${i}`, release:1+i*7,
  missing:c===1 && i===4 && kind==='definition', reference:c===0 && i===2 && kind==='theorem',
}))))
const lookup = new Map(inventory.map(x=>[x.id,x]))
const required = inventory.filter(x=>!x.reference)

function seed(db) {
  for(const course of courses) db.prepare('INSERT INTO courses VALUES(?,?)').run(course,course)
  const add=db.prepare(`INSERT INTO targets(id,courseId,kind,title,action,countsWhen,createdAt) VALUES(?,?,?,?,?,?,?)`)
  const link=db.prepare('INSERT INTO section_targets(targetId,section,courseId,createdAt) VALUES(?,?,?,0)')
  for(const x of inventory){
    if(x.missing) continue
    const proof=x.kind==='proof'
    add.run(x.id,x.course,x.kind,x.title,proof?'Prove':'State',proof?'Complete independent proof':'Full statement without cues',x.release)
    link.run(x.id,x.section,x.course)
    if(x.id==='0-0-definition') link.run(x.id,'s1',x.course)
  }
  add.run('excluded','Analysis','proof','Optional appendix','Prove','Complete proof',0)
  link.run('excluded','appendix','Analysis')
}

function calendar(db,c,d,scenario){
  const course=courses[c], week=Math.ceil(d/7)
  const topics=units[c].map((title,i)=>({id:`s${i}`,title:i===1 && week>=5?'Renamed '+title:title,
    scope:i<week?'included':'uncertain'}))
  topics.push({id:'appendix',title:'Appendix',scope:'excluded'})
  db.prepare('INSERT OR REPLACE INTO curricula VALUES(?,?)').run(course,JSON.stringify({known:true,topics}))
  const exam=(kind,day)=>({...blankEvent(),kind,title:course+' '+kind,date:date(day),scope:'cumulative',weight:kind==='final'?60:30,
    exclude:inventory.filter(x=>x.course===course && x.reference).map(x=>x.id)})
  const mid=42+7*c, final=91+7*c-(scenario==='moved' && !c && d>=64?7:0)
  const events=scenario==='undated'?[]:[exam('midterm',mid),exam('final',final)]
  if(week<=10) events.push({...blankEvent(),kind:'homework',title:'Assignment',date:date(week*7-2),scope:'selected',sections:[`s${week-1}`]})
  db.prepare('INSERT OR REPLACE INTO course_plans VALUES(?,?)').run(course,JSON.stringify({events}))
  return {mid,final}
}

function response(x,n,profile){
  if(profile==='solver' && x.kind!=='proof' && n%3===1) return 'partial'
  if(profile==='reciter' && x.kind==='proof' && n%3===1) return 'assisted'
  if(profile==='slip' && n===2) return 'assisted'
  if(profile!=='steady' && n===3 && x.section==='s1') return 'blank'
  return 'correct'
}

function snapshot(course,d,actions,{schedules,evidence},events){
  const scope=required.filter(x=>x.course===course && x.release<=d)
  const rows=actions.filter(a=>lookup.get(a.id).course===course)
  const attempts=rows.filter(a=>a.attemptId)
  const count=(xs,p)=>xs.filter(p).length
  const counts=kinds.map(kind=>{
    const xs=scope.filter(x=>x.kind===kind)
    return {kind,required:xs.length,mapped:count(xs,x=>!x.missing),
      attempted:count(xs,x=>attempts.some(a=>a.id===x.id)),
      independent:count(xs,x=>attempts.some(a=>a.id===x.id && a.result==='correct')),
      delayed:count(xs,x=>evidence.get(x.id)?.delayed),
      unresolved:count(xs,x=>['assisted','missed'].includes(schedules.get(x.id)?.status)),
      due:count(xs,x=>schedules.get(x.id)?.due),
      late:Math.max(0,...xs.map(x=>d-dayNumber(schedules.get(x.id)?.dueKey??date(d))+dayNumber(date(0))))}
  })
  const fullDays=[0,...attempts.filter(a=>lookup.get(a.id).kind==='proof' && a.result!=='blank').map(a=>a.d),d]
  return {course,d,week:Math.ceil(d/7),events,counts,
    longestProofGap:Math.max(...fullDays.slice(1).map((day,i)=>day-fullDays[i])),
    untouchedAfterWeek:count(scope,x=>d-x.release>=7 && !attempts.some(a=>a.id===x.id)),
    repair14:rows.filter(a=>a.d>d-14).reduce((s,a)=>s+a.repair,0)}
}

async function run(profile,scenario){
  const app=Fastify(),dir=mkdtempSync(join(tmpdir(),'semester-'))
  try{
    let d=1
    const store=registerStudy(app,dir,()=>noon(d)),{db}=store
    registerLibrary(app,dir,store)
    seed(db)
    const events=[],actions=[],days=[],reports=[],exposures=new Map(),misses=[]
    for(;d<=98;d++){
      const now=noon(d),week=Math.ceil(d/7)
      const budget=week===8?0:[45,15,60,45,10,90,25][(d-1)%7]
      const {schedules}=retentionEvidence(events,now)
      const dates=courses.map((_,c)=>calendar(db,c,d,scenario))
      const groups=courses.map(course=>courseView(db,course,now,schedules).recommendations)
      const ids=groups.flat().map(r=>r.target)
      assert.equal(new Set(ids).size,ids.length)
      assert.ok(ids.every(id=>lookup.has(id) && lookup.get(id).release<=d))
      const capacity=scenario==='capacity'?720:undefined
      const fit=fitSemester(groups,budget,capacity)
      const selected=fit.selected.map(r=>r.target)
      const dominant=week===4 || week===5
      const offers=fit.intro?[fit.intro]:fit.selected
      let used=0
      for(const r of offers){
        const x=lookup.get(r.target),id=x.id
        const n=(exposures.get(id)??0)+1
        const result=response(x,n,profile)
        const cost=fit.intro?budget:result==='blank'?3:x.kind==='proof'?30:x.kind==='definition'?5:8
        const a={d,id,minutes:0,repair:0,result:'skipped'}
        actions.push(a)
        if(dominant && x.course==='Algebra') continue
        while(a.minutes<cost && withBreaks(used+1)<=budget){used++;a.minutes++}
        if(!a.minutes) {a.result='no time';continue}
        if(fit.intro){a.result='lesson';continue}
        if(a.minutes<cost){a.result='unfinished';continue}
        exposures.set(id,n)
        a.result=result
        a.attemptId=`day${d}-${id}`
        const proof=x.kind==='proof'
        events.push({targetId:id,kind:x.kind,format:proof?'written':'recall',attemptId:a.attemptId,
          condition:schedules.get(id)?.dueKey && !schedules.get(id)?.due?'early':proof?'ordinary':'statement',
          taskKey:proof?`Prove ${x.title} variant ${n}`:`State ${x.title} from memory.`+(scenario==='label'?` Card ${n}`:''),
          submittedAt:now,revision:0,help:result==='assisted'?'assisted':'independent',
          outcome:result==='blank'?'unclear':result==='assisted'?'correct':result})
        if(result!=='correct') while(a.repair<5 && withBreaks(used+1)<=budget){used++;a.repair++}
      }
      assert.ok(withBreaks(used)<=budget)
      const available=required.filter(x=>x.release<=d && !x.missing && (!dominant || x.course==='Analysis') &&
        (!schedules.get(x.id)?.lastAt || schedules.get(x.id)?.due) && (x.kind==='proof'?30:x.kind==='definition'?5:8)<=budget)
      for(const x of available){
        if(selected.includes(x.id)) continue
        misses.push({d,id:x.id,reason:fit.intro?.target===x.id?'introduction only':'deferred by fit',selected})
      }
      days.push({d,budget,capacity,selected,planned:fit.minutes,active:used,breaks:withBreaks(used)-used,shortfall:fit.shortfall})
      const after=retentionEvidence(events,now)
      for(const [c,course] of courses.entries()){
        const checkpoints=Object.entries(dates[c]).flatMap(([name,day])=>d===day?[name]:d===day-14?[name+'-14']:[])
        if(d%7===0 || checkpoints.length) reports.push(snapshot(course,d,actions,after,checkpoints))
      }
    }
    return {profile,scenario,days,actions,reports,events,firstOmission:misses[0],omissions:misses.length}
  }finally{await app.close();rmSync(dir,{recursive:true,force:true})}
}

const runs=[]
for(const profile of ['steady','solver','reciter','slip']) runs.push(await run(profile,'scheduled'))
for(const scenario of ['moved','undated','capacity','label']) runs.push(await run('steady',scenario))
if(process.argv.includes('--json')) console.log(JSON.stringify({inventory,runs}))
else console.table(runs.flatMap(run=>run.reports.filter(r=>r.events.includes('final')).map(r=>({
  profile:run.profile,scenario:run.scenario,course:r.course,day:r.d,
  attempted:r.counts.map(x=>x.attempted).join('/'),delayed:r.counts.map(x=>x.delayed).join('/'),
  due:r.counts.map(x=>x.due).join('/'),gap:r.longestProofGap,repair:r.repair14,first:run.firstOmission?.d
}))))
