import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { StandbyRepository } from '../persistence/repository.js'
import { normalizeItem, normalizeTurn, protocolObject, protocolString, type NormalizedItem, type NormalizedThread, type NormalizedTurn } from '../protocol/adapter.js'
import type { AgentMessageDeltaNotification } from '../protocol/generated/v2/AgentMessageDeltaNotification.js'
import type { ThreadItem } from '../protocol/generated/v2/ThreadItem.js'
import type { CommitInput, JsonValue, OutputItem, StandbyDocument, TurnId, TurnOutcome, TurnDiagnostic, TurnUsage } from '../types.js'

type Repository = Pick<StandbyRepository, 'get' | 'commit'>
type InputEvent = NonNullable<CommitInput['events']>[number]
type Batch = { generation: number; turnId: TurnId; items: Map<string, OutputItem>; events: Map<string, InputEvent>; timer?: ReturnType<typeof setTimeout> }
export interface ProjectorLimits { itemBytes?: number; turnBytes?: number; flushIntervalMs?: number }
const ITEM_BYTES = 1024 * 1024
const TURN_BYTES = 20 * ITEM_BYTES
const size = (text: string) => Buffer.byteLength(text, 'utf8')
const invalid = () => new RemoteError('codexStandby/PROTOCOL_UNSUPPORTED', 'Invalid event fields.', { stage: 'events.project', requiresUserAction: false })

/** Retain protocol categories and status codes without storing raw provider messages. */
function diagnostic(error: unknown, willRetry: boolean): TurnDiagnostic {
  const raw = error && typeof error === 'object' ? error as Record<string, unknown> : {}
  const info = raw.codexErrorInfo
  let category = typeof info === 'string' ? info : 'other'
  let httpStatusCode: number | null = null
  if (info && typeof info === 'object') {
    for (const key of ['httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected', 'responseTooManyFailedAttempts', 'activeTurnNotSteerable']) {
      if (!Object.hasOwn(info, key)) continue
      category = key
      const details = (info as Record<string, { httpStatusCode?: unknown } | null>)[key]
      const status = details?.httpStatusCode
      if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) httpStatusCode = status
      break
    }
  }
  if (typeof raw.message === 'string' && raw.message.length <= 4096) {
    try { if (JSON.parse(raw.message)?.error?.code === 'model_not_found') category = 'model_not_found' }
    catch { /* Keep the protocol category for plain provider messages. */ }
  }
  if (!/^[a-zA-Z_]{1,64}$/.test(category)) category = 'other'
  return { category, httpStatusCode, willRetry }
}

function failureCode(error: TurnDiagnostic | undefined): string {
  if (error?.category === 'unauthorized') return 'AUTH_REQUIRED'
  if (error?.category === 'model_not_found') return 'MODEL_UNAVAILABLE'
  if (['usageLimitExceeded', 'rateLimitExceeded', 'sessionBudgetExceeded'].includes(error?.category ?? '')) return 'CODEX_LIMIT_REACHED'
  if (error?.category === 'sandboxError') return 'CODEX_SANDBOX_ERROR'
  if (error?.httpStatusCode === 404) return 'CODEX_UPSTREAM_NOT_FOUND'
  return 'CODEX_TURN_FAILED'
}

export function turnEvidence(doc: StandbyDocument, turnId: string, generation: number) {
  const owned = (event: StandbyDocument['events'][number]) =>
    event.turnId === turnId && event.generation === generation && event.threadId === doc.record.codexThreadId
  const error = doc.events.findLast(event => owned(event) && event.kind === 'turn.error' &&
    (event.data as unknown as TurnDiagnostic).willRetry === false)?.data as unknown as TurnDiagnostic | undefined
  const usage = doc.events.findLast(event => owned(event) && event.kind === 'turn.usage')?.data as unknown as TurnUsage | undefined
  return { ...(error ? { error } : {}), ...(usage ? { usage } : {}) }
}

