import { questions, validAnswers } from './questions.js'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { StandbyRepository } from '../persistence/repository.js'
import { protocolObject, protocolString, serverRequestKind } from '../protocol/adapter.js'
import type { CommandExecutionApprovalDecision } from '../protocol/generated/v2/CommandExecutionApprovalDecision.js'
import type { FileChangeApprovalDecision } from '../protocol/generated/v2/FileChangeApprovalDecision.js'
import type { CommandExecutionRequestApprovalParams } from '../protocol/generated/v2/CommandExecutionRequestApprovalParams.js'
import type { FileChangeRequestApprovalParams } from '../protocol/generated/v2/FileChangeRequestApprovalParams.js'
import { asJson } from '../events/projector.js'
import type { ApprovalRecord, CommitInput, JsonValue, StandbyDocument, StandbyErrorReason, TurnId, RequestEntry } from '../types.js'

type Repository = Pick<StandbyRepository, 'get' | 'commit' | 'list' | 'subscribe'>
type Pending = { agentId: string; generation: number; turnId: string; approvalId: string; token: string; resolve: (value: unknown) => void; reject: (error: unknown) => void }
const error = (reason: StandbyErrorReason, message: string) => new RemoteError(`codexStandby/${reason}`, message, { stage: 'approval', requiresUserAction: true })
const expired = () => error('APPROVAL_EXPIRED', 'This approval request is no longer active.')
const invalid = () => error('PROTOCOL_UNSUPPORTED', 'Unsupported approval request or decision.')
const nativeStrings: FileChangeApprovalDecision[] = ['accept', 'acceptForSession', 'decline', 'cancel']

/** Uses the fixed generated native decision union, including amendments proposed by this request. */
function offered(params: Record<string, unknown>, kind: 'command' | 'file'): JsonValue[] {
  const native: CommandExecutionApprovalDecision[] = [...nativeStrings]
  if (kind === 'command') {
    const amendment = params.proposedExecpolicyAmendment
    if (amendment != null) {
      if (!Array.isArray(amendment) || !amendment.every(value => typeof value === 'string')) throw invalid()
      native.push({ acceptWithExecpolicyAmendment: { execpolicy_amendment: amendment } })
    }
    const amendments = params.proposedNetworkPolicyAmendments
    if (amendments != null) {
      if (!Array.isArray(amendments)) throw invalid()
      for (const value of amendments) {
        const policy = protocolObject(value)
        if (typeof policy.host !== 'string' || !policy.host || (policy.action !== 'allow' && policy.action !== 'deny')) throw invalid()
        native.push({ applyNetworkPolicyAmendment: { network_policy_amendment: { host: policy.host, action: policy.action } } })
      }
    }
  }
  const compatible = native.map(value => asJson(value))
  if (!('availableDecisions' in params)) return compatible
  if (!Array.isArray(params.availableDecisions) || !params.availableDecisions.length) throw invalid()
  const decisions = params.availableDecisions.map(value => asJson(value))
  if (decisions.some(decision => !compatible.some(value => isDeepStrictEqual(value, decision)))) throw invalid()
  return decisions.filter((decision, index) => decisions.findIndex(value => isDeepStrictEqual(value, decision)) === index)
}
function scope(params: Record<string, unknown>, kind: 'command' | 'file'): JsonValue {
  const keys: (keyof CommandExecutionRequestApprovalParams | keyof FileChangeRequestApprovalParams)[] = kind === 'command'
    ? ['itemId', 'kind', 'approvalId', 'environmentId', 'command', 'cwd', 'reason', 'commandActions', 'networkApprovalContext', 'proposedExecpolicyAmendment', 'proposedNetworkPolicyAmendments']
    : ['itemId', 'reason', 'grantRoot']
  for (const key of ['reason', 'command', 'cwd', 'grantRoot', 'approvalId', 'environmentId']) if (params[key] != null && typeof params[key] !== 'string') throw invalid()
  if (params.startedAtMs !== undefined && (typeof params.startedAtMs !== 'number' || !Number.isFinite(params.startedAtMs) || params.startedAtMs < 0)) throw invalid()
  if (kind === 'command' && params.kind !== undefined && params.kind !== 'command' && params.kind !== 'writeStdin') throw invalid()
  if (params.commandActions != null && !Array.isArray(params.commandActions)) throw invalid()
  return asJson(Object.fromEntries(keys.filter(key => params[key] !== undefined).map(key => [key, params[key]])))
}

