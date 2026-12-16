import type { DatabaseSync } from 'node:sqlite'
export type Section = { title: string; chapter: string; from: number; to: number }
export function outline(db: DatabaseSync, file: string) {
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
      .slice(0, 8)
    let title = ''
    if (!lines.some((x) => /^(table of )?contents\b/i.test(x)))
      for (const line of lines) {
        if (line.length > 110 || /\.{3}|…|[=;]|[.!?]$/.test(line) || seen.has(line.toLowerCase()))
          continue
        const root = /^chapter\s+(?:\d+|[ivxlcdm]+)\b/i.test(line)
        if (!root && !/^(?:section\s+\d+|\d+(?:\.\d+){1,3})[.: –—-]+\p{L}/iu.test(line)) continue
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
