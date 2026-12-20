import type { Difficulty, Level, Readiness, TargetBucket, TargetKind } from './evidence.ts'

export type ReadinessLevel = 0 | 1 | 2 | 3 | 4

export const readinessLevelLabels: Record<ReadinessLevel, string> = {
  0: 'Untested',
  1: 'Weak',
  2: 'Std/Found.',
  3: 'Exam',
  4: 'Delayed',
}

export const readinessLevelLong: Record<ReadinessLevel, string> = {
  0: 'Untested or unknown difficulty',
  1: 'Weak (missed or assisted)',
  2: 'Standard or foundational only',
  3: 'Exam-level, short interval',
  4: 'Delayed exam-level',
}

export type KindMeta = { short: string; label: string; bucket: TargetBucket }

export const kindMeta: Record<TargetKind, KindMeta> = {
  definition: { short: 'DEF', label: 'Definitions', bucket: 'theory' },
  theorem: { short: 'THM', label: 'Theorems', bucket: 'theory' },
  proof: { short: 'PROOF', label: 'Proofs', bucket: 'theory' },
  connection: { short: 'CONN', label: 'Connections', bucket: 'theory' },
  procedure: { short: 'PROC', label: 'Procedures', bucket: 'computation' },
  problem_family: { short: 'PROB', label: 'Problem families', bucket: 'computation' },
}

export type CoverageCounts = {
  unknown: number
  weak: number
  lower: number
  once: number
  delayed: number
  overdue: number
  due: number
  unknownDifficulty: number
  ready: number
  total: number
  latest: number
}

export type CoverageWithBuckets = CoverageCounts & {
  theory: CoverageCounts
  computation: CoverageCounts
  imbalance: TargetBucket | null
}

export type ScheduleSnapshot = {
  status: 'untested' | 'assisted' | 'missed' | 'independent'
  intervalIndex: number | null
  dueKey: string | null
  due: boolean
  lastFailureMode: string | null
  lastAt: number | null
  advances: number
  retainedDays?: number
  readiness?: Readiness
}

export type TargetAttempt = {
  observationId: string
  assessmentId: string
  attemptId: string
  blockId: string
  blockTitle: string
  submittedAt: number
  date: string
  revision: number
  outcome: string
  help: string
  failureMode: string | null
  reason: string
  sourceRef: string
  assessmentSource: string
}

export type PrerequisiteChip = {
  id: string
  title: string
  kind: TargetKind
  relation: string
  conditions: string | null
  status: string
  band: string
  due: boolean
}

export type TargetReadiness = {
  id: string
  title: string
  kind: TargetKind
  bucket: TargetBucket
  section: string
  subsection: string
  countsWhen: string
  action: string
  schedule: ScheduleSnapshot
  readiness: Readiness | null
  readinessLevel: ReadinessLevel
  readinessLabel: string
  readinessDetail: string
  maxIndependentDifficulty: Difficulty | null
  source: { fileId: string; name: string; page: number } | null
  prerequisites: PrerequisiteChip[]
  attempts: TargetAttempt[]
}

export type KindReadiness = {
  kind: TargetKind
  label: string
  short: string
  bucket: TargetBucket
  total: number
  ready: number
  examReady: number
  standardOnly: number
  weak: number
  untested: number
  once: number
  delayed: number
  due: number
  overdue: number
  topFailureMode: string | null
}

export type SubsectionReadiness = {
  subsection: string
  sortOrder: number | null
  counts: CoverageCounts
  targets: TargetReadiness[]
}

export type SectionReadiness = {
  section: string
  sortOrder: number | null
  counts: CoverageCounts
  theory: CoverageCounts
  computation: CoverageCounts
  imbalance: TargetBucket | null
  byKind: Record<TargetKind, KindReadiness>
  subsections: SubsectionReadiness[]
}

export type OutcomeEvidence = {
  targetId: string
  targetTitle: string
  blockId: string
  blockTitle: string
  attemptId: string
  submittedAt: number
  date: string
  outcome: string
  help: string
  failureMode: string | null
  level: Level | null
  task: string
}

