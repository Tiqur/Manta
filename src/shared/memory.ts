export type MemorySource = {blockId:string; turnId:string; ordinal:number}
export type MemoryEntry = { text: string; day: string; manual: boolean; expiresOn?:string; source?:MemorySource }
export type StudyMemory = { revision: string; automatic: boolean; entries: MemoryEntry[]; archive?:MemoryEntry[] }
export const archiveLimit = 100
export const maxNotes = 20
export const maxNoteLength = 300
export const memoryLimit = 3000

export function validDay(day:unknown): day is string {
  return typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10)===day
}

function validEntry(e:MemoryEntry) {
  const s = e?.source
  return e && typeof e.text === 'string' && e.text.trim() && e.text.length <= maxNoteLength &&
    !e.text.includes('\0') && typeof e.manual === 'boolean' && validDay(e.day) &&
    (e.expiresOn === undefined || validDay(e.expiresOn)) &&
    (s === undefined || (s && [s.blockId,s.turnId].every(id=>typeof id==='string' && id.length>0 && id.length<=128) && Number.isSafeInteger(s.ordinal) && s.ordinal>0))
}

export function validMemory(value: unknown): value is StudyMemory {
  const m = value as StudyMemory
  return !!m && typeof m.revision === 'string' && m.revision.length <= 64 &&
    typeof m.automatic === 'boolean' && Array.isArray(m.entries) && m.entries.length <= maxNotes &&
    m.entries.every(validEntry) && (m.archive === undefined || (Array.isArray(m.archive) && m.archive.length<=archiveLimit && m.archive.every(validEntry))) &&
    m.entries.reduce((n, e) => n + e.text.length, 0) <= memoryLimit
}
