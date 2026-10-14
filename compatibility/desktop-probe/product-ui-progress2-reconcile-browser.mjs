// Preparation only: exact owned scene, public reads only, no navigation/write/watch consumer.
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const hash = value => createHash('sha256').update(String(value)).digest('hex')
const inline = (process.argv[1] ?? '').startsWith('--')
const flags = process.argv.slice(inline ? 1 : 2).filter(value => value !== '--')
const hostFlag = flags.find(value => /^--host-module-sha256=[a-f0-9]{64}$/.test(value))
if (!hostFlag || !flags.includes('--read-only') || flags.some(value => value !== hostFlag && value !== '--read-only')) throw new Error('Read-only mode and module digest required')
const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
const { chromium } = require('playwright')
const expected = {
  runId: 'b21adfdd-7c40-441d-a190-80e139cf7720',
  parent: '366d6fecc30e86831f0202a7390ace1157b5ff95de25cc92427bbef22b14bcc2',
  standby: 'f4c8100eac559b5b1a1f3ecaaed20daa161b06594b0c5f0c61ce6cafc8279dd1',
  workspace: 'ccd61da19104185fe6d0717d1690921cc36f7be78d03ddefd0f69f9badb1b072',
  thread: 'ea6323e1df7971c1a466a9ff084ecd76f09f863007beed52ee31a6588bde702e',
  turn: '5f18e8ca0aafaec8fd89cacd4f30b64edb0b2deac0e57bc6e6dabc7275d75c75',
  message: '16f9175e215f1a864577da420827ffdfc1d7344f56ee2536e87b32fdb4326cf4',
  prompt: '1e3eaf0f96ff3f3efe36c45bcf2056e72038f4be5c741f6e548c2c771189a034',
  command: 'a42190b30963a42f97f597b75ebd3a28f4f8855c6a49117f7ba6976e4028e737',
}
const prefix = `STANDBY_PROGRESS_${expected.runId.replaceAll('-', '')}`
const name = `standby-ui-progress-${expected.runId}`
const command = Array.from({ length: 8 }, (_, i) => `printf '${prefix}_${i + 1}\\n'${i < 7 ? '; sleep 3' : ''}`).join('; ')
function syntheticCommandDisplayForms(command) {
  const single = `'${command.replaceAll("'", "'\\''")}'`
  const double = `"${command.replace(/[\\"$`]/g, value => `\\${value}`)}"`
  return [{ form: 'literal', value: command }, ...['/bin/sh', '/bin/bash', '/bin/zsh'].flatMap(shell => [{ form: `${shell}:single`, value: `${shell} -lc ${single}` }, { form: `${shell}:double`, value: `${shell} -lc ${double}` }])]
}
const commandDisplayForms = syntheticCommandDisplayForms(command)
const allowedMain = new Set([expected.parent, '33973ac86dfa9a5573c8c1c7f264808a6c3faabba5f94d16e5eb28e2f9fbf91d'])
const runId = randomUUID(), started = Date.now()
const report = { kind: 'production-ui-progress-read-only-reconcile', runId, pass: false, mode: 'read-only', historicalRunId: expected.runId, noDomainWrites: true, coverage: 'Saved-state inspection only; does not retroactively pass reopen/refresh or native approval', hostModuleSha256: hostFlag.split('=')[1], browserModuleSha256: hash(await readFile(fileURLToPath(import.meta.url))), argvFlags: { readOnly: flags.includes('--read-only'), progress: flags.includes('--progress') }, reads: [] }
let browser, page, timer, raw = ''
function observe() {
  let loader
  const seen = new WeakSet(), factories = new WeakSet()
  globalThis.__standbyReadOnlyScene = { ctx: null, mounted: false, operationsCtx: null }
  const wrap = value => {
    if (!value || seen.has(value)) return value
    seen.add(value)
    let originalLoad = value.load
    const load = function (registration) {
      if (registration.id !== 'dsh-codex-standby/client' || factories.has(registration.factory)) return originalLoad.call(this, registration)
      const factory = registration.factory
      const observed = function (require) {
        const exports = factory(require), descriptors = Object.getOwnPropertyDescriptors(exports), apply = exports.apply
        if (typeof apply !== 'function') return exports
        descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...args) {
          const original = ctx.plugin, own = Object.getOwnPropertyDescriptor(ctx, 'plugin')
          const restore = () => { if (own) Object.defineProperty(ctx, 'plugin', own); else delete ctx.plugin }
          Object.defineProperty(ctx, 'plugin', { configurable: true, writable: true, value(child, ...rest) {
            const expected = ['slots', 'layout', 'sessions', 'remote', 'remote.codexStandby']
            if (!child || !Array.isArray(child.inject) || child.inject.length !== expected.length || !expected.every(key => child.inject.includes(key)) || typeof child.apply !== 'function') return original.call(ctx, child, ...rest)
            const descriptors = Object.getOwnPropertyDescriptors(child), apply = child.apply
            descriptors.apply = { configurable: true, enumerable: true, writable: true, value(panelCtx, ...args) {
              // Capture the genuine injected production child; never construct a mock Context.
              globalThis.__standbyReadOnlyScene.ctx = panelCtx
              globalThis.__standbyReadOnlyScene.mounted = true
              panelCtx.plugin({ name: 'progress2-read-only-owned-parent', inject: ['remote', 'remote.session'], apply(operationsCtx) {
                globalThis.__standbyReadOnlyScene.operationsCtx = operationsCtx
                operationsCtx.effect(() => () => { if (globalThis.__standbyReadOnlyScene?.operationsCtx === operationsCtx) globalThis.__standbyReadOnlyScene.operationsCtx = null }, 'read-only parent context')
              } })
              return apply.call(this, panelCtx, ...args)
            } }
            restore()
            return original.call(ctx, Object.create(Object.getPrototypeOf(child), descriptors), ...rest)
          } })
          try { const value = apply.call(this, ctx, ...args); if (value && typeof value.then === 'function') return value.finally(restore); restore(); return value } catch (error) { restore(); throw error }
        } }
        return Object.create(Object.getPrototypeOf(exports), descriptors)
      }
      factories.add(observed)
      return originalLoad.call(this, { ...registration, factory: observed })
    }
    Object.defineProperty(value, 'load', { configurable: true, enumerable: true, get: () => load, set: next => { originalLoad = next } })
    return value
  }
  Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, get: () => loader, set: value => { loader = wrap(value) } })
}
async function rpc(method, args) {
  if (!['list', 'status', 'events', 'output'].includes(method)) throw new Error('Read-only method allowlist')
  const read = { method, phase: 'invocation-entered', arity: args.length }
  report.reads.push(read)
  const result = await page.evaluate(async ({ method, args }) => {
    if (!['list', 'status', 'events', 'output'].includes(method)) return { diagnostic: { category: 'LOCAL_READ_ALLOWLIST' } }
    const safeCode = value => typeof value === 'string' && /^[A-Z][A-Z0-9_:/.-]{0,95}$/.test(value) ? value : null
    try {
      const ctx = globalThis.__standbyReadOnlyScene.ctx
      const api = ctx.get('remote').codexStandby
      const envelope = await api[method](...args)
      if (!envelope?.ok) return { diagnostic: { category: 'REMOTE_ENVELOPE_FAILURE', code: safeCode(envelope?.error?.code) } }
      return { value: envelope.value }
    } catch (error) {
      return { diagnostic: { category: /argument|arity|parameter|tuple|length/i.test(String(error?.message ?? '')) ? 'GENERATED_ARGUMENT_OR_SERIALIZATION_FAILURE' : 'PUBLIC_READ_THROW', code: safeCode(error?.code) } }
    }
  }, { method, args })
  if (result.diagnostic) { report.readFailure = { method, ...result.diagnostic }; throw new Error('Public read failed') }
  read.phase = 'envelope-received'
  return result.value
}
async function pages(method, args, key) {
  const rows = [], cursors = new Set()
  let cursor
  for (let i = 0; i < 12; i++) {
    const result = await rpc(method, [...args, cursor, 100, ...(method === 'list' ? [true] : [])])
    rows.push(...result[key])
    if (method === 'output') {
      const text = String(result.text ?? '')
      ;(report.outputPages ??= []).push({ itemCount: result.items.length, textSha256: hash(text), textLength: text.length, exactEightLines: JSON.stringify(text.trimEnd().split(/\r?\n/)) === JSON.stringify(Array.from({ length: 8 }, (_, j) => prefix + '_' + (j + 1))), markerIndices: Array.from({ length: 8 }, (_, j) => text.includes(prefix + '_' + (j + 1)) ? j + 1 : null).filter(value => value !== null) })
    }
    if (!result.nextCursor) return rows
    if (cursors.has(result.nextCursor)) throw new Error('Repeated cursor')
    cursors.add(result.nextCursor); cursor = result.nextCursor
  }
  throw new Error('Read page bound')
}
try {
  for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 16384) throw new Error('Input bound') }
  const input = JSON.parse(raw); raw = ''
  if (hash(input.parent) !== expected.parent) throw new Error('Confirmed parent digest mismatch')
  const url = new URL(input.url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid URL')
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ locale: 'en-US' })
  page = await context.newPage(); page.setDefaultTimeout(10000)
  timer = setTimeout(() => { report.deadlineReached = true; void browser.close().catch(() => {}) }, 40000)
  await page.addInitScript(observe)
  await page.goto(url.href, { waitUntil: 'domcontentloaded' })
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.waitForFunction(() => globalThis.__standbyReadOnlyScene?.mounted && globalThis.__standbyReadOnlyScene?.operationsCtx && globalThis.__standbyReadOnlyScene.ctx.get('sessions').list.getSnapshot().phase === 'ready')
  // No openSession, main selection requirement, panel action, create/send/reconcile/archive.
  const selected = await page.evaluate(() => Object.values(globalThis.__standbyReadOnlyScene.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0).map(row => row.id))
  report.mainViewSha256 = selected.map(hash)
  if (selected.length !== 1 || !allowedMain.has(hash(selected[0]))) throw new Error('Initial selection must be one exact known main; no navigation')
  const list = await pages('list', [input.parent], 'records')
  const matches = list.filter(row => hash(row.agentId) === expected.standby && row.name === name && hash(row.parentSessionId) === expected.parent && hash(row.workspaceId) === expected.workspace)
  if (matches.length !== 1) throw new Error('Exact owned standby missing or ambiguous')
  const standby = matches[0].agentId
  const snapshot = await rpc('status', [input.parent, standby])
  const r = snapshot.record, messages = snapshot.messages
  const identity = hash(r.agentId) === expected.standby && hash(r.parentSessionId) === expected.parent && hash(r.workspaceId) === expected.workspace && r.name === name && hash(r.codexThreadId) === expected.thread
  const promptVerified = messages.length === 1 && messages[0].source === 'human' && hash(messages[0].messageId) === expected.message && hash(messages[0].text) === expected.prompt && hash(messages[0].codexTurnId) === expected.turn
  report.identity = { exactRecord: identity, exactHumanPromptAndTurn: promptVerified, parentSha256: hash(r.parentSessionId), standbySha256: hash(r.agentId), threadSha256: hash(r.codexThreadId) }
  if (!identity || !promptVerified) throw new Error('Owned prompt/binding mismatch; no further reads')
  const turn = messages[0].codexTurnId
  const [items, events] = await Promise.all([pages('output', [input.parent, standby, turn], 'items'), pages('events', [input.parent, standby], 'events')])
  const final = await rpc('status', [input.parent, standby])
  report.state = { execution: r.execution, lifecycle: r.lifecycle, activeTurnSha256: r.activeTurnId ? hash(r.activeTurnId) : null, finalExecution: final.record.execution, finalActiveTurnSha256: final.record.activeTurnId ? hash(final.record.activeTurnId) : null, revision: r.revision, finalRevision: final.record.revision, messages: messages.map(row => ({ state: row.state, source: row.source, promptSha256: hash(row.text), turnSha256: hash(row.codexTurnId) })), approvals: snapshot.approvals.map(row => ({ kind: row.kind, state: row.state })), outcomes: snapshot.outcomes.map(row => ({ status: row.status, turnSha256: hash(row.turnId), textSha256: hash(row.text), finalAnswerExact: row.text.trim() === 'STANDBY_UI_DONE' })), notifications: snapshot.notifications?.map(row => ({ state: row.state, turnSha256: hash(row.turnId) })) }
  const promptLiteral = messages[0].text.match(/^Synthetic UI progress test only\. Use exactly ONE shell command, literally: ([\s\S]+)\. It prints eight lines with seven bounded sleeps\./)?.[1] ?? null
  report.promptLiteral = { sha256: promptLiteral ? hash(promptLiteral) : null, equalsReconstructedCommand: promptLiteral === command, expectedPrefixPresent: promptLiteral?.includes(prefix) ?? false }
  const safeMarkers = text => [...String(text).matchAll(/STANDBY_PROGRESS_[a-zA-Z0-9_-]{1,80}/g)].slice(0, 16).map(value => value[0])
  report.output = items.map(item => {
    const native = typeof item.details?.command === 'string' ? item.details.command : null
    const markers = safeMarkers(item.text), nativeMarkers = native ? safeMarkers(native) : []
    const matchedDisplay = commandDisplayForms.find(row => row.value === native)
    const markerCounts = Array.from({ length: 8 }, (_, i) => ({ index: i + 1, count: String(item.text).split(prefix + '_' + (i + 1)).length - 1 }))
    const literalMarkers = promptLiteral ? safeMarkers(promptLiteral) : []
    const safeSyntheticText = /^(?:STANDBY_PROGRESS_[a-zA-Z0-9_-]{1,80}(?:\r?\n|\\n|\s*))*$/.test(item.text) && item.text.length <= 2048
    const safeNativeCommand = native !== null && native.length <= 4096 && /^(?:printf\s+'STANDBY_PROGRESS_[a-zA-Z0-9_-]{1,80}(?:\\+n|\n)'(?:;\s*sleep\s+3)?(?:;\s*)?){8}$/.test(native)
    return { kind: item.kind, turnSha256: hash(item.turnId), completed: item.completed, truncated: item.truncated, textSha256: hash(item.text), commandSha256: native ? hash(native) : null, exitCode: typeof item.details?.exitCode === 'number' ? item.details.exitCode : null, exactCommand: !!matchedDisplay && hash(command) === expected.command, matchedCommandDisplayForm: matchedDisplay?.form ?? null, markerCounts, exactPromptLiteralCommand: native !== null && native === promptLiteral, exactEightLines: JSON.stringify(item.text.trimEnd().split(/\r?\n/)) === JSON.stringify(Array.from({ length: 8 }, (_, i) => `${prefix}_${i + 1}`)), syntheticDiagnostics: item.kind === 'commandExecution' ? { nativeCommandLength: native?.length ?? null, textLength: item.text.length, nativeExpectedPrefixPresent: native?.includes(prefix) ?? false, textExpectedPrefixPresent: item.text.includes(prefix), nativeKnownMarkers: nativeMarkers, outputKnownMarkers: markers, literalKnownMarkers: literalMarkers, safeSyntheticOutput: safeSyntheticText ? item.text : null, safeSyntheticNativeCommand: safeNativeCommand ? native : null, printfCount: native?.match(/\bprintf\b/g)?.length ?? 0, boundedSleep3Count: native?.match(/\bsleep\s+3\b/g)?.length ?? 0, backslashNCount: native?.match(/\\n/g)?.length ?? 0, doubleBackslashNCount: native?.match(/\\\\n/g)?.length ?? 0, actualNewlineCount: native?.match(/\n/g)?.length ?? 0 } : null }
  })
  report.events = events.map(event => ({ seq: event.seq, kind: event.kind, turnSha256: hash(event.turnId), eventIdSha256: hash(event.eventId), dataSha256: hash(JSON.stringify(event.data)), containsFirstProgressLine: event.kind === 'command.output' && JSON.stringify(event.data).includes(`${prefix}_1`) }))
  const counts = events.reduce((counts, event) => { counts[event.kind] = (counts[event.kind] ?? 0) + 1; return counts }, {})
  report.eventCounts = counts
  report.commandOutputDeltas = events.filter(event => event.kind === 'command.output').map(event => ({ seq: event.seq, sameTurn: hash(event.turnId) === expected.turn, deltaSha256: hash(String(event.data?.delta ?? '')), markerIndices: Array.from({ length: 8 }, (_, i) => String(event.data?.delta ?? '').includes(prefix + '_' + (i + 1) + '\n') ? i + 1 : null).filter(value => value !== null) }))
  report.finalState = { execution: final.record.execution, activeTurnSha256: final.record.activeTurnId ? hash(final.record.activeTurnId) : null, queuedCount: final.messages.filter(row => row.state === 'queued').length, allMessagesCompleted: final.messages.every(row => row.state === 'completed'), approvals: final.approvals.map(row => ({ kind: row.kind, state: row.state })), pendingApprovalCount: final.approvals.filter(row => ['pending', 'reply_prepared'].includes(row.state)).length, outcomes: final.outcomes.map(row => ({ status: row.status, sameTurn: hash(row.turnId) === expected.turn, finalAnswerExact: row.text.trim() === 'STANDBY_UI_DONE' })) }
  const commands = report.output.filter(row => row.kind === 'commandExecution')
  report.savedEightLineCompletion = final.record.execution === 'idle' && !final.record.activeTurnId && final.messages.length === 1 && report.finalState.allMessagesCompleted && report.finalState.queuedCount === 0 && report.finalState.pendingApprovalCount === 0 && final.outcomes.length === 1 && report.finalState.outcomes[0].status === 'completed' && report.finalState.outcomes[0].sameTurn && report.finalState.outcomes[0].finalAnswerExact && commands.length === 1 && commands[0].turnSha256 === expected.turn && commands[0].completed === true && commands[0].truncated !== true && commands[0].exitCode === 0 && commands[0].exactCommand && commands[0].exactEightLines && commands[0].markerCounts.every(row => row.count === 1) && counts['command.started'] === 1 && counts['command.completed'] === 1 && !counts['file.changed'] && !counts['approval.pending']
  const parentRead = { method: 'session.projections/page', phase: 'invocation-entered', arities: [1, 1] }; report.reads.push(parentRead)
  report.parentEmpty = await page.evaluate(async ({ parent }) => {
    const remote = globalThis.__standbyReadOnlyScene.operationsCtx.get('remote')
    const projectionResult = await remote.session.projections({ sessionId: parent })
    if (!projectionResult?.ok) return { verified: false, diagnostic: 'PROJECTIONS_READ_FAILED' }
    const projection = projectionResult.value, inbox = projection?.values?.inbox
    if (!Number.isSafeInteger(projection.asOfSeq) || projection.asOfSeq < -1) return { verified: false, diagnostic: 'INVALID_PARENT_BASELINE' }
    const inboxEmpty = !inbox || (Array.isArray(inbox['next-turn']) && Array.isArray(inbox['next-step']) && inbox['next-turn'].length === 0 && inbox['next-step'].length === 0)
    const pageResult = await remote.session.page({ address: { kind: 'session', sessionId: parent }, throughSeq: projection.asOfSeq, maxMessages: 200 })
    if (!pageResult?.ok) return { verified: false, diagnostic: 'PARENT_PAGE_READ_FAILED' }
    const page = pageResult.value
    const allowed = new Set(['permission/preset', 'sandbox/mode', 'approval/policy', 'subagent/model-selection-policy'])
    const initializationOnly = page.hasMore === false && page.records.length <= 4 && page.records.every(record => record.type === 'event' && allowed.has(record.event.type))
    return { verified: inboxEmpty && initializationOnly, inboxEmpty, initializationOnly, asOfSeq: projection.asOfSeq, recordCount: page.records.length, hasMore: page.hasMore, directIntentInspectionAvailable: false }
  }, { parent: input.parent })
  parentRead.phase = 'sanitized-read-completed'
  const finalSelected = await page.evaluate(() => Object.values(globalThis.__standbyReadOnlyScene.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0).map(row => row.id))
  report.finalMainViewSha256 = finalSelected.map(hash)
  report.mainSelectionUnchanged = JSON.stringify(report.finalMainViewSha256) === JSON.stringify(report.mainViewSha256)
  if (!report.mainSelectionUnchanged) throw new Error('Main selection changed during read-only inspection')
  report.pass = true // Inspection succeeded; savedEightLineCompletion is separate from original UI acceptance.
} catch (error) { report.failure = { messageSha256: hash(error?.message ?? error) } }
finally {
  clearTimeout(timer)
  if (browser) { try { await browser.close() } catch {} }
  report.durationMs = Date.now() - started
  const resultFile = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-ui-progress2-reconcile-${runId}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: report.kind, runId, pass: report.pass, resultFile }))
  process.exitCode = report.pass ? 0 : 1
}
