import type { MessageKey, Translate } from './locale.ts'
import { questions } from '../approvals/questions.ts'
import type { Context } from '@deepseek-ai/cordis'
import React from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { advanceSequence, isCurrentApproval, mergeEvents } from './state.tsx'
import type {} from '@deepseek-ai/dsh-api-gateway/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '../../lib/typert.remote-client.js'
import type { Wire, ApprovalRecord as DomainApproval, WireEventFrame as EventFrame, JsonValue, OutputItem as DomainOutputItem, WireOutputPage as OutputPage, StandbyEvent as DomainEvent, StandbyRecord as DomainRecord, WireStandbySnapshot as StandbySnapshot, WireWriteReceipt as WriteReceipt } from '../types.ts'
type ApprovalRecord = Wire<DomainApproval>
type OutputItem = Wire<DomainOutputItem>
type StandbyEvent = Wire<DomainEvent>
type StandbyRecord = Wire<DomainRecord>

type MainAgentId = Parameters<Context['remote']['outsidersStandby']['status']>[0]

const PAGE_SIZE = 50
const box: React.CSSProperties = { border: '1px solid var(--border-color, #8885)', borderRadius: 8, padding: 12 }
const row: React.CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }
const textStyle: React.CSSProperties = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: '8px 0', maxHeight: 320, overflow: 'auto' }
const field: React.CSSProperties = { width: '100%', boxSizing: 'border-box', padding: 8, color: 'inherit', background: 'transparent', border: '1px solid #8888', borderRadius: 6 }


export function failureText(error: unknown, t: Translate): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
    return `${error.code}${message ? `: ${message}` : ''}`
  }
  return t('Connection failed. Refresh to inspect the saved state.')
}
export function valueOf<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw result.error
  return result.value
}
export function ambiguous(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error) || typeof error.code !== 'string') return true
  return ['gateway/internal', 'gateway/cancelled', 'codexStandby/DELIVERY_UNKNOWN', 'connection/disconnected', 'connection/closed'].includes(error.code) || error.code.startsWith('connection/')
}
export function stateLabel(state: string, t: Translate): string {
  const labels: Record<string, MessageKey> = {
    idle: 'Idle', queued: 'Queued', starting: 'Connecting', running: 'Working',
    waiting_approval: 'Waiting for approval', waiting_input: 'Waiting for input', stopping: 'Stopping',
    paused: 'Paused', recovery_required: 'Needs review', unavailable: 'Unavailable',
    active: 'Active', archived: 'Archived', completed: 'Completed', failed: 'Failed',
    interrupted: 'Interrupted', dispatch_prepared: 'Submitting', submitted: 'Submitted',
    steered: 'Supplement accepted', cancelled: 'Cancelled', delivery_unknown: 'Delivery needs review',
  }
  const label = labels[state]
  return label ? t(label) : state
}
function decisionLabel(decision: JsonValue, t: Translate): string {
  if (typeof decision === 'string') {
    const labels: Record<string, MessageKey> = {
      accept: 'Allow once', acceptForSession: 'Allow for this session',
      decline: 'Reject', cancel: 'Cancel turn',
    }
    const label = labels[decision]
    return label ? t(label) : decision
  }
  if (typeof decision === 'object' && decision !== null && !Array.isArray(decision)) {
    if ('acceptWithExecpolicyAmendment' in decision) return `${t('Allow and apply command rule')} · ${t('Shared Codex configuration')} · ${JSON.stringify(decision.acceptWithExecpolicyAmendment)}`
    if ('applyNetworkPolicyAmendment' in decision) return `${t('Apply network policy')} · ${t('Shared Codex configuration')} · ${JSON.stringify(decision.applyNetworkPolicyAmendment)}`
  }
  return `${t('Choose offered decision')} · ${JSON.stringify(decision)}`
}
export function ApprovalDetails({ approval, t, disabled, onChoose }: {
  approval: ApprovalRecord; t: Translate; disabled: boolean; onChoose(decision: JsonValue): void
}) {
  const offered = approval.offeredDecisions ?? approval.availableDecisions
  return <><strong>{approval.kind === 'command' ? t('Command approval') : t('File change approval')}</strong>
    <pre style={textStyle}>{JSON.stringify(approval.scope, null, 2)}</pre>
    <div style={row}>{offered.map((decision, index) => {
      const available = approval.availableDecisions.some(value => JSON.stringify(value) === JSON.stringify(decision))
      return <button type="button" key={index} disabled={disabled || !available} onClick={() => onChoose(decision)}>
        {decisionLabel(decision, t)}{available ? '' : ' · ' + t('Outside current permission')}
      </button>
    })}</div>
  </>
}

