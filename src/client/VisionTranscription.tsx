import { useEffect, useRef, useState } from 'react'
import { api } from './api.ts'
import {
  AUTO_VISION_MAX_PAGES,
  visionModels,
  type ConversionMode,
  type ConversionProgress,
  type ConversionQuote,
  type OutlineSection,
  type OutlineSource,
  type TocCandidate,
} from '../shared/sources.ts'

export type VisionSource = {
  role: string
  professor: string
  running: boolean
  outline: OutlineSection[]
  outlineSource?: OutlineSource
  hasTextLayer?: boolean
  pageOffset?: number | null
  tocCandidates?: TocCandidate[]
  model: string
  progress?: ConversionProgress
  pages: { number: number; status: string; model?: string; error?: string }[]
}

const problem = (e: unknown) =>
  (e as { body?: { message?: string } }).body?.message ?? 'Vision transcription unavailable.'
function pageRanges(pages: number[]) {
  const ranges: string[] = []
  for (let i = 0; i < pages.length; i++) {
    const first = pages[i]
    while (pages[i + 1] === pages[i] + 1) i++
    ranges.push(first === pages[i] ? String(first) : `${first}–${pages[i]}`)
  }
  return ranges.join(', ')
}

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
  compact = false,
  onOpenPage,
  onSettled,
}: {
  id: string
  initialRange?: string
  disabled?: boolean
  compact?: boolean
  onOpenPage?: (page: number) => void
  onSettled?: () => void
}) {
  const [source, set] = useState<VisionSource>()
  const [range, select] = useState(initialRange)
  const [selectedSections, setSelectedSections] = useState<Set<number>>(() => new Set())
  const [collapsedChapters, setCollapsedChapters] = useState<Set<string>>(() => new Set())
  const [pdfPageFor1, setPdfPageFor1] = useState('')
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

  function buildSectionPages(): number[] | undefined {
    if (!source || !selectedSections.size) return undefined
    const chosen = new Set<number>()
    const available = source.pages.map((p) => p.number)
    for (const s of source.outline) {
      if (!selectedSections.has(s.from)) continue
      for (const n of available) {
        if (n >= s.from && n <= s.to) chosen.add(n)
      }
    }
    return chosen.size ? [...chosen].sort((a, b) => a - b) : undefined
  }

  async function send(
    action: 'estimate' | 'convert' | 'cancel',
    opts?: { mode?: ConversionMode; pages?: number[] },
  ) {
    let pages: number[] | undefined = opts?.pages
    const mode: ConversionMode = opts?.mode ?? 'pages'
    if (action === 'estimate' && mode === 'pages' && pages === undefined) {
      if (range.trim()) {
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
        pages = [...selected].sort((a, b) => a - b)
      } else {
        pages = buildSectionPages()
      }
    }
    wait(true)
    tell('')
    try {
      if (action === 'estimate') {
        review(
          await api(path, {
            action,
            pages: mode === 'toc-probe' ? undefined : pages,
            model: model || source?.model,
            mode,
          }),
        )
      } else {
        await api(path, { action, token: quote?.token })
        review(undefined)
        if (action === 'cancel') tell('Stopped. Completed pages are kept.')
        else if (action === 'convert') setSelectedSections(new Set())
        refresh((n) => n + 1)
      }
    } catch (e) {
      tell(problem(e))
      if (action === 'convert') review(undefined)
    } finally {
      wait(false)
    }
  }

  async function applyOffset() {
    const pdfPage = Number(pdfPageFor1)
    if (!Number.isSafeInteger(pdfPage) || pdfPage < 1) {
      return tell('Enter a valid 1-based PDF page number.')
    }
    wait(true)
    tell('')
    try {
      await api(path, { action: 'calibrate-toc', printedPage: 1, pdfPage })
      setPdfPageFor1('')
      refresh((n) => n + 1)
    } catch (e) {
      tell(problem(e))
    } finally {
      wait(false)
    }
  }

  const total = source?.pages.length ?? 0
  const pageStatus = new Map((source?.pages ?? []).map((p) => [p.number, p.status]))
  const done =
    source?.pages.filter((p) => p.status === 'ready' || p.status === 'manual').length ?? 0
  const failedPages = source?.pages.filter((p) => p.status === 'failed').map((p) => p.number) ?? []
  const failed = failedPages.length
  const progress = source?.progress
  const canEdit = !busy && !disabled
  const hasChapters = !compact && !!source && source.outline.length > 1
  const showTocProbe =
    !compact &&
    !!source &&
    !source.running &&
    !quote &&
    !source.hasTextLayer &&
    source.outline.length <= 1 &&
    total > AUTO_VISION_MAX_PAGES &&
    !source.tocCandidates?.length
  const showTocCalibrate =
    !compact &&
    !!source &&
    !source.running &&
    !quote &&
    (source.tocCandidates?.length ?? 0) > 0 &&
    source.pageOffset === null
  const tocNotFound =
    !compact &&
    !!source &&
    !source.running &&
    !quote &&
    source.outlineSource === 'toc_vision' &&
    source.outline.length <= 1 &&
    !source.tocCandidates?.length

  function toggleSection(from: number, checked: boolean) {
    select('')
    setSelectedSections((prev) => {
      const next = new Set(prev)
      if (checked) next.add(from)
      else next.delete(from)
      return next
    })
  }

  function toggleChapterSelection(sectionFroms: number[], checked: boolean) {
    select('')
    setSelectedSections((prev) => {
      const next = new Set(prev)
      for (const f of sectionFroms) {
        if (checked) next.add(f)
        else next.delete(f)
      }
      return next
    })
  }

  function toggleChapterCollapse(key: string) {
    setCollapsedChapters((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  type ChapterGroup = {
    key: string
    title: string
    from: number
    to: number
    header?: OutlineSection
    children: OutlineSection[]
  }

  function groupOutline(outline: OutlineSection[]): ChapterGroup[] {
    const groups: ChapterGroup[] = []
    for (const s of outline) {
      if (!s.chapter) {
        groups.push({
          key: `ch:${s.from}:${s.title}`,
          title: s.title,
          from: s.from,
          to: s.to,
          header: s,
          children: [],
        })
      } else {
        const prev = groups.at(-1)
        if (prev && prev.title === s.chapter) {
          prev.children.push(s)
          prev.to = Math.max(prev.to, s.to)
        } else {
          groups.push({
            key: `ch:${s.from}:${s.chapter}`,
            title: s.chapter,
            from: s.from,
            to: s.to,
            children: [s],
          })
        }
      }
    }
    return groups
  }

  function sectionStats(from: number, to: number) {
    const totalCount = Math.max(0, to - from + 1)
    let doneCount = 0
    let failedCount = 0
    for (let n = from; n <= to; n++) {
      const st = pageStatus.get(n)
      if (st === 'ready' || st === 'manual') doneCount++
      else if (st === 'failed') failedCount++
    }
    return {
      totalCount,
      doneCount,
      failedCount,
      unfinishedCount: totalCount - doneCount,
    }
  }

  function selectAllUnfinished() {
    if (!source) return
    select('')
    const next = new Set<number>()
    for (const s of source.outline) {
      for (const p of source.pages) {
        if (p.number >= s.from && p.number <= s.to && p.status !== 'ready' && p.status !== 'manual') {
          next.add(s.from)
          break
        }
      }
    }
    setSelectedSections(next)
  }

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
      {hasChapters && source && !quote && (
        <div className="chapterSection">
          <div className="chapterHead">
            <strong>Choose chapters or sections</strong>
            {!source.running && total > done && (
              <div className="row">
                <button type="button" disabled={!canEdit} onClick={selectAllUnfinished}>
                  Select unfinished
                </button>
                <button
                  type="button"
                  disabled={!canEdit || !selectedSections.size}
                  onClick={() => setSelectedSections(new Set())}
                >
                  Clear
                </button>
              </div>
            )}
          </div>
          <small>Open a title to preview its pages. Check boxes to estimate transcription.</small>
          <div className="chapterList" role="list" aria-label="Document chapters">
            {groupOutline(source.outline).map((g) => {
              const allSections = g.header ? [g.header, ...g.children] : g.children
              const unfinishedFroms = allSections
                .filter((s) => sectionStats(s.from, s.to).unfinishedCount > 0)
                .map((s) => s.from)
              const selectedCount = unfinishedFroms.filter((f) => selectedSections.has(f)).length
              const allChecked = unfinishedFroms.length > 0 && selectedCount === unfinishedFroms.length
              const someChecked = selectedCount > 0 && selectedCount < unfinishedFroms.length
              const { totalCount, doneCount, failedCount } = sectionStats(g.from, g.to)
              const hasChildren = g.children.length > 0
              const isCollapsed = collapsedChapters.has(g.key)
              return (
                <div className="chapterGroup" key={g.key} role="listitem">
                  <div className="chapterRow chapterParent">
                    {hasChildren ? (
                      <button
                        type="button"
                        className="chapterToggle"
                        aria-expanded={!isCollapsed}
                        aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${g.title}`}
                        onClick={() => toggleChapterCollapse(g.key)}
                      >
                        {isCollapsed ? '▸' : '▾'}
                      </button>
                    ) : (
                      <span className="chapterToggleSpacer" aria-hidden="true" />
                    )}
                    <input
                      type="checkbox"
                      aria-label={`Select ${g.title}`}
                      checked={allChecked}
                      ref={(el) => {
                        if (el) el.indeterminate = someChecked
                      }}
                      disabled={unfinishedFroms.length === 0 || !canEdit || source.running}
                      onChange={(e) => toggleChapterSelection(unfinishedFroms, e.target.checked)}
                    />
                    {doneCount === totalCount && totalCount > 0 ? (
                      <span className="chDone" aria-label="Transcribed">
                        ✓
                      </span>
                    ) : doneCount > 0 ? (
                      <span className="chPartial" aria-label="Partially transcribed">
                        ◐
                      </span>
                    ) : (
                      <span className="chRaw" aria-label="Not transcribed">
                        ○
                      </span>
                    )}
                    <button
                      type="button"
                      className="chapterTitle"
                      onClick={() => onOpenPage?.(g.from)}
                    >
                      {g.title}
                    </button>
                    <span className="chapterMeta">
                      pp. {g.from}–{g.to} · {doneCount}/{totalCount}
                      {failedCount > 0 && <span className="chFail"> · ! {failedCount}</span>}
                    </span>
                  </div>
                  {hasChildren && !isCollapsed && (
                    <div className="chapterChildren" role="list" aria-label={`${g.title} sections`}>
                      {g.children.map((s) => {
                        const st = sectionStats(s.from, s.to)
                        return (
                          <div className="chapterRow chapterChild" key={s.from} role="listitem">
                            <input
                              type="checkbox"
                              aria-label={`Select ${s.title}`}
                              checked={selectedSections.has(s.from)}
                              disabled={st.unfinishedCount === 0 || !canEdit || source.running}
                              onChange={(e) => toggleSection(s.from, e.target.checked)}
                            />
                            {st.doneCount === st.totalCount && st.totalCount > 0 ? (
                              <span className="chDone" aria-label="Transcribed">
                                ✓
                              </span>
                            ) : st.doneCount > 0 ? (
                              <span className="chPartial" aria-label="Partially transcribed">
                                ◐
                              </span>
                            ) : (
                              <span className="chRaw" aria-label="Not transcribed">
                                ○
                              </span>
                            )}
                            <button
                              type="button"
                              className="chapterTitle"
                              onClick={() => onOpenPage?.(s.from)}
                            >
                              {s.title}
                            </button>
                            <span className="chapterMeta">
                              pp. {s.from}–{s.to} · {st.doneCount}/{st.totalCount}
                              {st.failedCount > 0 && (
                                <span className="chFail"> · ! {st.failedCount}</span>
                              )}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
      {showTocProbe && (
        <div className="tocCallout">
          <small>No chapters detected in this scanned PDF.</small>
          <button
            type="button"
            disabled={!canEdit}
            onClick={() => void send('estimate', { mode: 'toc-probe' })}
          >
            Find Table of Contents (first {Math.min(16, total)} pages)
          </button>
        </div>
      )}
      {tocNotFound && (
        <div className="tocCallout">
          <small>No table of contents found in the first 16 pages. Enter a page range below.</small>
        </div>
      )}
      {showTocCalibrate && source?.tocCandidates && (
        <div className="tocCalibrate">
          <small>
            Detected Table of Contents:{' '}
            {source.tocCandidates
              .slice(0, 3)
              .map((c) => `${c.title} (p. ${c.printedPage})`)
              .join(', ')}
            {source.tocCandidates.length > 3 ? '…' : ''}
          </small>
          <div className="row">
            <label>
              PDF page for printed page 1
              <input
                type="number"
                min={1}
                max={total}
                value={pdfPageFor1}
                disabled={!canEdit}
                onChange={(e) => setPdfPageFor1(e.target.value)}
                placeholder="e.g. 16"
              />
            </label>
            <button type="button" disabled={!canEdit || !pdfPageFor1} onClick={() => void applyOffset()}>
              Apply offset
            </button>
            <button type="button" onClick={() => onOpenPage?.(1)}>
              Open PDF
            </button>
          </div>
        </div>
      )}
      {source?.running ? (
        <>
          <span role="status" className="visionWorking">
            {progress?.active === false
              ? 'Stopping…'
              : progress?.mode === 'toc-probe'
                ? 'Scanning front matter for Table of Contents…'
                : progress?.currentPage
                  ? `Transcribing p.${progress.currentPage} (${Math.min(progress.total, progress.done + progress.failed + 1)} of ${progress.total})…`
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
        (total > done || quote?.mode === 'toc-probe') &&
        (quote ? (
          <div
            className="visionQuote"
            ref={reviewPanel}
            tabIndex={-1}
            role="group"
            aria-label={quote.mode === 'toc-probe' ? 'Confirm TOC scan' : 'Confirm paid transcription'}
          >
            <strong>Review before sending</strong>
            <small>
              {quote.mode === 'toc-probe'
                ? `TOC scan · first ${quote.pages} pages (low-res)`
                : `${quote.pages} ${quote.pages === 1 ? 'page' : 'pages'}`}{' '}
              · OpenRouter · {visionModels.find((m) => m.id === quote.model)?.label}
            </small>
            {quote.pageNumbers && total > 1 && (
              <strong className="quotedPages">PDF pages: {pageRanges(quote.pageNumbers)}</strong>
            )}
            {quote.skipped !== undefined && quote.skipped > 0 && (
              <small>Skipping {quote.skipped} already-transcribed pages.</small>
            )}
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
                {quote.mode === 'toc-probe' ? 'Start TOC scan' : 'Start paid transcription'}
              </button>
            </div>
          </div>
        ) : (
          <>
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
                  onChange={(e) => {
                    select(e.target.value)
                    if (e.target.value.trim()) setSelectedSections(new Set())
                  }}
                  placeholder={selectedSections.size ? 'Using checked sections' : 'All unfinished pages'}
                />
              </label>
            </div>
            <div className="row">
              {hasChapters && !range.trim() && (
                <small role="status">
                  {selectedSections.size
                    ? `${buildSectionPages()?.filter(n => !['ready','manual'].includes(pageStatus.get(n) ?? '')).length ?? 0} unfinished pages selected`
                    : `All ${total - done} unfinished pages`}
                </small>
              )}
              <button disabled={!canEdit} onClick={() => void send('estimate')}>
                Review estimate
              </button>
              {failed > 0 && (
                <button
                  type="button"
                  disabled={!canEdit}
                  onClick={() => void send('estimate', { pages: failedPages })}
                >
                  Retry failed ({failed})
                </button>
              )}
            </div>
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
