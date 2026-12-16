import type { DatabaseSync } from 'node:sqlite'
import {
  retires,
  type ScheduleFormat,
} from './reviews.ts'
import type {
  Assignment,
  AssignmentPart,
  AssignmentStatus,
  BriefObservation,
  BriefProblem,
  BriefSource,
  BriefTarget,
  StudyBrief,
} from '../shared/chat.ts'

function clip(value: unknown, max: number): string {
  const text = String(value ?? '')
    .toWellFormed()
    .replace(/\0/g, '')
  const chars = Array.from(text)
  return chars.length <= max ? text : chars.slice(0, max - 1).join('') + '…'
}

function placeholders(values: readonly string[]) {
  return values.map(() => '?').join(',')
}

type BlockRow = {
  id: string
  title: string
  problem: string
  mode: string
  status: string
  elapsedMs: number
  kind: string | null
}

type ObservationRow = BriefObservation & {
  targetKind: string
  format: string
  workRevision: number | null
  turnStatus: string | null
  submittedAt: number
  eligible: boolean
}

type TargetRow = {
  id: string
  title: string
  kind: string
  sourceFileId: string | null
  sourcePage: number | null
  sourceName: string | null
}

type InternalProblem = BriefProblem

function sourceOf(row: TargetRow): BriefSource | undefined {
  if (!row.sourceFileId || row.sourcePage === null || row.sourcePage === undefined) return undefined
  return {
    fileId: row.sourceFileId,
    name: row.sourceName ?? 'Source',
    page: row.sourcePage,
  }
}

// Effective observations for blocks plus whether each one can verify an assignment
// part: its own completed revision-0 attempt in that block, written format, independent
// correct, and the target's countsWhen format still retires. This is deliberately
// per-block instead of reusing Today's already-credited set so two sibling parts of
// the same exercise set can verify independently on the same day.
function evidenceForBlocks(db: DatabaseSync, blockIds: string[]): Map<string, ObservationRow[]> {
  const out = new Map<string, ObservationRow[]>()
  if (!blockIds.length) return out
  const rows = db
    .prepare(
      `SELECT a.blockId, a.id AS attemptId, o.targetId, t.title AS targetTitle, t.kind AS targetKind,
              o.outcome, o.help, o.failureMode, o.reason, o.sourceRef, o.revision, a.submittedAt,
              coalesce(f.format, CASE WHEN c.kind='check' THEN 'recall' ELSE 'written' END) AS format,
              w.revision AS workRevision, tu.status AS turnStatus
       FROM observations o
       JOIN assessments s ON s.id=o.assessmentId AND s.effective=1
       JOIN attempts a ON a.id=o.attemptId
       JOIN targets t ON t.id=o.targetId
       LEFT JOIN focus f ON f.blockId=a.blockId
       LEFT JOIN study_cards c ON c.blockId=a.blockId
       LEFT JOIN attempt_work w ON w.attemptId=a.id AND w.revision=0
       LEFT JOIN turns tu ON tu.id=w.turnId
       WHERE a.blockId IN (${placeholders(blockIds)})
         AND o.targetId IN (SELECT value FROM json_each(a.intended))
       ORDER BY a.submittedAt, o.rowid`,
    )
    .all(...blockIds) as Omit<ObservationRow, 'eligible' | 'blockTitle' | 'source'>[]
  for (const row of rows) {
    const eligible =
      row.workRevision === 0 &&
      row.turnStatus === 'complete' &&
      row.revision === 0 &&
      row.outcome === 'correct' &&
      row.help === 'independent' &&
      retires(row.targetKind as never, row.format as ScheduleFormat)
    const existing = out.get(row.blockId) ?? []
    existing.push({
      ...row,
      blockTitle: '',
      eligible,
      failureMode: row.failureMode ?? null,
    })
    out.set(row.blockId, existing)
  }
  // Fill target source links and block titles after collecting targets.
  const all = [...out.values()].flat()
  if (!all.length) return out
  const blocks = new Map(
    (db
      .prepare(`SELECT id,title FROM blocks WHERE id IN (${placeholders(blockIds)})`)
      .all(...blockIds) as { id: string; title: string }[]).map((b) => [b.id, b.title]),
  )
  const targets = targetsForIds(db, all.map((o) => o.targetId))
  for (const [blockId, list] of out) {
    out.set(
      blockId,
      list.map((o) => ({
        ...o,
        blockTitle: blocks.get(blockId) ?? '',
        source: targets.get(o.targetId)?.source,
      })),
    )
  }
  return out
}

