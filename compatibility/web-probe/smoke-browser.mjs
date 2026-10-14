// Fresh browser boot observer; generated public namespaces only; no domain writes.
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const directory = dirname(fileURLToPath(import.meta.url)), hash = value => createHash('sha256').update(value).digest('hex')
const flags = process.argv.slice((process.argv[1] ?? '').startsWith('--') ? 1 : 2).filter(x => x !== '--')
if (flags.length !== 1 || !/^--host-module-sha256=[a-f0-9]{64}$/.test(flags[0])) throw Error('Reviewed host hash required')
const { chromium } = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))('playwright')
const started = Date.now(), runId = randomUUID()
const report = { kind: 'web-smoke', runId, at: new Date().toISOString(), pass: false, noStandbyWrites: true, noInference: true, browserModuleSha256: hash(await readFile(fileURLToPath(import.meta.url))), hostModuleSha256: flags[0].split('=')[1], checks: [], errors: [], warnings: [] }
let browser, page, timer, raw = ''
const check = (name, pass) => { report.checks.push({ name, pass: !!pass }); if (!pass) throw Object.assign(Error(name), { code: 'CHECK_FAILED' }) }
const budget = () => Math.max(1, Math.min(10000, started + 55000 - Date.now()))
function observeProduction() {
  let loader
  const seen = new WeakSet()
  const state = { registrations: 0, roots: 0, panels: 0, restored: false, probeRegistrations: 0 }
  globalThis.__standbyWebSmoke = state
  const wrap = value => {
    if (!value || seen.has(value)) return value
    seen.add(value)
    let load = value.load
    const observedLoad = function (registration) {
      if (String(registration.id).includes('dsh-codex-standby-desktop-probe')) state.probeRegistrations++
      if (registration.id !== 'dsh-codex-standby/client') return load.call(this, registration)
      state.registrations++
      const factory = registration.factory
      return load.call(this, { ...registration, factory(require) {
        const exports = factory(require), originalApply = exports.apply, descriptors = Object.getOwnPropertyDescriptors(exports)
        descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...args) {
          state.roots++
          const plugin = ctx.plugin, prior = Object.getOwnPropertyDescriptor(ctx, 'plugin')
          let restored = false
          const restore = () => { if (restored) return; restored = true; if (prior) Object.defineProperty(ctx, 'plugin', prior); else delete ctx.plugin; state.restored = true }
          Object.defineProperty(ctx, 'plugin', { configurable: true, writable: true, value(child, ...rest) {
            const expected = ['slots', 'layout', 'sessions', 'remote', 'remote.codexStandby']
            if (!child || typeof child.apply !== 'function' || !Array.isArray(child.inject) || child.inject.length !== expected.length || !expected.every(x => child.inject.includes(x))) return plugin.call(ctx, child, ...rest)
            const original = child.apply, desc = Object.getOwnPropertyDescriptors(child)
            desc.apply = { configurable: true, enumerable: true, writable: true, value(panelCtx, ...panelArgs) { state.panels++; state.ctx = panelCtx; return original.call(this, panelCtx, ...panelArgs) } }
            restore(); return plugin.call(ctx, Object.create(Object.getPrototypeOf(child), desc), ...rest)
          } })
          try { const result = originalApply.call(this, ctx, ...args); if (result && typeof result.then === 'function') return result.then(x => { restore(); return x }, error => { restore(); throw error }); restore(); return result }
          catch (error) { restore(); throw error }
        } }
        return Object.create(Object.getPrototypeOf(exports), descriptors)
      } })
    }
    Object.defineProperty(value, 'load', { configurable: true, enumerable: true, get: () => observedLoad, set: next => { load = next } })
    return value
  }
  Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, get: () => loader, set: value => { loader = wrap(value) } })
}
try {
  timer = setTimeout(() => { report.deadlineReached = true; void browser?.close().catch(() => {}); process.stdin.destroy() }, 55000)
  for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 16384) throw Object.assign(Error(), { code: 'STDIN_BOUND' }) }
  let url = new URL(raw.trim()); raw = ''
  check('isolated-loopback-url', url.origin === 'http://127.0.0.1:19388' && url.pathname === '/' && !url.username && !url.password)
  browser = await chromium.launch({ channel: 'chrome', headless: true, timeout: budget() })
  const context = await browser.newContext({ locale: 'en-US' }); page = await context.newPage(); page.setDefaultTimeout(10000)
  page.on('pageerror', error => report.errors.push({ kind: 'pageerror', sha256: hash(String(error.message)) }))
  page.on('console', msg => { if (['warning', 'error'].includes(msg.type())) report.warnings.push({ kind: msg.type(), sha256: hash(msg.text()) }) })
  await page.addInitScript(observeProduction)
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: budget() }); url = undefined
  await page.waitForFunction(() => !!globalThis.__standbyWebSmoke?.ctx, null, { timeout: budget() })
  report.bootstrap = await page.evaluate(() => { const s = globalThis.__standbyWebSmoke; return { bootPresent: !!globalThis.__DSH_BOOT__, registrations: s.registrations, roots: s.roots, panels: s.panels, restored: s.restored, probeRegistrations: s.probeRegistrations, generatedNamespace: typeof s.ctx.get('remote').codexStandby?.list === 'function' } })
  check('cold-product-client-exactly-once', report.bootstrap.registrations === 1 && report.bootstrap.roots === 1 && report.bootstrap.panels === 1)
  check('no-desktop-probe-client', report.bootstrap.probeRegistrations === 0)
  check('public-generated-namespace-ready', report.bootstrap.generatedNamespace && report.bootstrap.restored)
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click({ timeout: budget() })
  await page.keyboard.press('Escape')
  const panel = page.locator('[data-testid="codex-standby-panel"]')
  if (!await panel.isVisible()) await page.getByText('Codex standby', { exact: true }).click({ timeout: budget() })
  await panel.waitFor({ state: 'visible', timeout: budget() })
  check('production-panel-visible', await panel.isVisible())
  await page.waitForFunction(() => globalThis.__standbyWebSmoke.ctx.get('sessions').list.getSnapshot().phase === 'ready', null, { timeout: budget() })
  report.publicRead = await page.evaluate(async () => {
    const ctx = globalThis.__standbyWebSmoke.ctx, snapshot = ctx.get('sessions').list.getSnapshot()
    const mains = Object.values(snapshot.byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    if (mains.length !== 1) return { phase: snapshot.phase, mainCount: mains.length, list: 'not-exercised-no-unique-main' }
    const result = await ctx.get('remote').codexStandby.list(mains[0].id, undefined, 100, false)
    return { phase: snapshot.phase, mainCount: 1, list: result.ok ? 'ok' : 'error', count: result.ok && Array.isArray(result.value.records) ? result.value.records.length : null }
  })
  check('sessions-snapshot-ready', report.publicRead.phase === 'ready')
  check('public-list-if-main-exists', report.publicRead.list !== 'error')
  report.warningCount = report.warnings.filter(row => row.kind === 'warning').length
  report.consoleErrorCount = report.warnings.filter(row => row.kind === 'error').length
  check('no-page-errors', report.errors.length === 0)
  report.pass = true
} catch (error) { report.failureCode = ['CHECK_FAILED', 'STDIN_BOUND'].includes(error?.code) ? error.code : report.deadlineReached ? 'TOTAL_DEADLINE' : 'SMOKE_FAILED'; report.failureSha256 = hash(String(error?.message ?? error)) }
finally {
  clearTimeout(timer); raw = ''; if (browser) await Promise.race([browser.close().catch(() => {}), new Promise(resolve => setTimeout(resolve, 1000))])
  report.elapsedMs = Date.now() - started
  report.warningCount = report.warnings.filter(row => row.kind === 'warning').length
  report.consoleErrorCount = report.warnings.filter(row => row.kind === 'error').length
  const file = resolve(directory, `result-smoke-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`)
  await writeFile(file, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: report.kind, runId, pass: report.pass, checkCount: report.checks.length }))
  process.exitCode = report.pass ? 0 : 1
}
