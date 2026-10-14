// Preparation only. Explicit --run; stdin is one authenticated Desktop URL, never argv.
// Public production loader/Remote only. No fake Codex, Agent, approval or private runtime.
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const flags = new Set(process.argv.slice(2))
if (flags.has('--help')) {
  console.log('Preparation-only A02/A06/A11 runner. Explicit --run [--headed]; authenticated HTTP(S) Desktop URL only via stdin. Creates at most one blank server-minted parent and one real standby. Uses real Codex sleep 90 for interrupt evidence; human approval/input retains resources without answering. No retry, reconcile, replacement or user history. Sanitized exclusive evidence; this is scenario coverage, not full A01–A18 acceptance.')
  process.exit(0)
}
if (!flags.has('--run') || [...flags].some(flag => !['--run', '--headed'].includes(flag))) throw new Error('Explicit --run required; unsupported flags refused')
const runNonce = randomUUID()
const hash = value => createHash('sha256').update(String(value)).digest('hex')
const report = {
  kind: 'production-desktop-lifecycle', at: new Date().toISOString(), pass: false,
  productionLoader: 'dsh-codex-standby/client', runSha256: hash(runNonce),
  passMeaning: 'Only the real A02 multi-turn, A06 interrupted-running-command/resume, and A11 idle archive/restore scenarios plus owned cleanup. A11 running archive rejection and full product acceptance remain uncovered.',
  confirmationMeaning: 'Public interrupted terminal on the original turn, activeTurnId null, execution paused and queuePaused true; private interrupt intent/ACK is not exposed by status.',
  acceptance: { A02: 'not exercised', A06: 'not exercised', A11: 'not exercised' }, checks: [], cleanup: [], browserErrors: [],
}
let raw = ''
for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 16384) throw new Error('Input URL exceeds limit') }
let url
try {
  url = new URL(raw.trim())
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid URL')
} catch { throw new Error('stdin must contain one authenticated HTTP(S) URL') }
raw = ''
const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
let browser
try {
  const { chromium } = require('playwright')
  browser = await chromium.launch({ channel: 'chrome', headless: !flags.has('--headed') })
  const page = await browser.newPage({ locale: 'en-US' })
  page.on('pageerror', caught => report.browserErrors.push({ kind: 'pageerror', messageSha256: hash(caught.message) }))
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) report.browserErrors.push({ kind: message.type(), messageSha256: hash(message.text()) }) })
  // Same public loader observation seam as product-rpc-browser/product-restart-browser.
  await page.addInitScript(() => {
    let loader
    const wrapped = new WeakSet(), factories = new WeakSet()
    const diagnostic = { productionRegistrations: 0, applyInvoked: false, childApplied: false }
    globalThis.__standbyLifecycleDiagnostic = diagnostic
    const wrap = value => {
      if (!value || wrapped.has(value)) return value
      wrapped.add(value)
      let originalLoad = value.load
      const observingLoad = function (registration) {
        if (registration.id !== 'dsh-codex-standby/client' || factories.has(registration.factory)) return originalLoad.call(this, registration)
        diagnostic.productionRegistrations++
        const factory = registration.factory
        const observingFactory = function (require) {
          const exports = factory(require), apply = exports.apply
          if (typeof apply !== 'function') return exports
          const descriptors = Object.getOwnPropertyDescriptors(exports)
          descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...args) {
            diagnostic.applyInvoked = true
            const register = () => ctx.plugin({
              name: 'codex-standby-lifecycle-observer',
              inject: ['remote', 'remote.session', 'remote.workspace', 'remote.codexStandby', 'sessions', 'workspaces'],
              apply(childCtx) {
                diagnostic.childApplied = true
                globalThis.__standbyLifecycleContext = childCtx
                childCtx.effect(() => () => { if (globalThis.__standbyLifecycleContext === childCtx) delete globalThis.__standbyLifecycleContext }, 'lifecycle observer cleanup')
              },
            })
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
  if (await page.evaluate(() => /authentication required|unauthori[sz]ed|invalid (?:access )?token|未授权|身份验证失败/i.test(document.body?.innerText ?? ''))) throw new Error('AUTHENTICATION_FAILURE')
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  try { await welcome.waitFor({ state: 'visible', timeout: 3000 }) } catch { /* Profile may already acknowledge the notice. */ }
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.waitForFunction(() => {
    const ctx = globalThis.__standbyLifecycleContext
    return ctx && ctx.get('workspaces').list.getSnapshot().phase === 'ready' && Object.values(ctx.get('sessions').list.getSnapshot().byId).some(row => (row.retainedBy.mainView ?? 0) > 0)
  }, undefined, { timeout: 30000 })
  report.loader = await page.evaluate(() => globalThis.__standbyLifecycleDiagnostic)
  const result = await page.evaluate(async ({ runNonce }) => {
    const ctx = globalThis.__standbyLifecycleContext, remote = ctx.get('remote'), api = remote.codexStandby
    const checks = [], cleanup = [], acceptance = { A02: 'incomplete', A06: 'incomplete', A11: 'incomplete' }
    const digest = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value))))].map(v => v.toString(16).padStart(2, '0')).join('')
    const stable = value => JSON.stringify(value)
    const localFailures = new WeakMap()
    const fail = code => { const error = new Error(code); localFailures.set(error, code); return error }
    const check = (name, pass, detail = {}) => { checks.push({ name, pass: !!pass, detail }); if (!pass) throw fail('CHECK_FAILED') }
    const pending = new Set()
    let uncertain = false, humanBlocked = false, failure, stage = 'initial'
    let workspaceId, baselineMain, parentId, standbyId, threadId, interruptedTurnId, longMessageId, queuedMessageId
    const standbyName = `standby-lifecycle-${runNonce}`
    const marker = `STANDBY_LIFECYCLE_${runNonce.replaceAll('-', '')}`
    const knownCodes = new Set(['codexStandby/ACCESS_DENIED', 'codexStandby/DELIVERY_UNKNOWN', 'codexStandby/AUTH_REQUIRED', 'codexStandby/RUNTIME_UNAVAILABLE', 'codexStandby/WORKSPACE_UNAVAILABLE', 'codexStandby/AGENT_ARCHIVED', 'codexStandby/STORE_WRITE_FAILED', 'codexStandby/PROCESS_EXITED', 'gateway/bad-request', 'gateway/internal', 'gateway/unavailable', 'gateway/unauthorized', 'gateway/forbidden', 'workspace/session-active', 'session/not-found'])
    const call = async (fn, mutation = false) => {
      if (mutation && (uncertain || pending.size || humanBlocked)) throw fail('MUTATION_BLOCKED')
      const promise = Promise.resolve().then(fn)
      if (mutation) { pending.add(promise); promise.then(() => pending.delete(promise), () => pending.delete(promise)) }
      let timer
      try {
        const value = await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(fail('RPC_TIMEOUT')), 20000) })])
        if (!value?.ok) throw fail(knownCodes.has(value?.error?.code) ? value.error.code : 'REMOTE_FAILURE')
        return value.value
      } catch (caught) { if (mutation) uncertain = true; throw caught } finally { clearTimeout(timer) }
    }
    const mainRows = () => Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    const state = async () => {
      const snapshot = await call(() => api.status(parentId, standbyId)) // arity 2
      checkIdentity(snapshot)
      if (['waiting_approval', 'waiting_input'].includes(snapshot.record.execution) || snapshot.approvals.some(row => ['pending', 'reply_prepared'].includes(row.state))) {
        humanBlocked = true; throw fail('HUMAN_REQUIRED_RETAINED')
      }
      if (['recovery_required', 'unavailable'].includes(snapshot.record.execution) || snapshot.messages.some(row => row.state === 'delivery_unknown') || snapshot.approvals.some(row => row.state === 'unknown')) { uncertain = true; throw fail('RECONCILIATION_REQUIRED_RETAINED') }
      return snapshot
    }
    function checkIdentity(snapshot) {
      const r = snapshot.record
      if (r.agentId !== standbyId || r.parentSessionId !== parentId || r.workspaceId !== workspaceId || r.name !== standbyName || r.parentFrozen || (threadId && r.codexThreadId !== threadId)) throw fail('OWNED_SYNTHETIC_IDENTITY_CHANGED')
    }
    const receipt = (value, requestId, deliveryState, message = false) => {
      check(`receipt-${stage}`, value.accepted === true && value.requestId === requestId && value.agentId === standbyId && value.deliveryState === deliveryState && Number.isSafeInteger(value.revision) && value.revision > 0 && (!message || typeof value.messageId === 'string'), { deliveryState })
      return value
    }
    const send = async (label, text, resume = false) => {
      const request = `lifecycle-${label}-${runNonce}`
      return receipt(await call(() => api.send(parentId, standbyId, request, text, 'queue', resume), true), request, 'queued', true) // arity 6
    }
    const wait = async (predicate, timeout = 180000) => {
      const until = Date.now() + timeout
      while (Date.now() < until) {
        const snapshot = await state()
        if (await predicate(snapshot)) return snapshot
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      throw fail('STATE_TIMEOUT_RETAINED')
    }
    const settled = snapshot => snapshot.record.activeTurnId === null && !snapshot.messages.some(row => ['queued', 'dispatch_prepared', 'submitted', 'steered', 'delivery_unknown'].includes(row.state))
    const waitIdle = (messageCount, outcomeCount) => wait(snapshot => snapshot.record.execution === 'idle' && !snapshot.record.queuePaused && settled(snapshot) && snapshot.messages.length === messageCount && snapshot.outcomes.length === outcomeCount)
    const events = async () => {
      const all = []; let cursor
      for (let pages = 0; pages < 100; pages++) {
        const page = await call(() => api.events(parentId, standbyId, cursor, 200)) // arity 4
        if (page.agentId !== standbyId) throw fail('EVENT_IDENTITY_CHANGED')
        all.push(...page.events)
        if (page.nextCursor === null) return all
        cursor = page.nextCursor
      }
      throw fail('SYNTHETIC_EVENT_LIMIT')
    }
    const output = async turn => {
      const items = []; let cursor, metadata
      for (let pages = 0; pages < 100; pages++) {
        const page = await call(() => api.output(parentId, standbyId, turn, cursor, 200)) // arity 5
        if (page.turnId !== turn) throw fail('OUTPUT_TURN_CHANGED')
        const nextMetadata = { turnId: page.turnId, partial: page.partial, text: page.text, errorCode: page.errorCode }
        if (metadata && stable(metadata) !== stable(nextMetadata)) throw fail('OUTPUT_CHANGED_DURING_PAGE')
        metadata = nextMetadata; items.push(...page.items)
        if (page.nextCursor === null) return { ...metadata, items }
        cursor = page.nextCursor
      }
      throw fail('SYNTHETIC_OUTPUT_LIMIT')
    }
    const history = async snapshot => ({ messages: snapshot.messages, outcomes: snapshot.outcomes, notifications: snapshot.notifications, outputs: await Promise.all(snapshot.outcomes.map(row => output(row.turnId))), events: await events() })
    const recall = 'Do not use tools, commands, files or network. Reply with exactly the token I asked you to remember in our first conversation. No explanation.'
    const outcomeFor = (snapshot, messageId) => {
      const message = snapshot.messages.find(row => row.messageId === messageId)
      return snapshot.outcomes.find(row => row.turnId === message?.codexTurnId)
    }
    const allowedSleep = command => typeof command === 'string' && /^(?:(?:\/bin\/)?sleep 90|\/bin\/(?:zsh|bash|sh) -lc ["'](?:\/bin\/)?sleep 90["'])$/.test(command.trim())
    const audit = async () => {
      const rows = await events()
      if (rows.some(row => row.kind === 'file.changed' || row.kind === 'approval.pending')) throw fail('UNEXPECTED_SIDE_EFFECT_RETAINED')
      if (rows.some(row => row.kind === 'tool.activity' && !['userMessage', 'plan', 'contextCompaction'].includes(row.data?.type))) throw fail('UNEXPECTED_TOOL_RETAINED')
      const commands = rows.filter(row => ['command.started', 'command.completed'].includes(row.kind))
      if (commands.some(row => row.turnId !== interruptedTurnId || !allowedSleep(row.data?.details?.command))) throw fail('UNEXPECTED_COMMAND_RETAINED')
      return rows
    }
    try {
      const mains = mainRows()
      check('one-current-mainView', mains.length === 1)
      baselineMain = mains[0].id
      const workspaces = ctx.get('workspaces').list.getSnapshot().items.filter(row => row.sessionIds.includes(baselineMain))
      check('one-registered-current-workspace', workspaces.length === 1)
      workspaceId = workspaces[0].workspaceId
      stage = 'parent-create'
      // No explicit identity, fork, messages or original user history is supplied.
      const parent = await call(() => remote.session.create({ workspaceId }), true)
      check('fresh-server-minted-parent', typeof parent.sessionId === 'string' && parent.sessionId.length > 0 && parent.sessionId !== baselineMain)
      parentId = parent.sessionId
      check('fresh-parent-empty-standby-list', (await call(() => api.list(parentId, undefined, 200, true))).records.length === 0)
      stage = 'A02-create'
      const request = `lifecycle-create-${runNonce}`
      const created = await call(() => api.create(parentId, request, standbyName, `Do not use tools, commands, files or network. Remember this token for later conversations and reply with exactly ${marker}.`), true) // arity 4
      if (typeof created.agentId !== 'string' || !created.agentId) throw fail('INVALID_STANDBY_RECEIPT_RETAINED')
      standbyId = created.agentId
      receipt(created, request, 'queued', true)
      const first = await waitIdle(1, 1)
      threadId = first.record.codexThreadId
      check('A02-first-marker-real-completed', typeof threadId === 'string' && first.messages[0].messageId === created.messageId && first.messages[0].state === 'completed' && first.outcomes[0].status === 'completed' && first.outcomes[0].text.trim() === marker)
      stage = 'A02-recall'
      const recalled = await send('second-recall', recall)
      const second = await waitIdle(2, 2)
      const secondOutcome = outcomeFor(second, recalled.messageId)
      check('A02-two-distinct-turns-original-thread-marker-recalled', second.record.codexThreadId === threadId && second.messages.every(row => row.state === 'completed') && new Set(second.outcomes.map(row => row.turnId)).size === 2 && secondOutcome?.status === 'completed' && secondOutcome.text.trim() === marker)
      check('A02-no-command-tools', !(await audit()).some(row => row.kind.startsWith('command.')))
      acceptance.A02 = 'scenario passed: fresh standby, two real completed turns, marker recalled without resupply on the original thread'
      stage = 'A06-long-task'
      // Bounded real command has no file/network writes; Codex executes it, not this runner.
      const long = await send('long', 'Run exactly one command: sleep 90. Do not read or write files, access the network, or run any other command. Wait for it to finish before replying DONE. This is an interrupt acceptance task.')
      longMessageId = long.messageId
      await wait(async snapshot => {
        const message = snapshot.messages.find(row => row.messageId === longMessageId)
        if (outcomeFor(snapshot, longMessageId)) throw fail('LONG_TASK_FINISHED_BEFORE_INTERRUPT')
        if (snapshot.record.execution !== 'running' || !snapshot.record.activeTurnId || message?.codexTurnId !== snapshot.record.activeTurnId || message.state !== 'submitted') return false
        interruptedTurnId = snapshot.record.activeTurnId
        const rows = await audit()
        return rows.some(row => row.turnId === interruptedTurnId && row.kind === 'command.started' && allowedSleep(row.data?.details?.command)) && !rows.some(row => row.turnId === interruptedTurnId && row.kind === 'command.completed')
      }, 120000)
      check('A06-real-command-observed-running', true)
      stage = 'A06-queued-followup'
      const queued = await send('queued-recall', recall)
      queuedMessageId = queued.messageId
      const beforeStop = await state()
      const liveEvents = await audit()
      check('A06-stop-trigger-still-running-queued-followup', beforeStop.record.execution === 'running' && beforeStop.record.activeTurnId === interruptedTurnId && beforeStop.messages.find(row => row.messageId === queuedMessageId)?.state === 'queued' && !liveEvents.some(row => row.turnId === interruptedTurnId && row.kind === 'command.completed'))
      stage = 'A06-stop'
      const stopRequest = `lifecycle-stop-${runNonce}`
      receipt(await call(() => api.stop(parentId, standbyId, stopRequest), true), stopRequest, 'stop') // arity 3; receipt alone is NOT confirmation.
      const paused = await wait(snapshot => snapshot.record.execution === 'paused' && snapshot.record.queuePaused && snapshot.record.activeTurnId === null && outcomeFor(snapshot, longMessageId)?.status === 'interrupted', 30000)
      const interruption = outcomeFor(paused, longMessageId)
      const terminal = (await audit()).filter(row => row.turnId === interruptedTurnId && row.kind === 'turn.terminal')
      check('A06-public-terminal-confirmed-queue-paused', interruption.turnId === interruptedTurnId && terminal.length === 1 && terminal[0].data?.status === 'interrupted' && paused.messages.find(row => row.messageId === longMessageId)?.state === 'cancelled' && paused.messages.find(row => row.messageId === queuedMessageId)?.state === 'queued' && paused.messages.find(row => row.messageId === queuedMessageId)?.codexTurnId === null && paused.outcomes.length === 3)
      await new Promise(resolve => setTimeout(resolve, 1000))
      const held = await state()
      check('A06-queued-followup-remains-paused', held.record.queuePaused && held.record.execution === 'paused' && held.record.activeTurnId === null && held.messages.find(row => row.messageId === queuedMessageId)?.state === 'queued' && held.outcomes.length === 3)
      stage = 'A06-resume'
      const resumeRequest = `lifecycle-resume-${runNonce}`
      receipt(await call(() => api.queue(parentId, standbyId, resumeRequest, 'resume', undefined), true), resumeRequest, 'queue') // arity 5; action is resume, not continue.
      const continued = await waitIdle(4, 4)
      const continuedOutcome = outcomeFor(continued, queuedMessageId)
      check('A06-original-thread-continuation-recalled-marker', continued.record.codexThreadId === threadId && continuedOutcome?.status === 'completed' && continuedOutcome.text.trim() === marker && continuedOutcome.turnId !== interruptedTurnId)
      await audit()
      acceptance.A06 = 'scenario passed: real sleep command running, original-turn interrupted terminal, queue paused with followup held, explicit queue resume and marker recall on original thread; private intent ACK not exposed'
      stage = 'A11-history-before'
      const beforeHistory = await history(continued)
      const historySha256 = await digest(stable(beforeHistory))
      stage = 'A11-archive'
      const archiveRequest = `lifecycle-archive-${runNonce}`
      receipt(await call(() => api.archive(parentId, standbyId, archiveRequest), true), archiveRequest, 'archive') // arity 3
      const archived = await state()
      const hidden = await call(() => api.list(parentId, undefined, 200, false)) // arity 4
      const included = await call(() => api.list(parentId, undefined, 200, true))
      check('A11-idle-archive-preserves-full-public-history', archived.record.lifecycle === 'archived' && archived.record.execution === 'paused' && archived.record.queuePaused && archived.record.activeTurnId === null && hidden.records.length === 0 && hidden.nextCursor === null && included.nextCursor === null && included.records.length === 1 && included.records[0].agentId === standbyId && included.records[0].lifecycle === 'archived' && stable(beforeHistory) === stable(await history(archived)), { historySha256 })
      stage = 'A11-restore'
      const restoreRequest = `lifecycle-restore-${runNonce}`
      receipt(await call(() => api.restore(parentId, standbyId, restoreRequest), true), restoreRequest, 'restored') // arity 3
      const restored = await state()
      check('A11-restore-original-thread-history-still-paused', restored.record.lifecycle === 'active' && restored.record.codexThreadId === threadId && restored.record.execution === 'paused' && restored.record.queuePaused && restored.record.activeTurnId === null && stable(beforeHistory) === stable(await history(restored)), { historySha256 })
      stage = 'A11-restored-recall'
      const restoredSend = await send('restored-recall', recall, true)
      const afterRestore = await waitIdle(5, 5)
      const restoredOutcome = outcomeFor(afterRestore, restoredSend.messageId)
      check('A11-restored-thread-recalled-marker', restoredOutcome?.status === 'completed' && restoredOutcome.text.trim() === marker && afterRestore.record.codexThreadId === threadId && stable(afterRestore.outcomes.slice(0, 4)) === stable(continued.outcomes) && stable(afterRestore.messages.slice(0, 4)) === stable(continued.messages))
      await audit()
      acceptance.A11 = 'scenario passed: idle archive/list visibility, restore paused, original identity/thread and all paginated public history unchanged, real recall after restore. Running archive rejection not exercised'
      stage = 'cleanup-owned-standby'
      const owned = await call(() => api.list(parentId, undefined, 200, true))
      check('cleanup-only-receipt-owned-synthetic-standby', owned.nextCursor === null && owned.records.length === 1 && owned.records[0].agentId === standbyId && owned.records[0].name === standbyName && owned.records[0].parentSessionId === parentId)
      const cleanState = await state()
      check('cleanup-standby-safe-idle', cleanState.record.execution === 'idle' && settled(cleanState))
      const cleanupRequest = `lifecycle-cleanup-archive-${runNonce}`
      receipt(await call(() => api.archive(parentId, standbyId, cleanupRequest), true), cleanupRequest, 'archive')
      check('cleanup-owned-standby-archived', (await state()).record.lifecycle === 'archived')
      cleanup.push({ action: 'owned-standby-archive', pass: true })
      stage = 'cleanup-owned-parent'
      const current = mainRows()
      if (current.length !== 1) throw fail('MAINVIEW_UNCERTAIN_PARENT_RETAINED')
      if (current[0].id === parentId) cleanup.push({ action: 'owned-parent-retain', pass: true, reason: 'SYNTHETIC_IS_MAINVIEW' })
      else {
        const parentArchive = await call(() => remote.workspace.archiveSession({ sessionId: parentId }), true)
        check('cleanup-owned-parent-archive-confirmed', Array.isArray(parentArchive.archivedSessionIds) && parentArchive.archivedSessionIds.includes(parentId))
        cleanup.push({ action: 'owned-parent-archive', pass: true })
      }
      stage = 'complete'
    } catch (caught) {
      failure = { code: localFailures.get(caught) ?? 'RUN_FAILED', stage, messageSha256: await digest(caught?.message ?? String(caught)) }
      // Fail closed: no cleanup mutations after failure, human wait, unknown receipt or timeout.
      cleanup.push({ action: 'owned-resources-retain', pass: false, reason: humanBlocked ? 'HUMAN_REQUIRED' : uncertain || pending.size ? 'MUTATION_UNCERTAIN' : 'SCENARIO_INCOMPLETE' })
      if (stage.startsWith('A06') && humanBlocked) acceptance.A06 = 'blocked by real human approval/input; resources safely retained, no approval answered, no continuation sent'
    }
    return {
      pass: !failure && stage === 'complete', checks, cleanup, acceptance, failure, stage,
      humanBlocked, mutationUncertain: uncertain || pending.size > 0,
      ids: { workspaceSha256: workspaceId ? await digest(workspaceId) : null, parentSha256: parentId ? await digest(parentId) : null, standbySha256: standbyId ? await digest(standbyId) : null, threadSha256: threadId ? await digest(threadId) : null, interruptedTurnSha256: interruptedTurnId ? await digest(interruptedTurnId) : null },
      markerSha256: await digest(marker),
    }
  }, { runNonce })
  Object.assign(report, result)
} catch (caught) {
  report.failure = { code: 'BROWSER_RUN_FAILED', messageSha256: hash(caught?.message ?? caught) }
  report.cleanup.push({ action: 'owned-resources-retain', pass: false, reason: 'BROWSER_FAILURE' })
} finally {
  url = undefined
  if (browser) { try { await browser.close() } catch (caught) { report.browserCloseErrorSha256 = hash(caught?.message ?? caught) } }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const resultFile = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-lifecycle-${stamp}-${runNonce}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { mode: 0o600, flag: 'wx' })
  console.log(JSON.stringify({ kind: report.kind, pass: report.pass, checks: report.checks.length, resultFile }))
  process.exitCode = report.pass ? 0 : 1
}
