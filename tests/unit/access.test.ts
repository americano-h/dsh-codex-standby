import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, realpath, rm, symlink, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { createHostAdapter, type StandbyHost } from '../../src/host/adapter.ts'
import { registerTools } from '../../src/tools/index.ts'
import { apply as applyPresetTools, Config as PresetToolsConfig } from '../../src/tools/preset.ts'
import { CodexStandby } from '../../src/service/remote.ts'
import type { StandbyService } from '../../src/service/standby-service.ts'
import type { AgentId, EventFrame, ParentIdentity, RequestId, WriteReceipt, WireEventFrame } from '../../src/types.ts'

const parent: ParentIdentity = { hostProfileId: 'profile', parentSessionId: 'parent', workspaceId: 'workspace', cwdRealpath: '/synthetic' }
const agent = { id: 'parent', session: { id: 'parent', header: { cwd: '/synthetic' } } } as unknown as Agent
const receipt: WriteReceipt = { requestId: 'request' as RequestId, agentId: 'standby' as AgentId, accepted: true, deliveryState: 'queued', revision: 1 }
function fixtures() {
  const calls: Array<{ method: string; args: unknown[] }> = []
  let allowed = true
  const host: StandbyHost = {
    profileId: 'profile', storeRoot: '/synthetic', codexHomeFingerprint: 'fingerprint', archived: () => false,
    requireOperator() { calls.push({ method: 'operator', args: [] }); if (!allowed) throw new Error('denied') },
    async identity(caller) { calls.push({ method: 'identity', args: [caller] }); if (caller !== agent) throw new Error('forged identity'); return parent },
  }
  const write = (method: string) => async (...args: unknown[]) => { calls.push({ method, args }); return receipt }
  const service = {
    create: write('create'), send: write('send'), queue: write('queue'), stop: write('stop'),
    archive: write('archive'), restore: write('restore'), rename: write('rename'),
    reconcile: write('reconcile'), claim: write('claim'), approve: write('approve'),
    list(...args: unknown[]) { calls.push({ method: 'list', args }); return { records: [], nextCursor: null } },
    snapshot(...args: unknown[]) { calls.push({ method: 'snapshot', args }); return {} },
    events(...args: unknown[]) { calls.push({ method: 'events', args }); return {} },
    output(...args: unknown[]) { calls.push({ method: 'output', args }); return {} },
    async *watch(...args: unknown[]): AsyncIterable<EventFrame> {
      calls.push({ method: 'watch', args })
      yield { kind: 'ready', agentId: 'standby' as AgentId, highWater: 3, generation: 1 }
    },
  } as unknown as StandbyService
  return { host, service, calls, deny() { allowed = false } }
}
function toolContext() {
  const definitions = new Map<string, ToolDefinition>()
  const disposed: string[] = []
  const ctx = { tools: { register(definition: ToolDefinition) { definitions.set(definition.name, definition); return () => { definitions.delete(definition.name); disposed.push(definition.name) } } } } as unknown as Context
  return { ctx, definitions, disposed }
}
const exec = { agent, signal: new AbortController().signal } as unknown as ToolRunContext

test('tools expose exactly the spec family, strict inputs and canonical JSON receipts', async () => {
  const fixture = fixtures()
  const tools = toolContext()
  const dispose = registerTools(tools.ctx, fixture.service, fixture.host, 'custom_')
  assert.deepEqual([...tools.definitions.keys()], ['custom_create', 'custom_send', 'custom_list', 'custom_status', 'custom_output', 'custom_interrupt', 'custom_queue'])
  for (const tool of tools.definitions.values()) assert.equal(tool.parameters.additionalProperties, false)
  const create = tools.definitions.get('custom_create')!
  const args = { request_id: 'request', name: 'Standby', prompt: 'Task' }
  const value = await create.execute(args, exec)
  assert.deepEqual(validateJsonSchemaValue(create.output.schema, value), [])
  assert.deepEqual(create.output.render(args, { ...receipt }), [{ type: 'text', text: JSON.stringify(receipt) }])
  assert.deepEqual(fixture.calls, [{ method: 'identity', args: [agent] }, { method: 'create', args: [parent, args, 'parent_agent'] }])
  dispose(); dispose()
  assert.deepEqual(tools.disposed, ['custom_queue', 'custom_interrupt', 'custom_output', 'custom_status', 'custom_list', 'custom_send', 'custom_create'])
})

