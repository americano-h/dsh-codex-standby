// Fixed-tag source and public-export proof. No registration of a subagent provider, no real Codex turn.
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const req=createRequire('/tmp/dsh-standby-dev/runtime/package.json');
const load=s=>import(pathToFileURL(req.resolve(s)).href);
const tag='dsh-v0.2.0-rc.2';
const sources={
 'subagent-index.ts':'packages/subagent/subagent/src/index.ts',
 'out-of-process.ts':'packages/subagent/subagent/src/out-of-process.ts',
 'tools-index.ts':'packages/core/tools/src/index.ts',
 'tools-schema.ts':'packages/core/tools/src/schema.ts',
 'agent-types.ts':'packages/core/agent/src/types.ts',
 'agent-runtime-types.ts':'packages/core/agent/src/runtime-types.ts',
 'session-types.ts':'packages/core/session/src/types.ts',
 'profile-context.ts':'packages/boot/app-boot/src/profile-context.ts',
 'app-boot-index.ts':'packages/boot/app-boot/src/index.ts',
 'tools-package.json':'packages/core/tools/package.json',
 'subagent-package.json':'packages/subagent/subagent/package.json',
 'boot-package.json':'packages/boot/app-boot/package.json',
};
const tmp='/tmp/dsh-standby-dev/tag-source/native-seams';await mkdir(tmp,{recursive:true});
const report={at:new Date().toISOString(),tag,scope:'Fixed official source + public exports of extracted app runtime; not a real Desktop tool call',sources:[],packages:[],checks:[],pass:false};
const hash=s=>createHash('sha256').update(s).digest('hex');
for(const [name,path] of Object.entries(sources)){
 let content;try{content=await readFile(join(tmp,name),'utf8');}
 catch(error){if(error.code!=='ENOENT')throw error;const {stdout}=await promisify(execFile)('gh',['api',`repos/deepseek-ai/deepseek-harness/contents/${path}?ref=${tag}`,'-H','Accept: application/vnd.github.raw'],{maxBuffer:4*1024*1024});content=stdout;await writeFile(join(tmp,name),content,{flag:'wx'});}
 const lines=content.split('\n');
 const patterns=['resolveChildCwd','defineTool','register(definition: ToolDefinition)','readonly agent?: Agent','readonly signal: AbortSignal','readonly id: SessionId','readonly session: Session','readonly cwd?: string','readonly dir: string','profileContext: ProfileContext','profile-context.ts','output: {','readonly parameters: S'];
 report.sources.push({path,url:`https://github.com/deepseek-ai/deepseek-harness/blob/${tag}/${path}`,sha256:hash(content),signatures:lines.flatMap((text,i)=>patterns.some(p=>text.includes(p))?[{line:i+1,text:text.trim()}]:[])});
}
for(const spec of ['@deepseek-ai/dsh-subagent','@deepseek-ai/dsh-tools','@deepseek-ai/dsh-agent','@deepseek-ai/dsh-app-boot']){
 const pkg=JSON.parse(await readFile(req.resolve(`${spec}/package.json`),'utf8'));
 report.packages.push({name:spec,version:pkg.version,exports:pkg.exports,entryHash:hash(await readFile(req.resolve(spec)))});
}
const {resolveChildCwd}=await load('@deepseek-ai/dsh-subagent');
const {defineTool,ToolRuntime}=await load('@deepseek-ai/dsh-tools');
const cwd='/tmp/dsh-standby-dev/native-seam-workspace';await mkdir(cwd,{recursive:true});
const check=(name,pass,detail={})=>{report.checks.push({name,pass,detail});if(!pass)throw new Error(name);};
check('resolveChildCwd public export',typeof resolveChildCwd==='function');
check('resolve parent cwd',resolveChildCwd('standby-proof',undefined,cwd)===cwd);
for(const [name,parent] of [['missing',undefined],['relative','relative'],['nonexistent','/tmp/dsh-standby-dev/native-seam-missing']]){
 let failed=false;try{resolveChildCwd('standby-proof',undefined,parent);}catch{failed=true;}
 check(`reject ${name} parent cwd`,failed);
}
check('tools public exports',typeof defineTool==='function'&&typeof ToolRuntime==='function');
let bodies=0;
const tool=defineTool({name:'standby_native_schema_probe',description:'Synthetic read-only DSL test',parameters:{value:{type:'string',required:true}},output:{schema:{type:'object',properties:{echo:{type:'string',required:true}},additionalProperties:false},render:(_args,v)=>[{type:'text',text:v.echo}]},async execute(args){bodies++;return {echo:args.value};}});
check('DSL parameter root implicit object',tool.parameters.type==='object'&&tool.parameters.required.includes('value'),{parameters:tool.parameters,outputSchema:tool.output.schema});
const v=await tool.execute({value:'synthetic'},{});
check('DSL valid input body',v.echo==='synthetic'&&bodies===1);
let invalid=false;try{await tool.execute({value:1},{});}catch{invalid=true;}
check('DSL invalid input rejected before body',invalid&&bodies===1);
const {Context}=await load('@deepseek-ai/cordis');
const {SystemPrompt}=await load('@deepseek-ai/dsh-system-prompt');
const ctx=new Context();
const forks=[];
try{
 forks.push(ctx.plugin(SystemPrompt));
 forks.unshift(ctx.plugin(ToolRuntime));
 await forks[0];
 const dispose=ctx.tools.register(tool);
 check('public tools.register disposer and lookup',typeof dispose==='function'&&ctx.tools.get(tool.name)===tool);
 check('registered schema exposed',ctx.tools.schemas().some(s=>s.name===tool.name));
 dispose();
 check('exact disposer unregisters tool',ctx.tools.get(tool.name)===undefined);
}finally{for(const fork of forks)await fork.dispose();}
report.limitations=['Tool registry and DSL proved in standalone Context; policy chain and actual exec.agent still need real Desktop dispatch','Agent identity is agent.id / agent.session.header.id, not agent.sessionId','ProfileContext.dir is public; no verified pluginDataPath getter. Derived persistence path must be specified by design before implementation','archive hooks and actual array evidence supplied separately by Desktop probe owner'];
report.pass=report.checks.every(e=>e.pass);
const name=`result-native-seams-${report.at.slice(0,10)}-${report.at.slice(11,19).replaceAll(':','')}.json`;
await writeFile(new URL(`./${name}`,import.meta.url),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({pass:report.pass,result:name,checks:report.checks.length}));