function usageOf(event: Record<string, unknown>): TurnUsage {
  const last = protocolObject(protocolObject(event.tokenUsage).last)
  const fields = ['totalTokens', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens'] as const
  if (!fields.every(key => typeof last[key] === 'number' && Number.isSafeInteger(last[key]) && last[key] >= 0)) throw invalid()
  return Object.fromEntries(fields.map(key => [key, last[key]])) as unknown as TurnUsage
}

/** Copy wire JSON without persisting non-JSON values, prototypes or undefined properties. */
export function asJson(value: unknown): JsonValue {
  const seen = new Set<object>()
  const visit = (input: unknown, depth: number): JsonValue => {
    if (input === null || typeof input === 'string' || typeof input === 'boolean') return input
    if (typeof input === 'number' && Number.isFinite(input)) return input
    if (typeof input !== 'object' || input === null || depth > 100 || seen.has(input)) throw invalid()
    seen.add(input)
    const output: JsonValue = Array.isArray(input)
      ? input.map(child => visit(child, depth + 1))
      : Object.fromEntries(Object.entries(input).filter(([, child]) => child !== undefined).map(([key, child]) => [key, visit(child, depth + 1)]))
    seen.delete(input)
    return output
  }
  return visit(value, 0)
}
function prefix(text: string, bytes: number): string {
  if (bytes <= 0) return ''
  if (size(text) <= bytes) return text
  const buffer = Buffer.from(text)
  let end = Math.min(bytes, buffer.length)
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end--
  return buffer.subarray(0, end).toString('utf8')
}
function jsonBytes(value: JsonValue | null): number { return value === null ? 0 : size(JSON.stringify(value)) }
function extendsOutput(text: string, previous: string): boolean { return text.startsWith(previous) || text.endsWith(previous) }
/** Snapshots never erase observed progress; incompatible nonempty completions remain authoritative. */
function commandText(previous: string, incoming: string, completed: boolean): string {
  if (!incoming) return previous
  if (!previous || extendsOutput(incoming, previous)) return incoming
  if (!completed || extendsOutput(previous, incoming)) return previous
  return incoming
}
function independent(item: OutputItem): boolean { return item.kind === 'userMessage' || (item.kind === 'agentMessage' && item.completed && (item.phase === 'final_answer' || item.phase === null)) }
function displayedBytes(data: JsonValue): number {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return 0
  return (typeof data.delta === 'string' ? size(data.delta) : 0) + (typeof data.text === 'string' ? size(data.text) : 0) + (data.details === undefined ? 0 : jsonBytes(data.details))
}
function validateItem(item: NormalizedItem): void {
  const raw = item.payload
  if (item.type === 'commandExecution') {
    if (typeof raw.command !== 'string' || typeof raw.cwd !== 'string') throw invalid()
    if (!['inProgress', 'completed', 'failed', 'declined'].includes(String(raw.status))) throw invalid()
    if (raw.aggregatedOutput != null && typeof raw.aggregatedOutput !== 'string') throw invalid()
    for (const key of ['exitCode', 'durationMs']) if (raw[key] != null && (typeof raw[key] !== 'number' || !Number.isFinite(raw[key]))) throw invalid()
  } else if (item.type === 'fileChange') {
    if (!Array.isArray(raw.changes) || !['inProgress', 'completed', 'failed', 'declined'].includes(String(raw.status))) throw invalid()
    for (const entry of raw.changes) {
      const change = protocolObject(entry)
      const kind = protocolObject(change.kind)
      if (typeof change.path !== 'string' || typeof change.diff !== 'string' || !['add', 'delete', 'update'].includes(String(kind.type))) throw invalid()
      if (kind.type === 'update' && kind.move_path !== null && typeof kind.move_path !== 'string') throw invalid()
    }
  } else if (item.type === 'mcpToolCall') {
    if (typeof raw.server !== 'string' || typeof raw.tool !== 'string') throw invalid()
  } else if (item.type === 'dynamicToolCall' || item.type === 'collabAgentToolCall') {
    if (typeof raw.tool !== 'string') throw invalid()
  } else if (item.type === 'userMessage' && !Array.isArray(raw.content)) throw invalid()
}
const knownItems = new Set<ThreadItem['type']>(['userMessage', 'agentMessage', 'commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall', 'webSearch', 'imageView', 'imageGeneration', 'plan', 'contextCompaction', 'subAgentActivity', 'functionCallOutput'])

/** Owns per-agent projection queues and bounded delta batches. Only repository facts establish state. */
export class EventProjector {
  readonly diagnostics: string[] = []
  private readonly itemBytes: number
  private readonly turnBytes: number
  private readonly interval: number
  private readonly tails = new Map<string, Promise<void>>()
  private readonly batches = new Map<string, Batch>()
  private readonly failures = new Map<string, unknown>()
  private closed = false
  private disposal?: Promise<void>
  constructor(private readonly repo: Repository, limits: ProjectorLimits = {}) {
    this.itemBytes = limits.itemBytes ?? ITEM_BYTES
    this.turnBytes = limits.turnBytes ?? TURN_BYTES
    this.interval = limits.flushIntervalMs ?? 200
    if (![this.itemBytes, this.turnBytes, this.interval].every(value => Number.isSafeInteger(value) && value > 0) || this.interval > 200) throw invalid()
  }
  private run<T>(agentId: string, action: () => Promise<T>): Promise<T> {
    const operation = (this.tails.get(agentId) ?? Promise.resolve()).then(action)
    const tail = operation.then(() => undefined, () => undefined)
    this.tails.set(agentId, tail)
    void tail.then(() => { if (this.tails.get(agentId) === tail) this.tails.delete(agentId) })
    return operation
  }
  private event(generation: number, turnId: TurnId, itemId: string | null, kind: InputEvent['kind'], data: JsonValue, recovered = false): InputEvent {
    return { generation, turnId, itemId, kind, data, ...(recovered ? { recovered: true } : {}) }
  }
  private document(agentId: string, generation: number): StandbyDocument | null {
    const doc = this.repo.get(agentId)
    return doc.record.generation === generation && doc.record.codexThreadId !== null ? doc : null
  }
  private owned(doc: StandbyDocument, params: Record<string, unknown>, turnId: unknown): turnId is TurnId {
    return params.threadId === doc.record.codexThreadId && typeof turnId === 'string' && turnId === doc.record.activeTurnId && !doc.outcomes.some(value => value.turnId === turnId)
  }
  /** Resolves after validation/buffering; terminal resolves only after its atomic durable commit. */
  project(agentId: string, generation: number, method: string, params: unknown): Promise<{ terminal?: TurnOutcome }> {
    if (this.closed) return Promise.reject(invalid())
    return this.run(agentId, async () => {
      if (!['error', 'thread/tokenUsage/updated', 'turn/completed', 'item/started', 'item/completed', 'item/agentMessage/delta', 'item/commandExecution/outputDelta', 'item/fileChange/outputDelta'].includes(method)) return {}
      const doc = this.document(agentId, generation)
      if (!doc) return {}
      const event = protocolObject(params)
      if (method === 'turn/completed') {
        if (event.threadId !== doc.record.codexThreadId) return {}
        const rawTurn = protocolObject(event.turn)
        if (!this.owned(doc, event, rawTurn.id)) return {}
        const turn = normalizeTurn(rawTurn)
        if (turn.status === 'inProgress') throw invalid()
        await this.flushInside(agentId)
        return this.terminal(agentId, generation, turn, false)
      }
      if (!this.owned(doc, event, event.turnId)) return {}
      const turnId = event.turnId
      if (method === 'error' || method === 'thread/tokenUsage/updated') {
        if (method === 'error' && typeof event.willRetry !== 'boolean') throw invalid()
        const data = method === 'error' ? diagnostic(event.error, event.willRetry === true) : usageOf(event)
        await this.repo.commit(agentId, { facts: [], events: [
          this.event(generation, turnId, null, method === 'error' ? 'turn.error' : 'turn.usage', asJson(data)),
        ] })
      } else if (method === 'item/started' || method === 'item/completed') {
        const item = normalizeItem(event.item)
        if (!knownItems.has(item.type as ThreadItem['type'])) return {}
        await this.flushInside(agentId)
        await this.saveItem(agentId, generation, turnId, item, method === 'item/completed', false)
      } else {
        const delta: AgentMessageDeltaNotification = { threadId: protocolString(event.threadId), turnId, itemId: protocolString(event.itemId), delta: typeof event.delta === 'string' ? event.delta : (() => { throw invalid() })() }
        const kind = method === 'item/agentMessage/delta' ? 'agentMessage' : method === 'item/commandExecution/outputDelta' ? 'commandExecution' : 'fileChange'
        this.delta(agentId, generation, turnId, delta.itemId, kind, delta.delta)
      }
      return {}
    })
  }
  private bound(doc: StandbyDocument, item: OutputItem, items: OutputItem[]): OutputItem {
    if (independent(item)) return item
    const previous = items.find(value => value.itemId === item.itemId && value.turnId === item.turnId)
    const used = items.filter(value => value.turnId === item.turnId && value !== previous && !independent(value)).reduce((total, value) => total + size(value.text) + jsonBytes(value.details), 0)
    const allowance = Math.max(0, Math.min(this.itemBytes, this.turnBytes - used))
    const raw = size(item.text) + jsonBytes(item.details)
    const text = prefix(item.text, allowance)
    const remaining = allowance - size(text)
    const details = jsonBytes(item.details) <= remaining ? item.details : null
    return { ...item, text, details, bytesSeen: Math.max(item.bytesSeen, raw), truncated: item.truncated || raw > allowance }
  }
  private eventAllowance(doc: StandbyDocument, turnId: TurnId, itemId: string, batch?: Batch): number {
    const events = [...doc.events.filter(value => value.turnId === turnId && value.kind !== 'turn.terminal'), ...batch?.events.values() ?? []]
    const turnUsed = events.reduce((total, value) => total + displayedBytes(value.data), 0)
    const itemUsed = events.filter(value => value.itemId === itemId).reduce((total, value) => total + displayedBytes(value.data), 0)
    return Math.max(0, Math.min(this.itemBytes - itemUsed, this.turnBytes - turnUsed))
  }
  private merged(doc: StandbyDocument, batch?: Batch): OutputItem[] {
    const items = [...doc.items]
    for (const item of batch?.items.values() ?? []) {
      const index = items.findIndex(value => value.itemId === item.itemId && value.turnId === item.turnId)
      if (index < 0) items.push(item); else items[index] = item
    }
    return items
  }
  private delta(agentId: string, generation: number, turnId: TurnId, itemId: string, kind: string, delta: string): void {
    const doc = this.repo.get(agentId)
    let batch = this.batches.get(agentId)
    if (batch && (batch.generation !== generation || batch.turnId !== turnId)) { if (batch.timer) clearTimeout(batch.timer); this.batches.delete(agentId); batch = undefined }
    if (!batch) {
      batch = { generation, turnId, items: new Map(), events: new Map() }
      this.batches.set(agentId, batch)
      batch.timer = setTimeout(() => {
        const task = this.run(agentId, () => this.flushInside(agentId))
        void task.catch(error => { this.failures.set(agentId, error); this.diagnostics.push('events.flush-failed') })
      }, this.interval)
      batch.timer.unref()
    }
    const items = this.merged(doc, batch)
    const previous = items.find(value => value.itemId === itemId && value.turnId === turnId)
    if (previous?.completed || (previous && previous.kind !== kind)) return
    const raw: OutputItem = { itemId, turnId, kind, phase: previous?.phase ?? null, text: (previous?.text ?? '') + delta, bytesSeen: (previous?.bytesSeen ?? 0) + size(delta), truncated: previous?.truncated ?? false, completed: false, details: previous?.details ?? null }
    const item = this.bound(doc, raw, items)
    batch.items.set(itemId, item)
    const retained = prefix(item.text.slice(previous?.text.length ?? 0), this.eventAllowance(doc, turnId, itemId, batch))
    const eventKind = kind === 'agentMessage' ? 'assistant.delta' : 'command.output'
    const key = `${itemId}:delta`
    const earlier = batch.events.get(key)?.data
    const earlierDelta = earlier && typeof earlier === 'object' && !Array.isArray(earlier) && typeof earlier.delta === 'string' ? earlier.delta : ''
    if (retained) batch.events.set(key, this.event(generation, turnId, itemId, eventKind, { delta: earlierDelta + retained }))
    if (item.truncated) batch.events.set(`${itemId}:truncated`, this.event(generation, turnId, itemId, 'output.truncated', { bytesSeen: item.bytesSeen, retainedBytes: size(item.text), itemId }))
  }
  private async saveItem(agentId: string, generation: number, turnId: TurnId, normalized: NormalizedItem, completed: boolean, recovered: boolean, terminalSnapshot = false): Promise<void> {
    const doc = this.repo.get(agentId)
    if (doc.record.generation !== generation || doc.record.activeTurnId !== turnId || doc.outcomes.some(value => value.turnId === turnId)) return
    const previous = doc.items.find(value => value.turnId === turnId && value.itemId === normalized.id)
    if (previous && previous.kind !== normalized.type) return
    if (previous?.completed && !(terminalSnapshot && normalized.type === 'commandExecution')) return
    const payload = normalized.payload
    validateItem(normalized)
    const incomingText = normalized.text ?? (typeof payload.aggregatedOutput === 'string' ? payload.aggregatedOutput : typeof payload.text === 'string' ? payload.text : previous?.text ?? '')
    let text = normalized.type === 'commandExecution' ? commandText(previous?.text ?? '', incomingText, completed) : incomingText
    let details = normalized.type === 'agentMessage' ? null : asJson(Object.fromEntries(Object.entries(payload).filter(([key]) => !['text', 'aggregatedOutput'].includes(key))))
    if (previous?.completed) {
      // Only the owning terminal snapshot may enrich a completed command, without a second completion event.
      text = extendsOutput(incomingText, previous.text) ? incomingText : previous.text
      if (previous.details && typeof previous.details === 'object' && !Array.isArray(previous.details) && details && typeof details === 'object' && !Array.isArray(details)) {
        const retained = previous.details
        if (retained.command !== payload.command || retained.cwd !== payload.cwd) return
        details = { ...retained, ...Object.fromEntries(Object.entries(details).filter(([key]) => !['status', 'exitCode'].includes(key) && retained[key] == null)) }
      } else details = previous.details
    }
    const raw: OutputItem = { itemId: normalized.id, turnId, kind: normalized.type, phase: normalized.phase ?? null, text, completed, bytesSeen: Math.max(previous?.bytesSeen ?? 0, size(text) + jsonBytes(details)), truncated: previous?.truncated ?? false, details }
    let item = this.bound(doc, raw, doc.items)
    if (previous?.completed) {
      // Supplemental metadata must not consume bytes previously retained for output or metadata.
      if (size(item.text) < size(previous.text) || (previous.details !== null && item.details === null)) {
        const used = doc.items.filter(value => value.turnId === turnId && value !== previous && !independent(value)).reduce((total, value) => total + size(value.text) + jsonBytes(value.details), 0)
        const outputAllowance = Math.max(0, Math.min(this.itemBytes, this.turnBytes - used) - jsonBytes(previous.details))
        item = this.bound(doc, { ...raw, text: prefix(text, outputAllowance), details: previous.details, truncated: raw.truncated || size(text) > outputAllowance }, doc.items)
      }
      if (!extendsOutput(item.text, previous.text)) item = { ...item, text: previous.text }
      if (JSON.stringify(item) !== JSON.stringify(previous)) await this.repo.commit(agentId, { facts: [{ type: 'item.updated', item }] })
      return
    }
    const kind: InputEvent['kind'] = normalized.type === 'agentMessage' ? 'assistant.completed' : normalized.type === 'commandExecution' ? completed ? 'command.completed' : 'command.started' : normalized.type === 'fileChange' ? 'file.changed' : 'tool.activity'
    const allowance = this.eventAllowance(doc, turnId, item.itemId)
    const eventText = prefix(item.text, allowance)
    const eventDetails = jsonBytes(item.details) <= allowance - size(eventText) ? item.details : null
    const eventTruncated = eventText !== item.text || eventDetails !== item.details
    // Final/user content remains independently stored; timeline payload consumes a separate bounded budget.
    const data = asJson({ type: item.kind, completed, text: eventText, details: eventDetails, ...(eventTruncated ? { truncated: true, bytesSeen: item.bytesSeen } : {}) })
    const events = [this.event(generation, turnId, item.itemId, kind, data, recovered)]
    if (item.truncated || eventTruncated) events.push(this.event(generation, turnId, item.itemId, 'output.truncated', { itemId: item.itemId, bytesSeen: item.bytesSeen, retainedBytes: size(item.text) + jsonBytes(item.details) }, recovered))
    await this.repo.commit(agentId, { facts: [{ type: 'item.updated', item }], events })
  }
  private async terminal(agentId: string, generation: number, turn: NormalizedTurn, recovered: boolean): Promise<{ terminal?: TurnOutcome }> {
    const doc = this.document(agentId, generation)
    if (!doc || doc.record.activeTurnId !== turn.id || doc.outcomes.some(value => value.turnId === turn.id) || turn.status === 'inProgress') return {}
    // A terminal payload may contain the only complete message after lost/ordered notifications.
    for (const item of turn.items) if (knownItems.has(item.type as ThreadItem['type'])) validateItem(item)
    for (const item of turn.items) if (knownItems.has(item.type as ThreadItem['type'])) await this.saveItem(agentId, generation, turn.id as TurnId, item, true, recovered, true)
    const current = this.repo.get(agentId)
    if (current.record.generation !== generation || current.record.activeTurnId !== turn.id || current.outcomes.some(value => value.turnId === turn.id)) return {}
    const evidence = turnEvidence(current, turn.id, generation)
    const terminalError = turn.error ? diagnostic(turn.error, false) : undefined
    const error = terminalError && terminalError.category !== 'other'
      ? { ...terminalError, httpStatusCode: terminalError.httpStatusCode ??
        (evidence.error?.category === terminalError.category ? evidence.error.httpStatusCode : null) }
      : evidence.error ?? terminalError
    const stopped = current.record.execution === 'stopping' || current.record.parentFrozen
    const denied = current.approvals.some(approval => approval.turnId === turn.id && approval.generation === generation &&
      ['reply_prepared', 'resolved'].includes(approval.state) && (approval.decision === 'decline' || approval.decision === 'cancel')) ||
      current.events.some(event => event.kind === 'approval.resolved' && event.turnId === turn.id && event.generation === generation &&
        typeof event.data === 'object' && event.data && !Array.isArray(event.data) && event.data.state === 'policy_denied')
    const candidates = current.items.filter(value => value.turnId === turn.id && value.kind === 'agentMessage')
    const wireMessages = turn.items.filter(value => value.type === 'agentMessage')
    const finals = wireMessages.filter(value => value.phase === 'final_answer' && value.text?.trim())
    const fallback = wireMessages.filter(value => value.phase == null && value.text?.trim())
    const persistedFinals = candidates.filter(value => value.phase === 'final_answer' && value.text.trim())
    const persistedFallback = candidates.filter(value => value.phase === null && value.text.trim())
    const selected = finals.at(-1) ?? persistedFinals.at(-1) ?? fallback.at(-1) ?? persistedFallback.at(-1)
    // A completed turn with a finalized answer is stronger evidence than an earlier error.
    // Without a finalized answer, a fatal notification or denial cannot become success.
    const hasFinal = !!(finals.length || fallback.length || candidates.some(item => item.completed && item.phase !== 'commentary' && item.text.trim()))
    const status = turn.status === 'completed' && hasFinal ? 'completed'
      : stopped || (turn.status === 'interrupted' && !denied) ? 'interrupted' : 'failed'
    const body = selected ?? (status === 'completed' ? undefined : candidates.findLast(item => item.phase !== 'commentary' && item.text.trim()))
    const errorCode = status === 'completed' ? null : status === 'interrupted' ? 'INTERRUPTED'
      : denied ? 'CODEX_PERMISSION_DENIED' : error || turn.status === 'failed' ? failureCode(error) : 'EMPTY_FINAL_OUTPUT'
    const outcome: TurnOutcome = {
      ...evidence, ...(error && status !== 'completed' ? { error } : {}),
      turnId: turn.id as TurnId, status, text: body?.text ?? '', partial: status !== 'completed' && !!body,
      selection: body ? body.phase === 'final_answer' ? 'final_answer' : body.phase === 'commentary' ? 'partial' : 'latest_null_phase' : 'empty',
      errorCode, ...(!body && status !== 'completed' ? { emptyOutputCode: 'EMPTY_FINAL_OUTPUT' as const } : {}),
      completedAt: new Date().toISOString(),
    }
    const revision = current.record.revision + 1
    await this.repo.commit(agentId, {
      facts: [
        ...current.messages.filter(value => value.codexTurnId === turn.id && ['submitted', 'steered', 'dispatch_prepared'].includes(value.state)).map(value => ({ type: 'message.delivery' as const, messageId: value.messageId, state: outcome.status === 'completed' ? 'completed' as const : outcome.status === 'failed' ? 'failed' as const : 'cancelled' as const })),
        { type: 'execution.changed', execution: current.record.execution === 'recovery_required' || current.record.execution === 'unavailable' ? current.record.execution : current.intents.some(intent => intent.state === 'unknown') ? 'recovery_required' : current.record.execution === 'stopping' && current.intents.some(intent => intent.state === 'prepared') ? 'stopping' : outcome.status !== 'completed' || current.record.queuePaused ? 'paused' : 'idle', activeTurnId: null, queuePaused: outcome.status !== 'completed' || current.record.queuePaused },
        { type: 'turn.terminal', outcome, notification: { completionId: `${agentId}:${turn.id}:${revision}`, turnId: outcome.turnId, terminalRevision: revision, autoReport: !recovered && !current.record.nativeChild, state: 'pending', createdAt: outcome.completedAt } },
      ],
      events: [this.event(generation, outcome.turnId, null, 'turn.terminal', asJson(outcome), recovered)],
    })
    return { terminal: outcome }
  }
  private async flushInside(agentId: string): Promise<void> {
    const batch = this.batches.get(agentId)
    if (!batch) return
    if (batch.timer) clearTimeout(batch.timer)
    const doc = this.repo.get(agentId)
    if (doc.record.generation !== batch.generation || doc.record.activeTurnId !== batch.turnId || doc.outcomes.some(value => value.turnId === batch.turnId)) { this.batches.delete(agentId); return }
    await this.repo.commit(agentId, { facts: [...batch.items.values()].map(item => ({ type: 'item.updated', item })), events: [...batch.events.values()] })
    this.batches.delete(agentId)
  }
  /** Explicit callers own flush failures; automatic flush failures are retained and surfaced here. */
  flush(agentId: string): Promise<void> {
    return this.run(agentId, async () => { await this.flushInside(agentId); const error = this.failures.get(agentId); if (error) { this.failures.delete(agentId); throw error } })
  }
  /** Reads can recover the bound active turn only; no RPC or inference is started. */
  projectRead(agentId: string, generation: number, thread: NormalizedThread): Promise<{ terminal?: TurnOutcome }> {
    if (this.closed) return Promise.reject(invalid())
    return this.run(agentId, async () => {
      const doc = this.document(agentId, generation)
      if (!doc || thread.id !== doc.record.codexThreadId) return {}
      const turn = thread.turns.find(value => value.id === doc.record.activeTurnId)
      if (!turn || doc.outcomes.some(value => value.turnId === turn.id)) return {}
      await this.flushInside(agentId)
      if (turn.status !== 'inProgress') return this.terminal(agentId, generation, turn, true)
      for (const item of turn.items) if (knownItems.has(item.type as ThreadItem['type'])) await this.saveItem(agentId, generation, turn.id as TurnId, item, false, true)
      return {}
    })
  }
  /** Stops reception, clears timers and drains all accepted batches and projection operations. */
  dispose(): Promise<void> {
    if (!this.disposal) {
      this.closed = true
      for (const batch of this.batches.values()) if (batch.timer) clearTimeout(batch.timer)
      this.disposal = (async () => { await Promise.all([...this.tails.values()]); await Promise.all([...new Set([...this.batches.keys(), ...this.failures.keys()])].map(id => this.flush(id))) })()
    }
    return this.disposal
  }
}
