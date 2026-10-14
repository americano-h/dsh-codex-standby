// Real production Desktop acceptance. stdin: exactly one authenticated HTTP(S) URL.
// All mutations originate from production UI and affect one newly created synthetic standby.
// Only generated public Remote list/status/events/output are used for observation.
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const flags = new Set(process.argv.slice(2))
if (flags.has('--help')) {
  console.log('stdin authenticated URL; flags: --read-only (mount/mainView plus generated list RPC), --approval (native decline attempt), --headed; STANDBY_PROBE_TOOLS overrides Playwright package directory. Results are exclusive timestamped files beside this runner. Never pass credentials in argv.')
  process.exit(0)
}
for (const flag of flags) if (!['--read-only', '--approval', '--headed'].includes(flag)) throw new Error('Unsupported runner option')
const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
const { chromium } = require('playwright')
const runId = randomUUID()
const hash = value => createHash('sha256').update(String(value)).digest('hex')
function safeErrorSummary(error) {
  // Playwright call logs can contain resolved elements and authenticated URLs.
  // Keep only the first line, redact payload-like strings and preserve fixed runner labels.
  const allowed = new Set(['remote', 'sessions', 'remote.codexStandby', 'list', 'getSnapshot', 'byId', 'get', 'ctx', 'Codex standby', 'Create standby', 'codex-standby-panel', 'button', 'heading'])
  return String(error?.message ?? error).split(/\r?\n/, 1)[0]
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]')
    .replace(/(?:authorization|bearer|token|password|secret|api[_-]?key)\s*[:= ]\s*[^\s,;]+/gi, '[credential]')
    .replace(/(["'`])([^"'`]*?)\1/g, (_, quote, value) => `${quote}${allowed.has(value) ? value : '[redacted]'}${quote}`)
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '[ID]')
    .replace(/\b[A-Za-z0-9_+/=-]{32,}\b/g, '[opaque]')
    .replace(/(?:\/Users\/|\/tmp\/|\/var\/|file:\/\/)[^\s:]+/g, '[path]')
    .slice(0, 240)
}
const syntheticName = `standby-acceptance-${runId}`
const renamed = `${syntheticName}-renamed`
const marker = `STANDBY_MARKER_${randomUUID().replaceAll('-', '')}`
const directory = `.standby-acceptance-${runId}`
const report = {
  at: new Date().toISOString(), runId, scope: flags.has('--read-only') ? 'production-mount-read-only' : 'production-ui-one-new-synthetic-standby',
  productionLoaderId: 'dsh-codex-standby/client', observation: 'public loader factory apply context; generated Remote reads only',
  markerSha256: hash(marker), checks: [], phases: [], browserErrors: [], pass: false,
  passMeaning: 'Only the checks exercised by this invocation; never a full A01–A18 acceptance pass',
  acceptance: {
    A01: 'planned: UI-created real command/file-read task; parent-agent delegation separately required',
    A02: 'planned: same agent/thread two-turn recall',
    A03: 'partial: human FIFO only; real parent-agent source separately required',
    A04: 'planned: immediate supplement receipt or explicit race state',
    A05: 'partial: output, close/reopen and refresh; no forced transport disconnect',
    A06: 'planned: stop confirmation, paused queue, original-thread continuation',
    A07: 'not covered: genuine Desktop restart required; refresh is insufficient',
    A08: 'not covered: three crash timing points require separate harness',
    A09: 'optional partial: native command approval decline; file approval, parent-ended condition, stale reply and parent-log audit separate',
    A10: 'not covered: same/different cwd process-capacity/fault isolation harness',
    A11: 'partial: UI idle archive/restore and original thread; running archive rejection separate',
    A12: 'not covered: genuine other-parent access-control harness',
    A13: 'not covered: official plugin co-install and regression audit',
    A14: 'not covered: same request-id replay/conflict harness',
    A15: 'not covered: storage and thread failures require separate harness',
    A16: 'not covered: parent-ended/archive and plugin-reload lifecycle harness',
    A17: 'not covered: official seam implementation/dependency audit',
    A18: 'partial: actual production slot mount, reopen/refresh; disconnect recovery/import audit separate',
  },
}
let raw = ''
for await (const chunk of process.stdin) {
  raw += chunk
  if (raw.length > 16384) throw new Error('stdin URL exceeds limit')
}
let authenticatedUrl
try {
  authenticatedUrl = new URL(raw.trim())
  if (!['http:', 'https:'].includes(authenticatedUrl.protocol) || authenticatedUrl.username || authenticatedUrl.password) throw new Error('Invalid URL')
} catch { throw new Error('stdin must contain one authenticated HTTP(S) URL') }
raw = ''
const browser = await chromium.launch({ channel: 'chrome', headless: !flags.has('--headed') })
let page, agentId, initialThread, activePhase = 'mount'
function check(name, pass, detail = {}) {
  report.checks.push({ name, pass: !!pass, detail })
  if (!pass) throw new Error(`Check failed: ${name}`)
}
function phase(name) { activePhase = name; report.phases.push({ name, at: new Date().toISOString() }); console.log(JSON.stringify({ type: 'standby-product-progress', phase: name, runId })) }
try {
  page = await browser.newPage({ locale: 'en-US' })
  page.setDefaultTimeout(20000)
  page.on('pageerror', error => report.browserErrors.push({ type: 'pageerror', messageSha256: hash(error.message) }))
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) report.browserErrors.push({ type: message.type(), messageSha256: hash(message.text()) }) })
  await page.addInitScript({ content: `globalThis.__standbyAcceptanceSafeErrorSummary = ${safeErrorSummary.toString()}` })
  await page.addInitScript(() => {
    // Observe only the official registration of this production package.
    // Preserve factory, original apply receiver/result, and every other module registration.
    let loader
    const wrapped = new WeakSet()
    const factories = new WeakSet()
    const diagnostic = { loadAssignments: 0, productionRegistrations: 0, factoryMaterialized: false, applyExportPresent: false, applyInvoked: false, panelPluginObserved: false, panelApplyInvoked: false, pluginObserverRestored: false }
    globalThis.__standbyAcceptanceLoaderDiagnostic = diagnostic
    const wrap = value => {
      if (!value || wrapped.has(value)) return value
      wrapped.add(value)
      let originalLoad = value.load
      const observingLoad = function (registration) {
        if (registration.id !== 'dsh-codex-standby/client' || factories.has(registration.factory)) return originalLoad.call(this, registration)
        diagnostic.productionRegistrations++
        const factory = registration.factory
        const observingFactory = function (require) {
          diagnostic.factoryMaterialized = true
          const exports = factory(require)
          const apply = exports.apply
          diagnostic.applyExportPresent = typeof apply === 'function'
          if (typeof apply !== 'function') return exports
          // Preserve esbuild's non-enumerable __esModule flag and other export descriptors.
          const descriptors = Object.getOwnPropertyDescriptors(exports)
          descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...args) {
            diagnostic.applyInvoked = true
            globalThis.__standbyAcceptanceRootContext = ctx
            const originalPlugin = ctx.plugin
            const originalDescriptor = Object.getOwnPropertyDescriptor(ctx, 'plugin')
            const expectedInject = ['slots', 'layout', 'sessions', 'remote', 'remote.codexStandby']
            let restored = false
            const restore = () => {
              if (restored) return
              restored = true
              if (originalDescriptor) Object.defineProperty(ctx, 'plugin', originalDescriptor)
              else delete ctx.plugin
              diagnostic.pluginObserverRestored = true
            }
            // Observe only this production package's existing panel registration.
            // The original SDK creates the real child context with its declared injections.
            Object.defineProperty(ctx, 'plugin', { configurable: true, enumerable: originalDescriptor?.enumerable ?? false, writable: true, value(child, ...pluginArgs) {
              const matches = child && typeof child.apply === 'function' && Array.isArray(child.inject) && child.inject.length === expectedInject.length && expectedInject.every(service => child.inject.includes(service))
              if (!matches) return originalPlugin.call(ctx, child, ...pluginArgs)
              diagnostic.panelPluginObserved = true
              const childApply = child.apply
              const childDescriptors = Object.getOwnPropertyDescriptors(child)
              childDescriptors.apply = { configurable: true, enumerable: true, writable: true, value(panelCtx, ...childArgs) {
                diagnostic.panelApplyInvoked = true
                globalThis.__standbyAcceptanceContext = panelCtx
                return childApply.call(this, panelCtx, ...childArgs)
              } }
              restore()
              return originalPlugin.call(ctx, Object.create(Object.getPrototypeOf(child), childDescriptors), ...pluginArgs)
            } })
            try {
              const result = apply.call(this, ctx, ...args)
              if (result && typeof result.then === 'function') return result.then(value => { restore(); return value }, error => { restore(); throw error })
              restore()
              return result
            } catch (error) { restore(); throw error }
          } }
          return Object.create(Object.getPrototypeOf(exports), descriptors)
        }
        factories.add(observingFactory)
        return originalLoad.call(this, { ...registration, factory: observingFactory })
      }
      // The official bootstrap replaces load when switching queue → live.
      // Keep observing both assignments without changing either registration implementation.
      Object.defineProperty(value, 'load', { configurable: true, enumerable: true, get: () => observingLoad, set: next => { originalLoad = next; diagnostic.loadAssignments++ } })
      return value
    }
    Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, get: () => loader, set: value => { loader = wrap(value) } })
  })
  await page.goto(authenticatedUrl.href, { waitUntil: 'domcontentloaded' })
  authenticatedUrl = undefined
  const authDiagnostic = await page.evaluate(() => ({
    authenticationFailureVisible: /unauthori[sz]ed|authentication required|invalid (?:access )?token|未授权|身份验证失败/i.test(document.body?.innerText ?? ''),
  }))
  report.authDiagnostic = authDiagnostic
  if (authDiagnostic.authenticationFailureVisible) throw new Error('Authentication failure visible')
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  try { await welcome.waitFor({ state: 'visible', timeout: 5000 }) } catch { /* Existing profile may be acknowledged. */ }
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.keyboard.press('Escape')
  const panel = page.getByTestId('codex-standby-panel')
  async function openPanel() {
    if (!await panel.isVisible()) await page.getByText('Codex standby', { exact: true }).click()
    await panel.waitFor({ state: 'visible' })
    await panel.getByRole('heading', { name: 'Create standby', exact: true }).waitFor()
  }
  await openPanel()
  const main = await page.evaluate(() => {
    const ctx = globalThis.__standbyAcceptanceContext
    const sessions = ctx?.get('sessions')
    const active = Object.values(sessions?.list.getSnapshot().byId ?? {}).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    if (active.length !== 1) throw new Error('Exactly one official mainView identity required')
    if (!ctx.get('remote')?.codexStandby) throw new Error('Generated production Remote unavailable')
    globalThis.__standbyAcceptanceMain = active[0].id
    return { id: active[0].id, count: active.length }
  })
  const parentId = main.id
  report.parentSha256 = hash(parentId)
  check('production-slot-mounted-and-unique-mainView', main.count === 1)
  if (flags.has('--read-only')) {
    phase('read-only-generated-list')
    const remoteCheck = await page.evaluate(async parentId => {
      const ctx = globalThis.__standbyAcceptanceContext
      const active = Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
      if (active.length !== 1 || active[0].id !== parentId) return { sameMainView: false, envelopeOk: false, code: 'MAIN_VIEW_CHANGED' }
      let timer
      const reasons = ['HOST_VERSION_UNSUPPORTED', 'PROTOCOL_UNSUPPORTED', 'RUNTIME_UNAVAILABLE', 'AUTH_REQUIRED', 'ACCESS_DENIED', 'WORKSPACE_UNAVAILABLE', 'QUEUE_FULL', 'REQUEST_ID_CONFLICT', 'THREAD_NOT_FOUND', 'DELIVERY_UNKNOWN', 'APPROVAL_EXPIRED', 'AGENT_ARCHIVED', 'STORE_LOCKED', 'STORE_WRITE_FAILED', 'STORE_CORRUPT', 'PROCESS_EXITED', 'EMPTY_FINAL_OUTPUT']
      const safeCodes = new Set([...reasons, ...reasons.map(reason => `codexStandby/${reason}`), 'gateway/unauthorized', 'gateway/forbidden', 'gateway/unavailable', 'gateway/bad-request', 'gateway/internal', 'gateway/cancelled', 'gateway/not-found', 'connection/disconnected', 'connection/closed'])
      const safeFailure = failure => ({ code: safeCodes.has(failure?.code) ? failure.code : 'REMOTE_REJECTED', summary: globalThis.__standbyAcceptanceSafeErrorSummary(failure?.message ?? 'Remote rejection without message') })
      try {
        const result = await Promise.race([
          ctx.get('remote').codexStandby.list(parentId, undefined, 1, true),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('OBSERVATION_TIMEOUT')), 15000) }),
        ])
        const now = Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
        const sameMainView = now.length === 1 && now[0].id === parentId
        if (!result?.ok) return { sameMainView, envelopeOk: false, ...safeFailure(result?.error ?? result) }
        const validShape = Array.isArray(result.value?.records) && result.value.records.length <= 1 && (result.value.nextCursor === null || typeof result.value.nextCursor === 'string')
        // No existing names, IDs, parent identity, output, or cursor leave the page.
        return { sameMainView, envelopeOk: true, validShape, recordCount: validShape ? result.value.records.length : null, hasNextPage: !!result.value?.nextCursor }
      } catch (error) {
        return { sameMainView: true, envelopeOk: false, ...safeFailure(error), code: safeCodes.has(error?.code) ? error.code : error?.message === 'OBSERVATION_TIMEOUT' ? 'OBSERVATION_TIMEOUT' : 'REMOTE_REQUEST_FAILED' }
      } finally { clearTimeout(timer) }
    }, parentId)
    report.remoteRead = remoteCheck
    check('read-only-generated-list-human-guard-accepted', remoteCheck.sameMainView && remoteCheck.envelopeOk && remoteCheck.validShape, remoteCheck)
    report.acceptance = Object.fromEntries(Object.keys(report.acceptance).map(id => [id, id === 'A18' ? 'partial observation: production mount, unique official mainView and real generated list RPC with operator/parent guard accepted' : 'not exercised in read-only mode']))
    report.pass = true
  } else {
    const detail = panel.locator('main')
    // Returned data is restricted to this one synthetic standby. Other records are never returned or logged.
    async function observe(operation, args = []) {
      return page.evaluate(async ({ operation, args, parentId, agentId, syntheticName }) => {
        const ctx = globalThis.__standbyAcceptanceContext
        const active = Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
        if (active.length !== 1 || active[0].id !== parentId) throw new Error('Official mainView changed; refusing observation')
        globalThis.__standbyAcceptanceMain = parentId
        const api = ctx.get('remote').codexStandby
        const value = async promise => {
          let timer
          try {
            const result = await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Remote observation deadline')), 15000) })])
            if (!result.ok) throw new Error(`Remote observation failed: ${globalThis.__standbyAcceptanceSafeErrorSummary(result.error?.code ?? result.code ?? 'REMOTE_REJECTED')}: ${globalThis.__standbyAcceptanceSafeErrorSummary(result.error?.message ?? 'Remote rejected')}`)
            return result.value
          } finally { clearTimeout(timer) }
        }
        if (operation === 'find') {
          const matches = []
          let cursor
          do {
            const rows = await value(api.list(parentId, cursor, 200, true))
            matches.push(...rows.records.filter(row => row.name === syntheticName))
            cursor = rows.nextCursor ?? undefined
          } while (cursor)
          if (matches.length > 1) throw new Error('Duplicate synthetic identity')
          return matches[0]?.agentId ?? null
        }
        if (!agentId) throw new Error('Synthetic standby identity not bound')
        if (operation === 'status') {
          const snapshot = await value(api.status(parentId, agentId))
          if (snapshot.record.agentId !== agentId) throw new Error('Synthetic identity mismatch')
          return snapshot
        }
        if (operation === 'events') return value(api.events(parentId, agentId, args[0], 200))
        if (operation === 'output') return value(api.output(parentId, agentId, args[0], undefined, 200))
        throw new Error('Read-only observation allowlist violation')
      }, { operation, args, parentId, agentId, syntheticName })
    }
    async function waitFor(label, predicate, timeout = 240000) {
      const end = Date.now() + timeout
      while (Date.now() < end) {
        const snapshot = await observe('status')
        if (predicate(snapshot)) return snapshot
        if (snapshot.record.execution === 'unavailable' || snapshot.record.execution === 'recovery_required' || snapshot.messages.some(row => row.state === 'delivery_unknown')) {
          report.review = { execution: snapshot.record.execution, unknownMessages: snapshot.messages.filter(row => row.state === 'delivery_unknown').length, forceResendUsed: false }
          throw new Error(`Synthetic standby requires review during ${label}`)
        }
        await page.waitForTimeout(750)
      }
      throw new Error(`Synthetic observation deadline: ${label}`)
    }
    async function assertSyntheticSelection() {
      const snapshot = await observe('status')
      if (![syntheticName, renamed].includes(snapshot.record.name)) throw new Error('Synthetic target name changed')
      await detail.getByRole('heading', { name: snapshot.record.name, exact: true }).waitFor()
    }
    async function writeButton(name) {
      await assertSyntheticSelection()
      await detail.getByRole('button', { name, exact: true }).click()
    }
    async function send(text, mode = 'queue', resume = false) {
      await assertSyntheticSelection()
      await detail.getByLabel('Delivery mode', { exact: true }).selectOption(mode)
      await detail.getByLabel('Resume paused queue', { exact: true }).setChecked(resume)
      const input = detail.getByLabel('Message Codex standby', { exact: true })
      await input.fill(text)
      await detail.getByRole('button', { name: 'Send', exact: true }).click()
      await page.waitForFunction(() => {
        const node = document.querySelector('[data-testid="codex-standby-panel"] main textarea')
        return node && node.value === ''
      })
    }
    async function selectSynthetic(name = renamed) {
      await panel.getByRole('complementary', { name: 'Standby directory', exact: true }).getByRole('button').filter({ hasText: name }).click()
      await detail.getByRole('heading', { name, exact: true }).waitFor()
    }
    async function allEvents() {
      const rows = []
      let cursor
      do {
        const result = await observe('events', [cursor])
        rows.push(...result.events)
        cursor = result.nextCursor ?? undefined
      } while (cursor)
      return rows
    }
    phase('create-real-command-and-context')
    const node = process.execPath
    const prompt = `Synthetic acceptance task only. Remember marker ${marker} for our next turn. Create only directory ${directory} in your current workspace and a marker.txt inside it containing that marker. Use a real shell command to read that synthetic file, then run ${JSON.stringify(node)} -e 'process.stdout.write("STANDBY_VERIFY_OK\\n")' as verification. Do not inspect any other files, credentials, environment or histories. End with exactly ${marker}.`
    await panel.getByLabel('Name', { exact: true }).fill(syntheticName)
    await panel.getByLabel('Task and context', { exact: true }).fill(prompt)
    await panel.getByRole('button', { name: 'Create and send task', exact: true }).click()
    await detail.getByRole('heading', { name: syntheticName, exact: true }).waitFor()
    agentId = await observe('find')
    check('unique-new-synthetic-standby', !!agentId)
    report.agentSha256 = hash(agentId)
    const first = await waitFor('first-turn', row => row.outcomes.length >= 1 && !row.record.activeTurnId)
    initialThread = first.record.codexThreadId
    report.threadSha256 = hash(initialThread)
    check('first-turn-completed', first.outcomes[0].status === 'completed' && !!initialThread)
    const firstEvents = await allEvents()
    check('real-command-events', firstEvents.some(row => row.kind === 'command.started') && firstEvents.some(row => row.kind === 'command.completed'))
    const firstOutput = await observe('output', [first.outcomes[0].turnId])
    check('real-file-read-and-verification-output', firstOutput.items.some(row => row.kind === 'commandExecution' && row.text.includes(marker)) && firstOutput.items.some(row => row.kind === 'commandExecution' && row.text.includes('STANDBY_VERIFY_OK')))

    phase('same-thread-recall')
    await send('Reply with only the marker I asked you to remember in our first turn. Use conversation context; do not read files or invoke tools.')
    const recall = await waitFor('recall', row => row.outcomes.length >= 2 && !row.record.activeTurnId)
    check('same-thread-correct-recall', recall.record.agentId === agentId && recall.record.codexThreadId === initialThread && recall.outcomes.at(-1).status === 'completed' && recall.outcomes.at(-1).text.trim() === marker)

    phase('rename-reopen-refresh')
    await detail.getByLabel('New name', { exact: true }).fill(renamed)
    await writeButton('Rename')
    await detail.getByRole('heading', { name: renamed, exact: true }).waitFor()
    await panel.getByRole('button', { name: 'Back to conversation', exact: true }).click()
    await openPanel(); await selectSynthetic()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await openPanel(); await selectSynthetic()
    const restored = await observe('status')
    check('refresh-reopens-same-history-thread', restored.record.codexThreadId === initialThread && restored.outcomes.length === 2 && restored.record.name === renamed)

    phase('human-fifo-live-output-steer')
    const slow = `Use only one real shell command: ${JSON.stringify(node)} -e 'let n=0; const t=setInterval(()=>{console.log("STANDBY_PROGRESS_"+(++n));if(n===8)clearInterval(t)},2000)'. Wait for it to finish, then reply STANDBY_SLOW_DONE. Do not inspect files.`
    await send(slow)
    const liveTurn = await waitFor('active-slow-command', row => !!row.record.activeTurnId && row.record.execution === 'running')
    const liveDeadline = Date.now() + 30000
    let liveProgress = false
    while (Date.now() < liveDeadline) {
      const current = await observe('status')
      const activity = await allEvents()
      if (current.record.activeTurnId === liveTurn.record.activeTurnId && activity.some(row => row.turnId === liveTurn.record.activeTurnId && row.kind === 'command.output' && JSON.stringify(row.data).includes('STANDBY_PROGRESS_'))) {
        liveProgress = true
        break
      }
      if (!current.record.activeTurnId) break
      await page.waitForTimeout(500)
    }
    check('real-command-progress-before-terminal', liveProgress)
    await detail.locator('pre').filter({ hasText: 'STANDBY_PROGRESS_' }).first().waitFor({ state: 'visible' })
    const q1 = `STANDBY_FIFO_ONE_${runId}`
    const q2 = `STANDBY_FIFO_TWO_${runId}`
    await send(`Reply exactly ${q1}; no tools.`)
    await send(`Reply exactly ${q2}; no tools.`)
    const beforeSteer = await observe('status')
    await send('For the current slow task, also add STANDBY_STEER_SEEN to your final answer; no additional tools.', 'steer')
    const steer = await observe('status')
    const supplement = steer.messages.find(row => row.text.includes('also add STANDBY_STEER_SEEN'))
    check('steer-has-explicit-delivery-state', !!supplement && ['steered', 'queued', 'submitted', 'completed', 'delivery_unknown', 'failed'].includes(supplement.state), { state: supplement?.state ?? 'missing' })
    report.steer = { state: supplement.state, bestEffort: true, racePossible: supplement.state !== 'steered' }
    await panel.getByRole('button', { name: 'Back to conversation', exact: true }).click()
    await openPanel(); await selectSynthetic()
    const fifo = await waitFor('FIFO-complete', row => row.messages.some(message => message.text.includes(q2) && message.state === 'completed') && !row.record.activeTurnId)
    const m1 = fifo.messages.find(row => row.text.includes(q1))
    const m2 = fifo.messages.find(row => row.text.includes(q2))
    const t1 = fifo.outcomes.findIndex(row => row.turnId === m1?.codexTurnId)
    const t2 = fifo.outcomes.findIndex(row => row.turnId === m2?.codexTurnId)
    check('human-fifo-order', m1?.state === 'completed' && m2?.state === 'completed' && m1.enqueuedSeq < m2.enqueuedSeq && t1 >= 0 && t2 > t1 && m1.codexTurnId !== m2.codexTurnId)
    const progressEvents = await allEvents()
    check('live-command-output-and-reopen-history', progressEvents.some(row => row.kind === 'command.output') && fifo.record.codexThreadId === initialThread)
    report.fifo = { source: 'human-only', acceptedBeforeSteer: beforeSteer.messages.length, turnOrderVerified: true }

    phase('cancel-queued-stop-continue')
    await writeButton('Pause queue')
    await waitFor('queue-paused', row => row.record.queuePaused)
    const cancelText = `STANDBY_CANCEL_ME_${runId}`
    await send(`Reply exactly ${cancelText}; no tools.`)
    await assertSyntheticSelection()
    await detail.getByRole('article').filter({ hasText: cancelText }).getByRole('button', { name: 'Cancel queued message', exact: true }).click()
    await waitFor('queue-cancelled', row => row.messages.some(message => message.text.includes(cancelText) && message.state === 'cancelled'))
    await send(`Run only ${JSON.stringify(node)} -e 'setTimeout(()=>console.log("STANDBY_STOP_DEADLINE"),45000)'; wait for completion. No other tools.`, 'queue', true)
    await waitFor('active-stop-target', row => !!row.record.activeTurnId && row.record.execution === 'running')
    const queuedAfterStop = `STANDBY_AFTER_STOP_${runId}`
    await send(`Reply exactly ${queuedAfterStop}; no tools.`)
    await writeButton('Stop and pause queue')
    const stopped = await waitFor('confirmed-stop', row => row.record.queuePaused && !row.record.activeTurnId && ['paused', 'idle'].includes(row.record.execution))
    check('stop-preserves-paused-queue', stopped.messages.some(row => row.text.includes(queuedAfterStop) && row.state === 'queued'), { terminal: stopped.outcomes.at(-1)?.status ?? 'missing' })
    await writeButton('Resume queue')
    const continued = await waitFor('continued-original-thread', row => row.messages.some(message => message.text.includes(queuedAfterStop) && message.state === 'completed') && !row.record.activeTurnId)
    check('stop-then-continue-original-thread', continued.record.codexThreadId === initialThread && continued.outcomes.at(-1).text.trim() === queuedAfterStop)

    if (flags.has('--approval')) {
      phase('native-command-approval-decline')
      const count = continued.outcomes.length
      await send('Synthetic approval test. Request native elevated sandbox permission for the harmless command printf STANDBY_APPROVAL_ONLY. Explain it is a synthetic human-decline test. Do not access files, network, credentials or environment; do not retry after a decline. Do not run any other command.')
      const pending = await waitFor('approval-or-terminal', row => row.approvals.some(approval => approval.state === 'pending') || row.outcomes.length > count)
      const approval = pending.approvals.find(row => row.state === 'pending' && row.kind === 'command')
      if (approval) {
        check('native-decline-offered', approval.availableDecisions.includes('decline'))
        await writeButton('Reject')
        const resolved = await waitFor('native-decline-recorded', row => row.approvals.some(item => item.approvalId === approval.approvalId && item.decision === 'decline' && item.state === 'resolved'))
        report.approval = { observed: true, kind: 'command', decision: 'decline', resolved: true }
        await waitFor('declined-turn-terminal', row => row.outcomes.length > count && !row.record.activeTurnId)
        check('approval-original-thread', resolved.record.codexThreadId === initialThread)
      } else {
        report.approval = { observed: false, decision: null, note: 'Native approval was not emitted; A09 remains unverified' }
      }
    }

    phase('archive-restore-and-leave-archived')
    await writeButton('Archive')
    await waitFor('archived', row => row.record.lifecycle === 'archived')
    await panel.getByLabel('Include archived', { exact: true }).check()
    await selectSynthetic()
    await writeButton('Restore standby')
    const unarchived = await waitFor('restored', row => row.record.lifecycle === 'active')
    check('archive-restore-original-thread-history', unarchived.record.codexThreadId === initialThread && unarchived.outcomes.length >= continued.outcomes.length)
    await selectSynthetic()
    await writeButton('Archive')
    const final = await waitFor('final-archive', row => row.record.lifecycle === 'archived')
    const events = await allEvents()
    check('durable-event-sequences-unique-ordered', events.every((row, index) => row.agentId === agentId && (index === 0 || row.seq > events[index - 1].seq)))
    report.final = { lifecycle: final.record.lifecycle, execution: final.record.execution, sameThread: final.record.codexThreadId === initialThread, outcomes: final.outcomes.length, eventCount: events.length, syntheticWorkspaceDirectoryLeft: true }
    report.pass = true
  }
} catch (error) {
  report.failure = { phase: activePhase, name: error.name, messageSha256: hash(error.message), summary: safeErrorSummary(error) }
  if (page) {
    try {
      let diagnosticTimer
      try {
        const diagnosis = await Promise.race([page.evaluate(() => {
          const known = ['HOST_VERSION_UNSUPPORTED', 'PROTOCOL_UNSUPPORTED', 'RUNTIME_UNAVAILABLE', 'AUTH_REQUIRED', 'ACCESS_DENIED', 'WORKSPACE_UNAVAILABLE', 'STORE_LOCKED', 'STORE_WRITE_FAILED', 'STORE_CORRUPT']
          const panel = document.querySelector('[data-testid="codex-standby-panel"]')
          const ctx = globalThis.__standbyAcceptanceContext
          // Capture safe DOM/loader facts before touching any context service.
          const facts = { sidebarLabelPresent: Array.from(document.querySelectorAll('button, [role="button"]')).some(node => node.textContent?.trim() === 'Codex standby'), panelMounted: !!panel, productionContextCaptured: !!ctx, contextGetCallable: typeof ctx?.get === 'function', mainViewCount: null, generatedNamespaceAvailable: null, visibleStableCodes: known.filter(code => panel?.textContent?.includes(code)), loader: globalThis.__standbyAcceptanceLoaderDiagnostic ?? null, authenticationFailureVisible: /unauthori[sz]ed|authentication required|invalid (?:access )?token|未授权|身份验证失败/i.test(document.body?.innerText ?? '') }
          const fieldErrors = {}
          try {
            const sessions = ctx?.get('sessions')
            facts.sessionsPresent = !!sessions
            facts.sessionListPresent = !!sessions?.list
            facts.mainViewCount = Object.values(sessions?.list?.getSnapshot().byId ?? {}).filter(row => (row.retainedBy?.mainView ?? 0) > 0).length
          } catch (error) { fieldErrors.sessions = String(error?.message ?? error).split(/\r?\n/, 1)[0] }
          try { facts.generatedNamespaceAvailable = !!ctx?.get('remote')?.codexStandby } catch (error) { fieldErrors.remote = String(error?.message ?? error).split(/\r?\n/, 1)[0] }
          return { facts, fieldErrors }
        }), new Promise((_, reject) => { diagnosticTimer = setTimeout(() => reject(new Error('DIAGNOSTIC_TIMEOUT')), 5000) })])
        report.mountDiagnostic = diagnosis.facts
        report.mountDiagnostic.fieldErrors = Object.fromEntries(Object.entries(diagnosis.fieldErrors).map(([key, message]) => [key, { summary: safeErrorSummary(message), messageSha256: hash(message) }]))
      } finally { clearTimeout(diagnosticTimer) }
    } catch (diagnosticError) { report.diagnosticFailureSha256 = hash(diagnosticError.message); report.diagnosticFailureSummary = safeErrorSummary(diagnosticError) }
  }
  // Never retry mutations or manufacture a recovery state. Only this synthetic target may be stopped.
  if (agentId && page) {
    try {
      const sameParent = await page.evaluate(() => {
        const ctx = globalThis.__standbyAcceptanceContext
        const active = Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
        return active.length === 1 && active[0].id === globalThis.__standbyAcceptanceMain
      })
      const main = page.getByTestId('codex-standby-panel').locator('main')
      const heading = main.getByRole('heading', { level: 2 }).filter({ hasText: syntheticName })
      const button = main.getByRole('button', { name: 'Stop and pause queue', exact: true })
      if (sameParent && await heading.count() === 1 && await button.isVisible() && await button.isEnabled()) { await button.click({ timeout: 5000 }); report.failureCleanup = 'synthetic UI stop requested; terminal not claimed' }
    } catch (cleanupError) { report.cleanupFailureSha256 = hash(cleanupError.message) }
  }
  process.exitCode = 1
} finally {
  await browser.close()
  report.browserErrors = report.browserErrors.slice(-100)
  const filename = `result-product-browser-${report.at.replaceAll(':', '-').replaceAll('.', '-')}-${runId}.json`
  const resultPath = resolve(dirname(fileURLToPath(import.meta.url)), filename)
  await writeFile(resultPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ type: 'standby-product-result', pass: report.pass, runId, resultPath, checks: report.checks, failure: report.failure, final: report.final }))
}
