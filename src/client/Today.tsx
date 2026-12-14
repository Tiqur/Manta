import { useEffect, useState } from 'react'
import { api } from './api.ts'
type Item = {
  id: string
  title: string
  kind: string
  reason: string
  minutes: number
  course: string
  day: string
  deadline: string
  targetId: string
  complete: boolean
  schedule?: { dueKey: string }
}
type Plan = {
  today: string
  tasks: Item[]
  targets: Item[]
  suggestions: Item[]
  profiles: { scope: string; note: string }[]
  courses: Item[]
}
export function Today({
  close,
  flush,
  reload,
}: {
  close: () => void
  flush: () => Promise<boolean>
  reload: () => Promise<void>
}) {
  const [data, set] = useState<Plan>(),
    [error, fail] = useState(''),
    [query, plan] = useState(''),
    [scope, select] = useState('*'),
    [busy, wait] = useState(false)
  async function load() {
    set(await api('today?' + query))
  }
  useEffect(() => {
    void load().catch(() => fail('Could not load Today.'))
  }, [query])
  async function change(body: object) {
    wait(true)
    fail('')
    try {
      await api('today', body)
      await load()
    } catch {
      fail('Could not save. Check the values and retry.')
    } finally {
      wait(false)
    }
  }
  async function start(t: Item, problem: string, format: string) {
    wait(true)
    try {
      if (!(await flush())) throw Error()
      const { active } = await api('workspace')
      await api('blocks', {
        id: crypto.randomUUID(),
        title: 'Focused check',
        mode: 'practice',
        problem,
        format,
        taskId: t.id,
        parent: active?.id ?? null,
        parentRevision: active?.revision ?? null,
      })
      await reload()
      close()
    } catch {
      fail('Could not start. Check the saved draft and try again.')
    } finally {
      wait(false)
    }
  }
  return (
    <section
      className="scratch"
      aria-label="Today planner"
      style={{ overflowY: 'auto', display: 'block', padding: 18 }}
    >
      <div className="row between">
        <h2>Today</h2>
        <button onClick={close}>Close</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {data && (
        <fieldset disabled={busy} style={{ border: 0, padding: 0, minWidth: 0 }}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const form = e.currentTarget
              void change({ action: 'add', ...Object.fromEntries(new FormData(form)) })
            }}
          >
            <input name="title" aria-label="Task title" placeholder="Manual task" maxLength={200} />
            <select name="targetId" aria-label="Task criterion">
              <option value="">Manual</option>
              {data.targets.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
            <input type="date" name="deadline" aria-label="Deadline" />
            <button>Add task</button>
          </form>
          <details>
            <summary>New assessment target</summary>
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                const form = e.currentTarget
                const fields = Object.fromEntries(new FormData(form))
                if (!fields.courseId) delete fields.courseId
                try {
                  const target = await api('targets', fields)
                  await change({ action: 'add', targetId: target.id })
                  form.reset()
                } catch {
                  fail('Could not create target.')
                }
              }}
            >
              <input name="title" placeholder="Target title" required />
              <select name="courseId">
                <option value="">General</option>
                {data.courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
              <select name="kind">
                {[
                  'definition',
                  'theorem',
                  'procedure',
                  'problem_family',
                  'connection',
                  'proof',
                ].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
              <input name="action" required placeholder="Skill to demonstrate" />
              <input name="countsWhen" required placeholder="What counts as success?" />
              <button>Create and add</button>
            </form>
          </details>
          {data.tasks.some((t) => !t.complete && t.day < data.today) && (
            <h4>Carry over from yesterday?</h4>
          )}
          {[...new Set(data.tasks.map((t) => t.course || 'General'))].map((group) => (
            <details key={group} open>
              <summary>{group}</summary>
              {data.tasks
                .filter((t) => (t.course || 'General') === group)
                .map((t) => (
                  <div
                    key={t.id}
                    style={{ paddingBlock: 10, borderBottom: '1px solid var(--edge)' }}
                  >
                    <strong>
                      {t.complete ? '✓ ' : ''}
                      {t.title}
                    </strong>{' '}
                    {t.deadline} <small>{t.reason}</small>
                    {t.schedule?.dueKey && <p>Next check · {t.schedule.dueKey}</p>}
                    {!t.complete && t.day < data.today && (
                      <button onClick={() => void change({ action: 'carry', id: t.id })}>
                        Carry over
                      </button>
                    )}
                    {!t.targetId ? (
                      <button onClick={() => void change({ action: 'toggle', id: t.id })}>
                        {t.complete ? 'Reopen' : 'Done'}
                      </button>
                    ) : (
                      !t.complete && (
                        <>
                          {['definition', 'theorem'].includes(t.kind) && (
                            <button
                              onClick={() =>
                                void start(
                                  t,
                                  `State ${t.title} from memory, including all conditions.`,
                                  'recall',
                                )
                              }
                            >
                              Quick Check · 5 min
                            </button>
                          )}
                          <form
                            onSubmit={(e) => {
                              e.preventDefault()
                              void start(
                                t,
                                String(new FormData(e.currentTarget).get('problem')),
                                'written',
                              )
                            }}
                          >
                            <textarea
                              name="problem"
                              aria-label="New exercise"
                              required
                              placeholder="Paste a fresh written problem"
                            />
                            <button>Start written check</button>
                          </form>
                        </>
                      )
                    )}
                  </div>
                ))}
            </details>
          ))}
          <details>
            <summary>Due / Suggested</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                plan(
                  new URLSearchParams(
                    Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>,
                  ).toString(),
                )
              }}
            >
              <input
                type="number"
                min="5"
                max="240"
                defaultValue="15"
                name="minutes"
                aria-label="Minutes"
              />
              <select name="device">
                <option value="phone">Phone</option>
                <option value="paper">Written</option>
              </select>
              <select name="energy">
                <option value="fresh">Fresh</option>
                <option value="low">Low energy</option>
              </select>
              <button>Suggest</button>
            </form>
            {data.suggestions.map((t) => (
              <p key={t.id}>
                {t.title} · {t.reason} · {t.minutes} min{' '}
                <button
                  onClick={() => void change({ action: 'add', targetId: t.id, reason: t.reason })}
                >
                  Accept
                </button>
              </p>
            ))}
          </details>
          <details>
            <summary>Learner profile</summary>
            <select value={scope} onChange={(e) => select(e.target.value)}>
              <option value="*">Global</option>
              {data.courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
            <form
              key={scope}
              onSubmit={(e) => {
                e.preventDefault()
                void change({
                  action: 'profile',
                  scope,
                  note: new FormData(e.currentTarget).get('note'),
                })
              }}
            >
              <textarea
                name="note"
                placeholder="Tutor preferences · 150 bytes"
                defaultValue={data.profiles.find((p) => p.scope === scope)?.note}
              />
              <button>Save profile</button>
            </form>
          </details>
        </fieldset>
      )}
    </section>
  )
}
