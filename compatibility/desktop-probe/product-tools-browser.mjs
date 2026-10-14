// Preparation only. Launched by product-tools.mjs after explicit authorization.
// stdin JSON: authenticated URL plus ephemeral preset identities. Never print it.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const flags = new Set(process.argv.slice(2))
if (flags.has('--help')) {
  console.log('Requires product-tools.mjs stdin JSON. Flags: --headed, --queue (optional A03 attempt). Real fresh parent, copied preset, actual model-dispatched standby and official tools; harmless bounded printf command. No approval automation. Sanitized exclusive evidence only. No live run occurs from syntax checks.')
  process.exit(0)
}
for (const flag of flags) if (!['--headed', '--queue', '--diagnose', '--continue-tools', '--inspect-tools'].includes(flag)) throw new Error('Unsupported runner option')
const hash = value => createHash('sha256').update(String(value)).digest('hex')
let raw = ''
for await (const chunk of process.stdin) {
  raw += chunk
  if (raw.length > 16384) throw new Error('stdin exceeds limit')
}
let input
try {
  input = JSON.parse(raw)
  const url = new URL(input.url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !/^[a-f0-9-]{36}$/.test(input.runId) || !input.sourcePreset || !input.preset) throw new Error('Invalid input')
} catch { throw new Error('Expected authenticated Host input JSON') }
raw = ''
if (flags.has('--diagnose') || flags.has('--continue-tools')) {
  if (!/^result-product-tools-[a-f0-9TZ.-]+\.json$/.test(input.diagnoseEvidence ?? '')) throw new Error('Invalid diagnostic evidence name')
  const prior = JSON.parse(await readFile(resolve(dirname(fileURLToPath(import.meta.url)), input.diagnoseEvidence), 'utf8'))
  if (prior.kind !== 'production-model-tools-browser' || prior.failure?.code !== 'REMOTE_FAILURE' || prior.ids?.standbySha256 !== null || !/^[a-f0-9]{64}$/.test(prior.ids?.parentSha256)) throw new Error('Ineligible diagnostic evidence')
  input.diagnosticParentSha256 = prior.ids.parentSha256
}
if (flags.has('--inspect-tools')) {
  if (!/^result-product-tools-[a-f0-9TZ.-]+\.json$/.test(input.inspectEvidence ?? '')) throw new Error('Invalid inspection evidence')
  const prior = JSON.parse(await readFile(resolve(dirname(fileURLToPath(import.meta.url)), input.inspectEvidence), 'utf8'))
  if (prior.kind !== 'production-model-tools-browser' || !prior.cleanup?.some(row => row.pass) || !/^[a-f0-9]{64}$/.test(prior.ids?.standbySha256)) throw new Error('Ineligible inspection evidence')
  input.inspection = { parentSha256: prior.ids.parentSha256, standbySha256: prior.ids.standbySha256, runId: prior.runId }
}
const report = { kind: 'production-model-tools-browser', runId: input.runId, at: new Date().toISOString(), pass: false, checks: [], browserErrors: [], acceptance: { A01: 'not exercised', A03: 'not exercised', A13: 'not exercised' }, passMeaning: 'Only this invocation’s stated partial scenarios and cleanup; never full A01–A18 acceptance.' }
let browser
try {
  const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
  const { chromium } = require('playwright')
  browser = await chromium.launch({ channel: 'chrome', headless: !flags.has('--headed') })
  const page = await browser.newPage({ locale: 'en-US' })
  page.on('pageerror', error => report.browserErrors.push({ kind: 'pageerror', messageSha256: hash(error.message) }))
  await page.addInitScript(() => {
    let loader
    const wrapped = new WeakSet()
    const factories = new WeakSet()
    const diagnostic = { productionRegistrations: 0, factoryMaterialized: false, applyInvoked: false, childRegistered: false, childApplied: false }
    globalThis.__standbyToolsDiagnostic = diagnostic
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
              ctx.plugin({
                name: 'standby-model-tools-observer',
                inject: ['remote', 'remote.session', 'remote.workspace', 'remote.codexStandby', 'sessions', 'workspaces'],
                apply(childCtx) {
                  diagnostic.childApplied = true
                  globalThis.__standbyToolsContext = childCtx
                  childCtx.effect(() => () => {
                    if (globalThis.__standbyToolsContext === childCtx) delete globalThis.__standbyToolsContext
                  }, 'model-tools observer')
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
  await page.goto(input.url, { waitUntil: 'domcontentloaded', timeout: 30000 })
  input.url = ''
  if (await page.evaluate(() => /unauthori[sz]ed|authentication required|invalid (?:access )?token|未授权|身份验证失败/i.test(document.body?.innerText ?? ''))) throw new Error('AUTHENTICATION_FAILURE_VISIBLE')
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ })
  try { await welcome.waitFor({ state: 'visible', timeout: 4000 }) } catch { /* Previously acknowledged. */ }
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.waitForFunction(() => {
    const ctx = globalThis.__standbyToolsContext
    return ctx && ctx.get('workspaces')?.list.getSnapshot().phase === 'ready'
      && Object.values(ctx.get('sessions')?.list.getSnapshot().byId ?? {}).some(row => (row.retainedBy.mainView ?? 0) > 0)
  }, undefined, { timeout: 30000 })
  report.loader = await page.evaluate(() => globalThis.__standbyToolsDiagnostic)
  Object.assign(report, await page.evaluate(async ({ runId, sourcePreset, preset, exerciseQueue, diagnosticParentSha256, diagnosticParent, continueTools, inspection }) => {
    const ctx = globalThis.__standbyToolsContext, remote = ctx.get('remote'), api = remote.codexStandby
    const checks = [], cleanup = [], evidence = {}, acceptance = { A01: 'incomplete', A03: 'not exercised', A13: 'incomplete' }
    const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)))), byte => byte.toString(16).padStart(2, '0')).join('')
    const error = code => Object.assign(new Error(code), { probeCode: code })
    const check = (name, pass, detail = {}) => { checks.push({ name, pass: !!pass, detail }); if (!pass) throw error('CHECK_FAILED') }
    const pending = new Set()
    let uncertain = false, parent, standby, failure, main, workspace, firstOutcome, queueHuman, queueRequested = false, ownsParent = false, continuationGuardPassed = false
    const ok = async (fn, mutation = false) => {
      const promise = Promise.resolve().then(fn)
      if (mutation) { pending.add(promise); promise.then(() => pending.delete(promise), () => pending.delete(promise)) }
      let timer
      try {
        const value = await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(error('RPC_TIMEOUT')), 20000) })])
        if (!value?.ok) {
          // Treat mutation business errors conservatively; never retry an unknown outcome.
          if (mutation) uncertain = true
          throw error(typeof value?.error?.code === 'string' && /^[A-Za-z][A-Za-z0-9_/.-]{0,95}$/.test(value.error.code) ? value.error.code : 'REMOTE_FAILURE')
        }
        return value.value
      } catch (caught) { if (mutation) uncertain = true; throw caught } finally { clearTimeout(timer) }
    }
    const pause = () => new Promise(resolve => setTimeout(resolve, 250))
    const mainRows = () => Object.values(ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0)
    const nonce = `STANDBY_TOOLS_${runId.replaceAll('-', '')}`
    const officialNonce = `${nonce}_OFFICIAL`
    const createRequest = `model-create-${runId}`, parentQueueRequest = `model-queue-${runId}`
    const snapshot = () => ok(() => api.status(parent, standby))
    const prompt = text => ok(() => remote.session.prompt({ sessionId: parent, requestId: crypto.randomUUID(), content: [{ type: 'text', text }], mode: 'queue' }), true)
    const journal = async () => {
      // This helper is only called for this invocation’s server-minted synthetic parent.
      const baseline = await ok(() => remote.session.projections({ sessionId: parent }))
      let before, events = [], pages = 0
      do {
        const page = await ok(() => remote.session.page({ address: { kind: 'session', sessionId: parent }, throughSeq: baseline.asOfSeq, ...(before === undefined ? {} : { beforeSeq: before }), maxMessages: 200 }))
        events = page.records.map(record => record.event).concat(events)
        if (!page.hasMore) break
        if (++pages > 20 || !page.records.length) throw error('SYNTHETIC_HISTORY_LIMIT')
        before = page.records[0].event.seq
      } while (true)
      return events
    }
    const pair = (events, name, predicate = () => true) => {
      let parsedArguments
      const call = events.find(event => {
        if (event.type !== 'tool/call' || event.data.name !== name) return false
        if (typeof event.data.arguments !== 'string') throw error('INVALID_TOOL_CALL_ARGUMENTS')
        let args
        try { args = JSON.parse(event.data.arguments) } catch { throw error('INVALID_TOOL_CALL_ARGUMENTS') }
        if (args === null || typeof args !== 'object' || Array.isArray(args)) throw error('INVALID_TOOL_CALL_ARGUMENTS')
        if (!predicate(args)) return false
        parsedArguments = args
        return true
      })
      const result = call && events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === call.data.callId && event.sourceEventSeqs?.includes(call.seq))
      return { call, result, arguments: parsedArguments }
    }
    const blocked = state => ['waiting_approval', 'waiting_input', 'paused', 'unavailable', 'recovery_required'].includes(state.record.execution) || state.approvals.some(row => ['pending', 'reply_prepared', 'unknown'].includes(row.state))
    try {
      const mains = mainRows()
      check('one-current-mainView', mains.length === 1)
      main = mains[0].id
      // Read only current selection metadata, never the existing parent’s messages/logs.
      const current = await ok(() => remote.session.projections({ sessionId: main }))
      if (!diagnosticParentSha256) check('copied-source-matches-current-parent-preset', current?.values?.agentPreset === sourcePreset)
      const workspaces = ctx.get('workspaces').list.getSnapshot().items.filter(row => row.sessionIds.includes(main))
      check('current-parent-one-registered-workspace', workspaces.length === 1)
      workspace = workspaces[0].workspaceId
      if (inspection) {
        check('inspection-known-parent', typeof diagnosticParent === 'string' && await digest(diagnosticParent) === inspection.parentSha256)
        parent = diagnosticParent
        const listed = await ok(() => api.list(parent, undefined, 200, true))
        const matches = []
        for (const row of listed.records) if (await digest(row.agentId) === inspection.standbySha256) matches.push(row.agentId)
        check('inspection-known-archived-standby-unique', matches.length === 1 && listed.nextCursor === null)
        standby = matches[0]
        const state = await snapshot()
        check('inspection-idle-archived', state.record.lifecycle === 'archived' && state.record.activeTurnId === null)
        check('inspection-original-create-owned', state.messages[0]?.requestId === `model-create-${inspection.runId}` && state.messages[0]?.source === 'parent_agent' && state.outcomes.length > 0 && state.messages[0]?.codexTurnId === state.outcomes[0].turnId)
        const nonce = `STANDBY_TOOLS_${inspection.runId.replaceAll('-', '')}`
        let cursor, items = [], pages = 0
        do {
          const output = await ok(() => api.output(parent, standby, state.outcomes[0].turnId, cursor, 200))
          items.push(...output.items); cursor = output.nextCursor
          if (++pages > 20) throw error('SYNTHETIC_OUTPUT_LIMIT')
        } while (cursor !== null)
        const commandItems = []
        for (const item of items) commandItems.push({ kind: item.kind, completed: item.completed, itemSha256: await digest(item.itemId), textBytes: new TextEncoder().encode(item.text).length, textSha256: await digest(item.text), observedMarkerNumbers: Array.from({ length: 8 }, (_, index) => index + 1).filter(number => item.text.split(/\r?\n/).includes(`${nonce}_${number}`)), commandMatchesRequested: item.kind === 'commandExecution' && item.details?.command === `i=1; while [ "$i" -le 8 ]; do printf '%s\\n' '${nonce}'"_$i"; sleep 4; i=$((i+1)); done`, hasFirstMarker: item.text.includes(`${nonce}_1`), hasLastMarker: item.text.includes(`${nonce}_8`), exitCode: typeof item.details?.exitCode === 'number' ? item.details.exitCode : null, detailsKeys: Object.keys(item.details ?? {}) })
        const counts = {}, commandEvents = []; cursor = undefined; pages = 0
        do {
          const output = await ok(() => api.events(parent, standby, cursor, 200))
          for (const event of output.events) {
            counts[event.kind] = (counts[event.kind] ?? 0) + 1
            if (['command.output', 'command.started', 'command.completed'].includes(event.kind)) {
              const text = typeof event.data?.delta === 'string' ? event.data.delta : typeof event.data?.text === 'string' ? event.data.text : ''
              commandEvents.push({ kind: event.kind, itemSha256: await digest(event.itemId), bytes: new TextEncoder().encode(text).length, hasFirstMarker: text.includes(`${nonce}_1`), hasLastMarker: text.includes(`${nonce}_8`), deltaSha256: await digest(text), at: event.at })
            }
          }
          cursor = output.nextCursor
          if (++pages > 50) throw error('SYNTHETIC_EVENT_LIMIT')
        } while (cursor !== null)
        return { pass: true, checks, cleanup: [], evidence: { inspection: { readOnly: true, items: commandItems, commandEvents, eventCounts: counts, messages: state.messages.map(row => ({ source: row.source, state: row.state })), outcomes: state.outcomes.map(row => ({ status: row.status })) } }, acceptance }
      }
      if (diagnosticParentSha256) {
        check('diagnostic-existing-parent-unique', typeof diagnosticParent === 'string' && await digest(diagnosticParent) === diagnosticParentSha256, { targetSupplied: typeof diagnosticParent === 'string', distinctFromMain: diagnosticParent !== main, hashMatches: typeof diagnosticParent === 'string' && await digest(diagnosticParent) === diagnosticParentSha256 })
        parent = diagnosticParent
        const baseline = await ok(() => remote.session.projections({ sessionId: parent }))
        check('diagnostic-existing-preset-matches', baseline.values.agentPreset === preset)
        const events = await journal()
        const types = events.reduce((rows, event) => { rows[event.type] = (rows[event.type] ?? 0) + 1; return rows }, {})
        evidence.diagnostic = { readOnly: true, asOfSeq: baseline.asOfSeq, eventCounts: types }
        check('diagnostic-no-prompt-admission', !events.some(event => ['agent/inbox/spliced', 'user/message', 'turn/start', 'tool/call', 'request/header'].includes(event.type)))
        const listed = await ok(() => api.list(parent, undefined, 200, true))
        check('diagnostic-no-standby-created', listed.records.length === 0 && listed.nextCursor === null)
        const catalog = await ok(() => remote.session.modelCatalog())
        evidence.diagnostic.defaultModelPresent = catalog.default != null
        if (!continueTools) return { pass: true, checks, cleanup: [], evidence, acceptance, diagnostic: true, ids: { parentSha256: diagnosticParentSha256 } }
        continuationGuardPassed = true
        evidence.continuation = { priorAdmissionAbsent: true, parentReused: true, standbyCreateReplayed: false }
      } else {
        const created = await ok(() => remote.session.create({ workspaceId: workspace, agentPreset: preset }), true)
        parent = created.sessionId
        ownsParent = true
        check('fresh-synthetic-parent-uses-new-preset', typeof parent === 'string' && parent !== main && created.agentPreset === preset)
      }
      const initial = await ok(() => api.list(parent, undefined, 200, true))
      check('fresh-parent-standby-list-empty', initial.records.length === 0 && initial.nextCursor === null)
      // Read only the checked public plugin metadata, then emit eight exact progress lines.
      // The initial delay changes stream timing conditions; historical loss remains unresolved.
      const publicMetadataPath = '/Users/mac/d/dsh-subagents/dsh-codex-standby/locale/en.json'
      const command = `sleep 2; cat '${publicMetadataPath}'; printf '\\n'; i=1; while [ "$i" -le 8 ]; do printf '%s\\n' '${nonce}'"_$i"; sleep 4; i=$((i+1)); done`
      const task = `Use the command tool once to execute this exact harmless bounded shell command: ${command}\nRead only ${publicMetadataPath}, the public plugin metadata. Verify meta.title is Codex standby and meta.description is Persistent Codex collaboration, direct follow-up and human approvals. Do not read other files, write files, use network, or disclose environment values. Let the command finish; then reply exactly ${nonce}_DONE. If native approval is required, wait for the human; do not bypass it.`
      await prompt(`This is an authorized synthetic compatibility check. First call codex_standby_create exactly once with request_id ${createRequest}, name standby-tools-${runId}, and this exact prompt:\n${task}\nAfter its receipt, immediately call subagent_codex in foreground with description 'Official Codex reply check', run_in_background false, and prompt 'Do not use any tools, commands, files, network, or environment reads. Reply exactly ${officialNonce}.' Do not override provider, model, or agentOptions. Then finish your parent reply without polling. Do not call other tools or repeat creation. Both tools must execute through the normal tool dispatch.`)
      const until = Date.now() + 240000
      const humanQueueRequest = `human-queue-${runId}`
      const humanQueueText = `Do not use tools. Reply exactly ${nonce}_HUMAN_QUEUE.`
      const parentQueueText = `Do not use tools. Reply exactly ${nonce}_PARENT_QUEUE.`
      const stateObservations = []
      evidence.coverage = { fullA01UiFlow: false, fullA03UiFlow: false, strictSingleThreadConcurrency: false, nativeExecutionOverlap: false, fullA13Coexistence: false }
      let events = [], state, createPair, officialPair
      while (Date.now() < until) {
        const listed = await ok(() => api.list(parent, undefined, 200, true))
        if (listed.nextCursor !== null || listed.records.length > 1) throw error('UNEXPECTED_SYNTHETIC_STANDBY_COUNT')
        if (listed.records.length === 1) {
          standby = listed.records[0].agentId
          state = await snapshot()
          const observedAt = new Date().toISOString()
          stateObservations.push({ observedAt, activeTurnSha256: state.record.activeTurnId ? await digest(state.record.activeTurnId) : null, threadSha256: state.record.codexThreadId ? await digest(state.record.codexThreadId) : null, execution: state.record.execution, messages: await Promise.all(state.messages.map(async row => ({ messageSha256: await digest(row.messageId), turnSha256: row.codexTurnId ? await digest(row.codexTurnId) : null, state: row.state }))), outcomes: await Promise.all(state.outcomes.map(async row => ({ turnSha256: await digest(row.turnId), status: row.status }))) })
          evidence.stateObservations = stateObservations
          if (blocked(state)) throw error('HUMAN_ACTION_REQUIRED')
          if (exerciseQueue && !queueRequested && state.record.execution === 'running' && state.record.activeTurnId) {
            queueRequested = true
            firstOutcome = state.record.activeTurnId
            queueHuman = await ok(() => api.send(parent, standby, humanQueueRequest, humanQueueText, 'queue', false), true)
            await prompt(`Call codex_standby_send exactly once with agent_id ${standby}, request_id ${parentQueueRequest}, delivery_mode queue, resume_queue false, message '${parentQueueText}' Then finish. No other tools.`)
          }
        }
        events = await journal()
        createPair = pair(events, 'codex_standby_create', args => args?.request_id === createRequest)
        officialPair = pair(events, 'subagent_codex', args => args?.prompt?.includes(officialNonce))
        if (state && createPair.result && officialPair.result && state.record.execution === 'idle' && state.record.activeTurnId === null && events.filter(event => event.type === 'turn/end').length >= (queueRequested ? 2 : 1) && state.messages.every(row => row.state === 'completed')) break
        await pause()
      }
      check('real-model-tool-create-dispatch-and-linked-result', !!createPair?.result && !createPair.result.data.message.isError)
      check('only-requested-production-tools-called', events.filter(event => event.type === 'tool/call').every(event => ['codex_standby_create', 'subagent_codex', ...(queueRequested ? ['codex_standby_send'] : [])].includes(event.data.name)) && events.filter(event => event.type === 'tool/call' && event.data.name === 'codex_standby_create').length === 1 && events.filter(event => event.type === 'tool/call' && event.data.name === 'subagent_codex').length === 1)
      check('synthetic-parent-turns-terminal', events.filter(event => event.type === 'turn/start').every(start => events.some(end => end.type === 'turn/end' && end.data.turn === start.data.turn)))
      check('real-official-tool-dispatch-and-linked-result', !!officialPair?.result && !officialPair.result.data.message.isError)
      const receiptFrom = result => {
        const values = (result?.data.message.content ?? []).filter(block => block.type === 'text').map(block => { try { return JSON.parse(block.text) } catch { return null } }).filter(value => value && typeof value === 'object' && !Array.isArray(value) && value.accepted === true)
        return values.length === 1 ? values[0] : null
      }
      const receiptMatches = (receipt, message, requestId) => !!message && receipt?.accepted === true && receipt.agentId === standby && receipt.requestId === requestId && receipt.messageId === message.messageId && receipt.deliveryState === 'queued' && Number.isSafeInteger(receipt.revision) && receipt.revision > 0 && receipt.revision <= state.record.revision
      const initialMessage = state?.messages[0]
      const initialOutcome = state?.outcomes.find(row => row.turnId === initialMessage?.codexTurnId)
      const createReceipt = receiptFrom(createPair.result)
      check('model-create-receipt-matches-generated-remote-record', receiptMatches(createReceipt, initialMessage, createRequest) && createPair.arguments.name === `standby-tools-${runId}` && createPair.arguments.prompt === task)
      check('official-foreground-no-route-overrides', officialPair.arguments.run_in_background === false && !['provider', 'model', 'agentOptions', 'reasoning_effort'].some(key => key in officialPair.arguments))
      check('official-no-tools-reply-returned-to-parent', officialPair.result.data.message.content?.some(block => block.type === 'text' && block.text.trim() === officialNonce))
      check('standby-initial-message-parent-agent-source', initialMessage?.source === 'parent_agent' && initialMessage.agentId === standby && initialMessage.requestId === createRequest && initialMessage.deliveryMode === 'queue' && initialMessage.text === task)
      check('standby-real-thread-completed-initial-turn', !!state.record.codexThreadId && typeof initialMessage.codexTurnId === 'string' && initialMessage.codexTurnId.length > 0 && initialMessage.state === 'completed' && initialOutcome?.status === 'completed' && !initialOutcome.partial && initialOutcome.errorCode === null && initialOutcome.text.trim() === `${nonce}_DONE`)
      check('standby-idle-all-queued-messages-completed', state.record.execution === 'idle' && state.record.activeTurnId === null && state.messages.every(row => row.state === 'completed'))
      let outputCursor, items = [], outputPages = 0
      do {
        const output = await ok(() => api.output(parent, standby, initialMessage.codexTurnId, outputCursor, 200))
        items.push(...output.items)
        outputCursor = output.nextCursor
        if (++outputPages > 20) throw error('SYNTHETIC_OUTPUT_LIMIT')
      } while (outputCursor !== null)
      const expectedLines = Array.from({ length: 8 }, (_, index) => `${nonce}_${index + 1}`)
      const commandCandidates = items.filter(item => item.kind === 'commandExecution' && item.turnId === initialMessage.codexTurnId)
      const commandItem = commandCandidates.find(item => item.completed && item.details?.exitCode === 0 && expectedLines.every(line => item.text.split(/\r?\n/).includes(line))) ?? commandCandidates[0]
      const observedLines = (commandItem?.text ?? '').split(/\r?\n/).filter(line => new RegExp(`^${nonce}_[0-9]+$`).test(line))
      const exactProgressLines = observedLines.length === 8 && observedLines.every((line, index) => line === expectedLines[index])
      const publicMetadataRead = (commandItem?.text ?? '').split(/\r?\n/).some(line => { try { const metadata = JSON.parse(line); return metadata?.meta?.title === 'Codex standby' && metadata.meta.description === 'Persistent Codex collaboration, direct follow-up and human approvals' } catch { return false } })
      let cursor, standbyEvents = [], eventPages = 0
      do {
        const page = await ok(() => api.events(parent, standby, cursor, 200))
        standbyEvents.push(...page.events); cursor = page.nextCursor
        if (++eventPages > 50) throw error('SYNTHETIC_EVENT_LIMIT')
      } while (cursor !== null)
      const commandStart = standbyEvents.find(event => event.kind === 'command.started' && event.turnId === initialMessage.codexTurnId && event.itemId === commandItem?.itemId)
      const commandEnd = standbyEvents.find(event => event.kind === 'command.completed' && event.turnId === initialMessage.codexTurnId && event.itemId === commandItem?.itemId)
      const dispatchDuringCommand = !!commandStart && !!commandEnd && commandStart.seq < commandEnd.seq && officialPair.call.time >= Date.parse(commandStart.at) && officialPair.call.time < Date.parse(commandEnd.at)
      evidence.dispatches = [createPair, officialPair].map(({ call, result }) => ({ name: call.data.name, callSeq: call.seq, resultSeq: result.seq, callAt: call.time, resultAt: result.time, linked: true }))
      evidence.command = { itemSha256: commandItem ? await digest(commandItem.itemId) : null, startedAt: commandStart?.at ?? null, completedAt: commandEnd?.at ?? null, exitCode: typeof commandItem?.details?.exitCode === 'number' ? commandItem.details.exitCode : null, observedProgressLines: observedLines.length, exactProgressLines, publicMetadataRead, initialStdoutDelaySeconds: 2, historicalMissingFirstLineCauseResolved: false }
      // A public dispatch timestamp cannot establish when the native official process ran.
      evidence.officialDispatchDuringStandbyCommand = dispatchDuringCommand
      evidence.nativeExecutionOverlapObserved = false
      acceptance.A13 = 'partial only: both real model tool dispatches returned successfully; native execution overlap and full coexistence scenario unverified, provider invariance separately checked by Host wrapper'
      if (exerciseQueue) {
        const initialTurnSha256 = await digest(initialMessage.codexTurnId)
        const threadSha256 = await digest(state.record.codexThreadId)
        const queuePair = pair(events, 'codex_standby_send', args => args?.request_id === parentQueueRequest)
        const queueReceipt = receiptFrom(queuePair.result)
        const humanRows = state.messages.filter(row => row.messageId === queueHuman?.messageId && row.requestId === humanQueueRequest)
        const parentRows = state.messages.filter(row => row.requestId === parentQueueRequest)
        const humanMessage = humanRows.length === 1 ? humanRows[0] : null
        const parentMessage = parentRows.length === 1 ? parentRows[0] : null
        const humanReceiptMatches = receiptMatches(queueHuman, humanMessage, humanQueueRequest) && humanMessage.source === 'human' && humanMessage.agentId === standby && humanMessage.deliveryMode === 'queue' && humanMessage.text === humanQueueText
        const parentReceiptMatches = receiptMatches(queueReceipt, parentMessage, parentQueueRequest) && parentMessage.source === 'parent_agent' && parentMessage.agentId === standby && parentMessage.deliveryMode === 'queue' && parentMessage.text === parentQueueText
        const parentArgsMatch = queuePair.arguments?.agent_id === standby && queuePair.arguments.request_id === parentQueueRequest && queuePair.arguments.message === parentQueueText && queuePair.arguments.delivery_mode === 'queue' && queuePair.arguments.resume_queue === false
        const parentDispatchLinked = !!queuePair.result && !queuePair.result.data.message.isError && events.filter(event => event.type === 'tool/call' && event.data.name === 'codex_standby_send').length === 1
        const turnIds = [initialMessage.codexTurnId, humanMessage?.codexTurnId, parentMessage?.codexTurnId]
        const distinctTurns = state.messages.length === 3 && turnIds.every(id => typeof id === 'string' && id.length > 0) && new Set(turnIds).size === 3 && new Set([initialMessage.messageId, humanMessage?.messageId, parentMessage?.messageId]).size === 3
        const indices = turnIds.map(turnId => state.outcomes.findIndex(row => row.turnId === turnId))
        const outcomeBound = distinctTurns && [initialMessage, humanMessage, parentMessage].every((message, index) => {
          const outcome = state.outcomes[indices[index]]
          return message.state === 'completed' && indices[index] >= 0 && state.outcomes.filter(row => row.turnId === message.codexTurnId).length === 1 && outcome?.status === 'completed' && !outcome.partial && outcome.errorCode === null && outcome.text.trim() === [`${nonce}_DONE`, `${nonce}_HUMAN_QUEUE`, `${nonce}_PARENT_QUEUE`][index]
        })
        const terminals = turnIds.map(turnId => standbyEvents.filter(event => event.kind === 'turn.terminal' && event.turnId === turnId && event.data?.status === 'completed' && event.data?.turnId === turnId && event.threadId === state.record.codexThreadId))
        const terminalBound = distinctTurns && terminals.every(rows => rows.length === 1)
        const ordered = !!humanMessage && !!parentMessage && indices.every(index => index >= 0) && indices[0] < indices[1] && indices[1] < indices[2] && Number.isSafeInteger(humanMessage.enqueuedSeq) && Number.isSafeInteger(parentMessage.enqueuedSeq) && initialMessage.enqueuedSeq < humanMessage.enqueuedSeq && humanMessage.enqueuedSeq < parentMessage.enqueuedSeq && terminalBound && terminals[0][0].seq < terminals[1][0].seq && terminals[1][0].seq < terminals[2][0].seq
        const acceptedEvent = message => standbyEvents.find(event => event.kind === 'message.accepted' && event.data?.messageId === message?.messageId && event.data?.source === message?.source)
        const humanAccepted = acceptedEvent(humanMessage), parentAccepted = acceptedEvent(parentMessage)
        const initialTerminal = terminalBound ? terminals[0][0] : null
        const runningObservation = firstOutcome === initialMessage.codexTurnId && stateObservations.some(row => row.execution === 'running' && row.activeTurnSha256 === initialTurnSha256 && row.threadSha256 === threadSha256 && Date.parse(row.observedAt) <= Date.parse(humanMessage?.createdAt))
        const queuedInActiveTurn = queueRequested && runningObservation && !!humanAccepted && !!parentAccepted && !!initialTerminal && humanAccepted.seq === humanMessage.enqueuedSeq && parentAccepted.seq === parentMessage.enqueuedSeq && humanAccepted.seq < parentAccepted.seq && parentAccepted.seq < initialTerminal.seq && Date.parse(humanMessage.createdAt) < Date.parse(initialTerminal.at) && Date.parse(parentMessage.createdAt) < Date.parse(initialTerminal.at)
        const passed = humanReceiptMatches && parentReceiptMatches && parentArgsMatch && parentDispatchLinked && outcomeBound && ordered && queuedInActiveTurn
        evidence.queue = { requested: queueRequested, humanReceiptAccepted: queueHuman?.accepted === true, humanReceiptMatches: !!humanReceiptMatches, parentReceiptMatches: !!parentReceiptMatches, parentArgsMatch, parentDispatchLinked, actualDistinctTurns: !!distinctTurns, outcomeBound: !!outcomeBound, terminalEventsBoundToOneThread: !!terminalBound, runningStateObservedBeforeQueue: !!runningObservation, bothAcceptedDuringInitialTurn: !!queuedInActiveTurn, chronologicalDelivery: !!ordered, observedPass: !!passed, strictSingleThreadConcurrencyCovered: false, fullUiFlowCovered: false }
        if (queuePair.call && queuePair.result) evidence.dispatches.push({ name: queuePair.call.data.name, callSeq: queuePair.call.seq, resultSeq: queuePair.result.seq, callAt: queuePair.call.time, resultAt: queuePair.result.time, linked: true })
        acceptance.A03 = passed ? 'partial passed: bound human and parent queue receipts, exact parent send arguments, three distinct completed turns and ordered terminal replies; snapshots observe one thread, strict concurrency and full UI flow unverified' : 'incomplete: queue receipt, active-turn admission, or bound chronological replies not fully observed; strict concurrency and full UI flow unverified'
      }
      check('standby-real-command-result-with-eight-progress-lines', !!commandItem?.completed && !commandItem.truncated && commandItem.details?.exitCode === 0 && exactProgressLines, { observedProgressLines: observedLines.length, exactProgressLines })
      check('standby-read-public-project-metadata', publicMetadataRead)
      acceptance.A01 = 'partial passed: genuine model create call/result, persistent thread, public project metadata read, eight exact progress lines, completed bounded command and bound answer; full UI initiation scenario untested'
      check('current-mainView-unchanged', mainRows().length === 1 && mainRows()[0].id === main)
    } catch (caught) { failure = { code: caught?.probeCode ?? 'BROWSER_EVALUATION_FAILED', messageSha256: await digest(caught?.message ?? caught) } }
    finally {
      if (inspection) { /* Output inspection never mutates any resource. */ }
      else if (diagnosticParentSha256 && !continueTools) { /* Diagnostic mode performs no mutation or cleanup. */ }
      else if (continueTools && !continuationGuardPassed) cleanup.push({ action: 'cleanup', pass: true, code: 'CONTINUATION_GUARD_FAILED_NO_MUTATION' })
      else if (pending.size || uncertain) cleanup.push({ action: 'cleanup', pass: false, code: 'UNCERTAIN_MUTATION_CLEANUP_SKIPPED' })
      else if (parent) {
        try {
          // No approval response, restart, resend, or forced reconciliation.
          const finalJournal = await journal()
          if (finalJournal.filter(event => event.type === 'turn/start').some(start => !finalJournal.some(end => end.type === 'turn/end' && end.data.turn === start.data.turn))) throw error('SYNTHETIC_PARENT_STILL_ACTIVE')
          const listed = await ok(() => api.list(parent, undefined, 200, true))
          if (listed.nextCursor !== null) throw error('SYNTHETIC_RESOURCE_LIMIT')
          for (const record of listed.records) {
            if (record.lifecycle === 'archived') continue
            const owned = await ok(() => api.status(parent, record.agentId))
            if (owned.messages[0]?.requestId !== createRequest || owned.messages[0]?.source !== 'parent_agent') throw error('CLEANUP_RESOURCE_NOT_OWNED')
            const state = await ok(() => api.status(parent, record.agentId))
            if (blocked(state) || state.record.activeTurnId !== null || state.messages.some(row => row.state !== 'completed')) throw error('CLEANUP_REQUIRES_HUMAN_ACTION')
            await ok(() => api.archive(parent, record.agentId, `cleanup-archive-${runId}`), true)
            const archived = await ok(() => api.status(parent, record.agentId))
            if (archived.record.lifecycle !== 'archived') throw error('ARCHIVE_UNCONFIRMED')
          }
          if (!ownsParent || mainRows().some(row => row.id === parent)) cleanup.push({ action: 'synthetic-standbys-archive-current-parent-retained', pass: true })
          else {
            const archived = await ok(() => remote.workspace.archiveSession({ sessionId: parent }), true)
            cleanup.push({ action: 'synthetic-resources-archive', pass: archived.archivedSessionIds.includes(parent) })
          }
        } catch (caught) { cleanup.push({ action: 'synthetic-resources-archive', pass: false, code: caught?.probeCode ?? 'CLEANUP_FAILED' }) }
      }
    }
    return { pass: !failure && checks.length > 0 && cleanup.every(row => row.pass), checks, cleanup, evidence, acceptance, failure, ids: { parentSha256: parent ? await digest(parent) : null, standbySha256: standby ? await digest(standby) : null, presetSha256: await digest(preset), sourcePresetSha256: await digest(sourcePreset), workspaceSha256: workspace ? await digest(workspace) : null } }
  }, { runId: input.runId, sourcePreset: input.sourcePreset, preset: input.preset, exerciseQueue: flags.has('--queue'), diagnosticParentSha256: input.diagnosticParentSha256, diagnosticParent: input.diagnosticParent, continueTools: flags.has('--continue-tools'), inspection: input.inspection }))
} catch (error) { report.failure = { code: 'BROWSER_RUN_FAILED', messageSha256: hash(error?.message ?? error) } }
finally {
  input = undefined
  if (browser) try { await browser.close() } catch (error) { report.browserCloseErrorSha256 = hash(error?.message ?? error) }
  const resultFile = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-tools-${new Date().toISOString().replace(/[:.]/g, '-')}-${report.runId}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: report.kind, runId: report.runId, pass: report.pass, checks: report.checks.length, resultFile }))
  process.exitCode = report.pass ? 0 : 1
}
