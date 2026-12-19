import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { deflateRawSync } from 'node:zlib'
import axe from 'axe-core'
import { chromium } from 'playwright-core'

async function startApp(t) {
  const next = createRequire(import.meta.url).resolve('next/dist/bin/next')
  const child = spawn(process.execPath, [next, 'start', '-H', '127.0.0.1', '-p', '0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'ci-placeholder-anon-key',
    },
  })
  t.after(async () => {
    if (child.exitCode === null && child.kill()) await once(child, 'exit')
  })
  let origin
  for await (const line of createInterface({ input: child.stdout })) {
    origin ??= line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if (origin && line.includes('Ready')) return origin
  }
  throw new Error('The production build did not start')
}

async function checkLongRegister(page, origin) {
  const students = { u: {}, d: [] }
  const enrollments = { u: {}, d: [] }
  for (let i = 0; i < 75; i++) {
    const id = 'extra-' + i
    students.u[id] = { id, full_name: 'Zoe ' + i, is_active: true }
    enrollments.u[id] = { id, student_id: id, class_id: 'de000002-0000-4000-8000-000000000001', is_active: true }
  }
  const journal = JSON.stringify({ v: 1, t: { students, enrollments } })
  await page.context().addCookies([{
    url: origin, name: 'tava_demo_state.0', value: deflateRawSync(journal).toString('base64url'),
  }])
  await page.addInitScript(() => {
    // A rapid jump can queue an exit and a re-entry for the same button in one frame.
    window.IntersectionObserver = class extends IntersectionObserver {
      constructor(callback, options) {
        super((entries, observer) => {
          const last = entries.at(-1)
          if (last.target.tagName === 'BUTTON' && last.isIntersecting) {
            callback([{ target: last.target, isIntersecting: false }, last], observer)
          } else callback(entries, observer)
        }, options)
      }
    }
  })
  await page.goto(origin + '/mobile/sign-in')
  const list = page.getByRole('list', { name: 'Students' })
  const rows = list.getByRole('listitem')
  const total = Number(await rows.first().getAttribute('aria-setsize'))
  assert.ok(total > 75)
  assert.ok(await rows.count() < total)
  const input = page.getByRole('textbox', { name: 'Find a student' })
  await input.fill('Zoe 74')
  await list.getByText('Zoe 74', { exact: true }).waitFor()
  await input.clear()
  await page.getByRole('button', { name: `Show all ${total} students` }).scrollIntoViewIfNeeded()
  await rows.nth(total - 1).waitFor()
  assert.equal(await rows.count(), total)
}

async function checkStudentExport(page, origin) {
  const id = 'de000003-0000-4000-8000-000000000001'
  const url = origin + '/students/' + id
  await page.goto(url)
  const button = page.getByRole('button', { name: 'Export student data (JSON)' })
  await page.route(url, route => route.abort(), { times: 1 })
  await button.click()
  const error = page.getByRole('alert').filter({ hasText: 'Export failed.' })
  await error.waitFor()
  assert.ok(await button.isEnabled())

  const [file] = await Promise.all([page.waitForEvent('download'), button.click()])
  const data = JSON.parse(await readFile(await file.path(), 'utf8'))
  assert.equal(data.student.id, id)
  assert.equal(await error.count(), 0)
}

async function checkImport(page, origin) {
  await page.goto(origin + '/students/import')
  const requests = []
  const recordImport = request => {
    if (new URL(request.url()).pathname === '/students/import') requests.push(request.method())
  }
  page.on('request', recordImport)
  const csv = page.getByLabel('CSV rows')
  const consent = page.getByRole('checkbox')
  await csv.fill('Sample New\nSample Correction,2014-02-30,"North, East",P6,"Two\nlines"')
  await consent.check()
  await page.getByRole('button', { name: 'Import 2 students' }).click()
  const result = page.getByText('Imported 1 student.', { exact: true })
  await result.waitFor()
  await checkPage(page, 'Import students')
  assert.ok(await result.evaluate(el => document.activeElement.contains(el) && document.activeElement !== document.body))
  assert.equal(await csv.evaluate(el => el.readOnly), true)
  await page.getByRole('button', { name: 'Edit 1 skipped row' }).press('Enter')
  assert.ok(await csv.evaluate(el => el === document.activeElement))
  assert.equal(await csv.inputValue(), 'full_name,date_of_birth,school,year_of_study,notes\nSample Correction,2014-02-30,"North, East",P6,"Two\nlines"')
  const submit = page.getByRole('button', { name: 'Import 1 student' })
  assert.ok(await submit.isDisabled())
  await csv.fill((await csv.inputValue()).replace('2014-02-30', '2014-02-28'))
  await consent.check()
  await submit.click()
  await result.waitFor()
  await page.getByRole('link', { name: 'View student list' }).click()
  await page.getByRole('searchbox').fill('Sample')
  for (const name of ['Sample New', 'Sample Correction']) {
    await page.getByText(name, { exact: true }).waitFor()
  }
  page.off('request', recordImport)
  assert.deepEqual(requests, ['POST', 'POST'])
}

async function checkPage(page, title) {
  await page.waitForFunction(expected => document.title === expected, title + ' · TAVA Attendance')
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  assert.equal(await page.evaluate(() => {
    const root = document.documentElement
    return root.scrollWidth - root.clientWidth
  }), 0, 'The document scrolls horizontally')

  if (!await page.evaluate(() => !!window.axe)) await page.addScriptTag({ content: axe.source })
  const issues = await page.evaluate(async () => {
    const { violations } = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      resultTypes: ['violations'],
    })
    return violations.map(v => [v.id, v.nodes.map(n => n.target)])
  })
  assert.deepEqual(issues, [])
}

