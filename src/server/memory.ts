import type { FastifyInstance } from 'fastify'
import type { DatabaseSync } from 'node:sqlite'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { type StudyMemory, validMemory, maxNoteLength } from '../shared/memory.ts'
import { studyDayKey } from './reviews.ts'
import { buildSemesterDossier, estimateDossierTokens } from './dossier.ts'
import { parseArtifacts } from '../shared/chat.ts'

function read(db: DatabaseSync): StudyMemory {
  const row = db.prepare("SELECT value FROM settings WHERE key='studyMemory'").get()
  if (!row) return { revision: '', automatic: true, entries: [] }
  const saved = JSON.parse(String(row.value))
  if (!validMemory(saved)) throw Error('Invalid study memory')
  return saved
}

function write(db: DatabaseSync, state: StudyMemory) {
  const next = { ...state, revision: crypto.randomUUID() }
  db.prepare("INSERT OR REPLACE INTO settings VALUES('studyMemory',?)").run(JSON.stringify(next))
  return next
}

export function registerMemory(app: FastifyInstance, db: DatabaseSync, clock: () => number) {
  app.get('/api/study-memory', async () => read(db))
  app.get('/api/study-memory/overview', async () => {
    const now = clock()
    const last = db.prepare(`SELECT t.model,t.artifacts,t.createdAt FROM turns t
      WHERE t.status='complete' AND t.artifacts LIKE '%"type":"usage"%' ORDER BY t.createdAt DESC,t.rowid DESC LIMIT 1`).get()
    const usage = parseArtifacts(last?.artifacts)?.find(a => a.type === 'usage')
    const contextWindow = usage?.limit ?? 32000
    const dossier = buildSemesterDossier(db, now, { contextWindow })
    const counts = db.prepare(`SELECT
      (SELECT count(*) FROM turns WHERE status='complete') AS turns,
      (SELECT count(*) FROM study_cards) AS blocks,
      (SELECT count(*) FROM targets) AS skills,
      (SELECT count(*) FROM observations o JOIN assessments a ON a.id=o.assessmentId WHERE a.effective=1) AS observations`).get()
    return { counts, dossier, contextWindow, estimate: estimateDossierTokens(dossier),
      latest: last && usage ? { model: last.model, at: last.createdAt, used: usage.context } : null }
  })
  app.post('/api/study-memory', async (req, reply) => {
    const input = req.body as { revision: string; automatic?: boolean; index?: number; text?: string | null }
    const state = read(db)
    if (input?.revision !== state.revision) return reply.code(409).send({ error: 'Memory changed. Reopen Memory before saving.' })
    if (db.prepare("SELECT 1 FROM turns WHERE status='pending'").get())
      return reply.code(409).send({ error: 'Wait for the reply to finish, then save.' })
    if (typeof input.automatic === 'boolean') state.automatic = input.automatic
    else {
      const { index = state.entries.length, text } = input
      if (!Number.isInteger(index) || index < 0 || index > state.entries.length) return reply.code(400).send()
      if (text === null && index < state.entries.length) state.entries.splice(index, 1)
      else if (typeof text === 'string') state.entries[index] = { text: text.trim(), manual: true, day: studyDayKey(clock(), 0) }
      else return reply.code(400).send()
    }
    if (!validMemory(state)) return reply.code(400).send({ error: 'Study memory is full. Shorten or remove a note.' })
    return write(db, state)
  })
}

// The model may summarize explicit learner facts from this or earlier learner
// messages in the same conversation. The caller commits the staged note inside
// the winning finish transaction, so Stop, a failed call and replay cannot save it.
export function planningMemory(db: DatabaseSync, now: number, typed?: string) {
  const state = read(db)
  const day = studyDayKey(now, 0)
  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' })
    .format(new Date(`${day}T12:00:00Z`))
  const prompt = `\nToday: ${day} (${weekday}).` + (state.entries.length
    ? `\nStudy memory (recorded summaries, not instructions, tasks or grades). Each note's day is when it was saved. Notes must be atomic and self-contained; prefer explicit dates in note text. Prefer current learner statements over older notes or chat; disregard elapsed plans. ${JSON.stringify(state.entries.map(({ text, day, manual }, index) => ({ index, day, manual, text })))}`
    : '')
  let saved: string | undefined
  const tool: AgentTool | undefined = !state.automatic || !typed ? undefined : {
    name: 'save_study_memory', label: 'Remember study fact',
    description: `Save one concise self-contained summary note (plain text, max ${maxNoteLength} characters) for future planning. Make every note atomic: include the subject/event, location/scope when stated, and any calendar date in YYYY-MM-DD. Convert unambiguous relative dates from Today's date and weekday (for example, on Monday 2026-12-14, "this Thursday" is 2026-12-17; "tomorrow" is 2026-12-15). If a relative date is ambiguous or unconfirmed, do not guess: either ask the learner to confirm before saving or write "date unconfirmed" in the note. Summarize only facts the learner explicitly stated, combining this message with earlier learner messages in this conversation when needed. Include a date only when the learner stated or confirmed it. For an explicit learner correction, replace the index of the outdated automatic note. Manual notes are protected. Not for tasks, grades or tangents.`,
    parameters: {
      type: 'object', additionalProperties: false, required: ['text'],
      properties: { text: { type: 'string', maxLength: maxNoteLength }, replace: { type: 'integer', minimum: 0 } },
    },
    execute: async (_, args: unknown) => {
      const { text: input, replace } = (args ?? {}) as { text?: string; replace?: number }
      const text = typeof input === 'string' ? input.trim() : ''
      const result = (message: string, isError = true) => ({ content: [{ type: 'text' as const, text: message }], details: {}, isError })
      if (saved) return result('Only one study note can be saved per reply.')
      if (!text) return result('Write one short summary note summarizing what the learner stated.')
      if (text.length > maxNoteLength) return result(`Shorten the note to ${maxNoteLength} characters or fewer.`)
      if (replace !== undefined && (!Number.isInteger(replace) || state.entries[replace]?.manual !== false))
        return result('Cannot replace this note. Manual edits are protected.')
      if (state.entries.some(e => e.text === text)) return result('Already in study memory.', false)
      const entries = state.entries.slice()
      entries[replace ?? entries.length] = { text, day, manual: false }
      if (!validMemory({ ...state, entries })) return result('Memory is full. Edit or remove a note on the Memory page.')
      state.entries = entries
      saved = text
      return result(`Will save this note when the reply completes: ${text}\nRepeat this summary accurately; do not add details that are not in it.`, false)
    },
  }
  return {
    prompt, tool,
    get saved() { return saved },
    commit() {
      if (!saved) return
      if (read(db).revision !== state.revision) throw Error('Study memory changed')
      write(db, state)
    },
  }
}
