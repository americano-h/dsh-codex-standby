import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventProjector } from '../../src/events/projector.js'
import { reduceStandby } from '../../src/persistence/repository.js'
import type { AgentId, CommitInput, JsonValue, MessageId, RequestId, StandbyDocument, StandbyRecord, ThreadId, TurnId } from '../../src/types.js'

function fixture(limits: ConstructorParameters<typeof EventProjector>[1] = {}) {
  const now = new Date().toISOString()
  const record: StandbyRecord = { schemaVersion: 1, agentId: 'agent' as AgentId, name: 'test', hostProfileId: 'profile', parentSessionId: 'parent', workspaceId: 'workspace', cwdRealpath: '/tmp/test', codexThreadId: 'thread' as ThreadId, codexHomeFingerprint: 'test', runtimeVersion: '0.153.4', lifecycle: 'active', execution: 'running', queuePaused: false, parentFrozen: false, activeTurnId: 'turn' as TurnId, lastOutcome: null, nextEventSeq: 1, revision: 0, generation: 1, createdAt: now, updatedAt: now, actualModel: null, diagnosticCode: null }
  let document = reduceStandby(undefined, 'agent', { facts: [{ type: 'created', record, message: { agentId: record.agentId, messageId: 'message' as MessageId, requestId: 'request' as RequestId, source: 'human', deliveryMode: 'queue', text: 'user input retained', state: 'submitted', codexTurnId: record.activeTurnId, enqueuedSeq: 1, createdAt: now, replacesMessageId: null } }] }, now).document
  const commits: CommitInput[] = []
  const repo = {
    get(_id: string): StandbyDocument { return structuredClone(document) },
    async commit(_id: string, input: CommitInput): Promise<StandbyDocument> { commits.push(input); document = reduceStandby(document, 'agent', input, now).document; return structuredClone(document) },
  }
  const projector = new EventProjector(repo, limits)
  return { projector, repo, commits, doc: () => repo.get('agent') }
}
const message = (id: string, text: string, phase: 'final_answer' | 'commentary' | null = null) => ({ id, type: 'agentMessage', text, phase })
const complete = (items: unknown[], status = 'completed', id = 'turn') => ({ threadId: 'thread', turn: { id, status, items, error: null } })
const event = (item: unknown, turnId = 'turn') => ({ threadId: 'thread', turnId, item })
const delta = (itemId: string, text: string, turnId = 'turn') => ({ threadId: 'thread', turnId, itemId, delta: text })
const command = (aggregatedOutput: string | null, status = 'inProgress', extra: Record<string, unknown> = {}) => ({ id: 'cmd', type: 'commandExecution', command: 'synthetic printf', cwd: '/tmp', aggregatedOutput, status, ...extra })

test('late started snapshots retain early deltas and a started aggregate carries the first line', async () => {
  for (const started of ['', null, 'unrelated', 'first\n']) {
    const f = fixture()
    await f.projector.project('agent', 1, 'item/commandExecution/outputDelta', delta('cmd', 'first\n'))
    await f.projector.project('agent', 1, 'item/started', event(command(started)))
    await f.projector.project('agent', 1, 'item/commandExecution/outputDelta', delta('cmd', 'second\n'))
    await f.projector.project('agent', 1, 'item/completed', event(command(null, 'completed', { exitCode: 0 })))
    assert.equal(f.doc().items[0]?.text, 'first\nsecond\n')
    assert.deepEqual(f.doc().events.filter(value => value.kind === 'command.output').map(value => (value.data as { delta: string }).delta), ['first\n', 'second\n'])
    await f.projector.dispose()
  }
  const f = fixture()
  await f.projector.project('agent', 1, 'item/started', event(command('first\n')))
  await f.projector.project('agent', 1, 'item/commandExecution/outputDelta', delta('cmd', 'second\n'))
  await f.projector.project('agent', 1, 'item/completed', event(command('', 'completed')))
  assert.equal(f.doc().items[0]?.text, 'first\nsecond\n')
  await f.projector.dispose()
})

