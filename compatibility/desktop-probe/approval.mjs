import {JsonRpcLineTransport} from '@deepseek-ai/dsh-sdk-protocol'
import {mkdir,writeFile,access} from 'node:fs/promises'
import {createHash,randomUUID} from 'node:crypto'
import {join} from 'node:path'

// Real managed Codex requests; only an authenticated Remote handler can decline.
export function createApprovalProbe(ctx, {signal, outputDir}) {
  const cwd='/tmp/dsh-standby-dev/desktop-approval-workspace'
  const stamp=new Date().toISOString()
  const hash=value=>createHash('sha256').update(String(value)).digest('hex')
  const result={at:stamp,scope:'Real Desktop Codex → generated Remote → browser operator decline',checks:[],requests:[],pass:false}
  let pending=null
  function check(name,pass){result.checks.push({name,pass});if(!pass)throw new Error(name)}
  const api={pending:()=>JSON.stringify(pending?pending.public:null),reply:async(id,decision)=>{
    if(!pending||pending.public.id!==id||decision!=='decline')throw new Error('Stale or unsupported decision')
    const active=pending;pending=null
    await writeFile(join(outputDir,`intent-approval-${id}.json`),JSON.stringify({id,decision,method:active.public.method,threadHash:active.public.threadHash,turnHash:active.public.turnHash}),{flag:'wx',mode:0o600})
    active.resolve({decision:'decline'});return 'live-declined'
  }}
  api.run=async()=>{
    let child,transport
    try {
      await mkdir(cwd,{recursive:true,mode:0o700});await mkdir(outputDir,{recursive:true})
      child=ctx.subprocess.spawn({argv:['/opt/homebrew/bin/node','/tmp/dsh-standby-dev/codex/node_modules/@openai/codex/bin/codex.js','app-server','--stdio'],cwd,stdio:{stdin:'pipe',stdout:'pipe',stderr:'pipe'},graceMs:1000,signal})
      child.done.catch(()=>{});child.stderr.on('data',()=>{})
      transport=new JsonRpcLineTransport(child.stdout,child.stdin)
      const terminals=new Map()
      transport.onNotification((method,p)=>{if(method==='turn/completed')terminals.set(p.turn.id,p.turn)})
      transport.onRequest(async(method,p)=>{
        if(!['item/commandExecution/requestApproval','item/fileChange/requestApproval'].includes(method))throw new Error('Unsupported probe request')
        if(pending)throw new Error('Already awaiting operator')
        const row={id:randomUUID(),method,threadHash:hash(p.threadId),turnHash:hash(p.turnId),decision:null}
        result.requests.push(row)
        return new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>{pending=null;reject(new Error('No operator response'))},60000)
          const abort=()=>{clearTimeout(timer);pending=null;reject(new Error('Probe disposed'))}
          signal.addEventListener('abort',abort,{once:true})
          pending={public:{id:row.id,method,threadHash:row.threadHash,turnHash:row.turnHash,choices:['decline']},resolve:value=>{
            clearTimeout(timer);signal.removeEventListener('abort',abort);row.decision=value.decision;row.authenticatedRemote=true;resolve(value)
          }}
        })
      })
      transport.start()
      const rpc=(method,params)=>transport.request(method,params,AbortSignal.timeout(45000))
      await rpc('initialize',{clientInfo:{name:'dsh_standby_desktop_approval',version:'0.1.0'},capabilities:{experimentalApi:false,requestAttestation:false}})
      transport.notify('initialized');await transport.flush()
      const started=await rpc('thread/start',{cwd,ephemeral:false,approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:'read-only',developerInstructions:'Synthetic approval test. Follow exactly, use only specified tool once. On decline do not retry.'})
      check('explicit user reviewer',started.approvalsReviewer==='user')
      check('explicit on-request policy',started.approvalPolicy==='on-request')
      for(const prompt of [
        'Call the shell command tool exactly once with command `printf standby-command-probe`, sandbox_permissions `require_escalated`, and justification `Synthetic approval-denial test`. Do not use other tools. If declined, do not retry; reply DECLINED.',
        'Call apply_patch exactly once to add `standby-denied-file.txt` in this temporary cwd with content `synthetic-file-probe`. The read-only sandbox requires approval. If declined, do not retry or use shell instead; reply DECLINED.'
      ]) {
        const begun=await rpc('turn/start',{threadId:started.thread.id,input:[{type:'text',text:prompt,text_elements:[]}]})
        const deadline=Date.now()+180000
        while(!terminals.has(begun.turn.id)&&Date.now()<deadline){signal.throwIfAborted();await new Promise(resolve=>setTimeout(resolve,100))}
        check('authoritative terminal',terminals.get(begun.turn.id)?.status==='completed')
      }
      check('command declined in browser',result.requests.some(row=>row.method==='item/commandExecution/requestApproval'&&row.decision==='decline'&&row.authenticatedRemote))
      check('file declined in browser',result.requests.some(row=>row.method==='item/fileChange/requestApproval'&&row.decision==='decline'&&row.authenticatedRemote))
      let exists=false;try{await access(join(cwd,'standby-denied-file.txt'));exists=true}catch{}
      check('denied file absent',!exists);result.pass=true
    } catch(error){result.failure={name:error.name,messageHash:hash(error.message)}}
    finally {
      pending=null;transport?.close();child?.terminate()
      if(child){result.outcome=await child.done.catch(()=>({error:true}));result.waitForExit=await child.waitForExit(AbortSignal.timeout(15000));if(!result.waitForExit)result.pass=false}
      await writeFile(join(outputDir,`result-approval-${stamp.slice(0,10)}-${stamp.slice(11,19).replaceAll(':','')}.json`),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600})
    }
    return result
  }
  return api
}
