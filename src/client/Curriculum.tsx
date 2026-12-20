import { useEffect, useState } from 'react'
import type { Analysis, Change, CourseView, Scope } from '../shared/curriculum.ts'
import type { CardOffer, Choice } from '../shared/chat.ts'
import { skillLevels, targetKinds } from '../shared/evidence.ts'
import { api } from './api.ts'
import { Prose } from './Prose.tsx'

type Item = CourseView['topics'][number]
const scopes: Scope[] = ['included', 'uncertain', 'excluded']
const errorText = (e: unknown) =>
  (e as { body?: { message?: string } })?.body?.message ??
  'Could not save. Refresh and check your changes.'

function MappingEstimate({path,revision,choice,topic,revisit}:{path:string;revision:string;choice:Choice;topic:Item;revisit:boolean}) {
  const [label,show]=useState('Checking pages locally…')
  useEffect(()=>{
    let current=true
    show('Checking pages locally…')
    void api(path+'/estimate',{...choice,revision,section:topic.id,revisit}).then(({calls,usd,gaps})=>{
      if(current)show([`${calls} planned request${calls===1?'':'s'}`,usd===null?'Price unavailable':`Estimated $${Number(usd).toFixed(3)} with output reserve`,...gaps].join(' · '))
    }).catch(e=>{if(current)show(errorText(e))})
    return ()=>{current=false}
  },[path,revision,choice.model,choice.provider,choice.effort,topic.id,revisit])
  return <small>{revisit?'Rescan':'Remaining pages'} · {label}</small>
}

