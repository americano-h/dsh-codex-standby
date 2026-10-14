import { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open } from 'node:fs/promises'
import { join } from 'node:path'

// Probe only: authenticated Remote callers own send(); creation never starts a process or turn.
export function createDirectSendProbe(ctx, { signal, outputDir }) {
  if (!outputDir) throw new Error('Direct probe output directory required')
  const cwd = '/tmp/dsh-standby-dev/desktop-direct-workspace'
  const runId = randomUUID()
  const hash = value => createHash('sha256').update(String(value)).digest('hex')
  const lifetime = new AbortController()
  const activeSignal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
  const result = { at: new Date().toISOString(), scope: 'Browser-triggered real Desktop direct synthetic two-turn probe', runId, version: '0.153.4', checks: [], turns: [], serverRequests: [], pass: false }
  const terminals = new Map()
  const outputs = new Map()
  const waiters = new Map()
  let phase = 'idle', child, transport, threadId, markerHash, inflight, cleanupPromise, evidencePromise
  let disposing = false, stderrBytes = 0, processSettled = false, processRejected = false
  const check = (name, pass) => { result.checks.push({ name, pass }); if (!pass) throw new Error(name) }
  const publicStatus = () => ({ phase, threadHash: threadId ? hash(threadId) : null, threadStarted: !!threadId, firstTurnComplete: result.turns.length >= 1, secondTurnComplete: result.turns.length === 2, busy: !!inflight, disposed: disposing, pass: result.pass })
  async function durable(filename, value) {
    await mkdir(outputDir, { recursive: true, mode: 0o700 })
    const file = await open(join(outputDir, filename), 'wx', 0o600)
    try { await file.writeFile(JSON.stringify(value, null, 2) + '\n'); await file.sync() } finally { await file.close() }
  }
  function failWaiters(error) { for (const waiter of [...waiters.values()]) waiter.reject(error) }
  async function launch() {
    await mkdir(cwd, { recursive: true, mode: 0o700 })
    activeSignal.throwIfAborted()
    child = ctx.subprocess.spawn({ argv: ['/opt/homebrew/bin/node', '/tmp/dsh-standby-dev/codex/node_modules/@openai/codex/bin/codex.js', 'app-server', '--stdio'], cwd, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, graceMs: 1000, signal: activeSignal })
    child.done.then(() => { processSettled = true; failWaiters(new Error('Direct probe process exited')) }, () => { processSettled = true; processRejected = true; failWaiters(new Error('Direct probe process failed')) })
    child.stderr.on('data', data => { stderrBytes += Buffer.byteLength(data) })
    transport = new JsonRpcLineTransport(child.stdout, child.stdin)
    transport.onRequest(async (method, params) => {
      result.serverRequests.push({ method, paramKeys: Object.keys(params ?? {}), decision: 'fail-closed' })
      throw new Error('Direct synthetic probe rejects every server request')
    })
    transport.onNotification((method, params) => {
      if (params?.threadId !== threadId) return
      if (method === 'item/completed' && params.item?.type === 'agentMessage' && typeof params.item.text === 'string') {
        const rows = outputs.get(params.turnId) ?? []; rows.push(params.item.text); outputs.set(params.turnId, rows)
      }
      if (method === 'turn/completed' && params.turn?.id) {
        terminals.set(params.turn.id, params.turn)
        waiters.get(params.turn.id)?.resolve(params.turn)
      }
    })
    transport.start()
    await rpc('initialize', { clientInfo: { name: 'dsh_standby_desktop_direct', version: '0.1.0' }, capabilities: { experimentalApi: false, requestAttestation: false } })
    transport.notify('initialized'); await transport.flush()
    const started = await rpc('thread/start', { cwd, ephemeral: false, approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'read-only', developerInstructions: 'Synthetic memory probe only. Do not use tools, inspect files, or browse. Follow only the synthetic text instructions.' })
    check('explicit on-request policy', started.approvalPolicy === 'on-request')
    check('explicit user reviewer', started.approvalsReviewer === 'user')
    check('read-only sandbox', started.sandbox?.type === 'readOnly' || started.sandbox === 'read-only')
    check('persistent thread', started.thread.ephemeral === false)
    check('thread identity available', typeof started.thread.id === 'string' && !!started.thread.id)
    threadId = started.thread.id; result.threadHash = hash(threadId)
  }
  function rpc(method, params) { return transport.request(method, params, AbortSignal.any([activeSignal, AbortSignal.timeout(45000)])) }
  function awaitTerminal(turnId) {
    activeSignal.throwIfAborted()
    if (terminals.has(turnId)) return Promise.resolve(terminals.get(turnId))
    if (processSettled) return Promise.reject(new Error('Direct probe process already exited'))
    return new Promise((resolve, reject) => {
      const finish = (callback, value) => { clearTimeout(timer); activeSignal.removeEventListener('abort', abort); waiters.delete(turnId); callback(value) }
      const timer = setTimeout(() => finish(reject, new Error('Synthetic probe terminal deadline')), 180000)
      const abort = () => finish(reject, new Error('Direct probe disposed'))
      waiters.set(turnId, { resolve: value => finish(resolve, value), reject: error => finish(reject, error) })
      activeSignal.addEventListener('abort', abort, { once: true })
    })
  }
  async function cleanup() {
    if (cleanupPromise) return cleanupPromise
    cleanupPromise = (async () => {
      try {
        try { transport?.close() } finally { child?.terminate() }
        if (child) {
          const exited = await child.waitForExit(AbortSignal.timeout(15000)).catch(() => false)
          if (exited) await child.done.catch(() => {})
          result.cleanup = { managed: true, waitForExit: exited, processSettled, processRejected, stderrBytes }
          if (!exited || processRejected) result.pass = false
        } else result.cleanup = { managed: true, processStarted: false, waitForExit: true }
      } catch (error) {
        result.pass = false
        result.cleanup = { managed: true, waitForExit: false, errorName: error.name, messageHash: hash(error.message), stderrBytes }
      }
    })()
    return cleanupPromise
  }
  async function finishEvidence() {
    if (evidencePromise) return evidencePromise
    evidencePromise = (async () => { await cleanup(); await durable(`result-direct-${runId}.json`, result) })()
    return evidencePromise
  }
  async function execute(text, first) {
    try {
      activeSignal.throwIfAborted()
      const number = result.turns.length + 1
      // UI intent is durable before launch/thread/start/turn/start; synthetic text is retained only in memory.
      await durable(`intent-direct-${runId}-${number}.json`, { at: new Date().toISOString(), runId, number, source: 'authenticated-ui-handler', textHash: hash(text), threadHash: threadId ? hash(threadId) : null })
      phase = first ? 'starting' : 'recalling'
      if (first) await launch()
      const ownedThread = threadId
      const prompt = first ? `Remember this synthetic marker: ${text.slice('STANDBY_DIRECT_SYNTHETIC '.length)}. Reply only STORED. Do not use tools.` : 'What exact synthetic marker did I ask you to remember in the previous turn? Reply only with the marker. Do not use tools.'
      const begun = await rpc('turn/start', { threadId: ownedThread, input: [{ type: 'text', text: prompt, text_elements: [] }] })
      check('owned turn id available', typeof begun.turn?.id === 'string' && !!begun.turn.id)
      phase = first ? 'first-turn-running' : 'second-turn-running'
      const terminal = await awaitTerminal(begun.turn.id)
      check('terminal belongs to exact thread', threadId === ownedThread)
      check('authoritative terminal completed', terminal.status === 'completed')
      const answer = (outputs.get(begun.turn.id) ?? []).join('\n').trim()
      const answerHash = hash(answer)
      check(first ? 'first turn stored marker' : 'second turn recalls marker hash', first ? answer === 'STORED' : answerHash === markerHash)
      result.turns.push({ number, turnHash: hash(begun.turn.id), threadHash: hash(ownedThread), terminalStatus: terminal.status, syntheticTextHash: answerHash, markerNotResent: !first })
      outputs.delete(begun.turn.id); terminals.delete(begun.turn.id)
      if (first) phase = 'awaiting-recall'
      else { check('two turns share exact thread', result.turns[0].threadHash === result.turns[1].threadHash); result.pass = true; phase = 'complete'; await finishEvidence() }
      return JSON.stringify({ status: phase, syntheticTextHash: answerHash, turnHash: hash(begun.turn.id) })
    } catch (error) {
      phase = 'failed'; result.pass = false
      result.failure = { name: error.name, messageHash: hash(error.message) }
      await finishEvidence()
      throw new Error('Direct synthetic probe failed; inspect hashed probe evidence')
    }
  }
  const api = {
    send(text) {
      if (disposing || activeSignal.aborted || inflight) return Promise.reject(new Error('Direct probe unavailable or busy'))
      const first = phase === 'idle'
      if (first ? typeof text !== 'string' || !/^STANDBY_DIRECT_SYNTHETIC [0-9a-f]{32}$/.test(text) : phase !== 'awaiting-recall' || text !== 'STANDBY_DIRECT_RECALL') return Promise.reject(new Error('Only the two exact synthetic probe inputs are accepted'))
      if (first) markerHash = result.markerHash = hash(text.slice('STANDBY_DIRECT_SYNTHETIC '.length))
      inflight = execute(text, first).finally(() => { inflight = undefined })
      return inflight
    },
    status: () => JSON.stringify(publicStatus()),
    async dispose() {
      disposing = true; lifetime.abort(); signal?.removeEventListener('abort', onAbort)
      if (inflight) await inflight.catch(() => {})
      if (phase !== 'complete' && phase !== 'failed') phase = 'disposed'
      await finishEvidence()
    },
  }
  function onAbort() { void api.dispose().catch(error => ctx.logger?.warn('Direct probe disposal evidence failed: %s', hash(error.message))) }
  signal?.addEventListener('abort', onAbort, { once: true })
  return api
}
