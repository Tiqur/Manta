export const CHAT_UPLOADS_COURSE = 'chat-uploads'
export const providers = ['openai-codex', 'openrouter'] as const
export const DEFAULT_OPENROUTER_MODEL = 'deepseek/deepseek-v4.1-flash-1214'
export type Provider = (typeof providers)[number]
export type Effort = 'low' | 'medium' | 'high'
export type Choice = { provider: Provider; model: string; effort: Effort }
export const modelRoles = ['orchestrator', 'planner', 'curriculum', 'lesson', 'practice', 'scratch', 'detour'] as const
export type ModelRole = (typeof modelRoles)[number]
export type RoleOverrides = Partial<Record<ModelRole, Choice>>
export type Catalog = Record<
  Provider,
  { connected: boolean; models: string[]; environment: boolean }
>
export type PlanStepEvent = {
  id: string
  kind: 'barrier' | 'tool' | 'phase'
  toolName?: string
  label: string
  detail?: string
  status: 'running' | 'done' | 'error'
  startedAt: number
  endedAt?: number
}
export type TurnAttachment = {
  fileId: string
  bbox?: string | null
  noteName?: string | null
  pageNum?: number | null
}
export type Message = {
  usage?: TurnUsage
  retryText?: string
  feedback?: Feedback[]
  role: 'user' | 'assistant'
  text: string
  turnId?: string
  turnOrdinal?: number
  attachments?: TurnAttachment[]
  summary?: string
  progress?: string
  briefing?: PlanBriefing
  visual?: VisualSpec
  visualPending?: true
  artifact?: ToolArtifact
  taskChanges?: TaskChange[]
}
export type TurnUsage = {
  cached?: number
  uncached?: number
  type: 'usage'
  input: number
  output: number
  context: number
  limit: number
  seconds: number
  usd: number | null
  billed: boolean
}
export type ContextSnapshot = {
  report?: ContextReport
  system: string
  messages: { role: 'assistant' | 'user' | 'toolResult'; text: string }[]
  tools: { name: string; description: string; parameters: unknown }[]
  images: number
  limit: number
}
export type ContextReport = {role:string;model:string;window:number;reserve:number;overhead:number;images:number;dossier:number;problem:number;messages:number;omitted:number;reason:string;prefix?:string;tools?:string[]}
export type TextSource = 'vision' | 'manual' | 'raw'
export type SearchHit = { fileId: string; name: string; page: number; snippet: string; textSource?: TextSource }
export type MarkKind = 'correction' | 'hint' | 'key'
export type PageMark = {
  kind: MarkKind
  box: [number, number, number, number]
  text: string
}
export type CardOfferPart = {
  topic: string
  targetIds?: string[]
}
export type CardOffer = {
  difficulty?:import('./evidence.ts').Difficulty
  type: 'study-card'
  kind: 'lesson' | 'problem' | 'check'
  topic: string
  brief?: string
  courseId?: string
  sectionId?: string
  targetIds?: string[]
  taskId?: string
  parts?: CardOfferPart[]
  carryover?: { blockId: string; action: 'resume' | 'adapt' }
}
export type BriefSource = { fileId: string; name: string; page: number }
export type BriefTarget = {
  id: string
  title: string
  kind: string
  source?: BriefSource
}
export type BriefObservation = {
  attemptId: string
  targetId: string
  targetTitle: string
  outcome: string
  help: string
  failureMode: string | null
  reason: string
  sourceRef: string
  revision: number
  blockId: string
  blockTitle: string
  source?: BriefSource
}
export type BriefProblem = {
  blockId: string
  title: string
  problem: string
  role: string
  status: string
  elapsedMs: number
  measuredTime: boolean
  verified: boolean
  targets: BriefTarget[]
  observations: BriefObservation[]
}
export type AssignmentStatus = 'complete' | 'active' | 'paused' | 'incomplete'
export type StudyQueueItem = {
  blockId: string
  parentId: string
  kind: string
  title: string
  problem: string
  status: string
  elapsedMs: number
  revision: number
  updatedAt: number
}
export type StudyBrief = {
  blockId: string
  title: string
  kind: string
  elapsedMs: number
  measuredTime: boolean
  assignment?: {
    id: string
    title: string
    position: number
    total: number
    verified: number
    complete: boolean
    status: AssignmentStatus
  }
  problems: BriefProblem[]
  strengths: BriefObservation[]
  stickingPoints: BriefObservation[]
}
export type AssignmentPart = {
  blockId: string
  ordinal: number
  title: string
  problem: string
  status: string
  elapsedMs: number
  measuredTime: boolean
  verified: boolean
  active: boolean
  targets: BriefTarget[]
}
export type Assignment = {
  id: string
  title: string
  parentId: string
  afterOrdinal: number
  status: AssignmentStatus
  complete: boolean
  verified: number
  total: number
  parts: AssignmentPart[]
}
export type PlanSessionOptions = {
  capacity?: number
  minutes?: number
  energy?: 'fresh' | 'tired'
}
export type SessionTaskSnapshot = {
  id: string
  title: string
  group: string | null
  complete: boolean
  // True when the credited work for this task happened in the closing session
  // (or one of its study cards), not merely somewhere else that day.
  completedHere: boolean
}
export type SessionTaskState = {
  scope?: 'session'
  day: string
  open: SessionTaskSnapshot[]
  complete: SessionTaskSnapshot[]
  omittedOpen: number
  omittedComplete: number
}
export type SessionSourceRef = {
  blockId?: string
  turnId?: string
  ordinal?: number
  targetId?: string
}
export type SessionHighlightExchange = {
  turnId: string
  ordinal: number
  learner: string
  tutor: string
  // Close-time version hash; used server-side to reject edited-away exchanges.
  hash?: string
}
export type SessionChildHighlight = {
  blockId: string
  title: string
  kind: string
  status: string
  targetIds: string[]
  outcome: 'missed' | 'assisted' | 'independent' | 'untested'
  failureModes: string[]
  wrap: string | null
  exchanges: SessionHighlightExchange[]
  checkpoint?: string | null
  measured?: { elapsedMs: number; measuredTime: boolean }
  assignment?: { title: string; position: number; total: number; verified: number }
  sourceUnavailable?: boolean
}
// Bounded close-time evidence kept for narrative retry and handoff context.
// It stays out of searchable summary JSON so raw exchange text is not indexed.
export type SessionDigestContext = {
  highlights: SessionChildHighlight[]
  omittedHighlights: number
  turns: {
    turnId: string
    ordinal: number
    hash: string
    learner: string
    tutor: string
  }[]
  threadSources: (SessionSourceRef | null)[]
  compileError?: 'timeout' | 'invalid' | 'unavailable' | 'error' | 'interrupted'
}
export type SessionDigestSummary = {
  turnCount: number
  elapsedMs: number
  childBlocks: {
    blockId: string
    title: string
    kind: string
    status: string
    elapsedMs: number
  }[]
  observations: {
    independent: number
    assisted: number
    missed: number
  }
  failureModes: string[]
  parkedQuestions: string[]
  // Absent in legacy archives: treat as unknown, not as zero completed tasks.
  tasks?: SessionTaskState
}
export type SessionDigest = {
  sessionId: string
  state: 'ending' | 'ready' | 'failed'
  day: string
  title: string
  summary: SessionDigestSummary
  narrative: string | null
  openThreads: string[]
  nextCue: string | null
  createdAt: number
  compiledAt: number | null
  context?: SessionDigestContext
}
export const taskModes = ['first-pass', 'practice', 'check'] as const
export type TaskMode = (typeof taskModes)[number]
export const taskModeLabels: Record<TaskMode, string> = {
  'first-pass': 'First pass',
  practice: 'Practice',
  check: 'Check',
}
export type TaskOfferItem = {
  taskId?: string
  title: string
  mode?: TaskMode
  groupTitle?: string
  reason?: string
  targetId?: string
  deadline?: string
}
export type TaskOffer = {
  type: 'task-offer'
  planTitle?: string
  tasks: TaskOfferItem[]
}
export type ProfileOffer = {
  type: 'profile-offer'
  scope: string
  scopeTitle?: string
  note: string
}
export type TaskChange = {
  type: 'task-change'
  id: string
  title: string
  operation: 'done' | 'reopen' | 'delete'
}
export type SkillOffer = {
  accepted?:boolean; undone?:boolean
  type:'skill-offer'; key:string; courseId:string; section:string; sectionTitle:string; revision:string
  title:string; kind:import('./evidence.ts').TargetKind; countsWhen:string; reason:string
}
export type ToolArtifact =
  | {type:'skill-audit';courseId:string;section:string;sectionTitle:string;focus:string}
  | SkillOffer
  | { type:'course-change'; courseId:string; key:string; text:string; revision:string; undone?:boolean }
  | { type: 'memory'; text: string }
  | { type: 'study-step'; kind: 'check' | 'problem' | 'wrap'; text: string }
  | { type: 'search'; query: string; hits: SearchHit[] }
  | {
      type: 'read'
      fileId: string
      name: string
      from: number
      to: number
      excerpts: { page: number; text: string; textSource?: TextSource }[]
    }
  | { type: 'marks'; pageId: string; marks: PageMark[] }
  | CardOffer
  | TaskOffer
  | TaskChange
  | { type: 'card-archive'; blockId: string; title: string }
  | ProfileOffer
  | { type: 'thinking'; text: string }
  | TurnUsage
  | {
      type: 'plan-trace'
      minutes?: number
      energy?: 'fresh' | 'tired'
      durationMs: number
      steps: PlanStepEvent[]
    }
