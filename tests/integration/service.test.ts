import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test, { after } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { parseConfig } from '../../src/config.ts'
import type { StandbyHost } from '../../src/host/adapter.ts'
import { fail } from '../../src/host/seams.ts'
import { StandbyRepository } from '../../src/persistence/repository.ts'
import type { CodexCallbacks, CodexConnection, CodexLaunchOptions, NormalizedThread, NormalizedTurn } from '../../src/protocol/adapter.ts'
import { StandbyService } from '../../src/service/standby-service.ts'
import type { AgentId, CommitInput, ParentIdentity, RequestId, ThreadId, TurnId } from '../../src/types.ts'

// Fake inference and host, real temporary disk, OS fsync/rename and repository lock.
const roots: string[] = []
after(async () => { for (const root of roots) { assert.ok(resolve(root).startsWith(join(tmpdir(), 'standby-service-'))); await rm(root, { recursive: true, force: true }) } })
function deferred<T = void>() { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const isError = (reason: string) => (error: unknown): boolean => typeof error === 'object' && error !== null && 'code' in error && error.code === `codexStandby/${reason}`
async function until(condition: () => boolean, message = 'condition did not settle'): Promise<void> {
  const deadline = Date.now() + 4000
  while (!condition()) { if (Date.now() > deadline) throw new Error(message); await new Promise<void>(resolve => setTimeout(resolve, 5)) }
}
async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try { return await Promise.race([promise, new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error('operation did not settle')), 4000) })]) } finally { if (timer) clearTimeout(timer) }
}

class FakeConnection implements CodexConnection {
  readonly calls: { method: string; args: string[] }[] = []
  turns: NormalizedTurn[] = []
  nextTurn = 1
  failDispose = false
  interruptGate: Promise<void> | undefined
  interruptEntered = deferred()
  initializeGate: Promise<void> | undefined
  readGate: Promise<void> | undefined
  readEntered = deferred()
  readonly id = 'known-thread'
  constructor(readonly options: CodexLaunchOptions, readonly callbacks: CodexCallbacks) {}
  private call(method: string, ...args: string[]): void { this.calls.push({ method, args }) }
  private thread(cwd = this.options.cwd): NormalizedThread { return { id: this.id, cwd, ephemeral: false, model: 'fake-model', turns: structuredClone(this.turns) } }
  async initialize(): Promise<void> {
    this.call('initialize')
    if (this.initializeGate) {
      if (this.options.signal.aborted) throw new Error('aborted')
      await Promise.race([this.initializeGate, new Promise<void>((_, reject) => this.options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))])
    }
  }
  async startThread(cwd: string): Promise<NormalizedThread> { this.call('thread.start', cwd); return this.thread(cwd) }
  async resumeThread(threadId: string, cwd: string): Promise<NormalizedThread> { this.call('thread.resume', threadId, cwd); return this.thread(cwd) }
  async readThread(threadId: string): Promise<NormalizedThread> {
    this.call('thread.read', threadId); this.readEntered.resolve()
    if (this.readGate) {
      if (this.options.signal.aborted) throw new Error('aborted')
      await Promise.race([this.readGate, new Promise<void>((_, reject) => this.options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))])
    }
    return this.thread()
  }
  async startTurn(threadId: string, text: string): Promise<NormalizedTurn> {
    this.call('turn.start', threadId, text)
    const turn: NormalizedTurn = { id: `turn-${this.nextTurn++}`, status: 'inProgress', items: [], error: null }
    this.turns.push(turn)
    return structuredClone(turn)
  }
  async steer(threadId: string, turnId: string, text: string): Promise<{ turnId: string }> { this.call('turn.steer', threadId, turnId, text); return { turnId } }
  async interrupt(threadId: string, turnId: string): Promise<void> { this.call('turn.interrupt', threadId, turnId); this.interruptEntered.resolve(); if (this.interruptGate) await this.interruptGate; await this.terminal(turnId, 'interrupted') }
  async request(method: string): Promise<unknown> { this.call(method); throw new Error('unexpected request') }
  async dispose(): Promise<void> { this.call('dispose'); if (this.failDispose) throw new Error('fake process range cleanup failed') }
  async terminal(id: string, status: 'completed' | 'failed' | 'interrupted' = 'completed', text = 'fake final'): Promise<void> {
    const turn = this.turns.find(value => value.id === id) ?? { id, status, items: [], error: null }
    turn.status = status
    turn.items = [{ id: `answer-${id}`, type: 'agentMessage', text, phase: 'final_answer', payload: { id: `answer-${id}`, type: 'agentMessage', text, phase: 'final_answer' } }]
    turn.error = status === 'failed' ? { message: 'fake failure' } : null
    await this.callbacks.onNotification('turn/completed', { threadId: this.id, turn: structuredClone(turn) })
  }
}

