import type { ApprovalPolicy } from '../types.js'
import type { ReasoningEffort } from './generated/ReasoningEffort.js'
import type { TurnStatus } from './generated/v2/TurnStatus.js'
import type { CommandExecutionApprovalDecision } from './generated/v2/CommandExecutionApprovalDecision.js'
import type { NetworkPolicyAmendment } from './generated/v2/NetworkPolicyAmendment.js'

/** Trusted process lifetime; never pass a parent tool's short-lived invocation signal. */
export interface CodexLaunchOptions {
  cwd: string
  generation: number
  codexExecutable?: string
  autoUpdateCodex?: boolean
  codexUpdateCommand?: string[]
  reasoningEffort?: ReasoningEffort
  sandbox?: 'read-only' | 'workspace-write'
  nodeExecutable?: string
  codexWrapper?: string
  signal: AbortSignal
  rpcAckTimeoutMs: number
  graceMs: number
}

export interface CodexCallbacks {
  onNotification(method: string, params: unknown): void | Promise<void>
  /** Opaque local token: the official transport owns the actual wire id and reply Promise. */
  onServerRequest(method: string, params: unknown, requestToken: string): Promise<unknown>
  onExit(): void | Promise<void>
}

export interface NormalizedItem {
  id: string
  type: string
  text?: string
  phase?: 'commentary' | 'final_answer' | null
  payload: Readonly<Record<string, unknown>>
}
export interface NormalizedTurn {
  id: string
  status: TurnStatus
  items: NormalizedItem[]
  error: unknown
}
export interface NormalizedThread {
  id: string
  cwd: string
  ephemeral: boolean
  model: string | null
  turns: NormalizedTurn[]
}

export interface CodexConnection {
  readonly runtimeVersion?: string
  initialize(): Promise<void>
  startThread(cwd: string, model?: string): Promise<NormalizedThread>
  resumeThread(threadId: string, cwd: string, model?: string | null): Promise<NormalizedThread>
  readThread(threadId: string): Promise<NormalizedThread>
  startTurn(threadId: string, text: string, overrides?: { model?: string; effort?: ReasoningEffort; readOnly?: boolean; approvalPolicy?: ApprovalPolicy }): Promise<NormalizedTurn>
  steer(threadId: string, turnId: string, text: string): Promise<{ turnId: string }>
  interrupt(threadId: string, turnId: string): Promise<void>
  request(method: string, params: unknown): Promise<unknown>
  /** Resolves only after terminate, waitForExit, done and owned callbacks settle. */
  dispose(): Promise<void>
}
export type ConnectionFactory = (options: CodexLaunchOptions, callbacks: CodexCallbacks) => Promise<CodexConnection>

/** Reject unknown wire values before projecting their selected, typed fields. */
export function protocolObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('PROTOCOL_UNSUPPORTED: expected object')
  return value as Record<string, unknown>
}
export function protocolString(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error('PROTOCOL_UNSUPPORTED: expected nonempty string')
  return value
}

export function normalizeItem(value: unknown): NormalizedItem {
  const item = protocolObject(value)
  const normalized: NormalizedItem = { id: protocolString(item.id), type: protocolString(item.type), payload: item }
  if (item.type === 'agentMessage') {
    if (typeof item.text !== 'string') throw new Error('PROTOCOL_UNSUPPORTED: invalid agent message')
    if (item.phase !== null && item.phase !== undefined && item.phase !== 'commentary' && item.phase !== 'final_answer') {
      throw new Error('PROTOCOL_UNSUPPORTED: invalid message phase')
    }
    normalized.text = item.text
    normalized.phase = item.phase ?? null
  }
  return normalized
}

export function normalizeTurn(value: unknown): NormalizedTurn {
  const turn = protocolObject(value)
  const status = turn.status
  if (status !== 'inProgress' && status !== 'completed' && status !== 'interrupted' && status !== 'failed') {
    throw new Error('PROTOCOL_UNSUPPORTED: invalid turn status')
  }
  if (!Array.isArray(turn.items)) throw new Error('PROTOCOL_UNSUPPORTED: invalid turn items')
  return { id: protocolString(turn.id), status, items: turn.items.map(normalizeItem), error: turn.error ?? null }
}

