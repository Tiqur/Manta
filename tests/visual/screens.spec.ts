import { expect, test, type Browser, type Page } from '@playwright/test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { archivedPlanFixtureTask, chatWidthVariants, fixture, skillReviewFixture, textbookPages } from './fixture.ts'
import { resetShots, shot, writeGallery } from './support.ts'

/**
 * Opt-in visual review. Not part of `test:e2e`: run it only when the owner asks
 * for the visual test. Writes screenshots/ (git-ignored) plus screenshots/index.html.
 */
test.describe.configure({ mode: 'serial' })

let app: Awaited<ReturnType<typeof fixture>>

test.beforeAll(async () => {
  resetShots()
  app = await fixture()
})

test.afterAll(async () => {
  writeGallery()
  app.app.server.closeAllConnections()
  await app.app.close()
  rmSync(app.dir, { recursive: true, force: true })
})

/** Sends through the real composer, waiting until the turn loop is idle again. */
async function send(page: Page, text: string) {
  const composer = page.getByLabel('Message tutor')
  await composer.fill(text)
  await expect(page.getByLabel('Send')).toBeEnabled()
  await composer.press('Enter')
}

/** Closes a side drawer and waits for the shade to go, so the next click cannot land on it. */
async function closeDrawer(page: Page) {
  await page.locator('.drawer').getByLabel('Close').click()
  await expect(page.locator('.drawer')).toHaveCount(0)
}

async function notebookPage(browser: Browser) {
  const page = await browser.newPage({ viewport: { width: 520, height: 660 } })
  await page.setContent(`<!doctype html><style>
    @page { margin: 0 }
    body { margin: 0 }
    .page { width: 520px; height: 660px; box-sizing: border-box; padding: 36px 40px;
      background: repeating-linear-gradient(#fbfaf4 0 31px, #d9d6c8 31px 32px);
      color: #1f2f56; font: italic 22px/32px Georgia, 'Times New Roman', serif }
    h1 { margin: 0 0 8px; font: 600 20px/32px Georgia, serif; letter-spacing: .02em }
    p { margin: 0 }
    .mark { color: #8c2f2f }
  </style>
  <div class="page">
    <h1>Algebra II · p.3</h1>
    <p>Every eigenvector v of A satisfies Av = λv.</p>
    <p>The eigenspace E_λ = ker(A − λI).</p>
    <p>A is diagonalizable ⇔ each E_λ has dim equal to</p>
    <p>the algebraic multiplicity of λ.</p>
    <p class="mark">Check: does the converse need the field to be closed?</p>
  </div>`)
  const png = await page.screenshot({ type: 'png' })
  await page.close()
  return png
}

import {courseMapSizes,prepExample,scopeConflict} from './fixture.ts'
test('course map preview',async({page})=>{
  const requests:string[]=[]
  page.on('request',r=>{if(r.url().includes('/api/'))requests.push(r.url())})
  for(const width of courseMapSizes){
    await page.setViewportSize({width,height:width===390?844:900})
    await page.goto(`${app.url}/?course-map`)
    const click=(name:string|RegExp)=>page.getByRole('button',{name,exact:true}).click({timeout:3500})
    const capture=async(name:string)=>{
      await page.locator('.mapDemo').evaluate(d=>d.scrollTop=0)
      for(const theme of ['dracula','nord','gruvbox','manta']){
        await page.evaluate(t=>document.documentElement.dataset.theme=t,theme)
        await shot(page,`map/${name}-${width}-${theme}`)
        expect(await page.locator('.mapDemo').evaluate(d=>d.scrollWidth-d.clientWidth)).toBeLessThanOrEqual(1)
      }
    }
    await capture('home')
    await click('Study')
    await page.getByLabel('Your attempt').fill('Zero is in U.')
    await capture('attempt')
    await click(/Back to sections/)
    await click(/Prepare 3 sections/)
    await page.getByRole('checkbox',{name:prepExample.skip,exact:true}).uncheck()
    await capture('choose')
    await click('Continue →')
    await expect(page.getByText(prepExample.cost,{exact:true})).toBeVisible()
    await capture('estimate')
    await page.getByText('Preview options').click()
    await page.getByLabel('Simulate a failed transcription').check()
    await click('Simulate preparation')
    await capture('running')
    await click('Stop')
    await capture('paused')
    await click('Resume')
    await click('Continue studying →')
    await expect(page.getByRole('button',{name:/Paused/})).toBeVisible()
    await click(/Paused/)
    await capture('failed')
    await click('Retry failed step')
    await expect(page.getByText('Review suggested skills')).toBeVisible()
    await capture('review')
    await page.locator('.prepSkill summary').first().click()
    await page.getByLabel('Skill',{exact:true}).first().fill('Decompose a coordinate vector')
    await capture('edit-skill')
    await page.getByLabel('Missing skill for 1C').fill(prepExample.extra)
    await page.getByLabel('Missing skill for 1C').press('Enter')
    await page.getByLabel('Keep Compute a linear combination').uncheck()
    await click('Accept 8 skills')
    await expect(page.getByText('2 untested')).toBeVisible()
    await expect(page.getByText('6 untested')).toBeVisible()
    await capture('skills')
    await click('Progress')
    await capture('progress')
    await click('Edit course')
    await click(/Linear Maps/)
    await capture('edit')
    await page.locator('.mapChapter').nth(2).getByText('Include',{exact:true}).click()
    await click('Sections')
    await page.getByLabel('Find a section').fill('matrices')
    await expect(page.getByText('Matrices',{exact:true})).toBeVisible()
    await page.reload()
    await expect(page.getByText(/Review 7 chapter/)).toBeVisible()
  }
  expect(requests).toEqual([])
})

