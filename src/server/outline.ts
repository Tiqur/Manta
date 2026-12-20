import type { DatabaseSync } from 'node:sqlite'
import type { OutlineSection, OutlineSource, TocCandidate } from '../shared/sources.ts'

export type Section = OutlineSection

const NON_SECTION_KEYWORD =
  /^(?:definition|theorem|lemma|proposition|corollary|example|exercise|exercises|remark|remarks|proof|notation|note|claim|fact|observation|problem)\b/i

export type SavedOutline = {
  source: OutlineSource
  offset: number | null
  sections: Section[]
  tocCandidates: TocCandidate[]
}

function normalizedTitle(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

function titleHasPrefix(title: string, prefix: string) {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped}(?:\\b|\\s|[:.]|$)`, 'i').test(title)
}

export function detectPageHeadingLabel(
  text: string,
  title: string,
  isChapter: boolean,
): string | null {
  const target = normalizedTitle(title)
  if (!target) return null
  const lines = text
    .split('\n')
    .map((line) => line.normalize('NFKC').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 8)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (isChapter) {
      const root = line.match(/^((?:Chapter|Part|Appendix)\s+(?:\d+|[IVXLCDM]+|[A-Z]))\b/i)
      if (!root) continue
      const rest = line
        .slice(root[0].length)
        .replace(/^[\s:.\-–—]+/, '')
        .trim()
      const next = lines[i + 1] ?? ''
      if (
        (rest && normalizedTitle(rest) === target) ||
        (!rest && next && normalizedTitle(next) === target)
      ) {
        return root[1]
      }
      continue
    }
    let prefix = ''
    let rest = ''
    const explicitSection = line.match(
      /^(Section\s+(?:\d+[A-Z]?|\d+(?:\.\d+)*))\b[.:\s\-–—]*(.*)$/i,
    )
    if (explicitSection) {
      prefix = explicitSection[1]
      rest = explicitSection[2]
    } else {
      const numbered = line.match(/^((?:\d+(?:\.\d+){1,3}|\d+[A-Z]|\d+\.))\s+(.+)$/)
      if (numbered) {
        prefix = numbered[1]
        rest = numbered[2]
      }
    }
    if (!prefix) continue
    const restNorm = normalizedTitle(rest)
    if (!restNorm) continue
    const keyword = /^(?:definition|theorem|lemma|proposition|corollary|example|exercise|exercises|remark|remarks|proof|notation|note|claim|fact|observation|problem)\b/i.test(
      rest.trim(),
    )
    if (keyword && restNorm !== target) continue
    if (restNorm === target) return prefix
  }
  return null
}

export function enrichSectionTitles(
  db: DatabaseSync,
  file: string,
  sections: Section[],
): Section[] {
  let pageQuery: ReturnType<DatabaseSync['prepare']>
  try {
    pageQuery = db.prepare('SELECT text FROM pages WHERE fileId=? AND number=?')
  } catch {
    return sections
  }
  const renames = new Map<string, string>()
  const updated = sections.map((section) => {
    const page = pageQuery.get(file, section.from) as { text?: string } | undefined
    if (!page?.text?.trim()) return section
    const isChapter = !section.chapter
    const label = detectPageHeadingLabel(page.text, section.title, isChapter)
    if (!label || titleHasPrefix(section.title, label)) return section
    const title = `${label} ${section.title}`.trim()
    if (isChapter) renames.set(section.title, title)
    return { ...section, title }
  })
  return updated.map((section) =>
    section.chapter && renames.has(section.chapter)
      ? { ...section, chapter: renames.get(section.chapter)! }
      : section,
  )
}

export function savedOutline(db: DatabaseSync, file: string): SavedOutline | null {
  let row:
    | {
        source: OutlineSource
        offset: number | null
        sectionsJson: string
        tocCandidatesJson: string | null
      }
    | undefined
  try {
    row = db
      .prepare(
        'SELECT source,offset,sectionsJson,tocCandidatesJson FROM file_outlines WHERE fileId=?',
      )
      .get(file) as typeof row
  } catch {
    return null
  }
  if (!row) return null
  try {
    const sections = JSON.parse(row.sectionsJson) as Section[]
    const tocCandidates = row.tocCandidatesJson
      ? (JSON.parse(row.tocCandidatesJson) as TocCandidate[])
      : []
    return {
      source: row.source,
      offset: row.offset ?? null,
      sections: Array.isArray(sections) ? sections : [],
      tocCandidates: Array.isArray(tocCandidates) ? tocCandidates : [],
    }
  } catch {
    return null
  }
}

export function outlineWithSource(
  db: DatabaseSync,
  file: string,
): { source: OutlineSource; sections: Section[] } {
  const saved = savedOutline(db, file)
  if (saved && saved.sections.length > 0) {
    return { source: saved.source, sections: saved.sections }
  }
  const parts = headingOutline(db, file)
  const hasReal = parts.length > 1 || (parts.length === 1 && parts[0].title !== 'Unsectioned')
  return { source: hasReal ? 'headings' : 'none', sections: parts }
}

export function tocOutline(db: DatabaseSync, file: string): Section[] {
  const saved = savedOutline(db, file)
  return saved?.source === 'toc_vision' ? saved.sections : []
}

export function outlineFor(db: DatabaseSync, file: string): Section[] {
  return savedOutline(db, file)?.sections.length ? outline(db, file) : headingOutline(db, file)
}

export function outline(db: DatabaseSync, file: string): Section[] {
  return outlineWithSource(db, file).sections
}

export function headingOutline(db: DatabaseSync, file: string): Section[] {
  const parts: Section[] = []
  const seen = new Set<string>()
  let chapter = ''
  for (const row of db
    .prepare(
      `SELECT p.number,substr(coalesce(t.markdown,p.text),1,900) body FROM pages p LEFT JOIN transcripts t USING(fileId,number) WHERE p.fileId=? ORDER BY p.number`,
    )
    .iterate(file)) {
    const n = Number(row.number)
    const lines = String(row.body)
      .split('\n')
      .map((x) => x.trim().replace(/^#{1,4}\s+/, ''))
      .filter(Boolean)
      .slice(0, 6)
    let title = ''
    if (!lines.some((x) => /^(table of )?contents\b/i.test(x)))
      for (const line of lines) {
        if (line.length > 110 || /\.{3}|…|[=;]|[.!?]$/.test(line) || seen.has(line.toLowerCase()))
          continue
        const root = /^(?:chapter|part|appendix)\s+(?:\d+|[ivxlcdm]+|[A-Z])\b/i.test(line)
        const numbered = line.match(
          /^(?:section\s+\d+|\d+(?:\.\d+){1,2}|\d+\.[A-Z])[.: –—-]+(.+)$/iu,
        )
        if (!root && !numbered) continue
        if (!root && numbered) {
          const rest = numbered[1].trim()
          if (!/^\p{L}/u.test(rest) || NON_SECTION_KEYWORD.test(rest)) continue
        }
        seen.add(line.toLowerCase())
        title = line
        if (root) chapter = line
        else break
      }
    if (title || !parts.length)
      parts.push({
        title: title || 'Unsectioned',
        chapter: title === chapter ? '' : chapter,
        from: n,
        to: n,
      })
    else parts.at(-1)!.to = n
  }
  return parts
}

export function buildSectionsFromToc(
  candidates: TocCandidate[],
  offset: number,
  numPages: number,
): Section[] {
  if (!candidates.length || numPages < 1 || !Number.isSafeInteger(offset)) return []
  const mapped = candidates
    .map((c) => ({
      title: String(c.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
      chapter: String(c.chapter ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
      from: Math.max(1, Math.min(numPages, Math.floor(c.printedPage) + offset)),
    }))
    .filter((c) => c.title.length > 0 && Number.isSafeInteger(c.from))
    .sort((a, b) => a.from - b.from)

  const deduped: typeof mapped = []
  for (const item of mapped) {
    if (!deduped.length || deduped.at(-1)!.from !== item.from) deduped.push(item)
  }
  if (!deduped.length) return []

  const sections: Section[] = []
  if (deduped[0].from > 1) {
    sections.push({ title: 'Front matter', chapter: '', from: 1, to: deduped[0].from - 1 })
  }
  for (let i = 0; i < deduped.length; i++) {
    const cur = deduped[i]
    const nextFrom = deduped[i + 1]?.from
    sections.push({
      title: cur.title,
      chapter: cur.chapter === cur.title ? '' : cur.chapter,
      from: cur.from,
      to: nextFrom ? Math.max(cur.from, nextFrom - 1) : numPages,
    })
  }
  return sections
}

export type PdfOutlineNode = {
  title?: string
  dest?: string | unknown[] | null
  items?: PdfOutlineNode[]
}

export async function extractPdfBookmarks(doc: {
  numPages: number
  getOutline?: () => Promise<PdfOutlineNode[] | null>
  getDestination?: (dest: string) => Promise<unknown[] | null>
  getPageIndex?: (ref: unknown) => Promise<number>
}): Promise<Section[]> {
  if (!doc.getOutline || !doc.getPageIndex || doc.numPages < 2) return []
  const raw = await doc.getOutline().catch(() => null)
  if (!raw || !raw.length) return []

  async function resolvePage(dest: string | unknown[] | null | undefined): Promise<number | null> {
    if (!dest) return null
    const arr =
      typeof dest === 'string' ? await doc.getDestination?.(dest).catch(() => null) : dest
    if (!Array.isArray(arr) || !arr.length) return null
    const ref = arr[0]
    if (typeof ref === 'number' && Number.isInteger(ref)) return ref + 1
    try {
      const idx = await doc.getPageIndex!(ref)
      return Number.isInteger(idx) ? idx + 1 : null
    } catch {
      return null
    }
  }

  const flat: { title: string; chapter: string; from: number }[] = []
  for (const top of raw.slice(0, 120)) {
    const topTitle = String(top.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
    const topPage = await resolvePage(top.dest)
    if (topTitle && topPage && topPage >= 1 && topPage <= doc.numPages) {
      flat.push({ title: topTitle, chapter: '', from: topPage })
    }
    for (const child of (top.items ?? []).slice(0, 40)) {
      const childTitle = String(child.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
      const childPage = await resolvePage(child.dest)
      if (childTitle && childPage && childPage >= 1 && childPage <= doc.numPages) {
        flat.push({ title: childTitle, chapter: topTitle, from: childPage })
      }
    }
    if (flat.length >= 250) break
  }
  if (flat.length < 2) return []

  flat.sort((a, b) => a.from - b.from)
  const deduped: typeof flat = []
  for (const item of flat) {
    if (!deduped.length || deduped.at(-1)!.from !== item.from) deduped.push(item)
  }
  if (deduped.length < 2) return []

  const sections: Section[] = []
  if (deduped[0].from > 1) {
    sections.push({ title: 'Front matter', chapter: '', from: 1, to: deduped[0].from - 1 })
  }
  for (let i = 0; i < deduped.length; i++) {
    const cur = deduped[i]
    const nextFrom = deduped[i + 1]?.from
    sections.push({
      title: cur.title,
      chapter: cur.chapter === cur.title ? '' : cur.chapter,
      from: cur.from,
      to: nextFrom ? Math.max(cur.from, nextFrom - 1) : doc.numPages,
    })
  }
  return sections
}
