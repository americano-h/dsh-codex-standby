import { children, readChild } from '../host/child-context.ts'
import { setTimeout } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-connection'
import { z } from 'zod'
import { SettingsInput, type ProfileSettings } from '../config.ts'
import { childPermissions, type ApprovalRecord, type ChildModelOptions, type ChildPermissionOptions, type ChildPermission, type StandbySettings, type StandbySettingsInput, type Wire } from '../types.ts'
import { nativePermissions, nativePermission, type StandbyHost } from '../host/adapter.ts'
import type { StandbyService } from './standby-service.ts'
import type { WireEventFrame, WireEventPage, JsonValue, WireOutputPage, ParentIdentity, WireStandbyList, WireStandbySnapshot, WireWriteReceipt } from '../types.ts'

// The generator follows public domain types from this module; error augmentation lives with those types.
export type { WireEventFrame, WireEventPage, JsonValue, WireOutputPage, ParentIdentity, WireStandbyList, WireStandbySnapshot, WireWriteReceipt } from '../types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    outsidersStandby: CodexStandby
    codexStandby: CodexStandbyPresence
    standbyService: StandbyService
    standbyHost: StandbyHost
    standbySettings: ProfileSettings
  }
}
const id = z.string().min(1).max(128)
const optionalCursor = z.string().min(1).optional()
const optionalLimit = z.number().int().min(1).max(200).optional()
const deliveryModeSchema = z.enum(['queue', 'steer'])
const queueActionSchema = z.enum(['pause', 'resume', 'cancel'])
const reconcileActionSchema = z.enum(['inspect', 'acknowledge', 'resend'])
function validate<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new RemoteError('gateway/bad-request', 'Invalid standby request parameters.', { issues: result.error.issues })
  return result.data
}

/** @typert service outsidersStandby */
export class CodexStandby extends TypertRemoteService {
  static inject = ['connection', 'standbyService', 'standbyHost', 'standbySettings']
  constructor(ctx: Context) { super(ctx, 'outsidersStandby', { namespace: 'outsidersStandby' }) }
  private get service(): StandbyService { return this.ctx.standbyService }
  private get host(): StandbyHost { return this.ctx.standbyHost }
  private async parent(agent: Agent): Promise<ParentIdentity> {
    this.host.requireOperator(this.ctx)
    return await this.host.identity(agent)
  }

  @Remote
  async children(agent: Agent): Promise<Array<{ id: string; title: string; codex: boolean }>> {
    await this.parent(agent)
    return children(this.ctx, agent)
  }

  @Remote
  async readChild(agent: Agent, childId: string): Promise<string> {
    await this.parent(agent)
    return readChild(this.ctx, agent, validate(id, childId))
  }

  private async verifyChild(agent: Agent, childId: string) {
    await this.parent(agent)
    if (!(await children(this.ctx, agent)).some(row => row.id === childId && row.codex)) {
      throw new RemoteError('gateway/bad-request', 'Unknown standby child.', {})
    }
  }

  @Remote
  async childModel(agent: Agent, childId: string): Promise<ChildModelOptions> {
    await this.verifyChild(agent, childId)
    return this.ctx.standbySettings.options(agent.id, childId)
  }

  @Remote
  async selectChildModel(agent: Agent, childId: string, model: string | null): Promise<ChildModelOptions> {
    await this.verifyChild(agent, childId)
    return this.ctx.standbySettings.select(agent.id, childId, validate(id.nullable(), model))
  }

  private permissionOptions(agent: Agent, childId: string): ChildPermissionOptions {
    return {
      selected: this.ctx.standbySettings.permission(agent.id, childId),
      inherited: nativePermission(agent),
      available: nativePermissions(agent),
    }
  }

  @Remote
  async childPermission(agent: Agent, childId: string): Promise<ChildPermissionOptions> {
    await this.verifyChild(agent, validate(id, childId))
    return this.permissionOptions(agent, childId)
  }