test('completion snapshots preserve observed prefixes and suffixes without joining incompatible output', async () => {
  for (const snapshot of [null, '', 'first\n', 'second\n', 'first\nsecond\nthird\n', 'unrelated']) {
    const f = fixture()
    await f.projector.project('agent', 1, 'item/commandExecution/outputDelta', delta('cmd', 'first\nsecond\n'))
    await f.projector.project('agent', 1, 'item/completed', event(command(snapshot, 'completed')))
    const expected = snapshot === 'unrelated' || snapshot === 'first\nsecond\nthird\n' ? snapshot : 'first\nsecond\n'
    assert.equal(f.doc().items[0]?.text, expected)
    assert.equal(f.doc().items[0]?.completed, true)
    await f.projector.dispose()
  }
})

test('owning terminal enriches completed command output and absent metadata once without changing its result', async () => {
  const f = fixture()
  await f.projector.project('agent', 1, 'item/completed', event(command('second\n', 'failed', { exitCode: 1, durationMs: null })))
  const richer = command('first\nsecond\n', 'completed', { exitCode: 0, durationMs: 5, processId: 'p' })
  await f.projector.project('agent', 1, 'item/completed', event(richer))
  assert.equal(f.doc().items[0]?.text, 'second\n')
  await f.projector.project('agent', 0, 'turn/completed', complete([richer]))
  await f.projector.project('agent', 1, 'turn/completed', { ...complete([richer]), threadId: 'foreign' })
  await f.projector.project('agent', 1, 'turn/completed', complete([richer], 'completed', 'foreign'))
  assert.equal(f.doc().items[0]?.text, 'second\n')
  await f.projector.project('agent', 1, 'turn/completed', complete([richer]))
  const item = f.doc().items[0]!
  assert.equal(item.text, 'first\nsecond\n')
  const { aggregatedOutput: _output, ...expectedDetails } = command(null, 'failed', { exitCode: 1, durationMs: 5, processId: 'p' })
  assert.deepEqual(item.details, expectedDetails)
  assert.equal(f.doc().events.filter(value => value.kind === 'command.completed').length, 1)
  assert.equal(f.doc().events.filter(value => value.kind === 'turn.terminal').length, 1)
  const count = f.commits.length
  await f.projector.project('agent', 1, 'turn/completed', complete([command('first\nsecond\nthird\n', 'completed')]))
  assert.equal(f.commits.length, count)
  await f.projector.dispose()
})

test('terminal command enrichment rejects incompatible output and conflicting command identity', async () => {
  for (const snapshot of [command('different', 'completed'), command('prefix-original-suffix', 'completed'), command('', 'completed'), command(null, 'completed'), command('prefix-original', 'completed', { command: 'other' })]) {
    const f = fixture()
    await f.projector.project('agent', 1, 'item/completed', event(command('original', 'completed')))
    await f.projector.project('agent', 1, 'turn/completed', complete([snapshot]))
    assert.equal(f.doc().items[0]?.text, 'original')
    assert.equal(f.doc().events.filter(value => value.kind === 'command.completed').length, 1)
    await f.projector.dispose()
  }
})

test('bound authoritative read can enrich a completed command before finalizing its active turn', async () => {
  const f = fixture()
  await f.projector.project('agent', 1, 'item/completed', event(command('tail\n', 'completed', { exitCode: 0 })))
  const result = await f.projector.projectRead('agent', 1, { id: 'thread', cwd: '/tmp/test', ephemeral: false, model: null, turns: [{ id: 'turn', status: 'completed', error: null, items: [{ id: 'cmd', type: 'commandExecution', payload: command('head\ntail\n', 'completed', { exitCode: 0 }) }] }] })
  assert.equal(result.terminal?.status, 'completed')
  assert.equal(f.doc().items[0]?.text, 'head\ntail\n')
  assert.equal(f.doc().events.filter(value => value.kind === 'command.completed').length, 1)
  assert.equal(f.doc().events.find(value => value.kind === 'turn.terminal')?.recovered, true)
  await f.projector.dispose()
})