test('textbook to skills', async ({page}) => {
  const book = await fixture()
  try {
    await page.setContent(textbookPages.map(t=>`<div style="break-after:page">${t}</div>`).join(''))
    const buffer = await page.pdf()
    await page.goto(book.url)
    const drawer=page.locator('.drawer')
    const click=(name:string)=>page.getByRole('button',{name,exact:true}).click()
    const capture=async (name:string, selector:string)=>{
      for(const width of [1440,390]) {
        await page.setViewportSize({width,height:width===390?780:900})
        await drawer.locator(selector).first().evaluate(e=>e.scrollIntoView({block:'center'}))
        for(const theme of ['dracula','nord','gruvbox','manta']) {
          await page.evaluate(t=>document.documentElement.dataset.theme=t,theme)
          await shot(page,`course/${name}-${width}-${theme}`)
        }
        expect(await drawer.evaluate(d=>d.scrollWidth-d.clientWidth)).toBeLessThanOrEqual(1)
      }
      await page.setViewportSize({width:1440,height:900})
    }
    await click('Courses')
    await expect(drawer.getByLabel('Current course')).toContainText('Linear Algebra')
    await click('Materials')
    await drawer.locator('input[type=file]').first().setInputFiles({name:'Linear Algebra.pdf',mimeType:'application/pdf',buffer})
    await drawer.getByLabel('Select Chapter 1 Vector Spaces').check()
    await capture('chapters','.visionJob')
    await click('Review estimate')
    await expect(drawer.locator('.visionQuote')).toContainText('3 pages')
    await expect(drawer.locator('.visionQuote')).toContainText('PDF pages: 1–3')
    await capture('quote','.visionQuote')
    await click('Back')
    const id=(await book.app.inject('/api/courses')).json()[0].id
    const url=`/api/courses/${id}/curriculum`
    const data=(await book.app.inject(url)).json()
    const file=data.files.find((f:{name:string})=>f.name==='Linear Algebra.pdf')
    const result=await book.app.inject({method:'POST',url,payload:{key:'book',revision:data.revision,changes:[{op:'add',title:'Subspaces',source:{file:file.id,stamp:file.stamp,from:2,to:3}}]}})
    expect(result.statusCode).toBe(200)
    await click('Course Map')
    await click('Edit course')
    await capture('outline','.courseGuide')
    await drawer.locator('.courseTopic > summary').filter({hasText:'Subspaces'}).click()
    await expect(drawer.locator('.courseEstimate').first()).toContainText('planned request')
    await capture('mapping','details[open].courseTopic .courseActionZone')
    const updated=(await book.app.inject(url)).json()
    const conflict=await book.app.inject({method:'POST',url,payload:{key:'scope',revision:updated.revision,changes:scopeConflict}})
    expect(conflict.statusCode).toBe(200)
    await click('Materials')
    await click('Course Map')
    await click('Sections')
    await capture('live-map','.mapHero')
    await click('Review scope · 1')
    await capture('live-scope','.prep')
    await click('Include')
    await expect(drawer.getByText('Chapter 3 Linear Maps',{exact:true})).toBeVisible()
    const existingSkill = await book.app.inject({
      method:'POST',
      url:'/api/targets',
      payload:{
        courseId:id,
        kind:'proof',
        title:'Prove a subspace criterion',
        action:'Check closure and the zero vector',
        countsWhen:'Justify all conditions without notes',
        sourceFileId:file.id,
        sourcePage:2,
      },
    })
    expect(existingSkill.statusCode,existingSkill.body).toBe(200)
    await click('Prepare skills')
    await drawer.getByRole('checkbox',{name:'Subspaces'}).check()
    await capture('live-choose','.prep')
    await click('Review estimate')
    await expect(drawer.getByText('Transcribe pages 2–3')).toBeVisible()
    await capture('live-quote','.prep')
    await click('Approve & start')
    await drawer.getByRole('button',{name:'Continue studying →'}).click()
    await expect(drawer.getByRole('button',{name:/Preparing skills/})).toBeVisible()
    await drawer.getByRole('button',{name:/Preparing skills/}).click()
    await expect(drawer.locator('.prepState .activitySpinner')).toBeVisible({timeout:7000})
    await expect(drawer.getByRole('region',{name:'Skill preparation trace'})).toBeVisible()
    await expect(drawer.locator('.prepTraceRow').filter({hasText:'Check selected pages'})).toHaveClass(/is-done/)
    await expect(drawer.locator('.prepTraceRow').filter({hasText:'Transcribe missing pages'})).toHaveClass(/is-running/)
    await expect(drawer.locator('.prepState strong')).toBeVisible()
    await expect(drawer.locator('.prepState p')).toContainText('Waiting for vision transcription')
    await expect(drawer.locator('.prepCounts')).toContainText('Pages transcribed: 0/2')
    await capture('live-activity','.prep')
    await click('Pause')
    await expect(drawer.getByText('Paused',{exact:true})).toBeVisible()
    await capture('live-paused','.prep')
    await click('Resume')
    await expect(drawer.getByText('Review suggested skills')).toBeVisible()
    await expect(drawer.getByRole('tablist',{name:'Filter suggested skills'})).toBeVisible()
    await expect(drawer.locator('.skillReviewBanner')).toContainText('Similar to existing skill')
    await capture('live-review-panel','.courseProposal')
    await capture('live-review-match','.skillReviewBanner')
    if (!(await drawer.locator('.prepSkill details').first().evaluate((d) => (d as HTMLDetailsElement).open)))
      await drawer.locator('.prepSkill summary').first().click()
    await capture('live-review','.prepSkill')
    await drawer.getByRole('button',{name:/Peek page/}).click()
    await expect(drawer.locator('.skillReviewPeek .skillReviewPeekBody')).toContainText('Diagonalization')
    await capture('live-review-peek','.skillReviewPeek')
    await click('Close preview')
    await drawer.getByLabel('Skill',{exact:true}).fill('Prove the subspace criterion')
    await click('Accept 1 skill')
    await expect(drawer.getByText('Prove the subspace criterion')).toBeVisible()
    await capture('live-saved','.mapSelected')
    await page.reload()
    await click('Courses')
    await drawer.locator('.mapSection').filter({hasText:'Subspaces'}).click()
    await drawer.locator('.mapDetail summary').filter({hasText:'Prove the subspace criterion'}).click()
    await click('Practice skill')
    await expect(drawer).toHaveCount(0)
  } finally {
    book.app.server.closeAllConnections()
    await book.app.close()
    rmSync(book.dir,{recursive:true,force:true})
  }
})