async function environment(t: test.TestContext, options: { fault?: (stage: string) => void | Promise<void>; initializeGate?: Promise<void>; archiveCheckIntervalMs?: number } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'standby-service-')); roots.push(root)
  const workspace = join(root, 'workspace'); await mkdir(workspace)
  const parent: ParentIdentity = { hostProfileId: 'trusted-profile', parentSessionId: 'parent-one', workspaceId: 'workspace-one', cwdRealpath: await realpath(workspace) }
  let operator = true
  const caller = new Context() // Invocation authorization is the controlled host fixture below.
  const archived = new Set<string>()
  const host: StandbyHost = { profileId: parent.hostProfileId, storeRoot: join(root, 'store'), codexHomeFingerprint: 'trusted-home', async identity() { return parent }, archived: id => archived.has(id), requireOperator: () => { if (!operator) fail('ACCESS_DENIED', 'Operator required.', 'operator') } }
  let repository = await StandbyRepository.open(host.storeRoot, { fault: options.fault })
  const connections: FakeConnection[] = []
  const diagnostics: string[] = []
  const config = parseConfig({ maxProcesses: 2, idleProcessTtlMs: 600000, eventFlushIntervalMs: 1, interruptGraceMs: 100, disposeGraceMs: 100, archiveCheckIntervalMs: options.archiveCheckIntervalMs ?? 1000 })
  const factory = async (launch: CodexLaunchOptions, callbacks: CodexCallbacks) => { const connection = new FakeConnection(launch, callbacks); connection.initializeGate = options.initializeGate; connection.nextTurn = connections.reduce((total, value) => total + value.turns.length, 0) + 1; connections.push(connection); return connection }
  let service = new StandbyService({ host, repository, config, factory, diagnostic: (_id, stage, code) => diagnostics.push(`${stage}:${code}`) })
  t.after(async () => { try { await service.dispose() } catch { await repository.close() } })
  return { root, parent, host, config, connections, diagnostics, caller, archived, setOperator: (value: boolean) => { operator = value }, get repository() { return repository }, get service() { return service }, async reopen(afterCommitFailure = false) { try { await service.dispose() } catch (error) { if (!afterCommitFailure) throw error; await repository.close() } repository = await StandbyRepository.open(host.storeRoot); service = new StandbyService({ host, repository, config, factory, diagnostic: (_id, stage, code) => diagnostics.push(`${stage}:${code}`) }); await service.recover() } }
}
async function running(env: Awaited<ReturnType<typeof environment>>, prompt = 'first') {
  const receipt = await env.service.create(env.parent, { request_id: 'create-one', name: 'standby', prompt }, 'human')
  await until(() => env.repository.get(receipt.agentId).record.execution === 'running')
  return receipt
}

function storedCreation(parent: ParentIdentity, id: AgentId): CommitInput {
  const at = new Date().toISOString()
  return { facts: [{ type: 'created', record: { schemaVersion: 1, agentId: id, name: 'stored', ...parent, codexThreadId: 'known-thread' as ThreadId, codexHomeFingerprint: 'trusted-home', runtimeVersion: '0.153.4', lifecycle: 'active', execution: 'starting', queuePaused: false, parentFrozen: false, activeTurnId: 'known-turn' as TurnId, lastOutcome: null, nextEventSeq: 1, revision: 0, generation: 1, createdAt: at, updatedAt: at, actualModel: 'fake-model', diagnosticCode: null }, message: { messageId: 'stored-message' as never, agentId: id, requestId: 'stored-request' as RequestId, source: 'human', deliveryMode: 'queue', text: 'uncertain inference', state: 'dispatch_prepared', codexTurnId: 'known-turn' as TurnId, enqueuedSeq: 1, createdAt: at, replacesMessageId: null } }, { type: 'intent.prepared', intent: { operationId: 'stored-intent', kind: 'turn.start', generation: 1, messageId: 'stored-message' as never, turnId: 'known-turn' as TurnId, approvalId: null, state: 'prepared', createdAt: at } }] }
}

