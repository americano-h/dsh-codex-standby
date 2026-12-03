import { questions, validAnswers } from './questions.js'
import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'
import { realpath, lstat } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { StandbyRepository } from '../persistence/repository.js'
import { normalizeApprovalResponse, protocolObject, protocolString, serverRequestKind } from '../protocol/adapter.js'
import type { CommandExecutionApprovalDecision } from '../protocol/generated/v2/CommandExecutionApprovalDecision.js'
import type { FileChangeApprovalDecision } from '../protocol/generated/v2/FileChangeApprovalDecision.js'
import type { CommandExecutionRequestApprovalParams } from '../protocol/generated/v2/CommandExecutionRequestApprovalParams.js'
import type { FileChangeRequestApprovalParams } from '../protocol/generated/v2/FileChangeRequestApprovalParams.js'
import { asJson } from '../events/projector.js'
import { narrowPermission } from '../host/adapter.js'
import type { ApprovalRecord, ChildPermission, StandbyRecord, CommitInput, JsonValue, StandbyDocument, StandbyErrorReason, TurnId, RequestEntry } from '../types.js'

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
  if (params.availableDecisions == null) return compatible
  if (!Array.isArray(params.availableDecisions)) throw invalid()
  const method = kind === 'command' ? 'item/commandExecution/requestApproval' : 'item/fileChange/requestApproval'
  return params.availableDecisions.flatMap(decision => {
    try { return [asJson(normalizeApprovalResponse(method, params, { decision }).decision)] }
    catch { return [] } // An unsupported variant does not discard the legal choices around it.
  })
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

