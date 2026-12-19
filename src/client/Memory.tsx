import { useEffect, useState, useRef } from 'react'
import { api } from './api.ts'
import { ArrowLeft, Plus } from 'lucide-react'
import { archiveLimit, maxNotes, maxNoteLength, memoryLimit, type StudyMemory } from '../shared/memory.ts'
import type { SessionDigest } from '../shared/chat.ts'
import { Prose } from './Prose.tsx'

type Overview = {
  counts: { turns: number; blocks: number; skills: number; observations: number }
  latest: { model: string; used: number; at: number } | null
  contextWindow: number
  dossier: string
  estimate: number
}

export function MemoryPage({
  onBack,
  onRetryDigest,
  canRetry,
  onViewBlock,
  archiveOnly = false,
  otherSessions = [],
}: {
  onBack: () => void
  onRetryDigest?: (id: string) => Promise<void> | void
  canRetry?: boolean
  onViewBlock?: (id: string) => void
  archiveOnly?: boolean
  otherSessions?: {id: string; title: string; status: string}[]
}) {
  const page = useRef<HTMLDialogElement>(null)
  const [overview, setOverview] = useState<Overview>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    page.current?.showModal()
    if (!archiveOnly) void api('study-memory/overview').then(setOverview).catch(() => setFailed(true))
  }, [archiveOnly])
  const last = overview?.latest
  return <dialog ref={page} className="memoryPage" onCancel={onBack} aria-label={archiveOnly ? 'Past sessions' : 'Study memory'}>
    <div className="memoryContent">
      <button className="memoryBack" onClick={onBack}><ArrowLeft size={16} /> Back to chat</button>
      {!archiveOnly && <><h1>Memory</h1>
      {overview && <div className="memoryStats">
        {([
          ['Saved exchanges', overview.counts.turns], ['Study blocks', overview.counts.blocks],
          ['Tracked skills', overview.counts.skills], ['Graded observations', overview.counts.observations],
        ] as const).map(([label, count]) => <div key={label}><small>{label}</small><strong>{count.toLocaleString()}</strong></div>)}
      </div>}
      <div className="memoryColumns">
        <section className="settings"><MemoryPanel onViewBlock={onViewBlock} /></section>
        <section>
          <h2>Context</h2>
          {failed && <p role="alert">Could not load context stats.</p>}
          {overview && <>
            {last ? <>
              <div className="row between"><strong>Last recorded call</strong>
                <span>{(last.used / overview.contextWindow * 100).toFixed(1)}%</span></div>
              <progress aria-label="Context used" value={last.used} max={overview.contextWindow} />
              <div>{last.used.toLocaleString()} / {overview.contextWindow.toLocaleString()} tokens</div>
              <small>{last.model} · {new Date(last.at).toLocaleString()}</small>
            </> : <p>No token usage recorded yet.</p>}
            <h3>Planning context</h3>
            <p>The Orchestrator receives active notes, a study summary and up to {overview.contextWindow <= 32768 ? 6 : 14} recent exchanges. Guided tutors get up to 24 exchanges from their own block. Cold assessments omit previous exchanges.</p>
            <p>Older conversations stay searchable. The Context button shows the actual request for this tab.</p>
            <details>
              <summary>Study summary · ~{overview.estimate.toLocaleString()} tokens</summary>
              <small>Preview using a {overview.contextWindow.toLocaleString()}-token window. Notes and chat are separate.</small>
              <pre>{overview.dossier}</pre>
            </details>
          </>}
        </section>
      </div>
      </>}
      <SessionArchivePanel
        onRetryDigest={onRetryDigest}
        canRetry={canRetry}
        onViewBlock={onViewBlock}
      />
      {archiveOnly && otherSessions.length > 0 && <details className="memorySessions">
        <summary>Other saved sessions</summary>
        {otherSessions.map(session => <button key={session.id} className="parked" onClick={() => onViewBlock?.(session.id)}>
          <Prose text={session.title} /><small>{session.status}</small>
        </button>)}
      </details>}
    </div>
  </dialog>
}

