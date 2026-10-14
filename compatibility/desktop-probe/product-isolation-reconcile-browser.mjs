// Preparation only. Private stdin {authenticatedUrl,runId,mode:'inspect'|'cleanup'}.
// Fixed ownership of the failed 35335 run; no inference, create, send, stop or approval replies.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
if (process.argv.slice(2).length) throw new Error('Use private stdin envelope only')
let raw = ''
for await (const chunk of process.stdin) { raw += chunk; if (Buffer.byteLength(raw) > 16384) throw new Error('Envelope limit') }
const input = JSON.parse(raw); raw = ''
if (!/^[a-f0-9-]{36}$/.test(input.runId) || !['inspect', 'cleanup'].includes(input.mode)) throw new Error('Invalid envelope')
let url = new URL(input.authenticatedUrl); input.authenticatedUrl = undefined
if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid URL')
const hash = value => createHash('sha256').update(String(value)).digest('hex')
const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
const { chromium } = require('playwright')
const targets = [
  { label: 'A', parentSha256: 'a784dc50bd9b0f15c42940a80adbe9f9b137391e41eb6bcb477bd91d45331b9a', standbySha256: '78443732280d866595cd128036f116761f64864a72ba053b69d1c8d36d2f2f08' },
  { label: 'B', parentSha256: '6a7bbf27b4d83673a32f8bc86a65b5f776b5ecf09f81657ac5b307491f05767e', standbySha256: 'f2a5f5e1e8302b35a80d32a3f8db7d424b0ceeb60839cf673c0aecadd04b70fc' },
  { label: 'C', parentSha256: 'bb890ab4554629e2c766776862e9fd6af90aef9e28110716fbac00aeba34a562', standbySha256: null },
]
const originalRunId = '35335dba-705c-458c-ae11-a4b8d89673bf'
const deadline = Date.now() + 180000
const report = { kind: 'production-desktop-isolation-reconcile', runId: input.runId, originalRunId, mode: input.mode, at: new Date().toISOString(), pass: false, checks: [], cleanup: [], retainedForHuman: true, acceptance: { A10: 'incomplete; reconciliation adds no scheduling acceptance' }, limits: ['Read-only observations do not prove OS process quiescence.', 'Main view checks belong to this browser scope and are not a global atomic lock.', 'C has no registered workspace; its failed create was rejected before service entry. Parent initialization is independently checked; C is never registered or retried.'] }
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ locale: 'en-US' })
  page.on('pageerror', error => { (report.browserErrors ??= []).push({ messageSha256: hash(error.message) }) })
  await page.addInitScript(() => {
    let loader
    const wrapped = new WeakSet(), factories = new WeakSet()
    const wrap = value => {
      if (!value || wrapped.has(value)) return value
      wrapped.add(value)
      let originalLoad = value.load
      const observingLoad = function (registration) {
        if (registration.id !== 'dsh-codex-standby/client' || factories.has(registration.factory)) return originalLoad.call(this, registration)
        const factory = registration.factory
        const observingFactory = function (require) {
          const exports = factory(require), apply = exports.apply
          if (typeof apply !== 'function') return exports
          const descriptors = Object.getOwnPropertyDescriptors(exports)
          descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...args) {
            const register = () => ctx.plugin({ name: 'standby-isolation-reconcile-observer', inject: ['remote', 'remote.session', 'remote.workspace', 'remote.codexStandby', 'sessions', 'workspaces'], apply(child) { globalThis.__standbyIsolationContext = child; child.effect(() => () => { if (globalThis.__standbyIsolationContext === child) delete globalThis.__standbyIsolationContext }, 'reconcile observer') } })
            const result = apply.call(this, ctx, ...args)
            if (result && typeof result.then === 'function') return result.then(value => { register(); return value })
            register(); return result
          } }
          return Object.create(Object.getPrototypeOf(exports), descriptors)
        }
        factories.add(observingFactory)
        return originalLoad.call(this, { ...registration, factory: observingFactory })
      }
      Object.defineProperty(value, 'load', { configurable: true, enumerable: true, get: () => observingLoad, set: next => { originalLoad = next } })
      return value
    }
    Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, get: () => loader, set: value => { loader = wrap(value) } })
  })
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30000 }); url = undefined
  const welcome = page.getByRole('dialog').filter({ hasText: 'DSH is designed for local developer usage' })
  try { await welcome.waitFor({ state: 'visible', timeout: 4000 }) } catch { /* Already acknowledged. */ }
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.waitForFunction(() => { const ctx = globalThis.__standbyIsolationContext; return ctx && ctx.get('workspaces')?.list.getSnapshot().phase === 'ready' }, undefined, { timeout: 30000 })
  Object.assign(report, await page.evaluate(async ({ runId, originalRunId, targets, mode, deadline }) => {
    const ctx = globalThis.__standbyIsolationContext, remote = ctx.get('remote'), api = remote.codexStandby
    const checks = [], cleanup = [], evidence = [], pending = new Set()
    const sha = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value))))].map(v => v.toString(16).padStart(2, '0')).join('')
    const error = code => Object.assign(new Error(code), { probeCode: code })
    const check = (name, pass) => { checks.push({ name, pass: !!pass }); if (!pass) throw error('CHECK_FAILED') }
    const mains = () => Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0).map(row => row.id).sort()
    const baselineMains = JSON.stringify(mains())
    let uncertain = false, humanBlocked = false, failure, ready = false, mutationStarted = false
    const ok = async (fn, mutation = false) => {
      if (Date.now() >= deadline) throw error('DEADLINE')
      if (mutation) {
        if (mode !== 'cleanup' || uncertain || humanBlocked || pending.size || JSON.stringify(mains()) !== baselineMains) throw error('MUTATION_GUARD')
        mutationStarted = true
      }
      const promise = Promise.resolve().then(fn)
      if (mutation) { pending.add(promise); promise.then(() => pending.delete(promise), () => pending.delete(promise)) }
      let timer, value
      try { value = await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(error('RPC_TIMEOUT')), Math.min(20000, deadline - Date.now())) })]) }
      catch (caught) { if (mutation) uncertain = true; throw caught }
      finally { clearTimeout(timer) }
      if (!value?.ok) { if (mutation) uncertain = true; throw error(/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(value?.error?.code ?? '') ? value.error.code : 'REMOTE_FAILURE') }
      return value.value
    }
    const blankParent = async row => {
      if (mode === 'cleanup') check(`parent-not-main-${row.label}`, !mains().includes(row.parent))
      const projection = await ok(() => remote.session.projections({ sessionId: row.parent }))
      const inbox = projection?.values?.inbox
      check(`empty-inbox-${row.label}`, !!projection && (!inbox || (inbox['next-turn'].length === 0 && inbox['next-step'].length === 0)))
      const page = await ok(() => remote.session.page({ address: { kind: 'session', sessionId: row.parent }, throughSeq: projection.asOfSeq, maxMessages: 200 }))
      const allowed = new Set(['permission/preset', 'sandbox/mode', 'approval/policy', 'subagent/model-selection-policy'])
      check(`initialization-only-parent-${row.label}`, !page.hasMore && page.records.length <= 4 && page.records.every(record => record.type === 'event' && allowed.has(record.event.type)))
      row.parentSeq = projection.asOfSeq
    }
    const ownedState = async row => {
      const listed = await ok(() => api.list(row.parent, undefined, 200, true))
      check(`one-owned-standby-${row.label}`, listed.nextCursor === null && listed.records.length === 1 && await sha(listed.records[0].agentId) === row.standbySha256)
      row.id = listed.records[0].agentId
      const state = await ok(() => api.status(row.parent, row.id))
      const request = `isolation-create-${originalRunId}-${row.label}`
      const text = `Execute exactly one shell command: sleep 30. Do not read, create, change or delete files, do not use network or any other tool. After the command finishes reply exactly ISOLATION_${originalRunId.replaceAll('-', '')}_${row.label}. Do not request elevated permissions.`
      check(`original-receipt-message-${row.label}`, state.record.agentId === row.id && state.record.parentSessionId === row.parent && state.messages.length === 1 && state.messages[0].requestId === request && state.messages[0].source === 'human' && state.messages[0].text === text && state.record.name === `isolation-${originalRunId}-${row.label}`)
      if (state.approvals.some(a => ['pending', 'reply_prepared', 'unknown'].includes(a.state))) { humanBlocked = true; throw error('HUMAN_BLOCKED') }
      if (state.record.execution === 'waiting_input') { humanBlocked = true; throw error('HUMAN_INPUT_BLOCKED') }
      if (['recovery_required', 'unavailable'].includes(state.record.execution) || (state.record.execution === 'paused' && state.record.lifecycle !== 'archived') || state.messages.some(m => m.state === 'delivery_unknown')) throw error('RECONCILIATION_REQUIRED')
      check(`original-cwd-${row.label}`, await sha(state.record.cwdRealpath) === '21415fc32c26f4a6cc1920e792162d419c4130e60a12ae5f70c3ddddb39c70f5')
      row.state = state
      return state
    }
    const completed = row => (row.state.record.execution === 'idle' || (row.state.record.lifecycle === 'archived' && row.state.record.execution === 'paused')) && row.state.record.activeTurnId === null && row.state.messages[0].state === 'completed' && row.state.outcomes.length === 1 && row.state.outcomes[0].status === 'completed' && row.state.messages[0].codexTurnId === row.state.outcomes[0].turnId
    try {
      check('one-current-main-view', mains().length === 1)
      const parents = Object.values(ctx.get('sessions').list.getSnapshot().byId)
      for (const row of targets) {
        const matches = []
        for (const parent of parents) if (await sha(parent.id) === row.parentSha256) matches.push(parent.id)
        check(`unique-owned-parent-${row.label}`, matches.length === 1)
        row.parent = matches[0]
        await blankParent(row)
      }
      const active = targets.filter(row => row.standbySha256)
      const c = targets.find(row => row.label === 'C')
      check('C-remains-unregistered', !ctx.get('workspaces').list.getSnapshot().items.some(workspace => workspace.sessionIds.includes(c.parent)))
      while (Date.now() < deadline) {
        for (const row of active) await ownedState(row)
        if (active.every(completed)) { ready = true; break }
        if (active.some(row => row.state.outcomes.some(outcome => outcome.status !== 'completed') || ['failed', 'cancelled'].includes(row.state.messages[0].state))) throw error('NONCOMPLETED_RETAINED')
        await new Promise(resolve => setTimeout(resolve, Math.min(500, deadline - Date.now())))
      }
      check('owned-turns-completed-with-bindings', ready)
      for (const row of active) {
        const events = await ok(() => api.events(row.parent, row.id, undefined, 200))
        const output = await ok(() => api.output(row.parent, row.id, row.state.outcomes[0].turnId, undefined, 200))
        evidence.push({ label: row.label, parentSha256: row.parentSha256, standbySha256: row.standbySha256, messages: await Promise.all(row.state.messages.map(async m => ({ state: m.state, source: m.source, messageSha256: await sha(m.messageId), requestSha256: await sha(m.requestId) }))), outcomes: row.state.outcomes.map(outcome => ({ status: outcome.status })), eventsUnpaginated: events.nextCursor === null, eventCounts: events.events.reduce((counts, event) => { counts[event.kind] = (counts[event.kind] ?? 0) + 1; return counts }, {}), outputUnpaginated: output.nextCursor === null, commandCount: output.items.filter(item => item.kind === 'commandExecution').length, commandsMatchSleep30: output.items.filter(item => item.kind === 'commandExecution').every(item => item.details?.command?.trim() === 'sleep 30'), outputTextSha256: await sha(output.text) })
      }
      for (const row of targets) await blankParent(row)
      if (mode === 'cleanup') {
        // All targets validated before the first mutation. Each operation is revalidated immediately.
        for (const row of active) {
          await blankParent(row); await ownedState(row)
          check(`completed-before-archive-${row.label}`, completed(row))
          if (row.state.record.lifecycle !== 'archived') {
            const receipt = await ok(() => api.archive(row.parent, row.id, `isolation-reconcile-${runId}-${row.label}`), true)
            check(`archive-receipt-${row.label}`, receipt.accepted === true && receipt.agentId === row.id && receipt.requestId === `isolation-reconcile-${runId}-${row.label}`)
          }
          const state = await ownedState(row)
          check(`archived-standby-${row.label}`, state.record.lifecycle === 'archived' && completed(row))
        }
        for (const row of targets) {
          await blankParent(row)
          if (row.standbySha256) { await ownedState(row); check(`safe-parent-archive-${row.label}`, row.state.record.lifecycle === 'archived' && completed(row)) }
          else check('C-still-unregistered-before-archive', !ctx.get('workspaces').list.getSnapshot().items.some(workspace => workspace.sessionIds.includes(row.parent)))
          const result = await ok(() => remote.workspace.archiveSession({ sessionId: row.parent }), true)
          check(`parent-archive-confirmed-${row.label}`, result.archivedSessionIds.includes(row.parent))
          cleanup.push({ label: row.label, standbyArchived: !!row.standbySha256, parentArchived: true })
        }
      }
      check('main-view-unchanged', JSON.stringify(mains()) === baselineMains)
    } catch (caught) { failure = { code: caught.probeCode ?? 'UNEXPECTED_FAILURE', messageSha256: await sha(caught.message ?? caught) } }
    return { pass: ready && !failure && (mode === 'inspect' || cleanup.length === 3), checks, cleanup, evidence, failure, readOnly: !mutationStarted, readyForCleanup: ready && !failure, retainedForHuman: mode === 'inspect' || !!failure || uncertain || humanBlocked || pending.size > 0 || cleanup.length !== 3 }
  }, { runId: input.runId, originalRunId, targets, mode: input.mode, deadline }))
} catch (error) { report.failure = { code: 'BROWSER_RUN_FAILED', messageSha256: hash(error?.message ?? error) } }
finally {
  url = undefined
  if (browser) try { await browser.close() } catch (error) { report.browserCloseErrorSha256 = hash(error?.message ?? error) }
  const resultFile = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-isolation-reconcile-${new Date().toISOString().replace(/[:.]/g, '-')}-${input.runId}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: report.kind, runId: input.runId, mode: input.mode, pass: report.pass, checks: report.checks.length, resultFile, retainedForHuman: report.retainedForHuman }))
  process.exitCode = report.pass ? 0 : 1
}
