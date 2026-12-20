import type { TargetKind } from './evidence.ts'
export const kinds = ['quiz', 'midterm', 'final', 'homework'] as const
export type Ref = { file: string; page: number }
export type Deadline = {
  title: string
  date: string
  kind: (typeof kinds)[number]
  weight: number | null
  scope: 'unknown' | 'cumulative' | 'selected'
  sections: string[]
  targets: string[]
  exclude: string[]
  notes: string
  archived: boolean
  source?: Ref
}
export const blankEvent = (): Deadline => ({
  title: '',
  date: '',
  kind: 'quiz',
  weight: null,
  scope: 'unknown',
  sections: [],
  targets: [],
  exclude: [],
  notes: '',
  archived: false,
})
export type Candidate = Ref & {
  level?:import('./evidence.ts').SkillLevel
  action?:string
  countsWhen?:string
  title: string
  kind: TargetKind
  section: string
  subsection?: string
  sortOrder?: number
  prerequisite: string
}
export type Plan = {
  brief: string
  style: string
  notes: string
  refs: Ref[]
  events: Deadline[]
  stamp: string
}
export type Snapshot = {
  sections?: {id:string;title:string}[]
  plan: Plan
  revision: string
  stamp: string
  agenda: string
  files: {
    id: string
    name: string
    professor: string
    outline: { title: string; chapter: string; from: number; to: number }[]
  }[]
  existing: {
    id: string
    title: string
    section: string | null
    subsection?: string | null
    sortOrder?: number | null
  }[]
}
export type Proposal = Pick<Plan, 'brief' | 'style' | 'refs' | 'events'> & { targets: Candidate[] }
