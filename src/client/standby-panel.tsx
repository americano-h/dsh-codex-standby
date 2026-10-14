import type { Context } from '@deepseek-ai/cordis'
import React from 'react'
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

type MainAgentId = Parameters<Context['remote']['codexStandby']['status']>[0]
type Translate = (en: string, zh: string) => string
const PAGE_SIZE = 50
const box: React.CSSProperties = { border: '1px solid var(--border-color, #8885)', borderRadius: 8, padding: 12 }
const row: React.CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }
const textStyle: React.CSSProperties = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: '8px 0', maxHeight: 320, overflow: 'auto' }
const field: React.CSSProperties = { width: '100%', boxSizing: 'border-box', padding: 8, color: 'inherit', background: 'transparent', border: '1px solid #8888', borderRadius: 6 }


function failureText(error: unknown, t: Translate): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
    return `${error.code}${message ? `: ${message}` : ''}`
  }
  return t('Connection failed. Refresh to inspect the saved state.', '连接失败。请刷新查看已保存状态。')
}
function valueOf<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw result.error
  return result.value
}
function ambiguous(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error) || typeof error.code !== 'string') return true
  return ['gateway/internal', 'gateway/cancelled', 'codexStandby/DELIVERY_UNKNOWN', 'connection/disconnected', 'connection/closed'].includes(error.code) || error.code.startsWith('connection/')
}
function stateLabel(state: string, t: Translate): string {
  const labels: Record<string, [string, string]> = {
    idle: ['Idle', '空闲'], queued: ['Queued', '排队'], starting: ['Connecting', '连接中'], running: ['Working', '工作中'],
    waiting_approval: ['Waiting for approval', '等待审批'], waiting_input: ['Waiting for input', '等待输入'], stopping: ['Stopping', '停止中'],
    paused: ['Paused', '已暂停'], recovery_required: ['Needs review', '需要核对'], unavailable: ['Unavailable', '不可用'],
    active: ['Active', '活动'], archived: ['Archived', '已归档'], completed: ['Completed', '完成'], failed: ['Failed', '失败'],
    interrupted: ['Interrupted', '中断'], dispatch_prepared: ['Submitting', '提交中'], submitted: ['Submitted', '已提交'],
    steered: ['Supplement accepted', '已注入'], cancelled: ['Cancelled', '已取消'], delivery_unknown: ['Delivery needs review', '投递待核对'],
  }
  const pair = labels[state]
  return pair ? t(...pair) : state
}
function decisionLabel(decision: JsonValue, t: Translate): string {
  if (typeof decision === 'string') {
    const labels: Record<string, [string, string]> = {
      accept: ['Allow once', '允许本次'], acceptForSession: ['Allow for this session', '允许本次会话'],
      decline: ['Reject', '拒绝'], cancel: ['Cancel turn', '取消本轮'],
    }
    const pair = labels[decision]
    return pair ? t(...pair) : decision
  }
  if (typeof decision === 'object' && decision !== null && !Array.isArray(decision)) {
    if ('acceptWithExecpolicyAmendment' in decision) return `${t('Allow and apply command rule', '允许并应用命令规则')} · ${JSON.stringify(decision.acceptWithExecpolicyAmendment)}`
    if ('applyNetworkPolicyAmendment' in decision) return `${t('Apply network policy', '应用网络策略')} · ${JSON.stringify(decision.applyNetworkPolicyAmendment)}`
  }
  return `${t('Choose offered decision', '选择提供的决定')} · ${JSON.stringify(decision)}`
}
function eventLabel(kind: string, t: Translate): string {
  const labels: Record<string, [string, string]> = {
    'message.accepted': ['Message accepted', '消息已接收'], 'message.delivery': ['Message delivery', '消息投递'], 'agent.state': ['Standby status', 'Standby 状态'],
    'assistant.delta': ['Assistant output', 'Assistant 输出'], 'assistant.completed': ['Assistant finished', 'Assistant 完成'],
    'command.started': ['Command started', '命令开始'], 'command.output': ['Command output', '命令输出'], 'command.completed': ['Command finished', '命令结束'],
    'tool.activity': ['Tool activity', '工具活动'], 'file.changed': ['File changed', '文件变更'], 'approval.pending': ['Approval requested', '请求审批'], 'approval.resolved': ['Approval answered', '审批已答复'],
    'turn.terminal': ['Turn ended', '轮次结束'], 'recovery.required': ['Review required', '需要核对'], 'output.truncated': ['Output truncated', '输出截断'],
    'agent.renamed': ['Name changed', '名称变更'], 'agent.lifecycle': ['Archive status changed', '归档状态变更'], 'result.claimed': ['Result claimed', '结果已领取'],
  }
  const pair = labels[kind]
  return pair ? t(...pair) : t('Activity', '活动')
}
function localTime(at: string): string { return new Date(at).toLocaleString() }

