import { useEffect, useState } from 'react'
import { Prose } from './Prose.tsx'

export type Suggestion = {
  key: string
  section: string
  title: string
  level: string
  criteria: string
  source: string
  keep: boolean
}
type Chapter = { n: number; name: string; sections: { id: string; title: string }[] }
const money = (n: number) => `$${n.toFixed(2)}`
const ranges: Record<string, [number, number]> = {
  '1A': [1, 12],
  '1B': [13, 24],
  '1C': [25, 37],
  '2A': [38, 50],
  '2B': [51, 59],
  '2C': [60, 68],
}
const extra: Record<string, string[]> = {
  '1A': ['Compute a linear combination', 'Find the additive inverse of a vector'],
  '1B': ['Identify the zero vector', 'Disprove a proposed vector space axiom'],
  '1C': [
    'State the subspace criterion',
    'Prove that an intersection is a subspace',
    'Construct a union that is not a subspace',
    'Determine whether a sum is direct',
  ],
  '2A': ['Remove redundant vectors from a spanning list'],
  '2B': ['Prove a list is a basis'],
  '2C': ['Compute the dimension of a sum'],
}
export function Toggle({
  ids,
  selected,
  pick,
  label,
}: {
  ids: string[]
  selected: string[]
  pick: (v: string[]) => void
  label: string
}) {
  const count = ids.filter((id) => selected.includes(id)).length
  return (
    <input
      type="checkbox"
      aria-label={label}
      disabled={!ids.length}
      checked={!!ids.length && count === ids.length}
      ref={(el) => {
        if (el) el.indeterminate = count > 0 && count < ids.length
      }}
      onChange={(e) =>
        pick(
          e.target.checked
            ? [...new Set([...selected, ...ids])]
            : selected.filter((id) => !ids.includes(id)),
        )
      }
    />
  )
}
export function Preparation({
  initial,
  chapters,
  existing,
  examples,
  hidden,
  minimize,
  finish,
}: {
  initial: string[]
  chapters: Chapter[]
  existing: Suggestion[]
  examples: Record<string, string[]>
  hidden: boolean
  minimize: (v: boolean) => void
  finish: (v: Suggestion[]) => void
}) {
  const [selected, pick] = useState(initial),
    [phase, go] = useState<'choose' | 'estimate' | 'running' | 'paused' | 'review'>('choose')
  const [tick, advance] = useState(0),
    [rows, setRows] = useState<Suggestion[]>([])
  const [fail, simulate] = useState(false),
    [gap, setGap] = useState(false)
  const sections = chapters.flatMap((c) =>
    c.sections.map((s, i) => {
      const start = 69 + (c.n - 3) * 42 + i * 7
      const [a, b] = ranges[s.id] ?? [start, start + 6]
      return {
        ...s,
        chapter: c.n,
        pages: b - a + 1,
        range: `pp. ${a}–${b}`,
        ready: a <= 24 || s.id === '2B',
        mapped: existing.some((x) => x.section === s.id),
      }
    }),
  )
  const available = sections.filter((s) => !s.mapped),
    chosen = available.filter((s) => selected.includes(s.id))
  const vision = chosen.filter((s) => !s.ready).reduce((n, s) => n + s.pages, 0),
    reuse = chosen.reduce((n, s) => n + s.pages, 0) - vision
  const cost = Math.ceil(vision * 0.3) / 100,
    analysis = chosen.length * 0.04
  const steps = chosen.flatMap((s) => [
    ...(!s.ready ? [{ id: s.id, label: 'Transcribing math' }] : []),
    { id: s.id, label: 'Identifying skills' },
  ])
  const total = steps.length * 4,
    current = steps[Math.floor(tick / 4)]
  useEffect(() => {
    if (!hidden) document.querySelector('.mapDemo')?.scrollTo(0, 0)
  }, [phase, hidden])
  useEffect(() => {
    if (phase !== 'running') return
    if (tick >= total) {
      go('review')
      return
    }
    const timer = setTimeout(
      () => {
        if (fail && current.label === 'Transcribing math' && tick % 4 === 3) {
          simulate(false)
          setGap(true)
          go('paused')
          return
        }
        advance(tick + 1)
      },
      Math.max(80, Math.min(500, 14000 / total)),
    )
    return () => clearTimeout(timer)
  }, [phase, tick, total, fail, current?.label])
  function make(s: (typeof sections)[number], title: string, i: number): Suggestion {
    return {
      section: s.id,
      key: crypto.randomUUID(),
      title,
      keep: true,
      level: i >= 2 ? 'Challenge' : 'Standard',
      source: `${s.id} · ${s.range} · ${i === 0 ? 'Worked examples' : 'Exercises'}`,
      criteria:
        i === 0 && examples[s.id]
          ? `Solve independently: ${examples[s.id][1]}`
          : `On a fresh example, ${title.toLowerCase()} and justify each step without hints.`,
    }
  }
  function run() {
    setRows(
      chosen.flatMap((s) =>
        [examples[s.id]?.[0] ?? `Apply a result from ${s.title}`, ...(extra[s.id] ?? [])].map(
          (title, i) => make(s, title, i),
        ),
      ),
    )
    go('running')
  }
  function edit(key: string, patch: Partial<Suggestion>) {
    setRows((old) => old.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  }
  const kept = rows.filter((r) => r.keep)
  const percent = Math.floor((100 * tick) / (total || 1))
  if (hidden)
    return (
      <button className="prepLaunch" onClick={() => minimize(false)}>
        {phase === 'review'
          ? 'Review suggested skills'
          : `${phase === 'paused' ? 'Paused' : 'Preparing skills'} · ${percent}%`}{' '}
        →
      </button>
    )
  const running = phase === 'running' || phase === 'paused'
  return (
    <section className="prep">
      <div className="mapLine">
        <small>
          {phase === 'choose'
            ? '1 · Select'
            : phase === 'estimate'
              ? '2 · Estimate'
              : running
                ? '3 · Prepare'
                : '4 · Review'}
        </small>
        {running || phase === 'review' ? (
          <button onClick={() => minimize(true)}>Continue studying →</button>
        ) : (
          <button onClick={() => finish([])}>Cancel</button>
        )}
      </div>
      {phase === 'choose' ? (
        <>
          <h2>Prepare skills</h2>
          <p>
            Choose what you’re studying. Manta reads missing pages first and reuses existing math.
          </p>
          <label>
            <Toggle
              ids={available.map((s) => s.id)}
              selected={selected}
              pick={pick}
              label="All included sections"
            />
            All included sections
          </label>
          {chapters.map((c) => {
            const list = sections.filter((s) => s.chapter === c.n)
            return (
              <div className="prepPanel" key={c.n}>
                <label>
                  <Toggle
                    ids={list.filter((s) => !s.mapped).map((s) => s.id)}
                    selected={selected}
                    pick={pick}
                    label={c.name}
                  />
                  <strong>
                    {c.n} · {c.name}
                  </strong>
                </label>
                {list.map((s) => (
                  <label key={s.id} className="prepItem">
                    <Toggle
                      ids={s.mapped ? [] : [s.id]}
                      selected={selected}
                      pick={pick}
                      label={s.id}
                    />
                    <span>
                      {s.id} <Prose text={s.title} />
                    </span>
                    <small>
                      {s.mapped
                        ? 'Already mapped'
                        : s.ready
                          ? '✓ LaTeX ready'
                          : `Vision · ${s.pages} pages`}
                    </small>
                  </label>
                ))}
              </div>
            )
          })}
          {!available.length && <p>No more included sections to prepare.</p>}
          <footer>
            <span>{chosen.length} selected</span>
            <button className="primary" disabled={!chosen.length} onClick={() => go('estimate')}>
              Continue →
            </button>
          </footer>
        </>
      ) : phase === 'estimate' ? (
        <>
          <h2>
            Prepare {chosen.length} {chosen.length === 1 ? 'section' : 'sections'}
          </h2>
          <p>Example estimate · One approval covers both steps.</p>
          <div className="prepPanel">
            {chosen.map((s) => (
              <div className="mapLine" key={s.id}>
                <span>
                  {s.id} <Prose text={s.title} />
                </span>
                <small>
                  {s.range} · {s.ready ? 'Reuse LaTeX' : 'Vision first'}
                </small>
              </div>
            ))}
          </div>
          <div className="prepPanel">
            <div className="mapLine">
              Reuse {reuse} transcribed pages<strong>Free</strong>
            </div>
            <div className="mapLine">
              Vision · {vision} pages<strong>{money(cost)}</strong>
            </div>
            <div className="mapLine">
              Identify skills<strong>{money(analysis)}</strong>
            </div>
            <div className="mapLine">
              <strong>
                Estimated total · ~{Math.ceil((vision * 8 + chosen.length * 24) / 60)} min
              </strong>
              <strong>{money(cost + analysis)}</strong>
            </div>
          </div>
          {vision > 0 && (
            <details>
              <summary>Preview options</summary>
              <label>
                <input
                  type="checkbox"
                  checked={fail}
                  onChange={(e) => simulate(e.target.checked)}
                />
                Simulate a failed transcription
              </label>
            </details>
          )}
          <footer>
            <button onClick={() => go('choose')}>← Edit selection</button>
            <button className="primary" onClick={run}>
              Simulate preparation
            </button>
          </footer>
        </>
      ) : running ? (
        <>
          <h2>
            {gap
              ? 'Transcription interrupted'
              : phase === 'paused'
                ? 'Preparation stopped'
                : 'Preparing skills'}{' '}
            · {percent}%
          </h2>
          <progress aria-label="Preparation" max={total} value={tick} />
          <p>
            {gap
              ? `Couldn’t read ${current?.id}. Retry to continue before mapping it.`
              : 'Completed steps stay here while you study in this tab.'}
          </p>
          <div className="prepPanel">
            {chosen.map((s) => (
              <div className="mapLine" key={s.id}>
                <span>
                  {s.id} <Prose text={s.title} />
                </span>
                <small>
                  {steps.findIndex((x) => x.id === s.id && x.label === 'Identifying skills') <
                  Math.floor(tick / 4)
                    ? `✓ ${rows.filter((r) => r.section === s.id).length} skills`
                    : s.id === current?.id
                      ? gap
                        ? 'Failed'
                        : current.label
                      : 'Waiting'}
                </small>
              </div>
            ))}
          </div>
          {phase === 'running' ? (
            <button onClick={() => go('paused')}>Stop</button>
          ) : (
            <button
              className="primary"
              onClick={() => {
                setGap(false)
                go('running')
              }}
            >
              {gap ? 'Retry failed step' : 'Resume'}
            </button>
          )}
        </>
      ) : (
        <>
          <h2>Review suggested skills</h2>
          <p>
            Open a skill to inspect or edit it. Uncheck anything you don’t want. New skills start
            untested.
          </p>
          {chosen.map((s) => {
            const group = rows.filter((r) => r.section === s.id)
            return (
              <div className="prepPanel" key={s.id}>
                <div className="mapLine">
                  <strong>
                    {s.id} <Prose text={s.title} />
                  </strong>
                  <small>{group.filter((r) => r.keep).length} selected</small>
                </div>
                {group.map((r) => (
                  <div key={r.key} className="prepSkill">
                    <input
                      type="checkbox"
                      aria-label={`Keep ${r.title}`}
                      checked={r.keep}
                      onChange={(e) => edit(r.key, { keep: e.target.checked })}
                    />
                    <details>
                      <summary>
                        <Prose text={r.title || 'Name this skill'} />
                      </summary>
                      <small>{r.source}</small>
                      <label>
                        Skill
                        <input
                          value={r.title}
                          onChange={(e) => edit(r.key, { title: e.target.value })}
                        />
                      </label>
                      <label>
                        What counts
                        <textarea
                          value={r.criteria}
                          onChange={(e) => edit(r.key, { criteria: e.target.value })}
                        />
                      </label>
                      <label>
                        Difficulty
                        <select
                          value={r.level}
                          onChange={(e) => edit(r.key, { level: e.target.value })}
                        >
                          {['Foundation', 'Standard', 'Challenge'].map((l) => (
                            <option key={l}>{l}</option>
                          ))}
                        </select>
                      </label>
                      <small>
                        Prerequisite ·{' '}
                        {s.id === '1C'
                          ? 'Definition of a vector space'
                          : 'Earlier definitions in this section'}
                      </small>
                      {group.length > 1 && (
                        <label>
                          Merge into
                          <select
                            aria-label={`Merge ${r.title}`}
                            value=""
                            onChange={(e) => {
                              const other = group.find((x) => x.key === e.target.value)
                              if (other)
                                setRows(
                                  rows
                                    .filter((x) => x !== r)
                                    .map((x) =>
                                      x === other
                                        ? {
                                            ...x,
                                            keep: true,
                                            title: `${x.title} / ${r.title}`,
                                            criteria: `${x.criteria} ${r.criteria}`,
                                            source: `${x.source}; ${r.source}`,
                                          }
                                        : x,
                                    ),
                                )
                            }}
                          >
                            <option value="">Choose another skill</option>
                            {group
                              .filter((x) => x !== r)
                              .map((x) => (
                                <option key={x.key} value={x.key}>
                                  {x.title}
                                </option>
                              ))}
                          </select>
                        </label>
                      )}
                    </details>
                  </div>
                ))}
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    const form = e.currentTarget
                    const title = String(new FormData(form).get('skill')).trim()
                    if (title) {
                      setRows([
                        ...rows,
                        { ...make(s, title, 1), source: `Learner addition · ${s.id}` },
                      ])
                      form.reset()
                    }
                  }}
                >
                  <input
                    required
                    name="skill"
                    aria-label={`Missing skill for ${s.id}`}
                    placeholder="Add a missing skill…"
                  />
                  <button>Add</button>
                </form>
              </div>
            )
          })}
          <footer>
            <button onClick={() => finish([])}>Discard</button>
            <button
              className="primary"
              disabled={!kept.length || kept.some((s) => !s.title.trim() || !s.criteria.trim())}
              onClick={() => finish(kept)}
            >
              Accept {kept.length} skills
            </button>
          </footer>
        </>
      )}
    </section>
  )
}
