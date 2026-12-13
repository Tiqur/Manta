import { useEffect, useState } from 'react'
import { api, stream } from './api.ts'
import type { Choice, Message, Submission, Turn } from '../shared/chat.ts'

export const demo = new URLSearchParams(location.search).has('demo')
type Active = { id: string; revision: number; draft: string; problem: string; title: string }
type Snapshot = { active: Active | null; turns: Turn[] }
export function usePersonal(type: (s: string) => void, fail: (s: string) => void) {
  const [state, set] = useState<Snapshot>()
  const [preview, show] = useState<Message[]>([])
  const [stopper, stop] = useState<() => void>()
  const [uncertain, check] = useState<string>()
  const last = state?.turns.at(-1)
  const pending = last?.status === 'pending' ? last.id : undefined
  async function load() {
    const snapshot: Snapshot = await api('workspace')
    set(snapshot)
    type(snapshot.active?.draft ?? '')
    check(undefined)
  }
  useEffect(() => {
    if (!demo) void load().catch(() => fail('Cannot load session. Reload to try again.'))
  }, [])
  useEffect(() => {
    if (!pending) return
    let checking = false
    const timer = setInterval(async () => {
      if (checking) return
      checking = true
      try {
        const t: Turn = await api('turns/' + pending)
        if (t.status !== 'pending') await load()
      } catch {
        fail('Cannot check turn. Reload to reconnect.')
      } finally {
        checking = false
      }
    }, 1200)
    return () => clearInterval(timer)
  }, [pending])
  async function submit(choice: Choice, text: string, intent: Submission['intent'], draft: string) {
    const turnId = crypto.randomUUID(),
      controller = new AbortController()
    let dispatched = false
    let cancelled = false
    stop(() => () => {
      cancelled = true
    })
    try {
      let b = state?.active
      if (!b) {
        b = (await api('blocks', {
          id: crypto.randomUUID(),
          title: 'Study session',
          mode: 'learn',
          problem: '',
          draft,
        })) as Active
      } else if (b.draft !== draft) {
        b = (await api(
          'blocks/' + b.id,
          { revision: b.revision, action: 'edit', draft },
          'PATCH',
        )) as Active
      }
      set({ active: b, turns: state?.turns ?? [] })
      if (cancelled) return
      const request: Submission = {
        ...choice,
        blockId: b.id,
        revision: b.revision,
        turnId,
        text,
        intent,
      }
      dispatched = true
      const result = await stream(
        request,
        controller.signal,
        (delta, field) =>
          show((rows) =>
            rows.map((m) =>
              m.role === 'assistant' ? { ...m, [field]: (m[field] ?? '') + delta } : m,
            ),
          ),
        () => {
          if (intent === 'message') type('')
          show([
            { role: 'user', text },
            { role: 'assistant', text: '' },
          ])
          const cancel = async () => {
            try {
              await api(`turns/${turnId}/stop`, {})
              controller.abort()
            } catch {
              fail('Stop not confirmed. Try again.')
            }
          }
          stop(() => cancel)
          if (cancelled) void cancel()
        },
      )
      if (!result) throw Error('Stream interrupted.')
      await load()
    } catch (e) {
      if (!dispatched) {
        fail('Draft save failed. Copy your draft before reloading.')
        return
      }
      try {
        await api('turns/' + turnId)
        await load()
      } catch (error) {
        if ((error as Error).message.includes('(404)')) fail((e as Error).message)
        else {
          check(turnId)
          fail('Outcome unknown. Reconnect before sending again.')
        }
      }
    } finally {
      show([])
      stop(undefined)
    }
  }
  const messages: Message[] = (state?.turns ?? []).flatMap<Message>((t) => [
    { role: 'user', text: t.userText },
    { role: 'assistant', text: t.tutorText ?? (t.status === 'pending' ? '' : `Turn ${t.status}.`) },
  ])
  return {
    ready: demo || (!!state && !pending && !uncertain),
    active: state?.active,
    messages: [...messages, ...preview],
    submit,
    stopper,
    retry: last && (last.status === 'interrupted' || last.status === 'stopped') ? last : null,
  }
}
