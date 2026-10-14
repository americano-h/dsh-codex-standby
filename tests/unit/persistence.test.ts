import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { appendFile, chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test, { after } from 'node:test'
import type { AgentId, CommitInput, MessageId, RequestId, StandbyFact, ThreadId, TurnId } from '../../src/types.ts'
import { StandbyRepository } from '../../src/persistence/repository.ts'

const at = '2026-10-10T00:00:00.000Z'
function created(id = 'agent-one', key = `request-${id}`): CommitInput {
  const agentId = id as AgentId
  return { facts: [{ type: 'created', record: { schemaVersion: 1, agentId, name: 'Test standby', hostProfileId: 'profile', parentSessionId: 'parent', workspaceId: 'workspace', cwdRealpath: '/tmp/workspace', codexThreadId: null, codexHomeFingerprint: 'fingerprint', runtimeVersion: '0.153.4', lifecycle: 'active', execution: 'queued', queuePaused: true, parentFrozen: false, activeTurnId: null, lastOutcome: null, nextEventSeq: 1, revision: 0, generation: 1, createdAt: at, updatedAt: at, actualModel: null, diagnosticCode: null }, message: { messageId: `message-${id}` as MessageId, agentId, requestId: key as RequestId, source: 'human', deliveryMode: 'queue', text: 'fixture', state: 'queued', codexTurnId: null, enqueuedSeq: 1, createdAt: at, replacesMessageId: null } }], request: { key, hash: 'hash-one', receipt: { requestId: key as RequestId, agentId, accepted: true, deliveryState: 'queued', revision: 0 } }, events: [{ generation: 1, turnId: null, itemId: null, kind: 'message.accepted', data: { fixture: true } }] }
}
function isError(reason: string) { return (error: unknown): boolean => typeof error === 'object' && error !== null && 'code' in error && error.code === `codexStandby/${reason}` }
const temporaryRoots: string[] = []
after(async () => {
  for (const root of temporaryRoots) {
    assert.equal(resolve(root).startsWith(join(tmpdir(), 'standby-persistence-')), true)
    await rm(root, { recursive: true, force: true })
  }
})
async function fixture(_t: test.TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'standby-persistence-'))
  temporaryRoots.push(root)
  return root
}
const journalPath = (root: string, id = 'agent-one') => join(root, 'agents', id, 'journal.jsonl')