function eventLabel(kind: string, t: Translate): string {
  const labels: Record<string, MessageKey> = {
    'message.accepted': 'Message accepted', 'message.delivery': 'Message delivery', 'agent.state': 'Standby status',
    'assistant.delta': 'Assistant output', 'assistant.completed': 'Assistant finished',
    'command.started': 'Command started', 'command.output': 'Command output', 'command.completed': 'Command finished',
    'tool.activity': 'Tool activity', 'file.changed': 'File changed', 'approval.pending': 'Approval requested', 'approval.resolved': 'Approval answered',
    'turn.terminal': 'Turn ended', 'turn.error': 'Codex error', 'turn.usage': 'Codex token usage', 'recovery.required': 'Review required', 'output.truncated': 'Output truncated',
    'agent.renamed': 'Name changed', 'agent.lifecycle': 'Archive status changed', 'result.claimed': 'Result claimed',
  }
  const label = labels[kind]
  return label ? t(label) : t('Activity')
}


/** Read the Desktop selection without retaining or opening another session. */
interface WriteOperation { key: string; requestId: string; run: (requestId: string) => Promise<RemoteResult<WriteReceipt>> }
interface WriteState { busy: boolean; error: { cause: unknown } | null; unknown: boolean; receipt: WriteReceipt | null }
/** A manual retry keeps the original operation and request id. Never retry writes in an effect. */
function useWrite(refreshed: () => void) {
  const [state, setState] = React.useState<WriteState>({ busy: false, error: null, unknown: false, receipt: null })
  const pending = React.useRef<WriteOperation | null>(null)
  const mounted = React.useRef(true)
  const busy = React.useRef(false)
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const execute = React.useCallback(async (operation: WriteOperation): Promise<WriteReceipt | null> => {
    if (busy.current) return null
    pending.current = operation
    busy.current = true
    setState({ busy: true, error: null, unknown: false, receipt: null })
    try {
      const receipt = valueOf(await operation.run(operation.requestId))
      if (!mounted.current) return null
      setState({ busy: false, error: null, unknown: receipt.deliveryState === 'delivery_unknown', receipt })
      if (receipt.deliveryState !== 'delivery_unknown') pending.current = null
      refreshed()
      return receipt
    } catch (error) {
      if (mounted.current) setState({ busy: false, error: { cause: error }, unknown: ambiguous(error), receipt: null })
      return null
    } finally { busy.current = false }
  }, [refreshed])
  const start = React.useCallback((key: string, run: WriteOperation['run']) => {
    const old = pending.current
    return execute(old?.key === key ? old : { key, requestId: crypto.randomUUID(), run })
  }, [execute])
  const retry = React.useCallback(() => pending.current ? execute(pending.current) : Promise.resolve(null), [execute])
  const reset = React.useCallback(() => { if (!busy.current) { pending.current = null; setState({ busy: false, error: null, unknown: false, receipt: null }) } }, [])
  return { state, start, retry, reset, requestId: pending.current?.requestId }
}
function WriteFeedback({ write, t }: { write: ReturnType<typeof useWrite>; t: Translate }) {
  return <div aria-live="polite">
    {write.state.busy && <p>{t('Saving request…')}</p>}
    {write.state.receipt && <p>{t('Request accepted')} · {stateLabel(write.state.receipt.deliveryState, t)} </p>}
    {write.state.error && <p role="alert">{failureText(write.state.error.cause, t)}</p>}
    {write.state.unknown && <p>{t('Confirmation was lost. The request may already be saved. Inspect the state before deciding to retry.')}</p>}
    {(write.state.error || write.state.unknown) && <><small>{t('Request')}: {write.requestId ?? write.state.receipt?.requestId}</small><br /><button disabled={write.state.busy} onClick={() => { void write.retry() }}>{t('Retry original request')}</button></>}
  </div>
}

