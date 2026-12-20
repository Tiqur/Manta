import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ChevronRight, Search } from 'lucide-react'
import type { Choice } from '../shared/chat.ts'
import type {
  CourseView,
  PreparationQuote,
  Skill,
  Analysis,
  PreparationStep,
} from '../shared/curriculum.ts'
import type { CourseReadiness, TargetReadiness } from '../shared/readiness.ts'
import { api } from './api.ts'
import { Prose } from './Prose.tsx'
import { Toggle } from './PreparationPreview.tsx'
import { buildCurriculumTree, type CourseTopic as Topic } from './curriculum-tree.ts'
import './course-map.css'

type Props = {
  path: string
  view: CourseView
  choice: Choice
  go: (next: string) => void
  open: (file: string, page: number) => void
  block?: (id: string) => void
  study: (t: Topic, s?: CourseView['skills'][number]) => void
  refresh: () => Promise<void>
}
const usd = (n: number) => `$${n.toFixed(3)}`
function PreparationTrace({ steps }: { steps: PreparationStep[] }) {
  const icons = steps.map((step) => {
    const status =
      step.status === 'running' && step.detail?.startsWith('Response received')
        ? 'validating'
        : step.status
    return (
      <li key={step.id} className={`prepTraceRow is-${status}`}>
        <span className="prepTraceIcon" aria-hidden="true">
          {status === 'running' || status === 'validating' ? (
            <span className="prepTraceSpinner" />
          ) : status === 'done' ? (
            '✓'
          ) : status === 'error' ? (
            '!'
          ) : status === 'skipped' ? (
            '–'
          ) : (
            '○'
          )}
        </span>
        <div>
          <strong>{step.label}</strong>
          {step.detail && <p>{step.detail}</p>}
        </div>
      </li>
    )
  })
  return (
    <section className="prepTrace" aria-label="Skill preparation trace">
      <header>
        <span>Background pipeline</span>
        <small>
          {steps.filter((s) => s.status === 'done').length} of {steps.length} steps done
        </small>
      </header>
      <ol>{icons}</ol>
    </section>
  )
}
function ranges(pages: number[]) {
  const groups: string[] = []
  for (let i = 0; i < pages.length; i++) {
    const first = pages[i]
    while (pages[i + 1] === pages[i] + 1) i++
    groups.push(first === pages[i] ? String(first) : `${first}–${pages[i]}`)
  }
  return groups.join(', ')
}
function estimateDetails(quote: PreparationQuote) {
  const vision = quote.files.flatMap((f) => (f.vision ? [f.vision] : []))
  const price = vision.reduce((a, v) => a + v.estimateUsd, 0)
  const seconds = vision.reduce((a, v) => a + v.seconds, 0)
  return (
    <>
      <div className="prepPanel">
        {quote.files.map((f) => (
          <div key={f.file} className="liveSource">
            <strong>{f.name}</strong>
            <p>
              Use pages {ranges(f.pages)} · {f.reuse} already readable
            </p>
            {f.vision && (
              <>
                <p>Transcribe pages {ranges(f.vision.pageNumbers ?? [])}</p>
                <small>
                  OpenRouter · {f.vision.model} · routing ceiling {usd(f.vision.ceilingUsd)}
                </small>
              </>
            )}
          </div>
        ))}
      </div>
      <div className="prepPanel">
        <div className="mapLine">
          Vision · {vision.reduce((n, v) => n + v.pages, 0)} pages<strong>{usd(price)}</strong>
        </div>
        <div className="mapLine">
          Skill analysis · ~{quote.planned} request{quote.planned === 1 ? '' : 's'} ({quote.calls}{' '}
          max)
          <strong>
            {quote.analysisUsd === null ? 'Price unavailable' : usd(quote.analysisUsd)}
          </strong>
        </div>
        <div className="mapLine">
          <strong>Estimated total</strong>
          <strong>
            {quote.analysisUsd === null
              ? price
                ? `${usd(price)} + analysis`
                : 'Price unavailable'
              : usd(price + quote.analysisUsd)}
          </strong>
        </div>
      </div>
      <small>
        {quote.route} ·{' '}
        {seconds ? `~${Math.ceil(seconds / 60)} min for vision, then analysis. ` : ''}Analysis time
        varies. Estimated costs include output reserve, not a price cap. Sent requests may be billed
        even if stopped.
      </small>
    </>
  )
}