// These tests use actual temporary files, OS process liveness, fsync and directory renames.
test('durable reopen, revision/event numbering, clones and atomic snapshot cache', async t => {
  const root = await fixture(t)
  const repository = await StandbyRepository.open(root)
  const generation = repository.storeGeneration
  let notifications = 0
  const unsubscribe = repository.subscribe((document, events) => {
    notifications++
    assert.equal(document.record.revision, 1)
    assert.equal(events[0]?.seq, 1)
    document.record.name = 'listener mutation'
    events.length = 0
  })
  const first = await repository.commit('agent-one', created())
  assert.equal(first.record.revision, 1)
  assert.equal(first.record.nextEventSeq, 2)
  assert.equal(first.requests[0]?.receipt.revision, 1)
  assert.equal(notifications, 1)
  unsubscribe()
  first.record.name = 'return mutation'
  const list = repository.list(); list.length = 0
  const get = repository.get('agent-one'); get.messages[0]!.text = 'get mutation'
  assert.equal(repository.get('agent-one').record.name, 'Test standby')
  assert.equal(repository.get('agent-one').messages[0]?.text, 'fixture')
  const second = await repository.commit('agent-one', { facts: [{ type: 'name.changed', name: 'Renamed' }] })
  assert.equal(second.record.revision, 2)
  assert.equal(second.record.nextEventSeq, 2)
  await repository.close()
  await writeFile(join(root, 'agents', 'agent-one', 'snapshot.json'), '{invalid cache', { mode: 0o600 })
  const reopened = await StandbyRepository.open(root)
  t.after(() => reopened.close())
  assert.notEqual(reopened.storeGeneration, generation)
  assert.equal(reopened.get('agent-one').record.name, 'Renamed')
  assert.equal(reopened.get('agent-one').record.revision, 2)
  assert.equal(reopened.get('agent-one').events[0]?.seq, 1)
  assert.equal(reopened.findRequest('request-agent-one', 'hash-one')?.revision, 1)
  const lines = (await readFile(journalPath(root), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { version: number; seq: number; prevHash: string; checksum: string })
  assert.equal(lines[0]?.version, 1)
  assert.equal(lines[1]?.seq, 2)
  assert.equal(lines[1]?.prevHash, lines[0]?.checksum)
})

test('private directories/files and traversal/symlink refusal', async t => {
  const root = await fixture(t)
  await chmod(root, 0o755)
  const repository = await StandbyRepository.open(root)
  t.after(() => repository.close())
  await repository.commit('agent-one', created())
  for (const path of [root, join(root, 'agents'), join(root, 'agents', 'agent-one'), join(root, 'recovery'), join(root, 'store-lock')]) assert.equal((await stat(path)).mode & 0o777, 0o700)
  for (const path of [journalPath(root), join(root, 'agents', 'agent-one', 'snapshot.json'), join(root, 'store-lock', 'owner.json')]) assert.equal((await stat(path)).mode & 0o777, 0o600)
  for (const id of ['../escape', '/tmp/escape', '.', '..', 'a/b', 'a\\b']) {
    assert.throws(() => repository.get(id), isError('ACCESS_DENIED'))
    await assert.rejects(repository.commit(id, created()), isError('ACCESS_DENIED'))
  }
  const outside = await fixture(t)
  await symlink(outside, join(root, 'agents', 'linked'))
  await assert.rejects(repository.commit('linked', created('linked')), isError('STORE_WRITE_FAILED'))
  assert.deepEqual(await readdir(outside), [])
})

test('cross-agent dedup survives reopen, serial concurrency and conflicts', async t => {
  const root = await fixture(t)
  const repository = await StandbyRepository.open(root)
  const [one, duplicate] = await Promise.all([repository.commit('agent-one', created('agent-one', 'global-key')), repository.commit('agent-two', created('agent-two', 'global-key'))])
  assert.equal(one.record.agentId, duplicate.record.agentId)
  assert.equal(repository.list().length, 1)
  assert.equal(repository.get('agent-one').record.revision, 1)
  assert.throws(() => repository.findRequest('global-key', 'different'), isError('REQUEST_ID_CONFLICT'))
  const conflict = created('agent-two', 'global-key'); conflict.request!.hash = 'different'
  await assert.rejects(repository.commit('agent-two', conflict), isError('REQUEST_ID_CONFLICT'))
  await Promise.all(Array.from({ length: 10 }, (_, index) => repository.commit('agent-one', { facts: [{ type: 'name.changed', name: String(index) }], events: [{ generation: 1, turnId: null, itemId: null, kind: 'agent.renamed', data: index }] })))
  assert.equal(repository.get('agent-one').record.revision, 11)
  assert.deepEqual(repository.get('agent-one').events.map(value => value.seq), Array.from({ length: 11 }, (_, index) => index + 1))
  await repository.close()
  const reopened = await StandbyRepository.open(root)
  t.after(() => reopened.close())
  assert.equal(reopened.findRequest('global-key', 'hash-one')?.revision, 1)
  assert.throws(() => reopened.findRequest('global-key', 'different'), isError('REQUEST_ID_CONFLICT'))
})

test('active lock is never stolen even with old timestamps', async t => {
  const root = await fixture(t)
  const repository = await StandbyRepository.open(root)
  const old = new Date('2000-01-01T00:00:00Z')
  await utimes(join(root, 'store-lock'), old, old)
  await utimes(join(root, 'store-lock', 'owner.json'), old, old)
  await assert.rejects(StandbyRepository.open(root), isError('STORE_LOCKED'))
  assert.equal(repository.list().length, 0)
  await repository.close()
  const reopened = await StandbyRepository.open(root)
  await reopened.close()
})

test('only confirmed exited PID lock is archived; invalid owner is retained', async t => {
  const root = await fixture(t)
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
  const pid = child.pid!
  await once(child, 'exit')
  await mkdir(join(root, 'store-lock'), { mode: 0o700 })
  const identity = randomUUID()
  const owner = JSON.stringify({ version: 1, pid, instance: identity })
  await writeFile(join(root, 'store-lock', 'owner.json'), owner, { mode: 0o600 })
  const repository = await StandbyRepository.open(root)
  assert.equal((await readdir(join(root, 'recovery'))).filter(value => value.startsWith(`lock-${identity}`)).length, 1)
  await repository.close()
  await mkdir(join(root, 'store-lock'), { mode: 0o700 })
  await writeFile(join(root, 'store-lock', 'owner.json'), '{invalid', { mode: 0o600 })
  await assert.rejects(StandbyRepository.open(root), isError('STORE_LOCKED'))
  assert.equal(await readFile(join(root, 'store-lock', 'owner.json'), 'utf8'), '{invalid')
})

test('partial tail preserved before truncate, valid acknowledged prefix replayed', async t => {
  const root = await fixture(t)
  const repository = await StandbyRepository.open(root)
  await repository.commit('agent-one', created())
  await repository.close()
  const original = await readFile(journalPath(root))
  const tail = Buffer.from('{"version":1,"seq":2,"payload":{"text":"半条')
  await appendFile(journalPath(root), tail)
  const reopened = await StandbyRepository.open(root)
  t.after(() => reopened.close())
  assert.equal(reopened.get('agent-one').record.revision, 1)
  assert.deepEqual(await readFile(journalPath(root)), original)
  const recovery = (await readdir(join(root, 'recovery'))).find(value => value.endsWith('.bin'))!
  assert.deepEqual(await readFile(join(root, 'recovery', recovery)), tail)
  assert.equal((await stat(join(root, 'recovery', recovery))).mode & 0o777, 0o600)
  await reopened.commit('agent-one', { facts: [{ type: 'name.changed', name: 'after recovery' }] })
  assert.equal(reopened.get('agent-one').record.revision, 2)
})

for (const corruption of ['checksum', 'unknown-version', 'unknown-fact', 'malformed-last-complete'] as const) {
  test(`corruption ${corruption} freezes standby, retains journal and refuses empty list`, async t => {
    const root = await fixture(t)
    const repository = await StandbyRepository.open(root)
    await repository.commit('agent-one', created())
    await repository.commit('agent-one', { facts: [{ type: 'name.changed', name: 'second' }] })
    await repository.commit('agent-good', created('agent-good'))
    await repository.close()
    const lines = (await readFile(journalPath(root), 'utf8')).trimEnd().split('\n')
    if (corruption === 'malformed-last-complete') lines[1] = '{broken'
    else {
      const entry = JSON.parse(lines[0]!) as { version: number; seq: number; prevHash: string; checksum: string; payload: { input: { facts: unknown[] } } }
      if (corruption === 'checksum') entry.checksum = 'invalid'
      if (corruption === 'unknown-version') entry.version = 2
      if (corruption === 'unknown-fact') {
        entry.payload.input.facts = [{ type: 'future.fact' }]
        entry.checksum = createHash('sha256').update(JSON.stringify({ version: entry.version, seq: entry.seq, prevHash: entry.prevHash, payload: entry.payload })).digest('hex')
      }
      lines[0] = JSON.stringify(entry)
    }
    const corrupted = `${lines.join('\n')}\n${corruption === 'unknown-fact' ? '{partial-tail' : ''}`
    await writeFile(journalPath(root), corrupted)
    const reopened = await StandbyRepository.open(root)
    t.after(() => reopened.close())
    assert.throws(() => reopened.list(), isError('STORE_CORRUPT'))
    assert.throws(() => reopened.get('agent-one'), isError('STORE_CORRUPT'))
    assert.throws(() => reopened.findRequest('request-agent-one', 'hash-one'), isError('STORE_CORRUPT'))
    await assert.rejects(reopened.commit('agent-one', { facts: [] }), isError('STORE_CORRUPT'))
    assert.equal(reopened.get('agent-good').record.revision, 1)
    assert.equal(await readFile(journalPath(root), 'utf8'), corrupted)
  })
}

for (const stage of ['journal.beforeWrite', 'journal.afterWrite', 'journal.beforeSync', 'journal.afterSync', 'journal.beforeDirectorySync']) {
  test(`journal fault ${stage} produces no receipt/event and freezes subsequent writes`, async t => {
    const root = await fixture(t)
    let enabled = false
    const repository = await StandbyRepository.open(root, { fault: current => { if (enabled && current === stage) throw new Error('private /secret/path fixture text') } })
    await repository.commit('agent-one', created())
    let events = 0
    repository.subscribe(() => events++)
    enabled = true
    await assert.rejects(repository.commit('agent-one', { facts: [{ type: 'name.changed', name: 'faulty' }], request: { key: 'fault-key', hash: 'hash', receipt: { requestId: 'fault-key' as RequestId, agentId: 'agent-one' as AgentId, accepted: true, deliveryState: 'queued', revision: 0 } } }), error => {
      assert.equal(isError('STORE_WRITE_FAILED')(error), true)
      assert.equal(String(error).includes('/secret'), false)
      return true
    })
    assert.equal(repository.findRequest('fault-key', 'hash'), null)
    assert.equal(repository.get('agent-one').record.revision, 1)
    assert.equal(events, 0)
    enabled = false
    await assert.rejects(repository.commit('agent-one', { facts: [] }), isError('STORE_WRITE_FAILED'))
    await repository.close()
    const reopened = await StandbyRepository.open(root)
    t.after(() => reopened.close())
    assert.equal(reopened.get('agent-one').record.revision, stage === 'journal.beforeWrite' ? 1 : 2)
  })
}

for (const stage of ['snapshot.beforeWrite', 'snapshot.beforeSync', 'snapshot.beforeRename', 'snapshot.afterRename', 'snapshot.beforeDirectorySync']) {
  test(`snapshot fault ${stage} cannot revoke fsynced journal transaction`, async t => {
    const root = await fixture(t)
    const repository = await StandbyRepository.open(root, { fault: current => { if (current === stage) throw new Error('snapshot fault') } })
    const doc = await repository.commit('agent-one', created())
    assert.equal(doc.requests[0]?.receipt.revision, 1)
    assert.equal(repository.findRequest('request-agent-one', 'hash-one')?.revision, 1)
    await repository.commit('agent-one', { facts: [{ type: 'name.changed', name: 'second' }] })
    await repository.close()
    const reopened = await StandbyRepository.open(root)
    t.after(() => reopened.close())
    assert.equal(reopened.get('agent-one').record.revision, 2)
    assert.equal(reopened.get('agent-one').record.name, 'second')
  })
}

test('actual journal filesystem failure freezes repository without receipt', async t => {
  const root = await fixture(t)
  const repository = await StandbyRepository.open(root)
  t.after(() => repository.close())
  await repository.commit('agent-one', created())
  const source = journalPath(root)
  const archive = join(root, 'recovery', 'disk-failure-original.jsonl')
  assert.equal(resolve(source), join(resolve(root), 'agents', 'agent-one', 'journal.jsonl'))
  assert.equal(resolve(archive), join(resolve(root), 'recovery', 'disk-failure-original.jsonl'))
  await rename(source, archive)
  await mkdir(source, { mode: 0o700 })
  await assert.rejects(repository.commit('agent-one', { facts: [{ type: 'name.changed', name: 'failed disk' }] }), isError('STORE_WRITE_FAILED'))
  assert.equal(repository.get('agent-one').record.revision, 1)
  await assert.rejects(repository.commit('agent-two', created('agent-two')), isError('STORE_WRITE_FAILED'))
  assert.equal((await readFile(archive, 'utf8')).trim().split('\n').length, 1)
})

test('listener failures retain committed state and do not stop other subscribers', async t => {
  const root = await fixture(t)
  const repository = await StandbyRepository.open(root)
  t.after(() => repository.close())
  repository.subscribe(() => { throw new Error('private listener diagnostic') })
  let received = 0
  repository.subscribe(() => { received++ })
  await repository.commit('agent-one', created())
  assert.equal(received, 1)
  assert.equal(repository.findRequest('request-agent-one', 'hash-one')?.revision, 1)
  assert.deepEqual(repository.diagnostics, ['subscription.listener-failed'])
})

test('reducer handles all facts and terminal/result dedup; replay matches projection', async t => {
  const root = await fixture(t)
  const repository = await StandbyRepository.open(root)
  await repository.commit('agent-one', created())
  const turnId = 'turn-one' as TurnId
  const threadId = 'thread-one' as ThreadId
  const facts: StandbyFact[] = [
    { type: 'thread.bound', threadId, actualModel: 'test-model' },
    { type: 'execution.changed', execution: 'running', queuePaused: false, activeTurnId: turnId, generation: 2, parentFrozen: true, diagnosticCode: 'fixture' },
    { type: 'message.delivery', messageId: 'message-agent-one' as MessageId, state: 'submitted', turnId, deliveryMode: 'steer' },
    { type: 'intent.prepared', intent: { operationId: 'op', kind: 'turn.start', generation: 2, messageId: null, turnId, approvalId: null, state: 'prepared', createdAt: at } },
    { type: 'intent.settled', operationId: 'op', state: 'confirmed' },
    { type: 'item.updated', item: { itemId: 'item', turnId, kind: 'assistant', phase: 'final_answer', text: 'done', bytesSeen: 4, truncated: false, completed: true, details: null } },
    { type: 'approval.pending', approval: { approvalId: 'approval', agentId: 'agent-one' as AgentId, threadId, turnId, requestToken: 'token', generation: 2, kind: 'command', scope: { fixture: true }, availableDecisions: ['accept', 'decline'], state: 'pending', decision: null, createdAt: at } },
    { type: 'approval.changed', approvalId: 'approval', state: 'resolved', decision: 'decline' },
    { type: 'turn.terminal', outcome: { turnId, status: 'completed', text: 'done', partial: false, selection: 'final_answer', errorCode: null, completedAt: at }, notification: { completionId: 'completion', turnId, terminalRevision: 0, state: 'pending', createdAt: at } },
    { type: 'result.claimed', completionId: 'completion' },
    { type: 'lifecycle.changed', lifecycle: 'archived' },
  ]
  const projected = await repository.commit('agent-one', { facts, events: [{ generation: 2, turnId, itemId: 'item', kind: 'turn.terminal', data: null }] })
  assert.equal(projected.notifications[0]?.terminalRevision, 2)
  assert.equal(projected.notifications[0]?.state, 'claimed')
  assert.equal(projected.record.lastOutcome?.text, 'done')
  assert.equal(projected.events[1]?.threadId, threadId)
  assert.equal(projected.record.generation, 2)
  await repository.commit('agent-one', { facts: [facts[8]!] })
  assert.equal(repository.get('agent-one').outcomes.length, 1)
  assert.equal(repository.get('agent-one').notifications.length, 1)
  const expected = repository.get('agent-one')
  await repository.close()
  const reopened = await StandbyRepository.open(root)
  t.after(() => reopened.close())
  assert.deepEqual(reopened.get('agent-one'), expected)
})

test('close drains accepted commits, rejects new writes and releases lock once', async t => {
  const root = await fixture(t)
  let resolveBoundary!: () => void
  const boundary = new Promise<void>(resolve => { resolveBoundary = resolve })
  let resolveEntered!: () => void
  const entered = new Promise<void>(resolve => { resolveEntered = resolve })
  const repository = await StandbyRepository.open(root, { fault: async stage => { if (stage === 'journal.beforeSync') { resolveEntered(); await boundary } } })
  const pending = repository.commit('agent-one', created())
  await entered
  const closing = repository.close()
  assert.equal(repository.close(), closing)
  await assert.rejects(repository.commit('agent-two', created('agent-two')), isError('STORE_WRITE_FAILED'))
  await assert.rejects(StandbyRepository.open(root), isError('STORE_LOCKED'))
  resolveBoundary()
  await pending
  await closing
  const reopened = await StandbyRepository.open(root)
  await reopened.close()
})