test('desktop surfaces', async ({ page, browser }) => {
  const { url, store, dir } = app
  await page.goto(url)
  const composer = page.getByLabel('Message tutor')
  await expect(composer).toBeEnabled()

  await shot(page, 'desktop/01-empty-chat')

  await send(page, 'Where should I start with limits?')
  await expect(page.getByText(/factor the numerator/)).toBeVisible()

  await page.getByTitle('Scratch chat (Ctrl+J)').click()
  await page.getByLabel('Scratch message').fill('Is compactness used in the finite-subcover step only?')
  await page.locator('.scratch').getByRole('button', { name: 'Send' }).click()
  await expect(page.locator('.scratch')).toContainText('A side note:')
  await shot(page, 'desktop/02-scratch')
  await page.getByText('Discard').click()

  await send(page, 'now show me an eigenvector visual')
  await expect(page.getByRole('slider').first()).toBeVisible()
  await expect(page.getByText(/stays parallel/)).toBeVisible()
  await shot(page, 'desktop/03-chat')
  for (const width of chatWidthVariants) {
    const style = await page.addStyleTag({content:`.column { max-width: ${width}px; }`})
    await shot(page, `desktop/03-chat-width-${width}`)
    await style.evaluate(element => element.parentNode?.removeChild(element))
  }

  await page.getByTitle('Toggle sidebar').click()
  await shot(page, 'desktop/04-sidebar-collapsed')
  await page.getByTitle('Toggle sidebar').click()

  await page.getByRole('button', { name: 'Session Plan', exact: true }).click()
  await expect(page.locator('#today-plan')).toBeVisible()
  await shot(page, 'desktop/05-session-plan')
  await page.locator('#today-plan').getByRole('button', { name: /^Edit / }).first().click()
  await shot(page, 'desktop/05b-session-plan-edit')
  await page.locator('#today-plan').getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'Session Plan', exact: true }).click()

  await page.locator('aside').getByRole('button', { name: 'Settings' }).click()
  for (const [id, label] of [
    ['connections', 'Connections'],
    ['tutor', 'Tutor'],
    ['models', 'Models'],
    ['appearance', 'Appearance'],
    ['data', 'Data'],
  ]) {
    await page.getByRole('tab', { name: label }).click()
    await expect(page.getByRole('tab', { name: label })).toHaveAttribute('aria-selected', 'true')
    await shot(page, `desktop/06-settings-${id}`)
  }
  await page.getByLabel('Close settings').click()

  // A real study card paused the main session and keeps the problem pinned.
  const workspace = (await (
    await fetch(`${url}/api/workspace`, { headers: { 'x-manta': '1' } })
  ).json()) as { active: { id: string; revision: number } }
  const created = await fetch(`${url}/api/blocks`, {
    method: 'POST',
    headers: { 'x-manta': '1', 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'lesson-compactness',
      title: 'Compactness',
      problem: 'Show that $[0,1]$ is compact from the open-cover definition.',
      cardBrief:
        'Objective: practice the open-cover definition end to end.\n\nStopping check: write a finite subcover with its covering sets named.',
      mode: 'learn',
      cardKind: 'lesson',
      parent: workspace.active.id,
      parentRevision: workspace.active.revision,
    }),
  })
  expect(created.status).toBe(200)
  await page.reload()
  const card = page.locator('.blockHeader').filter({ hasText: 'Compactness' })
  await expect(card).toContainText('Compactness')
  await expect(card).toContainText('open-cover definition')
  await expect(page.locator('.liveSession > button.selected')).toBeVisible()
  await shot(page,'desktop/06b-session-child')

  await send(page, 'Try an open cover of [0,1] I could inspect.')
  await expect(page.getByText(/name the finitely many sets/)).toBeVisible()
  await expect(page.getByText(/Write the finite subcover explicitly/)).toBeVisible()
  await shot(page, 'desktop/07-study-block')

  // Snapshots live only in this tab and are cleared by reload, so inspect first.
  await page.getByLabel('Context window').click()
  await expect(page.locator('.drawer')).toContainText('Window limit')
  await shot(page, 'desktop/08-context')
  await page.setViewportSize({width:390,height:780})
  await shot(page, 'mobile/06-context')
  await page.setViewportSize({width:1440,height:900})
  await closeDrawer(page)

  // Staged Supernote page: the composer tray and relay drawer both get content.
  mkdirSync(join(dir, 'files'), { recursive: true })
  writeFileSync(join(dir, 'files', 'notebook-page'), await notebookPage(browser))
  store.db.prepare("INSERT OR IGNORE INTO courses(id,title) VALUES('notebook-captures','Notebook captures')").run()
  store.db
    .prepare(
      "INSERT INTO files(id,courseId,name,kind,role,status,hash,storageKey,createdAt) VALUES('notebook-page','notebook-captures','Algebra II page 3 · MockExamQuestions-with-a-very-long-unbroken-name.note','image','material','ready','h','notebook-page',1)",
    )
    .run()
  store.db.prepare("INSERT INTO pages(fileId,number,text) VALUES('notebook-page',1,'')").run()
  const now = Date.now()
  store.db
    .prepare(
      `INSERT INTO relay_receipts(room,deliveryId,payloadType,fileId,state,targetBlockId,noteName,pageKey,pageNum,queuedMs,attempt,createdAt,updatedAt)
       VALUES('room','delivery-1','attach','notebook-page','staged','lesson-compactness','Algebra II','key-1',3,0,?,?,?)`,
    )
    .run(now - 4 * 60_000, now, now)
  await page.reload()
  await expect(page.getByLabel('Staged notebook pages')).toBeVisible()
  await shot(page, 'desktop/09-pages-tray')
  await page.getByRole('button', { name: 'Open Algebra II · p.3' }).click()
  const pageViewer = page.getByRole('dialog', { name: 'Algebra II' })
  await expect(pageViewer.locator('.notebookCanvas')).toBeVisible()
  await shot(page, 'desktop/09b-notebook-viewer')
  for (const theme of ['dracula', 'nord', 'gruvbox', 'manta']) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t
    }, theme)
    await shot(page, `viewer/notebook-viewer-${theme}`)
  }
  await page.keyboard.press('Escape')
  await expect(pageViewer).toHaveCount(0)
  await page.setViewportSize({ width: 1280, height: 720 })
  await shot(page, 'laptop/01-attached')
  await page.locator('.studyBriefDropdown summary').click()
  await shot(page, 'laptop/02-expanded-brief')
  await page.locator('.studyBriefDropdown summary').click()
  await page.setViewportSize({ width: 1440, height: 900 })

  await page.getByTitle('Notebook relay — status and controls').click()
  await expect(page.locator('.drawer')).toBeVisible()
  await expect(page.locator('.drawer')).toContainText('Received pages')
  await shot(page, 'desktop/10-relay')
  await closeDrawer(page)

  const navCourses = page.locator('aside').getByRole('button', { name: 'Courses' })
  await navCourses.click()
  await expect(page.getByLabel('Current course')).toContainText('Linear Algebra')
  await page.getByRole('button', { name: 'Progress', exact: true }).click()
  await expect(page.getByText(/Delayed exam coverage/).first()).toBeVisible()
  await shot(page, 'desktop/11-courses')
  const drawer=page.locator('.drawer')
  const tab=async(name:string)=>drawer.getByRole('button',{name,exact:true}).click()
  await tab('Messages')
  await expect(drawer.getByText(/MockExamQuestions/)).toBeVisible()
  await shot(page,'desktop/11-messages')
  const themes=async(view:string)=>{
    for(const theme of ['dracula','nord','gruvbox','manta']){
      await page.evaluate(t=>document.documentElement.dataset.theme=t,theme)
      await shot(page,`course/${view}-${theme}`)
      expect(await drawer.evaluate(d=>d.scrollWidth<=d.clientWidth+1)).toBe(true)
    }
  }
  await themes('messages')
  await tab('Course files')
  await drawer.getByLabel('Auto-accept paid vision on upload').uncheck()
  await drawer.locator('input[type=file]').first().setInputFiles({name:'Lecture scan with a long name.png',mimeType:'image/png',buffer:await notebookPage(browser)})
  const vision=drawer.getByRole('region',{name:'Vision transcription'})
  await vision.getByLabel('Vision model').selectOption('openai/gpt-4.1-mini')
  await tab('Review estimate')
  await expect(vision.getByText('Estimated cost')).toBeVisible()
  await expect(vision.getByText('Estimated time')).toBeVisible()
  await themes('vision-quote')
  await tab('Back')
  await expect(vision.getByText('0 of 1 pages transcribed')).toBeVisible()
  await tab('Review estimate')
  await tab('Start paid transcription')
  await expect(vision.getByRole('progressbar')).toBeVisible()
  await shot(page,'course/vision-running')
  await expect(vision.getByText('1 of 1 pages transcribed')).toBeVisible()
  await shot(page,'course/vision-complete')
  await drawer.getByRole('button',{name:'Delete',exact:true}).first().click()
  await tab('Brief')
  await drawer.getByLabel('Class notes').fill('Use the instructor’s notation for eigenspaces.')
  await tab('Build course')
  await expect(drawer.getByText('Suggested update')).toBeVisible()
  await shot(page,'desktop/11-proposal')
  await themes('proposal')
  await drawer.getByRole('button',{name:/linear-algebra-notes/}).first().click()
  await tab('Back to draft')
  await tab('Use suggested brief and style')
  await tab('Include date')
  await tab('Save course')
  await expect(drawer.getByText('Course saved')).toBeVisible()
  await tab('Calendar')
  await drawer.getByText(/2030-01-14 · Quiz/).click()
  await drawer.getByLabel('Assessment date').fill('2030-01-16')
  await tab('Save course')
  await expect(drawer.getByText('Course saved')).toBeVisible()
  await shot(page,'desktop/11-calendar')
  await themes('calendar')
  await tab('Materials')
  await tab('Brief')
  await expect(drawer.getByLabel('Course brief')).toHaveValue(/Eigenvalues/)
  await tab('Update course')
  await expect(drawer.getByText('Suggested update')).toBeVisible()
  await tab('Materials')
  await shot(page,'desktop/11-conversion')
  await tab('Overview')
  await expect(drawer.getByText(/Course boundaries unknown/)).toBeVisible()
  await themes('course-overview')
  await tab('Course Map')
  await tab('Edit course')
  await drawer.locator('.courseTopic > summary').first().click()
  await themes('course-curriculum')
  await page.setViewportSize({width:390,height:780})
  await shot(page,'mobile/10-curriculum')
  await page.setViewportSize({width:1440,height:900})
  await page.getByRole('button', { name: 'Progress', exact: true }).click()
  await expect(page.locator('.drawer')).toContainText('3 mapped skills')
  await shot(page, 'desktop/11-readiness')
  await themes('readiness-tiles')
  await page.setViewportSize({ width: 390, height: 780 })
  await shot(page, 'mobile/10-readiness')
  await page.setViewportSize({ width: 1440, height: 900 })
  await drawer.getByRole('button', { name: 'Theory', exact: true }).click()
  await expect(page.locator('.drawer')).toContainText('Showing 3 of 3 mapped skills')
  await shot(page, 'desktop/11-readiness-filter')
  await drawer.getByRole('button', { name: 'All', exact: true }).click()
  await drawer.getByRole('button', { name: 'Type Matrix', exact: true }).click()
  await expect(drawer.getByRole('table', { name: 'Type Matrix heatmap' })).toBeVisible()
  await shot(page, 'desktop/11-readiness-matrix')
  await themes('readiness-matrix')
  await drawer.getByRole('button', { name: 'Skill Tiles', exact: true }).click()
  // Display-only review states; keep the saved course intact for later shots.
  const {stale,collision}=skillReviewFixture
  await page.route('**/courses/*/curriculum',async route=>{
    const response=await route.fetch(), data=await response.json()
    const proposal={key:'review',section:stale.id,revision:data.revision,topics:[],skills:[collision],gaps:[],dispatches:1,ranges:[{from:7,to:7}]}
    await route.fulfill({response,json:{...data,proposal}})
  })
  await tab('Edit course')
  await expect(drawer.getByText(/already names a different check/)).toBeVisible()
  await themes('skill-collision')
  await page.unroute('**/courses/*/curriculum')
  await page.route('**/courses/*/readiness',async route=>{
    const response=await route.fetch(), data=await response.json()
    const gaps={...data.gaps,included:1,mapped:0,partial:1,sections:[stale]}
    await route.fulfill({response,json:{...data,total:0,gaps,sectionOptions:[{id:stale.id,label:stale.title}]}})
  })
  await tab('Progress')
  await tab('+ Add skill manually')
  await drawer.getByRole('combobox', { name: 'Existing section', exact: true }).selectOption(stale.id)
  await themes('manual-skill-section')
  await page.unroute('**/courses/*/readiness')
  await page.getByRole('button', { name: 'Materials' }).click()

  await page.getByRole('button', { name: /linear-algebra-notes\.txt/ }).click()
  await expect(page.locator('.drawer')).toContainText('eigenvalue')
  await shot(page, 'desktop/12-document')
  await page.setViewportSize({width:390,height:780})
  await shot(page,'mobile/09-document')
  await page.setViewportSize({width:1440,height:900})
  await closeDrawer(page)

  await page.getByTitle('Notebook preview').click()
  await page.locator('.drawer input[type=file]').first().setInputFiles(join(dir, 'files', 'notebook-page'))
  await expect(page.getByAltText('Notebook page')).toBeVisible()
  await shot(page, 'desktop/13-notebook')
  await closeDrawer(page)

  await send(page,'I needed a counterexample on the homework.')
  await expect(page.getByText(/Not tracked yet/)).toBeVisible()
  await themes('skill-offer')
  await page.getByRole('button',{name:'Link existing',exact:true}).click()
  await expect(page.getByLabel('Existing skill')).toBeVisible()
  await themes('skill-link')
  await page.getByRole('button',{name:'Add skill',exact:true}).click()
  await expect(page.getByText(/No retroactive credit/)).toBeVisible()
  await themes('skill-receipt')
  await composer.fill('Why does compactness need finite subcovers?')
  await page.getByText('Park question').click()
  await page.locator('aside').getByRole('button', { name: /Parked/ }).click()
  await expect(page.locator('.drawer')).toContainText('finite subcovers')
  await shot(page, 'desktop/14-parked')
  await closeDrawer(page)

  for (const theme of ['manta', 'dracula', 'nord', 'gruvbox']) {
    await page.evaluate((id) => localStorage.setItem('manta-theme', id), theme)
    await page.reload()
    await expect(page.locator('.blockHeader.studyRole')).toContainText('Compactness')
    await shot(page, `desktop/15-theme-${theme}`)
  }
})

