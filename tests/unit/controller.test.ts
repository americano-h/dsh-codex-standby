import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { PassThrough } from 'node:stream'
import { JsonRpcResponseError } from '@deepseek-ai/dsh-sdk-protocol'
import type { SubprocessHandle, SubprocessOutcome } from '@deepseek-ai/dsh-subprocess'
import { ManagedCodexConnection } from '../../src/protocol/transport.ts'
import { fail } from '../../src/host/seams.ts'
import { AgentController } from '../../src/service/agent-controller.ts'
import { StandbyScheduler } from '../../src/service/scheduler.ts'
import { StandbyRepository } from '../../src/persistence/repository.ts'
import { EventProjector } from '../../src/events/projector.ts'
import { ApprovalBroker } from '../../src/approvals/broker.ts'
import { parseConfig } from '../../src/config.ts'
import type { CodexCallbacks, CodexConnection, ConnectionFactory, NormalizedThread, NormalizedTurn } from '../../src/protocol/adapter.ts'
import type { AgentId, MessageId, RequestId, ThreadId } from '../../src/types.ts'

const turn = (id = 'turn', status: NormalizedTurn['status'] = 'inProgress'): NormalizedTurn => ({ id, status, error: null, items: status === 'inProgress' ? [] : [{ id: 'item', type: 'agentMessage', phase: 'final_answer', text: 'answer', payload: { id: 'item', type: 'agentMessage', phase: 'final_answer', text: 'answer' } }] })
async function fixture(t: test.TestContext, capacity = 1, nativeFactory?: ConnectionFactory) {
  const root = await mkdtemp(join(tmpdir(), 'standby-controller-'))
  const repository = await StandbyRepository.open(root)
  const projector = new EventProjector(repository)
  const approvals = new ApprovalBroker(repository)
  const errors: unknown[] = []
  const scheduler = new StandbyScheduler(capacity, (_id, error) => errors.push(error))
  let archived = false
  const controls: AgentController[] = []
  const connections: { callbacks: CodexCallbacks; disposed: number; failDispose: boolean; start: () => Promise<NormalizedTurn>; interrupt: () => Promise<void>; read: () => Promise<NormalizedThread> }[] = []
  async function create(id: string, cwd = '/work', threadId: ThreadId | null = 'thread' as ThreadId) {
    const agentId = id as AgentId
    const at = new Date().toISOString()
    await repository.commit(id, { facts: [{ type: 'created', record: { schemaVersion: 1, agentId, name: id, hostProfileId: 'profile', parentSessionId: 'parent', workspaceId: 'workspace', cwdRealpath: cwd, codexThreadId: threadId, codexHomeFingerprint: 'home', runtimeVersion: '0.153.4', lifecycle: 'active', execution: 'queued', queuePaused: false, parentFrozen: false, activeTurnId: null, lastOutcome: null, nextEventSeq: 1, revision: 0, generation: 0, createdAt: at, updatedAt: at, actualModel: null, diagnosticCode: null }, message: { messageId: `message-${id}` as MessageId, agentId, requestId: `request-${id}` as RequestId, source: 'human', deliveryMode: 'queue', text: id, state: 'queued', codexTurnId: null, enqueuedSeq: controls.length + 1, createdAt: at, replacesMessageId: null } }] })
    const controller = new AgentController(agentId, { repository, projector, approvals, scheduler, config: parseConfig({ interruptGraceMs: 100 }), archived: () => archived, onError: (_id, _stage, error) => errors.push(error), factory: nativeFactory ?? (async (_options, callbacks) => {
      const thread = { id: 'thread', cwd, ephemeral: false, model: null, turns: [] }
      const control = { callbacks, disposed: 0, failDispose: false, start: async () => turn(), interrupt: async () => {}, read: async () => thread }
      connections.push(control)
      const connection: CodexConnection = { initialize: async () => {}, startThread: async () => thread, resumeThread: async () => thread, readThread: async () => control.read(), startTurn: async () => control.start(), steer: async () => ({ turnId: 'turn' }), interrupt: async () => control.interrupt(), request: async () => ({}), dispose: async () => { control.disposed++; if (control.failDispose) throw new Error('managed range remains live') } }
      return connection
    }) })
    controls.push(controller)
    return controller
  }
  t.after(async () => {
    for (const connection of connections) connection.failDispose = false
    await Promise.allSettled(controls.map(controller => controller.dispose()))
    await scheduler.dispose(); await approvals.dispose(); await projector.dispose(); await repository.close()
    assert.equal(resolve(root).startsWith(join(tmpdir(), 'standby-controller-')), true)
    await rm(root, { recursive: true, force: true })
  })
  return { repository, scheduler, connections, errors, create, archive: () => { archived = true }, unarchive: () => { archived = false } }
}