test('durable create/send dedup, hash conflict, trusted profile and parent ownership', async t => {
  const env = await environment(t)
  const first = await running(env)
  const repeat = await env.service.create(env.parent, { request_id: 'create-one', name: 'standby', prompt: 'first' }, 'human')
  assert.deepEqual(repeat, first)
  await assert.rejects(env.service.create(env.parent, { request_id: 'create-one', name: 'changed', prompt: 'first' }, 'human'), isError('REQUEST_ID_CONFLICT'))
  const input = { request_id: 'send-one', agent_id: first.agentId, message: 'queued second' }
  const [send, duplicate] = await Promise.all([env.service.send(env.parent, input, 'parent_agent'), env.service.send(env.parent, input, 'parent_agent')])
  assert.deepEqual(send, duplicate)
  assert.equal(env.repository.get(first.agentId).messages.length, 2)
  const document = env.repository.get(first.agentId)
  assert.equal(document.requests.find(value => value.receipt.requestId === 'send-one')?.receipt.revision, send.revision)
  for (const patch of [{ parentSessionId: 'forged' }, { workspaceId: 'forged' }, { cwdRealpath: join(env.root, 'forged') }, { hostProfileId: 'forged' }]) {
    const forged = { ...env.parent, ...patch }
    await assert.rejects(env.service.send(forged, { ...input, request_id: 'forged' }, 'human'), isError('ACCESS_DENIED'))
    assert.throws(() => env.service.snapshot(forged, first.agentId), isError('ACCESS_DENIED'))
  }
  await assert.rejects(env.service.create({ ...env.parent, hostProfileId: 'forged' }, { request_id: 'forged-create', name: 'forged', prompt: 'fixture' }, 'human'), isError('ACCESS_DENIED'))
  assert.equal(document.record.hostProfileId, env.host.profileId)
  assert.equal(document.record.parentSessionId, env.parent.parentSessionId)
  assert.equal(env.service.list({ ...env.parent, parentSessionId: 'other' }).records.length, 0)
  await assert.rejects(StandbyRepository.open(env.host.storeRoot), isError('STORE_LOCKED'))
  await env.reopen()
  assert.deepEqual(await env.service.send(env.parent, input, 'parent_agent'), send)
  assert.equal(env.connections.length, 1)
})

test('workspace must exist as canonical real directory', async t => {
  const env = await environment(t)
  const link = join(env.root, 'workspace-link'); await symlink(env.parent.cwdRealpath, link)
  for (const cwdRealpath of [join(env.root, 'missing'), link]) await assert.rejects(env.service.create({ ...env.parent, cwdRealpath }, { request_id: `invalid-${cwdRealpath}`, name: 'standby', prompt: 'fixture' }, 'human'), isError('WORKSPACE_UNAVAILABLE'))
  assert.equal(env.connections.length, 0)
  assert.equal(env.repository.list().length, 0)
})

test('FIFO messages, failed terminal pauses pending queue until explicit resume', async t => {
  const env = await environment(t)
  const created = await running(env)
  await env.service.send(env.parent, { request_id: 'send-two', agent_id: created.agentId, message: 'second' }, 'human')
  await env.service.send(env.parent, { request_id: 'send-three', agent_id: created.agentId, message: 'third' }, 'human')
  const connection = env.connections[0]!
  assert.deepEqual(connection.calls.filter(value => value.method === 'turn.start').map(value => value.args[1]), ['first'])
  await connection.terminal('turn-1')
  await until(() => env.repository.get(created.agentId).record.activeTurnId === 'turn-2')
  await connection.terminal('turn-2', 'failed')
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(env.repository.get(created.agentId).record.queuePaused, true)
  assert.deepEqual(connection.calls.filter(value => value.method === 'turn.start').map(value => value.args[1]), ['first', 'second'])
  await env.service.queue(env.parent, { request_id: 'resume', agent_id: created.agentId, action: 'resume' })
  await until(() => env.repository.get(created.agentId).record.activeTurnId === 'turn-3')
  assert.deepEqual(connection.calls.filter(value => value.method === 'turn.start').map(value => value.args[1]), ['first', 'second', 'third'])
  await connection.terminal('turn-3')
})

