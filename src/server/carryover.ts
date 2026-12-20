import type { DatabaseSync } from 'node:sqlite'
import type { CardOffer } from '../shared/chat.ts'
import { cardLinks } from './card-links.ts'

export function carryoverSource(db: DatabaseSync, sessionId: string, sourceId: string, action: 'resume' | 'adapt') {
  const source = db.prepare(`SELECT b.id,b.title,b.problem,b.cardBrief,b.draft,b.status,c.kind,c.parentId
    FROM study_cards c JOIN blocks b ON b.id=c.blockId JOIN blocks p ON p.id=c.parentId
    WHERE c.blockId=? AND c.parentId<>? AND p.status='finished' AND b.archivedAt IS NULL
    AND b.status IN ('paused','finished')`).get(sourceId, sessionId) as {
      id: string; title: string; problem: string; cardBrief: string | null; draft: string
      status: string; kind: string; parentId: string
    } | undefined
  if (!source || (action === 'resume' && (source.kind !== 'lesson' || source.status !== 'paused' ||
    db.prepare(`SELECT 1 FROM study_cards c JOIN blocks b ON b.id=c.blockId
      WHERE c.sourceBlockId=? AND c.carryAction='resume' AND b.archivedAt IS NULL`).get(sourceId)))) return undefined
  // Older continuations did not copy links. Resolve the nearest linked lesson
  // in the original chain before offering or starting another continuation.
  if (action === 'resume') {
    const lookup = db.prepare('SELECT courseId,sectionId,targetIds FROM card_links WHERE blockId=?')
    for (const id of [sourceId, ...priorLessonIds(db, sourceId)]) {
      const row = lookup.get(id)
      if (!row) continue
      const sectionId = row.sectionId == null ? undefined : String(row.sectionId)
      const links = cardLinks(db, {
        type: 'study-card', kind: 'lesson', topic: 'Resume', sectionId,
        courseId: row.courseId ?? undefined, targetIds: JSON.parse(String(row.targetIds)),
      })
      return { ...source, links, sectionId }
    }
  }
  return { ...source, links: undefined, sectionId: undefined }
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
