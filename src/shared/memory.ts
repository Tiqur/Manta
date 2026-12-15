export type MemoryEntry = { text: string; day: string; manual: boolean }
export type StudyMemory = { revision: string; automatic: boolean; entries: MemoryEntry[] }
export const maxNotes = 20
export const maxNoteLength = 300
export const memoryLimit = 3000

export function validMemory(value: unknown): value is StudyMemory {
  const m = value as StudyMemory
  return !!m && typeof m.revision === 'string' && m.revision.length <= 64 &&
    typeof m.automatic === 'boolean' && Array.isArray(m.entries) && m.entries.length <= maxNotes &&
    m.entries.every(e => e && typeof e.text === 'string' && e.text.trim() && e.text.length <= maxNoteLength &&
      !e.text.includes('\0') && typeof e.manual === 'boolean' && typeof e.day === 'string' && /^\d{4}-\d\d-\d\d$/.test(e.day)) &&
    m.entries.reduce((n, e) => n + e.text.length, 0) <= memoryLimit
}
