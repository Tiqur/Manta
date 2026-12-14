import { useEffect, useState } from 'react'
import { Check, ListTodo, X } from 'lucide-react'
import { api } from './api.ts'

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
}: {
  open: boolean
  close: () => void
  flush: () => Promise<boolean>
  reload: () => Promise<void>
  revision: string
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
                  <Check aria-hidden="true" />
                </label>
              )}
              <span className={task.complete ? 'doneTask' : undefined}>{task.title}</span>
              {task.deadline && <small>{task.deadline}</small>}
              {task.targetId && !task.complete && ['definition', 'theorem'].includes(task.kind) && (
                <button disabled={busy} onClick={() => void quickCheck(task)}>
                  Quick Check
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