test('terminal enrichment respects UTF8 budgets without evicting retained output or metadata', async () => {
  const details = command(null, 'completed', { exitCode: 0 })
  const { aggregatedOutput: _output, ...retainedDetails } = details
  const limit = Buffer.byteLength(JSON.stringify(retainedDetails)) + Buffer.byteLength('甲乙')
  for (const output of ['甲乙丙丁', '丙丁甲乙']) {
    const f = fixture({ itemBytes: limit, turnBytes: limit })
    await f.projector.project('agent', 1, 'item/completed', event(command('甲乙', 'completed', { exitCode: 0 })))
    await f.projector.project('agent', 1, 'turn/completed', complete([command(output, 'completed', { exitCode: 0, extraMetadata: 'x'.repeat(100) })]))
    const item = f.doc().items[0]!
    assert.equal(item.text, '甲乙')
    assert.deepEqual(item.details, retainedDetails)
    assert.ok(Buffer.byteLength(item.text) + Buffer.byteLength(JSON.stringify(item.details)) <= limit)
    assert.equal(item.truncated, true)
    assert.equal(f.doc().events.filter(value => value.kind === 'command.completed').length, 1)
    await f.projector.dispose()
  }
})

test('delta batches stay unpublished until flush; default automatic flush is at 200ms', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()
  await f.projector.project('agent', 1, 'item/agentMessage/delta', delta('a', '甲'))
  await f.projector.project('agent', 1, 'item/agentMessage/delta', delta('a', '😀'))
  assert.equal(f.commits.length, 0)
  t.mock.timers.tick(199)
  assert.equal(f.commits.length, 0)
  t.mock.timers.tick(1)
  await f.projector.flush('agent')
  assert.equal(f.commits.length, 1)
  assert.equal(f.doc().items[0]?.text, '甲😀')
  assert.equal(f.doc().events[0]?.kind, 'assistant.delta')
  assert.deepEqual(f.doc().events[0]?.data, { delta: '甲😀' })
  await f.projector.dispose()
})

test('generation, thread, turn and completed-item ownership isolate every update', async () => {
  const f = fixture()
  await f.projector.project('agent', 0, 'item/agentMessage/delta', delta('a', 'old'))
  await f.projector.project('agent', 1, 'item/agentMessage/delta', { ...delta('a', 'foreign'), threadId: 'foreign' })
  await f.projector.project('agent', 1, 'item/agentMessage/delta', delta('a', 'wrong', 'other'))
  assert.equal(f.commits.length, 0)
  await f.projector.project('agent', 1, 'item/completed', event(message('a', 'correct')))
  await f.projector.project('agent', 1, 'item/agentMessage/delta', delta('a', 'late'))
  await f.projector.project('agent', 1, 'item/started', event(message('a', 'regression')))
  await f.projector.flush('agent')
  assert.equal(f.doc().items[0]?.text, 'correct')
  await f.projector.dispose()
})

test('complete final_answer wins over newer null/commentary; duplicate terminal is silent', async () => {
  const f = fixture()
  await f.projector.project('agent', 1, 'item/agentMessage/delta', delta('draft', 'pending'))
  const result = await f.projector.project('agent', 1, 'turn/completed', complete([message('f', 'final', 'final_answer'), message('later', 'fallback'), message('c', 'comment', 'commentary')]))
  assert.equal(result.terminal?.text, 'final')
  assert.equal(result.terminal?.selection, 'final_answer')
  assert.equal(f.doc().notifications.length, 1)
  const terminalCommit = f.commits.at(-1)!
  assert.ok(terminalCommit.facts.some(value => value.type === 'turn.terminal'))
  assert.equal(terminalCommit.events?.[0]?.kind, 'turn.terminal')
  assert.equal(f.doc().notifications[0]?.terminalRevision, f.doc().record.revision)
  const count = f.commits.length
  assert.deepEqual(await f.projector.project('agent', 1, 'turn/completed', complete([message('different', 'duplicate')], 'interrupted')), {})
  await f.projector.project('agent', 1, 'item/completed', event(message('late', 'late')))
  assert.equal(f.commits.length, count)
  await f.projector.dispose()
})

