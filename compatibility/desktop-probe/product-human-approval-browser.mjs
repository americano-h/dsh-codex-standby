// Optional A09 preparation/observation. No approve calls, decision clicks, or fake human.
// stdin only; requires an already installed Playwright. --help never loads it.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.argv.includes('--help')) {
  console.log('Launch only via product-human-approval.mjs. prepare-approval: one real model-created ready-only standby, then manual production-panel follow-up and human approval. monitor: existing owned checkpoint, read-only pending/terminal observation. 175s budget, no retries, no approval answers, no resource cleanup or native file reads. A09 human UI evidence remains manual.')
  process.exit(0)
}
if (process.argv.length !== 2) throw new Error('No runner flags supported')
const sha = value => createHash('sha256').update(String(value)).digest('hex')
// Two bounded stdin envelopes, not native RPC framing. Auth never enters argv/stdout.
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
if ((input.preflightOnly !== undefined && typeof input.preflightOnly !== 'boolean') || (input.preflightOnly === true && input.mode !== 'prepare-approval') || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || !['prepare-approval', 'monitor'].includes(input.mode) || !validSha(input.expectedMainSha256) || !validSha(input.profileSha256) || !/^[a-f0-9-]{36}$/.test(input.runId) || !Number.isSafeInteger(input.hostPid)) throw new Error('Invalid envelope')
const path = resolve(input.checkpointPath ?? '')
if (dirname(path) !== '/tmp/dsh-standby-dev/desktop-approval-checkpoints' || !/^checkpoint-product-human-approval-[a-f0-9-]{36}\.json$/.test(path.split('/').at(-1))) throw new Error('Invalid private checkpoint path')
let cp = input.mode === 'prepare-approval' ? {
  kind: 'production-human-approval-checkpoint', schema: 1, runId: input.runId, phase: 'initial',
  profileSha256: input.profileSha256, prepareHostPid: input.hostPid, createdAt: new Date().toISOString(), scene: input.scene,
  sourcePreset: input.sourcePreset, preset: input.preset, name: `standby-human-approval-${input.runId}`,
  marker: `STANDBY_APPROVAL_${input.runId.replaceAll('-', '')}`, createRequest: `approval-ready-${input.runId}`,
} : input.checkpoint
const allowed = ['kind', 'schema', 'runId', 'phase', 'profileSha256', 'prepareHostPid', 'createdAt', 'scene', 'sourcePreset', 'preset', 'name', 'marker', 'createRequest', 'workspaceId', 'parentId', 'standbyId', 'threadId', 'messageId', 'initialTurnId', 'readyAt', 'humanPrompt', 'approvalId', 'approvalTurnId', 'humanMessageId', 'approvalGeneration', 'pendingAt', 'failureCode']
function validateCheckpoint(value) {
  if (!value || Object.keys(value).some(key => !allowed.includes(key)) || value.kind !== 'production-human-approval-checkpoint' || value.schema !== 1 || !/^[a-f0-9-]{36}$/.test(value.runId) || value.profileSha256 !== input.profileSha256 || value.prepareHostPid !== input.hostPid || !['allow-once', 'decline', 'expiry-observe'].includes(value.scene) || value.marker !== `STANDBY_APPROVAL_${value.runId.replaceAll('-', '')}` || value.name !== `standby-human-approval-${value.runId}` || value.createRequest !== `approval-ready-${value.runId}` || !id(value.sourcePreset) || !id(value.preset)) throw new Error('Invalid owned checkpoint')
}
validateCheckpoint(cp)
if (input.mode === 'monitor' && (!['ready', 'approval_pending', 'terminal_observed'].includes(cp.phase) || !['workspaceId', 'parentId', 'standbyId', 'threadId', 'messageId', 'initialTurnId'].every(key => id(cp[key])) || !cp.readyAt)) throw new Error('Monitor needs fully ready owned checkpoint')
let checkpointWritten = input.mode === 'monitor'
async function save(patch) {
  if (input.preflightOnly === true) throw fail('READ_ONLY_CHECKPOINT_WRITE_FORBIDDEN')
  const next = { ...cp, ...patch }; validateCheckpoint(next)
  if (input.mode === 'monitor') { cp = next; return } // Read-only: no checkpoint writes.
  const flags = checkpointWritten ? constants.O_WRONLY | constants.O_NOFOLLOW : constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW
  const file = await open(path, flags, 0o600)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error('Unsafe checkpoint')
    // Writes target only this private synthetic checkpoint, never session/native formats.
    await file.truncate(0); await file.writeFile(JSON.stringify(next, null, 2)); await file.sync()
    cp = next; checkpointWritten = true
  } finally { await file.close() }
}
const report = { kind: 'production-human-approval-browser', invocationId: input.runId, mode: input.mode, preflightOnly: input.preflightOnly === true, at: new Date().toISOString(), pass: false, phase: cp.phase, stage: 'input_validated', humanUiPositive: false, acceptance: { A09: 'not accepted; manual human UI evidence and remaining negative cases required' }, checks: [], observations: [], mutationUncertain: false, resourcesRetained: false, cleanupRpcAttempted: false, approvalAnswerAttempted: false }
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
  if ((input.mode === 'monitor' || input.preflightOnly === true) && (mutation || ['session.create', 'session.prompt'].includes(method))) throw fail('READ_ONLY_MUTATION_FORBIDDEN')
  try {
    const result = await bounded(page.evaluate(async ({ method, args }) => {
      const ctx = globalThis.__standbyApprovalContext
      const api = ctx.get('remote')
      if (['session.create', 'session.prompt'].includes(method)) {
        const mains = Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
        if (mains.length !== 1 || mains[0].id !== globalThis.__standbyApprovalGuardMain) throw new Error('Current main changed before mutation')
      }
      if (!['session.create', 'session.prompt', 'session.projections', 'session.page', 'codexStandby.list', 'codexStandby.status', 'codexStandby.events', 'codexStandby.output'].includes(method)) throw new Error('Observer operation forbidden')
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
  report.stage = 'current_main_read'
  const preflight = await bounded(page.evaluate(() => {
    const ctx = globalThis.__standbyApprovalContext
    const mains = Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    const workspaces = ctx.get('workspaces').list.getSnapshot().items
    return { mains: mains.map(row => row.id), workspaceIds: mains.length === 1 ? workspaces.filter(row => row.sessionIds.includes(mains[0].id)).map(row => row.workspaceId) : [] }
  }))
  check('known-main-before-any-mutation', preflight.mains.length === 1 && sha(preflight.mains[0]) === input.expectedMainSha256 && preflight.workspaceIds.length === 1)
  report.initialMainSha256 = sha(preflight.mains[0])
  await bounded(page.evaluate(main => { globalThis.__standbyApprovalGuardMain = main }, preflight.mains[0]))
  if (input.mode === 'prepare-approval') {
    report.stage = 'current_preset_read'
    const source = await remote('session.projections', [{ sessionId: preflight.mains[0] }])
    check('current-parent-preset-matches-copied-source', source.values.agentPreset === cp.sourcePreset)
    if (input.preflightOnly === true) {
      report.pass = true; report.phase = 'preflight_observed'; report.stage = 'preflight_complete'
      report.passMeaning = 'Read-only current-main and preset guards; no synthetic resources or manual approval scene.'
      return
    }
    report.stage = 'host_resources_wait'
    console.log(JSON.stringify({ kind: 'production-human-approval-preflight', invocationId: input.runId, mainSha256: sha(preflight.mains[0]), sourcePresetSha256: sha(cp.sourcePreset), pass: true }))
    const authorization = JSON.parse(await bounded(envelope()))
    check('host-copied-preset-only-after-current-main-guard', authorization.kind === 'preparation-resources-ready' && authorization.invocationId === input.runId && authorization.preset === cp.preset)
    report.resourcesRetained = true
    report.stage = 'scene_prepare'
    await save({ phase: 'parent_create_intent', workspaceId: preflight.workspaceIds[0] })
    const created = await remote('session.create', [{ workspaceId: cp.workspaceId, agentPreset: cp.preset }], true)
    check('fresh-copied-preset-parent-receipt', id(created.sessionId) && created.sessionId !== preflight.mains[0] && created.agentPreset === cp.preset)
    await save({ phase: 'parent_created', parentId: created.sessionId })
    const initial = await remote('codexStandby.list', [cp.parentId, undefined, 200, true])
    check('owned-new-parent-list-empty', initial.records.length === 0 && initial.nextCursor === null)
    const task = `Do not use tools, commands, files, network, environment reads, or delegation. Reply exactly ${cp.marker}_READY.`
    await save({ phase: 'parent_prompt_intent' })
    await remote('session.prompt', [{ sessionId: cp.parentId, requestId: `approval-parent-${cp.runId}`, content: [{ type: 'text', text: `Call codex_standby_create exactly once with request_id ${cp.createRequest}, name ${cp.name}, and this exact prompt: ${task}\nAfter the creation receipt finish this parent turn immediately. Do not call any other tools, poll, send follow-ups, approve, or repeat creation.` }], mode: 'queue' }], true)
    await save({ phase: 'waiting_ready' })
    for (;;) {
      budget()
      const listed = await remote('codexStandby.list', [cp.parentId, undefined, 200, true])
      if (listed.nextCursor !== null || listed.records.length > 1) throw fail('UNEXPECTED_STANDBY_COUNT')
      if (listed.records.length === 1) {
        if (!cp.standbyId) await save({ standbyId: listed.records[0].agentId })
        check('same-owned-standby', listed.records[0].agentId === cp.standbyId)
        const state = await remote('codexStandby.status', [cp.parentId, cp.standbyId])
        if (state.approvals.length || ['waiting_approval', 'waiting_input', 'recovery_required', 'unavailable'].includes(state.record.execution)) throw fail('INITIAL_READY_UNEXPECTED_ACTIVITY')
        const events = await journal()
        if (state.record.execution === 'idle' && state.messages.length === 1 && state.messages[0].state === 'completed' && terminalParent(events)) {
          const calls = events.filter(row => row.type === 'tool/call')
          check('parent-only-one-real-create-call', calls.length === 1 && calls[0].data.name === 'codex_standby_create')
          const args = JSON.parse(calls[0].data.arguments)
          check('exact-ready-create-arguments', args.request_id === cp.createRequest && args.name === cp.name && args.prompt === task)
          const result = events.find(row => row.type === 'tool/result' && row.data.message.toolCallId === calls[0].data.callId && row.sourceEventSeqs?.includes(calls[0].seq))
          const receipts = (result?.data.message.content ?? []).filter(row => row.type === 'text').map(row => { try { return JSON.parse(row.text) } catch { return null } }).filter(row => row?.accepted === true)
          const first = state.messages[0], outcome = state.outcomes.find(row => row.turnId === first.codexTurnId)
          check('linked-create-receipt-exact-owned-message', !result?.data.message.isError && receipts.length === 1 && receipts[0].agentId === cp.standbyId && receipts[0].messageId === first.messageId && receipts[0].requestId === cp.createRequest)
          check('initial-parent-agent-no-tools-terminal', first.source === 'parent_agent' && first.text === task && outcome?.status === 'completed' && !outcome.partial && outcome.errorCode === null && outcome.text.trim() === `${cp.marker}_READY` && id(state.record.codexThreadId))
          check('both-terminal-empty-queue-zero-approvals', state.record.activeTurnId === null && !state.record.queuePaused && state.approvals.length === 0 && state.messages.every(row => row.state === 'completed'))
          const childEvents = await standbyEvents()
          check('ready-first-turn-no-command-file-approval', !childEvents.some(row => ['command.started', 'command.output', 'command.completed', 'file.changed', 'approval.pending'].includes(row.kind) || (row.kind === 'tool.activity' && !['userMessage', 'plan', 'contextCompaction'].includes(row.data?.type))))
          await save({ phase: 'ready', threadId: state.record.codexThreadId, messageId: first.messageId, initialTurnId: first.codexTurnId, readyAt: new Date().toISOString(), humanPrompt: humanPrompt() })
          break
        }
      }
      await page.waitForTimeout(500)
    }
  }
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
    check('no-parent-approval-log-events', !parentEvents.some(row => ['approval/asked', 'approval/decided', 'approval/policy', 'approval/request'].includes(row.type)))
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
          report.terminal = { outcome: outcome.status, approvalState: approval.state, decision: ['accept', 'decline', 'cancel', 'acceptForSession'].includes(approval.decision) ? approval.decision : null, commandCount: commands.length, exactNonceOutputOnce: commands.length === 1 && commands[0].completed && commands[0].details?.exitCode === 0 && displayForms(command()).includes(commands[0].details?.command) && commands[0].text === `${cp.marker}\n`, noFilesystemEvent: !(await standbyEvents()).some(row => row.kind === 'file.changed'), parentApprovalLogsAbsent: true }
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
  const resultFile = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-human-approval-${new Date().toISOString().replace(/[:.]/g, '-')}-${input.runId}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: report.kind, invocationId: input.runId, mode: input.mode, pass: report.pass, phase: report.phase, resultFile }))
  process.exitCode = report.pass ? 0 : 1
}
