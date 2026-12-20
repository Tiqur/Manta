import { useEffect, useMemo, useState } from 'react'
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FolderTree,
  LoaderCircle,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react'
import type { Analysis, Change, CourseView, Scope } from '../shared/curriculum.ts'
import type { CardOffer, Choice } from '../shared/chat.ts'
import { skillLevels, targetKinds } from '../shared/evidence.ts'
import { api } from './api.ts'
import { Prose } from './Prose.tsx'
import {CourseMap} from './CourseMap.tsx'
import {
  CURRICULUM_FILTERS,
  buildCurriculumTree,
  deriveWorkflowState,
  filterCount,
  type CourseTopic as Item,
  type FilterKey,
} from './curriculum-tree.ts'

const scopes: Scope[] = ['included', 'uncertain', 'excluded']
const errorText = (e: unknown) =>
  (e as { body?: { message?: string } })?.body?.message ??
  'Could not save. Refresh and check your changes.'

function MappingEstimate({
  path,
  revision,
  choice,
  topic,
  revisit,
}: {
  path: string
  revision: string
  choice: Choice
  topic: Item
  revisit: boolean
}) {
  const [label, show] = useState('Checking pages locally…')
  useEffect(() => {
    let current = true
    show('Checking pages locally…')
    void api(path + '/estimate', { ...choice, revision, section: topic.id, revisit })
      .then(({ calls, usd, gaps }) => {
        if (current)
          show(
            [
              `${calls} planned request${calls === 1 ? '' : 's'}`,
              usd === null
                ? 'Price unavailable'
                : `Estimated $${Number(usd).toFixed(3)} with output reserve`,
              ...gaps,
            ].join(' · '),
          )
      })
      .catch((e) => {
        if (current) show(errorText(e))
      })
    return () => {
      current = false
    }
  }, [path, revision, choice.model, choice.provider, choice.effort, topic.id, revisit])
  return (
    <small className="courseEstimate">
      {revisit ? 'Rescan' : 'Remaining pages'} · {label}
    </small>
  )
}

function StatusBadge({
  tone,
  children,
}: {
  tone: 'included' | 'uncertain' | 'excluded' | 'mapped' | 'partial' | 'outline' | 'stale' | 'meta'
  children: React.ReactNode
}) {
  return <span className={`courseBadge is-${tone}`}>{children}</span>
}

