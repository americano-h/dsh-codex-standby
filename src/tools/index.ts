import type { Context } from '@deepseek-ai/cordis'
import {
  defineTool, ToolArgsError, validateJsonSchemaValue,
  type ToolDefinition, type ToolRunContext,
} from '@deepseek-ai/dsh-tools'
import type { StandbyHost } from '../host/adapter.ts'
import type { StandbyService } from '../service/standby-service.ts'

const string = { type: 'string', required: true } as const
const boolean = { type: 'boolean', required: true } as const
const integer = { type: 'integer', required: true } as const
const nullableString = { oneOf: [{ type: 'string' }, { type: 'null' }], required: true } as const
const outcome = {
  type: 'object', additionalProperties: false, properties: {
    turnId: string, status: { type: 'string', enum: ['completed', 'failed', 'interrupted'], required: true },
    text: string, partial: boolean, selection: { type: 'string', enum: ['final_answer', 'latest_null_phase', 'empty'], required: true },
    errorCode: nullableString, completedAt: string,
  },
} as const
const record = {
  type: 'object', additionalProperties: false, properties: {
    schemaVersion: { type: 'integer', const: 1, required: true }, agentId: string, name: string,
    hostProfileId: string, parentSessionId: string, workspaceId: string, cwdRealpath: string,
    codexThreadId: nullableString, codexHomeFingerprint: string, runtimeVersion: string,
    lifecycle: { type: 'string', enum: ['active', 'archived'], required: true },
    execution: { type: 'string', enum: ['idle', 'queued', 'starting', 'running', 'waiting_approval', 'waiting_input', 'stopping', 'paused', 'recovery_required', 'unavailable'], required: true },
    queuePaused: boolean, parentFrozen: boolean, activeTurnId: nullableString,
    lastOutcome: { oneOf: [outcome, { type: 'null' }], required: true },
    nextEventSeq: integer, revision: integer, generation: integer, createdAt: string, updatedAt: string,
    actualModel: nullableString, diagnosticCode: nullableString,
  },
} as const
const message = {
  type: 'object', additionalProperties: false, properties: {
    messageId: string, agentId: string, requestId: string,
    source: { type: 'string', enum: ['human', 'parent_agent'], required: true },
    deliveryMode: { type: 'string', enum: ['queue', 'steer'], required: true }, text: string,
    state: { type: 'string', enum: ['queued', 'dispatch_prepared', 'submitted', 'steered', 'completed', 'failed', 'cancelled', 'delivery_unknown'], required: true },
    codexTurnId: nullableString, enqueuedSeq: integer, createdAt: string, replacesMessageId: nullableString,
  },
} as const
const approval = {
  type: 'object', additionalProperties: false, properties: {
    approvalId: string, agentId: string, threadId: string, turnId: string, requestToken: string, generation: integer,
    kind: { type: 'string', enum: ['command', 'file'], required: true }, scope: { type: 'json', required: true },
    availableDecisions: { type: 'array', items: { type: 'json' }, required: true },
    state: { type: 'string', enum: ['pending', 'reply_prepared', 'resolved', 'expired', 'unknown'], required: true },
    decision: { type: 'json', required: true }, createdAt: string,
  },
} as const
const notice = {
  type: 'object', additionalProperties: false, properties: {
    completionId: string, turnId: string, terminalRevision: integer,
    state: { type: 'string', enum: ['pending', 'claimed'], required: true }, createdAt: string,
  },
} as const
const item = {
  type: 'object', additionalProperties: false, properties: {
    itemId: string, turnId: string, kind: string, phase: nullableString, text: string,
    bytesSeen: integer, truncated: boolean, completed: boolean, details: { type: 'json', required: true },
  },
} as const
const receipt = {
  type: 'object', additionalProperties: false, properties: {
    requestId: string, agentId: string, messageId: { type: 'string' }, accepted: boolean,
    deliveryState: string, revision: integer,
  },
} as const
const list = {
  type: 'object', additionalProperties: false, properties: {
    records: { type: 'array', items: record, required: true }, nextCursor: nullableString,
  },
} as const
const snapshot = {
  type: 'object', additionalProperties: false, properties: {
    record: { ...record, required: true }, messages: { type: 'array', items: message, required: true },
    approvals: { type: 'array', items: approval, required: true }, notifications: { type: 'array', items: notice, required: true },
    outcomes: { type: 'array', items: outcome, required: true }, waitingReason: nullableString,
  },
} as const
const output = {
  type: 'object', additionalProperties: false, properties: {
    turnId: nullableString, text: string, partial: boolean, errorCode: nullableString,
    items: { type: 'array', items: item, required: true }, nextCursor: nullableString,
  },
} as const
const mutation = { request_id: string, agent_id: string } as const
const paging = { cursor: { type: 'string' }, limit: { type: 'integer' } } as const
const purpose = 'Only controls this plugin’s Codex standby. '
const retry = 'Reuse request_id when retrying the same request. '

