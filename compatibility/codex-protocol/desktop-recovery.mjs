// Import into Desktop probe, then await run(ctx). Uses the real plugin Context; never creates child Context.
// Public host export only; bundle/resolve against exact 0.2.0-rc.2 runtime.
import {JsonRpcLineTransport} from '@deepseek-ai/dsh-sdk-protocol';
import {randomBytes,createHash} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
export async function run(ctx,options={}) {
 const cwd=options.cwd??'/tmp/dsh-standby-dev/desktop-codex-workspace';
 const wrapper=options.wrapper??'/tmp/dsh-standby-dev/codex/node_modules/@openai/codex/bin/codex.js';
 // Caller may supply a verified absolute Node executable if the packaged Electron executable is unsuitable.
 const node=options.node??'/opt/homebrew/bin/node';
 const marker=`standby-${randomBytes(16).toString('hex')}`;
 const hash=s=>createHash('sha256').update(s).digest('hex');
 const input=text=>[{type:'text',text,text_elements:[]}];
 const stamp=new Date().toISOString();
 const result={at:stamp,scope:'Real Desktop plugin ctx.subprocess + official JsonRpcLineTransport',version:'0.153.4',experimentalApi:false,markerSha256:hash(marker),checks:[],requests:[],serverRequests:[],events:{},processes:[],pass:false};
 const peers=[];
 await mkdir(cwd,{recursive:true});
 function check(name,pass,detail={}){result.checks.push({name,pass,detail});if(!pass)throw new Error(name);}
 async function rpc(peer,method,params,project=v=>({keys:Object.keys(v??{})})){
   const e={process:peer.number,method,paramKeys:Object.keys(params)};result.requests.push(e);
   try{const v=await peer.t.request(method,params,AbortSignal.timeout(45000));e.result=project(v);return v;}
   catch(error){e.error={name:error.name,code:error.code??null,messageHash:hash(String(error.message))};throw error;}
 }
 async function launch(){
   const h=ctx.subprocess.spawn({argv:[node,wrapper,'app-server','--stdio'],cwd,stdio:{stdin:'pipe',stdout:'pipe',stderr:'pipe'},graceMs:1000,signal:options.signal});
   h.done.catch(()=>{});
   const peer={h,number:peers.length+1,events:[],closed:false,stderrBytes:0};peers.push(peer);
   h.stderr.on('data',b=>{peer.stderrBytes+=Buffer.byteLength(b);});
   peer.t=new JsonRpcLineTransport(h.stdout,h.stdin);
   peer.t.onRequest(async(method,params)=>{result.serverRequests.push({method,paramKeys:Object.keys(params),decision:'fail-closed'});throw new Error('Synthetic recovery rejects all server requests');});
   peer.t.onNotification((method,params)=>{
     result.events[method]=(result.events[method]??0)+1;
     if(method==='turn/completed')peer.events.push({method,threadId:params.threadId,turn:params.turn});
     if(method==='item/completed'&&params.item?.type==='agentMessage')peer.events.push({method,threadId:params.threadId,turnId:params.turnId,text:params.item.text});
   });
   peer.t.start();
   await rpc(peer,'initialize',{clientInfo:{name:'dsh_standby_desktop_recovery',version:'0.1.0'},capabilities:{experimentalApi:false,requestAttestation:false}},v=>({keys:Object.keys(v),userAgent:v.userAgent}));
   peer.t.notify('initialized');await peer.t.flush();
   check(`process ${peer.number} handshake`,true);
   return peer;
 }
 async function stop(peer){
   if(peer.closed)return;
   peer.t.close();peer.h.terminate();
   const outcome=await peer.h.done;
   const empty=await peer.h.waitForExit(AbortSignal.timeout(15000));
   peer.closed=true;
   result.processes.push({number:peer.number,outcome,waitForExit:empty,stderrBytes:peer.stderrBytes});
   check(`process ${peer.number} managed exit`,empty);
 }
 async function turn(peer,threadId,text){
   const begun=await rpc(peer,'turn/start',{threadId,input:input(text)},v=>({turnIdHash:hash(v.turn.id),status:v.turn.status}));
   const deadline=Date.now()+180000;
   while(Date.now()<deadline){
     options.signal?.throwIfAborted();
     const terminal=peer.events.find(e=>e.method==='turn/completed'&&e.threadId===threadId&&e.turn.id===begun.turn.id);
     if(terminal){
       check('synthetic turn completed',terminal.turn.status==='completed',{status:terminal.turn.status});
       return {id:begun.turn.id,text:peer.events.filter(e=>e.method==='item/completed'&&e.threadId===threadId&&e.turnId===begun.turn.id).map(e=>e.text).join('\n')};
     }
     await new Promise(r=>setTimeout(r,100));
   }
   throw new Error('Synthetic turn deadline');
 }
 try{
   const first=await launch();
   const start=await rpc(first,'thread/start',{cwd,ephemeral:false,approvalPolicy:'never',approvalsReviewer:'user',sandbox:'read-only',developerInstructions:'Synthetic protocol test only. Do not use tools, inspect files, or browse. Reply only to requested synthetic text.'},v=>({threadIdHash:hash(v.thread.id),ephemeral:v.thread.ephemeral,model:v.model,approvalPolicy:v.approvalPolicy,approvalsReviewer:v.approvalsReviewer,sandbox:v.sandbox}));
   const threadId=start.thread.id;
   result.threadIdHash=hash(threadId);
   const firstTurn=await turn(first,threadId,`Remember this synthetic marker: ${marker}. Reply only STORED. Do not use tools.`);
   check('first turn stored',firstTurn.text.trim()==='STORED',{outputSha256:hash(firstTurn.text)});
   await stop(first);
   const second=await launch();
   const read=await rpc(second,'thread/read',{threadId,includeTurns:true},v=>({threadIdHash:hash(v.thread.id),turnCount:v.thread.turns?.length}));
   check('disk read same thread',read.thread.id===threadId);
   check('disk read original turn',(read.thread.turns??[]).some(t=>t.id===firstTurn.id));
   const resume=await rpc(second,'thread/resume',{threadId,cwd,approvalPolicy:'never',approvalsReviewer:'user',sandbox:'read-only'},v=>({threadIdHash:hash(v.thread.id),turnCount:v.thread.turns?.length,model:v.model,approvalsReviewer:v.approvalsReviewer}));
   check('resume same thread',resume.thread.id===threadId);
   const followup=await turn(second,threadId,'What exact marker did I ask you to remember in the previous turn? Reply only with the marker. Do not use tools.');
   check('followup recalls marker',followup.text.trim()===marker,{outputSha256:hash(followup.text),markerNotResent:true});
   result.realTurnCount=2;result.pass=true;
 }catch(error){result.failure={name:error.name,code:error.code??null,messageHash:hash(String(error.message))};}
 finally{
   for(const peer of peers)if(!peer.closed)try{await stop(peer);}catch(error){result.pass=false;result.cleanupFailure={name:error.name,messageHash:hash(String(error.message))};}
   if(options.outputDir){
     await mkdir(options.outputDir,{recursive:true});
     await writeFile(join(options.outputDir,`result-desktop-${stamp.slice(0,10)}-${stamp.slice(11,19).replaceAll(':','')}.json`),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
   }
 }
 return result;
}
