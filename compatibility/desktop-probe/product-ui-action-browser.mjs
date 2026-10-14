// Preparation-only runner: real production UI and generated Remote, no protocol mock.
// A01 file read and A04 one UI immediate supplement; no transport or native storage edits.
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// node -e import() leaves the first option in argv[1], unlike direct file launch.
const inline = (process.argv[1] ?? '').startsWith('--')
const flags = new Set(process.argv.slice(inline ? 1 : 2).filter(flag => flag !== '--'))
const expectedFlags = [...flags].filter(flag => /^--expected-main-sha256=[a-f0-9]{64}$/.test(flag))
const hostFlags = [...flags].filter(flag => /^--host-module-sha256=[a-f0-9]{64}$/.test(flag))
const modeFlags = ['--headed', '--preflight-only', '--actions', '--authorize-action-writes', '--authorize-steer']
if (expectedFlags.length !== 1 || hostFlags.length > 1 || [...flags].some(flag => !modeFlags.includes(flag) && flag !== expectedFlags[0] && flag !== hostFlags[0])) throw new Error('Known synthetic main SHA-256 and supported options required')
// All three action/authorization flags are required; otherwise only read-only preflight runs.
const actionsAuthorized = flags.has('--actions') && flags.has('--authorize-action-writes') && flags.has('--authorize-steer') && !flags.has('--preflight-only')
const expectedMainSha256 = expectedFlags[0].split('=')[1]
if (expectedMainSha256 !== '33973ac86dfa9a5573c8c1c7f264808a6c3faabba5f94d16e5eb28e2f9fbf91d') throw new Error('Exact reviewed synthetic main required')
const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
const { chromium } = require('playwright')
const runId = randomUUID(), started = Date.now(), deadline = started + 175000
const hash = value => createHash('sha256').update(String(value)).digest('hex')
const filePath = '/Users/mac/d/dsh-subagents/dsh-codex-standby/package.json'
const fileBytes = await readFile(filePath, 'utf8')
const firstThree = '{\n  "name": "dsh-codex-standby",\n  "version": "0.3.0-dev.1",'
if (fileBytes.split(/\r?\n/).slice(0,3).join('\n') !== firstThree) throw new Error('Reviewed public file prefix changed')
const report = { kind: 'production-ui-action', runId, at: new Date().toISOString(), pass: false, checks: [], cleanup: [], receipts: [], browserErrors: [], phase: 'initializing', generation: 'a01-a04-ui-single-steer-v1', hostModuleSha256: hostFlags[0]?.split('=')[1] ?? null, browserModuleSha256: hash(await readFile(fileURLToPath(import.meta.url))), fileSha256: hash(fileBytes), filePrefixSha256: hash(firstThree), uiInvocations: { createClicks: 0, sendClicks: 0 }, acceptance: { A01: 'not exercised', A04: 'not exercised; only successful native steer path can pass', A03: 'not exercised; no queued followup', A09: 'not exercised; leave any approval pending', A08: 'not exercised', A18: 'not exercised; no transport manipulation' }, mode: actionsAuthorized ? 'actions' : 'read-only-preflight', argvFlags: { actions: flags.has('--actions'), authorizeActionWrites: flags.has('--authorize-action-writes'), authorizeSteer: flags.has('--authorize-steer'), preflightOnly: flags.has('--preflight-only'), actionsAuthorized } }
function syntheticCommandDisplayForms(command) {
  const single = `'${command.replaceAll("'", "'\\''")}'`
  const double = `"${command.replace(/[\\"$`]/g, value => `\\${value}`)}"`
  return [{ form: 'literal', value: command }, ...['/bin/sh', '/bin/bash', '/bin/zsh'].flatMap(shell => [{ form: `${shell}:single`, value: `${shell} -lc ${single}` }, { form: `${shell}:double`, value: `${shell} -lc ${double}` }])]
}
const fail = code => Object.assign(new Error(code), { probeCode: code })
const check = (name, pass, detail = {}) => { report.checks.push({ name, pass: !!pass, detail }); if (!pass) throw fail('CHECK_FAILED') }
let browser, context, page, ownParent, ownStandby, previousMain, workspaceId, thread, turn, held = false, mutationUncertain = false, completed = false
let raw = '', url
let emergency
const budget = () => { if (Date.now() >= deadline) throw fail('TOTAL_DEADLINE'); return Math.max(1, Math.min(10000, deadline - Date.now())) }
async function bounded(promise) {
  let timer
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(fail('OPERATION_TIMEOUT')), budget()) })]) }
  finally { clearTimeout(timer) }
}
async function evaluate(fn, arg) { return bounded(page.evaluate(fn, arg)) }
async function waitRead(fn, predicate) {
  for (;;) {
    budget()
    const value = await fn()
    if (predicate(value)) return value
    await page.waitForTimeout(200)
  }
}
function observeProduction({ allowed }) {
  globalThis.__standbyActionWriteAuthorization = allowed
  let loader
  const seen = new WeakSet(), factories = new WeakSet()
  const state = { root: false, child: false, pluginRestored: false, uncertain: false, pending: 0, guardParent: null, forbidWrites: globalThis.__standbyActionWriteAuthorization !== true }
  globalThis.__standbyUiAction = state
  const install = ctx => {
    state.ctx = ctx
    // Real lifecycle-managed child with explicitly declared generated namespaces.
    ctx.plugin({
      name: 'standby-ui-action-operations-observer',
      inject: ['remote', 'remote.session', 'remote.workspace', 'sessions'],
      apply(operationsCtx) {
        state.operationsCtx = operationsCtx
        // Refresh recreates this child; retain only the generated public closure.
        const workspace = operationsCtx.get('remote').workspace
        state.archiveParentCall = workspace.archiveSession.bind(workspace)
        operationsCtx.effect(() => () => { if (state.operationsCtx === operationsCtx) delete state.operationsCtx }, 'UI action operations observer')
      },
    })
    state.parentCreate = { path: 'remote.session.create', stage: 'not-resolved', invocationAttempted: false, receiptReceived: false }
    state.preflight = []
  }
  const wrap = value => {
    if (!value || seen.has(value)) return value
    seen.add(value)
    let originalLoad = value.load
    const load = function (registration) {
      if (registration.id !== 'dsh-codex-standby/client' || factories.has(registration.factory)) return originalLoad.call(this, registration)
      const factory = registration.factory
      const observedFactory = function (require) {
        const exports = factory(require), originalApply = exports.apply
        if (typeof originalApply !== 'function') return exports
        const descriptors = Object.getOwnPropertyDescriptors(exports)
        descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...args) {
          state.root = true
          const originalPlugin = ctx.plugin, originalDescriptor = Object.getOwnPropertyDescriptor(ctx, 'plugin')
          let restored = false
          const restore = () => { if (restored) return; restored = true; if (originalDescriptor) Object.defineProperty(ctx, 'plugin', originalDescriptor); else delete ctx.plugin; state.pluginRestored = true }
          Object.defineProperty(ctx, 'plugin', { configurable: true, writable: true, enumerable: originalDescriptor?.enumerable ?? false, value(child, ...pluginArgs) {
            const expected = ['slots', 'layout', 'sessions', 'remote', 'remote.codexStandby']
            if (!child || typeof child.apply !== 'function' || !Array.isArray(child.inject) || child.inject.length !== expected.length || !expected.every(key => child.inject.includes(key))) return originalPlugin.call(ctx, child, ...pluginArgs)
            const childApply = child.apply, childDescriptors = Object.getOwnPropertyDescriptors(child)
            childDescriptors.apply = { configurable: true, writable: true, enumerable: true, value(panelCtx, ...childArgs) { state.child = true; install(panelCtx); return childApply.call(this, panelCtx, ...childArgs) } }
            restore()
            return originalPlugin.call(ctx, Object.create(Object.getPrototypeOf(child), childDescriptors), ...pluginArgs)
          } })
          try { const result = originalApply.call(this, ctx, ...args); if (result && typeof result.then === 'function') return result.then(value => { restore(); return value }, error => { restore(); throw error }); restore(); return result }
          catch (error) { restore(); throw error }
        } }
        return Object.create(Object.getPrototypeOf(exports), descriptors)
      }
      factories.add(observedFactory)
      return originalLoad.call(this, { ...registration, factory: observedFactory })
    }
    Object.defineProperty(value, 'load', { configurable: true, enumerable: true, get: () => load, set: next => { originalLoad = next } })
    return value
  }
  Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, get: () => loader, set: value => { loader = wrap(value) } })
}
async function guard() {
  if (held || mutationUncertain) throw fail('MUTATION_HELD')
  check('own-mainView-guard', await evaluate(id => {
    const s = globalThis.__standbyUiAction, rows = Object.values(s.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    return rows.length === 1 && rows[0].id === id && !s.uncertain && !s.pending
  }, ownParent))
}
async function rpc(namespace, method, args) {
  const arities = { list: 4, status: 2, events: 4, output: 5 }
  if (namespace !== 'codexStandby' || !Object.hasOwn(arities, method) || args.length !== arities[method]) throw fail('READ_ONLY_RPC_CONTRACT')
  const result = await evaluate(async ({ namespace, method, args }) => globalThis.__standbyUiAction.ctx.get('remote')[namespace][method](...args), { namespace, method, args })
  if (!result?.ok) throw fail('REMOTE_FAILURE')
  return result.value
}
async function status() {
  const s = await rpc('codexStandby', 'status', [ownParent, ownStandby])
  if (s.record.execution === 'waiting_approval' || s.approvals.some(row => ['pending', 'reply_prepared'].includes(row.state))) { held = true; throw fail('HUMAN_APPROVAL_REQUIRED') }
  if (s.record.execution === 'waiting_input') { held = true; throw fail('HUMAN_INPUT_REQUIRED') }
  if (['recovery_required', 'unavailable'].includes(s.record.execution) || s.messages.some(row => row.state === 'delivery_unknown')) { held = true; throw fail('DELIVERY_REQUIRES_REVIEW') }
  report.lastStatus = { execution: s.record.execution, revision: s.record.revision, activeTurnSha256: s.record.activeTurnId ? hash(s.record.activeTurnId) : null, threadSha256: s.record.codexThreadId ? hash(s.record.codexThreadId) : null, messages: s.messages.map(row => ({ source: row.source, state: row.state, turnSha256: row.codexTurnId ? hash(row.codexTurnId) : null })), approvals: s.approvals.map(row => ({ kind: row.kind, state: row.state })), outcomes: s.outcomes.map(row => ({ status: row.status, turnSha256: hash(row.turnId) })) }
  return s
}
async function allEvents() {
  const rows = [], cursors = new Set()
  let cursor
  for (let i = 0; i < 12; i++) {
    const result = await rpc('codexStandby', 'events', [ownParent, ownStandby, cursor, 100])
    rows.push(...result.events)
    if (!result.nextCursor) return rows
    if (cursors.has(result.nextCursor)) throw fail('EVENT_CURSOR_LOOP')
    cursors.add(result.nextCursor); cursor = result.nextCursor
  }
  throw fail('EVENT_PAGE_BOUND')
}
async function openPanel() {
  const panel = page.getByTestId('codex-standby-panel')
  if (!await panel.isVisible()) await page.getByText('Codex standby', { exact: true }).click({ timeout: budget() })
  await panel.getByRole('heading', { name: 'Create standby', exact: true }).waitFor({ timeout: budget() })
  return panel
}
try {
  for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 16384) throw fail('STDIN_BOUND') }
  url = new URL(raw.trim()); raw = ''
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw fail('INVALID_URL')
  browser = await bounded(chromium.launch({ channel: 'chrome', headless: !flags.has('--headed') }))
  context = await browser.newContext({ locale: 'en-US' })
  page = await context.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => report.browserErrors.push({ kind: 'pageerror', messageSha256: hash(error.message) }))
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) report.browserErrors.push({ kind: message.type(), messageSha256: hash(message.text()) }) })
  await page.addInitScript(observeProduction, { allowed: actionsAuthorized })
  // The browser deadline closes only our isolated context and never writes cleanup RPC.
  emergency = setTimeout(() => { held = true; report.deadlineReached = true; void browser.close().catch(() => {}) }, Math.max(1, deadline - Date.now()))
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: budget() }); url = undefined
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click({ timeout: budget() })
  await page.keyboard.press('Escape')
  await waitRead(() => evaluate(() => {
    const s = globalThis.__standbyUiAction, ctx = s?.ctx
    if (!ctx) return null
    const rows = Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    if (rows.length !== 1) return null
    const workspaces = ctx.get('workspaces').list.getSnapshot().items.filter(row => row.sessionIds.includes(rows[0].id))
    return workspaces.length === 1 ? { main: rows[0].id, workspaceId: workspaces[0].workspaceId, root: s.root, child: s.child, restored: s.pluginRestored, navigator: typeof ctx.get('uiWorkspace')?.openSession === 'function' } : null
  }), value => {
    if (!value) return false
    previousMain = value.main; workspaceId = value.workspaceId
    check('real-panel-context-public-navigation', value.root && value.child && value.restored && value.navigator)
    return true
  })
  report.ids = { previousContextMainSha256: hash(previousMain), workspaceSha256: hash(workspaceId) }
  check('initial-context-main-is-known-synthetic', hash(previousMain) === expectedMainSha256)
  report.phase = 'namespace-preflight'
  await waitRead(() => evaluate(() => !!globalThis.__standbyUiAction.operationsCtx), Boolean)
  const preflight = await evaluate(() => {
    const s = globalThis.__standbyUiAction
    const inspect = (ctx, label, namespace, method) => {
      const row = { context: label, path: `remote.${namespace}.${method}`, namespaceAvailable: false, methodCallable: false, classification: null }
      try {
        const service = ctx.get('remote')[namespace]
        row.namespaceAvailable = !!service
        const callable = service?.[method]
        row.methodCallable = typeof callable === 'function'
        if (row.methodCallable && label === 'operations-child') {
          if (namespace === 'session') s.createParentCall = callable.bind(service)
          else s.archiveParentCall = callable.bind(service)
        }
      } catch (error) {
        const message = String(error?.message ?? '')
        row.classification = /without inject/.test(message) ? 'missing-injection' : /inactive context/.test(message) ? 'inactive-context' : 'namespace-resolution-failed'
      }
      return row
    }
    s.preflight = [inspect(s.ctx, 'production-panel-child', 'session', 'create'), inspect(s.operationsCtx, 'operations-child', 'session', 'create'), inspect(s.operationsCtx, 'operations-child', 'workspace', 'archiveSession')]
    const ok = s.preflight.slice(1).every(row => row.namespaceAvailable && row.methodCallable)
    s.parentCreate.stage = ok ? 'callable-resolved-no-invocation' : 'preflight-blocked'
    return { rows: s.preflight, ready: ok, parentCreate: s.parentCreate }
  })
  report.preflight = preflight
  check('operations-namespaces-resolved-before-any-write', preflight.ready)
  if (!actionsAuthorized) throw fail('PREFLIGHT_ONLY_COMPLETE')
  report.phase = 'parent-create-invoke'
  // The first write runs only after namespace getter and method resolution succeed.
  // InvocationAttempted is conservative: any call-entry failure remains uncertain.
  const parentResult = await bounded(page.evaluate(async workspaceId => {
    const s = globalThis.__standbyUiAction
    const call = s.createParentCall
    if (globalThis.__standbyActionWriteAuthorization !== true || s.forbidWrites || typeof call !== 'function') throw new Error('Parent create authorization or preflight missing')
    s.parentCreate.stage = 'invocation-entered'; s.parentCreate.invocationAttempted = true
    const result = await call({ workspaceId })
    s.parentCreate.receiptReceived = true; s.parentCreate.stage = 'envelope-received'
    return result
  }, workspaceId)).catch(error => { mutationUncertain = true; throw error })
  if (!parentResult?.ok) { mutationUncertain = true; throw fail('PARENT_CREATE_FAILURE') }
  ownParent = parentResult.value.sessionId
  check('fresh-server-parent-not-initial-context-main', typeof ownParent === 'string' && ownParent !== previousMain)
  report.ids.parentSha256 = hash(ownParent)
  report.phase = 'select-owned-parent'
  await evaluate(id => { const s = globalThis.__standbyUiAction; s.ctx.get('uiWorkspace').openSession(id); s.guardParent = id }, ownParent)
  await guard()
  const panel = await openPanel()
   const name = `UI action ${runId.slice(0,8)}`, prefix = `STANDBY_ACTION_${runId.replaceAll('-', '')}`
   const command = `sleep 3; sed -n '1,3p' '${filePath}'; printf '${prefix}_BEGIN\\n'; sleep 20; printf '${prefix}_END\\n'`
   const oldAnswer = `${prefix}_OLD`, newAnswer = `${prefix}_STEER_ACK`
   const prompt = `Read only the first three lines of the public project package file by running exactly this one literal command using your real execution tool once. Do not run additional commands, use other tools, modify files, read authentication/config/environment/private files, or approve anything. Preserve the two bounded sleeps. Command: ${command}. After this single command completes, reply exactly ${oldAnswer}, unless the human sends an immediate supplement replacing that final answer. If approval is needed leave it pending for a human; do not retry.`
   const supplement = `Immediate supplement for the current active turn: preserve the already running command and its sleeps; execute no more commands and edit no files. Replace the previously requested final answer with exactly ${newAnswer}.`
   report.commandSha256 = hash(command); report.promptSha256 = hash(prompt); report.supplementSha256 = hash(supplement)
   await panel.getByLabel('Name', { exact: true }).fill(name)
   await panel.getByLabel('Task and context', { exact: true }).fill(prompt)
   await guard(); mutationUncertain = true; report.phase = 'one-real-ui-create'; report.uiInvocations.createClicks++
   try { await panel.getByRole('button', { name: 'Create and send task', exact: true }).click({ timeout: budget() }) } catch (error) { mutationUncertain = true; throw error }
   const listed = await waitRead(() => rpc('codexStandby', 'list', [ownParent, undefined, 100, false]), value => value.records.length === 1 && value.records[0].name === name)
   ownStandby = listed.records[0].agentId; report.ids.standbySha256 = hash(ownStandby)
   await panel.locator('main').getByRole('heading', { name, exact: true }).waitFor({ timeout: budget() })
   const created = await status(), initialMessage = created.messages[0]
   check('ui-create-one-human-message-exact-prompt', created.messages.length === 1 && initialMessage.source === 'human' && initialMessage.text === prompt && initialMessage.deliveryMode === 'queue' && /^[a-f0-9-]{36}$/.test(initialMessage.requestId))
   await panel.locator('[aria-live="polite"]').getByText(initialMessage.messageId, { exact: true }).waitFor({ timeout: budget() })
   report.receipts.push({ method: 'ui-create', requestIdSha256: hash(initialMessage.requestId), messageIdSha256: hash(initialMessage.messageId), source: 'human', acceptedFeedbackVisible: true }); mutationUncertain = false
   const running = await waitRead(status, value => value.record.execution === 'running' && !!value.record.activeTurnId && !!value.record.codexThreadId)
   thread = running.record.codexThreadId; turn = running.record.activeTurnId
   const nativeGeneration = running.record.generation
   report.ids.threadSha256 = hash(thread); report.ids.turnSha256 = hash(turn); report.nativeGeneration = nativeGeneration
   const progress = await waitRead(async () => { const state = await status(), events = await allEvents(); if (state.record.activeTurnId !== turn || state.record.execution !== 'running') throw fail('ACTIVE_COMMAND_WINDOW_MISSED'); return { state, events } }, value => value.events.filter(event => event.kind === 'command.output' && event.turnId === turn).map(event => event.data?.delta ?? '').join('').includes(`${prefix}_BEGIN\n`))
   check('real-file-read-output-before-ui-steer', progress.events.filter(event => event.kind === 'command.output').map(event => event.data.delta ?? '').join('').includes(firstThree + '\n') && progress.events.filter(event => event.kind === 'command.started').length === 1)
   const card = panel.locator('main details').filter({ has: page.locator('summary').filter({ hasText: /^Command ·/ }) }).first()
   await card.waitFor({ timeout: budget() }); if (!await card.evaluate(node => node.open)) await card.locator('summary').click({ timeout: budget() })
   await card.locator('pre').first().filter({ hasText: prefix + '_BEGIN' }).waitFor({ timeout: budget() })
   const panelNode = await panel.elementHandle(), sendForm = panel.locator('form').filter({ has: panel.getByLabel('Message Codex standby', { exact: true }) })
   await panel.getByLabel('Message Codex standby', { exact: true }).fill(supplement)
   await panel.getByLabel('Delivery mode', { exact: true }).selectOption('steer')
   await sendForm.getByText('Best effort at the next step boundary. It may not interrupt a running command.', { exact: true }).waitFor({ timeout: budget() })
   await guard(); const justBefore = await status()
   check('same-active-turn-before-single-ui-supplement', justBefore.record.execution === 'running' && justBefore.record.activeTurnId === turn && justBefore.record.codexThreadId === thread && justBefore.messages.length === 1)
   mutationUncertain = true; report.phase = 'one-real-ui-steer'; report.uiInvocations.sendClicks++
   try { await sendForm.getByRole('button', { name: 'Send', exact: true }).click({ timeout: budget() }) } catch (error) { mutationUncertain = true; throw error }
   const accepted = await waitRead(status, value => value.messages.length >= 2)
   const sentMessage = accepted.messages.find(row => row.text === supplement)
   check('ui-send-persisted-second-human-message', accepted.messages.length === 2 && sentMessage?.source === 'human' && sentMessage.deliveryMode === 'steer' && sentMessage.requestId !== initialMessage.requestId && /^[a-f0-9-]{36}$/.test(sentMessage.requestId))
   await sendForm.locator('[aria-live="polite"]').getByText(sentMessage.messageId, { exact: true }).waitFor({ timeout: budget() })
   report.receipts.push({ method: 'ui-send', requestIdSha256: hash(sentMessage.requestId), messageIdSha256: hash(sentMessage.messageId), source: 'human', requestedMode: 'steer', acceptedSavedFeedbackVisible: true, savedReceiptDoesNotProveNativeSteer: true }); mutationUncertain = false
   report.phase = 'wait-real-native-steer-state'
   const steered = await waitRead(status, value => {
     const message = value.messages.find(row => row.messageId === sentMessage.messageId)
     if (['failed', 'cancelled', 'delivery_unknown'].includes(message?.state) || message?.deliveryMode !== 'steer' || value.record.activeTurnId !== turn || value.record.execution !== 'running') throw fail('STEER_REJECTED_RACED_OR_UNKNOWN')
     return message?.state === 'steered' && message.codexTurnId === turn
   })
   const messageArticle = panel.locator('main article').filter({ has: page.locator('pre').filter({ hasText: supplement }) })
   await messageArticle.getByText('Supplement accepted · Immediate supplement', { exact: true }).waitFor({ timeout: budget() })
   check('real-native-steer-state-rendered-in-original-panel', steered.record.codexThreadId === thread && steered.record.generation === nativeGeneration && panelNode && await panelNode.evaluate((node, selector) => node.isConnected && document.querySelector(selector) === node, '[data-testid="codex-standby-panel"]'))
   report.steerEvidence = { state: 'steered', codexTurnSha256: hash(turn), nativeAcknowledgementConfirmedByPublicState: true, stateVisibleInArticle: true, samePanelNode: true, noExtraTurn: true }
   report.phase = 'wait-terminal-read-command-and-supplement'
   const terminal = await waitRead(status, value => { if (value.messages.some(row => ['failed', 'cancelled'].includes(row.state))) throw fail('TURN_FAILED_OR_CANCELLED'); return value.record.execution === 'idle' && !value.record.activeTurnId && value.messages.every(row => row.state === 'completed') })
   const output = await rpc('codexStandby', 'output', [ownParent, ownStandby, turn, undefined, 100]), events = await allEvents()
   const commandItems = output.items.filter(row => row.kind === 'commandExecution'), expectedLines = [...firstThree.split('\n'), prefix + '_BEGIN', prefix + '_END']
   const startedCommands = events.filter(event => event.kind === 'command.started'), finishedCommands = events.filter(event => event.kind === 'command.completed')
   const displayed = commandItems[0]?.details?.command, matched = syntheticCommandDisplayForms(command).find(form => form.value === displayed)
   const acceptedEvents = events.filter(event => event.kind === 'message.accepted')
   check('one-real-command-exact-file-prefix-and-two-markers', output.partial === false && output.errorCode === null && !output.nextCursor && commandItems.length === 1 && commandItems[0].turnId === turn && commandItems[0].completed && commandItems[0].truncated === false && JSON.stringify(commandItems[0].text.trimEnd().split(/\r?\n/)) === JSON.stringify(expectedLines) && startedCommands.length === 1 && finishedCommands.length === 1 && !!matched && commandItems[0].details?.exitCode === 0 && !events.some(event => ['file.changed', 'approval.pending', 'tool.activity'].includes(event.kind)) && output.items.every(item => ['agentMessage', 'commandExecution'].includes(item.kind)))
   check('same-native-thread-turn-two-human-messages-one-final-supplement-answer', terminal.record.codexThreadId === thread && terminal.record.generation === nativeGeneration && terminal.messages.length === 2 && terminal.messages.every(row => row.source === 'human' && row.codexTurnId === turn && row.state === 'completed') && terminal.messages[0].requestId === initialMessage.requestId && terminal.messages[1].requestId === sentMessage.requestId && terminal.outcomes.length === 1 && terminal.outcomes[0].turnId === turn && terminal.outcomes[0].status === 'completed' && terminal.outcomes[0].partial === false && terminal.approvals.length === 0 && events.filter(event => event.kind === 'turn.terminal').length === 1 && terminal.outcomes[0].text === newAnswer && terminal.record.lastOutcome?.text === newAnswer && acceptedEvents.length === 2 && acceptedEvents.every(event => event.data.source === 'human') && new Set(acceptedEvents.map(event => event.data.messageId)).size === 2 && acceptedEvents.some(event => event.data.messageId === initialMessage.messageId) && acceptedEvents.some(event => event.data.messageId === sentMessage.messageId) && report.uiInvocations.createClicks === 1 && report.uiInvocations.sendClicks === 1)
   check('reviewed-public-file-unchanged-after-native-read', hash(await readFile(filePath, 'utf8')) === report.fileSha256)
   const visibleOutput = await waitRead(() => card.locator('pre').first().innerText(), value => JSON.stringify(value.trimEnd().split(/\r?\n/)) === JSON.stringify(expectedLines))
   check('actual-ui-file-read-output-and-new-final-answer', visibleOutput.includes(firstThree) && await panel.locator('main pre').filter({ hasText: new RegExp('^' + newAnswer + '$') }).count() >= 1)
   report.commandExecution = { count: commandItems.length, commandDisplayForm: matched.form, expectedLines: expectedLines.length, actualLines: commandItems[0].text.trimEnd().split(/\r?\n/).length, exitCode: commandItems[0].details?.exitCode, filePrefixVerified: true, commandCompleted: true }
   report.acceptance.A01 = 'passed bounded real UI create and one native execution reading reviewed public file prefix and validation markers'
   report.acceptance.A04 = 'passed successful real UI immediate supplement, public native steered state and matching UI article, same turn and final requested replacement answer; rejection/unknown race branch not forced'
   completed = true

  // Cleanup writes are only allowed after unambiguous successful completion.
  await guard()
  const archiveRequest = `ui-action-archive-${runId}`
  const archived = await bounded(page.evaluate(async ({ parent, standby, request, name }) => {
    const s = globalThis.__standbyUiAction
    const rows = Object.values(s.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    if (s.uncertain || s.pending || rows.length !== 1 || rows[0].id !== parent) throw new Error('Standby archive guard')
    const current = await s.ctx.get('remote').codexStandby.status(parent, standby)
    const latestMains = Object.values(s.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    if (s.uncertain || s.pending || latestMains.length !== 1 || latestMains[0].id !== parent) throw new Error('Standby archive changed selection')
    if (!current?.ok || current.value.record.agentId !== standby || current.value.record.name !== name || current.value.record.execution !== 'idle' || current.value.record.activeTurnId || current.value.approvals.some(row => ['pending', 'reply_prepared'].includes(row.state)) || current.value.messages.some(row => row.state !== 'completed')) throw new Error('Standby archive precondition')
    s.forbidWrites = true
    return s.ctx.get('remote').codexStandby.archive(parent, standby, request)
  }, { parent: ownParent, standby: ownStandby, request: archiveRequest, name })).catch(error => { mutationUncertain = true; throw error })
  if (!archived?.ok || !archived.value.accepted || archived.value.deliveryState === 'delivery_unknown') { mutationUncertain = true; throw fail('ARCHIVE_UNCONFIRMED') }
  report.receipts.push({ method: 'archive', requestIdSha256: hash(archiveRequest), agentIdSha256: hash(archived.value.agentId), accepted: archived.value.accepted, deliveryState: archived.value.deliveryState, revision: archived.value.revision })
  check('own-standby-archived-confirmed', (await status()).record.lifecycle === 'archived')
  report.cleanup.push({ action: 'own-standby-archive', pass: true })
  await guard()
  await evaluate(({ own, previous }) => {
    const s = globalThis.__standbyUiAction, rows = Object.values(s.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    if (s.uncertain || s.pending || rows.length !== 1 || rows[0].id !== own || own === previous) throw new Error('Original selection restoration guard')
    s.ctx.get('uiWorkspace').openSession(previous)
  }, { own: ownParent, previous: previousMain })
  const selectionCleared = await waitRead(() => evaluate(({ own, previous }) => {
    const rows = Object.values(globalThis.__standbyUiAction.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    return rows.length === 1 && rows[0].id === previous && !rows.some(row => row.id === own)
  }, { own: ownParent, previous: previousMain }), Boolean)
  check('own-view-closed-context-initial-main-restored', selectionCleared)
  // Guard restored selection then archive only server-minted own parent, never previous.
  report.phase = 'owned-parent-archive'
  await waitRead(() => evaluate(() => typeof globalThis.__standbyUiAction.archiveParentCall === 'function'), Boolean)
  const parentArchive = await bounded(page.evaluate(async ({ own, previous }) => {
    const s = globalThis.__standbyUiAction, rows = Object.values(s.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    if (s.uncertain || s.pending || rows.length !== 1 || rows[0].id !== previous || own === previous) throw new Error('Parent archive guard')
    return s.archiveParentCall({ sessionId: own })
  }, { own: ownParent, previous: previousMain })).catch(error => { mutationUncertain = true; throw error })
  if (!parentArchive?.ok || !parentArchive.value.archivedSessionIds.includes(ownParent)) { mutationUncertain = true; throw fail('PARENT_ARCHIVE_UNCONFIRMED') }
  report.cleanup.push({ action: 'own-parent-archive', pass: true }); report.pass = true
} catch (error) {
  if (page && !page.isClosed()) {
    try {
      report.invocationDiagnostic = await evaluate(() => {
        const s = globalThis.__standbyUiAction
        return s ? { parentCreate: s.parentCreate ?? null, preflight: s.preflight ?? [], writeObservation: 'DOM single-click counters and saved public messages; no RPC wrappers' } : null
      })
    } catch { report.invocationDiagnosticUnavailable = true }
  }
  if (error?.probeCode === 'PREFLIGHT_ONLY_COMPLETE') {
    report.preflightComplete = true
    report.cleanup.push({ action: 'read-only-preflight-no-domain-write', pass: true })
  }
  else {
    report.failure = { code: error?.probeCode ?? 'RUNNER_FAILURE', phase: report.phase, messageSha256: hash(error?.message ?? error) }
    held = true
    report.cleanup.push({ action: 'retain-for-human-review', pass: false, humanApprovalRequired: error?.probeCode === 'HUMAN_APPROVAL_REQUIRED', mutationUncertain, ownsConfirmedParent: !!ownParent, ownsConfirmedStandby: !!ownStandby, actionsCompleted: completed })
  }
} finally {
  clearTimeout(emergency)
  report.durationMs = Date.now() - started
  if (browser) { try { await browser.close() } catch { /* Only our browser. */ } }
  const resultFile = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-ui-action-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: report.kind, runId, pass: report.pass, checks: report.checks.length, resultFile }))
  process.exitCode = report.pass || report.preflightComplete ? 0 : 1
}
