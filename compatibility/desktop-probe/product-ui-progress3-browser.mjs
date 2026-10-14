// Preparation-only runner: real production UI and generated Remote, no protocol mock.
// A05 plus partial A18 evidence. No native approval response; no automatic retry.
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
const modeFlags = ['--headed', '--preflight-only', '--progress', '--authorize-progress-writes']
if (expectedFlags.length !== 1 || hostFlags.length > 1 || [...flags].some(flag => !modeFlags.includes(flag) && flag !== expectedFlags[0] && flag !== hostFlags[0])) throw new Error('Known synthetic main SHA-256 and supported options required')
// Missing either explicit authorization flag always yields read-only preflight.
const progressAuthorized = flags.has('--progress') && flags.has('--authorize-progress-writes') && !flags.has('--preflight-only')
const expectedMainSha256 = expectedFlags[0].split('=')[1]
const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
const { chromium } = require('playwright')
const runId = randomUUID(), started = Date.now(), deadline = started + 175000
const hash = value => createHash('sha256').update(String(value)).digest('hex')
const report = {
  kind: 'production-ui-progress', runId, at: new Date().toISOString(), pass: false,
  passMeaning: 'Only bounded A05 progress/reopen/refresh and partial A18 production mounting/new stream checks; never full A01–A18 or native approval acceptance.',
  acceptance: { A05: 'not exercised', A18: 'not exercised', A09: 'not exercised; human approval remains required' },
  checks: [], cleanup: [], receipts: [], streamGenerations: [], browserErrors: [],
  mode: progressAuthorized ? 'progress' : 'read-only-preflight', phase: 'initializing',
  generation: 'b21progress-source-memo-v3',
  hostModuleSha256: hostFlags[0]?.split('=')[1] ?? null,
  browserModuleSha256: hash(await readFile(fileURLToPath(import.meta.url))),
  argvFlags: { progress: flags.has('--progress'), authorizeProgressWrites: flags.has('--authorize-progress-writes'), preflightOnly: flags.has('--preflight-only'), progressAuthorized },
  priorCreateFailure: 'Unresolved historical mutation uncertainty; this runner neither retries nor reconciles that run.',
}
// Reviewed finite display forms only: the exact literal, or known shell -lc argv.
// Compare the entire string byte-for-byte; never trim, tokenize or accept extra args.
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
// Observer decorates genuine public SDK calls; original receivers/results/acceptance
// are retained. It does not create an extra watch or synthetic Context.
function observeProduction({ allowed }) {
  globalThis.__standbyProgressWriteAuthorization = allowed
  let loader
  const seen = new WeakSet(), factories = new WeakSet()
  const state = { root: false, child: false, pluginRestored: false, calls: [], streams: [], uncertain: false, pending: 0, guardParent: null, forbidWrites: globalThis.__standbyProgressWriteAuthorization !== true }
  globalThis.__standbyUiProgress = state
  const install = ctx => {
    state.ctx = ctx
    // Real lifecycle-managed child with explicitly declared generated namespaces.
    ctx.plugin({
      name: 'standby-ui-progress-operations-observer',
      inject: ['remote', 'remote.session', 'remote.workspace', 'sessions'],
      apply(operationsCtx) {
        state.operationsCtx = operationsCtx
        // Refresh recreates this child; retain only the generated public closure.
        const workspace = operationsCtx.get('remote').workspace
        state.archiveParentCall = workspace.archiveSession.bind(workspace)
        operationsCtx.effect(() => () => { if (state.operationsCtx === operationsCtx) delete state.operationsCtx }, 'UI progress operations observer')
      },
    })
    state.parentCreate = { path: 'remote.session.create', stage: 'not-resolved', invocationAttempted: false, receiptReceived: false }
    state.preflight = []
    const remote = ctx.get('remote'), api = remote.codexStandby
    if (!remote || !api) throw new Error('Generated production services missing')
    for (const method of ['create', 'send', 'archive', 'stop', 'approve', 'queue', 'rename', 'restore', 'reconcile', 'claim', 'watch']) {
      const descriptor = Object.getOwnPropertyDescriptor(api, method)
      if (!descriptor?.configurable || typeof descriptor.get !== 'function') throw new Error('Generated descriptor cannot be observed')
      if (method === 'archive') state.archiveOriginal = descriptor.get.call(api).bind(api)
      Object.defineProperty(api, method, { ...descriptor, get() {
        const original = descriptor.get.call(this)
        return function (...args) {
          if (method === 'watch') {
            const entry = { afterSeq: args[2], parent: args[0], standby: args[1], ready: [], events: [], disposed: false, identityMatches: true }
            state.streams.push(entry); state.latestWatch = entry
            return original.apply(this, args)
          }
          const mains = Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
          if (state.forbidWrites || state.uncertain || state.pending || !state.guardParent || args[0] !== state.guardParent || mains.length !== 1 || mains[0].id !== state.guardParent || method !== 'create' || state.calls.some(row => row.method === 'create')) throw new Error('UI mutation guard blocked')
          const entry = { method, requestId: args[1], parent: args[0], pending: true }
          state.calls.push(entry); state.pending++
          let result
          try { result = original.apply(this, args) }
          catch (error) { state.uncertain = true; state.pending--; entry.pending = false; throw error }
          return Promise.resolve(result).then(value => {
            entry.pending = false; state.pending--
            if (value?.ok && value.value?.accepted === true && value.value?.deliveryState !== 'delivery_unknown') entry.receipt = value.value
            else state.uncertain = true
            return value
          }, error => { entry.pending = false; state.pending--; state.uncertain = true; throw error })
        }
      } })
    }
    const originalStream = remote.$stream
    const ownDescriptor = Object.getOwnPropertyDescriptor(remote, '$stream')
    Object.defineProperty(remote, '$stream', { configurable: true, enumerable: ownDescriptor?.enumerable ?? false, writable: true, value(options) {
      if (options.name !== 'codex-standby-panel') return originalStream.call(this, options)
      let entry
      const stream = originalStream.call(this, { ...options, open(signal) { const handle = options.open(signal); entry = state.latestWatch; return handle } })
      return new Proxy(stream, { get(target, key) {
        if (key === Symbol.asyncIterator) return async function* () {
          for await (const item of target) {
            const frame = item.value
            if (entry && !item.signal.aborted) {
              if (frame.kind === 'ready') { entry.identityMatches &&= frame.agentId === entry.standby; entry.ready.push({ highWater: frame.highWater, agentId: frame.agentId, generation: frame.generation, carrierGeneration: item.generation }) }
              else if (frame.kind === 'event') { entry.identityMatches &&= frame.event.agentId === entry.standby; entry.events.push({ seq: frame.event.seq, eventId: frame.event.eventId, agentId: frame.event.agentId, kind: frame.event.kind }) }
            }
            yield item
          }
        }
        if (key === 'dispose') return (...args) => { if (entry) entry.disposed = true; return target.dispose(...args) }
        const value = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      } })
    } })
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
async function collectStreams(label) {
  const value = await evaluate(() => {
    const s = globalThis.__standbyUiProgress
    return { root: s.root, child: s.child, pluginRestored: s.pluginRestored, streams: s.streams.map(row => ({ ...row, parent: undefined, standby: undefined, ready: row.ready.map(frame => ({ ...frame, agentId: undefined })), events: row.events.map(event => ({ ...event, agentId: undefined })) })) }
  })
  report.streamGenerations.push({ label, ...value, streams: value.streams.map(row => ({ ...row, events: row.events.map(event => ({ seq: event.seq, eventIdSha256: hash(event.eventId), kind: event.kind })) })) })
}
async function collectLatestStreams(label) {
  const saved = report.streamGenerations
  report.streamGenerations = []
  try { await collectStreams(label); report.latestStreamSnapshot = report.streamGenerations[0] }
  finally { report.streamGenerations = saved }
}
async function guard() {
  check('own-mainView-guard', await evaluate(id => {
    const s = globalThis.__standbyUiProgress, rows = Object.values(s.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    return rows.length === 1 && rows[0].id === id && !s.uncertain && !s.pending
  }, ownParent))
}
async function rpc(namespace, method, args, mutation = false) {
  if (mutation) { await guard(); if (held || mutationUncertain) throw fail('MUTATION_HELD') }
  let result
  try { result = await evaluate(async ({ namespace, method, args }) => globalThis.__standbyUiProgress.ctx.get('remote')[namespace][method](...args), { namespace, method, args }) }
  catch (error) { if (mutation) mutationUncertain = true; throw error }
  if (!result?.ok) { if (mutation) mutationUncertain = true; throw fail('REMOTE_FAILURE') }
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
async function commandUi() {
  const card = page.getByTestId('codex-standby-panel').locator('main details').filter({ has: page.locator('summary').filter({ hasText: /^Command ·/ }) }).first()
  await card.waitFor({ timeout: budget() })
  if (!await card.evaluate(node => node.open)) await card.locator('summary').click({ timeout: budget() })
  // Message text contains the command itself: only a real command card counts.
  await card.locator('pre').first().filter({ hasText: new RegExp(`STANDBY_PROGRESS_${runId.replaceAll('-', '')}_[1-8](?:\\r?\\n|$)`) }).waitFor({ state: 'visible', timeout: budget() })
  return card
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
  await page.addInitScript(observeProduction, { allowed: progressAuthorized })
  // The browser deadline closes only our isolated context and never writes cleanup RPC.
  emergency = setTimeout(() => { held = true; report.deadlineReached = true; void browser.close().catch(() => {}) }, Math.max(1, deadline - Date.now()))
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: budget() }); url = undefined
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click({ timeout: budget() })
  await page.keyboard.press('Escape')
  await waitRead(() => evaluate(() => {
    const s = globalThis.__standbyUiProgress, ctx = s?.ctx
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
  await waitRead(() => evaluate(() => !!globalThis.__standbyUiProgress.operationsCtx), Boolean)
  const preflight = await evaluate(() => {
    const s = globalThis.__standbyUiProgress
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
  if (!progressAuthorized) throw fail('PREFLIGHT_ONLY_COMPLETE')
  report.phase = 'parent-create-invoke'
  // The first write runs only after namespace getter and method resolution succeed.
  // InvocationAttempted is conservative: any call-entry failure remains uncertain.
  const parentResult = await bounded(page.evaluate(async workspaceId => {
    const s = globalThis.__standbyUiProgress
    const call = s.createParentCall
    if (globalThis.__standbyProgressWriteAuthorization !== true || s.forbidWrites || typeof call !== 'function') throw new Error('Parent create authorization or preflight missing')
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
  await evaluate(id => { const s = globalThis.__standbyUiProgress; s.ctx.get('uiWorkspace').openSession(id); s.guardParent = id }, ownParent)
  await guard()
  const panel = await openPanel(), name = `standby-ui-progress-${runId}`, prefix = `STANDBY_PROGRESS_${runId.replaceAll('-', '')}`
  const command = 'sleep 3; ' + Array.from({ length: 8 }, (_, i) => `printf '${prefix}_${i + 1}\\n'${i < 7 ? '; sleep 3' : ''}`).join('; ')
  const prompt = `Synthetic UI progress test only. Use exactly ONE shell command, literally: ${command}. It performs one bounded initial sleep, then prints eight lines with seven bounded sleeps between them. Do not run any other tools or commands, read or write files, access network, inspect environment or credentials, or request elevated permission. Wait for that command to finish and reply exactly STANDBY_UI_DONE. If native approval is required, leave it pending for a human and do not retry.`
  report.promptSha256 = hash(prompt); report.commandSha256 = hash(command)
  await panel.getByLabel('Name', { exact: true }).fill(name)
  await panel.getByLabel('Task and context', { exact: true }).fill(prompt)
  await guard()
  report.phase = 'ui-standby-create'
  try { await panel.getByRole('button', { name: 'Create and send task', exact: true }).click({ timeout: budget() }) }
  catch (error) { mutationUncertain = true; throw error }
  const receipt = await waitRead(() => evaluate(() => {
    const s = globalThis.__standbyUiProgress
    if (s.uncertain) return { uncertain: true }
    return s.calls.find(row => row.method === 'create' && row.receipt)?.receipt ?? null
  }), value => value !== null)
  if (receipt.uncertain) { mutationUncertain = true; throw fail('CREATE_UNCERTAIN') }
  ownStandby = receipt.agentId
  report.ids.standbySha256 = hash(ownStandby)
  report.receipts.push({ method: 'create', requestIdSha256: hash(receipt.requestId), agentIdSha256: hash(receipt.agentId), messageIdSha256: hash(receipt.messageId), accepted: receipt.accepted, deliveryState: receipt.deliveryState, revision: receipt.revision })
  await panel.locator('main').getByRole('heading', { name, exact: true }).waitFor({ timeout: budget() })
  report.phase = 'ui-progress-reopen-refresh'
  const running = await waitRead(status, value => value.record.execution === 'running' && !!value.record.activeTurnId && !!value.record.codexThreadId)
  thread = running.record.codexThreadId; turn = running.record.activeTurnId
  report.ids.threadSha256 = hash(thread); report.ids.turnSha256 = hash(turn)
  report.phase = 'await-real-incremental-command-output'
  const hasExpectedProgress = event => event.kind === 'command.output' && event.turnId === turn && typeof event.data?.delta === 'string' && Array.from({ length: 8 }, (_, i) => `${prefix}_${i + 1}`).some(marker => event.data.delta.includes(`${marker}\n`))
  await collectStreams('running-before-output-wait')
  await waitRead(async () => {
    const state = await status(), events = await allEvents()
    report.lastProgressEvents = events.map(event => ({ seq: event.seq, kind: event.kind, turnSha256: event.turnId ? hash(event.turnId) : null, containsFirstProgressLine: event.kind === 'command.output' && JSON.stringify(event.data).includes(`${prefix}_1`) }))
    await collectLatestStreams('latest-output-wait')
    if (state.record.activeTurnId !== turn || state.record.execution !== 'running') throw fail('RUNNING_PROGRESS_WINDOW_MISSED')
    return { state, events }
  }, value => value.events.some(hasExpectedProgress))
  // This enters the real running UI window only; terminal acceptance still requires all eight exact lines.
  report.progressWindow = { enteredOnRealOutputDelta: true, firstLineSeenAtEntry: report.lastProgressEvents.some(event => event.containsFirstProgressLine), requiresExactEightLinesAtCompletion: true }
  await commandUi()
  const before = await status(), beforeEvents = await allEvents(), beforeSeq = Math.max(...beforeEvents.map(event => event.seq))
  check('real-command-ui-and-public-progress-running', before.record.activeTurnId === turn && before.record.execution === 'running')
  await collectStreams('before-close')
  await panel.getByRole('button', { name: 'Back to conversation', exact: true }).click({ timeout: budget() })
  await panel.waitFor({ state: 'hidden', timeout: budget() })
  // Genuine close/unmount/reopen clicks; no direct slot/layout mutation.
  await openPanel()
  await panel.getByRole('complementary', { name: 'Standby directory', exact: true }).getByRole('button').filter({ hasText: name }).click({ timeout: budget() })
  const reopened = await status()
  check('reopen-same-running-standby-thread-turn', reopened.record.agentId === ownStandby && reopened.record.codexThreadId === thread && reopened.record.activeTurnId === turn && reopened.record.execution === 'running')
  await commandUi()
  const advanced = await waitRead(async () => ({ state: await status(), events: await allEvents() }), value => value.state.record.activeTurnId === turn && value.events.some(event => event.seq > beforeSeq && event.kind === 'command.output' && event.turnId === turn))
  report.progress = { beforeCloseSeq: beforeSeq, afterReopenSeq: Math.max(...advanced.events.map(event => event.seq)), sameRunningTurn: true }
  await waitRead(() => evaluate(() => globalThis.__standbyUiProgress.streams.length >= 2 && globalThis.__standbyUiProgress.streams.at(-1).ready.length > 0 && globalThis.__standbyUiProgress.streams.at(-1).events.length > 0), Boolean)
  await collectStreams('after-reopen')
  const idsBeforeRefresh = advanced.events.map(event => event.eventId)
  await page.reload({ waitUntil: 'domcontentloaded', timeout: budget() })
  await waitRead(() => evaluate(id => {
    const s = globalThis.__standbyUiProgress, ctx = s?.ctx
    if (!ctx) return false
    const rows = Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    const matches = rows.length === 1 && rows[0].id === id
    if (matches) s.guardParent = id
    return matches
  }, ownParent), Boolean)
  await guard(); await openPanel()
  await panel.getByRole('complementary', { name: 'Standby directory', exact: true }).getByRole('button').filter({ hasText: name }).click({ timeout: budget() })
  const refreshed = await status(), refreshEvents = await allEvents()
  check('refresh-same-context-selection-thread-history', refreshed.record.agentId === ownStandby && refreshed.record.codexThreadId === thread && idsBeforeRefresh.every(id => refreshEvents.some(event => event.eventId === id)))
  await waitRead(() => evaluate(() => globalThis.__standbyUiProgress.streams.at(-1)?.ready.length > 0 && globalThis.__standbyUiProgress.streams.at(-1).events.length > 0), Boolean)
  await collectStreams('after-refresh')
  const terminal = await waitRead(status, value => value.record.execution === 'idle' && !value.record.activeTurnId && value.outcomes.length === 1)
  const events = await allEvents(), output = await rpc('codexStandby', 'output', [ownParent, ownStandby, turn, undefined, 100])
  const commandItems = output.items.filter(item => item.kind === 'commandExecution')
  const displayForms = syntheticCommandDisplayForms(command)
  const nativeCommand = commandItems[0]?.details?.command
  const matchedDisplay = displayForms.find(row => row.value === nativeCommand)
  report.commandMetadata = { expectedLiteralSha256: hash(command), nativeDisplaySha256: typeof nativeCommand === 'string' ? hash(nativeCommand) : null, matchedFiniteForm: matchedDisplay?.form ?? null, allowedForms: displayForms.length }
  check('exactly-one-execution-eight-real-output-lines', terminal.messages.length === 1 && terminal.messages[0].state === 'completed' && terminal.outcomes.length === 1 && terminal.outcomes[0].status === 'completed' && commandItems.length === 1 && commandItems[0].completed && commandItems[0].details?.exitCode === 0 && !!matchedDisplay && JSON.stringify(commandItems[0].text.trimEnd().split(/\r?\n/)) === JSON.stringify(Array.from({ length: 8 }, (_, i) => `${prefix}_${i + 1}`)) && events.filter(event => event.kind === 'command.started').length === 1 && events.filter(event => event.kind === 'command.completed').length === 1 && !events.some(event => ['file.changed', 'approval.pending'].includes(event.kind)))
  const reopenedStreams = report.streamGenerations.find(generation => generation.label === 'after-reopen').streams
  const refreshedStreams = report.streamGenerations.find(generation => generation.label === 'after-refresh').streams
  const streams = [...reopenedStreams, ...refreshedStreams]
  check('actual-generated-watch-ready-dense-replay-cursors', reopenedStreams.length >= 2 && reopenedStreams[0].disposed && refreshedStreams.length >= 1 && streams.every(stream => stream.identityMatches && stream.ready.length > 0 && stream.events.length > 0 && stream.ready.every(frame => frame.highWater >= stream.afterSeq) && stream.events.every((event, i) => event.seq === (i ? stream.events[i - 1].seq : stream.afterSeq) + 1)))
  // Close/reopen and reload reset the component cursor to zero, as public UI implements.
  // These are real new stream generations; transport fault injection is not exercised.
  report.cursorBehavior = { componentRemountReplaysFromZero: streams.filter(stream => stream.afterSeq === 0).length, transportFailureReconnect: 'not exercised', identityAndTimelineCursorVerified: true }
  await commandUi()
  const uiHistory = await panel.locator('main details > summary').allTextContents()
  check('ui-command-history-has-no-duplicate-terminal-events', uiHistory.filter(text => text.includes('Command started')).length === 1 && uiHistory.filter(text => text.includes('Command finished')).length === 1)
  completed = true
  report.acceptance.A05 = 'passed bounded real eight-part command output with close/reopen while running, same standby/thread/turn, page refresh, saved timeline and one execution'
  report.acceptance.A18 = 'partial: actual production root/child mount, generated watch handles and ready frames on close/reopen and refreshed carrier; no deliberate transport-failure reconnect or full A18 claim'
  // Cleanup writes are only allowed after unambiguous successful completion.
  await guard()
  const archiveRequest = `ui-progress-archive-${runId}`
  // Archive intentionally uses the original generated getter, bypassing the UI create-only observer.
  const archived = await bounded(page.evaluate(async ({ parent, standby, request, name }) => {
    const s = globalThis.__standbyUiProgress
    const rows = Object.values(s.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    if (s.uncertain || s.pending || rows.length !== 1 || rows[0].id !== parent) throw new Error('Standby archive guard')
    const current = await s.ctx.get('remote').codexStandby.status(parent, standby)
    const latestMains = Object.values(s.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    if (s.uncertain || s.pending || latestMains.length !== 1 || latestMains[0].id !== parent) throw new Error('Standby archive changed selection')
    if (!current?.ok || current.value.record.agentId !== standby || current.value.record.name !== name || current.value.record.execution !== 'idle' || current.value.record.activeTurnId || current.value.approvals.some(row => ['pending', 'reply_prepared'].includes(row.state)) || current.value.messages.some(row => row.state !== 'completed')) throw new Error('Standby archive precondition')
    s.forbidWrites = true
    return s.archiveOriginal(parent, standby, request)
  }, { parent: ownParent, standby: ownStandby, request: archiveRequest, name })).catch(error => { mutationUncertain = true; throw error })
  if (!archived?.ok || !archived.value.accepted || archived.value.deliveryState === 'delivery_unknown') { mutationUncertain = true; throw fail('ARCHIVE_UNCONFIRMED') }
  report.receipts.push({ method: 'archive', requestIdSha256: hash(archiveRequest), agentIdSha256: hash(archived.value.agentId), accepted: archived.value.accepted, deliveryState: archived.value.deliveryState, revision: archived.value.revision })
  check('own-standby-archived-confirmed', (await status()).record.lifecycle === 'archived')
  report.cleanup.push({ action: 'own-standby-archive', pass: true })
  await guard()
  await evaluate(({ own, previous }) => {
    const s = globalThis.__standbyUiProgress, rows = Object.values(s.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    if (s.uncertain || s.pending || rows.length !== 1 || rows[0].id !== own || own === previous) throw new Error('Original selection restoration guard')
    s.ctx.get('uiWorkspace').openSession(previous)
  }, { own: ownParent, previous: previousMain })
  const selectionCleared = await waitRead(() => evaluate(({ own, previous }) => {
    const rows = Object.values(globalThis.__standbyUiProgress.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    return rows.length === 1 && rows[0].id === previous && !rows.some(row => row.id === own)
  }, { own: ownParent, previous: previousMain }), Boolean)
  check('own-view-closed-context-initial-main-restored', selectionCleared)
  // Guard restored selection then archive only server-minted own parent, never previous.
  report.phase = 'owned-parent-archive'
  await waitRead(() => evaluate(() => typeof globalThis.__standbyUiProgress.archiveParentCall === 'function'), Boolean)
  const parentArchive = await bounded(page.evaluate(async ({ own, previous }) => {
    const s = globalThis.__standbyUiProgress, rows = Object.values(s.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    if (s.uncertain || s.pending || rows.length !== 1 || rows[0].id !== previous || own === previous) throw new Error('Parent archive guard')
    return s.archiveParentCall({ sessionId: own })
  }, { own: ownParent, previous: previousMain })).catch(error => { mutationUncertain = true; throw error })
  if (!parentArchive?.ok || !parentArchive.value.archivedSessionIds.includes(ownParent)) { mutationUncertain = true; throw fail('PARENT_ARCHIVE_UNCONFIRMED') }
  report.cleanup.push({ action: 'own-parent-archive', pass: true }); report.pass = true
} catch (error) {
  if (page && !page.isClosed()) {
    try {
      report.invocationDiagnostic = await evaluate(() => {
        const s = globalThis.__standbyUiProgress
        return s ? { parentCreate: s.parentCreate ?? null, preflight: s.preflight ?? [], productionCreateAttempted: s.calls.some(row => row.method === 'create'), pendingUiWrites: s.pending, uiWriteUncertain: s.uncertain } : null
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
    report.cleanup.push({ action: 'retain-for-human-review', pass: false, humanApprovalRequired: error?.probeCode === 'HUMAN_APPROVAL_REQUIRED', mutationUncertain, ownsConfirmedParent: !!ownParent, ownsConfirmedStandby: !!ownStandby, progressCompleted: completed })
  }
  if (page && !page.isClosed()) {
    try { await collectStreams('failure-final-read') } catch { /* Deadline or lost carrier: no replay/cleanup writes. */ }
  }
} finally {
  clearTimeout(emergency)
  report.durationMs = Date.now() - started
  if (browser) { try { await browser.close() } catch { /* Only our browser. */ } }
  const resultFile = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-ui-progress-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: report.kind, runId, pass: report.pass, checks: report.checks.length, resultFile }))
  process.exitCode = report.pass || report.preflightComplete ? 0 : 1
}
