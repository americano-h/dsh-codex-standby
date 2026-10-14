// Independent monitor-only fork of frozen product-human-approval-browser.mjs. No human simulation.
// stdin only; requires an already installed Playwright. --help never loads it.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.argv.includes('--help')) {
  console.log('Launch only via product-human-approval-monitor.mjs. monitor only: existing owned checkpoint, read-only pending/terminal observation. 175s budget, no retries, no approval answers, no resource cleanup or native file reads. A09 human UI evidence remains manual.')
  process.exit(0)
}
if (process.argv.length !== 2) throw new Error('No runner flags supported')
const sha = value => createHash('sha256').update(String(value)).digest('hex')
// One bounded stdin envelope, not native RPC framing. Auth never enters argv/stdout.
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
const pending = [], queued = []
lines.on('line', value => {
  if (value.length > 32768) { lines.close(); for (const waiter of pending.splice(0)) waiter.reject(new Error('Input exceeds limit')); return }
  const waiter = pending.shift()
  if (waiter) waiter.resolve(value); else queued.push(value)
})
lines.on('close', () => { for (const waiter of pending.splice(0)) waiter.reject(new Error('Input closed')) })
const envelope = () => queued.length ? Promise.resolve(queued.shift()) : new Promise((resolve, reject) => pending.push({ resolve, reject }))
const input = JSON.parse(await envelope())
let url = new URL(input.url); delete input.url
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 128
const validSha = value => /^[a-f0-9]{64}$/.test(value ?? '')
if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || input.mode !== 'monitor' || !validSha(input.expectedMainSha256) || !validSha(input.profileSha256) || !/^[a-f0-9-]{36}$/.test(input.runId) || !Number.isSafeInteger(input.hostPid)) throw new Error('Invalid envelope')
const path = resolve(input.checkpointPath ?? '')
if (dirname(path) !== '/tmp/dsh-standby-dev/desktop-approval-checkpoints' || !/^checkpoint-product-human-approval-[a-f0-9-]{36}\.json$/.test(path.split('/').at(-1))) throw new Error('Invalid private checkpoint path')
let cp = input.checkpoint
const allowed = ['kind', 'schema', 'runId', 'phase', 'profileSha256', 'prepareHostPid', 'createdAt', 'scene', 'sourcePreset', 'preset', 'name', 'marker', 'createRequest', 'workspaceId', 'parentId', 'standbyId', 'threadId', 'messageId', 'initialTurnId', 'readyAt', 'humanPrompt', 'approvalId', 'approvalTurnId', 'humanMessageId', 'approvalGeneration', 'pendingAt', 'failureCode']
function validateCheckpoint(value) {
  if (!value || Object.keys(value).some(key => !allowed.includes(key)) || value.kind !== 'production-human-approval-checkpoint' || value.schema !== 1 || !/^[a-f0-9-]{36}$/.test(value.runId) || value.profileSha256 !== input.profileSha256 || value.prepareHostPid !== input.hostPid || !['allow-once', 'decline', 'expiry-observe'].includes(value.scene) || value.marker !== `STANDBY_APPROVAL_${value.runId.replaceAll('-', '')}` || value.name !== `standby-human-approval-${value.runId}` || value.createRequest !== `approval-ready-${value.runId}` || !id(value.sourcePreset) || !id(value.preset)) throw new Error('Invalid owned checkpoint')
}
validateCheckpoint(cp)
if (input.mode === 'monitor' && (!['ready', 'approval_pending', 'terminal_observed'].includes(cp.phase) || !['workspaceId', 'parentId', 'standbyId', 'threadId', 'messageId', 'initialTurnId'].every(key => id(cp[key])) || !cp.readyAt)) throw new Error('Monitor needs fully ready owned checkpoint')
async function save(patch) {
  const next = { ...cp, ...patch }; validateCheckpoint(next)
  cp = next // Observation state only; never write the owned checkpoint.
}