test('verified latest null-phase fallback and empty output remain explicit', async () => {
  const f = fixture()
  const result = await f.projector.project('agent', 1, 'turn/completed', complete([message('first', 'first'), message('latest', 'latest'), message('commentary', 'commentary', 'commentary')]))
  assert.equal(result.terminal?.text, 'latest')
  assert.equal(result.terminal?.selection, 'latest_null_phase')
  await f.projector.dispose()
  const empty = fixture()
  const missing = await empty.projector.project('agent', 1, 'turn/completed', complete([message('commentary', 'not final', 'commentary')]))
  assert.equal(missing.terminal?.status, 'completed')
  assert.equal(missing.terminal?.errorCode, 'EMPTY_FINAL_OUTPUT')
  assert.equal(missing.terminal?.text, '')
  await empty.projector.dispose()
})

test('failed and interrupted retain partial answer without completing from item notifications', async () => {
  for (const status of ['failed', 'interrupted']) {
    const f = fixture()
    await f.projector.project('agent', 1, 'item/completed', event(message('partial', 'partial')))
    assert.equal(f.doc().outcomes.length, 0)
    const result = await f.projector.project('agent', 1, 'turn/completed', complete([], status))
    assert.equal(result.terminal?.status, status)
    assert.equal(result.terminal?.partial, true)
    assert.equal(result.terminal?.text, 'partial')
    await f.projector.dispose()
  }
})

test('small UTF8 item/turn budgets bound deltas/events; full final and user input are independent', async () => {
  const f = fixture({ itemBytes: 8, turnBytes: 12 })
  await f.projector.project('agent', 1, 'item/agentMessage/delta', delta('a', '😀😀😀'))
  await f.projector.project('agent', 1, 'item/agentMessage/delta', delta('b', '甲甲甲'))
  await f.projector.flush('agent')
  const doc = f.doc()
  assert.equal(doc.items[0]?.text, '😀😀')
  assert.equal(doc.items[1]?.text, '甲')
  assert.equal(doc.items[0]?.bytesSeen, 12)
  assert.equal(doc.items[1]?.bytesSeen, 9)
  assert.equal(doc.events.filter(value => value.kind === 'output.truncated').length, 2)
  assert.ok(doc.events.filter(value => value.kind === 'assistant.delta').reduce((sum, value) => sum + Buffer.byteLength((value.data as { delta: string }).delta), 0) <= 12)
  const final = '最终答案😀'.repeat(100)
  const result = await f.projector.project('agent', 1, 'turn/completed', complete([message('final', final, 'final_answer')]))
  assert.equal(result.terminal?.text, final)
  assert.equal(f.doc().items.find(value => value.itemId === 'final')?.text, final)
  assert.equal(f.doc().messages[0]?.text, 'user input retained')
  assert.equal(f.doc().notifications.length, 1)
  await f.projector.dispose()
})

