import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

// Run Vite, then node tests/responsive.browser.mjs. Uses installed Chrome and
// isolated HTTP fixtures; no account, backend, or external browser package needed.
const base = process.env.FORKOFF_TEST_URL ?? 'http://127.0.0.1:5186'
const port = Number(process.env.FORKOFF_RESPONSIVE_CDP_PORT ?? 9265)
const output = process.env.FORKOFF_RESPONSIVE_OUTPUT ?? await mkdtemp(path.join(tmpdir(), 'forkoff-responsive-'))
await mkdir(output, { recursive: true })
const profile = await mkdtemp(path.join(tmpdir(), 'forkoff-responsive-chrome-'))
const chrome = spawn(process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' })
const sizes = [
  [2560, 1440], [2560, 1080], [1920, 1080], [1440, 900], [1366, 768],
  [1280, 720], [1024, 768], [768, 1024], [430, 932], [390, 844],
  [375, 667], [320, 568], [844, 390],
]
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const pending = new Map(), errors = [], fixtureErrors = [], measurements = [], failures = [], joinRequests = []
let ws, sequence = 0, passed = 0, fixtureUser = null, joinSuccess = false, logoutRequests = 0

async function poll(fn, label) {
  for (let attempt = 0; attempt < 150; attempt++) { if (await fn()) return; await delay(60) }
  throw new Error(`Timed out: ${label}`)
}
function cdp(method, params = {}) {
  const id = ++sequence
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
}
async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
  return result.result.value
}
function pass(label) { passed++; console.log(`PASS ${label}`) }
async function check(expression, label) { assert.ok(await evaluate(expression), label); pass(label) }
async function settled() {
  await evaluate('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))')
}
async function viewport(width, height, scale = 1) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false })
  await settled()
}
async function navigate(url) {
  await cdp('Page.navigate', { url: `${base}${url}` })
  await poll(() => evaluate(`document.readyState === 'complete' && !!document.querySelector('main h1') && location.pathname === ${JSON.stringify(url)}`), url)
  await settled()
  await evaluate('Promise.all([...document.images].map(image => image.decode().catch(() => {})))')
  if (url === '/lobbies/join') await poll(() => evaluate('!document.querySelector("main button[type=submit]").disabled'), 'Join auth state resolved')
}
async function key(key, modifiers = 0) {
  const code = key === 'Tab' ? 9 : key === 'Escape' ? 27 : 13
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, modifiers, ...(key === 'Enter' ? { text: '\r' } : {}) })
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code, modifiers })
}
async function activate(selector) {
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`)
  await key('Enter')
  await settled()
}
async function visible(selector) {
  return evaluate(`!![...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')`)
}
async function openNavigation() {
  if (fixtureUser && !await visible('.app-header__menu-toggle')) await poll(() => visible('.app-header__account-toggle'), 'Restored account navigation')
  const toggle = await visible('.app-header__menu-toggle') ? '.app-header__menu-toggle' : await visible('.app-header__account-toggle') ? '.app-header__account-toggle' : null
  if (!toggle) return null
  if (await evaluate(`document.querySelector(${JSON.stringify(toggle)}).getAttribute('aria-expanded') !== 'true'`)) await activate(toggle)
  return { toggle, panel: toggle === '.app-header__menu-toggle' ? '.app-header__mobile-menu' : '.app-header__account-menu' }
}
async function activateHeader(label) {
  const find = () => evaluate(`(() => {
    document.querySelector('[data-responsive-header-control]')?.removeAttribute('data-responsive-header-control')
    const el = [...document.querySelectorAll('header a,header button')].find(el => el.getClientRects().length && el.textContent.trim().toLowerCase() === ${JSON.stringify(label.toLowerCase())})
    if (!el) return false
    el.dataset.responsiveHeaderControl = 'true'; return true
  })()`)
  if (!await find()) { await openNavigation(); await poll(find, `Visible header ${label}`) }
  await activate('[data-responsive-header-control]')
}
async function activateHeaderHref(href) {
  const found = await evaluate(`(() => {
    document.querySelector('[data-responsive-header-control]')?.removeAttribute('data-responsive-header-control')
    const el = [...document.querySelectorAll('header a')].find(el => el.getAttribute('href') === ${JSON.stringify(href)} && el.getClientRects().length)
    if (!el) return false
    el.dataset.responsiveHeaderControl = 'true'; return true
  })()`)
  assert.ok(found, `Visible navigation to ${href}`)
  await activate('[data-responsive-header-control]')
}
async function outsidePointer() {
  const point = await evaluate(`(() => { const r = document.querySelector('.app-header__brand').getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2} })()`)
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
  await settled()
  const closedOnPointerDown = await evaluate('!document.querySelector(".app-header__account-menu,.app-header__mobile-menu")')
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
  await settled()
  return closedOnPointerDown
}
async function fill(selector, value) {
  await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
}
async function intercept({ requestId, request }) {
  const url = new URL(request.url)
  let status = 200, result
  if (url.pathname === '/api/auth/session') result = { user: fixtureUser }
  else if (url.pathname === '/api/auth/logout') { fixtureUser = null; logoutRequests++; result = { ok: true } }
  else if (/\/api\/lobbies\/[^/]+\/join$/.test(url.pathname)) {
    joinRequests.push({ path: url.pathname, method: request.method, body: JSON.parse(request.postData ?? '{}') })
    status = joinSuccess ? 200 : 404
    result = joinSuccess ? { lobby: { id: '507f1f77bcf86cd799439016', name: 'Responsive dinner crew' } } : { message: 'That lobby code was not found. Ask your host for a new invitation.' }
  } else { status = 403; result = { message: 'This browser check uses an isolated fixture.' } }
  await cdp('Fetch.fulfillRequest', { requestId, responseCode: status, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(result)).toString('base64') })
}
async function screenshot(name, { preserveFocus = false, fullPage = false } = {}) {
  await evaluate(`${preserveFocus ? '' : 'document.activeElement?.blur();'} window.scrollTo(0, 0)`)
  await settled()
  const clip = fullPage ? await evaluate('({x:0,y:0,width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight,scale:1})') : undefined
  const result = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: fullPage, ...(clip ? { clip } : {}) })
  const target = path.join(output, `${name}.png`)
  await writeFile(target, Buffer.from(result.data, 'base64'))
  console.log(`SCREENSHOT ${target}`)
}