async function insideWorkspace(workspace: string, target: string): Promise<boolean> {
  const path = resolve(workspace, target)
  const under = (value: string) => {
    const offset = relative(workspace, value)
    return offset !== '..' && !offset.startsWith('../') && !isAbsolute(offset)
  }
  if (!under(path)) return false
  let current = path
  while (under(current)) {
    try { return under(await realpath(current)) }
    catch (cause) {
      if (!(cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT')) return false
      if (await lstat(current).then(() => true, error => error.code !== 'ENOENT')) return false
      if (current === workspace) return false
      current = resolve(current, '..')
    }
  }
  return false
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
  private closed = false
  private disposal?: Promise<void>
  constructor(private readonly repo: Repository, private readonly livePermission?: (record: StandbyRecord) => ChildPermission | undefined) {
    this.unsubscribe = repo.subscribe(doc => {
      if (this.closed) return
      const stale = doc.approvals.some(value => this.activeState(value) && !this.valid(doc, value.generation, value.threadId, value.turnId))
      if (stale) this.observe(this.run(doc.record.agentId, () => this.expireInside(doc.record.agentId, 'request-no-longer-active', false)))
    })
  }
  private activeState(value: ApprovalRecord): boolean { return value.state === 'pending' || value.state === 'reply_prepared' }
  private valid(doc: StandbyDocument, generation: number, threadId: string, turnId: string): boolean {
    return !this.closed && this.invalidated.get(doc.record.agentId) !== generation && doc.record.generation === generation && doc.record.codexThreadId === threadId && doc.record.activeTurnId === turnId && doc.record.lifecycle === 'active' && !doc.record.parentFrozen && doc.record.execution !== 'stopping' && !doc.outcomes.some(value => value.turnId === turnId)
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
        if (kind === 'question' && doc.record.nativeChild) throw new Error('Ask the user in the child conversation: ' + questions(raw.questions).map(q => q.text).join(' / '))
        const objectScope = kind === 'question' ? asJson(raw.questions) : scope(raw, kind)
        const item = doc.items.find(item => item.turnId === turnId && item.itemId === raw.itemId)
        if (kind === 'file' && item?.details && objectScope && !Array.isArray(objectScope) && typeof objectScope === 'object') {
          const changes = protocolObject(item.details).changes
          if (Array.isArray(changes)) objectScope.paths = asJson(changes.map(change => {
            const entry = protocolObject(change)
            return { path: entry.path, moveTo: protocolObject(entry.kind).move_path }
          }))
        }
        const availableDecisions = kind === 'question' ? [] : await this.allowed(doc, turnId, kind, objectScope, offeredDecisions)
        if (!this.valid(this.repo.get(agentId), generation, threadId, turnId)) throw expired()
        if (kind !== 'question' && (!availableDecisions.length || this.permission(doc, turnId) === 'read-only')) {
          await this.repo.commit(agentId, { facts: [], events: [{ generation, turnId: turnId as TurnId, itemId: raw.itemId as string, kind: 'approval.resolved', data: { state: 'policy_denied' } }] })
          const refusal = offeredDecisions.includes('decline') ? 'decline' : offeredDecisions.includes('cancel') ? 'cancel' : null
          if (!refusal) throw invalid()
          resolve({ decision: refusal })
          return
        }
        const approval: ApprovalRecord = { approvalId, agentId: doc.record.agentId, threadId: doc.record.codexThreadId!, turnId: turnId as TurnId, requestToken, generation, kind, scope: objectScope, availableDecisions, offeredDecisions, state: 'pending', decision: null, createdAt: new Date().toISOString() }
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
  private permission(doc: StandbyDocument, turnId: string): ChildPermission | undefined {
    if (!doc.record.nativeChild) return doc.record.sandbox
    const message = doc.messages.find(row => row.codexTurnId === turnId)
    if (!message || message.readOnly !== false || message.approvalPolicy === 'never') return 'read-only'
    const stored = message.permission ?? 'workspace-write'
    const live = this.livePermission?.(doc.record)
    return live ? narrowPermission(live, stored) : stored
  }
  private async allowed(doc: StandbyDocument, turnId: string, kind: 'command' | 'file', scope: JsonValue, offered: JsonValue[]) {
    const permission = this.permission(doc, turnId)
    if (permission === undefined && !doc.record.nativeChild) return offered
    const details = protocolObject(scope)
    let canAllow = permission !== 'read-only'
    if (doc.record.nativeChild && permission !== 'danger-full-access') {
      if (kind === 'command') canAllow &&= !details.networkApprovalContext && !details.proposedNetworkPolicyAmendments &&
        typeof details.cwd === 'string' && await insideWorkspace(doc.record.cwdRealpath, details.cwd)
      else {
        const item = doc.items.find(item => item.turnId === turnId && item.itemId === details.itemId)
        const changes = item?.details && protocolObject(item.details).changes
        canAllow &&= Array.isArray(changes) && changes.length > 0 &&
          (details.grantRoot == null || (typeof details.grantRoot === 'string' && await insideWorkspace(doc.record.cwdRealpath, details.grantRoot)))
        if (canAllow && Array.isArray(changes)) {
          for (const change of changes) {
            const raw = protocolObject(change)
            const move = protocolObject(raw.kind).move_path
            canAllow &&= typeof raw.path === 'string' && await insideWorkspace(doc.record.cwdRealpath, raw.path) &&
              (move == null || (typeof move === 'string' && await insideWorkspace(doc.record.cwdRealpath, move)))
          }
        }
      }
    }
    // Rules affect future Codex work outside the DSH child. A DSH preset cannot grant that scope.
    return offered.filter(value => value === 'decline' || value === 'cancel' ||
      canAllow && (value === 'accept' || value === 'acceptForSession' && permission === 'danger-full-access'))
  }
  /** A matching completed tool is evidence about its prepared reply. A turn end alone is not. */
  async reconcileItem(agentId: string, generation: number, turnId: string, itemId: string, status: string): Promise<void> {
    await this.run(agentId, async () => {
      const doc = this.repo.get(agentId)
      if (doc.record.generation !== generation || doc.record.activeTurnId !== turnId || doc.record.execution === 'stopping' || doc.record.parentFrozen) return
      const matches = doc.approvals.filter(row => row.generation === generation && row.turnId === turnId && row.threadId === doc.record.codexThreadId &&
        row.kind !== 'question' && this.activeState(row) && protocolObject(row.scope).itemId === itemId)
      if (matches.length !== 1) return // Several callbacks on the same tool item are ambiguous.
      const approval = matches[0]!
      if (approval.state !== 'reply_prepared' || !this.replied.has(approval.approvalId)) return
      const denied = approval.decision === 'decline' || approval.decision === 'cancel'
      if (denied ? status !== 'declined' : status !== 'completed' && status !== 'failed') return
      const intent = doc.intents.find(row => row.approvalId === approval.approvalId && row.state === 'prepared')
      if (!intent) return
      await this.repo.commit(agentId, {
        facts: [{ type: 'approval.changed', approvalId: approval.approvalId, state: 'resolved' }, { type: 'intent.settled', operationId: intent.operationId, state: 'confirmed' }],
        events: [{ generation, turnId: approval.turnId, itemId, kind: 'approval.resolved', data: { approvalId: approval.approvalId, state: 'resolved' } }],
      })
      this.replied.delete(approval.approvalId)
    })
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
        if (!existing) throw expired()
        return
      }
      const handler = this.pending.get(approvalId)
      if (!handler || handler.generation !== generation || handler.token !== approval.requestToken) {
        await this.expireInside(agentId, 'handler-unavailable', false)
        throw expired()
      }
      const allowed = approval.kind === 'question' ? [] : await this.allowed(doc, approval.turnId, approval.kind, approval.scope, approval.availableDecisions)
      if (approval.kind === 'question' ? !validAnswers(approval.scope, selected) : !allowed.some(value => isDeepStrictEqual(value, selected))) throw invalid()
      if (!this.valid(this.repo.get(agentId), generation, approval.threadId, approval.turnId)) throw expired()
      doc = await this.repo.commit(agentId, {
        facts: [{ type: 'intent.prepared', intent: { operationId, kind: 'approval.reply', generation, messageId: null, turnId: approval.turnId, approvalId, state: 'prepared', createdAt: new Date().toISOString() } }, { type: 'approval.changed', approvalId, state: 'reply_prepared', decision: selected }],
        events: [{ generation, turnId: approval.turnId, itemId: null, kind: 'approval.resolved', data: { approvalId, state: 'reply_prepared', decision: selected, transportAcknowledged: false } }],
        ...(request ? { request } : {}),
      })
      if (!this.valid(this.repo.get(agentId), generation, approval.threadId, approval.turnId) ||
          (approval.kind !== 'question' && selected !== 'decline' && selected !== 'cancel' &&
            !((await this.allowed(this.repo.get(agentId), approval.turnId, approval.kind, approval.scope, [selected])).length))) {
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
    const facts: CommitInput['facts'] = approvals.map(value => ({ type: 'approval.changed', approvalId: value.approvalId, state: value.state === 'reply_prepared' ? 'unknown' : 'expired' }))
    for (const intent of doc.intents) if (intent.kind === 'approval.reply' && intent.state === 'prepared' && approvals.some(value => value.approvalId === intent.approvalId)) facts.push({ type: 'intent.settled', operationId: intent.operationId, state: 'unknown' })
    try {
      await this.repo.commit(agentId, { facts, events: approvals.map(value => ({ generation: value.generation, turnId: value.turnId, itemId: null, kind: 'approval.resolved', data: { approvalId: value.approvalId, state: value.state === 'reply_prepared' ? 'unknown' : 'expired', reason } })) })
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
    this.invalidated.set(agentId, this.repo.get(agentId).record.generation)
    return this.run(agentId, () => this.expireInside(agentId, reason, true))
  }
  /** Idempotently stops reception, persists expiry and rejects every remaining handler. */
  dispose(): Promise<void> {
    if (!this.disposal) {
      this.closed = true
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
