import type { SessionDigest } from '../shared/chat.ts'

const stateLabel: Record<string, string> = {
  missed: 'missed',
  assisted: 'needed help',
  independent: 'independent',
  untested: 'no recorded attempt',
}

export function ClosedSessionSummary({
  digest,
  busy,
  retrying,
  canRetry,
  onRetry,
  onBring,
  onView,
}: {
  digest: SessionDigest
  busy: boolean
  retrying: boolean
  canRetry: boolean
  onRetry: () => void
  onBring: (text: string) => void
  onView: (blockId: string) => void
}) {
  const context = digest.context
  const threads = digest.openThreads
  const sources = context?.threadSources ?? []
  const tasks = digest.summary.tasks
  const highlights = context?.highlights ?? []
  const failed = digest.state === 'failed'
  const pending = digest.state === 'ending' || retrying
  const done = tasks ? tasks.complete.length : 0
  const total = tasks ? done + tasks.open.length + tasks.omittedOpen + tasks.omittedComplete : 0
  return (
    <section className="closedDigestBanner" aria-label="Session summary">
      {pending && !failed && (
        <p className="closedDigestPending" role="status">
          Compiling the narrative… The saved summary below is ready now.
        </p>
      )}
      {failed && (
        <p className="closedDigestFailed" role="status">
          {digest.context?.compileError === 'timeout'
            ? 'Narrative compilation timed out. The saved summary below is complete.'
            : digest.context?.compileError === 'unavailable'
              ? 'The narrative model was unavailable. The saved summary below is complete.'
              : 'The narrative did not compile. The saved summary below is complete.'}
          {canRetry && (
            <button type="button" disabled={busy || pending} onClick={onRetry}>
              {pending ? 'Retrying…' : 'Retry compile'}
            </button>
          )}
        </p>
      )}
      {digest.narrative && <p>{digest.narrative}</p>}
      {threads.length > 0 && (
        <ul>
          {threads.map((thread, index) => {
            const source = sources[index]
            return (
              <li key={index}>
                <span>{thread}</span>
                <span className="closedThreadActions">
                  {source?.blockId && (
                    <button
                      type="button"
                      className="closedThreadBring"
                      aria-label={`View source for unresolved item: ${thread}`}
                      disabled={busy}
                      onClick={() => onView(source.blockId!)}
                    >
                      View source
                    </button>
                  )}
                  <button
                    type="button"
                    className="closedThreadBring"
                    aria-label={`Bring into current session: ${thread}`}
                    disabled={busy}
                    onClick={() => onBring(thread)}
                  >
                    Bring in
                  </button>
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {digest.nextCue && (
        <p className="closedDigestCue">
          <strong>Next cue:</strong> {digest.nextCue}
        </p>
      )}
      {tasks && (
        <details className="closedDigestDetails" open={tasks.scope === 'session' ? true : undefined}>
          <summary>
            {tasks.scope === 'session' ? 'Plan at close' : 'Today at close'} · {tasks.open.length + tasks.omittedOpen} open
            {tasks.complete.length ? ` · ${tasks.complete.length} done` : ''}
            {total ? ` (Session Plan ${done}/${total} done)` : ''}
          </summary>
          {!total && <p>No steps were scheduled in this session.</p>}
          {tasks.open.length > 0 && (
            <ul className="closedTaskList">
              {tasks.open.map((task) => (
                <li key={task.id}>
                  {task.title}
                  {task.group && <small> · {task.group}</small>}
                </li>
              ))}
            </ul>
          )}
          {tasks.complete.length > 0 && (
            <ul className="closedTaskList">
              {tasks.complete.map((task) => (
                <li key={task.id}>
                  {task.title}
                  {task.group && <small> · {task.group}</small>}
                  {task.completedHere && <small> · completed in this session</small>}
                </li>
              ))}
            </ul>
          )}
          {tasks.omittedOpen > 0 && <small>{tasks.omittedOpen} more open not shown.</small>}
          {tasks.omittedComplete > 0 && (
            <small>{tasks.omittedComplete} more completed not shown.</small>
          )}
        </details>
      )}
      {highlights.length > 0 && (
        <details className="closedDigestDetails">
          <summary>
            {highlights.length} study block{highlights.length === 1 ? '' : 's'} of detail
            {context && context.omittedHighlights > 0
              ? ` · ${context.omittedHighlights} more not shown`
              : ''}
          </summary>
          <ul className="closedHighlights">
            {highlights.map((highlight) => (
              <li key={highlight.blockId}>
                <div className="row between">
                  <span>
                    <strong>{highlight.title}</strong>{' '}
                    <small>
                      {highlight.status} · {stateLabel[highlight.outcome] ?? highlight.outcome}
                      {highlight.failureModes.length
                        ? ` · ${highlight.failureModes.join(', ')}`
                        : ''}
                    </small>
                  </span>
                  <button
                    type="button"
                    className="closedThreadBring"
                    aria-label={`View source study block: ${highlight.title}`}
                    disabled={busy}
                    onClick={() => onView(highlight.blockId)}
                  >
                    View source
                  </button>
                </div>
                {highlight.checkpoint && (
                  <p className="closedCheckpoint">{highlight.checkpoint}</p>
                )}
                {highlight.wrap && <p>{highlight.wrap}</p>}
                {(highlight.exchanges ?? []).map((exchange) => (
                  <p className="closedExchange" key={exchange.turnId}>
                    <small>Learner:</small> {exchange.learner}
                    <br />
                    <small>Tutor:</small> {exchange.tutor}
                  </p>
                ))}
                {highlight.sourceUnavailable && (
                  <small>The original exchange changed, so it was not used.</small>
                )}
                {highlight.assignment && (
                  <small>
                    Practice set {highlight.assignment.position}/{highlight.assignment.total} ·{' '}
                    {highlight.assignment.verified} verified
                  </small>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="closedDigestActions">
        <button
          type="button"
          className="primary closedBring"
          disabled={busy}
          onClick={() => onBring(digest.nextCue ?? digest.openThreads[0] ?? digest.title)}
        >
          Bring into current session
        </button>
      </div>
    </section>
  )
}