test('missing original thread on native resume keeps mapping and queued work without create or resend', async t => {
  const threadId = '019bc123-4567-789a-bcde-0123456789ab' as ThreadId
  const requests: string[] = []
  let spawns = 0
  let terminated = 0
  const f = await fixture(t, 1, async (options, callbacks) => {
    spawns++
    const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough()
    let finish!: (outcome: SubprocessOutcome) => void
    const done = new Promise<SubprocessOutcome>(resolve => { finish = resolve })
    const handle: SubprocessHandle = {
      stdin, stdout, stderr, control: undefined, collected: {}, done,
      terminate() { terminated++; finish({ exitCode: 0, signal: null }) }, waitForExit: async () => true,
    }
    // Emulate exact fixed native wire error, not a mocked controller failure.
    stdin.on('data', chunk => {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        const request = JSON.parse(line) as { id?: string; method: string; params: { threadId?: string } }
        requests.push(request.method)
        if (!request.id) continue
        if (request.method === 'initialize') {
          stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { userAgent: 'dsh-codex-standby/0.153.4 (Mac OS; arm64)', codexHome: '/synthetic', platformFamily: 'unix', platformOs: 'macos' } })}\n`)
        } else {
          assert.equal(request.method, 'thread/resume')
          assert.equal(request.params.threadId, threadId)
          stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32600, message: `no rollout found for thread id ${threadId}` } })}\n`)
        }
      }
    })
    const connection = new ManagedCodexConnection(handle, options, callbacks)
    t.after(() => { stdin.destroy(); stdout.destroy(); stderr.destroy() })
    return connection
  })
  const a = await f.create('a')
  await f.repository.commit('a', { facts: [{ type: 'thread.bound', threadId, actualModel: 'known-model' }] })
  a.schedule(); await f.scheduler.drain(); await tick()
  const document = f.repository.get('a')
  assert.equal(document.record.codexThreadId, threadId)
  assert.equal(document.record.actualModel, 'known-model')
  assert.equal(document.record.diagnosticCode, 'THREAD_NOT_FOUND')
  assert.equal(document.record.execution, 'unavailable')
  assert.equal(document.record.queuePaused, true)
  assert.equal(document.messages[0]?.state, 'queued')
  assert.equal(document.messages[0]?.codexTurnId, null)
  assert.equal(document.intents.length, 0)
  assert.equal(f.scheduler.processCount, 0)
  assert.ok(terminated >= 1)
  assert.deepEqual(requests, ['initialize', 'initialized', 'thread/resume'])
  assert.equal((f.errors[0] as { code: unknown }).code, 'codexStandby/THREAD_NOT_FOUND')
  assert.doesNotMatch(JSON.stringify(f.errors), /019bc123|rollout/)
  a.schedule(); await f.scheduler.drain()
  assert.equal(spawns, 1)
})

test('resume identity mismatch is PROTOCOL_UNSUPPORTED and retains the original mapping', async t => {
  let created = 0
  const f = await fixture(t, 1, async () => ({
    initialize: async () => {},
    resumeThread: async () => ({ id: 'foreign-thread', cwd: '/work', ephemeral: false, model: null, turns: [] }),
    startThread: async () => { created++; throw new Error('must not create') },
    readThread: async () => { throw new Error('must not read') },
    startTurn: async () => { throw new Error('must not send') },
    steer: async () => { throw new Error('must not steer') },
    interrupt: async () => {}, request: async () => ({}), dispose: async () => {},
  }))
  const a = await f.create('a')
  a.schedule(); await f.scheduler.drain()
  assert.equal((f.errors[0] as { code: unknown }).code, 'codexStandby/PROTOCOL_UNSUPPORTED')
  assert.equal(f.repository.get('a').record.codexThreadId, 'thread')
  assert.equal(f.repository.get('a').record.queuePaused, true)
  assert.equal(f.repository.get('a').messages[0]?.state, 'queued')
  assert.equal(created, 0)
})

test('missing-thread diagnostic survives failure with unresolved delivery still requiring recovery', async t => {
  const f = await fixture(t, 1, async () => ({
    initialize: async () => {}, resumeThread: async () => fail('THREAD_NOT_FOUND', 'Original thread unavailable.', 'thread.resume'),
    startThread: async () => { throw new Error('must not create') }, readThread: async () => { throw new Error('must not read') },
    startTurn: async () => { throw new Error('must not send') }, steer: async () => { throw new Error('must not steer') },
    interrupt: async () => {}, request: async () => ({}), dispose: async () => {},
  }))
  const a = await f.create('a')
  await f.repository.commit('a', { facts: [{ type: 'intent.prepared', intent: { operationId: 'unknown-start', kind: 'turn.start', generation: 0, messageId: null, turnId: null, approvalId: null, state: 'unknown', createdAt: new Date().toISOString() } }] })
  a.schedule(); await f.scheduler.drain()
  const document = f.repository.get('a')
  assert.equal(document.record.diagnosticCode, 'THREAD_NOT_FOUND')
  assert.equal(document.record.execution, 'recovery_required')
  assert.equal(document.record.codexThreadId, 'thread')
  assert.equal(document.record.queuePaused, true)
  assert.equal(document.intents[0]?.state, 'unknown')
  assert.equal(document.messages[0]?.state, 'queued')
})

