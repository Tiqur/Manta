import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
  buildSectionsFromToc,
  enrichSectionTitles,
  extractPdfBookmarks,
  headingOutline,
} from '../../src/server/outline.ts'
import { parseTocProbeJson } from '../../src/server/transcribe.ts'

test('headingOutline filters numbered definitions, examples, theorems, and proofs', () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE pages(fileId TEXT, number INTEGER, text TEXT);
    CREATE TABLE transcripts(fileId TEXT, number INTEGER, status TEXT, markdown TEXT, model TEXT, error TEXT, version INTEGER);
  `)
  const pages = [
    'Chapter 1 Vector Spaces',
    '1.A R^n and C^n\nSome intro',
    '1.5 Definition: Vector space\nA set with operations',
    '1.8 Example: Polynomials\nConsider P_n',
    '1.12 Theorem: Uniqueness\nThe zero vector is unique',
    '1.14 Proof: Suppose not',
    '2.1 Linear Maps\nDefinition follows',
  ]
  const ins = db.prepare('INSERT INTO pages(fileId,number,text) VALUES(?,?,?)')
  pages.forEach((text, i) => ins.run('book', i + 1, text))
  const sections = headingOutline(db, 'book')
  expect(sections.map((s) => s.title)).toEqual([
    'Chapter 1 Vector Spaces',
    '1.A R^n and C^n',
    '2.1 Linear Maps',
  ])
  expect(sections.map((s) => [s.from, s.to])).toEqual([
    [1, 1],
    [2, 6],
    [7, 7],
  ])
  db.close()
})

test('buildSectionsFromToc applies offset, adds front matter, and clamps to numPages', () => {
  const sections = buildSectionsFromToc(
    [
      { title: 'Ch 1', chapter: '', printedPage: 1 },
      { title: 'Ch 2', chapter: '', printedPage: 27 },
      { title: 'Ch 3', chapter: '', printedPage: 410 },
    ],
    16,
    400,
  )
  expect(sections).toEqual([
    { title: 'Front matter', chapter: '', from: 1, to: 16 },
    { title: 'Ch 1', chapter: '', from: 17, to: 42 },
    { title: 'Ch 2', chapter: '', from: 43, to: 399 },
    { title: 'Ch 3', chapter: '', from: 400, to: 400 },
  ])
})

test('extractPdfBookmarks resolves 2-level nested bookmarks and inserts Front matter', async () => {
  const doc = {
    numPages: 50,
    getOutline: async () => [
      {
        title: 'Chapter 1',
        dest: [{ num: 10 }],
        items: [
          { title: '1.1 Intro', dest: [{ num: 10 }] },
          { title: '1.2 Spaces', dest: 'named-1-2' },
        ],
      },
      {
        title: 'Chapter 2',
        dest: [29],
        items: [],
      },
    ],
    getDestination: async (dest: string) => (dest === 'named-1-2' ? [{ num: 15 }] : null),
    getPageIndex: async (ref: unknown) => (ref as { num: number }).num,
  }
  const sections = await extractPdfBookmarks(doc)
  expect(sections).toEqual([
    { title: 'Front matter', chapter: '', from: 1, to: 10 },
    { title: 'Chapter 1', chapter: '', from: 11, to: 15 },
    { title: '1.2 Spaces', chapter: 'Chapter 1', from: 16, to: 29 },
    { title: 'Chapter 2', chapter: '', from: 30, to: 50 },
  ])
})

test('enrichSectionTitles adds chapter and section numbers from page headings', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE pages(fileId TEXT, number INTEGER, text TEXT)')
  const ins = db.prepare('INSERT INTO pages VALUES(?,?,?)')
  ins.run('book', 10, 'Preface for Instructors\nYou are about to teach…')
  ins.run('book', 15, 'Chapter 1\nVector Spaces\nLinear algebra is…')
  ins.run('book', 16, '2 Chapter 1 Vector Spaces\n1A 𝐑 𝑛 and 𝐂 𝑛\nComplex Numbers')
  ins.run('book', 26, '12 Chapter 1 Vector Spaces\n1B Definition of Vector Space\nThe motivation…')
  ins.run('book', 32, '18 Chapter 1 Vector Spaces\n1C Subspaces\nBy considering subspaces…')
  const sections = [
    { title: 'Preface for Instructors', chapter: '', from: 10, to: 10 },
    { title: 'Vector Spaces', chapter: '', from: 15, to: 15 },
    { title: 'R^n and C^n', chapter: 'Vector Spaces', from: 16, to: 25 },
    { title: 'Definition of Vector Space', chapter: 'Vector Spaces', from: 26, to: 31 },
    { title: 'Subspaces', chapter: 'Vector Spaces', from: 32, to: 40 },
  ]
  expect(enrichSectionTitles(db, 'book', sections)).toEqual([
    { title: 'Preface for Instructors', chapter: '', from: 10, to: 10 },
    { title: 'Chapter 1 Vector Spaces', chapter: '', from: 15, to: 15 },
    { title: '1A R^n and C^n', chapter: 'Chapter 1 Vector Spaces', from: 16, to: 25 },
    {
      title: '1B Definition of Vector Space',
      chapter: 'Chapter 1 Vector Spaces',
      from: 26,
      to: 31,
    },
    { title: '1C Subspaces', chapter: 'Chapter 1 Vector Spaces', from: 32, to: 40 },
  ])
  expect(enrichSectionTitles(db, 'book', enrichSectionTitles(db, 'book', sections))).toEqual(
    enrichSectionTitles(db, 'book', sections),
  )
  db.close()
})

test('parseTocProbeJson handles plain JSON, Markdown fences, malformed input, and invalid entries', () => {
  const plain = parseTocProbeJson(
    JSON.stringify({
      tocPages: [3, 4, 0, -1, 'bad'],
      entries: [
        { title: '  Chapter 1  ', chapter: '', printedPage: 1 },
        { title: '', printedPage: 5 },
        { title: 'Bad page', printedPage: 0 },
        { title: 'Chapter 2', chapter: 'Part I', printedPage: 25 },
      ],
      firstBodyPdfPage: 12,
    }),
  )
  expect(plain).toEqual({
    tocPages: [3, 4],
    entries: [
      { title: 'Chapter 1', chapter: '', printedPage: 1 },
      { title: 'Chapter 2', chapter: 'Part I', printedPage: 25 },
    ],
    firstBodyPdfPage: 12,
  })

  const fenced = parseTocProbeJson(
    '```json\n{"tocPages":[2],"entries":[{"title":"Ch 1","printedPage":1}],"firstBodyPdfPage":null}\n```',
  )
  expect(fenced).toEqual({
    tocPages: [2],
    entries: [{ title: 'Ch 1', chapter: '', printedPage: 1 }],
    firstBodyPdfPage: null,
  })

  expect(() => parseTocProbeJson('')).toThrow()
  expect(() => parseTocProbeJson('not json')).toThrow()
  expect(() => parseTocProbeJson('[]')).toThrow()
})
