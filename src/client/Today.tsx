import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, ListTodo, Trash2, X } from 'lucide-react'
import { api } from './api.ts'
import { formatRecordedTime } from './StudyBlocks.tsx'
import { Prose } from './Prose.tsx'
import type { StudyQueueItem } from '../shared/chat.ts'

type Task = {
  id: string
  title: string
  kind: string | null
  groupTitle?: string | null
  reason?: string | null
  deadline: string | null
  targetId: string | null
  complete: boolean
  schedule?: {
    due?: boolean
    dueKey?: string
    lastFailureMode?: string | null
  }
}

export function Today({
  open,
  close,
  flush,
  reload,
  revision,
  studyQueue = [],
  onOpenStudy,
  queueBusy = false,
}: {
  open: boolean
  close: () => void
  flush: () => Promise<boolean>
  reload: () => Promise<void>
  revision: string
  studyQueue?: StudyQueueItem[]
  onOpenStudy?: (item: StudyQueueItem) => void
  queueBusy?: boolean
}) {
  const [tasks, setTasks] = useState<Task[]>()
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)

  useEffect(() => {
    let current = true
    void api('today')
      .then((data) => {
        if (current) setTasks(data.tasks)
      })
      .catch(() => {
        if (current) fail('Could not load session plan.')
      })
    return () => {
      current = false
    }
  }, [revision])

  async function toggle(task: Task) {
    wait(true)
    fail('')
    try {
      await api('today', { action: 'toggle', id: task.id })
      setTasks((items) =>
        items?.map((item) => (item.id === task.id ? { ...item, complete: !item.complete } : item)),
      )
    } catch {
      fail('Could not update task.')
    } finally {
      wait(false)
    }
  }

  async function remove(task: Task) {
    if (!window.confirm(`Remove “${task.title}” from Session Plan?`)) return
    wait(true)
    fail('')
    try {
      await api('today', { action: 'manage', id: task.id, operation: 'delete' })
      setTasks((items) => items?.filter((item) => item.id !== task.id))
    } catch {
      fail('Could not remove task.')
    } finally {
      wait(false)
    }
  }

  async function archiveStudy(item: StudyQueueItem) {
    if (!window.confirm(`Remove “${item.title}” from the Study queue? Its transcript and study evidence are kept.`)) return
    wait(true)
    fail('')
    try {
      await api(`blocks/${encodeURIComponent(item.blockId)}/archive`, {})
      await reload()
    } catch {
      fail('Could not archive that study card.')
    } finally {
      wait(false)
    }
  }

  async function quickCheck(task: Task) {
    wait(true)
    fail('')
    try {
      if (!(await flush())) throw Error()
      const { active } = await api('workspace')
      await api('blocks', {
        id: crypto.randomUUID(),
        title: 'Focused check',
        mode: 'practice',
        problem: `State ${task.title} from memory, including all conditions.`,
        format: 'recall',
        taskId: task.id,
        parent: active?.id ?? null,
        parentRevision: active?.revision ?? null,
      })
      close()
      await reload()
    } catch {
      fail('Could not start the check.')
    } finally {
      wait(false)
    }
  }

  function renderTask(task: Task) {
    const isExpanded = !!expanded[task.id]
    const isOverdue = !!task.schedule?.due && !task.complete
    const statusClass = task.complete
      ? 'planItem-done'
      : isOverdue
        ? 'planItem-overdue'
        : task.targetId
          ? 'planItem-target'
          : 'planItem-manual'
    const hasDetails = !!(task.reason || task.deadline || task.schedule?.lastFailureMode || task.kind)

    return (
      <li key={task.id} className={`planItem ${statusClass}`}>
        {task.targetId ? (
          <span
            className={`planStatusMark ${task.complete ? 'done' : isOverdue ? 'overdue' : ''}`}
            aria-hidden="true"
            title={task.complete ? 'Verified by study evidence' : 'Completes via study evidence'}
          >
            {task.complete ? '✓' : '○'}
          </span>
        ) : (
          <label className="taskCheck">
            <input
              type="checkbox"
              aria-label={task.title}
              checked={task.complete}
              disabled={busy}
              onChange={() => void toggle(task)}
            />
          </label>
        )}
        <div className="taskBody">
          <div className="planRowHeader">
            <button
              type="button"
              className={`planTitleBtn${task.complete ? ' doneTask' : ''}`}
              aria-expanded={isExpanded}
              onClick={() =>
                setExpanded((prev) => ({ ...prev, [task.id]: !prev[task.id] }))
              }
            >
              <Prose text={task.title} />
            </button>
            {task.kind && <span className={`planKindBadge kind-${task.kind}`}>{task.kind}</span>}
          </div>
          {isExpanded && (
            <div className="planItemDetails">
              {task.reason && <p className="planReason">{task.reason}</p>}
              <div className="planDetailMeta">
                {task.deadline && <span>Due {task.deadline}</span>}
                {task.schedule?.due && !task.complete && (
                  <span className="planOverdueTag">Review due</span>
                )}
                {task.schedule?.lastFailureMode && (
                  <span>Last friction: {task.schedule.lastFailureMode}</span>
                )}
                {!hasDetails && <span>Manual session item</span>}
              </div>
              {task.targetId && !task.complete && ['definition', 'theorem'].includes(task.kind ?? '') && (
                <button
                  type="button"
                  className="planQuickCheckBtn"
                  disabled={busy}
                  onClick={() => void quickCheck(task)}
                >
                  Quick Check
                </button>
              )}
            </div>
          )}
          {!isExpanded &&
            task.targetId &&
            !task.complete &&
            ['definition', 'theorem'].includes(task.kind ?? '') && (
              <button disabled={busy} onClick={() => void quickCheck(task)}>
                Quick Check
              </button>
            )}
        </div>
        <div className="taskMeta">
          {task.deadline && !isExpanded && <small>Due {task.deadline}</small>}
          <button
            type="button"
            className="planExpandBtn"
            aria-label={isExpanded ? `Hide details for ${task.title}` : `Show details for ${task.title}`}
            onClick={() => setExpanded((prev) => ({ ...prev, [task.id]: !prev[task.id] }))}
          >
            {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
          <button
            className="removeTask"
            aria-label={`Remove ${task.title}`}
            title="Remove task"
            disabled={busy}
            onClick={() => void remove(task)}
          >
            <Trash2 />
          </button>
        </div>
      </li>
    )
  }

  const ungrouped = (tasks ?? []).filter((t) => !t.groupTitle)
  const grouped = new Map<string, Task[]>()
  for (const task of tasks ?? []) {
    if (!task.groupTitle) continue
    const list = grouped.get(task.groupTitle) ?? []
    list.push(task)
    grouped.set(task.groupTitle, list)
  }

  return (
    <section id="today-plan" className="planPanel" aria-label="Session Plan" data-open={open}>
      <div className="row between">
        <h2>
          <ListTodo aria-hidden="true" /> Session Plan
        </h2>
        <button type="button" className="closePlan" aria-label="Close Session Plan" onClick={close}>
          <X />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {tasks?.length === 0 && (
        <small className="planEmpty">No steps yet. Click Plan my session to build one.</small>
      )}
      {ungrouped.length > 0 && <ul>{ungrouped.map(renderTask)}</ul>}
      {[...grouped.entries()].map(([groupTitle, items]) => {
        const doneCount = items.filter((i) => i.complete).length
        return (
          <details key={groupTitle} open className="planGroup">
            <summary className="planGroupHeader">
              <span className="planGroupTitle">{groupTitle}</span>
              <small className="planGroupCount">
                {doneCount}/{items.length}
              </small>
            </summary>
            <ul>{items.map(renderTask)}</ul>
          </details>
        )
      })}
      {studyQueue.length > 0 && (
        <section className="studyQueue" aria-label="Study queue">
          <h2>Study queue</h2>
          {(() => {
            const pending = studyQueue.filter((item) => item.status !== 'finished')
            const completed = studyQueue.filter((item) => item.status === 'finished')
            return (
              <>
                {pending.length > 0 && (
                  <ul>
                    {pending.map((item, index) => {
                      const status =
                        item.status === 'active'
                          ? 'In progress'
                          : index === 0
                            ? 'Up next'
                            : 'Queued'
                      return (
                        <li key={item.blockId} className="queueItem">
                          <span aria-hidden="true">{item.status === 'active' ? '●' : '○'}</span>
                          <div className="taskBody">
                            <small>
                              {status}
                              {item.elapsedMs > 0 && ` · ${formatRecordedTime(item.elapsedMs, true)}`}
                            </small>
                            <div
                              className={`queueTitle${item.status === 'active' ? ' queueActiveTitle' : ''}`}
                            >
                              <Prose text={item.title} />
                            </div>
                          </div>
                          {item.status === 'active' ? (
                            <small className="queueCurrent">Current</small>
                          ) : (
                            <span className="queueActions">
                              <button
                                type="button"
                                className="queueAction"
                                disabled={queueBusy || busy}
                                onClick={() => onOpenStudy?.(item)}
                              >
                                Resume →
                              </button>
                              <button
                                type="button"
                                className="queueAction"
                                disabled={queueBusy || busy}
                                onClick={() => void archiveStudy(item)}
                              >
                                Remove
                              </button>
                            </span>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                )}
                {completed.length > 0 && (
                  <details className="queueCompleted">
                    <summary>Completed ({completed.length})</summary>
                    <ul>
                      {completed.map((item) => (
                        <li key={item.blockId} className="queueItem queueFinished">
                          <span aria-hidden="true">✓</span>
                          <div className="taskBody">
                            <small>
                              Finished
                              {item.elapsedMs > 0 && ` · ${formatRecordedTime(item.elapsedMs, true)}`}
                            </small>
                            <div className="queueTitle">
                              <Prose text={item.title} />
                            </div>
                          </div>
                          <button
                            type="button"
                            className="queueAction"
                            disabled={queueBusy}
                            onClick={() => onOpenStudy?.(item)}
                          >
                            Open
                          </button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </>
            )
          })()}
        </section>
      )}
    </section>
  )
}
