import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AssessmentFeedback } from './AssessmentFeedback.tsx'
import { createRoot } from 'react-dom/client'
import {CourseWalkthrough} from './CourseWalkthrough.tsx'
import {
  ArrowUp,
  ArrowRight,
  Bookmark,
  Brain,
  BookOpen,
  ImagePlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CirclePause,
  Clock3,
  Copy,
  Pencil,
  Lightbulb,
  MessageSquareDashed,
  PanelLeft,
  Settings2,
  Square,
  X,
  Minus,
  RotateCcw,
  NotebookPen,
  Plus,
  Library,
  ListTodo,
} from 'lucide-react'
import { Prose } from './Prose.tsx'
import '@fontsource-variable/source-sans-3'
import '@fontsource-variable/jetbrains-mono'
import 'katex/dist/katex.min.css'
import './style.css'
import { Settings } from './Settings.tsx'
import { MemoryPage } from './Memory.tsx'
import { ClosedSessionSummary } from './ClosedSessionSummary.tsx'
import { Today } from './Today.tsx'
import { Geometry, Visual, VisualSkeleton } from './Geometry.tsx'
import { CoursesPanel, DocumentViewer, tintDarkCanvas, useDarkPages } from './Courses.tsx'
import { Notebook } from './Notebook.tsx'
import { AssignmentTracker, BlockHeader, StudyBriefView } from './StudyBlocks.tsx'
import { lessons, general } from './lessons.ts'
import { applyTheme, readTheme } from './theme.ts'
import { api, defaultModel, stream, type Status } from './api.ts'
import { formatMinutes, formatMinutesLong } from '../shared/pacing.ts'
import {
  DEFAULT_OPENROUTER_MODEL,
  MAX_MESSAGE_ATTACHMENTS,
  type Choice,
  type Message,
  type ModelRole,
  type PageMark,
  type RoleOverrides,
  type StudyQueueItem,
  type TaskChange,
  type TaskOffer,
  type ProfileOffer,
  type TurnAttachment,
  taskModeLabels,
} from '../shared/chat.ts'
import { demo, usePersonal } from './personal.ts'
import { parseRoleOverrides, resolveRoleChoice } from './model-choice.ts'
import { parseAddTaskCommand } from './local-command.ts'
import { useConfirm } from './ConfirmDialog.tsx'
import { SessionBriefingWidget } from './SessionBriefingWidget.tsx'