async function layout(label, { fit = false, dialog = false, panel = null } = {}) {
  // Open navigation intentionally overlays page content. Its controls are checked
  // separately; the closed-page checks still detect ordinary control overlaps.
  const selector = panel ? `${panel} a,${panel} button` : dialog ? 'dialog[open] button, dialog[open] a, dialog[open] input' : 'header a, header button, main button, main a, main input, main select, main textarea'
  const result = await evaluate(`(() => {
    const issues = []
    const controls = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .filter(el => el.getClientRects().length && !el.matches('.skip-link') && getComputedStyle(el).visibility !== 'hidden')
    if (document.documentElement.scrollWidth > innerWidth + 1) issues.push('Horizontal page overflow')
    for (const el of controls) {
      const r = el.getBoundingClientRect(), name = (el.textContent.trim() || el.getAttribute('aria-label') || el.name || el.id).slice(0, 90)
      if (r.left < -1 || r.right > innerWidth + 1) issues.push(name + ': outside viewport horizontally')
      if (r.width < 43.5 || r.height < 43.5) issues.push(name + ': target under 44px (' + r.width + 'x' + r.height + ')')
      // The image-only brand deliberately crops its transparent source canvas.
      if (!el.matches('input,select,textarea,.app-header__brand') && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) issues.push(name + ': text clipped')
      for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const p = parent.getBoundingClientRect(), s = getComputedStyle(parent)
        if (['clip','hidden','auto','scroll'].includes(s.overflowX) && (r.left < p.left - 1 || r.right > p.right + 1)) issues.push(name + ': horizontally clipped by ' + parent.className)
        if (['clip','hidden'].includes(s.overflowY) && (r.top < p.top - 1 || r.bottom > p.bottom + 1)) issues.push(name + ': vertically clipped by ' + parent.className)
      }
    }
    for (let i = 0; i < controls.length; i++) for (let j = i + 1; j < controls.length; j++) {
      const a = controls[i].getBoundingClientRect(), b = controls[j].getBoundingClientRect()
      if (Math.min(a.right,b.right) - Math.max(a.left,b.left) > 1 && Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > 1) issues.push('Overlapping controls: ' + controls[i].textContent.trim() + ' / ' + controls[j].textContent.trim())
    }
    for (const el of document.querySelectorAll('main h1, main h2, main p, main label')) {
      if (el.scrollWidth > el.clientWidth + 1) issues.push(el.tagName + ': text overflow')
    }
    const image = document.querySelector('.home-hero__illustration')
    let artwork = null
    if (image) {
      const r = image.getBoundingClientRect(), art = document.querySelector('.home-hero__artwork'), copy = document.querySelector('.home-hero__copy').getBoundingClientRect()
      const naturalRatio = image.naturalWidth / image.naturalHeight
      if (!image.complete || !image.naturalWidth || r.width < 1 || r.height < 1) issues.push('Home illustration is not loaded or visible')
      if (Math.abs(r.width / r.height - naturalRatio) > 0.01) issues.push('Home illustration loses its natural aspect ratio')
      if (r.left < -1 || r.right > innerWidth + 1) issues.push('Home illustration extends outside the viewport')
      if (r.bottom + scrollY > document.documentElement.scrollHeight + 1) issues.push('Home illustration bottom cannot be reached by scrolling')
      // The original source canvas has 294 transparent rows before the food.
      // Reclaiming that transparent headroom must not move visible food over copy.
      const visiblePaintTop = r.top + r.height * 294 / 724
      if (visiblePaintTop < copy.bottom - 1) issues.push('Home food illustration overlaps hero content')
      if (['absolute','fixed'].includes(getComputedStyle(image).position) || getComputedStyle(image).transform !== 'none') issues.push('Home illustration is removed from natural flow or transformed')
      if (getComputedStyle(image).maskImage !== 'none' || (art && getComputedStyle(art).maskImage !== 'none')) issues.push('Home illustration has a cropping mask')
      if (art) {
        const a = art.getBoundingClientRect()
        if (r.left < a.left-1 || r.right > a.right+1 || r.top < a.top-1 || r.bottom > a.bottom+1) issues.push('Home artwork container does not contain the full illustration')
      }
      for (let parent = image.parentElement; parent && parent !== document.documentElement; parent = parent.parentElement) {
        const p = parent.getBoundingClientRect(), s = getComputedStyle(parent)
        if (['clip','hidden','auto','scroll'].includes(s.overflowX) && (r.left < p.left-1 || r.right > p.right+1)) issues.push('Home illustration is horizontally clipped by ' + parent.className)
        if (['clip','hidden'].includes(s.overflowY) && (r.top < p.top-1 || r.bottom > p.bottom+1)) issues.push('Home illustration is vertically clipped by ' + parent.className)
      }
      artwork = {width:r.width,height:r.height,naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight,top:r.top+scrollY,visiblePaintTop:visiblePaintTop+scrollY,bottom:r.bottom+scrollY}
    }
    const actions = [...document.querySelectorAll('.home-hero__actions button, .join-lobby__form input, .join-lobby__form button[type=submit]')]
    const actionBottom = Math.max(0, ...actions.map(el => el.getBoundingClientRect().bottom + scrollY))
    if (${fit} && actionBottom > innerHeight + 1) issues.push('Primary controls require scrolling: bottom ' + actionBottom + ', viewport ' + innerHeight)
    return { issues, viewport: [innerWidth,innerHeight], document: [document.documentElement.scrollWidth,document.documentElement.scrollHeight], actionBottom, artwork, mainWidth: document.querySelector('main')?.getBoundingClientRect().width }
  })()`)
  measurements.push({ label, ...result })
  if (result.issues.length) { failures.push({ label, issues: result.issues }); console.error(`FAIL ${label}: ${result.issues.join('; ')}`) }
  else pass(label)
  return result
}

