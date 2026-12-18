import type { TargetKind } from './evidence.ts'

export type Scope = 'included' | 'excluded' | 'uncertain'
export type Range = { file: string; from: number; to: number; stamp: string }
export type Topic = {
  id: string
  title: string
  parent?: string
  scope: Scope
  reason: string
  source?: Range
  pace?: 'partial' | 'through'
  reported?: string
  familiar?: boolean
  locked?: boolean
  detail?: 'partial' | 'mapped'
  dependencies?: Range[]
}
export type Skill = {
  title: string
  kind: TargetKind
  page?: number
  prerequisite?: string
  level?: string
}
export type Outline = { topics: Topic[]; known: boolean; analyzed?: Record<string, string> }
export type Change =
  | { op: 'add'; title: string; parent?: string; scope?: Scope; source?: Range; reason?: string }
  | {
      op: 'edit'
      id: string
      title?: string
      scope?: Scope
      pace?: Topic['pace'] | 'unknown'
      familiar?: boolean
      move?: number
      release?: boolean
      source?: Range
    }
  | { op: 'link'; id: string; target: string }
  | { op: 'skill'; id: string; skill: Skill }
  | { op: 'boundaries'; known: boolean }
  | { op: 'undo'; key: string }
export type CourseWrite = { key: string; revision: string; changes: Change[] }
export type Recommendation = {
  courseId: string
  id: string
  title: string
  why: string
  minutes: number
  target?: string
  card?: string
  range?: { low: number; high: number }
  priority: number
}
export type CourseView = {
  running?: boolean
  primary?: string
  files: { id: string; name: string; role: string; pages: number; stamp: string }[]
  nextEvent?: { title: string; date: string }
  revision: string
  known: boolean
  title: string
  topics: (Topic & {
    effective: Scope
    stale: boolean
    attempts: number
    targets: string[]
    history: { blockId: string; title: string }[]
  })[]
  skills: { id: string; title: string; active: number }[]
  history: { key: string; note: string; at: number; canUndo: boolean }[]
  warnings: string[]
  recommendations: Recommendation[]
}
export type Analysis = {
  key: string
  revision: string
  section?: string
  gaps: string[]
  topics: (Topic & { existing?: string; before?: string })[]
  skills: Skill[]
  complete: boolean
  dispatches: number
  ranges: Range[]
}
