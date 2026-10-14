import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { ApprovalBroker } from '../../src/approvals/broker.js'
import { reduceStandby } from '../../src/persistence/repository.js'
import type { AgentId, CommitInput, JsonValue, MessageId, RequestId, StandbyDocument, StandbyEvent, StandbyRecord, ThreadId, TurnId } from '../../src/types.js'

function fixture() {
  const now = new Date().toISOString()
  const record: StandbyRecord = { schemaVersion: 1, agentId: 'agent' as AgentId, name: 'test', hostProfileId: 'profile', parentSessionId: 'parent', workspaceId: 'workspace', cwdRealpath: '/tmp/test', codexThreadId: 'thread' as ThreadId, codexHomeFingerprint: 'test', runtimeVersion: '0.153.4', lifecycle: 'active', execution: 'running', queuePaused: false, parentFrozen: false, activeTurnId: 'turn' as TurnId, lastOutcome: null, nextEventSeq: 1, revision: 0, generation: 1, createdAt: now, updatedAt: now, actualModel: null, diagnosticCode: null }
  let document = reduceStandby(undefined, 'agent', { facts: [{ type: 'created', record, message: { agentId: record.agentId, messageId: 'message' as MessageId, requestId: 'request' as RequestId, source: 'human', deliveryMode: 'queue', text: 'test', state: 'submitted', codexTurnId: record.activeTurnId, enqueuedSeq: 1, createdAt: now, replacesMessageId: null } }] }, now).document
  const listeners = new Set<(doc: StandbyDocument, events: StandbyEvent[]) => void>()
  const commits: CommitInput[] = []
  let fail = false
  const repo = {
    get(_id: string) { return structuredClone(document) },
    list() { return [structuredClone(document)] },
    subscribe(listener: (doc: StandbyDocument, events: StandbyEvent[]) => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    async commit(_id: string, input: CommitInput) {
      if (fail) throw new Error('disk-failure')
      commits.push(input)
      const reduced = reduceStandby(document, 'agent', input, now)
      document = reduced.document
      for (const listener of listeners) listener(structuredClone(document), reduced.events)
      return structuredClone(document)
    },
  }
  const broker = new ApprovalBroker(repo)
  return { broker, repo, commits, fail: (value: boolean) => { fail = value }, doc: () => repo.get('agent'), listeners }
}
const command = 'item/commandExecution/requestApproval'
const file = 'item/fileChange/requestApproval'
const params = (itemId = 'item', extra: Record<string, unknown> = {}) => ({ threadId: 'thread', turnId: 'turn', itemId, command: 'pwd', cwd: '/tmp', ...extra })
const hasCode = (code: string) => (value: unknown) => typeof value === 'object' && value !== null && 'code' in value && value.code === `codexStandby/${code}`

async function pending(f: ReturnType<typeof fixture>, method = command, raw = params(), token = 'token') {
  const response = f.broker.handle('agent', 1, method, raw, token)
  void response.catch(() => undefined)
  await tick()
  return { response, approval: f.doc().approvals.at(-1)! }
}

test('approval waits for actual human; intent/reply_prepared commit precedes the sole handler response', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture()
  const p = await pending(f)
  let resolved = false
  void p.response.then(() => { resolved = true })
  t.mock.timers.tick(1_000_000)
  await tick()
  assert.equal(resolved, false)
  assert.equal(p.approval.requestToken, 'token')
  assert.deepEqual(p.approval.availableDecisions, ['accept', 'acceptForSession', 'decline', 'cancel'])
  await f.broker.reply('agent', 1, p.approval.approvalId, 'accept', 'click')
  assert.deepEqual(await p.response, { decision: 'accept' })
  assert.equal(f.doc().approvals[0]?.state, 'reply_prepared')
  assert.equal(f.doc().intents[0]?.state, 'prepared')
  const replyCommit = f.commits.at(-1)!
  assert.ok(replyCommit.facts.some(value => value.type === 'intent.prepared'))
  assert.ok(replyCommit.facts.some(value => value.type === 'approval.changed' && value.state === 'reply_prepared'))
  assert.equal(f.doc().record.execution, 'waiting_approval')
  const count = f.commits.length
  await f.broker.reply('agent', 1, p.approval.approvalId, 'accept', 'click')
  await f.broker.reply('agent', 1, p.approval.approvalId, 'accept', 'repeat-click')
  assert.equal(f.commits.length, count)
  await assert.rejects(f.broker.reply('agent', 1, p.approval.approvalId, 'decline', 'click'), hasCode('REQUEST_ID_CONFLICT'))
  await f.broker.dispose()
})

