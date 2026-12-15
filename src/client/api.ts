import { DEFAULT_OPENROUTER_MODEL } from '../shared/chat.ts'
import type { Chat, Catalog, ContextSnapshot, PlanStepEvent, Provider, Submission, ToolArtifact, Turn, VisualSpec } from '../shared/chat.ts'
import { createDeltaSmoother, streamSmoothingEnabled } from './stream-smooth.ts'

export function defaultModel(provider: Provider, models: string[]) {
  const preferred = DEFAULT_OPENROUTER_MODEL
  return provider === 'openrouter' && models.includes(preferred) ? preferred : (models[0] ?? '')
}

export async function api(path: string, body?: object, method = body ? 'POST' : 'GET') {
  const res = await fetch('/api/' + path, {
    method,
    headers: { 'x-manta': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const error = Error(`Request failed (${res.status})`) as Error & {
      status?: number
      body?: unknown
    }
    error.status = res.status
    try {
      error.body = await res.json()
    } catch {
      // Error responses without a JSON body keep status only.
    }
    throw error
  }
  return res.json()
}
export type Status = { catalog: Catalog; login: 'idle' | 'waiting' | 'failed' }
export async function stream(
  request: Chat | Submission,
  signal: AbortSignal,
  append: (text: string, field: 'text' | 'summary') => void,
  accepted?: (revision: number) => void,
  onVisual?: (spec: VisualSpec) => void,
  onTool?: (artifact: ToolArtifact) => void,
  headers?: Record<string, string>,
  onVisualPending?: (pending: boolean) => void,
  onContext?: (context: ContextSnapshot) => void,
  onPlanStep?: (step: PlanStepEvent) => void,
): Promise<Turn | undefined> {
  const res = await fetch(
    '/api/' + ('turnId' in request ? 'chat' : request.scratch ? 'scratch' : 'demo'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-manta': '1', ...headers },
      body: JSON.stringify(request),
      signal,
    },
  )
  if (!res.ok || !res.body)
    throw Error(
      `Could not start this turn (${res.status}). Check model settings or shorten the message.`,
    )
  if (res.headers.get('content-type')?.includes('application/json')) return res.json()
  const smoother = createDeltaSmoother(append, { smooth: streamSmoothingEnabled() })
  const abort = () => smoother.cancel()
  signal.addEventListener('abort', abort, { once: true })
  try {
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) throw Error('Stream interrupted.')
      const parts = (buffer + value).split('\n\n')
      buffer = parts.pop()!
      for (const part of parts) {
        const event = JSON.parse(part.slice(6))
        if (event.error) throw Error(event.error)
        if (event.accepted) accepted?.(event.revision)
        if (event.visual) onVisual?.(event.visual)
        if (typeof event.visualPending === 'boolean') onVisualPending?.(event.visualPending)
        if (event.context) onContext?.(event.context)
        if (event.planStep) onPlanStep?.(event.planStep)
        if (event.tool) onTool?.(event.tool)
        if (event.text) smoother.push('text', event.text)
        if (event.summary) smoother.push('summary', event.summary)
        if (event.done) {
          await smoother.drain()
          return event.turn
        }
      }
    }
  } catch (error) {
    smoother.cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
