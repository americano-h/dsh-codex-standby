// Single owned scene only. No inference, stop, approval, resend, claims, or private storage.
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const hash = value => createHash('sha256').update(String(value)).digest('hex')
const inline = (process.argv[1] ?? '').startsWith('--')
const flags = process.argv.slice(inline ? 1 : 2).filter(value => value !== '--')
const hostFlag = flags.find(value => /^--host-module-sha256=[a-f0-9]{64}$/.test(value))
if (!hostFlag || !flags.includes('--cleanup') || !flags.includes('--run') || flags.length !== 3) throw new Error('Explicit cleanup/run flags and host digest required')
const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
const { chromium } = require('playwright')
const expected = {
  runId: '0b134e75-5f6c-47ea-b04d-407754447ae2',
  parent: '0415488a15e92774b79fb5694a60f49e832a329342d53b366a87145b856cd310',
  main: '33973ac86dfa9a5573c8c1c7f264808a6c3faabba5f94d16e5eb28e2f9fbf91d',
  standby: '76463a7a81ec5765ce7ee70ed9c32e5712c866da1d7982d8b0f50dee96bfdabe',
  workspace: 'ccd61da19104185fe6d0717d1690921cc36f7be78d03ddefd0f69f9badb1b072',
  thread: '152bfe340371bbd2a793768a8a7e811ca024e74fde4acb8a12b88c1a3d3d94de',
  turn: '0cdb98a9992ca936b04133571a8005c4f5ca3bb72658f049bbfb9be25c3213dc',
  message: '167891b7fc9ebc3ff7945387b3c1ab343f2b7ed19c12e76947da1ee3a43553e1',
  prompt: '8a5269b461bdd727f53ec6a54a977a2d6d161fca1e15d2e11267f0e1e3b4bcb3',
}
const runId = randomUUID(), started = Date.now(), deadline = started + 60000
const report = { kind: 'production-ui-progress-owned-cleanup', runId, historicalRunId: expected.runId, pass: false, noInference: true, directIntentInspectionAvailable: false, hostModuleSha256: hostFlag.split('=')[1], browserModuleSha256: hash(await readFile(fileURLToPath(import.meta.url))) }
let browser, raw = '', timer
function observe() {
  let loader
  const seen = new WeakSet(), factories = new WeakSet()
  const wrap = value => {
    if (!value || seen.has(value)) return value
    seen.add(value)
    let original = value.load
    const load = function (registration) {
      if (registration.id !== 'dsh-codex-standby/client' || factories.has(registration.factory)) return original.call(this, registration)
      const factory = registration.factory
      const observed = function (require) {
        const exports = factory(require), descriptors = Object.getOwnPropertyDescriptors(exports), apply = exports.apply
        if (typeof apply !== 'function') return exports
        descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...args) {
          const result = apply.call(this, ctx, ...args)
          // Dedicated genuine injected child: no replacement of the production panel or namespace.
          ctx.plugin({ name: 'owned-ui-cleanup-public-context', inject: ['sessions', 'uiWorkspace', 'remote', 'remote.codexStandby', 'remote.session', 'remote.workspace'], apply(child) {
            globalThis.__standbyOwnedCleanup = child
            child.effect(() => () => { if (globalThis.__standbyOwnedCleanup === child) delete globalThis.__standbyOwnedCleanup }, 'owned cleanup context capture')
          } })
          return result
        } }
        return Object.create(Object.getPrototypeOf(exports), descriptors)
      }
      factories.add(observed)
      return original.call(this, { ...registration, factory: observed })
    }
    Object.defineProperty(value, 'load', { configurable: true, enumerable: true, get: () => load, set: next => { original = next } })
    return value
  }
  Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, get: () => loader, set: value => { loader = wrap(value) } })
}
try {
  for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 16384) throw new Error('Input bound') }
  const input = JSON.parse(raw); raw = ''
  if (input.run !== true || input.cleanup !== true || input.expectedRevision !== 26 || input.expectedExecution !== 'paused' || hash(input.parent) !== expected.parent || hash(input.knownMain) !== expected.main) throw new Error('Reviewed cleanup configuration mismatch')
  const url = new URL(input.url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid URL')
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ locale: 'en-US' }), page = await context.newPage()
  page.setDefaultTimeout(10000)
  timer = setTimeout(() => { report.deadlineReached = true; void browser.close().catch(() => {}) }, Math.max(1, deadline - Date.now()))
  await page.addInitScript(observe)
  await page.goto(url.href, { waitUntil: 'domcontentloaded' })
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.waitForFunction(() => globalThis.__standbyOwnedCleanup?.get('sessions')?.list.getSnapshot().phase === 'ready', undefined, { timeout: 15000 })
  Object.assign(report, await page.evaluate(async ({ parent, knownMain, selectKnownMain, expected, runId, deadline }) => {
    const ctx = globalThis.__standbyOwnedCleanup, remote = ctx.get('remote'), api = remote.codexStandby
    const sha = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value))))].map(v => v.toString(16).padStart(2, '0')).join('')
    const fail = code => Object.assign(new Error(code), { probeCode: code })
    const checks = [], operations = [], pending = new Set(), evidence = {}
    let uncertain = false, mutationCount = 0, navigationCount = 0, initialMain, failure
    const check = (name, value) => { checks.push({ name, pass: !!value }); if (!value) throw fail('CHECK_FAILED') }
    const mains = () => {
      const snapshot = ctx.get('sessions').list.getSnapshot()
      if (snapshot.phase !== 'ready') throw fail('SESSIONS_NOT_READY')
      return Object.values(snapshot.byId).filter(row => (row.retainedBy.mainView ?? 0) > 0).map(row => row.id)
    }
    const guard = () => { const rows = mains(); if (rows.length !== 1 || rows[0] !== knownMain || rows.includes(parent) || uncertain || pending.size) throw fail('MUTATION_GUARD') }
    const ok = async (label, fn, mutation = false) => {
      if (Date.now() >= deadline) throw fail('DEADLINE')
      if (mutation) { guard(); mutationCount++ }
      const entry = { method: label, mutation, phase: 'invocation-entered' }; operations.push(entry)
      const promise = Promise.resolve().then(fn)
      pending.add(promise); promise.then(() => pending.delete(promise), () => pending.delete(promise))
      let timeout
      try {
        const envelope = await Promise.race([promise, new Promise((_, reject) => { timeout = setTimeout(() => reject(fail('RPC_TIMEOUT')), Math.min(10000, deadline - Date.now())) })])
        if (!envelope?.ok) throw fail(/^[A-Za-z][A-Za-z0-9_/.-]{0,95}$/.test(envelope?.error?.code ?? '') ? envelope.error.code : 'REMOTE_FAILURE')
        entry.phase = 'envelope-received'; return envelope.value
      } catch (caught) { uncertain = true; throw caught } finally { clearTimeout(timeout) }
    }
    const blankParent = async () => {
      guard()
      // History is read exclusively for the fixed synthetic owned parent; never main.
      const projection = await ok('session.projections', () => remote.session.projections({ sessionId: parent }))
      const inbox = projection?.values?.inbox
      check('owned-parent-empty-inbox', !inbox || (Array.isArray(inbox['next-turn']) && Array.isArray(inbox['next-step']) && inbox['next-turn'].length === 0 && inbox['next-step'].length === 0))
      const page = await ok('session.page', () => remote.session.page({ address: { kind: 'session', sessionId: parent }, throughSeq: projection.asOfSeq, maxMessages: 200 }))
      const allowed = new Set(['permission/preset', 'sandbox/mode', 'approval/policy', 'subagent/model-selection-policy'])
      check('owned-parent-initialization-only-no-native-activity', page.hasMore === false && page.records.length <= 4 && page.records.every(record => record.type === 'event' && allowed.has(record.event.type)))
      evidence.parentAsOfSeq = projection.asOfSeq
    }
    let standby
    const validate = async (lifecycle, revision) => {
      guard()
      const listed = await ok('codexStandby.list', () => api.list(parent, undefined, 200, true))
      check('exact-single-owned-standby', listed.nextCursor === null && listed.records.length === 1 && await sha(listed.records[0].agentId) === expected.standby)
      standby = listed.records[0].agentId
      const state = await ok('codexStandby.status', () => api.status(parent, standby))
      const r = state.record, m = state.messages, outcomes = state.outcomes
      check('exact-record-ownership', await sha(r.agentId) === expected.standby && await sha(r.parentSessionId) === expected.parent && await sha(r.workspaceId) === expected.workspace && await sha(r.codexThreadId) === expected.thread && r.name === `standby-ui-progress-${expected.runId}`)
      check('exact-idle-binding-and-revision', r.lifecycle === lifecycle && r.execution === 'paused' && (revision === null ? Number.isSafeInteger(r.revision) && r.revision >= 27 && r.revision <= 28 : r.revision === revision) && r.activeTurnId === null && r.queuePaused === true && r.parentFrozen === false)
      check('no-approvals', state.approvals.length === 0)
      check('exact-completed-human-message', m.length === 1 && m[0].source === 'human' && m[0].state === 'completed' && await sha(m[0].messageId) === expected.message && await sha(m[0].text) === expected.prompt && await sha(m[0].codexTurnId) === expected.turn)
      check('exact-terminal-outcome', outcomes.length === 1 && outcomes[0].status === 'completed' && await sha(outcomes[0].turnId) === expected.turn && outcomes[0].text.trim() === 'STANDBY_UI_DONE' && r.lastOutcome?.status === 'completed' && await sha(r.lastOutcome.turnId) === expected.turn)
      return r
    }
    try {
      const rows = mains()
      evidence.initialMainSha256 = await Promise.all(rows.map(sha))
      check('one-ready-initial-main', rows.length === 1)
      initialMain = rows[0]
      check('initial-main-fixed-known-or-owned', initialMain === knownMain || initialMain === parent)
      if (initialMain === parent) {
        check('explicit-known-main-navigation', selectKnownMain === true)
        navigationCount++
        ctx.get('uiWorkspace').openSession(knownMain)
        while (Date.now() < deadline && (mains().length !== 1 || mains()[0] !== knownMain)) await new Promise(resolve => setTimeout(resolve, 50))
      }
      guard()
      evidence.selectedMainSha256 = await Promise.all(mains().map(sha))
      await blankParent(); await validate('active', 26)
      await blankParent(); await validate('active', 26)
      const requestId = `ui-owned-cleanup-${runId}`
      const receipt = await ok('codexStandby.archive', () => api.archive(parent, standby, requestId), true)
      check('standby-archive-confirmed', receipt.accepted === true && receipt.agentId === standby && receipt.requestId === requestId && receipt.deliveryState === 'archive' && receipt.revision === 27)
      // Controller disposal may append its sole paused execution fact after archive commit.
      const archived = await validate('archived', null)
      evidence.archivedRevision = archived.revision
      await blankParent(); guard()
      const result = await ok('workspace.archiveSession', () => remote.workspace.archiveSession({ sessionId: parent }), true)
      check('owned-parent-archive-confirmed', Array.isArray(result.archivedSessionIds) && result.archivedSessionIds.includes(parent))
      guard()
      evidence.finalMainSha256 = await Promise.all(mains().map(sha))
      return { pass: true, checks, operations, evidence, mutationCount, navigationCount, retainedForHuman: false, pendingCount: pending.size, uncertain }
    } catch (caught) {
      failure = { code: typeof caught.probeCode === 'string' ? caught.probeCode : 'PUBLIC_OPERATION_FAILED', messageSha256: await sha(caught.message ?? caught) }
      return { pass: false, checks, operations, evidence, mutationCount, navigationCount, retainedForHuman: true, pendingCount: pending.size, uncertain, failure }
    }
  }, { parent: input.parent, knownMain: input.knownMain, selectKnownMain: input.selectKnownMain === true, expected, runId, deadline }))
} catch (error) { report.failure = { code: 'BROWSER_RUN_FAILED', messageSha256: hash(error?.message ?? error) }; report.retainedForHuman = true }
finally {
  clearTimeout(timer)
  if (browser) try { await browser.close() } catch (error) { report.browserCloseErrorSha256 = hash(error?.message ?? error) }
  report.durationMs = Date.now() - started
  const resultFile = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-ui-progress-cleanup-${runId}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: report.kind, runId, pass: report.pass, resultFile }))
  process.exitCode = report.pass ? 0 : 1
}