function MemoryPanel({onViewBlock}:{onViewBlock?:(id:string)=>void}) {
  const [expiry,setExpiry] = useState('')
  const [restoreDates,setRestoreDates] = useState<Record<number,string>>({})
  const [state, setState] = useState<StudyMemory>()
  const [editing, setEditing] = useState<number>()
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    void api('study-memory').then(setState).catch(() => setError('Could not load study memory.'))
  }, [])
  if (!state) return <p role="status">{error || 'Loading memory…'}</p>
  const { entries, automatic, revision } = state
  const used = entries.reduce((sum, entry) => sum + entry.text.length, 0)
  function cancel() {
    setEditing(undefined)
    setDraft('')
    setExpiry('')
    setRestoreDates({})
    setError('')
  }
  async function update(change: object) {
    setBusy(true)
    try {
      setState(await api('study-memory', { revision, ...change }))
      cancel()
    } catch (e) {
      setError((e as { body?: { error?: string } }).body?.error || 'Could not save. Try again.')
    } finally {
      setBusy(false)
    }
  }
  return <>
    <h2>Saved notes</h2>
    <p>These notes go to your Orchestrator across sessions. Removing a note keeps the original chat.</p>
    <label className="checkRow">
      <input type="checkbox" checked={automatic} disabled={busy || editing !== undefined}
        onChange={e => void update({ automatic: e.target.checked })} />
      Save important study details from chat automatically
    </label>
    <div className="row between memoryCount">
      <small>{entries.length} / {maxNotes} notes · {used} / {memoryLimit} characters</small>
      {editing === undefined && <button disabled={busy || entries.length >= maxNotes || used >= memoryLimit}
        onClick={() => setEditing(entries.length)}><Plus size={15} /> Add note</button>}
    </div>
    {!entries.length && editing === undefined && <p className="memoryEmpty">No notes yet. Add an exam date, a topic to revisit or a plan for tomorrow.</p>}
    {error && <p role="alert">{error}</p>}
    {[...entries, undefined].map((note, index) => editing === index ? (
      <div className="memoryItem" key={index}>
        <textarea autoFocus aria-label="Study note" placeholder="Algebra exam on May 20 covers ideals and modules."
          maxLength={maxNoteLength} value={draft} onChange={e => setDraft(e.target.value)} />
        <label>Inactive from (optional) <input type="date" value={expiry} onChange={e=>setExpiry(e.target.value)}/></label>
        <div className="row between">
          <small>{draft.length} / {maxNoteLength} · Your edits are protected</small>
          <div className="row">
            <button disabled={busy} onClick={cancel}>Cancel</button>
            <button className="primary" disabled={busy || !draft.trim()} onClick={() => void update({ index, text: draft, expected:note?.text,expiresOn:expiry||undefined })}>Save note</button>
          </div>
        </div>
      </div>
    ) : note ? (
      <div className="memoryItem" key={index}>
        <div>{note.text}</div>
        <div className="row between">
          <small>{note.manual ? 'You' : 'Summary from chat'} · Saved {note.day}{note.expiresOn && ` · Inactive from ${note.expiresOn}`}
            {note.source && onViewBlock && <button onClick={()=>onViewBlock(note.source!.blockId)}>Source · #{note.source.ordinal}</button>}
          </small>
          <div className="row">
            <button disabled={busy || editing !== undefined} onClick={() => { setDraft(note.text); setExpiry(note.expiresOn??''); setEditing(index) }}>Edit</button>
            <button disabled={busy || editing !== undefined} onClick={() => void update({ index, expected:note.text,action:'archive' })}>Archive</button>
            <button disabled={busy || editing !== undefined} onClick={() => void update({ index, expected:note.text,text: null })}>Remove</button>
          </div>
        </div>
      </div>
    ) : null)}
    <details><summary>Archived & expired · {state.archive?.length ?? 0} / {archiveLimit}</summary>
      {state.archive?.map((entry,index)=><div className="memoryItem" key={index}>
        <p>{entry.text}</p>
        {entry.expiresOn && <label>Inactive from {entry.expiresOn} · New expiry <input type="date" value={restoreDates[index]??''} onChange={e=>setRestoreDates({...restoreDates,[index]:e.target.value})}/></label>}
        <button disabled={busy || editing!==undefined} onClick={()=>void update({index,expected:entry.text,action:'restore',expiresOn:restoreDates[index]||undefined})}>Restore</button>
        <button disabled={busy || editing!==undefined} onClick={()=>void update({index,expected:entry.text,action:'forget'})}>Delete permanently</button>
      </div>)}
    </details>
  </>
}


