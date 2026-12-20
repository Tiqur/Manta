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