/** Owns each handler's unique pending Promise. UI authorization belongs to the parent Remote guard. */
export class ApprovalBroker {
  readonly diagnostics: string[] = []
  private readonly pending = new Map<string, Pending>()
  private readonly tokens = new Map<string, string>()
  private readonly replied = new Set<string>()
  private readonly invalidated = new Map<string, number>()
  private readonly tails = new Map<string, Promise<void>>()
  private readonly background = new Set<Promise<void>>()
  private readonly failures: unknown[] = []
  private readonly unsubscribe: () => void
  private readonly childApprovals = new Map<AbortController, string>()
  private closed = false
  private disposal?: Promise<void>
  constructor(private readonly repo: Repository, private readonly askChild?: (id: string, reason: string, signal: AbortSignal) => Promise<boolean>) {
    this.unsubscribe = repo.subscribe(doc => {
      if (this.closed) return
      const stale = doc.approvals.some(value => this.activeState(value) && !this.valid(doc, value.generation, value.threadId, value.turnId))
      if (stale) this.observe(this.run(doc.record.agentId, () => this.expireInside(doc.record.agentId, 'request-no-longer-active', false)))
    })
  }
  private activeState(value: ApprovalRecord): boolean { return value.state === 'pending' || value.state === 'reply_prepared' }
  private valid(doc: StandbyDocument, generation: number, threadId: string, turnId: string): boolean {
    return !this.closed && this.invalidated.get(doc.record.agentId) !== generation && doc.record.generation === generation && doc.record.codexThreadId === threadId && doc.record.activeTurnId === turnId && doc.record.lifecycle === 'active' && !doc.record.parentFrozen && !doc.outcomes.some(value => value.turnId === turnId)
  }
  private run<T>(agentId: string, action: () => Promise<T>): Promise<T> {
    const task = (this.tails.get(agentId) ?? Promise.resolve()).then(action)
    const tail = task.then(() => undefined, () => undefined)
    this.tails.set(agentId, tail)
    void tail.then(() => { if (this.tails.get(agentId) === tail) this.tails.delete(agentId) })
    return task
  }
  private observe(task: Promise<void>): void {
    const owned = task.catch(cause => { this.failures.push(cause); this.diagnostics.push('approval.expire-failed') })
    this.background.add(owned)
    void owned.then(() => this.background.delete(owned))
  }
  /** Persists an approval, then waits indefinitely for a human or invalidation; no automatic approval. */
  async handle(agentId: string, generation: number, method: string, params: unknown, requestToken: string): Promise<unknown> {
    const category = serverRequestKind(method)
    if (category === 'denyPermissions') return { permissions: {}, scope: 'turn' }
    if (category === 'cancelElicitation') return { action: 'cancel', content: null, _meta: null }
    if (category !== 'approval' && category !== 'question') throw invalid()
    if (this.closed) throw expired()
    const raw = protocolObject(params)
    const threadId = protocolString(raw.threadId)
    const turnId = protocolString(raw.turnId)
    protocolString(raw.itemId)
    protocolString(requestToken)
    const kind = category === 'question' ? 'question' : method === 'item/commandExecution/requestApproval' ? 'command' : 'file'
    if (kind === 'question') questions(raw.questions)
    const offeredDecisions = kind === 'question' ? [] : offered(raw, kind)
    const record = this.repo.get(agentId).record
    if (kind !== 'question' && record.sandbox === 'read-only') return { decision: 'decline' }
    if (record.nativeChild) {
      const doc = this.repo.get(agentId)
      if (!this.valid(doc, generation, threadId, turnId)) throw expired()
      if (kind === 'question') throw new Error('Ask the user in the child conversation: ' + questions(raw.questions).map(q => q.text).join(' / '))
      const messages = doc.messages.filter(message => message.codexTurnId === turnId)
      if (!messages.length || messages.some(message => message.readOnly !== false) || !offeredDecisions.includes('accept') || !this.askChild) return { decision: 'decline' }
      const controller = new AbortController()
      this.childApprovals.set(controller, agentId)
      const cancel = this.repo.subscribe(next => {
        if (next.record.agentId === agentId && !this.valid(next, generation, threadId, turnId)) controller.abort()
      })
      try {
        const allowed = await this.askChild(agentId, 'Codex · ' + kind + '\n' + JSON.stringify(scope(raw, kind)), controller.signal)
        return { decision: allowed && this.valid(this.repo.get(agentId), generation, threadId, turnId) ? 'accept' : 'decline' }
      } finally { cancel(); this.childApprovals.delete(controller) }
    }
    const availableDecisions = record.sandbox === 'workspace-write'
      ? offeredDecisions.filter(value => value === 'accept' || value === 'decline' || value === 'cancel')
      : offeredDecisions
    if (kind !== 'question' && !availableDecisions.length) return { decision: 'decline' }
    const objectScope = kind === 'question' ? asJson(raw.questions) : scope(raw, kind)
    // This Promise's owner is the official onRequest handler. The noop rejection observer
    // prevents shutdown before that owner awaits it from producing an unhandled rejection.
    let resolve!: Pending['resolve']
    let reject!: Pending['reject']
    const response = new Promise<unknown>((yes, no) => { resolve = yes; reject = no })
    void response.catch(() => undefined)
    const approvalId = randomUUID()
    try {
      await this.run(agentId, async () => {
        const doc = this.repo.get(agentId)
        if (!this.valid(doc, generation, threadId, turnId)) throw expired()
        if (this.tokens.has(requestToken) || doc.approvals.some(value => value.requestToken === requestToken)) throw invalid()
        const approval: ApprovalRecord = { approvalId, agentId: doc.record.agentId, threadId: doc.record.codexThreadId!, turnId: turnId as TurnId, requestToken, generation, kind, scope: objectScope, availableDecisions, state: 'pending', decision: null, createdAt: new Date().toISOString() }
        const handler: Pending = { agentId, generation, turnId, approvalId, token: requestToken, resolve, reject }
        this.pending.set(approvalId, handler)
        this.tokens.set(requestToken, approvalId)
        try {
          await this.repo.commit(agentId, { facts: [{ type: 'approval.pending', approval }, { type: 'execution.changed', execution: doc.record.execution === 'stopping' ? 'stopping' : kind === 'question' ? 'waiting_input' : 'waiting_approval' }], events: [{ generation, turnId: approval.turnId, itemId: raw.itemId as string, kind: 'approval.pending', data: asJson(approval) }] })
        } catch (cause) { this.remove(handler); reject(cause); throw cause }
        // Covers shutdown/generation changes while the durable append was in flight.
        if (!this.valid(this.repo.get(agentId), generation, threadId, turnId)) await this.expireInside(agentId, 'request-no-longer-active', true)
      })
    } catch (cause) { reject(cause); throw cause }
    return response
  }
  private remove(handler: Pending): void { this.pending.delete(handler.approvalId); this.tokens.delete(handler.token) }
  /** Commits intent + reply_prepared before resolving the sole transport handler.
   * Official transport exposes no response-flush/server-acceptance ACK: prepared remains
   * prepared until a later authoritative lifecycle fact invalidates/reconciles it.
   */
  reply(agentId: string, generation: number, approvalId: string, decision: JsonValue, requestId: string, request?: RequestEntry): Promise<void> {
    return this.run(agentId, async () => {
      protocolString(requestId)
      const selected = asJson(decision)
      let doc = this.repo.get(agentId)
      const approval = doc.approvals.find(value => value.approvalId === approvalId)
      if (!approval || !this.valid(doc, generation, approval.threadId, approval.turnId) || approval.generation !== generation || !this.activeState(approval)) throw expired()
      const operationId = `approval.reply:${createHash('sha256').update(JSON.stringify([agentId, requestId])).digest('hex')}`
      const existing = doc.intents.find(value => value.operationId === operationId)
      if (existing && (existing.approvalId !== approvalId || !isDeepStrictEqual(approval.decision, selected))) throw error('REQUEST_ID_CONFLICT', 'The request identity was already used with different input.')
      if (approval.state === 'reply_prepared') {
        if (!this.replied.has(approvalId)) { await this.expireInside(agentId, 'handler-unavailable', true); throw expired() }
        if (!isDeepStrictEqual(approval.decision, selected)) throw error('REQUEST_ID_CONFLICT', 'This approval already has a different prepared reply.')
        return
      }
      const handler = this.pending.get(approvalId)
      if (!handler || handler.generation !== generation || handler.token !== approval.requestToken) {
        await this.expireInside(agentId, 'handler-unavailable', false)
        throw expired()
      }
      if (approval.kind === 'question' ? !validAnswers(approval.scope, selected) : !approval.availableDecisions.some(value => isDeepStrictEqual(value, selected))) throw invalid()
      doc = await this.repo.commit(agentId, {
        facts: [{ type: 'intent.prepared', intent: { operationId, kind: 'approval.reply', generation, messageId: null, turnId: approval.turnId, approvalId, state: 'prepared', createdAt: new Date().toISOString() } }, { type: 'approval.changed', approvalId, state: 'reply_prepared', decision: selected }],
        events: [{ generation, turnId: approval.turnId, itemId: null, kind: 'approval.resolved', data: { approvalId, state: 'reply_prepared', decision: selected, transportAcknowledged: false } }],
        ...(request ? { request } : {}),
      })
      if (!this.valid(doc, generation, approval.threadId, approval.turnId)) {
        await this.expireInside(agentId, 'request-no-longer-active', true)
        throw expired()
      }
      this.remove(handler)
      this.replied.add(approvalId)
      handler.resolve(approval.kind === 'question' ? selected : { decision: selected })
    })
  }
  private async expireInside(agentId: string, reason: string, all: boolean): Promise<void> {
    const doc = this.repo.get(agentId)
    const approvals = doc.approvals.filter(value => this.activeState(value) && (all || !this.valid(doc, value.generation, value.threadId, value.turnId) || (value.state === 'pending' && !this.pending.has(value.approvalId))))
    if (!approvals.length) return
    const facts: CommitInput['facts'] = approvals.map(value => ({ type: 'approval.changed', approvalId: value.approvalId, state: 'expired' }))
    for (const intent of doc.intents) if (intent.kind === 'approval.reply' && intent.state === 'prepared' && approvals.some(value => value.approvalId === intent.approvalId)) facts.push({ type: 'intent.settled', operationId: intent.operationId, state: 'unknown' })
    try {
      await this.repo.commit(agentId, { facts, events: approvals.map(value => ({ generation: value.generation, turnId: value.turnId, itemId: null, kind: 'approval.resolved', data: { approvalId: value.approvalId, state: 'expired', reason } })) })
    } finally {
      // Even a persistence failure must release the dead handler without inventing a decision.
      for (const approval of approvals) {
        this.replied.delete(approval.approvalId)
        const handler = this.pending.get(approval.approvalId)
        if (handler) { this.remove(handler); handler.reject(expired()) }
      }
    }
  }
  /** Parent calls this on connection loss; historical tokens never route to a new handler. */
  invalidate(agentId: string, reason: string): Promise<void> {
    // Block a queued reply immediately, even if invalidation awaits an earlier append.
    for (const [controller, child] of this.childApprovals) if (child === agentId) controller.abort()
    this.invalidated.set(agentId, this.repo.get(agentId).record.generation)
    return this.run(agentId, () => this.expireInside(agentId, reason, true))
  }
  /** Idempotently stops reception, persists expiry and rejects every remaining handler. */
  dispose(): Promise<void> {
    if (!this.disposal) {
      this.closed = true
      for (const controller of this.childApprovals.keys()) controller.abort()
      this.unsubscribe()
      this.disposal = (async () => {
        await Promise.all([...this.tails.values(), ...this.background])
        const ids = new Set(this.repo.list().filter(doc => doc.approvals.some(value => this.activeState(value))).map(doc => doc.record.agentId))
        const results = await Promise.allSettled([...ids].map(id => this.invalidate(id, 'broker-disposed')))
        for (const handler of this.pending.values()) { this.remove(handler); handler.reject(expired()) }
        const failure = results.find(value => value.status === 'rejected')
        if (failure?.status === 'rejected') throw failure.reason
        if (this.failures.length) throw this.failures[0]
      })()
    }
    return this.disposal
  }
}
