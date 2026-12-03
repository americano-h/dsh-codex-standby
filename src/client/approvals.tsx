import React from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ApprovalRecord, JsonValue, Wire } from '../types.ts'
import type { Translate } from './locale.ts'
import { ambiguous, ApprovalDetails, failureText, valueOf } from './standby-panel.tsx'

type Approval = Wire<ApprovalRecord> & { childName: string }
type SessionId = Parameters<Context['remote']['outsidersStandby']['approve']>[0]

function ApprovalCard({ approval, onChoose, t }: {
  approval: Approval; onChoose(requestId: string, decision: JsonValue): Promise<void>; t: Translate
}) {
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<unknown>()
  const attempt = React.useRef<{ id: string; decision: JsonValue } | null>(null)
  async function choose(decision: JsonValue) {
    if (!attempt.current) attempt.current = { id: crypto.randomUUID(), decision }
    setBusy(true); setError(undefined)
    try { await onChoose(attempt.current.id, attempt.current.decision) }
    catch (cause) {
      if (!ambiguous(cause)) attempt.current = null
      setError(cause)
    } finally { setBusy(false) }
  }
  return <section data-standby-approval="" aria-label={t('Approval required')} style={{
    border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)', padding: 12, borderRadius: 10, marginBottom: 8,
  }}>
    <p>Codex Standby · {approval.childName}</p>
    <ApprovalDetails approval={approval} t={t} disabled={busy || !!attempt.current} onChoose={decision => void choose(decision)} />
    {error != null && <p role="alert">{failureText(error, t)}</p>}
    {!busy && error != null && attempt.current && <button type="button" onClick={() => void choose(attempt.current!.decision)}>{t('Retry the same reply')}</button>}
  </section>
}

function ApprovalQueue({ ctx, parent, child, t }: { ctx: Context; parent: SessionId; child: string | null; t: Translate }) {
  const [pending, setPending] = React.useState<Approval[]>([])
  const [offline, setOffline] = React.useState(false)
  React.useEffect(() => {
    let disposed = false
    const stream = ctx.remote.$stream<Approval[]>({
      name: 'outsiders-standby-codex-approvals',
      open: signal => ctx.remote.outsidersStandby.watchApprovals(parent, child, signal),
      ended: () => new Error('Standby approval stream ended.'),
      carrierFailed: () => { if (!disposed) setOffline(true) },
    })
    async function receive() {
      try {
        for await (const item of stream) {
          if (disposed || item.signal.aborted) continue
          setOffline(false)
          setPending(item.value)
          item.accept()
        }
      } catch { if (!disposed) setOffline(true) }
    }
    void receive()
    return () => { disposed = true; void stream.dispose().catch(() => {}) }
  }, [ctx, parent, child])
  return <>
    {offline && pending.length > 0 && <p role="status">{t('Reconnecting to Codex approvals')}</p>}
    {!offline && pending.map(approval => <ApprovalCard key={approval.approvalId} approval={approval} t={t} onChoose={async (requestId, decision) => {
      valueOf(await ctx.remote.outsidersStandby.approve(parent, approval.agentId, requestId, approval.approvalId, decision))
      setPending(rows => rows.filter(row => row.approvalId !== approval.approvalId))
    }} />)}
  </>
}

export function registerApprovals(ctx: Context, t: Translate, useLanguage: () => unknown) {
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'codex-standby-approvals',
  }, function CodexApprovals({ sessionId, useSession }) {
    useLanguage()
    const address = useSession(session => session.subagent?.address)
    if (address && !address.childSessionId.startsWith('c0de57ab-c0de-8')) return null
    const parent = address?.parentSessionId ?? sessionId
    const child = address?.childSessionId ?? null
    return <ApprovalQueue key={parent + '/' + (child ?? '')} ctx={ctx} parent={parent} child={child} t={t} />
  }))
}
