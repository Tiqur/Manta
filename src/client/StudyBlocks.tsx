import type { ReactNode, Ref } from 'react'
import { Prose } from './Prose.tsx'
import type { Assignment, BriefObservation, StudyBrief } from '../shared/chat.ts'

export function formatRecordedTime(ms: number, measured: boolean) {
  if (!measured || ms <= 0) return 'Not recorded'
  if (ms < 1000) return '<1s'
  return `${Math.floor(ms / 60000)}m ${Math.floor(ms / 1000) % 60}s`
}

export function BlockHeader({
  role,
  title,
  prompt,
  promptTitle,
  brief,
  meta,
  status,
  timer,
  actions,
  headerRef,
  className = 'studyRole',
}: {
  role: string
  title?: string
  prompt?: ReactNode
  promptTitle?: string
  brief?: string
  meta?: string
  status?: string
  timer?: string
  actions?: ReactNode
  headerRef?: Ref<HTMLDivElement>
  className?: string
}) {
  return (
    <div className={`chatRole blockHeader ${className}`} ref={headerRef}>
      <div className="blockHeaderTop">
        <span className="blockHeaderKind">{role}</span>
        {status && <span className="blockHeaderStatus">{status}</span>}
        {timer && <span className="blockHeaderTimer mono">{timer}</span>}
        {actions && <div className="studyHeaderActions">{actions}</div>}
      </div>
      {meta && <span className="blockHeaderMeta">{meta}</span>}
      {title && title !== promptTitle && (
        <div className="stickyStudyTask" title={title}>
          <Prose text={title} />
        </div>
      )}
      {prompt && <div className={title === promptTitle ? 'pinnedStudyPrompt stickyStudyTask' : 'pinnedStudyPrompt'} tabIndex={0} role="region" aria-label="Current problem" title={promptTitle}>{prompt}</div>}
      {brief && (
        <details className="studyBriefDropdown">
          <summary>Brief</summary>
          <Prose text={brief} />
        </details>
      )}
    </div>
  )
}

function SourceLinks({
  observation,
  onOpenCitation,
}: {
  observation: BriefObservation
  onOpenCitation?: (fileId: string, page: number) => void
}) {
  if (!observation.source) return null
  return (
    <button
      type="button"
      className="briefSource"
      onClick={() => onOpenCitation?.(observation.source!.fileId, observation.source!.page)}
    >
      {observation.source.name} p.{observation.source.page}
    </button>
  )
}

function ObservationList({
  observations,
  onOpenCitation,
  empty,
}: {
  observations: BriefObservation[]
  onOpenCitation?: (fileId: string, page: number) => void
  empty: string
}) {
  if (!observations.length) return <small className="briefEmpty">{empty}</small>
  return (
    <ul className="briefObservations">
      {observations.map((o, i) => (
        <li key={`${o.attemptId}-${o.targetId}-${o.revision}-${i}`}>
          <span>
            <strong>{o.targetTitle}</strong> · {o.outcome} · {o.help}
            {o.failureMode ? ` · ${o.failureMode}` : ''} — {o.reason}
          </span>
          <SourceLinks observation={o} onOpenCitation={onOpenCitation} />
        </li>
      ))}
    </ul>
  )
}

export function StudyBriefView({
  brief,
  meta,
  onOpenCitation,
}: {
  brief: StudyBrief
  meta?: { hints?: number; completed?: number; unfinished?: number }
  onOpenCitation?: (fileId: string, page: number) => void
}) {
  return (
    <div className="studyBrief">
      <dl>
        <div>
          <dt>Active study time</dt>
          <dd>{formatRecordedTime(brief.elapsedMs, brief.measuredTime)}</dd>
        </div>
        {meta?.hints !== undefined && (
          <div>
            <dt>Hints requested</dt>
            <dd>{meta.hints}</dd>
          </div>
        )}
        {meta?.completed !== undefined && (
          <div>
            <dt>Completed exchanges</dt>
            <dd>{meta.completed}</dd>
          </div>
        )}
        {!!meta?.unfinished && (
          <div>
            <dt>Interrupted exchanges</dt>
            <dd>{meta.unfinished}</dd>
          </div>
        )}
      </dl>
      {brief.assignment && (
        <p className="briefAssignment">
          Practice set: {brief.assignment.title} · Part {brief.assignment.position} of{' '}
          {brief.assignment.total} · {brief.assignment.verified} of {brief.assignment.total}{' '}
          verified · {brief.assignment.complete ? 'Complete' : 'Incomplete'}
        </p>
      )}
      <section className="briefSection" aria-label="Problems covered">
        <h4 className="briefHeading">Problems covered</h4>
        <ul className="briefProblems">
          {brief.problems.map((problem) => (
            <li key={problem.blockId}>
              <div className="briefProblemHeader">
                <Prose text={problem.title} className="briefProblemTitle" />
                <small>
                  {problem.role} · {problem.status === 'finished' ? 'Finished' : problem.status}
                </small>
              </div>
              <Prose text={problem.problem} className="briefProblemText" />
              <div className="briefProblemMeta">
                <span>Time: {formatRecordedTime(problem.elapsedMs, problem.measuredTime)}</span>
                <span>
                  {problem.verified
                    ? 'Verified by independent evidence'
                    : problem.observations.length
                      ? 'Evidence recorded'
                      : 'No recorded evidence (unknown)'}
                </span>
              </div>
              {problem.targets.some((t) => t.source) && (
                <div className="briefTargets">
                  {problem.targets
                    .filter((t) => t.source)
                    .map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        className="briefSource"
                        onClick={() => onOpenCitation?.(t.source!.fileId, t.source!.page)}
                      >
                        {t.title} · {t.source!.name} p.{t.source!.page}
                      </button>
                    ))}
                </div>
              )}
              {problem.observations.length > 0 ? (
                <ObservationList
                  observations={problem.observations}
                  onOpenCitation={onOpenCitation}
                  empty=""
                />
              ) : (
                <small className="briefEmpty">No recorded observation — unknown.</small>
              )}
            </li>
          ))}
        </ul>
      </section>
      <div className="briefColumns">
        <section className="briefSection" aria-label="Observed strengths">
          <h4 className="briefHeading">Observed strengths</h4>
          <ObservationList
            observations={brief.strengths}
            onOpenCitation={onOpenCitation}
            empty="None recorded."
          />
        </section>
        <section className="briefSection" aria-label="Sticking points">
          <h4 className="briefHeading">Sticking points</h4>
          <ObservationList
            observations={brief.stickingPoints}
            onOpenCitation={onOpenCitation}
            empty="None recorded."
          />
        </section>
      </div>
      <p className="briefNote">
        Recorded activity only. Missing work and untimed examples stay unknown; recaps do not
        grade or grant mastery.
      </p>
    </div>
  )
}