type Row = Skill & { key: string; keep: boolean; section: string }
function Review({
  view,
  proposal,
  open,
  accept,
  dismiss,
}: {
  view: CourseView
  proposal: Analysis
  open: Props['open']
  accept: (sections: { id: string; skills: Skill[] }[]) => void
  dismiss: () => void
}) {
  const batch = proposal.batch!
  const [rows, set] = useState<Row[]>(() =>
    batch.flatMap((a) =>
      a.skills.map((s) => ({ ...s, section: a.section!, key: s.id, keep: true })),
    ),
  )
  const [confirm, ask] = useState(false)
  const kept = rows.filter((r) => r.keep)
  const titleSet = new Set(view.skills.map((s) => s.title.trim()))
  const conflicts = new Set<string>()
  for (const r of kept)
    if (!r.link) {
      if (titleSet.has(r.title.trim())) conflicts.add(r.key)
      titleSet.add(r.title.trim())
    }
  function edit(key: string, fields: Partial<Row>) {
    set(rows.map((r) => (r.key === key ? { ...r, ...fields } : r)))
  }
  return (
    <>
      <h2>Review suggested skills</h2>
      <p>
        Open a skill to check its source or edit it. New skills start untested. Save before leaving
        to keep edits.
      </p>
      {proposal.gaps.map((g) => (
        <p key={g}>{g}</p>
      ))}
      {batch.map((a) => {
        const t = view.topics.find((t) => t.id === a.section)!,
          group = rows.filter((r) => r.section === t.id)
        return (
          <div className="prepPanel" key={t.id}>
            <div className="mapLine">
              <strong>
                <Prose text={t.title} />
              </strong>
              <small>{group.filter((r) => r.keep).length} selected</small>
            </div>
            {a.gaps.map((g, i) => (
              <p key={i}>{g}</p>
            ))}
            {!group.length && <p>No new skills found. You can add one below.</p>}
            {group.map((r) => (
              <div className="prepSkill" key={r.key}>
                <input
                  type="checkbox"
                  aria-label={`Keep ${r.title}`}
                  checked={r.keep}
                  onChange={(e) => edit(r.key, { keep: e.target.checked })}
                />
                <details>
                  <summary>
                    <Prose text={r.title || 'Name this skill'} /> {r.link && ' · Link existing'}
                    {conflicts.has(r.key) && ' · Rename duplicate'}
                  </summary>
                  {r.page && t.source && (
                    <button onClick={() => open(t.source!.file, r.page!)}>
                      View source · p. {r.page}
                    </button>
                  )}
                  <small>
                    {r.kind.replace('_', ' ')}
                    {r.prerequisite &&
                      ` · Requires ${view.skills.find((s) => s.id === r.prerequisite)?.title}`}
                  </small>
                  {r.link ? (
                    <p>{view.skills.find((s) => s.id === r.link)?.countsWhen}</p>
                  ) : (
                    <>
                      <label>
                        Skill
                        <input
                          maxLength={200}
                          value={r.title}
                          onChange={(e) => edit(r.key, { title: e.target.value })}
                        />
                      </label>
                      {r.id && (
                        <label>
                          Task
                          <input
                            maxLength={200}
                            value={r.action ?? ''}
                            onChange={(e) => edit(r.key, { action: e.target.value })}
                          />
                        </label>
                      )}
                      <label>
                        What counts
                        <textarea
                          maxLength={200}
                          value={r.countsWhen ?? ''}
                          onChange={(e) => edit(r.key, { countsWhen: e.target.value })}
                        />
                      </label>
                      <label>
                        Difficulty
                        <select
                          value={r.level}
                          onChange={(e) => edit(r.key, { level: e.target.value })}
                        >
                          <option value="foundational">Foundational</option>
                          <option value="standard">Standard</option>
                          <option value="exam">Exam</option>
                        </select>
                      </label>
                      {group.some((x) => x !== r && !x.link) && (
                        <label>
                          Merge into
                          <select
                            value=""
                            onChange={(e) => {
                              const other = group.find((x) => x.key === e.target.value)
                              if (!other) return
                              const title = `${other.title} / ${r.title}`,
                                criteria = `${other.countsWhen ?? ''} ${r.countsWhen ?? ''}`.trim(),
                                action = `${other.action ?? other.title} / ${r.action ?? r.title}`
                              set(
                                rows.map((x) =>
                                  x === r
                                    ? { ...r, keep: false }
                                    : x === other
                                      ? {
                                          ...other,
                                          title,
                                          action,
                                          countsWhen: criteria || undefined,
                                          keep: true,
                                        }
                                      : x,
                                ),
                              )
                            }}
                          >
                            <option value="">Choose another suggestion</option>
                            {group
                              .filter((x) => x !== r && !x.link)
                              .map((x) => (
                                <option key={x.key} value={x.key}>
                                  {x.title}
                                </option>
                              ))}
                          </select>
                        </label>
                      )}
                    </>
                  )}
                </details>
              </div>
            ))}
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const form = e.currentTarget,
                  title = String(new FormData(form).get('skill')).trim()
                if (title) {
                  set([
                    ...rows,
                    {
                      title,
                      section: t.id,
                      key: crypto.randomUUID(),
                      kind: 'problem_family',
                      level: 'standard',
                      keep: true,
                    },
                  ])
                  form.reset()
                }
              }}
            >
              <input
                name="skill"
                maxLength={200}
                required
                aria-label={`Missing skill for ${t.title}`}
                placeholder="Add a missing skill…"
              />
              <button>Add</button>
            </form>
          </div>
        )
      })}
      {conflicts.size > 0 && <p role="alert">Rename or uncheck duplicate skill titles.</p>}
      {kept.some((s) =>
        [s.title, s.action, s.countsWhen].some(
          (v) => v !== undefined && (!v.trim() || v.length > 200),
        ),
      ) && <p role="alert">Keep each title, task and criterion between 1 and 200 characters.</p>}
      <footer>
        {confirm ? (
          <>
            <button onClick={() => ask(false)}>Keep review</button>
            <button onClick={dismiss}>Discard suggestions</button>
          </>
        ) : (
          <>
            <button onClick={() => ask(true)}>Discard</button>
            <button
              className="primary"
              disabled={
                !!conflicts.size ||
                kept.some((s) =>
                  [s.title, s.action, s.countsWhen].some(
                    (v) => v !== undefined && (!v.trim() || v.length > 200),
                  ),
                )
              }
              onClick={() =>
                accept(
                  batch.map((a) => ({
                    id: a.section!,
                    skills: kept.filter((r) => r.section === a.section),
                  })),
                )
              }
            >
              {kept.length
                ? `Accept ${kept.length} skill${kept.length === 1 ? '' : 's'}`
                : 'Save scan without skills'}
            </button>
          </>
        )}
      </footer>
    </>
  )
}