test('mobile surfaces', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(app.url)
  await expect(page.getByLabel('Message tutor')).toBeEnabled()
  // The desktop run leaves the lesson open; capture it, then resume the main stream.
  await shot(page, 'mobile/01-study-block')
  const header = await page.locator('.studyRole').boundingBox()
  const footer = await page.locator('footer').boundingBox()
  expect(footer!.y - header!.y - header!.height).toBeGreaterThan(844 / 2)

  const nav = page.locator('aside')
  await page.getByTitle('Toggle sidebar').click()
  await expect(nav).toHaveClass(/mobile/)
  await nav.getByRole('button', { name: /Study session/ }).click()
  await page.keyboard.press('Escape')
  await expect(nav).not.toHaveClass(/mobile/)
  await expect(page.getByLabel('Message tutor')).toBeEnabled()
  await shot(page, 'mobile/02-chat')
  await expect(page.getByRole('button', { name: 'Ask about these values' })).toBeInViewport({ ratio: 1 })

  await page.getByRole('button', { name: 'Session Plan', exact: true }).click()
  await expect(page.locator('#today-plan')).toBeVisible()
  await shot(page, 'mobile/03-session-plan')
  await page.getByRole('button', { name: 'Session Plan', exact: true }).click()

  await page.getByTitle('Toggle sidebar').click()
  await expect(nav).toHaveClass(/mobile/)
  await shot(page, 'mobile/04-navigation')

  await nav.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('tab', { name: 'Connections' })).toBeVisible()
  await shot(page, 'mobile/05-settings')
})

