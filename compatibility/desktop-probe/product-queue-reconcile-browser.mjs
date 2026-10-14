// Preparation only. Public reads of a fixed historical A03 owner; no inference or mutation.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const hash = value => createHash('sha256').update(String(value)).digest('hex')
if (process.argv.includes('--help')) { console.log('Explicit --run with managed Host stdin; read-only fixed A03 history reconciliation.'); process.exit(0) }
if (process.argv.length !== 3 || process.argv[2] !== '--run') throw new Error('Explicit --run required')
const directory = dirname(fileURLToPath(import.meta.url))
const historical = JSON.parse(await readFile(resolve(directory, 'result-product-tools-2026-10-11T06-13-29-220Z-4f255fdb-2a16-4b53-a3bf-0e5be11f1b3e.json'), 'utf8'))
const parentHash = '4b99ff40e9214477dd49c6c6af7e68d45aa8d12e88c924ee7b7f19b18ecffd87'
const standbyHash = '1c3f01cdc95663bdb1943b3f51151e98b95975a2ed16af29834f985bfef6fa65'
const targetRun = '4f255fdb-2a16-4b53-a3bf-0e5be11f1b3e'
if (historical.runId !== targetRun || historical.ids?.parentSha256 !== parentHash || historical.ids?.standbySha256 !== standbyHash || historical.ids?.presetSha256 !== hash(`standby-tools-preset-${targetRun}`)) throw new Error('HISTORICAL_OWNER_MISMATCH')
let raw = ''
for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 16384) throw new Error('Input limit') }
let input
try { input = JSON.parse(raw); const url = new URL(input.url); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !/^[a-f0-9-]{36}$/.test(input.runId) || hash(input.parent) !== parentHash) throw new Error('Invalid target') }
catch { throw new Error('Expected known-parent authenticated Host input') }
raw = ''
const report = { kind: 'production-queue-reconcile-browser', runSha256: hash(input.runId), at: new Date().toISOString(), readOnly: true, mutationCalls: 0, pass: false, passMeaning: 'Read-only diagnostic collection; does not upgrade full A03 acceptance.', cleanup: [] }
let browser
try {
  const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
  const { chromium } = require('playwright')
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ locale: 'en-US' })
  const browserErrors = []
  page.on('pageerror', error => browserErrors.push({ messageSha256: hash(error.message) }))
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
            const register = () => ctx.plugin({ name: 'standby-queue-reconcile-read-observer', inject: ['remote', 'remote.codexStandby', 'remote.session'], apply(childCtx) {
              globalThis.__standbyQueueReconcileContext = childCtx
              childCtx.effect(() => () => { if (globalThis.__standbyQueueReconcileContext === childCtx) delete globalThis.__standbyQueueReconcileContext }, 'queue reconcile read observer')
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
  await page.goto(input.url, { waitUntil: 'domcontentloaded', timeout: 30000 })
  input.url = ''
  if (await page.evaluate(() => /unauthori[sz]ed|authentication required|invalid (?:access )?token|未授权|身份验证失败/i.test(document.body?.innerText ?? ''))) throw new Error('Authentication failure')
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  try { await welcome.waitFor({ state: 'visible', timeout: 4000 }) } catch { /* Previously acknowledged. */ }
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.waitForFunction(() => {
    const remote = globalThis.__standbyQueueReconcileContext?.get('remote')
    return ['status', 'list', 'events'].every(name => typeof remote?.codexStandby?.[name] === 'function') && ['projections', 'page'].every(name => typeof remote?.session?.[name] === 'function')
  }, undefined, { timeout: 30000 })
  Object.assign(report, await page.evaluate(async ({ parent, historicalQueue, historicalObservations }) => {
    const remote = globalThis.__standbyQueueReconcileContext.get('remote'), api = remote.codexStandby
    const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)))), byte => byte.toString(16).padStart(2, '0')).join('')
    const checks = [], evidence = {}
    const check = (name, pass) => { checks.push({ name, pass: !!pass }); if (!pass) throw new Error(name) }
    const deadline = Date.now() + 60000
    const ok = async fn => {
      if (Date.now() >= deadline) throw new Error('READ_BUDGET_EXCEEDED')
      let timer
      try { const result = await Promise.race([Promise.resolve().then(fn), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('READ_RPC_TIMEOUT')), 10000) })]); if (!result?.ok) throw new Error('READ_RPC_FAILURE'); return result.value }
      finally { clearTimeout(timer) }
    }
    try {
      const run = '4f255fdb-2a16-4b53-a3bf-0e5be11f1b3e', nonce = `STANDBY_TOOLS_${run.replaceAll('-', '')}`
      const expectedParentHash = '4b99ff40e9214477dd49c6c6af7e68d45aa8d12e88c924ee7b7f19b18ecffd87', expectedStandbyHash = '1c3f01cdc95663bdb1943b3f51151e98b95975a2ed16af29834f985bfef6fa65'
      check('fixed-owner-parent', await digest(parent) === expectedParentHash)
      let cursor, pages = 0, matches = []
      do { const value = await ok(() => api.list(parent, cursor, 200, true)); for (const row of value.records) if (await digest(row.agentId) === expectedStandbyHash) matches.push(row); cursor = value.nextCursor; if (++pages > 20) throw new Error('LIST_LIMIT') } while (cursor !== null)
      check('fixed-owner-standby-unique', matches.length === 1)
      const standby = matches[0].agentId, state = await ok(() => api.status(parent, standby))
      check('fixed-original-binding', state.record.parentSessionId === parent && state.record.agentId === standby && typeof state.record.codexThreadId === 'string' && state.record.codexThreadId.length > 0 && state.messages[0]?.requestId === `model-create-${run}` && state.messages[0]?.source === 'parent_agent')
      check('owned-archived-quiescent', state.record.lifecycle === 'archived' && state.record.activeTurnId === null && ['idle', 'paused'].includes(state.record.execution) && state.messages.every(row => row.state === 'completed'))
      const projection = await ok(() => remote.session.projections({ sessionId: parent }))
      check('original-parent-preset', projection.values?.agentPreset === `standby-tools-preset-${run}`)
      const requests = [`model-create-${run}`, `human-queue-${run}`, `model-queue-${run}`], replies = [`${nonce}_DONE`, `${nonce}_HUMAN_QUEUE`, `${nonce}_PARENT_QUEUE`]
      const selected = requests.map(request => state.messages.filter(row => row.requestId === request))
      check('three-owned-messages', state.messages.length === 3 && selected.every(rows => rows.length === 1) && state.outcomes.length === 3)
      const messages = selected.map(rows => rows[0]), turns = messages.map(row => row.codexTurnId)
      check('three-distinct-original-turns', turns.every(turn => typeof turn === 'string' && turn.length > 0) && new Set(turns).size === 3 && new Set(messages.map(row => row.messageId)).size === 3)
      let before, journal = []; pages = 0
      do { const value = await ok(() => remote.session.page({ address: { kind: 'session', sessionId: parent }, throughSeq: projection.asOfSeq, ...(before === undefined ? {} : { beforeSeq: before }), maxMessages: 200 })); journal = value.records.map(row => row.event).concat(journal); if (!value.hasMore) break; if (++pages > 20 || !value.records.length) throw new Error('JOURNAL_LIMIT'); before = value.records[0].event.seq } while (true)
      let events = []; cursor = undefined; pages = 0
      do { const value = await ok(() => api.events(parent, standby, cursor, 200)); events.push(...value.events); cursor = value.nextCursor; if (++pages > 50) throw new Error('EVENT_LIMIT') } while (cursor !== null)
      const sourceDiagnostics = [], textDiagnostics = [], intervals = []
      for (const [index, message] of messages.entries()) {
        const expectedSource = index === 1 ? 'human' : 'parent_agent'
        const accepted = events.filter(row => row.kind === 'message.accepted' && row.data?.messageId === message.messageId && row.data?.source === expectedSource)
        const submitted = events.filter(row => row.kind === 'message.delivery' && row.data?.messageId === message.messageId && row.data?.state === 'submitted' && row.data?.turnId === message.codexTurnId)
        const terminals = events.filter(row => row.kind === 'turn.terminal' && row.turnId === message.codexTurnId && row.threadId === state.record.codexThreadId && row.data?.turnId === message.codexTurnId && row.data?.status === 'completed')
        const outcomes = state.outcomes.filter(row => row.turnId === message.codexTurnId), outcome = outcomes[0]
        sourceDiagnostics.push({ index, messageSha256: await digest(message.messageId), turnSha256: await digest(message.codexTurnId), sourceMatches: message.source === expectedSource, requestMatches: message.requestId === requests[index], queue: message.deliveryMode === 'queue', textMatchesRequested: index === 0 ? message.text.includes(`then reply exactly ${replies[0]}.`) : message.text === `Do not use tools. Reply exactly ${replies[index]}.`, acceptedCount: accepted.length, acceptedEventSeq: accepted.length === 1 ? accepted[0].seq : null, acceptedIdentityBound: accepted.length === 1 && accepted[0].agentId === standby && Number.isSafeInteger(accepted[0].seq), acceptedSeqMatches: accepted.length === 1 && accepted[0].seq === message.enqueuedSeq, initialCreateSequenceSemanticsMatch: index === 0 ? message.enqueuedSeq === 0 && accepted.length === 1 && accepted[0].seq === 1 && events.every(row => row.seq >= accepted[0].seq) : null, enqueuedSeq: message.enqueuedSeq, submittedProjectionCount: submitted.length, completedTerminalCount: terminals.length, outcomeUniqueCompleted: outcomes.length === 1 && outcome.status === 'completed' && !outcome.partial && outcome.errorCode === null })
        const text = typeof outcome?.text === 'string' ? outcome.text : '', expected = replies[index], stripWhitespace = value => value.replace(/\s/gu, '')
        textDiagnostics.push({ index, actualBytes: new TextEncoder().encode(text).length, expectedBytes: new TextEncoder().encode(expected).length, actualSha256: await digest(text), expectedSha256: await digest(expected), trimSha256: await digest(text.trim()), exact: text === expected, trimExact: text.trim() === expected, whitespaceRemovedExact: stripWhitespace(text) === stripWhitespace(expected), expectedIncluded: text.includes(expected), trailingWhitespaceOnly: text.startsWith(expected) && /^\s*$/u.test(text.slice(expected.length)), whitespaceCharacterCount: Array.from(text).filter(char => /\s/u.test(char)).length, nonWhitespaceCharacterCount: Array.from(text).filter(char => !/\s/u.test(char)).length })
        intervals.push({ index, firstSubmittedSeq: submitted.length ? Math.min(...submitted.map(row => row.seq)) : null, terminalSeq: terminals.length === 1 ? terminals[0].seq : null, terminalAt: terminals.length === 1 ? terminals[0].at : null })
      }
      const toolDiagnostics = []
      for (const [name, request, messageIndex] of [['codex_standby_create', requests[0], 0], ['codex_standby_send', requests[2], 2]]) {
        const calls = journal.filter(row => row.type === 'tool/call' && row.data.name === name).map(row => { try { return { row, args: JSON.parse(row.data.arguments) } } catch { return { row, args: null } } }).filter(pair => pair.args?.request_id === request)
        const call = calls.length === 1 ? calls[0] : null
        const results = call ? journal.filter(row => row.type === 'tool/result' && row.data.message.toolCallId === call.row.data.callId && row.sourceEventSeqs?.includes(call.row.seq)) : []
        const result = results.length === 1 ? results[0] : null
        const receipts = (result?.data.message.content ?? []).filter(block => block.type === 'text').map(block => { try { return JSON.parse(block.text) } catch { return null } }).filter(value => value?.accepted === true)
        const receipt = receipts.length === 1 ? receipts[0] : null, message = messages[messageIndex]
        const parentStarts = journal.filter(row => row.type === 'turn/start'), parentEnds = journal.filter(row => row.type === 'turn/end')
        const enclosingTurns = call ? parentStarts.filter(start => parentEnds.some(end => start.data.turn === end.data.turn && start.seq < call.row.seq && result && result.seq < end.seq && end.data.reason?.kind === 'completed')) : []
        toolDiagnostics.push({ name, callCount: calls.length, linkedResultCount: results.length, resultSuccess: !!result && !result.data.message.isError, callSeq: call?.row.seq ?? null, resultSeq: result?.seq ?? null, receiptAcceptedUnique: receipts.length === 1, receiptBound: !!receipt && receipt.agentId === standby && receipt.requestId === request && receipt.messageId === message.messageId && receipt.deliveryState === 'queued' && Number.isSafeInteger(receipt.revision) && receipt.revision > 0 && receipt.revision <= state.record.revision, exactArguments: !!call && (messageIndex === 0 ? call.args.name === `standby-tools-${run}` && call.args.prompt === message.text : call.args.agent_id === standby && call.args.message === message.text && call.args.delivery_mode === 'queue' && call.args.resume_queue === false), enclosingCompletedParentTurnCount: enclosingTurns.length })
      }
      const submittedIntervalsOrdered = intervals.every(row => row.firstSubmittedSeq !== null && row.terminalSeq !== null && row.firstSubmittedSeq < row.terminalSeq) && intervals[0].terminalSeq < intervals[1].firstSubmittedSeq && intervals[1].terminalSeq < intervals[2].firstSubmittedSeq
      const nativeStartStored = events.some(row => row.kind === 'turn.started' || row.kind === 'turn/started')
      const humanAccepted = events.find(row => row.kind === 'message.accepted' && row.data?.messageId === messages[1].messageId), parentAccepted = events.find(row => row.kind === 'message.accepted' && row.data?.messageId === messages[2].messageId)
      const bothAcceptedBeforeInitialTerminal = !!humanAccepted && !!parentAccepted && intervals[0].terminalSeq !== null && humanAccepted.seq < parentAccepted.seq && parentAccepted.seq < intervals[0].terminalSeq
      const firstTurnHash = await digest(turns[0]), threadHash = await digest(state.record.codexThreadId)
      const historicalRunningMatches = historicalObservations.some(row => row.execution === 'running' && row.activeTurnSha256 === firstTurnHash && row.threadSha256 === threadHash)
      evidence.owner = { parentSha256: expectedParentHash, standbySha256: expectedStandbyHash, targetRunSha256: await digest(run), threadSha256: threadHash, presetSha256: await digest(projection.values.agentPreset) }
      evidence.messages = sourceDiagnostics; evidence.text = textDiagnostics; evidence.toolDispatches = toolDiagnostics; evidence.projectedIntervals = intervals
      evidence.coverage = { bothAcceptedBeforeInitialTerminal, historicalRunningMatches, historicalHumanReceiptBound: historicalQueue.humanReceiptMatches === true, historicalParentReceiptBound: historicalQueue.parentReceiptMatches === true, submittedIntervalsOrdered, nativeStartStored, nativeStartAcknowledgementsCovered: false, strictSingleThreadConcurrencyCovered: false, fullUiFlowCovered: false, noArtificialExactTextRequirementInA03: true }
      evidence.a03Requirements = { dualSourceTraceability: sourceDiagnostics.every(row => row.sourceMatches && row.requestMatches && row.queue && row.acceptedIdentityBound && (row.index === 0 ? row.initialCreateSequenceSemanticsMatch : row.acceptedSeqMatches)) && toolDiagnostics.every(row => row.receiptBound && row.exactArguments && row.resultSuccess && row.linkedResultCount === 1) && historicalQueue.humanReceiptMatches === true, acceptedWhileOriginalTurnWorking: bothAcceptedBeforeInitialTerminal && historicalRunningMatches && historicalQueue.bothAcceptedDuringInitialTurn === true, receptionAndCompletionOrder: messages.every(row => Number.isSafeInteger(row.enqueuedSeq)) && messages[0].enqueuedSeq < messages[1].enqueuedSeq && messages[1].enqueuedSeq < messages[2].enqueuedSeq && intervals.every(row => row.terminalSeq !== null) && intervals[0].terminalSeq < intervals[1].terminalSeq && intervals[1].terminalSeq < intervals[2].terminalSeq && sourceDiagnostics.every(row => row.outcomeUniqueCompleted), strictNoConcurrentNativeTurns: false }
      return { pass: true, checks, evidence }
    } catch (caught) { return { pass: false, checks, evidence, failure: { messageSha256: await digest(caught?.message ?? caught) } } }
  }, { parent: input.parent, historicalQueue: historical.evidence.queue, historicalObservations: historical.evidence.stateObservations }))
  report.browserErrors = browserErrors
} catch (caught) { report.failure = { messageSha256: hash(caught?.message ?? caught) } }
finally {
  input = undefined
  if (browser) try { await browser.close() } catch (caught) { report.browserCloseErrorSha256 = hash(caught?.message ?? caught); report.pass = false }
  await writeFile(resolve(directory, `result-product-queue-reconcile-${new Date().toISOString().replace(/[:.]/g, '-')}-${report.runSha256.slice(0, 16)}.json`), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
}
process.exitCode = report.pass ? 0 : 1