async function keyboardNavigation(label) {
  await evaluate(`window.responsiveTabStops = [...document.querySelectorAll('header a,header button,main a,main button,main input')].filter(el => !el.disabled && el.getClientRects().length); document.querySelector('.skip-link').focus(); true`)
  const count = await evaluate('window.responsiveTabStops.length')
  for (let i = 1; i < count; i++) {
    await key('Tab')
    assert.ok(await evaluate(`document.activeElement === window.responsiveTabStops[${i}] && document.activeElement.matches(':focus-visible') && getComputedStyle(document.activeElement).outlineStyle === 'solid'`), `${label}: Tab ${i} has visible focus`)
    assert.ok(await evaluate(`(() => { const el = document.activeElement, r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.left+r.width/2,r.top+r.height/2); return r.top >= -1 && r.bottom <= innerHeight + 1 && (hit === el || el.contains(hit)) })()`), `${label}: Tab ${i} scrolls into view unobscured`)
  }
  pass(`${label}: keyboard reaches every navigation and form control`)
}

async function navigationPanel(label, { toggle, panel }) {
  await check(`document.querySelector(${JSON.stringify(toggle)}).getAttribute('aria-expanded') === 'true' && document.querySelector(${JSON.stringify(panel)}).id === document.querySelector(${JSON.stringify(toggle)}).getAttribute('aria-controls')`, `${label}: disclosure exposes its controlled panel`)
  await layout(`${label}: open navigation`, { panel })
  await screenshot(`navigation-${label.replaceAll(/[^a-z0-9]+/gi, '-').toLowerCase()}`, { preserveFocus: true })
  // Reopen to exercise the component's own initial-focus behavior.
  if (await evaluate(`document.querySelector(${JSON.stringify(toggle)}).getAttribute('aria-expanded') === 'true'`)) await activate(toggle)
  await activate(toggle)
  // The panel is rendered anew when reopened; collect its current elements.
  const count = await evaluate(`window.responsivePanelStops = [...document.querySelectorAll(${JSON.stringify(panel + ' a,' + panel + ' button')})].filter(el => !el.disabled && el.getClientRects().length); window.responsivePanelStops.length`)
  assert.ok(count > 0, `${label}: panel has actions`)
  await check('document.activeElement === window.responsivePanelStops[0]', `${label}: initial option receives focus`)
  for (let i = 0; i < count; i++) {
    if (i) await key('Tab')
    await check(`document.activeElement === window.responsivePanelStops[${i}] && document.activeElement.matches(':focus-visible')`, `${label}: option ${i + 1} has visible keyboard focus`)
    await check(`(() => { const el=document.activeElement,r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return r.top>=-1&&r.bottom<=innerHeight+1&&(hit===el||el.contains(hit)) })()`, `${label}: option ${i + 1} scrolls into view unobscured`)
  }
  for (let i = count - 2; i >= 0; i--) {
    await key('Tab', 8)
    await check(`document.activeElement === window.responsivePanelStops[${i}] && document.activeElement.matches(':focus-visible')`, `${label}: Shift+Tab reaches option ${i + 1}`)
  }
  await key('Escape')
  await check(`!document.querySelector(${JSON.stringify(panel)}) && document.activeElement === document.querySelector(${JSON.stringify(toggle)}) && document.activeElement.getAttribute('aria-expanded') === 'false'`, `${label}: Escape closes and restores toggle focus`)
  await activate(toggle)
  assert.ok(await outsidePointer(), `${label}: outside pointerdown closes before link activation`)
  await check(`!document.querySelector(${JSON.stringify(panel)})`, `${label}: outside pointer closes navigation`)
  await activate(toggle)
  await evaluate('document.querySelector(".home-hero__actions button").focus()')
  await settled()
  await check(`!document.querySelector(${JSON.stringify(panel)}) && document.activeElement === document.querySelector('.home-hero__actions button')`, `${label}: outside focus closes without stealing focus`)
}