test('model caller fields and execution overrides fail before host or service calls', async () => {
  const fixture = fixtures()
  const tools = toolContext()
  const dispose = registerTools(tools.ctx, fixture.service, fixture.host, 'codex_standby_')
  try {
    const create = tools.definitions.get('codex_standby_create')!
    for (const key of ['parentSessionId', 'workspaceId', 'hostProfileId', 'cwdRealpath', 'source', 'agent', 'model', 'env', 'sandbox', 'approvalPolicy']) {
      await assert.rejects(create.execute({ request_id: 'request', name: 'name', prompt: 'prompt', [key]: 'forged' }, exec))
    }
    assert.equal(fixture.calls.length, 0)
    await assert.rejects(create.execute({ request_id: 'request', name: 'name', prompt: 'prompt' }, { ...exec, agent: undefined }))
    assert.equal(fixture.calls.at(-1)?.method, 'identity')
    assert.equal(fixture.calls.some(call => call.method === 'create'), false)
  } finally { dispose() }
})

test('a pre-aborted tool never calls host identity or accepts a durable request', async () => {
  const fixture = fixtures(); const tools = toolContext()
  const dispose = registerTools(tools.ctx, fixture.service, fixture.host, 'codex_standby_')
  try {
    const aborted = { ...exec, signal: AbortSignal.abort() }
    await assert.rejects(tools.definitions.get('codex_standby_create')!.execute({ request_id: 'request', name: 'name', prompt: 'prompt' }, aborted))
    assert.deepEqual(fixture.calls, [])
  } finally { dispose() }
})

test('preset consumers register independent prefixes and reject trusted runtime config', () => {
  const fixture = fixtures(); const first = toolContext(); const second = toolContext()
  Object.assign(first.ctx, { standbyService: fixture.service, standbyHost: fixture.host })
  Object.assign(second.ctx, { standbyService: fixture.service, standbyHost: fixture.host })
  assert.deepEqual(PresetToolsConfig.parse({}), { toolPrefix: 'codex_standby_' })
  assert.throws(() => PresetToolsConfig.parse({ toolPrefix: 'invalid-name_' }))
  assert.throws(() => PresetToolsConfig.parse({ model: 'forged' }))
  const disposeFirst = applyPresetTools(first.ctx)
  const disposeSecond = applyPresetTools(second.ctx, { toolPrefix: 'review_' })
  assert.equal(first.definitions.has('codex_standby_create'), true)
  assert.equal(second.definitions.has('review_create'), true)
  disposeFirst()
  assert.equal(first.definitions.size, 0)
  assert.equal(second.definitions.size, 7)
  disposeSecond()
})

function remoteFixture() {
  const fixture = fixtures()
  const ctx = new Context()
  ctx.provide('standbyHost', fixture.host)
  ctx.provide('standbyService', fixture.service)
  return { ...fixture, remote: new CodexStandby(ctx) }
}

test('Remote methods authorize operator before all mutations and reads', async () => {
  const fixture = remoteFixture()
  fixture.deny()
  const remote = fixture.remote
  const mutations = [
    () => remote.create(agent, 'request', 'name', 'prompt'), () => remote.send(agent, 'standby', 'request', 'message'),
    () => remote.queue(agent, 'standby', 'request', 'pause'), () => remote.stop(agent, 'standby', 'request'),
    () => remote.archive(agent, 'standby', 'request'), () => remote.restore(agent, 'standby', 'request'),
    () => remote.rename(agent, 'standby', 'request', 'name'), () => remote.reconcile(agent, 'standby', 'request', 'resend', 'message'),
    () => remote.claim(agent, 'standby', 'request', 'notice'), () => remote.approve(agent, 'standby', 'request', 'approval', 'decline'),
    () => remote.list(agent), () => remote.status(agent, 'standby'), () => remote.events(agent, 'standby'), () => remote.output(agent, 'standby'),
    async () => { for await (const _frame of remote.watch(agent, 'standby', 0, new AbortController().signal)) {} },
  ]
  for (const invoke of mutations) await assert.rejects(invoke(), /denied/)
  assert.equal(fixture.calls.length, mutations.length)
  assert.equal(fixture.calls.every(call => call.method === 'operator'), true)
  assert.deepEqual(remoteMethods(remote).map(marker => marker.method), ['list', 'status', 'output', 'events', 'watch', 'create', 'send', 'queue', 'stop', 'archive', 'restore', 'rename', 'reconcile', 'claim', 'approve'])
})

test('Remote creates human messages, validates parameters, and forwards stream identity and signal', async () => {
  const fixture = remoteFixture()
  assert.deepEqual(await fixture.remote.send(agent, 'standby', 'request', 'message'), receipt)
  assert.deepEqual(fixture.calls.at(-1), { method: 'send', args: [parent, { agent_id: 'standby', request_id: 'request', message: 'message', delivery_mode: 'queue', resume_queue: false }, 'human'] })
  await assert.rejects(fixture.remote.queue(agent, 'standby', 'request', 'forged' as 'pause'), error => typeof error === 'object' && error !== null && 'code' in error && error.code === 'gateway/bad-request')
  assert.equal(fixture.calls.some(call => call.method === 'queue'), false)
  const signal = new AbortController().signal
  const frames: WireEventFrame[] = []
  for await (const frame of fixture.remote.watch(agent, 'standby', 2, signal)) frames.push(frame)
  assert.deepEqual(frames, [{ kind: 'ready', agentId: 'standby', highWater: 3, generation: 1 }])
  assert.deepEqual(fixture.calls.at(-1), { method: 'watch', args: [parent, 'standby', 2, signal] })
})

