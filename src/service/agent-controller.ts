import { randomUUID } from 'node:crypto'
import type { StandbyConfig } from '../config.ts'
import type { StandbyRepository } from '../persistence/repository.ts'
import { normalizeTurn, type ConnectionFactory, type CodexConnection, type NormalizedTurn } from '../protocol/adapter.ts'
import { turnEvidence, type EventProjector } from '../events/projector.ts'
import type { ApprovalBroker } from '../approvals/broker.ts'
import type { StandbyScheduler } from './scheduler.ts'
import type { AgentId, CommitInput, MessageId, ThreadId, TurnId, TurnOutcome, StandbyFact } from '../types.ts'
import { narrowPermission } from '../host/adapter.ts'
import type { ChildPermission, StandbyRecord } from '../types.ts'
import { fail, isObject } from '../host/seams.ts'

export interface ControllerDependencies {
  repository: StandbyRepository; factory: ConnectionFactory; projector: EventProjector;
  approvals: ApprovalBroker; scheduler: StandbyScheduler; config: StandbyConfig;
  livePermission?: (record: StandbyRecord) => ChildPermission | undefined;
  archived: (parentSessionId: string) => boolean;
  onError: (agentId: string, stage: string, error: unknown) => void;
}
/** Owns a persistent process; never retains a parent tool invocation's cancellation signal. */
export class AgentController {
  private connection: CodexConnection | undefined
  private lifetime: AbortController | undefined
  private pending: Promise<void> = Promise.resolve()
  private notifications: Promise<void> = Promise.resolve()
  private terminalWaiters = new Set<() => void>()
  private launchSettings = ''
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private closed = false
  private closingProcess = false
  private cleanup: Promise<void> | undefined
  private cleanupFailure: unknown
  private disposal: Promise<void> | undefined
  private processClosure: Promise<void> | undefined
  private awaitingStart: { generation: number; threadId: string; messageId: MessageId; events: { method: string; params: unknown; bytes: number }[]; bytes: number; ready: PromiseWithResolvers<void> } | undefined
  private readonly unregisterOwner: () => void
  constructor(readonly agentId: AgentId, private readonly dependencies: ControllerDependencies) {
    this.unregisterOwner = dependencies.scheduler.registerOwner(agentId, () => this.serialize(async () => {
      const record = this.record
      if (this.closed || !this.connection || record.activeTurnId || this.awaitingStart || record.execution === 'starting' || record.execution === 'running' || record.execution === 'waiting_approval' || record.execution === 'stopping' || this.document.approvals.some(approval => approval.state === 'pending')) return
      if (dependencies.scheduler.shouldYield(agentId)) { await this.closeProcess(); this.schedule() }
    }))
  }
  private get document() { return this.dependencies.repository.get(this.agentId) }
  private get record() { return this.document.record }
  /** State changes are serialized; a turn itself runs outside the queue. */
  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const result = this.pending.then(task)
    this.pending = result.then(() => {}, error => this.dependencies.onError(this.agentId, 'controller', error))
    return result
  }
  private async commit(facts: StandbyFact[], events?: CommitInput['events']): Promise<void> {
    await this.dependencies.repository.commit(this.agentId, { facts, ...(events ? { events } : {}) })
  }
  schedule(): void {
    if (this.closed) return
    if (!this.dependencies.config.enabled) {
      this.dependencies.scheduler.cancel(this.agentId)
      this.armIdle()
      return
    }
    const record = this.record
    if (this.connection && !record.activeTurnId && this.dependencies.scheduler.shouldYield(this.agentId)) {
      void this.serialize(async () => { await this.closeProcess(); this.schedule() }).catch(error => this.dependencies.onError(this.agentId, 'scheduler.yield', error))
      return
    }
    if (record.parentFrozen || record.lifecycle !== 'active' || record.queuePaused || record.activeTurnId || record.execution === 'recovery_required' || record.execution === 'unavailable') return
    if (!this.document.messages.some(message => message.state === 'queued')) { this.armIdle(); return }
    this.clearIdle()
    const first = this.document.messages.find(message => message.state === 'queued')!
    this.dependencies.scheduler.schedule(this.agentId, record.cwdRealpath, () => this.serialize(() => this.dispatchNext()), first.enqueuedSeq)
  }
  private async checkWritable(): Promise<void> {
    if (this.closed) fail('AGENT_ARCHIVED', 'Standby is stopping.', 'controller.closed')
    if (this.dependencies.archived(this.record.parentSessionId)) { await this.freezeParent(); fail('AGENT_ARCHIVED', 'Parent session is archived.', 'parent.archive') }
    if (this.record.parentFrozen || this.record.lifecycle !== 'active') fail('AGENT_ARCHIVED', 'Standby is frozen or archived.', 'controller.lifecycle')
  }
  private async connect(recover = false, selectedModel: string | null = this.dependencies.config.model ?? null, policyKey?: string): Promise<CodexConnection> {
    try { return await this.connectOwned(recover, selectedModel, policyKey) }
    catch (error) { if (!this.cleanupFailure) await this.closeProcess(); throw error }
  }
  private async connectOwned(recover: boolean, selectedModel: string | null, policyKey?: string): Promise<CodexConnection> {
    if (this.cleanup) await this.cleanup
    if (this.cleanupFailure) throw this.cleanupFailure
    const model = selectedModel ?? undefined
    const { codexExecutable, reasoningEffort } = this.dependencies.config
    const launchSettings = JSON.stringify([codexExecutable, model, reasoningEffort, policyKey])
    if (this.connection && !recover && this.launchSettings !== launchSettings && !this.record.activeTurnId) await this.closeProcess()
    if (this.connection) return this.connection
    if (!this.dependencies.scheduler.hasLease(this.agentId)) await this.dependencies.scheduler.acquire(this.agentId, this.record.cwdRealpath)
    await this.checkWritable()
    const generation = this.record.generation + 1
    await this.dependencies.approvals.invalidate(this.agentId, 'generation-changed')
    await this.commit([{ type: 'execution.changed', execution: 'starting', generation }])
    this.lifetime = new AbortController()
    const connection = await this.dependencies.factory({
      cwd: this.record.cwdRealpath, generation, signal: this.lifetime.signal,
      codexExecutable: this.dependencies.config.codexExecutable,
      autoUpdateCodex: false,
      reasoningEffort: this.dependencies.config.reasoningEffort,
      sandbox: this.record.nativeChild ? 'workspace-write' : this.record.sandbox,
      rpcAckTimeoutMs: this.dependencies.config.rpcAckTimeoutMs, graceMs: this.dependencies.config.disposeGraceMs,
    }, {
      onNotification: (method, params) => {
        this.notifications = this.notifications.then(() => this.onNotification(generation, method, params)).catch(error => this.handleFailure('notification', error))
        return this.notifications
      },
      onServerRequest: async (method, params, token) => {
        const starting = this.awaitingStart
        await this.notifications
        if (!this.record.activeTurnId && starting?.generation === generation &&
          isObject(params) && params.threadId === starting.threadId) await starting.ready.promise
        return this.dependencies.approvals.handle(this.agentId, generation, method, params, token)
      },
      onExit: async () => {
        if (this.closed || this.closingProcess || generation !== this.record.generation) return
        await this.handleFailure('process-exit', new Error('Process exited'))
      },
    })
    this.connection = connection
    this.launchSettings = launchSettings
    try {
      await connection.initialize()
      await this.checkWritable()
      const knownThread = this.record.codexThreadId
      if (knownThread) {
        const thread = await connection.resumeThread(knownThread, this.record.cwdRealpath, this.record.nativeChild ? selectedModel : model)
        if (thread.id !== knownThread) fail('PROTOCOL_UNSUPPORTED', 'Resume returned a different thread.', 'thread.resume')
        await this.commit([{ type: 'thread.bound', ...(connection.runtimeVersion ? { runtimeVersion: connection.runtimeVersion } : {}), threadId: knownThread, actualModel: thread.model }])
        if (recover) await this.reconcileRead(connection)
      } else {
        if (this.document.intents.some(intent => intent.kind === 'thread.start' && intent.state !== 'rejected')) fail('DELIVERY_UNKNOWN', 'Thread creation needs reconciliation.', 'thread.start')
        const operationId = randomUUID()
        await this.commit([{ type: 'intent.prepared', intent: { operationId, kind: 'thread.start', generation, messageId: null, turnId: null, approvalId: null, state: 'prepared', createdAt: new Date().toISOString() } }])
        let attempted = false
        try {
          await this.checkWritable()
          attempted = true
          const thread = await connection.startThread(this.record.cwdRealpath, model)
          await this.commit([{ type: 'thread.bound', ...(connection.runtimeVersion ? { runtimeVersion: connection.runtimeVersion } : {}), threadId: thread.id as ThreadId, actualModel: thread.model }, { type: 'intent.settled', operationId, state: 'confirmed' }])
        } catch (error) {
          if (!attempted || this.definiteRejection(error)) await this.commit([{ type: 'intent.settled', operationId, state: 'rejected' }])
          else await this.markUnknown(operationId)
          throw error
        }
      }
      return connection
    } catch (error) {
      await this.closeProcess()
      throw error
    }
  }
  private async dispatchNext(): Promise<void> {
    try { await this.checkWritable() } catch (error) { await this.closeProcess(); throw error }
    if (!this.dependencies.config.enabled || this.record.queuePaused || this.record.activeTurnId) { if (!this.connection) await this.closeProcess(); return }
    const message = this.document.messages.find(entry => entry.state === 'queued')
    if (!message) { await this.closeProcess(); return }
    let connection: CodexConnection
    const model = message.model === undefined ? this.dependencies.config.model : message.model ?? undefined
    const live = this.dependencies.livePermission?.(this.record)
    const readOnly = this.record.nativeChild ? message.readOnly !== false ||
      (live !== undefined && narrowPermission(live, message.permission ?? 'workspace-write') === 'read-only') : message.readOnly
    const approvalPolicy = this.record.nativeChild ? message.approvalPolicy ?? this.dependencies.config.approvalPolicy : undefined
    // Session allowances belong to one process. Discard them when the next turn changes scope.
    const policyKey = this.record.nativeChild ? JSON.stringify([readOnly, message.permission, live, approvalPolicy]) : undefined
    try { connection = await this.connect(false, model ?? null, policyKey) } catch (error) { await this.handleFailure('connect', error); return }
    if (!this.dependencies.config.enabled || this.record.queuePaused || this.record.parentFrozen) return
    const threadId = this.record.codexThreadId!
    const operationId = randomUUID()
    const latestPermission = this.dependencies.livePermission?.(this.record)
    const effectiveReadOnly = readOnly || (latestPermission !== undefined && narrowPermission(latestPermission, message.permission ?? 'workspace-write') === 'read-only')
    const turnReadOnly = this.record.nativeChild ? effectiveReadOnly : readOnly
    await this.commit([
      { type: 'message.delivery', messageId: message.messageId, state: 'dispatch_prepared', ...(turnReadOnly === undefined ? {} : { readOnly: turnReadOnly }) },
      { type: 'execution.changed', execution: 'starting' },
      { type: 'intent.prepared', intent: { operationId, kind: 'turn.start', generation: this.record.generation, messageId: message.messageId, turnId: null, approvalId: null, state: 'prepared', createdAt: new Date().toISOString() } },
    ])
    let attempted = false
    try {
      await this.checkWritable()
      this.awaitingStart = { generation: this.record.generation, threadId, messageId: message.messageId, events: [], bytes: 0, ready: Promise.withResolvers<void>() }
      attempted = true
      const turn = await connection.startTurn(threadId, message.text, { model, effort: this.dependencies.config.reasoningEffort,
        ...(turnReadOnly === undefined ? {} : { readOnly: turnReadOnly }), ...(approvalPolicy ? { approvalPolicy } : {}) })
      // ACK binding shares the notification queue: later notifications cannot fall between clearing
      // the early buffer and durably establishing activeTurnId, or overtake buffered events.
      const binding = this.notifications.then(async () => {
        const awaiting = this.awaitingStart!
        if (this.record.activeTurnId && this.record.activeTurnId !== turn.id) fail('DELIVERY_UNKNOWN', 'Start acknowledgement names a different turn.', 'turn.start')
        const boundMessage = this.document.messages.find(value => value.messageId === message.messageId)
        if (boundMessage?.codexTurnId && boundMessage.codexTurnId !== turn.id) fail('DELIVERY_UNKNOWN', 'Start acknowledgement differs from the started turn.', 'turn.start')
        const outcome = this.document.outcomes.find(value => value.turnId === turn.id)
        await this.commit([
          { type: 'message.delivery', messageId: message.messageId, state: outcome ? (outcome.status === 'failed' ? 'failed' : outcome.status === 'interrupted' ? 'cancelled' : 'completed') : 'submitted', turnId: turn.id as TurnId },
          { type: 'intent.settled', operationId, state: 'confirmed' },
          ...(!outcome ? [{ type: 'execution.changed' as const, execution: this.boundExecution(), activeTurnId: turn.id as TurnId }] : []),
        ])
        this.awaitingStart?.ready.resolve()
        this.awaitingStart = undefined
        const buffered = awaiting.events.splice(0)
        awaiting.bytes = 0
        for (const event of buffered) {
          if (this.eventTurnId(event.params) === turn.id) await this.onNotification(this.record.generation, event.method, event.params)
        }
        if (turn.status !== 'inProgress' && !this.document.outcomes.some(value => value.turnId === turn.id)) await this.projectTerminal(turn)
      })
      // Fence binding failures before queued callbacks resume, so a late turn/started cannot
      // bind a failed ACK or replay its early buffer while delivery is being marked unknown.
      const settledBinding = binding.catch(async error => {
        this.awaitingStart?.ready.resolve()
        this.awaitingStart = undefined
        await this.markUnknown(operationId, message.messageId)
        await this.handleFailure('turn.start', error)
      })
      this.notifications = settledBinding.then(() => undefined, () => undefined)
      await settledBinding
    } catch (error) {
      this.awaitingStart?.ready.resolve()
      this.awaitingStart = undefined
      if (!attempted || this.definiteRejection(error)) {
        const facts: StandbyFact[] = [
          { type: 'intent.settled', operationId, state: 'rejected' },
          { type: 'message.delivery', messageId: message.messageId, state: attempted ? 'failed' : 'cancelled' },
        ]
        if (this.record.nativeChild && !this.record.activeTurnId) {
          facts.push(this.unboundOutcome(message.messageId, attempted ? 'CODEX_TURN_REJECTED' : 'INTERRUPTED'))
        }
        await this.commit(facts)
      } else await this.markUnknown(operationId, message.messageId)
      await this.handleFailure('turn.start', error)
    }
  }
  /** A steer race may requeue only a definite rejection, never a lost acknowledgement. */
  steer(messageId: MessageId): Promise<void> {
    return this.serialize(async () => {
      await this.checkWritable()
      const message = this.document.messages.find(entry => entry.messageId === messageId)
      if (!message || message.state !== 'queued') return
      const turnId = this.record.activeTurnId
      const connection = this.connection
      if (!turnId || !connection) { this.schedule(); return }
      const operationId = randomUUID()
      await this.commit([{ type: 'message.delivery', messageId, state: 'dispatch_prepared' }, { type: 'intent.prepared', intent: { operationId, kind: 'turn.steer', generation: this.record.generation, messageId, turnId, approvalId: null, state: 'prepared', createdAt: new Date().toISOString() } }])
      let attempted = false
      try {
        await this.checkWritable()
        attempted = true
        const result = await connection.steer(this.record.codexThreadId!, turnId, message.text)
        if (result.turnId !== turnId) fail('DELIVERY_UNKNOWN', 'Steer acknowledgement names a different turn.', 'turn.steer')
        const outcome = this.document.outcomes.find(value => value.turnId === turnId)
        await this.commit([{ type: 'message.delivery', messageId, state: outcome ? outcome.status === 'completed' ? 'completed' : outcome.status === 'failed' ? 'failed' : 'cancelled' : 'steered', turnId }, { type: 'intent.settled', operationId, state: 'confirmed' }])
      } catch (error) {
        // An official JSON-RPC response code is a definite rejection; transport errors are unknown delivery.
        if (this.definiteRejection(error) && this.document.outcomes.some(outcome => outcome.turnId === turnId)) {
          await this.commit([{ type: 'message.delivery', messageId, state: 'queued', turnId: null, deliveryMode: 'queue' }, { type: 'intent.settled', operationId, state: 'rejected' }])
          this.schedule()
        } else {
          if (!attempted || this.definiteRejection(error)) await this.commit([{ type: 'intent.settled', operationId, state: 'rejected' }, { type: 'message.delivery', messageId, state: attempted ? 'failed' : 'cancelled' }])
          else await this.markUnknown(operationId, messageId)
          await this.handleFailure('turn.steer', error)
        }
      }
    })
  }
  private definiteRejection(error: unknown): boolean { return isObject(error) && typeof error.code === 'number' }
  private unboundOutcome(messageId: MessageId, code: string): Extract<StandbyFact, { type: 'turn.terminal' }> {
    const turnId = ('startup:' + messageId) as TurnId
    const completedAt = new Date().toISOString()
    const outcome: TurnOutcome = { turnId, completedAt, status: code === 'INTERRUPTED' ? 'interrupted' : 'failed',
      partial: false, selection: 'empty', errorCode: code, emptyOutputCode: 'EMPTY_FINAL_OUTPUT', text: '' }
    return {
      type: 'turn.terminal', outcome,
      notification: { completionId: turnId, turnId, terminalRevision: this.record.revision + 1,
        autoReport: !this.record.nativeChild, state: 'pending', createdAt: completedAt },
    }
  }
  private async markUnknown(operationId: string, messageId?: MessageId): Promise<void> {
    const facts: StandbyFact[] = [{ type: 'intent.settled', operationId, state: 'unknown' },
      { type: 'execution.changed', execution: 'recovery_required', queuePaused: true, diagnosticCode: 'DELIVERY_UNKNOWN' }]
    if (messageId) {
      facts.push({ type: 'message.delivery', messageId, state: 'delivery_unknown' })
      if (this.record.nativeChild && !this.document.messages.find(row => row.messageId === messageId)?.codexTurnId) {
        facts.push(this.unboundOutcome(messageId, 'DELIVERY_UNKNOWN'))
      }
    }
    await this.commit(facts)
  }
  private eventTurnId(params: unknown): string | undefined {
    if (!isObject(params)) return undefined
    return typeof params.turnId === 'string' ? params.turnId : isObject(params.turn) && typeof params.turn.id === 'string' ? params.turn.id : undefined
  }
  private async onNotification(generation: number, method: string, params: unknown): Promise<void> {
    if (generation !== this.record.generation) return
    if (!this.closed && this.dependencies.archived(this.record.parentSessionId)) await this.freezeParentState()
    if (!isObject(params) || params.threadId !== this.record.codexThreadId) return
    const turnId = this.eventTurnId(params)
    if (this.closed && method !== 'turn/completed') return
    const awaiting = this.awaitingStart
    if (!this.record.activeTurnId && awaiting && awaiting.generation === generation && awaiting.threadId === params.threadId && turnId) {
      if (method === 'turn/started') {
        await this.commit([
          { type: 'execution.changed', execution: this.boundExecution(), activeTurnId: turnId as TurnId },
          { type: 'message.delivery', messageId: awaiting.messageId, state: 'submitted', turnId: turnId as TurnId },
        ])
        const buffered = awaiting.events.splice(0)
        awaiting.bytes = 0
        for (const event of buffered) if (this.eventTurnId(event.params) === turnId) await this.onNotification(generation, event.method, event.params)
        return
      }
      // Without turn/started, only the start ACK can bind an unknown turn.
      const bytes = Buffer.byteLength(JSON.stringify(params))
      if (awaiting.events.length >= 512 || awaiting.bytes + bytes > 4 * 1024 * 1024) throw new Error('Early turn notification buffer exceeded')
      awaiting.events.push({ method, params: structuredClone(params), bytes }); awaiting.bytes += bytes
      return
    }
    if (turnId === this.record.activeTurnId && ['waiting_approval', 'waiting_input'].includes(this.record.execution) && method.startsWith('item/') && !this.document.approvals.some(approval => approval.state === 'pending')) {
      await this.commit([{ type: 'execution.changed', execution: 'running' }])
    }
    if (turnId === this.record.activeTurnId && method === 'turn/completed') {
      await this.projectTerminal(normalizeTurn(params.turn))
      return
    }
    if (turnId && method === 'item/completed' && isObject(params.item)) {
      const { id, status, type } = params.item
      if ((type === 'commandExecution' || type === 'fileChange') && typeof id === 'string' && typeof status === 'string') {
        await this.dependencies.approvals.reconcileItem(this.agentId, generation, turnId, id, status)
      }
    }
    const result = await this.dependencies.projector.project(this.agentId, generation, method, params)
    if (result.terminal) this.afterTerminal()
  }
  private async projectTerminal(turn: NormalizedTurn): Promise<void> {
    for (const item of turn.items) {
      if ((item.type === 'commandExecution' || item.type === 'fileChange') && typeof item.payload.status === 'string') {
        await this.dependencies.approvals.reconcileItem(this.agentId, this.record.generation, turn.id, item.id, item.payload.status)
      }
    }
    const result = await this.dependencies.projector.project(this.agentId, this.record.generation, 'turn/completed', {
      threadId: this.record.codexThreadId, turn: { ...turn, items: turn.items.map(item => item.payload) },
    })
    if (result.terminal) this.afterTerminal()
  }
  private afterTerminal(): void {
    for (const resolve of this.terminalWaiters) resolve()
    this.terminalWaiters.clear()
    void new Promise<void>(resolve => setImmediate(resolve)).then(() => { this.schedule(); this.armIdle() }).catch(error => this.dependencies.onError(this.agentId, 'terminal.schedule', error))
  }
  private async reconcileRead(connection: CodexConnection): Promise<void> {
    const thread = await connection.readThread(this.record.codexThreadId!)
    const result = await this.dependencies.projector.projectRead(this.agentId, this.record.generation, thread)
    if (result.terminal) this.afterTerminal()
    const unresolved = this.document.messages.some(entry => entry.state === 'dispatch_prepared' || entry.state === 'delivery_unknown')
    await this.commit([{ type: 'execution.changed', execution: unresolved ? 'recovery_required' : this.record.activeTurnId ? 'running' : 'paused', queuePaused: true }])
  }
  /** Explicit inspect never creates a new thread or sends a queued message. */
  inspect(): Promise<void> {
    return this.serialize(async () => {
      // Archive and freeze rejections are ownership answers, not inspection failures.
      await this.checkWritable()
      try {
        if (!this.record.codexThreadId) fail('THREAD_NOT_FOUND', 'No known thread is available for inspection.', 'reconcile')
        const connection = await this.connect(true)
        await this.reconcileRead(connection)
        this.armIdle()
      } catch (error) {
        // A failed inspection must not strand a durable `starting` state, a live process range
        // or its lease. handleFailure owns the recovery/unavailable transition and deferred
        // cleanup; it must never replace the caller's original rejection.
        try { await this.handleFailure('inspect', error) } catch (failure) { this.dependencies.onError(this.agentId, 'inspect.failure', failure) }
        throw error
      }
    })
  }
  /**
   * Settle an active turn that will never receive a native terminal notification.
   * Process exit, interrupt-grace expiry and disposal previously committed only
   * `execution.changed`, leaving `runInChild` and the UI waiting forever.
   */
  private async failActiveTurn(code: string, execution: 'recovery_required' | 'unavailable' = 'recovery_required'): Promise<void> {
    const turnId = this.record.activeTurnId
    if (!turnId || this.document.outcomes.some(outcome => outcome.turnId === turnId)) return
    await this.dependencies.projector.flush(this.agentId)
    const doc = this.document
    if (doc.record.activeTurnId !== turnId || doc.outcomes.some(outcome => outcome.turnId === turnId)) return
    const items = doc.items.filter(item => item.turnId === turnId && item.kind === 'agentMessage' && item.phase !== 'commentary' && item.text.trim())
    const body = items.findLast(item => item.phase === 'final_answer') ?? items.at(-1)
    const partialText = body?.text ?? ''
    const completedAt = new Date().toISOString()
    const outcome: TurnOutcome = {
      turnId, completedAt, status: code === 'INTERRUPTED' ? 'interrupted' : 'failed',
      ...turnEvidence(doc, turnId, doc.record.generation),
      text: partialText, partial: !!body,
      selection: body ? body.phase === 'final_answer' ? 'final_answer' : 'partial' : 'empty', errorCode: code,
      ...(!body ? { emptyOutputCode: 'EMPTY_FINAL_OUTPUT' as const } : {}),
    }
    const message = this.document.messages.find(item => item.codexTurnId === turnId && item.state === 'submitted')
    const facts: StandbyFact[] = [
      { type: 'execution.changed', execution, queuePaused: true, activeTurnId: null, diagnosticCode: code },
      ...(message ? [{ type: 'message.delivery' as const, messageId: message.messageId, state: 'failed' as const, turnId }] : []),
      { type: 'turn.terminal', outcome, notification: { completionId: `${this.agentId}:${turnId}:${this.record.revision + 1}`, turnId, terminalRevision: this.record.revision + 1, autoReport: !this.record.nativeChild, state: 'pending', createdAt: completedAt } },
    ]
    await this.commit(facts, [{ generation: this.record.generation, turnId, itemId: null, kind: 'turn.terminal', data: { status: outcome.status, code } }])
  }

  private async handleFailure(stage: string, error: unknown): Promise<void> {
    this.dependencies.onError(this.agentId, stage, error)
    if (this.closed) return
    await this.dependencies.approvals.invalidate(this.agentId, stage)
    const unknown = this.document.intents.some(intent => intent.state === 'prepared' || intent.state === 'unknown')
    const safeCode = isObject(error) && typeof error.code === 'string' && ['codexStandby/THREAD_NOT_FOUND', 'codexStandby/RUNTIME_UNAVAILABLE', 'codexStandby/AUTH_REQUIRED', 'codexStandby/PROTOCOL_UNSUPPORTED'].includes(error.code) ? error.code.slice('codexStandby/'.length) : 'PROCESS_EXITED'
    const state: StandbyFact = { type: 'execution.changed', execution: unknown || this.record.activeTurnId ? 'recovery_required' : 'unavailable', queuePaused: true, diagnosticCode: unknown && safeCode === 'PROCESS_EXITED' ? 'DELIVERY_UNKNOWN' : safeCode }
    const queued = stage === 'connect' ? this.document.messages.find(message => message.state === 'queued') : undefined
    if (queued && !this.record.activeTurnId && !this.document.outcomes.some(outcome => outcome.turnId === 'startup:' + queued.messageId)) {
      const terminal = this.unboundOutcome(queued.messageId, unknown ? 'DELIVERY_UNKNOWN' : safeCode)
      await this.commit([state, terminal], [{ generation: this.record.generation, turnId: terminal.outcome.turnId, itemId: null,
        kind: 'turn.terminal', data: { status: terminal.outcome.status, code: terminal.outcome.errorCode } }])
    } else if (this.record.activeTurnId) {
      await this.failActiveTurn(this.record.execution === 'stopping' ? 'INTERRUPTED' : unknown ? 'DELIVERY_UNKNOWN' : safeCode, state.execution === 'unavailable' ? 'unavailable' : 'recovery_required')
    } else await this.commit([state])
    this.deferCleanup(stage)
  }
  /** Separate owner starts after callbacks return, so transport.dispose never joins its caller. */
  private deferCleanup(stage: string): void {
    if (this.cleanup || this.cleanupFailure) return
    this.cleanup = new Promise<void>(resolve => setImmediate(resolve)).then(async () => {
      await this.notifications
      await this.closeProcess()
    })
    void this.cleanup.then(() => { this.cleanup = undefined }, error => {
      this.cleanupFailure = error
      this.dependencies.onError(this.agentId, `${stage}.cleanup`, error)
    }).catch(() => {})
  }
  interrupt(): Promise<void> {
    this.dependencies.scheduler.cancel(this.agentId)
    return this.serialize(async () => {
      await this.commit([{ type: 'execution.changed', execution: this.record.activeTurnId ? 'stopping' : 'paused', queuePaused: true }])
      await this.dependencies.approvals.invalidate(this.agentId, 'interrupt')
      const turnId = this.record.activeTurnId
      if (!turnId || !this.connection) { await this.closeProcess(); return }
      const operationId = randomUUID()
      await this.commit([{ type: 'intent.prepared', intent: { operationId, kind: 'turn.interrupt', generation: this.record.generation, messageId: null, turnId, approvalId: null, state: 'prepared', createdAt: new Date().toISOString() } }])
      try {
        await this.connection.interrupt(this.record.codexThreadId!, turnId)
        await this.settleInterrupt(operationId)
      } catch (error) { await this.markUnknown(operationId); this.dependencies.onError(this.agentId, 'interrupt', error) }
      if (!this.record.activeTurnId) return
      let timer: ReturnType<typeof setTimeout> | undefined
      let resolveWait: (() => void) | undefined
      await new Promise<void>(resolve => {
        resolveWait = resolve
        this.terminalWaiters.add(resolve)
        timer = setTimeout(resolve, this.dependencies.config.interruptGraceMs)
      })
      if (timer) clearTimeout(timer)
      if (resolveWait) this.terminalWaiters.delete(resolveWait)
      if (this.record.activeTurnId) {
        await this.failActiveTurn('INTERRUPTED')
        await this.closeProcess()
      }
    })
  }
  /** Shares state ordering with terminal projection without waiting for a native stop ACK. */
  private parentTransition(task: () => Promise<void>): Promise<void> {
    const result = this.notifications.then(task)
    this.notifications = result.catch(error => this.dependencies.onError(this.agentId, 'parent.lifecycle', error))
    return result
  }
  freezeParent(): Promise<void> { return this.parentTransition(() => this.freezeParentState()) }
  private unsettled(): boolean {
    return !!this.record.activeTurnId || !!this.awaitingStart || this.document.intents.some(intent => intent.state === 'prepared' || intent.state === 'unknown') || this.document.messages.some(message => message.state === 'dispatch_prepared' || message.state === 'delivery_unknown')
  }
  private boundExecution() {
    if (this.record.execution === 'recovery_required' || this.record.execution === 'unavailable') return this.record.execution
    return this.record.parentFrozen || this.record.execution === 'stopping' ? 'stopping' as const : 'running' as const
  }
  private parentExecution(frozen: boolean) {
    if (this.record.execution === 'recovery_required' || this.record.execution === 'unavailable') return this.record.execution
    if (this.unsettled()) return frozen ? 'stopping' as const : this.record.execution
    return 'paused' as const
  }
  private async freezeParentState(): Promise<void> {
    if (this.record.parentFrozen) return
    await this.commit([{ type: 'execution.changed', execution: this.parentExecution(true), parentFrozen: true, queuePaused: true }])
    this.dependencies.scheduler.cancel(this.agentId)
    // Stop is an actor operation, not part of the notification queue. Terminal delivery and
    // unarchive must remain able to advance while the native interrupt waits for its ACK.
    void this.serialize(async () => {
      await this.dependencies.approvals.invalidate(this.agentId, 'parent-archived')
      if (this.connection && this.record.activeTurnId) {
        const operationId = randomUUID()
        const turnId = this.record.activeTurnId
        await this.commit([{ type: 'intent.prepared', intent: { operationId, kind: 'turn.interrupt', generation: this.record.generation, messageId: null, turnId, approvalId: null, state: 'prepared', createdAt: new Date().toISOString() } }])
        try {
          await this.connection.interrupt(this.record.codexThreadId!, turnId)
          await this.settleInterrupt(operationId)
        } catch (error) { await this.markUnknown(operationId); this.dependencies.onError(this.agentId, 'archive.interrupt', error) }
      }
      await this.parentTransition(async () => {
        if (!this.unsettled() && this.record.execution === 'stopping') await this.commit([{ type: 'execution.changed', execution: 'paused', queuePaused: true }])
      })
      this.deferCleanup('archive')
    }).catch(error => this.dependencies.onError(this.agentId, 'archive.stop', error))
  }
  private settleInterrupt(operationId: string): Promise<void> {
    return this.parentTransition(async () => {
      const otherUnsettled = this.document.intents.some(intent => intent.operationId !== operationId && (intent.state === 'prepared' || intent.state === 'unknown')) || this.document.messages.some(message => message.state === 'dispatch_prepared' || message.state === 'delivery_unknown')
      await this.commit([
        { type: 'intent.settled', operationId, state: 'confirmed' },
        ...(!this.record.activeTurnId && !otherUnsettled && this.record.execution === 'stopping' ? [{ type: 'execution.changed' as const, execution: 'paused' as const, queuePaused: true }] : []),
      ])
    })
  }
  /** Ownership-only thaw: never connects, schedules, resumes or resends. */
  thawParent(): Promise<void> {
    return this.parentTransition(async () => {
      if (!this.record.parentFrozen || this.dependencies.archived(this.record.parentSessionId)) return
      const execution = this.parentExecution(false)
      // Read the public registry again at the commit boundary, not a caller's old snapshot.
      if (this.dependencies.archived(this.record.parentSessionId)) return
      await this.commit([{ type: 'execution.changed', execution, parentFrozen: false, queuePaused: true }])
    })
  }
  private clearIdle(): void { if (this.idleTimer) clearTimeout(this.idleTimer); this.idleTimer = undefined }
  private armIdle(): void {
    if (this.closed || !this.connection || this.record.activeTurnId || this.document.messages.some(message => message.state === 'queued') && !this.record.queuePaused) return
    this.clearIdle()
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined
      this.pending = this.pending.then(async () => { if (!this.record.activeTurnId) await this.closeProcess() }).catch(error => this.dependencies.onError(this.agentId, 'idle.cleanup', error))
    }, this.dependencies.config.idleProcessTtlMs)
    this.idleTimer.unref?.()
  }
  private closeProcess(): Promise<void> {
    if (this.processClosure) return this.processClosure
    this.clearIdle()
    this.closingProcess = true
    const connection = this.connection
    this.processClosure = (async () => {
      this.lifetime?.abort()
      // Persist failure does not excuse leaking the process range.
      const results = await Promise.allSettled([
        this.dependencies.approvals.invalidate(this.agentId, 'process-closed'),
        connection ? connection.dispose() : Promise.resolve(),
      ])
      const processResult = results[1]!
      if (processResult.status === 'fulfilled') {
        this.connection = undefined
        this.lifetime = undefined
        this.dependencies.scheduler.release(this.agentId)
      }
      const failed = results.find(result => result.status === 'rejected')
      if (failed?.status === 'rejected') throw failed.reason
    })()
    void this.processClosure.then(() => { this.closingProcess = false; this.processClosure = undefined }, error => {
      this.cleanupFailure = error
      this.dependencies.onError(this.agentId, 'process.cleanup', error)
    }).catch(() => {})
    return this.processClosure
  }
  dispose(): Promise<void> {
    if (this.disposal) return this.disposal
    this.closed = true
    this.unregisterOwner()
    this.clearIdle()
    this.dependencies.scheduler.cancel(this.agentId)
    this.lifetime?.abort()
    for (const resolve of this.terminalWaiters) resolve()
    this.terminalWaiters.clear()
    this.disposal = (async () => {
      await this.pending
      if (this.cleanup) await this.cleanup
      await this.closeProcess()
      await this.notifications
      await this.dependencies.projector.flush(this.agentId)
      if (this.record.activeTurnId) await this.failActiveTurn('CHILD_DISPOSED')
      else await this.commit([{ type: 'execution.changed', execution: 'paused', queuePaused: true }])
      if (this.cleanupFailure) throw this.cleanupFailure
    })()
    return this.disposal
  }
}
