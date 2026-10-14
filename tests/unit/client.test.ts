import assert from 'node:assert/strict'
import { test } from 'node:test'
import { advanceSequence, isCurrentApproval, mergeEvents } from '../../src/client/state.tsx'
import type { AgentId, ApprovalRecord, StandbyEvent, StandbyRecord, ThreadId, TurnId } from '../../src/types.ts'

const agentId = 'standby-a' as AgentId
function event(seq: number, agent = agentId, generation = 2): StandbyEvent {
  return { eventId: `${agent}:${seq}`, agentId: agent, seq, generation, threadId: null, turnId: null, itemId: null, at: '2026-10-11T00:00:00.000Z', kind: 'agent.state', data: null }
}

test('client cursor consumes events, never skips replay because ready reports a high water', () => {
  let cursor = 2
  cursor = advanceSequence(cursor, { kind: 'ready', agentId, highWater: 100, generation: 3 }, agentId)
  assert.equal(cursor, 2)
  cursor = advanceSequence(cursor, { kind: 'event', event: event(3) }, agentId)
  assert.equal(cursor, 3)
  assert.equal(advanceSequence(cursor, { kind: 'event', event: event(20, 'other' as AgentId) }, agentId), 3)
  assert.equal(advanceSequence(cursor, { kind: 'event', event: event(1) }, agentId), 3)
})

test('client event history deduplicates replay and pages, rejects other identities, and stays bounded', () => {
  const result = mergeEvents([event(4), event(3)], [event(3), event(1, agentId, 1), event(9, 'other' as AgentId), event(5)], agentId, 3)
  assert.deepEqual(result.map(entry => entry.seq), [3, 4, 5])
  assert.equal(result.length, 3)
  assert.equal(mergeEvents([], [event(1, agentId, 1)], agentId)[0]?.generation, 1)
})

test('client approval controls require a pending request for the exact current generation, turn, and thread', () => {
  const record = { agentId, generation: 2, activeTurnId: 'turn-a' as TurnId, codexThreadId: 'thread-a' as ThreadId } as StandbyRecord
  const approval: ApprovalRecord = { approvalId: 'approval-a', agentId, generation: 2, threadId: 'thread-a' as ThreadId, turnId: 'turn-a' as TurnId, requestToken: '1', kind: 'command', scope: null, availableDecisions: ['accept', 'decline'], state: 'pending', decision: null, createdAt: '2026-10-11T00:00:00.000Z' }
  assert.equal(isCurrentApproval(approval, record), true)
  assert.equal(isCurrentApproval({ ...approval, generation: 1 }, record), false)
  assert.equal(isCurrentApproval({ ...approval, turnId: 'turn-old' as TurnId }, record), false)
  assert.equal(isCurrentApproval({ ...approval, threadId: 'thread-old' as ThreadId }, record), false)
  assert.equal(isCurrentApproval({ ...approval, state: 'reply_prepared' }, record), false)
  assert.equal(isCurrentApproval({ ...approval, agentId: 'other' as AgentId }, record), false)
})