async function checkScriptSize(page, t) {
  const { pathname, sizes } = await page.evaluate(() => ({
    pathname: location.pathname,
    sizes: performance.getEntriesByType('resource')
      .filter(entry => /\.m?js$/i.test(new URL(entry.name).pathname))
      .map(entry => entry.encodedBodySize),
  }))
  assert.ok(sizes.length && sizes.every(size => size > 0), `Missing script sizes on ${pathname}`)
  const bytes = sizes.reduce((total, size) => total + size, 0)
  t.diagnostic(`${pathname} loaded ${bytes} compressed JavaScript bytes`)
  // Half the previous median cold script payload across these seven routes.
  assert.ok(bytes <= 174 * 1024, `${pathname} loaded ${bytes} bytes of scripts (limit 174 KiB)`)
}

test('the production build includes the feature controls and data export', async () => {
  const routes = Object.values(JSON.parse(await readFile('.next/app-path-routes-manifest.json', 'utf8')))
  for (const path of ['/feature-flags', '/api/export']) assert.ok(routes.includes(path), path)
})

test('the built app works with a keyboard and a narrow screen using only demo data', { timeout: 90_000 }, async t => {
  const origin = await startApp(t)
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 320, height: 568 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  const errors = []
  const button = name => page.getByRole('button', { name, exact: true })
  const heading = name => page.getByRole('heading', { name, exact: true })
  const link = name => page.getByRole('link', { name, exact: true })
  page.setDefaultTimeout(10_000)
  page.on('pageerror', error => errors.push(error.name))
  page.on('response', response => {
    if (response.status() >= 400) errors.push(response.status())
  })
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    errors.push('External network request')
    return route.abort()
  })

  await page.goto(origin + '/login')
  await checkPage(page, 'Sign in')
  await checkScriptSize(page, t)
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some(e => /arrival.*\.avif/.test(e.name))), false)
  const email = page.getByRole('textbox', { name: 'Email address' })
  await email.fill('volunteer@example.invalid')
  await page.setViewportSize({ width: 568, height: 320 })
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
  await checkPage(page, 'Sign in')
  await page.evaluate(() => { document.documentElement.style.removeProperty('font-size') })
  await page.setViewportSize({ width: 320, height: 568 })
  assert.equal(await email.inputValue(), 'volunteer@example.invalid')
  await button('Show password').press('Enter')
  assert.equal(await page.locator('#password').getAttribute('type'), 'text')
  await button('Try the demo').press('Enter')
  await heading('Student arrivals').waitFor()
  await checkPage(page, 'Today')

  const note = button('Add note for P5 English')
  await note.press('Enter')
  const field = page.getByRole('textbox', { name: /Session note/ })
  await field.fill('Meet by the library')
  await button('Cancel').press('Enter')
  await note.waitFor()
  assert.ok(await note.evaluate(e => e === document.activeElement))
  await note.press('Enter')
  assert.equal(await field.inputValue(), '')
  await field.fill('Meet by the library')
  await button('Save note').click()
  await page.getByText('Meet by the library', { exact: true }).waitFor()

  await button('Open menu').click()
  const drawer = page.getByRole('dialog', { name: 'Navigation' })
  await drawer.waitFor()
  await page.keyboard.press('Escape')
  await drawer.waitFor({ state: 'hidden' })
  await button('Open menu').click()
  await drawer.getByRole('link', { name: 'Overview' }).click()
  await heading('Overview').waitFor()
  await drawer.waitFor({ state: 'hidden' })
  await page.getByRole('searchbox').fill('nick chan')
  await page.getByText('1 student', { exact: true }).waitFor()
  await checkPage(page, 'Overview')

  await page.setViewportSize({ width: 1280, height: 800 })
  await link('Today').click()
  await page.getByText('Meet by the library', { exact: true }).waitFor()
  await page.getByRole('link', { name: /^P5 English/ }).click()
  await heading('Class register').waitFor()
  await button('Mark Nick Chan Present').click()
  await button('Clear Present for Nick Chan').waitFor()
  await page.getByRole('button', { name: /^Mark remaining absent/ }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await button('Mark Ryan Teo Absent').waitFor()
  await checkPage(page, 'Class register')
  await page.reload()
  await button('Clear Present for Nick Chan').click()
  await button('Mark Nick Chan Present').waitFor()

  await checkStudentExport(page, origin)
  await checkImport(page, origin)
  // Playwright's request routing disables the HTTP cache for these direct visits.
  for (const path of ['/', '/students', '/overview', '/analytics', '/mobile/classes', '/mobile/sign-in']) {
    const response = await page.goto(origin + path)
    assert.equal(response.status(), 200)
    assert.equal(page.url(), origin + path)
    await checkScriptSize(page, t)
  }
  await checkLongRegister(page, origin)
  await button('Sign out').click()
  await page.waitForURL(origin + '/login')
  assert.equal((await page.context().cookies()).some(c => c.name.startsWith('tava_demo')), false)
  await page.goto(origin + '/overview')
  await page.waitForURL(origin + '/login')
  assert.deepEqual(errors, [])
})
