import { useEffect, useMemo, useState } from 'react'
import { statementDemand, statementPrompt } from '../shared/statement.ts'
import type { TargetKind } from '../shared/evidence.ts'
import { targetKinds } from '../shared/evidence.ts'
import {
  kindMeta,
  matchesReadinessFilter,
  type CoverageCounts,
  type CourseOutcomes,
  type CourseReadiness,
  type KindReadiness,
  type OutcomeEvidence,
  type ReadinessFilter,
  type SectionReadiness,
  type TargetReadiness,
} from '../shared/readiness.ts'
import type { CardOffer } from '../shared/chat.ts'
import { api } from './api.ts'

const theoryKinds: TargetKind[] = ['definition', 'theorem', 'proof', 'connection']
const computationKinds: TargetKind[] = ['procedure', 'problem_family']
const matrixKinds: TargetKind[] = [...theoryKinds, ...computationKinds]

const filterLabels: { id: ReadinessFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'theory', label: 'Theory' },
  { id: 'computation', label: 'Computation' },
  { id: 'due', label: 'Due' },
  { id: 'needs-exam', label: 'Needs Exam-Level' },
  { id: 'weak', label: 'Weak' },
]

const difficultyShort: Record<string, string> = {
  foundational: 'Found.',
  standard: 'Std',
  exam: 'Exam',
  variation: 'Var',
}

function emptyCounts(): CoverageCounts {
  return {
    unknown: 0,
    weak: 0,
    lower: 0,
    once: 0,
    delayed: 0,
    overdue: 0,
    due: 0,
    unknownDifficulty: 0,
    ready: 0,
    total: 0,
    latest: 0,
  }
}

function addTargetCounts(counts: CoverageCounts, target: TargetReadiness) {
  const band = target.readiness?.band ?? 'unknown'
  counts.total++
  counts[band]++
  if (target.schedule.due) counts.due++
  if (!target.readiness || target.readiness.unknownDifficulty) counts.unknownDifficulty++
  if (target.readiness?.overdue) counts.overdue++
  else if (band === 'delayed') counts.ready++
  counts.latest = Math.max(counts.latest, target.readiness?.asOf ?? 0)
}