type Block = {
  id: number
  elapsed: number
  turns: Message[]
  done?: boolean
  draft?: string
  scratch?: Message[]
  note?: string
}
const block = (id: number): Block => ({ id, elapsed: 0, turns: [] })
function TaskOfferCard({
  offer,
  onAddTasks,
}: {
  offer: TaskOffer
  onAddTasks?: (tasks: TaskOffer['tasks']) => Promise<void>
}) {
  const [selected, setSelected] = useState<Set<number>>(
    () => new Set(offer.tasks.map((_, i) => i)),
  )
  const [busy, setBusy] = useState(false)
  const [added, setAdded] = useState<number | null>(null)
  const [error, setError] = useState('')
  const single = offer.tasks.length === 1 && !offer.planTitle
  async function add(tasks: TaskOffer['tasks']) {
    if (!onAddTasks || busy || !tasks.length) return
    setBusy(true)
    setError('')
    try {
      await onAddTasks(tasks)
      setAdded(tasks.length)
    } catch {
      setError('Could not add those tasks. They may link to a removed target.')
    } finally {
      setBusy(false)
    }
  }
  if (single) {
    const task = offer.tasks[0]
    return (
      <article className="studyCard taskOffer" aria-label={`Suggested task: ${task.title}`}>
        <div>
          <small>Suggested task</small>
          <div className="taskOfferTitleRow">
            <strong className="taskOfferTitle">{task.title}</strong>
            {task.mode && (
              <span className={`taskModeBadge mode-${task.mode}`}>{taskModeLabels[task.mode]}</span>
            )}
          </div>
          {task.reason && <p className="taskOfferReason">{task.reason}</p>}
          {task.deadline && <small>Due {task.deadline}</small>}
        </div>
        <button
          className="primary"
          disabled={!onAddTasks || busy || added !== null}
          onClick={() => void add([task])}
        >
          {added !== null ? 'Added to Session Plan' : busy ? 'Adding…' : 'Add to Session Plan'}
        </button>
        {error && <p role="alert">{error}</p>}
      </article>
    )
  }
  const chosen = offer.tasks.filter((_, i) => selected.has(i))
  return (
    <article
      className="studyCard taskOffer taskOfferPlan"
      aria-label={`Suggested tasks${offer.planTitle ? `: ${offer.planTitle}` : ''}`}
    >
      <div className="taskOfferHeader">
        <small>Suggested tasks</small>
        {offer.planTitle && <strong className="taskOfferTitle">{offer.planTitle}</strong>}
      </div>
      <ul className="taskOfferList">
        {offer.tasks.map((task, i) => (
          <li key={`${i}-${task.title}`}>
            <label className="taskOfferItem">
              <input
                type="checkbox"
                aria-label={task.title}
                checked={selected.has(i)}
                disabled={busy || added !== null}
                onChange={(e) =>
                  setSelected((current) => {
                    const next = new Set(current)
                    if (e.target.checked) next.add(i)
                    else next.delete(i)
                    return next
                  })
                }
              />
              <span>
                <span className={added !== null ? 'taskOfferDone' : undefined}>
                  {task.title}
                </span>{' '}
                {task.mode && (
                  <span className={`taskModeBadge mode-${task.mode}`}>
                    {taskModeLabels[task.mode]}
                  </span>
                )}
                {task.reason && <small>{task.reason}</small>}
                {task.deadline && <small>Due {task.deadline}</small>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="taskOfferFooter">
        {added !== null ? (
          <small>Added {added} task{added === 1 ? '' : 's'} to Session Plan.</small>
        ) : (
          <button
            className="primary"
            disabled={!onAddTasks || busy || !chosen.length}
            onClick={() => void add(chosen)}
          >
            {busy ? 'Adding…' : `Add selected (${chosen.length})`}
          </button>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </article>
  )
}

function ProfileOfferCard({
  offer,
  onSaveProfile,
}: {
  offer: ProfileOffer
  onSaveProfile?: (offer: ProfileOffer) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [skipped, setSkipped] = useState(false)
  const [error, setError] = useState('')
  if (skipped) return null
  const scope = offer.scope === '*' ? 'Global' : offer.scopeTitle ?? offer.scope
  async function save() {
    if (!onSaveProfile || busy) return
    setBusy(true)
    setError('')
    try {
      await onSaveProfile(offer)
      setSaved(true)
    } catch {
      setError('Could not update the learner profile.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <article
      className="studyCard profileOffer"
      aria-label={`Suggested profile update: ${scope}`}
    >
      <div>
        <small>Suggested learner profile</small>
        <strong className="taskOfferTitle">{scope}</strong>
        <p className="profileOfferNote">{offer.note}</p>
      </div>
      {saved ? (
        <span className="profileSaved">Profile updated</span>
      ) : (
        <div className="row profileOfferActions">
          <button className="primary" disabled={!onSaveProfile || busy} onClick={() => void save()}>
            {busy ? 'Updating…' : 'Update profile'}
          </button>
          <button disabled={busy} onClick={() => setSkipped(true)}>
            Skip
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </article>
  )
}

function TaskChangeCard({ change, refresh }: {
  change: Extract<NonNullable<Message['artifact']>, { type: 'task-change' }>
  refresh?: () => void
}) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const label = { done: 'Mark done', reopen: 'Reopen', delete: 'Remove task' }[change.operation]
  return <article className="studyCard" aria-label="Suggested task change">
    <div><small>{label}</small><div>{change.title}</div></div>
    <button className="primary" disabled={!refresh || state === 'saving' || state === 'saved'} onClick={async () => {
      setState('saving')
      try {
        await api('today', { action: 'manage', id: change.id, operation: change.operation })
        setState('saved')
        refresh?.()
      } catch { setState('error') }
    }}>{state === 'saved' ? 'Applied' : state === 'saving' ? 'Applying…' : label}</button>
    {state === 'error' && <p role="alert">Could not update this task.</p>}
  </article>
}

function TaskChangeGroupCard({ changes, refresh }: {
  changes: TaskChange[]
  refresh?: () => void
}) {
  const [selected, setSelected] = useState<Set<number>>(
    () => new Set(changes.map((_, i) => i)),
  )
  const [applied, setApplied] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const selectable = changes.map((_, i) => i).filter((i) => !applied.has(i))
  const chosen = selectable.filter((i) => selected.has(i))
  const allSelected = selectable.length > 0 && selectable.every((i) => selected.has(i))
  const allApplied = applied.size === changes.length
  const operation =
    chosen.length > 0 && chosen.every((i) => changes[i].operation === changes[chosen[0]].operation)
      ? changes[chosen[0]].operation
      : undefined
  const actionLabel =
    operation === 'delete'
      ? `Remove selected (${chosen.length})`
      : operation === 'done'
        ? `Mark selected done (${chosen.length})`
        : operation === 'reopen'
          ? `Reopen selected (${chosen.length})`
          : `Apply selected (${chosen.length})`
  async function apply() {
    if (!refresh || busy || !chosen.length) return
    setBusy(true)
    setError('')
    const targets = chosen.map((i) => ({ index: i, change: changes[i] }))
    const results = await Promise.allSettled(
      targets.map(({ change }) =>
        api('today', { action: 'manage', id: change.id, operation: change.operation }),
      ),
    )
    const done = results.flatMap((result, k) =>
      result.status === 'fulfilled' ? [targets[k].index] : [],
    )
    const failed = results.length - done.length
    if (done.length) {
      setApplied((current) => new Set([...current, ...done]))
      refresh()
    }
    if (failed) setError(`Could not update ${failed} selected task${failed === 1 ? '' : 's'}.`)
    setBusy(false)
  }
  return (
    <article className="studyCard taskChangeGroup" aria-label="Suggested task changes">
      <div className="taskChangeHeader">
        <small>Suggested task changes · {changes.length}</small>
        <label className="taskChangeSelectAll">
          <input
            type="checkbox"
            checked={allSelected}
            disabled={!refresh || busy || !selectable.length}
            onChange={(event) => {
              if (!event.target.checked) {
                // Clicking an already-checked Select All is a no-op.
                setSelected((current) => new Set(current))
                return
              }
              setSelected(new Set(selectable))
            }}
          />
          <span>Select All</span>
        </label>
      </div>
      <ul className="taskOfferList taskChangeList">
        {changes.map((change, i) => {
          const label = { done: 'Mark done', reopen: 'Reopen', delete: 'Remove task' }[
            change.operation
          ]
          const isApplied = applied.has(i)
          return (
            <li key={`${i}-${change.id}-${change.operation}`}>
              <label className="taskOfferItem taskChangeItem">
                <input
                  type="checkbox"
                  aria-label={`${label} ${change.title}`}
                  checked={selected.has(i)}
                  disabled={!refresh || busy || isApplied}
                  onChange={(event) =>
                    setSelected((current) => {
                      const next = new Set(current)
                      if (event.target.checked) next.add(i)
                      else next.delete(i)
                      return next
                    })
                  }
                />
                <span>
                  <small>{label}</small>
                  <span className={isApplied ? 'taskOfferDone' : undefined}>{change.title}</span>
                </span>
                {isApplied && <small className="taskChangeApplied">Applied</small>}
              </label>
            </li>
          )
        })}
      </ul>
      <div className="taskChangeFooter taskOfferFooter">
        <button
          className="primary"
          disabled={!refresh || busy || allApplied || !chosen.length}
          onClick={() => void apply()}
        >
          {allApplied ? 'Applied' : busy ? 'Applying…' : actionLabel}
        </button>
        {error && <p role="alert">{error}</p>}
      </div>
    </article>
  )
}

type ArtifactGroup =
  | { key: string; artifact: NonNullable<Message['artifact']> }
  | { key: string; taskChanges: TaskChange[] }

function groupArtifacts(
  artifacts: NonNullable<Message['briefing']>['artifacts'],
): ArtifactGroup[] {
  const list = artifacts ?? []
  const changes = list.filter((artifact): artifact is TaskChange => artifact.type === 'task-change')
  const firstChange = changes.length
    ? list.findIndex((artifact) => artifact.type === 'task-change')
    : -1
  const groups: ArtifactGroup[] = []
  list.forEach((artifact, j) => {
    if (artifact.type === 'task-change') {
      if (j === firstChange) groups.push({ key: `${j}-task-change`, taskChanges: changes })
      return
    }
    groups.push({ key: `${j}-${artifact.type}`, artifact })
  })
  return groups
}

function CardArchiveCard({ change, refresh }: {
  change: Extract<NonNullable<Message['artifact']>, { type: 'card-archive' }>
  refresh?: () => void
}) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  return <article className="studyCard" aria-label="Suggested card archive">
    <div>
      <small>Remove from Study queue · keeps transcript and evidence</small>
      <div>{change.title}</div>
    </div>
    <button className="primary" disabled={!refresh || state === 'saving' || state === 'saved'} onClick={async () => {
      setState('saving')
      try {
        await api(`blocks/${encodeURIComponent(change.blockId)}/archive`, {})
        setState('saved')
        refresh?.()
      } catch { setState('error') }
    }}>{state === 'saved' ? 'Archived' : state === 'saving' ? 'Archiving…' : 'Archive card'}</button>
    {state === 'error' && <p role="alert">Could not archive this card.</p>}
  </article>
}

function StudyCardBrief({ text }: { text: string }) {
  return (
    <details className="studyBriefDropdown studyCardBrief">
      <summary>Brief · objective &amp; stopping check</summary>
      <Prose text={text} />
    </details>
  )
}

function ArtifactView({
  artifact,
  onOpen,
  onOpenNotebook,
  onOpenAnnotations,
  onStartCard,
  onAddTasks,
  onSaveProfile,
  onTaskChanged,
  onCardArchived,
}: {
  artifact: Message['artifact']
  onOpen?: (fileId: string, page: number) => void
  onOpenNotebook?: (pageId: string) => void
  onOpenAnnotations?: (pageId: string) => void
  onStartCard?: (offer: import('../shared/chat').CardOffer) => void
  onAddTasks?: (tasks: TaskOffer['tasks']) => Promise<void>
  onSaveProfile?: (offer: ProfileOffer) => Promise<void>
  onTaskChanged?: () => void
  onCardArchived?: () => void
}) {
  if (!artifact || artifact.type === 'usage' || artifact.type === 'plan-trace') return null
  if (artifact.type === 'course-change') return <CourseReceipt change={artifact}/>
  if (artifact.type === 'memory') return (
    <details className="reason">
      <summary>Saved to study memory</summary>
      <p>{artifact.text}</p>
      <a href="#memory">Open Memory</a>
    </details>
  )
  if (artifact.type === 'study-step')
    return <section className="stepRecord" aria-label="Tutor step">
      <small>{artifact.kind === 'wrap' ? 'Ready to finish' : artifact.kind === 'check' ? 'Check' : 'Practice'}</small>
      <Prose text={artifact.text} />
    </section>
  if (artifact.type === 'task-change') return <TaskChangeCard change={artifact} refresh={onTaskChanged} />
  if (artifact.type === 'card-archive') return <CardArchiveCard change={artifact} refresh={onCardArchived} />
  if (artifact.type === 'profile-offer')
    return <ProfileOfferCard offer={artifact} onSaveProfile={onSaveProfile} />
  if (artifact.type === 'task-offer')
    return <TaskOfferCard offer={artifact} onAddTasks={onAddTasks} />
  if (artifact.type === 'thinking')
    return (
      <details className="reason thinkingDetails">
        <summary>Thinking details</summary>
        <Prose text={artifact.text} />
      </details>
    )
  if (artifact.type === 'study-card') {
    if (artifact.parts?.length)
      return (
        <article
          className="studyCard practiceSetOffer"
          aria-label={`Suggested practice set: ${artifact.topic}`}
        >
          <div>
            <small>Practice set · {artifact.parts.length} parts</small>
            <Prose text={artifact.topic} className="studyCardTitle" />
            <ol className="offerParts">
              {artifact.parts.map((part, i) => (
                <li key={i}>
                  <Prose text={part.topic} />
                </li>
              ))}
            </ol>
          </div>
          <button className="primary" disabled={!onStartCard} onClick={() => onStartCard?.(artifact)}>
            Start practice set
          </button>
        </article>
      )
    return (
      <article className="studyCard" aria-label={`Suggested ${artifact.kind}: ${artifact.topic}`}>
        <div>
          <small>{artifact.kind === 'lesson' ? 'Lesson' : artifact.kind === 'check' ? 'Quick Check' : 'Problem'}</small>
          <Prose text={artifact.topic} className="studyCardTitle" />
          {artifact.brief && <StudyCardBrief text={artifact.brief} />}
        </div>
        <button
          className="primary"
          disabled={!onStartCard}
          onClick={() => onStartCard?.(artifact)}
        >
          Start {artifact.kind}
        </button>
      </article>
    )
  }
  if (artifact.type === 'search')
    return (
      <details className="reason">
        <summary>{`Searched “${artifact.query}” · ${artifact.hits.length} result(s)`}</summary>
        {artifact.hits.map((h, i) => (
          <button key={i} className="parked" onClick={() => onOpen?.(h.fileId, h.page)}>
            {h.name} p.{h.page} — {h.snippet.replaceAll(/<\/?mark>/g, '')}
          </button>
        ))}
      </details>
    )
  if (artifact.type === 'marks')
    return onOpenAnnotations ? (
      <button
        type="button"
        className="annotationOpen"
        onClick={() => onOpenAnnotations(artifact.pageId)}
      >
        <NotebookPen />
        <span>
          View page annotations · {artifact.marks.length} mark
          {artifact.marks.length === 1 ? '' : 's'}
        </span>
      </button>
    ) : (
      <details className="reason">
        <summary>{`Annotations on notebook page · ${artifact.marks.length} mark(s)`}</summary>
        <button className="parked" onClick={() => onOpenNotebook?.(artifact.pageId)}>
          Open page with marks
        </button>
        {artifact.marks.map((m, i) => (
          <p key={i} style={{ margin: '4px 0' }}>
            #{i + 1} {m.kind} — {m.text}
          </p>
        ))}
      </details>
    )
  return (
    <details className="reason">
      <summary>{`Read ${artifact.name} pp.${artifact.from}–${artifact.to}`}</summary>
      <button className="parked" onClick={() => onOpen?.(artifact.fileId, artifact.from)}>
        Open document
      </button>
      {artifact.excerpts.map((e) => (
        <div key={e.page}>
          <strong>p.{e.page}</strong>
          <p style={{ whiteSpace: 'pre-wrap' }}>{e.text}</p>
        </div>
      ))}
    </details>
  )
}
type RelayStatus = {
  enabled: boolean
  phase: string
  room: string | null
  receiverId: string
  lastError: string | null
  lastDeliveryAt: number | null
  receipts: Record<string, number>
}
type StagedReceipt = {
  room: string
  deliveryId: string
  payloadType: string
  fileId: string | null
  state: string
  targetBlockId: string | null
  noteName: string | null
  pageNum: number | null
  bbox: string | null
  pageKey: string | null
  createdAt: number
}
type Bbox = { left: number; top: number; right: number; bottom: number }
function parseBbox(raw?: string | null): Bbox | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as Bbox
  } catch {
    return null
  }
}
function ReceiptThumb({
  fileId,
  bbox,
  fit = 'contain',
}: {
  fileId: string
  bbox?: Bbox | null
  fit?: 'contain' | 'cover'
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const dark = useDarkPages()
  useEffect(() => {
    let revoke = ''
    void fetch(`/api/files/${fileId}/original`, { headers: { 'x-manta': '1' } })
      .then(async (r) => {
        if (!r.ok) throw Error()
        revoke = URL.createObjectURL(await r.blob())
        const img = new Image()
        img.src = revoke
        await img.decode()
        const c = canvas.current
        if (!c) return
        const sx = bbox ? bbox.left * img.naturalWidth : 0
        const sy = bbox ? bbox.top * img.naturalHeight : 0
        const sw = bbox ? (bbox.right - bbox.left) * img.naturalWidth : img.naturalWidth
        const sh = bbox ? (bbox.bottom - bbox.top) * img.naturalHeight : img.naturalHeight
        c.width = Math.max(1, Math.round(sw))
        c.height = Math.max(1, Math.round(sh))
        c.getContext('2d')?.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height)
        if (dark) tintDarkCanvas(c)
      })
      .catch(() => {})
    return () => {
      if (revoke) URL.revokeObjectURL(revoke)
    }
  }, [fileId, bbox?.left, bbox?.top, bbox?.right, bbox?.bottom, dark])
  return (
    <canvas
      ref={canvas}
      aria-hidden
      width={1}
      height={1}
      style={
        fit === 'cover'
          ? {
              display: 'block',
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              borderRadius: 4,
            }
          : {
              display: 'block',
              maxWidth: '100%',
              maxHeight: '100%',
              width: 'auto',
              height: 'auto',
              borderRadius: 4,
            }
      }
    />
  )
}
type AnnotatedPage = { fileId: string; title: string; marks: PageMark[] }
function PageAnnotationPopover({
  pages,
  initialFileId,
  onReference,
  onOpen,
  onClose,
}: {
  pages: AnnotatedPage[]
  initialFileId?: string
  onReference: (fileId: string, pageTitle: string, index: number) => void
  onOpen: (fileId: string) => void
  onClose: () => void
}) {
  const [index, setIndex] = useState(() => {
    const found = initialFileId ? pages.findIndex((page) => page.fileId === initialFileId) : 0
    return found >= 0 ? found : 0
  })
  const page = pages[Math.min(index, pages.length - 1)]
  const canvas = useRef<HTMLCanvasElement>(null)
  const cache = useRef(new Map<string, { img: HTMLImageElement; revoke: string }>())
  const inflight = useRef(new Map<string, Promise<HTMLImageElement>>())
  const dark = useDarkPages()
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [hasImage, setHasImage] = useState(false)
  const [active, setActive] = useState(-1)
  const [selected, select] = useState(-1)
  const pageIdsKey = pages.map((item) => item.fileId).join('|')
  function loadPage(fileId: string) {
    const cached = cache.current.get(fileId)
    if (cached) return Promise.resolve(cached.img)
    const existing = inflight.current.get(fileId)
    if (existing) return existing
    const pending = (async () => {
      const res = await fetch(`/api/files/${fileId}/original`, {
        headers: { 'x-manta': '1' },
      })
      if (!res.ok) throw Error()
      const revoke = URL.createObjectURL(await res.blob())
      const img = new Image()
      img.src = revoke
      try {
        await img.decode()
      } catch (error) {
        URL.revokeObjectURL(revoke)
        throw error
      }
      cache.current.set(fileId, { img, revoke })
      return img
    })()
    inflight.current.set(fileId, pending)
    void pending.finally(() => inflight.current.delete(fileId)).catch(() => {})
    return pending
  }
  function paint(img: HTMLImageElement) {
    const c = canvas.current
    if (!c) return false
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const ctx = c.getContext('2d')
    if (!ctx) return false
    ctx.drawImage(img, 0, 0)
    if (dark) tintDarkCanvas(c)
    return true
  }
  useEffect(() => {
    for (const fileId of pageIdsKey.split('|').filter(Boolean)) {
      if (cache.current.has(fileId) || inflight.current.has(fileId)) continue
      void loadPage(fileId).catch(() => {})
    }
  }, [pageIdsKey])
  useEffect(() => {
    return () => {
      for (const { revoke } of cache.current.values()) URL.revokeObjectURL(revoke)
      cache.current.clear()
    }
  }, [])
  useLayoutEffect(() => {
    let cancelled = false
    setActive(-1)
    select(-1)
    const cached = cache.current.get(page.fileId)
    if (cached) {
      if (paint(cached.img)) {
        setHasImage(true)
        setState('ready')
      } else {
        setState('error')
      }
      return
    }
    setState('loading')
    void loadPage(page.fileId)
      .then((img) => {
        if (cancelled) return
        if (paint(img)) {
          setHasImage(true)
          setState('ready')
        } else {
          setState('error')
        }
      })
      .catch(() => {
        if (!cancelled) setState('error')
      })
    return () => {
      cancelled = true
    }
  }, [page.fileId, dark])
  const step = (delta: number) => {
    if (pages.length < 2) return
    setIndex((current) => (current + delta + pages.length) % pages.length)
  }
  useEffect(() => {
    if (pages.length < 2) return
    function key(e: KeyboardEvent) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      const target = e.target as HTMLElement | null
      const typing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          (target.tagName === 'TEXTAREA' && (target as HTMLTextAreaElement).value.length > 0))
      if (typing) return
      e.preventDefault()
      step(e.key === 'ArrowRight' ? 1 : -1)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [pages.length])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])
  return (
    <aside className="pagePopover" aria-label="Page annotations">
      <header className="pagePopoverHeader">
        <span className="pagePopoverTitle">
          {page.title}
          {pages.length > 1 && (
            <span className="pagePopoverCount">
              {' '}
              · {index + 1} / {pages.length}
            </span>
          )}
        </span>
        <button
          type="button"
          className="pagePopoverClose"
          aria-label="Close page annotations"
          onClick={onClose}
        >
          <X />
        </button>
      </header>
      {pages.length > 1 && (
        <div className="pagePopoverNav">
          <button
            type="button"
            aria-label="Previous annotated page"
            onClick={() => step(-1)}
          >
            <ChevronLeft />
          </button>
          <span>
            Page {index + 1} of {pages.length}
          </span>
          <button
            type="button"
            aria-label="Next annotated page"
            onClick={() => step(1)}
          >
            <ChevronRight />
          </button>
        </div>
      )}
      <div className="pagePopoverPreview">
        {state === 'loading' && !hasImage && (
          <div className="pagePopoverSkeletonFrame" role="status" aria-label="Loading page" />
        )}
        {state === 'error' && !hasImage && <small>Page preview unavailable.</small>}
        <span className="pagePopoverImage" hidden={!hasImage}>
          <canvas ref={canvas} className="pagePopoverCanvas" aria-hidden />
          {state === 'ready' &&
            page.marks.map((m, i) => {
              const [l, t, r, b] = m.box
              return (
                <button
                  key={i}
                  type="button"
                  className={`pagePopoverMark ${m.kind}${(active < 0 ? selected : active) === i ? ' active' : ''}`}
                  title={m.text}
                  aria-label={`Annotation ${i + 1}: ${m.text}`}
                  aria-pressed={selected === i}
                  onPointerEnter={() => setActive(i)}
                  onPointerLeave={() => setActive(-1)}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(-1)}
                  onClick={() => select(selected === i ? -1 : i)}
                  style={{
                    left: `${l * 100}%`,
                    top: `${t * 100}%`,
                    width: `${(r - l) * 100}%`,
                    height: `${(b - t) * 100}%`,
                  }}
                >
                  <b>{i + 1}</b>
                </button>
              )
            })}
        </span>
      </div>
      <div className="row between">
        <button type="button" onClick={() => onOpen(page.fileId)}>
          Open full page
        </button>
        {selected >= 0 && (
          <button type="button" onClick={() => onReference(page.fileId, page.title, selected)}>
            Reference #{selected + 1}
          </button>
        )}
      </div>
      {page.marks.length > 0 && (
        <ul className="pagePopoverMarks" aria-label="Annotations list">
          {page.marks.map((m, i) => (
            <li
              key={`${i}-${m.text}`}
              className={(active < 0 ? selected : active) === i ? 'active' : undefined}
              onMouseEnter={() => setActive(i)}
              onMouseLeave={() => setActive(-1)}
            >
              <b className={`pageMarkKind ${m.kind}`} title={m.kind}>
                {i + 1}
              </b>
              <button
                type="button"
                aria-pressed={selected === i}
                onClick={() => select(selected === i ? -1 : i)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(-1)}
              >
                {m.text}
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}
function Turns({
  messages,
  onVisualAsk,
  onOpenCitation,
  onOpenNotebook,
  onOpenAnnotations,
  refreshGrades,
  between,
  onStartCard,
  onAddTasks,
  onSaveProfile,
  onTaskChanged,
  onCardArchived,
  orchestrator = false,
  onEdit,
  onRetry,
  onStop,
}: {
  messages: Message[]
  onVisualAsk?: (summary: string) => void
  onOpenCitation?: (fileId: string, page: number) => void
  onOpenNotebook?: (pageId: string) => void
  onOpenAnnotations?: (pageId: string) => void
  refreshGrades?: () => Promise<void>
  between?: (index: number) => ReactNode
  onStartCard?: (offer: import('../shared/chat').CardOffer) => void
  onAddTasks?: (tasks: TaskOffer['tasks']) => Promise<void>
  onSaveProfile?: (offer: ProfileOffer) => Promise<void>
  onTaskChanged?: () => void
  onCardArchived?: () => void
  orchestrator?: boolean
  onEdit?: (text: string, turnId?: string) => boolean | Promise<boolean>
  onRetry?: (text: string) => void | Promise<void>
  onStop?: () => void
}) {
  const [editing, setEditing] = useState<{ index: number; original: string; text: string }>()
  const copy = (text: string) => void navigator.clipboard.writeText(text).catch(() => {})
  const rows = messages.map((m, i) =>
    m.role === 'user' ? (
      <div key={i} className="userTurn">
        {editing?.index === i && editing.original === m.text ? (
          <form className="user userEdit" onSubmit={(event) => {
            event.preventDefault()
            void (async () => {
              if (editing.text.trim() && (await onEdit?.(editing.text, m.turnId)))
                setEditing(undefined)
            })()
          }}>
            <textarea autoFocus aria-label="Edit message" value={editing.text} rows={3}
              onChange={(event) => setEditing({ ...editing, text: event.target.value })}
              onKeyDown={(event) => { if (event.key === 'Escape') setEditing(undefined) }} />
            <div className="turnActions">
              <button type="button" onClick={() => setEditing(undefined)}>Cancel</button>
              <button type="submit" disabled={!onEdit || !editing.text.trim()}>Resend</button>
            </div>
          </form>
        ) : (
          <>
            {!!m.attachments?.length && (
              <div className="userAttachments" aria-label="Pages sent with this message">
                {m.attachments.map((a) => (
                  <button
                    key={a.fileId}
                    type="button"
                    className="userAttachment"
                    title={`${a.noteName ?? 'Notebook'}${a.pageNum ? ` · p.${a.pageNum}` : ''}`}
                    aria-label={`Open attached page ${a.noteName ?? 'Notebook'}${a.pageNum ? ` · p.${a.pageNum}` : ''}`}
                    onClick={() => a.noteName?.endsWith('.pdf') ? onOpenCitation?.(a.fileId,1) : onOpenNotebook?.(a.fileId)}
                  >
                    <span className="receiptThumbBox">
                      {a.noteName?.endsWith('.pdf') ? 'PDF' : <ReceiptThumb fileId={a.fileId} bbox={parseBbox(a.bbox)} />}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {m.text && <div className="user">{m.text}</div>}
            {(m.text || m.attachments?.length) && (
              <div className="turnActions userTurnActions">
                {m.text && <button aria-label="Copy message" title="Copy message" onClick={() => copy(m.text)}><Copy /></button>}
                {onEdit && m.turnId && m.text.trim() && <button aria-label="Edit message" title="Edit message" onClick={() => setEditing({ index: i, original: m.text, text: m.text })}><Pencil /></button>}
              </div>
            )}
          </>
        )}
      </div>
    ) : (
      <div key={i}>
        {m.briefing && (
          <SessionBriefingWidget
            briefing={m.briefing}
            text={m.text}
            summary={m.summary}
            progress={m.progress}
            onStop={m.briefing.live ? onStop : undefined}
          >
            {groupArtifacts(m.briefing.artifacts).map((group) =>
              'taskChanges' in group ? (
                group.taskChanges.length === 1 ? (
                  <TaskChangeCard key={group.key} change={group.taskChanges[0]} refresh={onTaskChanged} />
                ) : (
                  <TaskChangeGroupCard key={group.key} changes={group.taskChanges} refresh={onTaskChanged} />
                )
              ) : (
                <ArtifactView
                  key={group.key}
                  artifact={group.artifact}
                  onOpen={onOpenCitation}
                  onOpenNotebook={onOpenNotebook}
                  onOpenAnnotations={onOpenAnnotations}
                  onStartCard={onStartCard}
                  onAddTasks={onAddTasks}
                  onSaveProfile={onSaveProfile}
                  onTaskChanged={onTaskChanged}
                  onCardArchived={onCardArchived}
                />
              ),
            )}
          </SessionBriefingWidget>
        )}
        {!m.briefing && m.visual && <Visual spec={m.visual} onAsk={onVisualAsk} />}
        {!m.briefing && m.visualPending && <VisualSkeleton label="Generating interactive visual" />}
        {!m.briefing && m.taskChanges?.length ? (
          m.taskChanges.length === 1 ? (
            <TaskChangeCard change={m.taskChanges[0]} refresh={onTaskChanged} />
          ) : (
            <TaskChangeGroupCard changes={m.taskChanges} refresh={onTaskChanged} />
          )
        ) : !m.briefing && m.artifact ? (
          <ArtifactView
            artifact={m.artifact}
            onOpen={onOpenCitation}
            onOpenNotebook={onOpenNotebook}
            onOpenAnnotations={onOpenAnnotations}
            onStartCard={onStartCard}
            onAddTasks={onAddTasks}
            onSaveProfile={onSaveProfile}
            onTaskChanged={onTaskChanged}
            onCardArchived={onCardArchived}
          />
        ) : null}
        {!m.briefing && (m.summary !== undefined ? (
          <details className="reason thinkingDetails">
            <summary className={!m.text ? 'thinking' : ''}>
              {m.text ? 'Thinking details' : m.progress || 'Thinking'}
            </summary>
            <Prose text={m.summary || m.progress || 'Thinking…'} />
          </details>
        ) : (
          !m.text &&
          !m.visual &&
          !m.visualPending &&
          !m.artifact &&
          !m.taskChanges?.length && (
            <span className="thinking" role="status">
              {m.progress || 'Thinking'}
            </span>
          )
        ))}
        {!m.briefing && m.text && <Prose text={m.text} />}
        {(m.text || m.usage) && <div className="turnActions">
          {m.text && <button aria-label="Copy response" title="Copy response" onClick={() => copy(m.text)}><Copy /></button>}
          {onRetry && m.retryText && <button aria-label="Retry" title="Retry as a new turn" onClick={() => void onRetry(m.retryText!)}><RotateCcw /></button>}
          {m.usage && <div className="turnMetrics" tabIndex={0} aria-label="Response stats">
            <span>{m.usage.seconds > 0 ? `${(m.usage.output / m.usage.seconds).toFixed(1)} tok/s` : 'Speed unavailable'}</span>
            <span>{m.usage.usd === null ? 'Cost unavailable' : `${m.usage.billed ? '' : '≈'}${formatCost(m.usage.usd)}`}</span>
            <div className="turnMetricsPopover">
              <dl>
                <dt>Elapsed</dt><dd>{m.usage.seconds.toFixed(1)}s end-to-end</dd>
                <dt>Input / output</dt><dd>{m.usage.input.toLocaleString()} / {m.usage.output.toLocaleString()} tokens</dd>
                <dt>Context used</dt><dd>{m.usage.context.toLocaleString()} / {m.usage.limit.toLocaleString()} tokens</dd>
                <dt>Message cost</dt><dd>{m.usage.usd === null ? 'Unavailable' : `${formatCost(m.usage.usd)} ${m.usage.billed ? 'reported' : 'estimated'}`}</dd>
              </dl>
            </div>
          </div>}
        </div>}
        {m.feedback?.map((f) => (
          <AssessmentFeedback
            key={f.id}
            feedback={f}
            refresh={refreshGrades}
            openPage={onOpenNotebook}
          />
        ))}
      </div>
    ),
  )
  return between || orchestrator ? (
    <>
      {between?.(0)}
      {rows.map((row, i) => (
        <Fragment key={i}>
          {orchestrator ? <div className="orchestratorTurn">{row}</div> : row}
          {between?.(i + 1)}
        </Fragment>
      ))}
    </>
  ) : (
    rows
  )
}
function Lesson({ item }: { item: Block }) {
  const l = lessons[item.id] ?? general
  return (
    <>
      <Prose text={l.prompt} />
      {item.id === 0 && <Geometry />}
      <Turns messages={item.turns} />
    </>
  )
}
function format(s: number) {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
function formatCost(usd: number) {
  return usd > 0 && usd < 0.000001 ? '<$0.000001' : `$${usd.toFixed(6)}`
}
type Report = import('../shared/chat.ts').ContextReport
function ContextComparison({ preview, last }: { preview?: Report | null; last?: Report }) {
  const columns = [preview, last].filter((r): r is Report => !!r)
  if (!columns.length) return <p>{preview === null ? 'Preview unavailable' : 'Estimating…'}</p>
  const rows: [string, (r: Report) => number][] = [
    ['Messages', r => r.messages], ['Of which problem', r => r.problem],
    ['Study dossier', r => r.dossier], ['Images', r => r.images * 1000],
    ['Instructions & tools allowance', r => r.overhead], ['Reply reserve', r => r.reserve],
  ]
  return <>
    <table className="tokenComparison">
      <thead><tr><th>Estimated tokens</th>{columns.map(r => <th key={r === preview ? 'next' : 'last'}>
        {r === preview ? 'Preview' : 'Last request'} · {r.role}
      </th>)}</tr></thead>
      <tbody>{rows.map(([name, value]) => <tr key={name}><th scope="row">{name}</th>
        {columns.map((r,i) => <td key={i}>{value(r).toLocaleString()}</td>)}</tr>)}</tbody>
    </table>
    {columns.map((r,i) => <div className="contextModel" key={i}>
      <strong>{r === preview ? 'Preview' : 'Last request'}</strong> · {r.model} · {r.window.toLocaleString()} tokens
      {r.omitted > 0 && <div>{r.omitted} recent exchanges omitted · {r.reason}</div>}
    </div>)}
    {preview === null && <p>Preview unavailable</p>}
    {preview?.tools && <details><summary>Expected tools ({preview.tools.length})</summary><p>{preview.tools.join(', ')}</p></details>}
  </>
}

function App() {
  const [status, setStatus] = useState<Status>()
  const [choice, choose] = useState<Choice>(
    () =>
      JSON.parse(localStorage.getItem('choice') || 'null') ?? {
        provider: 'openai-codex',
        model: '',
        effort: 'medium',
      },
  )
  const [roleOverrides, setRoleOverrides] = useState<RoleOverrides>(() =>
    parseRoleOverrides(localStorage.getItem('manta-role-models')),
  )
  function changeRole(role: ModelRole, next: Choice | null) {
    setRoleOverrides((current) => {
      const copy = { ...current }
      if (next) copy[role] = next
      else delete copy[role]
      return copy
    })
  }
  const [mobile, setMobile] = useState(false)
  const [hidden, hide] = useState(false)
  const [panel, show] = useState<
    | 'Settings'
    | 'Notebook'
    | 'Parked questions'
    | 'Linear Algebra'
    | 'Courses'
    | 'Document'
    | 'Relay'
    | 'Context window'
    | null
  >(null)
  const [viewer, setViewer] = useState<{ fileId: string; page: number }>()
  const [relayStatus, setRelayStatus] = useState<RelayStatus>()
  const loadRelay = () =>
    void api('relay/status')
      .then((s) => setRelayStatus(s as RelayStatus))
      .catch(() => {})
  const includePagesRef = useRef(true)
  const [includeArmed, setIncludeArmed] = useState(true)
  const [stagedReceipts, setStagedReceipts] = useState<StagedReceipt[]>([])
  const [allReceipts, setAllReceipts] = useState<StagedReceipt[]>([])
  const [chatUploads, setChatUploads] = useState<{ fileId: string; name: string }[]>([])
  const chatUploadsRef = useRef<{ fileId: string; name: string }[]>([])
  const [uploadingImages, setUploadingImages] = useState(0)
  const chatUploadInput = useRef<HTMLInputElement>(null)
  function setUploads(rows: { fileId: string; name: string }[]) {
    chatUploadsRef.current = rows
    setChatUploads(rows)
  }
  async function addChatUpload(file: File) {
    if (demo) return
    if (chatUploadsRef.current.length >= MAX_MESSAGE_ATTACHMENTS) {
      fail(`Up to ${MAX_MESSAGE_ATTACHMENTS} files can be attached to one message.`)
      return
    }
    if (file.size > 8_000_000) {
      fail('Files must be under 8 MB.')
      return
    }
    setUploadingImages((n) => n + 1)
    fail('')
    try {
      const name = file.name || 'uploaded-image.png'
      const res = await fetch(`/api/chat-uploads?name=${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { 'x-manta': '1', 'Content-Type': 'application/octet-stream' },
        body: file,
      })
      if (!res.ok) throw Error()
      const uploaded = (await res.json()) as { fileId: string; name: string }
      if (chatUploadsRef.current.length >= MAX_MESSAGE_ATTACHMENTS) {
        void api(`chat-uploads/${encodeURIComponent(uploaded.fileId)}`, {}, 'DELETE').catch(() => {})
        fail(`Up to ${MAX_MESSAGE_ATTACHMENTS} files can be attached to one message.`)
        return
      }
      setUploads([...chatUploadsRef.current, { fileId: uploaded.fileId, name: uploaded.name }])
    } catch {
      fail('Use an image or text PDF under 8 MB. PDFs need readable text on each page, up to 30 pages and 12,000 characters.')
    } finally {
      setUploadingImages((n) => n - 1)
    }
  }
  async function removeChatUpload(fileId: string) {
    setUploads(chatUploadsRef.current.filter((u) => u.fileId !== fileId))
    try {
      await api(`chat-uploads/${encodeURIComponent(fileId)}`, {}, 'DELETE')
    } catch {
      // If the server already claimed it, the message state will reconcile on reload.
    }
  }
  const [notebookFileId, setNotebookFileId] = useState<string | null>(null)
  const loadReceipts = () =>
    void api('relay/receipts')
      .then((rows) => {
        setAllReceipts(rows as StagedReceipt[])
        setStagedReceipts((rows as StagedReceipt[]).filter((r) => r.state === 'staged' && r.fileId))
      })
      .catch(() => {})
  const openViewer = (fileId: string, page: number) => {
    setViewer({ fileId, page })
    show('Document')
  }
  const settings = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (panel === 'Settings') settings.current?.showModal()
  }, [panel])
  const [history, save] = useState<Block[]>([])
  const [current, set] = useState(block(demo ? 0 : -1))
  const [draft, type] = useState('')
  const [openCard, setOpenCard] = useState<
    { id: string } & Awaited<ReturnType<typeof personal.readCard>>
  >()
  const [startingCard, setStartingCard] = useState(false)
  const [finishedPart, setFinishedPart] = useState<string>()
  const [orchestratorPeek, setOrchestratorPeek] = useState(false)
  const [error, fail] = useState('')
  const { confirm, dialog } = useConfirm()
  const [dismissedPagePreview, setDismissedPagePreview] = useState('')
  const [pagePopoverStart, setPagePopoverStart] = useState<{ key: string; fileId: string } | null>(
    null,
  )
  const personal = usePersonal(draft, type, fail, () => includePagesRef.current)
  const activeReceiptCount = personal.active
    ? stagedReceipts.filter((r) => r.targetBlockId === personal.active!.id).length
    : 0
  const finishedSet = personal.assignments.find((set) =>
    set.parentId === personal.active?.id && set.parts.some((part) => part.blockId === finishedPart && part.status === 'finished'),
  )
  const nextPart = finishedSet?.parts.find((part) => part.status === 'paused')
  const { usageTotal, latestUsage } = personal
  const [memoryOpen, setMemoryOpen] = useState(location.hash === '#memory')
  useEffect(() => {
    const changed = () => setMemoryOpen(location.hash === '#memory')
    window.addEventListener('hashchange', changed)
    return () => window.removeEventListener('hashchange', changed)
  }, [])
  const [targets, setTargets] = useState<{ id: string; title: string }[]>([])
  const [target, setTarget] = useState('')
  const [planRevision, refreshPlan] = useState(0)
  const [planOpen, openPlan] = useState(false)
  const [planMinutes, setPlanMinutes] = useState(45)
  const [replanning, setReplanning] = useState(false)
  const discussing = !demo && personal.discussing && !personal.viewing
  const choosePhase = async (phase:'planning'|'started')=>{
    wait(true)
    try { await personal.choosePhase(phase) } finally { wait(false) }
  }
  const [capacityHours,setCapacityHours]=useState('')
  const [planEnergy, setPlanEnergy] = useState<'fresh' | 'tired'>('fresh')
  const [addingTask, setAddingTask] = useState(false)
  const addOfferedTasks = async (tasks: TaskOffer['tasks']) => {
    for (const task of tasks) {
      await api('today', {
        action: 'add',
        title: task.title,
        ...(task.mode ? { mode: task.mode } : {}),
        ...(task.groupTitle ? { groupTitle: task.groupTitle } : {}),
        ...(task.targetId ? { targetId: task.targetId } : {}),
        ...(task.deadline ? { deadline: task.deadline } : {}),
        reason: task.reason ?? 'Suggested by tutor',
      })
    }
    refreshPlan((n) => n + 1)
  }
  const saveProfileOffer = async (offer: ProfileOffer) => {
    await api('today', { action: 'profile', scope: offer.scope, note: offer.note })
    refreshPlan((n) => n + 1)
  }
  useEffect(() => {
    if (!demo)
      void api('targets')
        .then(setTargets)
        .catch(() => fail('Could not load assessment targets.'))
  }, [])
  useEffect(() => setTarget(''), [personal.active?.id])
  const retry = personal.retry
  const [busy, wait] = useState(false)
  const [sideBusy, waitSide] = useState(false)
  const [sideError, sideFail] = useState('')
  const sidePending = useRef<AbortController | null>(null)
  const [scratch, openScratch] = useState(false)
  const [side, sideSet] = useState<Message[]>([])
  const scratchFreeze = useRef<{ key: string; base: { role: string; text: string }[] } | null>(null)
  const [scratchImages, setScratchImages] = useState<{ name: string; dataUrl: string }[]>([])
  async function markHelp(blockId?: string) {
    if (!demo && blockId) await api(`blocks/${blockId}/assistance`, {})
  }
  type DetourState = {
    parentId: string
    topic: string
    expiresAt: number
    base: { role: string; text: string }[]
    messages: Message[]
  }
  const [detour, setDetour] = useState<DetourState | null>(() => {
    try {
      return demo
        ? null
        : (JSON.parse(localStorage.getItem('manta-detour') ?? 'null') as DetourState | null)
    } catch {
      return null
    }
  })
  const [detourArming, setDetourArming] = useState(false)
  const [detourTopicInput, setDetourTopicInput] = useState('')
  const [detourInput, setDetourInput] = useState('')
  const [detourBusy, setDetourBusy] = useState(false)
  const detourCtrl = useRef<AbortController | null>(null)
  const [nowTick, setNowTick] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 500)
    return () => clearInterval(t)
  }, [])
  useEffect(() => {
    if (demo) return
    if (detour) localStorage.setItem('manta-detour', JSON.stringify(detour))
    else localStorage.removeItem('manta-detour')
  }, [detour, demo])
  const finishDetour = async (mode: 'gotit' | 'escalate') => {
    if (!detour || !personal.ready) return
    detourCtrl.current?.abort()
    if (detour.parentId !== personal.active?.id) {
      setDetour(null)
      return
    }
    if (mode === 'escalate') {
      try {
        await api('blocks', {
          paused: true,
          id: crypto.randomUUID(),
          title: `Prerequisite: ${detour.topic}`.slice(0, 200),
          mode: 'learn',
          problem: `Prerequisite for "${personal.active?.title ?? 'current session'}": ${detour.topic}\nReturn to the unfinished step in the parent session afterwards.`,
          draft: detour.messages
            .map((m) => `${m.role === 'user' ? 'You' : 'Tutor'}: ${m.text}`)
            .join('\n\n')
            .slice(0, 16000),
        })
        await personal.reload()
      } catch {
        fail('Could not queue the prerequisite block; detour kept open.')
        return
      }
    }
    setDetour(null)
    setDetourArming(false)
    setDetourInput('')
  }
  useEffect(() => {
    if (
      detour &&
      personal.ready &&
      (detour.parentId !== personal.active?.id || detour.expiresAt <= nowTick)
    )
      void finishDetour('gotit')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detour, nowTick, personal.ready, personal.active?.id])
  const sendDetour = async () => {
    if (
      !detour ||
      detourBusy ||
      !detourInput.trim() ||
      !personal.ready ||
      detour.parentId !== personal.active?.id
    )
      return
    if (!roleLive('detour')) {
      show('Settings')
      return
    }
    const input = detourInput.trim()
    const user: Message = { role: 'user', text: input }
    const controller = new AbortController()
    detourCtrl.current = controller
    setDetourBusy(true)
    setDetourInput('')
    setDetour((d) =>
      d ? { ...d, messages: [...d.messages, user, { role: 'assistant', text: '' }] } : d,
    )
    try {
      await markHelp(detour.parentId)
      await stream(
        {
          ...resolvedChoice('detour'),
          messages: [...detour.base, ...detour.messages, user]
            .slice(-16)
            .map((m) => ({ role: m.role as 'user' | 'assistant', text: m.text })),
          topic: `Detour — ${detour.topic}`,
          scratch: true,
        },
        controller.signal,
        (text, field) => {
          if (field !== 'text') return
          setDetour((d) =>
            d
              ? {
                  ...d,
                  messages: d.messages.map((m, i) =>
                    i === d.messages.length - 1 ? { ...m, text: m.text + text } : m,
                  ),
                }
              : d,
          )
        },
      )
    } catch {
      if (!controller.signal.aborted) fail('Detour request failed. Try again.')
      setDetour((d) => (d ? { ...d, messages: d.messages.slice(0, -2) } : d))
      setDetourInput(input)
    } finally {
      setDetourBusy(false)
      detourCtrl.current = null
    }
  }
  const [note, noteSet] = useState('')
  const [parked, park] = useState<string[]>([])
  const [photo, view] = useState('')
  const pending = useRef<AbortController | null>(null)
  const timeline = useRef<HTMLElement>(null)
  const studyRole = useRef<HTMLDivElement>(null)
  const sideEnd = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const [showLatest, setShowLatest] = useState(false)
  function jumpToLatest() {
    const pane = timeline.current
    pinned.current = true
    setShowLatest(false)
    if (pane) pane.scrollTop = pane.scrollHeight
  }
  const previousCard = useRef<string | undefined>(undefined)
  const focusedId = personal.viewing ? undefined : personal.activeCard?.blockId
  useEffect(() => setOrchestratorPeek(false), [focusedId])
  useLayoutEffect(() => {
    const pane = timeline.current
    const previous = previousCard.current
    previousCard.current = focusedId
    if (!pane || personal.viewing) return
    if (focusedId) setOpenCard(undefined)
    jumpToLatest()
    if (!focusedId && previous) {
      const row = pane.querySelector<HTMLElement>(`[data-study-id="${CSS.escape(previous)}"]`)
      if (row?.dataset.status === 'paused') row.scrollIntoView({ block: 'nearest' })
    }
  }, [focusedId, personal.active?.id, !!personal.viewing])
  // Follow layout changes too (math, streamed text, images and the composer).
  useLayoutEffect(() => {
    const pane = timeline.current
    if (!pane?.firstElementChild) return
    const observer = new ResizeObserver(() => {
      if (pinned.current) pane.scrollTop = pane.scrollHeight
    })
    observer.observe(pane)
    observer.observe(pane.firstElementChild)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const header = studyRole.current
    const card = header?.closest<HTMLElement>('.activeStudyCard')
    if (!header || !card || personal.viewing) return
    const update = () =>
      card.style.setProperty('--study-role-height', `${Math.ceil(header.getBoundingClientRect().height)}px`)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(header)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      card.style.removeProperty('--study-role-height')
    }
  }, [
    personal.active?.id,
    personal.active?.problem,
    personal.activeCard?.blockId,
    personal.activeAssignment?.verified,
    personal.viewing,
  ])
  const l = lessons[current.id] ?? general
  const resolvedChoice = (role: ModelRole) =>
    resolveRoleChoice(role, choice, roleOverrides, status?.catalog).choice
  const roleLive = (role: ModelRole) => {
    if (!status) return false
    const selected = resolvedChoice(role)
    return status.catalog[selected.provider]?.connected === true
  }
  const handleNewSession = async () => {
    const hasWork = personal.messages.length > 0 || personal.cards.length > 0
    if (
      hasWork &&
      !(await confirm({
        title: 'Start a new session?',
        message:
          'End the current session and start a new one? Your current session will be compiled into Memory (any paused study blocks remain resumable).',
        confirmLabel: 'End & start new',
      }))
    )
      return
    await personal.newSession(roleLive('orchestrator') ? resolvedChoice('orchestrator') : undefined)
    refreshPlan((n) => n + 1)
  }
  const planControls = <>
    <div className="briefingControls">
      <label className="sessionDuration">Session time · {formatMinutes(planMinutes)}
        <input type="range" min={15} max={720} step={1} value={planMinutes} disabled={busy}
          aria-label="Session duration" aria-valuetext={formatMinutesLong(planMinutes)} onChange={e=>setPlanMinutes(e.currentTarget.valueAsNumber)}/>
      </label>
      <div className="briefingChips" role="group" aria-label="Session time">
        {[25, 45, 90, 120, 480].map((m) => (
          <button
            key={m}
            type="button"
            className={planMinutes === m ? 'chipSelected' : ''}
            aria-pressed={planMinutes===m}
            disabled={busy}
            onClick={() => setPlanMinutes(m)}
          >
            {formatMinutes(m)}
          </button>
        ))}
      </div>
      <div className="briefingChips" role="group" aria-label="Energy level">
        {(['fresh', 'tired'] as const).map((level) => (
          <button
            key={level}
            type="button"
            className={planEnergy === level ? 'chipSelected' : ''}
            disabled={busy}
            onClick={() => setPlanEnergy(level)}
          >
            {level === 'fresh' ? 'Fresh' : 'Tired'}
          </button>
        ))}
      </div>
    </div>
    <details><summary>Semester time available (optional)</summary><label>Total hours left including today <input type="number" min="0" max="10000" step="0.5" value={capacityHours} onChange={e=>setCapacityHours(e.target.value)} placeholder="Unknown"/></label></details>
  </>
  const handlePlanSession = async () => {
    if (busy || uploadingImages || personal.inCard || personal.viewing) return
    if (!roleLive('planner')) {
      show('Settings')
      return
    }
    wait(true)
    try {
      const uploads = chatUploadsRef.current.map(u=>({fileId:u.fileId,noteName:u.name}))
      await personal.planSession(resolvedChoice('planner'), {
        minutes: planMinutes,
        energy: planEnergy,
        ...(capacityHours?{capacity:Math.round(Number(capacityHours)*60)}:{}),
      }, uploads, () => {
        setReplanning(false)
        setUploads(chatUploadsRef.current.filter(u=>!uploads.some(a=>a.fileId===u.fileId)))
      })
      refreshPlan((n) => n + 1)
    } finally {
      wait(false)
    }
  }
  const bringIntoSession = (text: string) => {
    const value = text.trim()
    if (!value || busy) return
    personal.back()
    personal.editDraft(draft.trim() ? `${draft.trim()}\n\n${value}` : value)
  }
  const activeRole = (): ModelRole => {
    if (!personal.inCard) return 'orchestrator'
    if (personal.activeCard?.kind === 'lesson') return 'lesson'
    if (personal.activeCard?.kind === 'problem' || personal.activeCard?.kind === 'check')
      return 'practice'
    return 'orchestrator'
  }
  const [preview,setPreview] = useState<import('../shared/chat.ts').ContextReport | null>()
  const previewChoice = resolvedChoice(activeRole())
  const previewId = !demo && panel === 'Context window' ? personal.active?.id : undefined
  useEffect(()=>{
    setPreview(undefined)
    if (!previewId) return
    let disposed=false
    const params = new URLSearchParams({model:previewChoice.model, provider:previewChoice.provider,role:activeRole()})
    void api(`blocks/${encodeURIComponent(previewId)}/context-preview?${params}`)
      .then(value=>{if (!disposed) setPreview(value)}).catch(()=>{if (!disposed) setPreview(null)})
    return ()=>{disposed=true}
  },[previewId,previewChoice.model,previewChoice.provider,personal.active?.revision])
  async function refresh() {
    try {
      const data: Status = await api('providers')
      setStatus(data)
      choose((c) => {
        const options = data.catalog[c.provider].models
        const preferred = defaultModel(c.provider, options)
        const legacyDefault =
          c.provider === 'openrouter' && c.model === 'deepseek/deepseek-v4.1-flash'
        return options.includes(c.model) &&
          !(legacyDefault && preferred === DEFAULT_OPENROUTER_MODEL)
          ? c
          : { ...c, model: preferred }
      })
    } catch {
      fail('Could not reach the local server.')
    }
  }
  useEffect(() => {
    void refresh()
  }, [])
  useEffect(() => {
    if (demo) return
    const load = loadRelay
    load()
    loadReceipts()
    const timer = setInterval(() => {
      load()
      loadReceipts()
    }, 5000)
    window.addEventListener('focus', load)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', load)
    }
  }, [])
  // Interaction reclaims the relay room, like the userscript on focus.
  useEffect(() => {
    if (demo) return
    const poke = () => void api('relay/start', {}).catch(() => {})
    const visible = () => {
      if (!document.hidden) poke()
    }
    window.addEventListener('focus', poke)
    document.addEventListener('visibilitychange', visible)
    return () => {
      window.removeEventListener('focus', poke)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [])
  useEffect(() => {
    localStorage.setItem('choice', JSON.stringify(choice))
  }, [choice])
  useEffect(() => {
    localStorage.setItem('manta-role-models', JSON.stringify(roleOverrides))
  }, [roleOverrides])
  useEffect(() => {
    if (status?.login !== 'waiting') return
    const t = setInterval(refresh, 1500)
    return () => clearInterval(t)
  }, [status?.login])
  useEffect(() => {
    if (l === general) return
    const t = setInterval(() => set((b) => ({ ...b, elapsed: b.elapsed + 1 })), 1000)
    return () => clearInterval(t)
  }, [l])
  useLayoutEffect(() => {
    if (pinned.current && timeline.current)
      timeline.current.scrollTop = timeline.current.scrollHeight
  }, [current.turns, personal.messages])
  useEffect(() => {
    sideEnd.current?.scrollIntoView({ block: 'nearest' })
  }, [side, scratch])
  useEffect(() => {
    return () => {
      if (photo) URL.revokeObjectURL(photo)
    }
  }, [photo])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (settings.current?.open || location.hash === '#memory') return
      if (e.key === 'Escape') {
        show(null)
        setMobile(false)
        openScratch(false)
      }
      if (!personal.discussing && (e.ctrlKey || e.metaKey) && e.key === 'j') {
        e.preventDefault()
        openScratch((v) => !v)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [personal.discussing])
  function navigate(id: number, done = false) {
    setMobile(false)
    if (busy || id === current.id) return
    const resume = history.find((b) => b.id === id && !b.done)
    const previous = history.filter((b) => b !== resume)
    if (current.id !== -1 || current.turns.length || draft || note || side.length)
      previous.push({
        ...current,
        done,
        draft,
        scratch: done ? undefined : side,
        note: done ? undefined : note,
      })
    save(previous)
    set(resume ?? block(id))
    type(resume?.draft ?? '')
    noteSet(resume?.note ?? '')
    openScratch(false)
    sideSet(resume?.scratch ?? [])
    fail('')
    pinned.current = false
    requestAnimationFrame(() => {
      const el = timeline.current
      if (el) el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight)
    })
  }
  function add(message: Message, temp = false) {
    if (temp) sideSet((a) => [...a, message])
    else {
      pinned.current = true
      set((b) => ({ ...b, turns: [...b.turns, message] }))
    }
  }
  async function send(input: string, temp = false, intent: 'message' | 'hint' = 'message', withoutPages = false, editTurnId?: string) {
    const pendingUploads =
      !demo && !temp && intent === 'message' && !editTurnId ? chatUploadsRef.current : []
    if ((temp ? sideBusy : busy) || (!temp && addingTask) || (!input.trim() && !pendingUploads.length) || !personal.ready) return
    const addTask =
      !demo &&
      !temp &&
      intent === 'message' &&
      !target &&
      parseAddTaskCommand(input)
    if (addTask) {
      setAddingTask(true)
      fail('')
      try {
        await api('today', { action: 'add', title: addTask })
        personal.clearDraftIf(input)
        refreshPlan((n) => n + 1)
      } catch {
        fail('Could not add that task. Use a title of 200 characters or fewer and try again.')
      } finally {
        setAddingTask(false)
      }
      return
    }
    const role: ModelRole = temp ? 'scratch' : activeRole()
    if (!roleLive(role)) {
      show('Settings')
      return
    }
    if (!demo && !temp) {
      fail('')
      wait(true)
      pinned.current = true
      try {
        const uploadIds = pendingUploads.map((u) => u.fileId)
        const previewAttachments: TurnAttachment[] = [
          ...pendingUploads.map((u) => ({ fileId: u.fileId, noteName: u.name })),
          ...(intent === 'message' && !withoutPages && includePagesRef.current && personal.active
            ? stagedReceipts
                .filter((r) => r.targetBlockId === personal.active!.id && r.fileId)
                .slice(0, MAX_MESSAGE_ATTACHMENTS)
                .map((r) => ({
                  fileId: r.fileId!,
                  bbox: r.bbox,
                  noteName: r.noteName,
                  pageNum: r.pageNum,
                }))
            : []),
        ]
        await personal.submit(
          resolvedChoice(role),
          input,
          intent,
          intent === 'message' ? input : draft,
          intent === 'message' && target ? { targetIds: [target] } : undefined,
          undefined,
          undefined,
          withoutPages,
          previewAttachments.length ? previewAttachments : undefined,
          () => {
            if (uploadIds.length)
              setUploads(chatUploadsRef.current.filter((u) => !uploadIds.includes(u.fileId)))
            if (!previewAttachments.length) return
            setStagedReceipts((rows) =>
              rows.filter(
                (r) => !previewAttachments.some((a) => a.fileId === r.fileId),
              ),
            )
          },
          editTurnId,
          uploadIds.length ? uploadIds : undefined,
        )
        if (intent === 'message') setTarget('')
        loadReceipts()
      } finally {
        wait(false)
      }
      return
    }
    const user: Message = { role: 'user', text: input.trim() }
    const liveBase: Message[] = demo
      ? [{ role: 'assistant' as const, text: l.prompt }, ...current.turns]
      : [
          ...(personal.active?.problem
            ? [{ role: 'assistant' as const, text: personal.active.problem }]
            : []),
          ...personal.messages,
        ]
    let base = liveBase
    if (temp) {
      // Freeze the permitted context at first scratch use for this block;
      // later parent turns/draft changes never leak into scratch (M7a).
      const key = demo ? 'demo' : (personal.active?.id ?? 'none')
      if (!scratchFreeze.current || scratchFreeze.current.key !== key)
        scratchFreeze.current = {
          key,
          base: liveBase
            .filter((m) => m.text.trim())
            .map((m) => ({ role: m.role, text: m.text })),
        }
      base = scratchFreeze.current.base as Message[]
    }
    const messages: Message[] = [...base, ...(temp ? side : []), user]
    const controller = new AbortController()
    if (temp) sidePending.current = controller
    else pending.current = controller
    if (temp) {
      sideFail('')
      waitSide(true)
    } else {
      fail('')
      wait(true)
    }
    let tempAnswer = ''
    if (temp) noteSet('')
    else if (intent === 'message') type('')
    add(user, temp)
    add({ role: 'assistant', text: '', summary: '' }, temp)
    try {
      if (temp) await markHelp(personal.active?.id)
      await stream(
        {
          ...resolvedChoice(role),
          messages: messages
            .filter(({ text }) => text.trim())
            .slice(-16)
            .map(({ role: messageRole, text }) => ({ role: messageRole, text })),
          topic: demo ? l.title : (personal.active?.title ?? 'Study session'),
          scratch: temp,
        },
        controller.signal,
        (text, field) => {
          if (temp && field === 'text') tempAnswer += text
          const update = (rows: Message[]) =>
            rows.map((m, i) =>
              i === rows.length - 1 ? { ...m, [field]: (m[field] ?? '') + text } : m,
            )
          if (temp) sideSet(update)
          else set((b) => ({ ...b, turns: update(b.turns) }))
        },
        undefined,
        undefined,
        undefined,
        temp && scratchImages.length
          ? {
              'x-manta-images': JSON.stringify(
                scratchImages.map((s) => {
                  const comma = s.dataUrl.indexOf(',')
                  const mime = /:(.*?);/.exec(s.dataUrl.slice(0, comma))?.[1] ?? 'image/png'
                  return { type: 'image', data: s.dataUrl.slice(comma + 1), mimeType: mime }
                }),
              ),
            }
          : undefined,
      )
      if (temp && tempAnswer.trim()) {
        setScratchImages([])
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        if (temp) sideFail((e as Error).message)
        else fail((e as Error).message)
      }
      if (temp) {
        sideSet((s) => s.slice(0, -2))
        noteSet(input)
      } else {
        set((b) => ({ ...b, turns: b.turns.slice(0, -2) }))
        if (intent === 'message') type(input)
      }
    } finally {
      if (temp) {
        waitSide(false)
        sidePending.current = null
      } else {
        wait(false)
        pending.current = null
      }
    }
  }
  async function finishStudy() {
    const id = await personal.finishBlock()
    if (!id) return
    setFinishedPart(id)
    try {
      setOpenCard({ id, ...(await personal.readCard(id)) })
    } catch {
      fail('Study block saved, but the recap could not be opened.')
    }
    if (roleLive('orchestrator')) {
      wait(true)
      try {
        await personal.recapCard(resolvedChoice('orchestrator'), id)
      } finally {
        wait(false)
      }
    }
  }
  async function openQueueStudy(item: StudyQueueItem) {
    if (busy || startingCard || !personal.ready) return
    setStartingCard(true)
    try {
      if (item.status === 'finished') {
        await personal.viewBlock(item.blockId)
      } else if (item.status === 'paused') {
        await personal.switchTo(item.blockId)
        openPlan(false)
      }
    } finally {
      setStartingCard(false)
    }
  }
  const studyQueue = personal.studyQueue.map((item) =>
    item.status === 'active' && personal.inCard
      ? { ...item, elapsedMs: Math.max(item.elapsedMs, personal.elapsedSec * 1000) }
      : item,
  )
  function composer(temp = false) {
    const text = temp ? note : draft
    const composerBusy = temp ? sideBusy : busy
    return (
      <form
        className="composer"
        onPaste={(e) => {
          if (temp || demo) return
          const files = Array.from(e.clipboardData.items)
            .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
            .map((item) => item.getAsFile())
            .filter((file): file is File => !!file)
          if (!files.length) return
          e.preventDefault()
          for (const file of files) void addChatUpload(file)
        }}
        onSubmit={(e) => {
          e.preventDefault()
          if (temp) {
            if (sideBusy) sidePending.current?.abort()
            else void send(text, true)
            return
          }
          if (busy && personal.stopper) personal.stopper()
          else if (busy) pending.current?.abort()
          else void send(text, temp)
        }}
      >
        <input
          ref={chatUploadInput}
          type="file"
          accept="image/png,image/jpeg,image/webp,application/pdf"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            for (const file of Array.from(e.target.files ?? [])) void addChatUpload(file)
            e.target.value = ''
          }}
        />
        {!temp && !demo && (chatUploads.length > 0 || uploadingImages > 0) && (
          <div className="receiptTray uploadTray" aria-label="Uploaded images">
            <div className="receiptList">
              {chatUploads.map((u) => (
                <span className="receiptThumb attached" key={u.fileId}>
                  <button
                    type="button"
                    className="receiptPreview"
                    title={`Open ${u.name}`}
                    aria-label={`Open ${u.name}`}
                    onClick={() => u.name.endsWith('.pdf') ? openViewer(u.fileId,1) : setNotebookFileId(u.fileId)}
                  >
                    <span className="receiptThumbBox">
                      {u.name.endsWith('.pdf') ? 'PDF' : <ReceiptThumb fileId={u.fileId} fit="cover" />}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="receiptRemove"
                    aria-label={`Remove ${u.name}`}
                    title="Remove image"
                    onClick={() => void removeChatUpload(u.fileId)}
                  >
                    <X />
                  </button>
                </span>
              ))}
              {uploadingImages > 0 && <small>Uploading…</small>}
            </div>
          </div>
        )}
        <textarea
          disabled={(!personal.loaded && !demo) || !!personal.viewing}
          rows={1}
          maxLength={16000}
          value={text}
          onChange={(e) => {
            ;(temp ? noteSet : personal.editDraft)(e.target.value)
            e.target.style.height = 'auto'
            e.target.style.height = e.target.scrollHeight + 'px'
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (!composerBusy) void send(text, temp)
            }
          }}
          onBlur={() => {
            if (!temp && !busy) void personal.flush()
          }}
          aria-label={temp ? 'Scratch message' : 'Message tutor'}
          placeholder={
            temp
              ? 'Ask a side question…'
              : personal.inCard && !personal.viewing
                ? 'Answer or ask your tutor…'
                : discussing ? 'Discuss your goals or attach materials…' : 'Ask a question, paste a problem, or plan today…'
          }
        />
        <div className="row between">
          <div className="row">
            {!temp && (
              <>
                <button type="button" title="Notebook preview" onClick={() => show('Notebook')}>
                  <NotebookPen />
                </button>
                {!demo && (
                  <button
                    type="button"
                    title={uploadingImages ? 'Uploading…' : 'Attach image or PDF (text only)'}
                    aria-label="Upload image or PDF"
                    disabled={busy || uploadingImages > 0 || chatUploads.length >= MAX_MESSAGE_ATTACHMENTS}
                    onClick={() => chatUploadInput.current?.click()}
                  >
                    <ImagePlus />
                  </button>
                )}
                {!demo && !discussing && targets.length > 0 && (
                  <select
                    aria-label="Assess this submission"
                    className={target ? 'assessment selectedTarget' : 'assessment'}
                    title={targets.find((t) => t.id === target)?.title ?? 'Assess this submission'}
                    value={target}
                    disabled={busy}
                    onChange={(e) => setTarget(e.target.value)}
                  >
                    <option value="">Assess…</option>
                    {targets.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  title={detour ? 'Finish the detour first (no nesting)' : 'Scratch chat (Ctrl+J)'}
                  disabled={!!detour || personal.discussing}
                  onClick={() => openScratch(true)}
                >
                  <MessageSquareDashed />
                </button>
              </>
            )}
          </div>
          <button
            aria-label={composerBusy ? 'Stop' : 'Send'}
            className="send"
            onMouseDown={(e) => e.preventDefault()}
            disabled={!personal.ready || (!composerBusy && !text.trim() && (temp || chatUploads.length === 0))}
          >
            {composerBusy ? <Square size={14} /> : <ArrowUp />}
          </button>
        </div>
      </form>
    )
  }
  const messageRows = personal.messages
  let lastSentPageIndex = -1
  for (let i = messageRows.length - 1; i >= 0; i--) {
    if (messageRows[i].role === 'user' && messageRows[i].attachments?.length) {
      lastSentPageIndex = i
      break
    }
  }
  const lastSentPage = lastSentPageIndex >= 0 ? messageRows[lastSentPageIndex] : undefined
  const marksByPage = new Map<string, PageMark[]>()
  for (let i = lastSentPageIndex + 1; i < messageRows.length; i++) {
    const artifact = messageRows[i].artifact
    if (artifact?.type !== 'marks') continue
    const previous = marksByPage.get(artifact.pageId) ?? []
    marksByPage.set(artifact.pageId, [...previous, ...artifact.marks])
  }
  const annotatedPages: AnnotatedPage[] = []
  for (const [pageId, marks] of marksByPage) {
    const receipt = allReceipts.find((r) => r.fileId === pageId)
    const attachment = lastSentPage?.attachments?.find((a) => a.fileId === pageId)
    const noteName = receipt?.noteName ?? attachment?.noteName ?? 'Notebook'
    const pageNum = receipt?.pageNum ?? attachment?.pageNum
    annotatedPages.push({
      fileId: pageId,
      title: pageNum !== null && pageNum !== undefined ? `${noteName} · p.${pageNum}` : noteName,
      marks,
    })
  }
  const annotationKey = annotatedPages
    .map(
      (page) =>
        `${page.fileId}:${page.marks
          .map((m) => `${m.kind}:${m.box.join(',')}:${m.text}`)
          .join('|')}`,
    )
    .join('||')
  const pagePreviewKey = annotationKey
  const showPagePreview =
    !demo &&
    annotatedPages.length > 0 &&
    dismissedPagePreview !== pagePreviewKey &&
    !panel &&
    !scratch &&
    !mobile &&
    !notebookFileId
  const popoverStart =
    pagePopoverStart?.key === pagePreviewKey ? pagePopoverStart.fileId : undefined
  const openAnnotations = (pageId: string) => {
    if (!annotatedPages.some((page) => page.fileId === pageId)) {
      setNotebookFileId(pageId)
      return
    }
    setPagePopoverStart({ key: pagePreviewKey, fileId: pageId })
    setDismissedPagePreview('')
  }
  return (
    <div className="shell">
      {mobile && <div className="shade navShade" onClick={() => setMobile(false)} />}
      <aside className={`${hidden ? 'hiddenNav' : ''} ${mobile ? 'mobile' : ''}`}>
        <div className="brand row">
          <img src="/manta.svg" width="32" height="32" alt="" />
          Manta
        </div>
        <nav>
          {demo && <button
            className={current.id === -1 ? 'selected' : ''}
            disabled={busy}
            onClick={() => navigate(-1)}
          >
            <BookOpen />
            Today
          </button>}
          {!demo && (
            <>
              <button disabled={busy} onClick={() => show('Courses')}>
                <Library />
                Courses
              </button>
              {(() => {
                const digestMap = new Map(personal.sessionDigests.map((d) => [d.sessionId, d]))
                const childrenByParent = new Map<string, typeof personal.sessionChildren>()
                const childIdSet = new Set<string>()
                const parentIdSet = new Set<string>()
                for (const c of personal.sessionChildren) {
                  childIdSet.add(c.blockId)
                  parentIdSet.add(c.parentId)
                  const list = childrenByParent.get(c.parentId) ?? []
                  list.push(c)
                  childrenByParent.set(c.parentId, list)
                }
                const activeBlocks = personal.blocks.filter(
                  (b) =>
                    !childIdSet.has(b.id) && (b.status === 'active' ||
                    (b.status === 'paused' && parentIdSet.has(b.id))),
                )
                const pausedLegacySessions = personal.blocks.filter(
                  (b) =>
                    b.status === 'paused' && !childIdSet.has(b.id) && !parentIdSet.has(b.id),
                )
                const closedSessions = personal.blocks.filter(
                  (b) => b.status === 'finished' && !childIdSet.has(b.id),
                )
                const groupedIds = new Set([...closedSessions,...activeBlocks].map((b) => b.id))
                const standaloneFinishedBlocks = personal.blocks.filter(
                  (b) =>
                    b.status === 'finished' &&
                    childIdSet.has(b.id) &&
                    !personal.sessionChildren.some(
                      (c) => c.blockId === b.id && groupedIds.has(c.parentId),
                    ),
                )
                return (
                  <>
                    <section key="Study">
                      <h4>
                        Session
                        {!personal.inCard && !personal.discussing && (
                          <button
                            aria-label="New session"
                            title="End current session and start a new one"
                            disabled={busy}
                            onClick={() => void handleNewSession()}
                          >
                            <Plus />
                          </button>
                        )}
                      </h4>
                      {activeBlocks.map((b) => {
                        const children = personal.studyQueue.filter(c=>c.parentId===b.id)
                        return <div key={b.id} className="sideSessionGroup liveSession">
                        <button
                          disabled={busy}
                          className={
                            b.id === personal.active?.id && !personal.viewing ? 'selected' : ''
                          }
                          onClick={() =>
                            b.status === 'paused' ? void personal.switchTo(b.id) : personal.back()
                          }
                        >
                          <i
                            className={`dot ${b.status === 'active' ? 'dot-active' : 'dot-paused'}`}
                          />
                          <span className="sideBlockTitle">
                            <Prose text={b.title} />
                          </span>
                          <small>{b.status}</small>
                        </button>
                        {children.length > 0 && (
                          <details key={children.find(c=>c.status==='active')?.blockId ?? 'idle'} className="sideSessionChildren" open>
                            <summary>{children.length} study {children.length===1?'block':'blocks'}</summary>
                            {children.map(c=>(
                              <button key={c.blockId} disabled={busy} title={c.title}
                                className={`sideChildItem${(personal.viewing?.id ?? personal.active?.id)===c.blockId?' selected':''}`}
                                onClick={()=>c.status==='active'?personal.back():c.status==='paused'?void personal.switchTo(c.blockId):void personal.viewBlock(c.blockId)}>
                                <i className={`dot dot-${c.status==='finished'?'closed':c.status}`} />
                                <span className="sideBlockTitle"><Prose text={c.title} /></span>
                                <small>{c.status}</small>
                              </button>
                            ))}
                          </details>
                        )}
                        </div>
                      })}
                      {pausedLegacySessions.length > 0 && (
                        <details className="olderSessions">
                          <summary>Paused sessions ({pausedLegacySessions.length})</summary>
                          {pausedLegacySessions.map((b) => (
                            <button
                              key={b.id}
                              disabled={busy || personal.discussing}
                              className="sideClosedItem"
                              onClick={() => void personal.switchTo(b.id)}
                            >
                              <i className="dot dot-paused" />
                              <span className="sideBlockTitle">
                                {b.title === 'Study session'
                                  ? new Date(b.updatedAt).toLocaleString(undefined, {
                                      dateStyle: 'medium',
                                      timeStyle: 'short',
                                    })
                                  : b.title}
                              </span>
                            </button>
                          ))}
                        </details>
                      )}
                    </section>
                    {(closedSessions.length > 0 || standaloneFinishedBlocks.length > 0) && (
                      <section key="History" className="sideHistory">
                        <h4>History</h4>
                        {closedSessions.map((b) => {
                          const digest = digestMap.get(b.id)
                          const isEnding =
                            digest?.state === 'ending' || personal.compilingIds.includes(b.id)
                          const children = childrenByParent.get(b.id) ?? []
                          const selected = personal.viewing?.id === b.id
                          return (
                            <div key={b.id} className="sideSessionGroup">
                              <button
                                disabled={busy}
                                className={`sideClosedItem${selected ? ' selected' : ''}${isEnding ? ' sideEndingItem' : ''}`}
                                onClick={() => void personal.viewBlock(b.id)}
                              >
                                <i
                                  className={`dot ${isEnding ? 'dot-ending' : 'dot-closed'}`}
                                />
                                <span className="sideBlockTitle">
                                  <Prose text={digest?.title ?? b.title} />
                                </span>
                                {isEnding && <small className="endingBadge">ending…</small>}
                              </button>
                              {children.length > 0 && (
                                <details className="sideSessionChildren">
                                  <summary>
                                    {children.length} study{' '}
                                    {children.length === 1 ? 'block' : 'blocks'}
                                  </summary>
                                  {children.map((c) => (
                                    <button
                                      key={c.blockId}
                                      disabled={busy || (personal.discussing && c.status==='paused')}
                                      className={`sideChildItem${personal.viewing?.id === c.blockId ? ' selected' : ''}`}
                                      onClick={() =>
                                        c.status === 'paused'
                                          ? void personal.switchTo(c.blockId)
                                          : void personal.viewBlock(c.blockId)
                                      }
                                    >
                                      <i
                                        className={`dot ${c.status === 'paused' ? 'dot-paused' : 'dot-closed'}`}
                                      />
                                      <span className="sideBlockTitle">
                                        <Prose text={c.title} />
                                      </span>
                                    </button>
                                  ))}
                                </details>
                              )}
                            </div>
                          )
                        })}
                        {standaloneFinishedBlocks.map((b) => (
                          <button
                            key={b.id}
                            disabled={busy}
                            className={`sideClosedItem${personal.viewing?.id === b.id ? ' selected' : ''}`}
                            onClick={() => void personal.viewBlock(b.id)}
                          >
                            <i className="dot dot-closed" />
                            <span className="sideBlockTitle">
                              <Prose text={b.title} />
                            </span>
                          </button>
                        ))}
                      </section>
                    )}
                  </>
                )
              })()}
            </>
          )}
          {demo &&
            ['In progress', 'Review due', 'Up next', 'History'].map((group, g) => {
              const entries = lessons.flatMap((lesson, i) => {
                const previous = history.findLast((b) => b.id === i)
                const where =
                  i === current.id
                    ? 'In progress'
                    : previous?.done
                      ? 'History'
                      : previous
                        ? 'In progress'
                        : lesson.group
                return where === group
                  ? [
                      <button
                        disabled={busy}
                        className={i === current.id ? 'selected' : ''}
                        key={i}
                        onClick={() => navigate(i)}
                      >
                        <i className={'dot d' + g} />
                        {lesson.title}
                      </button>,
                    ]
                  : []
              })
              return entries.length ? (
                <section key={group}>
                  <h4>{group}</h4>
                  {entries}
                </section>
              ) : null
            })}
        </nav>
        <div className="navBottom row between">
          <button onClick={() => show('Parked questions')}>
            <Bookmark />
            Parked {(demo ? parked.length : personal.parked.length) || ''}
          </button>
          <button onClick={() => show('Settings')}>
            <Settings2 />
            Settings
          </button>
        </div>
      </aside>
      <div className="workspace">
        <header className="row">
          <button
            title="Toggle sidebar"
            onClick={() =>
              matchMedia('(max-width: 800px)').matches ? setMobile(true) : hide((v) => !v)
            }
          >
            <PanelLeft />
          </button>
          {demo ? (
            <>
              <button className="course" onClick={() => show('Linear Algebra')}>
                Linear Algebra
              </button>
              <ChevronRight size={13} />
              <span>{l.title}</span>
            </>
          ) : (
            <span className="workspaceTitle">
              {personal.viewing ? (
                <>
                  <Prose text={personal.viewing.title} /> ·{' '}
                  {personal.viewing.sessionDigest ? 'read-only' : personal.viewing.status}
                </>
              ) : (
                <Prose text={personal.active?.title ?? 'Today'} />
              )}
            </span>
          )}
          {!demo && (
            <span className="workspaceActions">
              <button type="button" className="contextToggle" aria-label="Memory" title="Memory" onClick={() => { location.hash = 'memory' }}>
                <Brain /> <span>Memory</span>
              </button>
              <button type="button" className="contextToggle" aria-label="Context window" title="Context window" onClick={() => show('Context window')}>
                <BookOpen /> <span>Context</span>
              </button>
              <button
                type="button"
                className="todayToggle"
                aria-label="Session Plan"
                aria-expanded={planOpen}
                aria-controls="today-plan"
                onClick={() => openPlan((open) => !open)}
              >
                <ListTodo />
                Plan
              </button>
              <button
                type="button"
                title="Notebook relay — status and controls"
                onClick={() => show('Relay')}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 12,
                }}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background:
                      relayStatus?.phase === 'polling'
                        ? 'var(--green)'
                        : relayStatus?.phase === 'conflict' || relayStatus?.phase === 'checking'
                          ? 'var(--gold)'
                          : relayStatus?.phase === 'error'
                            ? 'var(--danger)'
                            : 'var(--muted)',
                  }}
                />
                {relayStatus?.phase === 'polling'
                  ? 'Relay on'
                  : relayStatus?.phase === 'conflict'
                    ? 'Room busy'
                    : relayStatus?.phase === 'checking'
                      ? 'Relay…'
                      : relayStatus?.phase === 'error'
                        ? 'Relay error'
                        : 'Relay off'}
              </button>
            </span>
          )}
        </header>
        <div className="workspaceBody">
          <div className={`chatPane ${discussing?'planningFocus':!demo && personal.inCard && !personal.viewing ? 'studyFocus' : ''}`}>
            <main
              ref={timeline}
              onScroll={(e) => {
                const t = e.currentTarget
                pinned.current = t.scrollHeight - t.scrollTop - t.clientHeight < 44
                setShowLatest(!pinned.current)
              }}
              onClickCapture={(e) => {
                if (e.target instanceof Element && e.target.closest('summary, .orchestratorPeekToggle') && !e.target.closest('.studyRole')) {
                  pinned.current = false
                  const pane = e.currentTarget
                  requestAnimationFrame(() => {
                    pinned.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 44
                    setShowLatest(!pinned.current)
                  })
                }
              }}
            >
              <div className="column">
                {history.map((b, i) => (
                  <details className="summary" key={i}>
                    <summary className="row">
                      {b.done ? <Check /> : <CirclePause />}
                      {(lessons[b.id] ?? general).title}
                      <span className="mono">
                        {b.done ? 'Finished' : 'Paused'} · {format(b.elapsed)}
                      </span>
                      <ChevronDown />
                    </summary>
                    <Lesson item={b} />
                  </details>
                ))}
                {!demo && personal.activeCard && !personal.viewing && (
                  <section
                    className={`orchestratorContext ${orchestratorPeek ? 'peekOpen' : 'peekCollapsed'}`}
                    aria-label="Orchestrator chat"
                  >
                    <button
                      type="button"
                      className="orchestratorPeekToggle"
                      aria-expanded={orchestratorPeek}
                      aria-controls="orchestrator-plan-body"
                      onClick={() => setOrchestratorPeek((open) => !open)}
                    >
                      <ChevronRight size={13} aria-hidden="true" />
                      Orchestrator · {orchestratorPeek ? 'Hide plan' : 'View plan'}
                    </button>
                    <div
                      id="orchestrator-plan-body"
                      className="orchestratorPeekBody"
                      hidden={!orchestratorPeek}
                    >
                      <BlockHeader role="Orchestrator" className="orchestratorRole" />
                      <Turns
                        messages={personal.orchestratorMessages}
                        orchestrator
                        onOpenCitation={openViewer}
                        onOpenNotebook={setNotebookFileId}
                        onOpenAnnotations={openAnnotations}
                        onAddTasks={!busy ? addOfferedTasks : undefined}
                        onSaveProfile={!busy ? saveProfileOffer : undefined}
                        onTaskChanged={!busy ? () => refreshPlan((n) => n + 1) : undefined}
                        onCardArchived={!busy ? () => { refreshPlan((n) => n + 1); void personal.reload(true) } : undefined}
                      />
                    </div>
                  </section>
                )}
                <article
                  className={
                    !demo && personal.activeCard && !personal.viewing
                      ? 'activeStudyCard'
                      : l === general
                        ? ''
                        : 'focused'
                  }
                >
                  {l !== general && (
                    <div className="row blockTitle">
                      <h1>{l.title}</h1>
                      <span className="timer mono">
                        <Clock3 size={14} />
                        {format(current.elapsed)} / {l.time}m
                      </span>
                    </div>
                  )}
                  {!demo ? (
                    personal.viewing ? (
                      <>
                        <BlockHeader
                          role={personal.viewing.sessionDigest ? 'Closed session (read-only)' : 'Study block'}
                          title={personal.viewing.sessionDigest?.title ?? personal.viewing.title}
                          status={
                            personal.viewing.sessionDigest?.state === 'ending'
                              ? 'compiling…'
                              : personal.viewing.status
                          }
                          className="viewingHeader"
                        />
                        <div className="row actions">
                          <span>
                            {personal.viewing.sessionDigest
                              ? `Closed ${personal.viewing.sessionDigest.day} · read-only`
                              : personal.viewing.status}
                          </span>
                          <button disabled={busy} onClick={() => personal.back()}>
                            Back to active session
                          </button>
                        </div>
                        {personal.viewing.sessionDigest && (
                          <ClosedSessionSummary
                            digest={personal.viewing.sessionDigest}
                            busy={busy}
                            retrying={
                              personal.viewing.sessionDigest.state === 'ending' ||
                              personal.compilingIds.includes(personal.viewing.id)
                            }
                            canRetry={roleLive('orchestrator')}
                            onRetry={() =>
                              personal.recompileSession(
                                personal.viewing!.id,
                                resolvedChoice('orchestrator'),
                              )
                            }
                            onBring={bringIntoSession}
                            onView={(id) => void personal.viewBlock(id)}
                          />
                        )}
                        <Turns
                          messages={personal.viewing.messages}
                          refreshGrades={personal.reloadGrades}
                          onOpenCitation={openViewer}
                          onOpenNotebook={setNotebookFileId}
                          onOpenAnnotations={openAnnotations}
                        />
                      </>
                    ) : (
                      <>
                        {personal.activeCard ? (
                          <BlockHeader
                            headerRef={studyRole}
                            role={`${
                              personal.activeCard.kind === 'check'
                                ? 'Quick Check'
                                : personal.activeCard.kind === 'lesson'
                                  ? 'Lesson'
                                  : 'Problem'
                            }`}
                            title={personal.active?.title}
                            prompt={personal.active?.problem ? <Prose text={personal.currentStep?.text ?? personal.active.problem} /> : undefined}
                            promptTitle={personal.currentStep?.text ?? personal.active?.problem}
                            brief={personal.active?.cardBrief ?? undefined}
                            meta={
                              personal.activeAssignment
                                ? `Practice set: ${personal.activeAssignment.title} · Part ${
                                    (personal.activeAssignment.parts.find(
                                      (part) => part.blockId === personal.active?.id,
                                    )?.ordinal ?? 0) + 1
                                  } of ${personal.activeAssignment.total} · ${
                                    personal.activeAssignment.verified
                                  } of ${personal.activeAssignment.total} verified`
                                : undefined
                            }
                            timer={format(personal.elapsedSec)}
                            actions={
                              <>
                                <button
                                  type="button"
                                  disabled={busy || !personal.ready}
                                  onClick={() => void personal.finishBlock('pause')}
                                >
                                  Pause
                                </button>
                                <button
                                  type="button"
                                  className={personal.currentStep?.kind === 'wrap' ? 'finish' : 'finishEarly'}
                                  disabled={busy || !personal.ready}
                                  onClick={() => void finishStudy()}
                                >
                                  Finish <Check />
                                </button>
                              </>
                            }
                          />
                        ) : (discussing || personal.started || personal.messages.length > 0 || personal.active?.problem) ? (
                          <BlockHeader
                            role={discussing?'Orchestrator · Planning':'Orchestrator'}
                            title={personal.active?.title}
                            status={discussing?undefined:personal.active?.mode}
                            timer={discussing?undefined:format(personal.elapsedSec)}
                            className="orchestratorRole"
                          />
                        ) : (
                          <section className="sessionBriefingHero" aria-label="Start session briefing">
                            <div className="briefingEyebrow">Orchestrator · Deep Briefing</div>
                            <h2>Ready to decide what to study?</h2>
                            <p>
                              Analyze your due reviews, recent failure modes, last session handoff, and deadlines to build today&apos;s Session Plan and launch Step 1.
                            </p>
                            {planControls}
                            <div className="briefingActions">
                              <button
                                type="button"
                                className="primary"
                                disabled={busy || !personal.ready || !!uploadingImages}
                                onClick={() => void handlePlanSession()}
                              >
                                {personal.compilingIds.length > 0
                                  ? 'Plan my session (wrapping up last session…)'
                                  : 'Plan my session'}
                              </button>
                              <button disabled={busy || !personal.ready} onClick={()=>void choosePhase('planning')}>Discuss first</button>
                              <button disabled={busy || !personal.ready} onClick={()=>void choosePhase('started')}>Start without a plan</button>
                            </div>
                          </section>
                        )}
                        {!personal.activeCard && personal.active?.problem && <Prose text={personal.active.problem} />}
                        {personal.activeAssignment && (
                          <AssignmentTracker
                            assignment={personal.activeAssignment}
                            compact
                            busy={busy}
                            openCard={openCard}
                            onSwitch={(id) => void personal.switchTo(id)}
                            onOpenWork={(id) => void personal.viewBlock(id)}
                            onLoadBrief={async (id) => {
                              try {
                                setOpenCard({ id, ...(await personal.readCard(id)) })
                              } catch {
                                fail('Could not load this recap.')
                              }
                            }}
                            onOpenCitation={openViewer}
                          />
                        )}
                        <Turns
                          key={personal.active?.id}
                          messages={personal.messages}
                          onOpenAnnotations={openAnnotations}
                          onEdit={!busy && personal.ready ? async (text, turnId) => {
                            if (!roleLive(activeRole())) { show('Settings'); return false }
                            if (!turnId) return false
                            if (
                              draft.trim() &&
                              draft !== text &&
                              !(await confirm({
                                title: 'Replace the current draft?',
                                message: 'Replace the current draft and apply this edit?',
                                confirmLabel: 'Replace draft',
                              }))
                            )
                              return false
                            void send(text, false, 'message', true, turnId)
                            return true
                          } : undefined}
                          onRetry={!busy && personal.ready && !personal.inCard && personal.active?.mode === 'learn' && !target ? async (text) => {
                            if (!roleLive('orchestrator')) { show('Settings'); return }
                            if (
                              draft.trim() &&
                              draft !== text &&
                              !(await confirm({
                                title: 'Replace the current draft?',
                                message: 'Replace the current draft and retry as a new turn?',
                                confirmLabel: 'Replace & retry',
                              }))
                            )
                              return
                            fail('')
                            wait(true)
                            void personal.submit(resolvedChoice('orchestrator'), text, 'message', text, undefined, undefined, undefined, true).finally(() => wait(false))
                          } : undefined}
                          onStop={personal.stopper ? () => personal.stopper?.() : undefined}
                          orchestrator={!personal.inCard}
                          between={(index) => {
                            const atIndex = personal.cards.filter((card) => card.index === index)
                            const activeAssignments = personal.assignments.filter(
                              (assignment) =>
                                assignment.parentId === personal.active?.id &&
                                atIndex.some((card) => card.assignmentId === assignment.id),
                            )
                            return (
                              <>
                                {activeAssignments.map((assignment) => (
                                  <AssignmentTracker
                                    key={assignment.id}
                                    assignment={assignment}
                                    compact
                                    busy={busy}
                                    openCard={openCard}
                                    onSwitch={(id) => void personal.switchTo(id)}
                                    onOpenWork={(id) => void personal.viewBlock(id)}
                                    onLoadBrief={async (id) => {
                                      try {
                                        setOpenCard({
                                          id,
                                          ...(await personal.readCard(id)),
                                        })
                                      } catch {
                                        fail('Could not load this recap.')
                                      }
                                    }}
                                    onOpenCitation={openViewer}
                                  />
                                ))}
                                {atIndex
                                  .filter((card) => !card.assignmentId)
                                  .map((card) => (
                                    <Fragment key={card.blockId}>
                                      <article
                                        className="studyCard"
                                        data-study-id={card.blockId}
                                        data-status={card.status}
                                        key={card.blockId}
                                        aria-label={`${card.kind}: ${card.title}`}
                                      >
                                        <div>
                                          <small>
                                            {card.kind === 'check'
                                              ? 'Quick Check'
                                              : card.kind === 'lesson'
                                                ? 'Lesson'
                                                : 'Problem'}{' '}
                                            · {card.status}
                                          </small>
                                          <Prose
                                            text={
                                              openCard?.id === card.blockId
                                                ? openCard.problem || card.title
                                                : card.title
                                            }
                                            className="studyCardTitle"
                                          />
                                        </div>
                                        <button
                                          disabled={busy}
                                          aria-expanded={openCard?.id === card.blockId}
                                          onClick={async () => {
                                            if (openCard?.id === card.blockId)
                                              return setOpenCard(undefined)
                                            try {
                                              setOpenCard({
                                                id: card.blockId,
                                                ...(await personal.readCard(card.blockId)),
                                              })
                                            } catch {
                                              fail('Could not open that study card.')
                                            }
                                          }}
                                        >
                                          {openCard?.id === card.blockId
                                            ? 'Collapse'
                                            : card.status === 'finished'
                                              ? 'Open work'
                                              : 'View transcript'}
                                        </button>
                                        {card.status === 'paused' && (
                                          <button
                                            disabled={busy}
                                            className="primary"
                                            onClick={() => void personal.switchTo(card.blockId)}
                                          >
                                            Resume
                                          </button>
                                        )}
                                      </article>
                                      {card.status === 'finished' && (
                                        <details
                                          className="studyCard"
                                          aria-label={`Study recap: ${card.title}`}
                                        >
                                          <summary>
                                            Study recap <span>View evidence</span>
                                          </summary>
                                          {openCard?.id === card.blockId ? (
                                            openCard.brief ? (
                                              <StudyBriefView
                                                brief={openCard.brief}
                                                meta={{
                                                  hints: openCard.hints,
                                                  completed: openCard.completed,
                                                  unfinished: openCard.unfinished,
                                                }}
                                                onOpenCitation={openViewer}
                                              />
                                            ) : (
                                              <small>No recorded brief.</small>
                                            )
                                          ) : (
                                            <button
                                              onClick={async () => {
                                                try {
                                                  setOpenCard({
                                                    id: card.blockId,
                                                    ...(await personal.readCard(card.blockId)),
                                                  })
                                                } catch {
                                                  fail('Could not load this recap.')
                                                }
                                              }}
                                            >
                                              Load recorded stats
                                            </button>
                                          )}
                                        </details>
                                      )}
                                      {openCard?.id === card.blockId &&
                                        openCard.messages.length > 0 && (
                                          <details>
                                            <summary>Study block conversation</summary>
                                            <div className="inlineCardTranscript">
                                              <Turns
                                                messages={openCard.messages}
                                                onOpenCitation={openViewer}
                                                onOpenNotebook={setNotebookFileId}
                                                onOpenAnnotations={openAnnotations}
                                                refreshGrades={async () =>
                                                  setOpenCard({
                                                    id: card.blockId,
                                                    ...(await personal.readCard(card.blockId)),
                                                  })
                                                }
                                              />
                                            </div>
                                          </details>
                                        )}
                                    </Fragment>
                                  ))}
                              </>
                            )
                          }}
                          refreshGrades={personal.reloadGrades}
                          onVisualAsk={(s) => type(draft ? draft + '\n' + s : s)}
                          onStartCard={
                            !busy && !startingCard && personal.ready && !personal.inCard
                              ? (offer) => {
                                  setStartingCard(true)
                                  void personal
                                    .startCard(offer)
                                    .then(async (started) => {
                                      if (!started || offer.kind !== 'lesson' || !roleLive('lesson')) return
                                      wait(true)
                                      try {
                                        await personal.openLesson(resolvedChoice('lesson'))
                                      } finally {
                                        wait(false)
                                      }
                                    })
                                    .finally(() => setStartingCard(false))
                                }
                              : undefined
                          }
                          onAddTasks={!busy && !demo ? addOfferedTasks : undefined}
                          onSaveProfile={!busy && !demo ? saveProfileOffer : undefined}
                          onTaskChanged={!busy && !personal.inCard ? () => refreshPlan((n) => n + 1) : undefined}
                          onCardArchived={!busy && !personal.inCard ? () => { refreshPlan((n) => n + 1); void personal.reload(true) } : undefined}
                          onOpenCitation={openViewer}
                          onOpenNotebook={setNotebookFileId}
                        />
                        <div className="row actions">
                          {nextPart && (
                            <button className="primary continuePart" disabled={busy || !personal.ready || startingCard} onClick={() => {
                              setStartingCard(true)
                              void personal.switchTo(nextPart.blockId).finally(() => setStartingCard(false))
                            }}>
                              {busy ? 'Waiting for debrief…' : `Continue to part ${nextPart.ordinal + 1}`}
                            </button>
                          )}
                          {retry && (
                            <button
                              disabled={
                                busy ||
                                !personal.ready ||
                                (retry.intent === 'message' && !!draft && draft !== retry.userText)
                              }
                              onClick={() => void send(retry.userText, false, retry.intent)}
                            >
                              <RotateCcw />
                              Retry
                            </button>
                          )}
                        </div>
                      </>
                    )
                  ) : (
                    <>
                      <Lesson item={current} />
                      {l === general ? (
                        <div className="row actions">
                          {lessons.map((lesson, id) => {
                            const prior = history.findLast((b) => b.id === id)
                            if (prior?.done || (!prior && lesson.group !== 'Review due'))
                              return null
                            return (
                              <button key={id} disabled={busy} onClick={() => navigate(id)}>
                                {prior ? 'Resume' : 'Review'} · {lesson.title} <ArrowRight />
                              </button>
                            )
                          })}
                        </div>
                      ) : (
                        <div className="row actions">
                          <button
                            disabled={busy}
                            onClick={() => {
                              if (roleLive(activeRole())) void send('Give me one small hint.', false, 'hint')
                              else add({ role: 'assistant', text: l.hint })
                            }}
                          >
                            <Lightbulb />
                            Hint
                          </button>
                          <button
                            disabled={busy}
                            onClick={() => add({ role: 'assistant', text: l.review })}
                          >
                            Show explanation
                          </button>
                          <button
                            className="finish"
                            disabled={busy}
                            onClick={() => navigate(-1, true)}
                          >
                            Finish <Check />
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </article>
              </div>
            </main>
            <footer>
              {showLatest && <button className="jumpLatest" onClick={jumpToLatest}>↓ Jump to latest</button>}
              <div className="column">
                {(demo || personal.active?.problem || personal.messages.length > 0 || draft.trim() || error || personal.saveStatus === 'conflict') && (
                <div className="row between bar">
                  <span>
                    {!demo &&
                      !personal.viewing &&
                      (personal.inCard ? (
                        <strong className="studyComposerRole">● Tutor</strong>
                      ) : (
                        <strong className="orchestratorComposerRole">Orchestrator</strong>
                      ))}
                    {demo
                      ? l === general
                        ? 'Today'
                        : `Practice · ${l.section}`
                      : personal.active?.problem?.trim() ||
                          personal.messages.length > 0 ||
                          draft.trim()
                        ? <>{discussing ? ' · Planning' : !personal.inCard && personal.started && <span className="elapsed"> · Session elapsed {format(personal.elapsedSec)}</span>}{!!personal.active?.assistanceUsed && ' · assistance used'}</>
                        : personal.active?.assistanceUsed
                          ? 'Assistance used'
                          : 'Today'}
                  </span>
                  {!demo && personal.inCard && !personal.viewing && (
                    <>
                      <button disabled={busy || !personal.ready} title="Ask for one small hint without sending your draft" onClick={() => void send('Give me one small hint.', false, 'hint')}>
                        <Lightbulb /> Hint
                      </button>
                      <button disabled={busy || !!detour || !personal.active} title="Park this step for a five-minute prerequisite detour" onClick={() => {
                        setDetourTopicInput('')
                        setDetourArming(true)
                      }}>Detour</button>
                    </>
                  )}
                  {demo ? (
                    <button
                      onClick={() => {
                        park([...parked, draft])
                        type('')
                        show('Parked questions')
                      }}
                      disabled={!draft.trim() || busy}
                    >
                      <Bookmark />
                      Park question
                    </button>
                  ) : (
                    <>
                      <small>
                        {personal.saveStatus === 'saved' && personal.active && draft.trim()
                          ? 'Draft saved'
                          : personal.saveStatus === 'unsaved'
                            ? 'Unsaved changes'
                            : personal.saveStatus === 'saving'
                              ? 'Saving…'
                              : personal.saveStatus === 'offline'
                                ? 'Not saved · retrying'
                                : ''}
                      </small>
                      {draft.trim() && (
                        <button
                          onClick={() => void personal.park()}
                          disabled={!personal.active || busy}
                        >
                          <Bookmark />
                          Park question
                        </button>
                      )}
                    </>
                  )}
                {!demo && !personal.viewing && latestUsage && (
                  <div className="composerUsage" aria-label="Current chat usage">
                    <button type="button" onClick={() => show('Context window')} aria-label="View usage and context">
                      {Math.ceil(latestUsage.context / latestUsage.limit * 100)}%
                    </button>
                    <span className="usageDetail">Block total {usageTotal.usd === null ? 'unavailable' : `${usageTotal.estimated ? '≈' : ''}${formatCost(usageTotal.usd)}${usageTotal.partial ? '+' : ''}`} · Context {latestUsage.context.toLocaleString()} / {latestUsage.limit.toLocaleString()}</span>
                  </div>
                )}
                </div>)}
                {error && <p role="alert">{error}</p>}
                {!demo && !personal.loaded && (
                  <button onClick={() => location.reload()}>Try again</button>
                )}
                {!demo && personal.saveStatus === 'conflict' && (
                  <p role="alert">
                    This session changed in another tab. Your text is still here.{' '}
                    <button
                      type="button"
                      onClick={() => void navigator.clipboard?.writeText(draft)}
                    >
                      Copy my text
                    </button>{' '}
                    <button type="button" onClick={() => void personal.discardLocal()}>
                      Use saved version
                    </button>
                  </p>
                )}
                {!demo && stagedReceipts.length > 0 && (
                  <div className="receiptTray" aria-label="Staged notebook pages">
                    <div className="receiptTrayHeader">
                      {personal.active ? (
                        <button
                          type="button"
                          className="receiptToggle"
                          aria-pressed={includeArmed}
                          title="Attached pages ride the next send once. Turn off to send text only this time; pages stay attached."
                          onClick={() => {
                            includePagesRef.current = !includePagesRef.current
                            setIncludeArmed(includePagesRef.current)
                          }}
                        >
                          Pages: {includeArmed ? 'on' : 'off'} ({activeReceiptCount} attached)
                        </button>
                      ) : null}
                    </div>
                    <div className="receiptList">
                      {stagedReceipts.map((r) => {
                        const box = parseBbox(r.bbox)
                        const attached = !!personal.active && r.targetBlockId === personal.active.id
                        const title = `${r.noteName ?? 'Notebook'}${r.pageNum ? ` · p.${r.pageNum}` : ''}`
                        return (
                          <span
                            className={`receiptThumb${attached ? ' attached' : ''}`}
                            key={`${r.room}:${r.deliveryId}`}
                          >
                            <button
                              type="button"
                              className="receiptPreview"
                              title={
                                attached
                                  ? `Open ${title}`
                                  : `Attach ${title} to this block`
                              }
                              aria-label={
                                attached
                                  ? `Open ${title}`
                                  : `Attach ${title} to this block`
                              }
                              onClick={async () => {
                                if (!personal.active) return
                                if (attached) {
                                  if (r.fileId) setNotebookFileId(r.fileId)
                                  return
                                }
                                try {
                                  await api(
                                    `relay/receipts/${r.room}/${r.deliveryId}/associate`,
                                    { blockId: personal.active.id },
                                  )
                                  loadReceipts()
                                } catch {
                                  fail('Could not attach that page.')
                                }
                              }}
                            >
                              <span className="receiptThumbBox">
                                {r.fileId && <ReceiptThumb fileId={r.fileId} bbox={box} />}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="receiptRemove"
                              aria-label="Delete staged page"
                              title="Remove page"
                              onClick={async () => {
                                try {
                                  await api(
                                    `relay/receipts/${r.room}/${r.deliveryId}`,
                                    undefined,
                                    'DELETE',
                                  )
                                  loadReceipts()
                                } catch {
                                  fail('Could not delete that page.')
                                }
                              }}
                            >
                              <X />
                            </button>
                          </span>
                        )
                      })}
                    </div>
                  </div>
                )}
                {!demo && !personal.inCard && !personal.viewing && !busy && (discussing || replanning) && (
                  <div className="quickPlanning row">
                    <details>
                      <summary>{formatMinutes(planMinutes)} · {planEnergy} ▾</summary>
                      <div className="sessionBriefingHero">
                        {planControls}
                      </div>
                    </details>
                    <button type="button" className="primary" disabled={!personal.ready || !!uploadingImages} onClick={()=>void handlePlanSession()}>{discussing?'Build plan & begin':'Update plan'}</button>
                    {discussing ? <button onClick={()=>void choosePhase('started')}>Start without a plan</button> : <button onClick={()=>setReplanning(false)}>Cancel</button>}
                  </div>
                )}
                {composer()}
              </div>
            </footer>
          </div>
          {!demo && (
            <Today
              replan={personal.started && !replanning && !busy && !personal.inCard && !personal.viewing ? ()=>{openPlan(false);setReplanning(true)} : undefined}
              rollover={personal.staleDay ? {day:personal.staleDay,start: !busy && !draft && !personal.inCard && !personal.viewing && !activeReceiptCount && !chatUploads.length && !uploadingImages && personal.active ? async()=>{
                const current=personal.active!
                if (await confirm({title:'Start a new study day?',message:'Close this session and keep its work in Memory?',confirmLabel:'Start new day'})) {
                  await personal.newSession(roleLive('orchestrator') ? resolvedChoice('orchestrator') : undefined,current)
                  refreshPlan(n=>n+1)
                }
              } : undefined}:undefined}
              open={planOpen}
              close={() => openPlan(false)}
              revision={`${planRevision}:${busy}`}
              flush={async () => !busy && !detour && personal.ready && personal.flush()}
              reload={personal.reload}
              studyQueue={studyQueue}
              onOpenStudy={(item) => void openQueueStudy(item)}
              queueBusy={busy || startingCard || !personal.ready || personal.discussing}
            />
          )}
        </div>
      </div>
      {(detourArming || detour) && (
        <div
          className="scratch"
          style={{ borderLeft: '4px solid var(--gold)' }}
          role="dialog"
          aria-label="Prerequisite detour"
        >
          <div className="row between">
            <strong>Detour{detour ? ` — ${detour.topic}` : ''}</strong>
            <span className="row" style={{ gap: 6, alignItems: 'center' }}>
              {detour && (
                <span
                  className="mono"
                  style={{
                    fontSize: 12,
                    color: detour.expiresAt - nowTick < 60000 ? 'var(--danger)' : 'var(--gold)',
                  }}
                >
                  {Math.max(0, Math.floor((detour.expiresAt - nowTick) / 60000))}:
                  {String(
                    Math.max(0, Math.floor(((detour.expiresAt - nowTick) % 60000) / 1000)),
                  ).padStart(2, '0')}
                </span>
              )}
              {!detour && (
                <button type="button" onClick={() => setDetourArming(false)}>
                  ×
                </button>
              )}
            </span>
          </div>
          {!detour ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                if (!personal.active || demo || !(await personal.flush())) return
                const topic = detourTopicInput.trim() || 'Prerequisite'
                setDetour({
                  parentId: personal.active?.id ?? '',
                  topic,
                  expiresAt: Date.now() + 300_000,
                  base: [
                    ...(personal.active?.problem
                      ? [{ role: 'assistant', text: personal.active.problem }]
                      : []),
                    ...personal.messages
                      .filter((m) => m.text)
                      .map((m) => ({ role: m.role, text: m.text })),
                  ],
                  messages: [],
                })
                setDetourArming(false)
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <small>
                Park the current step for 5 minutes. Your draft is checkpointed and restored after;
                asking for help counts as assistance. Finishing never grants credit.
              </small>
              <input
                value={detourTopicInput}
                onChange={(e) => setDetourTopicInput(e.target.value)}
                placeholder="What is blocking you? (e.g. why determinants vanish)"
                aria-label="Detour topic"
              />
              <button type="submit">Start 5-minute detour</button>
            </form>
          ) : (
            <>
              <div className="scratchbody">
                <Turns messages={detour.messages} />
              </div>
              <form
                className="composer"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (detourBusy) detourCtrl.current?.abort()
                  else void sendDetour()
                }}
              >
                <textarea
                  rows={1}
                  maxLength={16000}
                  value={detourInput}
                  onChange={(e) => setDetourInput(e.target.value)}
                  placeholder="Ask about the prerequisite…"
                  aria-label="Detour message"
                />
                <button type="submit">{detourBusy ? 'Stop' : 'Send'}</button>
              </form>
              <div className="row between">
                <button type="button" onClick={() => void finishDetour('escalate')}>
                  Escalate prerequisite
                </button>
                <button type="button" onClick={() => void finishDetour('gotit')}>
                  Got it — back to task
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {scratch && (
        <div className="scratch">
          <div className="row between">
            <strong>Scratch chat</strong>
            <button title="Minimize" onClick={() => openScratch(false)}>
              <Minus />
            </button>
          </div>
          <small>Temporary · Context frozen at opening</small>
          <small style={{ display: 'block', color: 'var(--muted)' }}>
            Answers here count as assistance on this attempt.
          </small>
          <div className="scratchbody">
            <Turns messages={side} />
            <div ref={sideEnd} />
          </div>
          {scratchImages.length > 0 && (
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {scratchImages.map((s, i) => (
                <span key={i} className="row" style={{ alignItems: 'center', gap: 2 }}>
                  <img
                    src={s.dataUrl}
                    alt={s.name}
                    style={{ height: 36, borderRadius: 4, border: '1px solid var(--edge)' }}
                  />
                  <button
                    type="button"
                    aria-label={`Remove ${s.name}`}
                    onClick={() => setScratchImages((a) => a.filter((_, j) => j !== i))}
                    style={{ padding: '1px 5px' }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          {sideError && <p role="alert">{sideError}</p>}
          {composer(true)}
          <label className="row" style={{ gap: 6, alignItems: 'center', fontSize: 12 }}>
            <input
              type="file"
              accept="image/*"
              multiple
              style={{ display: 'none' }}
              id="scratch-upload"
              onChange={(e) => {
                const files = [...(e.target.files ?? [])].slice(0, 2 - scratchImages.length)
                for (const f of files) {
                  if (f.size > 8_000_000) continue
                  const reader = new FileReader()
                  reader.onload = () =>
                    setScratchImages((a) =>
                      a.length < 2 ? [...a, { name: f.name, dataUrl: String(reader.result) }] : a,
                    )
                  reader.readAsDataURL(f)
                }
                e.target.value = ''
              }}
            />
            <button
              type="button"
              onClick={() => document.getElementById('scratch-upload')?.click()}
              disabled={scratchImages.length >= 2}
            >
              Add image (temporary)
            </button>
            <span style={{ color: 'var(--muted)' }}>memory only · cleared on close</span>
          </label>
          <div className="row between">
            <span className="row" style={{ gap: 6 }}>
              <button
                disabled={sideBusy || !side.length}
                title="Copy the last scratch reply into the main draft (nothing is sent)"
                onClick={() => {
                  const last = [...side]
                    .reverse()
                    .find((m) => m.role === 'assistant' && m.text.trim())
                  if (last) type(draft ? draft + '\n' + last.text : last.text)
                }}
              >
                Import last reply
              </button>
              <button
                disabled={demo || sideBusy || busy || !side.length}
                title="Save this scratch conversation as its own paused block"
                onClick={async () => {
                  try {
                    if (!(await personal.flush())) return
                    await api('blocks', {
                      paused: true,
                      id: crypto.randomUUID(),
                      title: 'Scratch saved',
                      mode: 'learn',
                      problem: (
                        side.find((m) => m.role === 'user')?.text ?? 'Scratch discussion'
                      ).slice(0, 2000),
                      draft: side
                        .map((m) => `${m.role === 'user' ? 'You' : 'Tutor'}: ${m.text}`)
                        .join('\n\n')
                        .slice(0, 16000),
                    })
                    await personal.reload()
                    sideFail('Scratch saved as a paused block.')
                  } catch {
                    sideFail('Could not save scratch as a block.')
                  }
                }}
              >
                Save as block
              </button>
              <button
                disabled={sideBusy}
                onClick={() => {
                  noteSet('')
                  sideSet([])
                  sideFail('')
                  setScratchImages([])
                  scratchFreeze.current = null
                  openScratch(false)
                }}
              >
                Discard
              </button>
            </span>
            {demo && (
              <button
                disabled={sideBusy || !side.length}
                onClick={() => {
                  for (const m of side) add(m)
                  sideSet([])
                  sideFail('')
                  openScratch(false)
                }}
              >
                Bring back <ArrowRight />
              </button>
            )}
          </div>
        </div>
      )}
      {notebookFileId && (
        <Notebook
          fileId={notebookFileId}
          title={
            allReceipts.find((r) => r.fileId === notebookFileId)?.noteName ??
            chatUploads.find((u) => u.fileId === notebookFileId)?.name ??
            [...personal.messages, ...(personal.viewing?.messages ?? []), ...personal.orchestratorMessages]
              .flatMap((m) => m.attachments ?? [])
              .find((a) => a.fileId === notebookFileId)?.noteName ??
            'Notebook page'
          }
          marks={(personal.viewing?.messages ?? personal.messages).flatMap((m) =>
            m.artifact?.type === 'marks' && m.artifact.pageId === notebookFileId
              ? m.artifact.marks
              : [],
          )}
          versions={(() => {
            const cur = allReceipts.find((r) => r.fileId === notebookFileId)
            if (!cur?.pageKey) return undefined
            const seen = new Set<string>()
            return allReceipts
              .filter((r) => r.pageKey === cur.pageKey && r.pageNum === cur.pageNum && r.fileId)
              .filter((r) => (seen.has(r.fileId!) ? false : (seen.add(r.fileId!), true)))
              .map((r) => ({
                fileId: r.fileId!,
                label: `p.${r.pageNum ?? '?'} · ${r.payloadType} · ${new Date(r.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
              }))
          })()}
          onVersion={setNotebookFileId}
          onClose={() => setNotebookFileId(null)}
          onRectAction={(action, box) => {
            const r = allReceipts.find((x) => x.fileId === notebookFileId)
            const label = `notebook page ${r?.noteName ?? ''} p.${r?.pageNum ?? '?'} box [${box.map((n) => n.toFixed(2)).join(', ')}]`
            const verb =
              action === 'explain' ? 'Explain' : action === 'check' ? 'Check' : 'Scratch'
            const prompt = `${verb} this selected part of my ${label}: `
            setNotebookFileId(null)
            if (action === 'scratch' && personal.discussing) return
            if (action === 'scratch') {
              openScratch(true)
              noteSet(prompt)
            } else {
              type(draft ? draft + '\n' + prompt : prompt)
              if (r && r.state === 'staged' && personal.active)
                void api(`relay/receipts/${r.room}/${r.deliveryId}/associate`, {
                  blockId: personal.active.id,
                })
                  .then(loadReceipts)
                  .catch(() => {})
            }
          }}
        />
      )}
      {!demo && memoryOpen && <MemoryPage
        onBack={() => {
          window.history.replaceState(null, '', location.pathname + location.search)
          setMemoryOpen(false)
        }}
        canRetry={roleLive('orchestrator')}
        onRetryDigest={async (id) => {
          await personal.recompileSession(id, resolvedChoice('orchestrator'))
        }}
        onViewBlock={(id) => {
          window.history.replaceState(null, '', location.pathname + location.search)
          setMemoryOpen(false)
          void personal.viewBlock(id)
        }}
      />}
      {panel === 'Settings' ? (
        <dialog
          ref={settings}
          aria-labelledby="settings-title"
          onClose={() => show(null)}
          onClick={(e) => {
            if (e.target === e.currentTarget) settings.current?.close()
          }}
        >
          <div className="modal-content">
            <div className="row between">
              <h2 id="settings-title">Settings</h2>
              <button aria-label="Close settings" onClick={() => settings.current?.close()}>
                <X />
              </button>
            </div>
            {status ? (
              <Settings
                status={status}
                choice={choice}
                choose={choose}
                refresh={refresh}
                roleOverrides={roleOverrides}
                onRoleChange={changeRole}
              />
            ) : (
              <p>Waiting for local server…</p>
            )}
          </div>
        </dialog>
      ) : (
        panel && (
          <>
            <div className="shade" onClick={() => show(null)} />
            <div className={`drawer${panel === 'Context window' ? ' contextDrawer' : ''}`} role="dialog" aria-label={panel}>
              <div className="row between">
                <h2>{panel}</h2>
                <button aria-label="Close" onClick={() => show(null)}>
                  <X />
                </button>
              </div>
              {previewId && <div className="contextSnapshot">
                <p>Next ordinary message · assumes empty input, no draft or attachments.</p>
                <ContextComparison preview={preview} last={personal.context?.report}/>
                {preview?.prefix && personal.context?.report?.prefix && <div>Local dossier prefix: {preview.prefix === personal.context.report.prefix ? 'unchanged' : 'changed'}</div>}
                <p>Provider cached / uncached: {latestUsage?.cached ? `${latestUsage.cached} / ${latestUsage.uncached}` : 'unknown'}</p>
              </div>}
              {panel === 'Context window' && (personal.context ? (
                <div className="contextSnapshot">
                  <div className="contextOverview">
                    <div><small>Window limit</small><strong>{personal.context.limit.toLocaleString()} tokens</strong></div>
                    <div><small>Messages</small><strong>{personal.context.messages.length}</strong></div>
                    <div><small>Images</small><strong>{personal.context.images}</strong></div>
                  </div>
                  <p>Latest model call in this block. Image bytes and provider reasoning are omitted.</p>
                  <details className="contextSection"><summary>System instructions</summary><pre>{personal.context.system}</pre></details>
                  <details className="contextSection" open>
                    <summary>Message transcript</summary>
                    {personal.context.messages.map((m, i) => (
                      <article className="contextMessage" key={i}>
                        <header><strong>{m.role === 'toolResult' ? 'Tool result' : m.role === 'user' ? 'User' : 'Assistant'}</strong><small>{i + 1}</small></header>
                        <pre>{m.text}</pre>
                      </article>
                    ))}
                  </details>
                  <details className="contextSection">
                    <summary>Available tools ({personal.context.tools.length})</summary>
                    {personal.context.tools.map((tool, i) => (
                      <details className="contextMessage" key={`${tool.name}-${i}`}>
                        <summary>{tool.name}</summary>
                        <p>{tool.description}</p>
                        <pre>{JSON.stringify(tool.parameters, null, 2)}</pre>
                      </details>
                    ))}
                  </details>
                </div>
              ) : <p>Send a message in this block to inspect the context it uses. Snapshots are kept only in this tab.</p>)}
              {panel === 'Linear Algebra' && (
                <>
                  <p>Practice topics · sample course</p>
                  {lessons.map((lesson, id) => (
                    <button
                      className="topic"
                      key={id}
                      disabled={busy}
                      aria-current={current.id === id ? 'page' : undefined}
                      onClick={() => {
                        navigate(id)
                        show(null)
                      }}
                    >
                      <span>{lesson.section}</span>
                      {lesson.title}
                    </button>
                  ))}
                </>
              )}
              {panel === 'Courses' && (
                <CoursesPanel
                  choice={resolvedChoice('orchestrator')}
                  resume={personal.discussing?undefined:async id=>{await personal.switchTo(id);show(null)}}
                  fail={fail}
                  openViewer={openViewer}
                  openBlock={(blockId) => {
                    show(null)
                    void personal.viewBlock(blockId)
                  }}
                  startCard={
                    !busy && !startingCard && personal.ready && !personal.inCard && !personal.discussing
                      ? async (offer) => {
                          setStartingCard(true)
                          try {
                            const started = await personal.startCard(offer)
                            if (started) {
                              show(null)
                              refreshPlan((n) => n + 1)
                            }
                            return started
                          } finally {
                            setStartingCard(false)
                          }
                        }
                      : undefined
                  }
                  onTodayChange={() => refreshPlan((n) => n + 1)}
                />
              )}
              {panel === 'Relay' && (
                <>
                  <p role="status">
                    {!relayStatus?.enabled
                      ? 'Relay receiver is not configured on this server.'
                      : relayStatus.phase === 'polling'
                        ? 'Connected — listening for notebook pages.'
                        : relayStatus.phase === 'checking'
                          ? 'Connecting…'
                          : relayStatus.phase === 'conflict'
                            ? 'Room busy — another receiver owns this room. Connect to take over.'
                            : relayStatus.phase === 'error'
                              ? 'Connection error.'
                              : 'Disconnected.'}
                  </p>
                  {!relayStatus?.enabled && <details><summary>Set up notebook relay</summary><p>Set MANTA_RELAY=1, MANTA_RELAY_URL, MANTA_RELAY_TOKEN and MANTA_RELAY_ROOM on the server, then restart Manta.</p></details>}
                  {relayStatus?.enabled && (
                    <p className="mono">
                      Room {relayStatus.room} · receiver {relayStatus.receiverId}
                    </p>
                  )}
                  {relayStatus?.lastError && <p role="alert">{relayStatus.lastError}</p>}
                  {relayStatus?.lastDeliveryAt && (
                    <p>
                      Last page received {new Date(relayStatus.lastDeliveryAt).toLocaleString()}
                    </p>
                  )}
                  <div className="row">
                    <button
                      disabled={!relayStatus?.enabled || relayStatus?.phase === 'polling'}
                      onClick={async () => {
                        try {
                          await api('relay/start', { force: true })
                          loadRelay()
                        } catch {
                          fail('Relay request failed.')
                        }
                      }}
                    >
                      Connect
                    </button>
                    <button
                      disabled={
                        !relayStatus?.enabled ||
                        relayStatus?.phase === 'stopped' ||
                        relayStatus?.phase === 'disabled'
                      }
                      onClick={async () => {
                        try {
                          await api('relay/stop', {})
                          loadRelay()
                        } catch {
                          fail('Relay request failed.')
                        }
                      }}
                    >
                      Disconnect
                    </button>
                  </div>
                  {relayStatus && Object.keys(relayStatus.receipts).length > 0 && (
                    <p>
                      {Object.entries(relayStatus.receipts)
                        .map(([state, n]) => `${state}: ${n}`)
                        .join(' · ')}
                    </p>
                  )}
                  <h3>Received pages</h3>
                  <p>
                    Staged pages wait here until you send them with a message. Sent pages stay
                    available in Notebook previews.
                  </p>
                  {allReceipts.length === 0 ? (
                    <p>No pages received yet.</p>
                  ) : (
                    allReceipts.slice(0, 10).map((r) => (
                      <div
                        className="row between"
                        key={r.room + r.deliveryId}
                        style={{ paddingBlock: 6 }}
                      >
                        <span>
                          {r.noteName ?? r.payloadType} · {r.state} ·{' '}
                          {new Date(r.createdAt).toLocaleString()}
                        </span>
                        {r.state === 'staged' && (
                          <button
                            onClick={async () => {
                              try {
                                await api(
                                  `relay/receipts/${r.room}/${r.deliveryId}`,
                                  undefined,
                                  'DELETE',
                                )
                                loadReceipts()
                                loadRelay()
                              } catch {
                                fail('Could not delete that page.')
                              }
                            }}
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </>
              )}
              {panel === 'Document' &&
                (viewer ? (
                  <DocumentViewer
                    key={viewer.fileId + ':' + viewer.page}
                    fileId={viewer.fileId}
                    page={viewer.page}
                    fail={fail}
                  />
                ) : (
                  <p>No document selected.</p>
                ))}
              {panel === 'Notebook' && (
                <>
                  <p>
                    Preview a page from your device. It stays in this tab and isn’t sent to the
                    tutor.
                  </p>
                  <label className="file">
                    Choose page
                    <input
                      type="file"
                      accept="image/png,image/jpeg"
                      onChange={(e) => {
                        const f = e.target.files?.[0]
                        if (f) view(URL.createObjectURL(f))
                      }}
                    />
                  </label>
                  {photo && <img className="page" alt="Notebook page" src={photo} />}
                </>
              )}
              {panel === 'Parked questions' &&
                (demo ? (
                  <>
                    {!parked.length && (
                      <p>
                        Type a side question and select “Park question” to come back to it later in
                        this tab.
                      </p>
                    )}
                    {parked.map((q, i) => (
                      <button
                        className="parked"
                        key={i}
                        onClick={() => {
                          type(draft ? draft + '\n' + q : q)
                          park(parked.filter((_, j) => i !== j))
                          show(null)
                        }}
                      >
                        <RotateCcw />
                        {q}
                      </button>
                    ))}
                  </>
                ) : (
                  <>
                    {!personal.parked.length && (
                      <p>Park a question from the composer to find it here later.</p>
                    )}
                    {personal.parked.map((p) => (
                      <button
                        className="parked"
                        key={p.id}
                        disabled={busy}
                        onClick={() => {
                          void personal.restore(p.id)
                          show(null)
                        }}
                      >
                        <RotateCcw />
                        <span>
                          <small>{personal.blocks.find(b => b.id === p.blockId)?.title ?? 'Parked question'}</small>
                          <Prose text={p.question} />
                        </span>
                        <strong>Resume</strong>
                      </button>
                    ))}
                  </>
                ))}
            </div>
          </>
        )
      )}
      {showPagePreview && (
        <PageAnnotationPopover
          key={`${pagePreviewKey}:${popoverStart ?? ''}`}
          pages={annotatedPages}
          initialFileId={popoverStart}
          onOpen={(fileId) => setNotebookFileId(fileId)}
          onClose={() => setDismissedPagePreview(pagePreviewKey)}
          onReference={(fileId, pageTitle, index) => {
            const mark = annotatedPages.find((page) => page.fileId === fileId)?.marks[index]
            if (mark)
              personal.editDraft(
                `${draft}${draft ? '\n' : ''}About annotation #${index + 1} on ${pageTitle}: ${mark.text}\n`,
              )
          }}
        />
      )}
      {dialog}
    </div>
  )
}
applyTheme(readTheme())
function CourseReceipt({change}:{change:{key:string;courseId:string;text:string}}){
  const [message,status]=useState('')
  async function undo(){
    status('Checking…')
    const path=`courses/${encodeURIComponent(change.courseId)}/curriculum`
    try{
      const {revision}=await api(path)
      await api(path,{revision,key:crypto.randomUUID(),changes:[{op:'undo',key:change.key}]})
      status('Undone')
    }catch{status('Could not undo. Review later changes in Curriculum.')}
  }
  return <aside className="courseBox"><small>change_course · Saved</small><Prose text={change.text}/>{message||<button onClick={undo}>Undo</button>}</aside>
}
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('course-walkthrough')?<CourseWalkthrough/>:<App />)