test('session orchestration surfaces', async ({ page }) => {
  const orchestration = await fixture()
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(orchestration.url)
    await shot(page, 'session/01-briefing-hero')
    await page.setViewportSize({width:390,height:780})
    await shot(page, 'mobile/07-briefing')
    await page.setViewportSize({width:1440,height:900})
    await page.getByRole('group', { name: 'Session time' }).getByRole('button', { name: '45m' }).click()
    await page.getByRole('button',{name:'Discuss first'}).click()
    await expect(page.locator('.planningFocus')).toBeVisible()
    await page.getByLabel('Message tutor').fill('Can we prioritize algebra today?')
    await page.getByLabel('Message tutor').press('Enter')
    const compact=page.locator('.quickPlanning')
    await expect(compact).toBeVisible()
    await shot(page,'session/01b-compact')
    await compact.locator('summary').first().click()
    await shot(page,'session/01c-expanded')
    await compact.locator('summary').first().click()
    await page.getByRole('button', { name: 'Build plan & begin', exact: true }).click()
    const planWidget = page.getByRole('region', { name: 'Deep session briefing' })
    await expect(planWidget).toContainText('Diagnosis')
    await expect(page.getByRole('article', { name: 'Suggested tasks: 45-minute eigenvalues session' })).toBeVisible()
    await expect(planWidget.locator('details.briefingTrace')).not.toHaveAttribute('open', '')
    await planWidget.scrollIntoViewIfNeeded()
    await shot(page, 'session/02-plan-response')
    await planWidget.locator('details.briefingTrace > summary').click()
    await expect(planWidget).toContainText('Checking course & section coverage')
    await planWidget.scrollIntoViewIfNeeded()
    await shot(page, 'session/02b-plan-trace')
    for (const theme of ['dracula', 'nord', 'gruvbox']) {
      await page.evaluate((id) => localStorage.setItem('manta-theme', id), theme)
      await page.reload()
      await expect(planWidget).toContainText('Diagnosis')
      await planWidget.scrollIntoViewIfNeeded()
      await shot(page, `session/02-theme-${theme}`)
    }
    await page.evaluate(() => localStorage.setItem('manta-theme', 'manta'))
    await page.reload()
    await expect(planWidget).toContainText('Diagnosis')
    await planWidget.scrollIntoViewIfNeeded()

    await page.getByRole('article', { name: 'Suggested tasks: 45-minute eigenvalues session' }).getByRole('button',{name:/Add selected/}).click()
    await page.getByRole('button', { name: 'New session' }).click()
    const confirm = page.getByRole('alertdialog', { name: 'Start a new session?' })
    await expect(confirm).toBeVisible()
    await shot(page, 'session/02c-new-session-confirm')
    await confirm.getByRole('button', { name: 'End & start new' }).click()
    await expect(page.getByRole('region', { name: 'Start session briefing' })).toBeVisible()
    await page.getByRole('button', { name: 'Session Plan', exact: true }).click()
    await page.getByText('Unscheduled to-dos',{exact:false}).click()
    await expect(page.getByRole('button',{name:`Add to plan: ${archivedPlanFixtureTask}`})).toBeVisible()
    await shot(page,'session/03a-unscheduled-todos')
    await page.getByRole('button',{name:'Close Session Plan'}).click()
    await page.getByRole('button', { name: 'Past sessions', exact: true }).click()
    const closed = page.getByRole('dialog', { name: 'Past sessions', exact: true }).getByRole('button', { name: 'Open session: Eigenvalues Review' })
    await expect(closed).toBeVisible()
    await shot(page, 'session/03-closed-history')
    await closed.click()
    await expect(page.locator('.viewingHeader')).toContainText('Closed session (read-only)')
    await expect(page.getByRole('region', { name: 'Session summary' })).toContainText(
      'Start with a 5-minute eigenvalue definition check.',
    )
    await expect(page.getByRole('region',{name:'Session summary'}).getByText(archivedPlanFixtureTask,{exact:true})).toBeVisible()
    await shot(page, 'session/04-closed-session')

    await page.getByRole('button', { name: 'Memory', exact: true }).click()
    const panel = page.getByRole('dialog', { name: 'Study memory' })
    await expect(panel.getByRole('region', { name: 'Searchable past sessions' })).toContainText(
      'Eigenvalues Review',
    )
    await panel.getByRole('region', { name: 'Searchable past sessions' }).scrollIntoViewIfNeeded()
    await shot(page, 'session/05-memory-sessions')
    await page.setViewportSize({width:390,height:780})
    await panel.getByText('Add note').click()
    await panel.getByLabel('Study note').fill('Revisit eigenvalues before the next exam.')
    await panel.getByLabel('Inactive from (optional)').fill('2099-01-01')
    await shot(page, 'mobile/08-memory')
  } finally {
    orchestration.app.server.closeAllConnections()
    await orchestration.app.close()
    rmSync(orchestration.dir, { recursive: true, force: true })
  }
})