export function normalizeThread(value: unknown): NormalizedThread {
  const thread = protocolObject(value)
  if (typeof thread.ephemeral !== 'boolean' || !Array.isArray(thread.turns)) throw new Error('PROTOCOL_UNSUPPORTED: invalid thread')
  if (thread.model !== null && typeof thread.model !== 'string') throw new Error('PROTOCOL_UNSUPPORTED: invalid model')
  return {
    id: protocolString(thread.id), cwd: protocolString(thread.cwd), ephemeral: thread.ephemeral,
    model: thread.model, turns: thread.turns.map(normalizeTurn),
  }
}

/** Only a caller-selected thread/turn's terminal notification can establish completion. */
export function matchTurnTerminal(params: unknown, threadId: string, turnId: string): NormalizedTurn | null {
  const event = protocolObject(params)
  if (event.threadId !== threadId) return null
  const turn = protocolObject(event.turn)
  if (turn.id !== turnId) return null
  const normalized = normalizeTurn(turn)
  return normalized.status === 'inProgress' ? null : normalized
}

function exactKeys(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const object = protocolObject(value)
  if (Object.keys(object).length !== keys.length || keys.some(key => !Object.hasOwn(object, key))) {
    throw new Error('PROTOCOL_UNSUPPORTED: invalid approval shape')
  }
  return object
}

function execAmendment(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('PROTOCOL_UNSUPPORTED: invalid exec amendment')
  const entries: unknown[] = value
  return entries.map(entry => {
    if (typeof entry !== 'string') throw new Error('PROTOCOL_UNSUPPORTED: invalid exec amendment')
    return entry
  })
}

function networkAmendment(value: unknown): NetworkPolicyAmendment {
  const amendment = exactKeys(value, ['host', 'action'])
  if (typeof amendment.host !== 'string' || (amendment.action !== 'allow' && amendment.action !== 'deny')) {
    throw new Error('PROTOCOL_UNSUPPORTED: invalid network amendment')
  }
  return { host: amendment.host, action: amendment.action }
}

/** Preserve offered scope exactly; an object decision must match a proposal in this native request. */
export function normalizeApprovalResponse(method: string, params: unknown, value: unknown): { decision: CommandExecutionApprovalDecision } {
  const answer = exactKeys(value, ['decision'])
  const decision = answer.decision
  if (decision === 'accept' || decision === 'acceptForSession' || decision === 'decline' || decision === 'cancel') return { decision }
  if (method !== 'item/commandExecution/requestApproval') throw new Error('PROTOCOL_UNSUPPORTED: command amendment required')
  const native = protocolObject(params)
  const object = protocolObject(decision)
  if (Object.hasOwn(object, 'acceptWithExecpolicyAmendment')) {
    const variant = exactKeys(object, ['acceptWithExecpolicyAmendment'])
    const payload = exactKeys(variant.acceptWithExecpolicyAmendment, ['execpolicy_amendment'])
    const amendment = execAmendment(payload.execpolicy_amendment)
    const proposal = execAmendment(native.proposedExecpolicyAmendment)
    if (amendment.length !== proposal.length || amendment.some((entry, index) => entry !== proposal[index])) {
      throw new Error('PROTOCOL_UNSUPPORTED: exec amendment not offered')
    }
    return { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: amendment } } }
  }
  const variant = exactKeys(object, ['applyNetworkPolicyAmendment'])
  const payload = exactKeys(variant.applyNetworkPolicyAmendment, ['network_policy_amendment'])
  const amendment = networkAmendment(payload.network_policy_amendment)
  if (!Array.isArray(native.proposedNetworkPolicyAmendments)) throw new Error('PROTOCOL_UNSUPPORTED: network amendment not offered')
  const proposals: unknown[] = native.proposedNetworkPolicyAmendments
  if (!proposals.map(networkAmendment).some(proposal => proposal.host === amendment.host && proposal.action === amendment.action)) {
    throw new Error('PROTOCOL_UNSUPPORTED: network amendment not offered')
  }
  return { decision: { applyNetworkPolicyAmendment: { network_policy_amendment: amendment } } }
}

/** Classifies stable requests without granting experimental or unknown capabilities. */
export function serverRequestKind(method: string): 'approval' | 'question' | 'denyPermissions' | 'cancelElicitation' | 'unsupported' {
  if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') return 'approval'
  if (method === 'item/tool/requestUserInput') return 'question'
  if (method === 'item/permissions/requestApproval') return 'denyPermissions'
  if (method === 'mcpServer/elicitation/request') return 'cancelElicitation'
  return 'unsupported'
}
