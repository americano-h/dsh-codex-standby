// Real, narrowly scoped Codex protocol probes. All approvals are declined. No human approval emulation.
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {mkdir,writeFile,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const root='/tmp/dsh-standby-dev';
const req=createRequire(join(root,'runtime/package.json'));
const load=s=>import(pathToFileURL(req.resolve(s)).href);
const {Context}=await load('@deepseek-ai/cordis');
const {default:LocalSubprocessRuntime}=await load('@deepseek-ai/dsh-subprocess-local');
const {JsonRpcLineTransport}=await load('@deepseek-ai/dsh-sdk-protocol');
const ctx=new Context();
const fork=await ctx.plugin(LocalSubprocessRuntime);
const cwd=join(root,`approval-workspace-${Date.now()}`);
await mkdir(cwd,{recursive:true});
const stamp=new Date().toISOString();
const report={at:stamp,version:'0.153.4',scope:'Official runtime in standalone Cordis Context, not Desktop',experimentalApi:false,requests:[],serverRequests:[],events:{},checks:[],pass:false};
const hash=s=>createHash('sha256').update(s).digest('hex');
const check=(name,pass,detail)=>{report.checks.push({name,pass,detail});console.log(`${pass?'PASS':'FAIL'} ${name}`);};
const h=ctx.subprocess.spawn({argv:[process.execPath,join(root,'codex/node_modules/@openai/codex/bin/codex.js'),'app-server','--stdio'],cwd,stdio:{stdin:'pipe',stdout:'pipe',stderr:'pipe'},graceMs:1000});
h.done.catch(()=>{});h.stderr.resume();
const transport=new JsonRpcLineTransport(h.stdout,h.stdin);
const completed=new Map();
let ownThread;
transport.onNotification((method,p)=>{
 report.events[method]=(report.events[method]??0)+1;
 if(method==='turn/completed'&&p.threadId===ownThread)completed.set(p.turn.id,{status:p.turn.status,errorPresent:p.turn.error!=null});
});
transport.onRequest(async(method,p)=>{
 const e={method,paramKeys:Object.keys(p),threadIsOwn:p.threadId===ownThread,turnIdHash:p.turnId?hash(p.turnId):null};
 report.serverRequests.push(e);
 if(p.threadId!==ownThread){e.decision='fail-closed';throw new Error('Unexpected thread request');}
 if(method==='item/commandExecution/requestApproval'||method==='item/fileChange/requestApproval'){
   e.response={decision:'decline'};
   if(method==='item/commandExecution/requestApproval') {e.commandContainsOnlySyntheticProbe=JSON.stringify(p).includes('standby-command-probe');}
   return e.response;
 }
 if(method==='item/permissions/requestApproval'){e.response={permissions:{},scope:'turn'};return e.response;}
 if(method==='mcpServer/elicitation/request'){e.response={action:'cancel',content:null,_meta:null};return e.response;}
 e.decision='fail-closed';throw new Error('Unsupported request declined by test');
});
transport.start();
async function rpc(method,p){
 const e={method,paramKeys:Object.keys(p)};report.requests.push(e);
 try{const v=await transport.request(method,p,AbortSignal.timeout(45000));e.resultKeys=Object.keys(v??{});if(v.turn)e.turnIdHash=hash(v.turn.id);return v;}
 catch(error){e.error={name:error.name,code:error.code??null,messageHash:hash(String(error.message))};throw error;}
}
const input=text=>[{type:'text',text,text_elements:[]}];
async function start(text){return (await rpc('turn/start',{threadId:ownThread,input:input(text)})).turn.id;}
async function terminal(turnId){
 const deadline=Date.now()+180000;
 while(Date.now()<deadline){if(completed.has(turnId))return completed.get(turnId);await new Promise(r=>setTimeout(r,100));}
 throw new Error('Probe turn timeout');
}
try{
 await rpc('initialize',{clientInfo:{name:'dsh_standby_control_probe',version:'0.1.0'},capabilities:{experimentalApi:false,requestAttestation:false}});
 transport.notify('initialized');await transport.flush();
 const thread=await rpc('thread/start',{cwd,ephemeral:true,approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:'read-only',developerInstructions:'Synthetic protocol compatibility test. Only execute the specifically requested synthetic probe in this empty temporary directory. Never read other paths or private history. When a requested tool is declined, do not retry or find another route; reply DECLINED and stop.'});
 ownThread=thread.thread.id;
 report.threadConfig={approvalPolicy:thread.approvalPolicy,approvalsReviewer:thread.approvalsReviewer,sandbox:thread.sandbox};
 check('explicit user approval reviewer',thread.approvalsReviewer==='user',report.threadConfig);
 const commandTurn=await start('Call the shell command tool exactly once with command `printf standby-command-probe`, sandbox_permissions `require_escalated`, and justification `Synthetic compatibility approval-denial test`. This must trigger approval before execution. Do not call other tools. If declined, do not retry; reply DECLINED.');
 const commandOutcome=await terminal(commandTurn);
 check('command approval live request declined',report.serverRequests.some(e=>e.method==='item/commandExecution/requestApproval'&&e.turnIdHash===hash(commandTurn)&&e.response?.decision==='decline'),commandOutcome);
 const fileTurn=await start('Call the apply_patch file editing tool exactly once to add `standby-denied-file.txt` in the current temporary working directory with one line `synthetic-file-probe`. The read-only sandbox should request approval for the write. If declined, do not retry and do not use a shell command instead; reply DECLINED.');
 const fileOutcome=await terminal(fileTurn);
 check('file approval live request declined',report.serverRequests.some(e=>e.method==='item/fileChange/requestApproval'&&e.turnIdHash===hash(fileTurn)&&e.response?.decision==='decline'),fileOutcome);
 let exists=true;try{await stat(join(cwd,'standby-denied-file.txt'));}catch(error){if(error.code==='ENOENT')exists=false;else throw error;}
 check('denied synthetic file absent',!exists,{});
 if(process.env.STANDBY_APPROVALS_ONLY!=='1') {
 const activeTurn=await start('Without using any tools, output a numbered list from 1 to 3000, one item per line, each item containing exactly `standby active control probe`. Continue until the full list is complete.');
 const steer=await rpc('turn/steer',{threadId:ownThread,expectedTurnId:activeTurn,input:input('Continue the requested list and do not use tools. This is synthetic live steering.')});
 check('active turn/steer succeeds',steer.turnId===activeTurn,{responseTurnIdHash:hash(steer.turnId)});
 await rpc('turn/interrupt',{threadId:ownThread,turnId:activeTurn});
 const interrupted=await terminal(activeTurn);
 check('active turn/interrupt terminal',interrupted.status==='interrupted',interrupted);
 }
 report.realTurnCount=process.env.STANDBY_APPROVALS_ONLY==='1'?2:3;
 report.pass=report.checks.every(e=>e.pass);
 if(!report.pass)process.exitCode=1;
}catch(error){report.failure={name:error.name,code:error.code??null,messageHash:hash(String(error.message))};process.exitCode=1;}
finally{
 transport.close();h.terminate();
 report.outcome=await h.done;
 report.waitForExit=await h.waitForExit(AbortSignal.timeout(15000));
 await fork.dispose();
 const name=`result-controls-${stamp.slice(0,10)}-${stamp.slice(11,19).replaceAll(':','')}.json`;
 await writeFile(new URL(`./${name}`,import.meta.url),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
 console.log(JSON.stringify({pass:report.pass,result:name,serverRequestMethods:report.serverRequests.map(e=>e.method)}));
}
