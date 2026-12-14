import type { DatabaseSync } from 'node:sqlite'
import { isToolArtifact } from '../shared/chat.ts'

function invalid(): never {
  throw Object.assign(new Error('Invalid study card links'), { statusCode: 400 })
}

// Resolve again at Start: offers can outlive a task or its course.
export function cardLinks(db: DatabaseSync, input: unknown, writtenCheck = false) {
  if (!isToolArtifact(input) || input.type !== 'study-card') invalid()
  let courseId: string | null | undefined = input.courseId
  if (courseId && !db.prepare('SELECT 1 FROM courses WHERE id=?').get(courseId)) invalid()
  const ids = [...(input.targetIds ?? [])]
  if (input.taskId) {
    const task = db.prepare('SELECT targetId FROM tasks WHERE id=?').get(input.taskId)
    if (typeof task?.targetId !== 'string') invalid()
    if (!ids.length) ids.push(task.targetId)
    if (!ids.includes(task.targetId)) invalid()
  }
  const lookup = db.prepare('SELECT courseId,kind FROM targets WHERE id=?')
  for (const id of ids) {
    const target = lookup.get(id)
    if (!target) invalid()
    if (input.kind === 'check' && !writtenCheck && !['definition','theorem'].includes(String(target.kind))) invalid()
    if (courseId === undefined) courseId = target.courseId as string | null
    if (courseId !== target.courseId) invalid()
  }
  return { courseId, targetIds: ids }
}