try {
  let targets
  await poll(async () => { try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); return targets.length > 0 } catch { return false } }, 'Chrome DevTools')
  ws = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  ws.onmessage = event => {
    const message = JSON.parse(event.data)
    if (message.id) {
      const request = pending.get(message.id); pending.delete(message.id)
      if (message.error) request.reject(new Error(JSON.stringify(message.error))); else request.resolve(message.result)
    } else if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails)
    else if (message.method === 'Fetch.requestPaused') void intercept(message.params).catch(error => fixtureErrors.push(error.message))
  }
  await cdp('Page.enable'); await cdp('Runtime.enable')
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] })

  for (const route of ['/', '/lobbies/join']) {
    const page = route === '/' ? 'home' : 'join'
    for (const [width, height] of sizes) {
      await viewport(width, height); await navigate(route)
      await layout(`${page} ${width}x${height}`, { fit: true })
      await screenshot(`${page}-${width}x${height}`)
      if (page === 'home' && [1920, 768, 390, 320, 844].includes(width)) await screenshot(`${page}-full-${width}x${height}`, { fullPage: true })
    }
    // Resize the same mounted screen through and between breakpoints, then back.
    const widths = Array.from({ length: 36 }, (_, i) => 320 + i * 37)
    for (const width of [...widths, ...widths.toReversed()]) {
      await viewport(width, 720); await evaluate('window.scrollTo(0,0)')
      await layout(`${page} continuous resize ${width}x720`, { fit: true })
    }
    // Browser zoom reflows the CSS viewport and increases raster density. CDP's
    // pageScaleFactor is pinch zoom and cannot test this. These dimensions and
    // scale factors reproduce browser-zoom reflow, not native browser UI zoom.
    for (const zoom of [1.25, 1.5, 2]) {
      await viewport(Math.floor(1440 / zoom), Math.floor(900 / zoom), zoom)
      await layout(`${page} browser-zoom reflow equivalent ${zoom * 100}%`)
      await keyboardNavigation(`${page} ${zoom * 100}% zoom reflow`)
      await screenshot(`${page}-zoom-${zoom * 100}`)
    }
  }

  for (const [width, height] of [[1440, 900], [768, 1024], [320, 568], [844, 390]]) {
    await viewport(width, height); await navigate('/')
    await keyboardNavigation(`Home ${width}x${height}`)
    await activateHeader('How it works')
    await poll(() => evaluate('!!document.querySelector("dialog[open]")'), 'How it works dialog')
    await layout(`How it works ${width}x${height}`, { dialog: true })
    await key('Escape')
    await check('!document.querySelector("dialog[open]")', `${width}px Escape closes How it works`)
    await check(`document.activeElement === ${width <= 960 ? "document.querySelector('.app-header__menu-toggle')" : "[...document.querySelectorAll('header button')].find(el => el.textContent.trim() === 'How it works')"}`, `${width}px How it works restores its persistent trigger focus`)
    await activate('.home-hero__actions button:last-child')
    await poll(() => evaluate('location.pathname === "/lobbies/join"'), 'Home join action navigates')
    await keyboardNavigation(`Join ${width}x${height}`)
    await activate('.join-lobby__form button[type=submit]')
    await check('document.activeElement.name === "code" && document.activeElement.getAttribute("aria-invalid") === "true"', `${width}px invalid Join focuses invitation code`)
    await layout(`Join validation ${width}x${height}`)
    await fill('input[name=code]', 'abc123'); await fill('input[name=displayName]', 'Responsive guest')
    await activate('.join-lobby__form button[type=submit]')
    await poll(() => evaluate('document.querySelector(".lobby-form-status")?.textContent.includes("not found")'), 'Join server feedback')
    await layout(`Join server error ${width}x${height}`)
  }
  assert.ok(joinRequests.every(request => request.method === 'POST' && request.path.endsWith('/ABC123/join') && request.body.displayName === 'Responsive guest'), 'Join preserves request contract and uppercase invitation code')
  pass('Join input, validation and server-error feedback preserve existing API contract')
  joinSuccess = true
  await activate('.join-lobby__form button[type=submit]')
  await poll(() => evaluate('location.pathname === "/lobbies/507f1f77bcf86cd799439016"'), 'Successful Join navigation')
  pass('Successful Join navigates to the returned lobby ID')

  fixtureUser = { id: '507f1f77bcf86cd799439011', username: 'AlexandriaWithALongerName', email: 'alex@example.test', role: 'admin' }
  for (const [width, height] of [[1440, 900], [768, 1024], [320, 568], [844, 390]]) {
    await viewport(width, height); await navigate('/lobbies/join')
    const navigation = await openNavigation()
    await poll(() => evaluate('document.querySelector("header").textContent.includes("Alexandria")'), 'Signed-in header')
    if (navigation) await key('Escape')
    await layout(`Signed-in admin Join ${width}x${height}`, { fit: height >= 568 })
    await check('!document.querySelector("input[name=displayName]") && document.querySelector("main button[type=submit]").textContent.trim() === "Join lobby" && document.querySelector("#join-backend-note").textContent.includes("account username")', `${width}px signed-in Join keeps account behavior`)
    await screenshot(`join-admin-${width}x${height}`)
  }
  await fill('input[name=code]', 'abc123')
  await activate('.join-lobby__form button[type=submit]')
  await poll(() => evaluate('location.pathname === "/lobbies/507f1f77bcf86cd799439016"'), 'Signed-in Join navigation')
  assert.deepEqual(joinRequests.at(-1).body, {}, 'Signed-in Join uses the existing account identity contract')
  pass('Signed-in Join submits without a guest display name')

  fixtureUser = { id: '507f1f77bcf86cd799439011', username: 'AlexandriaWithALongerName', email: 'alex@example.test', role: 'user' }
  await viewport(1440, 900); await navigate('/'); await openNavigation()
  await check('!!document.activeElement.closest(".app-header__account-menu")', 'Resize starts with keyboard focus inside the desktop account panel')
  await viewport(768, 1024)
  await poll(() => evaluate('!document.querySelector(".app-header__account-menu,.app-header__mobile-menu") && document.activeElement === document.querySelector(".app-header__menu-toggle")'), 'Desktop-to-tablet disclosure close and visible focus restoration')
  await check('!document.querySelector(".app-header__account-menu,.app-header__mobile-menu") && document.activeElement === document.querySelector(".app-header__menu-toggle")', 'Desktop-to-tablet resize closes account panel and preserves visible focus')
  await openNavigation()
  await check('!!document.activeElement.closest(".app-header__mobile-menu")', 'Resize starts with keyboard focus inside the mobile navigation panel')
  await viewport(1440, 900)
  await poll(() => evaluate('!document.querySelector(".app-header__account-menu,.app-header__mobile-menu") && document.activeElement === document.querySelector(".app-header__brand")'), 'Tablet-to-desktop disclosure close and visible focus restoration')
  await check('!document.querySelector(".app-header__account-menu,.app-header__mobile-menu") && document.activeElement === document.querySelector(".app-header__brand")', 'Tablet-to-desktop resize closes mobile menu and preserves visible focus')

  await evaluate(`[...document.querySelectorAll('.app-header__nav button')].find(el => el.textContent.trim() === 'How it works').focus(); true`)
  await check('document.activeElement.textContent.trim() === "How it works" && !document.querySelector(".app-header__account-menu,.app-header__mobile-menu")', 'Closed desktop navigation starts with How it works focused')
  await viewport(768, 1024)
  await poll(() => evaluate('document.activeElement === document.querySelector(".app-header__menu-toggle")'), 'Closed desktop navigation moves focus to the visible mobile toggle')
  await check('document.activeElement === document.querySelector(".app-header__menu-toggle") && !document.querySelector(".app-header__account-menu,.app-header__mobile-menu")', 'Desktop-to-tablet resize preserves focus when the closed navigation row disappears')

  await evaluate('document.querySelector(".app-header__join").focus(); true')
  await check('document.activeElement === document.querySelector(".app-header__join")', 'Closed mobile navigation starts with Join lobby focused')
  await viewport(1440, 900)
  await poll(() => evaluate('document.activeElement === document.querySelector(".app-header__brand")'), 'Closed mobile navigation moves focus to the visible desktop brand')
  await check('document.activeElement === document.querySelector(".app-header__brand") && !document.querySelector(".app-header__account-menu,.app-header__mobile-menu")', 'Tablet-to-desktop resize preserves focus when the mobile controls disappear')

  await evaluate('window.responsiveResizeControl = document.querySelector(".home-hero__actions button"); window.responsiveResizeControl.focus(); true')
  await viewport(768, 1024)
  await check('document.activeElement === window.responsiveResizeControl && !document.querySelector(".app-header__account-menu,.app-header__mobile-menu")', 'Desktop-to-tablet resize leaves the focused main action in place')
  await viewport(1440, 900)
  await check('document.activeElement === window.responsiveResizeControl && !document.querySelector(".app-header__account-menu,.app-header__mobile-menu")', 'Tablet-to-desktop resize leaves the focused main action in place')

  for (const role of ['guest', 'user', 'admin', 'partner']) {
    for (const [width, height] of [[1440, 900], [768, 1024], [390, 844], [320, 568], [844, 390]]) {
      fixtureUser = role === 'guest' ? null : { id: '507f1f77bcf86cd799439011', username: 'AlexandriaWithALongerName', email: 'alex@example.test', role }
      await viewport(width, height); await navigate('/')
      const label = `${role} ${width}x${height}`
      await layout(`${label}: closed navigation`, { fit: true })
      await screenshot(`home-${role}-${width}x${height}`)
      const navigation = await openNavigation()
      if (role !== 'guest') await poll(() => evaluate('document.querySelector("header").textContent.includes("Alexandria")'), `${label}: restored identity`)
      const scope = navigation?.panel ?? 'header'
      await check(`!![...document.querySelectorAll(${JSON.stringify(scope + ' a')})].find(el => el.getAttribute('href') === '/groups' && el.getClientRects().length)`, `${label}: Groups remains available`)
      await check(`!![...document.querySelectorAll(${JSON.stringify(scope + ' a')})].find(el => el.getAttribute('href') === ${JSON.stringify(role === 'guest' ? '/login' : '/saved')} && el.getClientRects().length)`, `${label}: ${role === 'guest' ? 'Log in' : 'Saved'} remains available`)
      await check(`!!document.querySelector('header a[href="/admin"]') === ${role === 'admin'} && !!document.querySelector('header a[href="/partners"]') === ${role === 'partner'}`, `${label}: navigation respects the account role`)
      if (navigation) await navigationPanel(label, navigation)

      if (navigation) await activate(navigation.toggle)
      await activateHeaderHref('/groups')
      await poll(() => evaluate('location.pathname === "/groups"'), `${label}: Groups navigation`)
      if (navigation) await check(`!document.querySelector(${JSON.stringify(navigation.panel)})`, `${label}: selection closes navigation`)
      if (navigation) {
        await openNavigation(); await evaluate('history.back()')
        await poll(() => evaluate('location.pathname === "/"'), `${label}: browser Back`)
        await check('!document.querySelector(".app-header__account-menu,.app-header__mobile-menu")', `${label}: browser Back closes navigation`)
      }
      if (role !== 'guest') {
        await navigate('/'); await openNavigation()
        await activateHeaderHref('/saved')
        await poll(() => evaluate('location.pathname === "/saved"'), `${label}: Saved navigation`)
        await check('!document.querySelector(".app-header__account-menu,.app-header__mobile-menu")', `${label}: Saved closes navigation`)
        if (role === 'admin' || role === 'partner') {
          await navigate('/')
          if (await visible('.app-header__menu-toggle')) await openNavigation()
          const destination = role === 'admin' ? '/admin' : '/partners'
          await activateHeaderHref(destination)
          await poll(() => evaluate(`location.pathname === ${JSON.stringify(destination)}`), `${label}: role destination`)
          await check('!document.querySelector(".app-header__account-menu,.app-header__mobile-menu")', `${label}: role selection closes navigation`)
        }
      }
    }
    if (role !== 'guest') {
      await navigate('/'); await openNavigation()
      const beforeLogout = logoutRequests
      await activateHeader('Log out')
      await poll(() => evaluate('location.pathname === "/" && !document.querySelector(".app-header__account-toggle")'), `${role}: logged out`)
      await openNavigation()
      await check('!![...document.querySelectorAll("header a")].find(el => el.getAttribute("href") === "/login" && el.getClientRects().length)', `${role}: Log out restores guest navigation`)
      assert.equal(logoutRequests, beforeLogout + 1, `${role}: Log out submits once`)
      await key('Escape')
    }
  }
  assert.deepEqual(errors, [], 'No browser runtime exceptions')
  assert.deepEqual(fixtureErrors, [], 'No fixture interception failures')
  assert.deepEqual(failures, [], 'All responsive layout checks pass')
  console.log(`COMPLETE ${passed} responsive checks passed`)
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify({ base, passed, failures, errors, fixtureErrors, measurements, zoomMethod: 'Browser zoom reflow equivalent: CSS viewport 1440x900 divided by 1.25, 1.5 and 2 with matching deviceScaleFactor. Native browser zoom is checked separately in responsiveZoom.browser.mjs.' }, null, 2))
  console.log(`REPORT ${path.join(output, 'report.json')}`)
  if (ws?.readyState === 1) { await cdp('Browser.close').catch(() => {}); ws.close() }
  chrome.kill()
}
