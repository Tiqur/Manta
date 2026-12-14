export const providers = ['openai-codex', 'openrouter'] as const
export type Provider = (typeof providers)[number]
export type Effort = 'low' | 'medium' | 'high'
export type Choice = { provider: Provider; model: string; effort: Effort }
export type Catalog = Record<
  Provider,
  { connected: boolean; models: string[]; environment: boolean }
>
export type Message = {
  feedback?: Feedback[]
  role: 'user' | 'assistant'
  text: string
  summary?: string
  visual?: VisualSpec
  artifact?: ToolArtifact
}
export type SearchHit = { fileId: string; name: string; page: number; snippet: string }
export type MarkKind = 'correction' | 'hint' | 'key'
export type PageMark = {
  kind: MarkKind
  box: [number, number, number, number]
  text: string
}
export type ToolArtifact =
  | { type: 'search'; query: string; hits: SearchHit[] }
  | {
      type: 'read'
      fileId: string
      name: string
      from: number
      to: number
      excerpts: { page: number; text: string }[]
    }
  | { type: 'marks'; pageId: string; marks: PageMark[] }
  | { type: 'study-card'; kind: 'lesson' | 'problem'; topic: string }
  | { type: 'thinking'; text: string }
export function isToolArtifact(value: unknown): value is ToolArtifact {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  const str = (x: unknown, max: number) => typeof x === 'string' && x.length <= max
  const id = (x: unknown) => str(x, 128)
  if (v.type === 'study-card')
    return (
      (v.kind === 'lesson' || v.kind === 'problem') &&
      typeof v.topic === 'string' &&
      !!v.topic.trim() &&
      v.topic.length <= 4000
    )
  if (v.type === 'thinking') return str(v.text, 12000)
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
          str((h as SearchHit).snippet, 2000),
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
          str((e as { text: string }).text, 4000),
      )
    )
  return false
}
export function parseArtifacts(value: unknown): ToolArtifact[] | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed) || parsed.length > 8) return undefined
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
export type VisualSpec = EigenVisual
export function isVisualSpec(value: unknown): value is VisualSpec {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  const keys = Object.keys(v)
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
export type Chat = Choice & { topic: string; messages: Message[]; scratch: boolean }
export type Submission = Choice & {
  evidence?: { targetIds: string[] } | { repairOf: string }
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
}
export function isSubmission(value: unknown): value is Submission {
  const v = value as Submission
  return (
    !!v &&
    Object.keys(v).length === (v.evidence === undefined ? 8 : 9) &&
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
    !!v.text.trim() &&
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