function summarize(targets: TargetReadiness[]) {
  const counts = emptyCounts()
  const theory = emptyCounts()
  const computation = emptyCounts()
  for (const target of targets) {
    addTargetCounts(counts, target)
    addTargetCounts(target.bucket === 'theory' ? theory : computation, target)
  }
  let imbalance: CourseReadiness['imbalance'] = null
  if (theory.total && computation.total) {
    const tRate = theory.ready / theory.total
    const cRate = computation.ready / computation.total
    if (tRate >= 0.5 && cRate === 0) imbalance = 'computation'
    else if (cRate >= 0.5 && tRate === 0) imbalance = 'theory'
  }
  const byKind = {} as Record<TargetKind, KindReadiness>
  for (const kind of targetKinds) {
    const kindTargets = targets.filter((target) => target.kind === kind)
    const kc = emptyCounts()
    for (const target of kindTargets) addTargetCounts(kc, target)
    const failures = new Map<string, number>()
    for (const target of kindTargets) {
      if (target.schedule.lastFailureMode && target.readinessLevel === 1)
        failures.set(
          target.schedule.lastFailureMode,
          (failures.get(target.schedule.lastFailureMode) ?? 0) + 1,
        )
    }
    const topFailureMode =
      [...failures.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ??
      null
    byKind[kind] = {
      kind,
      label: kindMeta[kind].label,
      short: kindMeta[kind].short,
      bucket: kindMeta[kind].bucket,
      total: kc.total,
      ready: kc.ready,
      examReady: kc.ready,
      standardOnly: kc.lower,
      weak: kc.weak,
      untested: kc.unknown,
      once: kc.once,
      delayed: kc.delayed,
      due: kc.due,
      overdue: kc.overdue,
      topFailureMode,
    }
  }
  return { counts, theory, computation, imbalance, byKind }
}

function sectionTargets(section: SectionReadiness) {
  return section.subsections.flatMap((subsection) => subsection.targets)
}

function sectionView(section: SectionReadiness, filter: ReadinessFilter) {
  if (filter === 'all') {
    const targets = sectionTargets(section)
    return {
      targets,
      counts: section.counts,
      theory: section.theory,
      computation: section.computation,
      imbalance: section.imbalance,
      byKind: section.byKind,
    }
  }
  const targets = sectionTargets(section).filter((target) =>
    matchesReadinessFilter(target, filter),
  )
  return { targets, ...summarize(targets) }
}

function filterCount(targets: TargetReadiness[], filter: ReadinessFilter) {
  return targets.filter((target) => matchesReadinessFilter(target, filter)).length
}

function ReadinessBar({ counts, thin = false }: { counts: CoverageCounts; thin?: boolean }) {
  const segments = [
    { key: 'ready', n: counts.ready },
    { key: 'once', n: counts.once + Math.max(0, counts.delayed - counts.ready) },
    { key: 'lower', n: counts.lower },
    { key: 'weak', n: counts.weak },
    { key: 'unknown', n: counts.unknown },
  ]
  return (
    <div
      className={`readinessBar${thin ? ' thin' : ''}`}
      role="img"
      aria-label={`Delayed exam-ready ${counts.ready} of ${counts.total}; exam-level once ${counts.once}; standard or foundational ${counts.lower}; weak ${counts.weak}; untested ${counts.unknown}; due ${counts.due}; overdue ${counts.overdue}`}
    >
      {counts.total > 0 &&
        segments.map((segment) =>
          segment.n > 0 ? (
            <span
              key={segment.key}
              className={`readinessSeg seg-${segment.key}`}
              style={{ flexGrow: segment.n }}
            />
          ) : null,
        )}
    </div>
  )
}

function dueText(target: TargetReadiness) {
  if (target.schedule.readiness?.overdue) return 'Overdue'
  if (target.schedule.due) return `Due ${target.schedule.dueKey ?? 'today'}`
  return 'Not due'
}

function tileLabel(target: TargetReadiness) {
  const meta = kindMeta[target.kind]
  return `${target.section} · ${meta.label}: ${target.title} · ${target.readinessLabel}${target.schedule.lastFailureMode ? ` · ${target.schedule.lastFailureMode}` : ''} · ${dueText(target)}`
}

function evidenceLabel(item: OutcomeEvidence) {
  return `${item.date} · ${item.outcome}/${item.help}${item.level ? ` · ${item.level}` : ''}${item.failureMode ? ` · ${item.failureMode}` : ''}`
}

function OpportunityEvidence({
  item,
  openBlock,
}: {
  item: OutcomeEvidence
  openBlock?: (blockId: string) => void
}) {
  return (
    <button
      type="button"
      className="outcomeEvidenceBtn"
      disabled={!openBlock}
      title={item.task}
      onClick={() => openBlock?.(item.blockId)}
    >
      {item.blockTitle || 'Open original attempt'} · {evidenceLabel(item)}
    </button>
  )
}

function OutcomesPanel({
  outcomes,
  openBlock,
}: {
  outcomes: CourseOutcomes
  openBlock?: (blockId: string) => void
}) {
  const { retention, recovery, recurringFailures, observationWindow, calibration } = outcomes
  const retentionRate =
    retention.denominator > 0 && retention.rate !== null
      ? `${Math.round(retention.rate * 100)}%`
      : 'Insufficient data'
  const recoveryRate =
    recovery.denominator > 0 && recovery.rate !== null
      ? `${Math.round(recovery.rate * 100)}%`
      : 'Insufficient data'
  const fromDate = observationWindow.from
    ? new Date(observationWindow.from).toLocaleDateString('en-CA')
    : 'none'
  const toDate = observationWindow.to
    ? new Date(observationWindow.to).toLocaleDateString('en-CA')
    : 'none'
  return (
    <section className="readinessOutcomes" aria-label="Learning outcomes">
      <div className="row between">
        <h3>Learning outcomes</h3>
        <small className="mono">
          Comparable opportunities only · evidence {fromDate} – {toDate} · as of{' '}
          {observationWindow.today}
        </small>
      </div>
      <p className="readinessNote">
        Outcomes use recorded evidence, not chat volume. Sample size is shown before any rate;
        a missing follow-up is not a failure.
      </p>
      <div className="outcomeGrid">
        <article className="outcomeCard" aria-label="7-day retention">
          <h4>7-day retention</h4>
          <div className="outcomeBig">
            <strong>
              {retention.denominator > 0
                ? `${retention.numerator}/${retention.denominator}`
                : 'No follow-ups yet'}
            </strong>
            <span className="mono">{retentionRate}</span>
          </div>
          <p className="mono outcomeSample">
            Sample size n = {retention.sampleSize} comparable follow-up{' '}
            {retention.sampleSize === 1 ? 'check' : 'checks'}
            {retention.denominator > 0 && retention.denominator < 5 ? ' · small sample' : ''}
          </p>
          <p className="outcomeRule">{retention.rule}</p>
          <dl className="outcomeStats">
            <div>
              <dt>Observation window</dt>
              <dd>
                {retention.window.fromDays}–{retention.window.toDays} days after an independent
                pass
              </dd>
            </div>
            <div>
              <dt>Failed check</dt>
              <dd>{retention.failed}</dd>
            </div>
            <div>
              <dt>Absent checks (window closed)</dt>
              <dd>{retention.missing}</dd>
            </div>
            <div>
              <dt>Windows still open</dt>
              <dd>{retention.pending}</dd>
            </div>
          </dl>
          <details>
            <summary>Evidence ({retention.opportunities.length} opportunities)</summary>
            {retention.opportunities.length === 0 ? (
              <p>No eligible independent successes recorded yet.</p>
            ) : (
              <ul className="outcomeEvidenceList">
                {retention.opportunities.map((item, index) => (
                  <li key={`${item.targetId}:${item.success.attemptId}:${index}`}>
                    <strong>{item.targetTitle}</strong>{' '}
                    <span className="mono">
                      {item.status === 'passed'
                        ? 'Passed first check'
                        : item.status === 'failed'
                          ? 'First check not independent'
                          : item.status === 'missing-follow-up'
                            ? 'No follow-up in window'
                            : 'Window still open'}
                    </span>
                    <div>
                      Success: <OpportunityEvidence item={item.success} openBlock={openBlock} />
                    </div>
                    {item.followUp ? (
                      <div>
                        Follow-up (+{item.followUp.days}d):{' '}
                        <OpportunityEvidence item={item.followUp} openBlock={openBlock} />
                      </div>
                    ) : (
                      <div className="mono">
                        Window ends {item.windowEndDay}; no fresh comparable check 7–14 days later.
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </details>
        </article>

        <article className="outcomeCard" aria-label="Recovery after assisted work">
          <h4>Recovery after assisted work</h4>
          <div className="outcomeBig">
            <strong>
              {recovery.denominator > 0
                ? `${recovery.numerator}/${recovery.denominator}`
                : 'No follow-ups yet'}
            </strong>
            <span className="mono">{recoveryRate} independent</span>
          </div>
          <p className="mono outcomeSample">
            Sample size n = {recovery.sampleSize} next fresh comparable check
            {recovery.sampleSize === 1 ? '' : 's'}
            {recovery.denominator > 0 && recovery.denominator < 5 ? ' · small sample' : ''}
          </p>
          <p className="outcomeRule">{recovery.rule}</p>
          <dl className="outcomeStats">
            <div>
              <dt>Observation window</dt>
              <dd>Next fresh comparable check on a later study day</dd>
            </div>
            <div>
              <dt>Independent recovery</dt>
              <dd>{recovery.independentRecovered}</dd>
            </div>
            <div>
              <dt>Assisted recovery</dt>
              <dd>{recovery.assistedRecovered}</dd>
            </div>
            <div>
              <dt>Not recovered</dt>
              <dd>{recovery.notRecovered}</dd>
            </div>
            <div>
              <dt>Absent follow-ups</dt>
              <dd>{recovery.missing}</dd>
            </div>
            <div>
              <dt>Still open</dt>
              <dd>{recovery.pending}</dd>
            </div>
          </dl>
          <details>
            <summary>Evidence ({recovery.opportunities.length} opportunities)</summary>
            {recovery.opportunities.length === 0 ? (
              <p>No assisted work recorded yet.</p>
            ) : (
              <ul className="outcomeEvidenceList">
                {recovery.opportunities.map((item, index) => (
                  <li key={`${item.targetId}:${item.source.attemptId}:${index}`}>
                    <strong>{item.targetTitle}</strong>{' '}
                    <span className="mono">
                      {item.status === 'independent'
                        ? 'Recovered independently'
                        : item.status === 'assisted'
                          ? 'Recovered with assistance'
                          : item.status === 'not-recovered'
                            ? 'Not recovered'
                            : item.status === 'pending-window'
                              ? 'Follow-up still open'
                              : 'No later follow-up'}
                    </span>
                    <div>
                      Assisted work: <OpportunityEvidence item={item.source} openBlock={openBlock} />
                    </div>
                    {item.followUp ? (
                      <div>
                        Delayed check (+{item.followUp.days}d):{' '}
                        <OpportunityEvidence item={item.followUp} openBlock={openBlock} />
                      </div>
                    ) : (
                      <div className="mono">
                        No fresh comparable check on a later study day yet.
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </details>
        </article>

        <article className="outcomeCard" aria-label="Recurring failure modes">
          <h4>Recurring failure modes</h4>
          {recurringFailures.length === 0 ? (
            <p className="outcomeRule">
              No repeated effective failure mode on different tasks after intervention yet.
              Nothing is inferred from a single miss.
            </p>
          ) : (
            <ul className="recurringList">
              {recurringFailures.map((mode) => (
                <li key={mode.mode}>
                  <div className="row between">
                    <code className="failureTag">{mode.mode}</code>
                    <span className="mono">
                      {mode.taskCount} different tasks · {mode.repeatedFailures} after intervention
                      · {mode.targetCount} target{mode.targetCount === 1 ? '' : 's'}
                    </span>
                  </div>
                  <ul className="outcomeEvidenceList">
                    {mode.evidence.map((item, index) => (
                      <li key={`${item.targetId}:${item.attemptId}:${index}`}>
                        <strong>{item.targetTitle}</strong>{' '}
                        <OpportunityEvidence item={item} openBlock={openBlock} />
                        <div className="mono">
                          {item.afterIntervention && item.intervention
                            ? `After intervention: ${item.intervention.type === 'lesson' ? `lesson “${item.intervention.blockTitle}”` : `observation ${item.intervention.outcome}/${item.intervention.help}`} (${item.intervention.date})`
                            : 'Earlier failure evidence'}
                        </div>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </article>
      </div>
      <section className="outcomeCard calibration" aria-label="Timed assessment calibration">
        <h4>Pre-sitting vs timed outcomes</h4>
        <p className="outcomeRule">
          Insufficient data — {calibration.note} Predictions are never reconstructed from
          post-quiz state.
        </p>
      </section>
    </section>
  )
}

export function CourseReadinessView({
  courseId,
  fail,
  openViewer,
  openBlock,
  startCard,
  onExtract,
  onOpenCalendar,
  onTodayChange,
}: {
  courseId: string
  fail: (s: string) => void
  openViewer: (fileId: string, page: number) => void
  openBlock?: (blockId: string) => void
  startCard?: (offer: CardOffer) => Promise<boolean>
  onExtract?: (next:string,id?:string) => void
  onOpenCalendar?: () => void
  onTodayChange?: () => void
}) {
  const [data, setData] = useState<CourseReadiness | null>(null)
  const [filter, setFilter] = useState<ReadinessFilter>('all')
  const [heatmapMode, setHeatmapMode] = useState<'tiles' | 'matrix'>('tiles')
  const [selected, setSelected] = useState('')
  const [detail, setDetail] = useState<'subsection' | 'kind'>('subsection')
  const [expandedSubs, setExpandedSubs] = useState<Record<string, boolean>>({})
  const [expandedTarget, setExpandedTarget] = useState<string | null>(null)
  const [highlightKind, setHighlightKind] = useState<TargetKind | null>(null)
  const [openKinds, setOpenKinds] = useState<Record<string, boolean>>({})
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState('')
  const [manualOpen, setManualOpen] = useState(false)
  const [manualTitle, setManualTitle] = useState('')
  const [level,setLevel]=useState('standard')
  const [action,setAction]=useState('')
  const [criterion,setCriterion]=useState('')
  const [manualKind, setManualKind] = useState<TargetKind>('definition')
  const [manualSection, setManualSection] = useState('')
  const [sectionId, setSectionId] = useState('')
  const [manualSubsection, setManualSubsection] = useState('')
  const [manualSortOrder, setManualSortOrder] = useState('')

  async function refresh() {
    try {
      const next = (await api(`courses/${encodeURIComponent(courseId)}/readiness`)) as CourseReadiness
      setData(next)
    } catch {
      fail('Could not load course readiness.')
    }
  }

  useEffect(() => {
    let live = true
    setData(null)
    setFilter('all')
    setExpandedTarget(null)
    setNotice('')
    void api(`courses/${encodeURIComponent(courseId)}/readiness`)
      .then((next) => {
        if (live) setData(next as CourseReadiness)
      })
      .catch(() => {
        if (live) fail('Could not load course readiness.')
      })
    return () => {
      live = false
    }
  }, [courseId, fail])

  useEffect(() => {
    if (!data) return
    if (!data.sections.some((section) => section.section === selected)) {
      setSelected(data.sections[0]?.section ?? '')
    }
  }, [data, selected])

  const selectedSection = data
    ? data.sections.find((section) => section.section === selected) ?? data.sections[0]
    : undefined

  useEffect(() => {
    if (!selectedSection) return
    const needsAttention = selectedSection.subsections.find((subsection) =>
      subsection.targets.some((target) => target.schedule.due || target.readinessLevel === 1),
    )
    const notFullyReady = selectedSection.subsections.find(
      (subsection) =>
        !subsection.targets.every(
          (target) => target.readiness?.band === 'delayed' && !target.readiness.overdue,
        ),
    )
    const first = needsAttention ?? notFullyReady
    if (first)
      setExpandedSubs((prev) => ({
        ...prev,
        [`${selectedSection.section}::${first.subsection}`]: true,
      }))
  }, [selectedSection?.section])

  const visible = useMemo(() => {
    if (!data) return []
    return data.sections.flatMap(sectionTargets)
  }, [data])

  const filterTotals = useMemo(() => {
    const totals = {} as Record<ReadinessFilter, number>
    for (const option of filterLabels) totals[option.id] = filterCount(visible, option.id)
    return totals
  }, [visible])

  if (!data) return <section aria-label="Course readiness"><p>Loading readiness…</p></section>

  function startWith(offer: CardOffer, label: string) {
    if (!startCard) return
    setBusy(label)
    setNotice('')
    void startCard(offer)
      .then((ok) => {
        if (ok) setNotice('Study card started. Your saved draft stays with the previous block.')
        else fail('Could not start the study card.')
      })
      .catch(() => fail('Could not start the study card.'))
      .finally(() => setBusy(''))
  }

  function practiceTargets(targets: TargetReadiness[], label: string) {
    if (!targets.length) return
    startWith(
      {
        type: 'study-card',
        kind: 'lesson',
        topic: `Practice: ${label}`.slice(0, 200),
        brief: `Guide practice of ${targets[0].title} with a fresh example. This lesson is ungraded.`,
        courseId,
        targetIds: [targets[0].id],
      },
      `practice:${label}`,
    )
  }

  function recallTargets(targets: TargetReadiness[], label: string) {
    const pool = targets
      .filter((target) => statementDemand(target.kind,target.action,target.countsWhen))
      .slice(0, 3)
    if (!pool.length) return
    startWith(
      {
        type: 'study-card',
        kind: 'check',
        topic: statementPrompt(pool.map(t=>t.title)),
        courseId,
        targetIds: pool.map((target) => target.id),
      },
      `recall:${label}`,
    )
  }

  function scrollToTarget(id: string) {
    window.setTimeout(() => {
      document.getElementById(`rt-${id}`)?.scrollIntoView({ block: 'center' })
      document
        .querySelector<HTMLButtonElement>(`#rt-${id} .targetDisclosure`)
        ?.focus({ preventScroll: true })
    }, 0)
  }

  function openTarget(section: SectionReadiness, target: TargetReadiness) {
    if (!matchesReadinessFilter(target, filter)) setFilter('all')
    setSelected(section.section)
    setDetail('subsection')
    setExpandedSubs((prev) => ({
      ...prev,
      [`${section.section}::${target.subsection}`]: true,
    }))
    setExpandedTarget(target.id)
    scrollToTarget(target.id)
  }

  function jumpToTarget(targetId: string) {
    for (const section of data!.sections) {
      const target = sectionTargets(section).find((item) => item.id === targetId)
      if (target) {
        openTarget(section, target)
        return
      }
    }
  }

  function handleFilterKeys(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key))
      return
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (index < 0) return
    event.preventDefault()
    let next = index
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
      next = (index - 1 + buttons.length) % buttons.length
    else if (event.key === 'ArrowRight' || event.key === 'ArrowDown')
      next = (index + 1) % buttons.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = buttons.length - 1
    buttons[next].focus()
    buttons[next].click()
  }

  function handleTargetKeys(event: React.KeyboardEvent<HTMLUListElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Escape'].includes(event.key)) return
    if (event.key === 'Escape') {
      setExpandedTarget(null)
      return
    }
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.targetDisclosure')]
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (index < 0) return
    event.preventDefault()
    const next = event.key === 'ArrowDown' ? index + 1 : index - 1
    if (next >= 0 && next < buttons.length) buttons[next].focus()
  }

  async function planTarget(target: TargetReadiness) {
    setBusy(`plan:${target.id}`)
    setNotice('')
    try {
      await api('today', {
        action: 'add',
        targetId: target.id,
        reason: 'Added from readiness',
      })
      setNotice(`Added “${target.title}” to Today.`)
      onTodayChange?.()
    } catch {
      fail('Could not add that target to Today.')
    } finally {
      setBusy('')
    }
  }

  async function excludeTarget(targetId: string, excluded: boolean) {
    setBusy(`exclude:${targetId}`)
    setNotice('')
    try {
      await api(`targets/${encodeURIComponent(targetId)}/exclude`, { excluded })
      await refresh()
      setNotice(excluded ? 'Target excluded from counts and practice pools.' : 'Target restored to counts.')
    } catch {
      fail('Could not update target exclusion.')
    } finally {
      setBusy('')
    }
  }

  async function addManualTarget() {
    if (!manualTitle.trim() || !(sectionId || manualSection.trim())) return
    setBusy('manual')
    setNotice('')
    try {
      const sort = manualSortOrder.trim() ? Number(manualSortOrder) : undefined
      if (sort !== undefined && !Number.isSafeInteger(sort)) throw Error()
      await api('targets', {
        courseId,
        kind: manualKind,
        title: manualTitle.trim(),
        level,action:action.trim()||manualTitle.trim(),
        countsWhen:criterion.trim()||defaultCriterion(manualKind),
        ...(sectionId ? { sectionId } : { section: manualSection.trim() }),
        ...(manualSubsection.trim() ? { subsection: manualSubsection.trim() } : {}),
        ...(sort !== undefined ? { sortOrder: sort } : {}),
      })
      setManualTitle('')
      setAction('');setCriterion('');setLevel('standard')
      setManualSubsection('')
      setManualSortOrder('')
      setManualOpen(false)
      await refresh()
      setNotice('Skill added.')
    } catch {
      fail('Could not add that skill. Check the title, section and sort order.')
    } finally {
      setBusy('')
    }
  }

  const gaps=data.gaps
  const mappingAction=onExtract&&gaps&&(!data.total||gaps.sections.length>0||gaps.uncertain>0||gaps.next==='Resume review')&&<button type="button" className="primary" onClick={()=>onExtract(gaps.next)}>{gaps.next === 'Detail a section' ? 'Map skills' : gaps.next}</button>
  const scopeNote=!data.total&&gaps&&<div className="readinessNote">
    {gaps.known?'Confirmed course boundaries':'Course boundaries unknown'} · {gaps.included} included · {gaps.mapped} mapped · {gaps.partial} partial · {gaps.uncertain} uncertain sections.
    {!!gaps.sections?.length && <><h4>Start mapping</h4>{gaps.sections.slice(0,4).map(t=><div className="readinessActions" key={t.id}><span>{t.title}</span><button onClick={()=>onExtract?.(gaps.next,t.id)}>{t.stale?'Review changed source':t.source?'Map skills':'Add skill or link pages'}</button></div>)}
    {gaps.sections.length>4 && <details><summary>Show all {gaps.sections.length} incomplete sections</summary>{gaps.sections.map(t=><button key={t.id} onClick={()=>onExtract?.(gaps.next,t.id)}>{t.title}</button>)}</details>}</>}
    {data.total > 0 && mappingAction}
  </div>
  if (data.total === 0) {
    return (
      <section aria-label="Course readiness" className="readiness">
        <div className="readinessEmpty">
          <h3>No skills mapped for this course yet</h3>
          <p className="readinessNote">{data.disclaimer}</p>
          {data.excluded > 0 && (
            <p className="readinessNote">
              {data.excluded} excluded {data.excluded === 1 ? 'skill is' : 'skills are'} not
              counted.{' '}
              {data.excludedTargets.map((target) => target.title).join(', ')}
            </p>
          )}
          {scopeNote}
          <div className="readinessActions">
            {mappingAction}
            <button type="button" onClick={() => setManualOpen((value) => !value)}>
              + Add skill manually
            </button>
          </div>
          {manualOpen && manualForm()}
        </div>
        {data.excluded > 0 && (
          <div className="excludedList">
            {data.excludedTargets.map((target) => (
              <button
                key={target.id}
                type="button"
                disabled={busy === `exclude:${target.id}`}
                onClick={() => void excludeTarget(target.id, false)}
              >
                Restore exclusion: {target.title}
              </button>
            ))}
          </div>
        )}
      </section>
    )
  }

  const selectedView = selectedSection ? sectionView(selectedSection, filter) : null
  const detailTargets = selectedView?.targets ?? []
  const weakPool = detailTargets.filter(
    (target) =>
      target.readinessLevel === 1 ||
      target.schedule.due ||
      target.schedule.readiness?.overdue === true,
  )
  const recallPool = (() => {
    const defs = detailTargets.filter(t => statementDemand(t.kind,t.action,t.countsWhen))
    const priority = defs.filter(
      (target) =>
        target.schedule.due ||
        target.schedule.readiness?.overdue === true ||
        target.readinessLevel === 1,
    )
    return (priority.length ? priority : defs).slice(0, 3)
  })()

  function manualForm() {
    return (
      <form
        className="readinessManualForm"
        onSubmit={(event) => {
          event.preventDefault()
          void addManualTarget()
        }}
      >
        <label>
          Title
          <input
            value={manualTitle}
            maxLength={200}
            required
            onChange={(event) => setManualTitle(event.target.value)}
          />
        </label>
        <label>
          Kind
          <select
            value={manualKind}
            onChange={(event) => setManualKind(event.target.value as TargetKind)}
          >
            {targetKinds.map((kind) => (
              <option key={kind} value={kind}>
                {kindMeta[kind].label} · {kindMeta[kind].bucket}
              </option>
            ))}
          </select>
        </label>
        <label>Level<select value={level} onChange={e=>setLevel(e.target.value)}>{skillLevels.map(l=><option key={l}>{l}</option>)}</select></label>
        <label>Action<input value={action} maxLength={200} onChange={e=>setAction(e.target.value)}/></label>
        <label>Counts when<input value={criterion} placeholder={defaultCriterion(manualKind)} maxLength={200} onChange={e=>setCriterion(e.target.value)}/></label>
        {!!data?.sectionOptions?.length && <label>Existing section
          <select value={sectionId} onChange={e=>setSectionId(e.target.value)}>
            <option value="">Enter a new section</option>
            {data.sectionOptions.map((s,i)=><option key={s.id} value={s.id}>{i+1}. {s.label}</option>)}
          </select>
        </label>}
        {!sectionId && <label>
          Chapter / section
          <input
            value={manualSection}
            maxLength={200}
            required
            onChange={(event) => setManualSection(event.target.value)}
          />
        </label>}
        <label>
          Subsection
          <input
            value={manualSubsection}
            maxLength={200}
            placeholder="General"
            onChange={(event) => setManualSubsection(event.target.value)}
          />
        </label>
        <label>
          Sort order
          <input
            type="number"
            value={manualSortOrder}
            onChange={(event) => setManualSortOrder(event.target.value)}
          />
        </label>
        <button disabled={busy === 'manual' || !manualTitle.trim() || !(sectionId || manualSection.trim())}>
          Add skill
        </button>
      </form>
    )
  }

  function renderTargetRow(target: TargetReadiness) {
    const meta = kindMeta[target.kind]
    const open = expandedTarget === target.id
    return (
      <li
        key={target.id}
        id={`rt-${target.id}`}
        data-target-row
        className={`readinessTarget level-${target.readinessLevel}${open ? ' expanded' : ''}`}
      >
        <div className="targetRowMain">
          <button
            type="button"
            className="targetDisclosure"
            aria-expanded={open}
            aria-label={`${target.title} · ${target.readinessLabel} · ${dueText(target)}`}
            onClick={() => setExpandedTarget(open ? null : target.id)}
          >
            <span className="kindBadge" title={meta.label}>
              {meta.short}
            </span>
            <span className="targetTitle">{target.title}</span>
            <span className={`levelPill level-${target.readinessLevel}`}>
              {target.readinessLabel}
            </span>
            {target.maxIndependentDifficulty && (
              <span className="diffBadge">
                {difficultyShort[target.maxIndependentDifficulty] ??
                  target.maxIndependentDifficulty}
              </span>
            )}
            {target.schedule.due && (
              <span className="dueBadge">Due {target.schedule.dueKey ?? 'today'}</span>
            )}
            {target.schedule.readiness?.overdue && <span className="overdueBadge">Overdue</span>}
            {target.schedule.lastFailureMode && (
              <code className="failureTag">{target.schedule.lastFailureMode}</code>
            )}
          </button>
          <div className="targetActions">
            {statementDemand(target.kind,target.action,target.countsWhen) && (
              <button
                type="button"
                disabled={!startCard || !!busy}
                title={
                  !startCard
                    ? 'Return to the main chat to start a recall check.'
                    : `Recall ${target.title}`
                }
                onClick={() => recallTargets([target], target.title)}
              >
                Recall
              </button>
            )}
            <button
              type="button"
              disabled={!startCard || !!busy}
              title={
                !startCard
                  ? 'Return to the main chat to start practice.'
                  : `Practice ${target.title}`
              }
              onClick={() => practiceTargets([target], target.title)}
            >
              Practice
            </button>
            <button
              type="button"
              disabled={!!busy}
              title={`Add ${target.title} to Today`}
              onClick={() => void planTarget(target)}
            >
              + Plan
            </button>
          </div>
        </div>
        {open && (
          <div className="targetDetails">
            <div className="targetRubric">
              <strong>Counts when:</strong> {target.countsWhen}
              <br />
              <small>{target.action}</small>
            </div>
            <div className="targetMetaRow">
              {target.source ? (
                <button
                  type="button"
                  className="sourceChip"
                  onClick={() => openViewer(target.source!.fileId, target.source!.page)}
                >
                  {target.source.name} · p.{target.source.page}
                </button>
              ) : (
                <span className="mono">No source page</span>
              )}
              <span className="mono">
                Band: {target.readiness?.band ?? 'unknown'}
                {target.readiness?.unknownDifficulty ? ' · difficulty unknown' : ''}
              </span>
              {target.schedule.dueKey && (
                <span className="mono">Next check: {target.schedule.dueKey}</span>
              )}
              {target.maxIndependentDifficulty && (
                <span className="mono">Highest passed: {target.maxIndependentDifficulty}</span>
              )}
            </div>
            {target.readiness && (
              <details className="levelEvidence readinessEvidence">
                <summary>
                  Exam evidence · {target.readiness.band}
                  {target.readiness.overdue ? ' · overdue' : ''}
                </summary>
                <ul>
                  {(
                    [
                      ['current', 'Supported level'],
                      ['peak', 'Historical peak'],
                      ['lastExam', 'Last exam pass'],
                      ['lastDelayedExam', 'Last delayed exam pass'],
                    ] as const
                  ).map(([key, label]) => {
                    const proof = target.readiness?.[key]
                    return (
                      <li key={key}>
                        {label}:{' '}
                        {proof ? (
                          <button
                            type="button"
                            className="sourceChip"
                            onClick={() => openViewer(proof.file, proof.page)}
                          >
                            {proof.level} · {new Date(proof.at).toLocaleDateString('en-CA')} ·
                            p.{proof.page}
                          </button>
                        ) : (
                          'none'
                        )}
                      </li>
                    )
                  })}
                </ul>
              </details>
            )}
            {target.prerequisites.length > 0 && (
              <div className="prereqRow">
                <strong>Prerequisites:</strong>
                {target.prerequisites.map((prereq) => {
                  const inCourse = data!.sections.some((section) =>
                    sectionTargets(section).some((item) => item.id === prereq.id),
                  )
                  const mark =
                    prereq.band === 'weak' || ['missed', 'assisted'].includes(prereq.status)
                      ? '!'
                      : ['delayed', 'once', 'lower'].includes(prereq.band) ||
                          prereq.status === 'independent'
                        ? '✓'
                        : '○'
                  return (
                    <button
                      key={prereq.id}
                      type="button"
                      className={`prereqChip band-${prereq.band}`}
                      disabled={!inCourse}
                      title={
                        inCourse
                          ? `Jump to ${kindMeta[prereq.kind].label}: ${prereq.title}`
                          : 'Prerequisite is outside this course view'
                      }
                      onClick={() => jumpToTarget(prereq.id)}
                    >
                      {mark} {kindMeta[prereq.kind].short} {prereq.title} · {prereq.status}
                      {prereq.due ? ' · due' : ''}
                    </button>
                  )
                })}
              </div>
            )}
            <div className="recentAttempts">
              <strong>Recent attempts</strong>
              {target.attempts.length === 0 ? (
                <small>No graded attempts yet.</small>
              ) : (
                <ol>
                  {target.attempts.map((attempt) => (
                    <li key={`${attempt.assessmentId}:${attempt.observationId}`}>
                      <span className="mono">{attempt.date}</span>{' '}
                      <span className={`outcomeTag outcome-${attempt.outcome}`}>
                        {attempt.outcome}/{attempt.help}
                      </span>{' '}
                      {attempt.failureMode && (
                        <code className="failureTag">{attempt.failureMode}</code>
                      )}{' '}
                      <button
                        type="button"
                        disabled={!openBlock}
                        onClick={() => openBlock?.(attempt.blockId)}
                      >
                        {attempt.blockTitle || 'Open attempt'}
                      </button>
                      <small> {attempt.reason}</small>
                    </li>
                  ))}
                </ol>
              )}
            </div>
            <button
              type="button"
              className="excludeTargetBtn"
              disabled={!!busy}
              onClick={() => void excludeTarget(target.id, true)}
            >
              Exclude from counts
            </button>
          </div>
        )}
      </li>
    )
  }

  return (
    <section aria-label="Course readiness" className="readiness">
      {!data.latest ? <div className="readinessEmpty"><h3>No independent checks yet</h3><p>Use Recall on a skill below to check it without notes.</p>{notice&&<p role="status">{notice}</p>}</div> : <section className="readinessSummary" aria-label="Delayed exam coverage">
        <div className="readinessSummaryLine mono">
          Exam-ready {data.ready}/{data.total} · Theory {data.theory.ready}/{data.theory.total} ·
          Comp {data.computation.ready}/{data.computation.total} · Due {data.due}
        </div>
        <strong>Delayed exam coverage · {data.ready}/{data.total}</strong>
        <ReadinessBar counts={data} />
        <div className="readinessSummaryMeta">
          {data.imbalance && (
            <span className="imbalancePill">
              {data.imbalance === 'theory' ? 'Theory gap' : 'Computation gap'}
            </span>
          )}
          <span className="mono">
            Untested {data.unknown} · Weak {data.weak} · Std/Found. {data.lower} · Exam once{' '}
            {data.once} · Delayed {data.delayed} · Due {data.due} · Overdue {data.overdue} ·
            Difficulty unknown {data.unknownDifficulty}
          </span>
          {data.excluded > 0 && (
            <span className="mono excludedCount">
              Excluded {data.excluded} · not counted in totals
            </span>
          )}
        </div>
        <p className="readinessNote">
          {data.disclaimer} Latest evidence:{' '}
          {data.latest ? new Date(data.latest).toLocaleDateString('en-CA') : 'none'}.
        </p>
        {scopeNote}
        {notice && (
          <p className="readinessNotice" role="status">
            {notice}
          </p>
        )}
      </section>}

      {data.milestones.length > 0 && (
        <section className="readinessMilestones" aria-label="Milestone scope">
          <div className="row between">
            <h3>Upcoming milestone scope</h3>
            {onOpenCalendar && (
              <button type="button" onClick={onOpenCalendar}>
                Open calendar
              </button>
            )}
          </div>
          <ul>
            {data.milestones.map((milestone) => (
              <li key={`${milestone.date}:${milestone.title}`}>
                <strong>{milestone.title}</strong> · {milestone.kind} · {milestone.date} (
                {milestone.days}d){' '}
                {milestone.counts && milestone.theory && milestone.computation ? (
                  <span className="mono">
                    Exam-ready {milestone.counts.ready}/{milestone.counts.total} · Theory{' '}
                    {milestone.theory.ready}/{milestone.theory.total} · Comp{' '}
                    {milestone.computation.ready}/{milestone.computation.total}
                    {milestone.imbalance
                      ? ` · ${milestone.imbalance === 'theory' ? 'Theory gap' : 'Computation gap'}`
                      : ''}
                  </span>
                ) : (
                  <span className="mono">Scope unknown — confirm scope in Calendar</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <details className="readinessHeatmap" open={!!data.latest}>
        <summary>Preparedness heatmap</summary>
        <div className="heatmapToolbar">
          <div className="settingsTabs" role="group" aria-label="Heatmap mode">
            <button
              type="button"
              aria-pressed={heatmapMode === 'tiles'}
              onClick={() => setHeatmapMode('tiles')}
            >
              Skill Tiles
            </button>
            <button
              type="button"
              aria-pressed={heatmapMode === 'matrix'}
              onClick={() => setHeatmapMode('matrix')}
            >
              Type Matrix
            </button>
          </div>
          <div className="heatmapLegend" aria-label="Readiness legend">
            {([0, 1, 2, 3, 4] as const).map((level) => (
              <span key={level} className="legendItem">
                <span className={`skillTile level-${level}`} aria-hidden="true" />
                {['Untested', 'Weak', 'Std/Found.', 'Exam', 'Delayed'][level]}
              </span>
            ))}
            <span className="legendItem">
              <span className="skillTile level-0 due" aria-hidden="true" />
              Due
            </span>
          </div>
        </div>
        {heatmapMode === 'tiles' ? (
          <div className="skillTileGrid" aria-label="Skill Tiles heatmap">
            {data.sections.map((section, index) => {
              const targets = sectionView(section, filter).targets
              return (
                <div className="skillCluster" key={section.section}>
                  <div className="skillClusterTiles">
                    {targets.map((target) => (
                      <button
                        key={target.id}
                        type="button"
                        className={`skillTile level-${target.readinessLevel}${target.schedule.due ? ' due' : ''}`}
                        title={tileLabel(target)}
                        aria-label={tileLabel(target)}
                        onClick={() => openTarget(section, target)}
                      />
                    ))}
                    {targets.length === 0 && <span className="mono">No matching skills</span>}
                  </div>
                  <span className="mono skillClusterLabel" title={section.section}>
                    Ch {index + 1}
                  </span>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="typeMatrixWrap">
            <table className="typeMatrix" aria-label="Type Matrix heatmap">
              <thead>
                <tr>
                  <th rowSpan={2} scope="col">
                    Chapter
                  </th>
                  <th colSpan={theoryKinds.length} scope="colgroup">
                    Theory
                  </th>
                  <th colSpan={computationKinds.length} scope="colgroup">
                    Computation
                  </th>
                </tr>
                <tr>
                  {matrixKinds.map((kind) => (
                    <th key={kind} scope="col" title={kindMeta[kind].label}>
                      {kindMeta[kind].short}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.sections.map((section, index) => {
                  const view = sectionView(section, filter)
                  return (
                    <tr key={section.section}>
                      <th scope="row">
                        <span className="mono">Ch {index + 1}</span> {section.section}
                      </th>
                      {matrixKinds.map((kind) => {
                        const cell = view.byKind[kind]
                        const ratio = cell.total ? cell.ready / cell.total : 0
                        const label = `${section.section} ${kindMeta[kind].label}: ${cell.ready} of ${cell.total} exam-ready${cell.due ? `, ${cell.due} due` : ''}${cell.topFailureMode ? `, top failure ${cell.topFailureMode}` : ''}`
                        return (
                          <td key={kind}>
                            <button
                              type="button"
                              className={`matrixCell${cell.weak > 0 && cell.ready === 0 ? ' weak' : ''}${cell.due > 0 ? ' due' : ''}${selectedSection?.section === section.section && detail === 'kind' && highlightKind === kind ? ' selected' : ''}`}
                              disabled={cell.total === 0}
                              aria-label={label}
                              title={label}
                              style={
                                cell.total
                                  ? {
                                      background: `color-mix(in srgb, var(--primary-bg) ${Math.round(ratio * 80)}%, var(--raised))`,
                                    }
                                  : undefined
                              }
                              onClick={() => {
                                setSelected(section.section)
                                setDetail('kind')
                                setHighlightKind(kind)
                                setOpenKinds((prev) => ({ ...prev, [kind]: true }))
                                window.setTimeout(
                                  () =>
                                    document
                                      .getElementById(`kind-${section.section}-${kind}`)
                                      ?.scrollIntoView({ block: 'nearest' }),
                                  0,
                                )
                              }}
                            >
                              {cell.total ? `${cell.ready}/${cell.total}` : '—'}
                            </button>
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </details>

      <div
        className="readinessFilters"
        role="group"
        aria-label="Readiness filters"
        onKeyDown={handleFilterKeys}
      >
        {filterLabels.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={filter === option.id}
            aria-label={option.label}
            onClick={() => setFilter(option.id)}
          >
            {option.label}
            <span className="filterCount" aria-hidden="true">
              {filterTotals[option.id]}
            </span>
          </button>
        ))}
        <span className="mono readinessFilterSummary">
          {filter === 'all'
            ? `${data.total} mapped skills`
            : `Showing ${filterTotals[filter]} of ${data.total} mapped skills`}
        </span>
      </div>

      <div className="readinessSplit">
        <aside className="readinessRail" aria-label="Chapters">
          {data.sections.map((section, index) => {
            const view = sectionView(section, filter)
            const active = selectedSection?.section === section.section
            return (
              <button
                key={section.section}
                type="button"
                className={`chapterCard${active ? ' active' : ''}`}
                aria-current={active ? 'true' : undefined}
                onClick={() => {
                  setSelected(section.section)
                  setDetail('subsection')
                  setExpandedTarget(null)
                }}
              >
                <span className="chapterCardTop">
                  <span>
                    <span className="mono">Ch {index + 1}</span> {section.section}
                  </span>
                  {view.counts.due > 0 && (
                    <span className="dueBadge">Due {view.counts.due}</span>
                  )}
                </span>
                <ReadinessBar counts={view.counts} thin />
                <span className="mono chapterMeta">
                  Theory {view.theory.ready}/{view.theory.total} · Comp{' '}
                  {view.computation.ready}/{view.computation.total}
                </span>
                {view.imbalance && (
                  <span className="imbalancePill">
                    {view.imbalance === 'theory' ? 'Theory gap' : 'Computation gap'}
                  </span>
                )}
              </button>
            )
          })}
        </aside>

        <div className="readinessDetail">
          {selectedSection && selectedView ? (
            <>
              <header className="readinessDetailHeader">
                <div className="row between">
                  <div>
                    <h3>{selectedSection.section}</h3>
                    <span className="mono">
                      Exam-ready {selectedView.counts.ready}/{selectedView.counts.total} · Due{' '}
                      {selectedView.counts.due}
                    </span>
                  </div>
                  <div className="row readinessActions">
                    <button
                      type="button"
                      disabled={!startCard || !!busy || weakPool.length === 0}
                      title={
                        weakPool.length
                          ? `Practice weak or due targets in ${selectedSection.section}`
                          : 'No weak or due targets in this view.'
                      }
                      onClick={() => practiceTargets(weakPool, `${selectedSection.section} weak`)}
                    >
                      Practice weak
                    </button>
                    <button
                      type="button"
                      disabled={!startCard || !!busy || recallPool.length === 0}
                      title={
                        recallPool.length
                          ? `Recall definitions and theorems in ${selectedSection.section}`
                          : 'No definitions or theorems in this view.'
                      }
                      onClick={() => recallTargets(recallPool, selectedSection.section)}
                    >
                      Recall
                    </button>
                  </div>
                </div>
                <div className="settingsTabs" role="group" aria-label="Detail view">
                  <button
                    type="button"
                    aria-pressed={detail === 'subsection'}
                    onClick={() => setDetail('subsection')}
                  >
                    By Subsection
                  </button>
                  <button
                    type="button"
                    aria-pressed={detail === 'kind'}
                    onClick={() => setDetail('kind')}
                  >
                    By Problem Type
                  </button>
                </div>
              </header>

              {detailTargets.length === 0 && (
                <p className="readinessEmptyFilter">
                  No skills in this chapter match the current filter.
                </p>
              )}

              {detail === 'subsection' ? (
                selectedSection.subsections.map((subsection) => {
                  const targets = subsection.targets.filter((target) =>
                    matchesReadinessFilter(target, filter),
                  )
                  if (!targets.length) return null
                  const summary = filter === 'all' ? subsection.counts : summarize(targets).counts
                  const key = `${selectedSection.section}::${subsection.subsection}`
                  const open = expandedSubs[key] ?? false
                  const fullyReady =
                    targets.length > 0 &&
                    subsection.counts.ready === subsection.counts.total
                  const subWeak = targets.filter(
                    (target) =>
                      target.readinessLevel === 1 ||
                      target.schedule.due ||
                      target.schedule.readiness?.overdue === true,
                  )
                  return (
                    <section
                      key={subsection.subsection}
                      className={`subsectionCard${fullyReady ? ' complete' : ''}`}
                    >
                      <div className="subsectionHeader">
                        <button
                          type="button"
                          className="subsectionToggle"
                          aria-expanded={open}
                          onClick={() =>
                            setExpandedSubs((prev) => ({
                              ...prev,
                              [key]: !open,
                            }))
                          }
                        >
                          {open ? '▾' : '▸'} {subsection.subsection}
                          {fullyReady && (
                            <span className="readyCheck" aria-label="Fully exam-ready">
                              ✓
                            </span>
                          )}
                        </button>
                        <ReadinessBar counts={summary} thin />
                        <span className="mono">
                          Exam {summary.ready}/{summary.total} · Due {summary.due}
                        </span>
                        <button
                          type="button"
                          disabled={!startCard || !!busy}
                          onClick={() =>
                            practiceTargets(
                              subWeak.length ? subWeak : targets,
                              `${subsection.subsection}`,
                            )
                          }
                        >
                          Practice
                        </button>
                      </div>
                      {open && (
                        <ul className="targetList" onKeyDown={handleTargetKeys}>
                          {targets.map(renderTargetRow)}
                        </ul>
                      )}
                    </section>
                  )
                })
              ) : (
                <div className="kindView">
                  {[
                    { label: 'Theory', kinds: theoryKinds },
                    { label: 'Computation', kinds: computationKinds },
                  ].map((group) => (
                    <div key={group.label} className="kindBucket">
                      <h4>{group.label}</h4>
                      {group.kinds.map((kind) => {
                        const meta = kindMeta[kind]
                        const allKindTargets = selectedSection.subsections.flatMap((subsection) =>
                          subsection.targets,
                        )
                        const kindTargets = detailTargets.filter(
                          (target) => target.kind === kind,
                        )
                        const kindCounts =
                          filter === 'all'
                            ? selectedSection.byKind[kind]
                            : summarize(
                                allKindTargets.filter(
                                  (target) =>
                                    target.kind === kind &&
                                    matchesReadinessFilter(target, filter),
                                ),
                              ).byKind[kind]
                        const open = openKinds[kind] ?? kindTargets.length > 0
                        const active = highlightKind === kind
                        return (
                          <section
                            key={kind}
                            id={`kind-${selectedSection.section}-${kind}`}
                            className={`kindGroup${active ? ' highlight' : ''}`}
                          >
                            <div className="kindGroupHeader">
                              <button
                                type="button"
                                className="kindToggle"
                                aria-expanded={open}
                                onClick={() =>
                                  setOpenKinds((prev) => ({ ...prev, [kind]: !open }))
                                }
                              >
                                {open ? '▾' : '▸'}{' '}
                                <span className="kindBadge">{meta.short}</span> {meta.label}
                              </button>
                              <span className="mono">
                                {kindCounts.ready}/{kindCounts.total} exam-ready
                              </span>
                              <ReadinessBar
                                counts={{
                                  ...emptyCounts(),
                                  ...filteredKindCounts(kindCounts),
                                  total: kindCounts.total,
                                  ready: kindCounts.ready,
                                  lower: kindCounts.standardOnly,
                                  weak: kindCounts.weak,
                                  unknown: kindCounts.untested,
                                  once: kindCounts.once,
                                  delayed: kindCounts.delayed,
                                  due: kindCounts.due,
                                  overdue: kindCounts.overdue,
                                }}
                                thin
                              />
                              {kindCounts.due > 0 && (
                                <span className="dueBadge">Due {kindCounts.due}</span>
                              )}
                              {kindCounts.topFailureMode && (
                                <code className="failureTag">{kindCounts.topFailureMode}</code>
                              )}
                            </div>
                            {open &&
                              (kindTargets.length ? (
                                <ul className="targetList" onKeyDown={handleTargetKeys}>
                                  {kindTargets.map(renderTargetRow)}
                                </ul>
                              ) : (
                                <p className="mono noKindTargets">
                                  {kindCounts.total === 0
                                    ? 'No skills of this kind mapped in this chapter.'
                                    : 'No skills of this kind match the current filter.'}
                                </p>
                              ))}
                          </section>
                        )
                      })}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <p>Select a chapter.</p>
          )}
        </div>
      </div>

      {data.excluded > 0 && (
        <details className="excludedList">
          <summary>Excluded skills ({data.excluded}) — not counted</summary>
          <ul>
            {data.excludedTargets.map((target) => (
              <li key={target.id}>
                {target.title} · {kindMeta[target.kind].label} · {target.section}{' '}
                <button
                  type="button"
                  disabled={busy === `exclude:${target.id}`}
                  onClick={() => void excludeTarget(target.id, false)}
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {manualOpen && <section className="readinessManual">{manualForm()}</section>}

      {!!data.latest&&<OutcomesPanel outcomes={data.outcomes} openBlock={openBlock} />}
    </section>
  )
}

function filteredKindCounts(counts: KindReadiness): Partial<CoverageCounts> {
  return {
    unknown: counts.untested,
    weak: counts.weak,
    lower: counts.standardOnly,
    once: counts.once,
    delayed: counts.delayed,
    overdue: counts.overdue,
    due: counts.due,
    ready: counts.ready,
    total: counts.total,
  }
}
import {defaultCriterion,skillLevels} from '../shared/evidence.ts'
