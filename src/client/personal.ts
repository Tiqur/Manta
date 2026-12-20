import { useEffect, useRef, useState } from 'react'
import { api, stream } from './api.ts'
import type {
  Assignment,
  Choice,
  ContextSnapshot,
  Message,
  PlanSessionOptions,
  PlanStepEvent,
  SessionDigest,
  StudyBrief,
  StudyQueueItem,
  Submission,
  TaskChange,
  Turn,
  TurnAttachment,
} from '../shared/chat.ts'
import { lessonOpening, legacyOpening, parseArtifacts } from '../shared/chat.ts'
import { formatMinutes } from '../shared/pacing.ts'

const recapPrompt = 'Debrief the study block just finished using the recorded study data. Suggest one next step. Do not infer mastery or invent observations.'

export const demo = new URLSearchParams(location.search).has('demo')
export type Summary = {
  id: string
  title: string
  mode: string
  status: string
  revision: number
  elapsedMs: number
  updatedAt: number
}
export type Active = Summary & {
  draft: string
  problem: string
  cardBrief?: string | null
  activeSince: number | null
  assistanceUsed?: number
}
export type Parked = { id: string; blockId: string; question: string; createdAt: number }
type Snapshot = {
  sessionPhase?: 'planning'|'started'
  orchestratorTurns?: Turn[]
  cards: {
    blockId: string
    parentId: string
    afterOrdinal: number
    kind: string
    title: string
    status: string
    assignmentId?: string | null
    partOrdinal?: number | null
    sourceBlockId?: string | null
    carryAction?: 'resume' | 'adapt' | null
  }[]
  assignments?: Assignment[]
  studyQueue?: StudyQueueItem[]
  continuedStep?: string
  blocks: Summary[]
  activeId: string | null
  staleDay?: string
  active: Active | null
  turns: Turn[]
  parked: Parked[]
  sessionDigests?: {
    sessionId: string
    state: 'ending' | 'ready' | 'failed'
    day: string
    title: string
    createdAt: number
    compiledAt: number | null
  }[]
  sessionChildren?: {
    parentId: string
    blockId: string
    kind: string
    title: string
    status: string
    elapsedMs: number
    updatedAt: number
  }[]
}
export type SaveStatus = 'saved' | 'unsaved' | 'saving' | 'offline' | 'conflict'
type Viewing = {
  id: string
  title: string
  status: string
  turns: Turn[]
  sessionDigest?: SessionDigest | null
}

