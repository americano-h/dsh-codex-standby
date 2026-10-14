// Preparation only. Existing synthetic parent only; no create/send/reconcile calls.
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'
const claims = '/Users/mac/.dsh/profiles/standby-dev/plugin-data/web-probe-claims'
const hash = value => createHash('sha256').update(value).digest('hex')
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')
const demand = (yes, code) => { if (!yes) throw Error(code) }
const uuid = v => typeof v === 'string' && /^[a-f0-9-]{36}$/.test(v)
const args = process.argv.slice(2)
demand(args.length === 3 && args[0].startsWith('--run-id=') && args[1].startsWith('--source-run-id=') && args[2].startsWith('--host-module-sha256='), 'EXACT_ARGUMENTS')
const runId = args[0].slice(9), sourceRunId = args[1].slice(16), hostModuleSha256 = args[2].slice(21)
demand(uuid(runId) && uuid(sourceRunId) && runId !== sourceRunId && /^[a-f0-9]{64}$/.test(hostModuleSha256), 'ARGUMENT_BINDING')
const report = { kind: 'web-crash-recovery-browser', runId, sourceRunId, hostModuleSha256, browserModuleSha256: hash(await readFile(fileURLToPath(import.meta.url))), readOnlyPass: false, resumePass: false, inspectPass: false, scenarioPass: false, A08: 'incomplete; bounded recovery subset only', browserErrors: [] }
const deadline = Date.now() + 170000
let browser, page, scene, stable, claimed = false, timer, pending, buffered, inputFailure, received = 0, controlSeq = 0, resumeInvoked = false
const remaining = () => { const n = deadline - Date.now(); demand(n > 0, 'RECOVERY_DEADLINE'); return n }
async function bounded(promise) { let timeout; try { return await Promise.race([promise, new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('RECOVERY_DEADLINE')), remaining()) })]) } finally { clearTimeout(timeout) } }
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
let rawInputBytes = 0
process.stdin.on('data', chunk => {
  rawInputBytes += chunk.length
  if (rawInputBytes > 65536) { inputFailure = Error('CONTROL_INPUT_BOUND'); pending?.reject(inputFailure); pending = undefined; input.close(); process.stdin.destroy() }
})
input.on('line', line => {
  try {
    received += Buffer.byteLength(line); demand(line.length <= 16384 && received <= 65536, 'CONTROL_INPUT_BOUND')
    const row = JSON.parse(line)
    demand(row.kind === 'crash-recovery-control' && row.runId === runId && row.sourceRunId === sourceRunId && ['initialize', 'read-only-proof', 'resume-authorized', 'resume-proof', 'inspect-authorized', 'inspect-proof', 'complete'].includes(row.type), 'CONTROL_INPUT_ENVELOPE')
    if (pending) { const p = pending; pending = undefined; p.resolve(row) } else { demand(!buffered, 'UNEXPECTED_CONTROL_FRAME'); buffered = row }
  } catch (e) { inputFailure = e; pending?.reject(e); pending = undefined; input.close() }
})
input.on('close', () => { if (pending) { pending.reject(Error('CONTROL_CLOSED')); pending = undefined } })
async function receive(type, seq) {
  if (inputFailure) throw inputFailure
  const row = buffered ?? await bounded(new Promise((resolve, reject) => { demand(!pending, 'CONTROL_WAIT_OVERLAP'); pending = { resolve, reject } }))
  buffered = undefined; demand(row.type === type && row.seq === seq, 'CONTROL_ORDER'); return row.data
}
async function exchange(type, data, expected) {
  const seq = ++controlSeq
  process.stdout.write(JSON.stringify({ kind: 'crash-recovery-control', runId, sourceRunId, seq, type, data }) + '\n')
  return receive(expected, seq)
}
async function privateWrite(name, value) {
  demand(await realpath(claims) === claims, 'CLAIM_CANONICAL')
  const h = await open(resolve(claims, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try { await h.writeFile(JSON.stringify(value)); await h.sync() } finally { await h.close() }
  const d = await open(claims, 'r'); try { await d.sync() } finally { await d.close() }
}
function observeProduction() {
  globalThis.__standbyRecovery = { installed: false }
  let loader
  function wrap(value) {
    if (!value || typeof value.load !== 'function') return value
    let original = value.load
    const load = function (registration) {
      if (registration?.id !== 'dsh-codex-standby/client' || typeof registration.factory !== 'function') return original.call(this, registration)
      const factory = registration.factory
      return original.call(this, { ...registration, factory(require) {
        const exported = factory(require), descriptors = Object.getOwnPropertyDescriptors(exported), apply = exported.apply
        if (typeof apply !== 'function') return exported
        descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...rest) {
          ctx.plugin({ name: 'standby-recovery-operations-observer', inject: ['remote', 'remote.codexStandby', 'sessions', 'workspaces', 'uiWorkspace'], apply(operationsCtx) {
            const state = globalThis.__standbyRecovery; if (state.installed) throw Error('DUPLICATE_OBSERVER')
            state.installed = true; state.ctx = operationsCtx; operationsCtx.effect(() => () => { delete state.ctx }, 'Recovery observer cleanup')
          } })
          return apply.call(this, ctx, ...rest)
        } }
        return Object.create(Object.getPrototypeOf(exported), descriptors)
      } })
    }
    Object.defineProperty(value, 'load', { configurable: true, enumerable: true, get: () => load, set: next => { original = next } }); return value
  }
  Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, get: () => loader, set: value => { loader = wrap(value) } })
}
const evaluate = (fn, value) => bounded(page.evaluate(fn, value))
async function guard() {
  demand(await evaluate(id => { const s = globalThis.__standbyRecovery.ctx.get('sessions').list.getSnapshot(); const rows = Object.values(s.byId).filter(row => (row.retainedBy.mainView ?? 0) > 0); return s.phase === 'ready' && rows.length === 1 && rows[0].id === id }, scene.parentId), 'EXACT_EXISTING_PARENT_MAINVIEW')
}
async function status() {
  // Generated contract: status(agentId, standbyId); no private service access.
  const result = await evaluate(async s => globalThis.__standbyRecovery.ctx.get('remote').codexStandby.status(s.parentId, s.standbyId), scene)
  demand(result?.ok === true, 'STATUS_UNCONFIRMED')
  const s = result.value, r = s.record
  demand(r.agentId === scene.standbyId && r.parentSessionId === scene.parentId && r.workspaceId === scene.workspaceId && r.cwdRealpath === scene.cwd && r.codexThreadId === scene.threadId && Number.isSafeInteger(r.revision), 'STATUS_SOURCE_BINDING')
  demand(s.messages.length === 2 && JSON.stringify(s.messages.map(m => m.messageId).sort()) === JSON.stringify(stable.messageIds), 'STATUS_MESSAGE_IDENTITIES')
  demand(!s.approvals.some(a => ['pending', 'reply_prepared'].includes(a.state)) && !['waiting_approval', 'waiting_input'].includes(r.execution), 'HUMAN_INTERACTION_REQUIRED')
  const warm = s.messages.find(m => m.messageId !== scene.messageId)
  demand(warm?.state === 'completed' && warm.codexTurnId === stable.warmTurnId, 'WARMUP_CHANGED')
  return s
}
async function noToolEvents() {
  let cursor; const seen = new Set()
  for (let pageIndex = 0; pageIndex < 12; pageIndex++) {
    const result = await evaluate(async ({ s, cursor }) => globalThis.__standbyRecovery.ctx.get('remote').codexStandby.events(s.parentId, s.standbyId, cursor, 100), { s: scene, cursor })
    demand(result?.ok === true, 'EVENTS_UNCONFIRMED')
    demand(!result.value.events.some(row => ['command.started', 'command.output', 'command.completed', 'file.changed', 'approval.pending'].includes(row.kind) || (row.kind === 'tool.activity' && !['userMessage', 'reasoning', 'plan'].includes(row.data?.type))), 'UNEXPECTED_TOOL_ACTIVITY')
    if (!result.value.nextCursor) return
    demand(!seen.has(result.value.nextCursor), 'EVENT_CURSOR_LOOP'); seen.add(result.value.nextCursor); cursor = result.value.nextCursor
  }
  throw Error('EVENT_PAGE_BOUND')
}
function readonlyState(s) {
  const r = s.record, m = s.messages.find(m => m.messageId === scene.messageId)
  demand(r.queuePaused && r.generation === scene.generation && m?.requestId === scene.requestId, 'READONLY_STATE')
  if (scene.case === 'before-send') demand(['paused', 'unavailable'].includes(r.execution) && r.activeTurnId === null && m.state === 'queued' && m.codexTurnId === null, 'QUEUED_UNSENT_PERSISTED')
  else demand(r.execution === 'recovery_required' && r.activeTurnId === scene.turnId && ['submitted', 'delivery_unknown'].includes(m.state) && m.codexTurnId === scene.turnId && !s.outcomes.some(o => o.turnId === scene.turnId), 'ACK_RECOVERY_PERSISTED')
}
try {
  demand(await realpath(claims) === claims && await realpath(dirname(claims)) === dirname(claims), 'CLAIMS_CANONICAL')
  const cs = await stat(claims); demand(cs.uid === process.getuid() && (cs.mode & 0o777) === 0o700, 'CLAIMS_PRIVATE')
  const path = resolve(claims, `crash-host-claim-${runId}.json`); demand(await realpath(path) === path, 'HOST_CLAIM_CANONICAL')
  const h = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  let claim
  try { const s = await h.stat(); demand(s.isFile() && s.uid === process.getuid() && (s.mode & 0o777) === 0o600 && s.size <= 8192, 'HOST_CLAIM_PRIVATE'); claim = JSON.parse(await h.readFile('utf8')) } finally { await h.close() }
  demand(claim.kind === 'web-crash-recovery-host' && claim.runId === runId && claim.sourceRunId === sourceRunId && claim.hostModuleSha256 === hostModuleSha256 && claim.state === 'claimed-never-replay' && typeof claim.authorizeRecoveryResume === 'boolean' && typeof claim.authorizeRecoveryInspect === 'boolean', 'HOST_CLAIM_BINDING')
  await privateWrite(`crash-claim-${runId}.json`, { runId, sourceRunId, kind: report.kind, hostModuleSha256, browserModuleSha256: report.browserModuleSha256, state: 'claimed-never-replay', at: stamp() }); claimed = true
  timer = setTimeout(() => { report.deadlineReached = true; input.close(); process.stdin.destroy(); void browser?.close().catch(() => {}) }, remaining())
  const initial = await receive('initialize', 0)
  demand(initial.sourceReceiptSha256 === claim.sourceReceiptSha256 && initial.authorizeRecoveryResume === claim.authorizeRecoveryResume && initial.authorizeRecoveryInspect === claim.authorizeRecoveryInspect && initial.scene.case === claim.case && Number.isSafeInteger(initial.sequence), 'INITIAL_BINDING')
  scene = initial.scene; stable = initial.stable
  demand(!initial.authorizeRecoveryResume || scene.case === 'before-send', 'ACK_RESUME_FORBIDDEN')
  demand(!initial.authorizeRecoveryInspect || (!initial.authorizeRecoveryResume && scene.case === 'ack-confirmed'), 'ACK_INSPECT_SCOPE')
  const url = new URL(initial.url); delete initial.url
  demand(url.origin === 'http://127.0.0.1:19388' && url.pathname === '/' && !url.username && !url.password, 'ISOLATED_URL')
  const { chromium } = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))('playwright')
  browser = await bounded(chromium.launch({ channel: 'chrome', headless: true }))
  const context = await browser.newContext({ locale: 'en-US' }); page = await context.newPage(); page.setDefaultTimeout(10000)
  page.on('pageerror', e => report.browserErrors.push({ sha256: hash(e.message) }))
  await page.addInitScript(observeProduction)
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: Math.min(12000, remaining()) }); url.hash = ''; url.search = ''
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ }); if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => { const c = globalThis.__standbyRecovery?.ctx; return !!c && c.get('sessions').list.getSnapshot().phase === 'ready' && c.get('workspaces').list.getSnapshot().phase === 'ready' })
  demand(await evaluate(s => { const c = globalThis.__standbyRecovery.ctx, w = c.get('workspaces').list.getSnapshot().items.find(w => w.workspaceId === s.workspaceId); return w?.path === s.cwd && w.sessionIds.includes(s.parentId) }, scene), 'EXISTING_WORKSPACE_PARENT')
  await evaluate(id => globalThis.__standbyRecovery.ctx.get('uiWorkspace').openSession(id), scene.parentId)
  await page.waitForFunction(id => { const s = globalThis.__standbyRecovery.ctx.get('sessions').list.getSnapshot(); return Object.values(s.byId).some(r => r.id === id && (r.retainedBy.mainView ?? 0) > 0) }, scene.parentId)
  await guard()
  const first = await status(); readonlyState(first); demand(first.record.revision >= initial.sequence, 'INITIAL_COMMIT_NOT_VISIBLE')
  const started = Date.now()
  for (let i = 0; i < 10; i++) { await page.waitForTimeout(200); readonlyState(await status()) }
  await noToolEvents()
  const evidence = await exchange('read-only', { firstRevision: first.record.revision, samples: 10, elapsedMs: Date.now() - started }, 'read-only-proof')
  const committed = await status(); readonlyState(committed); demand(committed.record.revision >= evidence.sequence, 'JOURNAL_COMMIT_NOT_VISIBLE')
  report.readOnlyPass = true; report.observationMs = Date.now() - started; report.generation = committed.record.generation; report.execution = committed.record.execution
  report.parentSha256 = hash(scene.parentId); report.threadSha256 = hash(scene.threadId); report.standbySha256 = hash(scene.standbyId); report.messageSha256 = hash(scene.messageId)
  if (!initial.authorizeRecoveryResume && !initial.authorizeRecoveryInspect) {
    await exchange('complete', { publicRevision: committed.record.revision }, 'complete'); report.scenarioPass = true
  } else if (initial.authorizeRecoveryInspect) {
    await guard(); const requestId = randomUUID()
    const permission = await exchange('inspect-intent', { publicRevision: committed.record.revision, requestId }, 'inspect-authorized')
    demand(permission.requestId === requestId, 'INSPECT_PERMISSION')
    await privateWrite(`crash-scene-recovery-inspect-browser-intent-${runId}-${stamp()}.json`, { ...scene, runId, sourceRunId, phase: 'recovery-inspect-browser-intent', inspectRequestId: requestId, state: 'one-attempt-never-retry' })
    await guard()
    // Generated contract: reconcile(parent, standby, request, action, optional message); inspect takes no message.
    const receipt = await evaluate(async ({ s, requestId }) => globalThis.__standbyRecovery.ctx.get('remote').codexStandby.reconcile(s.parentId, s.standbyId, requestId, 'inspect', undefined), { s: scene, requestId })
    if (receipt?.ok === false) {
      report.inspectRejected = String(receipt.error?.code ?? 'UNKNOWN_REJECTION')
      await exchange('inspect-rejected', { requestId, code: report.inspectRejected }, 'complete')
    } else {
      demand(receipt?.ok === true && receipt.value?.accepted === true && receipt.value.agentId === scene.standbyId && receipt.value.requestId === requestId && receipt.value.deliveryState === 'reconcile', 'INSPECT_RECEIPT_UNCONFIRMED')
      // The reconcile receipt returns only after inspect settles durably, so the post-call state is final.
      const inspectShape = s => {
        const r = s.record, m = s.messages.find(row => row.messageId === scene.messageId)
        demand(r.queuePaused && r.generation === scene.generation + 1 && r.codexThreadId === scene.threadId, 'INSPECT_COLD_CONNECT')
        const warm = s.messages.find(row => row.messageId !== scene.messageId)
        demand(warm?.state === 'completed' && warm.codexTurnId === stable.warmTurnId, 'WARMUP_CHANGED_INSPECT')
        if (s.outcomes.some(o => o.turnId === scene.turnId)) {
          demand(r.activeTurnId === null && r.execution === 'paused' && ['completed', 'failed', 'cancelled'].includes(m.state) && m.codexTurnId === scene.turnId, 'INSPECT_TERMINAL_SHAPE')
          return 'terminal'
        }
        demand(r.activeTurnId === scene.turnId && r.execution === 'running' && m.state === 'submitted' && m.codexTurnId === scene.turnId, 'INSPECT_RUNNING_SHAPE')
        return 'running'
      }
      const firstInspected = await status(); const shape = inspectShape(firstInspected)
      await noToolEvents()
      const startedInspect = Date.now()
      for (let i = 0; i < 10; i++) { await page.waitForTimeout(200); const s = await status(); demand(inspectShape(s) === shape, 'INSPECT_SHAPE_CHANGED'); demand(s.record.revision >= firstInspected.record.revision, 'INSPECT_REVISION_REGRESSED') }
      const settled = await status(); demand(inspectShape(settled) === shape, 'INSPECT_SHAPE_CHANGED')
      const proofFrame = await exchange('inspect-completed', { requestId, publicRevision: settled.record.revision }, 'inspect-proof')
      const durable = await status(); demand(inspectShape(durable) === shape && durable.record.revision >= proofFrame.sequence, 'INSPECT_COMMIT_NOT_VISIBLE')
      await exchange('inspect-committed', { requestId, publicRevision: durable.record.revision }, 'complete')
      report.inspectPass = true; report.scenarioPass = true; report.inspectShape = shape; report.inspectObservationMs = Date.now() - startedInspect
    }
  } else {
    await guard(); const requestId = randomUUID()
    const permission = await exchange('resume-intent', { publicRevision: committed.record.revision, requestId }, 'resume-authorized')
    demand(permission.requestId === requestId && !resumeInvoked, 'RESUME_PERMISSION')
    await privateWrite(`crash-scene-recovery-resume-browser-intent-${runId}-${stamp()}.json`, { ...scene, runId, sourceRunId, phase: 'recovery-resume-browser-intent', resumeRequestId: requestId, state: 'one-attempt-never-retry' })
    await guard(); readonlyState(await status()); resumeInvoked = true; report.mutationUncertain = true
    // Generated contract: queue(parent, standby, request, action, optional target).
    const receipt = await evaluate(async ({ s, requestId }) => globalThis.__standbyRecovery.ctx.get('remote').codexStandby.queue(s.parentId, s.standbyId, requestId, 'resume', undefined), { s: scene, requestId })
    if (receipt?.ok === false && receipt.error?.code === 'codexStandby/DELIVERY_UNKNOWN') {
      report.mutationUncertain = false; report.resumeRejected = receipt.error.code
      await exchange('resume-rejected', { requestId, code: receipt.error.code }, 'complete')
    } else {
      demand(receipt?.ok === true && receipt.value?.accepted === true && receipt.value.agentId === scene.standbyId && receipt.value.requestId === requestId, 'RESUME_RECEIPT_UNCONFIRMED')
      report.mutationUncertain = false
      let completed
      for (;;) {
        remaining(); const s = await status(), m = s.messages.find(m => m.messageId === scene.messageId)
        demand(!['unavailable', 'recovery_required', 'stopping'].includes(s.record.execution) && !['failed', 'cancelled', 'delivery_unknown'].includes(m.state), 'RESUME_RECOVERY_OR_FAILURE')
        if (m.state === 'completed' && s.record.execution === 'idle') { completed = s; break }
        await page.waitForTimeout(200)
      }
      const m = completed.messages.find(m => m.messageId === scene.messageId)
      demand(completed.record.generation === scene.generation + 1 && !completed.record.queuePaused && completed.record.activeTurnId === null && m.codexTurnId && m.codexTurnId !== stable.warmTurnId && completed.outcomes.some(o => o.turnId === m.codexTurnId && o.status === 'completed'), 'RESUME_COMPLETION_BINDING')
      await noToolEvents()
      const resumedProof = await exchange('resume-completed', { requestId, publicRevision: completed.record.revision }, 'resume-proof')
      const durable = await status(), durableMessage = durable.messages.find(row => row.messageId === scene.messageId)
      demand(durable.record.revision >= resumedProof.sequence && durable.record.generation === scene.generation + 1 && durable.record.execution === 'idle' && durable.record.activeTurnId === null && !durable.record.queuePaused && durableMessage.state === 'completed' && durableMessage.codexTurnId === m.codexTurnId && durable.outcomes.some(o => o.turnId === m.codexTurnId && o.status === 'completed'), 'RESUME_COMMIT_NOT_VISIBLE')
      await exchange('resume-committed', { requestId, publicRevision: durable.record.revision }, 'complete')
      report.resumePass = true; report.scenarioPass = true; report.resumedTurnSha256 = hash(m.codexTurnId)
    }
  }
  demand(report.browserErrors.length === 0, 'BROWSER_ERRORS')
} catch (e) { report.scenarioPass = false; report.failureSha256 = hash(String(e?.message ?? e)); report.failureCode = /^[A-Z0-9_]{1,80}$/.test(e?.message ?? '') ? e.message : 'RECOVERY_PROBE_FAILED' }
finally {
  clearTimeout(timer); input.close(); process.stdin.destroy(); await browser?.close().catch(() => {})
  if (claimed) {
    report.resumeInvoked = resumeInvoked; report.noAutomaticInspectOrResend = true; report.sceneRetained = true
    await writeFile(resolve(dirname(fileURLToPath(import.meta.url)), `result-crash-browser-${stamp()}-${runId}.json`), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
    process.stdout.write(JSON.stringify({ kind: report.kind, runId, sourceRunId, readOnlyPass: report.readOnlyPass, inspectPass: report.inspectPass, scenarioPass: report.scenarioPass }) + '\n')
  }
  process.exitCode = report.scenarioPass ? 0 : 1
}