export function Curriculum({
  id,
  overview,
  focusSection,
  audit,
  choice,
  go,
  open,
  start,
  block,
  resume,
}: {
  id: string
  overview: boolean
  focusSection?: string
  audit?:{section:string;focus:string}
  choice: Choice
  go: (tab: string) => void
  open: (file: string, page: number) => void
  start?: (offer: CardOffer) => Promise<boolean>
  block?: (id: string) => void
  resume?: (id: string) => Promise<void>
}) {
  const [data, set] = useState<CourseView>(),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const [primary, select] = useState(''),
    [notes, note] = useState(''),
    [sectionNotes, setSectionNotes] = useState<Record<string, string>>(()=>audit?{[audit.section]:audit.focus}:{}),
    [proposal, review] = useState<Analysis>()
  const path = `courses/${encodeURIComponent(id)}/curriculum`
  const [now, tick] = useState(Date.now)
  const [filter, setFilter] = useState('All')
  const [expanded,expand]=useState<Record<string,boolean>>({})
  const [groups,regroup]=useState<{changes:Extract<Change,{op:'regroup'}>[];warnings:string[];revision:string}>()
  const job = data?.job
  const elapsed = job ? Math.max(0, Math.floor((now-job.progress.startedAt)/1000)) : 0
  useEffect(()=>{
    if(job || proposal) document.getElementById('course-analysis')?.scrollIntoView({block:'start'})
    else if(focusSection && data) document.getElementById(`section-${focusSection}`)?.scrollIntoView({block:'center'})
  },[job?.key,proposal?.key,focusSection,!!data])
  useEffect(() => {
    if (!job) return
    tick(Date.now())
    const timer = window.setInterval(() => tick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [job?.key])
  async function run(fn: () => Promise<void>) {
    wait(true)
    fail('')
    try {
      await fn()
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  async function refresh() {
    const next = await api(path)
    set(next)
    review(next.proposal)
  }
  useEffect(() => {
    void run(refresh)
  }, [id])
  useEffect(() => {
    if (!data?.running) return
    let cancelled = false
    let fetching = false
    const timer = window.setInterval(async () => {
      if (fetching) return
      fetching = true
      try {
        const next = await api(path)
        if (!cancelled) {
          set(next)
          review(next.proposal)
        }
      } catch (e) {
        if (!cancelled) fail(errorText(e))
      } finally {
        fetching = false
      }
    }, 2000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [data, path])
  const alert = error && (
    <p role="alert">
      {error} <button onClick={() => void run(refresh)}>Refresh</button>
    </p>
  )
  if (!data) return alert || <p>Loading curriculum…</p>
  const view = data
  const included = view.topics.filter((t) => t.effective === 'included')
  const active = (topic: Item) =>
    view.skills.filter((s) => s.active && topic.targets.includes(s.id))
  const rec = view.recommendations[0]
  const next =
    included.find((t) => t.id === rec?.id) ?? included.find((t) => !t.attempts) ?? included[0]
  const unplaced = view.skills.filter((s) => !view.topics.some((t) => t.targets.includes(s.id)))
  function change(c: Change) {
    return run(async () => {
      set(await api(path, { key: crypto.randomUUID(), revision: view.revision, changes: [c] }))
      review(undefined)
    })
  }
  async function study(t: Item, selected?: CourseView['skills'][number]) {
    const current: CourseView = await api(path)
    const item = current.topics.find((x) => x.id === t.id)
    const nextId = current.recommendations.find((r) => r.id === t.id && r.target)?.target
    const skill = selected ?? current.skills.find((s) => s.id === nextId)
    if (
      !item ||
      item.effective !== 'included' ||
      item.title !== t.title ||
      (skill &&
        (!item.targets.includes(skill.id) ||
          !current.skills.some((x) => x.id === skill.id && x.active)))
    ) {
      set(current)
      throw Error('Scope changed')
    }
    const card = current.recommendations.find((c) => c.id === t.id && c.target === skill?.id)?.card
    if (card && resume) return resume(card)
    if (
      !start ||
      !(await start({
        type: 'study-card',
        courseId: id,
        sectionId: t.id,
        difficulty: skill?.level,
        // A skill name is a learning objective, never a standalone assessed question.
        kind: 'lesson',
        brief: skill ? `Practice: ${skill.action}. Counts when: ${skill.countsWhen}. Use a fresh example. This guided block cannot award independent credit.` : undefined,
        topic: (skill?.title ?? t.title).slice(0, 200),
        targetIds: skill ? [skill.id] : [],
      }))
    )
      throw Error('Could not start study')
  }
  function analyze(section?: string, local = false, audit=false) {
    void run(async () => {
      const result = await api(path + '/analyze', {
        key: crypto.randomUUID(),
        revision: view.revision,
        primary,
        notes: section ? ((audit?'Compare existing checks with exercise demands. Cite and explain missing abilities only. ':'')+(sectionNotes[section] ?? '')).slice(0,1000) : notes,
        section,
        revisit: audit || (!!section && view.topics.find((t) => t.id === section)?.detail === 'mapped'),
        local,
        ...choice,
      })
      set({ ...view, running: true, job: { key: result.key, progress: result.progress } })
    })
  }
  function accept(andStudy = false) {
    if (!proposal) return
    void run(async () => {
      const next: CourseView = await api(path + '/accept', proposal)
      set(next)
      review(undefined)
      const t = next.topics.find((t) => t.id === proposal.section)
      if (andStudy && t && start) await study(t)
    })
  }
  const price = (
    <small>
      One model request · {choice.provider} / {choice.model || 'choose a model in Settings'} · {choice.effort} effort · up to
      42,000 excerpt characters. Provider rates apply.
    </small>
  )
  const build = (
    <div className="courseBox">
      <h3>{view.topics.length ? 'Update from materials' : 'Build your course'}</h3>
      {!view.files.length ? (
        <button onClick={() => go('Materials')}>Add materials</button>
      ) : (
        <>
          <label>
            Use as course outline
            <select value={primary} onChange={(e) => select(e.target.value)}>
              <option value="">{view.primary ? `Automatic · ${view.primary}` : 'Choose from materials'}</option>
              {view.files.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} · {f.pages} pages
                </option>
              ))}
            </select>
          </label>
          <label>
            What counts?{' '}
            <input
              value={notes}
              maxLength={1000}
              onChange={(e) => note(e.target.value)}
              placeholder="Optional · Chapters 2–7 and 10 only"
            />
          </label>
          {price}
          <div className="row">
            <button className="primary" onClick={() => analyze()} disabled={!choice.model || view.running}>
              Build course
            </button>
            <button disabled={view.running} onClick={() => analyze(undefined, true)}>Use headings offline</button>
            {view.topics.some(t=>t.source)&&<button disabled={view.running} onClick={()=>void run(async()=>regroup(await api(path+'/regroup')))}>Preview local regrouping</button>}
          </div>
          {groups&&<div className="courseBox">
            <strong>{groups.changes.length} local changes · no model calls</strong>
            {groups.warnings.map((s,i)=><p key={i}>{s}</p>)}
            {groups.changes.map(c=><div className="row" key={c.id}><Prose text={`${view.topics.find(t=>t.id===c.id)?.title} → ${c.excludeFurniture?'Excluded · book matter':view.topics.find(t=>t.id===c.parent)?.title}`}/><button onClick={()=>regroup({...groups,changes:groups.changes.filter(x=>x!==c)})}>Skip</button></div>)}
            <button disabled={!groups.changes.length||groups.revision!==view.revision||view.running} onClick={()=>void run(async()=>{set(await api(path,{revision:groups.revision,key:crypto.randomUUID(),changes:groups.changes}));regroup(undefined)})}>Apply grouping</button>
            <button onClick={()=>regroup(undefined)}>Dismiss</button>
          </div>}
        </>
      )}
      {overview && <button onClick={() => go('Curriculum')}>Set up manually</button>}
    </div>
  )
  const preview = proposal && (
    <div id="course-analysis" className="courseBox" role="region" aria-label="Review course proposal">
      <h3>Here’s what I understood</h3>
      <small>Review before saving · {proposal.section?`${proposal.skills.length} skills`:`${proposal.topics.length} sections`} · {proposal.dispatches} model calls · {proposal.gaps.length} gaps</small>
      {proposal.section && <p>Validated pages: {proposal.ranges.map(r=>r.from).join(', ') || 'none'}. Scanning does not establish mastery or guarantee coverage.</p>}
      {proposal.section && !proposal.skills.length && <p>No additions selected. Skipped skills remain unresolved.</p>}
      {proposal.gaps.map((g, i) => (
        <p key={i}>{g}</p>
      ))}
      {proposal.topics.map((t, i) => (
        <div className="courseReview" key={t.id}>
          <input
            aria-label="Proposed title"
            value={t.title}
            onChange={(e) =>
              review({
                ...proposal,
                topics: proposal.topics.map((a, j) =>
                  j === i ? { ...a, title: e.target.value } : a,
                ),
              })
            }
          />
          <select
            aria-label={`Scope of ${t.title}`}
            value={t.scope}
            onChange={(e) =>
              review({
                ...proposal,
                topics: proposal.topics.map((a, j) =>
                  j === i ? { ...a, scope: e.target.value as Scope } : a,
                ),
              })
            }
          >
            {scopes.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <small>
            {t.existing ? `Update · previously ${t.before}` : 'New section'} · {t.reason}{' '}
            {t.source && (
              <button onClick={() => open(t.source!.file, t.source!.from)}>
                pp. {t.source.from}–{t.source.to}
              </button>
            )}{' '}
            {t.dependencies?.map((r) => (
              <button key={r.file} onClick={() => open(r.file, r.from)}>
                Scope evidence · p. {r.from}
              </button>
            ))}{' '}
            <button
              onClick={() =>
                review({ ...proposal, topics: proposal.topics.filter((_, j) => j !== i).map(child =>
                  child.parent===t.id ? {...child,scope:child.scope==='included'?'uncertain':child.scope,
                    reason:'Chapter skipped · confirm section scope after acceptance'} : child) })
              }
            >
              Skip
            </button>
          </small>
        </div>
      ))}
      {!!proposal.skills.length && <p>{proposal.skills.length} selected · Skip any you don’t want to accept.</p>}
      {Array.from(Map.groupBy(proposal.skills,s=>s.link||s.sharedTitle?'Review possible matches':`${s.level} · ${s.kind}`))
        .sort(([a],[b])=>a.startsWith('Review')?-1:b.startsWith('Review')?1:skillLevels.findIndex(l=>a.startsWith(l))-skillLevels.findIndex(l=>b.startsWith(l)))
        .map(([group,skills])=><fieldset key={group}><legend>{group} ({skills.length})</legend>
        {skills.length>1&&<button onClick={()=>review({...proposal,skills:proposal.skills.filter(s=>!skills.includes(s)),complete:false})}>Skip group</button>}
        {skills.map(s => (
        <div key={s.id} className="row">
          <input
            aria-label="Skill title"
            value={s.title}
            onChange={(e) =>
              review({
                ...proposal,
                skills: proposal.skills.map(a =>
                  a.id === s.id ? { ...a, title: e.target.value } : a,
                ),
              })
            }
          />
          <small>
            {s.kind} · {s.level} · p. {s.page}
          </small>
          <select aria-label={`Level for ${s.title}`} value={s.level ?? 'standard'} onChange={(e) => {
            const level = e.target.value
            review({ ...proposal, skills: proposal.skills.map((a) => a.id === s.id ? { ...a, level } : a) })
          }}>{skillLevels.map((level) => <option key={level}>{level}</option>)}</select>
          <details open={!!s.link || !!s.sharedTitle}><summary>{s.link?'Link existing':'What counts'}</summary>
            {s.sharedTitle && <p>“{s.sharedTitle}” already names a different check. Review the suggested title or link an existing skill.</p>}
            <p>{s.evidence}</p>
            <select aria-label={`Link ${s.title}`} value={s.link??''} onChange={e=>review({...proposal,skills:proposal.skills.map(a=>a.id===s.id?{...a,link:e.target.value||undefined}:a)})}>
              <option value="">Create new skill</option>
              {view.skills.filter(a=>a.active).map(a=><option key={a.id} value={a.id}>{a.title}</option>)}
            </select>
            {s.link ? <p>Keep the existing skill and history.</p> : (['action','countsWhen'] as const).map(field=><label key={field}>{field==='action'?'Action':'Counts when'}<textarea maxLength={200} value={s[field]??''} onChange={e=>review({...proposal,skills:proposal.skills.map(a=>a.id===s.id?{...a,[field]:e.target.value}:a)})}/></label>)}
          </details>
          <button
            onClick={() =>
              review({
                ...proposal,
                skills: proposal.skills.filter(a => a.id !== s.id),
                complete: false,
              })
            }
          >
            Skip
          </button>
        </div>
      ))}</fieldset>)}
      <div className="row">
        <button
          className="primary"
          disabled={!proposal.section && !proposal.topics.length}
          onClick={() => accept()}
        >
          {proposal.section ? 'Accept skills' : 'Accept outline'}
        </button>
        {proposal.section && start && <button disabled={!proposal.skills.length} onClick={() => accept(true)}>Accept & start studying</button>}
        <button
          onClick={() =>
            void run(async () => {
              await api(path + '/dismiss', { key: proposal.key })
              review(undefined)
            })
          }
        >
          Discard proposal
        </button>
      </div>
    </div>
  )
  function row(t: Item, index: number) {
    const file = view.files.find((f) => f.id === t.source?.file),
      skills = active(t)
    const edit = (fields: Omit<Extract<Change, { op: 'edit' }>, 'id' | 'op'>) =>
      change({ op: 'edit', id: t.id, ...fields })
    return (
      <details id={`section-${t.id}`} open={focusSection===t.id || undefined} onToggle={e=>{const open=e.currentTarget.open;expand(old=>({...old,[t.id]:open}))}} key={t.id} className={'courseTopic' + (t.parent ? ' nestedTopic' : '')}>
        <summary>
          <Prose text={t.title} />
          <small>
            {t.effective} ·{' '}
            {t.stale
              ? 'source changed'
              : t.detail === 'mapped'
                ? 'mapped'
                : t.targets.length
                  ? 'partly mapped'
                  : 'outline only'}{' '}
            · {skills.length} skills · {t.attempts} attempts{t.pace ? ` · lectures ${t.pace}` : ''}
          </small>
        </summary>
        <p>
          {t.reason}{' '}
          {file && t.source && (
            <button onClick={() => open(file.id, t.source!.from)}>
              {file.name} · pp. {t.source.from}–{t.source.to}
            </button>
          )}
        </p>
        <div className="row">
          <label>
            Scope{' '}
            <select value={t.scope} onChange={(e) => void edit({ scope: e.target.value as Scope })}>
              {scopes.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label>
            Lectures{' '}
            <select
              value={t.pace ?? 'unknown'}
              onChange={(e) => void edit({ pace: e.target.value as Item['pace'] })}
            >
              {['unknown', 'partial', 'through'].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={!!t.familiar}
              onChange={(e) => void edit({ familiar: e.target.checked })}
            />{' '}
            Studied elsewhere
          </label>
        </div>
        {t.effective === 'included' && (
          <div className="row">
            <button disabled={!start} className="primary" onClick={() => void run(() => study(t))}>
              {skills.length ? 'Study' : 'Study directly'}
            </button>
            {file && !proposal && (
              <>
                <input aria-label={`Focus for ${t.title}`} placeholder="Optional focus, e.g. proof exercises" maxLength={1000} value={sectionNotes[t.id] ?? ''} onChange={(e) => setSectionNotes({ ...sectionNotes, [t.id]: e.target.value })} />
                <button disabled={!choice.model || t.stale || view.running} onClick={() => analyze(t.id)}>
                  {t.detail === 'mapped' ? 'Find more skills' : t.detail === 'partial' ? 'Continue mapping skills' : 'Map skills for study'}
                </button>
                {!!skills.length && <button disabled={!choice.model || t.stale || view.running} onClick={()=>analyze(t.id,false,true)}>Check for missing skills</button>}
                <small>{file.name} pp. {t.source?.from}–{t.source?.to} · up to 6 model requests · {choice.provider} / {choice.model} · {choice.effort} effort. Provider rates apply.</small>
                {expanded[t.id] && choice.model && !view.running && !t.stale && <>
                  <MappingEstimate path={path} revision={view.revision} choice={choice} topic={t} revisit={t.detail==='mapped'}/>
                  {!!skills.length && t.detail!=='mapped' && !!t.covered?.length && <MappingEstimate path={path} revision={view.revision} choice={choice} topic={t} revisit/>}
                </>}
              </>
            )}
          </div>
        )}
        {skills.map((s) => (
          <button
            key={s.id}
            disabled={!start || t.effective !== 'included'}
            onClick={() => void run(() => study(t, s))}
          >
            <Prose text={s.title} />
            <small>{s.kind} · {s.level}</small>
          </button>
        ))}
        {t.history.map((h, i) => (
          <button key={i} onClick={() => block?.(h.blockId)}>
            View attempt · {h.title}
          </button>
        ))}
        <details>
          <summary>Edit section & skills</summary>
          {!!view.files.length && (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget),
                  file = view.files.find((x) => x.id === f.get('file'))
                if (file)
                  void edit({
                    source: {
                      file: file.id,
                      stamp: file.stamp,
                      from: Number(f.get('from')),
                      to: Number(f.get('to')),
                    },
                  })
              }}
            >
              <select aria-label="Source file" name="file" defaultValue={t.source?.file}>
                {view.files.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
              <label>
                From{' '}
                <input
                  type="number"
                  min="1"
                  name="from"
                  defaultValue={t.source?.from ?? 1}
                  required
                />
              </label>
              <label>
                To{' '}
                <input type="number" min="1" name="to" defaultValue={t.source?.to ?? 1} required />
              </label>
              <button>Link pages</button>
            </form>
          )}
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              void edit({ title: String(new FormData(e.currentTarget).get('title')) })
            }}
          >
            <input
              aria-label="Section name"
              name="title"
              defaultValue={t.title}
              required
              maxLength={200}
            />
            <button>Rename</button>
          </form>
          <div className="row">
            <button disabled={!index} onClick={() => void edit({ move: index - 1 })}>
              Move up
            </button>
            <button
              disabled={index === view.topics.length - 1}
              onClick={() => void edit({ move: index + 1 })}
            >
              Move down
            </button>
            {t.locked && (
              <button onClick={() => void edit({ release: true })}>Release override</button>
            )}
          </div>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              void change({
                op: 'skill',
                id: t.id,
                skill: {
                  title: String(f.get('title')),
                  kind: f.get('kind') as (typeof targetKinds)[number],
                  level: String(f.get('level')),
                  action: String(f.get('action')??'').trim()||undefined,
                  countsWhen: String(f.get('countsWhen') ?? '').trim() || undefined,
                },
              })
            }}
          >
            <input
              name="title"
              aria-label="New skill"
              placeholder="New skill"
              required
              maxLength={200}
            />
            <select name="kind" aria-label="Skill type">
              {targetKinds.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            <select name="level" aria-label="Skill level" defaultValue="standard">{skillLevels.map((level) => <option key={level}>{level}</option>)}</select>
            <input name="action" aria-label="Skill action" placeholder="What to do (optional)" maxLength={200} />
            <input name="countsWhen" aria-label="Independent success criterion" placeholder="Counts when… (optional)" maxLength={200} />
            <button>Add skill</button>
          </form>
          <select
            aria-label="Link existing skill"
            value=""
            onChange={(e) => void change({ op: 'link', id: t.id, target: e.target.value })}
          >
            <option value="" disabled>
              Link existing skill…
            </option>
            {view.skills
              .filter((s) => !t.targets.includes(s.id))
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
          </select>
        </details>
      </details>
    )
  }
  return (
    <fieldset className="courseSurface" disabled={busy}>
      {alert}
      {job && <div id="course-analysis" className="courseBox courseJob">
        <div role="status"><strong>{job.progress.label}</strong> · {Math.floor(elapsed/60)}:{String(elapsed%60).padStart(2,'0')}
          <div>{job.progress.route}</div>
        </div>
        <button onClick={() => void run(async () => {
          await api(path + '/dismiss', { key: job.key })
          await refresh()
        })}>Cancel</button>
        <small>Edits invalidate analysis. Calls already sent may be billed.</small>
      </div>}
      {view.warnings.map((w, i) => (
        <p key={i}>{w}</p>
      ))}
      {preview}
      {overview ? (
        <>
          <h2>{view.title}</h2>
          {next ? (
            <div className="courseBox">
              <small>
                Next study block
                {rec ? ` · ${rec.minutes} min ${rec.range ? 'estimate' : 'time box'}` : ''}
              </small>
              <Prose text={rec?.title ?? next.title} />
              <p>{rec?.why ?? 'Included in your course outline.'}</p>
              <button
                className="primary"
                disabled={!start}
                onClick={() =>
                  void run(() =>
                    study(
                      next,
                      active(next).find((s) => s.id === rec?.target),
                    ),
                  )
                }
              >
                Start studying
              </button>
            </div>
          ) : (
            !proposal && build
          )}
          <div className="courseFacts">
            <section>
              <h3>Required</h3>
              {included.length} included ·{' '}
              {view.topics.filter((t) => t.effective === 'uncertain').length} uncertain
              <p>{view.known ? 'Confirmed scope' : 'Course boundaries unknown'}</p>
              <button onClick={() => go('Curriculum')}>Review curriculum</button>
            </section>
            <section>
              <h3>Keeping up</h3>
              {included.filter((t) => t.attempts).length}/{included.length} sections with practice
              <p>
                Lectures:{' '}
                {included
                  .filter((t) => t.pace)
                  .map((t) => `${t.pace} ${t.title} (${t.reported})`)
                  .join(', ') || 'unknown'}
              </p>
              <small>
                {included.filter((t) => !active(t).length).length} sections without skills ·
                workload unknown
              </small>
            </section>
            <section>
              <h3>Upcoming</h3>
              {view.nextEvent
                ? `${view.nextEvent.title} · ${view.nextEvent.date}`
                : 'No confirmed date'}
              <p>
                <button onClick={() => go('Calendar')}>Open calendar</button>
              </p>
            </section>
          </div>
        </>
      ) : (
        <>
          <h3>Curriculum · {included.length} included</h3>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              const form = e.currentTarget,
                f = new FormData(form)
              void change({
                op: 'add',
                title: String(f.get('title')),
                parent: String(f.get('parent')) || undefined,
              }).then(() => {
                form.reset()
              })
            }}
          >
            <input
              name="title"
              aria-label="New section"
              required
              maxLength={200}
              placeholder="Section or lecture topic"
            />
            <select name="parent" aria-label="Parent chapter">
              <option value="">Top level</option>
              {view.topics
                .filter((t) => !t.parent)
                .map((t) => (
                  <option value={t.id} key={t.id}>
                    {t.title}
                  </option>
                ))}
            </select>
            <button>Add section</button>
          </form>
          <label>
            <input
              type="checkbox"
              checked={view.known}
              disabled={!view.topics.length}
              onChange={(e) => void change({ op: 'boundaries', known: e.target.checked })}
            />{' '}
            I’ve confirmed the course boundaries
          </label>
          {!proposal && build}
          <div className="row courseFilters" aria-label="Filter sections">
            {['All', 'Included', 'Uncertain', 'Unmapped', 'Excluded'].map((name) => <button key={name} aria-pressed={filter === name} onClick={() => setFilter(name)}>{name}{name !== 'All' && ` (${view.topics.filter((t) => name === 'Unmapped' ? t.effective === 'included' && t.detail !== 'mapped' : t.effective === name.toLowerCase()).length})`}</button>)}
          </div>
          {(() => {
            const matches = (t: Item) => filter === 'All' || (filter === 'Unmapped' ? t.effective === 'included' && t.detail !== 'mapped' : t.effective === filter.toLowerCase())
            const furniture = (t: Item) => t.effective === 'excluded' && t.reason.startsWith('Front/back matter')
            const back = view.topics.filter((t) => matches(t) && furniture(t))
            return <>
              {view.topics.filter((t) => !t.parent && !furniture(t)).map((t) => {
                const children = view.topics.filter((child) => child.parent === t.id && !furniture(child))
                const visible = children.filter(matches)
                if (!children.length) return matches(t) ? row(t,view.topics.indexOf(t)) : null
                if (!matches(t) && !visible.length) return null
                return <details className="courseBox" key={t.id} open>
                  <summary><Prose text={t.title} /> <small>{children.length} sections · {children.filter((c) => c.detail === 'mapped').length} mapped</small></summary>
                  {row(t,view.topics.indexOf(t))}
                  <div className="courseChildren">{visible.map(c=>row(c,view.topics.indexOf(c)))}</div>
                </details>
              })}
              {!!back.length && <details><summary>Front &amp; back matter ({back.length} excluded)</summary>{back.map(c=>row(c,view.topics.indexOf(c)))}</details>}
            </>
          })()}
          {!!unplaced.length && <p>Unplaced skills: {unplaced.map((s) => s.title).join(', ')}</p>}
        </>
      )}
      {!!view.history.length && (
        <details>
          <summary>Change history</summary>
          {view.history.map((h) => (
            <p key={h.key}>
              {new Date(h.at).toLocaleDateString()} · {h.note}{' '}
              {h.canUndo && (
                <button onClick={() => void change({ op: 'undo', key: h.key })}>Undo</button>
              )}
            </p>
          ))}
        </details>
      )}
    </fieldset>
  )
}