export type PlanBriefing = {
  live?: boolean
  minutes?: number
  energy?: 'fresh' | 'tired'
  model?: string
  startedAt?: number
  durationMs?: number
  steps: PlanStepEvent[]
  artifacts?: ToolArtifact[]
}
export function isToolArtifact(value: unknown): value is ToolArtifact {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  const str = (x: unknown, max: number) => typeof x === 'string' && x.length <= max
  const id = (x: unknown) => str(x, 128)
  const noteOk = (x: string) => new TextEncoder().encode(x).length <= 150
  if (v.type === 'memory') return str(v.text, 300)
  if (v.type==='skill-offer') return ['key','courseId','section','sectionTitle','revision','title','countsWhen','reason'].every(k=>!!v[k]&&str(v[k],200)) && ['definition','theorem','procedure','proof','problem_family','connection'].includes(String(v.kind))
  if(v.type==='skill-audit')return ['courseId','section','sectionTitle','focus'].every(k=>!!v[k]&&str(v[k],200))
  if (v.type === 'course-change') return str(v.courseId,200)&&str(v.text,800)&&str(v.key,200)&&str(v.revision,100)
  if (v.type === 'study-step')
    return (v.kind === 'check' || v.kind === 'problem' || v.kind === 'wrap') &&
      typeof v.text === 'string' && !!v.text.trim() && v.text.length <= 4000
  if (v.type === 'study-card') {
    if (v.carryover !== undefined) {
      if (!v.carryover || typeof v.carryover !== 'object' || Array.isArray(v.carryover)) return false
      const link = v.carryover as Record<string, unknown>
      if (!link.blockId || !id(link.blockId) || (link.action !== 'resume' && link.action !== 'adapt') || v.parts !== undefined ||
        (link.action === 'resume' && (v.kind !== 'lesson' || v.taskId !== undefined || v.targetIds !== undefined || v.courseId !== undefined))) return false
    }
    if(v.difficulty!==undefined && (typeof v.difficulty!=='string'||!['foundational','standard','exam','variation'].includes(v.difficulty)))return false
    const targetsOk = (list: unknown) =>
      list === undefined ||
      (Array.isArray(list) &&
        list.length <= 32 &&
        list.every((x) => !!x && id(x)) &&
        new Set(list).size === list.length)
    const base =
      (v.kind === 'lesson' || v.kind === 'problem' || v.kind === 'check') &&
      (v.courseId === undefined || (!!v.courseId && id(v.courseId))) &&
      (v.sectionId === undefined || (!!v.courseId && !!v.sectionId && id(v.sectionId) && !v.parts)) &&
      (v.taskId === undefined || (v.kind !== 'lesson' && !!v.taskId && id(v.taskId))) &&
      targetsOk(v.targetIds) &&
      typeof v.topic === 'string' &&
      !!v.topic.trim() &&
      v.topic.length <= 4000 &&
      (v.brief === undefined ||
        (typeof v.brief === 'string' && !!v.brief.trim() && v.brief.length <= 4000))
    if (!base) return false
    if (v.parts === undefined) return true
    if (v.kind !== 'problem' || v.taskId !== undefined || v.targetIds !== undefined) return false
    return (
      Array.isArray(v.parts) &&
      v.parts.length >= 2 &&
      v.parts.length <= 12 &&
      v.parts.every((part) => {
        if (!part || typeof part !== 'object' || Array.isArray(part)) return false
        const p = part as Record<string, unknown>
        return (
          Object.keys(p).every((k) => k === 'topic' || k === 'targetIds') &&
          typeof p.topic === 'string' &&
          !!p.topic.trim() &&
          p.topic.length <= 4000 &&
          targetsOk(p.targetIds)
        )
      })
    )
  }
  if (v.type === 'task-change') return !!v.id && id(v.id) && str(v.title, 200) &&
    (v.operation === 'done' || v.operation === 'reopen' || v.operation === 'delete')
  if (v.type === 'card-archive') return !!v.blockId && id(v.blockId) && !!v.title && str(v.title, 200)
  if (v.type === 'task-offer') {
    const title = (x: unknown, max: number) =>
      typeof x === 'string' && !!x.trim() && x.length <= max
    const date = (x: unknown) =>
      typeof x === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(x) &&
      !Number.isNaN(Date.parse(x + 'T00:00:00Z')) &&
      new Date(x + 'T00:00:00Z').toISOString().startsWith(x)
    return (
      (v.planTitle === undefined || title(v.planTitle, 200)) &&
      Array.isArray(v.tasks) &&
      v.tasks.length >= 1 &&
      v.tasks.length <= 12 &&
      v.tasks.every((task) => {
        if (!task || typeof task !== 'object' || Array.isArray(task)) return false
        const t = task as TaskOfferItem
        return (
          title(t.title, 200) &&
          (t.taskId === undefined || (!!t.taskId && id(t.taskId))) &&
          (t.mode === undefined || taskModes.includes(t.mode)) &&
          (t.groupTitle === undefined || title(t.groupTitle, 120)) &&
          (t.reason === undefined || title(t.reason, 200)) &&
          (t.targetId === undefined || (!!t.targetId && id(t.targetId))) &&
          (t.deadline === undefined || date(t.deadline))
        )
      })
    )
  }
  if (v.type === 'profile-offer') {
    const byteLength = (x: string) => new TextEncoder().encode(x).length
    return (
      typeof v.scope === 'string' &&
      (v.scope === '*' || (!!v.scope && id(v.scope))) &&
      (v.scopeTitle === undefined ||
        (typeof v.scopeTitle === 'string' &&
          !!v.scopeTitle.trim() &&
          v.scopeTitle.length <= 200)) &&
      typeof v.note === 'string' &&
      !!v.note.trim() &&
      noteOk(v.note)
    )
  }
  if (v.type === 'plan-trace') {
    const stepsOk =
      Array.isArray(v.steps) &&
      v.steps.length <= 32 &&
      v.steps.every((step) => {
        if (!step || typeof step !== 'object' || Array.isArray(step)) return false
        const st = step as Record<string, unknown>
        return (
          typeof st.id === 'string' &&
          !!st.id &&
          st.id.length <= 128 &&
          (st.kind === 'barrier' || st.kind === 'tool' || st.kind === 'phase') &&
          (st.toolName === undefined || (typeof st.toolName === 'string' && st.toolName.length <= 80)) &&
          typeof st.label === 'string' &&
          !!st.label.trim() &&
          st.label.length <= 300 &&
          (st.detail === undefined ||
            (typeof st.detail === 'string' && st.detail.length <= 500)) &&
          (st.status === 'running' || st.status === 'done' || st.status === 'error') &&
          typeof st.startedAt === 'number' &&
          Number.isFinite(st.startedAt) &&
          st.startedAt >= 0 &&
          (st.endedAt === undefined ||
            (typeof st.endedAt === 'number' &&
              Number.isFinite(st.endedAt) &&
              st.endedAt >= st.startedAt))
        )
      })
    return (
      (v.minutes === undefined ||
        (typeof v.minutes === 'number' &&
          Number.isFinite(v.minutes) &&
          v.minutes >= 5 &&
          v.minutes <= 720)) &&
      (v.energy === undefined || v.energy === 'fresh' || v.energy === 'tired') &&
      typeof v.durationMs === 'number' &&
      Number.isFinite(v.durationMs) &&
      v.durationMs >= 0 &&
      stepsOk
    )
  }
  if (v.type === 'thinking') return str(v.text, 12000)
  if (v.type === 'usage') {
    const nonnegative = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0
    return [v.input, v.output, v.context, v.limit, v.seconds].every(nonnegative) &&
      (v.usd === null || nonnegative(v.usd)) && typeof v.billed === 'boolean'
  }
  const validTextSource = (v: unknown) => v === undefined || v === 'vision' || v === 'manual' || v === 'raw'
  if (v.type === 'search')
    return (
      str(v.query, 500) &&
      Array.isArray(v.hits) &&
      v.hits.length <= 20 &&
      v.hits.every(
        (h) =>
          h &&
          typeof h === 'object' &&
          id((h as SearchHit).fileId) &&
          str((h as SearchHit).name, 300) &&
          Number.isSafeInteger((h as SearchHit).page) &&
          str((h as SearchHit).snippet, 2000) &&
          validTextSource((h as SearchHit).textSource),
      )
    )
  if (v.type === 'marks')
    return (
      typeof v.pageId === 'string' &&
      v.pageId.length >= 1 &&
      v.pageId.length <= 128 &&
      Array.isArray(v.marks) &&
      v.marks.length >= 1 &&
      v.marks.length <= 12 &&
      v.marks.every((mk) => {
        if (!mk || typeof mk !== 'object' || Array.isArray(mk)) return false
        const m = mk as PageMark
        const box = m.box
        return (
          (m.kind === 'correction' || m.kind === 'hint' || m.kind === 'key') &&
          Array.isArray(box) &&
          box.length === 4 &&
          box.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
          box[0] >= 0 &&
          box[2] <= 1 &&
          box[2] > box[0] &&
          box[1] >= 0 &&
          box[3] <= 1 &&
          box[3] > box[1] &&
          typeof m.text === 'string' &&
          m.text.length >= 1 &&
          m.text.length <= 300
        )
      })
    )
  if (v.type === 'read')
    return (
      id(v.fileId) &&
      str(v.name, 300) &&
      Number.isSafeInteger(v.from) &&
      Number.isSafeInteger(v.to) &&
      Array.isArray(v.excerpts) &&
      v.excerpts.length <= 5 &&
      v.excerpts.every(
        (e) =>
          e &&
          typeof e === 'object' &&
          Number.isSafeInteger((e as { page: number }).page) &&
          str((e as { text: string }).text, 4000) &&
          validTextSource((e as { textSource?: unknown }).textSource),
      )
    )
  return false
}
export function parseArtifacts(value: unknown): ToolArtifact[] | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed) || parsed.length > 16) return undefined
    return parsed.every(isToolArtifact) ? (parsed as ToolArtifact[]) : undefined
  } catch {
    return undefined
  }
}
export type EigenVisual = {
  version: 1
  kind: 'eigen'
  matrix: [number, number, number, number]
  angleDeg: number
  question?: string
}
export type OpenUIVisual = {
  version: 1
  kind: 'openui'
  ui: string
}
export type VisualSpec = EigenVisual | OpenUIVisual
export function isVisualSpec(value: unknown): value is VisualSpec {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  const keys = Object.keys(v)
  if (v.kind === 'openui') {
    return v.version === 1 && keys.every((k) => ['version', 'kind', 'ui'].includes(k)) &&
      typeof v.ui === 'string' && v.ui.length <= 16000 && v.ui.trim().length > 0
  }
  if (!keys.every((k) => ['version', 'kind', 'matrix', 'angleDeg', 'question'].includes(k)))
    return false
  const finite = (n: unknown, max: number) =>
    typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= max
  return (
    v.version === 1 &&
    v.kind === 'eigen' &&
    Array.isArray(v.matrix) &&
    v.matrix.length === 4 &&
    v.matrix.every((n) => finite(n, 1e6)) &&
    finite(v.angleDeg, 720) &&
    (v.question === undefined || (typeof v.question === 'string' && v.question.length <= 500))
  )
}
export function parseVisuals(value: unknown): VisualSpec[] | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed) || parsed.length > 4) return undefined
    return parsed.every(isVisualSpec) ? (parsed as VisualSpec[]) : undefined
  } catch {
    return undefined
  }
}
export type Chat = Choice & { topic: string; messages: Message[]; scratch: boolean; systemPrompt?: string }
export const legacyOpening = 'Begin the lesson on this block’s topic. Teach the first idea with a concrete worked example, then ask a short check for understanding. Keep the rest of the lesson interactive in this block. Do not present the check as evidence of independent mastery.'
export const lessonOpening = 'Begin the lesson on this block’s topic. For practice, ask just the first problem without hints. For learning, teach one idea with a concrete example and ask a short check. Use set_study_step for the question.'
export type Submission = Choice & {
  evidence?: { targetIds: string[] } | { repairOf: string }
  /** A finished study block this Orchestrator message follows up on. */
  followupCard?: string
  openLesson?: true
  /** Replaces this existing turn in place and regenerates its reply. */
  editTurnId?: string
  /** Pending image uploads claimed by this message, in display order. */
  uploadIds?: string[]
  /** Runs a proactive deep-briefing session planning turn. */
  planSession?: PlanSessionOptions
  blockId: string
  turnId: string
  revision: number
  text: string
  intent: 'message' | 'hint'
}
export type Feedback = {
  id: string
  attemptId: string
  blockId: string
  targetId: string
  revision: number
  title: string
  outcome: string
  help: string
  reason: string
  sourceRef: string
  failureMode: string | null
}
export type Turn = {
  ordinal?: number
  feedback?: Feedback[]
  id: string
  blockId: string
  userText: string
  tutorText: string | null
  intent: Submission['intent']
  status: 'pending' | 'complete' | 'stopped' | 'interrupted'
  visuals?: VisualSpec[]
  artifacts?: ToolArtifact[]
  attachments?: TurnAttachment[]
}
export const MAX_MESSAGE_ATTACHMENTS = 50

