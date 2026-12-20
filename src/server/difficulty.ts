import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { difficulties, type Basis } from '../shared/evidence.ts'

export const difficultySQL = `CREATE TABLE IF NOT EXISTS card_basis(
 blockId TEXT PRIMARY KEY REFERENCES study_cards(blockId) ON DELETE CASCADE,
 intent TEXT NOT NULL, statement TEXT NOT NULL, bases TEXT NOT NULL CHECK(json_valid(bases))
) STRICT;`

// Preserve case and operators in the exact match. Strip presentation labels only.
const clean = (text: string) =>
  text
    .trim()
    .replace(/^(?:review|practice|retry)\s*:\s*/i, '')
    .replace(/^(?:(?:problem|exercise|question|q)\s*)?\d+[.):]\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
export const exerciseKey = (text: string) =>
  createHash('sha256').update(clean(text).replace(/\s/g, '')).digest('hex')

export function recallOnly(text: string) {
  const question = clean(text)
  return /^(?:state|define|recall|name|list|recite|(?:write|give|provide) (?:the |a )?(?:precise |full |exact )?(?:definition|statement)|what is (?:the )?definition)\b/i.test(question) &&
    !/\b(?:and|then) (?:prove|show|construct|solve|apply)\b/i.test(question)
}

// A page is a locator, not proof that this question tested every skill on it.
// Require a matching task and subject even within a single past-paper page.
function matchesDemand(question: string, kind: string, title: string, action: string) {
  const recall = kind === 'definition' || kind === 'theorem'
  if (recall !== recallOnly(question)) return false
  if (clean(action) === question || clean(title) === question) return true
  const instruction = /^(?:please\s+)?(\p{L}+)\b/iu
  const verb = (s: string) => s.match(instruction)?.[1]?.toLowerCase()
  const task = verb(question)
  if (!task) return false
  if (kind === 'proof' && !/^(prove|show|justify|demonstrate)$/i.test(task ?? '')) return false
  const terms = (s: string) => (s.toLowerCase().match(/\p{L}{3,}/gu) ?? [])
    .filter(w => !/^(the|for|with|and|from|that|this|given|each|definition|theorem|precise|full|exact|statement|complete|formal)$/.test(w))
  const asked = new Set(terms(question.replace(instruction,'')))
  return [action,title].some(s => {
    if (!recall && verb(s)!==task) return false
    const subject = terms(verb(s)===task ? s.replace(instruction,'') : s)
    return subject.length > 0 && subject.every(word => asked.has(word))
  })
}

export function freezeCard(
  db: DatabaseSync,
  block: string,
  intent: unknown,
  problem: string,
  ids: string[],
  practice: boolean,
) {
  if (intent !== undefined && !difficulties.some((x) => x === intent))
    throw Object.assign(Error('Unknown difficulty'), { statusCode: 400 })
  const bases: Record<string, Basis> = Object.create(null)
  const question = clean(problem)
  if (
    practice &&
    ids.length &&
    question.length >= 16 &&
    db.prepare("SELECT 1 FROM sqlite_master WHERE name='source_meta'").get()
  ) {
    const lookup =
      db.prepare(`SELECT p.fileId,p.number,coalesce(r.markdown,p.text) body,m.professor,m.role,t.kind,t.title,t.action
     FROM targets t JOIN files f ON f.id=t.sourceFileId AND f.courseId=t.courseId
     JOIN pages p ON p.fileId=f.id JOIN source_meta m ON m.fileId=f.id
     LEFT JOIN transcripts r ON r.fileId=p.fileId AND r.number=p.number
     WHERE t.id=? AND f.role!='solutions' AND m.role IN ('past_exam','textbook','homework','material')
     AND (p.number=t.sourcePage OR m.role='past_exam' AND instr(lower(coalesce(r.markdown,p.text)),lower(t.title))>0)
     ORDER BY p.number`)
    for (const id of ids)
      for (const row of lookup.iterate(id)) {
        const match = String(row.body)
          .split(/\n(?=\s*(?:problem|exercise|question|q)\s*\d+[.):]\s+)/i)
          .some((part) => clean(part) === question)
        if (!match || !matchesDemand(question,String(row.kind),String(row.title),String(row.action))) continue
        const recognition =
          /\b(?:choose|select|which of|true or false|multiple choice)\b/i.test(question) ||
          /\(a\).+\(b\)/i.test(question)
        const production =
          !recognition &&
          (!['definition', 'theorem'].includes(String(row.kind)) ||
            (/^(?:state|give|write|provide|recite)\b/i.test(question) &&
              /\b(full|complete|precise|formal|exact)\b/i.test(question)))
        const level =
          intent === 'foundational' ? 'foundational' : row.role === 'past_exam' && row.professor === 'same'
            ? 'exam'
            : 'standard'
        bases[id] = {
          file: String(row.fileId),
          page: Number(row.number),
          key: exerciseKey(problem),
          level,
          production,
        }
        break
      }
  }
  db.prepare('INSERT INTO card_basis VALUES(?,?,?,?)').run(
    block,
    String(intent ?? 'unknown'),
    problem,
    JSON.stringify(bases),
  )
}