/** Register on the supplied host scope; availability and execution retain host policy. */
export function registerTools(ctx: Context, service: StandbyService, host: StandbyHost, prefix: string): () => void {
  const disposers: Array<() => void> = []
  async function identity(exec: ToolRunContext) {
    const parent = await host.identity(exec.agent)
    exec.signal.throwIfAborted()
    return parent
  }
  function register(definition: ToolDefinition): void {
    // The official implicit parameter DSL is open. Close both its model schema and its runtime boundary.
    const parameters = { ...definition.parameters, additionalProperties: false }
    disposers.push(ctx.tools.register({
      ...definition, parameters,
      async execute(args, exec) {
        const violations = validateJsonSchemaValue(parameters, args)
        if (violations.length) throw new ToolArgsError(violations)
        exec.signal.throwIfAborted()
        return await definition.execute(args, exec)
      },
    }))
  }
  try {
    register(defineTool({
      name: `${prefix}create`, description: purpose + retry + 'Persist a new identity and its initial message. The receipt does not mean initialization or execution completed.',
      parameters: { request_id: string, name: string, prompt: string },
      output: { schema: receipt, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: async (args, exec) => service.create(await identity(exec), args, 'parent_agent'),
    }))
    register(defineTool({
      name: `${prefix}send`, description: purpose + retry + 'Persist a message without waiting for its answer. queue (default) schedules a later turn; steer tries to inject at the next step boundary. resume_queue defaults to false.',
      parameters: { ...mutation, message: string, delivery_mode: { type: 'string', enum: ['queue', 'steer'] }, resume_queue: { type: 'boolean' } },
      output: { schema: receipt, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: async (args, exec) => service.send(await identity(exec), args, 'parent_agent'),
    }))
    register(defineTool({
      name: `${prefix}list`, description: purpose + 'List accessible standby for the current parent session. Pages default to 50, at most 200.',
      parameters: { ...paging, include_archived: { type: 'boolean' } },
      output: { schema: list, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: async (args, exec) => service.list(await identity(exec), args.cursor, args.limit, args.include_archived),
    }))
    register(defineTool({
      name: `${prefix}status`, description: purpose + 'Read state, queue, active turn, recent results, approvals and pending completion notices.',
      parameters: { agent_id: string },
      output: { schema: snapshot, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: async (args, exec) => service.snapshot(await identity(exec), args.agent_id),
    }))
    register(defineTool({
      name: `${prefix}output`, description: purpose + 'Read a turn’s answer and public progress. partial is true for unfinished or interrupted output. Pages default to 50, at most 200.',
      parameters: { agent_id: string, turn_id: { type: 'string' }, ...paging },
      output: { schema: output, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: async (args, exec) => service.output(await identity(exec), args.agent_id, args.turn_id, args.cursor, args.limit),
    }))
    register(defineTool({
      name: `${prefix}interrupt`, description: purpose + retry + 'Accept a stop request and pause the queue. Only the matching terminal event confirms the turn stopped.',
      parameters: mutation,
      output: { schema: receipt, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: async (args, exec) => service.stop(await identity(exec), args),
    }))
    register(defineTool({
      name: `${prefix}queue`, description: purpose + retry + 'Pause or resume the queue, or cancel one queued message before submission. cancel requires message_id.',
      parameters: { ...mutation, action: { type: 'string', enum: ['pause', 'resume', 'cancel'], required: true }, message_id: { type: 'string' } },
      output: { schema: receipt, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: async (args, exec) => service.queue(await identity(exec), args),
    }))
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose()
    throw error
  }
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    for (const dispose of disposers.reverse()) dispose()
  }
}
