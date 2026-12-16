import { useEffect, useRef, useState } from 'react'
import { api } from './api.ts'
import { PageEditor } from './Sources.tsx'
import type {Readiness} from '../shared/evidence.ts'
import type {coverage} from '../server/readiness.ts'
import { VisionTranscription } from './VisionTranscription.tsx'
import type { Choice, SearchHit } from '../shared/chat.ts'
import {CoursePlan} from './CoursePlan.tsx'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

type Course = { id: string; title: string; fileCount: number }
type FileMeta = {
  id: string
  name: string
  kind: string
  role: string
  category?:string
  status: string
  pageCount?: number
  pageNumbers?: number[]
}

async function upload(courseId: string, file: File, role: string) {
  const res = await fetch(
    `/api/courses/${courseId}/files?name=${encodeURIComponent(file.name)}&role=${role}`,
    {
      method: 'POST',
      headers: { 'x-manta': '1', 'Content-Type': 'application/octet-stream' },
      body: file,
    },
  )
  if (!res.ok) throw Error(`Upload failed (${res.status})`)
  return res.json()
}

type CoverageRow = {
  id: string
  kind: string
  title: string
  group: string
  sourceFileId?: string | null
  sourcePage?: number | null
  schedule: {
    readiness?:Readiness
    retainedDays?:number
    status: 'untested' | 'assisted' | 'missed' | 'independent'
    due: boolean
    dueKey: string | null
    lastFailureMode: string | null
    lastAt: number | null
    intervalIndex: number | null
  }
}

const statusLabel = {
  untested: 'Untested',
  assisted: 'Assisted',
  missed: 'Missed',
  independent: 'First independent',
} as const

export function CoveragePanel({
  courseId,
  fail,
  openViewer,
  openBlock,
}: {
  courseId: string
  fail: (s: string) => void
  openViewer: (fileId: string, page: number) => void
  openBlock?: (blockId: string) => void
}) {
  const [group, setGroup] = useState<'section' | 'type'>('section')
  const [dueOnly, setDueOnly] = useState(false)
  const [rows, setRows] = useState<CoverageRow[]>([])
  const [summary,setSummary]=useState<ReturnType<typeof coverage>>()
  useEffect(() => {
    if (!courseId) return
    let live=true
    void Promise.all([api(
      `coverage?courseId=${encodeURIComponent(courseId)}&group=${group}${dueOnly ? '&due=1' : ''}`,
    ),api(`courses/${encodeURIComponent(courseId)}/readiness`)])
      .then(([r,s]) => {if(live){setRows(r);setSummary(s)}})
      .catch(() => fail('Could not load coverage.'))
    return ()=>{live=false}
  }, [courseId, group, dueOnly, fail])
  const groups = [...new Set(rows.map((r) => r.group))].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}))
  return (
    <section aria-label="Course coverage">
      <h3>Coverage</h3>
      {summary&&<section className="examCoverage" aria-label="Delayed exam coverage">
        <strong>Delayed exam coverage · {summary.ready}/{summary.total}</strong>
        <small>{summary.total?'Mapped targets with two independent exam-level passes, excluding overdue work.':'No mapped targets yet.'}</small>
        <small>{summary.unknown} unknown · {summary.weak} weak · {summary.lower} lower level · {summary.once} exam once · {summary.delayed} delayed</small>
        <small>{summary.due} due · {summary.overdue} overdue · {summary.unknownDifficulty} difficulty unknown</small>
        <small>Latest evidence: {summary.latest?new Date(summary.latest).toLocaleDateString():'none'}</small>
      </section>}
      <div className="row">
        <label>
          Group by
          <select
            aria-label="Coverage grouping"
            value={group}
            onChange={(e) => setGroup(e.target.value as 'section' | 'type')}
          >
            <option value="section">Section</option>
            <option value="type">Type</option>
          </select>
        </label>
        <label className="row" style={{ alignItems: 'center', gap: 6 }}>
          <input type="checkbox" checked={dueOnly} onChange={(e) => setDueOnly(e.target.checked)} />
          Due only
        </label>
      </div>
      <p>{new Set(rows.map((r) => r.id)).size} {dueOnly ? 'due' : 'total'} targets</p>
      {groups.map((g) => (
        <div key={g}>
          <h4>{g}</h4>
          {rows
            .filter((r) => r.group === g)
            .map((r) => (
              <div className="row between" key={r.id + r.group}>
                <span>
                  {r.title} · {r.kind} · {r.schedule.retainedDays ? `Delayed independent · ${r.schedule.retainedDays}d` : statusLabel[r.schedule.status]}
                  {r.schedule.due ? ` · Due ${r.schedule.dueKey ?? ''}` : ''}
                  {r.schedule.lastFailureMode && r.schedule.status !== 'independent'
                    ? ` · last: ${r.schedule.lastFailureMode}`
                    : ''}
                </span>
                {r.schedule.readiness&&<details className="levelEvidence"><summary>Exam evidence · {r.schedule.readiness.band}{r.schedule.readiness.overdue?' · overdue':''}</summary>
                  {(['current','peak','lastExam','lastDelayedExam'] as const).map((k,i)=>{
                    const proof=r.schedule.readiness?.[k]
                    return <div key={k}>{['Supported level','Historical peak','Last exam pass','Last delayed exam pass'][i]}: {proof?<button onClick={()=>openViewer(proof.file,proof.page)}>{proof.level} · {new Date(proof.at).toLocaleDateString()} · p.{proof.page}</button>:'none'}</div>
                  })}
                </details>}
                <span className="row">
                  {r.sourceFileId && (
                    <button onClick={() => openViewer(r.sourceFileId!, r.sourcePage ?? 1)}>Source</button>
                  )}
                  <button
                    disabled={!r.schedule.lastAt}
                    onClick={async () => {
                      try {
                        const history = (await api(`targets/${r.id}/history`)) as {
                          attempts: { blockId: string }[]
                        }
                        const last = history.attempts.at(-1)
                        if (last) openBlock?.(last.blockId)
                      } catch {
                        fail('Could not open the original attempt.')
                      }
                    }}
                  >
                    Attempts
                  </button>
                </span>
              </div>
            ))}
        </div>
      ))}
    </section>
  )
}