export function isSubmission(value: unknown): value is Submission {
  const v = value as Submission
  const extras = (v.evidence === undefined ? 0 : 1) + (v.followupCard === undefined ? 0 : 1) + (v.openLesson === undefined ? 0 : 1) + (v.editTurnId === undefined ? 0 : 1) + (v.uploadIds === undefined ? 0 : 1) + (v.planSession === undefined ? 0 : 1)
  const planOk =
    v.planSession === undefined ||
    (v.intent === 'message' &&
      v.evidence === undefined &&
      v.followupCard === undefined &&
      v.openLesson === undefined &&
      v.editTurnId === undefined &&
      !!v.planSession &&
      typeof v.planSession === 'object' &&
      !Array.isArray(v.planSession) &&
      Object.keys(v.planSession).every((k) => k === 'minutes' || k === 'energy'||k==='capacity') &&
      (v.planSession.capacity===undefined||Number.isSafeInteger(v.planSession.capacity)&&v.planSession.capacity>=0&&v.planSession.capacity<=600000) &&
      (v.planSession.minutes === undefined ||
        (typeof v.planSession.minutes === 'number' &&
          Number.isInteger(v.planSession.minutes) &&
          v.planSession.minutes >= 15 &&
          v.planSession.minutes <= 720)) &&
      (v.planSession.energy === undefined ||
        v.planSession.energy === 'fresh' ||
        v.planSession.energy === 'tired'))
  return (
    !!v &&
    Object.keys(v).length === 8 + extras &&
    (v.uploadIds === undefined ||
      (Array.isArray(v.uploadIds) && v.uploadIds.length >= 1 && v.uploadIds.length <= MAX_MESSAGE_ATTACHMENTS &&
        v.uploadIds.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 128) &&
        new Set(v.uploadIds).size === v.uploadIds.length &&
        v.intent === 'message' && v.followupCard === undefined && v.openLesson === undefined &&
        v.editTurnId === undefined)) &&
    planOk &&
    (v.editTurnId === undefined ||
      (typeof v.editTurnId === 'string' && v.editTurnId === v.turnId && v.intent === 'message' &&
        v.followupCard === undefined && v.openLesson === undefined && v.evidence === undefined)) &&
    (v.openLesson === undefined || (v.openLesson === true && v.intent === 'message' && v.text === lessonOpening && v.followupCard === undefined && v.evidence === undefined)) &&
    (v.followupCard === undefined ||
      (v.intent === 'message' && typeof v.followupCard === 'string' && v.evidence === undefined)) &&
    (v.evidence === undefined ||
      (v.intent === 'message' &&
        !!v.evidence &&
        typeof v.evidence === 'object' &&
        Object.keys(v.evidence).length === 1 &&
        ('repairOf' in v.evidence
          ? typeof v.evidence.repairOf === 'string'
          : Array.isArray(v.evidence.targetIds) &&
            v.evidence.targetIds.every((id) => typeof id === 'string')))) &&
    providers.includes(v.provider) &&
    typeof v.model === 'string' &&
    ['low', 'medium', 'high'].includes(v.effort) &&
    Number.isSafeInteger(v.revision) &&
    (v.intent === 'hint' || v.intent === 'message') &&
    typeof v.text === 'string' &&
    (!!v.text.trim() || (v.uploadIds !== undefined && v.uploadIds.length > 0)) &&
    typeof v.blockId === 'string' &&
    typeof v.turnId === 'string'
  )
}

export function isChat(value: unknown): value is Chat {
  const v = value as Chat
  return (
    !!v &&
    providers.includes(v.provider) &&
    typeof v.model === 'string' &&
    ['low', 'medium', 'high'].includes(v.effort) &&
    typeof v.topic === 'string' &&
    v.topic.length <= 180 &&
    typeof v.scratch === 'boolean' &&
    Array.isArray(v.messages) &&
    v.messages.length <= 16 &&
    v.messages.at(-1)?.role === 'user' &&
    v.messages.every(
      (m) =>
        m &&
        ['user', 'assistant'].includes(m.role) &&
        typeof m.text === 'string' &&
        !!m.text.trim() &&
        m.text.length <= 32000,
    )
  )
}
