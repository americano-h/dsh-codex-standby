// Preparation only: read the retained synthetic scene, never create/send/approve/archive.
import { createRequire } from 'node:module'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const hash = value => createHash('sha256').update(value).digest('hex')
const directory = dirname(fileURLToPath(import.meta.url))
const expected = { main: '33973ac86dfa9a5573c8c1c7f264808a6c3faabba5f94d16e5eb28e2f9fbf91d', parent: 'fca04796915ba05b61c8526030af80c25c45248a17f24967878424540919d978', standby: '9c350d6269a80ce84d22c066ff472d2f1542c9b1b5c37e9776c6ce017afe58a2' }
const flags = process.argv.slice((process.argv[1] ?? '').startsWith('--') ? 1 : 2).filter(x => x !== '--')
if (flags.length !== 4 || flags.filter(x => /^--host-module-sha256=[a-f0-9]{64}$/.test(x)).length !== 1 || !Object.entries(expected).every(([key, value]) => flags.includes(`--expected-${key}-sha256=${value}`))) throw Error('Reviewed ownership and host hashes required')
const receiptFile = resolve(directory, 'result-product-ui-action-2026-10-11T08-07-42-756Z-b2d620eb-78aa-4d0f-9e42-c7306d46ce58.json')
const receiptBytes = await readFile(receiptFile)
if (hash(receiptBytes) !== '61e8063880dc4f42dec31db611e492d3f7eee2ef3682f26066c071965b621be3') throw Error('Frozen first receipt changed')
const original = JSON.parse(receiptBytes), nonce = original.runId, prefix = `STANDBY_ACTION_${nonce.replaceAll('-', '')}`, name = `UI action ${nonce.slice(0, 8)}`
const filePath = '/Users/mac/d/dsh-subagents/dsh-codex-standby/package.json', firstThree = '{\n  "name": "dsh-codex-standby",\n  "version": "0.3.0-dev.1",'
const command = `sleep 3; sed -n '1,3p' '${filePath}'; printf '${prefix}_BEGIN\\n'; sleep 20; printf '${prefix}_END\\n'`
const prompt = `Read only the first three lines of the public project package file by running exactly this one literal command using your real execution tool once. Do not run additional commands, use other tools, modify files, read authentication/config/environment/private files, or approve anything. Preserve the two bounded sleeps. Command: ${command}. After this single command completes, reply exactly ${prefix}_OLD, unless the human sends an immediate supplement replacing that final answer. If approval is needed leave it pending for a human; do not retry.`
const single = `'${command.replaceAll("'", "'\\''")}'`, double = `"${command.replace(/[\\"$`]/g, value => `\\${value}`)}"`
const forms = [command, ...['/bin/sh', '/bin/bash', '/bin/zsh'].flatMap(shell => [`${shell} -lc ${single}`, `${shell} -lc ${double}`])]
const { chromium } = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))('playwright')
const runId = randomUUID(), started = Date.now(), report = { kind: 'production-ui-action-readonly-ready', runId, pass: false, passMeaning: 'diagnostic run completed; A01 requires public and DOM evidence', phase: 'initializing', originalRunId: nonce, originalReceiptSha256: hash(receiptBytes), browserModuleSha256: hash(await readFile(fileURLToPath(import.meta.url))), hostModuleSha256: flags.find(x => x.startsWith('--host-module-sha256=')).split('=')[1], checks: [], browserErrors: [], noDomainWrites: true, A04: 'not exercised; no supplement sent' }
let browser, page, raw = '', previous, ownParent, ownStandby, emergency
const fail = code => Object.assign(Error(code), { probeCode: code })
const check = (name, pass) => { report.checks.push({ name, pass: !!pass }); if (!pass) throw fail('CHECK_FAILED') }
const budget = () => Math.max(1, Math.min(10000, started + 60000 - Date.now()))
async function waitRead(fn, predicate) { for (;;) { if (Date.now() >= started + 60000) throw fail('TOTAL_DEADLINE'); const value = await fn(); if (predicate(value)) return value; await page.waitForTimeout(200) } }
function observeProduction({ allowed }) {
  globalThis.__standbyActionWriteAuthorization = allowed
  let loader
  const seen = new WeakSet(), factories = new WeakSet()
  const state = { root: false, child: false, pluginRestored: false, uncertain: false, pending: 0, guardParent: null, forbidWrites: globalThis.__standbyActionWriteAuthorization !== true }
  globalThis.__standbyUiAction = state
  const install = ctx => {
    state.ctx = ctx
    // Real lifecycle-managed child with explicitly declared generated namespaces.
    ctx.plugin({
      name: 'standby-ui-action-operations-observer',
      inject: ['remote', 'remote.session', 'remote.workspace', 'sessions'],
      apply(operationsCtx) {
        state.operationsCtx = operationsCtx
        // Refresh recreates this child; retain only the generated public closure.
        const workspace = operationsCtx.get('remote').workspace
        state.archiveParentCall = workspace.archiveSession.bind(workspace)
        operationsCtx.effect(() => () => { if (state.operationsCtx === operationsCtx) delete state.operationsCtx }, 'UI action operations observer')
      },
    })
    state.parentCreate = { path: 'remote.session.create', stage: 'not-resolved', invocationAttempted: false, receiptReceived: false }
    state.preflight = []
  }
  const wrap = value => {
    if (!value || seen.has(value)) return value
    seen.add(value)
    let originalLoad = value.load
    const load = function (registration) {
      if (registration.id !== 'dsh-codex-standby/client' || factories.has(registration.factory)) return originalLoad.call(this, registration)
      const factory = registration.factory
      const observedFactory = function (require) {
        const exports = factory(require), originalApply = exports.apply
        if (typeof originalApply !== 'function') return exports
        const descriptors = Object.getOwnPropertyDescriptors(exports)
        descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...args) {
          state.root = true
          const originalPlugin = ctx.plugin, originalDescriptor = Object.getOwnPropertyDescriptor(ctx, 'plugin')
          let restored = false
          const restore = () => { if (restored) return; restored = true; if (originalDescriptor) Object.defineProperty(ctx, 'plugin', originalDescriptor); else delete ctx.plugin; state.pluginRestored = true }
          Object.defineProperty(ctx, 'plugin', { configurable: true, writable: true, enumerable: originalDescriptor?.enumerable ?? false, value(child, ...pluginArgs) {
            const expected = ['slots', 'layout', 'sessions', 'remote', 'remote.codexStandby']
            if (!child || typeof child.apply !== 'function' || !Array.isArray(child.inject) || child.inject.length !== expected.length || !expected.every(key => child.inject.includes(key))) return originalPlugin.call(ctx, child, ...pluginArgs)
            const childApply = child.apply, childDescriptors = Object.getOwnPropertyDescriptors(child)
            childDescriptors.apply = { configurable: true, writable: true, enumerable: true, value(panelCtx, ...childArgs) { state.child = true; install(panelCtx); return childApply.call(this, panelCtx, ...childArgs) } }
            restore()
            return originalPlugin.call(ctx, Object.create(Object.getPrototypeOf(child), childDescriptors), ...pluginArgs)
          } })
          try { const result = originalApply.call(this, ctx, ...args); if (result && typeof result.then === 'function') return result.then(value => { restore(); return value }, error => { restore(); throw error }); restore(); return result }
          catch (error) { restore(); throw error }
        } }
        return Object.create(Object.getPrototypeOf(exports), descriptors)
      }
      factories.add(observedFactory)
      return originalLoad.call(this, { ...registration, factory: observedFactory })
    }
    Object.defineProperty(value, 'load', { configurable: true, enumerable: true, get: () => load, set: next => { originalLoad = next } })
    return value
  }
  Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, get: () => loader, set: value => { loader = wrap(value) } })
}
async function rpc(method, args) {
  const arities = { list: 4, status: 2, events: 4, output: 5 }
  if (!Object.hasOwn(arities, method) || args.length !== arities[method]) throw fail('READ_ONLY_RPC_CONTRACT')
  const response = await page.evaluate(async ({ method, args }) => globalThis.__standbyUiAction.ctx.get('remote').codexStandby[method](...args), { method, args })
  if (!response?.ok) throw fail('PUBLIC_READ_FAILED')
  return response.value
}
async function pages(method, base, field) {
  const rows = [], seen = new Set(); let cursor
  for (let i = 0; i < 12; i++) { const response = await rpc(method, [...base, cursor, 100]); rows.push(...response[field]); if (!response.nextCursor) return { rows, first: response }; if (seen.has(response.nextCursor)) throw fail('CURSOR_LOOP'); seen.add(response.nextCursor); cursor = response.nextCursor }
  throw fail('PAGE_BOUND')
}
try {
  for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 16384) throw fail('STDIN_BOUND') }
  let url = new URL(raw.trim()); raw = ''; if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw fail('INVALID_URL')
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ locale: 'en-US' }); page = await context.newPage(); page.setDefaultTimeout(10000)
  page.on('pageerror', error => report.browserErrors.push({ kind: 'pageerror', sha256: hash(String(error.message)) }))
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) report.browserErrors.push({ kind: message.type(), sha256: hash(message.text()) }) })
  await page.addInitScript(observeProduction, { allowed: false }); emergency = setTimeout(() => { report.deadlineReached = true; void browser.close().catch(() => {}) }, 60000)
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: budget() }); url = undefined
  const welcome = page.getByRole('dialog').filter({ hasText: /Preview Notice|预览/ }); if (await welcome.isVisible()) await welcome.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await page.keyboard.press('Escape'); report.phase = 'owned-public-session-lookup'
  const hydrationDeadline = Date.now() + 10000; let located
  for (;;) {
    located = await page.evaluate(() => { const s = globalThis.__standbyUiAction; if (!s?.ctx) return null; const snapshot = s.ctx.get('sessions').list.getSnapshot(), rows = Object.values(snapshot.byId); return { phase: snapshot.phase, ids: rows.map(row => row.id), mains: rows.filter(row => (row.retainedBy.mainView ?? 0) > 0).map(row => row.id), root: s.root, child: s.child, restored: s.pluginRestored } })
    report.sessionGuard = { phase: located?.phase ?? 'unavailable', mainCount: located?.mains.length ?? 0, mainSha256: located?.mains.map(id => hash(id)) ?? [], ownedParentCount: located?.ids.filter(id => hash(id) === expected.parent).length ?? 0 }
    if (located?.phase === 'ready' && located.mains.length === 1 && report.sessionGuard.ownedParentCount === 1) break
    if (Date.now() >= hydrationDeadline) throw fail('SESSION_HYDRATION_TIMEOUT'); await page.waitForTimeout(200)
  }
  check('proven-production-root-and-child', located.root && located.child && located.restored)
  report.sessionGuard.initialMainMatchesKnown = located.mains.length === 1 && hash(located.mains[0]) === expected.main; check('one-ready-initial-main-for-isolated-restore', located.phase === 'ready' && located.mains.length === 1); previous = located.mains[0]
  const owned = located.ids.filter(id => hash(id) === expected.parent); check('exact-one-owned-parent-hash', owned.length === 1); ownParent = owned[0]
  await page.evaluate(id => globalThis.__standbyUiAction.ctx.get('uiWorkspace').openSession(id), ownParent)
  await waitRead(() => page.evaluate(id => { const s = globalThis.__standbyUiAction; const rows = Object.values(s.ctx.get('sessions').list.getSnapshot().byId).filter(row => (row.retainedBy.mainView ?? 0) > 0); return rows.length === 1 && rows[0].id === id }, ownParent), Boolean)
  report.phase = 'owned-public-final-reads'; const listed = await rpc('list', [ownParent, undefined, 100, false]); const matches = listed.records.filter(row => hash(row.agentId) === expected.standby && row.name === name)
  check('owned-standby-hash-and-synthetic-name', matches.length === 1); ownStandby = matches[0].agentId
  const snapshot = await rpc('status', [ownParent, ownStandby]), turn = snapshot.outcomes[0]?.turnId ?? snapshot.record.activeTurnId
  report.identityGuard = { expectedGeneration: original.nativeGeneration, actualGeneration: snapshot.record.generation, sameGeneration: snapshot.record.generation === original.nativeGeneration, sameThread: hash(snapshot.record.codexThreadId ?? '') === original.ids.threadSha256, sameTurn: hash(turn ?? '') === original.ids.turnSha256 }
  check('same-owned-generation-thread-and-turn', report.identityGuard.sameGeneration && report.identityGuard.sameThread && report.identityGuard.sameTurn)
  const events = (await pages('events', [ownParent, ownStandby], 'events')).rows, output = await pages('output', [ownParent, ownStandby, turn], 'items'), commands = output.rows.filter(item => item.kind === 'commandExecution'), expectedLines = [...firstThree.split('\n'), prefix + '_BEGIN', prefix + '_END']
  report.observed = { execution: snapshot.record.execution, humanMessageCount: snapshot.messages.filter(x => x.source === 'human').length, messageStates: snapshot.messages.map(x => x.state), approvals: snapshot.approvals.map(x => ({ kind: x.kind, state: x.state })), outcomeCount: snapshot.outcomes.length, commandCount: commands.length, exitCode: commands[0]?.details?.exitCode ?? null, outputSha256: hash(commands[0]?.text ?? ''), commandDisplaySha256: hash(String(commands[0]?.details?.command ?? '')), finalAnswerSha256: hash(output.first.text), nativeTurnSha256: hash(turn ?? '') }
  report.A01Conditions = {
    idle: snapshot.record.execution === 'idle',
    noActiveTurn: !snapshot.record.activeTurnId,
    oneMessage: snapshot.messages.length === 1,
    humanSource: snapshot.messages[0]?.source === 'human',
    completedMessage: snapshot.messages[0]?.state === 'completed',
    exactPrompt: snapshot.messages[0]?.text === prompt,
    sameMessageId: hash(snapshot.messages[0]?.messageId ?? '') === original.receipts[0].messageIdSha256,
    sameRequestId: hash(snapshot.messages[0]?.requestId ?? '') === original.receipts[0].requestIdSha256,
    sameMessageTurn: snapshot.messages[0]?.codexTurnId === turn,
    oneOutcome: snapshot.outcomes.length === 1,
    completedOutcome: snapshot.outcomes[0]?.status === 'completed',
    outcomeNotPartial: snapshot.outcomes[0]?.partial === false,
    exactOldAnswer: snapshot.outcomes[0]?.text === prefix + '_OLD',
    noApprovals: snapshot.approvals.length === 0,
    oneCommand: commands.length === 1,
    sameCommandTurn: commands[0]?.turnId === turn,
    commandCompleted: commands[0]?.completed === true,
    commandNotTruncated: commands[0]?.truncated === false,
    exitZero: commands[0]?.details?.exitCode === 0,
    exactCommandDisplay: forms.includes(commands[0]?.details?.command),
    fiveStdoutLines: JSON.stringify((commands[0]?.text ?? '').trimEnd().split(/\r?\n/)) === JSON.stringify(expectedLines),
    outputNotPartial: !output.first.partial,
    noOutputError: output.first.errorCode === null,
    onlyExpectedItemKinds: output.rows.every(x => ['agentMessage', 'commandExecution'].includes(x.kind)),
    oneEachCommandAndTerminalEvent: ['command.started', 'command.completed', 'turn.terminal'].every(kind => events.filter(x => x.kind === kind && x.turnId === turn).length === 1),
    noWriteOrApprovalEvents: !events.some(x => ['file.changed', 'approval.pending', 'tool.activity'].includes(x.kind)),
    fileHashUnchanged: hash(await readFile(filePath)) === original.fileSha256
  }
  report.A01 = Object.values(report.A01Conditions).every(Boolean)
  report.A01PublicEvidence = report.A01; report.A01 = false
  report.phase = 'owned-dom-locator-diagnostic'; const panel = page.getByTestId('codex-standby-panel')
  if (!await panel.isVisible()) await page.getByText('Codex standby', { exact: true }).click()
  const ownedButton = panel.getByRole('button').filter({ has: page.locator('strong').filter({ hasText: new RegExp('^' + name + '$') }) }); check('exact-one-owned-selector-button', await ownedButton.count() === 1); await ownedButton.click({ timeout: budget() })
  await panel.locator('main').getByRole('heading', { name, exact: true }).waitFor({ timeout: budget() })
  const card = panel.locator('main details').filter({ has: page.locator('summary').filter({ hasText: /^Command ·/ }) })
  const relativeForm = panel.locator('form').filter({ has: page.getByLabel('Message Codex standby', { exact: true }) })
  report.dom = { originalCardLocatorCount: await card.count(), textareaCount: await panel.getByLabel('Message Codex standby', { exact: true }).count(), deliveryModeCount: await panel.getByLabel('Delivery mode', { exact: true }).count(), originalSendFormCount: await panel.locator('form').filter({ has: panel.getByLabel('Message Codex standby', { exact: true }) }).count(), relativeSendFormCount: await relativeForm.count(), deliveryLabels: await panel.getByLabel('Delivery mode', { exact: true }).evaluate(node => [...node.options].map(option => ({ value: option.value, labelIsExpected: ['Next turn (default)', 'Immediate supplement'].includes(option.textContent ?? '') }))) }
  if (await relativeForm.count() === 1) report.dom.relativeSendButtonEnabled = await relativeForm.getByRole('button', { name: 'Send', exact: true }).isEnabled()
  if (await card.count() === 1) {
    report.phase = 'owned-dom-command-card-open'; const first = card.first(); if (!await first.evaluate(node => node.open)) await first.locator('summary').click({ timeout: budget() })
    report.dom.commandCard = await first.evaluate((node, marker) => { const pres = [...node.querySelectorAll('pre')]; return { open: node.open, summaryIsExpected: /^Command ·/.test(node.querySelector('summary')?.textContent ?? ''), preCount: pres.length, firstPreHasBegin: pres[0]?.textContent?.includes(marker) ?? false, preBeginMatches: pres.filter(pre => pre.textContent?.includes(marker)).length } }, prefix + '_BEGIN')
    report.dom.originalFirstPreFilterCount = await first.locator('pre').first().filter({ hasText: prefix + '_BEGIN' }).count(); report.dom.firstPreVisible = await first.locator('pre').first().isVisible()
    const stdout = await first.locator('pre').first().textContent(); report.dom.stdoutSha256 = hash(stdout ?? ''); report.dom.stdoutFiveLinesMatch = JSON.stringify((stdout ?? '').trimEnd().split(/\r?\n/)) === JSON.stringify(expectedLines)
    const assistant = panel.locator('main details').filter({ has: page.locator('summary').filter({ hasText: /^Assistant · Finished/ }) }); report.dom.exactOldAnswerCards = await assistant.locator('pre').filter({ hasText: new RegExp('^' + prefix + '_OLD$') }).count(); report.A01 = report.A01PublicEvidence && report.dom.stdoutFiveLinesMatch && report.dom.firstPreVisible && report.dom.exactOldAnswerCards === 1
  }
  report.phase = 'restore-isolated-selection'; await page.evaluate(id => globalThis.__standbyUiAction.ctx.get('uiWorkspace').openSession(id), previous)
  report.pass = true
} catch (error) {
  const message = String(error?.message ?? error); report.failure = { code: error?.probeCode ?? 'RUNNER_FAILURE', phase: report.phase, errorName: String(error?.name ?? 'Error'), classification: /strict mode/i.test(message) ? 'strict-mode' : /timeout/i.test(message) ? 'timeout' : /selector|locator/i.test(message) ? 'locator' : 'other', messageSha256: hash(message) }
} finally {
  clearTimeout(emergency); if (browser) { try { await browser.close() } catch {} }
  report.durationMs = Date.now() - started; const resultFile = resolve(directory, `result-product-ui-action-readonly-ready-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`)
  await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 }); console.log(JSON.stringify({ kind: report.kind, runId, pass: report.pass, checks: report.checks.length, resultFile })); process.exitCode = report.pass ? 0 : 1
}