test('explicit inspect without a bound thread is diagnosable and never spawns', async t => {
  const f = await fixture(t)
  const a = await f.create('a', '/work', null)
  await assert.rejects(a.inspect(), (error: { code?: string }) => error.code === 'codexStandby/THREAD_NOT_FOUND')
  const document = f.repository.get('a')
  assert.equal(document.record.execution, 'unavailable')
  assert.equal(document.record.queuePaused, true)
  assert.equal(document.record.diagnosticCode, 'THREAD_NOT_FOUND')
  assert.equal(document.record.codexThreadId, null)
  assert.equal(document.messages[0]?.state, 'queued')
  assert.equal(document.messages[0]?.codexTurnId, null)
  assert.equal(document.intents.length, 0)
  assert.equal(f.connections.length, 0)
  assert.equal(f.scheduler.processCount, 0)
})

test('explicit inspect cold resume failure settles unavailable without stranding starting state', async t => {
  let spawns = 0
  const f = await fixture(t, 1, async () => {
    spawns++
    return {
      initialize: async () => {}, resumeThread: async () => fail('THREAD_NOT_FOUND', 'Original thread unavailable.', 'thread.resume'),
      startThread: async () => { throw new Error('must not create') }, readThread: async () => { throw new Error('must not read') },
      startTurn: async () => { throw new Error('must not send') }, steer: async () => { throw new Error('must not steer') },
      interrupt: async () => {}, request: async () => ({}), dispose: async () => {},
    }
  })
  const a = await f.create('a')
  await assert.rejects(a.inspect(), (error: { code?: string }) => error.code === 'codexStandby/THREAD_NOT_FOUND')
  const document = f.repository.get('a')
  assert.equal(document.record.execution, 'unavailable')
  assert.equal(document.record.queuePaused, true)
  assert.equal(document.record.diagnosticCode, 'THREAD_NOT_FOUND')
  assert.equal(document.record.codexThreadId, 'thread')
  assert.equal(document.messages[0]?.state, 'queued')
  assert.equal(document.intents.length, 0)
  assert.equal(spawns, 1)
  assert.equal(f.scheduler.processCount, 0)
})

test('explicit inspect cold read failure does not strand starting state', async t => {
  const f = await fixture(t, 1, async () => ({
    initialize: async () => {}, resumeThread: async () => ({ id: 'thread', cwd: '/work', ephemeral: false, model: null, turns: [] }),
    startThread: async () => { throw new Error('must not create') }, readThread: async () => { throw new Error('first read failed') },
    startTurn: async () => { throw new Error('must not send') }, steer: async () => { throw new Error('must not steer') },
    interrupt: async () => {}, request: async () => ({}), dispose: async () => {},
  }))
  const a = await f.create('a')
  await assert.rejects(a.inspect(), /first read failed/)
  const document = f.repository.get('a')
  assert.equal(document.record.execution, 'unavailable')
  assert.equal(document.record.queuePaused, true)
  assert.equal(document.record.diagnosticCode, 'PROCESS_EXITED')
  assert.equal(document.messages[0]?.state, 'queued')
  assert.equal(f.scheduler.processCount, 0)
})

test('explicit inspect read failure on a live connection releases the process range', async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  await a.inspect()
  assert.equal(f.scheduler.processCount, 1)
  f.connections[0]!.read = async () => { throw new Error('later read failed') }
  await assert.rejects(a.inspect(), /later read failed/)
  assert.equal(f.repository.get('a').record.execution, 'unavailable')
  assert.equal(f.repository.get('a').record.queuePaused, true)
  assert.equal(f.repository.get('a').record.diagnosticCode, 'PROCESS_EXITED')
  assert.equal(f.repository.get('a').messages[0]?.state, 'queued')
  // Deferred cleanup owns dispose: wait for settlement, not a fixed tick count.
  const unsettledRange = (): number => f.scheduler.processCount + f.connections[0]!.disposed
  const deadline = Date.now() + 3000
  while (unsettledRange() !== 1) {
    if (Date.now() > deadline) throw new Error('inspect failure cleanup did not run')
    await new Promise<void>(resolve => setTimeout(resolve, 5))
  }
  assert.equal(f.connections.length, 1)
})

