import { useEffect, useState } from 'react'
import type { Analysis, CourseView, Skill } from '../shared/curriculum.ts'
import { skillLevels } from '../shared/evidence.ts'
import { api } from './api.ts'
import { Prose } from './Prose.tsx'

export type ReviewRow = Skill & { key: string; keep: boolean; section: string }

type Filter = 'all' | 'attention' | 'foundational' | 'standard' | 'exam'
type Peek = {
  key: string
  file: string
  page: number
  loading: boolean
  text?: string
  markdown?: string
  status?: string
  error?: string
}

const clamp200 = (s: string) => {
  const t = s.trim().replace(/\s+/g, ' ')
  if (t.length <= 200) return t
  const cut = t.slice(0, 199)
  const sp = cut.lastIndexOf(' ')
  return (sp > 120 ? cut.slice(0, sp) : cut) + '…'
}

function storageKey(proposalKey: string) {
  return `manta-skill-review:${proposalKey}`
}

function initialRows(proposal: Analysis): ReviewRow[] {
  const groups = proposal.batch ?? (proposal.section ? [proposal] : [])
  const fresh = groups.flatMap((a) =>
    a.skills.map((s) => ({ ...s, section: a.section!, key: s.id, keep: true })),
  )
  try {
    const raw = window.sessionStorage.getItem(storageKey(proposal.key))
    if (!raw) return fresh
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed) && parsed.every((r) => r && typeof r.key === 'string')) {
      return parsed as ReviewRow[]
    }
  } catch {
    // Ignore corrupt or unavailable sessionStorage
  }
  return fresh
}

