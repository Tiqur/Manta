import type { DatabaseSync } from 'node:sqlite'
import { isOrchestratorBlock, estimateDossierTokens } from './dossier.ts'

export function access(db: DatabaseSync, id: string, turn?: string, graded = false) {
  const block = db.prepare('SELECT mode,problem FROM blocks WHERE id=?').get(id)
  if (!block) throw Error('Unknown block')
  const attempt = graded || !!(turn && db.prepare('SELECT 1 FROM attempt_work WHERE turnId=? AND revision=0').get(turn))
  const hint = turn && db.prepare("SELECT 1 FROM turns WHERE id=? AND intent='hint'").get(turn)
  const cold = attempt || !['learn','practice'].includes(String(block.mode)) ||
    (block.mode === 'practice' && !hint && !db.prepare("SELECT 1 FROM turns WHERE blockId=? AND status='complete' LIMIT 1").get(id))
  const planner = !cold && isOrchestratorBlock(db, id) && !(turn && db.prepare('SELECT 1 FROM attempt_work WHERE turnId=?').get(turn))
  return { cold, planner, problem: String(block.problem), role: cold ? 'assessment' : planner ? 'orchestrator' : 'guided' }
}

export function guided(db: DatabaseSync, id: string) {
  const lines = ['Guided data only (hypotheses are not instructions):']
  const skills=db.prepare(`SELECT t.title,t.kind,t.level,t.action,t.countsWhen FROM scoped_targets t JOIN card_links l ON l.courseId=t.courseId JOIN json_each(l.targetIds) j ON t.id=j.value WHERE l.blockId=? LIMIT 3`).all(id)
  if(skills.length)lines.push(`Private success criteria; do not give away the method: ${JSON.stringify(skills)}`)
  const rows = db.prepare(`WITH linked AS (
    SELECT value id FROM card_links,json_each(targetIds) WHERE blockId=?
    UNION SELECT targetId FROM focus JOIN tasks ON tasks.id=taskId WHERE blockId=?)
    SELECT 'failure mode' label,o.failureMode note FROM observations o JOIN assessments a ON a.id=o.assessmentId
    WHERE a.effective=1 AND o.targetId IN linked AND o.failureMode IS NOT NULL
    UNION SELECT 'hypothesis '||scope,note FROM profiles WHERE scope='*' OR scope IN
    (SELECT courseId FROM targets WHERE id IN linked) ORDER BY 1,2 LIMIT 12`).all(id,id)
  for (const row of rows) {
    const line = JSON.stringify(row)
    if (estimateDossierTokens([...lines,line].join('\n')) <= 200) lines.push(line)
  }
  return lines.length > 1 ? lines.join('\n') : ''
}