test('command/tool/file events preserve structured JSON without unbounded payload copies', async () => {
  const f = fixture({ itemBytes: 256, turnBytes: 512 })
  await f.projector.project('agent', 1, 'item/started', event({ id: 'cmd', type: 'commandExecution', command: 'pwd', cwd: '/tmp', aggregatedOutput: null, status: 'inProgress' }))
  await f.projector.project('agent', 1, 'item/commandExecution/outputDelta', delta('cmd', 'out'))
  await f.projector.project('agent', 1, 'item/completed', event({ id: 'cmd', type: 'commandExecution', command: 'pwd', cwd: '/tmp', aggregatedOutput: 'output', exitCode: 0, status: 'completed' }))
  await f.projector.project('agent', 1, 'item/completed', event({ id: 'tool', type: 'mcpToolCall', server: 'server', tool: 'inspect', arguments: { path: '/tmp' }, result: null }))
  await f.projector.project('agent', 1, 'item/completed', event({ id: 'file', type: 'fileChange', changes: [{ path: '/tmp/a', kind: { type: 'add' }, diff: 'x'.repeat(1000) }], status: 'completed' }))
  assert.ok(f.doc().events.some(value => value.kind === 'command.started' && typeof value.data === 'object'))
  assert.ok(f.doc().events.some(value => value.kind === 'command.output'))
  assert.ok(f.doc().events.some(value => value.kind === 'command.completed'))
  assert.ok(f.doc().events.some(value => value.kind === 'tool.activity'))
  assert.ok(f.doc().events.some(value => value.kind === 'file.changed'))
  assert.equal(f.doc().items.find(value => value.itemId === 'file')?.details, null)
  assert.equal(f.doc().items.find(value => value.itemId === 'file')?.truncated, true)
  await f.projector.dispose()
})

test('unknown harmless notifications are ignored; known malformed fields cannot commit', async () => {
  const f = fixture()
  await f.projector.project('agent', 1, 'future/notice', null)
  await assert.rejects(f.projector.project('agent', 1, 'item/agentMessage/delta', { ...delta('a', 'value'), delta: 42 }))
  await assert.rejects(f.projector.project('agent', 1, 'item/completed', event({ id: 'a', type: 'agentMessage', text: 'a', phase: 'invalid' })))
  await assert.rejects(f.projector.project('agent', 1, 'turn/completed', complete([], 'inProgress')))
  assert.equal(f.commits.length, 0)
  await f.projector.dispose()
})

test('buffered generation data is discarded after generation/turn switches; next turn never inherits answer', async () => {
  const f = fixture()
  await f.projector.project('agent', 1, 'item/agentMessage/delta', delta('same-id', 'stale'))
  await f.repo.commit('agent', { facts: [{ type: 'execution.changed', execution: 'running', activeTurnId: 'next' as TurnId, generation: 2 }] })
  await f.projector.flush('agent')
  assert.equal(f.doc().items.length, 0)
  const result = await f.projector.project('agent', 2, 'turn/completed', complete([], 'completed', 'next'))
  assert.equal(result.terminal?.text, '')
  assert.equal(result.terminal?.errorCode, 'EMPTY_FINAL_OUTPUT')
  await f.projector.dispose()
})

test('read recovery only projects bound active turn and marks recovered facts without starting inference', async () => {
  const f = fixture()
  const thread = { id: 'thread', cwd: '/tmp/test', ephemeral: false, model: null, turns: [{ id: 'foreign', status: 'completed' as const, error: null, items: [{ id: 'wrong', type: 'agentMessage', text: 'wrong', payload: { text: 'wrong' } }] }, { id: 'turn', status: 'completed' as const, error: null, items: [{ id: 'a', type: 'agentMessage', text: 'recovered', phase: null, payload: { text: 'recovered' } }] }] }
  assert.deepEqual(await f.projector.projectRead('agent', 0, thread), {})
  const result = await f.projector.projectRead('agent', 1, thread)
  assert.equal(result.terminal?.text, 'recovered')
  assert.ok(f.doc().events.every(value => value.recovered))
  assert.equal(f.doc().items.length, 1)
  assert.deepEqual(await f.projector.projectRead('agent', 1, thread), {})
  await f.projector.dispose()
})