export function CourseMap({ path, view, go, choice, study, open, block, refresh }: Props) {
  const [query, search] = useState(''),
    [expanded, expand] = useState<Record<string, boolean>>({}),
    [current, select] = useState('')
  const [scopeReview, showScope] = useState(false)
  const [dismissedFailure, dismissFailure] = useState<string | null>(null)
  const [selection, pick] = useState<string[] | null>(null),
    [quote, price] = useState<PreparationQuote>(),
    [small, minimize] = useState(false)
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [notice, tell] = useState('')
  const [evidence, record] = useState(new Map<string, TargetReadiness>())
  const [streamed, stream] = useState<CourseView['job']>()
  const jobKey = view.job?.key,
    liveJob = view.job?.key === streamed?.key ? streamed : view.job
  const top = useRef<HTMLDivElement>(null)
  const { proposal } = view
  const job = liveJob,
    prep = job?.progress.preparation
  const busyJob = !!(job || proposal)
  const failed =
    !job && view.warnings.find((x) => x.startsWith('Analysis failed.') && x !== dismissedFailure)
  const showing = !!(selection || (!small && (prep || proposal?.batch || (failed && !selection))))
  useEffect(() => {
    if (showing) top.current?.scrollIntoView({ block: 'start' })
  }, [showing, quote, proposal?.key, error])
  useEffect(() => {
    if (!jobKey) return
    stream(undefined)
    const controller = new AbortController()
    void (async () => {
      try {
        const response = await fetch(
          `/api/${path}/prepare/progress?key=${encodeURIComponent(jobKey)}`,
          { headers: { 'x-manta': '1' }, signal: controller.signal },
        )
        if (!response.ok || !response.body) throw Error('No progress stream')
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ''
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += value
          let end
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const raw = buffer.slice(0, end)
            buffer = buffer.slice(end + 2)
            if (!raw.startsWith('data: ')) continue
            const next = JSON.parse(raw.slice(6))
            if (next.preparation) {
              const p = next.progress ?? next
              stream({ key: jobKey, progress: p })
              const activity = p.preparation?.activity?.state
              if (activity === 'completed' || activity === 'failed') {
                void refresh()
                controller.abort()
                return
              }
            } else {
              void refresh()
              if (
                ['ready', 'failed', 'interrupted', 'accepted', 'dismissed'].includes(next.state)
              ) {
                controller.abort()
                break
              }
            }
          }
        }
        if (!controller.signal.aborted) void refresh()
      } catch (error) {
        if (!controller.signal.aborted) {
          stream(undefined)
          await refresh()
        }
      }
    })()
    return () => controller.abort()
  }, [jobKey, path, view.revision])
  useEffect(() => {
    let live = true
    if (!view.running)
      void api(path.replace(/curriculum$/, 'readiness'))
        .then((data: CourseReadiness) => {
          if (live)
            record(
              new Map(
                data.sections.flatMap((s) =>
                  s.subsections.flatMap((x) => x.targets.map((t) => [t.id, t] as const)),
                ),
              ),
            )
        })
        .catch(() => {
          if (live) record(new Map())
        })
    return () => {
      live = false
    }
  }, [path, view.revision, view.running])
  async function run(action: () => Promise<void>) {
    wait(true)
    fail('')
    tell('')
    try {
      await action()
    } catch (e) {
      fail(
        (e as { body?: { message?: string } }).body?.message ??
          'Could not confirm the request. Refresh before trying again.',
      )
    } finally {
      wait(false)
    }
  }
  const tree = buildCurriculumTree(view.topics, 'All', '')
  const groups = tree.branches.map(({ root, children }) => ({
    root,
    items: children.length ? children : [root],
  }))
  const problems = groups.filter(
    (g) =>
      g.root.effective === 'uncertain' ||
      g.items.some(
        (t) =>
          t.effective === 'uncertain' ||
          (g.root.effective !== 'included' && t.effective === 'included'),
      ),
  )
  const included = groups
    .filter((g) => g.root.effective === 'included')
    .map((g) => ({ ...g, items: g.items.filter((t) => t.effective === 'included') }))
    .filter((g) => g.items.length)
  const all = included.flatMap((g) => g.items)
  const eligible = (t: Topic) => !!t.source && !t.stale && t.detail !== 'mapped'
  function sourceState(t: Topic) {
    if (t.stale) return 'Source changed'
    if (!t.source) return 'Link pages first'
    if (t.detail === 'mapped') return 'Already mapped'
    const { file, from, to, stamp } = t.source
    const missing = view.files
      .find((f) => f.id === file)
      ?.visionPending?.filter(
        (n) =>
          n >= from &&
          n <= to &&
          !t.covered?.some((r) => r.file === file && r.stamp === stamp && n >= r.from && n <= r.to),
      ).length
    return `pp. ${from}–${to} · ${missing ? `Vision: ${missing} ${missing === 1 ? 'page' : 'pages'}` : 'Ready'}`
  }
  const ids = all.filter(eligible).map((t) => t.id)
  const skills = (t: Topic) => view.skills.filter((s) => s.active && t.targets.includes(s.id))
  const rec = view.recommendations.find((r) => all.some((t) => t.id === r.id && !t.stale))
  const next = all.find((t) => t.id === rec?.id) ?? all.find((t) => !t.stale)
  const q = query.trim().toLowerCase()
  const matches = (t: Topic) =>
    [t.title, ...skills(t).map((s) => s.title)].some((v) => v.toLowerCase().includes(q))
  function choose(list: string[] | null) {
    pick(list)
    price(undefined)
    fail('')
    tell('')
    minimize(false)
  }
  function send(action: string, payload: object) {
    return api(`${path}/prepare/${action}`, payload)
  }
  function dismiss(key: string) {
    void run(async () => {
      await api(`${path}/dismiss`, { key })
      await refresh()
      choose(null)
    })
  }
  function section(t: Topic) {
    const list = skills(t),
      due = list.filter((s) => evidence.get(s.id)?.schedule.due).length
    return (
      <div key={t.id} className={current === t.id ? 'mapSelected' : ''}>
        <button
          className="mapSection"
          aria-expanded={current === t.id}
          onClick={() => select(current === t.id ? '' : t.id)}
        >
          <Prose text={t.title} />
          <small>
            {due
              ? `${due} due`
              : list.length
                ? `${list.length} skill${list.length === 1 ? '' : 's'}`
                : t.stale
                  ? 'Source changed'
                  : ''}
          </small>
          <ChevronRight size={15} />
        </button>
        {current === t.id && (
          <div className="mapDetail">
            {t.source && view.files.some((f) => f.id === t.source!.file) && (
              <button onClick={() => open(t.source!.file, t.source!.from)}>
                Open source · pp. {t.source.from}–{t.source.to}
              </button>
            )}
            {list.map((s) => {
              const ev = evidence.get(s.id)
              return (
                <details key={s.id}>
                  <summary>
                    <Prose text={s.title} />{' '}
                    <small>{ev?.schedule.due ? 'Review due' : (ev?.readinessLabel ?? '')}</small>
                  </summary>
                  <Prose text={s.countsWhen} />
                  <small>
                    {s.level}
                    {ev?.schedule.dueKey && ` · Review ${ev.schedule.dueKey}`}
                  </small>
                  {ev?.attempts.map((a) => (
                    <button key={a.observationId} onClick={() => block?.(a.blockId)}>
                      {a.date} · {a.outcome}
                    </button>
                  ))}
                  <button onClick={() => study(t, s)}>Practice skill</button>
                </details>
              )
            })}
            <div className="mapLine">
              <button className="primary" onClick={() => study(t)}>
                Study section
              </button>
              {!busyJob && eligible(t) && (
                <button onClick={() => choose([t.id])}>
                  {t.detail === 'partial' ? 'Continue mapping' : 'Identify skills'}
                </button>
              )}
              {(!t.source || t.stale) && (
                <button onClick={() => go('Curriculum')}>
                  {t.stale ? 'Review changed source' : 'Link pages or add skills'}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    )
  }
  return (
    <div ref={top} className="mapDemo liveMap">
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!busyJob &&
        !showing &&
        view.warnings
          .filter(
            (w) => !w.includes('No new readable sources') && !w.startsWith('Analysis failed.'),
          )
          .map((w) => (
            <p key={w} role="status" className="mapWarning">
              {w}
            </p>
          ))}
      <fieldset disabled={busy}>
        {scopeReview && !busyJob ? (
          <div className="prep">
            <div className="mapLine">
              <h2>Review scope</h2>
              <button onClick={() => showScope(false)}>Back to sections</button>
            </div>
            <p>
              These headings and sections disagree or need confirmation. Include keeps individual
              section choices. Exclude removes the listed sections from planning, keeping their
              skills and history.
            </p>
            {problems.map(({ root, items }) => {
              const targets = [root, ...items.filter((t) => t.id !== root.id)]
              function resolve(include: boolean) {
                void run(async () => {
                  const changes = targets
                    .filter((t) => (include ? t === root || t.scope === 'uncertain' : true))
                    .map((t) => ({
                      op: 'edit',
                      id: t.id,
                      scope: include ? 'included' : 'excluded',
                    }))
                  await api(path, { key: crypto.randomUUID(), revision: view.revision, changes })
                  await refresh()
                  if (problems.length === 1) showScope(false)
                })
              }
              return (
                <div className="prepPanel" key={root.id}>
                  <div className="mapLine">
                    <strong>
                      <Prose text={root.title} />
                    </strong>
                    <small>{root.scope}</small>
                  </div>
                  {targets.slice(1).map((t) => (
                    <div key={t.id} className="mapLine">
                      <Prose text={t.title} />
                      <small>{t.scope}</small>
                    </div>
                  ))}
                  <div className="mapLine">
                    <button onClick={() => resolve(false)}>Exclude all listed</button>
                    <button className="primary" onClick={() => resolve(true)}>
                      Include
                      {targets.some((t) => t !== root && t.scope === 'uncertain')
                        ? ' uncertain sections'
                        : ''}
                    </button>
                  </div>
                </div>
              )
            })}
            <button onClick={() => go('Curriculum')}>Edit individual sections →</button>
          </div>
        ) : showing ? (
          <div className="prep">
            {failed && !job ? (
              <>
                <div className="mapLine">
                  <h2>Preparation stopped</h2>
                  <button
                    onClick={() => {
                      dismissFailure(failed)
                      minimize(true)
                      choose(null)
                    }}
                  >
                    Dismiss
                  </button>
                </div>
                <p role="alert">{failed.replace(/^Analysis failed\. /, '')}</p>
                <p>No automatic retry was made because the failed request may have been billed.</p>
                <p>
                  Completed pages are kept. You’ll review a fresh estimate before anything is sent
                  again.
                </p>
                <div className="mapLine">
                  <button onClick={() => go('Curriculum')}>Edit scope or page ranges</button>
                  <button className="primary" onClick={() => choose([])}>
                    Choose sections to retry
                  </button>
                </div>
                <button
                  onClick={() => {
                    dismissFailure(failed)
                    minimize(true)
                    choose(null)
                  }}
                >
                  ← Choose another section
                </button>
              </>
            ) : prep && job ? (
              <>
                <div className="mapLine">
                  <h2>{prep.paused ? 'Paused' : 'Preparing skills'}</h2>
                  <button onClick={() => minimize(true)}>Continue studying →</button>
                </div>
                <div className="prepState">
                  {(prep.activity.state === 'waiting' ||
                    prep.activity.state === 'validating' ||
                    prep.activity.stream) &&
                    !prep.paused && <span className="activitySpinner" aria-hidden="true" />}
                  <div>
                    <strong>{prep.paused ? 'Paused between steps' : prep.activity.label}</strong>
                    {prep.activity.stream ? (
                      <p>
                        The model has started responding. The current page group will open for
                        review once its full response is validated.
                      </p>
                    ) : (
                      prep.activity.request && !prep.paused && <p>{prep.activity.request}</p>
                    )}
                    {prep.activity.state === 'waiting' && prep.activity.startedAt && (
                      <small>
                        Manta is working on this step. Longer sections can take a few minutes; keep
                        this open or continue studying.
                      </small>
                    )}
                    {prep.activity.section && (
                      <small>
                        We’ll show all {prep.sections.length} selected sections below, including
                        those waiting their turn.
                      </small>
                    )}
                  </div>
                </div>
                {prep.trace && prep.trace.length > 0 && <PreparationTrace steps={prep.trace} />}
                <div
                  className="prepBar"
                  role="progressbar"
                  aria-label="Preparation progress"
                  aria-valuemin={0}
                  aria-valuemax={prep.steps}
                  aria-valuenow={prep.done}
                >
                  <span
                    style={{
                      width: `${Math.max(prep.done ? 8 : 0, Math.min(100, (prep.done / Math.max(1, prep.steps)) * 100))}%`,
                    }}
                  />
                  {(prep.activity.state === 'waiting' || prep.activity.state === 'validating') &&
                    !prep.paused && <i />}
                </div>
                <div className="prepCounts">
                  <span>
                    Pages transcribed: {prep.visionDone}/{prep.vision}
                  </span>
                  <span>
                    Sections analyzed: {prep.sectionsAnalyzed ?? 0}/{prep.sections.length}
                  </span>
                  <span>Requests started: {job.progress.dispatches}</span>
                </div>
                <div className="prepSectionList" aria-label="Selected sections">
                  {prep.sections.map((id) => {
                    const done = prep.sectionsDone.find((x) => x.id === id),
                      isCurrent = prep.activity?.section === id
                    const title = view.topics.find((t) => t.id === id)?.title
                    return (
                      <div key={id} className="prepSectionRow">
                        <span aria-hidden="true">
                          {done?.outcome === 'complete'
                            ? '✓'
                            : done?.outcome === 'failed'
                              ? '!'
                              : isCurrent && !prep.paused
                                ? '◌'
                                : '○'}
                        </span>
                        <Prose text={title ?? 'Section'} />
                        <small>
                          {done?.outcome === 'complete'
                            ? 'Ready for review'
                            : done?.outcome === 'partial'
                              ? 'Partly reviewed'
                              : done?.outcome === 'failed'
                                ? 'Failed'
                                : prep.paused && isCurrent
                                  ? 'Pausing after this request'
                                  : isCurrent
                                    ? 'In progress'
                                    : 'Waiting its turn'}
                        </small>
                      </div>
                    )
                  })}
                </div>
                <small>
                  Progress advances when a page or section finishes, not continuously during a
                  request. {job.progress.route}
                </small>
                <p>
                  Pause takes effect between requests. Cancel keeps transcribed pages but discards
                  pending suggestions. Sent requests may still be billed.
                </p>
                <div className="mapLine">
                  <button onClick={() => dismiss(job.key)}>Cancel preparation</button>
                  <button
                    className="primary"
                    onClick={() =>
                      void run(async () => {
                        await send('pause', { key: job.key, paused: !prep.paused })
                        await refresh()
                      })
                    }
                  >
                    {prep.paused ? 'Resume' : 'Pause'}
                  </button>
                </div>
              </>
            ) : proposal?.batch ? (
              <Review
                key={proposal.key}
                view={view}
                proposal={proposal}
                open={open}
                dismiss={() => dismiss(proposal.key)}
                accept={(sections) =>
                  void run(async () => {
                    await send('accept', { key: proposal.key, sections })
                    await refresh()
                    choose(null)
                    search('')
                    const id = sections.find((g) => g.skills.length)?.id
                    select(id ?? '')
                    expand(
                      Object.fromEntries(
                        included.map((g) => [g.root.id, g.items.some((t) => t.id === id)]),
                      ),
                    )
                    tell('Saved to your map. New skills start untested.')
                  })
                }
              />
            ) : quote ? (
              <>
                <h2>
                  Prepare {selection?.length} section{selection?.length === 1 ? '' : 's'}
                </h2>
                {selection?.map((id) => (
                  <Prose key={id} text={view.topics.find((t) => t.id === id)!.title} />
                ))}
                {estimateDetails(quote)}
                <footer>
                  <button onClick={() => choose(selection)}>← Edit selection</button>
                  <button
                    className="primary"
                    onClick={() =>
                      void run(async () => {
                        await send('start', { key: quote.key })
                        dismissFailure(null)
                        choose(null)
                        await refresh()
                      })
                    }
                  >
                    Approve &amp; start
                  </button>
                </footer>
              </>
            ) : (
              selection && (
                <>
                  <div className="mapLine">
                    <h2>Prepare skills</h2>
                    <button onClick={() => choose(null)}>Cancel</button>
                  </div>
                  <p>
                    Choose sections. Manta reuses readable pages and quotes missing PDF or image
                    pages before mapping.
                  </p>
                  <label>
                    <Toggle
                      label="All included sections"
                      ids={ids}
                      selected={selection}
                      pick={pick}
                    />
                    All included sections
                  </label>
                  {included.map(({ root, items }) => (
                    <div className="prepPanel" key={root.id}>
                      {root !== items[0] && (
                        <label>
                          <Toggle
                            label={root.title}
                            ids={items.filter(eligible).map((s) => s.id)}
                            selected={selection}
                            pick={pick}
                          />
                          <strong>
                            <Prose text={root.title} />
                          </strong>
                        </label>
                      )}
                      {items.map((t) => (
                        <label className="prepItem" key={t.id}>
                          <Toggle
                            label={t.title}
                            ids={eligible(t) ? [t.id] : []}
                            selected={selection}
                            pick={pick}
                          />
                          <Prose text={t.title} />
                          <small>{sourceState(t)}</small>
                        </label>
                      ))}
                    </div>
                  ))}
                  <footer>
                    <span>{selection.length} selected</span>
                    <button
                      className="primary"
                      disabled={!selection.length}
                      onClick={() =>
                        void run(async () =>
                          price(
                            await send('estimate', {
                              ...choice,
                              revision: view.revision,
                              sections: selection,
                            }),
                          ),
                        )
                      }
                    >
                      {busy ? 'Checking…' : 'Review estimate'}
                    </button>
                  </footer>
                </>
              )
            )}
          </div>
        ) : (
          <>
            {busyJob &&
              (prep || proposal?.batch ? (
                <button className="prepLaunch" onClick={() => minimize(false)}>
                  {prep
                    ? `${prep.paused ? 'Paused' : 'Preparing skills'} · ${prep.done}/${prep.steps}`
                    : 'Review suggested skills'}{' '}
                  →
                </button>
              ) : (
                <button onClick={() => go('Curriculum')}>
                  {job ? 'View analysis' : 'Review course proposal'} →
                </button>
              ))}
            {!q && next && (
              <section className="mapHero">
                <div>
                  <small>{rec?.card ? 'Continue' : 'Next section'}</small>
                  <h2>
                    <Prose text={next.title} />
                  </h2>
                  {rec && <p>{rec.why}</p>}
                </div>
                <button className="primary" onClick={() => study(next)}>
                  {rec?.card ? 'Resume' : 'Study'} <ArrowRight size={16} />
                </button>
              </section>
            )}
            {!view.topics.length ? (
              <div className="mapFocus">
                <h2>Build your course map</h2>
                <button
                  className="primary"
                  onClick={() => go(view.files.length ? 'Curriculum' : 'Materials')}
                >
                  {view.files.length ? 'Build from materials' : 'Add materials'}
                </button>
              </div>
            ) : (
              <>
                <div className="mapLine mapTools">
                  <label>
                    <Search size={16} />
                    <input
                      type="search"
                      aria-label="Find a section"
                      placeholder="Find a section or skill"
                      value={query}
                      onChange={(e) => search(e.target.value)}
                    />
                  </label>
                  {!busyJob && !!ids.length && (
                    <button className="prepLaunch" onClick={() => choose([])}>
                      Prepare skills
                    </button>
                  )}
                  {!busyJob && !!problems.length && (
                    <button onClick={() => showScope(true)}>
                      Review scope · {problems.length}
                    </button>
                  )}
                </div>
                {!all.length && <p>No sections in scope. Include sections in Edit course.</p>}
                {!!q && !included.some((g) => matches(g.root) || g.items.some(matches)) && (
                  <p>No matching sections.</p>
                )}
                {included.map(({ root, items }, i) => {
                  const filtered = items.filter((t) => matches(root) || matches(t))
                  if (!filtered.length) return null
                  const isOpen = q
                    ? true
                    : (expanded[root.id] ?? (i === 0 || items.includes(next!)))
                  return (
                    <section className="mapChapter" key={root.id}>
                      {root === items[0] ? (
                        section(root)
                      ) : (
                        <>
                          <button
                            className="mapHead"
                            aria-expanded={isOpen}
                            onClick={() => {
                              expand({ ...expanded, [root.id]: !isOpen })
                              search('')
                            }}
                          >
                            <ChevronRight size={16} />
                            <Prose text={root.title} />
                            <small>{items.length} sections</small>
                          </button>
                          {isOpen && (
                            <div className="mapChildren">
                              {filtered.map(section)}
                              {!busyJob && filtered.filter(eligible).length > 1 && (
                                <button
                                  onClick={() => choose(filtered.filter(eligible).map((t) => t.id))}
                                >
                                  Prepare {filtered.filter(eligible).length} sections together →
                                </button>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </section>
                  )
                })}
              </>
            )}
          </>
        )}
      </fieldset>
    </div>
  )
}
