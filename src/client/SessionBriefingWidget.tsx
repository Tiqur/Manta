import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, CircleAlert, LoaderCircle, Square } from 'lucide-react'
import type { PlanBriefing, PlanStepEvent } from '../shared/chat.ts'
import { Prose } from './Prose.tsx'
import { formatMinutes } from '../shared/pacing.ts'

function clockTime(ms: number) {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function elapsedClock(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function formatSeconds(ms: number) {
  if (ms < 1000) return '<1s'
  const seconds = ms / 1000
  if (seconds < 10) return `${seconds.toFixed(1)}s`
  return `${Math.round(seconds)}s`
}

function joinNatural(parts: string[]) {
  if (parts.length <= 1) return parts.join('')
  if (parts.length === 2) return `${parts[0]} & ${parts[1]}`
  return `${parts.slice(0, -1).join(', ')} & ${parts.at(-1)}`
}

import { pacing } from '../shared/pacing.ts'
export function traceSummary(briefing: PlanBriefing) {
  const steps = briefing.steps
  const count = (name: string) => steps.filter((step) => step.toolName === name).length
  const targets = count('get_target_history')
  // One get_recent_sessions call can return many digests; its step detail
  // carries the real returned count ("5 sessions"). Sum those when present
  // instead of reporting invocations as sessions.
  const sessionSteps = steps.filter((step) => step.toolName === 'get_recent_sessions')
  const returnedSessions = sessionSteps.reduce((sum, step) => {
    const match = step.detail?.match(/^(\d+)\s+sessions?\b/)
    return match ? sum + Number(match[1]) : sum
  }, 0)
  const parsedSessions = sessionSteps.some((step) => /^\d+\s+sessions?\b/.test(step.detail ?? ''))
  const sessionsLabel = parsedSessions
    ? `${returnedSessions} past session${returnedSessions === 1 ? '' : 's'}`
    : sessionSteps.length
      ? 'session history checked'
      : ''
  const files = steps.filter(
    (step) => step.toolName === 'search_files' || step.toolName === 'read_pages',
  ).length
  const parts = [
    targets ? `${targets} target${targets === 1 ? '' : 's'}` : '',
    sessionsLabel,
    files ? `${files} file lookup${files === 1 ? '' : 's'}` : '',
  ].filter(Boolean)
  const lead = parts.length
    ? `Analyzed ${joinNatural(parts)}`
    : `Investigated ${steps.length} step${steps.length === 1 ? '' : 's'}`
  const duration = formatSeconds(briefing.durationMs ?? 0)
  return `${lead} in ${duration} · ${steps.length} step${steps.length === 1 ? '' : 's'}`
}

function StepRow({
  step,
  showTime = false,
  index,
}: {
  step: PlanStepEvent
  showTime?: boolean
  index: number
}) {
  const running = step.status === 'running' && !step.endedAt
  return (
    <li
      className={`briefingStep status-${step.status}${showTime ? ' hasTime' : ''}`}
      data-step-index={index}
    >
      {showTime && <span className="briefingStepTime mono">{clockTime(step.startedAt)}</span>}
      <span className="briefingStepIcon" aria-hidden="true">
        {running ? (
          <LoaderCircle size={13} className="briefingSpin" />
        ) : step.status === 'done' ? (
          <Check size={13} />
        ) : (
          <CircleAlert size={13} />
        )}
      </span>
      <span className="briefingStepLabel">
        {step.label}
        {running ? '…' : ''}
      </span>
      {step.detail && <span className="briefingStepDetail">{step.detail}</span>}
    </li>
  )
}

export function SessionBriefingWidget({
  briefing,
  text,
  summary,
  progress,
  onStop,
  children,
}: {
  briefing: PlanBriefing
  text: string
  summary?: string
  progress?: string
  onStop?: () => void
  children?: ReactNode
}) {
  const live = !!briefing.live
  const [now, setNow] = useState(Date.now())
  const feedRef = useRef<HTMLOListElement>(null)
  const startedAt = briefing.startedAt ?? now

  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(timer)
  }, [live])

  useEffect(() => {
    const feed = feedRef.current
    if (feed) feed.scrollTop = feed.scrollHeight
  }, [briefing.steps.length, live])

  if (live) {
    const elapsed = Math.max(0, now - startedAt)
    const thinking = summary?.trim()
    return (
      <section
        className="briefingWidget briefingLive"
        aria-label="Deep session briefing"
        aria-busy="true"
      >
        <header className="briefingHeader">
          <span className="briefingPulse dot-ending" aria-hidden="true" />
          <div className="briefingTitleBlock">
            <strong>Planning your session…</strong>
            <small>Deep investigation in progress{briefing.minutes && briefing.minutes>60 ? ` · ${pacing(briefing.minutes,briefing.energy==='tired').phases.length} phases with breaks` : ''}</small>
          </div>
          <div className="briefingPills">
            {briefing.minutes !== undefined && (
              <span className="briefingPill">{formatMinutes(briefing.minutes)}</span>
            )}
            {briefing.energy && (
              <span className="briefingPill">
                {briefing.energy === 'fresh' ? 'Fresh' : 'Tired'}
              </span>
            )}
            {briefing.model && (
              <span className="briefingPill mono" title={briefing.model}>
                {briefing.model.length > 24 ? `${briefing.model.slice(0, 22)}…` : briefing.model}
              </span>
            )}
            <span className="briefingTimer mono" aria-label="Planning elapsed time">
              {elapsedClock(elapsed)}
            </span>
            {onStop && (
              <button
                type="button"
                className="briefingStop"
                aria-label="Stop planning"
                onClick={onStop}
              >
                <Square size={11} aria-hidden="true" /> Stop
              </button>
            )}
          </div>
        </header>
        <ol className="briefingSteps" ref={feedRef} aria-live="polite">
          {briefing.steps.length ? (
            briefing.steps.map((step, index) => <StepRow key={step.id} step={step} index={index} />)
          ) : (
            <li className="briefingStep status-running">
              <span className="briefingStepIcon" aria-hidden="true">
                <LoaderCircle size={13} className="briefingSpin" />
              </span>
              <span className="briefingStepLabel">{progress || 'Inspecting study state'}…</span>
            </li>
          )}
        </ol>
        {thinking && (
          <details className="briefingThinking">
            <summary>Thinking… (expand)</summary>
            <Prose text={thinking} />
          </details>
        )}
        {text.trim() && (
          <div className="briefingBody">
            <Prose text={text} />
          </div>
        )}
        {children && <div className="briefingArtifacts">{children}</div>}
      </section>
    )
  }

  const hasTrace = briefing.steps.length > 0 || !!summary?.trim()
  const thinking = summary?.trim()
  return (
    <section className="briefingWidget briefingSettled" aria-label="Deep session briefing">
      {hasTrace && (
        <details className="briefingTrace">
          <summary>
            <Check size={13} aria-hidden="true" />
            <span>{traceSummary(briefing)}</span>
            <ChevronDown size={13} className="briefingChevron" aria-hidden="true" />
          </summary>
          <div className="briefingTraceBody">
            {briefing.steps.length > 0 && (
              <ol className="briefingSteps briefingTraceSteps">
                {briefing.steps.map((step, index) => (
                  <StepRow key={step.id} step={step} showTime index={index} />
                ))}
              </ol>
            )}
            {thinking && (
              <details className="briefingThinking briefingReasoning">
                <summary>Reasoning summary</summary>
                <Prose text={thinking} />
              </details>
            )}
          </div>
        </details>
      )}
      {text.trim() && (
        <div className="briefingBody">
          <Prose text={text} />
        </div>
      )}
      {children && <div className="briefingArtifacts">{children}</div>}
    </section>
  )
}
