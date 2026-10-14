import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-connection'
import { z } from 'zod'
import type { StandbyHost } from '../host/adapter.ts'
import type { StandbyService } from './standby-service.ts'
import type { WireEventFrame, WireEventPage, JsonValue, WireOutputPage, ParentIdentity, WireStandbyList, WireStandbySnapshot, WireWriteReceipt } from '../types.ts'

// The generator follows public domain types from this module; error augmentation lives with those types.
export type { WireEventFrame, WireEventPage, JsonValue, WireOutputPage, ParentIdentity, WireStandbyList, WireStandbySnapshot, WireWriteReceipt } from '../types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    codexStandby: CodexStandby
    standbyService: StandbyService
    standbyHost: StandbyHost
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

/** @typert service codexStandby */
export class CodexStandby extends TypertRemoteService {
  static inject = ['connection', 'standbyService', 'standbyHost']
  constructor(ctx: Context) { super(ctx, 'codexStandby', { namespace: 'codexStandby' }) }
  private get service(): StandbyService { return this.ctx.standbyService }
  private get host(): StandbyHost { return this.ctx.standbyHost }
  private async parent(agent: Agent): Promise<ParentIdentity> {
    this.host.requireOperator(this.ctx)
    return await this.host.identity(agent)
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
  async create(agent: Agent, requestId: string, name: string, prompt: string): Promise<WireWriteReceipt> {
    const parent = await this.parent(agent)
    return await this.service.create(parent, {
      request_id: validate(id, requestId), name: validate(z.string().min(1), name), prompt: validate(z.string().min(1), prompt),
    }, 'human')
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
  async archive(agent: Agent, standbyId: string, requestId: string): Promise<WireWriteReceipt> {
    const parent = await this.parent(agent)
    return await this.service.archive(parent, { agent_id: validate(id, standbyId), request_id: validate(id, requestId) })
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
export default CodexStandby
