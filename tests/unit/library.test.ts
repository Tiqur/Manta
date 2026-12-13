import Fastify from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test, expect } from 'vitest'
import { registerStudy } from '../../src/server/study-store.ts'
import { registerLibrary } from '../../src/server/library.ts'

function makePdf(text: string) {
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`
  const objs = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((body, i) => {
    offsets.push(pdf.length)
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) pdf += `${String(o).padStart(10, '0')} 00000 n \n`
  pdf += `trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(pdf, 'latin1')
}
function setup(dir = mkdtempSync(join(tmpdir(), 'manta-library-'))) {
  const app = Fastify()
  const store = registerStudy(app, dir)
  const lib = registerLibrary(app, dir, store)
  const upload = async (courseId: string, name: string, data: Buffer, role = 'material') => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/courses/${courseId}/files?name=${encodeURIComponent(name)}&role=${role}`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: data,
    })
    expect(res.statusCode, res.body).toBe(200)
    return res.json()
  }
  return { app, dir, lib, store, upload }
}

test('library: courses, dedupe, PDF extraction, solutions secrecy, clamping, deletion', async ({
  onTestFinished,
}) => {
  const { app, lib, upload } = setup()
  onTestFinished(async () => {
    await app.close()
  })
  const course = await app
    .inject({ method: 'POST', url: '/api/courses', payload: { id: 'c1', title: 'Linear Algebra' } })
    .then((r) => r.json())
  expect(course.title).toBe('Linear Algebra')
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/courses',
        payload: { id: 'c1', title: 'Other' },
      })
    ).statusCode,
  ).toBe(409)
  const text = await upload(
    'c1',
    'notes.txt',
    Buffer.from('Diagonalization intro\fEigenvectors and eigenvalues\fDeterminants'),
  )
  expect(text).toMatchObject({ status: 'ready', kind: 'text', pageCount: 3 })
  const dup = await upload(
    'c1',
    'notes-copy.txt',
    Buffer.from('Diagonalization intro\fEigenvectors and eigenvalues\fDeterminants'),
  )
  expect(dup).toMatchObject({ id: text.id, duplicate: true })
  const sameName = await upload('c1', 'notes.txt', Buffer.from('Completely different content'))
  expect(sameName.id).not.toBe(text.id)
  const pdf = await upload('c1', 'slides.pdf', makePdf('Hello diagonalization world'))
  expect(pdf).toMatchObject({ kind: 'pdf', status: 'ready', pageCount: 1 })
  const page = await app.inject({ url: `/api/files/${pdf.id}/pages/1` }).then((r) => r.json())
  expect(page.text).toContain('diagonalization')
  const corrupt = await upload('c1', 'broken.pdf', Buffer.from('%PDF-1.4 garbage'))
  expect(corrupt.status).toBe('failed')
  const retried = await app
    .inject({ method: 'POST', url: `/api/files/${corrupt.id}/retry`, payload: {} })
    .then((r) => r.json())
  expect(retried.status).toBe('failed')
  const solutions = await upload(
    'c1',
    'solutions.txt',
    Buffer.from('diagonalization worked solutions'),
    'solutions',
  )
  const hits = lib.searchFiles({ query: 'diagonalization' }).hits
  expect(hits.some((h) => h.fileId === text.id)).toBe(true)
  expect(hits.some((h) => h.fileId === solutions.id)).toBe(false)
  expect(lib.readPages({ fileId: solutions.id, from: 1, to: 1 }).error).toBe(
    'solutions-not-available',
  )
  expect(lib.readPages({ fileId: 'missing', from: 1, to: 1 }).error).toBe('unknown-file')
  expect(lib.searchFiles({ courseId: 'missing', query: 'x' }).error).toBe('unknown-course')
  const clamped = lib.readPages({ fileId: text.id, from: 2, to: 99 })
  expect(clamped.excerpts.map((e) => e.page)).toEqual([2, 3])
  expect((await app.inject({ method: 'DELETE', url: `/api/files/${text.id}` })).statusCode).toBe(
    200,
  )
  expect((await app.inject({ url: `/api/files/${text.id}` })).statusCode).toBe(404)
  expect(lib.searchFiles({ query: 'diagonalization' }).hits.some((h) => h.fileId === text.id)).toBe(
    false,
  )
})

test('export/import restores courses, files and search into a fresh install', async ({
  onTestFinished,
}) => {
  const a = setup()
  const b = setup()
  onTestFinished(async () => {
    await a.app.close()
    await b.app.close()
    rmSync(a.dir, { recursive: true })
    rmSync(b.dir, { recursive: true })
  })
  await a.app.inject({
    method: 'POST',
    url: '/api/courses',
    payload: { id: 'c1', title: 'Algebra' },
  })
  const pdf = await a.upload('c1', 'slides.pdf', makePdf('Restore this diagonalization page'))
  const exported = await a.app.inject({ url: '/api/export' }).then((r) => r.json())
  expect(exported.files).toHaveLength(1)
  expect(exported.files[0].dataBase64.length).toBeGreaterThan(0)
  const imported = await b.app
    .inject({ method: 'POST', url: '/api/import', payload: exported })
    .then((r) => r.json())
  expect(imported.counts).toMatchObject({ courses: 1, files: 1 })
  const restored = await b.app.inject({ url: `/api/files/${pdf.id}` }).then((r) => r.json())
  expect(restored.pageNumbers).toEqual([1])
  expect(b.lib.searchFiles({ query: 'diagonalization' }).hits).toHaveLength(1)
  const again = await b.app
    .inject({ method: 'POST', url: '/api/import', payload: exported })
    .then((r) => r.json())
  expect(again.counts.files).toBe(0)
})
