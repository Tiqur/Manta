import type { DatabaseSync } from 'node:sqlite'
import { isToolArtifact } from '../shared/chat.ts'
import { taskState } from './today.ts'

function invalid(): never {
  throw Object.assign(new Error('Invalid task offer links'), { statusCode: 400 })
}

// Validate offer target links before the proposal card is stored.
export function taskLinks(db: DatabaseSync, input: unknown, now = Date.now()) {
  if (!isToolArtifact(input) || input.type !== 'task-offer') invalid()
  const lookup = db.prepare('SELECT 1 FROM scoped_targets WHERE id=?')
  const existing = input.tasks.some(task => task.taskId) ? taskState(db,now).tasks : []
  for (const task of input.tasks) {
    if (task.taskId) {
      const saved = existing.find(t=>t.id===task.taskId && !t.complete)
      if (!saved) invalid()
      task.title = String(saved.title)
      task.targetId = saved.targetId ? String(saved.targetId) : undefined
      task.deadline = saved.deadline ? String(saved.deadline) : undefined
      task.groupTitle = saved.groupTitle ? String(saved.groupTitle) : undefined
      task.mode = saved.mode === 'first-pass' || saved.mode === 'practice' || saved.mode === 'check' ? saved.mode : undefined
    }
    if (task.targetId && !lookup.get(task.targetId)) invalid()
  }
  return input
}
