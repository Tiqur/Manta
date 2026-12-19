import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, ListTodo, Pencil, Trash2, X } from 'lucide-react'
import { api } from './api.ts'
import { formatRecordedTime } from './StudyBlocks.tsx'
import { Prose } from './Prose.tsx'
import { useConfirm } from './ConfirmDialog.tsx'
import type { StudyQueueItem, TaskMode } from '../shared/chat.ts'
import { taskModeLabels, taskModes } from '../shared/chat.ts'

type Task = {
  id: string
  title: string
  kind: string | null
  mode?: TaskMode | null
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
  replan,
  rollover,
  open,
  close,
  flush,
  reload,
  revision,
  sessionId,
  studyQueue = [],
  onOpenStudy,
  queueBusy = false,
}: {
  rollover?:{day:string;start?:()=>void}
  replan?:()=>void
  open: boolean
  close: () => void
  flush: () => Promise<boolean>
  reload: () => Promise<void>
  revision: string
  sessionId?: string
  studyQueue?: StudyQueueItem[]
  onOpenStudy?: (item: StudyQueueItem) => void
  queueBusy?: boolean
}) {
  const [tasks, setTasks] = useState<Task[]>()
  const [unscheduled, setUnscheduled] = useState<Task[]>([])
  const [change, refresh] = useState(0)
  const [dismissed,dismiss] = useState('')
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editGroup, setEditGroup] = useState('')
  const [editDeadline, setEditDeadline] = useState('')
  const [editMode, setEditMode] = useState<TaskMode | ''>('')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const { confirm, dialog } = useConfirm()

  useEffect(() => {
    let current = true
    void api('today')
      .then((data) => {
        if (current) {
          setTasks(data.sessionId === sessionId ? data.plan : [])
          setUnscheduled(data.unscheduled)
        }
      })
      .catch(() => {
        if (current) fail('Could not load session plan.')
      })
    return () => {
      current = false
    }
  }, [revision,sessionId,change])

  async function toggle(task: Task) {
    wait(true)
    fail('')
    try {
      await api('today', { action: 'toggle', id: task.id,sessionId })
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
    if (
      !(await confirm({
        title: 'Remove task?',
        message: `Remove “${task.title}” from this Session Plan? The to-do stays saved.`,
        confirmLabel: 'Remove',
        danger: true,
      }))
    )
      return
    wait(true)
    fail('')
    try {
      await api('today', { action: 'unschedule', id: task.id,sessionId })
      setTasks((items) => items?.filter((item) => item.id !== task.id))
      refresh(n=>n+1)
    } catch {
      fail('Could not remove task.')
    } finally {
      wait(false)
    }
  }

  async function schedule(task: Task) {
    wait(true)
    fail('')
    try {
      await api('today',{action:'schedule',id:task.id,sessionId})
      refresh(n=>n+1)
    } catch {
      fail('Could not add that to-do to this session.')
    } finally { wait(false) }
  }

  async function archiveStudy(item: StudyQueueItem) {
    if (
      !(await confirm({
        title: 'Remove from study queue?',
        message: `Remove “${item.title}” from the Study queue? Its transcript and study evidence are kept.`,
        confirmLabel: 'Remove card',
        danger: true,
      }))
    )
      return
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

  function startEdit(task: Task) {
    fail('')
    setEditingId(task.id)
    setEditTitle(task.title)
    setEditGroup(task.groupTitle ?? '')
    setEditDeadline(task.deadline ?? '')
    setEditMode(task.mode ?? '')
  }

  function cancelEdit() {
    setEditingId(null)
    fail('')
  }

  async function saveEdit(task: Task) {
    const title = editTitle.trim()
    if (!title) {
      fail('Task title cannot be empty.')
      return
    }
    const groupTitle = editGroup.trim() || null
    const deadline = editDeadline || null
    const mode = editMode || null
    wait(true)
    fail('')
    try {
      await api('today', {
        action: 'edit',
        id: task.id,
        sessionId,
        title,
        groupTitle,
        deadline,
        mode,
      })
      setTasks((items) =>
        items?.map((item) =>
          item.id === task.id ? { ...item, title, groupTitle, deadline, mode } : item,
        ),
      )
      setEditingId(null)
    } catch (e) {
      fail((e as Error).message || 'Could not save task.')
    } finally {
      wait(false)
    }
  }

  async function moveTask(task: Task, direction: -1 | 1) {
    const items = tasks ?? []
    const ungrouped = items.filter((item) => !item.groupTitle)
    const groups = new Map<string, Task[]>()
    for (const item of items) {
      if (!item.groupTitle) continue
      const list = groups.get(item.groupTitle) ?? []
      list.push(item)
      groups.set(item.groupTitle, list)
    }
    const list = task.groupTitle ? groups.get(task.groupTitle) ?? [] : ungrouped
    const index = list.findIndex((item) => item.id === task.id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= list.length) return
    const reordered = [...list]
    const [moved] = reordered.splice(index, 1)
    reordered.splice(target, 0, moved)
    if (task.groupTitle) groups.set(task.groupTitle, reordered)
    const next = [
      ...(task.groupTitle ? ungrouped : reordered),
      ...[...groups.values()].flat(),
    ]
    wait(true)
    fail('')
    try {
      await api('today', { action: 'reorder', ids: next.map((item) => item.id),sessionId })
      setTasks(next)
    } catch (e) {
      fail((e as Error).message || 'Could not reorder tasks.')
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

  function renderTask(task: Task, index: number, total: number) {
    const isExpanded = !!expanded[task.id]
    const isEditing = editingId === task.id
    const isOverdue = !!task.schedule?.due && !task.complete
    const statusClass = task.complete
      ? 'planItem-done'
      : isOverdue
        ? 'planItem-overdue'
        : task.targetId
          ? 'planItem-target'
          : 'planItem-manual'
    const hasDetails = !!(task.reason || task.deadline || task.schedule?.lastFailureMode || task.kind || task.mode)

    return (
      <li key={task.id} className={`planItem ${statusClass}${task.mode ? ` planMode-${task.mode}` : ''}`}>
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
          {isEditing ? (
            <form
              className="planEditForm"
              onSubmit={(e) => {
                e.preventDefault()
                void saveEdit(task)
              }}
            >
              <label className="planEditField">
                <span>Title</span>
                <input
                  aria-label="Task title"
                  value={editTitle}
                  maxLength={200}
                  autoFocus
                  onChange={(e) => setEditTitle(e.target.value)}
                />
              </label>
              <label className="planEditField">
                <span>Group</span>
                <input
                  aria-label="Task group"
                  value={editGroup}
                  maxLength={120}
                  placeholder="No group"
                  onChange={(e) => setEditGroup(e.target.value)}
                />
              </label>
              <label className="planEditField">
                <span>Mode</span>
                <select
                  aria-label="Task mode"
                  value={editMode}
                  onChange={(e) => setEditMode(e.target.value as TaskMode | '')}
                >
                  <option value="">No mode</option>
                  {taskModes.map((mode) => (
                    <option key={mode} value={mode}>
                      {taskModeLabels[mode]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="planEditField">
                <span>Deadline</span>
                <input
                  aria-label="Task deadline"
                  type="date"
                  value={editDeadline}
                  onChange={(e) => setEditDeadline(e.target.value)}
                />
              </label>
              <div className="planEditActions">
                <button type="submit" className="planEditSave" disabled={busy}>
                  Save
                </button>
                <button
                  type="button"
                  className="planEditCancel"
                  disabled={busy}
                  onClick={cancelEdit}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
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
                {task.mode && <span className={`taskModeBadge mode-${task.mode}`}>{taskModeLabels[task.mode]}</span>}
                {task.kind && <span className={`planKindBadge kind-${task.kind}`}>{task.kind}</span>}
              </div>
              {isExpanded && (
                <div className="planItemDetails">
                  {task.reason && <p className="planReason">{task.reason}</p>}
                  <div className="planDetailMeta">
                    {task.mode && <span>Mode: {taskModeLabels[task.mode]}</span>}
                    {task.deadline && <span>Due {task.deadline}</span>}
                    {task.schedule?.due && !task.complete && (
                      <span className="planOverdueTag">Review due</span>
                    )}
                    {task.schedule?.lastFailureMode && (
                      <span>Last friction: {task.schedule.lastFailureMode}</span>
                    )}
                    {task.groupTitle && <span>Group: {task.groupTitle}</span>}
                    {!hasDetails && !task.groupTitle && <span>Manual session item</span>}
                  </div>
                  {task.targetId && !task.complete && ['definition', 'theorem'].includes(task.kind ?? '') && (
                    <button
                      type="button"
                      className="planQuickCheckBtn"
                      disabled={busy || queueBusy}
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
                  <button disabled={busy || queueBusy} onClick={() => void quickCheck(task)}>
                    Quick Check
                  </button>
                )}
            </>
          )}
        </div>
        {!isEditing && (
          <div className="taskMeta">
            {task.deadline && !isExpanded && <small>Due {task.deadline}</small>}
            <button
              type="button"
              className="planIconBtn planMoveBtn"
              aria-label={`Move ${task.title} up`}
              title="Move up"
              disabled={busy || index === 0}
              onClick={() => void moveTask(task, -1)}
            >
              <ArrowUp size={13} />
            </button>
            <button
              type="button"
              className="planIconBtn planMoveBtn"
              aria-label={`Move ${task.title} down`}
              title="Move down"
              disabled={busy || index === total - 1}
              onClick={() => void moveTask(task, 1)}
            >
              <ArrowDown size={13} />
            </button>
            <button
              type="button"
              className="planIconBtn planExpandBtn"
              aria-label={isExpanded ? `Hide details for ${task.title}` : `Show details for ${task.title}`}
              onClick={() => setExpanded((prev) => ({ ...prev, [task.id]: !prev[task.id] }))}
            >
              {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            <button
              type="button"
              className="planIconBtn planEditBtn"
              aria-label={`Edit ${task.title}`}
              title="Edit task"
              disabled={busy}
              onClick={() => startEdit(task)}
            >
              <Pencil size={13} />
            </button>
            <button
              className="removeTask"
              aria-label={`Remove ${task.title}`}
              title="Remove from plan · keep to-do"
              disabled={busy}
              onClick={() => void remove(task)}
            >
              <Trash2 />
            </button>
          </div>
        )}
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
        {replan && <button type="button" onClick={replan}>Replan</button>}
        <button type="button" className="closePlan" aria-label="Close Session Plan" onClick={close}>
          <X />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {rollover && dismissed!==rollover.day && <div className="memoryItem">
        <small>Last studied {rollover.day}. {rollover.start ? 'Start a new study day?' : 'Finish or save your current work before starting a new day.'}</small>
        <div className="row"><button onClick={()=>dismiss(rollover.day)}>Keep going</button>
        {rollover.start && <button onClick={rollover.start}>Start new day</button>}</div>
      </div>}
      {tasks?.length === 0 && (
        <small className="planEmpty">No steps yet. Click Plan my session to build one.</small>
      )}
      {ungrouped.length > 0 && (
        <ul>{ungrouped.map((task, index) => renderTask(task, index, ungrouped.length))}</ul>
      )}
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
            <ul>{items.map((task, index) => renderTask(task, index, items.length))}</ul>
          </details>
        )
      })}
      {unscheduled.length > 0 && (
        <details className="planGroup unscheduledTasks">
          <summary className="planGroupHeader">Unscheduled to-dos <small className="planGroupCount">{unscheduled.length}</small></summary>
          <ul>{unscheduled.map(task=><li className="row between" key={task.id}>
            <div><Prose text={task.title} />{task.mode && <span className={`taskModeBadge mode-${task.mode}`}>{taskModeLabels[task.mode]}</span>}{task.deadline && <small> Due {task.deadline}</small>}</div>
            <button type="button" disabled={!sessionId || queueBusy || busy} aria-label={`Add to plan: ${task.title}`} onClick={()=>void schedule(task)}>Add to plan</button>
          </li>)}</ul>
        </details>
      )}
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
      {dialog}
    </section>
  )
}