test('request receipt is committed atomically with reply intent before handler resolves', async () => {
  const f = fixture()
  const p = await pending(f)
  const request = { key: 'profile:parent:approval.reply:click', hash: 'hash', receipt: { requestId: 'click' as RequestId, agentId: 'agent' as AgentId, accepted: true, deliveryState: 'reply_prepared', revision: 0 } }
  const responseCheck = p.response.then(value => {
    const input = f.commits.at(-1)!
    assert.deepEqual(input.request, request)
    assert.ok(input.facts.some(fact => fact.type === 'intent.prepared'))
    assert.ok(input.facts.some(fact => fact.type === 'approval.changed' && fact.state === 'reply_prepared'))
    return value
  })
  await f.broker.reply('agent', 1, p.approval.approvalId, 'decline', 'click', request)
  assert.deepEqual(await responseCheck, { decision: 'decline' })
  assert.equal(f.doc().requests[0]?.receipt.requestId, 'click')
  assert.equal(f.doc().requests[0]?.receipt.revision, f.doc().record.revision)
  await f.broker.dispose()
})

test('same item multiple official tokens produce independently bound human responses', async () => {
  const f = fixture()
  const first = await pending(f, command, params('same-item'), 'first-token')
  const second = await pending(f, command, params('same-item'), 'second-token')
  assert.notEqual(first.approval.approvalId, second.approval.approvalId)
  await f.broker.reply('agent', 1, second.approval.approvalId, 'decline', 'second')
  assert.deepEqual(await second.response, { decision: 'decline' })
  assert.equal(f.doc().approvals[0]?.state, 'pending')
  assert.equal(f.doc().record.execution, 'waiting_approval')
  await f.broker.reply('agent', 1, first.approval.approvalId, 'acceptForSession', 'first')
  assert.deepEqual(await first.response, { decision: 'acceptForSession' })
  await f.broker.dispose()
})

test('explicit available decisions restrict native choices; absent field uses fixed schema compatibility', async () => {
  const f = fixture()
  const p = await pending(f, file, params('file', { availableDecisions: ['decline', 'cancel'], grantRoot: '/tmp' }))
  assert.deepEqual(p.approval.availableDecisions, ['decline', 'cancel'])
  assert.deepEqual(p.approval.scope, { itemId: 'file', grantRoot: '/tmp' })
  await assert.rejects(f.broker.reply('agent', 1, p.approval.approvalId, 'accept', 'bad'), hasCode('PROTOCOL_UNSUPPORTED'))
  await f.broker.reply('agent', 1, p.approval.approvalId, 'cancel', 'good')
  assert.deepEqual(await p.response, { decision: 'cancel' })
  await f.broker.dispose()
})

test('native proposal decisions preserve JSON objects and accept only proposed amendments', async () => {
  const f = fixture()
  const exec: JsonValue = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['pwd'] } }
  const network: JsonValue = { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'example.test', action: 'allow' } } }
  const p = await pending(f, command, params('cmd', { proposedExecpolicyAmendment: ['pwd'], proposedNetworkPolicyAmendments: [{ host: 'example.test', action: 'allow' }], availableDecisions: [exec, network, 'decline'] }))
  assert.deepEqual(p.approval.availableDecisions, [exec, network, 'decline'])
  await assert.rejects(f.broker.reply('agent', 1, p.approval.approvalId, { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['rm'] } }, 'wrong'), hasCode('PROTOCOL_UNSUPPORTED'))
  await f.broker.reply('agent', 1, p.approval.approvalId, network, 'network')
  assert.deepEqual(await p.response, { decision: network })
  await f.broker.dispose()
})

