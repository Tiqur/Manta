import { useState } from 'react'
import { outcomes } from '../shared/evidence.ts'
import type { Feedback } from '../shared/chat.ts'
import { api } from './api.ts'

export function AssessmentFeedback({
  feedback: f,
  refresh,
  openPage,
}: {
  feedback: Feedback
  refresh?: () => Promise<void>
  openPage?: (id: string) => void
}) {
  const [editing, edit] = useState(false)
  const [outcome, verdict] = useState(f.outcome)
  const [reason, explain] = useState('')
  const [busy, saving] = useState(false)
  const [error, fail] = useState('')
  const [history, setHistory] = useState<{ id: string; outcome: string; reason: string }[]>()
  async function inspect() {
    try {
      const attempts = (await api(`blocks/${encodeURIComponent(f.blockId)}/attempts`)) as {
        id: string
        assessments: { effective: boolean; observations: (Feedback & { id: string })[] }[]
      }[]
      setHistory(
        attempts
          .find((a) => a.id === f.attemptId)
          ?.assessments.filter((a) => !a.effective)
          .flatMap((a) => a.observations)
          .filter((o) => o.targetId === f.targetId && o.revision === f.revision) ?? [],
      )
    } catch {
      fail('Could not load grading history.')
    }
  }
  return (
    <details className="reason">
      <summary>
        {f.title} · {f.outcome} · {f.help === 'unknown' ? 'help uncertain' : f.help}
      </summary>
      <p>{f.reason}</p>
      {f.failureMode && <small>{f.failureMode.replace('_', ' ')}</small>}
      {f.sourceRef.startsWith('file:') && openPage && (
        <button type="button" onClick={() => openPage(f.sourceRef.slice(5))}>
          Open submitted page
        </button>
      )}
      {refresh && (
        <div className="row">
          <button type="button" onClick={() => edit(!editing)}>
            {editing ? 'Cancel' : 'Correct or dispute'}
          </button>
          <button type="button" onClick={() => (history ? setHistory(undefined) : void inspect())}>
            {history ? 'Hide history' : 'Grading history'}
          </button>
        </div>
      )}
      {history && (
        <ul>
          {history.length ? (
            history.map((o) => (
              <li key={o.id}>
                {o.outcome}: {o.reason}
              </li>
            ))
          ) : (
            <li>No earlier verdicts.</li>
          )}
        </ul>
      )}
      {editing && refresh && (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if (busy || !reason.trim()) return
            saving(true)
            fail('')
            try {
              await api(`attempts/${encodeURIComponent(f.attemptId)}/override`, {
                observationId: f.id,
                outcome,
                reason,
              })
              edit(false)
              try {
                await refresh()
              } catch {
                fail('Correction saved. Reopen the session to see it.')
              }
            } catch (e) {
              fail(
                (e as { status?: number }).status === 409
                  ? 'The grade changed or a revision is running. Reopen the session before trying again.'
                  : 'Could not save the correction.',
              )
            } finally {
              saving(false)
            }
          }}
        >
          <label>
            Verdict{' '}
            <select value={outcome} onChange={(e) => verdict(e.target.value)} disabled={busy}>
              {outcomes.map((value) => (
                <option key={value} value={value}>
                  {value === 'unclear' ? 'Dispute (unclear)' : value}
                </option>
              ))}
            </select>
          </label>
          <label>
            Reason{' '}
            <input
              required
              maxLength={500}
              value={reason}
              onChange={(e) => explain(e.target.value)}
              disabled={busy}
            />
          </label>
          <button disabled={busy || !reason.trim()}>Save verdict</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  )
}