test('default 1MiB item and 20MiB turn budgets truncate large output and preserve terminal', async () => {
  const f = fixture()
  const mib = 1024 * 1024
  const large = 'x'.repeat(mib + 1024)
  for (let index = 0; index < 21; index++) await f.projector.project('agent', 1, 'item/commandExecution/outputDelta', delta(`cmd-${index}`, large))
  await f.projector.flush('agent')
  const doc = f.doc()
  assert.equal(doc.items[0]?.text.length, mib)
  assert.equal(doc.items[20]?.text.length, 0)
  assert.equal(doc.items.reduce((sum, value) => sum + Buffer.byteLength(value.text), 0), 20 * mib)
  assert.equal(doc.events.filter(value => value.kind === 'command.output').reduce((sum, value) => sum + Buffer.byteLength((value.data as { delta: string }).delta), 0), 20 * mib)
  assert.equal(doc.events.filter(value => value.kind === 'output.truncated').length, 21)
  const result = await f.projector.project('agent', 1, 'turn/completed', complete([message('final', 'final answer', 'final_answer')]))
  assert.equal(result.terminal?.text, 'final answer')
  assert.equal(f.doc().record.activeTurnId, null)
  assert.equal(f.doc().messages[0]?.state, 'completed')
  assert.equal(f.doc().notifications.length, 1)
  await f.projector.dispose()
})

test('timeline budgets include started, delta and completed copies cumulatively', async () => {
  const f = fixture({ itemBytes: 256, turnBytes: 300 })
  await f.projector.project('agent', 1, 'item/started', event({ id: 'cmd', type: 'commandExecution', command: 'pwd', cwd: '/tmp', aggregatedOutput: null, status: 'inProgress' }))
  await f.projector.project('agent', 1, 'item/commandExecution/outputDelta', delta('cmd', 'x'.repeat(200)))
  await f.projector.project('agent', 1, 'item/completed', event({ id: 'cmd', type: 'commandExecution', command: 'pwd', cwd: '/tmp', aggregatedOutput: 'x'.repeat(200), status: 'completed' }))
  const retained = f.doc().events.filter(value => value.kind !== 'output.truncated').reduce((sum, value) => {
    const data = value.data as { text?: string; delta?: string; details?: JsonValue }
    return sum + Buffer.byteLength(data.text ?? data.delta ?? '') + (data.details == null ? 0 : Buffer.byteLength(JSON.stringify(data.details)))
  }, 0)
  assert.ok(retained <= 256)
  await f.projector.dispose()
})

test('failed delta-only answer stays partial and failed terminal pauses linked messages', async () => {
  const f = fixture()
  await f.projector.project('agent', 1, 'item/agentMessage/delta', delta('a', 'partial draft'))
  const result = await f.projector.project('agent', 1, 'turn/completed', complete([], 'failed'))
  assert.equal(result.terminal?.text, 'partial draft')
  assert.equal(result.terminal?.partial, true)
  assert.equal(f.doc().messages[0]?.state, 'failed')
  assert.equal(f.doc().record.execution, 'paused')
  assert.equal(f.doc().record.queuePaused, true)
  await f.projector.dispose()
})

test('automatic flush failure has an owner and is reported by explicit flush', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()
  const commit = f.repo.commit
  f.repo.commit = async () => { throw new Error('store-failure') }
  await f.projector.project('agent', 1, 'item/agentMessage/delta', delta('a', 'retained'))
  t.mock.timers.tick(200)
  await assert.rejects(f.projector.flush('agent'), /store-failure/)
  f.repo.commit = commit
  await assert.rejects(f.projector.flush('agent'), /store-failure/)
  assert.ok(f.projector.diagnostics.includes('events.flush-failed'))
  assert.equal(f.doc().items[0]?.text, 'retained')
  await f.projector.dispose()
})

test('dispose clears timers and flushes pending deltas exactly once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()
  await f.projector.project('agent', 1, 'item/agentMessage/delta', delta('a', 'drain'))
  const disposal = f.projector.dispose()
  assert.equal(disposal, f.projector.dispose())
  await disposal
  t.mock.timers.tick(1000)
  assert.equal(f.doc().items[0]?.text, 'drain')
  assert.equal(f.commits.length, 1)
  await assert.rejects(f.projector.project('agent', 1, 'future/notice', {}))
})
