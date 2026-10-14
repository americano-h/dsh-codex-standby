// A07 two-phase generated public RPC. stdin JSON from product-restart.mjs only.
// Private checkpoint contains only fresh synthetic identities/nonce, never authentication/history.
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.argv.includes('--help')) {
  console.log('Launch through product-restart.mjs with mode prepare, then normal Desktop exit/restart, then mode verify and its private checkpointPath. No autoquit, retry, replacement thread or approvals. Different PID alone does not prove normal exit. Results cover this A07 scenario only.')
  process.exit(0)
}
if (process.argv.length !== 2) throw new Error('No browser runner flags supported')
const hash = value => createHash('sha256').update(String(value)).digest('hex')
let raw = ''
for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 65536) throw new Error('Input envelope exceeds limit') }
const input = JSON.parse(raw); raw = ''
let url = new URL(input.url); delete input.url
if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !['prepare', 'verify'].includes(input.mode) || !Number.isSafeInteger(input.hostPid) || !/^[a-f0-9]{64}$/.test(input.profileSha256)) throw new Error('Invalid host envelope')
const checkpointDir = await realpath('/tmp/dsh-standby-dev/desktop-restart-checkpoints')
const path = resolve(input.checkpointPath)
if (dirname(path) !== checkpointDir || !/^checkpoint-product-restart-[0-9a-f-]{36}\.json$/.test(path.split('/').at(-1))) throw new Error('Unexpected checkpoint path')
const runId = input.mode === 'prepare' ? randomUUID() : input.checkpoint?.runId
if (!/^[0-9a-f-]{36}$/.test(runId ?? '')) throw new Error('Invalid checkpoint run identity')
let checkpoint = input.mode === 'prepare' ? {
  kind: 'production-restart-checkpoint', schema: 1, runId, phase: 'initial', profileSha256: input.profileSha256,
  prepareHostPid: input.hostPid, createdAt: new Date().toISOString(), marker: `STANDBY_RESTART_${randomUUID().replaceAll('-', '')}`,
  name: `standby-restart-${runId}`, createRequest: `restart-create-${runId}`, sendRequest: `restart-recall-${runId}`,
  pauseRequest: `restart-pause-${runId}`, archiveRequest: `restart-archive-${runId}`,
} : input.checkpoint
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 128
if (input.mode === 'verify' && (checkpoint.kind !== 'production-restart-checkpoint' || checkpoint.schema !== 1 || checkpoint.phase !== 'prepared' || checkpoint.profileSha256 !== input.profileSha256 || checkpoint.prepareHostPid === input.hostPid || !['parentId', 'standbyId', 'threadId', 'messageId', 'workspaceId'].every(key => validId(checkpoint[key])) || checkpoint.name !== `standby-restart-${runId}` || checkpoint.sendRequest !== `restart-recall-${runId}` || !/^STANDBY_RESTART_[a-f0-9]{32}$/.test(checkpoint.marker))) throw new Error('Refusing unprepared or mismatched checkpoint')
const allowed = new Set(['kind', 'schema', 'runId', 'phase', 'profileSha256', 'prepareHostPid', 'verifyHostPid', 'createdAt', 'marker', 'name', 'createRequest', 'sendRequest', 'pauseRequest', 'archiveRequest', 'parentId', 'standbyId', 'threadId', 'messageId', 'workspaceId', 'recallMessageId', 'failureCode'])
if (Object.keys(checkpoint).some(key => !allowed.has(key))) throw new Error('Unknown checkpoint fields')
async function persist(next) {
  if (Object.keys(next).some(key => !allowed.has(key))) throw new Error('Unexpected private checkpoint fields')
  let file
  if (checkpoint.phase === 'initial' && next.phase === 'initial') file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  else {
    file = await open(path, constants.O_RDWR | constants.O_NOFOLLOW)
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 32768 || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) { await file.close(); throw new Error('Unsafe checkpoint file') }
    const saved = JSON.parse(await file.readFile('utf8'))
    if (saved.runId !== runId || saved.phase !== checkpoint.phase || saved.profileSha256 !== input.profileSha256) { await file.close(); throw new Error('Checkpoint changed; refusing replay') }
    await file.truncate(0)
  }
  try { await file.write(JSON.stringify(next, null, 2), 0, 'utf8'); await file.sync(); checkpoint = next } finally { await file.close() }
}
if (input.mode === 'prepare') await persist(checkpoint)
const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
const { chromium } = require('playwright')
const report = { kind: 'production-desktop-restart', mode: input.mode, runId, at: new Date().toISOString(), pass: false, checks: [], checkpointPath: path,
  acceptance: { A07: 'incomplete' }, limits: ['Operator must record normal Desktop exit/reopen between phases; a different host PID alone does not prove normal exit.', 'Only this idle completed-thread A07 scenario; no crash/approval race coverage.'] }
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ locale: 'en-US' })
  page.on('pageerror', error => { (report.browserErrors ??= []).push({ messageSha256: hash(error.message) }) })
  await page.exposeFunction('__restartPersist', async patch => {
    if (Object.keys(patch).some(key => !allowed.has(key))) throw new Error('Unexpected checkpoint patch')
    await persist({ ...checkpoint, ...patch })
  })
  await page.addInitScript(() => {
    let loader
    const wrapped = new WeakSet(), factories = new WeakSet()
    const wrap = value => {
      if (!value || wrapped.has(value)) return value
      wrapped.add(value)
      let originalLoad = value.load
      const observingLoad = function (registration) {
        if (registration.id !== 'dsh-codex-standby/client' || factories.has(registration.factory)) return originalLoad.call(this, registration)
        const factory = registration.factory
        const observingFactory = function (require) {
          const exports = factory(require), apply = exports.apply
          if (typeof apply !== 'function') return exports
          const descriptors = Object.getOwnPropertyDescriptors(exports)
          descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...args) {
            const register = () => ctx.plugin({ name: 'codex-standby-restart-observer', inject: ['remote', 'remote.session', 'remote.workspace', 'remote.codexStandby', 'sessions', 'workspaces'], apply(childCtx) {
              globalThis.__standbyRestartContext = childCtx
              childCtx.effect(() => () => { if (globalThis.__standbyRestartContext === childCtx) delete globalThis.__standbyRestartContext }, 'restart observer cleanup')
            } })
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
  if (await page.evaluate(() => /authentication required|unauthori[sz]ed|invalid (?:access )?token/i.test(document.body?.innerText ?? ''))) throw new Error('AUTHENTICATION_FAILURE')
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  try { await welcome.waitFor({ state: 'visible', timeout: 3000 }) } catch { /* Existing profile acknowledged. */ }
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.waitForFunction(() => {
    const ctx = globalThis.__standbyRestartContext
    return ctx && ctx.get('workspaces').list.getSnapshot().phase === 'ready' && Object.values(ctx.get('sessions').list.getSnapshot().byId).some(row => (row.retainedBy.mainView ?? 0) > 0)
  }, undefined, { timeout: 30000 })
  const result = await page.evaluate(async ({ mode, cp, hostPid }) => {
    const ctx = globalThis.__standbyRestartContext, remote = ctx.get('remote'), api = remote.codexStandby
    const checks = [], cleanup = []
    const fail = code => Object.assign(new Error(code), { probeCode: code })
    const check = (name, pass) => { checks.push({ name, pass: !!pass }); if (!pass) throw fail('CHECK_FAILED') }
    const pending = new Set(); let uncertain = false, failure
    const call = async (fn, mutation = false) => {
      const promise = Promise.resolve().then(fn)
      if (mutation) { pending.add(promise); promise.then(() => pending.delete(promise), () => pending.delete(promise)) }
      let timer
      try {
        const value = await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(fail('RPC_TIMEOUT')), 20000) })])
        if (!value?.ok) {
          if (mutation) uncertain = true
          const code = typeof value?.error?.code === 'string' && /^(codexStandby|gateway|session|workspace)\/[a-zA-Z0-9_-]+$/.test(value.error.code) ? value.error.code : 'REMOTE_FAILURE'
          throw fail(code)
        }
        return value.value
      } catch (error) { if (mutation) uncertain = true; throw error } finally { clearTimeout(timer) }
    }
    const save = async patch => { await globalThis.__restartPersist(patch); Object.assign(cp, patch) }
    const state = () => call(() => api.status(cp.parentId, cp.standbyId))
    const auditNoTools = async () => {
      let cursor, pages = 0
      do {
        const events = await call(() => api.events(cp.parentId, cp.standbyId, cursor, 200))
        if (events.events.some(event => ['command.started', 'command.output', 'command.completed', 'file.changed', 'approval.pending'].includes(event.kind) || (event.kind === 'tool.activity' && !['userMessage', 'plan', 'contextCompaction'].includes(event.data?.type)))) throw fail('UNEXPECTED_TOOL_ACTIVITY')
        if (events.nextCursor === null) break
        if (++pages > 100) throw fail('SYNTHETIC_EVENT_LIMIT')
        cursor = events.nextCursor
      } while (true)
      check('synthetic-no-tools-events', true)
    }
    const safe = snapshot => snapshot.record.activeTurnId === null && !snapshot.messages.some(row => ['dispatch_prepared', 'delivery_unknown'].includes(row.state)) && !snapshot.approvals.some(row => ['pending', 'reply_prepared', 'unknown'].includes(row.state)) && !['recovery_required', 'unavailable'].includes(snapshot.record.execution)
    const waitIdle = async expected => {
      const until = Date.now() + 180000
      while (Date.now() < until) {
        const snapshot = await state()
        if (snapshot.record.execution === 'idle' && safe(snapshot) && snapshot.messages.length === expected && snapshot.messages.every(row => row.state === 'completed') && snapshot.outcomes.length === expected) return snapshot
        if (!safe(snapshot) && (snapshot.messages.some(row => row.state === 'delivery_unknown') || ['recovery_required', 'unavailable', 'waiting_approval', 'waiting_input'].includes(snapshot.record.execution))) throw fail('RECONCILIATION_REQUIRED')
        await new Promise(resolve => setTimeout(resolve, 300))
      }
      throw fail('IDLE_TIMEOUT')
    }
    try {
      const mains = Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
      check('unique-current-mainView', mains.length === 1)
      if (mode === 'prepare') {
        const workspaces = ctx.get('workspaces').list.getSnapshot().items.filter(item => item.sessionIds.includes(mains[0].id))
        check('registered-workspace-for-current-mainView', workspaces.length === 1)
        await save({ phase: 'parent_create_intent', workspaceId: workspaces[0].workspaceId })
        const parent = await call(() => remote.session.create({ workspaceId: cp.workspaceId }), true)
        check('fresh-server-minted-parent', typeof parent.sessionId === 'string' && parent.sessionId !== mains[0].id)
        await save({ phase: 'standby_create_intent', parentId: parent.sessionId })
        const created = await call(() => api.create(cp.parentId, cp.createRequest, cp.name, `Do not use tools, commands, files or network. Remember this token for our next conversation and reply with exactly ${cp.marker}.`), true)
        check('standby-create-accepted', created.accepted && typeof created.agentId === 'string' && typeof created.messageId === 'string')
        await save({ phase: 'first_turn_pending', standbyId: created.agentId, messageId: created.messageId })
        const first = await waitIdle(1)
        check('first-no-tools-marker-completed', first.outcomes[0].status === 'completed' && first.outcomes[0].text.trim() === cp.marker && first.messages[0].messageId === cp.messageId && typeof first.record.codexThreadId === 'string')
        await auditNoTools()
        await save({ phase: 'pause_intent', threadId: first.record.codexThreadId })
        await call(() => api.queue(cp.parentId, cp.standbyId, cp.pauseRequest, 'pause', undefined), true)
        const paused = await state()
        check('prepared-original-thread-paused', safe(paused) && paused.record.queuePaused && paused.record.codexThreadId === cp.threadId)
        await save({ phase: 'prepared' })
      } else {
        check('different-host-same-profile-prepared-checkpoint', cp.prepareHostPid !== hostPid && cp.phase === 'prepared')
        const listed = await call(() => api.list(cp.parentId, undefined, 200, true))
        check('restart-original-identity-list-restored', listed.records.length === 1 && listed.records[0].agentId === cp.standbyId && listed.records[0].name === cp.name && listed.nextCursor === null)
        const before = await state()
        check('restart-original-thread-history-paused-before-inference', safe(before) && before.record.lifecycle === 'active' && before.record.parentSessionId === cp.parentId && before.record.workspaceId === cp.workspaceId && before.record.codexThreadId === cp.threadId && before.record.queuePaused && before.record.execution === 'paused' && before.messages.length === 1 && before.messages[0].state === 'completed' && before.messages[0].messageId === cp.messageId && before.outcomes.length === 1 && before.outcomes[0].status === 'completed' && before.outcomes[0].text.trim() === cp.marker)
        await save({ phase: 'recall_send_intent', verifyHostPid: hostPid })
        // Deliberately excludes the token: the original persistent thread must recall it.
        const sent = await call(() => api.send(cp.parentId, cp.standbyId, cp.sendRequest, 'Do not use tools, commands, files or network. Reply with exactly the token I asked you to remember in our previous conversation. No explanation.', 'queue', true), true)
        check('recall-send-accepted-once', sent.accepted && typeof sent.messageId === 'string')
        await save({ phase: 'recall_pending', recallMessageId: sent.messageId })
        const after = await waitIdle(2)
        check('restart-original-thread-recalled-marker', after.record.codexThreadId === cp.threadId && after.messages.some(row => row.messageId === cp.recallMessageId && row.requestId === cp.sendRequest && row.state === 'completed') && after.outcomes[1].status === 'completed' && after.outcomes[1].text.trim() === cp.marker)
        await auditNoTools()
        await save({ phase: 'archive_intent' })
        await call(() => api.archive(cp.parentId, cp.standbyId, cp.archiveRequest), true)
        check('idle-synthetic-standby-archived', (await state()).record.lifecycle === 'archived')
        cleanup.push({ action: 'standby-archive', pass: true })
        await save({ phase: 'parent_archive_intent' })
        const archived = await call(() => remote.workspace.archiveSession({ sessionId: cp.parentId }), true)
        check('synthetic-parent-archived', archived.archivedSessionIds.includes(cp.parentId))
        cleanup.push({ action: 'parent-archive', pass: true })
        await save({ phase: 'verified' })
      }
    } catch (caught) {
      failure = { code: caught?.probeCode ?? 'RUN_FAILED' }
      // Retain resources/checkpoint for manual review, even if no ambiguity was observed.
      // Re-running verify after any send intent is refused; no automatic replay or replacement.
      try { await save({ phase: 'manual_review', failureCode: failure.code }) } catch { failure.checkpointWriteFailed = true }
    }
    return { pass: !failure, checks, cleanup, failure, mutationUncertain: uncertain || pending.size > 0, phase: cp.phase }
  }, { mode: input.mode, cp: checkpoint, hostPid: input.hostPid })
  Object.assign(report, result)
  report.acceptance.A07 = result.pass ? input.mode === 'prepare' ? 'prepared only: original identity/thread completed and paused; normal Desktop restart and verify still required' : 'scenario passed: restored list/identity/history/paused queue before inference, original thread recall, synthetic cleanup; normal exit/reopen requires operator evidence' : 'incomplete; private checkpoint retained for manual review'
} catch (caught) {
  report.failure = { code: 'BROWSER_RUN_FAILED', messageSha256: hash(caught?.message ?? caught) }
} finally {
  url = undefined
  report.phase = checkpoint.phase
  report.ids = Object.fromEntries(['parentId', 'standbyId', 'threadId', 'workspaceId'].map(key => [`${key}Sha256`, checkpoint[key] ? hash(checkpoint[key]) : null]))
  if (browser) { try { await browser.close() } catch (caught) { report.browserCloseErrorSha256 = hash(caught?.message ?? caught) } }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const resultPath = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-restart-${input.mode}-${stamp}-${runId}.json`)
  await writeFile(resultPath, JSON.stringify(report, null, 2), { mode: 0o600, flag: 'wx' })
  console.log(JSON.stringify({ kind: report.kind, mode: input.mode, pass: report.pass, phase: report.phase, resultFile: resultPath, checkpointPath: path }))
  process.exitCode = report.pass ? 0 : 1
}