function isConflict(e: unknown) {
  const body = (e as { body?: { current?: unknown } })?.body
  return !!body?.current
}
export function usePersonal(
  draft: string,
  type: (s: string) => void,
  fail: (s: string) => void,
  includePages: () => boolean = () => true,
) {
  const [state, set] = useState<Snapshot>()
  const [preview, show] = useState<Message[]>([])
  const [previewCut, setPreviewCut] = useState<number>()
  const [stopper, stop] = useState<() => void>()
  const [uncertain, check] = useState<string>()
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved')
  const [elapsedSec, setElapsedSec] = useState(0)
  const [viewing, setViewing] = useState<Viewing>()
  const viewingRef = useRef<Viewing | undefined>(undefined)
  const [compilingIds, setCompilingIds] = useState<string[]>([])
  const [activePlanSteps, setActivePlanSteps] = useState<PlanStepEvent[]>([])
  const [planStartedAt, setPlanStartedAt] = useState<number>()
  const [activePlanMeta, setActivePlanMeta] = useState<{
    minutes?: number
    energy?: 'fresh' | 'tired'
    model?: string
  }>()
  const planStepsRef = useRef<PlanStepEvent[]>([])
  const activeRef = useRef<Active | null>(null)
  const stateRef = useRef<Snapshot | undefined>(undefined)
  const draftRef = useRef(draft)
  const syncedRef = useRef('')
  const loadedRef = useRef(false)
  const conflictRef = useRef(false)
  const submittingRef = useRef(false)
  const skipDraftSync = useRef(false)
  const chainRef = useRef<Promise<boolean>>(Promise.resolve(true))
  const elapsedBase = useRef({ ms: 0, at: performance.now() })
  const pending = state?.turns.at(-1)?.status === 'pending' ? state.turns.at(-1)!.id : undefined
  const activeId = state?.active?.id
  const discussing = state?.sessionPhase === 'planning'
  const timed = !discussing && (state?.sessionPhase==='started' || !!state?.turns.length || !!state?.active?.problem || !!state?.cards.length)

  function applySnapshot(snapshot: Snapshot, preserveDraft = false) {
    const keep = preserveDraft && activeRef.current?.id === snapshot.active?.id
    stateRef.current = snapshot
    set(snapshot)
    activeRef.current = snapshot.active
    syncedRef.current = snapshot.active?.draft ?? ''
    if (!keep) editDraft(syncedRef.current)
    elapsedBase.current = { ms: snapshot.active?.elapsedMs ?? 0, at: performance.now() }
    loadedRef.current = true
    check(undefined)
    if (!conflictRef.current)
      setSaveStatus(draftRef.current === syncedRef.current ? 'saved' : 'unsaved')
  }
  function editDraft(value: string) {
    draftRef.current = value
    type(value)
  }
  async function load(preserveDraft = false) {
    applySnapshot((await api('workspace')) as Snapshot, preserveDraft)
  }
  useEffect(() => {
    if (!demo) void load().catch(() => fail('Cannot load session. Reload to try again.'))
  }, [])
  useEffect(() => {
    viewingRef.current = viewing
  }, [viewing])
  useEffect(() => {
    if (demo) return
    const endingInDb = (state?.sessionDigests ?? [])
      .filter((d) => d.state === 'ending')
      .map((d) => d.sessionId)
    if (!compilingIds.length && !endingInDb.length) return
    const timer = setInterval(async () => {
      try {
        const res = (await api('sessions/status')) as { compilingIds: string[] }
        setCompilingIds(res.compilingIds ?? [])
        if (!(res.compilingIds ?? []).length) {
          await load(true)
          const current = viewingRef.current
          if (current?.sessionDigest && current.sessionDigest.state !== 'ready')
            void viewBlock(current.id)
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 2000)
    return () => clearInterval(timer)
  }, [compilingIds.length, state?.sessionDigests?.filter((d) => d.state === 'ending').length])
  useEffect(() => {
    if (!pending) return
    let checking = false
    const timer = setInterval(async () => {
      if (checking) return
      checking = true
      try {
        const t: Turn = await api('turns/' + pending)
        if (t.status !== 'pending') {
          await load(true)
          void flush()
        }
      } catch {
        fail('Cannot check turn. Reload to reconnect.')
      } finally {
        checking = false
      }
    }, 1200)
    return () => clearInterval(timer)
  }, [pending])
  // Autosave: debounce edits, create the first block on the first nonempty edit.
  useEffect(() => {
    if (skipDraftSync.current) {
      skipDraftSync.current = false
      return
    }
    draftRef.current = draft
    if (demo || !loadedRef.current || conflictRef.current || submittingRef.current) return
    if (draft === syncedRef.current) {
      setSaveStatus('saved')
      return
    }
    setSaveStatus('unsaved')
    const timer = setTimeout(() => void flush(), 300)
    return () => clearTimeout(timer)
  }, [draft])
  // Retry unsaved work while offline; persist() is a no-op when already synced.
  useEffect(() => {
    if (demo) return
    const timer = setInterval(() => {
      if (loadedRef.current && !conflictRef.current && !submittingRef.current)
        if (draftRef.current !== syncedRef.current) void flush()
    }, 4000)
    return () => clearInterval(timer)
  }, [])
  // Session elapsed: local monotonic display plus server heartbeat checkpoints.
  useEffect(() => {
    if (demo || !activeId || !timed) return
    elapsedBase.current.at = performance.now()
    const tick = () =>
      setElapsedSec(
        Math.floor((elapsedBase.current.ms + performance.now() - elapsedBase.current.at) / 1000),
      )
    tick()
    const display = setInterval(tick, 1000)
    const beat = async () => {
      if (document.hidden || !activeRef.current) return
      try {
        const b = (await api(`blocks/${activeRef.current.id}/heartbeat`, {})) as Active
        activeRef.current = {
          ...activeRef.current,
          elapsedMs: b.elapsedMs,
          activeSince: b.activeSince,
        }
        elapsedBase.current = { ms: b.elapsedMs, at: performance.now() }
        tick()
      } catch {
        // Next heartbeat retries; displayed time stays approximate until then.
      }
    }
    const heart = setInterval(() => void beat(), 15000)
    const visible = () => {
      if (!document.hidden) void beat()
    }
    document.addEventListener('visibilitychange', visible)
    return () => {
      clearInterval(display)
      clearInterval(heart)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [activeId,timed])
  function enqueue(task: () => Promise<boolean>) {
    const run = chainRef.current.then(task, task)
    chainRef.current = run.then(
      () => true,
      () => false,
    )
    return run
  }
  function patchState(b: Active) {
    activeRef.current = b
    set((s) =>
      s
        ? {
            ...s,
            active: b,
            blocks: [{ ...b }, ...s.blocks.filter((x) => x.id !== b.id)],
          }
        : s,
    )
  }
  async function persist(): Promise<boolean> {
    if (demo || conflictRef.current) return false
    if (submittingRef.current) return true
    const text = draftRef.current
    const active = activeRef.current
    if (!active) {
      if (!text.trim()) {
        setSaveStatus('saved')
        return true
      }
      setSaveStatus('saving')
      try {
        const b = (await api('blocks', {
          id: crypto.randomUUID(),
          title: 'Study session',
          mode: 'learn',
          problem: '',
          draft: text,
        })) as Active
        syncedRef.current = b.draft
        patchState(b)
        elapsedBase.current = { ms: b.elapsedMs, at: performance.now() }
        setSaveStatus(draftRef.current === b.draft ? 'saved' : 'unsaved')
        return true
      } catch {
        setSaveStatus('offline')
        return false
      }
    }
    if (text === syncedRef.current) {
      setSaveStatus('saved')
      return true
    }
    setSaveStatus('saving')
    try {
      const b = (await api(
        'blocks/' + active.id,
        { revision: active.revision, action: 'edit', draft: text },
        'PATCH',
      )) as Active
      syncedRef.current = b.draft
      patchState(b)
      setSaveStatus(draftRef.current === b.draft ? 'saved' : 'unsaved')
      return true
    } catch (e) {
      if (isConflict(e)) {
        conflictRef.current = true
        setSaveStatus('conflict')
      } else setSaveStatus('offline')
      return false
    }
  }
  function flush() {
    return enqueue(persist)
  }
  async function discardLocal() {
    conflictRef.current = false
    setSaveStatus('saving')
    try {
      await load()
    } catch {
      conflictRef.current = true
      setSaveStatus('conflict')
      fail('Could not load the saved version.')
    }
  }
  async function switchTo(id: string) {
    if (demo || !stateRef.current) return
    if (id === activeRef.current?.id) {
      setViewing(undefined)
      return
    }
    if (!(await flush()) || conflictRef.current) {
      fail('Save first, then switch sessions.')
      return
    }
    const target = stateRef.current.blocks.find((b) => b.id === id)
    if (!target) return
    try {
      await api('blocks/' + id, { revision: target.revision, action: 'resume' }, 'PATCH')
    } catch {
      fail('That session changed. The list has been refreshed.')
      await load().catch(() => {})
      return
    }
    setViewing(undefined)
    await load()
  }
  async function newSession(choice?: Choice, rollover?: {id:string;revision:number}) {
    if (demo) return
    if (!(await flush()) || conflictRef.current) {
      fail('Save first, then start a new session.')
      return
    }
    try {
      const res = (await api('sessions/start', {
        ...(rollover ? {rollover:rollover.id,revision:rollover.revision} : {}),
        id: crypto.randomUUID(),
        ...(choice ? choice : {}),
      })) as { workspace: Snapshot; compilingIds?: string[] }
      setViewing(undefined)
      setCompilingIds(res.compilingIds ?? [])
      if (res.workspace) applySnapshot(res.workspace)
      else await load()
    } catch {
      fail('Could not start a new session.')
    }
  }
  async function finishBlock(action: 'pause' | 'finish' = 'finish') {
    if (demo || !activeRef.current) return
    if (!(await flush()) || conflictRef.current) {
      fail('Save first, then finish.')
      return
    }
    const active = activeRef.current
    const turns = stateRef.current?.turns ?? []
    const card = stateRef.current?.cards?.find((c) => c.blockId === active.id)
    try {
      const b = (await api(
        'blocks/' + active.id,
        { revision: active.revision, action },
        'PATCH',
      )) as Active
      await load()
      setViewing(card ? undefined : { id: active.id, title: b.title, status: b.status, turns })
      if (action === 'finish' && card) return card.blockId
    } catch {
      fail('Could not finish this session.')
      await load().catch(() => {})
    }
  }
  async function startCard({ kind, topic, brief, courseId, sectionId, targetIds, taskId, parts,difficulty,carryover }: import('../shared/chat').CardOffer) {
    if (!(await flush()) || conflictRef.current) return false
    const active = activeRef.current
    try {
      if (parts?.length) {
        if (!active) throw Error('No active chat')
        await api('assignments', {
          id: crypto.randomUUID(),
          title: topic.slice(0, 200),
          ...(courseId ? { courseId } : {}),
          parent: active.id,
          parentRevision: active.revision,
          parts: parts.map((part) => ({
            id: crypto.randomUUID(),
            title: part.topic.slice(0, 200),
            problem: part.topic,
            ...(part.targetIds ? { targetIds: part.targetIds } : {}),
          })),
        })
      } else {
        await api('blocks', {
          id: crypto.randomUUID(),
          title: topic.slice(0, 200),
          problem: topic,
          ...(brief ? { cardBrief: brief } : {}),
          mode: kind === 'lesson' ? 'learn' : 'practice',
          cardKind: kind,
          carryover,
          difficulty,
          courseId, sectionId, targetIds, taskId,
          format: taskId ? (kind === 'check' ? 'recall' : 'written') : undefined,
          parent: active?.id ?? null,
          parentRevision: active?.revision ?? null,
        })
      }
      await load()
      return true
    } catch {
      fail(
        parts?.length
          ? 'Could not start the practice set. Return to the main chat and try again.'
          : 'Could not start the study card. Return to the main chat and try again.',
      )
      return false
    }
  }
  async function viewBlock(id: string) {
    if (demo) return
    try {
      const b = (await api('blocks/' + id)) as Active & {
        turns: Turn[]
        sessionDigest?: SessionDigest | null
      }
      setViewing({
        id,
        title: b.title,
        status: b.status,
        turns: b.turns,
        sessionDigest: b.sessionDigest ?? null,
      })
    } catch {
      fail('Could not open that session.')
    }
  }
  async function recompileSession(id: string, choice: Choice) {
    if (demo) return
    setCompilingIds((ids) => (ids.includes(id) ? ids : [...ids, id]))
    try {
      const res = (await api(`sessions/${id}/recompile`, choice)) as { compilingIds?: string[] }
      setCompilingIds(res.compilingIds ?? [])
      await load()
    } catch {
      setCompilingIds((ids) => ids.filter((item) => item !== id))
      fail('Could not retry compiling that session.')
    }
  }
  async function park() {
    if (demo || !activeRef.current) return
    if (!(await flush()) || conflictRef.current) {
      fail('Save first, then park.')
      return
    }
    try {
      applySnapshot(
        (await api('parked', {
          id: crypto.randomUUID(),
          blockId: activeRef.current.id,
          revision: activeRef.current.revision,
        })) as Snapshot,
      )
    } catch (e) {
      if (isConflict(e)) {
        conflictRef.current = true
        setSaveStatus('conflict')
      } else fail('Could not park this question.')
    }
  }
  async function restore(parkedId: string) {
    if (demo) return
    try {
      if (!activeRef.current) {
        await api('blocks', {
          id: crypto.randomUUID(),
          title: 'Study session',
          mode: 'learn',
          problem: '',
          draft: '',
        })
        await load()
      } else if (!(await flush()) || conflictRef.current) {
        fail('Save first, then restore.')
        return
      }
      applySnapshot(
        (await api(`parked/${parkedId}/restore`, {
          blockId: activeRef.current!.id,
          revision: activeRef.current!.revision,
        })) as Snapshot,
      )
    } catch (e) {
      if (isConflict(e)) {
        conflictRef.current = true
        setSaveStatus('conflict')
      } else fail('Could not restore that question.')
    }
  }
  function updatePlanStep(step: PlanStepEvent) {
    const current = planStepsRef.current
    const index = current.findIndex((item) => item.id === step.id)
    const next =
      index >= 0
        ? current.map((item) => (item.id === step.id ? step : item))
        : current.length < 32
          ? [...current, step]
          : current
    planStepsRef.current = next
    setActivePlanSteps(next)
    show((rows) =>
      rows.map((m, i) =>
        i === rows.length - 1 && m.role === 'assistant' && m.briefing
          ? { ...m, briefing: { ...m.briefing, steps: next } }
          : m,
      ),
    )
  }
  async function submit(
    choice: Choice,
    text: string,
    intent: Submission['intent'],
    draftText: string,
    evidence?: Submission['evidence'],
    followupCard?: string,
    openLesson?: true,
    withoutPages = false,
    previewAttachments?: TurnAttachment[],
    onAccepted?: () => void,
    editTurnId?: string,
    uploadIds?: string[],
    planSession?: PlanSessionOptions,
  ) {
    const automatic = followupCard || openLesson
    const turnId = editTurnId ?? crypto.randomUUID(),
      controller = new AbortController()
    let dispatched = false
    let accepted = false
    let cancelled = false
    let clearedComposer = false
    const visible = !automatic
    const editOrdinal = editTurnId
      ? stateRef.current?.turns.find((turn) => turn.id === editTurnId)?.ordinal
      : undefined
    const restoreComposer = () => {
      if (!clearedComposer || draftRef.current !== draftText) return
      clearedComposer = false
      editDraft(draftText)
    }
    if (visible) {
      if (editOrdinal !== undefined) setPreviewCut(editOrdinal)
      const waitingForCompile =
        !!planSession &&
        (compilingIds.length > 0 ||
          (stateRef.current?.sessionDigests ?? []).some((digest) => digest.state === 'ending'))
      const startedAt = Date.now()
      if (planSession) {
        planStepsRef.current = []
        setActivePlanSteps([])
        setPlanStartedAt(startedAt)
        setActivePlanMeta({
          ...(planSession.minutes !== undefined ? { minutes: planSession.minutes } : {}),
          ...(planSession.energy !== undefined ? { energy: planSession.energy } : {}),
          model: choice.model,
        })
      }
      show([
        {
          role: 'user' as const,
          text,
          ...(editTurnId ? { turnId: editTurnId } : {}),
          ...(previewAttachments?.length ? { attachments: previewAttachments } : {}),
        },
        {
          role: 'assistant',
          text: '',
          summary: '',
          ...(planSession
            ? {
                briefing: {
                  live: true,
                  ...(planSession.minutes !== undefined ? { minutes: planSession.minutes } : {}),
                  ...(planSession.energy !== undefined ? { energy: planSession.energy } : {}),
                  model: choice.model,
                  startedAt,
                  steps: [],
                },
              }
            : {}),
          ...(waitingForCompile ? { progress: 'Wrapping up previous session…' } : {}),
        },
      ])
      if (intent === 'message' && draft !== '') {
        skipDraftSync.current = true
        type('')
        clearedComposer = true
      }
    }
    stop(() => () => {
      cancelled = true
    })
    draftRef.current = draftText
    try {
      if (!activeRef.current && planSession) {
        const b = (await api('blocks', {
          id: crypto.randomUUID(),
          title: 'Study session',
          mode: 'learn',
          problem: '',
          draft: '',
        })) as Active
        patchState(b)
      }
      if (!(await flush()) || conflictRef.current || !activeRef.current) {
        if (!accepted) restoreComposer()
        fail(
          conflictRef.current
            ? 'This session changed in another tab. Resolve the conflict above before sending.'
            : 'Could not save your draft. Check the connection and try again.',
        )
        return
      }
      if (cancelled) {
        if (!accepted) restoreComposer()
        return
      }
      const b = activeRef.current
      submittingRef.current = true
      const request: Submission = {
        ...choice,
        blockId: b.id,
        revision: b.revision,
        turnId,
        text,
        intent,
        evidence,
        ...(followupCard ? { followupCard } : {}),
        ...(openLesson ? { openLesson } : {}),
        ...(editTurnId ? { editTurnId } : {}),
        ...(uploadIds?.length ? { uploadIds } : {}),
        ...(planSession ? { planSession } : {}),
      }
      dispatched = true
      const result = await stream(
        request,
        controller.signal,
        (delta, field) =>
          show((rows) => {
            let idx = -1
            rows.forEach((m, i) => {
              if (
                m.role === 'assistant' &&
                !m.visual &&
                !m.artifact &&
                !m.taskChanges?.length &&
                !m.visualPending
              )
                idx = i
            })
            if (idx < 0)
              return [
                ...rows,
                {
                  role: 'assistant' as const,
                  text: field === 'text' ? delta : '',
                  ...(field === 'summary' ? { summary: delta } : {}),
                },
              ]
            return rows.map((m, i) => (i === idx ? { ...m, [field]: (m[field] ?? '') + delta } : m))
          }),
        (revision) => {
          accepted = true
          if (intent === 'message' && !automatic) {
            if (draftRef.current === draftText) editDraft('')
            syncedRef.current = ''
          }
          onAccepted?.()
          if (activeRef.current) activeRef.current = { ...activeRef.current, revision }
          if (!visible) show([{ role: 'assistant', text: '', summary: '' }])
          else
            show((rows) =>
              rows.map((m, i) =>
                i === rows.length - 1 && m.role === 'assistant' && m.progress
                  ? { ...m, progress: undefined }
                  : m,
              ),
            )
          const cancel = async () => {
            try {
              await api(`turns/${turnId}/stop`, {})
              controller.abort()
            } catch {
              fail('Stop not confirmed. Try again.')
            }
          }
          stop(() => cancel)
          if (cancelled) void cancel()
        },
        (spec) => show((rows) => [...rows.filter((m) => !m.visualPending), { role: 'assistant', text: '', visual: spec }]),
        (artifact) => {
          if (planSession) {
            show((rows) =>
              rows.map((m, i) =>
                i === rows.length - 1 && m.role === 'assistant' && m.briefing
                  ? {
                      ...m,
                      briefing: {
                        ...m.briefing,
                        artifacts: [...(m.briefing.artifacts ?? []), artifact],
                      },
                    }
                  : m,
              ),
            )
            return
          }
          if (artifact.type === 'task-change') {
            show((rows) => {
              const last = rows.at(-1)
              if (last?.role === 'assistant' && last.taskChanges)
                return [
                  ...rows.slice(0, -1),
                  { ...last, taskChanges: [...last.taskChanges, artifact] },
                ]
              return [...rows, { role: 'assistant', text: '', taskChanges: [artifact] }]
            })
            return
          }
          if (artifact.type !== 'study-card')
            show((rows) => [...rows, { role: 'assistant', text: '', artifact }])
        },
        { 'x-manta-attachments': !automatic && !withoutPages && includePages() ? '1' : '0' },
        (pending) => show((rows) => pending
          ? rows.some((m) => m.visualPending) ? rows : [...rows, { role: 'assistant', text: '', visualPending: true }]
          : rows.filter((m) => !m.visualPending)),
        (snapshot) => setContext({ blockId: b.id, snapshot }),
        (step) => updatePlanStep(step),
      )
      if (!result) throw Error('Stream interrupted.')
      await load(true)
      if (result.status === 'interrupted')
        fail(
          'The tutor did not complete this reply. Your message is saved. Check the selected model, account, and usage limits, then Retry.',
        )
    } catch (e) {
      if (!dispatched) {
        restoreComposer()
        fail('Draft save failed. Copy your draft before reloading.')
        return
      }
      try {
        await api('turns/' + turnId)
        await load(true)
      } catch (error) {
        if ((error as Error).message.includes('(404)')) fail((e as Error).message)
        else {
          check(turnId)
          fail('Outcome unknown. Reconnect before sending again.')
        }
      }
    } finally {
      if (!accepted) restoreComposer()
      submittingRef.current = false
      show([])
      setPreviewCut(undefined)
      stop(undefined)
      if (planSession) {
        planStepsRef.current = []
        setActivePlanSteps([])
        setPlanStartedAt(undefined)
        setActivePlanMeta(undefined)
      }
      if (draftRef.current !== syncedRef.current) void flush()
    }
  }
  const cards = state?.cards ?? []
  const [context, setContext] = useState<{ blockId: string; snapshot: ContextSnapshot }>()
  const toMessages = (turns: Turn[]): Message[] =>
    turns.flatMap<Message>((t) => {
      const userMessage: Message[] =
        [recapPrompt, lessonOpening, legacyOpening].includes(t.userText)
          ? []
          : [
              {
                role: 'user' as const,
                text: t.userText,
                turnId: t.id,
                ...(t.attachments?.length ? { attachments: t.attachments } : {}),
              },
            ]
      const thinkingText = t.artifacts?.find((artifact) => artifact.type === 'thinking')?.text
      const usage = t.artifacts?.find((artifact) => artifact.type === 'usage')
      const retryText =
        t.intent === 'message' &&
        t.status !== 'pending' &&
        ![recapPrompt, lessonOpening, legacyOpening].includes(t.userText) &&
        !t.feedback?.length
          ? t.userText
          : undefined
      const showArtifact = (artifact: NonNullable<Turn['artifacts']>[number]) =>
        artifact.type !== 'study-card' ||
        (!cards.some((card) => card.blockId === t.blockId) &&
          !cards.some(
            (card) =>
              card.parentId === t.blockId &&
              card.kind === artifact.kind &&
              card.afterOrdinal >= (t.ordinal ?? 0) &&
              card.title === artifact.topic.slice(0, 200),
          ) &&
          !(state?.assignments ?? []).some(
            (assignment) =>
              assignment.parentId === t.blockId &&
              assignment.title === artifact.topic.slice(0, 200),
          ))
      const planTrace = t.artifacts?.find((artifact) => artifact.type === 'plan-trace')
      if (planTrace?.type === 'plan-trace') {
        const briefingArtifacts = (t.artifacts ?? []).filter(
          (artifact) =>
            artifact.type !== 'plan-trace' &&
            artifact.type !== 'thinking' &&
            artifact.type !== 'usage' &&
            showArtifact(artifact),
        )
        return [
          ...userMessage,
          {
            role: 'assistant' as const,
            text: t.tutorText ?? (t.status === 'pending' ? '' : `Turn ${t.status}.`),
            ...(thinkingText ? { summary: thinkingText } : {}),
            briefing: {
              live: false,
              ...(planTrace.minutes !== undefined ? { minutes: planTrace.minutes } : {}),
              ...(planTrace.energy !== undefined ? { energy: planTrace.energy } : {}),
              durationMs: planTrace.durationMs,
              steps: planTrace.steps,
              artifacts: briefingArtifacts,
            },
            feedback: t.feedback,
            usage,
            retryText,
          },
          ...(t.visuals ?? []).map<Message>((visual) => ({ role: 'assistant', text: '', visual })),
        ]
      }
      const shownArtifacts = (t.artifacts ?? [])
        .filter((artifact) => artifact.type !== 'thinking' && artifact.type !== 'usage')
        .filter(showArtifact)
      const taskChanges = shownArtifacts.filter(
        (artifact): artifact is TaskChange => artifact.type === 'task-change',
      )
      let emittedTaskChanges = false
      return [
        ...userMessage,
        {
          role: 'assistant',
          text: t.tutorText ?? (t.status === 'pending' ? '' : `Turn ${t.status}.`),
          summary: thinkingText ?? (t.status === 'pending' ? '' : undefined),
          feedback: t.feedback,
          usage,
          retryText,
        },
        ...(t.visuals ?? []).map<Message>((visual) => ({ role: 'assistant', text: '', visual })),
        ...shownArtifacts.flatMap<Message>((artifact) => {
          if (artifact.type === 'task-change') {
            if (emittedTaskChanges) return []
            emittedTaskChanges = true
            return [{ role: 'assistant', text: '', taskChanges }]
          }
          return [{ role: 'assistant', text: '', artifact }]
        }),
      ]
    })
  const lastTurn = state?.turns.at(-1)
  const completed = state?.turns.filter((turn) => turn.status === 'complete') ?? []
  const usage = completed.flatMap((turn) => turn.artifacts?.filter((artifact) => artifact.type === 'usage') ?? [])
  const priced = usage.filter((entry) => entry.usd !== null)
  return {
    latestUsage: usage.at(-1),
    usageTotal: {
      usd: priced.length ? priced.reduce((sum, entry) => sum + (entry.usd ?? 0), 0) : null,
      estimated: priced.some((entry) => !entry.billed),
      partial: priced.length < completed.length,
    },
    context: context?.blockId === activeId ? context?.snapshot : undefined,
    editDraft,
    clearDraftIf: (value: string) => {
      if (draftRef.current === value) editDraft('')
    },
    ready: demo || (!!state && !pending && !uncertain && !viewing),
    loaded: !!state,
    active: state?.active,
    blocks: state?.blocks ?? [],
    parked: state?.parked ?? [],
    messages: [
      ...toMessages(
        previewCut === undefined
          ? (state?.turns ?? [])
          : (state?.turns ?? []).filter((t) => (t.ordinal ?? Infinity) < previewCut),
      ),
      ...preview,
    ],
    currentStep: state?.turns.flatMap(t => t.artifacts ?? []).filter(a => a.type === 'study-step').at(-1) ??
      parseArtifacts(state?.continuedStep)?.find(a => a.type === 'study-step'),
    cards: cards
      .filter((c) => c.parentId === activeId)
      .map((c) => ({
        ...c,
        index: toMessages(
          (state?.turns ?? []).filter((t, i) => (t.ordinal ?? i + 1) <= c.afterOrdinal),
        ).length,
      })),
    inCard: cards.some((c) => c.blockId === activeId),
    activeCard: cards.find((c) => c.blockId === activeId),
    assignments: state?.assignments ?? [],
    studyQueue: state?.studyQueue ?? [],
    activeAssignment: (state?.assignments ?? []).find((assignment) =>
      assignment.parts.some((part) => part.blockId === activeId),
    ),
    orchestratorMessages: toMessages(state?.orchestratorTurns ?? []),
    startCard,
    viewing: viewing ? { ...viewing, messages: toMessages(viewing.turns) } : undefined,
    saveStatus,
    elapsedSec,
    discussing,
    started: timed,
    async choosePhase(phase:'planning'|'started') {
      if (!(await flush()) || conflictRef.current) return
      try {
        if(!activeRef.current) {
          const b=await api('blocks',{id:crypto.randomUUID(), title:'Study session',mode:'learn',problem:'',draft:draftRef.current})
          patchState(b)
        }
        const b=activeRef.current!
        applySnapshot(await api(`blocks/${b.id}/phase`,{revision:b.revision,phase}),true)
      } catch { fail('Could not change session mode. Refresh and try again.') }
    },
    submit,
    flush,
    stopper,
    retry:
      lastTurn && (lastTurn.status === 'interrupted' || lastTurn.status === 'stopped')
        ? lastTurn
        : null,
    switchTo,
    newSession,
    finishBlock,
    recapCard: (choice: Choice, id: string) =>
      submit(choice, recapPrompt, 'message', draftRef.current, undefined, id),
    openLesson: (choice: Choice) =>
      submit(choice, lessonOpening, 'message', draftRef.current, undefined, undefined, true),
    planSession: (choice: Choice, opts: PlanSessionOptions, uploads: TurnAttachment[], accepted: () => void) => {
      const details = [
        opts.minutes ? formatMinutes(opts.minutes) : '',
        opts.energy ?? '',
      ].filter(Boolean)
      const label = `Plan my session${details.length ? ` (${details.join(', ')})` : ''}`
      return submit(
        choice,
        draftRef.current.trim() ? `${label}\n\n${draftRef.current}` : label,
        'message',
        draftRef.current,
        undefined,
        undefined,
        undefined,
        true,
        uploads,
        accepted,
        undefined,
        uploads.length ? uploads.map(u=>u.fileId) : undefined,
        opts,
      )
    },
    compilingIds,
    activePlanSteps,
    planStartedAt,
    activePlanMeta,
    sessionDigests: state?.sessionDigests ?? [],
    staleDay:state?.staleDay,
    sessionChildren: state?.sessionChildren ?? [],
    viewBlock,
    recompileSession,
    readCard: async (id: string) => {
      const block = (await api('blocks/' + encodeURIComponent(id))) as Active & {
        turns: Turn[]
        brief?: StudyBrief
      }
      return {
        problem: block.problem,
        messages: toMessages(block.turns),
        elapsedMs: block.elapsedMs,
        hints: block.turns.filter((turn) => turn.intent === 'hint').length,
        completed: block.turns.filter((turn) => turn.status === 'complete').length,
        unfinished: block.turns.filter((turn) => turn.status !== 'complete').length,
        brief: block.brief,
      }
    },
    back: () => setViewing(undefined),
    park,
    restore,
    discardLocal,
    reload: load,
    reloadGrades: async () => {
      if (!viewing) {
        await load()
        return
      }
      const { turns } = (await api('blocks/' + encodeURIComponent(viewing.id))) as { turns: Turn[] }
      setViewing((current) => (current?.id === viewing.id ? { ...current, turns } : current))
    },
  }
}