  @Remote
  async selectChildPermission(agent: Agent, childId: string, permission: ChildPermission | null): Promise<ChildPermissionOptions> {
    await this.verifyChild(agent, validate(id, childId))
    const selected = validate(z.enum(childPermissions).nullable(), permission)
    if (selected && !nativePermissions(agent).includes(selected)) throw new RemoteError('gateway/bad-request', 'The host permission preset is unavailable.', {})
    if (this.host.archived(agent.id) || this.host.archived(childId)) throw new RemoteError('gateway/bad-request', 'The conversation is archived.', {})
    await this.ctx.standbySettings.selectPermission(agent.id, childId, selected)
    return this.permissionOptions(agent, childId)
  }

  @Remote({ mode: 'stream' })
  async *watchApprovals(agent: Agent, childId: string | null, signal: AbortSignal): AsyncIterable<Array<Wire<ApprovalRecord> & { childName: string }>> {
    const parent = await this.parent(agent)
    const target = validate(id.nullable(), childId)
    if (target) await this.verifyChild(agent, target)
    signal.throwIfAborted()
    yield* this.service.watchApprovals(parent, target, signal)
  }

  @Remote
  settings(): StandbySettings {
    this.host.requireOperator(this.ctx)
    return this.ctx.standbySettings.get()
  }

  @Remote
  async saveSettings(input: StandbySettingsInput): Promise<StandbySettings> {
    this.host.requireOperator(this.ctx)
    return await this.ctx.standbySettings.save(validate(SettingsInput, input))
  }

  @Remote
  async list(agent: Agent, cursor?: string, limit?: number, includeArchived?: boolean): Promise<WireStandbyList> {
    const parent = await this.parent(agent)
    return this.service.list(parent, validate(optionalCursor, cursor), validate(optionalLimit, limit), validate(z.boolean(), includeArchived ?? false))
  }

  @Remote
  async status(agent: Agent, standbyId: string): Promise<WireStandbySnapshot> {
    const parent = await this.parent(agent)
    return this.service.snapshot(parent, validate(id, standbyId))
  }

  @Remote
  async output(agent: Agent, standbyId: string, turnId?: string, cursor?: string, limit?: number): Promise<WireOutputPage> {
    const parent = await this.parent(agent)
    return this.service.output(parent, validate(id, standbyId), validate(id.optional(), turnId), validate(optionalCursor, cursor), validate(optionalLimit, limit))
  }

  @Remote
  async events(agent: Agent, standbyId: string, cursor?: string, limit?: number): Promise<WireEventPage> {
    const parent = await this.parent(agent)
    return this.service.events(parent, validate(id, standbyId), validate(optionalCursor, cursor), validate(optionalLimit, limit))
  }