test('restart performs no inference; unknown delivery retained, inspect reads original thread only', async t => {
  const env = await environment(t)
  const id = 'stored-agent' as AgentId
  await env.repository.commit(id, storedCreation(env.parent, id))
  await env.reopen()
  assert.equal(env.connections.length, 0)
  let document = env.repository.get(id)
  assert.equal(document.record.execution, 'recovery_required')
  assert.equal(document.record.queuePaused, true)
  assert.equal(document.messages[0]?.state, 'delivery_unknown')
  assert.equal(document.intents[0]?.state, 'unknown')
  await assert.rejects(env.service.queue(env.parent, { request_id: 'resume-unknown', agent_id: id, action: 'resume' }), isError('DELIVERY_UNKNOWN'))
  const inspected = await bounded(env.service.reconcile(env.parent, { request_id: 'inspect', agent_id: id, action: 'inspect' }))
  const connection = env.connections[0]!
  assert.ok(connection.calls.some(value => value.method === 'thread.resume' && value.args[0] === 'known-thread'))
  assert.ok(connection.calls.some(value => value.method === 'thread.read' && value.args[0] === 'known-thread'))
  assert.equal(connection.calls.filter(value => value.method === 'thread.start' || value.method === 'turn.start').length, 0)
  document = env.repository.get(id)
  assert.equal(document.record.codexThreadId, 'known-thread')
  assert.equal(document.record.queuePaused, true)
  assert.equal(document.requests.find(value => value.receipt.requestId === 'inspect')?.receipt.revision, inspected.revision)
  assert.deepEqual(await env.service.reconcile(env.parent, { request_id: 'inspect', agent_id: id, action: 'inspect' }), inspected)
})

test('inspect ingress does not deadlock later mutations while known thread read is delayed', async t => {
  const env = await environment(t)
  const id = 'stored-agent' as AgentId
  await env.repository.commit(id, storedCreation(env.parent, id)); await env.service.recover()
  // First inspect opens the original mapping; the next one blocks a fake thread/read.
  await env.service.reconcile(env.parent, { request_id: 'inspect-one', agent_id: id, action: 'inspect' })
  const connection = env.connections[0]!
  const read = deferred(); connection.readGate = read.promise; connection.readEntered = deferred()
  const inspection = env.service.reconcile(env.parent, { request_id: 'inspect-two', agent_id: id, action: 'inspect' })
  await connection.readEntered.promise
  const rename = env.service.rename(env.parent, { request_id: 'rename', agent_id: id, name: 'after inspect' })
  read.resolve()
  await bounded(Promise.all([inspection, rename]))
  assert.equal(env.repository.get(id).record.name, 'after inspect')
})

test('watch registers before replay, resumes without gaps, and disposal wakes pending next', async t => {
  const env = await environment(t)
  const receipt = await running(env)
  const abort = new AbortController()
  const watch = env.service.watch(env.parent, receipt.agentId, 0, abort.signal)[Symbol.asyncIterator]()
  const ready = await watch.next(); assert.equal(ready.value?.kind, 'ready')
  await env.service.send(env.parent, { request_id: 'during-replay', agent_id: receipt.agentId, message: 'second' }, 'human')
  const events: number[] = []
  events.push((await watch.next()).value!.kind === 'event' ? 1 : 0)
  const live = (await watch.next()).value!
  assert.equal(live.kind, 'event'); if (live.kind === 'event') events.push(live.event.seq)
  assert.deepEqual(events, [1, 2])
  await watch.return?.()
  const resumed = env.service.watch(env.parent, receipt.agentId, 1, abort.signal)[Symbol.asyncIterator]()
  await resumed.next()
  const replay = (await resumed.next()).value!; assert.equal(replay.kind, 'event'); if (replay.kind === 'event') assert.equal(replay.event.seq, 2)
  const pending = resumed.next()
  await env.service.dispose()
  assert.equal((await bounded(pending)).done, true)
})