test('explicit inspect cold second read failure settles unavailable after the connect-time read', async t => {
  let reads = 0
  const f = await fixture(t, 1, async () => ({
    initialize: async () => {},
    resumeThread: async () => ({ id: 'thread', cwd: '/work', ephemeral: false, model: null, turns: [] }),
    startThread: async () => { throw new Error('must not create') },
    readThread: async () => { reads += 1; if (reads === 2) throw new Error('second read failed'); return { id: 'thread', cwd: '/work', ephemeral: false, model: null, turns: [] } },
    startTurn: async () => { throw new Error('must not send') }, steer: async () => { throw new Error('must not steer') },
    interrupt: async () => {}, request: async () => ({}), dispose: async () => {},
  }))
  const a = await f.create('a')
  await assert.rejects(a.inspect(), /second read failed/)
  assert.equal(reads, 2)
  const document = f.repository.get('a')
  assert.equal(document.record.execution, 'unavailable')
  assert.equal(document.record.queuePaused, true)
  assert.equal(document.record.diagnosticCode, 'PROCESS_EXITED')
  assert.equal(document.messages[0]?.state, 'queued')
  const deadline = Date.now() + 3000
  while (f.scheduler.processCount !== 0) {
    if (Date.now() > deadline) throw new Error('cold second read cleanup did not run')
    await new Promise<void>(resolve => setTimeout(resolve, 5))
  }
})

test('explicit inspect failure with uncertain delivery requires recovery', async t => {
  const f = await fixture(t, 1, async () => ({
    initialize: async () => {}, resumeThread: async () => { throw new Error('connection lost') },
    startThread: async () => { throw new Error('must not create') }, readThread: async () => { throw new Error('must not read') },
    startTurn: async () => { throw new Error('must not send') }, steer: async () => { throw new Error('must not steer') },
    interrupt: async () => {}, request: async () => ({}), dispose: async () => {},
  }))
  const a = await f.create('a')
  await f.repository.commit('a', { facts: [{ type: 'intent.prepared', intent: { operationId: 'unknown-start', kind: 'turn.start', generation: 0, messageId: null, turnId: null, approvalId: null, state: 'unknown', createdAt: new Date().toISOString() } }] })
  await assert.rejects(a.inspect(), /connection lost/)
  const document = f.repository.get('a')
  assert.equal(document.record.execution, 'recovery_required')
  assert.equal(document.record.diagnosticCode, 'DELIVERY_UNKNOWN')
  assert.equal(document.record.queuePaused, true)
  assert.equal(document.messages[0]?.state, 'queued')
  assert.equal(document.intents[0]?.state, 'unknown')
  assert.equal(f.scheduler.processCount, 0)
})

test('numeric JSON-RPC start rejection fails message definitively without unknown delivery', async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  await a.inspect()
  f.connections[0]!.start = async () => { throw new JsonRpcResponseError(-32600, 'Codex rejected the request') }
  await f.repository.commit('a', { facts: [{ type: 'execution.changed', execution: 'queued', queuePaused: false }] })
  a.schedule(); await f.scheduler.drain()
  const document = f.repository.get('a')
  assert.equal(document.messages[0]?.state, 'failed')
  assert.equal(document.intents.find(intent => intent.kind === 'turn.start')?.state, 'rejected')
  assert.equal(document.intents.some(intent => intent.state === 'unknown' || intent.state === 'prepared'), false)
  assert.equal(document.record.queuePaused, true)
})

test('parent thaw is serialized with a waiting archive stop and late terminal without dispatch', async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  a.schedule(); await f.scheduler.drain()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let entered!: () => void
  const stopping = new Promise<void>(resolve => { entered = resolve })
  f.connections[0]!.interrupt = async () => { entered(); await gate }
  f.archive(); await a.freezeParent(); await stopping
  f.unarchive(); await a.thawParent()
  assert.equal(f.repository.get('a').record.parentFrozen, false)
  assert.equal(f.repository.get('a').record.execution, 'stopping')
  assert.equal(f.repository.get('a').record.activeTurnId, 'turn')
  assert.equal(f.repository.get('a').record.queuePaused, true)
  await f.connections[0]!.callbacks.onNotification('turn/completed', { threadId: 'thread', turn: turn('turn', 'completed') })
  release(); await f.scheduler.drain()
  // Wait for durable stop settlement, not a fixed number of event-loop ticks.
  const deadline = Date.now() + 3000
  while (f.repository.get('a').intents.some(intent => intent.kind === 'turn.interrupt' && intent.state === 'prepared')) {
    if (Date.now() > deadline) throw new Error('archive interrupt did not settle')
    await new Promise<void>(resolve => setTimeout(resolve, 5))
  }
  const doc = f.repository.get('a')
  assert.equal(doc.record.parentFrozen, false)
  assert.equal(doc.record.execution, 'paused')
  assert.equal(doc.record.activeTurnId, null)
  assert.equal(doc.record.queuePaused, true)
  assert.equal(doc.outcomes[0]?.status, 'completed')
  assert.equal(f.connections.length, 1)
})