/** Read the Desktop selection without retaining or opening another session. */
export function StandbyPanel({ ctx, carrierEnded }: { ctx: Context; carrierEnded: () => Error }): React.ReactElement {
  const t: Translate = React.useCallback((en, zh) => typeof navigator !== 'undefined' && navigator.language.startsWith('zh') ? zh : en, [])
  const sessions = React.useSyncExternalStore(
    React.useCallback(listener => ctx.sessions.list.subscribe(listener), [ctx]),
    React.useCallback(() => ctx.sessions.list.getSnapshot(), [ctx]),
  )
  const active = Object.values(sessions.byId).filter(session => (session.retainedBy.mainView ?? 0) > 0)
  const main = active.length === 1 ? active[0] : undefined
  return <section data-testid="codex-standby-panel" style={{ height: '100%', overflow: 'auto', padding: 20, boxSizing: 'border-box', color: 'inherit' }}>
    <header style={{ ...row, justifyContent: 'space-between' }}><div><h1 style={{ margin: 0 }}>Codex standby</h1><p>{t('Persistent Codex collaboration', '持久 Codex 协作')}</p></div><button onClick={() => ctx.layout.selectPanel(null)}>{t('Back to conversation', '返回会话')}</button></header>
    {main ? <PanelBody key={main.id} ctx={ctx} mainId={main.id} parentName={main.displayTitle} t={t} carrierEnded={carrierEnded} /> : <p role="status">{t('Select one main conversation to view its standbys.', '请选择一个主会话以查看其 standby。')}</p>}
  </section>
}

interface WriteOperation { key: string; requestId: string; run: (requestId: string) => Promise<RemoteResult<WriteReceipt>> }
interface WriteState { busy: boolean; error: string | null; unknown: boolean; receipt: WriteReceipt | null }
/** A manual retry keeps the original operation and request id. Never retry writes in an effect. */
function useWrite(t: Translate, refreshed: () => void) {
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
      if (mounted.current) setState({ busy: false, error: failureText(error, t), unknown: ambiguous(error), receipt: null })
      return null
    } finally { busy.current = false }
  }, [refreshed, t])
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
    {write.state.busy && <p>{t('Saving request…', '正在保存请求…')}</p>}
    {write.state.receipt && <p>{t('Request accepted', '请求已接收')} · {stateLabel(write.state.receipt.deliveryState, t)} {write.state.receipt.messageId && <small>{write.state.receipt.messageId}</small>}</p>}
    {write.state.error && <p role="alert">{write.state.error}</p>}
    {write.state.unknown && <p>{t('Confirmation was lost. The request may already be saved. Inspect the state before deciding to retry.', '确认丢失，请求可能已经保存。请先核对状态，再决定是否重试。')}</p>}
    {(write.state.error || write.state.unknown) && <><small>{t('Request', '请求')}: {write.requestId ?? write.state.receipt?.requestId}</small><br /><button disabled={write.state.busy} onClick={() => { void write.retry() }}>{t('Retry original request', '重试原请求')}</button></>}
  </div>
}