export function CoursesPanel({
  choice,
  fail,
  openViewer,
  openBlock,
}: {
  choice:Choice
  fail: (s: string) => void
  openViewer: (fileId: string, page: number) => void
  openBlock?: (blockId: string) => void
}) {
  const [courses, setCourses] = useState<Course[]>([])
  const [selected, setSelected] = useState('')
  const [files, setFiles] = useState<FileMeta[]>([])
  const [view,setView]=useState('Materials')
  const [citation,inspect]=useState<{fileId:string,page:number}>()
  const [messages,setMessages]=useState<(FileMeta & {courseId:string})[]>([])
  const [busy,setBusy]=useState(false)
  const latest=useRef('')
  latest.current=selected
  const [title, setTitle] = useState('')
  const [creating, setCreating] = useState(false)
  const [vision,setVision] = useState<string>()
  const [auto,setAuto]=useState(()=>localStorage.getItem('manta-auto-vision')!=='off')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  async function loadCourses(preferred?: string) {
    const list = (await api('courses')) as Course[]
    setCourses(list)
    const next = preferred && list.some((c) => c.id === preferred) ? preferred : (list[0]?.id ?? '')
    setSelected(next)
    return next
  }
  async function loadFiles(courseId: string) {
    if (!courseId) {
      setFiles([])
      return
    }
    const rows=await api(`courses/${courseId}/files`) as FileMeta[]
    if(latest.current===courseId)setFiles(rows)
  }
  useEffect(() => {
    void loadCourses()
      .catch(() => fail('Could not load courses.'))
  }, [])
  useEffect(() => {
    setFiles([]);setHits([]);setQuery('')
    setVision(undefined)
    void loadFiles(selected).catch(() => fail('Could not load files.'))
  }, [selected])
  async function addCourse() {
    if (!title.trim()) return
    try {
      const course = (await api('courses', {
        id: crypto.randomUUID(),
        title: title.trim(),
      })) as Course
      setTitle('')
      setCreating(false)
      await loadCourses(course.id)
      setView('Materials')
    } catch {
      fail('Could not add that course.')
    }
  }
  async function addFile(file: File | undefined, role: string) {
    if (!file || !selected) return
    setBusy(true)
    try {
      const saved = await upload(selected, file, role) as FileMeta & {duplicate?:boolean}
      if(auto && role==='material' && !saved.duplicate && canTranscribe(saved)) {
        const path=`files/${saved.id}/source`
        try {
          const quote=await api(path,{action:'estimate'})
          if(localStorage.getItem('manta-auto-vision')!=='off')await api(path,{action:'convert',token:quote.token})
        } catch {fail('File saved. Check vision status before retrying; another job may be active.')}
      }
      await loadFiles(selected)
      await loadCourses(selected)
      if(latest.current===selected&&canTranscribe(saved))setVision(saved.id)
    } catch {
      fail('Upload failed. PDFs up to 256 MB; text and PNG/JPEG up to 32 MB.')
    }finally{setBusy(false)}
  }
  function canTranscribe(f:FileMeta) {
    return f.role!=='solutions'&&f.category!=='solutions'&&f.status==='ready'&&['pdf','image'].includes(f.kind)
  }
  async function search() {
    try {
      const res = (await api(
        `search?q=${encodeURIComponent(query)}${selected ? `&courseId=${selected}` : ''}`,
      )) as { hits: SearchHit[] }
      if(latest.current===selected)setHits(res.hits)
    } catch {
      fail('Search failed.')
    }
  }
  return (
    <>
      <div className="settingsTabs" role="group" aria-label="Library">
        <button aria-pressed={view!=='Messages'} onClick={()=>setView('Materials')}>Course files</button>
        <button aria-pressed={view==='Messages'} onClick={async()=>{setView('Messages');try{setMessages(await api('message-files'))}catch{fail('Could not load message files.')}}}>Messages</button>
      </div>
      {view==='Messages'?<><p>Chat and notebook attachments stay out of course search and course updates.</p>
      {messages.map(f=><button key={f.id} className="topic courseFile" onClick={()=>openViewer(f.id,1)}><span>{f.courseId==='chat-uploads'?'Chat':'Supernote'}</span>{f.name}</button>)}{!messages.length&&<p>No attachments yet.</p>}</>:<>
      <div className="coursePicker">
        {courses.length>0&&<label>Current course<select value={selected} disabled={busy} onChange={e=>{setSelected(e.target.value);inspect(undefined)}}>
          {courses.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}
        </select></label>}
        <button disabled={busy} onClick={()=>setCreating(v=>!v)}>{creating?'Cancel':'New course'}</button>
      </div>
      {(creating||!courses.length)&&
      <form
        className="coursePicker"
        onSubmit={(e) => {
          e.preventDefault()
          void addCourse()
        }}
      >
        <label>Course title<input
          aria-label="Course title"
          placeholder="Course title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        /></label>
        <button disabled={busy||!title.trim()}>Add course</button>
      </form>}
      {selected && (
        <>
          <div className="settingsTabs courseTabs" role="group" aria-label="Course view">
            {['Materials','Brief','Calendar','Coverage'].map(v=><button key={v} aria-pressed={view===v} onClick={()=>setView(v)}>{v}</button>)}
          </div>
          {view==='Brief'||view==='Calendar'?<>
            {citation&&<><button onClick={()=>inspect(undefined)}>Back to draft</button><DocumentViewer {...citation} fail={fail}/></>}
            <div hidden={!!citation}><CoursePlan key={selected} id={selected} calendar={view==='Calendar'} choice={choice} open={(fileId,page)=>inspect({fileId,page})}/></div>
          </>:view==='Coverage' ? <CoveragePanel courseId={selected} fail={fail} openViewer={openViewer} openBlock={openBlock} /> : <>
          <div className="courseMaterials">
          <form className="coursePicker" onSubmit={(e) => {
            e.preventDefault()
            void search()
          }}>
            <label>Find material<input aria-label="Search course files" placeholder="Search this course…" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
            <button disabled={!query.trim()}>Search</button>
          </form>
          {hits.map((h, i) => (
            <button key={i} className="parked" onClick={() => openViewer(h.fileId, h.page)}>
              {h.name} p.{h.page} — {h.snippet.replaceAll(/<\/?mark>/g, '')}
            </button>
          ))}
          <label className="autoVision"><input type="checkbox" checked={auto} disabled={busy} onChange={e=>{localStorage.setItem('manta-auto-vision',e.target.checked?'on':'off');setAuto(e.target.checked)}}/>Auto-accept paid vision on upload</label>
          {auto&&<small>New material PDFs and images send all pages to OpenRouter using your last vision model.</small>}
          <div className="row">
            <label className="file">
              Add material
              <input
                type="file"
                accept=".pdf,.txt,.md,.png,.jpg,.jpeg"
                disabled={busy} onChange={(e) => {void addFile(e.target.files?.[0], 'material');e.target.value=''}}
              />
            </label>
            <label className="file">
              Add solutions
              <input
                type="file"
                accept=".pdf,.txt,.md,.png,.jpg,.jpeg"
                disabled={busy} onChange={(e) => {void addFile(e.target.files?.[0], 'solutions');e.target.value=''}}
              />
            </label>
          </div>
          <small role="status" className={busy?'visionWorking':undefined}>{busy?'Uploading and indexing…':'PDF ≤ 256 MB · Text or image ≤ 32 MB'}</small>
          <h3>Files <small>{files.length}</small></h3>
          {files.map((f) => (
            <article className="courseFileCard" key={f.id}>
            <div className="row between">
              <button className="topic courseFile" onClick={() => openViewer(f.id, f.pageNumbers?.[0] ?? 1)}>
                <span>
                  {f.kind} · p.{f.pageCount ?? 0}
                  {` · ${f.category ?? f.role}`}
                  {f.status === 'failed' ? ' · extraction failed' : ''}
                </span>
                {f.name}
              </button>
              {f.status === 'failed' && (
                <button
                  onClick={async () => {
                    try {
                      await api(`files/${f.id}/retry`, {})
                      await loadFiles(selected)
                    } catch {
                      fail('Retry failed.')
                    }
                  }}
                >
                  Retry
                </button>
              )}
              <button
                onClick={async () => {
                  try {
                    await api(`files/${f.id}`, undefined, 'DELETE')
                    await loadFiles(selected)
                    await loadCourses(selected)
                  } catch {
                    fail('Could not delete that file.')
                  }
                }}
              >
                Delete
              </button>
              </div>
              {canTranscribe(f)&&<><button className="courseVisionToggle" aria-expanded={vision===f.id} onClick={()=>setVision(vision===f.id?undefined:f.id)}>Vision transcription</button>
                {vision===f.id&&<VisionTranscription key={f.id} id={f.id}/>}</>}
            </article>
          ))}
          {!files.length&&<small>No course files yet.</small>}
          </div>
          </>}
        </>
      )}
    </>}
    </>
  )
}

