import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PassThrough } from 'node:stream'
import { setImmediate as nextTick } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { JsonRpcLineTransport, JsonRpcResponseError } from '@deepseek-ai/dsh-sdk-protocol'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { createConnectionFactory, ManagedCodexConnection } from '../../src/protocol/transport.js'
import { matchTurnTerminal, normalizeTurn, serverRequestKind, type CodexCallbacks } from '../../src/protocol/adapter.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function fixture(callbacks: Partial<CodexCallbacks> = {}, timeout = 1000) {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  const stderr = new PassThrough()
  const done = deferred<SubprocessOutcome>()
  const range = deferred<boolean>()
  const calls: string[] = []
  const handle: SubprocessHandle = {
    stdin, stdout, stderr, control: undefined, collected: {}, done: done.promise,
    terminate() { calls.push('terminate') },
    waitForExit() { calls.push('waitForExit'); return range.promise },
  }
  const server = new JsonRpcLineTransport(stdin, stdout)
  server.onRequest(async () => ({}))
  server.start()
  const connection = new ManagedCodexConnection(handle, {
    cwd: '/tmp/work', generation: 1, signal: new AbortController().signal, rpcAckTimeoutMs: timeout, graceMs: 100,
  }, { onNotification() {}, onServerRequest: async () => ({ decision: 'decline' }), onExit() {}, ...callbacks })
  const stop = async () => {
    range.resolve(true)
    done.resolve({ exitCode: 0, signal: null })
    try { await connection.dispose() } finally { server.close(); stdin.destroy(); stdout.destroy(); stderr.destroy() }
  }
  return { connection, server, stdout, stdin, stderr, range, done, calls, handle, stop }
}

const handshake = { userAgent: 'codex/0.153.4', codexHome: '/tmp/synthetic-codex', platformFamily: 'unix', platformOs: 'macos' }

