import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { JsonRpcLineTransport, JsonRpcResponseError } from '@deepseek-ai/dsh-sdk-protocol'
import { fail, isObject } from '../host/seams.js'
import { createRuntimeResolver } from './runtime.js'
import type { InitializeParams } from './generated/InitializeParams.js'
import type { ThreadStartParams } from './generated/v2/ThreadStartParams.js'
import type { ThreadResumeParams } from './generated/v2/ThreadResumeParams.js'
import type { ThreadReadParams } from './generated/v2/ThreadReadParams.js'
import type { TurnStartParams } from './generated/v2/TurnStartParams.js'
import type { TurnSteerParams } from './generated/v2/TurnSteerParams.js'
import type { TurnInterruptParams } from './generated/v2/TurnInterruptParams.js'
import type { PermissionsRequestApprovalResponse } from './generated/v2/PermissionsRequestApprovalResponse.js'
import type { McpServerElicitationRequestResponse } from './generated/v2/McpServerElicitationRequestResponse.js'
import {
  normalizeApprovalResponse, normalizeThread, normalizeTurn, protocolObject, protocolString, serverRequestKind,
  type CodexCallbacks, type CodexConnection, type CodexLaunchOptions, type ConnectionFactory, type NormalizedThread,
} from './adapter.js'

/** Production factory uses only public package exports and the host-owned subprocess range. */
export function createConnectionFactory(ctx: Pick<Context, 'subprocess'>): ConnectionFactory {
  const resolveRuntime = createRuntimeResolver(ctx.subprocess)
  return async (options, callbacks) => {
    validateOptions(options)
    const command = await resolveRuntime(options)
    if (options.signal.aborted) fail('PROCESS_EXITED', 'Codex 启动已取消。', 'runtime.cancel', false)
    let handle: SubprocessHandle
    try {
      handle = ctx.subprocess.spawn({
        argv: [...command, 'app-server'], cwd: options.cwd,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, graceMs: options.graceMs, signal: options.signal,
      })
    } catch {
      fail('RUNTIME_UNAVAILABLE', '本地 Codex app-server 启动失败，请检查 Codex 安装与配置。', 'runtime.start')
    }
    return new ManagedCodexConnection(handle, options, callbacks)
  }
}

function validateOptions(options: CodexLaunchOptions): void {
  protocolString(options.cwd)
  if (!Number.isSafeInteger(options.generation) || options.generation < 1) throw new Error('Invalid process generation')
  for (const value of [options.rpcAckTimeoutMs, options.graceMs]) {
    if (!Number.isFinite(value) || value <= 0 || value > 2_147_483_647) throw new Error('Invalid process timing')
  }
  if (options.signal.aborted) throw new Error('PROCESS_EXITED: lifetime already cancelled')
}

/** Callbacks belong to this connection; all outstanding server replies expire with its lifetime. */
export class ManagedCodexConnection implements CodexConnection {
  private readonly transport: JsonRpcLineTransport | undefined
  private readonly lifetime = new AbortController()
  private readonly owned = new Set<Promise<void>>()
  private readonly cleanupErrors: string[] = []
  private readonly doneObserved: Promise<void>
  private initialization: Promise<void> | undefined
  private disposal: Promise<void> | undefined
  private ready = false
  runtimeVersion?: string
  private fixedRuntime = false
  private exited = false
  private disposing = false

  constructor(private readonly handle: SubprocessHandle, private readonly options: CodexLaunchOptions, private readonly callbacks: CodexCallbacks) {
    validateOptions(options)
    // Drain without collecting or exposing raw diagnostics.
    handle.stderr?.on('error', this.onStreamError)
    handle.stderr?.resume()
    handle.stdin?.on('error', this.onStreamError)
    handle.stdout?.on('error', this.onStreamError)
    handle.stdout?.on('end', this.onStreamEnd)
    if (handle.stdin && handle.stdout) {
      this.transport = new JsonRpcLineTransport(handle.stdout, handle.stdin)
      this.transport.onNotification((method, params) => {
        if (!this.disposing && !this.lifetime.signal.aborted) this.observe(this.callOwned(() => callbacks.onNotification(method, params)), 'notification callback failed')
      })
      this.transport.onRequest((method, params) => this.handleServerRequest(method, params))
      this.transport.start()
    }
    this.doneObserved = handle.done.then(
      () => this.processExited(),
      () => { this.cleanupErrors.push('subprocess outcome failed'); return this.processExited() },
    ).catch(() => { this.cleanupErrors.push('exit callback failed') })
    options.signal.addEventListener('abort', this.onAbort, { once: true })
    if (options.signal.aborted) this.onAbort()
  }

