import type { DatabaseSync } from 'node:sqlite'
import { isToolArtifact } from '../shared/chat.ts'

function invalid(): never {
  throw Object.assign(new Error('Invalid profile offer'), { statusCode: 400 })
}

// Validate the scope before showing a profile update proposal.
export function profileLinks(db: DatabaseSync, input: unknown) {
  if (!isToolArtifact(input) || input.type !== 'profile-offer') invalid()
  if (input.scope !== '*' && !db.prepare('SELECT 1 FROM courses WHERE id=?').get(input.scope))
    invalid()
  return input
}
