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
  runId: '0b134e75-5f6c-47ea-b04d-407754447ae2',
  parent: '0415488a15e92774b79fb5694a60f49e832a329342d53b366a87145b856cd310',
  standby: '76463a7a81ec5765ce7ee70ed9c32e5712c866da1d7982d8b0f50dee96bfdabe',
  workspace: 'ccd61da19104185fe6d0717d1690921cc36f7be78d03ddefd0f69f9badb1b072',
  thread: '152bfe340371bbd2a793768a8a7e811ca024e74fde4acb8a12b88c1a3d3d94de',
  turn: '0cdb98a9992ca936b04133571a8005c4f5ca3bb72658f049bbfb9be25c3213dc',
  message: '167891b7fc9ebc3ff7945387b3c1ab343f2b7ed19c12e76947da1ee3a43553e1',
  prompt: '8a5269b461bdd727f53ec6a54a977a2d6d161fca1e15d2e11267f0e1e3b4bcb3',
  command: 'e8a61032c1300934f35a07a1b340dab9999d58caf19f1e4e9125f78c229ffe26',
}
const prefix = `STANDBY_PROGRESS_${expected.runId.replaceAll('-', '')}`
const name = `standby-ui-progress-${expected.runId}`
const command = Array.from({ length: 8 }, (_, i) => `printf '${prefix}_${i + 1}\\n'${i < 7 ? '; sleep 3' : ''}`).join('; ')
const runId = randomUUID(), started = Date.now()
const report = { kind: 'production-ui-progress-read-only-reconcile', runId, pass: false, mode: 'read-only', historicalRunId: expected.runId, noDomainWrites: true, coverage: 'Saved-state inspection only; does not retroactively pass reopen/refresh or native approval', hostModuleSha256: hostFlag.split('=')[1], browserModuleSha256: hash(await readFile(fileURLToPath(import.meta.url))), argvFlags: { readOnly: flags.includes('--read-only'), progress: flags.includes('--progress') }, reads: [] }
let browser, page, timer, raw = ''
function observe() {
  let loader
  const seen = new WeakSet(), factories = new WeakSet()
  globalThis.__standbyReadOnlyScene = { ctx: null, mounted: false }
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
              globalThis.__standbyReadOnlyScene = { ctx: panelCtx, mounted: true }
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
  await page.waitForFunction(() => globalThis.__standbyReadOnlyScene?.mounted)
  // No openSession, main selection requirement, panel action, create/send/reconcile/archive.
  const selected = await page.evaluate(() => Object.values(globalThis.__standbyReadOnlyScene.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0).map(row => row.id))
  report.mainViewSha256 = selected.map(hash)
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
    const literalMarkers = promptLiteral ? safeMarkers(promptLiteral) : []
    const safeSyntheticText = /^(?:STANDBY_PROGRESS_[a-zA-Z0-9_-]{1,80}(?:\r?\n|\\n|\s*))*$/.test(item.text) && item.text.length <= 2048
    const safeNativeCommand = native !== null && native.length <= 4096 && /^(?:printf\s+'STANDBY_PROGRESS_[a-zA-Z0-9_-]{1,80}(?:\\+n|\n)'(?:;\s*sleep\s+3)?(?:;\s*)?){8}$/.test(native)
    return { kind: item.kind, turnSha256: hash(item.turnId), completed: item.completed, truncated: item.truncated, textSha256: hash(item.text), commandSha256: native ? hash(native) : null, exitCode: typeof item.details?.exitCode === 'number' ? item.details.exitCode : null, exactCommand: native === command && hash(command) === expected.command, exactPromptLiteralCommand: native !== null && native === promptLiteral, exactEightLines: JSON.stringify(item.text.trimEnd().split(/\r?\n/)) === JSON.stringify(Array.from({ length: 8 }, (_, i) => `${prefix}_${i + 1}`)), syntheticDiagnostics: item.kind === 'commandExecution' ? { nativeCommandLength: native?.length ?? null, textLength: item.text.length, nativeExpectedPrefixPresent: native?.includes(prefix) ?? false, textExpectedPrefixPresent: item.text.includes(prefix), nativeKnownMarkers: nativeMarkers, outputKnownMarkers: markers, literalKnownMarkers: literalMarkers, safeSyntheticOutput: safeSyntheticText ? item.text : null, safeSyntheticNativeCommand: safeNativeCommand ? native : null, printfCount: native?.match(/\bprintf\b/g)?.length ?? 0, boundedSleep3Count: native?.match(/\bsleep\s+3\b/g)?.length ?? 0, backslashNCount: native?.match(/\\n/g)?.length ?? 0, doubleBackslashNCount: native?.match(/\\\\n/g)?.length ?? 0, actualNewlineCount: native?.match(/\n/g)?.length ?? 0 } : null }
  })
  report.events = events.map(event => ({ seq: event.seq, kind: event.kind, turnSha256: hash(event.turnId), eventIdSha256: hash(event.eventId), dataSha256: hash(JSON.stringify(event.data)), containsFirstProgressLine: event.kind === 'command.output' && JSON.stringify(event.data).includes(`${prefix}_1`) }))
  report.pass = true // Inspection succeeded; this is never original A05 acceptance.
} catch (error) { report.failure = { messageSha256: hash(error?.message ?? error) } }
finally {
  clearTimeout(timer)
  if (browser) { try { await browser.close() } catch {} }
  report.durationMs = Date.now() - started
  const resultFile = resolve(dirname(fileURLToPath(import.meta.url)), `result-product-ui-progress-reconcile-${runId}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: report.kind, runId, pass: report.pass, resultFile }))
  process.exitCode = report.pass ? 0 : 1
}