  initialize(): Promise<void> {
    this.initialization ??= this.handshake()
    return this.initialization
  }

  private async handshake(): Promise<void> {
    const params: InitializeParams = {
      clientInfo: { name: 'dsh-codex-standby', title: 'standby · Codex', version: '0.1.3' },
      capabilities: { experimentalApi: false, requestAttestation: false },
    }
    const response = protocolObject(await this.send('initialize', params))
    // Desktop CLI identifies itself as "Codex Desktop/<version>"; older clients use a single-token name.
    this.runtimeVersion = /^(?:Codex Desktop|[^/\s]+)\/(\d+\.\d+\.\d+(?:[-+][^\s]+)?)(?:\s|$)/.exec(protocolString(response.userAgent))?.[1]
    this.fixedRuntime = this.runtimeVersion === '0.153.4'
    protocolString(response.codexHome)
    protocolString(response.platformFamily)
    protocolString(response.platformOs)
    this.transportRequired().notify('initialized')
    await this.transportRequired().flush()
    this.ready = true
  }

  async request(method: string, params: unknown): Promise<unknown> {
    if (!this.ready) throw new Error('PROTOCOL_UNSUPPORTED: initialize required')
    return this.send(protocolString(method), protocolObject(params))
  }

  private async send(method: string, params: object): Promise<unknown> {
    const transport = this.transportRequired()
    const acknowledgement = new AbortController()
    const abort = (): void => acknowledgement.abort(new Error('PROCESS_EXITED: connection closed'))
    this.lifetime.signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => acknowledgement.abort(new Error('DELIVERY_UNKNOWN: RPC acknowledgement timeout')), this.options.rpcAckTimeoutMs)
    try {
      return await transport.request(method, params, acknowledgement.signal)
    } catch (error) {
      if (error instanceof JsonRpcResponseError) {
        // Native 0.153.4, commit 3d2ee51ca2d5db578f328aa75e20aa22c0197c9a:
        // thread_processor::{read_thread_view, thread_store_resume_read_error}.
        // Match before sanitizing; -32600 is also used for unrelated definite rejections.
        const threadId = isObject(params) ? params.threadId : undefined
        if (this.fixedRuntime && error.code === -32600 && error.data === undefined && typeof threadId === 'string' && threadId.length === 36
          && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(threadId)
          && ((method === 'thread/read' && error.message === `thread not loaded: ${threadId}`)
            || (method === 'thread/resume' && error.message === `no rollout found for thread id ${threadId}`))) {
          fail('THREAD_NOT_FOUND', 'The original Codex thread is unavailable. Its mapping has been retained.', method === 'thread/read' ? 'thread.read' : 'thread.resume')
        }
        throw new JsonRpcResponseError(error.code, 'Codex rejected the request')
      }
      if (acknowledgement.signal.aborted) throw acknowledgement.signal.reason
      throw new Error('DELIVERY_UNKNOWN: RPC transport failure')
    } finally {
      clearTimeout(timer)
      this.lifetime.signal.removeEventListener('abort', abort)
    }
  }

  private transportRequired(): JsonRpcLineTransport {
    if (this.disposing || this.lifetime.signal.aborted) throw new Error('PROCESS_EXITED: connection closed')
    if (!this.transport) throw new Error('RUNTIME_UNAVAILABLE: missing protocol streams')
    return this.transport
  }

  async startThread(cwd: string, model?: string): Promise<NormalizedThread> {
    const params: ThreadStartParams = { cwd, ephemeral: false, sandbox: this.options.sandbox ?? 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'user', ...(model === undefined ? {} : { model }), ...this.launchConfig() }
    return this.threadReceipt(await this.request('thread/start', params), cwd)
  }

  // A resumed thread can retain its previous model when the override is omitted.
  // Resolve an explicit "inherit CLI" against the current workspace configuration.
  private async cliModel(cwd: string): Promise<string> {
    const config = protocolObject(protocolObject(await this.request('config/read', { cwd })).config)
    if (typeof config.model === 'string' && config.model) return config.model
    const seen = new Set<string>()
    let cursor: string | undefined
    do {
      const page = protocolObject(await this.request('model/list', { cursor, includeHidden: true }))
      if (!Array.isArray(page.data)) break
      const found = page.data.find(m => isObject(m) && m.isDefault === true)
      if (found && typeof found.model === 'string') return found.model
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined
      if (cursor && seen.has(cursor)) break
      if (cursor) seen.add(cursor)
    } while (cursor)
    throw new Error('RUNTIME_UNAVAILABLE: Codex CLI did not report a default model.')
  }

  async resumeThread(threadId: string, cwd: string, selected?: string | null): Promise<NormalizedThread> {
    const model = selected === null ? await this.cliModel(cwd) : selected
    const params: ThreadResumeParams = { threadId, cwd, sandbox: this.options.sandbox ?? 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'user', ...(model === undefined ? {} : { model }), ...this.launchConfig() }
    return this.threadReceipt(await this.request('thread/resume', params), cwd, threadId)
  }

  private launchConfig(): Pick<ThreadStartParams, 'config'> {
    const config: NonNullable<ThreadStartParams['config']> = {}
    if (this.options.reasoningEffort) config.model_reasoning_effort = this.options.reasoningEffort
    if (this.options.sandbox) {
      config['sandbox_workspace_write.network_access'] = false
      config['sandbox_workspace_write.writable_roots'] = []
      config['sandbox_workspace_write.exclude_slash_tmp'] = true
      config['sandbox_workspace_write.exclude_tmpdir_env_var'] = true
    }
    return Object.keys(config).length ? { config } : {}
  }

  private threadReceipt(value: unknown, cwd: string, threadId?: string): NormalizedThread {
    const response = protocolObject(value)
    const sandbox = protocolObject(response.sandbox)
    if (response.approvalPolicy !== 'on-request' || response.approvalsReviewer !== 'user' || sandbox.type !== (this.options.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite') || response.cwd !== cwd || (this.options.sandbox && sandbox.networkAccess !== false)) {
      throw new Error('PROTOCOL_UNSUPPORTED: thread permission receipt mismatch')
    }
    const thread = normalizeThread(response.thread)
    if (thread.ephemeral || thread.cwd !== cwd || (threadId !== undefined && thread.id !== threadId)) throw new Error('PROTOCOL_UNSUPPORTED: thread identity receipt mismatch')
    if (typeof response.model !== 'string') throw new Error('PROTOCOL_UNSUPPORTED: invalid effective model')
    thread.model = response.model
    return thread
  }

  async readThread(threadId: string): Promise<NormalizedThread> {
    const params: ThreadReadParams = { threadId, includeTurns: true }
    const response = protocolObject(await this.request('thread/read', params))
    const thread = normalizeThread(response.thread)
    if (thread.id !== threadId) throw new Error('PROTOCOL_UNSUPPORTED: thread read identity mismatch')
    return thread
  }

  async startTurn(threadId: string, text: string, overrides?: Pick<TurnStartParams, 'model' | 'effort' | 'approvalPolicy'> & { readOnly?: boolean }) {
    const effort = overrides ? overrides.effort : this.options.reasoningEffort
    const params: TurnStartParams = {
      threadId, input: [{ type: 'text', text, text_elements: [] }],
      ...(overrides?.readOnly === undefined ? {} : { sandboxPolicy: overrides.readOnly || this.options.sandbox !== 'workspace-write'
        ? { type: 'readOnly' as const, networkAccess: false }
        : { type: 'workspaceWrite' as const, writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true } }),
      ...(overrides?.approvalPolicy === undefined ? {} : { approvalPolicy: overrides.readOnly ? 'never' : overrides.approvalPolicy, approvalsReviewer: 'user' }),
      ...(overrides?.model ? { model: overrides.model } : {}),
      ...(effort ? { effort } : {}),
    }
    const response = protocolObject(await this.request('turn/start', params))
    return normalizeTurn(response.turn)
  }

  async steer(threadId: string, turnId: string, text: string): Promise<{ turnId: string }> {
    const params: TurnSteerParams = { threadId, expectedTurnId: turnId, input: [{ type: 'text', text, text_elements: [] }] }
    const response = protocolObject(await this.request('turn/steer', params))
    if (response.turnId !== turnId) throw new Error('PROTOCOL_UNSUPPORTED: steer target receipt mismatch')
    return { turnId }
  }

  async interrupt(threadId: string, turnId: string): Promise<void> {
    const params: TurnInterruptParams = { threadId, turnId }
    protocolObject(await this.request('turn/interrupt', params))
  }

  private async handleServerRequest(method: string, params: unknown): Promise<unknown> {
    this.transportRequired()
    const kind = serverRequestKind(method)
    if (kind === 'denyPermissions') {
      const response: PermissionsRequestApprovalResponse = { permissions: {}, scope: 'turn' }
      return response
    }
    if (kind === 'cancelElicitation') {
      const response: McpServerElicitationRequestResponse = { action: 'cancel', content: null, _meta: null }
      return response
    }
    if (kind === 'unsupported') throw new Error('PROTOCOL_UNSUPPORTED: server request unsupported')
    const approval = protocolObject(params)
    protocolString(approval.threadId)
    protocolString(approval.turnId)
    protocolString(approval.itemId)
    const response = this.callOwned(() => this.callbacks.onServerRequest(method, approval, randomUUID()))
    try {
      return kind === 'question' ? await response : normalizeApprovalResponse(method, approval, await response)
    } catch { throw new Error('APPROVAL_EXPIRED: server request unavailable') }
  }

  /** The race observes late callback rejection and removes its abort listener when either side settles. */
  private callOwned<T>(callback: () => T | Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => reject(new Error('PROCESS_EXITED: callback expired'))
      if (this.lifetime.signal.aborted) { onAbort(); return }
      this.lifetime.signal.addEventListener('abort', onAbort, { once: true })
      Promise.resolve().then(() => {
        if (this.lifetime.signal.aborted) throw new Error('PROCESS_EXITED: callback expired')
        return callback()
      }).then(
        value => { this.lifetime.signal.removeEventListener('abort', onAbort); resolve(value) },
        error => { this.lifetime.signal.removeEventListener('abort', onAbort); reject(error) },
      ).catch(() => { this.cleanupErrors.push('callback observer failed') })
    })
  }

  private observe(promise: Promise<unknown>, failure: string): void {
    const observed = promise.then(() => {}, () => {
      if (!this.disposing && !this.lifetime.signal.aborted) {
        this.cleanupErrors.push(failure)
        this.onStreamError()
      }
    })
    this.owned.add(observed)
    observed.then(() => this.owned.delete(observed)).catch(() => { this.cleanupErrors.push('callback settlement failed') })
  }

  private readonly onStreamEnd = (): void => { this.onAbort() }
  private readonly onStreamError = (): void => {
    this.cleanupErrors.push('protocol stream failed')
    this.expire()
    try { this.handle.terminate() } catch { this.cleanupErrors.push('managed termination failed') }
  }
  private readonly onAbort = (): void => {
    this.expire()
    try { this.handle.terminate() } catch { this.cleanupErrors.push('managed termination failed') }
  }
  private expire(): void {
    this.lifetime.abort(new Error('PROCESS_EXITED: connection closed'))
    this.transport?.close()
  }
  private async processExited(): Promise<void> {
    this.expire()
    if (!this.exited) {
      this.exited = true
      await this.callbacks.onExit()
    }
  }

  dispose(): Promise<void> {
    this.disposal ??= this.disposeOwned()
    return this.disposal
  }
  private async disposeOwned(): Promise<void> {
    this.disposing = true
    this.expire()
    this.options.signal.removeEventListener('abort', this.onAbort)
    try { this.handle.terminate() } catch { this.cleanupErrors.push('managed termination failed') }
    try {
      if (!await this.handle.waitForExit()) this.cleanupErrors.push('managed range remains live')
    } catch { this.cleanupErrors.push('managed exit observation failed') }
    await this.doneObserved
    await Promise.all(this.owned)
    this.handle.stdin?.off('error', this.onStreamError)
    this.handle.stdout?.off('error', this.onStreamError)
    this.handle.stdout?.off('end', this.onStreamEnd)
    this.handle.stderr?.off('error', this.onStreamError)
    if (this.cleanupErrors.length > 0) throw new Error(`Codex cleanup failed: ${[...new Set(this.cleanupErrors)].join('; ')}`)
  }
}