test('thaw checks current archive membership and preserves recovery or unavailable', async t => {
  for (const execution of ['recovery_required', 'unavailable'] as const) {
    const f = await fixture(t)
    const a = await f.create('a')
    await f.repository.commit('a', { facts: [{ type: 'execution.changed', execution, queuePaused: true }] })
    f.archive(); await a.freezeParent(); await a.thawParent()
    assert.equal(f.repository.get('a').record.parentFrozen, true)
    f.unarchive(); await a.thawParent()
    const record = f.repository.get('a').record
    assert.equal(record.parentFrozen, false)
    assert.equal(record.execution, execution)
    assert.equal(record.queuePaused, true)
    assert.equal(f.connections.length, 0)
  }
})

test('unarchive during start ACK preserves stopping until late native terminal', async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  await a.inspect()
  await f.repository.commit('a', { facts: [{ type: 'execution.changed', execution: 'queued', queuePaused: false }] })
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  f.connections[0]!.start = async () => { entered(); await gate; return turn() }
  f.connections[0]!.interrupt = async () => {
    assert.equal(f.repository.get('a').record.execution, 'stopping')
    await f.connections[0]!.callbacks.onNotification('turn/completed', { threadId: 'thread', turn: turn('turn', 'completed') })
  }
  a.schedule(); await started
  f.archive(); await a.freezeParent()
  f.unarchive(); await a.thawParent()
  assert.equal(f.repository.get('a').record.execution, 'stopping')
  assert.equal(f.repository.get('a').record.parentFrozen, false)
  release(); await f.scheduler.drain()
  const deadline = Date.now() + 3000
  while (f.repository.get('a').record.execution !== 'paused') {
    if (Date.now() > deadline) throw new Error('late start stop did not settle')
    await new Promise<void>(resolve => setTimeout(resolve, 5))
  }
  assert.equal(f.repository.get('a').record.parentFrozen, false)
  assert.equal(f.repository.get('a').record.queuePaused, true)
  assert.equal(f.repository.get('a').record.lastOutcome?.status, 'completed')
  assert.equal(f.connections.length, 1)
})

test('late terminal after thaw preserves existing recovery and unavailable blockers', async t => {
  for (const execution of ['recovery_required', 'unavailable'] as const) {
    const f = await fixture(t)
    const a = await f.create('a')
    a.schedule(); await f.scheduler.drain()
    await f.repository.commit('a', { facts: [{ type: 'execution.changed', execution, parentFrozen: true, queuePaused: true }] })
    await a.thawParent()
    await f.connections[0]!.callbacks.onNotification('turn/completed', { threadId: 'thread', turn: turn('turn', 'completed') })
    const record = f.repository.get('a').record
    assert.equal(record.parentFrozen, false)
    assert.equal(record.execution, execution)
    assert.equal(record.activeTurnId, null)
    assert.equal(record.queuePaused, true)
    assert.equal(record.lastOutcome?.status, 'completed')
  }
})

test('inspect acquires capacity and same cwd permits without dispatching queue', async t => {
  const f = await fixture(t, 2)
  const a = await f.create('a')
  const b = await f.create('b')
  const c = await f.create('c', '/other')
  a.schedule(); await f.scheduler.drain()
  const waiting = b.inspect()
  await c.inspect()
  assert.equal(f.connections.length, 2)
  assert.equal(f.scheduler.processCount, 2)
  await a.dispose(); await waiting
  assert.equal(f.connections.length, 3)
  assert.equal(f.repository.get('b').messages[0]?.state, 'queued')
})

test('explicit inspect promptly recycles an idle owner at capacity or the same cwd', { timeout: 3000 }, async t => {
  for (const cwd of ['/work', '/other']) {
    const f = await fixture(t)
    const a = await f.create('a')
    const b = await f.create('b', cwd)
    await a.inspect()
    await b.inspect()
    assert.equal(f.connections[0]!.disposed, 1)
    assert.equal(f.scheduler.processCount, 1)
    assert.equal(f.repository.get('b').messages[0]?.state, 'queued')
    assert.equal(f.repository.get('b').record.queuePaused, true)
  }
})

