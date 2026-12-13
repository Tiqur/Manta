import { useEffect, useRef, useState } from 'react'
import { api } from './api.ts'
import type { SearchHit } from '../shared/chat.ts'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

type Course = { id: string; title: string; fileCount: number }
type FileMeta = {
  id: string
  name: string
  kind: string
  role: string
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

export function CoursesPanel({
  fail,
  openViewer,
}: {
  fail: (s: string) => void
  openViewer: (fileId: string, page: number) => void
}) {
  const [courses, setCourses] = useState<Course[]>([])
  const [selected, setSelected] = useState('')
  const [files, setFiles] = useState<FileMeta[]>([])
  const [title, setTitle] = useState('')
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
    setFiles((await api(`courses/${courseId}/files`)) as FileMeta[])
  }
  useEffect(() => {
    void loadCourses()
      .then(loadFiles)
      .catch(() => fail('Could not load courses.'))
  }, [])
  useEffect(() => {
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
      await loadCourses(course.id)
    } catch {
      fail('Could not add that course.')
    }
  }
  async function addFile(file: File | undefined, role: string) {
    if (!file || !selected) return
    try {
      await upload(selected, file, role)
      await loadFiles(selected)
      await loadCourses(selected)
    } catch {
      fail('Upload failed. Supported types are PDF, plain text and PNG/JPEG images up to 32 MB.')
    }
  }
  async function search() {
    try {
      const res = (await api(
        `search?q=${encodeURIComponent(query)}${selected ? `&courseId=${selected}` : ''}`,
      )) as { hits: SearchHit[] }
      setHits(res.hits)
    } catch {
      fail('Search failed.')
    }
  }
  return (
    <>
      <p>Upload course material. The tutor can search and cite these pages.</p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          void addCourse()
        }}
      >
        <input
          aria-label="Course title"
          placeholder="Course title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <button disabled={!title.trim()}>Add course</button>
      </form>
      {courses.map((c) => (
        <button
          key={c.id}
          className="topic"
          aria-current={c.id === selected ? 'page' : undefined}
          onClick={() => setSelected(c.id)}
        >
          <span>{c.fileCount} files</span>
          {c.title}
        </button>
      ))}
      {selected && (
        <>
          <div className="row">
            <label className="file">
              Add material
              <input
                type="file"
                accept=".pdf,.txt,.md,.png,.jpg,.jpeg"
                onChange={(e) => void addFile(e.target.files?.[0], 'material')}
              />
            </label>
            <label className="file">
              Add solutions
              <input
                type="file"
                accept=".pdf,.txt,.md,.png,.jpg,.jpeg"
                onChange={(e) => void addFile(e.target.files?.[0], 'solutions')}
              />
            </label>
          </div>
          {files.map((f) => (
            <div className="row between" key={f.id}>
              <button className="topic" onClick={() => openViewer(f.id, f.pageNumbers?.[0] ?? 1)}>
                <span>
                  {f.kind} · p.{f.pageCount ?? 0}
                  {f.role === 'solutions' ? ' · solutions' : ''}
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
          ))}
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              void search()
            }}
          >
            <input
              aria-label="Search course files"
              placeholder="Search this course…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button disabled={!query.trim()}>Search</button>
          </form>
          {hits.map((h, i) => (
            <button key={i} className="parked" onClick={() => openViewer(h.fileId, h.page)}>
              {h.name} p.{h.page} — {h.snippet.replaceAll(/<\/?mark>/g, '')}
            </button>
          ))}
        </>
      )}
    </>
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
      })
      .catch(() => fail('Could not render that page.'))
    return () => {
      cancelled = true
    }
  }, [doc, page])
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
      <canvas ref={canvas} style={{ width: '100%', height: 'auto' }} aria-label="PDF page" />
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
  if (meta.kind === 'pdf') return <PdfPages fileId={fileId} initialPage={initialPage} fail={fail} />
  if (meta.kind === 'image')
    return imgUrl ? <img className="page" alt={meta.name} src={imgUrl} /> : <p>Loading…</p>
  const numbers = meta.pageNumbers ?? []
  return (
    <>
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
      <pre style={{ whiteSpace: 'pre-wrap' }}>{text || '(no extractable text)'}</pre>
    </>
  )
}
