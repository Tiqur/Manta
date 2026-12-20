import type { DatabaseSync } from 'node:sqlite'
import { isToolArtifact } from '../shared/chat.ts'

function invalid(): never {
  throw Object.assign(new Error('Invalid study card links'), { statusCode: 400 })
}

function resolveLinks(
  db: DatabaseSync,
  input: {
    kind: 'lesson' | 'problem' | 'check'
    taskId?: string
    targetIds?: string[]
    courseId?: string
    sectionId?: string
  },
  writtenCheck = false,
) {
  let courseId: string | null | undefined = input.courseId
  if (courseId && !db.prepare('SELECT 1 FROM courses WHERE id=?').get(courseId)) invalid()
  const ids = [...(input.targetIds ?? [])]
  if (input.taskId) {
    const task = db.prepare('SELECT targetId FROM tasks WHERE id=?').get(input.taskId)
    if (typeof task?.targetId !== 'string') invalid()
    if (!ids.length) ids.push(task.targetId)
    if (!ids.includes(task.targetId)) invalid()
  }
  const lookup = db.prepare('SELECT courseId,kind FROM scoped_targets WHERE id=?')
  if (input.sectionId) {
    if (!courseId || !db.prepare("SELECT 1 FROM effective_nodes WHERE courseId=? AND id=? AND effective='included'").get(courseId,input.sectionId)) invalid()
    for (const id of ids) if (!db.prepare('SELECT 1 FROM scoped_sections WHERE courseId=? AND selector=? AND targetId=?').get(courseId,input.sectionId,id)) invalid()
  } else if (courseId && !ids.length && db.prepare('SELECT 1 FROM curricula WHERE courseId=?').get(courseId)) invalid()
  if(input.kind==='check'&&!writtenCheck&&ids.length>3)invalid()
  for (const id of ids) {
    const target = lookup.get(id)
    if (!target) invalid()
    if (input.kind === 'check' && !writtenCheck && !['definition', 'theorem'].includes(String(target.kind))) invalid()
    if (courseId === undefined) courseId = target.courseId as string | null
    if (courseId !== target.courseId) invalid()
  }
  return { courseId, targetIds: ids }
}