export function SkillReview({
  view,
  proposal,
  open,
  accept,
  acceptAndStudy,
  retryFailed,
  dismiss,
  busy = false,
  allowManualAdd,
}: {
  view: CourseView
  proposal: Analysis
  open: (file: string, page: number) => void
  accept: (sections: { id: string; skills: Skill[] }[]) => void
  acceptAndStudy?: (sections: { id: string; skills: Skill[] }[]) => void
  retryFailed?: (sections: { id: string; skills: Skill[] }[], failedIds: string[]) => void
  dismiss: () => void
  busy?: boolean
  allowManualAdd?: boolean
}) {
  const canAddManual = allowManualAdd ?? !!proposal.batch
  const groups = proposal.batch ?? (proposal.section ? [proposal] : [])
  const [rows, setRows] = useState<ReviewRow[]>(() => initialRows(proposal))
  const [filter, setFilter] = useState<Filter>('all')
  const [openRow, setOpenRow] = useState<Record<string, boolean>>({})
  const [undoMerge, setUndoMerge] = useState<ReviewRow[] | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [peek, setPeek] = useState<Peek>()

  useEffect(() => {
    try {
      window.sessionStorage.setItem(storageKey(proposal.key), JSON.stringify(rows))
    } catch {
      // Ignore quota / privacy errors
    }
  }, [proposal.key, rows])

  function clearDraft() {
    try {
      window.sessionStorage.removeItem(storageKey(proposal.key))
    } catch {
      // Ignore
    }
  }

  const activeSkills = view.skills.filter((s) => s.active)
  const activeIds = new Set(activeSkills.map((s) => s.id))
  const kept = rows.filter((r) => r.keep)
  const keptProposalIds = new Set(kept.filter((r) => r.id).map((r) => r.id!))
  const failedIds = groups
    .filter((a) => a.gaps.some((g) => g.startsWith('Extraction failed')))
    .map((a) => a.section)
    .filter((id): id is string => !!id)

  // Detect duplicate titles across existing skills and kept new proposals
  const titleSet = new Set(view.skills.map((s) => s.title.trim()))
  const conflicts = new Set<string>()
  for (const r of kept) {
    if (!r.link) {
      if (titleSet.has(r.title.trim())) conflicts.add(r.key)
      titleSet.add(r.title.trim())
    }
  }

  const needsAttention = (r: ReviewRow) =>
    !!r.link || !!r.sharedTitle || !!r.suggestedLink || conflicts.has(r.key)

  const attentionCount = rows.filter(needsAttention).length

  const matchesFilter = (r: ReviewRow) => {
    if (filter === 'all') return true
    if (filter === 'attention') return needsAttention(r)
    return (r.level ?? 'standard') === filter
  }

  const invalidField = kept.some((s) =>
    [s.title, s.action, s.countsWhen].some(
      (v) => v !== undefined && (!v.trim() || v.length > 200),
    ),
  )
  const invalidPrerequisite = kept.some(
    (s) =>
      !s.link &&
      !!s.prerequisite &&
      !activeIds.has(s.prerequisite) &&
      !keptProposalIds.has(s.prerequisite),
  )

  function edit(key: string, fields: Partial<ReviewRow>) {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...fields } : r)))
  }

  function mergeInto(sourceRow: ReviewRow, targetRow: ReviewRow) {
    setUndoMerge(rows)
    const mergedTitle = clamp200(`${targetRow.title} / ${sourceRow.title}`)
    const mergedAction = clamp200(
      `${targetRow.action ?? targetRow.title} / ${sourceRow.action ?? sourceRow.title}`,
    )
    const mergedCriteria = clamp200(
      `${targetRow.countsWhen ?? ''} ${sourceRow.countsWhen ?? ''}`.trim(),
    )
    setRows((prev) =>
      prev.map((x) =>
        x.key === sourceRow.key
          ? { ...x, keep: false }
          : x.key === targetRow.key
            ? {
                ...x,
                title: mergedTitle,
                action: mergedAction,
                countsWhen: mergedCriteria || undefined,
                keep: true,
              }
            : x,
      ),
    )
    setOpenRow((prev) => ({ ...prev, [targetRow.key]: true }))
  }

  async function previewPage(row: ReviewRow, topic: CourseView['topics'][number]) {
    if (!topic.source || !row.page) return
    const file = topic.source.file
    const page = row.page
    setPeek({ key: row.key, file, page, loading: true })
    try {
      const data = (await api(`files/${file}/pages/${page}`)) as {
        text?: string
        transcript?: { markdown?: string | null; status?: string }
      }
      setPeek((prev) =>
        prev?.key === row.key && prev.page === page
          ? {
              ...prev,
              loading: false,
              text: data.text,
              markdown: data.transcript?.markdown ?? undefined,
              status: data.transcript?.status,
            }
          : prev,
      )
    } catch {
      setPeek((prev) =>
        prev?.key === row.key && prev.page === page
          ? { ...prev, loading: false, error: 'Could not load this page.' }
          : prev,
      )
    }
  }

  function buildPayload() {
    return groups.map((a) => ({
      id: a.section!,
      skills: kept
        .filter((r) => r.section === a.section)
        .map(({ key: _k, keep: _keep, section: _sec, ...skill }) => skill),
    }))
  }

  function handleAccept(andStudy = false) {
    const payload = buildPayload()
    clearDraft()
    if (andStudy && acceptAndStudy) acceptAndStudy(payload)
    else accept(payload)
  }

  function handleRetryFailed() {
    if (!retryFailed) return
    const payload = buildPayload()
    clearDraft()
    retryFailed(payload, failedIds)
  }

  function handleDismiss() {
    clearDraft()
    dismiss()
  }

  const totalSuggested = rows.length

  return (
    <div
      id="course-analysis"
      className="courseBox courseProposal prep skillReview"
      role="region"
      aria-label="Review suggested skills"
    >
      <div className="courseCardHead">
        <h3>Review suggested skills</h3>
        <small className="courseMuted">
          {kept.length} of {totalSuggested} selected · {proposal.dispatches} model call
          {proposal.dispatches === 1 ? '' : 's'}
          {proposal.gaps.length ? ` · ${proposal.gaps.length} gap${proposal.gaps.length === 1 ? '' : 's'}` : ''}
        </small>
      </div>
      <p className="courseMuted">
        Open a skill to inspect its source, link an existing skill, or edit its criterion. Edits are
        kept locally while you review; nothing is saved to your course until you accept.
      </p>

      {proposal.section && (
        <p className="courseMuted">
          Validated pages: {proposal.ranges.map((r) => r.from).join(', ') || 'none'}. Scanning does
          not establish mastery or guarantee coverage.
        </p>
      )}

      {proposal.gaps.map((g, i) => (
        <p key={`gap-${i}`} className="courseGapItem">
          {g}
        </p>
      ))}
      {proposal.notes?.map((n, i) => (
        <p key={`note-${i}`} className="courseMuted">
          Note: {n}
        </p>
      ))}

      {undoMerge && (
        <div className="row skillReviewBanner skillReviewUndo" role="status">
          <small>Merged two skill suggestions. Review the combined fields before accepting.</small>
          <button
            type="button"
            onClick={() => {
              setRows(undoMerge)
              setUndoMerge(null)
            }}
          >
            Undo merge
          </button>
        </div>
      )}

      {totalSuggested > 0 && (
        <div className="row skillReviewFilters" role="tablist" aria-label="Filter suggested skills">
          {(
            [
              ['all', `All (${totalSuggested})`],
              ['attention', `Needs attention (${attentionCount})`],
              ['foundational', 'Foundational'],
              ['standard', 'Standard'],
              ['exam', 'Exam'],
            ] as [Filter, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filter === key}
              className={filter === key ? 'primary' : undefined}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {groups.map((a) => {
        const topic = view.topics.find((t) => t.id === a.section)
        if (!topic) return null
        const sectionRows = rows.filter((r) => r.section === topic.id)
        const visibleRows = sectionRows.filter(matchesFilter)
        const allKept = sectionRows.length > 0 && sectionRows.every((r) => r.keep)

        return (
          <div className="prepPanel" key={topic.id}>
            <div className="mapLine">
              <strong>
                <Prose text={topic.title} />
              </strong>
              <div className="row">
                <small>
                  {sectionRows.filter((r) => r.keep).length}/{sectionRows.length} selected
                </small>
                {sectionRows.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setRows((prev) =>
                        prev.map((r) => (r.section === topic.id ? { ...r, keep: !allKept } : r)),
                      )
                    }
                  >
                    {allKept ? 'Deselect all' : 'Select all'}
                  </button>
                )}
              </div>
            </div>

            {a.gaps.map((g, i) => (
              <p key={i} className="courseGapItem">
                {g}
              </p>
            ))}
            {a.notes?.map((n, i) => (
              <p key={`snote-${i}`} className="courseMuted">
                Note: {n}
              </p>
            ))}

            {!sectionRows.length && <p>No new skills found. You can add one below.</p>}
            {sectionRows.length > 0 && !visibleRows.length && (
              <p className="courseMuted">No suggestions in this section match the active filter.</p>
            )}

            {visibleRows.map((r) => {
              const suggestedTarget = r.suggestedLink
                ? activeSkills.find((s) => s.id === r.suggestedLink)
                : undefined
              const isOpen =
                openRow[r.key] ??
                (!!r.link || !!r.sharedTitle || !!r.suggestedLink || conflicts.has(r.key))
              return (
                <div className="prepSkill" key={r.key}>
                  <input
                    type="checkbox"
                    aria-label={`Keep ${r.title}`}
                    checked={r.keep}
                    onChange={(e) => edit(r.key, { keep: e.target.checked })}
                  />
                  <details
                    open={isOpen}
                    onToggle={(e) => {
                      const next = e.currentTarget.open
                      setOpenRow((prev) => ({ ...prev, [r.key]: next }))
                    }}
                  >
                    <summary>
                      <Prose text={r.title || 'Name this skill'} />{' '}
                      <small className="courseMuted">
                        {r.kind.replace('_', ' ')} · {r.level ?? 'standard'}
                        {r.page ? ` · p. ${r.page}` : ''}
                        {r.link ? ' · Link existing' : ''}
                        {!r.link && suggestedTarget
                          ? ` · Possible match (${r.suggestedLinkScore ?? 0}%)`
                          : ''}
                        {conflicts.has(r.key) ? ' · Rename duplicate' : ''}
                      </small>
                    </summary>

                    <div className="row skillReviewSourceActions">
                      {r.page && topic.source && (
                        <>
                          <button
                            type="button"
                            onClick={() => void previewPage(r, topic)}
                          >
                            Peek page · p. {r.page}
                          </button>
                          <button
                            type="button"
                            onClick={() => open(topic.source!.file, r.page!)}
                          >
                            Open full page
                          </button>
                        </>
                      )}
                      {r.evidence && <small className="courseMuted">{r.evidence}</small>}
                    </div>

                    {r.sharedTitle && (
                      <p className="courseGapItem">
                        “{r.sharedTitle}” already names a different check. Review the suggested
                        title or link an existing skill.
                      </p>
                    )}

                    {!r.link && suggestedTarget && (
                      <div className="row skillReviewBanner">
                        <small>
                          Similar to existing skill <strong>{suggestedTarget.title}</strong> (
                          {r.suggestedLinkScore ?? 0}% overlap).
                        </small>
                        <button
                          type="button"
                          onClick={() => edit(r.key, { link: suggestedTarget.id })}
                        >
                          Link to existing
                        </button>
                      </div>
                    )}

                    <label>
                      Link to existing skill
                      <select
                        aria-label={`Link ${r.title}`}
                        value={r.link ?? ''}
                        onChange={(e) => edit(r.key, { link: e.target.value || undefined })}
                      >
                        <option value="">Create new skill</option>
                        {activeSkills.map((aSkill) => (
                          <option key={aSkill.id} value={aSkill.id}>
                            {aSkill.title}
                            {aSkill.id === r.suggestedLink ? ' (Suggested match)' : ''}
                          </option>
                        ))}
                      </select>
                    </label>

                    {r.link ? (
                      <p className="courseMuted">
                        Keep the existing skill and history:{' '}
                        {activeSkills.find((s) => s.id === r.link)?.countsWhen}
                      </p>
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
                            Action
                            <input
                              maxLength={200}
                              value={r.action ?? ''}
                              onChange={(e) => edit(r.key, { action: e.target.value })}
                            />
                          </label>
                        )}
                        <label>
                          Counts when
                          <textarea
                            maxLength={200}
                            value={r.countsWhen ?? ''}
                            onChange={(e) => edit(r.key, { countsWhen: e.target.value })}
                          />
                        </label>
                        <label>
                          Difficulty
                          <select
                            value={r.level ?? 'standard'}
                            onChange={(e) => edit(r.key, { level: e.target.value })}
                          >
                            {skillLevels.map((lvl) => (
                              <option key={lvl} value={lvl}>
                                {lvl}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Prerequisite
                          <select
                            aria-label={`Prerequisite for ${r.title}`}
                            value={r.prerequisite ?? ''}
                            onChange={(e) =>
                              edit(r.key, { prerequisite: e.target.value || '' })
                            }
                          >
                            <option value="">None</option>
                            {activeSkills.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.title}
                              </option>
                            ))}
                            {rows
                              .filter((x) => x.key !== r.key && x.id && x.keep && !x.link)
                              .map((x) => (
                                <option key={x.id} value={x.id}>
                                  {x.title} (new in this review)
                                </option>
                              ))}
                          </select>
                        </label>
                        {sectionRows.some((x) => x.key !== r.key && !x.link && x.keep) && (
                          <label>
                            Merge into
                            <select
                              aria-label={`Merge ${r.title}`}
                              value=""
                              onChange={(e) => {
                                const other = sectionRows.find((x) => x.key === e.target.value)
                                if (other) mergeInto(r, other)
                              }}
                            >
                              <option value="">Choose another suggestion</option>
                              {sectionRows
                                .filter((x) => x.key !== r.key && !x.link && x.keep)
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
              )
            })}

            {canAddManual && (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                const form = e.currentTarget
                const title = String(new FormData(form).get('skill')).trim()
                if (title) {
                  setRows((prev) => [
                    ...prev,
                    {
                      title,
                      section: topic.id,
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
                aria-label={`Missing skill for ${topic.title}`}
                placeholder="Add a missing skill…"
              />
              <button type="submit">Add</button>
            </form>
            )}
          </div>
        )
      })}

      {peek && (
        <div
          id="skill-review-peek"
          className="skillReviewPeek"
          role="region"
          aria-label={`Page preview · p. ${peek.page}`}
        >
          <div className="mapLine">
            <strong>
              {view.files.find((f) => f.id === peek.file)?.name ?? 'Source'} · p. {peek.page}
            </strong>
            <div className="row">
              <button type="button" onClick={() => open(peek.file, peek.page)}>
                Open full page
              </button>
              <button type="button" onClick={() => setPeek(undefined)}>
                Close preview
              </button>
            </div>
          </div>
          {peek.loading ? (
            <p className="courseMuted">Loading page text…</p>
          ) : peek.error ? (
            <p role="alert">{peek.error}</p>
          ) : peek.markdown || peek.text ? (
            <div className="skillReviewPeekBody">
              <Prose text={peek.markdown || peek.text || ''} />
            </div>
          ) : (
            <p className="courseMuted">No readable text is stored for this page yet.</p>
          )}
        </div>
      )}

      {conflicts.size > 0 && <p role="alert">Rename or uncheck duplicate skill titles.</p>}
      {invalidField && (
        <p role="alert">Keep each title, action and criterion between 1 and 200 characters.</p>
      )}
      {invalidPrerequisite && (
        <p role="alert">
          Choose a prerequisite that is kept in this review or already exists in the course.
        </p>
      )}

      <footer className="row skillReviewFooter">
        {confirmDiscard ? (
          <>
            <button type="button" onClick={() => setConfirmDiscard(false)}>
              Keep review
            </button>
            <button type="button" disabled={busy} onClick={handleDismiss}>
              Discard suggestions
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled={busy} onClick={() => setConfirmDiscard(true)}>
              Discard
            </button>
            <button
              type="button"
              className="primary"
              disabled={
                busy || !!conflicts.size || invalidField || invalidPrerequisite
              }
              onClick={() => handleAccept(false)}
            >
              {kept.length
                ? `Accept ${kept.length} skill${kept.length === 1 ? '' : 's'}`
                : 'Save scan without skills'}
            </button>
            {acceptAndStudy && (
              <button
                type="button"
                disabled={
                  busy ||
                  !kept.length ||
                  !!conflicts.size ||
                  invalidField ||
                  invalidPrerequisite
                }
                onClick={() => handleAccept(true)}
              >
                Accept &amp; start studying
              </button>
            )}
            {retryFailed && failedIds.length > 0 && (
              <button
                type="button"
                disabled={
                  busy || !!conflicts.size || invalidField || invalidPrerequisite
                }
                onClick={handleRetryFailed}
              >
                Retry failed sections
              </button>
            )}
          </>
        )}
      </footer>
    </div>
  )
}