test('batched task change surfaces', async ({ page }) => {
  const batch = await fixture()
  try {
    const titles = [
      'Vector spaces and subspaces: one example and two nonexamples',
      'Groups: definition with examples and nonexamples',
      'Span and linear independence in R^3',
      'Real numbers and order: sup/inf proof practice',
      'Subgroups and cosets: subgroup test proof',
      'Bases and dimension: prove a set is a basis',
      'Sequences: epsilon-N limit proof, one concrete example first',
      "Lagrange's theorem: proof via cosets",
      'Linear maps and matrices: rank-nullity on a small example',
      'Determinants: multilinear expansion warmup',
      'Eigenvalues: diagonalizability criterion recall',
    ]
    for (const title of titles)
      await batch.app.inject({ method: 'POST', url: '/api/today', payload: { action: 'add', title } })
    const today = (await batch.app.inject({ method: 'GET', url: '/api/today' })).json()
    const ids = today.tasks
      .filter((task: { title: string }) => titles.includes(task.title))
      .map((task: { id: string }) => task.id)
    expect(ids).toHaveLength(titles.length)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(batch.url)
    await send(page, `remove tasks: ${ids.join(',')}`)
    const card = page.getByLabel('Suggested task changes')
    await expect(card).toBeVisible()
    await card.scrollIntoViewIfNeeded()
    await shot(page, 'batch/01-task-changes')
    await card.getByRole('checkbox', { name: `Remove task ${titles[1]}` }).uncheck()
    await expect(card.getByRole('checkbox', { name: 'Select All' })).not.toBeChecked()
    await shot(page, 'batch/02-task-changes-partial')
    await page.setViewportSize({ width: 390, height: 844 })
    await card.scrollIntoViewIfNeeded()
    await shot(page, 'batch/03-task-changes-mobile')
    await page.setViewportSize({ width: 1440, height: 900 })
    for (const theme of ['dracula', 'nord', 'gruvbox']) {
      await page.evaluate((id) => localStorage.setItem('manta-theme', id), theme)
      await page.reload()
      await expect(page.getByLabel('Suggested task changes')).toBeVisible()
      await page.getByLabel('Suggested task changes').scrollIntoViewIfNeeded()
      await shot(page, `batch/04-task-changes-${theme}`)
    }
  } finally {
    batch.app.server.closeAllConnections()
    await batch.app.close()
    rmSync(batch.dir, { recursive: true, force: true })
  }
})

