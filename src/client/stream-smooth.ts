export type StreamField = 'text' | 'summary'
export type StreamEmit = (delta: string, field: StreamField) => void

// Client-side display preference; default on for readable pacing without
// changing what the model sends or how long the request takes.
export function streamSmoothingEnabled() {
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('manta-smooth-stream') === '0')
      return false
    if (
      typeof matchMedia === 'function' &&
      matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return false
  } catch {}
  return true
}

function takeCodePoints(text: string, max: number): [string, string] {
  let index = 0
  let count = 0
  for (const char of text) {
    if (count >= max) break
    index += char.length
    count += 1
  }
  return [text.slice(0, index), text.slice(index)]
}

export function createDeltaSmoother(emit: StreamEmit, opts: { smooth?: boolean } = {}) {
  const smooth = opts.smooth ?? true
  const pending: Record<StreamField, string> = { text: '', summary: '' }
  let timer: ReturnType<typeof setTimeout> | null = null
  const waiters: (() => void)[] = []
  const idle = () => !pending.text && !pending.summary
  const clear = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
  const finish = () => {
    const list = waiters.splice(0)
    for (const resolve of list) resolve()
  }
  const schedule = () => {
    if (timer !== null || idle()) return
    timer = setTimeout(() => {
      timer = null
      step()
    }, 16)
  }
  const step = () => {
    for (const field of ['text', 'summary'] as const) {
      const text = pending[field]
      if (!text) continue
      // Ease out a backlog quickly while keeping small arrivals visibly steady:
      // about 5% of the backlog per tick (at least one code point), capped.
      const amount = Math.min(80, Math.max(1, Math.ceil(text.length / 5)))
      const [chunk, rest] = takeCodePoints(text, amount)
      pending[field] = rest
      emit(chunk, field)
    }
    if (idle()) finish()
    else schedule()
  }
  return {
    push(field: StreamField, delta: string) {
      if (!delta) return
      if (!smooth) {
        emit(delta, field)
        return
      }
      pending[field] += delta
      schedule()
    },
    drain() {
      if (idle()) return Promise.resolve()
      return new Promise<void>((resolve) => {
        waiters.push(resolve)
        schedule()
      })
    },
    cancel() {
      pending.text = ''
      pending.summary = ''
      clear()
      finish()
    },
  }
}