export function Curriculum({
  map=false,
  id,
  overview,
  focusSection,
  audit,
  choice,
  go,
  open,
  start,
  block,
  resume,
}: {
  id: string
  map?:boolean
  overview: boolean
  focusSection?: string
  audit?: { section: string; focus: string }
  choice: Choice
  go: (tab: string) => void
  open: (file: string, page: number) => void
  start?: (offer: CardOffer) => Promise<boolean>
  block?: (id: string) => void
  resume?: (id: string) => Promise<void>
}) {
  const [data, set] = useState<CourseView>(),
    [busy, wait] = useState(false),
    [activeAction, setActiveAction] = useState<string | null>(null),
    [error, fail] = useState(''),
    [notice, setNotice] = useState('')
  const [primary, select] = useState(''),
    [notes, note] = useState(''),
    [sectionNotes, setSectionNotes] = useState<Record<string, string>>(() =>
      audit ? { [audit.section]: audit.focus } : {},
    ),
    [proposal, review] = useState<Analysis>()
  const path = `courses/${encodeURIComponent(id)}/curriculum`
  const [now, tick] = useState(Date.now)
  const [filter, setFilter] = useState<FilterKey>('All')
  const [searchQuery, setSearchQuery] = useState('')
  const [expanded, expand] = useState<Record<string, boolean>>({})
  const [openBranches, setOpenBranches] = useState<Record<string, boolean>>({})
  const [groups, regroup] = useState<{
    changes: Extract<Change, { op: 'regroup' }>[]
    warnings: string[]
    revision: string
  }>()
  const job = data?.job
  const elapsed = job ? Math.max(0, Math.floor((now - job.progress.startedAt) / 1000)) : 0

  useEffect(() => {
    if (job || proposal)
      document.getElementById('course-analysis')?.scrollIntoView({ block: 'start' })
    else if (focusSection && data)
      document.getElementById(`section-${focusSection}`)?.scrollIntoView({ block: 'center' })
  }, [job?.key, proposal?.key, focusSection, !!data])

  useEffect(() => {
    if (!job) return
    tick(Date.now())
    const timer = window.setInterval(() => tick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [job?.key])

  async function run(fn: () => Promise<void>, action?: string, okMessage?: string) {
    wait(true)
    setActiveAction(action ?? 'working')
    fail('')
    try {
      await fn()
      if (okMessage) setNotice(okMessage)
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
      setActiveAction(null)
    }
  }

  async function refresh() {
    const next = await api(path)
    set(next)
    review(next.proposal)
  }

  useEffect(() => {
    void run(refresh, 'load')
  }, [id])

  useEffect(() => {
    if (!data?.running) return
    let cancelled = false
    let fetching = false
    const timer = window.setInterval(async () => {
      if (fetching) return
      fetching = true
      try {
        const next = await api(path)
        if (!cancelled) {
          set(next)
          review(next.proposal)
          if (!next.running && next.proposal) {
            setNotice('Analysis ready — review the proposal below before saving.')
          }
        }
      } catch (e) {
        if (!cancelled) fail(errorText(e))
      } finally {
        fetching = false
      }
    }, 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [data, path])

  const skillsByTopic = useMemo(() => {
    const map = new Map<string, string[]>()
    if (!data) return map
    const byId = new Map(data.skills.filter((s) => s.active).map((s) => [s.id, s.title]))
    for (const t of data.topics) {
      map.set(
        t.id,
        t.targets.map((sid) => byId.get(sid)).filter((x): x is string => !!x),
      )
    }
    return map
  }, [data])

  const tree = useMemo(
    () =>
      data
        ? buildCurriculumTree(data.topics, filter, searchQuery, skillsByTopic)
        : { branches: [], matter: [], hasVisualGrouping: false, totalMatched: 0 },
    [data, filter, searchQuery, skillsByTopic],
  )

  const workflow = useMemo(
    () => (data ? deriveWorkflowState(data, tree.hasVisualGrouping) : null),
    [data, tree.hasVisualGrouping],
  )

  const alert = error && (
    <div className="courseBanner is-error" role="alert">
      <CircleAlert size={16} aria-hidden="true" />
      <div className="courseBannerBody">{error}</div>
      <button type="button" onClick={() => void run(refresh, 'refresh')}>
        Refresh
      </button>
    </div>
  )

  if (!data)
    return (
      alert || (
        <div className="courseLoading" role="status">
          <LoaderCircle size={16} className="courseSpinIcon" aria-hidden="true" />
          <span>Loading curriculum…</span>
        </div>
      )
    )

  const view = data
  const included = view.topics.filter((t) => t.effective === 'included')
  const active = (topic: Item) =>
    view.skills.filter((s) => s.active && topic.targets.includes(s.id))
  const rec = view.recommendations[0]
  const next =
    included.find((t) => t.id === rec?.id) ?? included.find((t) => !t.attempts) ?? included[0]
  const unplaced = view.skills.filter((s) => !view.topics.some((t) => t.targets.includes(s.id)))
  const selectedFile = view.files.find((f) => f.id === primary)
  const targetFile =
    selectedFile ??
    (view.primary ? view.files.find((f) => f.name === view.primary) : undefined) ??
    view.files.find((f) => !f.read?.analyzed && f.pages > 0) ??
    view.files[0]
  const needsExplicitFile = !primary && !view.primary && !targetFile && view.files.length > 0
  const readLabel = (f: CourseView['files'][number] | undefined) => {
    if (!f) return ''
    const r = f.read
    if (!r) return ''
    if (r.toc > 0) return `detected Table of Contents (${r.toc} sections)`
    if (r.text === 'vision') return `${r.transcribed} vision-transcribed pages`
    if (r.text === 'partial') return `${r.transcribed}/${r.total} vision-transcribed pages`
    return `${r.total} pages of text`
  }

  function change(c: Change, okMessage?: string) {
    return run(
      async () => {
        set(await api(path, { key: crypto.randomUUID(), revision: view.revision, changes: [c] }))
        review(undefined)
      },
      `change:${c.op}`,
      okMessage,
    )
  }

  async function study(t: Item, selected?: CourseView['skills'][number]) {
    const current: CourseView = await api(path)
    const item = current.topics.find((x) => x.id === t.id)
    const nextId = current.recommendations.find((r) => r.id === t.id && r.target)?.target
    const skill = selected ?? current.skills.find((s) => s.id === nextId)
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
        sectionId: t.id,
        difficulty: skill?.level,
        // A skill name is a learning objective, never a standalone assessed question.
        kind: 'lesson',
        brief: skill
          ? `Practice: ${skill.action}. Counts when: ${skill.countsWhen}. Use a fresh example. This guided block cannot award independent credit.`
          : undefined,
        topic: (skill?.title ?? t.title).slice(0, 200),
        targetIds: skill ? [skill.id] : [],
      }))
    )
      throw Error('Could not start study')
  }

  function analyze(section?: string, local = false, auditMode = false) {
    const actionKey = section
      ? auditMode
        ? `audit:${section}`
        : `map:${section}`
      : local
        ? 'offline'
        : 'build'
    void run(async () => {
      const result = await api(path + '/analyze', {
        key: crypto.randomUUID(),
        revision: view.revision,
        primary,
        notes: section
          ? (
              (auditMode
                ? 'Compare existing checks with exercise demands. Cite and explain missing abilities only. '
                : '') + (sectionNotes[section] ?? '')
            ).slice(0, 1000)
          : notes,
        section,
        revisit:
          auditMode || (!!section && view.topics.find((t) => t.id === section)?.detail === 'mapped'),
        local,
        ...choice,
      })
      set({ ...view, running: true, job: { key: result.key, progress: result.progress } })
      setNotice('')
    }, actionKey)
  }

  function accept(andStudy = false) {
    if (!proposal) return
    void run(
      async () => {
        const nextView: CourseView = await api(path + '/accept', proposal)
        set(nextView)
        review(undefined)
        const t = nextView.topics.find((x) => x.id === proposal.section)
        if (andStudy && t && start) await study(t)
      },
      'accept',
      proposal.section ? 'Skills saved to section.' : 'Course outline saved.',
    )
  }

  function runRegroupPreview() {
    void run(async () => {
      const res = await api(path + '/regroup')
      regroup(res)
      if (!res.changes.length) {
        setNotice('No local regrouping changes needed — your sections are already grouped.')
      }
    }, 'regroup')
  }

  const price = (
    <small className="courseCostNote">
      One model request · {choice.provider} / {choice.model || 'choose a model in Settings'} ·{' '}
      {choice.effort} effort · up to 42,000 excerpt characters. Provider rates apply.
    </small>
  )

  const build = (
    <div className="courseBox courseBuildCard">
      <div className="courseCardHead">
        <div>
          <h3>{view.topics.length ? 'Update from materials' : 'Build your course'}</h3>
          <small className="courseMuted">
            Scan uploaded files to propose chapters &amp; scope, or organize headings locally for
            free.
          </small>
        </div>
      </div>
      {!view.files.length ? (
        <button type="button" className="primary" onClick={() => go('Materials')}>
          Add materials
        </button>
      ) : (
        <>
          <div className="courseBuildGrid">
            <label>
              Use as course outline
              <select value={primary} onChange={(e) => select(e.target.value)}>
                <option value="">
                  {view.primary ? `Automatic · ${view.primary}` : 'Choose from materials'}
                </option>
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
          </div>

          {targetFile ? (
            <div className="coursePreflight is-info">
              <BookOpen size={14} aria-hidden="true" />
              <span>
                Will use <strong>{targetFile.name}</strong> ({readLabel(targetFile)}).{' '}
                {targetFile.read?.toc
                  ? 'Uses the detected chapters without re-transcribing or calling a model.'
                  : targetFile.read?.text === 'vision' || targetFile.read?.text === 'partial'
                    ? 'Already vision-transcribed pages are reused; no extra vision request. You’ll review the proposal before anything is saved.'
                    : 'No vision transcription was found. You can transcribe later; this outline uses the available text.'}
              </span>
            </div>
          ) : needsExplicitFile ? (
            <div className="coursePreflight is-warn">
              <CircleAlert size={14} aria-hidden="true" />
              <span>
                All uploaded files were already analyzed. Pick a specific file in{' '}
                <strong>Use as course outline</strong> to re-analyze it, or use headings offline.
              </span>
            </div>
          ) : view.primary ? (
            <div className="coursePreflight is-info">
              <Sparkles size={14} aria-hidden="true" />
              <span>
                Ready to scan new/updated outline: <strong>{view.primary}</strong>. You’ll review
                changes before anything is saved.
              </span>
            </div>
          ) : null}

          <div className="row courseBuildActions">
            <button
              type="button"
              className="primary"
              title="Run one AI pass over your materials to propose chapters and scope"
              onClick={() => analyze()}
              disabled={!choice.model || view.running}
            >
              {activeAction === 'build' && (
                <LoaderCircle size={14} className="courseSpinIcon" aria-hidden="true" />
              )}
              Build course
            </button>
            <button
              type="button"
              title="Read headings already in the uploaded text with zero model calls"
              disabled={view.running}
              onClick={() => analyze(undefined, true)}
            >
              {activeAction === 'offline' && (
                <LoaderCircle size={14} className="courseSpinIcon" aria-hidden="true" />
              )}
              Use headings offline
            </button>
            {view.topics.some((t) => t.source) && (
              <button
                type="button"
                title="Nest flat sections under chapters and exclude front/back matter locally"
                disabled={view.running}
                onClick={runRegroupPreview}
              >
                {activeAction === 'regroup' ? (
                  <LoaderCircle size={14} className="courseSpinIcon" aria-hidden="true" />
                ) : (
                  <FolderTree size={14} aria-hidden="true" />
                )}
                Preview local regrouping
              </button>
            )}
          </div>
          {price}
          {groups && (
            <div className="courseBox courseSubCard">
              <div className="courseCardHead">
                <strong>{groups.changes.length} local changes · no model calls</strong>
                <small className="courseMuted">
                  Nests sections under their chapters and tucks away front/back matter.
                </small>
              </div>
              {groups.warnings.map((s, i) => (
                <p key={i} className="courseMuted">
                  {s}
                </p>
              ))}
              {groups.changes.length > 0 && (
                <div className="courseRegroupList">
                  {groups.changes.map((c) => (
                    <div className="row courseRegroupItem" key={c.id}>
                      <Prose
                        text={`${view.topics.find((t) => t.id === c.id)?.title} → ${
                          c.excludeFurniture
                            ? 'Excluded · book matter'
                            : view.topics.find((t) => t.id === c.parent)?.title
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          regroup({
                            ...groups,
                            changes: groups.changes.filter((x) => x !== c),
                          })
                        }
                      >
                        Skip
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="row">
                <button
                  type="button"
                  className="primary"
                  disabled={
                    !groups.changes.length || groups.revision !== view.revision || view.running
                  }
                  onClick={() =>
                    void run(
                      async () => {
                        set(
                          await api(path, {
                            revision: groups.revision,
                            key: crypto.randomUUID(),
                            changes: groups.changes,
                          }),
                        )
                        regroup(undefined)
                      },
                      'apply-regroup',
                      'Local grouping applied.',
                    )
                  }
                >
                  Apply grouping
                </button>
                <button type="button" onClick={() => regroup(undefined)}>
                  Dismiss
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {overview && (
        <button type="button" onClick={() => go('Curriculum')}>
          Set up manually
        </button>
      )}
    </div>
  )

  const preview = proposal && (
    <div
      id="course-analysis"
      className="courseBox courseProposal"
      role="region"
      aria-label="Review course proposal"
    >
      <div className="courseCardHead">
        <h3>Here’s what I understood</h3>
        <small className="courseMuted">
          Review before saving ·{' '}
          {proposal.section
            ? `${proposal.skills.length} skills`
            : `${proposal.topics.length} sections`}{' '}
          · {proposal.dispatches} model calls · {proposal.gaps.length} gaps
        </small>
      </div>
      {proposal.section && (
        <p className="courseMuted">
          Validated pages: {proposal.ranges.map((r) => r.from).join(', ') || 'none'}. Scanning does
          not establish mastery or guarantee coverage.
        </p>
      )}
      {proposal.section && !proposal.skills.length && (
        <p>No additions selected. Skipped skills remain unresolved.</p>
      )}
      {proposal.gaps.map((g, i) => (
        <p key={i} className="courseGapItem">
          {g}
        </p>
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
              <button type="button" onClick={() => open(t.source!.file, t.source!.from)}>
                pp. {t.source.from}–{t.source.to}
              </button>
            )}{' '}
            {t.dependencies?.map((r) => (
              <button type="button" key={r.file} onClick={() => open(r.file, r.from)}>
                Scope evidence · p. {r.from}
              </button>
            ))}{' '}
            <button
              type="button"
              onClick={() =>
                review({
                  ...proposal,
                  topics: proposal.topics
                    .filter((_, j) => j !== i)
                    .map((child) =>
                      child.parent === t.id
                        ? {
                            ...child,
                            scope: child.scope === 'included' ? 'uncertain' : child.scope,
                            reason: 'Chapter skipped · confirm section scope after acceptance',
                          }
                        : child,
                    ),
                })
              }
            >
              Skip
            </button>
          </small>
        </div>
      ))}
      {!!proposal.skills.length && (
        <p>{proposal.skills.length} selected · Skip any you don’t want to accept.</p>
      )}
      {Array.from(
        Map.groupBy(proposal.skills, (s) =>
          s.link || s.sharedTitle ? 'Review possible matches' : `${s.level} · ${s.kind}`,
        ),
      )
        .sort(([a], [b]) =>
          a.startsWith('Review')
            ? -1
            : b.startsWith('Review')
              ? 1
              : skillLevels.findIndex((l) => a.startsWith(l)) -
                skillLevels.findIndex((l) => b.startsWith(l)),
        )
        .map(([group, skills]) => (
          <fieldset key={group} className="courseSkillGroup">
            <legend>
              {group} ({skills.length})
            </legend>
            {skills.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  review({
                    ...proposal,
                    skills: proposal.skills.filter((s) => !skills.includes(s)),
                    complete: false,
                  })
                }
              >
                Skip group
              </button>
            )}
            {skills.map((s) => (
              <div key={s.id} className="row">
                <input
                  aria-label="Skill title"
                  value={s.title}
                  onChange={(e) =>
                    review({
                      ...proposal,
                      skills: proposal.skills.map((a) =>
                        a.id === s.id ? { ...a, title: e.target.value } : a,
                      ),
                    })
                  }
                />
                <small>
                  {s.kind} · {s.level} · p. {s.page}
                </small>
                <select
                  aria-label={`Level for ${s.title}`}
                  value={s.level ?? 'standard'}
                  onChange={(e) => {
                    const level = e.target.value
                    review({
                      ...proposal,
                      skills: proposal.skills.map((a) => (a.id === s.id ? { ...a, level } : a)),
                    })
                  }}
                >
                  {skillLevels.map((level) => (
                    <option key={level}>{level}</option>
                  ))}
                </select>
                <details open={!!s.link || !!s.sharedTitle}>
                  <summary>{s.link ? 'Link existing' : 'What counts'}</summary>
                  {s.sharedTitle && (
                    <p>
                      “{s.sharedTitle}” already names a different check. Review the suggested title
                      or link an existing skill.
                    </p>
                  )}
                  <p>{s.evidence}</p>
                  <select
                    aria-label={`Link ${s.title}`}
                    value={s.link ?? ''}
                    onChange={(e) =>
                      review({
                        ...proposal,
                        skills: proposal.skills.map((a) =>
                          a.id === s.id ? { ...a, link: e.target.value || undefined } : a,
                        ),
                      })
                    }
                  >
                    <option value="">Create new skill</option>
                    {view.skills
                      .filter((a) => a.active)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.title}
                        </option>
                      ))}
                  </select>
                  {s.link ? (
                    <p>Keep the existing skill and history.</p>
                  ) : (
                    (['action', 'countsWhen'] as const).map((field) => (
                      <label key={field}>
                        {field === 'action' ? 'Action' : 'Counts when'}
                        <textarea
                          maxLength={200}
                          value={s[field] ?? ''}
                          onChange={(e) =>
                            review({
                              ...proposal,
                              skills: proposal.skills.map((a) =>
                                a.id === s.id ? { ...a, [field]: e.target.value } : a,
                              ),
                            })
                          }
                        />
                      </label>
                    ))
                  )}
                </details>
                <button
                  type="button"
                  onClick={() =>
                    review({
                      ...proposal,
                      skills: proposal.skills.filter((a) => a.id !== s.id),
                      complete: false,
                    })
                  }
                >
                  Skip
                </button>
              </div>
            ))}
          </fieldset>
        ))}
      <div className="row">
        <button
          type="button"
          className="primary"
          disabled={!proposal.section && !proposal.topics.length}
          onClick={() => accept()}
        >
          {activeAction === 'accept' && (
            <LoaderCircle size={14} className="courseSpinIcon" aria-hidden="true" />
          )}
          {proposal.section ? 'Accept skills' : 'Accept outline'}
        </button>
        {proposal.section && start && (
          <button type="button" disabled={!proposal.skills.length} onClick={() => accept(true)}>
            Accept & start studying
          </button>
        )}
        <button
          type="button"
          onClick={() =>
            void run(
              async () => {
                await api(path + '/dismiss', { key: proposal.key })
                review(undefined)
              },
              'dismiss',
              'Proposal discarded.',
            )
          }
        >
          Discard proposal
        </button>
      </div>
    </div>
  )

  function row(t: Item, index: number, isChild = false) {
    const file = view.files.find((f) => f.id === t.source?.file),
      skills = active(t)
    const edit = (
      fields: Omit<Extract<Change, { op: 'edit' }>, 'id' | 'op'>,
      okMessage?: string,
    ) => change({ op: 'edit', id: t.id, ...fields }, okMessage)
    const detailTone = t.stale
      ? 'stale'
      : t.detail === 'mapped'
        ? 'mapped'
        : t.targets.length
          ? 'partial'
          : 'outline'
    const detailLabel = t.stale
      ? 'source changed'
      : t.detail === 'mapped'
        ? 'mapped'
        : t.targets.length
          ? 'partly mapped'
          : 'outline only'
    const isMapping = activeAction === `map:${t.id}`
    const isAuditing = activeAction === `audit:${t.id}`
    return (
      <details
        id={`section-${t.id}`}
        open={focusSection === t.id || undefined}
        onToggle={(e) => {
          const isOpen = e.currentTarget.open
          expand((old) => ({ ...old, [t.id]: isOpen }))
        }}
        key={t.id}
        className={'courseTopic' + (isChild || t.parent ? ' nestedTopic' : '')}
      >
        <summary>
          <span className="courseTopicTitle">
            <Prose text={t.title} />
          </span>
          <small className="courseTopicMeta">
            <StatusBadge tone={t.effective}>{t.effective}</StatusBadge>
            <StatusBadge tone={detailTone}>{detailLabel}</StatusBadge>
            <StatusBadge tone="meta">
              {skills.length} {skills.length === 1 ? 'skill' : 'skills'}
            </StatusBadge>
            {t.attempts > 0 && (
              <StatusBadge tone="meta">
                {t.attempts} {t.attempts === 1 ? 'attempt' : 'attempts'}
              </StatusBadge>
            )}
            {t.pace && <StatusBadge tone="meta">lectures {t.pace}</StatusBadge>}
          </small>
        </summary>
        <div className="courseTopicBody">
          <p className="courseTopicReason">
            {t.reason}{' '}
            {file && t.source && (
              <button
                type="button"
                className="courseSourcePill"
                onClick={() => open(file.id, t.source!.from)}
              >
                {file.name} · pp. {t.source.from}–{t.source.to}
              </button>
            )}
          </p>
          <div className="row courseControlBar">
            <label>
              Scope{' '}
              <select
                value={t.scope}
                onChange={(e) =>
                  void edit(
                    { scope: e.target.value as Scope },
                    `Scope set to ${e.target.value}.`,
                  )
                }
              >
                {scopes.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Lectures{' '}
              <select
                value={t.pace ?? 'unknown'}
                onChange={(e) =>
                  void edit(
                    { pace: e.target.value as Item['pace'] },
                    'Lecture progress updated.',
                  )
                }
              >
                {['unknown', 'partial', 'through'].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label className="courseCheckLabel">
              <input
                type="checkbox"
                checked={!!t.familiar}
                onChange={(e) =>
                  void edit(
                    { familiar: e.target.checked },
                    e.target.checked ? 'Marked studied elsewhere.' : 'Cleared familiarity mark.',
                  )
                }
              />{' '}
              Studied elsewhere
            </label>
          </div>
          {t.effective === 'included' && (
            <div className="courseActionZone">
              <div className="row">
                <button
                  type="button"
                  disabled={!start}
                  className="primary"
                  onClick={() => void run(() => study(t), `study:${t.id}`)}
                >
                  {skills.length ? 'Study' : 'Study directly'}
                </button>
              </div>
                {file && !proposal && (
                  <div className="courseMapping">
                    <strong>Map skills from these pages</strong>
                    <small>Review suggested exercises and what counts as success before saving. Mapping is optional.</small>
                    <input
                      aria-label={`Focus for ${t.title}`}
                      placeholder="Optional focus, e.g. proofs"
                      maxLength={1000}
                      value={sectionNotes[t.id] ?? ''}
                      onChange={(e) => setSectionNotes({ ...sectionNotes, [t.id]: e.target.value })}
                    />
                    <div className="row">
                    <button className="courseMapButton"
                      type="button"
                      disabled={!choice.model || t.stale || view.running}
                      onClick={() => analyze(t.id)}
                    >
                      {isMapping && (
                        <LoaderCircle size={14} className="courseSpinIcon" aria-hidden="true" />
                      )}
                      {t.detail === 'mapped'
                        ? 'Find more skills'
                        : t.detail === 'partial'
                          ? 'Continue mapping skills'
                          : 'Map skills for study'}
                    </button>
                    {!!skills.length && (
                      <button
                        type="button"
                        disabled={!choice.model || t.stale || view.running}
                        onClick={() => analyze(t.id, false, true)}
                      >
                        {isAuditing && (
                          <LoaderCircle size={14} className="courseSpinIcon" aria-hidden="true" />
                        )}
                        Check for missing skills
                      </button>
                    )}
                    </div>
                  </div>
                )}
              {file && !proposal && (
                <div className="courseEstimateRow">
                  <small className="courseCostNote">
                    {file.name} pp. {t.source?.from}–{t.source?.to} · up to 6 model requests ·{' '}
                    {choice.provider} / {choice.model} · {choice.effort} effort. Provider rates
                    apply.
                  </small>
                  {expanded[t.id] && choice.model && !view.running && !t.stale && (
                    <>
                      <MappingEstimate
                        path={path}
                        revision={view.revision}
                        choice={choice}
                        topic={t}
                        revisit={t.detail === 'mapped'}
                      />
                      {!!skills.length && t.detail !== 'mapped' && !!t.covered?.length && (
                        <MappingEstimate
                          path={path}
                          revision={view.revision}
                          choice={choice}
                          topic={t}
                          revisit
                        />
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
          {!!skills.length && (
            <div className="courseSkillsList">
              {skills.map((s) => (
                <button
                  type="button"
                  className="courseSkillChip"
                  key={s.id}
                  disabled={!start || t.effective !== 'included'}
                  onClick={() => void run(() => study(t, s), `study:${s.id}`)}
                >
                  <Prose text={s.title} />
                  <small>
                    {s.kind} · {s.level}
                  </small>
                </button>
              ))}
            </div>
          )}
          {!!t.history.length && (
            <div className="row">
              {t.history.map((h, i) => (
                <button type="button" key={i} onClick={() => block?.(h.blockId)}>
                  View attempt · {h.title}
                </button>
              ))}
            </div>
          )}
          <details className="courseEditDrawer">
            <summary>Edit section &amp; skills</summary>
            {!!view.files.length && (
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault()
                  const f = new FormData(e.currentTarget),
                    srcFile = view.files.find((x) => x.id === f.get('file'))
                  if (srcFile)
                    void edit(
                      {
                        source: {
                          file: srcFile.id,
                          stamp: srcFile.stamp,
                          from: Number(f.get('from')),
                          to: Number(f.get('to')),
                        },
                      },
                      'Linked source pages.',
                    )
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
                  <input
                    type="number"
                    min="1"
                    name="to"
                    defaultValue={t.source?.to ?? 1}
                    required
                  />
                </label>
                <button>Link pages</button>
              </form>
            )}
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                void edit(
                  { title: String(new FormData(e.currentTarget).get('title')) },
                  'Section renamed.',
                )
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
              <button
                type="button"
                disabled={!index}
                onClick={() => void edit({ move: index - 1 })}
              >
                Move up
              </button>
              <button
                type="button"
                disabled={index === view.topics.length - 1}
                onClick={() => void edit({ move: index + 1 })}
              >
                Move down
              </button>
              {t.locked && (
                <button
                  type="button"
                  onClick={() => void edit({ release: true }, 'Override released.')}
                >
                  Release override
                </button>
              )}
            </div>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                const form = e.currentTarget
                const f = new FormData(form)
                void change(
                  {
                    op: 'skill',
                    id: t.id,
                    skill: {
                      title: String(f.get('title')),
                      kind: f.get('kind') as (typeof targetKinds)[number],
                      level: String(f.get('level')),
                      action: String(f.get('action') ?? '').trim() || undefined,
                      countsWhen: String(f.get('countsWhen') ?? '').trim() || undefined,
                    },
                  },
                  'Skill added.',
                ).then(() => form.reset())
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
              <select name="level" aria-label="Skill level" defaultValue="standard">
                {skillLevels.map((level) => (
                  <option key={level}>{level}</option>
                ))}
              </select>
              <input
                name="action"
                aria-label="Skill action"
                placeholder="What to do (optional)"
                maxLength={200}
              />
              <input
                name="countsWhen"
                aria-label="Independent success criterion"
                placeholder="Counts when… (optional)"
                maxLength={200}
              />
              <button>Add skill</button>
            </form>
            <select
              aria-label="Link existing skill"
              value=""
              onChange={(e) =>
                void change({ op: 'link', id: t.id, target: e.target.value }, 'Skill linked.')
              }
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
        </div>
      </details>
    )
  }

  const branchRootsWithChildren = tree.branches.filter((b) => b.children.length > 0)
  const defaultBranchesOpen =
    branchRootsWithChildren.length <= 1 || filter !== 'All' || searchQuery.trim().length > 0

  function isBranchOpen(rootId: string, children: Item[]): boolean {
    if (focusSection && (rootId === focusSection || children.some((c) => c.id === focusSection))) {
      return true
    }
    if (searchQuery.trim().length > 0 || filter !== 'All') return true
    if (rootId in openBranches) return openBranches[rootId]
    return defaultBranchesOpen
  }

  function setAllBranches(openState: boolean) {
    const nextState: Record<string, boolean> = {}
    for (const b of branchRootsWithChildren) nextState[b.root.id] = openState
    setOpenBranches(nextState)
  }

  const jobStageIndex =
    job?.progress.stage === 'validating' ? 2 : job?.progress.stage === 'extracting' ? 1 : 0
  const jobPct =
    job?.progress.chunk && job?.progress.total
      ? Math.min(100, Math.round((job.progress.chunk / job.progress.total) * 100))
      : null

  if(map)return <fieldset className="courseSurface" disabled={busy}>
    {alert}
    <CourseMap path={path} view={view} choice={choice} go={go} open={open} block={block} study={(t,s)=>void run(()=>study(t,s))} refresh={refresh}/>
  </fieldset>
  if(proposal?.batch||job?.progress.preparation)return <div className="courseBox">
    <p>{proposal?.batch?'Skills are ready for review.':job?.progress.label}</p><button onClick={()=>go('Map')}>Open preparation</button>
  </div>

  return (
    <fieldset className="courseSurface" disabled={busy} aria-busy={busy || undefined}>
      {alert}
      {notice && (
        <div className="courseBanner is-ok" role="status">
          <Check size={15} aria-hidden="true" />
          <div className="courseBannerBody">{notice}</div>
          <button
            type="button"
            className="courseIconBtn"
            aria-label="Dismiss status message"
            onClick={() => setNotice('')}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      {job && (
        <div id="course-analysis" className="courseBox courseJob">
          <div className="courseJobTop">
            <div role="status" className="courseJobStatus">
              <strong>{job.progress.label}</strong>
              <span className="courseJobTimer">
                {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
              </span>
            </div>
            <button
              type="button"
              onClick={() =>
                void run(
                  async () => {
                    await api(path + '/dismiss', { key: job.key })
                    await refresh()
                  },
                  'cancel',
                  'Analysis canceled.',
                )
              }
            >
              Cancel
            </button>
          </div>
          <div className="courseJobStages" aria-label="Analysis stage">
            {(['Scan', 'Extract', 'Validate'] as const).map((label, idx) => (
              <span
                key={label}
                className={
                  'courseStagePill' +
                  (idx < jobStageIndex ? ' is-done' : idx === jobStageIndex ? ' is-active' : '')
                }
              >
                {label}
              </span>
            ))}
            <span className="courseJobRoute">{job.progress.route}</span>
          </div>
          <div className="courseProgressTrack" aria-hidden="true">
            <div
              className={'courseProgressFill' + (jobPct === null ? ' is-indeterminate' : '')}
              style={jobPct !== null ? { width: `${jobPct}%` } : undefined}
            />
          </div>
          <small className="courseMuted">
            Running in the background — you’ll get a reviewable proposal before anything is saved.
            Edits invalidate analysis. Calls already sent may be billed.
          </small>
        </div>
      )}
      {view.warnings.map((w, i) => (
        <div key={i} className="courseBanner is-warn" role="status">
          <CircleAlert size={16} aria-hidden="true" />
          <div className="courseBannerBody">
            <div>{w}</div>
            {w.includes('No new readable sources') && (
              <small className="courseMuted">
                Tip: pick a file under “Use as course outline” below to re-scan it, or click “Use
                headings offline”.
              </small>
            )}
          </div>
        </div>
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
                type="button"
                className="primary"
                disabled={!start}
                onClick={() =>
                  void run(
                    () =>
                      study(
                        next,
                        active(next).find((s) => s.id === rec?.target),
                      ),
                    'study-next',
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
              <button type="button" onClick={() => go('Curriculum')}>
                Review curriculum
              </button>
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
                <button type="button" onClick={() => go('Calendar')}>
                  Open calendar
                </button>
              </p>
            </section>
          </div>
        </>
      ) : (
        <>
          <div className="courseHeaderBar">
            <div>
              <h3>Curriculum · {included.length} included</h3>
              <small className="courseMuted">
                {view.topics.length} total sections ·{' '}
                {included.filter((t) => t.detail === 'mapped').length} mapped
              </small>
            </div>
            <label className="courseBoundaryToggle">
              <input
                type="checkbox"
                checked={view.known}
                disabled={!view.topics.length}
                onChange={(e) =>
                  void change(
                    { op: 'boundaries', known: e.target.checked },
                    e.target.checked
                      ? 'Course boundaries confirmed.'
                      : 'Course boundaries marked unconfirmed.',
                  )
                }
              />{' '}
              I’ve confirmed the course boundaries
            </label>
          </div>

          {workflow && !proposal && (
            <div className="courseGuide">
              <ol className="courseSteps" aria-label="Course setup progress">
                {workflow.steps.map((s) => (
                  <li
                    key={s.id}
                    className={
                      'courseStep' + (s.done ? ' is-done' : s.active ? ' is-active' : '')
                    }
                  >
                    <span className="courseStepTitle">
                      {s.done && <Check size={13} aria-hidden="true" />}
                      {s.label}
                    </span>
                    <small>{s.meta}</small>
                  </li>
                ))}
              </ol>
              <div className="courseNextStep">
                <div>
                  <strong>{workflow.headline}</strong>
                  <p className="courseMuted">{workflow.detail}</p>
                </div>
                {workflow.action === 'materials' && (
                  <button type="button" onClick={() => go('Materials')}>
                    Open Materials
                  </button>
                )}
                {workflow.action === 'regroup' && (
                  <button type="button" disabled={view.running} onClick={runRegroupPreview}>
                    Organize into chapters
                  </button>
                )}
                {workflow.action === 'uncertain' && (
                  <button type="button" onClick={() => setFilter('Uncertain')}>
                    Show uncertain
                  </button>
                )}
              </div>
            </div>
          )}

          {!proposal && (view.topics.length ? (
            <details className="courseUpdate" open={groups ? true : undefined}>
              <summary>Update from materials</summary>
              {build}
            </details>
          ) : build)}

          <form
            className="row courseAddBar"
            onSubmit={(e) => {
              e.preventDefault()
              const form = e.currentTarget,
                f = new FormData(form)
              void change(
                {
                  op: 'add',
                  title: String(f.get('title')),
                  parent: String(f.get('parent')) || undefined,
                },
                'Section added.',
              ).then(() => {
                form.reset()
              })
            }}
          >
            <input
              name="title"
              aria-label="New section"
              required
              maxLength={200}
              placeholder="Add a section or lecture topic…"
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
            <button>
              <Plus size={14} aria-hidden="true" />
              Add section
            </button>
          </form>

          {view.topics.length > 0 && (
            <div className="courseToolbar">
              <div className="row courseFilters" aria-label="Filter sections">
                {CURRICULUM_FILTERS.map((name) => (
                  <button
                    type="button"
                    key={name}
                    aria-pressed={filter === name}
                    onClick={() => setFilter(name)}
                  >
                    {name}
                    {name !== 'All' && ` (${filterCount(view.topics, name)})`}
                  </button>
                ))}
              </div>
              <div className="row courseTreeTools">
                <label className="courseSearchBox">
                  <Search size={14} aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="Search sections"
                    placeholder="Search sections or skills…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="courseIconBtn"
                      aria-label="Clear search"
                      onClick={() => setSearchQuery('')}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  )}
                </label>
                {branchRootsWithChildren.length > 0 && (
                  <div className="row courseTreeExpanders">
                    <button type="button" onClick={() => setAllBranches(true)}>
                      Expand all
                    </button>
                    <button type="button" onClick={() => setAllBranches(false)}>
                      Collapse all
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="courseTree">
            {tree.branches.map((branch) => {
              const { root, children, visibleChildren, visualOnly } = branch
              if (!children.length) {
                return row(root, view.topics.indexOf(root), false)
              }
              const expandedBranch = isBranchOpen(root.id, children)
              const mappedCount = children.filter((c) => c.detail === 'mapped').length
              const skillCount =
                active(root).length + children.reduce((n, c) => n + active(c).length, 0)
              const pct = Math.round((mappedCount / children.length) * 100)
              return (
                <section
                  key={root.id}
                  className={'courseBranch' + (expandedBranch ? ' is-open' : '')}
                >
                  <div className="courseBranchHeader">
                    <button
                      type="button"
                      className="courseBranchToggle"
                      aria-expanded={expandedBranch}
                      onClick={() =>
                        setOpenBranches((prev) => ({ ...prev, [root.id]: !expandedBranch }))
                      }
                    >
                      {expandedBranch ? (
                        <ChevronDown size={16} aria-hidden="true" />
                      ) : (
                        <ChevronRight size={16} aria-hidden="true" />
                      )}
                      <span className="courseBranchTitle">
                        <Prose text={root.title} />
                      </span>
                      <span className="courseBranchMeta">
                        <StatusBadge tone={root.effective}>{root.effective}</StatusBadge>
                        <span className="courseBranchCounts">
                          {children.length} sections · {mappedCount} mapped
                          {skillCount ? ` · ${skillCount} skills` : ''}
                        </span>
                        {visualOnly && (
                          <span
                            className="courseBranchHint"
                            title="Grouped visually by heading number. Click Preview local regrouping to save this structure."
                          >
                            auto-grouped
                          </span>
                        )}
                      </span>
                    </button>
                    <div
                      className="courseBranchBar"
                      title={`${mappedCount} of ${children.length} sections mapped`}
                    >
                      <span style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                  {expandedBranch && (
                    <div className="courseBranchBody">
                      <div className="courseBranchOverview">
                        {row(root, view.topics.indexOf(root), false)}
                      </div>
                      <div className="courseChildren">
                        {visibleChildren.map((c) => row(c, view.topics.indexOf(c), true))}
                      </div>
                    </div>
                  )}
                </section>
              )
            })}

            {!!tree.matter.length && (
              <details className="courseMatterGroup">
                <summary>
                  <span>
                    Front &amp; back matter ({tree.matter.length}{' '}
                    {tree.matter.every((m) => m.effective === 'excluded') ? 'excluded' : 'items'})
                  </span>
                  {tree.matter.some((m) => m.effective !== 'excluded') && (
                    <small className="courseMuted">
                      Use “Preview local regrouping” above to exclude automatically
                    </small>
                  )}
                </summary>
                <div className="courseChildren">
                  {tree.matter.map((c) => row(c, view.topics.indexOf(c), true))}
                </div>
              </details>
            )}

            {view.topics.length > 0 && tree.totalMatched === 0 && (
              <div className="courseEmptyFilter">
                <p>No sections match your current filter or search.</p>
                <button
                  type="button"
                  onClick={() => {
                    setFilter('All')
                    setSearchQuery('')
                  }}
                >
                  Clear filters
                </button>
              </div>
            )}
          </div>

          {!!unplaced.length && <p>Unplaced skills: {unplaced.map((s) => s.title).join(', ')}</p>}
        </>
      )}
      {!!view.history.length && (
        <details className="courseHistory">
          <summary>Change history ({view.history.length})</summary>
          {view.history.map((h) => (
            <p key={h.key}>
              {new Date(h.at).toLocaleDateString()} · {h.note}{' '}
              {h.canUndo && (
                <button
                  type="button"
                  onClick={() => void change({ op: 'undo', key: h.key }, 'Change undone.')}
                >
                  Undo
                </button>
              )}
            </p>
          ))}
        </details>
      )}
    </fieldset>
  )
}
