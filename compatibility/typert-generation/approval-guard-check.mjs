#!/usr/bin/env node
// Method-level guard checks against the generated workspace; no Desktop or Codex process starts.
import assert from 'node:assert/strict'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(process.argv[2] ?? '/tmp/dsh-standby-dev/typert-probe-final2')
const { CodexStandbyProbe, configureApprovalProbe } = await import(pathToFileURL(join(root, 'packages/probe/lib/types/index.js')).href)
let calls = 0
configureApprovalProbe({
  pending: () => '{"requestId":"probe-request"}',
  reply: async (id, decision) => {
    calls++
    assert.equal(id, 'probe-request')
    assert.equal(decision, 'decline')
    return 'persisted-decline'
  },
})
const operator = {}
const receiver = invocation => ({ ctx: { invocation, connection: { operator } } })
await assert.rejects(CodexStandbyProbe.prototype.reply.call(receiver(undefined), 'probe-request', 'decline'), /Authenticated/)
await assert.rejects(CodexStandbyProbe.prototype.reply.call(receiver({ peer: {} }), 'probe-request', 'decline'), /Authenticated/)
assert.equal(calls, 0)
assert.equal(await CodexStandbyProbe.prototype.reply.call(receiver({ peer: operator }), 'synthetic-pending', 'decline'), 'synthetic-declined')
assert.equal(calls, 0)
await assert.rejects(CodexStandbyProbe.prototype.reply.call(receiver({ peer: operator }), 'probe-request', 'accept'), /Only decline/)
assert.equal(calls, 0)
assert.equal(await CodexStandbyProbe.prototype.reply.call(receiver({ peer: operator }), 'probe-request', 'decline'), 'persisted-decline')
assert.equal(calls, 1)
assert.equal(await CodexStandbyProbe.prototype.pending.call(receiver({ peer: operator })), '{"requestId":"probe-request"}')
console.log(JSON.stringify({ scope: 'method-level; not actual Desktop or Codex approval', directReplyRejected: true, foreignPeerRejected: true, nonDeclineRejected: true, syntheticRouteKept: true, operatorDelegateAwaited: true, pendingDelegated: true }, null, 2))
