import type { Context } from '@deepseek-ai/cordis'
import React from 'react'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'

export const name = 'codex-standby-desktop-probe-client'
import TYPERT_REMOTE from '/tmp/dsh-standby-dev/typert-probe/packages/probe/lib/typert.remote-client.js'
export const inject = ['remote']

export async function apply(ctx: Context) {
  await ctx.remote.$mount(TYPERT_REMOTE)
  ctx.plugin({inject: ['slots', 'layout', 'sessions', 'remote', 'remote.codexStandbyProbe'], apply: mountPanel})
}

function mountPanel(ctx: Context) {
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: 'codex-standby-probe',
  }, function ProbePanel() {
    const [report, setReport] = React.useState('waiting')
    const [pending, setPending] = React.useState<{id:string;method:string}|null>(null)
    const [decisions, setDecisions] = React.useState<string[]>([])
    const [directText,setDirectText]=React.useState('')
    const [directReport,setDirectReport]=React.useState('idle')
    React.useEffect(() => {
      let disposed=false
      const timer=setInterval(async()=>{
        const response=await ctx.remote.codexStandbyProbe.pending()
        if(!disposed&&response.ok)setPending(JSON.parse(response.value))
      },250)
      return()=>{disposed=true;clearInterval(timer)}
    },[])
    React.useEffect(() => {
      const abort = new AbortController()
      async function verify() {
        const ping = await ctx.remote.codexStandbyProbe.ping()
        const seqs: number[] = []
        for await (const row of ctx.remote.codexStandbyProbe.ticks(0, abort.signal)) seqs.push(row.seq)
        const resumed: number[] = []
        for await (const row of ctx.remote.codexStandbyProbe.ticks(2, abort.signal)) resumed.push(row.seq)
        const reply = await ctx.remote.codexStandbyProbe.reply('synthetic-pending', 'decline')
        const active=Object.values(ctx.sessions.list.getSnapshot().byId).filter(row=>(row.retainedBy.mainView??0)>0)
        const identity=active.length===1?await ctx.remote.codexStandbyProbe.hostIdentity(active[0].id):{activeCount:active.length}
        const toolIdentity=active.length===1?await ctx.remote.codexStandbyProbe.toolIdentity(active[0].id,abort.signal):null
        setReport(JSON.stringify({ping, seqs, resumed, reply, identity,toolIdentity}))
      }
      verify().catch(error => setReport(JSON.stringify({error: String(error)})))
      return () => abort.abort()
    }, [])
    return <section data-testid="codex-standby-probe-panel" style={{padding: 32}}>
      <h1>Codex standby 兼容探针</h1>
      <p>客户端模块已通过官方 main 座位挂载。</p>
      <output data-testid="remote-report">{report}</output>
      {pending && <div data-testid="live-approval"><code>{pending.method}</code><button onClick={async()=>{
        const result=await ctx.remote.codexStandbyProbe.reply(pending.id,'decline')
        if(result.ok){setDecisions(previous=>[...previous,pending.method]);setPending(null)}
      }}>拒绝实验请求</button></div>}
      <output data-testid="approval-decisions">{JSON.stringify(decisions)}</output>
      <label>合成直发文本<input data-testid="direct-text" value={directText} onChange={event=>setDirectText(event.target.value)}/></label>
      <button data-testid="direct-send" disabled={directReport==='sending'} onClick={async()=>{
        setDirectReport('sending')
        try{const response=await ctx.remote.codexStandbyProbe.directSend(directText);setDirectReport(JSON.stringify(response))}
        catch(error){setDirectReport(JSON.stringify({error:String(error)}))}
      }}>发送合成实验</button>
      <output data-testid="direct-report">{directReport}</output>
      <button onClick={() => ctx.layout.selectPanel(null)}>返回会话</button>
    </section>
  }))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: 'codex-standby-probe',
    label: 'Codex standby 探针', order: 90,
  }, () => <span aria-hidden="true">C</span>))
}
