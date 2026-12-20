export const targetKinds = [
  'definition',
  'theorem',
  'procedure',
  'problem_family',
  'proof',
  'connection',
] as const
export type TargetKind = (typeof targetKinds)[number]

// Explicit Theory vs Computation mapping shared by readiness, planning, dossier and UI.
export type TargetBucket = 'theory' | 'computation'
export function targetBucket(kind: TargetKind | string): TargetBucket {
  return kind === 'procedure' || kind === 'problem_family' ? 'computation' : 'theory'
}

export const outcomes = ['correct', 'partial', 'missed', 'unclear'] as const
export type Outcome = (typeof outcomes)[number]

export const helpLevels = ['independent', 'assisted', 'unknown'] as const
export type HelpLevel = (typeof helpLevels)[number]

export const failureModes = [
  'recall',
  'recognition',
  'execution',
  'proof_gap',
  'variation',
  'pacing',
] as const
export type FailureMode = (typeof failureModes)[number]

export const skillLevels = ['foundational', 'standard', 'exam'] as const
export type SkillLevel = (typeof skillLevels)[number]
export function defaultCriterion(kind:TargetKind){
  if(kind==='definition'||kind==='theorem')return 'State precisely from memory with all hypotheses and quantifiers.'
  if(kind==='proof'||kind==='connection')return 'Give a complete rigorous argument independently without hints.'
  return 'Solve a fresh unlabeled problem independently without hints.'
}

export type Target = {
  id: string
  courseId?: string
  kind: TargetKind
  title: string
  action: string
  countsWhen: string
  level: SkillLevel
  sourceFileId?: string
  sourcePage?: number
  createdAt: number
}

export type Attempt = {
  id: string
  blockId: string
  promptAsShown: string
  intended: string[] // target IDs
  submittedAt: number
  originalRefs: string[] // e.g. turn:<id>, receipt:<room>:<deliveryId>, file:<id>
  helpRefs: string[] // hint turn IDs or assistance markers
  revisions: string[][] // revision 0 = originalRefs; revision k >= 1 = repair refs
  mode: string
  assessmentStatus: 'pending' | 'assessed' | 'disputed'
}

export type Observation = {
  id: string
  attemptId: string
  assessmentId: string // groups observations from one assessment pass
  targetId: string
  revision: number // 0 = first performance; >= 1 = repair
  sourceRef: string // validated against attempt's stored refs
  outcome: Outcome
  help: HelpLevel
  failureMode?: FailureMode
  reason: string
  createdAt: number
}

export type Assessment = {
  id: string
  attemptId: string
  turnId?: string // tutor turn that emitted it, if model-generated
  source: 'tutor' | 'user_override'
  effective: boolean // exactly one effective assessment per attempt
  supersedesId?: string
  note?: string
  createdAt: number
}
export const difficulties = ['foundational', 'standard', 'exam', 'variation'] as const
export type Difficulty = (typeof difficulties)[number]
export type Level = Exclude<Difficulty, 'variation'>
export type Basis = { level: Level; key: string; file: string; page: number; production: boolean }
export type Proof = Basis & { attemptId: string; at: number }
export type Readiness = {
  band: 'unknown' | 'weak' | 'lower' | 'once' | 'delayed'
  peak?: Proof
  current?: Proof
  lastExam?: Proof
  lastDelayedExam?: Proof
  overdue: boolean
  examDueKey?:string
  unknownDifficulty: boolean
  asOf: number | null
}
