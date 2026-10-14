// Real Codex turns; official transport owns framing/RPC, official subprocess owns all termination.
// Uses native auth unchanged. Stores only synthetic text and projected metadata; never lists history.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
const runtime = process.argv[2] ?? '/tmp/dsh-standby-dev/runtime';
const codex = process.argv[3] ?? '/tmp/dsh-standby-dev/codex';
const req = createRequire(join(runtime,'package.json'));
const load = s => import(pathToFileURL(req.resolve(s)).href);
const { Context } = await load('@deepseek-ai/cordis');
const { default: LocalSubprocessRuntime } = await load('@deepseek-ai/dsh-subprocess-local');
const { JsonRpcLineTransport } = await load('@deepseek-ai/dsh-sdk-protocol');
const ctx = new Context();
const fork = await ctx.plugin(LocalSubprocessRuntime);
const cwd = '/tmp/dsh-standby-dev/protocol-workspace';
await mkdir(cwd,{recursive:true});
const marker = `standby-${randomBytes(16).toString('hex')}`;
const hash = s => createHash('sha256').update(s).digest('hex');
const stamp = new Date().toISOString();
const report = {at:stamp, scope:'Official app.asar runtime in standalone Cordis Context; NOT real Desktop', codexVersion:'0.153.4', nativeAuth:'untouched; no credential reads or writes', markerSha256:hash(marker), experimentalApi:false, requests:[], events:{}, serverRequests:[], processes:[], checks:[], maxDecodedNotificationEnvelopeBytes:0, rawMaxFrameBytes:null, rawFrameLimitation:'No extra framing or internal transport instrumentation; count decoded notification envelope only'};
let current;
const processes = [];
const alias = (value,prefix) => `${prefix}:${hash(value).slice(0,16)}`;
const check = (name,pass,detail) => {report.checks.push({name,pass,detail});console.log(`${pass?'PASS':'FAIL'} ${name}`);if(!pass)throw new Error(name);};
function textInput(text) {return [{type:'text',text,text_elements:[]}];}
async function request(peer,method,params,project = value => ({keys:Object.keys(value ?? {})})) {
  const evidence={process:peer.number,method,paramKeys:Object.keys(params),experimentalApi:false};
  report.requests.push(evidence);
  try {
    const value = await peer.transport.request(method,params,AbortSignal.timeout(45000));
    evidence.result=project(value);
    return value;
  } catch(error) {
    evidence.error={name:error.name,code:error.code ?? null,messageHash:hash(String(error.message))};
    throw error;
  }
}
async function expectedError(peer,method,params,label) {
  try {await request(peer,method,params); check(label,false,'Unexpected success');}
  catch(error){if(error.name!=='JsonRpcResponseError')throw error;check(label,true,{code:error.code});}
}
async function launch() {
  const handle=ctx.subprocess.spawn({argv:[process.execPath,join(codex,'node_modules/@openai/codex/bin/codex.js'),'app-server','--stdio'],cwd,stdio:{stdin:'pipe',stdout:'pipe',stderr:'pipe'},graceMs:1000});
  const peer={handle,number:processes.length+1,events:[],stderrBytes:0,closed:false};
  processes.push(peer);current=peer;
  handle.done.catch(()=>{});
  handle.stderr.on('data',b=>{peer.stderrBytes+=Buffer.byteLength(b);});
  peer.transport=new JsonRpcLineTransport(handle.stdout,handle.stdin);
  // All server requests fail closed in this experiment; no synthetic human approvals.
  peer.transport.onRequest(async(method,params)=>{
    report.serverRequests.push({process:peer.number,method,paramKeys:Object.keys(params),decision:'fail-closed'});
    throw new Error('Synthetic compatibility experiment refuses all server requests');
  });
  peer.transport.onNotification((method,params)=>{
    report.events[method]=(report.events[method]??0)+1;
    report.maxDecodedNotificationEnvelopeBytes=Math.max(report.maxDecodedNotificationEnvelopeBytes,Buffer.byteLength(JSON.stringify({jsonrpc:'2.0',method,params})));
    // Keep only events scoped to the synthetic thread, and only synthetic assistant output.
    if(method==='turn/completed')peer.events.push({method,threadId:params.threadId,turn:params.turn});
    if(method==='item/completed'&&params.item?.type==='agentMessage')peer.events.push({method,threadId:params.threadId,turnId:params.turnId,text:params.item.text});
  });
  peer.transport.start();
  const initialized=await request(peer,'initialize',{clientInfo:{name:'dsh_codex_standby_g0',version:'0.1.0'},capabilities:{experimentalApi:false,requestAttestation:false}},v=>({keys:Object.keys(v),userAgent:v.userAgent}));
  peer.transport.notify('initialized');
  await peer.transport.flush();
  report.requests.push({process:peer.number,method:'initialized',kind:'notification',paramKeys:[]});
  check(`process ${peer.number} handshake`,true,{userAgent:initialized.userAgent});
  return peer;
}
async function stop(peer) {
  if(peer.closed)return;
  peer.transport.close();
  peer.handle.terminate();
  const outcome=await peer.handle.done;
  const empty=await peer.handle.waitForExit(AbortSignal.timeout(15000));
  peer.closed=true;
  report.processes.push({number:peer.number,terminatedBy:'ctx.subprocess handle.terminate()',outcome,waitForExit:empty,stderrBytes:peer.stderrBytes});
  check(`process ${peer.number} managed range exit`,empty,outcome);
}
async function finishTurn(peer,threadId,text) {
  const started=await request(peer,'turn/start',{threadId,input:textInput(text)},v=>({turnId:alias(v.turn.id,'turn'),status:v.turn.status,keys:Object.keys(v.turn)}));
  const deadline=Date.now()+180000;
  // Wait on decoded events, never parse wire bytes.
  while(Date.now()<deadline) {
    const terminal=peer.events.find(e=>e.method==='turn/completed'&&e.threadId===threadId&&e.turn.id===started.turn.id);
    if(terminal) {
      const outputs=peer.events.filter(e=>e.method==='item/completed'&&e.threadId===threadId&&e.turnId===started.turn.id).map(e=>e.text);
      check(`turn ${alias(started.turn.id,'turn')} completed`,terminal.turn.status==='completed',{status:terminal.turn.status,errorPresent:terminal.turn.error!=null});
      return {turnId:started.turn.id,text:outputs.join('\n')};
    }
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error('Synthetic turn timed out');
}
try {
  const first=await launch();
  await expectedError(first,'thread/read',{threadId:'00000000-0000-0000-0000-000000000000',includeTurns:true},'thread/read missing-id error');
  const start=await request(first,'thread/start',{cwd,ephemeral:false,approvalPolicy:'never',sandbox:'read-only',developerInstructions:'This is a synthetic protocol compatibility test. Do not use tools, browse, inspect files, or perform any actions. Reply only to the synthetic text requested.'},v=>({threadId:alias(v.thread.id,'thread'),ephemeral:v.thread.ephemeral,model:v.model,modelProvider:v.modelProvider,approvalPolicy:v.approvalPolicy,sandboxPolicy:v.sandbox,threadKeys:Object.keys(v.thread)}));
  const threadId=start.thread.id;
  report.threadIdHash=hash(threadId);
  const firstTurn=await finishTurn(first,threadId,`For this synthetic test remember this marker: ${marker}. Reply with exactly STORED and nothing else. Do not use tools.`);
  check('first synthetic response',firstTurn.text.trim()==='STORED',{outputSha256:hash(firstTurn.text),matchesStored:firstTurn.text.trim()==='STORED'});
  await expectedError(first,'turn/steer',{threadId,expectedTurnId:firstTurn.turnId,input:textInput('No tools; do nothing.')},'turn/steer idle error without experimental opt-in');
  // Interrupt an already completed turn: tests dispatch/response, creates no additional real turn.
  await expectedError(first,'turn/interrupt',{threadId,turnId:firstTurn.turnId},'turn/interrupt completed-turn error without experimental opt-in');
  await stop(first);
  const second=await launch();
  const read=await request(second,'thread/read',{threadId,includeTurns:true},v=>({threadId:alias(v.thread.id,'thread'),turnCount:v.thread.turns?.length,threadKeys:Object.keys(v.thread)}));
  check('disk thread/read same thread',read.thread.id===threadId,{turnCount:read.thread.turns?.length});
  check('disk thread/read contains synthetic first turn',(read.thread.turns??[]).some(t=>t.id===firstTurn.turnId),{});
  const resume=await request(second,'thread/resume',{threadId,cwd,approvalPolicy:'never',sandbox:'read-only'},v=>({threadId:alias(v.thread.id,'thread'),turnCount:v.thread.turns?.length,model:v.model,keys:Object.keys(v)}));
  check('thread/resume same thread',resume.thread.id===threadId,{});
  const secondTurn=await finishTurn(second,threadId,'What exact marker did I ask you to remember in the previous turn? Reply only with the marker. Do not use tools.');
  check('resumed follow-up recalls marker',secondTurn.text.trim()===marker,{outputSha256:hash(secondTurn.text),matchesMarker:secondTurn.text.trim()===marker,markerNotSuppliedInFollowup:true});
  report.realTurnCount=2;
  report.pass=true;
} catch(error) {
  report.pass=false;
  report.failure={name:error.name,code:error.code??null,messageHash:hash(String(error.message))};
  process.exitCode=1;
} finally {
  for(const peer of processes)if(!peer.closed)try{await stop(peer);}catch(error){report.cleanupFailure={name:error.name,messageHash:hash(String(error.message))};process.exitCode=1;}
  await fork.dispose();
  const name=`result-${stamp.slice(0,10)}-${stamp.slice(11,19).replaceAll(':','')}.json`;
  await writeFile(new URL(`./${name}`,import.meta.url),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({pass:report.pass,result:name,events:report.events,realTurnCount:report.realTurnCount??null}));
}
