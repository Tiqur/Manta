import { useEffect, useState } from 'react'
import { api } from './api.ts'
import { roles } from '../shared/sources.ts'
import { VisionTranscription, type VisionSource } from './VisionTranscription.tsx'
import { Prose } from './Prose.tsx'

export function renderableMarkdown(markdown: string) {
  return markdown
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, body: string) => `\n\n$$\n${body.trim()}\n$$\n\n`)
    .replace(/\\\((.*?)\\\)/g, (_, body: string) => `$${body.trim()}$`)
}

export function PageEditor({ id, page, kind }: { id: string; page: number; kind: string }) {
  const [source, set] = useState<VisionSource>()
  const [draft, edit] = useState('')
  const [rawText, setRawText] = useState('')
  const [viewMode, setViewMode] = useState<'vision' | 'raw'>('vision')
  const [dirty, mark] = useState(false)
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
        const data: VisionSource = await api(path)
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
        if (disposed) return
        setRawText(p.text ?? '')
        edit(p.transcript?.markdown ?? p.text)
      })
      .catch(() => tell('Page unavailable.'))
    return () => {
      disposed = true
    }
  }, [id, page, current?.status, dirty, version])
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
  const isVisioned = current?.status === 'ready' || current?.status === 'manual'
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
                onChange={(e) =>
                  void send('classify', { role: source.role, professor: e.target.value })
                }
              >
                {['unknown', 'same', 'other'].map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="row between transcriptionHeader">
            <strong>
              p.{page} · {current?.status ?? 'loading'}
            </strong>
            {kind !== 'text' && (
              <div className="transcriptionToggle" role="group" aria-label="Transcription view">
                <button
                  type="button"
                  aria-pressed={viewMode === 'vision'}
                  onClick={() => setViewMode('vision')}
                >
                  Vision transcription
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === 'raw'}
                  onClick={() => setViewMode('raw')}
                >
                  Raw PDF text
                </button>
              </div>
            )}
          </div>
          {kind !== 'text' &&
            (viewMode === 'raw' ? (
              <div className="prose rawPageText" aria-label="Raw PDF text">
                {rawText.trim() ? rawText : '(no extractable text)'}
              </div>
            ) : isVisioned || dirty ? (
              draft ? (
                <Prose className="scanMath" text={renderableMarkdown(draft)} />
              ) : (
                <small>Loading vision transcription…</small>
              )
            ) : (
              <div className="visionPageEmpty">
                <small>Page {page} has not been vision transcribed yet.</small>
                <button type="button" onClick={() => setViewMode('raw')}>
                  Show raw PDF text
                </button>
              </div>
            ))}
          {current?.error && <span role="alert">{current.error}</span>}
          <details open={kind==='text'||!draft||dirty}>
          <summary>Edit transcription</summary>
          {current?.model && <small>{current.model} · v1</small>}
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
          </details>
          {source.role === 'solutions' ? (
            <small>Excluded from tutor search and conversion.</small>
          ) : (
            kind !== 'text' && (
              <VisionTranscription
                compact
                key={`${id}:${page}:${version}`}
                id={id}
                initialRange={String(page)}
                disabled={dirty}
                onSettled={() => refresh((n) => n + 1)}
              />
            )
          )}
        </>
      )}
      <span role="status">{message}</span>
    </section>
  )
}