test('malformed/empty/unknown decision offers fail without creating a fake pending approval', async () => {
  const f = fixture()
  for (const availableDecisions of [[], ['approved'], [true], ['accept', { unexpected: true }], [{ acceptWithExecpolicyAmendment: { execpolicy_amendment: ['pwd'] } }]]) {
    await assert.rejects(f.broker.handle('agent', 1, command, params('bad', { availableDecisions }), `token-${JSON.stringify(availableDecisions)}`), hasCode('PROTOCOL_UNSUPPORTED'))
  }
  await assert.rejects(f.broker.handle('agent', 1, file, params('bad', { proposedExecpolicyAmendment: ['pwd'], availableDecisions: [{ acceptWithExecpolicyAmendment: { execpolicy_amendment: ['pwd'] } }] }), 'file-token'), hasCode('PROTOCOL_UNSUPPORTED'))
  assert.equal(f.doc().approvals.length, 0)
  await f.broker.dispose()
})

test('stale generations, wrong threads and turns cannot create or answer approvals', async () => {
  const f = fixture()
  for (const [generation, raw] of [[0, params()], [1, params('a', { threadId: 'foreign' })], [1, params('a', { turnId: 'foreign' })]] as const) {
    await assert.rejects(f.broker.handle('agent', generation, command, raw, 'bad'), hasCode('APPROVAL_EXPIRED'))
  }
  const p = await pending(f)
  await assert.rejects(f.broker.reply('agent', 0, p.approval.approvalId, 'accept', 'stale'), hasCode('APPROVAL_EXPIRED'))
  await f.repo.commit('agent', { facts: [{ type: 'execution.changed', execution: 'running', activeTurnId: 'new-turn' as TurnId, generation: 2 }] })
  await assert.rejects(p.response, hasCode('APPROVAL_EXPIRED'))
  assert.equal(f.doc().approvals[0]?.state, 'expired')
  await assert.rejects(f.broker.reply('agent', 2, p.approval.approvalId, 'accept', 'old-ui'), hasCode('APPROVAL_EXPIRED'))
  await f.broker.dispose()
})

test('turn terminal immediately expires pending handler; repeated terminal cannot approve old UI', async () => {
  const f = fixture()
  const p = await pending(f)
  const outcome = { turnId: 'turn' as TurnId, status: 'completed' as const, text: 'done', partial: false, selection: 'latest_null_phase' as const, errorCode: null, completedAt: new Date().toISOString() }
  await f.repo.commit('agent', { facts: [{ type: 'turn.terminal', outcome, notification: { completionId: 'completion', turnId: outcome.turnId, terminalRevision: 3, state: 'pending', createdAt: outcome.completedAt } }] })
  await assert.rejects(p.response, hasCode('APPROVAL_EXPIRED'))
  await assert.rejects(f.broker.reply('agent', 1, p.approval.approvalId, 'accept', 'late'), hasCode('APPROVAL_EXPIRED'))
  assert.equal(f.doc().approvals[0]?.decision, null)
  await f.broker.dispose()
})

test('connection invalidation persists expiry and blocks queued replies for the same generation', async () => {
  const f = fixture()
  const p = await pending(f)
  const invalidation = f.broker.invalidate('agent', 'connection-lost')
  const lateReply = f.broker.reply('agent', 1, p.approval.approvalId, 'accept', 'late')
  await invalidation
  await assert.rejects(p.response, hasCode('APPROVAL_EXPIRED'))
  await assert.rejects(lateReply, hasCode('APPROVAL_EXPIRED'))
  await assert.rejects(f.broker.handle('agent', 1, command, params(), 'new-token'), hasCode('APPROVAL_EXPIRED'))
  assert.equal(f.doc().approvals[0]?.decision, null)
  await f.broker.dispose()
})