test('inspect waits for approval owner without interrupting or recycling active work', { timeout: 3000 }, async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  const b = await f.create('b', '/other')
  a.schedule(); await f.scheduler.drain()
  await f.repository.commit('a', { facts: [{ type: 'execution.changed', execution: 'waiting_approval' }] })
  let inspected = false
  const waiting = b.inspect().then(() => { inspected = true })
  await tick(); await tick()
  assert.equal(inspected, false)
  assert.equal(f.connections[0]!.disposed, 0)
  assert.equal(f.repository.get('a').record.execution, 'waiting_approval')
  await f.connections[0]!.callbacks.onNotification('turn/completed', { threadId: 'thread', turn: turn('turn', 'completed') })
  await waiting
  assert.equal(f.connections[0]!.disposed, 1)
})

test('idle cleanup failure keeps inspect waiting until cancelled and retains the range lease', { timeout: 3000 }, async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  const b = await f.create('b', '/other')
  await a.inspect()
  f.connections[0]!.failDispose = true
  const waiting = b.inspect()
  const rejected = assert.rejects(waiting, /cancelled/)
  await tick(); await f.scheduler.drain()
  assert.equal(f.connections.length, 1)
  assert.equal(f.scheduler.processCount, 1)
  await b.dispose(); await rejected
  await assert.rejects(a.dispose(), /range remains live/)
})

test('archive discovered by serialized inspect and dispatch completes without joining its own queue', { timeout: 3000 }, async t => {
  const f = await fixture(t, 2)
  const a = await f.create('a')
  const b = await f.create('b', '/other')
  f.archive()
  await assert.rejects(a.inspect(), /archived/i)
  b.schedule(); await f.scheduler.drain()
  assert.equal(f.repository.get('a').record.parentFrozen, true)
  assert.equal(f.repository.get('b').record.parentFrozen, true)
  assert.equal(f.connections.length, 0)
  assert.equal(f.scheduler.processCount, 0)
})

test('ACK replays matching early terminal and items, ignores unrelated turns, preserves completed delivery', async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  await a.inspect()
  await f.repository.commit('a', { facts: [{ type: 'execution.changed', execution: 'queued', queuePaused: false }] })
  f.connections[0]!.start = async () => {
    await f.connections[0]!.callbacks.onNotification('turn/completed', { threadId: 'thread', turn: turn('foreign', 'completed') })
    await f.connections[0]!.callbacks.onNotification('item/started', { threadId: 'thread', turnId: 'turn', item: { id: 'item', type: 'agentMessage', text: 'answer', phase: 'final_answer' } })
    await f.connections[0]!.callbacks.onNotification('turn/completed', { threadId: 'thread', turn: turn('turn', 'completed') })
    return turn()
  }
  a.schedule(); await f.scheduler.drain(); await tick()
  const document = f.repository.get('a')
  assert.equal(document.outcomes.length, 1)
  assert.equal(document.outcomes[0]?.turnId, 'turn')
  assert.equal(document.messages[0]?.state, 'completed')
  assert.equal(document.record.activeTurnId, null)
})

test('notifications received before ACK or while its binding commit waits retain their output and order', { timeout: 5000 }, async t => {
  for (const firstBeforeAck of [false, true]) {
  const f = await fixture(t)
  const a = await f.create('a')
  await a.inspect()
  await f.repository.commit('a', { facts: [{ type: 'execution.changed', execution: 'queued', queuePaused: false }] })
  let entered!: () => void, release!: () => void
  const binding = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  const commit = f.repository.commit.bind(f.repository)
  let paused = false
  f.repository.commit = async (id, input) => {
    if (!paused && input.facts.some(fact => fact.type === 'execution.changed' && fact.activeTurnId === 'turn') && input.facts.some(fact => fact.type === 'intent.settled')) {
      paused = true; entered(); await gate
    }
    return commit(id, input)
  }
  t.after(() => { release(); f.repository.commit = commit })
  const callback = f.connections[0]!.callbacks
  const emitFirst = () => callback.onNotification('item/commandExecution/outputDelta', { threadId: 'thread', turnId: 'turn', itemId: 'cmd', delta: 'first\n' })
  if (firstBeforeAck) f.connections[0]!.start = async () => { await emitFirst(); return turn() }
  a.schedule()
  await binding
  assert.equal(f.repository.get('a').record.activeTurnId, null)
  const first = firstBeforeAck ? Promise.resolve() : emitFirst()
  const turnStarted = callback.onNotification('turn/started', { threadId: 'thread', turn: turn() })
  const started = callback.onNotification('item/started', { threadId: 'thread', turnId: 'turn', item: { id: 'cmd', type: 'commandExecution', command: 'synthetic printf', cwd: '/work', status: 'inProgress', aggregatedOutput: '' } })
  const second = callback.onNotification('item/commandExecution/outputDelta', { threadId: 'thread', turnId: 'turn', itemId: 'cmd', delta: 'second\n' })
  const completed = callback.onNotification('item/completed', { threadId: 'thread', turnId: 'turn', item: { id: 'cmd', type: 'commandExecution', command: 'synthetic printf', cwd: '/work', status: 'completed', aggregatedOutput: null, exitCode: 0 } })
  const terminal = callback.onNotification('turn/completed', { threadId: 'thread', turn: turn('turn', 'completed') })
  // Let callbacks run while repository binding is deliberately paused; do not await them if binding owns their queue.
  await tick(); await tick()
  release()
  await Promise.all([first, turnStarted, started, second, completed, terminal]); await f.scheduler.drain()
  const doc = f.repository.get('a')
  assert.equal(doc.items.find(item => item.itemId === 'cmd')?.text, 'first\nsecond\n')
  assert.deepEqual(doc.events.filter(event => event.itemId === 'cmd' && event.kind === 'command.output').map(event => (event.data as { delta: string }).delta), ['first\n', 'second\n'])
  assert.equal(doc.events.filter(event => event.kind === 'command.started').length, 1)
  assert.equal(doc.events.filter(event => event.kind === 'command.completed').length, 1)
  assert.equal(doc.messages[0]?.state, 'completed')
  assert.equal(doc.outcomes.length, 1)
  assert.deepEqual(f.errors, [])
  }
})