function targetsForIds(db: DatabaseSync, ids: string[]): Map<string, BriefTarget> {
  const unique = [...new Set(ids)]
  if (!unique.length) return new Map()
  const rows = db
    .prepare(
      `SELECT t.id,t.title,t.kind,f.id AS sourceFileId,t.sourcePage,f.name AS sourceName
       FROM targets t LEFT JOIN files f ON f.id=t.sourceFileId AND f.role!='solutions'
       WHERE t.id IN (${placeholders(unique)})`,
    )
    .all(...unique) as TargetRow[]
  return new Map(rows.map((row) => [row.id, targetOf(row)]))
}

function targetOf(row: TargetRow): BriefTarget {
  const source = sourceOf(row)
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    ...(source ? { source } : {}),
  }
}

function targetsByBlock(db: DatabaseSync, blockIds: string[]): Map<string, BriefTarget[]> {
  const out = new Map<string, string[]>()
  if (!blockIds.length) return new Map()
  const add = (blockId: string, targetId: string) => {
    if (!blockId || !targetId) return
    const list = out.get(blockId) ?? []
    if (!list.includes(targetId)) list.push(targetId)
    out.set(blockId, list)
  }
  for (const row of db
    .prepare(`SELECT blockId,targetIds FROM card_links WHERE blockId IN (${placeholders(blockIds)})`)
    .all(...blockIds) as { blockId: string; targetIds: string }[]) {
    try {
      const parsed = JSON.parse(row.targetIds)
      if (Array.isArray(parsed))
        for (const id of parsed) if (typeof id === 'string') add(row.blockId, id)
    } catch {}
  }
  for (const row of db
    .prepare(
      `SELECT a.blockId,j.value AS targetId
       FROM attempts a JOIN json_each(a.intended) j
       WHERE a.blockId IN (${placeholders(blockIds)})`,
    )
    .all(...blockIds) as { blockId: string; targetId: string }[])
    add(row.blockId, row.targetId)
  for (const row of db
    .prepare(
      `SELECT f.blockId,k.targetId FROM focus f JOIN tasks k ON k.id=f.taskId
       WHERE f.blockId IN (${placeholders(blockIds)}) AND k.targetId IS NOT NULL`,
    )
    .all(...blockIds) as { blockId: string; targetId: string }[])
    add(row.blockId, row.targetId)
  const targets = targetsForIds(db, [...out.values()].flat())
  return new Map(
    [...out.entries()].map(([blockId, ids]) => [
      blockId,
      ids.map((id) => targets.get(id)).filter((t): t is BriefTarget => !!t),
    ]),
  )
}

function blockRowsFor(db: DatabaseSync, blockIds: string[]): BlockRow[] {
  if (!blockIds.length) return []
  const rows = db
    .prepare(
      `SELECT b.id,b.title,b.problem,b.mode,b.status,b.elapsedMs,sc.kind
       FROM blocks b LEFT JOIN study_cards sc ON sc.blockId=b.id
       WHERE b.id IN (${placeholders(blockIds)})`,
    )
    .all(...blockIds) as BlockRow[]
  const byId = new Map(rows.map((r) => [r.id, r]))
  return blockIds.map((id) => byId.get(id)).filter((r): r is BlockRow => !!r)
}

function problemsForBlocks(
  db: DatabaseSync,
  blockIds: string[],
  evidence?: Map<string, ObservationRow[]>,
) {
  const blocks = blockRowsFor(db, blockIds)
  const targets = targetsByBlock(db, blockIds)
  const ev = evidence ?? evidenceForBlocks(db, blockIds)
  const problems: InternalProblem[] = blocks.map((b) => {
    const list = (ev.get(b.id) ?? []).slice(-24)
    const t = targets.get(b.id) ?? []
    const verified = list.some((o) => o.eligible)
    return {
      blockId: b.id,
      title: b.title,
      problem: clip(b.problem, 1200),
      role: b.kind ?? b.mode,
      status: b.status,
      elapsedMs: b.elapsedMs,
      measuredTime: b.elapsedMs > 0,
      verified,
      targets: t,
      observations: list.map(({ eligible: _eligible, targetKind: _kind, format: _format, workRevision: _work, turnStatus: _turn, submittedAt: _submitted, ...o }) => o),
    }
  })
  return { blocks, targets, evidence: ev, problems }
}

function isStrength(o: BriefObservation) {
  return o.outcome === 'correct' && o.help === 'independent'
}

function isSticking(o: BriefObservation) {
  if (o.outcome === 'unclear') return false
  return o.outcome === 'partial' || o.outcome === 'missed' || o.help === 'assisted' || !!o.failureMode
}