type CardLinkProblem = 'shape'|'lesson_task'|'check_shape'|'course'|'section'|'task'|'targets'|'cross_course'|'missing_links'
// Diagnostic only: offer and start validation remain the authority. Returns null when links validate.
export function diagnoseStudyCardLinks(db: DatabaseSync, raw: unknown): {problem:CardLinkProblem;message:string}|null {
  const v=raw as Record<string,unknown>|null
  if(!v||typeof v!=='object'||Array.isArray(v))return {problem:'shape',message:'Study card needs a topic and kind.'}
  if(v.carryover!==undefined)return null
  if(!['lesson','problem','check'].includes(String(v.kind)))return {problem:'shape',message:`Study card kind must be lesson, problem or check (received ${String(v.kind??'nothing')}).`}
  if(typeof v.topic!=='string'||!v.topic.trim()||v.topic.length>4000)return {problem:'shape',message:'Study card topic must be a non-empty title or problem under 4000 characters.'}
  if(v.difficulty!==undefined&&!['foundational','standard','exam','variation'].includes(String(v.difficulty)))return {problem:'shape',message:'Difficulty must be foundational, standard, exam or variation when supplied.'}
  if(v.brief!==undefined&&(typeof v.brief!=='string'||!v.brief.trim()||v.brief.length>4000))return {problem:'shape',message:'Study card brief must be non-empty and under 4000 characters.'}
  if(v.parts!==undefined)return {problem:'shape',message:'Delegate one study card per reply without parts.'}
  if(v.taskId!==undefined&&(v.kind==='lesson'||typeof v.taskId!=='string'||!v.taskId))return {problem:'lesson_task',message:'Lessons cannot link tasks; omit taskId from lesson cards.'}
  const okIds=(x:unknown)=>Array.isArray(x)&&x.length<=32&&x.every(id=>typeof id==='string'&&!!id&&id.length<=128)
  if(v.targetIds!==undefined&&!okIds(v.targetIds))return {problem:'shape',message:'Target IDs must be entity IDs, at most 32.'}
  if(Array.isArray(v.targetIds)&&new Set(v.targetIds as string[]).size!==(v.targetIds as string[]).length)return {problem:'targets',message:'Remove duplicate targetIds from the study card.'}
  if(v.courseId!==undefined&&(typeof v.courseId!=='string'||!v.courseId))return {problem:'shape',message:'Course ID must be an entity ID.'}
  if(v.sectionId!==undefined&&(typeof v.sectionId!=='string'||!v.sectionId||!v.courseId))return {problem:'section',message:'Sections need a real courseId and sectionId together.'}
  if(v.courseId&&!db.prepare('SELECT 1 FROM courses WHERE id=?').get(v.courseId as string))return {problem:'course',message:'Unknown courseId — omit it or copy an ID from course coverage.'}
  const targets=[...(v.targetIds as string[]|undefined??[])]
  if(v.taskId){
    const task=db.prepare('SELECT targetId FROM tasks WHERE id=?').get(v.taskId as string)
    if(typeof task?.targetId!=='string')return {problem:'task',message:'Unknown taskId — omit it from lessons, or use a task ID from the dossier.'}
    if(!targets.length)targets.push(task.targetId)
    if(!targets.includes(task.targetId))return {problem:'task',message:'A task-linked card must include the task\'s targetId.'}
  }
  if(v.sectionId){
    if(!db.prepare("SELECT 1 FROM effective_nodes WHERE courseId=? AND id=? AND effective='included'").get(v.courseId as string,v.sectionId as string))return {problem:'section',message:'Unknown or excluded sectionId — use an included section from coverage.'}
    for(const id of targets)if(!db.prepare('SELECT 1 FROM scoped_sections WHERE courseId=? AND selector=? AND targetId=?').get(v.courseId as string,v.sectionId as string,id))return {problem:'targets',message:'A targetId does not belong to that section. Use the section ID matching its skills or omit the link.'}
  }else if(v.courseId&&!targets.length&&db.prepare('SELECT 1 FROM curricula WHERE courseId=?').get(v.courseId as string))return {problem:'missing_links',message:'A course lesson with no linked skills needs a valid sectionId from coverage.'}
  if(v.kind==='check'&&targets.length>3)return {problem:'check_shape',message:'A check can link at most three skills.'}
  let course=v.courseId as string|null|undefined
  for(const id of targets){
    const target=db.prepare('SELECT courseId,kind FROM scoped_targets WHERE id=?').get(id)
    if(!target)return {problem:'targets',message:v.taskId?'The task’s skill is not available in the current course scope — choose another task or omit the link.':'Unknown targetId. Use only IDs returned by course coverage or the dossier.'}
    if(v.kind==='check'&&!['definition','theorem'].includes(String(target.kind)))return {problem:'check_shape',message:'A check target must be a definition or theorem; use a problem card for other skills.'}
    if(course===undefined)course=target.courseId as string|null
    if(course!==target.courseId)return {problem:'cross_course',message:'All linked skills must belong to the same course.'}
  }
  return null
}

// Resolve again at Start: offers can outlive a task or its course.
export function cardLinks(db: DatabaseSync, input: unknown, writtenCheck = false) {
  if (!isToolArtifact(input) || input.type !== 'study-card') invalid()
  if (input.parts) {
    let courseId = input.courseId
    if (courseId && !db.prepare('SELECT 1 FROM courses WHERE id=?').get(courseId)) invalid()
    const parts = input.parts.map((part) => {
      const links = resolveLinks(
        db,
        {
          kind: input.kind,
          courseId,
          ...(part.targetIds !== undefined ? { targetIds: part.targetIds } : {}),
        },
        writtenCheck,
      )
      if (courseId === undefined && links.courseId) courseId = links.courseId
      return links
    })
    return { courseId, targetIds: input.targetIds ?? [], parts }
  }
  return resolveLinks(
    db,
    {
      kind: input.kind,
      sectionId: input.sectionId,
      ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      ...(input.targetIds !== undefined ? { targetIds: input.targetIds } : {}),
      ...(input.courseId !== undefined ? { courseId: input.courseId } : {}),
    },
    writtenCheck,
  )
}
