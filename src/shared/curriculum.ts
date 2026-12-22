import type { SkillLevel, TargetKind } from './evidence.ts'

export const MAX_ANALYSIS_GROUPS = 12
export const ANALYSIS_GROUP_PAGES = 6
export const ANALYSIS_GROUP_CHARS = 20000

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
  covered?: Range[]
}
export type Skill = {
  sharedTitle?: string
  link?: string
  suggestedLink?: string
  suggestedLinkScore?: number
  evidence?: string
  id?: string
  title: string
  action?: string
  countsWhen?: string
  kind: TargetKind
  page?: number
  prerequisite?: string
  level?: string
}
export type Outline = { topics: Topic[]; known: boolean; analyzed?: Record<string, string> }
export type Change =
  | { op: 'regroup'; id: string; parent?: string; excludeFurniture?: boolean }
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
  | { op: 'link'; id: string; target: string; proposalId?: string }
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
  // Only an ungraded introduction can use a shorter time box.
  introductory?: boolean
  examPrep?: { date: string; minutes: number }
}
export type FileRead = {
  total: number
  transcribed: number
  text: 'vision' | 'partial' | 'raw'
  toc: number
  outline: string
  analyzed: boolean
}
export type CourseView = {
  running?: boolean
  proposal?: Analysis
  job?: { key: string; progress: JobProgress }
  primary?: string
  files: {
    id: string
    name: string
    role: string
    pages: number
    visionPending?: number[]
    stamp: string
    read?: FileRead
  }[]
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
  skills: {
    id: string
    title: string
    active: number
    kind: TargetKind
    level: SkillLevel
    action: string
    countsWhen: string
    sourceFileId: string | null
    sourcePage: number | null
  }[]
  history: { key: string; note: string; at: number; canUndo: boolean }[]
  warnings: string[]
  recommendations: Recommendation[]
  assessmentPace?: { date: string; detail: string }[]
}
export type PreparationStep = {
  id: string
  phase: 'source' | 'vision' | 'analyze' | 'validate' | 'review' | 'saved'
  label: string
  detail?: string
  status: 'queued' | 'running' | 'done' | 'error' | 'skipped' | 'paused'
  startedAt?: number
  endedAt?: number
}
export type JobProgress = {
  preparation?: {
    trace: PreparationStep[]
    sectionsDone: { id: string; title: string; outcome: 'complete' | 'partial' | 'failed' }[]
    sections: string[]
    paused: boolean
    done: number
    steps: number
    vision: number
    visionDone: number
    sectionsAnalyzed: number
    activity: {
      state: 'idle' | 'waiting' | 'validating' | 'paused' | 'failed' | 'completed'
      reason?: string
      label: string
      startedAt?: number
      request?: string
      section?: string
      stream?: { kind: 'reasoning' | 'writing'; characters: number; chunks: number; at: number }
    }
  }
  version: 1
  stage: 'scanning' | 'extracting' | 'validating'
  dispatches: number
  section?: string
  chunk?: number
  total?: number
  label: string
  startedAt: number
  route: string
}
export type Analysis = {
  batch?: Analysis[]
  key: string
  revision: string
  section?: string
  gaps: string[]
  notes?: string[]
  topics: (Topic & { existing?: string; before?: string })[]
  skills: (Skill & { id: string })[]
  complete: boolean
  dispatches: number
  ranges: Range[]
}
export type PreparationQuote = {
  key: string
  revision: string
  route: string
  calls: number
  planned: number
  sectionCalls: Record<string, number>
  analysisUsd: number | null
  files: {
    file: string
    name: string
    pages: number[]
    reuse: number
    vision?: Omit<import('./sources.ts').ConversionQuote, 'token'>
  }[]
}
