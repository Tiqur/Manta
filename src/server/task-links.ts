import type { DatabaseSync } from 'node:sqlite'
import { isToolArtifact } from '../shared/chat.ts'

function invalid(): never {
  throw Object.assign(new Error('Invalid task offer links'), { statusCode: 400 })
}

// Validate offer target links before the proposal card is stored.
export function taskLinks(db: DatabaseSync, input: unknown) {
  if (!isToolArtifact(input) || input.type !== 'task-offer') invalid()
  const lookup = db.prepare('SELECT 1 FROM scoped_targets WHERE id=?')
  for (const task of input.tasks) {
    if (task.targetId && !lookup.get(task.targetId)) invalid()
  }
  return input
}
