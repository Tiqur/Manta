import type { Chat, Catalog } from '../shared/chat.ts'

export async function api(path: string, body?: object) {
  const res = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-manta': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw Error(`Request failed (${res.status})`)
  return res.json()
}
export type Status = { catalog: Catalog; login: 'idle' | 'waiting' | 'failed' }
export async function stream(
  request: Chat,
  signal: AbortSignal,
  append: (text: string, field: 'text' | 'summary') => void,
) {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-manta': '1' },
    body: JSON.stringify(request),
    signal,
  })
  if (!res.ok || !res.body)
    throw Error(
      `Could not start this turn (${res.status}). Check model settings or shorten the message.`,
    )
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
      if (event.done) return
      if (event.text) append(event.text, 'text')
      if (event.summary) append(event.summary, 'summary')
    }
  }
}
