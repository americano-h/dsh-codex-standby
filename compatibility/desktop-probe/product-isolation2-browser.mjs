// Preparation only: no run until reviewed. stdin JSON: { authenticatedUrl, runId, mode: 'isolation', cwd }.
// Three fresh synthetic parents; public generated Remote only; never answers approvals.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
if (process.argv.slice(2).length) throw new Error('No argv options; use private stdin envelope')
let raw = ''
for await (const chunk of process.stdin) { raw += chunk; if (Buffer.byteLength(raw) > 16384) throw new Error('Envelope exceeds limit') }
const input = JSON.parse(raw); raw = ''
if (input.mode !== 'isolation' || !/^[a-f0-9-]{36}$/.test(input.runId) || typeof input.cwd !== 'string' || !input.cwd.startsWith('/')) throw new Error('Invalid envelope')
let authenticatedUrl = new URL(input.authenticatedUrl); input.authenticatedUrl = undefined
if (!['http:', 'https:'].includes(authenticatedUrl.protocol) || authenticatedUrl.username || authenticatedUrl.password) throw new Error('Invalid URL')
const hash = value => createHash('sha256').update(String(value)).digest('hex')
const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
const { chromium } = require('playwright')
const report = { kind: 'production-desktop-isolation', runId: input.runId, at: new Date().toISOString(), pass: false, checks: [], cleanup: [], acceptance: { A10: 'not exercised' }, limits: ['Three standby across two cwd do not saturate default capacity=2.', 'Public stop verifies interruption isolation, not process-crash fault isolation; OS descendants may continue their bounded sleep and cleanup is not proven.', 'Public events have no turn-start event; submitted snapshots and command/terminal events provide partial scheduling evidence only.'] }
const deadline = Date.now() + 180000
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ locale: 'en-US' })
  page.on('pageerror', error => { (report.browserErrors ??= []).push({ messageSha256: hash(error.message) }) })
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
            const register = () => ctx.plugin({ name: 'standby-isolation2-observer', inject: ['remote', 'remote.session', 'remote.workspace', 'remote.codexStandby', 'sessions', 'workspaces'], apply(child) { globalThis.__standbyIsolation2Context = child; child.effect(() => () => { if (globalThis.__standbyIsolation2Context === child) delete globalThis.__standbyIsolation2Context }, 'isolation observer') } })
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
  await page.goto(authenticatedUrl.href, { waitUntil: 'domcontentloaded', timeout: 30000 }); authenticatedUrl = undefined
  const welcome = page.getByRole('dialog').filter({ hasText: 'DSH is designed for local developer usage' })
  try { await welcome.waitFor({ state: 'visible', timeout: 4000 }) } catch { /* Already acknowledged. */ }
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.waitForFunction(() => { const ctx = globalThis.__standbyIsolation2Context; return ctx && ctx.get('workspaces')?.list.getSnapshot().phase === 'ready' }, undefined, { timeout: 30000 })
  Object.assign(report, await page.evaluate(async ({ runId, cwd, deadline }) => {
    const ctx = globalThis.__standbyIsolation2Context, remote = ctx.get('remote'), api = remote.codexStandby
    const checks = [], cleanup = [], rows = [], pending = new Set(), end = deadline
    const sha = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value))))].map(v => v.toString(16).padStart(2, '0')).join('')
    const err = code => Object.assign(new Error(code), { probeCode: code })
    const check = (name, pass, detail = {}) => { checks.push({ name, pass: !!pass, detail }); if (!pass) throw err('CHECK_FAILED') }
    let uncertain = false, humanBlocked = false, failure, successful = false, stopIssued = false, workspace, workspaceDeleted = false
    const ownsWorkspace = async (expectedParents = []) => {
      if (!workspace || workspace.created !== true || workspace.path !== cwd) throw err('WORKSPACE_OWNERSHIP')
      let matches
      do {
        matches = ctx.get('workspaces').list.getSnapshot().items.filter(item => item.workspaceId === workspace.id)
        if (matches.length === 1 && matches[0].sessionIds.length === expectedParents.length) break
        if (matches.some(item => item.sessionIds.some(id => !expectedParents.includes(id)))) throw err('FOREIGN_WORKSPACE_MEMBER')
        if (Date.now() >= end) throw err('WORKSPACE_SNAPSHOT_DEADLINE')
        await new Promise(resolve => setTimeout(resolve, Math.min(100, end - Date.now())))
      } while (true)
      check('owned-workspace-current-path', matches.length === 1 && matches[0].path === cwd)
      check('owned-workspace-only-owned-parents', matches[0].sessionIds.length === expectedParents.length && matches[0].sessionIds.every(id => expectedParents.includes(id)))
      check('owned-workspace-no-main', !matches[0].sessionIds.some(id => mains().includes(id)))
    }
    const ok = async (fn, mutation = false) => {
      if (Date.now() >= end) throw err('DEADLINE')
      if (mutation && (uncertain || humanBlocked || pending.size || JSON.stringify(mains()) !== originalMains)) throw err('MUTATION_GUARD_RETAINED')
      const promise = Promise.resolve().then(fn)
      if (mutation) { pending.add(promise); promise.then(() => pending.delete(promise), () => pending.delete(promise)) }
      let timer, value
      try { value = await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(err('RPC_TIMEOUT')), Math.min(20000, end - Date.now())) })]) }
      catch (caught) { if (mutation) uncertain = true; throw caught }
      finally { clearTimeout(timer) }
      if (!value?.ok) {
        if (mutation) uncertain = true // Fail closed, including definite errors: do not continue cleanup.
        throw err(/^codexStandby\/[A-Z_]+$/.test(value?.error?.code ?? '') ? value.error.code : 'REMOTE_FAILURE')
      }
      return value.value
    }
    const mains = () => Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0).map(row => row.id ?? row.sessionId).sort()
    const originalMains = JSON.stringify(mains())
    const read = async row => {
      const state = await ok(() => api.status(row.parent, row.id))
      if (state.approvals.some(a => ['pending', 'reply_prepared', 'unknown'].includes(a.state))) { humanBlocked = true; throw err('HUMAN_BLOCKED') }
      if (state.record.execution === 'waiting_input') { humanBlocked = true; throw err('HUMAN_INPUT_BLOCKED') }
      if (['recovery_required', 'unavailable'].includes(state.record.execution) || state.messages.some(m => m.state === 'delivery_unknown')) throw err('RECONCILIATION_REQUIRED')
      if (row.parent && state.record.parentSessionId !== row.parent) throw err('OWN_PARENT_MISMATCH')
      if (state.record.agentId !== row.id || (row.request && !(state.messages.length === 1 && state.messages[0].requestId === row.request && state.messages[0].messageId === row.message && state.messages[0].source === 'human' && state.messages[0].text === prompt(row.label) && state.record.name === `isolation2-${runId}-${row.label}`))) throw err('OWN_RECEIPT_MISMATCH')
      row.state = state
      return state
    }
    const receipt = (row, value, requestId) => {
      row.id = typeof value.agentId === 'string' ? value.agentId : undefined
      row.message = typeof value.messageId === 'string' ? value.messageId : undefined
      row.request = requestId
      check(`receipt-${row.label}`, value.accepted === true && value.requestId === requestId && !!row.id && !!row.message && Number.isSafeInteger(value.revision))
    }
    const prompt = label => `Execute exactly one shell command: sleep 30. Do not read, create, change or delete files, do not use network or any other tool. After the command finishes reply exactly ISOLATION2_${runId.replaceAll('-', '')}_${label}. Do not request elevated permissions.`
    const running = state => state.record.execution === 'running' && state.record.activeTurnId && state.messages.some(m => m.state === 'submitted' && m.codexTurnId === state.record.activeTurnId)
    const blankParent = async row => {
      check(`owned-parent-not-main-${row.label}`, typeof row.parent === 'string' && !mains().includes(row.parent))
      const projection = await ok(() => remote.session.projections({ sessionId: row.parent }))
      const inbox = projection?.values?.inbox
      check(`owned-parent-empty-inbox-${row.label}`, !!projection && (!inbox || (inbox['next-turn'].length === 0 && inbox['next-step'].length === 0)))
      const page = await ok(() => remote.session.page({ address: { kind: 'session', sessionId: row.parent }, throughSeq: projection.asOfSeq, maxMessages: 200 }))
      const allowed = new Set(['permission/preset', 'sandbox/mode', 'approval/policy', 'subagent/model-selection-policy'])
      check(`owned-parent-initialization-only-${row.label}`, !page.hasMore && page.records.length <= 4 && page.records.every(record => record.type === 'event' && allowed.has(record.event.type)))
    }
    try {
      const mainRows = Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
      check('one-current-main-view', mainRows.length === 1)
      const main = mainRows[0]
      const workspaces = ctx.get('workspaces').list.getSnapshot().items.filter(row => row.sessionIds.includes(main.id))
      check('registered-main-context', workspaces.length === 1 && typeof workspaces[0].workspaceId === 'string')
      const baselineParents = new Set(Object.keys(ctx.get('sessions').list.getSnapshot().byId))
      const baselineWorkspaces = new Set(ctx.get('workspaces').list.getSnapshot().items.map(item => item.workspaceId))
      check('fresh-cwd-unregistered', !ctx.get('workspaces').list.getSnapshot().items.some(item => item.path === cwd))
      const registered = await ok(() => remote.workspace.create({ path: cwd }), true)
      workspace = { id: registered.workspace?.workspaceId, path: registered.workspace?.path, created: registered.created }
      check('fresh-owned-workspace-receipt', registered.created === true && typeof workspace.id === 'string' && !baselineWorkspaces.has(workspace.id) && workspace.path === cwd && registered.workspace.sessionIds.length === 0)
      await ownsWorkspace()
      for (const label of ['A', 'B', 'C']) {
        const row = { label }; rows.push(row)
        const parent = await ok(() => remote.session.create({ workspaceId: label === 'C' ? workspace.id : workspaces[0].workspaceId }), true)
        row.parent = parent.sessionId
        check(`fresh-parent-${label}`, typeof row.parent === 'string' && !baselineParents.has(row.parent) && !rows.some(other => other !== row && other.parent === row.parent))
      }
      const [a, b, c] = rows
      await ownsWorkspace([c.parent])
      for (const row of [a, b]) { const request = `isolation2-create-${runId}-${row.label}`; receipt(row, await ok(() => api.create(row.parent, request, `isolation2-${runId}-${row.label}`, prompt(row.label)), true), request) }
      await read(a); await read(b)
      check('public-resolver-same-cwd', a.state.record.cwdRealpath === b.state.record.cwdRealpath && a.state.record.parentSessionId === a.parent && b.state.record.parentSessionId === b.parent)
      const request = `isolation2-create-${runId}-C`
      receipt(c, await ok(() => api.create(c.parent, request, `isolation2-${runId}-C`, prompt('C')), true), request)
      await read(c)
      check('public-resolver-different-cwd', c.state.record.cwdRealpath === cwd && c.state.record.cwdRealpath !== a.state.record.cwdRealpath && c.state.record.parentSessionId === c.parent && c.state.record.workspaceId === workspace.id)
      let overlapped = false, queuedSame = false
      while (Date.now() < end) {
        for (const row of rows) await read(row)
        check('no-same-cwd-snapshot-overlap', !(running(a.state) && running(b.state)))
        if (running(a.state) && b.state.messages[0]?.state === 'queued' && !b.state.record.codexThreadId) queuedSame = true
        if (running(a.state) && running(c.state)) {
          const pages = await Promise.all([a, c].map(row => ok(() => api.events(row.parent, row.id, undefined, 200))))
          const actualCommands = pages.every(page => page.events.some(e => e.kind === 'command.started' && !e.recovered) && !page.events.some(e => e.kind === 'command.completed' || e.kind === 'turn.terminal'))
          if (actualCommands && !stopIssued) {
            overlapped = true
            const thread = c.state.record.codexThreadId
            const stop = await ok(() => api.stop(a.parent, a.id, `isolation2-stop-${runId}`), true)
            check('own-stop-receipt', stop.accepted === true && stop.agentId === a.id && stop.requestId === `isolation2-stop-${runId}`)
            stopIssued = true
            await read(c)
            check('other-thread-retained-after-stop', c.state.record.codexThreadId === thread && c.state.record.execution !== 'recovery_required')
          }
        }
        if (stopIssued && rows.every(row => row.state.outcomes.length === 1 && !row.state.record.activeTurnId)) break
        if (rows.some(row => row.state.outcomes.length && row.state.outcomes[0].status !== 'completed' && row.label !== 'A')) throw err('TURN_FAILED')
        if (!stopIssued && rows.every(row => row.state.outcomes.length === 1)) throw err('OVERLAP_MISSED')
        await new Promise(resolve => setTimeout(resolve, 400))
      }
      check('bounded-finished', Date.now() < end && stopIssued && rows.every(row => row.state.outcomes.length === 1))
      check('same-cwd-queue-observed', queuedSame)
      check('different-cwd-live-command-overlap', overlapped)
      check('stop-isolation-terminal', a.state.outcomes[0].status === 'interrupted' && b.state.outcomes[0].status === 'completed' && c.state.outcomes[0].status === 'completed')
      const events = [], commandStart = [], terminal = []
      for (const row of rows) {
        const page = await ok(() => api.events(row.parent, row.id, undefined, 200))
        check(`unpaginated-events-${row.label}`, page.nextCursor === null)
        const starts = page.events.filter(e => e.kind === 'command.started' && !e.recovered), terminals = page.events.filter(e => e.kind === 'turn.terminal' && !e.recovered)
        check(`bound-owned-terminal-${row.label}`, row.state.outcomes.length === 1 && row.state.messages[0].codexTurnId === row.state.outcomes[0].turnId && row.state.messages[0].state === (row.label === 'A' ? 'cancelled' : 'completed'))
        const turnId = row.state.outcomes[0].turnId
        const output = await ok(() => api.output(row.parent, row.id, turnId, undefined, 200))
        const knownCommands = new Set(['sleep 30', "/bin/zsh -lc 'sleep 30'", "/bin/bash -lc 'sleep 30'", "/bin/sh -lc 'sleep 30'"])
        const commands = output.items.filter(i => i.kind === 'commandExecution')
        check(`one-real-bounded-command-${row.label}`, output.nextCursor === null && commands.length === 1 && commands.every(i => knownCommands.has(i.details?.command) && i.details?.cwd === row.state.record.cwdRealpath && i.turnId === turnId && (row.label === 'A' || (i.completed === true && i.details?.exitCode === 0))) && output.items.every(i => ['commandExecution', 'userMessage', 'agentMessage', 'reasoning'].includes(i.kind)) && !page.events.some(e => e.kind === 'file.changed') && starts.length === 1 && terminals.length === 1 && starts[0].turnId === turnId && terminals[0].turnId === turnId, { commands: await Promise.all(commands.map(async i => ({ commandSha256: await sha(i.details?.command), knownDisplay: knownCommands.has(i.details?.command), displayForm: ['sleep 30', "/bin/zsh -lc 'sleep 30'", "/bin/bash -lc 'sleep 30'", "/bin/sh -lc 'sleep 30'"].indexOf(i.details?.command), completed: i.completed, exitCode: typeof i.details?.exitCode === 'number' ? i.details.exitCode : null, cwdMatches: i.details?.cwd === row.state.record.cwdRealpath }))) })
        commandStart.push(Date.parse(starts[0].at)); terminal.push(Date.parse(terminals[0].at))
        events.push({ label: row.label, events: await Promise.all(page.events.map(async e => ({ seq: e.seq, kind: e.kind, at: e.at, recovered: !!e.recovered, eventSha256: await sha(e.eventId), turnSha256: e.turnId ? await sha(e.turnId) : null }))) })
      }
      check('same-cwd-command-after-prior-terminal', commandStart[1] >= terminal[0])
      check('main-parents-retained-unchanged', JSON.stringify(mains()) === originalMains)
      successful = true
      checks.push({ name: 'sanitized-public-event-evidence', pass: true, detail: { streams: events } })
    } catch (caught) { failure = { code: caught.probeCode ?? 'UNEXPECTED_FAILURE', messageSha256: await sha(caught.message ?? caught) } }
    // Any approval, unknown mutation or deadline retains own resources for human reconciliation.
    if (!humanBlocked && !uncertain && !pending.size && Date.now() < end) {
      try {
        if (rows.length !== 3 || !workspace) throw err('INCOMPLETE_OWN_RESOURCES')
        await ownsWorkspace([rows[2].parent])
        for (const row of rows) {
          if (!row.id) throw err('UNCONFIRMED_CREATE')
          await blankParent(row)
          await read(row)
          if (row.state.record.activeTurnId || row.state.outcomes.length !== 1 || row.state.messages[0].codexTurnId !== row.state.outcomes[0].turnId || !['completed', 'cancelled', 'failed'].includes(row.state.messages[0].state) || !['idle', 'paused'].includes(row.state.record.execution)) throw err('RETAIN_ACTIVE_OWN_RESOURCES')
          const list = await ok(() => api.list(row.parent, undefined, 200, true))
          check(`cleanup-one-owned-standby-${row.label}`, list.nextCursor === null && list.records.length === 1 && list.records[0].agentId === row.id)
        }
        for (const row of rows) {
          if (JSON.stringify(mains()) !== originalMains || mains().includes(row.parent)) throw err('MAIN_CHANGED_RETAINED')
          await blankParent(row)
          await read(row)
          const archiveRequest = `isolation2-archive-${runId}-${row.label}`
          const archived = await ok(() => api.archive(row.parent, row.id, archiveRequest), true)
          check(`archive-receipt-${row.label}`, archived.accepted === true && archived.agentId === row.id && archived.requestId === archiveRequest)
          const state = await read(row)
          check(`archive-confirmed-${row.label}`, state.record.lifecycle === 'archived')
          if (JSON.stringify(mains()) !== originalMains || mains().includes(row.parent)) throw err('MAIN_CHANGED_RETAINED')
          await blankParent(row)
          const value = await ok(() => remote.workspace.archiveSession({ sessionId: row.parent }), true)
          check(`parent-archive-receipt-${row.label}`, value.archivedSessionIds.includes(row.parent))
          cleanup.push({ label: row.label, pass: true })
        }
        // Delete only this run's fresh registration after all owned resources are archived.
        await ownsWorkspace([rows[2].parent])
        for (const row of rows) {
          await blankParent(row); await read(row)
          check(`archived-before-workspace-delete-${row.label}`, row.state.record.lifecycle === 'archived' && row.state.record.activeTurnId === null)
        }
        // Each archiveSession receipt already confirmed registry-global durability.
        await ownsWorkspace([rows[2].parent])
        const deletion = await ok(() => remote.workspace.delete({ workspaceId: workspace.id }), true)
        check('owned-workspace-delete-receipt', deletion.deleted === true)
        while (ctx.get('workspaces').list.getSnapshot().items.some(item => item.workspaceId === workspace.id) && Date.now() < end) await new Promise(resolve => setTimeout(resolve, Math.min(100, end - Date.now())))
        check('owned-workspace-registration-absent', !ctx.get('workspaces').list.getSnapshot().items.some(item => item.workspaceId === workspace.id))
        check('main-view-unchanged-after-cleanup', JSON.stringify(mains()) === originalMains)
        workspaceDeleted = true
      } catch (caught) { cleanup.push({ pass: false, code: caught.probeCode ?? 'CLEANUP_FAILURE' }) }
    } else cleanup.push({ pass: false, code: humanBlocked ? 'HUMAN_BLOCKED_RETAINED' : 'UNKNOWN_OR_DEADLINE_RETAINED' })
    return { checks, cleanup, failure, pass: successful && workspaceDeleted && cleanup.length === 3 && cleanup.every(row => row.pass), ownedWorkspace: workspace ? { workspaceSha256: await sha(workspace.id), cwdSha256: await sha(workspace.path), created: workspace.created === true, deleted: workspaceDeleted } : null, acceptance: { A10: successful ? 'partial: same-cwd command seriality, distinct-cwd overlap, public-stop isolation. Capacity saturation and process fault remain untested.' : 'incomplete' }, ownResources: await Promise.all(rows.map(async row => ({ label: row.label, parentSha256: row.parent ? await sha(row.parent) : null, standbySha256: row.id ? await sha(row.id) : null, cwdSha256: row.state ? await sha(row.state.record.cwdRealpath) : null }))), retainedForHuman: humanBlocked || uncertain || pending.size > 0 || !workspaceDeleted || cleanup.length !== 3 || cleanup.some(row => !row.pass) }
  }, { runId: input.runId, cwd: input.cwd, deadline }))
} catch (error) { report.failure = { code: 'BROWSER_RUN_FAILED', messageSha256: hash(error?.message ?? error) }; report.retainedForHuman = true }
finally {
  authenticatedUrl = undefined
  if (browser) try { await browser.close() } catch (error) { report.browserCloseErrorSha256 = hash(error?.message ?? error) }
  const resultFile = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-isolation2-${new Date().toISOString().replace(/[:.]/g, '-')}-${input.runId}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: report.kind, runId: input.runId, pass: report.pass, checks: report.checks.length, resultFile, retainedForHuman: report.retainedForHuman ?? false }))
  process.exitCode = report.pass ? 0 : 1
}
