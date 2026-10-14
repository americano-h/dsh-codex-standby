import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-connection'
import { randomUUID } from 'node:crypto'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'

export type { StandbyProbeEvent, StandbyProbeIdentity } from './types.js'
import type { StandbyProbeEvent, StandbyProbeIdentity } from './types.js'

export interface ApprovalProbeHandlers {
  pending: () => string
  reply: (requestId: string, decision: 'decline') => Promise<string>
}
let approvalProbe: ApprovalProbeHandlers | undefined
export function configureApprovalProbe(handlers: ApprovalProbeHandlers): void { approvalProbe = handlers }

export interface DirectSendProbeHandlers {
  send: (text: string) => Promise<string>
  status: () => string
}
let directSendProbe: DirectSendProbeHandlers | undefined
export function configureDirectSendProbe(handlers: DirectSendProbeHandlers): void { directSendProbe = handlers }

declare module '@deepseek-ai/cordis' {
  interface Context { codexStandbyProbe: CodexStandbyProbe }
}

/** @typert service codexStandbyProbe */
export class CodexStandbyProbe extends TypertRemoteService {
  static inject = ['connection', 'tools']
  constructor(ctx: Context) { super(ctx, 'codexStandbyProbe', { namespace: 'codexStandbyProbe' }) }

  @Remote
  async ping(): Promise<string> { return 'pong' }

  @Remote({ mode: 'stream' })
  async *ticks(afterSeq: number, signal: AbortSignal): AsyncIterable<StandbyProbeEvent> {
    signal.throwIfAborted()
    yield { seq: afterSeq + 1, agentId: 'synthetic-probe', kind: 'probe' }
    yield { seq: afterSeq + 2, agentId: 'synthetic-probe', kind: 'probe' }
  }

  @Remote
  async pending(): Promise<string> { return approvalProbe?.pending() ?? '' }

  @Remote
  async hostIdentity(agent: Agent): Promise<StandbyProbeIdentity> {
    return {
      agentIdAvailable: typeof agent.id === 'string' && agent.id.length > 0,
      sessionIdMatches: agent.id === agent.session.id,
      cwdAvailable: typeof agent.session.header.cwd === 'string' && agent.session.header.cwd.length > 0,
      agentContextAvailable: !!agent.ctx,
    }
  }

  @Remote
  async directSend(text: string): Promise<string> {
    const invocation = this.ctx.invocation
    if (!invocation || invocation.peer !== this.ctx.connection.operator) throw new Error('Authenticated operator Remote invocation required')
    if (!directSendProbe) throw new Error('Direct-send probe handler is unavailable')
    return await directSendProbe.send(text)
  }

  @Remote
  async directStatus(): Promise<string> { return directSendProbe?.status() ?? '{}' }

  @Remote
  async toolIdentity(agent: Agent, signal: AbortSignal): Promise<string> {
    const invocation = this.ctx.invocation
    if (!invocation || invocation.peer !== this.ctx.connection.operator) throw new Error('Authenticated operator Remote invocation required')
    signal.throwIfAborted()
    const nonce = randomUUID()
    const callId = ToolCallId(`standby-probe-${nonce}`)
    const toolName = `codex_standby_probe_identity_${nonce.replaceAll('-', '_')}`
    const phases: string[] = []
    const disposers: Array<() => void> = []
    let bodyObserved = false
    try {
      disposers.push(agent.ctx.tools.register(defineTool({
        name: toolName,
        description: 'Read synthetic compatibility identity booleans without reading history or files.',
        parameters: {},
        output: {
          schema: {
            type: 'object', additionalProperties: false,
            properties: {
              agentPresent: { type: 'boolean', required: true },
              agentMatches: { type: 'boolean', required: true },
              sessionIdMatches: { type: 'boolean', required: true },
              cwdAvailable: { type: 'boolean', required: true },
              signalAvailable: { type: 'boolean', required: true },
            },
          },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        execute: async (_args, exec) => {
          bodyObserved = true
          phases.push('body')
          exec.signal.throwIfAborted()
          if (!exec.agent) throw new Error('A live host Agent is required')
          return {
            agentPresent: true,
            agentMatches: exec.agent === agent,
            sessionIdMatches: exec.agent.id === agent.session.id && exec.agent.session.header.id === agent.id,
            cwdAvailable: typeof exec.agent.session.header.cwd === 'string' && exec.agent.session.header.cwd.length > 0,
            signalAvailable: exec.signal instanceof AbortSignal,
          }
        },
      })))
      disposers.push(agent.ctx.on('tools/pre-execute', async (exec, next) => {
        if (exec.callId === callId) phases.push('pre')
        return await next()
      }))
      disposers.push(agent.ctx.on('tools/execute', async (exec, next) => {
        if (exec.callId === callId) phases.push('around')
        return await next()
      }))
      disposers.push(agent.ctx.on('tools/post-execute', async (exec, _result, next) => {
        if (exec.callId === callId) phases.push('post')
        return await next()
      }))
      disposers.push(agent.ctx.on('tools/result', (exec, _result) => {
        if (exec.callId === callId) phases.push('result')
        return undefined
      }))
      const result = await this.ctx.tools.execute({ callId, name: toolName, arguments: {}, signal, agent })
      return JSON.stringify({
        bodyObserved, phases,
        isError: result.isError,
        ...(result.isError ? { code: result.error.info?.code ?? null } : { value: result.value }),
      })
    } finally {
      for (const dispose of disposers.reverse()) dispose()
    }
  }

  @Remote
  async reply(requestId: string, decision: 'decline'): Promise<string> {
    const invocation = this.ctx.invocation
    if (!invocation || invocation.peer !== this.ctx.connection.operator) throw new Error('Authenticated operator Remote invocation required')
    if (decision !== 'decline') throw new Error('Only decline is supported by this probe')
    if (requestId === 'synthetic-pending') return 'synthetic-declined'
    if (!approvalProbe) throw new Error('Approval probe handler is unavailable')
    return await approvalProbe.reply(requestId, decision)
  }

  @Remote({ mode: 'stream' })
  async *events(agent: Agent, afterSeq: number, signal: AbortSignal): AsyncIterable<StandbyProbeEvent> {
    signal.throwIfAborted()
    yield { seq: afterSeq + 1, agentId: agent.id, kind: 'probe' }
  }
}
export default CodexStandbyProbe
