// Preparation only. Public Desktop loader/Remote and real model turns; never private session/log mutation.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const flags = new Set(process.argv.slice(2))
if (flags.has('--help')) {
  console.log('Preparation-only A16 partial runner. Explicit --run [--headed]. JSON stdin: authenticated url, runId, full-copied preset/sourcePreset. At most two fresh own parents/standbys. Real sleep 15 + printf nonce, real no-tool parent turn; default parent archive/freeze/unarchive/explicit queue resume and safe owned cleanup. Requires production parent-unarchive fix. No UI panel proof or global plugin disable/reload; no approval response, unknown mutation retry or replacement. 180s host watchdog, 150s browser scenario budget.')
  process.exit(0)
}
if (!flags.has('--run') || [...flags].some(flag => !['--run', '--headed'].includes(flag))) throw new Error('Explicit --run and supported flags required')
let raw = ''
for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 16384) throw new Error('Input exceeds limit') }
let input
try {
  input = JSON.parse(raw)
  const url = new URL(input.url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !/^[a-f0-9-]{36}$/.test(input.runId) || typeof input.sourcePreset !== 'string' || input.preset !== `standby-parent-lifecycle-preset-${input.runId}`) throw new Error('Invalid input')
} catch { throw new Error('Expected authenticated URL and synthetic preset via JSON stdin') }
raw = ''
const hash = value => createHash('sha256').update(String(value)).digest('hex')
const report = {
  kind: 'production-parent-lifecycle-browser', at: new Date().toISOString(), runSha256: hash(input.runId), pass: false,
  passMeaning: 'Only A16 partial public-RPC parent-turn/child continuation and default parent archive/freeze, followed by explicit own unarchive/resume/cleanup. Not full A16 acceptance.',
  acceptance: { parentTurnEndedChildContinues: 'pending', defaultParentArchive: 'pending', panelReopenAfterParentEnd: 'pending: requires real UI helper', stopActivityArchive: 'pending: separate path', pluginDisableReload: 'pending: requires all non-test active resources preflight; never performed globally here' },
  checks: [], cleanup: [], browserErrors: [],
}
let browser
try {
  const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
  const { chromium } = require('playwright')
  browser = await chromium.launch({ channel: 'chrome', headless: !flags.has('--headed') })
  const page = await browser.newPage({ locale: 'en-US' })
  page.on('pageerror', caught => report.browserErrors.push({ kind: 'pageerror', messageSha256: hash(caught.message) }))
  await page.addInitScript(() => {
    let loader
    const wrapped = new WeakSet(), factories = new WeakSet()
    globalThis.__standbyParentLifecycleDiagnostic = { productionRegistrations: 0, childApplied: false }
    const diagnostic = globalThis.__standbyParentLifecycleDiagnostic
    const wrap = value => {
      if (!value || wrapped.has(value)) return value
      wrapped.add(value)
      let originalLoad = value.load
      const observingLoad = function (registration) {
        if (registration.id !== 'dsh-codex-standby/client' || factories.has(registration.factory)) return originalLoad.call(this, registration)
        diagnostic.productionRegistrations++
        const factory = registration.factory
        const observingFactory = function (require) {
          const exports = factory(require), apply = exports.apply
          if (typeof apply !== 'function') return exports
          const descriptors = Object.getOwnPropertyDescriptors(exports)
          descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...args) {
            const register = () => ctx.plugin({
              name: 'standby-parent-lifecycle-observer',
              inject: ['remote', 'remote.session', 'remote.workspace', 'remote.codexStandby', 'sessions', 'workspaces'],
              apply(childCtx) {
                const remote = childCtx.get('remote')
                diagnostic.namespaceServicesReady = ['remote.session', 'remote.workspace', 'remote.codexStandby', 'sessions', 'workspaces'].every(key => childCtx.get(key) !== undefined)
                diagnostic.publicMethodsReady = ['create', 'projections', 'page', 'prompt'].every(method => typeof remote.session?.[method] === 'function') && ['archiveSession', 'unarchiveSession'].every(method => typeof remote.workspace?.[method] === 'function') && ['create', 'list', 'status', 'events', 'output', 'send', 'queue', 'archive'].every(method => typeof remote.codexStandby?.[method] === 'function')
                diagnostic.childApplied = true
                globalThis.__standbyParentLifecycleContext = childCtx
                childCtx.effect(() => () => { if (globalThis.__standbyParentLifecycleContext === childCtx) delete globalThis.__standbyParentLifecycleContext }, 'parent lifecycle observer')
              },
            })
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
  await page.goto(input.url, { waitUntil: 'domcontentloaded', timeout: 30000 }); input.url = ''
  if (await page.evaluate(() => /authentication required|unauthori[sz]ed|invalid (?:access )?token|未授权|身份验证失败/i.test(document.body?.innerText ?? ''))) throw new Error('AUTHENTICATION_FAILURE')
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  try { await welcome.waitFor({ state: 'visible', timeout: 3000 }) } catch { /* Already acknowledged. */ }
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.waitForFunction(() => {
    const ctx = globalThis.__standbyParentLifecycleContext
    return ctx && ctx.get('workspaces').list.getSnapshot().phase === 'ready' && Object.values(ctx.get('sessions').list.getSnapshot().byId).some(row => (row.retainedBy.mainView ?? 0) > 0)
  }, undefined, { timeout: 30000 })
  report.loader = await page.evaluate(() => globalThis.__standbyParentLifecycleDiagnostic)
  if (!report.loader.namespaceServicesReady || !report.loader.publicMethodsReady) throw new Error('PUBLIC_CLIENT_SERVICES_UNAVAILABLE')
  Object.assign(report, await page.evaluate(async ({ runId, sourcePreset, preset }) => {
    const ctx = globalThis.__standbyParentLifecycleContext, remote = ctx.get('remote'), api = remote.codexStandby
    const checks = [], cleanup = [], evidence = {}, acceptance = { parentTurnEndedChildContinues: 'pending', defaultParentArchive: 'pending' }
    const digest = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value))))].map(byte => byte.toString(16).padStart(2, '0')).join('')
    const local = new WeakMap(), fail = code => { const error = new Error(code); local.set(error, code); return error }
    const check = (name, pass, detail = {}) => { checks.push({ name, pass: !!pass, detail }); if (!pass) throw fail('CHECK_FAILED') }
    const deadline = Date.now() + 150000, pending = new Set(), scenes = []
    let uncertain = false, humanBlocked = false, stage = 'initial', failure
    const known = new Set(['codexStandby/ACCESS_DENIED', 'codexStandby/AGENT_ARCHIVED', 'codexStandby/DELIVERY_UNKNOWN', 'codexStandby/AUTH_REQUIRED', 'codexStandby/WORKSPACE_UNAVAILABLE', 'codexStandby/RUNTIME_UNAVAILABLE', 'gateway/unauthorized', 'gateway/forbidden', 'gateway/internal', 'gateway/unavailable', 'workspace/session-active', 'session/not-found'])
    const call = async (fn, mutation = false) => {
      if (Date.now() >= deadline) throw fail('SCENARIO_DEADLINE')
      if (mutation && (uncertain || humanBlocked || pending.size)) throw fail('MUTATION_BLOCKED_RETAINED')
      const promise = Promise.resolve().then(fn)
      if (mutation) { pending.add(promise); promise.then(() => pending.delete(promise), () => pending.delete(promise)) }
      let timer
      try {
        const result = await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(fail('RPC_TIMEOUT')), Math.min(15000, deadline - Date.now())) })])
        if (!result?.ok) throw fail(known.has(result?.error?.code) ? result.error.code : 'REMOTE_FAILURE')
        return result.value
      } catch (caught) { if (mutation) uncertain = true; throw caught } finally { clearTimeout(timer) }
    }
    const delay = () => new Promise(resolve => setTimeout(resolve, 200))
    const snapshot = async scene => {
      const value = await call(() => api.status(scene.parent, scene.standby)), r = value.record
      if (r.agentId !== scene.standby || r.parentSessionId !== scene.parent || r.workspaceId !== scene.workspace || r.name !== scene.name || (scene.thread && r.codexThreadId !== scene.thread)) throw fail('OWNED_IDENTITY_CHANGED')
      if (['waiting_approval', 'waiting_input'].includes(r.execution) || value.approvals.some(row => ['pending', 'reply_prepared'].includes(row.state))) { humanBlocked = true; throw fail('HUMAN_REQUIRED_RETAINED') }
      if (['recovery_required', 'unavailable'].includes(r.execution) || value.messages.some(row => row.state === 'delivery_unknown') || value.approvals.some(row => row.state === 'unknown')) { uncertain = true; throw fail('RECONCILIATION_REQUIRED_RETAINED') }
      return value
    }
    const events = async scene => {
      let cursor; const rows = []
      for (let pages = 0; pages < 20; pages++) {
        const value = await call(() => api.events(scene.parent, scene.standby, cursor, 200))
        if (value.agentId !== scene.standby) throw fail('EVENT_IDENTITY_CHANGED')
        rows.push(...value.events)
        if (value.nextCursor === null) return rows
        cursor = value.nextCursor
      }
      throw fail('OWNED_EVENT_LIMIT')
    }
    const output = async (scene, turn) => {
      let cursor; const items = []
      for (let pages = 0; pages < 20; pages++) {
        const value = await call(() => api.output(scene.parent, scene.standby, turn, cursor, 200))
        if (value.turnId !== turn) throw fail('OUTPUT_TURN_CHANGED')
        items.push(...value.items)
        if (value.nextCursor === null) return items
        cursor = value.nextCursor
      }
      throw fail('OWNED_OUTPUT_LIMIT')
    }
    const journal = async scene => {
      // Only fresh server-minted parent histories; never inspect the current user's history.
      const baseline = await call(() => remote.session.projections({ sessionId: scene.parent }))
      let before; let rows = []
      for (let pages = 0; pages < 20; pages++) {
        const value = await call(() => remote.session.page({ address: { kind: 'session', sessionId: scene.parent }, throughSeq: baseline.asOfSeq, ...(before === undefined ? {} : { beforeSeq: before }), maxMessages: 200 }))
        rows = value.records.map(row => row.event).concat(rows)
        if (!value.hasMore) return rows
        if (!value.records.length) throw fail('OWNED_JOURNAL_LIMIT')
        before = value.records[0].event.seq
      }
      throw fail('OWNED_JOURNAL_LIMIT')
    }
    const audit = async scene => {
      const rows = await events(scene)
      if (rows.some(row => ['file.changed', 'approval.pending'].includes(row.kind) || (row.kind === 'tool.activity' && !['userMessage', 'plan', 'contextCompaction'].includes(row.data?.type)))) { humanBlocked = true; throw fail('UNEXPECTED_SIDE_EFFECT_RETAINED') }
      // Codex rust-v0.153.4 shlex_join uses shlex 1.3.0 try_join. This fixed
      // printf command contains apostrophes/backslashes, so its native form is
      // double quoted. Accept only two POSIX-equivalent spellings of one argv
      // argument under three known shells; never parse/evaluate arbitrary input.
      const quoteSingle = text => "'" + text.replaceAll("'", "'\\''") + "'"
      const quoteDouble = text => '"' + text.replace(/[\\"$`]/g, char => '\\' + char) + '"'
      const knownCommands = new Set([scene.command, ...["/bin/zsh", "/bin/bash", "/bin/sh"].flatMap(shell => [quoteSingle, quoteDouble].map(quote => `${shell} -lc ${quote(scene.command)}`))])
      const command = value => typeof value === 'string' && knownCommands.has(value)
      const commands = rows.filter(row => ['command.started', 'command.completed'].includes(row.kind))
      if (commands.some(row => !command(row.data?.details?.command))) { humanBlocked = true; throw fail('UNEXPECTED_COMMAND_RETAINED') }
      if (commands.filter(row => row.kind === 'command.started').length > 1) throw fail('COMMAND_REPEATED_RETAINED')
      return rows
    }
    const wait = async (scene, predicate, milliseconds = 35000) => {
      const until = Math.min(deadline, Date.now() + milliseconds)
      while (Date.now() < until) { const state = await snapshot(scene); if (await predicate(state)) return state; await delay() }
      throw fail('STATE_TIMEOUT_RETAINED')
    }
    const receipt = (value, scene, requestId) => {
      check('owned-receipt-' + stage, value.accepted === true && value.agentId === scene.standby && value.requestId === requestId && typeof value.messageId === 'string')
      return value
    }
    const idle = state => state.record.activeTurnId === null && state.record.execution === 'idle' && !state.messages.some(row => ['queued', 'dispatch_prepared', 'submitted', 'steered', 'delivery_unknown'].includes(row.state))
    const archiveParent = async scene => {
      const value = await call(() => remote.workspace.archiveSession({ sessionId: scene.parent }), true)
      check('default-parent-archive-confirmed-' + scene.index, value.archivedSessionIds.includes(scene.parent))
      scene.archived = true
    }
    try {
      const mains = Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
      check('one-current-mainView', mains.length === 1)
      const main = mains[0].id
      const current = await call(() => remote.session.projections({ sessionId: main }))
      check('full-copy-source-matches-current-preset', current.values.agentPreset === sourcePreset)
      const workspaces = ctx.get('workspaces').list.getSnapshot().items.filter(row => row.sessionIds.includes(main))
      check('one-current-registered-workspace', workspaces.length === 1)
      const workspace = workspaces[0].workspaceId
      for (let index = 1; index <= 2; index++) {
        stage = 'parent-create-' + index
        const created = await call(() => remote.session.create({ workspaceId: workspace, agentPreset: preset }), true)
        check('fresh-full-copy-parent-' + index, typeof created.sessionId === 'string' && created.sessionId !== main && !scenes.some(row => row.parent === created.sessionId) && created.agentPreset === preset)
        const scene = { index, parent: created.sessionId, workspace, name: `standby-parent-lifecycle-${index}-${runId}`, marker: `STANDBY_PARENT_${index}_${runId.replaceAll('-', '')}`, archived: false }
        scenes.push(scene)
        scene.command = `sleep 15; printf '%s\\n' '${scene.marker}'`
        const list = await call(() => api.list(scene.parent, undefined, 200, true))
        check('fresh-parent-empty-' + index, list.records.length === 0 && list.nextCursor === null)
        stage = 'standby-create-' + index
        const request = `parent-lifecycle-create-${index}-${runId}`
        const value = await call(() => api.create(scene.parent, request, scene.name, `Run exactly one shell command: ${scene.command}. Do not read or write any files. Do not use any other tools. Let it finish, then reply with exactly ${scene.marker}.`), true)
        scene.standby = value.agentId
        receipt(value, scene, request)
        const running = await wait(scene, async state => {
          if (!state.record.activeTurnId) return false
          const rows = await audit(scene)
          return rows.some(row => row.kind === 'command.started' && row.turnId === state.record.activeTurnId) && !rows.some(row => row.kind === 'command.completed')
        })
        scene.thread = running.record.codexThreadId; scene.turn = running.record.activeTurnId
        check('real-child-command-running-' + index, typeof scene.thread === 'string' && running.record.execution === 'running')
        evidence['scene' + index] = { parentSha256: await digest(scene.parent), standbySha256: await digest(scene.standby), threadSha256: await digest(scene.thread), turnSha256: await digest(scene.turn), commandSha256: await digest(scene.command) }
        if (index === 1) {
          stage = 'real-parent-prompt'
          const promptMarker = `${scene.marker}_PARENT`
          await call(() => remote.session.prompt({ sessionId: scene.parent, requestId: `parent-lifecycle-prompt-${runId}`, mode: 'queue', content: [{ type: 'text', text: `Reply with exactly ${promptMarker} and nothing else. Do not use any tools, commands, files, or subagents. This is an independent text response, do not describe any child tool action.` }] }), true)
          let parentEnd
          await wait(scene, async state => {
            const rows = await journal(scene)
            // Fixed Desktop SessionEventMap uses slash names; Codex items use userMessage.
            if (rows.some(row => ['tool/call', 'tool/result', 'tool/ptc-dispatch', 'tool/ptc-dispatch-start', 'command/run', 'command/done', 'approval/asked', 'approval/decided'].includes(row.type) || (row.type === 'assistant/message' && row.data.message.content.some(block => block.type === 'tool-call')))) { humanBlocked = true; throw fail('PARENT_UNEXPECTED_TOOL_OR_APPROVAL_RETAINED') }
            const ends = rows.filter(row => row.type === 'turn/end')
            if (!ends.length) return false
            const starts = rows.filter(row => row.type === 'turn/start'), assistant = rows.filter(row => row.type === 'assistant/message')
            const text = assistant.flatMap(row => row.data.message.content).filter(row => row.type === 'text').map(row => row.text).join('')
            const prompts = rows.filter(row => row.type === 'user/message' && row.data.source?.kind === 'user' && row.data.source?.rpcId === `parent-lifecycle-prompt-${runId}`)
            check('real-parent-turn-completed-marker', prompts.length === 1 && starts.length === 1 && ends.length === 1 && starts[0].data.turn === ends[0].data.turn && assistant.length > 0 && assistant.every(row => row.data.turn === ends[0].data.turn && row.data.message.source?.kind === 'model') && ends[0].data.reason.kind === 'completed' && text.trim() === promptMarker)
            parentEnd = ends[0]
            const childRows = await audit(scene)
            check('parent-ended-before-child-command-terminal', state.record.activeTurnId === scene.turn && !childRows.some(row => ['command.completed', 'turn.terminal'].includes(row.kind)))
            return true
          }, 12000)
          const complete = await wait(scene, idle)
          const rows = await audit(scene), terminals = rows.filter(row => row.kind === 'turn.terminal')
          check('accepted-child-continued-once-after-parent-end', complete.outcomes.length === 1 && complete.outcomes[0].turnId === scene.turn && complete.outcomes[0].status === 'completed' && complete.outcomes[0].text.trim() === scene.marker && terminals.length === 1 && Number.isFinite(parentEnd.time) && Date.parse(terminals[0].at) >= parentEnd.time)
          const commandItems = (await output(scene, scene.turn)).filter(row => row.kind === 'commandExecution')
          check('bounded-real-command-produced-nonce', commandItems.length === 1 && commandItems[0].completed && commandItems[0].details?.exitCode === 0 && commandItems[0].text.trim() === scene.marker && rows.filter(row => row.kind === 'command.started').length === 1 && rows.filter(row => row.kind === 'command.completed').length === 1)
          evidence.scene1.parentTurnEndAt = parentEnd.time
          evidence.scene1.childTerminalAt = terminals[0].at
          evidence.scene1.commandOutputSha256 = await digest(commandItems[0].text)
          acceptance.parentTurnEndedChildContinues = 'partial scenario passed: real no-tool parent completed while one accepted child command still running; original child turn completed once. Panel reopening pending.'
          stage = 'first-owned-standby-archive'
          await call(() => api.archive(scene.parent, scene.standby, `parent-lifecycle-archive-1-${runId}`), true)
          check('first-owned-standby-archived', (await snapshot(scene)).record.lifecycle === 'archived')
          await archiveParent(scene)
          cleanup.push({ scene: index, status: 'own standby and parent archived' })
        } else {
          stage = 'queue-held-followup'
          const request = `parent-lifecycle-followup-${runId}`
          const queued = receipt(await call(() => api.send(scene.parent, scene.standby, request, `Use no tools. Reply with exactly ${scene.marker}_FOLLOWUP.`, 'queue', false), true), scene, request)
          stage = 'default-parent-archive-while-child-running'
          const before = await snapshot(scene), beforeRows = await audit(scene)
          check('archive-preflight-child-still-running', before.record.activeTurnId === scene.turn && !beforeRows.some(row => row.kind === 'command.completed'))
          const archiveAt = Date.now()
          await archiveParent(scene) // no stopActivity: standby must not block archive activity admission.
          const frozen = await wait(scene, state => state.record.parentFrozen && state.record.queuePaused && state.record.activeTurnId === null && state.record.execution === 'paused', 12000)
          const rows = await audit(scene), ends = rows.filter(row => row.kind === 'turn.terminal' && row.turnId === scene.turn)
          check('default-parent-archive-stopped-original-turn', ends.length === 1 && frozen.outcomes.length === 1 && frozen.outcomes[0].turnId === scene.turn && frozen.outcomes[0].status === 'interrupted')
          check('default-parent-archive-preserved-queued-followup', frozen.messages.length === 2 && frozen.messages.find(row => row.messageId === queued.messageId)?.state === 'queued' && frozen.record.codexThreadId === scene.thread)
          const frozenRevision = frozen.record.revision
          for (let observation = 0; observation < 8; observation++) await delay()
          const still = await snapshot(scene)
          check('frozen-no-auto-resend', still.record.parentFrozen && still.record.queuePaused && still.record.activeTurnId === null && still.messages.find(row => row.messageId === queued.messageId)?.state === 'queued' && still.outcomes.length === 1)
          evidence.scene2.archiveToStoppedObservedMs = Date.now() - archiveAt
          evidence.scene2.frozenRevision = frozenRevision
          acceptance.defaultParentArchive = 'partial scenario passed: default archive admitted during real child command; original identity stopped/frozen/paused and queued followup not resent. stopActivity path pending.'
          stage = 'owned-parent-unarchive-cleanup'
          const unarchived = await call(() => remote.workspace.unarchiveSession({ sessionId: scene.parent }), true)
          check('own-parent-unarchive-confirmed', !unarchived.archivedSessionIds.includes(scene.parent)); scene.archived = false
          const thawed = await wait(scene, state => !state.record.parentFrozen && state.record.queuePaused && state.record.activeTurnId === null && state.record.execution === 'paused', 6000)
          check('own-unarchive-does-not-auto-resume', thawed.messages.find(row => row.messageId === queued.messageId)?.state === 'queued' && thawed.outcomes.length === 1)
          stage = 'explicit-owned-queue-resume-cleanup'
          await call(() => api.queue(scene.parent, scene.standby, `parent-lifecycle-resume-${runId}`, 'resume', undefined), true)
          const resumed = await wait(scene, idle)
          const outcome = resumed.outcomes.find(row => row.turnId === resumed.messages.find(row => row.messageId === queued.messageId)?.codexTurnId)
          check('explicit-followup-original-thread-once', resumed.record.codexThreadId === scene.thread && resumed.outcomes.length === 2 && outcome?.status === 'completed' && outcome.text.trim() === `${scene.marker}_FOLLOWUP`)
          await audit(scene)
          stage = 'second-owned-standby-archive'
          await call(() => api.archive(scene.parent, scene.standby, `parent-lifecycle-archive-2-${runId}`), true)
          check('second-owned-standby-archived', (await snapshot(scene)).record.lifecycle === 'archived')
          await archiveParent(scene)
          cleanup.push({ scene: index, status: 'explicit own unarchive/resume completed; own standby and parent archived' })
        }
      }
    } catch (caught) {
      failure = { stage, code: local.get(caught) ?? 'BROWSER_SCENARIO_FAILED', messageSha256: await digest(caught?.message ?? caught), uncertainMutation: uncertain, humanRequired: humanBlocked, pendingMutations: pending.size }
      // Fail closed. No retries, replacement, reconcile, approval response, or forced cleanup.
      for (const scene of scenes) cleanup.push({ scene: scene.index, status: 'retained for manual review', parentSha256: await digest(scene.parent), ...(scene.standby ? { standbySha256: await digest(scene.standby) } : {}), parentArchiveConfirmed: scene.archived })
    }
    return { pass: !failure && scenes.length === 2 && cleanup.filter(row => row.status.includes('own standby and parent archived')).length === 2 && checks.every(row => row.pass), checks, cleanup, evidence, acceptance, ...(failure ? { failure } : {}) }
  }, { runId: input.runId, sourcePreset: input.sourcePreset, preset: input.preset }))
  report.acceptance.panelReopenAfterParentEnd = 'pending: requires real UI helper'
  report.acceptance.stopActivityArchive = 'pending: separate archive path'
  report.acceptance.pluginDisableReload = 'pending: requires all non-test active resources preflight; never performed globally here'
} catch (caught) {
  report.failure = { code: 'BROWSER_RUN_FAILED', messageSha256: hash(caught?.message ?? caught) }
} finally {
  if (browser) await browser.close().catch(caught => { report.browserCloseErrorSha256 = hash(caught?.message ?? caught); report.pass = false })
  input.url = ''
  const directory = dirname(fileURLToPath(import.meta.url))
  const resultFile = resolve(directory, `result-product-parent-lifecycle-${new Date().toISOString().replace(/[:.]/g, '-')}-${input.runId}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: report.kind, runSha256: report.runSha256, pass: report.pass, checks: report.checks.length, resultFile }))
  process.exitCode = report.pass ? 0 : 1
}