test('host operator authorization uses only the invocation-bearing caller context', () => {
  const ctx = new Context()
  const operator = {}
  ctx.provide('connection', { operator } as typeof ctx.connection)
  // A Remote Service installs the public default invocation accessor.
  new CodexStandby(ctx)
  const host = createHostAdapter(ctx, { name: 'synthetic', dir: '/synthetic', home: '/synthetic' })
  const caller = ctx.extend({ invocation: { peer: operator } })
  const foreign = ctx.extend({ invocation: { peer: {} } })
  const denied = (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === 'codexStandby/ACCESS_DENIED'
  assert.doesNotThrow(() => host.requireOperator(caller))
  assert.equal(ctx.invocation, undefined)
  assert.throws(() => host.requireOperator(ctx), denied)
  assert.throws(() => host.requireOperator(foreign), denied)
  assert.throws(() => Reflect.apply(host.requireOperator, host, []), denied)
})

test('Cordis traceable Remote passes its invocation context to reads and approval defense', async () => {
  const fixture = fixtures()
  const ctx = new Context()
  const operator = {}
  ctx.provide('connection', { operator } as typeof ctx.connection)
  const authorization = createHostAdapter(ctx, { name: 'synthetic', dir: '/synthetic', home: '/synthetic' })
  const checked: Context[] = []
  ctx.provide('standbyHost', {
    ...fixture.host,
    requireOperator(caller) {
      authorization.requireOperator(caller)
      checked.push(caller!)
    },
  })
  ctx.provide('standbyService', fixture.service)
  new CodexStandby(ctx)
  const caller = ctx.extend({ invocation: { peer: operator } })
  const remote = caller.get('codexStandby')
  assert.ok(remote)
  assert.deepEqual(await remote.list(agent), { records: [], nextCursor: null })
  assert.equal(checked[0]?.invocation?.peer, operator)
  assert.deepEqual(await remote.approve(agent, 'standby', 'request', 'approval', 'decline'), receipt)
  const forwarded = fixture.calls.at(-1)!
  assert.equal(forwarded.method, 'approve')
  assert.deepEqual(forwarded.args.slice(0, 2), [parent, { agent_id: 'standby', request_id: 'request', approval_id: 'approval', decision: 'decline' }])
  assert.equal((forwarded.args[2] as Context).invocation?.peer, operator)
  // Nested traceable methods may create distinct Context shadows of one invocation.
  assert.equal((forwarded.args[2] as Context).invocation, checked[1]?.invocation)
  authorization.requireOperator(forwarded.args[2] as Context)
  const callCount = fixture.calls.length
  const rootRemote = ctx.get('codexStandby')
  const foreignRemote = ctx.extend({ invocation: { peer: {} } }).get('codexStandby')
  assert.ok(rootRemote)
  assert.ok(foreignRemote)
  await assert.rejects(rootRemote.list(agent), error => typeof error === 'object' && error !== null && 'code' in error && error.code === 'codexStandby/ACCESS_DENIED')
  await assert.rejects(foreignRemote.list(agent), error => typeof error === 'object' && error !== null && 'code' in error && error.code === 'codexStandby/ACCESS_DENIED')
  assert.equal(fixture.calls.length, callCount)
})

test('host identity resolves the current realpath for every call and requires a real matching Agent', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'standby-access-')))
  try {
    const first = join(root, 'first'); const second = join(root, 'second'); const cwd = join(root, 'cwd')
    await mkdir(first); await mkdir(second); await symlink(first, cwd)
    const ctx = { workspaceRegistry: { list: () => [{ id: 'workspace', sessionIds: ['parent'] }], archivedSessionIds: [] } } as unknown as Context
    const host = createHostAdapter(ctx, { name: 'synthetic', dir: root, home: root })
    const caller = { id: 'parent', session: { id: 'parent', header: { cwd } } } as unknown as Agent
    assert.equal((await host.identity(caller)).cwdRealpath, await realpath(first))
    assert.equal(await realpath(cwd), await realpath(first))
    await unlink(cwd); await symlink(second, cwd)
    assert.equal((await host.identity(caller)).cwdRealpath, await realpath(second))
    await assert.rejects(host.identity(undefined))
    await assert.rejects(host.identity({ id: 'parent', session: { id: 'another', header: { cwd } } } as unknown as Agent))
  } finally {
    assert.equal(await realpath(root), root)
    await rm(root, { recursive: true, force: true })
  }
})
