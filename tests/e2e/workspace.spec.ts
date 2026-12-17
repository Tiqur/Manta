import { test, expect } from '@playwright/test'

test('course walkthrough: first visit and week six are interactive without API requests',async({page})=>{
  const calls:string[]=[]
  page.on('request',req=>{if(req.url().includes('/api/'))calls.push(req.url())})
  await page.goto('/?course-walkthrough')
  const click=(name:string)=>page.getByRole('button',{name,exact:true}).click()
  await click('Courses');await click('Use sample materials');await click('Build course')
  await page.locator('.courseTopic summary').first().click();await click('Exclude');await click('Accept outline')
  await expect(page.getByText(/6 included/)).toBeVisible()
  await click('Week six');await click('Tell Manta “We’re skipping chapter 6”')
  await click('Undo');await click('Start studying')
  await expect(page.getByLabel('Draft')).toHaveValue('Can I prove this by contradiction?')
  await page.setViewportSize({width:390,height:780});await click('Real Analysis II')
  await expect(page.locator('.drawer')).toContainText('recorded practice through 3')
  expect(await page.locator('.drawer').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
  await page.screenshot({path:'test-results/mp9a-week-six.png'})
  await click('Reset');await expect(page.getByText('Study stream')).toBeVisible()
  expect(calls).toEqual([])
})

test('preview, math, sidebar navigation and finish preserve the prior block', async ({ page }) => {
  await page.goto('/?demo')
  await expect(page.locator('article .katex').first()).toBeVisible()
  await page.getByRole('slider').fill('45')
  await expect(page.getByText('θ = 45°')).toBeVisible()
  await page.getByRole('button', { name: 'Hint', exact: true }).click()
  await expect(page.getByText(/Compare the two arrows/)).toBeVisible()
  await page.getByRole('button', { name: 'Finish' }).click()
  await page.locator('summary').first().click()
  await expect(page.getByText(/Compare the two arrows/)).toBeVisible()
  await expect(page.getByText(/Mastered/)).toHaveCount(0)
  await page.getByRole('button', { name: 'Null space & rank', exact: true }).click()
  await expect(page.locator('article')).toContainText('two pivots')
})

test('small screen: drawer, switching lessons and draft parking', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 })
  await page.goto('/?demo')
  await page.getByTitle('Toggle sidebar').click()
  await page.getByRole('button', { name: 'Determinants & cofactors' }).click()
  await expect(page.locator('article')).toContainText('second row')
  await page.getByLabel('Message tutor').fill('Why a sign change?')
  await page.getByText('Park question').click()
  await page.getByRole('button', { name: 'Why a sign change?' }).click()
  await expect(page.getByLabel('Message tutor')).toHaveValue('Why a sign change?')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

test('OpenRouter settings survive reload; scratch inherits problem but keeps private turns out of main context', async ({
  page,
}) => {
  const calls: { scratch: boolean; messages: { text: string }[] }[] = []
  await page.route(/\/api\/(scratch|demo)$/, async (route) => {
    const body = route.request().postDataJSON()
    calls.push(body)
    await route.fulfill({
      contentType: 'text/event-stream',
      body: 'data: {"text":"First "}\n\ndata: {"text":"step"}\n\ndata: {"done":true}\n\n',
    })
  })
  await page.goto('/?demo')
  await page.getByText('Settings').click()
  await page.getByRole('tab', { name: 'Tutor' }).click()
  const smooth = page.getByLabel('Smooth streamed replies')
  await expect(smooth).toBeChecked()
  expect(
    await smooth.evaluate((el) => {
      const label = el.closest('label')!
      return {
        display: getComputedStyle(label).display,
        appearance: getComputedStyle(el).appearance,
        width: getComputedStyle(el).width,
      }
    }),
  ).toEqual({ display: 'flex', appearance: 'none', width: '16px' })
  await smooth.uncheck()
  await page.getByRole('tab', { name: 'Connections' }).click()
  await page.getByLabel('OpenRouter API key').fill('fixture-not-real')
  await page.getByText('Save key').click()
  await expect(page.getByText('Configured', { exact: true })).toBeVisible()
  await page.reload()
  await page.getByText('Settings').click()
  await expect(page.getByText('Configured', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: 'Tutor' }).click()
  await expect(smooth).not.toBeChecked()
  await smooth.check()
  await page.keyboard.press('Escape')
  await page.getByTitle('Scratch chat (Ctrl+J)').click()
  await page.getByLabel('Scratch message').fill('private question')
  await page.getByLabel('Scratch message').press('Enter')
  await expect(page.locator('.scratch')).toContainText('First step')
  await page.getByText('Discard').click()
  await page.getByLabel('Message tutor').fill('main question')
  await page.getByLabel('Message tutor').press('Enter')
  await expect(page.locator('article')).toContainText('First step')
  expect(calls[0].scratch).toBe(true)
  expect(calls[0].messages[0].text).toContain('transformation')
  expect(JSON.stringify(calls[1])).not.toContain('private question')
  await page.getByLabel('Message tutor').fill('unfinished proof')
  await page.getByRole('button', { name: 'Hint', exact: true }).click()
  await expect(page.locator('article').getByText('First step')).toHaveCount(2)
  await expect(page.getByLabel('Message tutor')).toHaveValue('unfinished proof')
  expect(JSON.stringify(calls[2])).not.toContain('unfinished proof')
  await page.getByText('Settings').click()
  await page.getByText('Disconnect').click()
  await expect(page.getByLabel('OpenRouter API key')).toBeVisible()
})

test('auth endpoint does not return keys and rejects cross-origin writes', async ({ request }) => {
  const headers = { 'x-manta': '1' }
  const forbidden = await request.post('/api/key', {
    headers: { ...headers, origin: 'https://other.example' },
    data: { key: 'invalid' },
  })
  expect(forbidden.status()).toBe(403)
  const res = await request.get('/api/providers', { headers })
  expect((await res.json()).catalog['openai-codex'].models.length).toBeGreaterThan(0)
  expect(await res.text()).not.toContain('fixture-not-real')
})

test('Pi can begin and cancel ChatGPT browser login without a provider request', async ({
  request,
}) => {
  const headers = { 'x-manta': '1' }
  const start = await request.post('/api/login', { headers, data: {} })
  try {
    const url = new URL((await start.json()).url)
    expect(url.hostname).toBe('auth.openai.com')
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:1455/auth/callback')
  } finally {
    await request.post('/api/cancel', { headers, data: {} })
  }
  await expect
    .poll(async () => (await (await request.get('/api/providers', { headers })).json()).login)
    .toBe('idle')
})