test('watch stops bounded backlog and can resume from durable event sequence', async t => {
  const env = await environment(t)
  const receipt = await running(env)
  const abort = new AbortController()
  const watch = env.service.watch(env.parent, receipt.agentId, 1, abort.signal)[Symbol.asyncIterator]()
  await watch.next()
  await env.repository.commit(receipt.agentId, { facts: [], events: Array.from({ length: 1025 }, (_, index) => ({ generation: 1, turnId: null, itemId: null, kind: 'tool.activity' as const, data: index })) })
  await assert.rejects(watch.next(), isError('PROCESS_EXITED'))
  const replay = env.service.events(env.parent, receipt.agentId, undefined, 200)
  assert.equal(replay.highWater, 1026)
  assert.equal(replay.events.length, 200)
  assert.ok(replay.nextCursor)
})

test('archive rejects running; restore retains same thread and requires explicit queued resume', async t => {
  const env = await environment(t)
  const receipt = await running(env)
  await assert.rejects(env.service.archive(env.parent, { request_id: 'archive-running', agent_id: receipt.agentId }), isError('DELIVERY_UNKNOWN'))
  await env.connections[0]!.terminal('turn-1')
  await env.service.archive(env.parent, { request_id: 'archive-idle', agent_id: receipt.agentId })
  assert.equal(env.service.list(env.parent).records.length, 0)
  assert.equal(env.service.list(env.parent, undefined, undefined, true).records.length, 1)
  await env.service.restore(env.parent, { request_id: 'restore', agent_id: receipt.agentId })
  assert.equal(env.repository.get(receipt.agentId).record.codexThreadId, 'known-thread')
  assert.equal(env.repository.get(receipt.agentId).record.queuePaused, true)
  assert.equal(env.connections.length, 1)
  await env.service.send(env.parent, { request_id: 'restore-send', agent_id: receipt.agentId, message: 'restored turn', resume_queue: true }, 'human')
  await until(() => env.repository.get(receipt.agentId).record.execution === 'running')
  const connection = env.connections[1]!
  assert.ok(connection.calls.some(value => value.method === 'thread.resume' && value.args[0] === 'known-thread'))
  assert.equal(connection.calls.filter(value => value.method === 'thread.start').length, 0)
})

test('parent archive freezes running owner and rejects future inference', async t => {
  const env = await environment(t)
  const receipt = await running(env)
  env.archived.add(env.parent.parentSessionId)
  await env.service.freezeParent(env.parent.parentSessionId)
  await until(() => env.connections[0]!.calls.some(value => value.method === 'dispose'))
  assert.equal(env.repository.get(receipt.agentId).record.parentFrozen, true)
  await assert.rejects(env.service.send(env.parent, { request_id: 'archived-send', agent_id: receipt.agentId, message: 'do not infer' }, 'human'), isError('AGENT_ARCHIVED'))
  assert.equal(env.connections[0]!.calls.filter(value => value.method === 'turn.start').length, 1)
})

test('unarchive at write ingress thaws ownership but holds FIFO until an explicit resume send', async t => {
  const env = await environment(t)
  const receipt = await running(env)
  await env.service.send(env.parent, { request_id: 'held-before-archive', agent_id: receipt.agentId, message: 'held second' }, 'human')
  env.archived.add(env.parent.parentSessionId)
  await env.service.freezeParent(env.parent.parentSessionId)
  await until(() => env.repository.get(receipt.agentId).record.activeTurnId === null && env.connections[0]!.calls.some(call => call.method === 'dispose'))
  env.archived.delete(env.parent.parentSessionId)
  await env.service.send(env.parent, { request_id: 'held-after-unarchive', agent_id: receipt.agentId, message: 'held third' }, 'human')
  let document = env.repository.get(receipt.agentId)
  assert.equal(document.record.parentFrozen, false)
  assert.equal(document.record.queuePaused, true)
  assert.equal(document.record.execution, 'paused')
  assert.deepEqual(document.messages.map(message => message.state), ['cancelled', 'queued', 'queued'])
  assert.equal(env.connections.length, 1)
  await env.service.send(env.parent, { request_id: 'explicit-unarchive-resume', agent_id: receipt.agentId, message: 'fourth', resume_queue: true }, 'human')
  await until(() => env.connections.length === 2 && env.repository.get(receipt.agentId).record.execution === 'running')
  document = env.repository.get(receipt.agentId)
  assert.equal(document.record.codexThreadId, 'known-thread')
  assert.equal(env.connections[1]!.calls.filter(call => call.method === 'thread.start').length, 0)
  assert.deepEqual(env.connections[1]!.calls.find(call => call.method === 'turn.start')?.args, ['known-thread', 'held second'])
  assert.equal(document.messages.filter(message => message.state === 'queued').length, 2)
})