test('study loop with independent drafts and an unfinished problem', async ({ page }) => {
  const loop = await fixture()
  try {
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto(loop.url)
    const composer = page.getByLabel('Message tutor')
    const action = (name: string) => page.getByRole('button', { name, exact: true })
    await send(page, 'Help me practice cancellation.')
    await expect(action('Start lesson')).toBeEnabled()
    await shot(page, 'loop/01-offer')
    await action('Start lesson').click()
    const pin = page.getByRole('region', { name: 'Current problem' })
    await expect(pin).toContainText('Factor')
    await shot(page, 'loop/02-start')
    await send(page, '(x-2)(x+2)')
    await expect(pin).toContainText('Evaluate')
    const draft = 'For x different from 2, I can cancel because…'
    await composer.fill(draft)
    await page.getByText('Draft saved').waitFor()
    await shot(page, 'loop/03-working')
    await action('Pause').click()
    await expect(composer).toHaveValue('')
    await composer.fill('What should I review tomorrow?')
    await page.getByText('Draft saved').waitFor()
    await shot(page, 'loop/04-paused')
    await page.reload()
    await action('Resume').click()
    await expect(composer).toHaveValue(draft)
    await page.setViewportSize({ width: 390, height: 780 })
    await shot(page, 'loop/05-resumed-phone')
    await expect(page.getByText('Correct. Now apply that factorization to the limit.')).toBeInViewport()
    await page.setViewportSize({ width: 1280, height: 720 })
    await action('Finish').click()
    await expect(action('Start problem')).toBeEnabled()
    await expect(composer).toHaveValue('What should I review tomorrow?')
    await shot(page, 'loop/06-debrief')
    await expect(action('Start problem')).toBeInViewport({ ratio: 1 })
    await action('Start problem').click()
    await expect(pin).toContainText('Evaluate')
    await shot(page, 'loop/07-cold-problem')
  } finally {
    loop.app.server.closeAllConnections()
    await loop.app.close()
    rmSync(loop.dir, { recursive: true, force: true })
  }
})
