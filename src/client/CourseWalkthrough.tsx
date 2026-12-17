import { useState } from 'react'
import { Prose } from './Prose.tsx'

const titles = [
  '2 · Sequences',
  '3 · Cauchy criterion',
  '4 · Uniform convergence of $f_n \\to f$',
  '5 · Differentiation',
  '6 · Series',
  '7 · Integration',
  '10 · Compactness',
]
const files = [
  'Real_Analysis_II_Winter_2026_Professor_Lecture_Script.pdf',
  'Analysis textbook · 400 pages.pdf',
  'Exercise sheet 4.pdf',
  'Past exam 2025.pdf',
]
const tabs = ['Overview', 'Curriculum', 'Materials', 'Calendar', 'Readiness']

// This root mounts instead of App, so even a reset cannot create a personal session.
export function CourseWalkthrough() {
  const [tab, go] = useState('Courses'),
    [stage, setStage] = useState(0),
    [topics, setTopics] = useState(titles)
  const [skip, exclude] = useState<string[]>([]),
    [draft, compose] = useState('Can I prove this by contradiction?'),
    [page, inspect] = useState('')
  const [extra, notes] = useState(false),
    [failed, fail] = useState(false),
    [date, schedule] = useState('2027-02-12')
  const week = stage === 4,
    accepted = stage >= 3
  const next =
    topics.slice(week ? 2 : 0).find((x) => !skip.includes(x)) ??
    topics.find((x) => !skip.includes(x))
  const toggle = (title: string) =>
    exclude(skip.includes(title) ? skip.filter((x) => x !== title) : [...skip, title])
  const review = () => {
    setStage(2)
    go('Curriculum')
  }
  function build() {
    if (!stage) setStage(1)
    else review()
  }
  return (
    <main className="drawer" aria-label="Courses">
      <div className="row between">
        <small>Walkthrough · simulated semester</small>
        <button onClick={() => location.reload()}>Reset</button>
      </div>
      <div className="row">
        <button onClick={() => go('Study')}>Back to study</button>
        <button onClick={() => go('Overview')}>Real Analysis II</button>
        <button onClick={() => go('Algebra')}>Linear Algebra</button>
        <button
          onClick={() => {
            setStage(4)
            go('Overview')
          }}
        >
          Week six
        </button>
      </div>
      {tab === 'Courses' || tab === 'Study' ? (
        <section className="courseSurface">
          <h2>Study stream</h2>
          <button onClick={() => go('Materials')}>Courses</button>
          {page && (
            <div className="courseBox">
              <Prose text={page} />
              <button onClick={() => inspect('')}>Pause</button>
            </div>
          )}
          <textarea aria-label="Draft" value={draft} onChange={(e) => compose(e.target.value)} />
        </section>
      ) : tab === 'Algebra' ? (
        <div className="courseBox">
          Linear Algebra · Quiz Thursday · 15 min application
          <button onClick={() => go('Overview')}>Return to Real Analysis II</button>
        </div>
      ) : (
        <>
          <h2>Real Analysis II</h2>
          <nav className="settingsTabs courseTabs">
            {tabs.map((t) => (
              <button key={t} aria-pressed={tab === t} onClick={() => go(t)}>
                {t}
              </button>
            ))}
          </nav>
          <div className="courseSurface">
            {tab === 'Materials' && (
              <div
                className="courseBox"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  if (!stage) setStage(1)
                }}
              >
                {!stage ? (
                  <>
                    <p>Drop the semester here to simulate an upload. No files are read.</p>
                    <button onClick={build}>Use sample materials</button>
                    <button
                      onClick={() => {
                        setTopics([])
                        setStage(3)
                        go('Curriculum')
                      }}
                    >
                      Set up manually
                    </button>
                  </>
                ) : (
                  <>
                    {files.map((f) => (
                      <p key={f}>{f}</p>
                    ))}
                    {failed ? (
                      <p role="alert">
                        One unreadable scan <button onClick={() => fail(false)}>Retry scan</button>
                      </p>
                    ) : (
                      <button onClick={() => fail(true)}>Simulate unreadable scan</button>
                    )}
                    {!accepted ? (
                      <button className="primary" onClick={review}>
                        Build course
                      </button>
                    ) : (
                      <button onClick={() => notes(true)}>Add lecture notes</button>
                    )}
                    {extra && (
                      <p>
                        Notes include chapter 6, but the lecturer said to skip it.{' '}
                        <button
                          onClick={() => {
                            exclude([...new Set([...skip, titles[4]])])
                            notes(false)
                          }}
                        >
                          Keep lecturer’s correction
                        </button>
                      </p>
                    )}
                  </>
                )}
              </div>
            )}
            {tab === 'Calendar' && (
              <label>
                Final exam{' '}
                <input type="date" value={date} onChange={(e) => schedule(e.target.value)} />
              </label>
            )}
            {(tab === 'Readiness' || tab === 'Overview') &&
              (!accepted ? (
                <button onClick={() => (stage === 2 ? go('Curriculum') : go('Materials'))}>
                  {['Add materials', 'Build course', 'Resume review'][stage]}
                </button>
              ) : (
                <>
                  <div className="courseBox">
                    <small>
                      {week ? 'Week 6 · 90 minutes · assignment due Friday' : 'First session'}
                    </small>
                    {next && (
                      <>
                        <Prose text={next} />
                        <p>
                          {week
                            ? 'Lectures through chapter 4 · recorded practice through 3'
                            : 'First required topic in the script'}
                        </p>
                        <button
                          className="primary"
                          onClick={() => {
                            inspect(next)
                            go('Study')
                          }}
                        >
                          Start studying
                        </button>
                      </>
                    )}
                  </div>
                  <p>
                    {topics.length - skip.length} included ·{' '}
                    {week ? '2 sections with evidence' : 'No independent checks yet'} · remaining
                    workload unknown · Final {date}
                  </p>
                  <button onClick={() => go('Curriculum')}>Inspect evidence and scope</button>
                  {week && (
                    <div className="courseBox">
                      {skip.includes(titles[4]) ? (
                        <>
                          <p>change_course · Chapter 6 excluded from future plans</p>
                          <button onClick={() => toggle(titles[4])}>Undo</button>
                        </>
                      ) : (
                        <button onClick={() => toggle(titles[4])}>
                          Tell Manta “We’re skipping chapter 6”
                        </button>
                      )}
                    </div>
                  )}
                </>
              ))}
            {tab === 'Curriculum' && (
              <>
                {stage === 2 && (
                  <>
                    <h3>Here’s what I understood</h3>
                    <p>
                      Script order · chapters 2–7 and 10 only. Past exam suggests proofs; confirm
                      the date in Calendar. {failed && 'Scan unresolved.'}
                    </p>
                  </>
                )}
                {topics.map((title, i) => (
                  <details className="courseTopic" key={title}>
                    <summary>
                      <Prose text={title} />
                      <small>{skip.includes(title) ? 'Excluded' : 'Included'}</small>
                    </summary>
                    <p>
                      {i < 7 ? `Syllabus p. 1 · Script p. ${12 * i + 1}` : 'Reported by learner'} ·{' '}
                      {week && i < 2 ? 'Independent check recorded' : 'No practice yet'}
                    </p>
                    <button onClick={() => toggle(title)}>
                      {skip.includes(title) ? 'Restore' : 'Exclude'}
                    </button>
                  </details>
                ))}
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const title = String(new FormData(e.currentTarget).get('title')).trim()
                    if (title && !topics.includes(title)) setTopics([...topics, title])
                    e.currentTarget.reset()
                  }}
                >
                  <input
                    name="title"
                    aria-label="Lecture topic"
                    placeholder="Arzelà–Ascoli"
                    required
                  />
                  <button>Add topic</button>
                </form>
                {!accepted && (
                  <button
                    className="primary"
                    onClick={() => {
                      setStage(3)
                      go('Overview')
                    }}
                  >
                    Accept outline
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </main>
  )
}