test('independent archive scanner detects unarchive without writes and never resumes FIFO', async t => {
  const env = await environment(t, { archiveCheckIntervalMs: 10 })
  const receipt = await running(env)
  await env.service.send(env.parent, { request_id: 'scanner-pending', agent_id: receipt.agentId, message: 'remain queued' }, 'human')
  env.archived.add(env.parent.parentSessionId)
  await until(() => env.repository.get(receipt.agentId).record.parentFrozen)
  await until(() => env.repository.get(receipt.agentId).record.activeTurnId === null)
  env.archived.delete(env.parent.parentSessionId)
  await until(() => !env.repository.get(receipt.agentId).record.parentFrozen)
  assert.equal(env.repository.get(receipt.agentId).record.queuePaused, true)
  assert.equal(env.repository.get(receipt.agentId).messages[1]?.state, 'queued')
  assert.equal(env.connections.length, 1)
})

test('unarchive while archive interrupt waits retains stopping and late terminal remains paused', async t => {
  const env = await environment(t)
  const receipt = await running(env)
  const connection = env.connections[0]!
  const gate = deferred(); connection.interruptGate = gate.promise
  env.archived.add(env.parent.parentSessionId)
  await bounded(env.service.freezeParent(env.parent.parentSessionId)); await connection.interruptEntered.promise
  env.archived.delete(env.parent.parentSessionId)
  await bounded(env.service.rename(env.parent, { request_id: 'rename-thaws', agent_id: receipt.agentId, name: 'unarchived' }))
  assert.equal(env.repository.get(receipt.agentId).record.parentFrozen, false)
  assert.equal(env.repository.get(receipt.agentId).record.execution, 'stopping')
  await assert.rejects(env.service.send(env.parent, { request_id: 'early-resume', agent_id: receipt.agentId, message: 'held', resume_queue: true }, 'human'), isError('DELIVERY_UNKNOWN'))
  await connection.terminal('turn-1', 'completed', 'won interrupt race')
  assert.equal(env.repository.get(receipt.agentId).record.execution, 'stopping')
  assert.equal(env.repository.get(receipt.agentId).record.activeTurnId, null)
  await assert.rejects(env.service.queue(env.parent, { request_id: 'terminal-before-interrupt-ack', agent_id: receipt.agentId, action: 'resume' }), isError('DELIVERY_UNKNOWN'))
  gate.resolve()
  await until(() => connection.calls.some(call => call.method === 'dispose'))
  const record = env.repository.get(receipt.agentId).record
  assert.equal(record.parentFrozen, false)
  assert.equal(record.queuePaused, true)
  assert.equal(record.execution, 'paused')
  assert.equal(record.lastOutcome?.status, 'completed')
  assert.equal(connection.calls.filter(call => call.method === 'turn.start').length, 1)
})

test('startup reads current archive membership and clears stale frozen flags without inference', async t => {
  const env = await environment(t)
  for (const execution of ['paused', 'recovery_required', 'unavailable'] as const) {
    const id = `startup-${execution}` as AgentId
    const input = storedCreation(env.parent, id)
    input.facts = [input.facts[0]!]
    const created = input.facts[0]!
    assert.equal(created.type, 'created')
    if (created.type !== 'created') throw new Error('fixture creation missing')
    Object.assign(created.record, { execution, parentFrozen: true, queuePaused: true, activeTurnId: null })
    Object.assign(created.message, { state: 'queued', codexTurnId: null })
    await env.repository.commit(id, input)
  }
  await env.service.recover()
  for (const document of env.repository.list()) {
    assert.equal(document.record.parentFrozen, false)
    assert.equal(document.record.queuePaused, true)
    assert.equal(document.record.execution, document.record.agentId.slice('startup-'.length))
    assert.equal(document.messages[0]?.state, 'queued')
  }
  env.archived.add(env.parent.parentSessionId); await env.service.recover()
  assert.ok(env.repository.list().every(document => document.record.parentFrozen))
  assert.equal(env.connections.length, 0)
})

