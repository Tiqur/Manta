export const providers = ['openai-codex', 'openrouter'] as const
export type Provider = (typeof providers)[number]
export type Effort = 'low' | 'medium' | 'high'
export type Choice = { provider: Provider; model: string; effort: Effort }
export type Catalog = Record<
  Provider,
  { connected: boolean; models: string[]; environment: boolean }
>
export type Message = {
  role: 'user' | 'assistant'
  text: string
  summary?: string
  visual?: VisualSpec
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
  blockId: string
  turnId: string
  revision: number
  text: string
  intent: 'message' | 'hint'
}
export type Turn = {
  id: string
  blockId: string
  userText: string
  tutorText: string | null
  intent: Submission['intent']
  status: 'pending' | 'complete' | 'stopped' | 'interrupted'
  visuals?: VisualSpec[]
}
export function isSubmission(value: unknown): value is Submission {
  const v = value as Submission
  return (
    !!v &&
    Object.keys(v).length === 8 &&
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