export function AssignmentTracker({
  assignment,
  compact = false,
  busy = false,
  openCard,
  onSwitch,
  onOpenWork,
  onLoadBrief,
  onOpenCitation,
}: {
  assignment: Assignment
  compact?: boolean
  busy?: boolean
  openCard?: { id: string; brief?: StudyBrief }
  onSwitch?: (blockId: string) => void
  onOpenWork?: (blockId: string) => void
  onLoadBrief?: (blockId: string) => void
  onOpenCitation?: (fileId: string, page: number) => void
}) {
  const note = assignment.complete
    ? 'Complete — every part has verified independent evidence.'
    : assignment.status === 'incomplete'
      ? 'Incomplete — closing early saved the work; unverified parts have missing evidence.'
      : `${assignment.verified} of ${assignment.total} verified. Finish saves work; closing early leaves the set incomplete.`
  return (
    <article
      className="studyCard assignmentTracker"
      aria-label={`Practice set: ${assignment.title}`}
    >
      <div className="assignmentHeader">
        <small>
          Practice set · {assignment.verified} of {assignment.total} verified · {assignment.status}
        </small>
        <strong className="assignmentTitle">{assignment.title}</strong>
        <div
          className="assignmentProgress"
          role="progressbar"
          aria-label={`${assignment.title} verified progress`}
          aria-valuemin={0}
          aria-valuemax={assignment.total}
          aria-valuenow={assignment.verified}
        >
          <span style={{ width: `${(assignment.verified / Math.max(1, assignment.total)) * 100}%` }} />
        </div>
        <small className="assignmentNote">{note}</small>
      </div>
      <details open={compact ? undefined : true}>
        <summary>Practice parts and saved recaps</summary>
      <ol className="assignmentParts">
        {assignment.parts.map((part, index) => {
          const label = part.verified
            ? 'Verified'
            : part.active
              ? 'In progress'
              : part.status === 'finished'
                ? 'Finished · unverified'
                : 'Paused'
          return (
            <li key={part.blockId} className="assignmentPart">
              <div className="assignmentPartMain">
                <div>
                  <small>
                    Part {index + 1} · {label} · Time: {formatRecordedTime(part.elapsedMs, part.measuredTime)}
                  </small>
                  <strong>{part.title}</strong>
                  <Prose text={part.problem} />
                </div>
                <div className="assignmentPartActions">
                  {part.active ? (
                    <small>Current part</small>
                  ) : part.status === 'finished' ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onOpenWork?.(part.blockId)}
                    >
                      Open work
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onSwitch?.(part.blockId)}
                    >
                      {index === 0 ? 'Start part 1' : `Start part ${index + 1}`}
                    </button>
                  )}
                </div>
              </div>
              {part.status === 'finished' && (
                <details
                  className="studyCard briefDetails"
                  aria-label={`Study recap: ${part.title}`}
                  open={openCard?.id === part.blockId}
                >
                  <summary>
                    Study recap <span>Recorded activity</span>
                  </summary>
                  {openCard?.id === part.blockId ? (
                    openCard.brief ? (
                      <StudyBriefView
                        brief={openCard.brief}
                        onOpenCitation={onOpenCitation}
                      />
                    ) : (
                      <small>No recorded brief.</small>
                    )
                  ) : (
                    <button
                      type="button"
                      onClick={() => onLoadBrief?.(part.blockId)}
                    >
                      Load recorded brief
                    </button>
                  )}
                </details>
              )}
            </li>
          )
        })}
      </ol>
      </details>
    </article>
  )
}
