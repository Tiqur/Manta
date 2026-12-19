import type { DatabaseSync } from 'node:sqlite'
import type { CardOffer } from '../shared/chat.ts'

export function carryoverSource(db: DatabaseSync, sessionId: string, sourceId: string, action: 'resume' | 'adapt') {
  const source = db.prepare(`SELECT b.id,b.title,b.problem,b.cardBrief,b.draft,b.status,c.kind,c.parentId
    FROM study_cards c JOIN blocks b ON b.id=c.blockId JOIN blocks p ON p.id=c.parentId
    WHERE c.blockId=? AND c.parentId<>? AND p.status='finished' AND b.archivedAt IS NULL
    AND b.status IN ('paused','finished')`).get(sourceId, sessionId)
  if (!source || (action === 'resume' && (source.kind !== 'lesson' || source.status !== 'paused' ||
    db.prepare(`SELECT 1 FROM study_cards c JOIN blocks b ON b.id=c.blockId
      WHERE c.sourceBlockId=? AND c.carryAction='resume' AND b.archivedAt IS NULL`).get(sourceId)))) return undefined
  return source
}

// Walk only accepted guided continuations. Bound the read and never follow an
// adaptation, whose work must start without the original answers in context.
export function priorLessonIds(db: DatabaseSync, blockId: string): string[] {
  return db.prepare(`WITH RECURSIVE prior(id,depth) AS (
    SELECT sourceBlockId,1 FROM study_cards WHERE blockId=? AND carryAction='resume'
    UNION ALL SELECT c.sourceBlockId,p.depth+1 FROM prior p JOIN study_cards c ON c.blockId=p.id
    WHERE c.carryAction='resume' AND p.depth<6
  ) SELECT id FROM prior WHERE id IS NOT NULL ORDER BY depth`).all(blockId).map(row => String(row.id))
}

export function validateCarryover(db: DatabaseSync, sessionId: string, offer: CardOffer) {
  if (!offer.carryover) return
  const {blockId, action} = offer.carryover
  if (!carryoverSource(db, sessionId, blockId, action)) throw Error('Prior card unavailable. Choose another step.')
}