export function tintDarkCanvas(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')
  if (!ctx || !canvas.width || !canvas.height) return
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    const ink =
      (1 - (d[i] * 0.2126 + d[i + 1] * 0.7152 + d[i + 2] * 0.0722) / 255) * (d[i + 3] / 255)
    d[i] = 33 + 202 * ink
    d[i + 1] = 39 + 202 * ink
    d[i + 2] = 57 + 193 * ink
    d[i + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
}
export function useDarkPages(): boolean {
  const [dark, setDark] = useState(() => localStorage.getItem('manta-dark-pages') !== '0')
  useEffect(() => {
    const read = () => setDark(localStorage.getItem('manta-dark-pages') !== '0')
    window.addEventListener('manta-dark-pages', read)
    window.addEventListener('storage', read)
    return () => {
      window.removeEventListener('manta-dark-pages', read)
      window.removeEventListener('storage', read)
    }
  }, [])
  return dark
}
function PageImage({ url, alt }: { url: string; alt: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const dark = useDarkPages()
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const img = new Image()
      img.src = url
      await img.decode()
      const c = canvas.current
      if (cancelled || !c) return
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      c.getContext('2d')?.drawImage(img, 0, 0)
      if (dark) tintDarkCanvas(c)
    })().catch(() => {})
    return () => {
      cancelled = true
    }
  }, [url, dark])
  return (
    <canvas
      ref={canvas}
      className="page"
      aria-label={alt}
      style={{ width: '100%', height: 'auto' }}
    />
  )
}
function PdfPages({
  fileId,
  initialPage,
  fail,
}: {
  fileId: string
  initialPage: number
  fail: (s: string) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [page, setPage] = useState(initialPage)
  const [pages, setPages] = useState(0)
  const darkPages = useDarkPages()
  const [doc, setDoc] = useState<Awaited<ReturnType<typeof loadPdf>> | undefined>(undefined)
  async function loadPdf() {
    const res = await fetch(`/api/files/${fileId}/original`, { headers: { 'x-manta': '1' } })
    if (!res.ok) throw Error(`Request failed (${res.status})`)
    const data = await res.arrayBuffer()
    const pdfjs = await import('pdfjs-dist')
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
    return pdfjs.getDocument({ data }).promise
  }
  useEffect(() => {
    let cancelled = false
    void loadPdf()
      .then((d) => {
        if (!cancelled) {
          setDoc(d)
          setPages(d.numPages)
        }
      })
      .catch(() => fail('Could not open that PDF.'))
    return () => {
      cancelled = true
    }
  }, [fileId])
  useEffect(() => {
    if (!doc || !canvas.current) return
    let cancelled = false
    void doc
      .getPage(page)
      .then(async (p) => {
        if (cancelled || !canvas.current) return
        const viewport = p.getViewport({ scale: 1.6 })
        const ctx = canvas.current.getContext('2d')
        if (!ctx) return
        canvas.current.width = viewport.width
        canvas.current.height = viewport.height
        await p.render({ canvas: canvas.current, canvasContext: ctx, viewport }).promise
        if (darkPages && canvas.current) tintDarkCanvas(canvas.current)
      })
      .catch(() => fail('Could not render that page.'))
    return () => {
      cancelled = true
    }
  }, [doc, page, darkPages])
  return (
    <>
      <div className="row between">
        <button disabled={page <= 1} onClick={() => setPage(page - 1)}>
          Prev
        </button>
        <span>
          p.{page}
          {pages ? ` / ${pages}` : ''}
        </span>
        <button disabled={!pages || page >= pages} onClick={() => setPage(page + 1)}>
          Next
        </button>
      </div>
      <div className="sourceCompare">
        <canvas ref={canvas} style={{ width: '100%', height: 'auto' }} aria-label="PDF page" />
        <PageEditor key={`${fileId}:${page}`} id={fileId} page={page} kind="pdf"/>
      </div>
    </>
  )
}

export function DocumentViewer({
  fileId,
  page: initialPage,
  fail,
}: {
  fileId: string
  page: number
  fail: (s: string) => void
}) {
  const [meta, setMeta] = useState<FileMeta>()
  const [page, setPage] = useState(initialPage)
  const [text, setText] = useState('')
  const [imgUrl, setImgUrl] = useState('')
  useEffect(() => {
    void (async () => {
      try {
        const m = (await api(`files/${fileId}`)) as FileMeta
        setMeta(m)
        if (m.kind === 'text') {
          const first = m.pageNumbers?.includes(initialPage)
            ? initialPage
            : (m.pageNumbers?.[0] ?? 1)
          setPage(first)
          const p = (await api(`files/${fileId}/pages/${first}`)) as { text: string }
          setText(p.text)
        }
        if (m.kind === 'image') {
          const res = await fetch(`/api/files/${fileId}/original`, {
            headers: { 'x-manta': '1' },
          })
          if (!res.ok) throw Error()
          setImgUrl(URL.createObjectURL(await res.blob()))
        }
      } catch {
        fail('Could not open that document.')
      }
    })()
    return () => {
      if (imgUrl) URL.revokeObjectURL(imgUrl)
    }
  }, [fileId])
  if (!meta) return <p>Loading…</p>
  const heading = <h3>{meta.name}</h3>
  if (meta.kind === 'pdf') return <>{heading}<PdfPages fileId={fileId} initialPage={initialPage} fail={fail} /></>
  if (meta.kind === 'image')
    return imgUrl ? <>{heading}<div className="sourceCompare"><PageImage url={imgUrl} alt={meta.name} /><PageEditor id={fileId} page={1} kind="image"/></div></> : <p>Loading…</p>
  const numbers = meta.pageNumbers ?? []
  return (
    <>
      {heading}
      <div className="row between">
        <button
          disabled={page <= (numbers[0] ?? 1)}
          onClick={async () => {
            const prev = numbers.findLast((n) => n < page) ?? page
            setPage(prev)
            setText(((await api(`files/${fileId}/pages/${prev}`)) as { text: string }).text)
          }}
        >
          Prev
        </button>
        <span>p.{page}</span>
        <button
          disabled={page >= (numbers.at(-1) ?? page)}
          onClick={async () => {
            const next = numbers.find((n) => n > page) ?? page
            setPage(next)
            setText(((await api(`files/${fileId}/pages/${next}`)) as { text: string }).text)
          }}
        >
          Next
        </button>
      </div>
      <div className="sourceCompare">
        <div className="prose" style={{ whiteSpace: 'pre-wrap' }}>{text || '(no extractable text)'}</div>
        <PageEditor key={`${fileId}:${page}`} id={fileId} page={page} kind="text"/>
      </div>
    </>
  )
}