test('approval requires operator and reply preparation includes durable request receipt', async t => {
  const env = await environment(t)
  const receipt = await running(env)
  const connection = env.connections[0]!
  const native = connection.callbacks.onServerRequest('item/commandExecution/requestApproval', { threadId: 'known-thread', turnId: 'turn-1', itemId: 'command-one', command: 'echo fixture', cwd: env.parent.cwdRealpath, availableDecisions: ['decline'] }, 'local-token')
  void native.catch(() => undefined)
  await until(() => env.repository.get(receipt.agentId).approvals.length === 1)
  const approvalId = env.repository.get(receipt.agentId).approvals[0]!.approvalId
  const input = { request_id: 'approval-one', agent_id: receipt.agentId, approval_id: approvalId, decision: 'decline' as const }
  env.setOperator(false)
  assert.throws(() => env.service.approve(env.parent, input, env.caller), isError('ACCESS_DENIED'))
  assert.equal(env.repository.get(receipt.agentId).approvals[0]?.state, 'pending')
  await env.service.queue(env.parent, { request_id: 'pause-approval', agent_id: receipt.agentId, action: 'pause' })
  assert.equal(env.repository.get(receipt.agentId).record.execution, 'waiting_approval')
  await env.service.queue(env.parent, { request_id: 'resume-approval', agent_id: receipt.agentId, action: 'resume' })
  assert.equal(env.repository.get(receipt.agentId).record.execution, 'waiting_approval')
  env.setOperator(true)
  const accepted = await env.service.approve(env.parent, input, env.caller)
  assert.deepEqual(await native, { decision: 'decline' })
  const lines = (await readFile(join(env.host.storeRoot, 'agents', receipt.agentId, 'journal.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { payload: { input: CommitInput } })
  const transaction = lines.find(line => line.payload.input.facts.some(fact => fact.type === 'approval.changed' && fact.state === 'reply_prepared'))!
  assert.equal(transaction.payload.input.request?.receipt.requestId, 'approval-one')
  assert.equal(transaction.payload.input.request?.receipt.revision, accepted.revision)
  assert.deepEqual(await env.service.approve(env.parent, input, env.caller), accepted)
  await env.reopen()
  assert.deepEqual(await env.service.approve(env.parent, input, env.caller), accepted)
  await assert.rejects(env.service.approve(env.parent, { ...input, decision: 'accept' }, env.caller), isError('REQUEST_ID_CONFLICT'))
})

test('ambiguous durable approval append recovers original receipt and never replays response', async t => {
  let armed = false
  const env = await environment(t, { fault: stage => { if (armed && stage === 'journal.afterSync') { armed = false; throw new Error('crash after approval append fsync') } } })
  const created = await running(env)
  const native = env.connections[0]!.callbacks.onServerRequest('item/fileChange/requestApproval', { threadId: 'known-thread', turnId: 'turn-1', itemId: 'file-one', availableDecisions: ['decline'] }, 'opaque-file-token')
  void native.catch(() => undefined)
  await until(() => env.repository.get(created.agentId).approvals.length === 1)
  const input = { request_id: 'approval-ambiguous', agent_id: created.agentId, approval_id: env.repository.get(created.agentId).approvals[0]!.approvalId, decision: 'decline' as const }
  armed = true
  await assert.rejects(env.service.approve(env.parent, input, env.caller), isError('STORE_WRITE_FAILED'))
  // Test teardown explicitly releases the failed single-process owner's lock to emulate exit;
  // production service.dispose deliberately retains it on persistence/cleanup failure.
  await env.reopen(true)
  await assert.rejects(native, isError('APPROVAL_EXPIRED'))
  const restored = env.repository.get(created.agentId)
  const durable = restored.requests.find(value => value.receipt.requestId === input.request_id)!.receipt
  assert.deepEqual(await env.service.approve(env.parent, input, env.caller), durable)
  assert.equal(restored.approvals[0]?.state, 'expired')
  assert.equal(env.connections.length, 1)
})

test('stop and concurrent queue resume cannot remove the stopping gate', async t => {
  const env = await environment(t)
  const receipt = await running(env)
  await env.service.send(env.parent, { request_id: 'stop-pending', agent_id: receipt.agentId, message: 'second' }, 'human')
  const connection = env.connections[0]!
  const gate = deferred(); connection.interruptGate = gate.promise
  const stop = env.service.stop(env.parent, { request_id: 'stop', agent_id: receipt.agentId })
  const resume = env.service.queue(env.parent, { request_id: 'resume-during-stop', agent_id: receipt.agentId, action: 'resume' })
  await stop
  await assert.rejects(resume, isError('DELIVERY_UNKNOWN'))
  await connection.interruptEntered.promise
  assert.equal(env.repository.get(receipt.agentId).record.execution, 'stopping')
  assert.equal(env.repository.get(receipt.agentId).record.queuePaused, true)
  gate.resolve()
  await until(() => env.repository.get(receipt.agentId).record.activeTurnId === null)
  assert.equal(connection.calls.filter(value => value.method === 'turn.start').length, 1)
  assert.equal(env.repository.get(receipt.agentId).record.queuePaused, true)
})

test('dispose drains accepted in-flight journal transaction before releasing profile lock', async t => {
  let armed = false
  const entered = deferred(); const release = deferred()
  const env = await environment(t, { fault: async stage => { if (armed && stage === 'journal.beforeSync') { armed = false; entered.resolve(); await release.promise } } })
  const created = await running(env)
  armed = true
  const rename = env.service.rename(env.parent, { request_id: 'rename-drain', agent_id: created.agentId, name: 'durably drained' })
  await entered.promise
  const disposing = env.service.dispose()
  await assert.rejects(StandbyRepository.open(env.host.storeRoot), isError('STORE_LOCKED'))
  release.resolve()
  const receipt = await bounded(rename)
  await bounded(disposing)
  const reopened = await StandbyRepository.open(env.host.storeRoot)
  try {
    assert.equal(reopened.get(created.agentId).record.name, 'durably drained')
    assert.equal(reopened.get(created.agentId).requests.find(value => value.receipt.requestId === 'rename-drain')?.receipt.revision, receipt.revision)
  } finally { await reopened.close() }
})

test('dispose cancels explicit inspect read before joining its ingress transaction', async t => {
  const env = await environment(t)
  const created = await running(env)
  await env.connections[0]!.terminal('turn-1')
  const connection = env.connections[0]!
  const gate = deferred(); connection.readGate = gate.promise; connection.readEntered = deferred()
  const inspect = env.service.reconcile(env.parent, { request_id: 'dispose-inspect', agent_id: created.agentId, action: 'inspect' })
  void inspect.catch(() => undefined)
  await connection.readEntered.promise
  await bounded(env.service.dispose())
  await assert.rejects(inspect, /aborted/)
  assert.equal(connection.options.signal.aborted, true)
  const reopened = await StandbyRepository.open(env.host.storeRoot); await reopened.close()
})

test('dispose aborts an in-flight dispatch before joining scheduler and releases lock', async t => {
  const gate = deferred()
  const env = await environment(t, { initializeGate: gate.promise })
  await env.service.create(env.parent, { request_id: 'create-one', name: 'standby', prompt: 'blocked startup' }, 'human')
  await until(() => env.connections.length === 1)
  const disposing = env.service.dispose()
  assert.equal(env.service.dispose(), disposing)
  await bounded(disposing)
  const reopened = await StandbyRepository.open(env.host.storeRoot); await reopened.close()
})

test('dispose joins all owners but failed process cleanup retains writer lock', async t => {
  const env = await environment(t)
  await running(env)
  env.connections[0]!.failDispose = true
  await assert.rejects(bounded(env.service.dispose()), /fake process range cleanup failed/)
  await assert.rejects(StandbyRepository.open(env.host.storeRoot), isError('STORE_LOCKED'))
  assert.equal(env.connections[0]!.options.signal.aborted, true)
})
