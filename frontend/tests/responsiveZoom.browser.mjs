import { spawn } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

// Run Vite, then node tests/responsiveZoom.browser.mjs. Uses installed Chrome.
// Changes native browser zoom through Chrome settings; no viewport emulation.
const base = process.env.FORKOFF_TEST_URL ?? 'http://127.0.0.1:5186'
const output = await mkdtemp(path.join(tmpdir(), 'forkoff-native-zoom-'))
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const results = []
let baselineWidth
for (const [index, zoom] of [1, 1.25, 1.5, 2].entries()) {
  const profile = await mkdtemp(path.join(tmpdir(), 'forkoff-zoom-profile-'))
  const port = Number(process.env.FORKOFF_RESPONSIVE_ZOOM_CDP_PORT ?? 9280) + index
  const chrome = spawn(process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--force-device-scale-factor=1', '--window-size=1440,900',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' })
  let ws, sequence = 0
  const pending = new Map()
  function cdp(method, params = {}) {
    const id = ++sequence
    return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
  }
  async function evaluate(expression) {
    const response = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails))
    return response.result.value
  }
  async function poll(fn, label) {
    for (let attempt = 0; attempt < 150; attempt++) { if (await fn()) return; await delay(60) }
    throw new Error(`Timed out: ${label}`)
  }
  async function key(key) {
    const code = key === 'Tab' ? 9 : key === 'Escape' ? 27 : 13
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, ...(key === 'Enter' ? { text: '\r' } : {}) })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code })
  }
  try {
    let targets
    await poll(async () => { try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); return targets.length > 0 } catch { return false } }, 'Chrome debugger')
    ws = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    ws.onmessage = event => {
      const message = JSON.parse(event.data)
      if (!message.id) return
      const request = pending.get(message.id); pending.delete(message.id)
      if (message.error) request.reject(new Error(JSON.stringify(message.error))); else request.resolve(message.result)
    }
    await cdp('Page.enable'); await cdp('Runtime.enable')
    await cdp('Page.navigate', { url: 'chrome://settings/appearance' })
    await poll(() => evaluate('typeof chrome !== "undefined" && !!chrome.settingsPrivate && typeof chrome.settingsPrivate.setDefaultZoom === "function"'), 'Chrome settingsPrivate zoom API')
    const beforeZoom = await evaluate('new Promise(resolve => chrome.settingsPrivate.getDefaultZoom(resolve))')
    await evaluate(`chrome.settingsPrivate.setDefaultZoom(${zoom}); true`)
    await poll(() => evaluate(`new Promise(resolve => chrome.settingsPrivate.getDefaultZoom(value => resolve(Math.abs(value - ${zoom}) < 0.001)))`), `Native Chrome default zoom ${zoom}`)
    const afterZoom = await evaluate('new Promise(resolve => chrome.settingsPrivate.getDefaultZoom(resolve))')
    console.log(`NATIVE_ZOOM_SETTING ${JSON.stringify({ zoom, beforeZoom, afterZoom })}`)
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const realFetch = window.fetch.bind(window)
      window.fetch = (input, options) => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.href)
        if (url.pathname === '/api/auth/session') return Promise.resolve(new Response(JSON.stringify({ user: null }), { headers: { 'Content-Type': 'application/json' } }))
        return realFetch(input, options)
      }
    })()` })
    for (const route of ['/', '/lobbies/join']) {
      await cdp('Page.navigate', { url: base + route })
      await poll(() => evaluate(`document.readyState === 'complete' && !!document.querySelector('main h1') && location.pathname === ${JSON.stringify(route)}`), route)
      await evaluate('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))')
      await evaluate('Promise.all([...document.images].map(image => image.decode().catch(() => {})))')
      await delay(120)
      const metrics = await evaluate(`(() => {
        const issues = [], controls = [...document.querySelectorAll('header a, header button, main a, main button, main input')].filter(el => el.getClientRects().length && !el.matches('.skip-link'))
        if (document.documentElement.scrollWidth > innerWidth + 1) issues.push('Horizontal document overflow')
        for (const el of controls) {
          const r = el.getBoundingClientRect(), name = el.textContent.trim() || el.name || el.className
          if (r.left < -1 || r.right > innerWidth + 1) issues.push(name + ': outside viewport horizontally')
          if (r.width < 43.5 || r.height < 43.5) issues.push(name + ': target smaller than 44 CSS px')
          if (!el.matches('input,.app-header__brand') && (el.scrollWidth > el.clientWidth+1 || el.scrollHeight > el.clientHeight+1)) issues.push(name + ': text clipped')
          for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
            const p = parent.getBoundingClientRect(), style = getComputedStyle(parent)
            if (['clip','hidden','auto','scroll'].includes(style.overflowX) && (r.left < p.left-1 || r.right > p.right+1)) issues.push(name + ': horizontally clipped by ' + parent.className)
            if (['clip','hidden'].includes(style.overflowY) && (r.top < p.top-1 || r.bottom > p.bottom+1)) issues.push(name + ': vertically clipped by ' + parent.className)
          }
        }
        for (let i = 0; i < controls.length; i++) for (let j = i+1; j < controls.length; j++) {
          const a = controls[i].getBoundingClientRect(), b = controls[j].getBoundingClientRect()
          if (Math.min(a.right,b.right)-Math.max(a.left,b.left)>1 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1) issues.push('Overlapping controls')
        }
        const image = document.querySelector('.home-hero__illustration')
        let artwork = null
        if (image) {
          const r = image.getBoundingClientRect(), art = document.querySelector('.home-hero__artwork'), copy = document.querySelector('.home-hero__copy').getBoundingClientRect(), style = getComputedStyle(image)
          if (!image.complete || !image.naturalWidth || r.width < 1 || r.height < 1) issues.push('Home artwork is missing')
          if (Math.abs(r.width/r.height-image.naturalWidth/image.naturalHeight) > 0.01) issues.push('Home artwork loses its natural aspect ratio')
          if (r.left < -1 || r.right > innerWidth+1) issues.push('Home artwork exceeds viewport width')
          if (r.bottom+scrollY > document.documentElement.scrollHeight+1) issues.push('Home artwork bottom is not reachable by scrolling')
          if (r.top+r.height*294/724 < copy.bottom-1) issues.push('Visible food overlaps hero content')
          if (style.maskImage !== 'none' || (art && getComputedStyle(art).maskImage !== 'none')) issues.push('Home artwork has a mask')
          if (['absolute','fixed'].includes(style.position) || style.transform !== 'none') issues.push('Home artwork is removed from natural flow or transformed')
          if (art) {
            const a = art.getBoundingClientRect()
            if (r.left<a.left-1 || r.right>a.right+1 || r.top<a.top-1 || r.bottom>a.bottom+1) issues.push('Home artwork wrapper does not contain the full illustration')
          }
          for (let parent=image.parentElement; parent && parent!==document.documentElement; parent=parent.parentElement) {
            const p=parent.getBoundingClientRect(), s=getComputedStyle(parent)
            if (['clip','hidden','auto','scroll'].includes(s.overflowX) && (r.left<p.left-1 || r.right>p.right+1)) issues.push('Home artwork is horizontally clipped')
            if (['clip','hidden'].includes(s.overflowY) && (r.top<p.top-1 || r.bottom>p.bottom+1)) issues.push('Home artwork is vertically clipped')
          }
          artwork={width:r.width,height:r.height,naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight}
        }
        return { issues, artwork, innerWidth,innerHeight,outerWidth,outerHeight,devicePixelRatio, visualScale:visualViewport.scale, scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight }
      })()`)
      if (zoom === 1 && route === '/') baselineWidth = metrics.innerWidth
      const actual = Math.abs(metrics.devicePixelRatio - zoom) < 0.02 && Math.abs(metrics.innerWidth * zoom - baselineWidth) < 3
      results.push({ zoom, route, nativeZoomEffective: actual, baselineWidth, beforeZoom, afterZoom, ...metrics })
      console.log(JSON.stringify(results.at(-1)))
      const screenshot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
      const filename = path.join(output, `${route === '/' ? 'home' : 'join'}-native-${zoom*100}.png`)
      await writeFile(filename, Buffer.from(screenshot.data,'base64'))
      console.log(`SCREENSHOT ${filename}`)
      // Keyboard Tab must scroll each required control into the visible viewport.
      await evaluate(`window.zoomTabStops = [...document.querySelectorAll('header a,header button,main a,main button,main input')].filter(el => !el.disabled && el.getClientRects().length); document.querySelector('.skip-link').focus(); true`)
      const count = await evaluate('window.zoomTabStops.length')
      for (let i=1; i<count; i++) {
        await key('Tab')
        assert.ok(await evaluate(`document.activeElement === window.zoomTabStops[${i}] && document.activeElement.matches(':focus-visible')`), `Native${zoom*100}% ${route} Tab${i} focus`)
        assert.ok(await evaluate(`(() => { const el=document.activeElement,r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2); return r.top>=-1 && r.bottom<=innerHeight+1 && (hit===el||el.contains(hit)) })()`), `Native${zoom*100}% ${route} Tab${i} visible`)
      }
      if (await evaluate('!!document.querySelector(".app-header__menu-toggle")?.getClientRects().length')) {
        await evaluate('document.querySelector(".app-header__menu-toggle").focus()')
        await key('Enter')
        await poll(() => evaluate('document.querySelector(".app-header__menu-toggle").getAttribute("aria-expanded") === "true" && !!document.querySelector(".app-header__mobile-menu")'), 'Native zoom navigation opens')
        const menuIssues = await evaluate(`(() => {
          const issues=[],controls=[...document.querySelectorAll('.app-header__mobile-menu a,.app-header__mobile-menu button')].filter(el=>el.getClientRects().length)
          for (const el of controls) {
            const r=el.getBoundingClientRect()
            if(r.left < -1 || r.right>innerWidth+1) issues.push('Navigation control outside viewport')
            if(r.width<43.5 || r.height<43.5) issues.push('Navigation target under44px')
            if(el.scrollWidth>el.clientWidth+1 || el.scrollHeight>el.clientHeight+1) issues.push('Navigation text clipped')
          }
          window.zoomMenuStops=controls
          return issues
        })()`)
        assert.deepEqual(menuIssues, [], `Native ${zoom*100}% navigation layout`)
        const menuCount = await evaluate('window.zoomMenuStops.length')
        assert.ok(menuCount > 0, 'Native zoom navigation has options')
        for (let i=0; i<menuCount; i++) {
          if (i) await key('Tab')
          assert.ok(await evaluate(`document.activeElement === window.zoomMenuStops[${i}] && document.activeElement.matches(':focus-visible')`), `Native ${zoom*100}% menu option${i} focus`)
          assert.ok(await evaluate(`(() => { const el=document.activeElement,r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return r.top>=-1&&r.bottom<=innerHeight+1&&(hit===el||el.contains(hit)) })()`), `Native ${zoom*100}% menu option${i} visible`)
        }
        await key('Escape')
        assert.ok(await evaluate('!document.querySelector(".app-header__mobile-menu") && document.activeElement === document.querySelector(".app-header__menu-toggle") && document.activeElement.getAttribute("aria-expanded") === "false"'), `Native ${zoom*100}% Escape closes menu and restores focus`)
        results.at(-1).navigationChecked = true
      }
    }
  } finally {
    await writeFile(path.join(output,'report.json'),JSON.stringify({base,results},null,2))
    console.log(`REPORT ${path.join(output,'report.json')}`)
    if(ws?.readyState===1){await cdp('Browser.close').catch(()=>{});ws.close()}
    chrome.kill()
  }
}
assert.ok(results.every(result => result.nativeZoomEffective),'Native Chrome zoom must be confirmed by CSS viewport and devicePixelRatio')
assert.ok(results.every(result => !result.issues.length),'Native zoom layouts must have no overflow, overlap, clipping, or small controls')
console.log('COMPLETE native 100/125/150/200% browser zoom and keyboard navigation pass')