export function buildAssignments(
  db: DatabaseSync,
  _now: number,
  filter: { parentId?: string | null; blockId?: string | null } = {},
): Assignment[] {
  let rows: { id: string; parentId: string; afterOrdinal: number; title: string }[]
  if (filter.blockId || filter.parentId) {
    const parentId = filter.parentId ?? ''
    const blockId = filter.blockId ?? ''
    rows = db
      .prepare(
        `SELECT DISTINCT a.id,a.parentId,a.afterOrdinal,a.title,a.createdAt
         FROM assignments a LEFT JOIN assignment_parts p ON p.assignmentId=a.id
         WHERE (?!='' AND a.parentId=?) OR (?!='' AND p.blockId=?)
         ORDER BY a.afterOrdinal,a.createdAt,a.rowid`,
      )
      .all(parentId, parentId, blockId, blockId) as never
  } else {
    rows = db
      .prepare('SELECT id,parentId,afterOrdinal,title FROM assignments ORDER BY createdAt,rowid')
      .all() as never
  }
  if (!rows.length) return []
  const assignments: Assignment[] = []
  for (const a of rows) {
    const partRows = db
      .prepare(
        `SELECT p.ordinal,p.blockId,b.title,b.problem,b.status,b.elapsedMs
         FROM assignment_parts p JOIN blocks b ON b.id=p.blockId
         WHERE p.assignmentId=? ORDER BY p.ordinal`,
      )
      .all(a.id) as {
      ordinal: number
      blockId: string
      title: string
      problem: string
      status: string
      elapsedMs: number
    }[]
    const blockIds = partRows.map((r) => r.blockId)
    const targets = targetsByBlock(db, blockIds)
    const evidence = evidenceForBlocks(db, blockIds)
    const parts: AssignmentPart[] = partRows.map((p) => ({
      blockId: p.blockId,
      ordinal: p.ordinal,
      title: p.title,
      problem: clip(p.problem, 1200),
      status: p.status,
      elapsedMs: p.elapsedMs,
      measuredTime: p.elapsedMs > 0,
      verified: (evidence.get(p.blockId) ?? []).some((o) => o.eligible),
      active: p.status === 'active',
      targets: targets.get(p.blockId) ?? [],
    }))
    const verified = parts.filter((p) => p.verified).length
    const complete = parts.length > 0 && verified === parts.length
    const anyActive = parts.some((p) => p.status === 'active')
    const anyOpen = parts.some((p) => p.status !== 'finished')
    const status: AssignmentStatus = complete
      ? 'complete'
      : anyActive
        ? 'active'
        : anyOpen
          ? 'paused'
          : 'incomplete'
    assignments.push({
      id: a.id,
      title: a.title,
      parentId: a.parentId,
      afterOrdinal: a.afterOrdinal,
      status,
      complete,
      verified,
      total: parts.length,
      parts,
    })
  }
  return assignments
}

export function buildStudyBrief(
  db: DatabaseSync,
  blockId: string,
  _now: number,
): StudyBrief | undefined {
  const block = db
    .prepare(
      `SELECT b.id,b.title,b.problem,b.mode,b.status,b.elapsedMs,sc.kind
       FROM blocks b LEFT JOIN study_cards sc ON sc.blockId=b.id WHERE b.id=?`,
    )
    .get(blockId) as BlockRow | undefined
  if (!block) return undefined
  const membership = db
    .prepare(
      `SELECT a.id,a.title,p.ordinal,(SELECT count(*) FROM assignment_parts WHERE assignmentId=a.id) AS total
       FROM assignment_parts p JOIN assignments a ON a.id=p.assignmentId WHERE p.blockId=?`,
    )
    .get(blockId) as { id: string; title: string; ordinal: number; total: number } | undefined
  let assignmentSummary: StudyBrief['assignment']
  let includedIds = [blockId]
  if (membership) {
    const all = buildAssignments(db, _now, { blockId })
    const assignment = all.find((a) => a.id === membership.id)
    const allPartIds = db
      .prepare('SELECT blockId FROM assignment_parts WHERE assignmentId=? ORDER BY ordinal')
      .all(membership.id) as { blockId: string }[]
    // Non-finished parts never expose sibling observations through their own brief.
    includedIds = block.status === 'finished' ? allPartIds.map((r) => r.blockId) : [blockId]
    assignmentSummary = {
      id: membership.id,
      title: membership.title,
      position: membership.ordinal + 1,
      total: membership.total,
      verified: assignment?.verified ?? 0,
      complete: assignment?.complete ?? false,
      status: assignment?.status ?? 'paused',
    }
  }
  const { problems } = problemsForBlocks(db, includedIds)
  const observations = problems.flatMap((p) => p.observations)
  return {
    blockId: block.id,
    title: block.title,
    kind: block.kind ?? block.mode,
    elapsedMs: block.elapsedMs,
    measuredTime: block.elapsedMs > 0,
    ...(assignmentSummary ? { assignment: assignmentSummary } : {}),
    problems,
    strengths: observations.filter(isStrength).slice(-12),
    stickingPoints: observations.filter(isSticking).slice(-12),
  }
}
