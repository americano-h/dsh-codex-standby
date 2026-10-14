// Derived only from pinned official generators and public official runtime exports.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const generated='/tmp/dsh-standby-dev/generated';
const runtime='/tmp/dsh-standby-dev/runtime';
const req=createRequire(join(runtime,'package.json'));
const load=s=>import(pathToFileURL(req.resolve(s)).href);
const {Context}=await load('@deepseek-ai/cordis');
const {default:LocalSubprocessRuntime}=await load('@deepseek-ai/dsh-subprocess-local');
const ctx=new Context();
const fork=await ctx.plugin(LocalSubprocessRuntime);
const out={version:'0.153.4',source:'Pinned official binary generate-ts/generate-json-schema',clientMethods:[],notifications:[],serverRequests:[],hostSeams:{},environment:null};
const hash=b=>createHash('sha256').update(b).digest('hex');
async function entry(type,namespace='v2') {
 const tsNamespace=namespace==='v1'?'':namespace===''?'v2':namespace;
 const tsPath=`${tsNamespace?tsNamespace+'/':''}${type}.ts`;
 const schemaPath=`${namespace?namespace+'/':''}${type}.json`;
 const ts=await readFile(join(generated,'ts',tsPath),'utf8');
 const schemaBytes=await readFile(join(generated,'json-schema',schemaPath));
 const schema=JSON.parse(schemaBytes);
 const exp=JSON.parse(await readFile(join(generated,'json-schema-experimental',schemaPath),'utf8'));
 const properties=Object.keys(schema.properties??{}),experimentalProperties=Object.keys(exp.properties??{}).filter(k=>!properties.includes(k));
 return {type,tsPath,schemaPath,ts,required:schema.required??[],properties,experimentalOnlyProperties:experimentalProperties,sha256:hash(schemaBytes),description:schema.description??null};
}
for(const [method,params,response,ns] of [
 ['initialize','InitializeParams','InitializeResponse','v1'],
 ['thread/start','ThreadStartParams','ThreadStartResponse','v2'],
 ['thread/resume','ThreadResumeParams','ThreadResumeResponse','v2'],
 ['thread/read','ThreadReadParams','ThreadReadResponse','v2'],
 ['turn/start','TurnStartParams','TurnStartResponse','v2'],
 ['turn/steer','TurnSteerParams','TurnSteerResponse','v2'],
 ['turn/interrupt','TurnInterruptParams','TurnInterruptResponse','v2'],
]) {
 const p=await entry(params,ns),r=await entry(response,ns);
 if(ns==='v1')p.ts=await readFile(join(generated,'ts',`${params}.ts`),'utf8'),r.ts=await readFile(join(generated,'ts',`${response}.ts`),'utf8');
 out.clientMethods.push({method,stableMethodPresent:(await readFile(join(generated,'ts/ClientRequest.ts'),'utf8')).includes(`"${method}"`),params:p,response:r});
}
for(const [method,type]of [['turn/started','TurnStartedNotification'],['turn/completed','TurnCompletedNotification'],['item/started','ItemStartedNotification'],['item/completed','ItemCompletedNotification'],['item/agentMessage/delta','AgentMessageDeltaNotification']])out.notifications.push({method,payload:await entry(type)});
const rules=[
 ['item/commandExecution/requestApproval','CommandExecutionRequestApproval','supported-by-schema-pending-human-channel',{decision:'decline'}],
 ['item/fileChange/requestApproval','FileChangeRequestApproval','supported-by-schema-pending-human-channel',{decision:'decline'}],
 ['item/permissions/requestApproval','PermissionsRequestApproval','explicit-reject-no-grant',{permissions:{},scope:'turn'}],
 ['item/tool/requestUserInput','ToolRequestUserInput','explicit-reject-unverified-experimental',null],
 ['mcpServer/elicitation/request','McpServerElicitationRequest','cancel',{action:'cancel',content:null,_meta:null}],
];
for(const [method,type,policy,denial]of rules) {
 const p=await entry(`${type}Params`,''),r=await entry(`${type}Response`,'');
 p.ts=await readFile(join(generated,'ts/v2',`${type}Params.ts`),'utf8');
 r.ts=await readFile(join(generated,'ts/v2',`${type}Response.ts`),'utf8');
 out.serverRequests.push({method,policy,denialSchemaCandidate:denial,liveObserved:false,params:p,response:r});
}
// Attach real evidence without changing prior results; absent probes remain schema-only.
try {
 const live=JSON.parse(await readFile(new URL('./result-controls-2026-10-10-194608.json',import.meta.url),'utf8'));
 for(const item of out.serverRequests)if(live.serverRequests.some(e=>e.method===item.method)){
   item.liveObserved=true;item.liveEvidence='result-controls-2026-10-10-194608.json';
   item.requiresExplicitUserReviewer=true;
 }
 out.liveClientEvidence={recovery:'result-2026-10-10-194005.json',activeControl:'result-controls-2026-10-10-194409.json',declines:'result-controls-2026-10-10-194608.json'};
} catch(error){if(error.code!=='ENOENT')throw error;}
for(const name of ['transport','subprocess-types','subprocess-index']) {
 const text=await readFile(`/tmp/dsh-standby-dev/tag-source/${name}.ts`,'utf8');
 out.hostSeams[name]={sourceTag:'dsh-v0.2.0-rc.2',sha256:hash(text)};
}
const names=['STANDBY_PROBE_KEY','STANDBY_PROBE_PASSWORD','STANDBY_PROBE_SECRET','STANDBY_PROBE_TOKEN','DSH_STANDBY_PROBE','dsh_standby_probe','STANDBY_PROBE_PLAIN'];
const previous=new Map(names.map(n=>[n,process.env[n]]));
try {
 for(const n of names)process.env[n]='synthetic-env-probe';
 const h=ctx.subprocess.spawn({argv:[process.execPath,'-e',`console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(names)}.map(n=>[n,Object.hasOwn(process.env,n)]))))`],cwd:'/tmp/dsh-standby-dev',stdio:{stdin:'ignore',stdout:'pipe',stderr:'pipe'},graceMs:1000});
 let text='';h.stdout.on('data',b=>{text+=b;});h.stderr.resume();
 const result=await h.done;
 const empty=await h.waitForExit(AbortSignal.timeout(10000));
 if(result.exitCode!==0||!empty)throw new Error('env probe failed');
 const presence=JSON.parse(text);
 out.environment={scope:'Official ctx.subprocess in standalone Cordis Context',presence,outcome:result,waitForExit:empty,pass:names.every(n=>presence[n]=== (n==='STANDBY_PROBE_PLAIN'))};
 if(!out.environment.pass)throw new Error('env scrub assertion failed');
}finally{
 for(const[n,v]of previous)if(v===undefined)delete process.env[n];else process.env[n]=v;
 await fork.dispose();
}
async function save(name,value) {
 try{await writeFile(new URL(`./${name}.json`,import.meta.url),JSON.stringify(value,null,2)+'\n',{flag:'wx'});}
 catch(error){if(error.code!=='EEXIST')throw error;await writeFile(new URL(`./${name}-${new Date().toISOString().replaceAll(':','-')}.json`,import.meta.url),JSON.stringify(value,null,2)+'\n',{flag:'wx'});}
}
await save('protocol-evidence',out);
await save('allowlist',{version:'0.153.4',experimentalApi:false,clientMethods:out.clientMethods.map(e=>e.method),notifications:out.notifications.map(e=>e.method),serverRequests:out.serverRequests.map(({method,policy,denialSchemaCandidate,liveObserved})=>({method,policy,denialSchemaCandidate,liveObserved})),unknownServerRequest:'fail-closed via official transport handler rejection (-32603); no auto-approve',limitations:['Schema presence does not verify a live request or human approval','requestUserInput has EXPERIMENTAL docs even in stable generated output; no experimental opt-in has been enabled']});
console.log(JSON.stringify({pass:true,environment:out.environment,clientMethodCount:out.clientMethods.length,serverRequestCount:out.serverRequests.length}));