function PanelBody({ ctx, mainId, parentName, t, carrierEnded }: { ctx: Context; mainId: MainAgentId; parentName: string; t: Translate; carrierEnded: () => Error }) {
  // Cordis traces nested services with a fresh proxy on each property read.
  const api = React.useMemo(() => ctx.remote.codexStandby, [ctx])
  const [records, setRecords] = React.useState<StandbyRecord[]>([])
  const [summaries, setSummaries] = React.useState<Record<string, { queued: number; unclaimed: number }>>({})
  const [nextCursor, setNextCursor] = React.useState<string | null>(null)
  const [selected, setSelected] = React.useState<string | null>(null)
  const [archived, setArchived] = React.useState(false)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [revision, refresh] = React.useReducer(value => value + 1, 0)
  const refreshed = React.useCallback(() => refresh(), [])
  const [name, setName] = React.useState('')
  const [prompt, setPrompt] = React.useState('')
  const create = useWrite(t, refreshed)
  React.useEffect(() => {
    if (create.state.receipt?.accepted && create.state.receipt.deliveryState !== 'delivery_unknown') {
      setSelected(create.state.receipt.agentId); setName(''); setPrompt('')
    }
  }, [create.state.receipt])
  const epoch = React.useRef(0)
  const listPaged = React.useRef(false)
  const alive = React.useRef(true)
  React.useEffect(() => { listPaged.current = false; setRecords([]); setNextCursor(null); setSelected(null) }, [archived])
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; epoch.current++ } }, [])
  React.useEffect(() => {
    const token = ++epoch.current
    let disposed = false
    let reading = false
    const read = async () => {
      if (reading) return
      reading = true
      try {
        const result = valueOf(await api.list(mainId, undefined, PAGE_SIZE, archived))
        if (disposed || token !== epoch.current) return
        setRecords(old => listPaged.current ? [...new Map([...old, ...result.records].map(record => [record.agentId, record])).values()] : result.records)
        if (!listPaged.current) setNextCursor(result.nextCursor)
        setError(null)
        setSelected(old => old && (listPaged.current || result.records.some(record => record.agentId === old)) ? old : result.records[0]?.agentId ?? null)
        const states = await Promise.all(result.records.map(async record => {
          const response = await api.status(mainId, record.agentId)
          return response.ok ? response.value : null
        }))
        if (!disposed && token === epoch.current) setSummaries(Object.fromEntries(states.filter((snapshot): snapshot is StandbySnapshot => snapshot !== null).map(snapshot => [snapshot.record.agentId, { queued: snapshot.messages.filter(message => message.state === 'queued').length, unclaimed: snapshot.notifications.filter(notice => notice.state === 'pending').length }])))
      } catch (failure) { if (!disposed && token === epoch.current) setError(failureText(failure, t)) }
      finally { reading = false; if (!disposed && token === epoch.current) setLoading(false) }
    }
    setLoading(true); void read()
    const timer = setInterval(() => { void read() }, 5000)
    return () => { disposed = true; clearInterval(timer) }
  }, [api, mainId, archived, revision, t])
  const loadMore = async () => {
    if (!nextCursor) return
    const token = epoch.current
    setLoading(true)
    try {
      const result = valueOf(await api.list(mainId, nextCursor, PAGE_SIZE, archived))
      if (!alive.current || token !== epoch.current) return
      listPaged.current = true
      setRecords(old => [...new Map([...old, ...result.records].map(record => [record.agentId, record])).values()]); setNextCursor(result.nextCursor)
    } catch (failure) { if (alive.current && token === epoch.current) setError(failureText(failure, t)) }
    finally { if (alive.current && token === epoch.current) setLoading(false) }
  }
  return <>
    <p>{t('Main conversation', '所属主会话')}: {parentName}</p>
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 24%) minmax(0, 1fr)', gap: 16 }}>
      <aside aria-label={t('Standby directory', 'Standby 列表')} style={{ minWidth: 0 }}>
        <div style={row}><label><input type="checkbox" checked={archived} onChange={event => setArchived(event.target.checked)} /> {t('Include archived', '显示归档')}</label><button onClick={refreshed}>{t('Refresh', '刷新')}</button></div>
        {loading && <p role="status">{t('Loading…', '加载中…')}</p>}{error && <p role="alert">{error}</p>}
        {!loading && !records.length && <p>{t('No standbys in this conversation yet.', '此会话还没有 standby。')}</p>}
        <ul style={{ listStyle: 'none', padding: 0 }}>{records.map(record => {
          const summary = summaries[record.agentId]
          return <li key={record.agentId} style={{ marginBottom: 8 }}><button aria-pressed={selected === record.agentId} onClick={() => setSelected(record.agentId)} style={{ ...box, width: '100%', textAlign: 'left', color: 'inherit', background: selected === record.agentId ? '#8882' : 'transparent' }}>
            <strong>{record.name}</strong><br />{stateLabel(record.lifecycle, t)} · {stateLabel(record.execution, t)}<br /><small>{localTime(record.updatedAt)}</small><br />
            {summary && <small>{t('Queued', '排队')}: {summary.queued} · {t('Unclaimed', '待领取')}: {summary.unclaimed}</small>}
          </button></li>
        })}</ul>
        {nextCursor && <button disabled={loading} onClick={() => { void loadMore() }}>{t('More standbys', '加载更多 standby')}</button>}
        <form style={box} onSubmit={event => { event.preventDefault(); void create.start(JSON.stringify([name, prompt]), requestId => api.create(mainId, requestId, name, prompt)).then(receipt => { if (receipt?.accepted) { setSelected(receipt.agentId); setName(''); setPrompt('') } }) }}>
          <h2 style={{ fontSize: 16 }}>{t('Create standby', '创建 standby')}</h2>
          <label>{t('Name', '名称')}<input style={field} required value={name} disabled={create.state.busy || create.state.unknown} onChange={event => { create.reset(); setName(event.target.value) }} /></label>
          <label>{t('Task and context', '任务与背景')}<textarea style={field} rows={5} required value={prompt} disabled={create.state.busy || create.state.unknown} onChange={event => { create.reset(); setPrompt(event.target.value) }} /></label>
          <button disabled={!name.trim() || !prompt.trim() || create.state.busy || create.state.unknown}>{t('Create and send task', '创建并发送任务')}</button><WriteFeedback write={create} t={t} />
        </form>
      </aside>
      {selected ? <StandbyDetail key={selected} ctx={ctx} mainId={mainId} standbyId={selected} t={t} onChanged={refreshed} carrierEnded={carrierEnded} /> : <div style={box}>{t('Choose a standby or create one with a name and task.', '选择 standby，或填写名称和任务创建。')}</div>}
    </div>
  </>
}