test('unsupported server requests reject or safely cancel without invoking human approval', async () => {
  const f = fixture()
  await assert.rejects(f.broker.handle('agent', 1, 'future/request', {}, 'unknown'), hasCode('PROTOCOL_UNSUPPORTED'))
  assert.deepEqual(await f.broker.handle('agent', 1, 'item/permissions/requestApproval', {}, 'permission'), { permissions: {}, scope: 'turn' })
  assert.deepEqual(await f.broker.handle('agent', 1, 'mcpServer/elicitation/request', {}, 'elicitation'), { action: 'cancel', content: null, _meta: null })
  assert.equal(f.doc().approvals.length, 0)
  await f.broker.dispose()
})

test('duplicate token is rejected and requestId conflicts across approvals cannot create a second intent', async () => {
  const f = fixture()
  const first = await pending(f)
  await assert.rejects(f.broker.handle('agent', 1, command, params(), 'token'), hasCode('PROTOCOL_UNSUPPORTED'))
  await f.broker.reply('agent', 1, first.approval.approvalId, 'decline', 'same-id')
  await first.response
  const second = await pending(f, command, params('second'), 'second-token')
  await assert.rejects(f.broker.reply('agent', 1, second.approval.approvalId, 'accept', 'same-id'), hasCode('REQUEST_ID_CONFLICT'))
  await f.broker.invalidate('agent', 'stop')
  await assert.rejects(second.response, hasCode('APPROVAL_EXPIRED'))
  await f.broker.dispose()
})

test('persistence failure never resolves human handler with a decision', async () => {
  const f = fixture()
  const p = await pending(f)
  f.fail(true)
  await assert.rejects(f.broker.reply('agent', 1, p.approval.approvalId, 'accept', 'click'), /disk-failure/)
  assert.equal(f.doc().approvals[0]?.state, 'pending')
  f.fail(false)
  await f.broker.invalidate('agent', 'store-failed')
  await assert.rejects(p.response, hasCode('APPROVAL_EXPIRED'))
  assert.equal(f.doc().approvals[0]?.decision, null)
  await f.broker.dispose()
})

test('failed durable expiry still rejects dead handler and can be retried without decision', async () => {
  const f = fixture()
  const p = await pending(f)
  f.fail(true)
  await assert.rejects(f.broker.invalidate('agent', 'connection-lost'), /disk-failure/)
  await assert.rejects(p.response, hasCode('APPROVAL_EXPIRED'))
  assert.equal(f.doc().approvals[0]?.state, 'pending')
  f.fail(false)
  await f.broker.invalidate('agent', 'retry-expiry')
  assert.equal(f.doc().approvals[0]?.state, 'expired')
  assert.equal(f.doc().approvals[0]?.decision, null)
  await f.broker.dispose()
})

test('restarted broker cannot treat historical reply_prepared as a live handler', async () => {
  const f = fixture()
  const p = await pending(f)
  await f.broker.reply('agent', 1, p.approval.approvalId, 'accept', 'click')
  await p.response
  const replacement = new ApprovalBroker(f.repo)
  await assert.rejects(replacement.reply('agent', 1, p.approval.approvalId, 'accept', 'click'), hasCode('APPROVAL_EXPIRED'))
  assert.equal(f.doc().approvals[0]?.state, 'expired')
  assert.equal(f.doc().intents[0]?.state, 'unknown')
  await replacement.dispose()
  await f.broker.dispose()
})

test('dispose owns all pending requests and subscription cleanup, idempotently', async () => {
  const f = fixture()
  const p = await pending(f)
  const disposal = f.broker.dispose()
  assert.equal(disposal, f.broker.dispose())
  await disposal
  await assert.rejects(p.response, hasCode('APPROVAL_EXPIRED'))
  assert.equal(f.doc().approvals[0]?.state, 'expired')
  assert.equal(f.listeners.size, 0)
  await assert.rejects(f.broker.handle('agent', 1, command, params(), 'late'), hasCode('APPROVAL_EXPIRED'))
})