export type OutcomeIntervention =
  | {
      type: 'observation'
      attemptId: string
      blockId: string
      blockTitle: string
      submittedAt: number
      date: string
      help: string
      outcome: string
    }
  | {
      type: 'lesson'
      blockId: string
      blockTitle: string
      submittedAt: number
      date: string
    }

export type RetentionOpportunity = {
  status: 'passed' | 'failed' | 'missing-follow-up' | 'pending-window'
  targetId: string
  targetTitle: string
  success: OutcomeEvidence
  followUp: (OutcomeEvidence & { days: number }) | null
  windowEndDay: string
}

export type RetentionMetric = {
  label: string
  rule: string
  window: { fromDays: number; toDays: number }
  numerator: number
  denominator: number
  failed: number
  missing: number
  pending: number
  sampleSize: number
  rate: number | null
  opportunities: RetentionOpportunity[]
}

export type RecoveryOpportunity = {
  status: 'independent' | 'assisted' | 'not-recovered' | 'missing-follow-up' | 'pending-window'
  targetId: string
  targetTitle: string
  source: OutcomeEvidence
  followUp: (OutcomeEvidence & { days: number }) | null
}

export type RecoveryMetric = {
  label: string
  rule: string
  window: { minDays: number }
  numerator: number
  denominator: number
  independentRecovered: number
  assistedRecovered: number
  notRecovered: number
  missing: number
  pending: number
  sampleSize: number
  rate: number | null
  opportunities: RecoveryOpportunity[]
}

export type RecurringFailureEvidence = OutcomeEvidence & {
  afterIntervention: boolean
  intervention: OutcomeIntervention | null
}

export type RecurringFailureMode = {
  mode: string
  targetCount: number
  taskCount: number
  repeatedFailures: number
  evidence: RecurringFailureEvidence[]
}

export type CourseOutcomes = {
  observationWindow: {
    from: number | null
    to: number | null
    asOf: number
    today: string
  }
  retention: RetentionMetric
  recovery: RecoveryMetric
  recurringFailures: RecurringFailureMode[]
  calibration: { available: false; note: string }
}

export type MilestoneScopeReadiness = {
  title: string
  date: string
  kind: string
  days: number
  scope: 'unknown' | 'cumulative' | 'selected'
  counts: CoverageCounts | null
  theory: CoverageCounts | null
  computation: CoverageCounts | null
  imbalance: TargetBucket | null
}

export type ExcludedTarget = {
  id: string
  title: string
  kind: TargetKind
  section: string
}

export type CourseReadiness = CoverageCounts & {
  sectionOptions: {id:string;label:string}[]
  gaps:{titles:string[]; uncertain:number; known:boolean; next:'Add materials'|'Build course'|'Resume review'|'Detail a section'; included:number; mapped:number; partial:number; sections:{id:string; title:string; source:boolean; stale:boolean}[]}
  courseId: string
  title: string | null
  asOf: number
  today: string
  examReady: number
  standardOnly: number
  untested: number
  excluded: number
  excludedTargets: ExcludedTarget[]
  disclaimer: string
  theory: CoverageCounts
  computation: CoverageCounts
  imbalance: TargetBucket | null
  sections: SectionReadiness[]
  outcomes: CourseOutcomes
  milestones: MilestoneScopeReadiness[]
}

// Filter chips shared between the readiness UI and tests.
export type ReadinessFilter = 'all' | 'theory' | 'computation' | 'due' | 'needs-exam' | 'weak'

export function matchesReadinessFilter(target: TargetReadiness, filter: ReadinessFilter) {
  if (filter === 'all') return true
  if (filter === 'theory' || filter === 'computation') return target.bucket === filter
  if (filter === 'due') return target.schedule.due || target.schedule.readiness?.overdue === true
  if (filter === 'needs-exam') return target.readinessLevel === 2
  return target.readinessLevel === 1
}