export function StandbyDetail({ ctx, mainId, standbyId, t, language = 'en', onChanged, carrierEnded }: { ctx: Context; mainId: MainAgentId; standbyId: string; language?: string; t: Translate; onChanged: () => void; carrierEnded: () => Error }) {
  const dates = React.useMemo(() => new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'medium' }), [language])
  const localTime = (at: string) => dates.format(new Date(at))
  // Cordis traces nested services with a fresh proxy on each property read.
  const api = React.useMemo(() => ctx.remote.outsidersStandby, [ctx])
  const [snapshot, setSnapshot] = React.useState<StandbySnapshot | null>(null)
  const [events, setEvents] = React.useState<StandbyEvent[]>([])
  const [eventCursor, setEventCursor] = React.useState<string | null>(null)
  const [historyWindow, setHistoryWindow] = React.useState<StandbyEvent[] | null>(null)
  const outputPaged = React.useRef(false)
  const [output, setOutput] = React.useState<OutputPage | null>(null)
  const [turnId, setTurnId] = React.useState<string | undefined>()
  const [loading, setLoading] = React.useState(true)
  const [pageBusy, setPageBusy] = React.useState(false)
  const [error, setError] = React.useState<{ cause: unknown } | null>(null)
  const [connection, setConnection] = React.useState<'connecting' | 'live' | 'reconnecting' | 'offline'>('connecting')
  const [lastUpdate, setLastUpdate] = React.useState<string | null>(null)
  const [follow, setFollow] = React.useState(true)
  const [message, setMessage] = React.useState('')
  const [deliveryMode, setDeliveryMode] = React.useState<'queue' | 'steer'>('queue')
  const [resumeQueue, setResumeQueue] = React.useState(false)
  const [rename, setRename] = React.useState('')
  const [acknowledged, setAcknowledged] = React.useState<Set<string>>(new Set())
  const [pendingReplies, setPendingReplies] = React.useState<Set<string>>(new Set())
  const [revision, refresh] = React.useReducer(value => value + 1, 0)
  const [streamRevision, restartStream] = React.useReducer(value => value + 1, 0)
  const changed = React.useCallback(() => { refresh(); onChanged() }, [onChanged])
  const send = useWrite(changed)
  React.useEffect(() => {
    if (send.state.receipt?.accepted && send.state.receipt.deliveryState !== 'delivery_unknown') setMessage('')
  }, [send.state.receipt])
  const control = useWrite(changed)
  const seq = React.useRef(0)
  const historyInitialized = React.useRef(false)
  const alive = React.useRef(true)
  const readEpoch = React.useRef(0)
  const scroller = React.useRef<HTMLDivElement>(null)
  const outputEpoch = React.useRef(0)
  const current = React.useRef<StandbySnapshot | null>(null)
  current.current = snapshot
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; readEpoch.current++ } }, [])
  React.useEffect(() => {
    const token = ++readEpoch.current
    let disposed = false
    let reading = false
    const read = async () => {
      if (reading) return
      reading = true
      try {
        const next = valueOf(await api.status(mainId, standbyId))
        if (!disposed && token === readEpoch.current) {
          // Keep one authoritative snapshot; pruning pending entries would hide recovery or queue obligations.
          setSnapshot(old => old && old.record.revision > next.record.revision ? old : next)
          setLastUpdate(new Date().toISOString()); setError(null)
        }
      } catch (failure) { if (!disposed && token === readEpoch.current) setError({ cause: failure }) }
      finally { reading = false; if (!disposed && token === readEpoch.current) setLoading(false) }
    }
    void read()
    const timer = setInterval(() => { void read() }, 1500)
    return () => { disposed = true; clearInterval(timer) }
  }, [api, mainId, standbyId, revision, t])
  React.useEffect(() => {
    let disposed = false
    const token = ++outputEpoch.current
    outputPaged.current = false
    let reading = false
    const load = async () => {
      if (reading || outputPaged.current) return
      reading = true
      try {
        const page = valueOf(await api.output(mainId, standbyId, turnId ?? current.current?.record.activeTurnId ?? undefined, undefined, PAGE_SIZE))
        if (!disposed && token === outputEpoch.current && !outputPaged.current) setOutput(page)
      } catch (failure) { if (!disposed && token === outputEpoch.current) setError({ cause: failure }) }
      finally { reading = false }
    }
    void load()
    const timer = setInterval(() => { void load() }, 2000)
    return () => { disposed = true; clearInterval(timer) }
  }, [api, mainId, standbyId, turnId, revision, t])
  React.useEffect(() => {
    let disposed = false
    let flush: ReturnType<typeof setTimeout> | undefined
    let buffered: StandbyEvent[] = []
    const push = () => {
      flush = undefined
      if (disposed) return
      const incoming = buffered; buffered = []
      setEvents(old => mergeEvents(old, incoming, standbyId))
      setLastUpdate(new Date().toISOString())
    }
    const stream = ctx.remote.$stream<EventFrame>({
      name: 'codex-standby-panel',
      open: signal => api.watch(mainId, standbyId, seq.current, signal),
      ended: carrierEnded,
      carrierFailed: () => { if (!disposed) setConnection('reconnecting') },
    })
    const run = async () => {
      try {
        // Page reads never advance the stream cursor: watch independently replays from seq.
        const page = valueOf(await api.events(mainId, standbyId, undefined, PAGE_SIZE))
        if (disposed) return
        setEvents(old => mergeEvents(old, page.events, standbyId))
        if (!historyInitialized.current) { setEventCursor(page.nextCursor); historyInitialized.current = true }
        for await (const item of stream) {
          if (disposed || item.signal.aborted) continue
          const frame = item.value
          if (frame.kind === 'ready') {
            if (frame.agentId !== standbyId || frame.highWater < seq.current) throw new Error('Standby stream cursor requires review')
            item.accept(); setConnection('live'); continue
          }
          const event = frame.event
          if (event.agentId !== standbyId || event.seq <= seq.current) continue
          if (event.seq !== seq.current + 1) throw new Error('Standby event history has a gap; refresh to inspect saved history')
          seq.current = advanceSequence(seq.current, frame, standbyId)
          // Historical generations stay in history. Snapshot and pending controls use current generation.
          buffered.push(event)
          if (flush === undefined) flush = setTimeout(push, 100)
        }
      } catch (failure) { if (!disposed) { setConnection('offline'); setError({ cause: failure }) } }
    }
    void run()
    return () => { disposed = true; if (flush !== undefined) clearTimeout(flush); void stream.dispose().catch(failure => { if (alive.current) setError({ cause: failure }) }) }
  }, [api, ctx, mainId, standbyId, t, streamRevision, carrierEnded])
  React.useEffect(() => {
    if (follow && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [events, output, follow])
  const moreEvents = async () => {
    if (!eventCursor) return
    setPageBusy(true)
    try {
      const page = valueOf(await api.events(mainId, standbyId, eventCursor, PAGE_SIZE))
      if (!alive.current) return
      // A page is displayed as its own bounded window, allowing old history inspection.
      setHistoryWindow(page.events); setEventCursor(page.nextCursor); setFollow(false)
    } catch (failure) { if (alive.current) setError({ cause: failure }) }
    finally { if (alive.current) setPageBusy(false) }
  }
  const moreOutput = async () => {
    if (!output?.nextCursor) return
    outputPaged.current = true
    const token = outputEpoch.current
    setPageBusy(true)
    try {
      const page = valueOf(await api.output(mainId, standbyId, output.turnId ?? undefined, output.nextCursor, PAGE_SIZE))
      if (alive.current && token === outputEpoch.current) { setOutput(page); setFollow(false) }
    } catch (failure) { if (alive.current && token === outputEpoch.current) setError({ cause: failure }) }
    finally { if (alive.current) setPageBusy(false) }
  }
  if (!snapshot) return <div style={box}>{loading && <p role="status">{t('Loading standby…')}</p>}{error && <p role="alert">{failureText(error.cause, t)}</p>}<button onClick={changed}>{t('Refresh')}</button></div>
  const record = snapshot.record
  const readOnly = record.lifecycle === 'archived' || record.parentFrozen
  const active = !!record.activeTurnId || ['starting', 'running', 'waiting_approval', 'waiting_input', 'stopping'].includes(record.execution)
  const unknown = snapshot.messages.filter(entry => entry.state === 'delivery_unknown')
  const queue = snapshot.messages.filter(entry => entry.state === 'queued')
  const approvals = snapshot.approvals.filter(approval => isCurrentApproval(approval, record))
  const runControl = (key: string, run: WriteOperation['run']) => { if (!control.state.unknown) void control.start(key, run) }
  return <main style={{ height: "100%", display: "flex", flexDirection: "column", minWidth: 0, overflow: "hidden" }}>
    <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 12 }}>
    <header><small>{t('Backend: Codex')}</small><h2>{record.name}</h2><div style={row}><span>{stateLabel(record.lifecycle, t)}</span><strong>{stateLabel(record.execution, t)}</strong>{record.lastOutcome && <span>{t('Last turn')}: {stateLabel(record.lastOutcome.status, t)}</span>}</div>
      <details><summary>{t('Thread details')}</summary><p>{t('Workspace')}: <code>{record.cwdRealpath}</code><br />{t('Model')}: {record.actualModel ?? t('Unknown')} · {record.sandbox === 'read-only' ? t('Read-only sandbox') : t('Workspace write sandbox · approval on request')}</p>
      <p>{connection === 'live' ? t('Live updates') : connection === 'reconnecting' ? t('Reconnecting; showing saved activity') : connection === 'offline' ? t('Disconnected; showing saved activity') : t('Connecting to live updates')}{lastUpdate && <> · {t('Updated')} {localTime(lastUpdate)}</>}</p>

      </details>
      {record.diagnosticCode && <p role="alert">{record.diagnosticCode}{record.diagnosticCode === 'RUNTIME_UNAVAILABLE' && <><br />{t('Install local Codex with npm install -g @openai/codex, then run codex login and configure an eligible subscription or native API authentication. If installed, check codexExecutable and optional update settings, then reload the plugin and reconcile to retry.')}</>}{record.diagnosticCode === 'AUTH_REQUIRED' && <><br />{t('Run codex login and check your eligible subscription or native API authentication before resuming.')}</>}</p>}{snapshot.waitingReason && <p>{snapshot.waitingReason === 'queue_paused' ? t('Queue is paused; explicitly resume to continue.') : snapshot.waitingReason === 'process_capacity' ? t('Waiting for available execution capacity.') : t('Waiting for this workspace to be available.')}</p>}
      {error && <p role="alert">{failureText(error.cause, t)}</p>}
    </header>
    <fieldset disabled={control.state.busy || control.state.unknown} style={{ border: 0, padding: 0 }}><div style={row}>
      <button onClick={() => { changed(); if (connection === 'offline') restartStream() }}>{t('Refresh state')}</button>
      <button disabled={readOnly || (control.state.busy || control.state.unknown) || record.execution === 'stopping'} onClick={() => runControl('stop', id => api.stop(mainId, standbyId, id))}>{record.execution === 'stopping' ? t('Stopping…') : t('Stop and pause queue')}</button>
      <button disabled={readOnly || (control.state.busy || control.state.unknown) || record.execution === 'recovery_required'} onClick={() => runControl(`queue:${record.queuePaused}`, id => api.queue(mainId, standbyId, id, record.queuePaused ? 'resume' : 'pause', undefined))}>{record.queuePaused ? t('Resume queue') : t('Pause queue')}</button>
      {record.lifecycle === 'archived'
        ? <Button type="button" disabled={record.parentFrozen} onClick={() => runControl('restore', id => api.restore(mainId, standbyId, id))}>{t('Restore standby')}</Button>
        : <Button type="button" variant="outline" disabled={record.parentFrozen || !!unknown.length || record.execution === 'recovery_required'} onClick={() => {
          if (active && !window.confirm(t('Stop this turn and archive the standby? The queue and history are kept.'))) return
          runControl('archive', id => api.archive(mainId, standbyId, id, active))
        }}>{t('Archive')}</Button>}
    </div></fieldset>
    {control.state.unknown && <button onClick={changed}>{t('Inspect current state')}</button>}
    <details><summary>{t('Rename')}</summary><form style={{ ...row, marginTop: 12 }} onSubmit={event => { event.preventDefault(); runControl(`rename:${rename}`, id => api.rename(mainId, standbyId, id, rename)) }}><label>{t('New name')} <input value={rename} disabled={readOnly || (control.state.busy || control.state.unknown)} onChange={event => setRename(event.target.value)} /></label><button disabled={readOnly || !rename.trim() || (control.state.busy || control.state.unknown)}>{t('Rename')}</button></form></details>
    <WriteFeedback write={control} t={t} />
    {snapshot.notifications.some(notice => !notice.report || notice.report.route === 'budget') && <section style={box}><h3>{t('Notifications · unclaimed results')}</h3>{snapshot.notifications.filter(notice => !notice.report || notice.report.route === 'budget').map(notice => <div key={notice.completionId} style={row}><span>{localTime(notice.createdAt)} · {stateLabel(snapshot.outcomes.find(outcome => outcome.turnId === notice.turnId)?.status ?? 'completed', t)}</span><button onClick={() => setTurnId(notice.turnId)}>{t('View result')}</button>{notice.report?.route === 'budget' && <small>{t('Wake budget reached')}</small>}<button disabled={(control.state.busy || control.state.unknown) || readOnly} onClick={() => runControl(`claim:${notice.completionId}`, id => api.claim(mainId, standbyId, id, notice.completionId))}>{t('Claim result')}</button></div>)}</section>}
    {approvals.filter(a => a.kind === 'question').map(a => <QuestionForm key={a.approvalId} scope={a.scope} t={t}
      disabled={readOnly || control.state.busy || a.state !== 'pending'}
      submit={answer => runControl('answer:' + a.approvalId + JSON.stringify(answer), id => api.approve(mainId, standbyId, id, a.approvalId, answer))} />)}
    {approvals.some(a => a.kind !== 'question') && <section style={box}><h3>{t('Approval required')}</h3>{approvals.filter(a => a.kind !== 'question').map(approval => <div key={approval.approvalId}><ApprovalDetails approval={approval} t={t} disabled={readOnly || control.state.busy || control.state.unknown || pendingReplies.has(approval.approvalId)} onChoose={decision => {
      const latest = current.current
      if (!latest || !isCurrentApproval(approval, latest.record)) return
      setPendingReplies(old => new Set(old).add(approval.approvalId))
      void control.start(`approval:${approval.approvalId}:${JSON.stringify(decision)}`, id => api.approve(mainId, standbyId, id, approval.approvalId, decision))
    }} />{pendingReplies.has(approval.approvalId) && <p>{t('Reply pending confirmation. Refresh to inspect its status.')}</p>}</div>)}</section>}
    {unknown.length > 0 && <section style={box}><h3>{t('Delivery needs review')}</h3>{unknown.map(entry => <div key={entry.messageId}><pre style={textStyle}>{entry.text}</pre><small>{entry.messageId}</small><div style={row}><button disabled={readOnly || (control.state.busy || control.state.unknown)} onClick={() => runControl(`inspect:${entry.messageId}`, id => api.reconcile(mainId, standbyId, id, 'inspect', entry.messageId))}>{t('Inspect saved evidence')}</button><button onClick={() => setAcknowledged(old => new Set(old).add(entry.messageId))}>{t('Mark reviewed in this panel')}</button><button disabled={readOnly || (control.state.busy || control.state.unknown) || !acknowledged.has(entry.messageId)} onClick={() => runControl(`acknowledge:${entry.messageId}`, id => api.reconcile(mainId, standbyId, id, 'acknowledge', entry.messageId))}>{t('Acknowledge uncertainty and unlock queue')}</button><button disabled={readOnly || (control.state.busy || control.state.unknown) || !acknowledged.has(entry.messageId)} onClick={() => runControl(`resend:${entry.messageId}`, id => api.reconcile(mainId, standbyId, id, 'resend', entry.messageId))}>{t('Resend as new request (may repeat effects)')}</button></div></div>)}</section>}
    <section><h3>{t('Messages and queue')}</h3>{snapshot.messages.filter((entry, index, entries) => index >= entries.length - 100 || ['queued', 'delivery_unknown', 'dispatch_prepared'].includes(entry.state)).map(entry => <article key={entry.messageId} style={{ ...box, marginBottom: 8 }}><div style={row}><strong>{entry.source === 'human' ? t('You') : t('Main agent')}</strong><span>{stateLabel(entry.state, t)} · {entry.deliveryMode === 'queue' ? t('Next turn') : t('Immediate supplement')}</span><small>{localTime(entry.createdAt)}</small></div><pre style={textStyle}>{entry.text}</pre>{entry.state === 'queued' && <button disabled={readOnly || (control.state.busy || control.state.unknown)} onClick={() => runControl(`cancel:${entry.messageId}`, id => api.queue(mainId, standbyId, id, 'cancel', entry.messageId))}>{t('Cancel queued message')}</button>}</article>)}{snapshot.messages.length > 100 && <p>{t('Showing the latest 100 messages and all pending messages. Older activity is available in history.')}</p>}</section>
    <section><div style={row}><h3>{t('Output and activity')}</h3><label><input type="checkbox" checked={follow} onChange={event => setFollow(event.target.checked)} /> {t('Follow latest')}</label><select aria-label={t('Choose turn')} value={turnId ?? ''} onChange={event => setTurnId(event.target.value || undefined)}><option value="">{t('Latest result')}</option>{record.activeTurnId && <option value={record.activeTurnId}>{t('Current turn')}</option>}{snapshot.outcomes.slice(-100).reverse().map(outcome => <option key={outcome.turnId} value={outcome.turnId}>{localTime(outcome.completedAt)} · {stateLabel(outcome.status, t)}</option>)}</select></div>
      <div ref={scroller} style={{ maxHeight: 620, overflowY: 'auto' }} onScroll={() => { const node = scroller.current; if (node && node.scrollHeight - node.scrollTop - node.clientHeight > 80) setFollow(false) }}>
        {output && <><p>{output.partial ? t('Partial output') : t('Turn output · model report')}{output.errorCode && ` · ${output.errorCode}`}</p>{output.errorCode === 'MODEL_UNAVAILABLE' && <p role="alert">{t('Choose a model available to your Codex account in Settings, then resume the queue or send a new message.')}</p>}<pre style={textStyle}>{output.text}</pre>{output.items.map(item => <OutputCard key={item.itemId} item={item} t={t} />)}{output.nextCursor && <button disabled={pageBusy} onClick={() => { void moreOutput() }}>{t('Next output page')}</button>}</>}
        <details><summary>{t('Activity details')}</summary><p>{t('Showing a bounded history window; expand events for details.')}</p>{(historyWindow ?? events).map(event => <details key={event.eventId} style={{ padding: '6px 0' }}><summary>{localTime(event.at)} · {eventLabel(event.kind, t)}</summary><pre style={textStyle}>{JSON.stringify(event.data, null, 2)}</pre></details>)}
        {historyWindow && <button onClick={() => { setHistoryWindow(null); setFollow(true) }}>{t('Return to live activity')}</button>}
        {eventCursor && <button disabled={pageBusy} onClick={() => { void moreEvents() }}>{t('Next history page')}</button>}</details>
      </div>
    </section>
    </div>
    <form style={{ padding: '8px 12px', borderTop: '1px solid var(--dsw-alias-border-default, #8884)' }} onSubmit={event => { event.preventDefault(); void send.start(JSON.stringify([message, deliveryMode, resumeQueue]), id => api.send(mainId, standbyId, id, message, deliveryMode, resumeQueue)).then(receipt => { if (receipt?.accepted && receipt.deliveryState !== 'delivery_unknown') setMessage('') }) }}>
      <label>{t('Message Codex')}<textarea style={field} rows={2} required value={message} disabled={readOnly || unknown.length > 0 || record.execution === 'recovery_required' || send.state.busy || send.state.unknown} onChange={event => { send.reset(); setMessage(event.target.value) }} /></label>
      <div style={row}><select aria-label={t('Delivery mode')} value={deliveryMode} disabled={readOnly || unknown.length > 0 || record.execution === 'recovery_required' || send.state.busy || send.state.unknown} onChange={event => { send.reset(); setDeliveryMode(event.target.value as 'queue' | 'steer') }}><option value="queue">{t('Next turn (default)')}</option><option value="steer">{t('Immediate supplement')}</option></select><label><input type="checkbox" checked={resumeQueue} disabled={readOnly || unknown.length > 0 || record.execution === 'recovery_required' || send.state.busy || send.state.unknown} onChange={event => { send.reset(); setResumeQueue(event.target.checked) }} /> {t('Resume paused queue')}</label><button disabled={readOnly || unknown.length > 0 || record.execution === 'recovery_required' || !message.trim() || send.state.busy || send.state.unknown}>{t('Send')}</button></div>
      {deliveryMode === 'steer' && <p>{t('Best effort at the next step boundary. It may not interrupt a running command.')}</p>}<WriteFeedback write={send} t={t} />
    </form>
  </main>
}
function OutputCard({ item, t }: { item: OutputItem; t: Translate }) {
  return <details style={box} open={item.kind === 'agentMessage'}><summary>{item.kind === 'agentMessage' ? t('Assistant') : item.kind === 'commandExecution' ? t('Command') : item.kind === 'fileChange' ? t('File change') : t('Tool activity')} · {item.completed ? t('Finished') : t('In progress')}{item.phase && ` · ${item.phase}`}</summary><pre style={textStyle}>{item.text}</pre>{item.truncated && <p>{t('Output is truncated; showing the saved excerpt.')}</p>}{item.details !== null && <pre style={textStyle}>{JSON.stringify(item.details, null, 2)}</pre>}</details>
}