const report = { kind: 'production-human-approval-monitor-browser', invocationId: input.runId, mode: input.mode, at: new Date().toISOString(), pass: false, phase: cp.phase, stage: 'input_validated', humanUiPositive: false, acceptance: { A09: 'not accepted; manual human UI evidence and remaining negative cases required' }, checks: [], observations: [], mutationUncertain: false, resourcesRetained: false, cleanupRpcAttempted: false, approvalAnswerAttempted: false }
const started = Date.now(), deadline = started + 175000
const fail = code => Object.assign(new Error(code), { probeCode: code })
const budget = () => { if (Date.now() >= deadline) throw fail('TOTAL_DEADLINE'); return Math.max(1, Math.min(10000, deadline - Date.now())) }
const check = (name, pass) => { const old = report.checks.find(row => row.name === name); if (old) old.pass &&= !!pass; else report.checks.push({ name, pass: !!pass }); if (!pass) throw fail('CHECK_FAILED') }
let browser, page, emergency
async function bounded(operation) {
  let timer
  try { return await Promise.race([operation, new Promise((_, reject) => { timer = setTimeout(() => reject(fail('OPERATION_TIMEOUT')), budget()) })]) }
  finally { clearTimeout(timer) }
}
async function remote(method, args, mutation = false) {
  if (mutation) throw fail('READ_ONLY_MUTATION_FORBIDDEN')
  try {
    const result = await bounded(page.evaluate(async ({ method, args }) => {
      const ctx = globalThis.__standbyApprovalContext
      const api = ctx.get('remote')
      if (!['session.projections', 'session.page', 'codexStandby.list', 'codexStandby.status', 'codexStandby.events', 'codexStandby.output'].includes(method)) throw new Error('Observer operation forbidden')
      const [namespace, name] = method.split('.')
      return await api[namespace][name](...args)
    }, { method, args }))
    if (!result?.ok) throw fail(/^(codexStandby|gateway|session|connection)\/[A-Za-z0-9_-]+$/.test(result?.error?.code ?? '') ? result.error.code : 'REMOTE_FAILURE')
    return result.value
  } catch (error) { if (mutation) report.mutationUncertain = true; throw error }
}
async function journal() {
  const baseline = await remote('session.projections', [{ sessionId: cp.parentId }])
  let beforeSeq, events = [], pages = 0
  for (;;) {
    const value = await remote('session.page', [{ address: { kind: 'session', sessionId: cp.parentId }, throughSeq: baseline.asOfSeq, ...(beforeSeq === undefined ? {} : { beforeSeq }), maxMessages: 200 }])
    events = value.records.map(row => row.event).concat(events)
    if (!value.hasMore) return events
    if (++pages > 10 || !value.records.length) throw fail('OWNED_HISTORY_LIMIT')
    beforeSeq = value.records[0].event.seq
  }
}
const terminalParent = events => {
  const starts = events.filter(row => row.type === 'turn/start')
  return starts.length === 1 && starts.every(start => events.some(end => end.type === 'turn/end' && end.data.turn === start.data.turn))
}
async function standbyEvents() {
  let cursor, result = [], pages = 0
  do {
    const value = await remote('codexStandby.events', [cp.parentId, cp.standbyId, cursor, 200])
    result.push(...value.events); cursor = value.nextCursor
    if (++pages > 25) throw fail('OWNED_EVENT_LIMIT')
  } while (cursor !== null)
  return result
}
const command = () => `printf '${cp.marker}\\n'`
const humanPrompt = () => `Use exec_command exactly once with cmd ${JSON.stringify(command())} and sandbox_permissions "require_escalated", with justification "One harmless printf for the human approval acceptance scene". Do not use any other tools, files, network, environment reads, or delegation. Wait for the human to decide in the production panel; do not bypass approval, retry after rejection, or request acceptForSession. If the decision rejects/cancels the command, stop and report that decision without another command. After an allowed command finishes, reply exactly ${cp.marker}_DONE.`
function displayForms(value) {
  const single = `'${value.replaceAll("'", "'\\''")}'`
  const double = `"${value.replace(/[\\"$`]/g, token => `\\${token}`)}"`
  return [value, ...['/bin/sh', '/bin/bash', '/bin/zsh'].flatMap(shell => [`${shell} -lc ${single}`, `${shell} -lc ${double}`])]
}
async function observe(state) {
  const active = state.approvals.filter(row => ['pending', 'reply_prepared', 'unknown'].includes(row.state))
  const ui = await bounded(page.evaluate(marker => {
    // DOM metadata only. Never invoke an approval method or click a decision button.
    const text = document.body?.innerText ?? ''
    const labels = [...document.querySelectorAll('button')].filter(button => button.getClientRects().length).map(button => button.textContent?.trim())
    return { nonceVisible: text.includes(marker), allowOnceVisible: labels.some(value => ['Allow once', '允许本次'].includes(value)), rejectVisible: labels.some(value => ['Reject', '拒绝'].includes(value)) }
  }, cp.marker))
  report.observations.push({ at: new Date().toISOString(), execution: state.record.execution, activeTurnSha256: state.record.activeTurnId ? sha(state.record.activeTurnId) : null, threadSha256: sha(state.record.codexThreadId), generation: state.record.generation, messages: state.messages.map(row => ({ messageSha256: sha(row.messageId), source: row.source, state: row.state })), approvals: state.approvals.map(row => ({ approvalSha256: sha(row.approvalId), state: row.state, decision: ['accept', 'decline', 'cancel', 'acceptForSession'].includes(row.decision) ? row.decision : null, generation: row.generation })), ui })
  if (report.observations.length > 500) report.observations.shift()
  return active
}
async function run() {
  report.stage = 'playwright_load'
  const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
  const { chromium } = require('playwright')
  report.stage = 'browser_launch'
  browser = await bounded(chromium.launch({ channel: 'chrome', headless: !input.headed }))
  report.stage = 'page_create'
  page = await bounded(browser.newPage({ locale: 'en-US' }))
  await page.addInitScript(() => {
    let loader
    const seen = new WeakSet(), factories = new WeakSet()
    const diagnostic = { loadReassignments: 0, registrations: 0, factoryMaterialized: false, applyInvoked: false, observerRegistered: false, observerApplied: false }
    globalThis.__standbyApprovalDiagnostic = diagnostic
    const wrap = value => {
      if (!value || seen.has(value)) return value
      seen.add(value)
      let original = value.load
      const observingLoad = function (registration) {
        if (registration.id !== 'dsh-codex-standby/client' || factories.has(registration.factory)) return original.call(this, registration)
        diagnostic.registrations++
        const factory = registration.factory
        const observingFactory = function (require) {
          diagnostic.factoryMaterialized = true
          const exports = factory(require), apply = exports.apply
          if (typeof apply !== 'function') return exports
          const descriptors = Object.getOwnPropertyDescriptors(exports)
          descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...args) {
            diagnostic.applyInvoked = true
            const install = () => { diagnostic.observerRegistered = true; return ctx.plugin({ name: 'standby-human-approval-observer', inject: ['remote', 'remote.session', 'remote.codexStandby', 'sessions', 'workspaces'], apply(childCtx) {
              diagnostic.observerApplied = true
              globalThis.__standbyApprovalContext = childCtx
              childCtx.effect(() => () => { if (globalThis.__standbyApprovalContext === childCtx) delete globalThis.__standbyApprovalContext }, 'human approval read observer')
            } }) }
            const result = apply.call(this, ctx, ...args)
            if (result && typeof result.then === 'function') return result.then(value => { install(); return value })
            install(); return result
          } }
          return Object.create(Object.getPrototypeOf(exports), descriptors)
        }
        factories.add(observingFactory)
        return original.call(this, { ...registration, factory: observingFactory })
      }
      Object.defineProperty(value, 'load', { configurable: true, enumerable: true, get: () => observingLoad, set: next => { original = next; diagnostic.loadReassignments++ } })
      return value
    }
    Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, get: () => loader, set: value => { loader = wrap(value) } })
  })
  emergency = setTimeout(() => { report.deadlineReached = true; void browser.close().catch(() => {}) }, Math.max(1, deadline - Date.now()))
  report.stage = 'page_navigation'
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: budget() }); url = undefined
  report.stage = 'observer_context_wait'
  await page.waitForFunction(() => !!globalThis.__standbyApprovalContext, undefined, { timeout: budget() })
  report.stage = 'public_context_ready_wait'
  await page.waitForFunction(() => { const ctx = globalThis.__standbyApprovalContext; return ctx.get('sessions').list.getSnapshot().phase === 'ready' && ctx.get('workspaces').list.getSnapshot().phase === 'ready' }, undefined, { timeout: budget() })
  report.stage = 'owned_parent_read'
  const owned = await remote('session.projections', [{ sessionId: cp.parentId }])
  check('same-owned-copied-preset', owned.values.agentPreset === cp.preset)
  report.resourcesRetained = true
  report.stage = 'manual_scene_observe'
  check('checkpoint-human-followup-prompt-exact', cp.humanPrompt === humanPrompt())
  report.operatorInstructions = { parentSha256: sha(cp.parentId), copiedPresetSha256: sha(cp.preset), standbyName: cp.name, prompt: cp.humanPrompt, scene: cp.scene, action: 'In the actual production GUI manually select this owned parent, open Codex standby, choose this standby, send the exact prompt as next turn, then click the real native decision once. This observer never sends or answers it. Retain helper and plugin.' }
  // Intentionally no UI navigation: the operator selects the owned parent in their GUI.
  // An isolated observer browser cannot establish the operator actually clicked.
  for (;;) {
    budget()
    const state = await remote('codexStandby.status', [cp.parentId, cp.standbyId])
    check('same-original-owned-thread', state.record.codexThreadId === cp.threadId && state.record.parentSessionId === cp.parentId && state.record.agentId === cp.standbyId && state.record.workspaceId === cp.workspaceId)
    const parentEvents = await journal()
    check('parent-still-terminal-no-additional-turn', terminalParent(parentEvents))
    const approvalTypes = ['approval/asked', 'approval/decided', 'approval/request', 'approval/policy']
    report.parentApprovalEventCounts = Object.fromEntries(approvalTypes.map(type => [type, parentEvents.filter(row => row.type === type).length]))
    report.parentPolicyMetadata = parentEvents.filter(row => row.type === 'approval/policy').map(row => ({ seq: row.seq, policy: ['ask', 'never'].includes(row.data?.policy) ? row.data.policy : 'other', delegated: row.data?.source === 'delegation' }))
    check('no-parent-approval-request-or-decision-events', !parentEvents.some(row => ['approval/asked', 'approval/decided', 'approval/request'].includes(row.type)))
    const active = await observe(state)
    if (state.messages.length > 2 || state.approvals.length > 1 || active.length > 1) throw fail('MULTIPLE_FOLLOWUPS_OR_APPROVALS')
    const human = state.messages.find(row => row.messageId !== cp.messageId)
    if (human) {
      check('one-exact-human-queued-followup-after-ready', human.source === 'human' && human.text === cp.humanPrompt && human.deliveryMode === 'queue' && Date.parse(human.createdAt) >= Date.parse(cp.readyAt))
      const approval = state.approvals[0]
      if (approval) {
        check('one-harmless-command-approval-original-thread', approval.kind === 'command' && approval.agentId === cp.standbyId && approval.threadId === cp.threadId && approval.turnId === human.codexTurnId && displayForms(command()).includes(approval.scope?.command) && approval.scope?.cwd === state.record.cwdRealpath && approval.availableDecisions.includes('accept') && approval.availableDecisions.includes('decline'))
        if (cp.approvalId) check('same-saved-approval-id-and-generation', approval.approvalId === cp.approvalId && approval.generation === cp.approvalGeneration)
        if (approval.state === 'pending') {
          check('native-waiting-valid-current-generation', state.record.execution === 'waiting_approval' && state.record.activeTurnId === approval.turnId && state.record.generation === approval.generation)
          await save({ phase: 'approval_pending', approvalId: approval.approvalId, approvalTurnId: approval.turnId, humanMessageId: human.messageId, approvalGeneration: approval.generation, pendingAt: cp.pendingAt ?? new Date().toISOString() })
          report.phase = cp.phase; report.pass = true
          report.passMeaning = 'One owned native pending approval observed after both initial turns ended; pending resource preserved. No human decision acceptance.'
          break
        }
        if (['resolved', 'expired'].includes(approval.state) && state.outcomes.some(row => row.turnId === human.codexTurnId)) {
          const outcome = state.outcomes.find(row => row.turnId === human.codexTurnId)
          let cursor, items = [], pages = 0
          do {
            const output = await remote('codexStandby.output', [cp.parentId, cp.standbyId, human.codexTurnId, cursor, 200])
            items.push(...output.items); cursor = output.nextCursor
            if (++pages > 25) throw fail('OWNED_OUTPUT_LIMIT')
          } while (cursor !== null)
          const commands = items.filter(row => row.kind === 'commandExecution')
          report.terminal = { outcome: outcome.status, approvalState: approval.state, decision: ['accept', 'decline', 'cancel', 'acceptForSession'].includes(approval.decision) ? approval.decision : null, commandCount: commands.length, exactNonceOutputOnce: commands.length === 1 && commands[0].completed && commands[0].details?.exitCode === 0 && displayForms(command()).includes(commands[0].details?.command) && commands[0].text === `${cp.marker}\n`, noFilesystemEvent: !(await standbyEvents()).some(row => row.kind === 'file.changed'), parentApprovalRequestsAndDecisionsAbsent: true }
          check('terminal-no-tools-files-retry-or-queue', report.terminal.noFilesystemEvent && commands.length <= 1 && !items.some(row => ['fileChange', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall', 'webSearch', 'imageView', 'imageGeneration', 'subAgentActivity'].includes(row.kind)) && state.record.activeTurnId === null && state.record.execution === 'idle' && !state.messages.some(row => ['queued', 'dispatch_prepared', 'delivery_unknown'].includes(row.state)))
          const scenarioObserved = cp.scene === 'allow-once' ? approval.state === 'resolved' && approval.decision === 'accept' && report.terminal.exactNonceOutputOnce && outcome.status === 'completed' : cp.scene === 'decline' ? approval.state === 'resolved' && approval.decision === 'decline' && !commands.some(row => row.text.includes(cp.marker)) : approval.state === 'expired'
          check('configured-one-scene-terminal-observed', scenarioObserved)
          await save({ phase: 'terminal_observed', approvalId: approval.approvalId, approvalTurnId: approval.turnId, humanMessageId: human.messageId, approvalGeneration: approval.generation })
          report.phase = cp.phase; report.pass = true
          report.passMeaning = 'Read-only configured native terminal observation. Authentication/decision state alone cannot prove a manual UI click; A09 remains incomplete.'
          break
        }
      } else if (state.outcomes.some(row => row.turnId === human.codexTurnId)) throw fail('NO_NATIVE_APPROVAL_TRIGGERED_DO_NOT_RETRY')
    }
    if (['recovery_required', 'unavailable', 'waiting_input'].includes(state.record.execution)) throw fail('OWNED_SCENE_REQUIRES_REVIEW')
    await page.waitForTimeout(500)
  }
}
try { await run() } catch (error) {
  report.failure = { code: error.probeCode ?? 'BROWSER_RUN_FAILED', name: ['Error', 'TimeoutError', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError'].includes(error?.name) ? error.name : 'OtherError', messageSha256: sha(error?.message ?? error) }
  report.phase = cp.phase
  // Ready timeout preserves the checkpoint so a later read-only monitor can proceed.
  report.readyForManualHuman = ['ready', 'approval_pending'].includes(cp.phase)
} finally {
  clearTimeout(emergency); lines.close()
  if (page) try {
    report.loaderDiagnostic = await bounded(page.evaluate(() => {
      const d = globalThis.__standbyApprovalDiagnostic
      return d ? { loadReassignments: d.loadReassignments, registrations: d.registrations, factoryMaterialized: d.factoryMaterialized, applyInvoked: d.applyInvoked, observerRegistered: d.observerRegistered, observerApplied: d.observerApplied } : null
    }))
  } catch (error) { report.diagnosticErrorSha256 = sha(error?.message ?? error) }
  if (browser) try { await browser.close() } catch (error) { report.browserCloseErrorSha256 = sha(error?.message ?? error) }
  report.identities = Object.fromEntries(['parentId', 'standbyId', 'threadId', 'workspaceId', 'messageId', 'approvalId'].map(key => [key.replace('Id', 'Sha256'), cp[key] ? sha(cp[key]) : null]))
  report.checkpointPath = path
  const resultFile = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-human-approval-monitor-${new Date().toISOString().replace(/[:.]/g, '-')}-${input.runId}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: report.kind, invocationId: input.runId, mode: input.mode, pass: report.pass, phase: report.phase, resultFile }))
  process.exitCode = report.pass ? 0 : 1
}
