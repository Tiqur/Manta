import { useEffect, useState } from 'react'
import { api } from './api.ts'
import { reserveCents, roles, type Conversion } from '../shared/sources.ts'
import { Prose } from './Prose.tsx'

export function ConversionSettings() {
  const [policy, set] = useState<Conversion>()
  const [message, tell] = useState('')
  useEffect(() => {
    void api('conversion')
      .then(set)
      .catch(() => tell('Conversion unavailable'))
  }, [])
  return (
    <details className="sourceSettings">
      <summary>Vision transcription · {policy?.enabled ? 'enabled' : 'off'}</summary>
      {policy && (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            try {
              set(await api('conversion', policy))
              tell('Limits saved.')
            } catch {
              tell('Could not save limits.')
            }
          }}
        >
          <small>OpenRouter · {policy.model}</small>
          <label>
            <input
              type="checkbox"
              checked={policy.enabled}
              onChange={(e) => set({ ...policy, enabled: e.target.checked })}
            />{' '}
            Send new course scans for paid transcription
          </label>
          <small>
            Images and PDFs up to 15 pages convert automatically. Select pages for larger PDFs. Solutions
            stay local. Saving stops active jobs.
          </small>
          <div className="row">
            <label>
              Page limit
              <input
                type="number"
                min={0}
                max={10000}
                required
                value={policy.pages}
                onChange={(e) => set({ ...policy, pages: Number(e.target.value) })}
              />
            </label>
            <label>
              USD limit
              <input
                type="number"
                min={0}
                max={1000}
                step="0.01"
                required
                value={policy.cents / 100}
                onChange={(e) => set({ ...policy, cents: Math.round(Number(e.target.value) * 100) })}
              />
            </label>
          </div>
          <small>
            {policy.used} attempts · ${((policy.used * reserveCents) / 100).toFixed(2)} reserved.
            Cumulative limits, ${(reserveCents / 100).toFixed(2)} per attempt including cancellations.
          </small>
          <button type="submit">Save conversion settings</button>
        </form>
      )}
      <span role="status">{message}</span>
    </details>
  )
}

type Source = {
  role: string
  professor: string
  running: boolean
  pages: { number: number; status: string; model?: string; error?: string }[]
}
export function PageEditor({ id, page, kind }: { id: string; page: number; kind: string }) {
  const [source, set] = useState<Source>()
  const [draft, edit] = useState('')
  const [dirty, mark] = useState(false)
  const [range, select] = useState(String(page))
  const [message, tell] = useState('')
  const [version, refresh] = useState(0)
  const [busy, wait] = useState(false)
  const path = `files/${id}/source`
  const current = source?.pages.find((p) => p.number === page)
  useEffect(() => {
    let disposed = false,
      timer: number
    async function load() {
      try {
        const data: Source = await api(path)
        if (disposed) return
        set(data)
        if (data.running) timer = window.setTimeout(load, 900)
      } catch {
        if (!disposed) tell('Page details unavailable.')
      }
    }
    void load()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [path, version])
  useEffect(() => {
    if (dirty) return
    let disposed = false
    void api(`files/${id}/pages/${page}`)
      .then((p) => {
        if (!disposed) edit(p.transcript?.markdown ?? p.text)
      })
      .catch(() => tell('Page unavailable.'))
    return () => {
      disposed = true
    }
  }, [id, page, current?.status, dirty])
  async function send(action: string, body: object = {}) {
    wait(true)
    try {
      await api(path, { action, ...body })
      if (action === 'correct') mark(false)
      tell(action === 'correct' ? 'Correction saved and indexed.' : '')
      refresh((n) => n + 1)
    } catch (e) {
      tell((e as { body?: { message?: string } }).body?.message ?? 'Could not update source.')
    } finally {
      wait(false)
    }
  }
  function convert() {
    if (!/^\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)*$/.test(range))
      return tell('Use page numbers or ranges, e.g. 1, 3-5.')
    const pages = new Set<number>()
    for (const part of range.split(',')) {
      const [a, b = a] = part.split('-').map(Number)
      if (
        !Number.isSafeInteger(a) ||
        !Number.isSafeInteger(b) ||
        a < 1 ||
        b < a ||
        b > (source?.pages.length ?? 0) ||
        b - a >= 1000
      )
        return tell('Invalid page range.')
      for (let n = a; n <= b; n++) pages.add(n)
    }
    void send('convert', { pages: [...pages] })
  }
  return (
    <section className="pageEditor" aria-label="Page transcription">
      {source && (
        <>
          <div className="row">
            <label>
              File role
              <select
                disabled={busy}
                value={source.role}
                onChange={(e) =>
                  void send('classify', { role: e.target.value, professor: source.professor })
                }
              >
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {r.replace('_', ' ')}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Professor
              <select
                disabled={busy}
                value={source.professor}
                onChange={(e) => void send('classify', { role: source.role, professor: e.target.value })}
              >
                {['unknown', 'same', 'other'].map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
          </div>
          <strong>
            Transcription · p.{page} · {current?.status}
          </strong>
          <small>
            Check signs and exponents against the original. Manual corrections are protected.
          </small>
          {current?.model && <small>{current.model} · v1</small>}
          {current?.error && <span role="alert">{current.error}</span>}
          <textarea
            aria-label="Page Markdown"
            value={draft}
            rows={9}
            onChange={(e) => {
              edit(e.target.value)
              mark(true)
              tell('')
            }}
            placeholder="Markdown and $LaTeX$"
          />
          <button
            disabled={!dirty || busy || !draft.trim()}
            onClick={() => void send('correct', { number: page, markdown: draft })}
          >
            Save correction
          </button>
          {source.role === 'solutions' ? (
            <small>Excluded from tutor search and conversion.</small>
          ) : (
            kind !== 'text' && (
              <>
                <small>
                  {source.pages.filter((p) => ['manual', 'ready'].includes(p.status)).length} /{' '}
                  {source.pages.length} pages transcribed ·{' '}
                  {source.pages.filter((p) => p.status === 'failed').length} failed
                </small>
                {source.running ? (
                  <button onClick={() => void send('cancel')}>Cancel conversion</button>
                ) : (
                  <div className="row">
                    <input
                      aria-label="Page range"
                      value={range}
                      onChange={(e) => select(e.target.value)}
                    />
                    <button disabled={busy || dirty} onClick={convert}>
                      Convert / retry pages
                    </button>
                  </div>
                )}
              </>
            )
          )}
        </>
      )}
      <span role="status">{message}</span>
      {draft && (
        <details>
          <summary>Preview math</summary>
          <Prose text={draft} />
        </details>
      )}
    </section>
  )
}