function StandbyDetail({ ctx, mainId, standbyId, t, onChanged, carrierEnded }: { ctx: Context; mainId: MainAgentId; standbyId: string; t: Translate; onChanged: () => void; carrierEnded: () => Error }) {
  // Cordis traces nested services with a fresh proxy on each property read.
  const api = React.useMemo(() => ctx.remote.codexStandby, [ctx])
  const [snapshot, setSnapshot] = React.useState<StandbySnapshot | null>(null)
  const [events, setEvents] = React.useState<StandbyEvent[]>([])
  const [eventCursor, setEventCursor] = React.useState<string | null>(null)
  const [historyWindow, setHistoryWindow] = React.useState<StandbyEvent[] | null>(null)
  const outputPaged = React.useRef(false)
  const [output, setOutput] = React.useState<OutputPage | null>(null)
  const [turnId, setTurnId] = React.useState<string | undefined>()
  const [loading, setLoading] = React.useState(true)
  const [pageBusy, setPageBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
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
  const send = useWrite(t, changed)
  React.useEffect(() => {
    if (send.state.receipt?.accepted && send.state.receipt.deliveryState !== 'delivery_unknown') setMessage('')
  }, [send.state.receipt])
  const control = useWrite(t, changed)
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
      } catch (failure) { if (!disposed && token === readEpoch.current) setError(failureText(failure, t)) }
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
      } catch (failure) { if (!disposed && token === outputEpoch.current) setError(failureText(failure, t)) }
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
      } catch (failure) { if (!disposed) { setConnection('offline'); setError(failureText(failure, t)) } }
    }
    void run()
    return () => { disposed = true; if (flush !== undefined) clearTimeout(flush); void stream.dispose().catch(failure => { if (alive.current) setError(failureText(failure, t)) }) }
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
    } catch (failure) { if (alive.current) setError(failureText(failure, t)) }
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
    } catch (failure) { if (alive.current && token === outputEpoch.current) setError(failureText(failure, t)) }
    finally { if (alive.current) setPageBusy(false) }
  }
  if (!snapshot) return <div style={box}>{loading && <p role="status">{t('Loading standby…', '加载 standby…')}</p>}{error && <p role="alert">{error}</p>}<button onClick={changed}>{t('Refresh', '刷新')}</button></div>
  const record = snapshot.record
  const readOnly = record.lifecycle === 'archived' || record.parentFrozen
  const active = !!record.activeTurnId || ['starting', 'running', 'waiting_approval', 'waiting_input', 'stopping'].includes(record.execution)
  const unknown = snapshot.messages.filter(entry => entry.state === 'delivery_unknown')
  const queue = snapshot.messages.filter(entry => entry.state === 'queued')
  const approvals = snapshot.approvals.filter(approval => isCurrentApproval(approval, record))
  const runControl = (key: string, run: WriteOperation['run']) => { if (!control.state.unknown) void control.start(key, run) }
  return <main style={{ ...box, minWidth: 0 }}>
    <header><h2>{record.name}</h2><div style={row}><span>{stateLabel(record.lifecycle, t)}</span><strong>{stateLabel(record.execution, t)}</strong>{record.lastOutcome && <span>{t('Last turn', '最近一轮')}: {stateLabel(record.lastOutcome.status, t)}</span>}</div>
      <p>{t('Workspace', '工作目录')}: <code>{record.cwdRealpath}</code><br />{t('Model', '模型')}: {record.actualModel ?? t('Unknown', '未知')} · {t('Workspace write sandbox · approval on request', '工作区写入沙箱 · 按需审批')}</p>
      <p>{connection === 'live' ? t('Live updates', '实时更新') : connection === 'reconnecting' ? t('Reconnecting; showing saved activity', '重新连接中，正在显示已保存活动') : connection === 'offline' ? t('Disconnected; showing saved activity', '连接断开，正在显示已保存活动') : t('Connecting to live updates', '正在连接实时更新')}{lastUpdate && <> · {t('Updated', '更新于')} {localTime(lastUpdate)}</>}</p>
      <p>{t('Other agents and editors may also change this shared workspace.', '其他 agent 和编辑器也可能修改此共享工作区。')}</p>
      {record.diagnosticCode && <p role="alert">{record.diagnosticCode}</p>}{snapshot.waitingReason && <p>{snapshot.waitingReason === 'queue_paused' ? t('Queue is paused; explicitly resume to continue.', '队列暂停，请明确恢复以继续。') : snapshot.waitingReason === 'process_capacity' ? t('Waiting for available execution capacity.', '等待可用执行容量。') : t('Waiting for this workspace to be available.', '等待此工作区可用。')}</p>}
      {error && <p role="alert">{error}</p>}
    </header>
    <fieldset disabled={control.state.busy || control.state.unknown} style={{ border: 0, padding: 0 }}><div style={row}>
      <button onClick={() => { changed(); if (connection === 'offline') restartStream() }}>{t('Refresh state', '刷新状态')}</button>
      <button disabled={readOnly || (control.state.busy || control.state.unknown) || record.execution === 'stopping'} onClick={() => runControl('stop', id => api.stop(mainId, standbyId, id))}>{record.execution === 'stopping' ? t('Stopping…', '停止中…') : t('Stop and pause queue', '停止并暂停队列')}</button>
      <button disabled={readOnly || (control.state.busy || control.state.unknown) || record.execution === 'recovery_required'} onClick={() => runControl(`queue:${record.queuePaused}`, id => api.queue(mainId, standbyId, id, record.queuePaused ? 'resume' : 'pause', undefined))}>{record.queuePaused ? t('Resume queue', '恢复队列') : t('Pause queue', '暂停队列')}</button>
      {record.lifecycle === 'archived' ? <button disabled={record.parentFrozen || (control.state.busy || control.state.unknown)} onClick={() => runControl('restore', id => api.restore(mainId, standbyId, id))}>{t('Restore standby', '恢复归档')}</button> : <button disabled={record.parentFrozen || (control.state.busy || control.state.unknown) || !!queue.length || !!unknown.length || record.execution === 'recovery_required'} onClick={() => active ? runControl('stop-before-archive', id => api.stop(mainId, standbyId, id)) : runControl('archive', id => api.archive(mainId, standbyId, id))}>{active ? t('Stop before archiving', '归档前先停止') : t('Archive', '归档')}</button>}
    </div></fieldset>
    {control.state.unknown && <button onClick={changed}>{t('Inspect current state', '核对当前状态')}</button>}
    {active && <p>{t('Archiving requires confirmed stop and resolved queued or uncertain messages.', '归档需要确认停止，并处置排队或投递待核对消息。')}</p>}
    <form style={{ ...row, marginTop: 12 }} onSubmit={event => { event.preventDefault(); runControl(`rename:${rename}`, id => api.rename(mainId, standbyId, id, rename)) }}><label>{t('New name', '新名称')} <input value={rename} disabled={readOnly || (control.state.busy || control.state.unknown)} onChange={event => setRename(event.target.value)} /></label><button disabled={readOnly || !rename.trim() || (control.state.busy || control.state.unknown)}>{t('Rename', '修改名称')}</button></form>
    <WriteFeedback write={control} t={t} />
    {snapshot.notifications.filter(notice => notice.state === 'pending').length > 0 && <section style={box}><h3>{t('Notifications · unclaimed results', '通知 · 待领取结果')}</h3>{snapshot.notifications.filter(notice => notice.state === 'pending').map(notice => <div key={notice.completionId} style={row}><span>{localTime(notice.createdAt)} · {stateLabel(snapshot.outcomes.find(outcome => outcome.turnId === notice.turnId)?.status ?? 'completed', t)}</span><button onClick={() => setTurnId(notice.turnId)}>{t('View result', '查看结果')}</button><button disabled={(control.state.busy || control.state.unknown) || readOnly} onClick={() => runControl(`claim:${notice.completionId}`, id => api.claim(mainId, standbyId, id, notice.completionId))}>{t('Claim result', '领取结果')}</button></div>)}</section>}
    {approvals.length > 0 && <section style={box}><h3>{t('Approval required', '需要审批')}</h3>{approvals.map(approval => <div key={approval.approvalId}><strong>{approval.kind === 'command' ? t('Command approval', '命令审批') : t('File change approval', '文件变更审批')}</strong><pre style={textStyle}>{JSON.stringify(approval.scope, null, 2)}</pre><div style={row}>{approval.availableDecisions.map((decision, index) => <button key={index} disabled={readOnly || (control.state.busy || control.state.unknown) || pendingReplies.has(approval.approvalId)} onClick={() => {
      const latest = current.current
      if (!latest || !isCurrentApproval(approval, latest.record)) return
      setPendingReplies(old => new Set(old).add(approval.approvalId))
      void control.start(`approval:${approval.approvalId}:${JSON.stringify(decision)}`, id => api.approve(mainId, standbyId, id, approval.approvalId, decision))
    }}>{decisionLabel(decision, t)}</button>)}</div>{pendingReplies.has(approval.approvalId) && <p>{t('Reply pending confirmation. Refresh to inspect its status.', '答复待确认，请刷新核对状态。')}</p>}</div>)}</section>}
    {unknown.length > 0 && <section style={box}><h3>{t('Delivery needs review', '投递待核对')}</h3>{unknown.map(entry => <div key={entry.messageId}><pre style={textStyle}>{entry.text}</pre><small>{entry.messageId}</small><div style={row}><button disabled={readOnly || (control.state.busy || control.state.unknown)} onClick={() => runControl(`inspect:${entry.messageId}`, id => api.reconcile(mainId, standbyId, id, 'inspect', entry.messageId))}>{t('Inspect saved evidence', '核对已有证据')}</button><button onClick={() => setAcknowledged(old => new Set(old).add(entry.messageId))}>{t('Mark reviewed in this panel', '在此面板标记已查看')}</button><button disabled={readOnly || (control.state.busy || control.state.unknown) || !acknowledged.has(entry.messageId)} onClick={() => runControl(`acknowledge:${entry.messageId}`, id => api.reconcile(mainId, standbyId, id, 'acknowledge', entry.messageId))}>{t('Acknowledge uncertainty and unlock queue', '确认不确定性并解除队列阻塞')}</button><button disabled={readOnly || (control.state.busy || control.state.unknown) || !acknowledged.has(entry.messageId)} onClick={() => runControl(`resend:${entry.messageId}`, id => api.reconcile(mainId, standbyId, id, 'resend', entry.messageId))}>{t('Resend as new request (may repeat effects)', '作为新请求重发（可能重复执行）')}</button></div></div>)}</section>}
    <section><h3>{t('Messages and queue', '消息与队列')}</h3>{snapshot.messages.filter((entry, index, entries) => index >= entries.length - 100 || ['queued', 'delivery_unknown', 'dispatch_prepared'].includes(entry.state)).map(entry => <article key={entry.messageId} style={{ ...box, marginBottom: 8 }}><div style={row}><strong>{entry.source === 'human' ? t('You', '用户') : t('Main agent', '主 agent')}</strong><span>{stateLabel(entry.state, t)} · {entry.deliveryMode === 'queue' ? t('Next turn', '下一轮处理') : t('Immediate supplement', '立即补充')}</span><small>{localTime(entry.createdAt)}</small></div><pre style={textStyle}>{entry.text}</pre>{entry.replacesMessageId && <small>{t('Resends message', '重新发送消息')}: {entry.replacesMessageId}</small>}{entry.state === 'queued' && <button disabled={readOnly || (control.state.busy || control.state.unknown)} onClick={() => runControl(`cancel:${entry.messageId}`, id => api.queue(mainId, standbyId, id, 'cancel', entry.messageId))}>{t('Cancel queued message', '取消排队消息')}</button>}</article>)}{snapshot.messages.length > 100 && <p>{t('Showing the latest 100 messages and all pending messages. Older activity is available in history.', '显示最近 100 条消息和所有待处理消息，更早活动可从历史查看。')}</p>}</section>
    <section><div style={row}><h3>{t('Output and activity', '输出与活动')}</h3><label><input type="checkbox" checked={follow} onChange={event => setFollow(event.target.checked)} /> {t('Follow latest', '跟随最新')}</label><select aria-label={t('Choose turn', '选择轮次')} value={turnId ?? ''} onChange={event => setTurnId(event.target.value || undefined)}><option value="">{t('Latest result', '最新结果')}</option>{record.activeTurnId && <option value={record.activeTurnId}>{t('Current turn', '当前轮次')}</option>}{snapshot.outcomes.slice(-100).reverse().map(outcome => <option key={outcome.turnId} value={outcome.turnId}>{localTime(outcome.completedAt)} · {stateLabel(outcome.status, t)}</option>)}</select></div>
      <div ref={scroller} style={{ maxHeight: 620, overflowY: 'auto' }} onScroll={() => { const node = scroller.current; if (node && node.scrollHeight - node.scrollTop - node.clientHeight > 80) setFollow(false) }}>
        {output && <><p>{output.partial ? t('Partial output', '部分输出') : t('Turn output · model report', '轮次输出 · 模型报告')}{output.errorCode && ` · ${output.errorCode}`}</p><pre style={textStyle}>{output.text}</pre>{output.items.map(item => <OutputCard key={item.itemId} item={item} t={t} />)}{output.nextCursor && <button disabled={pageBusy} onClick={() => { void moreOutput() }}>{t('Next output page', '下一页输出')}</button>}</>}
        <h4>{t('Public event history', '公开事件历史')}</h4><p>{t('Showing a bounded history window; expand events for details.', '显示有限历史窗口，可展开事件查看详情。')}</p>{(historyWindow ?? events).map(event => <details key={event.eventId} style={{ padding: '6px 0' }}><summary>{localTime(event.at)} · {eventLabel(event.kind, t)}{event.turnId && <small> · {event.turnId}</small>}</summary><pre style={textStyle}>{JSON.stringify(event.data, null, 2)}</pre></details>)}
        {historyWindow && <button onClick={() => { setHistoryWindow(null); setFollow(true) }}>{t('Return to live activity', '返回最新活动')}</button>}
        {eventCursor && <button disabled={pageBusy} onClick={() => { void moreEvents() }}>{t('Next history page', '下一页历史')}</button>}
      </div>
    </section>
    <form style={{ ...box, marginTop: 12 }} onSubmit={event => { event.preventDefault(); void send.start(JSON.stringify([message, deliveryMode, resumeQueue]), id => api.send(mainId, standbyId, id, message, deliveryMode, resumeQueue)).then(receipt => { if (receipt?.accepted && receipt.deliveryState !== 'delivery_unknown') setMessage('') }) }}>
      <label>{t('Message Codex standby', '发送给 Codex standby')}<textarea style={field} rows={4} required value={message} disabled={readOnly || send.state.busy || send.state.unknown} onChange={event => { send.reset(); setMessage(event.target.value) }} /></label>
      <div style={row}><select aria-label={t('Delivery mode', '投递方式')} value={deliveryMode} disabled={readOnly || send.state.busy || send.state.unknown} onChange={event => { send.reset(); setDeliveryMode(event.target.value as 'queue' | 'steer') }}><option value="queue">{t('Next turn (default)', '下一轮处理（默认）')}</option><option value="steer">{t('Immediate supplement', '立即补充')}</option></select><label><input type="checkbox" checked={resumeQueue} disabled={readOnly || send.state.busy || send.state.unknown} onChange={event => { send.reset(); setResumeQueue(event.target.checked) }} /> {t('Resume paused queue', '恢复暂停队列')}</label><button disabled={readOnly || !message.trim() || send.state.busy || send.state.unknown}>{t('Send', '发送')}</button></div>
      {deliveryMode === 'steer' && <p>{t('Best effort at the next step boundary. It may not interrupt a running command.', '在最近步骤边界尽力注入，可能无法打断正在运行的命令。')}</p>}<WriteFeedback write={send} t={t} />
    </form>
  </main>
}
function OutputCard({ item, t }: { item: OutputItem; t: Translate }) {
  return <details style={box} open={item.kind === 'agentMessage'}><summary>{item.kind === 'agentMessage' ? t('Assistant', 'Assistant') : item.kind === 'commandExecution' ? t('Command', '命令') : item.kind === 'fileChange' ? t('File change', '文件变更') : t('Tool activity', '工具活动')} · {item.completed ? t('Finished', '已结束') : t('In progress', '进行中')}{item.phase && ` · ${item.phase}`}</summary><pre style={textStyle}>{item.text}</pre>{item.truncated && <p>{t('Output is truncated; showing the saved excerpt.', '输出已截断，显示已保存片段。')}</p>}{item.details !== null && <pre style={textStyle}>{JSON.stringify(item.details, null, 2)}</pre>}</details>
}