test('failed ACK binding fences queued turn started and preserves unknown delivery', { timeout: 5000 }, async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  await a.inspect()
  await f.repository.commit('a', { facts: [{ type: 'execution.changed', execution: 'queued', queuePaused: false }] })
  let entered!: () => void, release!: () => void
  const binding = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  const commit = f.repository.commit.bind(f.repository)
  const failure = new Error('binding commit failed before write')
  let failed = false
  f.repository.commit = async (id, input) => {
    if (!failed && input.facts.some(fact => fact.type === 'execution.changed' && fact.activeTurnId === 'turn') && input.facts.some(fact => fact.type === 'intent.settled')) {
      failed = true; entered(); await gate; throw failure
    }
    return commit(id, input)
  }
  t.after(() => { release(); f.repository.commit = commit })
  a.schedule(); await binding
  const callback = f.connections[0]!.callbacks
  const started = callback.onNotification('turn/started', { threadId: 'thread', turn: turn() })
  const output = callback.onNotification('item/commandExecution/outputDelta', { threadId: 'thread', turnId: 'turn', itemId: 'cmd', delta: 'must not be successful\n' })
  const terminal = callback.onNotification('turn/completed', { threadId: 'thread', turn: turn('turn', 'completed') })
  release(); await Promise.all([started, output, terminal]); await f.scheduler.drain()
  const doc = f.repository.get('a')
  assert.equal(doc.record.activeTurnId, null)
  assert.equal(doc.record.execution, 'recovery_required')
  assert.equal(doc.record.queuePaused, true)
  assert.equal(doc.messages[0]?.state, 'delivery_unknown')
  assert.equal(doc.messages[0]?.codexTurnId, null)
  assert.equal(doc.intents.find(intent => intent.kind === 'turn.start')?.state, 'unknown')
  assert.equal(doc.outcomes.length, 0)
  assert.equal(doc.items.length, 0)
  assert.deepEqual(f.errors, [failure])
})

test('turn started binds its prepared start before ACK and fast terminal is never overwritten', async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  await a.inspect()
  await f.repository.commit('a', { facts: [{ type: 'execution.changed', execution: 'queued', queuePaused: false }] })
  f.connections[0]!.start = async () => {
    await f.connections[0]!.callbacks.onNotification('turn/started', { threadId: 'thread', turn: turn() })
    assert.equal(f.repository.get('a').record.activeTurnId, 'turn')
    assert.equal(f.repository.get('a').messages[0]?.state, 'submitted')
    await f.connections[0]!.callbacks.onNotification('turn/completed', { threadId: 'thread', turn: turn('turn', 'completed') })
    return turn()
  }
  a.schedule(); await f.scheduler.drain()
  assert.equal(f.repository.get('a').messages[0]?.state, 'completed')
  assert.equal(f.repository.get('a').record.activeTurnId, null)
})

test('exit callback owns deferred cleanup and releases only after process disposal', async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  await a.inspect()
  await f.connections[0]!.callbacks.onExit()
  await tick(); await tick()
  await a.dispose()
  assert.equal(f.connections[0]!.disposed, 1)
  assert.equal(f.scheduler.processCount, 0)
})

test('archive interrupt has durable intent and matching terminal still persists', async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  a.schedule(); await f.scheduler.drain()
  const connection = f.connections[0]!
  connection.interrupt = async () => {
    assert.ok(f.repository.get('a').intents.some(intent => intent.kind === 'turn.interrupt' && intent.state === 'prepared'))
  }
  f.archive()
  await connection.callbacks.onNotification('turn/completed', { threadId: 'thread', turn: turn('turn', 'interrupted') })
  await a.dispose()
  const document = f.repository.get('a')
  assert.equal(document.record.parentFrozen, true)
  assert.equal(document.record.queuePaused, true)
  assert.equal(document.outcomes[0]?.status, 'interrupted')
  assert.equal(document.intents.find(intent => intent.kind === 'turn.interrupt')?.state, 'confirmed')
})

