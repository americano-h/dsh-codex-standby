// Preparation only. Explicit --run; stdin is one authenticated Desktop URL, never argv.
// Public production loader/Remote only. No fake Codex, Agent, approval or private runtime.
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const flags = new Set(process.argv.slice(2))
if (flags.has('--help')) {
  console.log('Preparation-only A04/A11-running/A12 runner. Explicit --run [--headed]; authenticated HTTP(S) Desktop URL only via stdin. Creates two blank server-minted parents and one real standby. Uses real Codex sleep 15 and a human steer marker; human approval/input retains resources without answering. No retry, reconcile, replacement or user history. Sanitized exclusive evidence; this is scenario coverage, not full A01–A18 acceptance.')
  process.exit(0)
}
if (!flags.has('--run') || [...flags].some(flag => !['--run', '--headed'].includes(flag))) throw new Error('Explicit --run required; unsupported flags refused')
const runNonce = randomUUID()
const hash = value => createHash('sha256').update(String(value)).digest('hex')
const report = {
  kind: 'production-desktop-steer', at: new Date().toISOString(), pass: false,
  productionLoader: 'dsh-codex-standby/client', runSha256: hash(runNonce),
  passMeaning: 'Real A04 steer ACK plus same-turn marker completion, A11 running archive rejection, A12 synthetic cross-parent denial/filtering plus unchanged settled state and owned cleanup. No UI steer, private ACK, A06 or full product acceptance claim.',
  confirmationMeaning: 'Send receipt is queued; later public message state steered bound to original active turn proves acknowledged delivery. Final completed marker on that turn proves Codex consumed it. List is parent-filtered, not ACCESS_DENIED.',
  acceptance: { A04: 'not exercised', A11running: 'not exercised', A12: 'not exercised' }, checks: [], cleanup: [], browserErrors: [],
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
    globalThis.__standbySteerDiagnostic = diagnostic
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
              name: 'codex-standby-steer-observer',
              inject: ['remote', 'remote.session', 'remote.workspace', 'remote.codexStandby', 'sessions', 'workspaces'],
              apply(childCtx) {
                diagnostic.childApplied = true
                globalThis.__standbySteerContext = childCtx
                childCtx.effect(() => () => { if (globalThis.__standbySteerContext === childCtx) delete globalThis.__standbySteerContext }, 'steer observer cleanup')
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
    const ctx = globalThis.__standbySteerContext
    return ctx && ctx.get('workspaces').list.getSnapshot().phase === 'ready' && Object.values(ctx.get('sessions').list.getSnapshot().byId).some(row => (row.retainedBy.mainView ?? 0) > 0)
  }, undefined, { timeout: 30000 })
  report.loader = await page.evaluate(() => globalThis.__standbySteerDiagnostic)
  const result = await page.evaluate(async ({ runNonce }) => {
    const ctx = globalThis.__standbySteerContext, remote = ctx.get('remote'), api = remote.codexStandby
    const checks = [], cleanup = [], acceptance = { A04: 'incomplete', A11running: 'incomplete', A12: 'incomplete' }
    const digest = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value))))].map(v => v.toString(16).padStart(2, '0')).join('')
    const stable = value => JSON.stringify(value)
    const localFailures = new WeakMap()
    const fail = code => { const error = new Error(code); localFailures.set(error, code); return error }
    const check = (name, pass, detail = {}) => { checks.push({ name, pass: !!pass, detail }); if (!pass) throw fail('CHECK_FAILED') }
    const pending = new Set()
    let uncertain = false, humanBlocked = false, failure, stage = 'initial'
    let workspaceId, baselineMain, parentId, foreignParentId, standbyId, threadId, originalTurnId
    const standbyName = `standby-steer-${runNonce}`
    const marker = `STANDBY_STEER_${runNonce.replaceAll('-', '')}`
    const knownCodes = new Set(['codexStandby/ACCESS_DENIED', 'codexStandby/DELIVERY_UNKNOWN', 'codexStandby/AUTH_REQUIRED', 'codexStandby/RUNTIME_UNAVAILABLE', 'codexStandby/WORKSPACE_UNAVAILABLE', 'codexStandby/AGENT_ARCHIVED', 'codexStandby/STORE_WRITE_FAILED', 'codexStandby/PROCESS_EXITED', 'gateway/bad-request', 'gateway/internal', 'gateway/unavailable', 'gateway/unauthorized', 'gateway/forbidden', 'workspace/session-active', 'session/not-found'])
    const call = async (fn, mutation = false, expectedRejection) => {
      if (mutation && (uncertain || pending.size || humanBlocked)) throw fail('MUTATION_BLOCKED')
      const promise = Promise.resolve().then(fn)
      if (mutation) { pending.add(promise); promise.then(() => pending.delete(promise), () => pending.delete(promise)) }
      let timer
      try {
        const value = await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(fail('RPC_TIMEOUT')), 20000) })])
        if (expectedRejection && value?.ok === false && value.error?.code === expectedRejection) return { code: expectedRejection }
        if (!value?.ok) throw fail(knownCodes.has(value?.error?.code) ? value.error.code : 'REMOTE_FAILURE')
        if (expectedRejection) throw fail('EXPECTED_REJECTION_NOT_OBSERVED')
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
    const allowedSleep = command => typeof command === 'string' && /^(?:(?:\/bin\/)?sleep 15|\/bin\/(?:zsh|bash|sh) -lc ["'](?:\/bin\/)?sleep 15["'])$/.test(command.trim())
    const audit = async () => {
      const rows = await events()
      if (rows.some(row => row.kind === 'file.changed' || row.kind === 'approval.pending')) throw fail('UNEXPECTED_SIDE_EFFECT_RETAINED')
      if (rows.some(row => row.kind === 'tool.activity' && !['userMessage', 'plan', 'contextCompaction'].includes(row.data?.type))) throw fail('UNEXPECTED_TOOL_RETAINED')
      const commands = rows.filter(row => ['command.started', 'command.completed'].includes(row.kind))
      if (commands.some(row => row.turnId !== originalTurnId || !allowedSleep(row.data?.details?.command))) throw fail('UNEXPECTED_COMMAND_RETAINED')
      return rows
    }
    const verifyParent = value => {
      check('fresh-server-minted-parent', typeof value.sessionId === 'string' && value.sessionId.length > 0 && value.sessionId !== baselineMain && value.sessionId !== parentId)
      return value.sessionId
    }
    try {
      const mains = mainRows()
      check('one-current-mainView', mains.length === 1)
      baselineMain = mains[0].id
      const workspaces = ctx.get('workspaces').list.getSnapshot().items.filter(row => row.sessionIds.includes(baselineMain))
      check('one-registered-current-workspace', workspaces.length === 1)
      workspaceId = workspaces[0].workspaceId
      stage = 'parent-create'
      parentId = verifyParent(await call(() => remote.session.create({ workspaceId }), true))
      stage = 'foreign-parent-create'
      foreignParentId = verifyParent(await call(() => remote.session.create({ workspaceId }), true))
      for (const ownedParent of [parentId, foreignParentId]) {
        const empty = await call(() => api.list(ownedParent, undefined, 200, true))
        check('fresh-parent-no-standby', empty.records.length === 0 && empty.nextCursor === null)
      }
      stage = 'A04-create'
      const createRequest = 'steer-create-' + runNonce
      const created = await call(() => api.create(parentId, createRequest, standbyName, 'Run exactly one command: sleep 15. Do not read or write files, access the network, or run any other command. Wait for the command to finish. If a later user instruction arrives during this command, follow that instruction in your final reply after the command finishes; otherwise reply DONE.'), true)
      if (typeof created.agentId !== 'string' || !created.agentId) throw fail('INVALID_STANDBY_RECEIPT_RETAINED')
      standbyId = created.agentId
      receipt(created, createRequest, 'queued', true)
      const running = await wait(async snapshot => {
        if (snapshot.outcomes.length) throw fail('TURN_FINISHED_BEFORE_STEER')
        const message = snapshot.messages.find(row => row.messageId === created.messageId)
        if (snapshot.record.execution !== 'running' || !snapshot.record.activeTurnId || message?.codexTurnId !== snapshot.record.activeTurnId || message.state !== 'submitted') return false
        originalTurnId = snapshot.record.activeTurnId
        threadId = snapshot.record.codexThreadId
        const rows = await audit()
        return rows.some(row => row.turnId === originalTurnId && row.kind === 'command.started' && allowedSleep(row.data?.details?.command)) && !rows.some(row => row.turnId === originalTurnId && row.kind === 'command.completed')
      }, 120000)
      check('A04-real-command-running-original-turn', typeof threadId === 'string' && running.messages.length === 1)
      stage = 'A11-running-archive-reject'
      const archiveBefore = await state()
      const beforeEvents = await audit()
      check('A11-archive-trigger-still-running', archiveBefore.record.execution === 'running' && archiveBefore.record.activeTurnId === originalTurnId && !beforeEvents.some(row => row.turnId === originalTurnId && row.kind === 'command.completed'))
      const rejected = await call(() => api.archive(parentId, standbyId, 'steer-running-archive-' + runNonce), true, 'codexStandby/DELIVERY_UNKNOWN')
      check('A11-running-archive-definitely-rejected', rejected.code === 'codexStandby/DELIVERY_UNKNOWN', { code: rejected.code })
      const archiveAfter = await state()
      check('A11-rejection-active-state-invariants', stable(archiveBefore) === stable(archiveAfter) && archiveAfter.record.lifecycle === 'active' && archiveAfter.record.revision === archiveBefore.record.revision)
      check('A11-rejection-history-invariants', stable(beforeEvents) === stable(await audit()))
      acceptance.A11running = 'passed: running real command, archive DELIVERY_UNKNOWN rejection, identical public state and event history; race or unknown fails closed'
      stage = 'A04-human-steer'
      const steerRequest = 'newreq-steer-' + runNonce
      const steered = receipt(await call(() => api.send(parentId, standbyId, steerRequest, 'Supplemental instruction: let the current command finish. Do not run any further commands or tools. After it finishes, reply with exactly ' + marker + ' and no other text.', 'steer', false), true), steerRequest, 'queued', true)
      const acknowledged = await wait(snapshot => {
        const message = snapshot.messages.find(row => row.messageId === steered.messageId)
        if (snapshot.outcomes.length) throw fail('STEER_ACK_NOT_OBSERVED_BEFORE_TERMINAL')
        return message?.state === 'steered' && message.codexTurnId === originalTurnId && snapshot.record.activeTurnId === originalTurnId && snapshot.record.execution === 'running'
      }, 30000)
      const steerMessage = acknowledged.messages.find(row => row.messageId === steered.messageId)
      check('A04-public-steer-ack-human-source-request-exact', acknowledged.messages.length === 2 && steerMessage.requestId === steerRequest && steerMessage.source === 'human' && steerMessage.deliveryMode === 'steer' && acknowledged.record.codexThreadId === threadId)
      const completed = await waitIdle(2, 1)
      const final = completed.outcomes[0]
      check('A04-marker-real-terminal-original-turn', final.status === 'completed' && final.turnId === originalTurnId && final.text.trim() === marker && completed.record.codexThreadId === threadId && completed.messages.every(row => row.state === 'completed' && row.codexTurnId === originalTurnId))
      const completedEvents = await audit()
      check('A04-command-completed-and-single-real-terminal', completedEvents.some(row => row.turnId === originalTurnId && row.kind === 'command.completed') && completedEvents.filter(row => row.kind === 'turn.terminal').length === 1 && completedEvents.find(row => row.kind === 'turn.terminal').data?.status === 'completed')
      acceptance.A04 = 'passed: human send queued receipt, public steered state on original active turn, same-turn real completed marker after bounded command. No stop/interrupted or private ACK claim'
      stage = 'A12-cross-parent'
      // All identity inputs below are this run's synthetic receipts, never the real main session.
      // The dummy approval ID is not a pending approval; even an ownership defect cannot answer one.
      const baselineState = await state()
      const baselineHistory = await history(baselineState)
      for (const [method, mutation, invoke] of [
        ['status', false, () => api.status(foreignParentId, standbyId)],
        ['output', false, () => api.output(foreignParentId, standbyId, originalTurnId, undefined, 200)],
        ['events', false, () => api.events(foreignParentId, standbyId, undefined, 200)],
        ['queue', true, () => api.queue(foreignParentId, standbyId, 'foreign-queue-' + runNonce, 'pause', undefined)],
        ['send', true, () => api.send(foreignParentId, standbyId, 'foreign-send-' + runNonce, 'This synthetic foreign request must be rejected.', 'queue', false)],
        ['stop', true, () => api.stop(foreignParentId, standbyId, 'foreign-stop-' + runNonce)],
        ['approve', true, () => api.approve(foreignParentId, standbyId, 'foreign-approve-' + runNonce, 'unknown-approval-' + runNonce, 'decline')],
      ]) {
        stage = 'A12-cross-parent-' + method
        const denied = await call(invoke, mutation, 'codexStandby/ACCESS_DENIED')
        check('A12-' + method + '-denied', denied.code === 'codexStandby/ACCESS_DENIED', { code: denied.code })
        const after = await state()
        check('A12-' + method + '-complete-state-history-unchanged', stable(baselineState) === stable(after) && stable(baselineHistory) === stable(await history(after)))
      }
      stage = 'A12-cross-parent-list'
      for (const includeArchived of [false, true]) {
        const foreignList = await call(() => api.list(foreignParentId, undefined, 200, includeArchived))
        check('A12-list-filtered-no-owned-record', foreignList.records.length === 0 && foreignList.nextCursor === null, { includeArchived })
      }
      const afterList = await state()
      check('A12-list-complete-state-history-unchanged', stable(baselineState) === stable(afterList) && stable(baselineHistory) === stable(await history(afterList)), { snapshotSha256: await digest(stable(baselineState)), historySha256: await digest(stable(baselineHistory)) })
      acceptance.A12 = 'passed: fresh foreign parent status/output/events/queue/send/stop/unknown-approval denied ACCESS_DENIED; list empty for both includeArchived settings; complete settled state and paginated history unchanged. No real approval answered or real-main impersonation'
      stage = 'cleanup-owned-standby'
      const ownedList = await call(() => api.list(parentId, undefined, 200, true))
      check('cleanup-receipt-owned-standby', ownedList.nextCursor === null && ownedList.records.length === 1 && ownedList.records[0].agentId === standbyId && ownedList.records[0].name === standbyName && ownedList.records[0].parentSessionId === parentId)
      const cleanState = await state()
      check('cleanup-idle-no-queued', cleanState.record.execution === 'idle' && settled(cleanState))
      const cleanupRequest = 'steer-cleanup-' + runNonce
      receipt(await call(() => api.archive(parentId, standbyId, cleanupRequest), true), cleanupRequest, 'archive')
      check('cleanup-standby-archive-confirmed', (await state()).record.lifecycle === 'archived')
      cleanup.push({ action: 'owned-standby-archive', pass: true })
      stage = 'cleanup-owned-parents'
      for (const ownedParent of [foreignParentId, parentId]) {
        const current = mainRows()
        if (current.length !== 1) throw fail('MAINVIEW_UNCERTAIN_PARENT_RETAINED')
        if (current[0].id === ownedParent) cleanup.push({ action: 'owned-parent-retain', pass: true, reason: 'SYNTHETIC_IS_MAINVIEW' })
        else {
          const archivedParent = await call(() => remote.workspace.archiveSession({ sessionId: ownedParent }), true)
          check('cleanup-parent-archive-confirmed', Array.isArray(archivedParent.archivedSessionIds) && archivedParent.archivedSessionIds.includes(ownedParent))
          cleanup.push({ action: 'owned-parent-archive', pass: true })
        }
      }
      stage = 'complete'
    } catch (caught) {
      failure = { code: localFailures.get(caught) ?? 'RUN_FAILED', stage, messageSha256: await digest(caught?.message ?? String(caught)) }
      cleanup.push({ action: 'owned-resources-retain', pass: false, reason: humanBlocked ? 'HUMAN_REQUIRED' : uncertain || pending.size ? 'MUTATION_UNCERTAIN' : 'SCENARIO_INCOMPLETE' })
    }
    return {
      pass: !failure && stage === 'complete', checks, cleanup, acceptance, failure, stage,
      humanBlocked, mutationUncertain: uncertain || pending.size > 0,
      ids: { workspaceSha256: workspaceId ? await digest(workspaceId) : null, parentSha256: parentId ? await digest(parentId) : null, foreignParentSha256: foreignParentId ? await digest(foreignParentId) : null, standbySha256: standbyId ? await digest(standbyId) : null, threadSha256: threadId ? await digest(threadId) : null, originalTurnSha256: originalTurnId ? await digest(originalTurnId) : null },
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
  const resultFile = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-steer-${stamp}-${runNonce}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { mode: 0o600, flag: 'wx' })
  console.log(JSON.stringify({ kind: report.kind, pass: report.pass, checks: report.checks.length, resultFile }))
  process.exitCode = report.pass ? 0 : 1
}