function QuestionForm({ scope, t, disabled, submit }: { scope: JsonValue; t: Translate; disabled: boolean; submit: (reply: JsonValue) => void }) {
  const items = questions(scope)
  const [answers, setAnswers] = React.useState<Record<string, string>>({})
  return <form style={box} onSubmit={event => {
    event.preventDefault()
    submit({ answers: Object.fromEntries(items.map(q => [q.id, { answers: [answers[q.id]!] }])) })
  }}>
    <h3>{t('Codex has a question')}</h3>
    {items.map(q => <label key={q.id} style={{ display: 'block' }}>{q.text}
      {q.freeText ? <input style={field} required maxLength={8000} disabled={disabled} list={q.options.length ? q.id : undefined}
        value={answers[q.id] ?? ''} onChange={e => setAnswers({ ...answers, [q.id]: e.target.value })} />
        : <select required disabled={disabled} value={answers[q.id] ?? ''} onChange={e => setAnswers({ ...answers, [q.id]: e.target.value })}>
          <option value="">{t('Choose an answer')}</option>{q.options.map(o => <option key={o}>{o}</option>)}</select>}
      {q.freeText && q.options.length > 0 && <datalist id={q.id}>{q.options.map(o => <option key={o} value={o} />)}</datalist>}
    </label>)}
    <Button type="submit" disabled={disabled}>{t('Send answer')}</Button>
  </form>
}
