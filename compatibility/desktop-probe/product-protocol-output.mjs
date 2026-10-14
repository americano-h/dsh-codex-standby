// PREPARE ONLY: optional Host helper. Loading with enabled !== true is inert.
// G0 native protocol observation; never product acceptance or task replay.
// Uses the public SDK for framing/RPC/correlation and the Host managed range.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'codex-standby-product-protocol-output'
export const inject = ['loader', 'subprocess']
const hash = value => createHash('sha256').update(String(value)).digest('hex')
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {}
const methods = new Set(['turn/started', 'item/started', 'item/commandExecution/outputDelta', 'item/completed', 'turn/completed'])
const approvalMethods = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'execCommandApproval', 'applyPatchApproval'])
const MAX_RUN_MS = 180_000
const CLEANUP_MS = 10_000
const MAX_ROWS = 4096

export function apply(ctx, config = {}) {
  if (config.enabled !== true) return
  const directory = dirname(fileURLToPath(import.meta.url))
  const project = resolve(directory, '../..')
  const resultFile = resolve(directory, `result-product-protocol-output-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.json`)
  const lifetime = new AbortController()
  const owned = new Set()
  const pendingServer = new Set()
  const knownItems = new Set()
  const observedItems = new Set()
  const markerCarry = new Map()
  let child, transport, launchTimer, deadlineTimer, runObserved, outcomeObserved
  let disposed = false, closing = false, sequence = 0, threadId = '', turnId = ''
  let nonce = randomBytes(24).toString('hex')
  // Exactly eight printf/sleep pairs, one shell invocation, eight seconds total.
  let command = Array.from({ length: 8 }, (_, i) => `printf '%s\\n' '${nonce}:${i + 1}'; sleep 1`).join('; ')
  // Finite exact spellings only: bare command or at most two shell -lc layers.
  // No shell evaluation, token parser, substring acceptance, or command rewriting.
  const quoteSingle = text => "'" + text.replaceAll("'", "'\\''") + "'"
  const quoteDouble = text => '"' + text.replace(/[\\"$`]/g, char => '\\' + char) + '"'
  const expectedCommandHashes = new Set([hash(command)])
  let commandLayer = [command]
  for (let depth = 0; depth < 2; depth++) {
    const nextLayer = []
    for (const text of commandLayer) {
      for (const shell of ['sh', 'bash', 'zsh', '/bin/sh', '/bin/bash', '/bin/zsh']) {
        for (const quote of [quoteSingle, quoteDouble]) {
          const wrapped = `${shell} -lc ${quote(text)}`
          expectedCommandHashes.add(hash(wrapped)); nextLayer.push(wrapped)
        }
      }
    }
    commandLayer = nextLayer
  }
  commandLayer = []
  let tokens = Array.from({ length: 8 }, (_, i) => [
    { text: `${nonce}:${i + 1}\n`, number: i + 1 },
    { text: `${nonce}:${i + 1}\r\n`, number: i + 1 },
  ]).flat()
  const report = {
    kind: 'G0-native-Codex-protocol-output-observation', productPass: false,
    evidenceLabel: 'G0 native only; does not establish product pass',
    at: new Date().toISOString(), nonceSha256: hash(nonce), commandSha256: hash(command),
    boundaries: { independentThread: true, originalTaskReplayed: false, nativeConfigurationChanged: false,
      nativeThreadArchived: false, rawDataPersisted: false, approvalAnswered: false,
      sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'user',
      experimentalApi: false, requestAttestation: false, maxRunMs: MAX_RUN_MS, cleanupMs: CLEANUP_MS },
    notificationAllowlist: [...methods], notifications: [], turnCompletedItems: [], commandDiagnostics: [],
    outcome: 'pending', humanBlocked: false, turnCompleted: false, managedRangeExited: false,
    processExitCode: null, failureHashes: [],
  }
  let resolveEnd
  const end = new Promise(resolveEndPromise => { resolveEnd = resolveEndPromise })
  const noteFailure = error => {
    if (report.failureHashes.length < 32) report.failureHashes.push(hash(error?.message ?? error))
  }
  // Every detached promise has both settlement handlers; observers never throw.
  const observe = promise => {
    const settled = Promise.resolve(promise).then(() => {}, error => { noteFailure(error) })
    owned.add(settled)
    settled.then(() => { owned.delete(settled) }, error => { noteFailure(error) })
    return settled
  }
  const finish = outcome => {
    if (report.outcome === 'pending') report.outcome = outcome
    resolveEnd()
  }
  const terminate = () => {
    try { child?.terminate() } catch (error) { noteFailure(error) }
  }
  const abort = outcome => {
    finish(outcome)
    lifetime.abort(new Error('PROBE_LIFETIME_ENDED'))
    terminate()
  }
  // Bounds non-RPC awaits too; RPC cancellation/correlation stays in the SDK.
  const boundedBy = (promise, signal) => new Promise((resolvePromise, rejectPromise) => {
    const onAbort = () => rejectPromise(new Error('PROBE_LIFETIME_ENDED'))
    signal.addEventListener('abort', onAbort, { once: true })
    // Always observe the source even if the deadline already fired.
    Promise.resolve(promise).then(value => {
      signal.removeEventListener('abort', onAbort); resolvePromise(value)
    }, error => {
      signal.removeEventListener('abort', onAbort); rejectPromise(error)
    }).catch(error => { noteFailure(error) })
    if (signal.aborted) onAbort()
  })
  const bounded = promise => boundedBy(promise, lifetime.signal)
  // Only a suffix that is itself a prefix of our known marker is retained.
  // Other output is inspected transiently and immediately discarded.
  const markerNumbers = (text, itemId, streaming = false) => {
    if (typeof text !== 'string') return []
    const combined = (streaming ? markerCarry.get(itemId) ?? '' : '') + text
    const numbers = [...new Set(tokens.flatMap(token => combined.includes(token.text) ? [token.number] : []))].sort((a, b) => a - b)
    if (streaming) {
      let carry = ''
      for (const token of tokens) {
        for (let n = Math.min(token.text.length - 1, combined.length); n > carry.length; n--) {
          if (combined.endsWith(token.text.slice(0, n))) { carry = token.text.slice(0, n); break }
        }
      }
      markerCarry.set(itemId, carry)
    }
    return numbers
  }
  const aggregate = (item, targetTurnId) => {
    const value = item.aggregatedOutput
    return { turnHash: targetTurnId ? hash(targetTurnId) : null, itemHash: hash(item.id),
      aggregatedKind: value == null ? 'null' : value === '' ? 'empty' : 'text',
      bytes: typeof value === 'string' ? Buffer.byteLength(value) : 0,
      markerNumbers: markerNumbers(value, item.id),
      exitCode: Number.isSafeInteger(item.exitCode) ? item.exitCode : null }
  }
  // Diagnostic shape only, never an execution validator or general shell parser.
  // The fixed Codex tag projects argv with shlex::try_join and secret redaction.
  const commandDiagnostic = (item, accepted, repeated) => {
    if (report.commandDiagnostics.length >= 16) return
    const text = typeof item.command === 'string' ? item.command : ''
    const shellPrefix = text.match(/^(?:\/bin\/)?(sh|bash|zsh)\s+(-lc|-c)\s+/)
    const suffix = shellPrefix ? text.slice(shellPrefix[0].length) : ''
    const shellCode = shellPrefix ? ({ sh: 1, bash: 2, zsh: 3 })[shellPrefix[1]] : 0
    report.commandDiagnostics.push({
      turnHash: turnId ? hash(turnId) : null, itemHash: hash(item.id),
      commandSha256: hash(text), commandBytes: Buffer.byteLength(text), expectedCommandBytes: Buffer.byteLength(command),
      acceptedExactCandidate: accepted, repeatedCommandItem: repeated,
      bareExact: text === command, expectedTextContained: text.includes(command),
      knownNonceContained: text.includes(nonce),
      expectedMarkerCount: Array.from({ length: 8 }, (_, i) => i + 1).filter(n => text.includes(`${nonce}:${n}`)).length,
      shellPrefix: !!shellPrefix, shellTokenCode: shellCode,
      shellAbsolute: !!shellPrefix && shellPrefix[0].startsWith('/bin/'),
      shellOptionCode: shellPrefix ? shellPrefix[2] === '-lc' ? 2 : 1 : 0,
      suffixQuoteCode: suffix.startsWith("'") && suffix.endsWith("'") ? 1 : suffix.startsWith('"') && suffix.endsWith('"') ? 2 : 0,
      singleQuoteCount: [...text].filter(char => char === "'").length,
      doubleQuoteCount: [...text].filter(char => char === '"').length,
      backslashCount: [...text].filter(char => char === '\\').length,
      newlineCount: [...text].filter(char => char === '\n').length,
      // Canonical comparison remains finite: only known exact command spellings.
      containsExpectedSingleQuoted: text.includes(quoteSingle(command)),
      containsExpectedDoubleQuoted: text.includes(quoteDouble(command)),
    })
  }
  const recognizeCommand = item => {
    if (['fileChange', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall', 'webSearch', 'imageView', 'imageGeneration'].includes(item.type)) {
      abort('tool-scope-mismatch'); return false
    }
    if (item.type !== 'commandExecution' || typeof item.id !== 'string') return false
    const accepted = typeof item.command === 'string' && expectedCommandHashes.has(hash(item.command))
    const repeated = knownItems.size > 0 && !knownItems.has(item.id)
    commandDiagnostic(item, accepted, repeated)
    if (!accepted || repeated) {
      // A presentation mismatch is inconclusive about model command variation.
      // Keep only safe diagnostics; the accepted execution scope is unchanged.
      abort('command-scope-mismatch'); return false
    }
    knownItems.add(item.id)
    return true
  }
  const notification = (method, params) => {
    // This callback is synchronous, preserving SDK wire notification order.
    if (closing || !threadId || params.threadId !== threadId || !methods.has(method)) return
    const seq = ++sequence
    const turn = object(params.turn)
    const eventTurnId = typeof params.turnId === 'string' ? params.turnId : turn.id
    if (typeof eventTurnId !== 'string' || (turnId && eventTurnId !== turnId)) return
    turnId ||= eventTurnId
    if (report.notifications.length >= MAX_ROWS) { abort('observation-limit'); return }
    let row = { method, seq, turnHash: hash(eventTurnId), itemHash: null,
      aggregatedKind: 'null', bytes: 0, markerNumbers: [], exitCode: null }
    if (method === 'item/started' || method === 'item/completed') {
      const item = object(params.item)
      if (!recognizeCommand(item)) return
      row = { method, seq, ...aggregate(item, eventTurnId) }
    } else if (method === 'item/commandExecution/outputDelta') {
      if (typeof params.itemId !== 'string' || typeof params.delta !== 'string') return
      // A delta may precede item/started. Retain its safe summary in wire order;
      // never manufacture a first-line gap by requiring prior item recognition.
      observedItems.add(params.itemId)
      row.itemHash = hash(params.itemId)
      row.unrecognizedItem = !knownItems.has(params.itemId)
      row.bytes = Buffer.byteLength(params.delta)
      row.markerNumbers = markerNumbers(params.delta, params.itemId, true)
    } else if (method === 'turn/completed') {
      for (const item of Array.isArray(turn.items) ? turn.items : []) {
        if (recognizeCommand(object(item))) report.turnCompletedItems.push(aggregate(item, eventTurnId))
      }
      report.turnCompleted = true
      finish([...observedItems].some(id => !knownItems.has(id)) ? 'unrecognized-output-item' : 'turn-completed')
    }
    report.notifications.push(row)
  }
  const onStreamError = error => { noteFailure(error); abort('protocol-stream-failed') }
  const cleanup = async () => {
    closing = true
    clearTimeout(deadlineTimer)
    lifetime.abort(new Error('PROBE_LIFETIME_ENDED'))
    try { transport?.close() } catch (error) { noteFailure(error) }
    terminate()
    // Public caller-owned Writable is destroyed before releasing incoming callbacks.
    // SDK may attempt a late response write; the destroyed pipe cannot send it.
    try { child?.stdin?.destroy() } catch (error) { noteFailure(error) }
    for (const resolvePending of pendingServer) resolvePending(undefined)
    pendingServer.clear()
    if (child) {
      const cleanupStop = new AbortController()
      const cleanupTimer = setTimeout(() => cleanupStop.abort(), CLEANUP_MS)
      try {
        report.managedRangeExited = await boundedBy(child.waitForExit(cleanupStop.signal), cleanupStop.signal)
        if (outcomeObserved) await boundedBy(outcomeObserved, cleanupStop.signal)
      } catch (error) { noteFailure(error) }
      finally { clearTimeout(cleanupTimer) }
    }
    await Promise.all([...owned])
    // Stream errors remain observed even after disposal, including SDK late writes.
    markerCarry.clear(); knownItems.clear(); observedItems.clear(); expectedCommandHashes.clear()
    tokens = []; nonce = ''; command = ''; threadId = ''; turnId = ''
  }
  const run = async () => {
    deadlineTimer = setTimeout(() => abort(report.humanBlocked ? 'human-blocked' : 'bounded-timeout'), MAX_RUN_MS)
    try {
      const sdk = await bounded(ctx.loader.import('@deepseek-ai/dsh-sdk-protocol'))
      if (typeof sdk.JsonRpcLineTransport !== 'function') throw new Error('PUBLIC_TRANSPORT_UNAVAILABLE')
      // Resolve the installed project's public package.json; honor its declared bin.
      const require = createRequire(resolve(project, 'package.json'))
      const packagePath = require.resolve('@openai/codex/package.json')
      const pkg = JSON.parse(await bounded(readFile(packagePath, 'utf8')))
      const declaredBin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.codex
      if (pkg.name !== '@openai/codex' || pkg.version !== '0.153.4' || typeof declaredBin !== 'string' || isAbsolute(declaredBin)) throw new Error('CODEX_PUBLIC_BIN_INVALID')
      const wrapper = resolve(dirname(packagePath), declaredBin)
      const wrapperRelative = relative(dirname(packagePath), wrapper)
      if (wrapperRelative === '..' || wrapperRelative.startsWith(`..${sep}`)) throw new Error('CODEX_PUBLIC_BIN_INVALID')
      lifetime.signal.throwIfAborted()
      child = ctx.subprocess.spawn({ argv: [process.execPath, wrapper, 'app-server'], cwd: project,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, graceMs: 1000, signal: lifetime.signal })
      // Attach outcome/stream observers immediately. No raw subprocess console output.
      outcomeObserved = child.done.then(outcome => {
        report.processExitCode = Number.isSafeInteger(outcome.exitCode) ? outcome.exitCode : null
        if (!closing) abort(report.humanBlocked ? 'human-blocked' : 'process-exited')
      }, error => { noteFailure(error); if (!closing) abort('process-failed') })
      // Do not let a broken provider's unresolved done promise extend cleanup forever.
      outcomeObserved.then(() => {}, error => { noteFailure(error) })
      child.stdin?.on('error', onStreamError)
      child.stdout?.on('error', onStreamError)
      child.stderr?.on('error', onStreamError)
      child.stderr?.resume()
      if (!child.stdin || !child.stdout) throw new Error('PROTOCOL_STREAMS_UNAVAILABLE')
      transport = new sdk.JsonRpcLineTransport(child.stdout, child.stdin)
      transport.onNotification((method, params) => {
        try { notification(method, params) }
        catch (error) { noteFailure(error); abort('notification-callback-failed') }
      })
      transport.onRequest(method => {
        // Never return an approval decision or reject a handler while the pipe is open.
        // Do not retain or inspect server request params.
        const pending = new Promise(resolvePending => { pendingServer.add(resolvePending) })
        observe(pending)
        try {
          if (approvalMethods.has(method)) {
            // The child is dedicated to this single experiment. Even an approval
            // with missing/mismatched identity blocks the run; never infer consent.
            report.humanBlocked = true
            abort('human-blocked')
          } else { abort('unanswered-server-request') }
        } catch (error) { noteFailure(error); abort('server-callback-failed') }
        return pending
      })
      transport.start()
      await transport.request('initialize', {
        clientInfo: { name: 'dsh-codex-standby-protocol-output', title: 'G0 native protocol output observation', version: '0.1.0' },
        capabilities: { experimentalApi: false, requestAttestation: false },
      }, lifetime.signal)
      // The initialize result (including codexHome) is never retained or logged.
      transport.notify('initialized')
      await bounded(transport.flush())
      {
        const receipt = object(await transport.request('thread/start', { cwd: project, ephemeral: false,
          sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'user' }, lifetime.signal))
        const thread = object(receipt.thread)
        if (receipt.approvalPolicy !== 'on-request' || receipt.approvalsReviewer !== 'user' || object(receipt.sandbox).type !== 'workspaceWrite' || receipt.cwd !== project || thread.cwd !== project || thread.ephemeral !== false || typeof thread.id !== 'string' || !thread.id) throw new Error('THREAD_PERMISSION_RECEIPT_INVALID')
        threadId = thread.id
      }
      // Exactly one new turn, no steering/replay, no read/resume/archive/native edits.
      {
        const prompt = `Execute exactly one real shell command, exactly as written below. Do not run any other commands or tools. No file access, file changes, network access, inspection, delegation, retries, or additional shell commands. The command prints eight fresh experiment markers and sleeps one second after each marker (eight seconds total). If human approval is required, wait for the human; never bypass it. After it finishes, reply briefly without quoting the output.\n\n${command}`
        const response = object(await transport.request('turn/start', { threadId,
          input: [{ type: 'text', text: prompt, text_elements: [] }] }, lifetime.signal))
        const returnedTurnId = object(response.turn).id
        if (typeof returnedTurnId !== 'string' || !returnedTurnId || (turnId && turnId !== returnedTurnId)) throw new Error('TURN_RECEIPT_INVALID')
        turnId = returnedTurnId
      }
      await end
    } catch (error) {
      if (!lifetime.signal.aborted) { noteFailure(error); finish('protocol-run-failed') }
    } finally {
      await cleanup()
      if (report.humanBlocked) report.outcome = 'human-blocked'
      report.disposed = disposed
      await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
    }
  }
  ctx.effect(() => async () => {
    disposed = true
    clearTimeout(launchTimer)
    abort(report.humanBlocked ? 'human-blocked' : 'helper-disposed')
    if (runObserved) await runObserved
  }, 'protocol-output bounded managed cleanup')
  // Deferred until apply returns; only the exact enabled === true gate reaches here.
  launchTimer = setTimeout(() => {
    if (disposed) return
    runObserved = run().then(() => {}, error => { noteFailure(error) })
  }, 0)
}