test('same cwd waiter runs after terminal before the previous owner queued follow-up', async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  const b = await f.create('b')
  a.schedule(); await f.scheduler.drain()
  const message = f.repository.get('a').messages[0]!
  await f.repository.commit('a', { facts: [{ type: 'message.accepted', message: { ...message, messageId: 'message-a-next' as MessageId, requestId: 'request-next' as RequestId, state: 'queued', codexTurnId: null, enqueuedSeq: 3 } }] })
  b.schedule()
  await f.connections[0]!.callbacks.onNotification('turn/completed', { threadId: 'thread', turn: turn('turn', 'completed') })
  await tick(); await f.scheduler.drain()
  assert.equal(f.connections[0]!.disposed, 1)
  assert.equal(f.repository.get('b').record.activeTurnId, 'turn')
  assert.equal(f.repository.get('a').messages[1]?.state, 'queued')
  assert.equal(f.scheduler.processCount, 1)
})

test('cancelled queued dispatch does not leak a reserved process slot', async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  await f.repository.commit('a', { facts: [{ type: 'message.delivery', messageId: 'message-a' as MessageId, state: 'cancelled' }] })
  // A dispatch already selected by scheduler can race a cancellation commit.
  f.scheduler.schedule('a', '/work', async () => { a.schedule() })
  await f.scheduler.drain()
  await a.interrupt()
  assert.equal(f.connections.length, 0)
  assert.equal(f.scheduler.processCount, 0)
})

test('definite start rejection is failed delivery while lost ACK requires reconciliation', async t => {
  const f = await fixture(t, 2)
  const a = await f.create('a')
  const b = await f.create('b', '/other')
  await a.inspect(); await b.inspect()
  for (const id of ['a', 'b']) await f.repository.commit(id, { facts: [{ type: 'execution.changed', execution: 'queued', queuePaused: false }] })
  f.connections[0]!.start = async () => { throw Object.assign(new Error('Rejected'), { code: -32602 }) }
  f.connections[1]!.start = async () => { throw new Error('DELIVERY_UNKNOWN: ACK lost') }
  a.schedule(); b.schedule(); await f.scheduler.drain()
  assert.equal(f.repository.get('a').messages[0]?.state, 'failed')
  assert.equal(f.repository.get('a').intents.find(intent => intent.kind === 'turn.start')?.state, 'rejected')
  assert.equal(f.repository.get('b').messages[0]?.state, 'delivery_unknown')
  assert.equal(f.repository.get('b').record.execution, 'recovery_required')
})

test('native matching item activity resumes approval wait but preserves stopping state', async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  a.schedule(); await f.scheduler.drain()
  await f.repository.commit('a', { facts: [{ type: 'execution.changed', execution: 'waiting_approval' }] })
  await f.connections[0]!.callbacks.onNotification('item/started', { threadId: 'thread', turnId: 'foreign', item: { id: 'foreign-item', type: 'agentMessage', text: '', phase: 'commentary' } })
  assert.equal(f.repository.get('a').record.execution, 'waiting_approval')
  await f.connections[0]!.callbacks.onNotification('item/started', { threadId: 'thread', turnId: 'turn', item: { id: 'commentary', type: 'agentMessage', text: '', phase: 'commentary' } })
  assert.equal(f.repository.get('a').record.execution, 'running')
  await f.repository.commit('a', { facts: [{ type: 'execution.changed', execution: 'stopping', queuePaused: true }] })
  await f.connections[0]!.callbacks.onNotification('item/completed', { threadId: 'thread', turnId: 'turn', item: { id: 'commentary', type: 'agentMessage', text: 'progress', phase: 'commentary' } })
  assert.equal(f.repository.get('a').record.execution, 'stopping')
})

test('failed stop pauses queue and failed managed cleanup retains lease and repeated dispose failure', async t => {
  const f = await fixture(t)
  const a = await f.create('a')
  a.schedule(); await f.scheduler.drain()
  f.connections[0]!.interrupt = async () => { throw new Error('ACK lost') }
  f.connections[0]!.failDispose = true
  await assert.rejects(a.interrupt(), /range remains live/)
  assert.equal(f.repository.get('a').record.queuePaused, true)
  assert.equal(f.repository.get('a').record.execution, 'recovery_required')
  assert.equal(f.scheduler.processCount, 1)
  await assert.rejects(a.dispose(), /range remains live/)
  await assert.rejects(a.dispose(), /range remains live/)
})
