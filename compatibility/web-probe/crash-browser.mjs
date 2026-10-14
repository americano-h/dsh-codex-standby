// Prepared A08 browser driver. All domain actions use public generated facades.
// This is a managed probe control channel, never a native Codex RPC proxy.
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
const args = process.argv.slice(2), values = prefix => args.filter(a => a.startsWith(prefix)).map(a => a.slice(prefix.length))
const [runId] = values('--run-id='), [hostModuleSha256] = values('--host-module-sha256='), [sceneCase] = values('--case=')
const demand = (yes, code) => { if (!yes) throw Error(code) }
demand(args.length === 5 && values('--run-id=').length === 1 && /^[a-f0-9-]{36}$/.test(runId ?? '') && values('--host-module-sha256=').length === 1 && /^[a-f0-9]{64}$/.test(hostModuleSha256 ?? '') && values('--case=').length === 1 && ['before-send', 'ack-confirmed'].includes(sceneCase) && args.includes('--authorize-action-writes') && args.includes('--authorize-workspace-registration'), 'EXPLICIT_BROWSER_AUTHORIZATION')
const hash = value => createHash('sha256').update(String(value)).digest('hex'), stamp = () => new Date().toISOString().replace(/[:.]/g, '-')
const directory = dirname(fileURLToPath(import.meta.url)), claims = '/Users/mac/.dsh/profiles/standby-dev/plugin-data/web-probe-claims'
const started = Date.now(), deadline = started + 170000
const report = { kind: 'web-crash-browser', runId, case: sceneCase, at: stamp(), hostModuleSha256, browserModuleSha256: hash(await readFile(fileURLToPath(import.meta.url))), scenarioPass: false, A08: 'incomplete: sent-noACK, original-thread reconciliation and external restart not exercised', checks: [], browserErrors: [], mutationUncertain: false, phase: 'initialize', acceptanceScope: 'one real native disconnect and bounded public-state observation only' }
let browser, page, emergency, parentId, workspaceId, standbyId, cwd, threadId, turnId, messageId, requestId, generation, claimed = false
const remaining = () => { demand(Date.now() < deadline, 'DEADLINE'); return deadline - Date.now() }
async function bounded(promise, maximum = 12000) { let timer; try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('BOUNDED_TIMEOUT')), Math.min(maximum, remaining())) })]) } finally { clearTimeout(timer) } }
const check = (name, value) => { report.checks.push({ name, pass: !!value }); demand(value, 'CHECK_FAILED') }
async function privateWrite(name, value) {
  demand(await realpath(claims) === claims, 'CLAIM_CANONICAL')
  const h = await open(resolve(claims, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try { await h.writeFile(JSON.stringify(value)); await h.sync() } finally { await h.close() }
  const d = await open(claims, 'r'); try { await d.sync() } finally { await d.close() }
}
async function saveScene(phase, extra = {}) {
  demand(claimed, 'CLAIM_REQUIRED')
  await privateWrite(`crash-scene-${phase}-${runId}-${stamp()}.json`, { runId, case: sceneCase, phase, cwd, workspaceId, parentId, standbyId, threadId, turnId, messageId, requestId, generation, ...extra })
}
// Bounded allowlisted messages, with exactly one expected host response at a time.
const input = createInterface({ input: process.stdin, crlfDelay: Infinity }), inbox = []
let inputBytes = 0, wake, inputFailure, expectedResponse = 0
process.stdin.on('data', chunk => { inputBytes += chunk.length; if (inputBytes > 65536) { inputFailure = Error('CONTROL_INPUT_BOUND'); input.close(); process.stdin.destroy(); wake?.() } })
input.on('line', line => {
  try { demand(line.length <= 16384 && inbox.length < 2, 'CONTROL_LINE_BOUND'); const row = JSON.parse(line); demand(row.kind === 'crash-control' && row.runId === runId && row.seq === expectedResponse && ['initialize', 'armed', 'injected', 'observed'].includes(row.type), 'CONTROL_ENVELOPE'); inbox.push(row); wake?.() }
  catch { inputFailure = Error('CONTROL_INVALID'); wake?.() }
})
input.on('close', () => { inputFailure ??= Error('CONTROL_CLOSED'); wake?.() })
async function receive(type) {
  while (!inbox.length) { if (inputFailure) throw inputFailure; await bounded(new Promise(resolve => { wake = resolve }), 45000); wake = undefined }
  const row = inbox.shift(); demand(row.type === type, 'CONTROL_STAGE'); return row.data
}
async function control(seq, type, data, response) {
  expectedResponse = seq
  process.stdout.write(JSON.stringify({ kind: 'crash-control', runId, seq, type, data }) + '\n')
  return receive(response)
}
function observeProduction() {
  let loader
  const seen = new WeakSet()
  globalThis.__standbyCrash = { installed: false }
  const wrap = value => {
    if (!value || seen.has(value)) return value
    seen.add(value); let originalLoad = value.load
    const load = function (registration) {
      if (registration.id !== 'dsh-codex-standby/client') return originalLoad.call(this, registration)
      const factory = registration.factory
      return originalLoad.call(this, { ...registration, factory(require) {
        const exported = factory(require), descriptors = Object.getOwnPropertyDescriptors(exported), apply = exported.apply
        if (typeof apply !== 'function') return exported
        descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...rest) {
          ctx.plugin({
            name: 'standby-crash-operations-observer',
            inject: ['remote', 'remote.codexStandby', 'remote.session', 'remote.workspace', 'sessions', 'workspaces', 'uiWorkspace'],
            apply(operationsCtx) {
              const state = globalThis.__standbyCrash
              if (state.installed) throw Error('Duplicate crash observer')
              state.installed = true; state.ctx = operationsCtx
              operationsCtx.effect(() => () => { delete state.ctx }, 'Crash observer cleanup')
            },
          })
          return apply.call(this, ctx, ...rest)
        } }
        return Object.create(Object.getPrototypeOf(exported), descriptors)
      } })
    }
    Object.defineProperty(value, 'load', { configurable: true, enumerable: true, get: () => load, set: next => { originalLoad = next } })
    return value
  }
  Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, get: () => loader, set: value => { loader = wrap(value) } })
}
const evaluate = (fn, value) => bounded(page.evaluate(fn, value))
async function guard() {
  demand(!report.mutationUncertain, 'MUTATION_UNCERTAIN')
  demand(await evaluate(id => { const s = globalThis.__standbyCrash.ctx.get('sessions').list.getSnapshot(); const rows = Object.values(s.byId).filter(row => (row.retainedBy.mainView ?? 0) > 0); return s.phase === 'ready' && rows.length === 1 && rows[0].id === id }, parentId), 'OWN_PARENT_MAINVIEW')
}
async function rpc(method, params, write = false) {
  const arities = { create: 4, send: 6, queue: 5, status: 2, output: 5, events: 4 }
  demand(Object.hasOwn(arities, method) && params.length === arities[method] && write === ['create', 'send', 'queue'].includes(method), 'PUBLIC_RPC_ALLOWLIST')
  if (write) { await guard(); report.mutationUncertain = true; await saveScene(`intent-${method}`, { operation: method, requestId: method === 'create' ? params[1] : params[2] }) }
  const result = await evaluate(async ({ method, params }) => globalThis.__standbyCrash.ctx.get('remote').codexStandby[method](...params), { method, params })
  demand(result?.ok === true, 'REMOTE_UNCONFIRMED')
  if (write) { demand(result.value?.accepted === true, 'WRITE_RECEIPT_UNCONFIRMED'); report.mutationUncertain = false }
  return result.value
}
async function status() {
  const value = await rpc('status', [parentId, standbyId])
  demand(value.record.agentId === standbyId && value.record.parentSessionId === parentId && value.record.workspaceId === workspaceId && value.record.cwdRealpath === cwd, 'STATUS_OWNERSHIP')
  demand(!value.approvals.some(a => ['pending', 'reply_prepared'].includes(a.state)) && !['waiting_approval', 'waiting_input'].includes(value.record.execution), 'HUMAN_INTERACTION_REQUIRED')
  return value
}
async function waitRead(fn, predicate) {
  for (;;) { remaining(); const value = await fn(); if (predicate(value)) return value; await page.waitForTimeout(200) }
}
async function events() {
  const all = [], seen = new Set(); let cursor
  for (let n = 0; n < 12; n++) { const p = await rpc('events', [parentId, standbyId, cursor, 100]); all.push(...p.events); if (!p.nextCursor) return all; demand(!seen.has(p.nextCursor), 'EVENT_CURSOR_LOOP'); seen.add(p.nextCursor); cursor = p.nextCursor }
  throw Error('EVENT_PAGE_BOUND')
}
function noTools(rows) { return !rows.some(row => ['command.started', 'command.output', 'command.completed', 'file.changed', 'approval.pending'].includes(row.kind) || (row.kind === 'tool.activity' && !['userMessage', 'reasoning', 'plan'].includes(row.data?.type))) }
try {
  demand(await realpath(claims) === claims && await realpath(dirname(claims)) === dirname(claims), 'CLAIM_CANONICAL')
  const cs = await stat(claims); demand(cs.uid === process.getuid() && (cs.mode & 0o777) === 0o700, 'CLAIM_DIRECTORY')
  const path = resolve(claims, `crash-host-claim-${runId}.json`)
  demand(await realpath(path) === path, 'HOST_CLAIM_CANONICAL')
  const h = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  let hostClaim
  try { const s = await h.stat(); demand(s.uid === process.getuid() && (s.mode & 0o777) === 0o600 && s.size < 4096 && s.isFile(), 'HOST_CLAIM_PRIVATE'); hostClaim = JSON.parse(await h.readFile('utf8')) } finally { await h.close() }
  demand(hostClaim.runId === runId && hostClaim.case === sceneCase && hostClaim.hostModuleSha256 === hostModuleSha256 && hostClaim.state === 'claimed-never-replay', 'HOST_CLAIM_BINDING')
  await privateWrite(`crash-claim-${runId}.json`, { runId, case: sceneCase, at: stamp(), hostModuleSha256, browserModuleSha256: report.browserModuleSha256, state: 'claimed-never-replay' }); claimed = true
  emergency = setTimeout(() => { report.deadlineReached = true; input.close(); process.stdin.destroy(); void browser?.close().catch(() => {}) }, remaining())
  const initial = await receive('initialize')
  demand(initial.case === sceneCase && initial.hostModuleSha256 === hostModuleSha256 && Number.isSafeInteger(initial.hostPid), 'INITIAL_BINDING')
  const url = new URL(initial.url); delete initial.url
  demand(url.origin === 'http://127.0.0.1:19388' && url.pathname === '/' && !url.username && !url.password, 'ISOLATED_URL')
  cwd = initial.cwd
  demand(typeof cwd === 'string' && cwd.startsWith(`/private/tmp/dsh-standby-crash-${sceneCase}-`) && await realpath(cwd) === cwd, 'DEDICATED_CWD')
  const ds = await stat(cwd); demand(ds.uid === process.getuid() && (ds.mode & 0o777) === 0o700 && ds.isDirectory(), 'CWD_OWNERSHIP')
  const { chromium } = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))('playwright')
  browser = await bounded(chromium.launch({ channel: 'chrome', headless: true }))
  const context = await browser.newContext({ locale: 'en-US' }); page = await context.newPage(); page.setDefaultTimeout(10000)
  page.on('pageerror', error => report.browserErrors.push({ kind: 'pageerror', sha256: hash(error.message) }))
  await page.addInitScript(observeProduction)
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: Math.min(12000, remaining()) }); url.search = ''; url.hash = ''
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => { const c = globalThis.__standbyCrash?.ctx; return !!c && c.get('sessions').list.getSnapshot().phase === 'ready' && c.get('workspaces').list.getSnapshot().phase === 'ready' })
  report.phase = 'workspace-create'; report.mutationUncertain = true; await saveScene('workspace-intent')
  const registered = await evaluate(async path => {
    const ctx = globalThis.__standbyCrash.ctx
    if (ctx.get('workspaces').list.getSnapshot().items.some(row => row.path === path)) throw Error('Dedicated workspace already registered')
    return ctx.get('remote').workspace.create({ path })
  }, cwd)
  demand(registered?.ok && registered.value?.created === true && typeof registered.value.workspace?.workspaceId === 'string' && registered.value.workspace.path === cwd && registered.value.workspace.sessionIds?.length === 0, 'WORKSPACE_CREATE_RECEIPT')
  workspaceId = registered.value.workspace.workspaceId; await saveScene('workspace'); report.mutationUncertain = false
  report.phase = 'parent-create'; report.mutationUncertain = true; await saveScene('parent-intent')
  const parent = await evaluate(async workspaceId => globalThis.__standbyCrash.ctx.get('remote').session.create({ workspaceId }), workspaceId)
  demand(parent?.ok && typeof parent.value?.sessionId === 'string', 'PARENT_CREATE_RECEIPT')
  parentId = parent.value.sessionId; await saveScene('parent'); report.mutationUncertain = false
  await evaluate(id => globalThis.__standbyCrash.ctx.get('uiWorkspace').openSession(id), parentId)
  await page.waitForFunction(id => { const s = globalThis.__standbyCrash.ctx.get('sessions').list.getSnapshot(); return Object.values(s.byId).some(row => row.id === id && (row.retainedBy.mainView ?? 0) > 0) }, parentId)
  report.phase = 'pure-text-warmup'; requestId = randomUUID()
  const marker = `CRASH_WARMUP_${runId.replaceAll('-', '')}`
  const created = await rpc('create', [parentId, requestId, `Crash ${sceneCase} ${runId.slice(0, 8)}`, `Reply exactly ${marker}. Use no tools, commands, files, network requests, or approvals.`], true)
  demand(typeof created.agentId === 'string' && typeof created.messageId === 'string', 'CREATE_IDS'); standbyId = created.agentId; await saveScene('standby')
  const warm = await waitRead(status, s => { demand(!['unavailable', 'recovery_required'].includes(s.record.execution), 'WARMUP_RECOVERY'); return s.record.execution === 'idle' && s.messages.length === 1 && s.messages[0].state === 'completed' && !!s.record.lastOutcome })
  threadId = warm.record.codexThreadId; generation = warm.record.generation
  check('pure-text-native-warmup', warm.record.lastOutcome.status === 'completed' && warm.record.lastOutcome.text === marker && warm.messages[0].requestId === requestId && noTools(await events()))
  await rpc('queue', [parentId, standbyId, randomUUID(), 'pause', undefined], true)
  requestId = randomUUID()
  const text = sceneCase === 'before-send' ? `Reply only UNSENT_${runId}. Use no tools or files.` : 'Produce a long plain-text numbered explanation of the integers 1 through 2000, one line per integer. Use no tools, commands, files, network requests, or approvals. This is a bounded crash experiment; do not execute anything.'
  const sent = await rpc('send', [parentId, standbyId, requestId, text, 'queue', false], true)
  demand(typeof sent.messageId === 'string', 'SEND_ID'); messageId = sent.messageId
  await saveScene('queued')
  if (sceneCase === 'ack-confirmed') {
    await rpc('queue', [parentId, standbyId, randomUUID(), 'resume', undefined], true)
    await waitRead(status, s => { demand(!['unavailable', 'recovery_required'].includes(s.record.execution) && !s.outcomes.some(o => o.turnId === s.messages.find(m => m.messageId === messageId)?.codexTurnId), 'ACK_WINDOW_MISSED'); const m = s.messages.find(m => m.messageId === messageId); return m?.state === 'submitted' && !!m.codexTurnId && s.record.activeTurnId === m.codexTurnId })
    // Pause dispatch of future messages without interrupting the current native turn.
    await rpc('queue', [parentId, standbyId, randomUUID(), 'pause', undefined], true)
  }
  const staged = await status(), stagedMessage = staged.messages.find(m => m.messageId === messageId)
  turnId = stagedMessage.codexTurnId; generation = staged.record.generation
  demand(staged.record.queuePaused && staged.record.codexThreadId === threadId && staged.messages.length === 2 && noTools(await events()), 'STAGED_STATE')
  await saveScene('stage')
  report.phase = 'host-journal-proof'
  const armed = await control(1, 'prepared', { parentId, workspaceId, standbyId, messageId, requestId, threadId, turnId, generation }, 'armed')
  // Journal visibility alone could precede fsync. A facade revision at least as
  // new as the verified journal sequence establishes that commit completed.
  const committed = await status(), cm = committed.messages.find(m => m.messageId === messageId)
  demand(committed.record.revision >= armed.sequence && committed.record.queuePaused && committed.record.generation === generation && committed.record.codexThreadId === threadId, 'POSTCOMMIT_FACADE_PROOF')
  if (sceneCase === 'before-send') demand(cm.state === 'queued' && cm.codexTurnId === null && committed.record.activeTurnId === null, 'BEFORE_SEND_FACADE')
  else demand(cm.state === 'submitted' && cm.codexTurnId === turnId && committed.record.activeTurnId === turnId && !committed.outcomes.some(o => o.turnId === turnId), 'ACK_FACADE_ACTIVE')
  report.phase = 'native-crash'; await saveScene('fire-intent', { journalSequence: armed.sequence, publicRevision: committed.record.revision })
  await control(2, 'fire', { publicRevision: committed.record.revision }, 'injected')
  const crashed = await waitRead(status, s => ['unavailable', 'recovery_required'].includes(s.record.execution))
  const expectedExecution = sceneCase === 'before-send' ? 'unavailable' : 'recovery_required'
  check('crash-pauses-original-binding', crashed.record.execution === expectedExecution && crashed.record.queuePaused && crashed.record.codexThreadId === threadId && crashed.record.generation === generation)
  for (let n = 0; n < 10; n++) {
    const s = await status(), m = s.messages.find(m => m.messageId === messageId)
    demand(s.record.queuePaused && s.messages.length === 2 && s.record.codexThreadId === threadId && s.record.generation === generation && s.record.execution === expectedExecution, 'AUTO_REPLAY_OR_STATE_CHANGE')
    if (sceneCase === 'before-send') demand(m.state === 'queued' && m.codexTurnId === null, 'UNSENT_NOT_RETAINED')
    else demand(m.codexTurnId === turnId && s.record.activeTurnId === turnId && !s.outcomes.some(o => o.turnId === turnId), 'ACK_WINDOW_RACED_TERMINAL')
    await page.waitForTimeout(200)
  }
  check('no-tool-side-effects-observed', noTools(await events()))
  check('no-page-errors', report.browserErrors.length === 0)
  report.ids = Object.fromEntries(Object.entries({ parentId, workspaceId, standbyId, threadId, turnId, messageId, requestId }).map(([key, value]) => [key + 'Sha256', value ? hash(value) : null]))
  report.observed = { execution: expectedExecution, queuePaused: true, generation, readSamples: 10, minimumObservationMs: 2000, noNewMessageOrGeneration: true, journalProofSeq: armed.proofSeq, publicRevision: committed.record.revision }
  report.phase = 'postcrash-observed'; await saveScene('postcrash', { restartPhase: 'external explicit execution required' })
  const cleanup = await control(3, 'observed', { scenarioPass: true }, 'observed')
  report.cleanup = { capturedIdentitiesGone: cleanup.capturedIdentitiesGone, nativeManagedRangeObserved: false, scope: 'pre-captured OS identities only; escaped or uncaptured descendants not proven absent' }
  report.scenarioPass = true
} catch (error) {
  report.scenarioPass = false
  report.failureSha256 = hash(error?.message ?? error)
  report.failureCode = typeof error?.message === 'string' && /^[A-Z0-9_]{1,80}$/.test(error.message) ? error.message : 'PROBE_FAILED_OR_UNCERTAIN'
} finally {
  clearTimeout(emergency); input.close(); process.stdin.destroy()
  if (browser) await bounded(browser.close().catch(() => {}), 3000).catch(() => {})
  report.elapsedMs = Date.now() - started
  report.sceneRetained = true; report.automaticDomainCleanup = false
  await writeFile(resolve(directory, `result-crash-browser-${stamp()}-${runId}.json`), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  process.stdout.write(JSON.stringify({ kind: report.kind, runId, scenarioPass: report.scenarioPass }) + '\n')
  process.exitCode = report.scenarioPass ? 0 : 1
}
