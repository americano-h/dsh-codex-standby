// Preparation-only unless explicitly launched. stdin: authenticated Desktop URL.
// Genuine generated production RPC; only two fresh blank parent sessions and their standby.
import { createRequire } from 'node:module'
import { randomUUID, createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const flags = new Set(process.argv.slice(2))
if (flags.has('--help')) {
  console.log('stdin: one authenticated HTTP(S) Desktop URL; flags: --headed. Creates two real blank synthetic parents in the current mainView registered workspace, using the default preset, and one no-tools standby. Tests A12 ownership and A14 replay/conflict. Exclusive sanitized JSON beside runner. Never put credentials in argv. This does not cover full A01–A18 acceptance.')
  process.exit(0)
}
let continuation
for (const flag of flags) {
  if (flag === '--headed') continue
  const match = /^--continue-evidence=(result-product-rpc-[a-f0-9TZ.-]+\.json)$/.exec(flag)
  if (!match || continuation) throw new Error('Unsupported runner option')
  const evidence = JSON.parse(await readFile(resolve(dirname(fileURLToPath(import.meta.url)), match[1]), 'utf8'))
  if (evidence.kind !== 'production-generated-rpc-synthetic-parents' || !/^[a-f0-9-]{36}$/.test(evidence.runId) || !evidence.acceptance?.A14?.startsWith('passed:') || evidence.failure?.code !== 'REMOTE_FAILURE' || evidence.cleanup?.some(row => row.pass) || !['parentASha256', 'parentBSha256', 'standbySha256', 'workspaceSha256'].every(key => /^[a-f0-9]{64}$/.test(evidence.ids?.[key]))) throw new Error('Continuation evidence is ineligible')
  continuation = { sourceRunId: evidence.runId, ids: evidence.ids }
}
const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
const { chromium } = require('playwright')
const runId = randomUUID()
const hash = value => createHash('sha256').update(String(value)).digest('hex')
const report = {
  kind: 'production-generated-rpc-synthetic-parents', runId, at: new Date().toISOString(),
  productionLoaderId: 'dsh-codex-standby/client', pass: false,
  passMeaning: 'Only this invocation’s partial A12 and A14 checks plus cleanup; not full A12 or A01–A18 acceptance.',
  acceptance: { A12: 'not exercised', A14: 'not exercised' }, checks: [], browserErrors: [],
}
let raw = ''
for await (const chunk of process.stdin) {
  raw += chunk
  if (raw.length > 16384) throw new Error('stdin URL exceeds limit')
}
let authenticatedUrl
try {
  authenticatedUrl = new URL(raw.trim())
  if (!['http:', 'https:'].includes(authenticatedUrl.protocol) || authenticatedUrl.username || authenticatedUrl.password) throw new Error('Invalid URL')
} catch { throw new Error('stdin must contain one authenticated HTTP(S) URL') }
raw = ''
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: !flags.has('--headed') })
  const page = await browser.newPage({ locale: 'en-US' })
  page.on('pageerror', error => report.browserErrors.push({ kind: 'pageerror', messageSha256: hash(error.message) }))
  page.on('console', message => {
    if (['warning', 'error'].includes(message.type())) report.browserErrors.push({ kind: message.type(), messageSha256: hash(message.text()) })
  })
  await page.addInitScript(() => {
    let loader
    const wrapped = new WeakSet()
    const factories = new WeakSet()
    const diagnostic = { productionRegistrations: 0, factoryMaterialized: false, applyInvoked: false, childRegistered: false, childApplied: false }
    globalThis.__standbyRpcDiagnostic = diagnostic
    const wrap = value => {
      if (!value || wrapped.has(value)) return value
      wrapped.add(value)
      let originalLoad = value.load
      const observingLoad = function (registration) {
        if (registration.id !== 'dsh-codex-standby/client' || factories.has(registration.factory)) return originalLoad.call(this, registration)
        diagnostic.productionRegistrations++
        const factory = registration.factory
        const observingFactory = function (require) {
          diagnostic.factoryMaterialized = true
          const exports = factory(require)
          const apply = exports.apply
          if (typeof apply !== 'function') return exports
          const descriptors = Object.getOwnPropertyDescriptors(exports)
          descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...args) {
            diagnostic.applyInvoked = true
            const register = () => {
              diagnostic.childRegistered = true
              // Public Cordis injection creates the real scope. No fake Agent or scope.
              ctx.plugin({
                name: 'codex-standby-product-rpc-observer',
                inject: ['remote', 'remote.session', 'remote.workspace', 'remote.codexStandby', 'sessions', 'workspaces'],
                apply(childCtx) {
                  diagnostic.childApplied = true
                  globalThis.__standbyRpcContext = childCtx
                  childCtx.effect(() => () => {
                    if (globalThis.__standbyRpcContext === childCtx) delete globalThis.__standbyRpcContext
                  }, 'standby-rpc observer context')
                },
              })
            }
            const result = apply.call(this, ctx, ...args)
            if (result && typeof result.then === 'function') return result.then(value => { register(); return value })
            register()
            return result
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
  await page.goto(authenticatedUrl.href, { waitUntil: 'domcontentloaded', timeout: 30000 })
  authenticatedUrl = undefined
  const authFailure = await page.evaluate(() => /unauthori[sz]ed|authentication required|invalid (?:access )?token|未授权|身份验证失败/i.test(document.body?.innerText ?? ''))
  if (authFailure) throw new Error('AUTHENTICATION_FAILURE_VISIBLE')
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  try { await welcome.waitFor({ state: 'visible', timeout: 4000 }) } catch { /* Previously acknowledged. */ }
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.waitForFunction(() => {
    const ctx = globalThis.__standbyRpcContext
    return ctx && ctx.get('workspaces')?.list.getSnapshot().phase === 'ready'
      && Object.values(ctx.get('sessions')?.list.getSnapshot().byId ?? {}).some(row => (row.retainedBy.mainView ?? 0) > 0)
  }, undefined, { timeout: 30000 })
  report.loader = await page.evaluate(() => globalThis.__standbyRpcDiagnostic)
  const result = await page.evaluate(async ({ runId, continuation }) => {
    const ctx = globalThis.__standbyRpcContext
    const remote = ctx.get('remote')
    const api = remote.codexStandby
    const checks = []
    const cleanup = []
    const digest = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value))))].map(v => v.toString(16).padStart(2, '0')).join('')
    const codes = new Set(['codexStandby/ACCESS_DENIED', 'codexStandby/REQUEST_ID_CONFLICT', 'codexStandby/DELIVERY_UNKNOWN', 'codexStandby/APPROVAL_EXPIRED', 'codexStandby/WORKSPACE_UNAVAILABLE', 'codexStandby/RUNTIME_UNAVAILABLE', 'codexStandby/AUTH_REQUIRED', 'codexStandby/STORE_WRITE_FAILED', 'codexStandby/STORE_LOCKED', 'codexStandby/PROCESS_EXITED', 'gateway/unauthorized', 'gateway/forbidden', 'gateway/bad-request', 'gateway/internal', 'gateway/unavailable', 'session/not-found', 'session/workspace-attach-failed', 'workspace/session-active', 'workspace/not-found'])
    const safeCode = value => codes.has(value?.code) ? value.code : 'REMOTE_FAILURE'
    const error = code => Object.assign(new Error(code), { probeCode: code })
    const check = (name, pass, detail = {}) => {
      checks.push({ name, pass: !!pass, detail })
      if (!pass) throw error('CHECK_FAILED')
    }
    const pending = new Set()
    let mutationUncertain = false
    const call = async (fn, mutation = false) => {
      const promise = Promise.resolve().then(fn)
      if (mutation) { pending.add(promise); promise.then(() => pending.delete(promise), () => pending.delete(promise)) }
      let timer
      try {
        return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(error('RPC_TIMEOUT')), 20000) })])
      } catch (caught) {
        if (mutation) mutationUncertain = true
        throw caught
      } finally { clearTimeout(timer) }
    }
    const ok = async (fn, mutation = false) => {
      const value = await call(fn, mutation)
      if (!value?.ok) {
        if (mutation && !codes.has(value?.error?.code)) mutationUncertain = true
        if (mutation && ['gateway/internal', 'gateway/unavailable', 'session/workspace-attach-failed'].includes(value?.error?.code)) mutationUncertain = true
        throw error(safeCode(value?.error))
      }
      return value.value
    }
    const mainRows = () => Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    const mains = mainRows()
    let workspaceId, parentA, parentB, standbyId, failure
    const parents = []
    let baselineMain
    let a14Passed = false, a12Passed = false
    const snapshot = () => ok(() => api.status(parentA, standbyId))
    const stable = value => JSON.stringify(value)
    const critical = state => {
      const record = state.record
      return {
        agentId: record.agentId, hostProfileId: record.hostProfileId,
        parentSessionId: record.parentSessionId, workspaceId: record.workspaceId, cwdRealpath: record.cwdRealpath,
        name: record.name, lifecycle: record.lifecycle, execution: record.execution,
        queuePaused: record.queuePaused, parentFrozen: record.parentFrozen,
        codexThreadId: record.codexThreadId, activeTurnId: record.activeTurnId,
        lastOutcome: record.lastOutcome, diagnosticCode: record.diagnosticCode,
        messages: state.messages, approvals: state.approvals, outcomes: state.outcomes,
        notifications: state.notifications, waitingReason: state.waitingReason,
      }
    }
    const waitIdle = async () => {
      const until = Date.now() + 120000
      while (Date.now() < until) {
        const state = await snapshot()
        if (state.record.execution === 'idle' && state.record.activeTurnId === null && state.messages.every(message => message.state === 'completed') && !state.approvals.some(approval => approval.state === 'pending' || approval.state === 'reply_prepared')) return state
        if (['waiting_approval', 'waiting_input', 'recovery_required', 'unavailable', 'paused'].includes(state.record.execution)) throw error('UNEXPECTED_EXECUTION_STATE')
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      throw error('IDLE_TIMEOUT')
    }
    try {
      check('one-current-mainView', mains.length === 1)
      baselineMain = mains[0].id
      const workspaces = ctx.get('workspaces').list.getSnapshot().items.filter(item => item.sessionIds.includes(baselineMain))
      check('current-parent-in-one-registered-workspace', workspaces.length === 1)
      workspaceId = workspaces[0].workspaceId
      if (continuation) {
        check('continuation-same-workspace', await digest(workspaceId) === continuation.ids.workspaceSha256)
        const rows = Object.values(ctx.get('sessions').list.getSnapshot().byId)
        for (const label of ['A', 'B']) {
          const matches = []
          for (const row of rows) if (await digest(row.id) === continuation.ids[`parent${label}Sha256`]) matches.push(row)
          check(`continuation-unique-parent-${label}`, matches.length === 1 && matches[0].id !== baselineMain)
          const id = matches[0].id
          parents.push({ id, label })
          if (label === 'A') parentA = id
          else parentB = id
        }
        const owned = await ok(() => api.list(parentA, undefined, 200, true))
        const matches = []
        for (const row of owned.records) if (await digest(row.agentId) === continuation.ids.standbySha256 && row.name === `standby-rpc-${continuation.sourceRunId}`) matches.push(row)
        check('continuation-unique-existing-standby', owned.nextCursor === null && owned.records.length === 1 && matches.length === 1)
        standbyId = matches[0].agentId
        const state = await snapshot()
        check('continuation-two-completed-turns-safe-idle', state.messages.length === 2 && state.messages.every(row => row.state === 'completed') && state.outcomes.length === 2 && state.outcomes.every(row => row.status === 'completed') && state.record.lifecycle === 'active' && state.record.execution === 'idle' && state.record.activeTurnId === null && !state.approvals.some(row => ['pending', 'reply_prepared'].includes(row.state)))
        a14Passed = true // Source evidence, without replaying create/send.
      } else {
      // Server-minted fresh identities prevent explicit-id adoption of any prior session.
      for (const label of ['A', 'B']) {
        const created = await ok(() => remote.session.create({ workspaceId }), true)
        if (typeof created?.sessionId !== 'string' || !created.sessionId || created.sessionId === baselineMain || parents.some(parent => parent.id === created.sessionId)) throw error('INVALID_SYNTHETIC_PARENT')
        parents.push({ id: created.sessionId, label, preset: created.agentPreset })
        if (label === 'A') parentA = created.sessionId
        else parentB = created.sessionId
      }
      check('synthetic-parents-same-default-preset', parents[0].preset === parents[1].preset)
      const createRequest = `rpc-create-${runId}`
      const name = `standby-rpc-${runId}`
      const nonce = `STANDBY_RPC_${runId.replaceAll('-', '')}`
      const prompt = `Do not use tools, commands, file reads or file writes. Reply with exactly ${nonce}.`
      const created = await ok(() => api.create(parentA, createRequest, name, prompt), true)
      standbyId = created.agentId
      check('create-accepted', created.accepted === true && typeof standbyId === 'string' && created.messageId)
      const replay = await ok(() => api.create(parentA, createRequest, name, prompt), true)
      check('A14-create-identical-receipt', stable(created) === stable(replay))
      const conflict = await call(() => api.create(parentA, createRequest, name, `${prompt} Different payload.`), true)
      if (!conflict?.ok && !codes.has(conflict?.error?.code)) mutationUncertain = true
      check('A14-create-conflict', conflict?.ok === false && conflict.error.code === 'codexStandby/REQUEST_ID_CONFLICT', { code: safeCode(conflict?.error) })
      const first = await waitIdle()
      const listed = await ok(() => api.list(parentA, undefined, 200, true))
      check('A14-one-created-standby-one-message', listed.nextCursor === null && listed.records.length === 1 && listed.records[0].agentId === standbyId && first.messages.length === 1 && first.messages[0].messageId === created.messageId)
      check('first-no-tools-reply', first.outcomes.length === 1 && first.outcomes[0].status === 'completed' && first.outcomes[0].text.trim() === nonce)
      const sendRequest = `rpc-send-${runId}`
      const message = `Again do not use any tools. Reply with exactly ${nonce}_SECOND.`
      const sent = await ok(() => api.send(parentA, standbyId, sendRequest, message, 'queue', false), true)
      const resent = await ok(() => api.send(parentA, standbyId, sendRequest, message, 'queue', false), true)
      check('A14-send-identical-receipt', stable(sent) === stable(resent))
      const sendConflict = await call(() => api.send(parentA, standbyId, sendRequest, `${message} Different payload.`, 'queue', false), true)
      if (!sendConflict?.ok && !codes.has(sendConflict?.error?.code)) mutationUncertain = true
      check('A14-send-conflict', sendConflict?.ok === false && sendConflict.error.code === 'codexStandby/REQUEST_ID_CONFLICT', { code: safeCode(sendConflict?.error) })
      const second = await waitIdle()
      check('A14-exactly-two-distinct-messages', second.messages.length === 2 && second.messages.filter(value => value.requestId === sendRequest && value.messageId === sent.messageId).length === 1 && new Set(second.messages.map(value => value.messageId)).size === 2)
      check('A14-exactly-two-turns-original-thread', second.outcomes.length === 2 && second.outcomes.every(outcome => outcome.status === 'completed') && first.record.codexThreadId !== null && first.record.codexThreadId === second.record.codexThreadId && second.outcomes[1].text.trim() === `${nonce}_SECOND`)
      a14Passed = true
      }
      const before = await snapshot()
      const beforeOutput = await ok(() => api.output(parentA, standbyId, undefined, undefined, 200))
      const beforeEvents = await ok(() => api.events(parentA, standbyId, undefined, 200))
      for (const [method, invoke] of [
        ['status', () => api.status(parentB, standbyId)],
        ['output', () => api.output(parentB, standbyId, undefined, undefined, 200)],
        ['send', () => api.send(parentB, standbyId, `foreign-send-${runId}`, 'This must be rejected.', 'queue', false)],
        ['stop', () => api.stop(parentB, standbyId, `foreign-stop-${runId}`)],
        // Unknown synthetic approval id: verifies ownership runs before approval lookup.
        // No actual pending approval is answered, even if a defect bypasses ownership.
        ['approve', () => api.approve(parentB, standbyId, `foreign-approve-${runId}`, `unknown-approval-${runId}`, 'decline')],
      ]) {
        const denied = await call(invoke, ['send', 'stop', 'approve'].includes(method))
        if (['send', 'stop', 'approve'].includes(method) && !denied?.ok && !codes.has(denied?.error?.code)) mutationUncertain = true
        const deniedPass = denied?.ok === false && denied.error.code === 'codexStandby/ACCESS_DENIED'
        checks.push({ name: `A12-cross-parent-${method}-denied`, pass: deniedPass, detail: { code: denied?.ok ? 'UNEXPECTED_SUCCESS' : safeCode(denied?.error) } })
        const after = await snapshot()
        check(`A12-${method}-state-unchanged`, stable(critical(before)) === stable(critical(after)), {
          revisionUnchanged: before.record.revision === after.record.revision,
          executionUnchanged: before.record.execution === after.record.execution,
          queueUnchanged: before.record.queuePaused === after.record.queuePaused,
          messagesUnchanged: stable(before.messages) === stable(after.messages),
          approvalsUnchanged: stable(before.approvals) === stable(after.approvals),
          outcomesUnchanged: stable(before.outcomes) === stable(after.outcomes),
          foreignRequestAccepted: after.messages.some(message => message.requestId === `foreign-send-${runId}`),
        })
        if (!deniedPass) throw error('CHECK_FAILED')
      }
      check('A12-output-and-events-unchanged', stable(beforeOutput) === stable(await ok(() => api.output(parentA, standbyId, undefined, undefined, 200))) && stable(beforeEvents) === stable(await ok(() => api.events(parentA, standbyId, undefined, 200))))
      // Audit every event page of our synthetic standby, never user history.
      let eventPage = beforeEvents, pages = 0, toolsObserved = false
      do {
        toolsObserved ||= eventPage.events.some(event => ['command.started', 'command.output', 'command.completed', 'file.changed', 'approval.pending'].includes(event.kind) || (event.kind === 'tool.activity' && !['userMessage', 'plan', 'contextCompaction'].includes(event.data?.type)))
        if (eventPage.nextCursor === null) break
        if (++pages > 100) throw error('SYNTHETIC_EVENT_LIMIT')
        eventPage = await ok(() => api.events(parentA, standbyId, eventPage.nextCursor, 200))
      } while (true)
      check('synthetic-turns-no-tools-observed', !toolsObserved)
      const foreignList = await ok(() => api.list(parentB, undefined, 200, true))
      check('A12-foreign-parent-list-empty', foreignList.records.length === 0 && foreignList.nextCursor === null)
      a12Passed = true
      check('current-mainView-unchanged', mainRows().length === 1 && mainRows()[0].id === baselineMain)
    } catch (caught) {
      failure = { code: caught?.probeCode ?? safeCode(caught), messageSha256: await digest(caught?.message ?? String(caught)) }
    } finally {
      // Do not retry uncertain mutation, answer approvals, reconcile, or delete evidence.
      if (pending.size || mutationUncertain) {
        cleanup.push({ action: 'cleanup', pass: false, code: 'UNCERTAIN_MUTATION_CLEANUP_SKIPPED' })
      } else {
        let safeToArchiveParents = true
        if (parentA) {
          try {
            // Covers a business failure after creation, without relying on a missing receipt.
            const owned = await ok(() => api.list(parentA, undefined, 200, true))
            if (owned.nextCursor !== null) throw error('SYNTHETIC_RESOURCE_LIMIT')
            for (const record of owned.records) {
              const id = record.agentId
              if (record.lifecycle === 'archived') continue
              await ok(() => api.queue(parentA, id, `cleanup-pause-${runId}-${id}`, 'pause', undefined), true)
              let state = await ok(() => api.status(parentA, id))
              if (state.record.activeTurnId || ['starting', 'running', 'waiting_approval', 'waiting_input', 'stopping'].includes(state.record.execution)) {
                await ok(() => api.stop(parentA, id, `cleanup-stop-${runId}-${id}`), true)
                const until = Date.now() + 15000
                while (Date.now() < until) {
                  state = await ok(() => api.status(parentA, id))
                  if (state.record.activeTurnId === null && !['starting', 'running', 'stopping'].includes(state.record.execution)) break
                  await new Promise(resolve => setTimeout(resolve, 250))
                }
              }
              for (const message of state.messages.filter(value => value.state === 'queued')) await ok(() => api.queue(parentA, id, `cleanup-cancel-${runId}-${message.messageId}`, 'cancel', message.messageId), true)
              state = await ok(() => api.status(parentA, id))
              if (state.record.activeTurnId !== null || state.record.execution === 'recovery_required' || state.messages.some(value => ['queued', 'dispatch_prepared', 'delivery_unknown'].includes(value.state)) || state.approvals.some(value => ['pending', 'reply_prepared', 'unknown'].includes(value.state))) throw error('CLEANUP_NEEDS_HUMAN_RECONCILIATION')
              await ok(() => api.archive(parentA, id, `cleanup-archive-${runId}-${id}`), true)
              const archived = await ok(() => api.status(parentA, id))
              cleanup.push({ action: 'standby-archive', pass: archived.record.lifecycle === 'archived', standbySha256: await digest(id) })
              if (archived.record.lifecycle !== 'archived') throw error('CLEANUP_ARCHIVE_UNCONFIRMED')
            }
          } catch (caught) { safeToArchiveParents = false; cleanup.push({ action: 'standby-cleanup', pass: false, code: caught?.probeCode ?? safeCode(caught) }) }
        }
        if (safeToArchiveParents && !pending.size && !mutationUncertain) {
          for (const parent of parents) {
            try {
              const archived = await ok(() => remote.workspace.archiveSession({ sessionId: parent.id }), true)
              cleanup.push({ action: `parent-${parent.label}-archive`, pass: archived.archivedSessionIds.includes(parent.id) })
            } catch (caught) { cleanup.push({ action: `parent-${parent.label}-archive`, pass: false, code: caught?.probeCode ?? safeCode(caught) }) }
          }
        } else cleanup.push({ action: 'parent-archive', pass: false, code: 'STANDBY_CLEANUP_UNCONFIRMED' })
      }
    }
    return {
      pass: !failure && a12Passed && a14Passed && cleanup.every(value => value.pass), checks, cleanup, failure,
      ids: { parentASha256: parentA ? await digest(parentA) : null, parentBSha256: parentB ? await digest(parentB) : null, standbySha256: standbyId ? await digest(standbyId) : null, workspaceSha256: workspaceId ? await digest(workspaceId) : null },
      acceptance: { A12: a12Passed ? 'partial passed: distinct real parents; five ownership denials; critical state/output/events unchanged. Fake Agent identity, real pending approval, and full A12 remain untested' : 'incomplete', A14: a14Passed ? continuation ? 'passed: inherited create/send replay evidence from source run; existing two completed turns verified; no create/send replay in continuation' : 'passed: create/send replay identical receipts, changed payload conflict, exact message/turn counts and original thread' : 'incomplete' },
    }
  }, { runId, continuation })
  if (continuation) report.continuation = { sourceRunId: continuation.sourceRunId, createSendReplayed: false }
  Object.assign(report, result)
} catch (error) {
  report.failure = { code: 'BROWSER_RUN_FAILED', messageSha256: hash(error?.message ?? error) }
} finally {
  authenticatedUrl = undefined
  if (browser) {
    try { await browser.close() } catch (error) { report.browserCloseErrorSha256 = hash(error?.message ?? error) }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const resultPath = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-rpc-${stamp}-${runId}.json`)
  await writeFile(resultPath, JSON.stringify(report, null, 2), { mode: 0o600, flag: 'wx' })
  console.log(JSON.stringify({ kind: report.kind, runId, pass: report.pass, checks: report.checks.length, resultFile: resultPath }))
  process.exitCode = report.pass ? 0 : 1
}
