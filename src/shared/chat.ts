export const providers = ['openai-codex', 'openrouter'] as const
export type Provider = (typeof providers)[number]
export type Effort = 'low' | 'medium' | 'high'
export type Choice = { provider: Provider; model: string; effort: Effort }
export type Catalog = Record<
  Provider,
  { connected: boolean; models: string[]; environment: boolean }
>
export type Message = { role: 'user' | 'assistant'; text: string; summary?: string }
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
