import { useEffect, useState } from 'react'
import type { Analysis, Change, CourseView, Scope } from '../shared/curriculum.ts'
import type { CardOffer, Choice } from '../shared/chat.ts'
import { targetKinds } from '../shared/evidence.ts'
import { api } from './api.ts'
import { Prose } from './Prose.tsx'

type Item = CourseView['topics'][number]
const scopes: Scope[] = ['included', 'uncertain', 'excluded']
const errorText = (e: unknown) =>
  (e as { body?: { message?: string } })?.body?.message ??
  'Could not save. Refresh and check your changes.'

export function Curriculum({
  id,
  overview,
  choice,
  go,
  open,
  start,
  block,
  resume,
}: {
  id: string
  overview: boolean
  choice: Choice
  go: (tab: string) => void
  open: (file: string, page: number) => void
  start?: (offer: CardOffer) => Promise<boolean>
  block?: (id: string) => void
  resume?: (id: string) => Promise<void>
}) {
  const [data, set] = useState<CourseView>(),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const [primary, select] = useState(''),
    [notes, note] = useState(''),
    [proposal, review] = useState<Analysis>()
  const path = `courses/${encodeURIComponent(id)}/curriculum`
  async function run(fn: () => Promise<void>) {
    wait(true)
    fail('')
    try {
      await fn()
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  async function refresh() {
    const next = await api(path)
    set(next)
    review(next.proposal)
  }
  useEffect(() => {
    void run(refresh)
  }, [id])
  useEffect(() => {
    if (!data?.running) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const next = await api(path)
        if (!cancelled) {
          set(next)
          review(next.proposal)
        }
      } catch (e) {
        if (!cancelled) fail(errorText(e))
      }
    }, 2000)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [data, path])
  const alert = error && (
    <p role="alert">
      {error} <button onClick={() => void run(refresh)}>Refresh</button>
    </p>
  )
  if (!data) return alert || <p>Loading curriculum…</p>
  const view = data
  const included = view.topics.filter((t) => t.effective === 'included')
  const active = (topic: Item) =>
    view.skills.filter((s) => s.active && topic.targets.includes(s.id))
  const rec = view.recommendations[0]
  const next =
    included.find((t) => t.id === rec?.id) ?? included.find((t) => !t.attempts) ?? included[0]
  const unplaced = view.skills.filter((s) => !view.topics.some((t) => t.targets.includes(s.id)))
  function change(c: Change) {
    return run(async () => {
      set(await api(path, { key: crypto.randomUUID(), revision: view.revision, changes: [c] }))
      review(undefined)
    })
  }
  async function study(t: Item, skill = active(t)[0]) {
    const current: CourseView = await api(path)
    const item = current.topics.find((x) => x.id === t.id)
    if (
      !item ||
      item.effective !== 'included' ||
      item.title !== t.title ||
      (skill &&
        (!item.targets.includes(skill.id) ||
          !current.skills.some((x) => x.id === skill.id && x.active)))
    ) {
      set(current)
      throw Error('Scope changed')
    }
    const card = current.recommendations.find((c) => c.id === t.id && c.target === skill?.id)?.card
    if (card && resume) return resume(card)
    if (
      !start ||
      !(await start({
        type: 'study-card',
        courseId: id,
        kind: skill ? 'problem' : 'lesson',
        topic: (skill?.title ?? t.title).slice(0, 200),
        targetIds: skill ? [skill.id] : [],
      }))
    )
      throw Error('Could not start study')
  }
  function analyze(section?: string, local = false) {
    void run(async () => {
      const result = await api(path + '/analyze', {
        key: crypto.randomUUID(),
        revision: view.revision,
        primary,
        notes,
        section,
        local,
        ...choice,
      })
      review(result)
    })
  }
  function accept() {
    if (!proposal) return
    void run(async () => {
      const next: CourseView = await api(path + '/accept', proposal)
      set(next)
      review(undefined)
      const t = next.topics.find((t) => t.id === proposal.section)
      if (t && start)
        await study(
          t,
          next.skills.find((s) => s.active && t.targets.includes(s.id)),
        )
    })
  }
  const price = (
    <small>
      One model request · {choice.provider} / {choice.model || 'choose a model in Settings'} · up to
      42,000 excerpt characters. Provider rates apply.
    </small>
  )
  const build = (
    <div className="courseBox">
      <h3>{view.topics.length ? 'Update from materials' : 'Build your course'}</h3>
      {!view.files.length ? (
        <button onClick={() => go('Materials')}>Add materials</button>
      ) : (
        <>
          <label>
            Use as course outline
            <select value={primary} onChange={(e) => select(e.target.value)}>
              <option value="">{view.primary ? `Automatic · ${view.primary}` : 'Choose from materials'}</option>
              {view.files.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} · {f.pages} pages
                </option>
              ))}
            </select>
          </label>
          <label>
            What counts?{' '}
            <input
              value={notes}
              maxLength={1000}
              onChange={(e) => note(e.target.value)}
              placeholder="Optional · Chapters 2–7 and 10 only"
            />
          </label>
          {price}
          <div className="row">
            <button className="primary" onClick={() => analyze()} disabled={!choice.model}>
              Build course
            </button>
            <button onClick={() => analyze(undefined, true)}>Use headings offline</button>
          </div>
        </>
      )}
      {overview && <button onClick={() => go('Curriculum')}>Set up manually</button>}
    </div>
  )
  const preview = proposal && (
    <div className="courseBox" role="region" aria-label="Review course proposal">
      <h3>Here’s what I understood</h3>
      <small>Review before saving · {proposal.dispatches} model calls</small>
      {proposal.gaps.map((g, i) => (
        <p key={i}>{g}</p>
      ))}
      {proposal.topics.map((t, i) => (
        <div className="courseReview" key={t.id}>
          <input
            aria-label="Proposed title"
            value={t.title}
            onChange={(e) =>
              review({
                ...proposal,
                topics: proposal.topics.map((a, j) =>
                  j === i ? { ...a, title: e.target.value } : a,
                ),
              })
            }
          />
          <select
            aria-label={`Scope of ${t.title}`}
            value={t.scope}
            onChange={(e) =>
              review({
                ...proposal,
                topics: proposal.topics.map((a, j) =>
                  j === i ? { ...a, scope: e.target.value as Scope } : a,
                ),
              })
            }
          >
            {scopes.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <small>
            {t.existing ? `Update · previously ${t.before}` : 'New section'} · {t.reason}{' '}
            {t.source && (
              <button onClick={() => open(t.source!.file, t.source!.from)}>
                pp. {t.source.from}–{t.source.to}
              </button>
            )}{' '}
            {t.dependencies?.map((r) => (
              <button key={r.file} onClick={() => open(r.file, r.from)}>
                Scope evidence · p. {r.from}
              </button>
            ))}{' '}
            <button
              onClick={() =>
                review({ ...proposal, topics: proposal.topics.filter((_, j) => j !== i) })
              }
            >
              Skip
            </button>
          </small>
        </div>
      ))}
      {proposal.skills.map((s, i) => (
        <div key={i} className="row">
          <input
            aria-label="Skill title"
            value={s.title}
            onChange={(e) =>
              review({
                ...proposal,
                skills: proposal.skills.map((a, j) =>
                  i === j ? { ...a, title: e.target.value } : a,
                ),
              })
            }
          />
          <small>
            {s.kind} · {s.level} · p. {s.page}
          </small>
          <button
            onClick={() =>
              review({
                ...proposal,
                skills: proposal.skills.filter((_, j) => i !== j),
                complete: false,
              })
            }
          >
            Skip
          </button>
        </div>
      ))}
      <div className="row">
        <button
          className="primary"
          disabled={!proposal.skills.length && !proposal.topics.length}
          onClick={accept}
        >
          {proposal.section ? 'Accept & start studying' : 'Accept outline'}
        </button>
        <button
          onClick={() =>
            void run(async () => {
              await api(path + '/dismiss', { key: proposal.key })
              review(undefined)
            })
          }
        >
          Discard proposal
        </button>
      </div>
    </div>
  )
  function row(t: Item, index: number) {
    const file = view.files.find((f) => f.id === t.source?.file),
      skills = active(t)
    const edit = (fields: Omit<Extract<Change, { op: 'edit' }>, 'id' | 'op'>) =>
      change({ op: 'edit', id: t.id, ...fields })
    return (
      <details key={t.id} className={'courseTopic' + (t.parent ? ' nestedTopic' : '')}>
        <summary>
          <Prose text={t.title} />
          <small>
            {t.effective} ·{' '}
            {t.stale
              ? 'source changed'
              : t.detail === 'mapped'
                ? 'mapped'
                : t.targets.length
                  ? 'partly mapped'
                  : 'outline only'}{' '}
            · {t.attempts} attempts{t.pace ? ` · lectures ${t.pace}` : ''}
          </small>
        </summary>
        <p>
          {t.reason}{' '}
          {file && t.source && (
            <button onClick={() => open(file.id, t.source!.from)}>
              {file.name} · pp. {t.source.from}–{t.source.to}
            </button>
          )}
        </p>
        <div className="row">
          <label>
            Scope{' '}
            <select value={t.scope} onChange={(e) => void edit({ scope: e.target.value as Scope })}>
              {scopes.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label>
            Lectures{' '}
            <select
              value={t.pace ?? 'unknown'}
              onChange={(e) => void edit({ pace: e.target.value as Item['pace'] })}
            >
              {['unknown', 'partial', 'through'].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={!!t.familiar}
              onChange={(e) => void edit({ familiar: e.target.checked })}
            />{' '}
            Studied elsewhere
          </label>
        </div>
        {t.effective === 'included' && (
          <div className="row">
            <button disabled={!start} className="primary" onClick={() => void run(() => study(t))}>
              {skills.length ? 'Study' : 'Study directly'}
            </button>
            {file && t.detail !== 'mapped' && !proposal && (
              <>
                <button disabled={!choice.model || t.stale} onClick={() => analyze(t.id)}>
                  Map skills for study
                </button>
                {price}
              </>
            )}
          </div>
        )}
        {skills.map((s) => (
          <button
            key={s.id}
            disabled={!start || t.effective !== 'included'}
            onClick={() => void run(() => study(t, s))}
          >
            <Prose text={s.title} />
          </button>
        ))}
        {t.history.map((h, i) => (
          <button key={i} onClick={() => block?.(h.blockId)}>
            View attempt · {h.title}
          </button>
        ))}
        <details>
          <summary>Edit section & skills</summary>
          {!!view.files.length && (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget),
                  file = view.files.find((x) => x.id === f.get('file'))
                if (file)
                  void edit({
                    source: {
                      file: file.id,
                      stamp: file.stamp,
                      from: Number(f.get('from')),
                      to: Number(f.get('to')),
                    },
                  })
              }}
            >
              <select aria-label="Source file" name="file" defaultValue={t.source?.file}>
                {view.files.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
              <label>
                From{' '}
                <input
                  type="number"
                  min="1"
                  name="from"
                  defaultValue={t.source?.from ?? 1}
                  required
                />
              </label>
              <label>
                To{' '}
                <input type="number" min="1" name="to" defaultValue={t.source?.to ?? 1} required />
              </label>
              <button>Link pages</button>
            </form>
          )}
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              void edit({ title: String(new FormData(e.currentTarget).get('title')) })
            }}
          >
            <input
              aria-label="Section name"
              name="title"
              defaultValue={t.title}
              required
              maxLength={200}
            />
            <button>Rename</button>
          </form>
          <div className="row">
            <button disabled={!index} onClick={() => void edit({ move: index - 1 })}>
              Move up
            </button>
            <button
              disabled={index === view.topics.length - 1}
              onClick={() => void edit({ move: index + 1 })}
            >
              Move down
            </button>
            {t.locked && (
              <button onClick={() => void edit({ release: true })}>Release override</button>
            )}
          </div>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              void change({
                op: 'skill',
                id: t.id,
                skill: {
                  title: String(f.get('title')),
                  kind: f.get('kind') as (typeof targetKinds)[number],
                },
              })
            }}
          >
            <input
              name="title"
              aria-label="New skill"
              placeholder="New skill"
              required
              maxLength={200}
            />
            <select name="kind" aria-label="Skill type">
              {targetKinds.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            <button>Add skill</button>
          </form>
          <select
            aria-label="Link existing skill"
            value=""
            onChange={(e) => void change({ op: 'link', id: t.id, target: e.target.value })}
          >
            <option value="" disabled>
              Link existing skill…
            </option>
            {view.skills
              .filter((s) => !t.targets.includes(s.id))
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
          </select>
        </details>
      </details>
    )
  }
  return (
    <fieldset className="courseSurface" disabled={busy || (view.running && !error)}>
      {alert}
      {view.running ? <p role="status">Analysis running. Results will appear here automatically.</p> : busy && <p role="status">Working…</p>}
      {view.warnings.map((w, i) => (
        <p key={i}>{w}</p>
      ))}
      {preview}
      {overview ? (
        <>
          <h2>{view.title}</h2>
          {next ? (
            <div className="courseBox">
              <small>
                Next study block
                {rec ? ` · ${rec.minutes} min ${rec.range ? 'estimate' : 'time box'}` : ''}
              </small>
              <Prose text={rec?.title ?? next.title} />
              <p>{rec?.why ?? 'Included in your course outline.'}</p>
              <button
                className="primary"
                disabled={!start}
                onClick={() =>
                  void run(() =>
                    study(
                      next,
                      active(next).find((s) => s.id === rec?.target),
                    ),
                  )
                }
              >
                Start studying
              </button>
            </div>
          ) : (
            !proposal && build
          )}
          <div className="courseFacts">
            <section>
              <h3>Required</h3>
              {included.length} included ·{' '}
              {view.topics.filter((t) => t.effective === 'uncertain').length} uncertain
              <p>{view.known ? 'Confirmed scope' : 'Course boundaries unknown'}</p>
              <button onClick={() => go('Curriculum')}>Review curriculum</button>
            </section>
            <section>
              <h3>Keeping up</h3>
              {included.filter((t) => t.attempts).length}/{included.length} sections with practice
              <p>
                Lectures:{' '}
                {included
                  .filter((t) => t.pace)
                  .map((t) => `${t.pace} ${t.title} (${t.reported})`)
                  .join(', ') || 'unknown'}
              </p>
              <small>
                {included.filter((t) => !active(t).length).length} sections without skills ·
                workload unknown
              </small>
            </section>
            <section>
              <h3>Upcoming</h3>
              {view.nextEvent
                ? `${view.nextEvent.title} · ${view.nextEvent.date}`
                : 'No confirmed date'}
              <p>
                <button onClick={() => go('Calendar')}>Open calendar</button>
              </p>
            </section>
          </div>
        </>
      ) : (
        <>
          <h3>Curriculum · {included.length} included</h3>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              const form = e.currentTarget,
                f = new FormData(form)
              void change({
                op: 'add',
                title: String(f.get('title')),
                parent: String(f.get('parent')) || undefined,
              }).then(() => {
                form.reset()
              })
            }}
          >
            <input
              name="title"
              aria-label="New section"
              required
              maxLength={200}
              placeholder="Section or lecture topic"
            />
            <select name="parent" aria-label="Parent chapter">
              <option value="">Top level</option>
              {view.topics
                .filter((t) => !t.parent)
                .map((t) => (
                  <option value={t.id} key={t.id}>
                    {t.title}
                  </option>
                ))}
            </select>
            <button>Add section</button>
          </form>
          <label>
            <input
              type="checkbox"
              checked={view.known}
              disabled={!view.topics.length}
              onChange={(e) => void change({ op: 'boundaries', known: e.target.checked })}
            />{' '}
            I’ve confirmed the course boundaries
          </label>
          {view.topics.map(row)}
          {!!unplaced.length && <p>Unplaced skills: {unplaced.map((s) => s.title).join(', ')}</p>}
          {!proposal && build}
        </>
      )}
      {!!view.history.length && (
        <details>
          <summary>Change history</summary>
          {view.history.map((h) => (
            <p key={h.key}>
              {new Date(h.at).toLocaleDateString()} · {h.note}{' '}
              {h.canUndo && (
                <button onClick={() => void change({ op: 'undo', key: h.key })}>Undo</button>
              )}
            </p>
          ))}
        </details>
      )}
    </fieldset>
  )
}
