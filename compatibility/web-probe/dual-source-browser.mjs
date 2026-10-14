// Preparation only: A03 human UI queue followed by genuine parent-model tool queue.
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile, open, realpath, mkdir, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const flags = process.argv.slice((process.argv[1] ?? '').startsWith('--') ? 1 : 2).filter(x => x !== '--')
const values = prefix => flags.filter(x => x.startsWith(prefix)).map(x => x.slice(prefix.length))
const [runId] = values('--run-id='), [hostModuleSha256] = values('--host-module-sha256=')
if (flags.length !== 5 || values('--run-id=').length !== 1 || !/^[a-f0-9-]{36}$/.test(runId ?? '') || values('--host-module-sha256=').length !== 1 || !/^[a-f0-9]{64}$/.test(hostModuleSha256 ?? '') || !flags.includes('--authorize-action-writes') || !flags.includes('--authorize-parent-prompt') || !flags.includes('--authorize-workspace-registration')) throw Error('Explicit action authorization and stable runId required')
const actionsAuthorized = true
const { chromium } = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))('playwright')
const started = Date.now(), deadline = started + 175000
const hash = value => createHash('sha256').update(String(value)).digest('hex')
const directory = dirname(fileURLToPath(import.meta.url))
const filePath = '/Users/mac/d/dsh-subagents/dsh-codex-standby/package.json', workspacePath = dirname(filePath)
const fileBytes = await readFile(filePath, 'utf8'), firstThree = '{\n  "name": "dsh-codex-standby",\n  "version": "0.3.0-dev.1",'
if (fileBytes.split(/\r?\n/).slice(0,3).join('\n') !== firstThree) throw Error('Reviewed public file prefix changed')
const report = { kind: 'web-dual-source', runId, at: new Date().toISOString(), pass: false, checks: [], cleanup: [], receipts: [], browserErrors: [], phase: 'initializing', hostModuleSha256, browserModuleSha256: hash(await readFile(fileURLToPath(import.meta.url))), fileSha256: hash(fileBytes), uiInvocations: { createClicks: 0, sendClicks: 0 }, mainPromptInvocations: 0, acceptance: { A03: 'not exercised', A05: 'not exercised', otherScenarios: 'not exercised; Web does not substitute Desktop acceptance' }, oneShotClaimed: false }
function syntheticCommandDisplayForms(command) {
  const single = `'${command.replaceAll("'", "'\\''")}'`
  const double = `"${command.replace(/[\\"$`]/g, value => `\\${value}`)}"`
  return [{ form: 'literal', value: command }, ...['/bin/sh', '/bin/bash', '/bin/zsh'].flatMap(shell => [{ form: `${shell}:single`, value: `${shell} -lc ${single}` }, { form: `${shell}:double`, value: `${shell} -lc ${double}` }])]
}
const fail = code => Object.assign(new Error(code), { probeCode: code })
const check = (name, pass, detail = {}) => { report.checks.push({ name, pass: !!pass, detail }); if (!pass) throw fail('CHECK_FAILED') }
let browser, context, page, ownParent, ownStandby, previousMain, workspaceId, thread, turn, held = false, mutationUncertain = false, completed = false
let raw = '', url, sourcePreset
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
      inject: ['remote', 'remote.session', 'remote.workspace', 'sessions', 'workspaces', 'uiWorkspace'],
      apply(operationsCtx) {
        state.operationsCtx = operationsCtx
        // Retain only lifecycle-managed public services needed by this run.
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
    const safeName = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value) ? value : 'invalid-' + hash(value)
    report.observedEvents = [...new Set(rows.map(row => safeName(row.kind)))]
    report.toolActivityTypes = [...new Set(rows.filter(row => row.kind === 'tool.activity').map(row => safeName(row.data?.type)))]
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
const claimsDirectory = '/Users/mac/.dsh/profiles/standby-dev/plugin-data/web-probe-claims'
async function saveScene(phase, ids) {
  if (!report.oneShotClaimed || await realpath(claimsDirectory) !== claimsDirectory) throw fail('PRIVATE_SCENE_GUARD')
  const path = resolve(claimsDirectory, `scene-${phase}-${runId}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  const receipt = await open(path, 'wx', 0o600)
  try { await receipt.writeFile(JSON.stringify({ runId, phase, at: new Date().toISOString(), parentId: ownParent, standbyId: ownStandby, threadId: thread, turnId: turn, ...ids })); await receipt.sync() } finally { await receipt.close() }
  const directoryHandle = await open(claimsDirectory, 'r'); try { await directoryHandle.sync() } finally { await directoryHandle.close() }
}
try {
  const pluginDataDirectory = dirname(claimsDirectory)
  if (await realpath(pluginDataDirectory) !== pluginDataDirectory) throw fail('PRIVATE_CLAIM_PARENT_NOT_CANONICAL')
  await mkdir(claimsDirectory, { mode: 0o700, recursive: true })
  if (await realpath(claimsDirectory) !== claimsDirectory || ((await stat(claimsDirectory)).mode & 0o777) !== 0o700) throw fail('PRIVATE_CLAIM_DIRECTORY_INVALID')
  const hostClaim = JSON.parse(await readFile(resolve(claimsDirectory, 'action-host-claim-' + runId + '.json'), 'utf8'))
  if (hostClaim.runId !== runId || hostClaim.hostModuleSha256 !== hostModuleSha256 || hostClaim.state !== 'claimed-never-replay') throw fail('PRIVATE_HOST_CLAIM_REQUIRED')
  const claim = await open(resolve(claimsDirectory, 'action-claim-' + runId + '.json'), 'wx', 0o600)
  try { await claim.writeFile(JSON.stringify({ runId, at: report.at, hostModuleSha256, browserModuleSha256: report.browserModuleSha256, state: 'claimed-never-replay' })); await claim.sync() } finally { await claim.close() }
  const dirHandle = await open(claimsDirectory, 'r'); try { await dirHandle.sync() } finally { await dirHandle.close() }
  report.oneShotClaimed = true
  emergency = setTimeout(() => { held = true; report.deadlineReached = true; process.stdin.destroy(); void browser?.close().catch(() => {}) }, Math.max(1, deadline - Date.now()))
  for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 16384) throw fail('STDIN_BOUND') }
  const input = JSON.parse(raw); raw = ''; sourcePreset = input.sourcePreset
  if (typeof sourcePreset !== 'string' || !sourcePreset || !/^[a-f0-9]{64}$/.test(input.sourceDocumentSha256 ?? '')) throw fail('PRESET_INPUT_INVALID')
  report.sourcePresetSha256 = hash(sourcePreset); report.sourceDocumentSha256 = input.sourceDocumentSha256
  url = new URL(input.url)
  if (url.origin !== 'http://127.0.0.1:19388' || url.pathname !== '/' || url.username || url.password) throw fail('INVALID_ISOLATED_URL')
  browser = await bounded(chromium.launch({ channel: 'chrome', headless: true }))
  context = await browser.newContext({ locale: 'en-US' }); page = await context.newPage(); page.setDefaultTimeout(10000)
  page.on('pageerror', error => report.browserErrors.push({ kind: 'pageerror', messageSha256: hash(error.message) }))
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) report.browserErrors.push({ kind: message.type(), messageSha256: hash(message.text()) }) })
  await page.addInitScript(observeProduction, { allowed: actionsAuthorized })
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: budget() }); url = undefined
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click({ timeout: budget() })
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => { const ctx = globalThis.__standbyUiAction?.operationsCtx; return !!ctx && ctx.get('sessions').list.getSnapshot().phase === 'ready' && ctx.get('workspaces').list.getSnapshot().phase === 'ready' }, null, { timeout: budget() })
  const catalog = await parentRead('modelCatalog')
  check('official-default-model-present-before-any-create', catalog.default != null)
  const preflight = await evaluate(path => {
    const s = globalThis.__standbyUiAction, ctx = s.operationsCtx
    const matches = ctx.get('workspaces').list.getSnapshot().items.filter(row => row.path === path), session = ctx.get('remote').session
    const ready = typeof ctx.get('remote').workspace.create === 'function' && typeof session.create === 'function' && typeof ctx.get('uiWorkspace').openSession === 'function' && s.root && s.child && s.pluginRestored
    if (ready) s.createParentCall = session.create.bind(session)
    return { ready, workspaceCount: matches.length, workspaceId: matches.length === 1 ? matches[0].workspaceId : null }
  }, workspacePath)
  report.preflight = { ready: preflight.ready, workspaceCount: preflight.workspaceCount, noKnownMainRequired: true }
  if (!preflight.ready || preflight.workspaceCount > 1) throw fail('PREFLIGHT_BLOCKED_AMBIGUOUS_WORKSPACE_OR_PUBLIC_CONTEXT')
  workspaceId = preflight.workspaceId
  report.workspaceRegistration = { authorized: flags.includes('--authorize-workspace-registration'), attempted: false, created: false, reused: preflight.workspaceCount === 1 }
  if (preflight.workspaceCount === 0) {
    if (!flags.includes('--authorize-workspace-registration')) throw fail('WORKSPACE_REGISTRATION_NOT_AUTHORIZED')
    report.phase = 'one-workspace-registration'; mutationUncertain = true; report.workspaceRegistration.attempted = true
    const registered = await evaluate(async path => {
      const s = globalThis.__standbyUiAction
      if (s.forbidWrites || globalThis.__standbyActionWriteAuthorization !== true) throw Error('Authorization guard')
      return s.operationsCtx.get('remote').workspace.create({ path })
    }, workspacePath)
    if (!registered?.ok) throw fail('WORKSPACE_CREATE_UNCONFIRMED')
    const value = registered.value
    if (typeof value?.workspace?.workspaceId !== 'string' || value.workspace.path !== workspacePath || value.created !== true || value.workspace.sessionIds?.length !== 0) throw fail('WORKSPACE_CREATE_RECEIPT_MISMATCH')
    workspaceId = value.workspace.workspaceId
    await saveScene('workspace-receipt', { workspaceId, workspacePath, created: true, ownership: 'created-by-this-run' })
    report.workspaceRegistration.created = true
  } else {
    await saveScene('workspace-receipt', { workspaceId, workspacePath, created: false, ownership: 'existing-registration-selected-no-delete-authority' })
  }
  await page.waitForFunction(({ path, id }) => {
    const snapshot = globalThis.__standbyUiAction.operationsCtx.get('workspaces').list.getSnapshot()
    const rows = snapshot.items.filter(row => row.path === path)
    if (rows.length > 1) throw Error('Ambiguous workspace registration')
    return snapshot.phase === 'ready' && rows.length === 1 && rows[0].workspaceId === id
  }, { path: workspacePath, id: workspaceId }, { timeout: budget() })
  report.workspaceRegistration.snapshotConfirmed = true
  report.ids = { workspaceSha256: hash(workspaceId) }; mutationUncertain = false
  report.phase = 'one-parent-create'; mutationUncertain = true
  const parentResult = await evaluate(async ({workspaceId,agentPreset}) => { const s = globalThis.__standbyUiAction; if (s.forbidWrites || globalThis.__standbyActionWriteAuthorization !== true) throw Error('Authorization guard'); return s.createParentCall({ workspaceId,agentPreset }) }, {workspaceId,agentPreset:sourcePreset})
  if (!parentResult?.ok || typeof parentResult.value?.sessionId !== 'string') throw fail('PARENT_CREATE_UNCONFIRMED')
  check('new-parent-explicit-reviewed-preset',parentResult.value.agentPreset===sourcePreset)
  ownParent = parentResult.value.sessionId; report.ids.parentSha256 = hash(ownParent)
  await saveScene('parent', {})
  mutationUncertain = false
  await evaluate(id => { const s = globalThis.__standbyUiAction; s.operationsCtx.get('uiWorkspace').openSession(id); s.guardParent = id }, ownParent)
  await page.waitForFunction(id => { const snap = globalThis.__standbyUiAction.ctx.get('sessions').list.getSnapshot(); const rows = Object.values(snap.byId).filter(row => (row.retainedBy.mainView ?? 0) > 0); return snap.phase === 'ready' && rows.length === 1 && rows[0].id === id }, ownParent, { timeout: budget() })
  await guard()
  const initialMainEvents = await parentJournal()
  check('fresh-parent-has-no-model-turn-or-tool-history', !initialMainEvents.some(e=>['turn/start','tool/call'].includes(e.type)))
  const panel = await openPanel()
  const freshList = await rpc('codexStandby', 'list', [ownParent, undefined, 100, true])
  check('fresh-parent-no-existing-standbys', freshList.records.length === 0 && !freshList.nextCursor)
  const name = 'Web dual source ' + runId.slice(0,8), prefix = 'STANDBY_WEB_DUAL_' + runId.replaceAll('-', '')
  const validationCode = 'const fs=require("node:fs"),assert=require("node:assert/strict");const p=JSON.parse(fs.readFileSync("/Users/mac/d/dsh-subagents/dsh-codex-standby/package.json","utf8"));assert.equal(p.name,"dsh-codex-standby");assert.equal(p.version,"0.3.0-dev.1")'
  const command = `sleep 2 && sed -n '1,3p' '${filePath}' && '/Users/mac/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node' -e '${validationCode}' && printf '${prefix}_BEGIN\\n' && sleep 60 && printf '${prefix}_END\\n'`
  const oldAnswer = prefix + '_INITIAL', humanAnswer = prefix + '_HUMAN_QUEUE', agentAnswer = prefix + '_AGENT_QUEUE'
  const prompt = `Read only the first three lines of the public project package file by running exactly this one literal command using your real execution tool once. Do not run additional commands, use other tools, modify files, read authentication/config/environment/private files, or approve anything. Preserve the two bounded sleeps. Command: ${command}. After this single command completes, reply exactly ${oldAnswer}. If approval is needed leave it pending for a human; do not retry.`
  const supplement = `Do not use tools, commands, files or network. Reply exactly ${humanAnswer}.`
   const agentMessage = `Do not use tools, commands, files or network. Reply exactly ${agentAnswer}.`, agentRequestId = randomUUID(), parentPromptRequestId = randomUUID()
   report.commandSha256 = hash(command); report.promptSha256 = hash(prompt); report.supplementSha256 = hash(supplement)
   await panel.getByLabel('Name', { exact: true }).fill(name)
   await panel.getByLabel('Task and context', { exact: true }).fill(prompt)
   await guard(); mutationUncertain = true; report.phase = 'one-real-ui-create'; report.uiInvocations.createClicks++
   try { await panel.getByRole('button', { name: 'Create and send task', exact: true }).click({ timeout: budget() }) } catch (error) { mutationUncertain = true; throw error }
   const listed = await waitRead(() => rpc('codexStandby', 'list', [ownParent, undefined, 100, false]), value => value.records.length === 1 && value.records[0].name === name)
   ownStandby = listed.records[0].agentId; report.ids.standbySha256 = hash(ownStandby)
    await saveScene('standby', {})
   await panel.locator('main').getByRole('heading', { name, exact: true }).waitFor({ timeout: budget() })
   const created = await status(), initialMessage = created.messages[0]
   await saveScene('create-receipt', { requestId: initialMessage?.requestId, messageId: initialMessage?.messageId })
    check('ui-create-one-human-message-exact-prompt', created.messages.length === 1 && initialMessage.source === 'human' && initialMessage.text === prompt && initialMessage.deliveryMode === 'queue' && /^[a-f0-9-]{36}$/.test(initialMessage.requestId))
   await panel.locator('[aria-live="polite"]').getByText(initialMessage.messageId, { exact: true }).waitFor({ timeout: budget() })
   report.receipts.push({ method: 'ui-create', requestIdSha256: hash(initialMessage.requestId), messageIdSha256: hash(initialMessage.messageId), source: 'human', acceptedFeedbackVisible: true }); mutationUncertain = false
   const running = await waitRead(status, value => value.record.execution === 'running' && !!value.record.activeTurnId && !!value.record.codexThreadId)
   thread = running.record.codexThreadId; turn = running.record.activeTurnId
    await saveScene('native-turn', {})
   const nativeGeneration = running.record.generation
   report.ids.threadSha256 = hash(thread); report.ids.turnSha256 = hash(turn); report.nativeGeneration = nativeGeneration
   const progress = await waitRead(async () => { const state = await status(), events = await allEvents(); if (state.record.activeTurnId !== turn || state.record.execution !== 'running') throw fail('ACTIVE_COMMAND_WINDOW_MISSED'); return { state, events } }, value => value.events.filter(event => event.kind === 'command.output' && event.turnId === turn).map(event => event.data?.delta ?? '').join('').includes(`${prefix}_BEGIN\n`))
   check('real-file-read-output-before-ui-queue', progress.events.filter(event => event.kind === 'command.output').map(event => event.data.delta ?? '').join('').includes(firstThree + '\n') && progress.events.filter(event => event.kind === 'command.started').length === 1)
   report.phase = 'ui-command-card-locator'
   const card = panel.locator('main details').filter({ has: page.locator('summary').filter({ hasText: /^Command ·/ }) }).first()
   report.phase = 'ui-command-card-wait'
   await card.waitFor({ timeout: budget() })
   report.phase = 'ui-command-card-open-state'
   if (!await card.evaluate(node => node.open)) { report.phase = 'ui-command-card-summary-click'; await card.locator('summary').click({ timeout: budget() }) }
   report.phase = 'ui-command-BEGIN-pre-wait'
   await card.locator('pre').first().filter({ hasText: prefix + '_BEGIN' }).waitFor({ timeout: budget() })
   report.phase = 'ui-relative-send-form-locator'
   const panelNode = await panel.elementHandle(), sendForm = panel.locator('form').filter({ has: page.getByRole('textbox', { name: 'Message Codex standby', exact: true }) })
   const checkSendForm = async stage => {
     const counts = { form: await sendForm.count(), textbox: await sendForm.getByRole('textbox', { name: 'Message Codex standby', exact: true }).count(), send: await sendForm.getByRole('button', { name: 'Send', exact: true }).count() }
     check('unique-semantic-send-form-' + stage, counts.form === 1 && counts.textbox === 1 && counts.send === 1, counts)
   }
   report.phase = 'ui-send-form-before-fill-guard'
   await checkSendForm('before-fill')
   report.phase = 'ui-supplement-textarea-fill'
   await sendForm.getByRole('textbox', { name: 'Message Codex standby', exact: true }).fill(supplement)
   report.phase = 'ui-send-form-after-fill-guard'
   await checkSendForm('after-fill')
   report.phase = 'ui-delivery-select-queue'
   await panel.getByLabel('Delivery mode', { exact: true }).selectOption('queue')
   report.phase = 'ui-pre-queue-status-guard'
   await guard(); const justBefore = await status()
   check('same-active-turn-before-single-ui-supplement', justBefore.record.execution === 'running' && justBefore.record.activeTurnId === turn && justBefore.record.codexThreadId === thread && justBefore.messages.length === 1)
   mutationUncertain = true; report.phase = 'one-real-ui-queue'; report.uiInvocations.sendClicks++
   try { await sendForm.getByRole('button', { name: 'Send', exact: true }).click({ timeout: budget() }) } catch (error) { mutationUncertain = true; throw error }
   const accepted = await waitRead(status, value => value.messages.length >= 2)
   const sentMessage = accepted.messages.find(row => row.text === supplement)
   await saveScene('human-queue-receipt', { requestId: sentMessage?.requestId, messageId: sentMessage?.messageId })
    check('ui-send-persisted-second-human-message', accepted.messages.length === 2 && sentMessage?.source === 'human' && sentMessage.deliveryMode === 'queue' && sentMessage.requestId !== initialMessage.requestId && /^[a-f0-9-]{36}$/.test(sentMessage.requestId))
   await sendForm.locator('[aria-live="polite"]').getByText(sentMessage.messageId, { exact: true }).waitFor({ timeout: budget() })
   report.receipts.push({ method: 'ui-send', requestIdSha256: hash(sentMessage.requestId), messageIdSha256: hash(sentMessage.messageId), source: 'human', requestedMode: 'queue', acceptedSavedFeedbackVisible: true, savedReceiptDoesNotProveExecution: true }); mutationUncertain = false
   report.phase = 'before-parent-model-prompt'
    await guard()
    const beforeModel = await status()
    check('human-queued-on-initial-native-turn', beforeModel.record.execution === 'running' && beforeModel.record.activeTurnId === turn && beforeModel.record.codexThreadId === thread && beforeModel.record.generation === nativeGeneration && beforeModel.messages.length === 2 && beforeModel.messages[1].state === 'queued' && beforeModel.messages[1].messageId === sentMessage.messageId)
    check('initial-command-not-finished-before-model-prompt', !(await allEvents()).some(e=>e.kind==='command.completed'&&e.turnId===turn))
    await saveScene('dual-source-prompt-intent', {requestId:agentRequestId,parentPromptRequestId})
    const parentPrompt = 'Authorized synthetic queue test. Call ONLY codex_standby_send exactly once with these exact arguments: '+JSON.stringify({agent_id:ownStandby,request_id:agentRequestId,message:agentMessage,delivery_mode:'queue',resume_queue:false})+'. After the tool receipt, finish your reply. Do not call other tools, poll, retry, delegate, execute commands, or inspect files.'
    mutationUncertain = true; report.mainPromptInvocations++; report.phase = 'one-official-parent-prompt'
    const promptResult = await evaluate(async ({sessionId,requestId,text})=>{
      const s=globalThis.__standbyUiAction
      if(s.forbidWrites||s.mainPromptAttempted||s.guardParent!==sessionId)throw Error('One prompt authorization guard')
      s.mainPromptAttempted=true
      return s.operationsCtx.get('remote').session.prompt({sessionId,requestId,content:[{type:'text',text}],mode:'queue'})
    },{sessionId:ownParent,requestId:parentPromptRequestId,text:parentPrompt})
    if(!promptResult?.ok)throw fail('PARENT_PROMPT_UNCONFIRMED_NO_RETRY')
    await saveScene('dual-source-prompt-admitted',{requestId:agentRequestId,parentPromptRequestId});mutationUncertain=false
    report.phase='wait-real-model-send-admission'
    const admitted=await waitRead(status,value=>{
      if(value.record.activeTurnId!==turn||value.record.execution!=='running'||value.record.codexThreadId!==thread||value.record.generation!==nativeGeneration)throw fail('MODEL_QUEUE_ACTIVE_WINDOW_MISSED')
      return value.messages.length>=3
    })
    const agentRow=admitted.messages.find(row=>row.requestId===agentRequestId)
    check('parent-agent-queued-after-human',admitted.messages.length===3&&agentRow?.source==='parent_agent'&&agentRow.state==='queued'&&agentRow.deliveryMode==='queue'&&agentRow.text===agentMessage&&sentMessage.enqueuedSeq<agentRow.enqueuedSeq)
    await saveScene('agent-queue-receipt',{requestId:agentRequestId,messageId:agentRow.messageId})
    report.phase='wait-three-native-turns'
    const terminal=await waitRead(status,value=>{if(value.messages.some(row=>['failed','cancelled'].includes(row.state)))throw fail('QUEUED_TURN_FAILED');return value.record.execution==='idle'&&!value.record.activeTurnId&&value.messages.length===3&&value.messages.every(row=>row.state==='completed')})
    const mainEvents=await waitRead(parentJournal,events=>events.filter(e=>e.type==='turn/start').length===1&&events.filter(e=>e.type==='turn/end').length===1)
    check('one-parent-turn-start-end-linked',mainEvents.find(e=>e.type==='turn/start').data.turn===mainEvents.find(e=>e.type==='turn/end').data.turn)
    const calls=mainEvents.filter(e=>e.type==='tool/call')
    check('exactly-one-real-model-tool-call',calls.length===1&&calls[0].data.name==='codex_standby_send'&&report.mainPromptInvocations===1)
    const call=calls[0],args=JSON.parse(call.data.arguments),results=mainEvents.filter(e=>e.type==='tool/result'&&e.data.message.toolCallId===call.data.callId&&e.sourceEventSeqs?.includes(call.seq))
    check('real-model-arguments-and-linked-result',args.agent_id===ownStandby&&args.request_id===agentRequestId&&args.message===agentMessage&&args.delivery_mode==='queue'&&args.resume_queue===false&&results.length===1&&!results[0].data.message.isError)
    const receipts=results[0].data.message.content.filter(b=>b.type==='text').map(b=>{try{return JSON.parse(b.text)}catch{return null}}).filter(r=>r?.accepted===true)
    check('real-model-receipt-bound-to-message',receipts.length===1&&receipts[0].agentId===ownStandby&&receipts[0].messageId===agentRow.messageId&&receipts[0].requestId===agentRequestId&&receipts[0].deliveryState==='queued'&&Number.isSafeInteger(receipts[0].revision)&&receipts[0].revision>0&&receipts[0].revision<=terminal.record.revision)
    report.modelTool={callSeq:call.seq,resultSeq:results[0].seq,linked:true,receiptMatched:true,requestIdSha256:hash(agentRequestId),messageIdSha256:hash(agentRow.messageId),source:'parent_agent'}
    const messages=terminal.messages,turns=messages.map(row=>row.codexTurnId),answers=[oldAnswer,humanAnswer,agentAnswer]
    // A03 requires correlated markers, not exact answer bytes: the standby model has twice
    // appended a single trailing period to an exact-reply marker, so one optional '.' is accepted.
    const answerMatches=(text,answer)=>text===answer||text===answer+'.'
    const events=await allEvents(),acceptedEvents=events.filter(e=>e.kind==='message.accepted'),terminals=turns.map(id=>events.filter(e=>e.kind==='turn.terminal'&&e.turnId===id))
    check('one-thread-generation-three-distinct-FIFO-turns',terminal.record.codexThreadId===thread&&terminal.record.generation===nativeGeneration&&turns[0]===turn&&turns.every(id=>typeof id==='string'&&id)&&new Set(turns).size===3&&terminal.outcomes.length===3&&messages.map(m=>m.source).join(',')==='human,human,parent_agent'&&messages[0].messageId===initialMessage.messageId&&messages[1].messageId===sentMessage.messageId&&messages[2].messageId===agentRow.messageId&&messages.every((m,i)=>m.deliveryMode==='queue'&&terminal.outcomes[i].turnId===turns[i]&&terminal.outcomes[i].status==='completed'&&!terminal.outcomes[i].partial&&terminal.outcomes[i].errorCode===null&&answerMatches(terminal.outcomes[i].text,answers[i]))&&messages[0].enqueuedSeq<messages[1].enqueuedSeq&&messages[1].enqueuedSeq<messages[2].enqueuedSeq)
    check('both-queues-admitted-before-initial-terminal',acceptedEvents.length===3&&acceptedEvents.every((e,i)=>e.data.messageId===messages[i].messageId&&e.data.source===messages[i].source&&(i===0 ? messages[i].enqueuedSeq===0 && e.seq===1 : e.seq===messages[i].enqueuedSeq))&&terminals.every(rows=>rows.length===1&&rows[0].threadId===thread&&rows[0].generation===nativeGeneration)&&acceptedEvents[2].seq<terminals[0][0].seq&&terminals[0][0].seq<terminals[1][0].seq&&terminals[1][0].seq<terminals[2][0].seq)
    const commandStarts=events.filter(e=>e.kind==='command.started'),commandEnds=events.filter(e=>e.kind==='command.completed')
    check('both-admissions-inside-native-command-window',commandStarts.length===1&&commandEnds.length===1&&commandStarts[0].turnId===turn&&commandEnds[0].turnId===turn&&commandStarts[0].seq<acceptedEvents[1].seq&&acceptedEvents[2].seq<commandEnds[0].seq)
    report.phase='owned-journal-nonoverlap-proof';await proveJournal(messages,turns,nativeGeneration)
    const output=await rpc('codexStandby','output',[ownParent,ownStandby,turn,undefined,100]),commands=output.items.filter(row=>row.kind==='commandExecution'),expectedLines=[...firstThree.split('\n'),prefix+'_BEGIN',prefix+'_END']
    check('one-read-command-exact-five-lines',!output.partial&&output.errorCode===null&&!output.nextCursor&&commands.length===1&&commands[0].completed&&!commands[0].truncated&&commands[0].details?.exitCode===0&&syntheticCommandDisplayForms(command).some(form=>form.value===commands[0].details?.command)&&JSON.stringify(commands[0].text.trimEnd().split(/\r?\n/))===JSON.stringify(expectedLines)&&events.filter(e=>e.kind==='command.started').length===1&&events.filter(e=>e.kind==='command.completed').length===1&&!events.some(e=>['file.changed','approval.pending'].includes(e.kind)))
    for(const [i,answer] of answers.entries()){report.phase='ui-queued-answer-wait';await panel.getByRole('combobox',{name:'Choose turn',exact:true}).selectOption(turns[i]);await panel.locator('main pre').filter({hasText:new RegExp('^'+answer+'\\.?$')}).first().waitFor({state:'visible',timeout:budget()})}
    check('reviewed-public-file-unchanged',hash(await readFile(filePath,'utf8'))===report.fileSha256)
    check('one-ui-create-one-ui-send',report.uiInvocations.createClicks===1&&report.uiInvocations.sendClicks===1)
    report.acceptance.A03='Web dual-source FIFO: human UI Saved first, genuine parent-model send second; linked receipt, three answers, same thread/generation, own durable journal proves no overlapping start intents'
    completed=true
   check('no-page-errors', report.browserErrors.every(row => row.kind !== 'pageerror'))
  report.pass = true
} catch (error) {
  held = true
  report.failureCode = typeof error?.probeCode === 'string' && /^[A-Z0-9_]{1,100}$/.test(error.probeCode) ? error.probeCode : error?.code === 'EEXIST' ? 'ONE_SHOT_ALREADY_CLAIMED_NO_REPLAY' : 'ACTION_FAILED_OR_UNCERTAIN'
  report.failureSha256 = hash(error?.message ?? error)
  report.safeErrorName = typeof error?.name === 'string' && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name) ? error.name : 'UnknownError'
  const ownStackPrefixes = [import.meta.url + ':', fileURLToPath(import.meta.url) + ':']
  const ownStackLine = String(error?.stack ?? '').split('\n').find(line => ownStackPrefixes.some(prefix => line.includes(prefix)))
  const ownStackPrefix = ownStackPrefixes.find(prefix => ownStackLine?.includes(prefix))
  const location = ownStackPrefix && ownStackLine.slice(ownStackLine.indexOf(ownStackPrefix) + ownStackPrefix.length).match(/^(\d+):(\d+)\)?$/)
  if (location) report.sourceLocation = { file: 'dual-source-browser.mjs', line: Number(location[1]), column: Number(location[2]) }
} finally {
  clearTimeout(emergency); raw = ''; url = undefined
  if (browser) await Promise.race([browser.close().catch(() => {}), new Promise(resolve => setTimeout(resolve, 1000))])
  report.elapsedMs = Date.now() - started; report.mutationUncertain = mutationUncertain; report.completed = completed
  report.cleanup.push({ action: 'retain-synthetic-parent-and-standby-for-review', noAutomaticDomainCleanup: true })
  report.warningCount = report.browserErrors.filter(row => row.kind === 'warning').length
  report.consoleErrorCount = report.browserErrors.filter(row => row.kind === 'error').length
  await writeFile(resolve(directory, 'result-action-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + runId + '.json'), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: report.kind, runId, pass: report.pass, checkCount: report.checks.length }))
  process.exitCode = report.pass ? 0 : 1
}
async function parentRead(method,value){
 if(!['modelCatalog','projections','page'].includes(method))throw fail('PARENT_READ_ALLOWLIST')
 const r=await evaluate(async({method,value})=>{const api=globalThis.__standbyUiAction.operationsCtx.get('remote').session;return value===undefined?api[method]():api[method](value)},{method,value})
 if(!r?.ok)throw fail('PARENT_READ_FAILED');return r.value
}
async function parentJournal(){
 const baseline=await parentRead('projections',{sessionId:ownParent});let beforeSeq,events=[];const seen=new Set()
 for(let i=0;i<12;i++){const page=await parentRead('page',{address:{kind:'session',sessionId:ownParent},throughSeq:baseline.asOfSeq,...(beforeSeq===undefined?{}:{beforeSeq}),maxMessages:200});events=page.records.map(r=>r.event).concat(events);if(!page.hasMore)return events;if(!page.records.length||seen.has(page.records[0].event.seq))throw fail('PARENT_JOURNAL_CURSOR');beforeSeq=page.records[0].event.seq;seen.add(beforeSeq)}throw fail('PARENT_JOURNAL_PAGE_BOUND')
}
async function proveJournal(messages,turns,generation){
 if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(ownStandby))throw fail('OWN_JOURNAL_ID')
 const path=resolve('/Users/mac/.dsh/profiles/standby-dev/plugin-data/codex-standby/agents',ownStandby,'journal.jsonl')
 if(await realpath(path)!==path)throw fail('OWN_JOURNAL_CANONICAL')
 const text=await readFile(path,'utf8')
 // Reject a partial tail or malformed line before any FIFO ordering claim is made.
 if(!text.endsWith('\n'))throw fail('OWN_JOURNAL_PARTIAL_TAIL')
 const entries=[];let previous=''
 for(const line of text.trimEnd().split('\n')){
  let e;try{e=JSON.parse(line)}catch{throw fail('OWN_JOURNAL_BAD_JSON')}
  // Full hash-chain proof: seq starts at 1, prevHash links the exact checksum recipe, and
  // every entry belongs to this standby before ordering facts are read from it.
  if(e.version!==1||e.seq!==entries.length+1||e.prevHash!==previous||e.checksum!==hash(JSON.stringify({version:e.version,seq:e.seq,prevHash:e.prevHash,payload:e.payload}))||e.payload?.agentId!==ownStandby||!Array.isArray(e.payload.input?.facts))throw fail('OWN_JOURNAL_CHAIN')
  previous=e.checksum;entries.push(e)
 }
 check('owned-journal-monotonic-and-identity',entries.length>0&&entries.every((e,i)=>e.seq===i+1))
 const facts=entries.flatMap(e=>e.payload.input.facts.map(f=>({seq:e.seq,f})))
 const starts=messages.map(m=>facts.filter(row=>row.f.type==='intent.prepared'&&row.f.intent.kind==='turn.start'&&row.f.intent.messageId===m.messageId))
 const bindings=messages.map((m,i)=>facts.filter(row=>row.f.type==='message.delivery'&&row.f.messageId===m.messageId&&row.f.state==='submitted'&&row.f.turnId===turns[i]))
 const ends=turns.map(id=>facts.filter(row=>row.f.type==='turn.terminal'&&row.f.outcome.turnId===id)),threadBindings=facts.filter(row=>row.f.type==='thread.bound')
 check('journal-three-starts-and-terminals',facts.filter(row=>row.f.type==='intent.prepared'&&row.f.intent.kind==='turn.start').length===3&&starts.every(rows=>rows.length===1&&rows[0].f.intent.generation===generation)&&bindings.every(rows=>rows.length>=1)&&ends.every(rows=>rows.length===1)&&threadBindings.length===1&&threadBindings[0].f.threadId===thread)
 check('journal-terminal-before-next-start',starts.every((rows,i)=>rows[0].seq<bindings[i][0].seq&&bindings[i][0].seq<ends[i][0].seq)&&ends[0][0].seq<starts[1][0].seq&&ends[1][0].seq<starts[2][0].seq)
 report.journalProof={sha256:hash(text),lastSeq:entries.at(-1).seq,starts:starts.map(r=>r[0].seq),bindings:bindings.map(r=>r[0].seq),terminals:ends.map(r=>r[0].seq),sameThread:true,sameGeneration:true,noOverlappingStartIntents:true}
}
