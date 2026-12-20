import Fastify from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { registerStudy } from '../../src/server/study-store.ts'
import { cardLinks, diagnoseStudyCardLinks } from '../../src/server/card-links.ts'
import { makePlanStepDescriber } from '../../src/server/planning-tools.ts'

function setup() {
  const dir=mkdtempSync(join(tmpdir(),'manta-card-links-')),app=Fastify(),store=registerStudy(app,dir)
  onTestFinished(async()=>{await app.close();rmSync(dir,{recursive:true,force:true})})
  const db=store.db
  db.prepare("INSERT INTO courses VALUES('la','Linear Algebra')").run()
  db.prepare("INSERT INTO courses VALUES('ma','Analysis')").run()
  db.prepare('INSERT INTO curricula VALUES(?,?)').run('la',JSON.stringify({topics:[{id:'sec',title:'Bases',scope:'included'}]}))
  const target=db.prepare('INSERT INTO targets(id,courseId,kind,title,action,countsWhen,createdAt) VALUES(?,?,?,?,?,?,?)')
  target.run('t1','la','proof','Prove basis','Prove basis','Valid proof',1)
  target.run('t2','la','definition','Basis definition','State definition','Exact definition',1)
  target.run('t3','ma','proof','Convergence proof','Prove convergence','Valid proof',1)
  db.prepare('INSERT INTO section_targets VALUES(?,?,?,?,?,?)').run('t1','sec','la',1,null,0)
  db.prepare("INSERT INTO tasks(id,title,targetId,day,reason) VALUES('task-1','Prove basis','t1','2026-01-01','Due')").run()
  return {db}
}

describe('study card link diagnosis',()=>{
  it('explains schema and link failures without changing card validation',()=>{
    const {db}=setup()
    const lesson={type:'study-card',kind:'lesson',topic:'Bases',courseId:'la',sectionId:'sec',targetIds:['t1']}
    expect(cardLinks(db,lesson)).toEqual({courseId:'la',targetIds:['t1']})
    expect(diagnoseStudyCardLinks(db,lesson)).toBeNull()
    expect(diagnoseStudyCardLinks(db,{type:'study-card',kind:'lesson',topic:'Bases',taskId:'task-1'})).toMatchObject({problem:'lesson_task'})
    expect(diagnoseStudyCardLinks(db,{...lesson,courseId:'missing'})).toMatchObject({problem:'course'})
    expect(diagnoseStudyCardLinks(db,{...lesson,sectionId:'missing'})).toMatchObject({problem:'section'})
    expect(diagnoseStudyCardLinks(db,{...lesson,targetIds:['imaginary']})).toMatchObject({problem:'targets'})
    expect(diagnoseStudyCardLinks(db,{...lesson,targetIds:['t3']})).toMatchObject({problem:'targets'})
    expect(diagnoseStudyCardLinks(db,{...lesson,sectionId:undefined,targetIds:['t3']})).toMatchObject({problem:'cross_course'})
    expect(diagnoseStudyCardLinks(db,{type:'study-card',kind:'lesson',topic:'Bases',courseId:'la'})).toMatchObject({problem:'missing_links'})
    expect(diagnoseStudyCardLinks(db,{type:'study-card',kind:'check',topic:'Bases',targetIds:['t1']})).toMatchObject({problem:'check_shape'})
    expect(diagnoseStudyCardLinks(db,{type:'study-card',kind:'problem',topic:'Mixed',targetIds:['t1','t3']})).toMatchObject({problem:'cross_course'})
    expect(diagnoseStudyCardLinks(db,{type:'study-card',kind:'check',topic:'Bases',targetIds:['t2']})).toBeNull()
    expect(diagnoseStudyCardLinks(db,{type:'study-card',kind:'lesson',topic:'Bases',courseId:'la',sectionId:'sec',targetIds:['t1','t1']})).toMatchObject({problem:'targets'})
    expect(diagnoseStudyCardLinks(db,{type:'study-card',kind:'lesson',topic:'Resume',carryover:{blockId:'old',action:'resume'}})).toBeNull()
    const taskCard={type:'study-card',kind:'problem',topic:'Bases',courseId:'la',taskId:'task-1',targetIds:['t1']}
    expect(diagnoseStudyCardLinks(db,taskCard)).toBeNull()
    expect(cardLinks(db,taskCard)).toMatchObject({courseId:'la',targetIds:['t1']})
    expect(diagnoseStudyCardLinks(db,{...taskCard,targetIds:['t2']})).toMatchObject({problem:'task'})
  })
  it('turns generic tool errors into specific hints while preserving other errors',()=>{
    const {db}=setup(),detail=makePlanStepDescriber(db).detail
    const args={kind:'lesson',topic:'Bases',taskId:'task-1'}
    const generic={content:[{type:'text',text:'Invalid study card links'}]}
    expect(detail('offer_study_card',args,generic,true)).toContain('Lessons cannot link tasks')
    const specific={content:[{type:'text',text:'Delegate one goal per reply'}]}
    expect(detail('offer_study_card',args,specific,true)).toBe('Delegate one goal per reply')
  })
})
