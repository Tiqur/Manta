import { useEffect, useState } from 'react'
import type { Choice } from '../shared/chat.ts'
import {
  blankEvent,
  kinds,
  type Candidate,
  type Deadline,
  type Plan,
  type Proposal,
  type Ref,
  type Snapshot,
} from '../shared/course-plan.ts'
import { targetKinds } from '../shared/evidence.ts'
import { api } from './api.ts'
import type { StudyMemory } from '../shared/memory.ts'

export function CoursePlan({
  id,
  choice,
  calendar,
  open,
}: {
  id: string
  choice: Choice
  calendar: boolean
  open: (id: string, page: number) => void
}) {
  const url = `courses/${id}/plan`
  const [s, load] = useState<Snapshot>()
  const [p, set] = useState<Plan>()
  const [proposal, show] = useState<Proposal>()
  const [replaceDraft, allowReplace] = useState(false)
  const [focus, focusOn] = useState<Ref>()
  const [targets, pick] = useState<Candidate[]>([])
  const [busy, wait] = useState(false)
  const [status, say] = useState('')
  const [memory, read] = useState<StudyMemory>()
  const [archive, replace] = useState<number[]>([])
  useEffect(() => {
    let live = true
    void api('study-memory')
      .then((m) => {
        if (live) read(m)
      })
      .catch(() => {
        if (live) read(undefined)
      })
    return () => {
      live = false
    }
  }, [s])
  function reset(next: Snapshot) {
    allowReplace(false)
    load(next)
    set(next.plan)
    show(undefined)
    pick([])
  }
  useEffect(() => {
    void api(url)
      .then(reset)
      .catch(() => say('Could not load course.'))
  }, [url])
  if (!s || !p) return <p>{status || 'Loading…'}</p>
  const change = (patch: Partial<Plan>) => {
    set({ ...p, ...patch })
    say('Unsaved changes')
  }
  const stale = p.stamp !== s.stamp
  const ref = (r: Ref) => {
    const f = s.files.find((x) => x.id === r.file)
    return f ? (
      <button type="button" onClick={() => open(r.file, r.page)}>
        {f.name} · p.{r.page} · {f.professor}
      </button>
    ) : (
      <small>Source unavailable</small>
    )
  }
  async function submit(propose = false) {
    if (!s || !p) return
    wait(true)
    say(propose ? 'Reading course excerpts…' : 'Saving…')
    try {
      if (propose) {
        allowReplace(false)
        show(
          await api(url + '/propose', { ...choice, revision: s.revision, notes: p.notes, focus }),
        )
        say('Review the suggestions below. Nothing has been saved.')
      } else {
        reset(
          await api(url, {
            revision: s.revision,
            plan: p,
            targets,
            archive,
            memoryRevision: memory?.revision,
          }),
        )
        replace([])
        say('Course saved')
      }
    } catch (e) {
      say((e as { body?: { message: string } }).body?.message || 'Could not update course.')
    } finally {
      wait(false)
    }
  }
  const edit = (i: number, patch: Partial<Deadline>) =>
    change({ events: p.events.map((e, j) => (i === j ? { ...e, ...patch } : e)) })
  const choices = (i: number, e: Deadline, k: 'targets' | 'sections' | 'exclude') => {
    const rows =
      k === 'sections'
        ? Array.from(
            s.sections??[],
            (section) => [section.id, section.title],
          )
        : Array.from(new Map(s.existing.map((t) => [t.id, t.title])))
    return (
      <details>
        <summary>
          {k} · {e[k].length}
        </summary>
        {rows.map(([key, label]) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={e[k].includes(key)}
              onChange={(a) =>
                edit(i, { [k]: a.target.checked ? [...e[k], key] : e[k].filter((x) => x !== key) })
              }
            />
            {label}
          </label>
        ))}
      </details>
    )
  }
  const event = (e: Deadline, i: number) => (
    <details key={i} open={i >= s.plan.events.length || undefined}>
      <summary>
        {e.date || 'Choose date'} · {e.title || 'New assessment'} {e.archived ? '· archived' : ''}
      </summary>
      <input
        aria-label="Assessment title"
        placeholder="Assessment title"
        value={e.title}
        onChange={(a) => edit(i, { title: a.target.value })}
      />
      <div className="row">
        <input
          aria-label="Assessment date"
          type="date"
          value={e.date}
          onChange={(a) => edit(i, { date: a.target.value })}
        />
        <select
          aria-label="Assessment kind"
          value={e.kind}
          onChange={(a) => edit(i, { kind: a.target.value as Deadline['kind'] })}
        >
          {kinds.map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
      </div>
      <label>
        Weight (%)
        <input
          type="number"
          min={0}
          max={100}
          placeholder="Unknown"
          value={e.weight ?? ''}
          onChange={(a) => edit(i, { weight: a.target.value ? +a.target.value : null })}
        />
      </label>
      <label>
        Scope
        <select
          value={e.scope}
          onChange={(a) => edit(i, { scope: a.target.value as Deadline['scope'] })}
        >
          <option value="unknown">Unknown</option>
          <option value="cumulative">Cumulative</option>
          <option value="selected">Selected material</option>
        </select>
      </label>
      {e.scope === 'selected' && (
        <>
          {choices(i, e, 'sections')}
          {choices(i, e, 'targets')}
        </>
      )}
      {e.scope !== 'unknown' && choices(i, e, 'exclude')}
      <textarea
        aria-label="Assessment notes"
        placeholder="Scope, instructor comments…"
        value={e.notes}
        onChange={(a) => edit(i, { notes: a.target.value })}
      />
      {e.source && ref(e.source)}
      <button onClick={() => edit(i, { archived: !e.archived })}>
        {e.archived ? 'Restore' : 'Archive'}
      </button>
      {i >= s.plan.events.length && (
        <button onClick={() => change({ events: p.events.filter((_, j) => i !== j) })}>
          Discard
        </button>
      )}
    </details>
  )
  return (
    <fieldset className="coursePlan" disabled={busy}>
      {calendar ? (
        <>
          <h3>Course calendar</h3>
          <small>Only saved dates affect planning. Homework is optional.</small>
          <button onClick={() => change({ events: [...p.events, blankEvent()] })}>
            Add assessment
          </button>
          {p.events.some((e) => !e.archived) &&
            memory?.entries.some((e) => /\d{4}-\d\d-\d\d/.test(e.text)) && (
              <details>
                <summary>Replace dated study notes</summary>
                <small>Selected notes move to Memory’s archive when you save.</small>
                {memory.entries.map(
                  (entry, i) =>
                    /\d{4}-\d\d-\d\d/.test(entry.text) && (
                      <label key={i}>
                        <input
                          type="checkbox"
                          checked={archive.includes(i)}
                          onChange={(a) =>
                            replace(
                              a.target.checked ? [...archive, i] : archive.filter((j) => j !== i),
                            )
                          }
                        />
                        {entry.text}
                      </label>
                    ),
                )}
              </details>
            )}
          {Array.from(new Set(p.events.map((e) => e.date.slice(0, 7))))
            .sort()
            .map((month) => (
              <section key={month}>
                <h4>{month || 'Drafts'}</h4>
                {p.events
                  .map((e, i) => ({ e, i }))
                  .filter(({ e }) => e.date.startsWith(month) && !!e.date === !!month)
                  .sort((a, b) => a.e.date.localeCompare(b.e.date))
                  .map(({ e, i }) => event(e, i))}
              </section>
            ))}
          {s.agenda && (
            <>
              <h4>Across courses · saved dates</h4>
              <div style={{ whiteSpace: 'pre-wrap' }}>{s.agenda}</div>
            </>
          )}
        </>
      ) : (
        <>
          <label>
            Class notes
            <textarea
              rows={3}
              maxLength={2000}
              placeholder="What changed in class?"
              value={p.notes}
              onChange={(a) => change({ notes: a.target.value })}
            />
          </label>
          <details className="bookOutline">
            <summary>
              Course outline · {s.files.length} {s.files.length === 1 ? 'source' : 'sources'}
            </summary>
            <small>Detected from page headings. Ranges are approximate.</small>
            {s.files.map((f) => (
              <details key={f.id}>
                <summary>{f.name}</summary>
                {f.outline.map((x) => (
                  <div key={x.from}>
                    <button type="button" onClick={() => open(f.id, x.from)}>
                      {x.chapter && `${x.chapter} › `}
                      {x.title} · pp. {x.from}–{x.to}
                    </button>
                    <button
                      type="button"
                      aria-pressed={focus?.file === f.id && focus.page === x.from}
                      onClick={() => {
                        show(undefined)
                        focusOn({ file: f.id, page: x.from })
                      }}
                    >
                      Focus
                    </button>
                  </div>
                ))}
              </details>
            ))}
          </details>
          {focus && (
            <div>
              Focused excerpts: {ref(focus)}{' '}
              <button
                type="button"
                onClick={() => {
                  focusOn(undefined)
                  show(undefined)
                }}
              >
                Use all sources
              </button>
            </div>
          )}
          <small>
            Build sends sampled text from {focus ? 'this range' : 'across the course'} and your
            notes to {choice.provider} / {choice.model} · {choice.effort} effort · one request. Scans need transcription first.
          </small>
          <button disabled={!s.files.length} onClick={() => void submit(true)}>
            {p.brief || p.style ? 'Update course' : 'Build course'}
          </button>
          {stale && (p.brief || p.style) && (
            <p>Sources changed. Previous analysis is withheld from planning until updated.</p>
          )}
          {proposal && (
            <section>
              <h3>Suggested update</h3>
              <p>{proposal.brief}</p>
              <p>{proposal.style}</p>
              {proposal.refs.map((r, i) => (
                <div key={i}>{ref(r)}</div>
              ))}
              {(p.brief!==s.plan.brief||p.style!==s.plan.style)&&<label><input type="checkbox" checked={replaceDraft} onChange={e=>allowReplace(e.target.checked)}/> Replace my unsaved brief and style</label>}
              <button disabled={!replaceDraft&&(p.brief!==s.plan.brief||p.style!==s.plan.style)}
                onClick={() =>
                  change({
                    brief: proposal.brief,
                    style: proposal.style,
                    refs: proposal.refs,
                    stamp: s.stamp,
                  })
                }
              >
                Use suggested brief and style
              </button>
              {proposal.events.map((e, i) => (
                <div key={i}>
                  {e.title} · {e.date} {e.source && ref(e.source)}
                  <button
                    disabled={p.events.includes(e)}
                    onClick={() => change({ events: [...p.events, e] })}
                  >
                    Include date
                  </button>
                </div>
              ))}
              {proposal.targets.map((t, i) => (
                <div key={i}>
                  <label>
                    <input
                      type="checkbox"
                      checked={targets.includes(t)}
                      onChange={(a) => {
                        pick(a.target.checked ? [...targets, t] : targets.filter((x) => x !== t))
                        say('Unsaved changes')
                      }}
                    />
                    {t.section} · {t.title}
                  </label>
                  {ref(t)}
                  {targets.includes(t) && (
                    <>
                      {(['title', 'section', 'prerequisite'] as const).map((k) => (
                        <input
                          key={k}
                          aria-label={k}
                          placeholder={k}
                          value={t[k]}
                          onChange={(a) => {
                            const next = { ...t, [k]: a.target.value }
                            show({
                              ...proposal,
                              targets: proposal.targets.map((x) => (x === t ? next : x)),
                            })
                            pick(targets.map((x) => (x === t ? next : x)))
                          }}
                        />
                      ))}
                      <select
                        aria-label="Target kind"
                        value={t.kind}
                        onChange={(a) => {
                          const next = { ...t, kind: a.target.value as Candidate['kind'] }
                          show({
                            ...proposal,
                            targets: proposal.targets.map((x) => (x === t ? next : x)),
                          })
                          pick(targets.map((x) => (x === t ? next : x)))
                        }}
                      >
                        {targetKinds.map((k) => (
                          <option key={k}>{k}</option>
                        ))}
                      </select>
                    </>
                  )}
                </div>
              ))}
            </section>
          )}
          <label>
            Course brief
            <textarea
              rows={5}
              maxLength={2000}
              value={p.brief}
              onChange={(a) => {allowReplace(false); change({ brief: a.target.value })}}
            />
          </label>
          <label>
            Exam style · hypothesis
            <textarea
              rows={3}
              maxLength={2500}
              value={p.style}
              onChange={(a) => {allowReplace(false); change({ style: a.target.value })}}
            />
          </label>
          {p.refs.map((r, i) => (
            <div key={i}>{ref(r)}</div>
          ))}
          {stale && (
            <button
              onClick={() =>
                change({
                  stamp: s.stamp,
                  refs: p.refs.filter((r) => s.files.some((f) => f.id === r.file)),
                })
              }
            >
              I verified this brief against current files
            </button>
          )}
          <button onClick={() => change({ brief: '', style: '', refs: [], stamp: s.stamp })}>
            Clear analysis
          </button>
        </>
      )}
      <div role="status">{status}</div>
      <button className="primary" onClick={() => void submit()}>
        Save course{targets.length ? ` · ${targets.length} targets` : ''}
      </button>
    </fieldset>
  )
}
