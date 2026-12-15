import type { Page } from '@playwright/test'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

/** Screenshot output lives outside git; open screenshots/index.html to browse a run. */
export const SHOTS = resolve('screenshots')

export function resetShots() {
  rmSync(SHOTS, { recursive: true, force: true })
  mkdirSync(SHOTS, { recursive: true })
}

/** Capture one settled frame: fonts loaded, animations finished, caret hidden. */
export async function shot(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    )
  })
  await page.waitForTimeout(200)
  await page.screenshot({
    path: join(SHOTS, `${name}.png`),
    animations: 'disabled',
    caret: 'hide',
  })
}

function pngs(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...pngs(path))
    else if (entry.name.endsWith('.png')) out.push(path)
  }
  return out.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

const escape = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** Writes a plain gallery page so the owner can browse a capture run in the browser. */
export function writeGallery() {
  const files = pngs(SHOTS)
  const groups = new Map<string, string[]>()
  for (const file of files) {
    const parts = relative(SHOTS, file).split(/[\\/]/)
    const group = parts.length > 1 ? parts[0] : 'general'
    const list = groups.get(group) ?? []
    list.push(file)
    groups.set(group, list)
  }
  const sections = [...groups]
    .map(
      ([group, list]) => `<section>
  <h2>${escape(group)} <small>${list.length}</small></h2>
  <div class="grid">
${list
  .map((file) => {
    const rel = relative(SHOTS, file).split(/[\\/]/).join('/')
    const label = rel.replace(/^[^/]+\//, '').replace(/\.png$/, '')
    return `    <figure><a href="${escape(rel)}"><img loading="lazy" src="${escape(rel)}" alt="${escape(label)}"></a><figcaption>${escape(label)}</figcaption></figure>`
  })
  .join('\n')}
  </div>
</section>`,
    )
    .join('\n')
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Manta screenshots</title>
<style>
  :root { color-scheme: dark }
  body { margin: 0; padding: 24px 28px 60px; background: #141414; color: #e6e6e6;
    font: 15px/1.5 system-ui, -apple-system, 'Segoe UI', sans-serif }
  h1 { font-size: 20px; font-weight: 600; margin: 0 0 4px }
  p.meta { color: #8b8b8b; margin: 0 0 28px }
  h2 { font-size: 14px; text-transform: uppercase; letter-spacing: .08em; color: #b9d7f2;
    margin: 32px 0 12px }
  h2 small { color: #8b8b8b; font-weight: 500 }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px }
  figure { margin: 0; background: #1c1c1c; border: 1px solid #2a2a2a; border-radius: 10px;
    overflow: hidden }
  img { display: block; width: 100%; height: auto }
  figcaption { padding: 8px 10px; font-size: 12px; color: #b5b5b5; font-family: ui-monospace, monospace }
  a { color: inherit }
</style></head>
<body>
<h1>Manta screenshots</h1>
<p class="meta">${files.length} images · captured ${new Date().toLocaleString()} · keep this directory out of git</p>
${sections}
</body></html>`
  writeFileSync(join(SHOTS, 'index.html'), html)
}
