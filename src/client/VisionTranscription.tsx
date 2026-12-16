import { useEffect, useRef, useState } from 'react'
import { api } from './api.ts'
import { visionModels, type ConversionProgress, type ConversionQuote } from '../shared/sources.ts'

export type VisionSource = {
  role: string
  professor: string
  running: boolean
  outline: { title: string; chapter: string; from: number; to: number }[]
  model: string
  progress?: ConversionProgress
  pages: { number: number; status: string; model?: string; error?: string }[]
}

const problem = (e: unknown) =>
  (e as { body?: { message?: string } }).body?.message ?? 'Vision transcription unavailable.'
function duration(seconds: number) {
  const minutes = Math.ceil(seconds / 60)
  return seconds < 60
    ? `${seconds} sec`
    : minutes < 60
      ? `${minutes} min`
      : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`
}

export function VisionTranscription({
  id,
  initialRange = '',
  disabled = false,
  onSettled,
}: {
  id: string
  initialRange?: string
  disabled?: boolean
  onSettled?: () => void
}) {
  const [source, set] = useState<VisionSource>()
  const [range, select] = useState(initialRange)
  const [model, choose] = useState('')
  const [quote, review] = useState<ConversionQuote>()
  const reviewPanel = useRef<HTMLDivElement>(null)
  const [busy, wait] = useState(false)
  const [message, tell] = useState('')
  const [version, refresh] = useState(0)
  const path = `files/${id}/source`
  useEffect(() => {
    if (!quote) return
    reviewPanel.current?.focus({ preventScroll: true })
    reviewPanel.current?.scrollIntoView({ block: 'nearest' })
  }, [quote])
  useEffect(() => {
    let live = true,
      timer: number
    async function load() {
      try {
        const data: VisionSource = await api(path)
        if (!live) return
        set(data)
        if (data.running) timer = window.setTimeout(load, 700)
        else if (timer || version) onSettled?.()
      } catch (e) {
        if (live) tell(problem(e))
      }
    }
    void load()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [path, version])
  async function send(action: 'estimate' | 'convert' | 'cancel') {
    let pages: number[] | undefined
    if (action === 'estimate' && range.trim()) {
      if (!/^\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)*$/.test(range.trim()))
        return tell('Use page numbers or ranges, e.g. 1, 3-5.')
      const available = source?.pages.map((p) => p.number) ?? []
      const selected = new Set<number>()
      for (const part of range.trim().split(',')) {
        const [a, b = a] = part.split('-').map(Number)
        if (!available.includes(a) || !available.includes(b) || a > b)
          return tell('Invalid page range.')
        for (const n of available) if (n >= a && n <= b) selected.add(n)
      }
      pages = [...selected]
    }
    wait(true)
    tell('')
    try {
      if (action === 'estimate')
        review(await api(path, { action, pages, model: model || source?.model }))
      else {
        await api(path, { action, token: quote?.token })
        review(undefined)
        if (action === 'cancel') tell('Stopped. Completed pages are kept.')
        refresh((n) => n + 1)
      }
    } catch (e) {
      tell(problem(e))
      if (action === 'convert') review(undefined)
    } finally {
      wait(false)
    }
  }
  const total = source?.pages.length ?? 0
  const done =
    source?.pages.filter((p) => p.status === 'ready' || p.status === 'manual').length ?? 0
  const failed = source?.pages.filter((p) => p.status === 'failed').length ?? 0
  const progress = source?.progress
  const canEdit = !busy && !disabled
  return (
    <section className="visionJob" aria-label="Vision transcription">
      {source && !source.running && (
        <small>
          {done} of {total} pages transcribed{failed > 0 && ` · ${failed} not completed`}
        </small>
      )}
      {!source && !message && (
        <span role="status" className="visionWorking">
          Loading page details…
        </span>
      )}
      {source?.running ? (
        <>
          <span role="status" className="visionWorking">
            {progress?.active === false
              ? 'Stopping…'
              : `Transcribing ${progress ? `page ${Math.min(progress.total, progress.done + progress.failed + 1)} of ${progress.total}` : 'pages'}…`}
          </span>
          {progress && (
            <div
              className="scanTrack"
              role="progressbar"
              aria-label="Transcription progress"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done + progress.failed}
            >
              <div
                style={{ width: `${(100 * (progress.done + progress.failed)) / progress.total}%` }}
              />
            </div>
          )}
          <button disabled={busy || progress?.active === false} onClick={() => void send('cancel')}>
            Stop transcription
          </button>
        </>
      ) : (
        source &&
        total > done &&
        (quote ? (
          <div
            className="visionQuote"
            ref={reviewPanel}
            tabIndex={-1}
            role="group"
            aria-label="Confirm paid transcription"
          >
            <strong>Review before sending</strong>
            <small>
              {quote.pages} {quote.pages === 1 ? 'page' : 'pages'} · OpenRouter ·{' '}
              {visionModels.find((m) => m.id === quote.model)?.label}
            </small>
            <dl>
              <div>
                <dt>Estimated cost</dt>
                <dd>~${quote.estimateUsd.toFixed(2)}</dd>
              </div>
              <div>
                <dt>Estimated time</dt>
                <dd>~{duration(quote.seconds)}</dd>
              </div>
            </dl>
            <small>
              {quote.measured
                ? `Time based on ${quote.measured} recent pages with this model.`
                : 'Rough estimates; dense pages and provider speed vary.'}{' '}
              Routing ceiling: <b>${quote.ceilingUsd.toFixed(2)}</b> for this run.
            </small>
            <small>
              Only the selected page images are sent. Stopping does not undo charges for requests
              already sent.
            </small>
            <div className="row">
              <button disabled={busy} onClick={() => review(undefined)}>
                Back
              </button>
              <button className="primary" disabled={!canEdit} onClick={() => void send('convert')}>
                Start paid transcription
              </button>
            </div>
          </div>
        ) : (
          <>
            {source.outline.length > 1 && (
              <label className="visionOptions">
                Section
                <select value="" disabled={!canEdit} onChange={(e) => select(e.target.value)}>
                  <option value="">Fill page range…</option>
                  {source.outline.map((x) => (
                    <option key={x.from} value={`${x.from}-${x.to}`}>
                      {x.chapter} {x.title} · {x.from}–{x.to}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="visionOptions">
              <label>
                Vision model
                <select
                  value={model || source.model}
                  disabled={!canEdit}
                  onChange={(e) => choose(e.target.value)}
                >
                  {visionModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>
                  Page range <small>· optional</small>
                </span>
                <input
                  value={range}
                  disabled={!canEdit}
                  onChange={(e) => select(e.target.value)}
                  placeholder="All unfinished pages"
                />
              </label>
            </div>
            <button disabled={!canEdit} onClick={() => void send('estimate')}>
              Review estimate
            </button>
          </>
        ))
      )}
      {busy && (
        <span role="status" className="visionWorking">
          {quote ? 'Starting…' : 'Working…'}
        </span>
      )}
      {message && <small role="status">{message}</small>}
    </section>
  )
}