// Only the fixture emits native wire frames; production receives them through the official transport.
function wireErrors(f: ReturnType<typeof fixture>, error: { code: number; message: string; data?: unknown }, userAgent = handshake.userAgent) {
  f.server.close()
  f.stdin.on('data', chunk => {
    for (const line of String(chunk).split('\n').filter(Boolean)) {
      const request = JSON.parse(line) as { id?: string; method: string }
      if (!request.id) continue
      f.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, ...(request.method === 'initialize' ? { result: { ...handshake, userAgent } } : { error }) })}\n`)
    }
  })
}

const nativeThread = '019bc123-4567-789a-bcde-0123456789ab'
const missingMessage = (method: string, id = nativeThread) => method === 'thread/read' ? `thread not loaded: ${id}` : `no rollout found for thread id ${id}`

for (const method of ['thread/read', 'thread/resume']) {
  test(`fixed native ${method} missing error becomes safe THREAD_NOT_FOUND through official wire transport`, async t => {
    const f = fixture(); t.after(f.stop)
    wireErrors(f, { code: -32600, message: missingMessage(method) }, 'dsh-codex-standby/0.153.4 (Mac OS; arm64)')
    await f.connection.initialize()
    await assert.rejects(method === 'thread/read' ? f.connection.readThread(nativeThread) : f.connection.resumeThread(nativeThread, '/tmp/work'), error => {
      assert.ok(error instanceof RemoteError)
      assert.equal(error.code, 'codexStandby/THREAD_NOT_FOUND')
      assert.equal(error.message, 'The original Codex thread is unavailable. Its mapping has been retained.')
      assert.deepEqual(error.details, { stage: method === 'thread/read' ? 'thread.read' : 'thread.resume', requiresUserAction: true })
      assert.equal('cause' in error, false)
      assert.equal('data' in error, false)
      assert.doesNotMatch(`${error.message}${JSON.stringify(error)}`, /019bc123|rollout|not loaded/)
      return true
    })
  })

  test(`${method} missing classifier fails closed on code, message, data, identity, method and runtime deviations`, async t => {
    const cases = [
      { code: -32603 },
      { message: `${missingMessage(method)} private-token` },
      { message: missingMessage(method === 'thread/read' ? 'thread/resume' : 'thread/read') },
      { message: missingMessage(method, '019bc123-4567-789a-bcde-0123456789ac') },
      { data: null }, { data: { secret: 'private-token' } }, { data: 'private-token' },
      { threadId: nativeThread.toUpperCase(), message: missingMessage(method, nativeThread.toUpperCase()) },
      { threadId: nativeThread.replaceAll('-', ''), message: missingMessage(method, nativeThread.replaceAll('-', '')) },
      { threadId: ` ${nativeThread}`, message: missingMessage(method, ` ${nativeThread}`) },
      { threadId: `${nativeThread}\n`, message: missingMessage(method, `${nativeThread}\n`) },
      { message: `${missingMessage(method)}\n` },
      { threadId: 'private-token', message: missingMessage(method, 'private-token') },
      { threadId: undefined }, { threadId: 42 },
      { method: 'turn/start' }, { method: 'thread/read/extra' },
      { userAgent: 'codex/0.153.5' }, { userAgent: 'codex/0.153.40' }, { userAgent: 'unknown' },
      { userAgent: 'prefix codex/0.153.4' },
    ]
    for (const deviation of cases) {
      const f = fixture()
      try {
        wireErrors(f, { code: -32600, message: missingMessage(method), ...deviation }, 'userAgent' in deviation ? deviation.userAgent : undefined)
        await f.connection.initialize()
        await assert.rejects(f.connection.request(deviation.method ?? method, { threadId: 'threadId' in deviation ? deviation.threadId : nativeThread }), error => {
          assert.ok(error instanceof JsonRpcResponseError)
          assert.equal(error.code, 'code' in deviation ? deviation.code : -32600)
          assert.equal(error.message, 'Codex rejected the request')
          assert.equal(error.data, undefined)
          assert.equal('cause' in error, false)
          assert.doesNotMatch(`${error.message}${JSON.stringify(error)}`, /private-token|019bc123|rollout|not loaded/)
          return true
        })
      } finally { await f.stop() }
    }
  })
}

test('unrelated numeric wire turn rejection remains definite and sanitized', async t => {
  const f = fixture(); t.after(f.stop)
  wireErrors(f, { code: -32600, message: 'private-token command failed', data: { path: '/private/secret' } })
  await f.connection.initialize()
  await assert.rejects(f.connection.startTurn(nativeThread, 'synthetic prompt'), error => {
    assert.ok(error instanceof JsonRpcResponseError)
    assert.equal(typeof error.code, 'number')
    assert.equal(error.code, -32600)
    assert.equal(error.message, 'Codex rejected the request')
    assert.equal(error.data, undefined)
    return true
  })
})

const turn = (id: string, status = 'completed', text = 'answer') => ({
  id, status, error: null, items: [{ id: `item-${id}`, type: 'agentMessage', text, phase: 'final_answer' }],
})
const receipt = (id = 'thread') => ({
  cwd: '/tmp/work', model: 'test-model', approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: { type: 'workspaceWrite' },
  thread: { id, cwd: '/tmp/work', ephemeral: false, model: 'test-model', turns: [] },
})

test('RPC acknowledgements remain associated with their requests under reverse response order', async () => {
  const f = fixture()
  const replies = new Map<string, ReturnType<typeof deferred<unknown>>>()
  f.server.onRequest(async (method) => {
    if (method === 'initialize') return handshake
    const reply = deferred<unknown>(); replies.set(method, reply); return reply.promise
  })
  await f.connection.initialize()
  const first = f.connection.request('first', {})
  const second = f.connection.request('second', {})
  await nextTick()
  replies.get('second')!.resolve({ value: 2 })
  assert.deepEqual(await second, { value: 2 })
  replies.get('first')!.resolve({ value: 1 })
  assert.deepEqual(await first, { value: 1 })
  await f.stop()
})

test('terminal before start acknowledgement is delivered intact; only matching thread/turn completes', async () => {
  const notifications: unknown[] = []
  const f = fixture({ onNotification(method, params) { if (method === 'turn/completed') notifications.push(params) } })
  f.server.onRequest(async (method) => {
    if (method !== 'turn/start') return handshake
    f.server.notify('turn/completed', { threadId: 'other-thread', turn: turn('active-turn') })
    f.server.notify('turn/completed', { threadId: 'thread', turn: turn('other-turn') })
    f.server.notify('turn/completed', { threadId: 'thread', turn: turn('active-turn') })
    return { turn: turn('active-turn', 'inProgress') }
  })
  await f.connection.initialize()
  const acknowledged = await f.connection.startTurn('thread', 'prompt')
  assert.equal(acknowledged.status, 'inProgress')
  await nextTick()
  assert.equal(matchTurnTerminal(notifications[0], 'thread', 'active-turn'), null)
  assert.equal(matchTurnTerminal(notifications[1], 'thread', 'active-turn'), null)
  assert.equal(matchTurnTerminal(notifications[2], 'thread', 'active-turn')?.status, 'completed')
  await f.stop()
})

test('official transport preserves a multi-megabyte Unicode frame and the following terminal', async () => {
  const events: Array<{ method: string; params: unknown }> = []
  const f = fixture({ onNotification(method, params) { events.push({ method, params }) } })
  const large = '甲😀'.repeat(500_000)
  const frames = Buffer.from(`${JSON.stringify({ method: 'item/agentMessage/delta', params: { delta: large } })}\n${JSON.stringify({ method: 'turn/completed', params: { threadId: 'thread', turn: turn('turn') } })}\n`)
  // Exercise byte boundaries inside multibyte characters using the public input stream.
  for (let offset = 0; offset < frames.length; offset += 65537) f.stdout.write(frames.subarray(offset, offset + 65537))
  await nextTick()
  assert.equal(events.length, 2)
  assert.deepEqual(events[0]?.params, { delta: large })
  assert.equal(matchTurnTerminal(events[1]?.params, 'thread', 'turn')?.id, 'turn')
  await f.stop()
})

test('approval tokens are unique and independent replies bind to the correct official RPC ids', async () => {
  const approvals: Array<{ token: string; reply: ReturnType<typeof deferred<unknown>> }> = []
  const f = fixture({ onServerRequest: async (_method, _params, token) => {
    const reply = deferred<unknown>(); approvals.push({ token, reply }); return reply.promise
  } })
  const first = f.server.request('item/commandExecution/requestApproval', { threadId: 'thread', turnId: 'turn', itemId: 'one' })
  const second = f.server.request('item/commandExecution/requestApproval', { threadId: 'thread', turnId: 'turn', itemId: 'two' })
  await nextTick()
  assert.equal(approvals.length, 2)
  assert.notEqual(approvals[0]!.token, approvals[1]!.token)
  approvals[1]!.reply.resolve({ decision: 'decline' })
  assert.deepEqual(await second, { decision: 'decline' })
  approvals[0]!.reply.resolve({ decision: 'accept' })
  assert.deepEqual(await first, { decision: 'accept' })
  await f.stop()
})

test('command object decisions preserve exactly the offered exec prefix and network rule scope', async () => {
  let answer: unknown
  const f = fixture({ onServerRequest: async () => answer })
  const params = {
    threadId: 'thread', turnId: 'turn', itemId: 'item',
    proposedExecpolicyAmendment: ['git', 'status', '--short'],
    proposedNetworkPolicyAmendments: [{ host: 'api.example.test', action: 'allow' }, { host: 'blocked.example.test', action: 'deny' }],
  }
  for (const decision of [
    { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['git', 'status', '--short'] } },
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'api.example.test', action: 'allow' } } },
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'blocked.example.test', action: 'deny' } } },
  ]) {
    answer = { decision }
    assert.deepEqual(await f.server.request('item/commandExecution/requestApproval', params), answer)
  }
  await f.stop()
})

test('command object decisions reject broadened scope, malformed unions and object approvals for files', async () => {
  let answer: unknown
  const f = fixture({ onServerRequest: async () => answer })
  const params = {
    threadId: 'thread', turnId: 'turn', itemId: 'item',
    proposedExecpolicyAmendment: ['git', 'status'],
    proposedNetworkPolicyAmendments: [{ host: 'api.example.test', action: 'allow' }],
  }
  const malformed = [
    { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['git'] } },
    { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['status', 'git'] } },
    { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['git', 42] } },
    { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['git', 'status'], scope: 'session' } },
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host: '*.example.test', action: 'allow' } } },
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'api.example.test', action: 'deny' } } },
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'api.example.test', action: 'accept' } } },
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'api.example.test', action: 'allow', scope: 'all' } } },
    { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['git', 'status'] }, applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'api.example.test', action: 'allow' } } },
  ]
  for (const decision of malformed) {
    answer = { decision }
    await assert.rejects(f.server.request('item/commandExecution/requestApproval', params), /APPROVAL_EXPIRED/)
  }
  answer = { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['git', 'status'] } } }
  await assert.rejects(f.server.request('item/fileChange/requestApproval', params), /APPROVAL_EXPIRED/)
  await assert.rejects(f.server.request('item/commandExecution/requestApproval', { threadId: 'thread', turnId: 'turn', itemId: 'item' }), /APPROVAL_EXPIRED/)
  answer = { decision: 'accept', scope: 'all' }
  await assert.rejects(f.server.request('item/commandExecution/requestApproval', params), /APPROVAL_EXPIRED/)
  await f.stop()
})

test('unknown/experimental requests fail; permission escalation and elicitation receive safe stable responses', async () => {
  let approvals = 0
  const f = fixture({ onServerRequest: async () => { approvals++; return {} } })
  await assert.rejects(f.server.request('future/request', { payload: 'secret' }), /server request unsupported/)
  await assert.rejects(f.server.request('item/tool/requestUserInput', {}), /server request unsupported/)
  assert.deepEqual(await f.server.request('item/permissions/requestApproval', {}), { permissions: {}, scope: 'turn' })
  assert.deepEqual(await f.server.request('mcpServer/elicitation/request', {}), { action: 'cancel', content: null, _meta: null })
  assert.equal(approvals, 0)
  assert.equal(serverRequestKind('item/commandExecution/requestApproval'), 'approval')
  await f.stop()
})

test('start/resume explicitly send stable safety policy and reject mismatched receipts', async () => {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  const f = fixture()
  f.server.onRequest(async (method, params) => {
    requests.push({ method, params })
    if (method === 'initialize') return handshake
    if (method === 'thread/start') return receipt()
    return { ...receipt('wrong-thread') }
  })
  await f.connection.initialize()
  assert.equal((await f.connection.startThread('/tmp/work', 'test-model')).id, 'thread')
  await assert.rejects(f.connection.resumeThread('thread', '/tmp/work'), /identity receipt mismatch/)
  const initialize = requests[0]!.params
  assert.deepEqual(initialize.capabilities, { experimentalApi: false, requestAttestation: false })
  for (const request of requests.slice(1)) {
    assert.equal(request.params.sandbox, 'workspace-write')
    assert.equal(request.params.approvalPolicy, 'on-request')
    assert.equal(request.params.approvalsReviewer, 'user')
  }
  f.server.onRequest(async () => ({ ...receipt(), approvalPolicy: 'never' }))
  await assert.rejects(f.connection.startThread('/tmp/work'), /permission receipt mismatch/)
  await f.stop()
})

test('only ACKs time out; idle connection remains usable and disposal waits for range and command outcome', async () => {
  const f = fixture({}, 20)
  f.server.onRequest(async (method) => method === 'initialize' ? handshake : deferred<unknown>().promise)
  await f.connection.initialize()
  await assert.rejects(f.connection.request('turn/start', {}), /DELIVERY_UNKNOWN/)
  f.server.onRequest(async () => ({ alive: true }))
  assert.deepEqual(await f.connection.request('thread/read', {}), { alive: true })
  let disposed = false
  const disposal = f.connection.dispose().then(() => { disposed = true })
  await nextTick()
  assert.deepEqual(f.calls, ['terminate', 'waitForExit'])
  assert.equal(disposed, false)
  f.range.resolve(true)
  await nextTick()
  assert.equal(disposed, false)
  f.done.resolve({ exitCode: 0, signal: null })
  await disposal
  assert.equal(disposed, true)
  await f.stop()
})

test('closing expires unanswered approval; late resolution cannot approve a closed connection', async () => {
  const answer = deferred<unknown>()
  const f = fixture({ onServerRequest: async () => answer.promise })
  const request = f.server.request('item/fileChange/requestApproval', { threadId: 'thread', turnId: 'turn', itemId: 'item' })
  const rejected = assert.rejects(request, /APPROVAL_EXPIRED/)
  await nextTick()
  const disposal = f.connection.dispose()
  await rejected
  answer.resolve({ decision: 'accept' })
  f.range.resolve(true); f.done.resolve({ exitCode: 0, signal: null })
  await disposal
  await f.stop()
})

test('malformed unknown runtime fields cannot become authoritative turns', () => {
  assert.throws(() => normalizeTurn({ ...turn('id'), status: 'invented-terminal' }), /invalid turn status/)
  assert.throws(() => normalizeTurn({ ...turn('id'), items: [{ id: 'item', type: 'agentMessage', text: 42 }] }), /invalid agent message/)
  assert.equal(matchTurnTerminal({ threadId: 'thread', turn: turn('id', 'inProgress') }, 'thread', 'id'), null)
})

test('production factory uses bundled wrapper, current Node and the host subprocess without global CLI lookup', async () => {
  const f = fixture()
  const specs: SubprocessSpawnSpec[] = []
  const subprocess: Pick<Context['subprocess'], 'spawn'> = { spawn(spec) { specs.push(spec); return f.handle } }
  // Context owns additional service methods; this test only substitutes the consumed spawn seam.
  const factory = createConnectionFactory({ subprocess: subprocess as Context['subprocess'] })
  const lifetime = new AbortController()
  const connection = await factory({ cwd: '/tmp/work', generation: 3, signal: lifetime.signal, rpcAckTimeoutMs: 1000, graceMs: 200 }, {
    onNotification() {}, onServerRequest: async () => ({ decision: 'decline' }), onExit() {},
  })
  assert.equal(specs[0]?.argv[0], process.execPath)
  assert.match(specs[0]!.argv[1]!, /@openai\/codex\/bin\/codex\.js$/)
  assert.equal(specs[0]?.argv[2], 'app-server')
  assert.equal(specs[0]?.signal, lifetime.signal)
  assert.equal(specs[0]?.env, undefined)
  assert.deepEqual(specs[0]?.stdio, { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
  f.range.resolve(true); f.done.resolve({ exitCode: 0, signal: null })
  await connection.dispose()
  await f.stop()
})

test('mismatched authoritative read and steer identities reject instead of changing the selected operation', async () => {
  const f = fixture()
  f.server.onRequest(async method => {
    if (method === 'initialize') return handshake
    if (method === 'thread/read') return receipt('wrong-thread')
    return { turnId: 'wrong-turn' }
  })
  await f.connection.initialize()
  await assert.rejects(f.connection.readThread('thread'), /identity mismatch/)
  await assert.rejects(f.connection.steer('thread', 'turn', 'follow-up'), /target receipt mismatch/)
  await f.stop()
})

test('command exit releases pending ACKs and notifies the connection owner exactly once', async () => {
  let exits = 0
  const f = fixture({ onExit() { exits++ } })
  f.server.onRequest(async method => method === 'initialize' ? handshake : deferred<unknown>().promise)
  await f.connection.initialize()
  const request = f.connection.request('turn/start', {})
  const rejected = assert.rejects(request, /PROCESS_EXITED/)
  f.done.resolve({ exitCode: 1, signal: null })
  await rejected
  await nextTick()
  assert.equal(exits, 1)
  await assert.rejects(f.connection.request('thread/read', {}), /PROCESS_EXITED/)
  await f.stop()
  assert.equal(exits, 1)
})

test('callback rejection is owned, terminates its process range and reports a payload-free cleanup error', async () => {
  const f = fixture({ onNotification: async () => { throw new Error('secret-payload-token') } })
  f.server.notify('item/agentMessage/delta', { delta: 'private-payload' })
  await nextTick()
  assert.ok(f.calls.includes('terminate'))
  f.range.resolve(true); f.done.resolve({ exitCode: 0, signal: null })
  await assert.rejects(f.connection.dispose(), error => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /notification callback failed/)
    assert.doesNotMatch(error.message, /secret|private/)
    return true
  })
  f.server.close(); f.stdin.destroy(); f.stdout.destroy(); f.stderr.destroy()
})
