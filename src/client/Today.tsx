import { useEffect, useState } from 'react'
import { ListTodo, Trash2, X } from 'lucide-react'
import { api } from './api.ts'
import { formatRecordedTime } from './StudyBlocks.tsx'
import { Prose } from './Prose.tsx'
import type { StudyQueueItem } from '../shared/chat.ts'

type Task = {
  id: string
  title: string
  kind: string
  deadline: string | null
  targetId: string | null
  complete: boolean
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
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  useEffect(() => {
    let current = true
    void api('today')
      .then((data) => {
        if (current) setTasks(data.tasks)
      })
      .catch(() => {
        if (current) fail('Could not load tasks.')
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
    if (!window.confirm(`Remove “${task.title}” from Today?`)) return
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

  return (
    <section id="today-plan" className="planPanel" aria-label="Today planner" data-open={open}>
      <div className="row between">
        <h2>
          <ListTodo aria-hidden="true" /> Today
        </h2>
        <button type="button" className="closePlan" aria-label="Close Today" onClick={close}>
          <X />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {tasks?.length === 0 && <small>No tasks yet.</small>}
      {!!tasks?.length && (
        <ul>
          {tasks.map((task) => (
            <li key={task.id}>
              {task.targetId ? (
                <span aria-hidden="true">{task.complete ? '✓' : '○'}</span>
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
              <div className={task.complete ? 'doneTask' : undefined}><Prose text={task.title} /></div>
              {task.targetId && !task.complete && ['definition', 'theorem'].includes(task.kind) && (
                <button disabled={busy} onClick={() => void quickCheck(task)}>
                  Quick Check
                </button>
              )}
              </div>
              <div className="taskMeta">
                {task.deadline && <small>Due {task.deadline}</small>}
                <button className="removeTask" aria-label={`Remove ${task.title}`} title="Remove task" disabled={busy} onClick={() => void remove(task)}><Trash2 /></button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {studyQueue.length > 0 && <section className="studyQueue" aria-label="Study queue">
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
                            {status}{item.elapsedMs > 0 && ` · ${formatRecordedTime(item.elapsedMs, true)}`}
                          </small>
                          <div className={`queueTitle${item.status === 'active' ? ' queueActiveTitle' : ''}`}>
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
                          <small>Finished{item.elapsedMs > 0 && ` · ${formatRecordedTime(item.elapsedMs, true)}`}</small>
                          <div className="queueTitle"><Prose text={item.title} /></div>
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
      </section>}
    </section>
  )
}