  @Remote({ mode: 'stream' })
  async *watch(agent: Agent, standbyId: string, afterSeq: number, signal: AbortSignal): AsyncIterable<WireEventFrame> {
    signal.throwIfAborted()
    const parent = await this.parent(agent)
    const target = validate(id, standbyId)
    const sequence = validate(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), afterSeq)
    signal.throwIfAborted()
    for await (const frame of this.service.watch(parent, target, sequence, signal)) {
      signal.throwIfAborted()
      yield frame
    }
  }

  @Remote
  async send(agent: Agent, standbyId: string, requestId: string, message: string, deliveryMode?: 'queue' | 'steer', resumeQueue?: boolean): Promise<WireWriteReceipt> {
    const parent = await this.parent(agent)
    return await this.service.send(parent, {
      agent_id: validate(id, standbyId), request_id: validate(id, requestId), message: validate(z.string().min(1), message),
      delivery_mode: validate(deliveryModeSchema, deliveryMode ?? 'queue'), resume_queue: validate(z.boolean(), resumeQueue ?? false),
    }, 'human')
  }

  @Remote
  async queue(agent: Agent, standbyId: string, requestId: string, action: 'pause' | 'resume' | 'cancel', messageId?: string): Promise<WireWriteReceipt> {
    const parent = await this.parent(agent)
    return await this.service.queue(parent, {
      agent_id: validate(id, standbyId), request_id: validate(id, requestId),
      action: validate(queueActionSchema, action), ...(messageId === undefined ? {} : { message_id: validate(id, messageId) }),
    })
  }

  @Remote
  async stop(agent: Agent, standbyId: string, requestId: string): Promise<WireWriteReceipt> {
    const parent = await this.parent(agent)
    return await this.service.stop(parent, { agent_id: validate(id, standbyId), request_id: validate(id, requestId) })
  }

  @Remote
  async archive(agent: Agent, standbyId: string, requestId: string, stopFirst?: boolean): Promise<WireWriteReceipt> {
    const parent = await this.parent(agent)
    const target = validate(id, standbyId)
    const request = validate(id, requestId)
    if (validate(z.boolean().optional(), stopFirst)) {
      const state = () => this.service.snapshot(parent, target).record
      const active = () => {
        const record = state()
        return record.activeTurnId !== null || ['starting', 'stopping'].includes(record.execution)
      }
      if (state().lifecycle === 'active' && active()) {
        await this.service.stop(parent, { agent_id: target, request_id: request.slice(0, 120) + ':stop' })
        const deadline = Date.now() + 10000
        while (active() && Date.now() < deadline) await setTimeout(100)
      }
    }
    return await this.service.archive(parent, { agent_id: target, request_id: request })
  }

  @Remote
  async restore(agent: Agent, standbyId: string, requestId: string): Promise<WireWriteReceipt> {
    const parent = await this.parent(agent)
    return await this.service.restore(parent, { agent_id: validate(id, standbyId), request_id: validate(id, requestId) })
  }

  @Remote
  async rename(agent: Agent, standbyId: string, requestId: string, name: string): Promise<WireWriteReceipt> {
    const parent = await this.parent(agent)
    return await this.service.rename(parent, { agent_id: validate(id, standbyId), request_id: validate(id, requestId), name: validate(z.string().min(1), name) })
  }

  @Remote
  async reconcile(agent: Agent, standbyId: string, requestId: string, action: 'inspect' | 'acknowledge' | 'resend', messageId?: string): Promise<WireWriteReceipt> {
    const parent = await this.parent(agent)
    return await this.service.reconcile(parent, {
      agent_id: validate(id, standbyId), request_id: validate(id, requestId),
      action: validate(reconcileActionSchema, action), ...(messageId === undefined ? {} : { message_id: validate(id, messageId) }),
    })
  }

  @Remote
  async claim(agent: Agent, standbyId: string, requestId: string, completionId: string): Promise<WireWriteReceipt> {
    const parent = await this.parent(agent)
    return await this.service.claim(parent, { agent_id: validate(id, standbyId), request_id: validate(id, requestId), completion_id: validate(z.string().min(1), completionId) })
  }

  @Remote
  async approve(agent: Agent, standbyId: string, requestId: string, approvalId: string, decision: JsonValue): Promise<WireWriteReceipt> {
    const parent = await this.parent(agent)
    return await this.service.approve(parent, {
      agent_id: validate(id, standbyId), request_id: validate(id, requestId), approval_id: validate(id, approvalId), decision: validate(z.json(), decision),
    }, this.ctx)
  }
}
/** Antigravity 0.1.3 checks the previous client namespace to deduplicate @ groups. */
/** @typert service codexStandby */
export class CodexStandbyPresence extends TypertRemoteService {
  static inject = ['connection', 'standbyHost', 'standbySettings']
  constructor(ctx: Context) { super(ctx, 'codexStandby', { namespace: 'codexStandby' }) }

  @Remote
  settings(): StandbySettings {
    this.ctx.standbyHost.requireOperator(this.ctx)
    return this.ctx.standbySettings.get()
  }
}

export default CodexStandby