function SessionArchivePanel({
  onRetryDigest,
  canRetry,
  onViewBlock,
}: {
  onRetryDigest?: (id: string) => Promise<void> | void
  canRetry?: boolean
  onViewBlock?: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  const [digests, setDigests] = useState<SessionDigest[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const [retrying, setRetrying] = useState<string[]>([])
  const hasPending = digests.some((d) => d.state === 'ending') || retrying.length > 0

  useEffect(() => {
    let active = true
    const timer = setTimeout(() => {
      setLoading(true)
      const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''
      void api(`sessions/digests${qs}`)
        .then((res: { digests: SessionDigest[] }) => {
          if (!active) return
          setDigests(res.digests ?? [])
          setError('')
        })
        .catch(() => {
          if (active) setError('Could not load past sessions.')
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    }, query ? 180 : 0)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [query, tick])

  useEffect(() => {
    if (!hasPending) return
    let active = true
    const timer = setInterval(() => {
      void api('sessions/status')
        .then((res: { compilingIds?: string[] }) => {
          if (!active) return
          if (!(res.compilingIds ?? []).length) {
            setRetrying([])
            setTick((n) => n + 1)
          }
        })
        .catch(() => {})
    }, 2000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [hasPending])

  const retry = async (id: string) => {
    if (!onRetryDigest) return
    setRetrying((list) => (list.includes(id) ? list : [...list, id]))
    try {
      await onRetryDigest(id)
      setTick((n) => n + 1)
    } catch {
      setRetrying((list) => list.filter((item) => item !== id))
    }
  }

  return (
    <section className="memorySessions" aria-label="Searchable past sessions">
      <div className="row between">
        <div>
          <h2>Past sessions (searchable)</h2>
          <p>
            The Orchestrator can see the latest handoff and summaries of up to five earlier sessions. Search here for older work.
          </p>
        </div>
        <input
          type="search"
          className="sessionSearchInput"
          placeholder="Search past sessions…"
          aria-label="Search past sessions"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {error && <p role="alert">{error}</p>}
      {!loading && !digests.length && (
        <p className="memoryEmpty">
          {query.trim() ? 'No matching sessions found.' : 'No compiled past sessions yet. End a session to compile it here.'}
        </p>
      )}
      {digests.length > 0 && (
        <div className="sessionDigestList">
          {digests.map((d) => {
            const mins = Math.round(d.summary.elapsedMs / 60000)
            const obs = d.summary.observations
            const tasks = d.summary.tasks
            const running = d.state === 'ending' || retrying.includes(d.sessionId)
            const sources = d.context?.threadSources ?? []
            const planTotal = tasks
              ? tasks.complete.length + tasks.open.length + tasks.omittedOpen + tasks.omittedComplete
              : 0
            return (
              <article key={d.sessionId} className="memoryItem sessionDigestCard">
                <div className="row between">
                  <strong><Prose text={d.title} /></strong>
                  <small className={`digestState state-${d.state}`}>
                    {d.state === 'ending'
                      ? 'compiling…'
                      : d.state === 'failed'
                        ? `narrative failed · ${d.day}`
                        : d.day}
                  </small>
                </div>
                {d.state === 'ending' && (
                  <p className="digestPending" role="status">
                    Compiling the narrative… Saved facts below are available now.
                  </p>
                )}
                {d.state === 'failed' && (
                  <p className="digestFailed" role="status">
                    {d.context?.compileError === 'timeout'
                      ? 'Narrative timed out. Saved summary is complete.'
                      : d.context?.compileError === 'unavailable'
                        ? 'Narrative model unavailable. Saved summary is complete.'
                        : 'Narrative compile failed. Saved summary is complete.'}
                    {onRetryDigest && (
                      <button
                        type="button"
                        className="retryDigest"
                        disabled={!canRetry || running}
                        onClick={() => void retry(d.sessionId)}
                      >
                        {running ? 'Retrying…' : 'Retry compile'}
                      </button>
                    )}
                  </p>
                )}
                {d.narrative && <p className="digestNarrative">{d.narrative}</p>}
                {d.openThreads.length > 0 && (
                  <ul className="digestThreads">
                    {d.openThreads.map((t, i) => {
                      const source = sources[i]
                      return (
                        <li key={i}>
                          <span>{t}</span>
                          {source?.blockId && onViewBlock && (
                            <button
                              type="button"
                              className="digestSourceLink"
                              aria-label={`View source for unresolved item: ${t}`}
                              onClick={() => onViewBlock(source.blockId!)}
                            >
                              View source
                            </button>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                )}
                {d.nextCue && (
                  <p className="digestNextCue">
                    <strong>Next cue:</strong> {d.nextCue}
                  </p>
                )}
                {tasks && planTotal > 0 && (
                  <p className="digestPlan">
                    <strong>Session Plan:</strong> {tasks.complete.length}/{planTotal} done
                    {tasks.open.length
                      ? ` · open: ${tasks.open.map((task) => task.title).join('; ')}`
                      : ''}
                  </p>
                )}
                <small className="digestMeta">
                  {d.summary.childBlocks.length} study block(s) · {mins}m active · {obs.independent} independent / {obs.assisted} assisted / {obs.missed} missed
                  {d.summary.failureModes.length ? ` · friction: ${d.summary.failureModes.join(', ')}` : ''}
                </small>
                {onViewBlock && <button type="button" aria-label={`Open session: ${d.title}`} onClick={() => onViewBlock(d.sessionId)}>Open session</button>}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
