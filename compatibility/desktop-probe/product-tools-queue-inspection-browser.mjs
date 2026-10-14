// Preparation only. stdin from product-tools-queue-inspection.mjs; generated public reads only.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const hash = value => createHash('sha256').update(String(value)).digest('hex')
let raw = ''
for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 16384) throw new Error('Input limit') }
let input
try {
  input = JSON.parse(raw)
  const url = new URL(input.url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !/^[a-f0-9-]{36}$/.test(input.runId) || hash(input.parent) !== '4b99ff40e9214477dd49c6c6af7e68d45aa8d12e88c924ee7b7f19b18ecffd87') throw new Error('Invalid target')
} catch { throw new Error('Expected known-parent authenticated Host input') }
raw = ''
const report = { kind: 'production-tools-queue-inspection-browser', runId: input.runId, at: new Date().toISOString(), readOnly: true, pass: false, passMeaning: 'Diagnostic collection only; no product acceptance upgrade.', cleanup: [] }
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
            const register = () => ctx.plugin({ name: 'standby-queue-read-observer', inject: ['remote', 'remote.codexStandby'], apply(childCtx) {
              globalThis.__standbyQueueReadContext = childCtx
              childCtx.effect(() => () => { if (globalThis.__standbyQueueReadContext === childCtx) delete globalThis.__standbyQueueReadContext }, 'queue read observer')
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
  await page.waitForFunction(() => globalThis.__standbyQueueReadContext?.get('remote')?.codexStandby, undefined, { timeout: 30000 })
  Object.assign(report, await page.evaluate(async ({ parent }) => {
    const api = globalThis.__standbyQueueReadContext.get('remote').codexStandby
    const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)))), byte => byte.toString(16).padStart(2, '0')).join('')
    const checks = []
    const check = (name, pass) => { checks.push({ name, pass: !!pass }); if (!pass) throw new Error(name) }
    const ok = async fn => {
      let timer
      try {
        const result = await Promise.race([Promise.resolve().then(fn), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Read RPC timeout')), 20000) })])
        if (!result?.ok) throw new Error('Read RPC failure')
        return result.value
      } finally { clearTimeout(timer) }
    }
    try {
      const targetRun = '4f255fdb-2a16-4b53-a3bf-0e5be11f1b3e'
      const parentHash = '4b99ff40e9214477dd49c6c6af7e68d45aa8d12e88c924ee7b7f19b18ecffd87'
      const standbyHash = '1c3f01cdc95663bdb1943b3f51151e98b95975a2ed16af29834f985bfef6fa65'
      check('known-parent-exact-hash', await digest(parent) === parentHash)
      let cursor, pages = 0, matches = []
      do {
        const page = await ok(() => api.list(parent, cursor, 200, true))
        for (const row of page.records) if (await digest(row.agentId) === standbyHash) matches.push(row)
        cursor = page.nextCursor
        if (++pages > 20) throw new Error('List page limit')
      } while (cursor !== null)
      check('known-standby-exact-hash-unique', matches.length === 1)
      const standby = matches[0].agentId
      const state = await ok(() => api.status(parent, standby))
      const initial = state.messages[0]
      check('synthetic-first-request-source-agent', initial?.requestId === `model-create-${targetRun}` && initial.source === 'parent_agent' && initial.agentId === standby && state.record.agentId === standby && state.record.parentSessionId === parent && typeof state.record.codexThreadId === 'string' && state.record.codexThreadId.length > 0)
      check('archived-idle-no-active-turn', state.record.lifecycle === 'archived' && ['paused', 'idle'].includes(state.record.execution) && state.record.queuePaused && state.record.activeTurnId === null)
      const nonceMatches = initial.text.match(/STANDBY_TOOLS_[a-f0-9]{32}/g) ?? []
      const inferredNonce = nonceMatches[0]
      check('stored-prompt-nonce-matches-target-run', !!inferredNonce && new Set(nonceMatches).size === 1 && inferredNonce === `STANDBY_TOOLS_${targetRun.replaceAll('-', '')}`)
      const requests = [`model-create-${targetRun}`, `human-queue-${targetRun}`, `model-queue-${targetRun}`]
      const replies = [`${inferredNonce}_DONE`, `${inferredNonce}_HUMAN_QUEUE`, `${inferredNonce}_PARENT_QUEUE`]
      const selected = requests.map(request => state.messages.filter(row => row.requestId === request))
      check('exactly-three-target-messages', state.messages.length === 3 && selected.every(rows => rows.length === 1))
      const messages = selected.map(rows => rows[0])
      const turnIds = messages.map(row => row.codexTurnId)
      const actualDistinctTurns = turnIds.every(id => typeof id === 'string' && id.length > 0) && new Set(turnIds).size === 3
      const indices = turnIds.map(turn => state.outcomes.findIndex(row => row.turnId === turn))
      const messageDiagnostics = []
      for (const [index, message] of messages.entries()) {
        const expectedSource = index === 1 ? 'human' : 'parent_agent'
        messageDiagnostics.push({ index, messageSha256: await digest(message.messageId), turnSha256: message.codexTurnId ? await digest(message.codexTurnId) : null, sourceMatches: message.source === expectedSource, requestMatches: message.requestId === requests[index], modeQueue: message.deliveryMode === 'queue', agentMatches: message.agentId === standby, stateCompleted: message.state === 'completed', textMatchesRequested: index === 0 ? message.text.includes("cat '/Users/mac/d/dsh-subagents/dsh-codex-standby/locale/en.json'") && message.text.includes(`then reply exactly ${replies[index]}.`) : message.text === `Do not use tools. Reply exactly ${replies[index]}.`, enqueuedSeq: message.enqueuedSeq, enqueuedSeqIsInteger: Number.isSafeInteger(message.enqueuedSeq), outcomeIndex: indices[index], outcomeIndexNonnegative: indices[index] >= 0, matchingOutcomeCount: state.outcomes.filter(row => row.turnId === message.codexTurnId).length })
      }
      const outcomeDiagnostics = []
      for (const [outcomeIndex, outcome] of state.outcomes.entries()) {
        const messageIndex = turnIds.indexOf(outcome.turnId)
        const text = typeof outcome.text === 'string' ? outcome.text : ''
        const expected = replies[messageIndex]
        outcomeDiagnostics.push({ outcomeIndex, messageIndex, turnSha256: await digest(outcome.turnId), statusCompleted: outcome.status === 'completed', partialIsFalse: outcome.partial === false, partialFalsy: !outcome.partial, errorCodeIsNull: outcome.errorCode === null, errorCodeAbsent: outcome.errorCode === undefined, errorCodePresent: typeof outcome.errorCode === 'string', errorCodeSha256: typeof outcome.errorCode === 'string' ? await digest(outcome.errorCode) : null, statusSha256: await digest(outcome.status), selectionFinalAnswer: outcome.selection === 'final_answer', selectionLatestNullPhase: outcome.selection === 'latest_null_phase', selectionEmpty: outcome.selection === 'empty', textIsString: typeof outcome.text === 'string', textBytes: new TextEncoder().encode(text).length, textSha256: await digest(text), expectedTextBytes: expected ? new TextEncoder().encode(expected).length : null, exactExpectedText: !!expected && text === expected, trimmedExactExpectedText: !!expected && text.trim() === expected, expectedMarkerIncluded: !!expected && text.includes(expected), expectedExactLineIncluded: !!expected && text.split(/\r?\n/).includes(expected), originalOutcomePredicatePass: messageIndex >= 0 && messages[messageIndex].state === 'completed' && indices[messageIndex] >= 0 && state.outcomes.filter(row => row.turnId === outcome.turnId).length === 1 && outcome.status === 'completed' && !outcome.partial && outcome.errorCode === null && text.trim() === expected })
      }
      let events = []; cursor = undefined; pages = 0
      do {
        const page = await ok(() => api.events(parent, standby, cursor, 200))
        events.push(...page.events); cursor = page.nextCursor
        if (++pages > 50) throw new Error('Event page limit')
      } while (cursor !== null)
      const terminals = turnIds.map(turn => events.filter(event => event.kind === 'turn.terminal' && event.turnId === turn && event.threadId === state.record.codexThreadId && event.data?.turnId === turn && event.data?.status === 'completed'))
      const terminalDiagnostics = terminals.map((rows, index) => ({ messageIndex: index, exactCompletedOneThreadTerminalCount: rows.length, seq: rows.length === 1 ? rows[0].seq : null }))
      const outcomeBound = actualDistinctTurns && indices.every(index => index >= 0) && outcomeDiagnostics.filter(row => row.messageIndex >= 0).length === 3 && outcomeDiagnostics.filter(row => row.messageIndex >= 0).every(row => row.originalOutcomePredicatePass)
      return { pass: true, checks, evidence: { targetRunSha256: await digest(targetRun), parentSha256: parentHash, standbySha256: standbyHash, threadSha256: await digest(state.record.codexThreadId), archived: true, messageCount: state.messages.length, outcomeCount: state.outcomes.length, actualDistinctTurns, distinctTurnCount: new Set(turnIds).size, distinctMessageCount: new Set(messages.map(row => row.messageId)).size, indicesNonnegative: indices.every(index => index >= 0), outcomeIndexOrder: indices.every(index => index >= 0) && indices[0] < indices[1] && indices[1] < indices[2], enqueuedOrder: messages[0].enqueuedSeq < messages[1].enqueuedSeq && messages[1].enqueuedSeq < messages[2].enqueuedSeq, outcomeBound, strictSingleThreadConcurrencyCovered: false, messages: messageDiagnostics, outcomes: outcomeDiagnostics, terminals: terminalDiagnostics } }
    } catch (error) { return { pass: false, checks, failure: { messageSha256: await digest(error?.message ?? error) } } }
  }, { parent: input.parent }))
  report.browserErrors = browserErrors
} catch (error) { report.failure = { messageSha256: hash(error?.message ?? error) } }
finally {
  input = undefined
  if (browser) try { await browser.close() } catch (error) { report.browserCloseErrorSha256 = hash(error?.message ?? error) }
  await writeFile(resolve(dirname(fileURLToPath(import.meta.url)), `result-product-tools-queue-inspection-${new Date().toISOString().replace(/[:.]/g, '-')}-${report.runId}.json`), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
}
process.exitCode = report.pass ? 0 : 1
