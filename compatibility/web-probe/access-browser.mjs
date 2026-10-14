// A12 public Remote ownership denial only. No model inference and no cleanup/replay.
import {createRequire} from 'node:module'
import {createHash,randomUUID} from 'node:crypto'
import {readFile,writeFile,open,realpath,stat} from 'node:fs/promises'
import {dirname,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
const flags=process.argv.slice((process.argv[1]??'').startsWith('--')?1:2).filter(x=>x!=='--')
const values=prefix=>flags.filter(x=>x.startsWith(prefix)).map(x=>x.slice(prefix.length))
const [runId]=values('--run-id='),[hostModuleSha256]=values('--host-module-sha256=')
if(flags.length!==4||values('--run-id=').length!==1||!/^[a-f0-9-]{36}$/.test(runId??'')||values('--host-module-sha256=').length!==1||!/^[a-f0-9]{64}$/.test(hostModuleSha256??'')||!flags.includes('--authorize-parent-create')||!flags.includes('--authorize-denied-writes'))throw Error('Explicit authorization required')
const sourceRunId='b7bb7506-8817-4a89-bdb5-46a2903a0f8e',privateDirectory='/Users/mac/.dsh/profiles/standby-dev/plugin-data/web-probe-claims'
const sourceScene=resolve(privateDirectory,'scene-native-turn-b7bb7506-8817-4a89-bdb5-46a2903a0f8e-2026-10-11T10-23-44-355Z.json')
const directory=dirname(fileURLToPath(import.meta.url)),project=resolve(directory,'../..'),hash=value=>createHash('sha256').update(value).digest('hex')
const report={kind:'web-access',runId,sourceRunId,at:new Date().toISOString(),hostModuleSha256,browserModuleSha256:hash(await readFile(fileURLToPath(import.meta.url))),pass:false,phase:'initializing',checks:[],invocations:{parentCreate:0,status:0,send:0,stop:0,approve:0,forgedStatus:0},scope:'A12 public Remote ownership denial only; model tools not exercised; Web is not Desktop acceptance',mutationUncertain:false}
let browser,page,raw='',timer,scene,parentB,workspaceId,claimed=false
const deadline=Date.now()+85000,budget=()=>Math.max(1,Math.min(8000,deadline-Date.now()))
const fail=code=>Object.assign(Error(code),{probeCode:code})
function check(name,value,detail={}){report.checks.push({name,pass:!!value,detail});if(!value)throw fail('CHECK_FAILED')}
async function bounded(p){let t;try{return await Promise.race([p,new Promise((_,reject)=>{t=setTimeout(()=>reject(fail('OPERATION_TIMEOUT')),budget())})])}finally{clearTimeout(t)}}
async function privateRecord(name,value){if(await realpath(privateDirectory)!==privateDirectory||((await stat(privateDirectory)).mode&0o777)!==0o700)throw fail('PRIVATE_DIRECTORY_GUARD');const h=await open(resolve(privateDirectory,name),'wx',0o600);try{await h.writeFile(JSON.stringify(value));await h.sync()}finally{await h.close()}const d=await open(privateDirectory,'r');try{await d.sync()}finally{await d.close()}}
async function saveScene(phase,ids){if(!claimed)throw fail('CLAIM_REQUIRED');await privateRecord('scene-'+phase+'-'+runId+'-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json',{runId,sourceRunId,phase,at:new Date().toISOString(),parentId:parentB,sourceParentId:scene.parentId,standbyId:scene.standbyId,workspaceId,...ids})}
async function selectParent(id){await bounded(page.evaluate(id=>globalThis.__standbyUiAction.operationsCtx.get('uiWorkspace').openSession(id),id));await page.waitForFunction(id=>{const snap=globalThis.__standbyUiAction.operationsCtx.get('sessions').list.getSnapshot();const rows=Object.values(snap.byId).filter(row=>(row.retainedBy.mainView??0)>0);return snap.phase==='ready'&&rows.length===1&&rows[0].id===id},id,{timeout:budget()})}
async function rpc(method,args){const arity={status:2,send:6,stop:3,approve:5};if(args.length!==arity[method])throw fail('RPC_ARITY_GUARD');return await bounded(page.evaluate(async({method,args})=>{const s=globalThis.__standbyUiAction;const snap=s.operationsCtx.get('sessions').list.getSnapshot();const rows=Object.values(snap.byId).filter(row=>(row.retainedBy.mainView??0)>0);if(snap.phase!=='ready'||rows.length!==1||rows[0].id!==args[0])throw Error('Caller main-view guard');const r=await s.ctx.get('remote').codexStandby[method](...args);return r.ok?{ok:true,value:r.value}:{ok:false,error:{code:r.error?.code,stage:r.error?.details?.stage}}},{method,args}))}
async function ownStatus(){const r=await rpc('status',[scene.parentId,scene.standbyId]);if(!r.ok)throw fail('OWN_STATUS_FAILED');return r.value}
async function journal(){if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(scene.standbyId))throw fail('OWN_ID_GUARD');const path=resolve('/Users/mac/.dsh/profiles/standby-dev/plugin-data/codex-standby/agents',scene.standbyId,'journal.jsonl');if(await realpath(path)!==path)throw fail('OWN_JOURNAL_CANONICAL_GUARD');const bytes=await readFile(path),lines=bytes.toString('utf8').trimEnd().split('\n');const last=JSON.parse(lines.at(-1));if(!Number.isSafeInteger(last.seq))throw fail('OWN_JOURNAL_SEQUENCE');return{sha256:hash(bytes),seq:last.seq,bytes:bytes.length}}
function observeProduction({ allowed }) {
  globalThis.__standbyActionWriteAuthorization = allowed
  let loader
  const seen = new WeakSet(), factories = new WeakSet()
  const state = { root: false, child: false, pluginRestored: false, uncertain: false, pending: 0, guardParent: null, forbidWrites: globalThis.__standbyActionWriteAuthorization !== true }
  globalThis.__standbyUiAction = state
  const install = ctx => {
    state.ctx = ctx
    // Real lifecycle-managed child with explicitly declared generated namespaces.
    ctx.plugin({
      name: 'standby-ui-action-operations-observer',
      inject: ['remote', 'remote.session', 'remote.workspace', 'sessions', 'workspaces', 'uiWorkspace'],
      apply(operationsCtx) {
        state.operationsCtx = operationsCtx
        // Retain only lifecycle-managed public services needed by this run.
        operationsCtx.effect(() => () => { if (state.operationsCtx === operationsCtx) delete state.operationsCtx }, 'UI action operations observer')
      },
    })
    state.parentCreate = { path: 'remote.session.create', stage: 'not-resolved', invocationAttempted: false, receiptReceived: false }
    state.preflight = []
  }
  const wrap = value => {
    if (!value || seen.has(value)) return value
    seen.add(value)
    let originalLoad = value.load
    const load = function (registration) {
      if (registration.id !== 'dsh-codex-standby/client' || factories.has(registration.factory)) return originalLoad.call(this, registration)
      const factory = registration.factory
      const observedFactory = function (require) {
        const exports = factory(require), originalApply = exports.apply
        if (typeof originalApply !== 'function') return exports
        const descriptors = Object.getOwnPropertyDescriptors(exports)
        descriptors.apply = { configurable: true, enumerable: true, writable: true, value(ctx, ...args) {
          state.root = true
          const originalPlugin = ctx.plugin, originalDescriptor = Object.getOwnPropertyDescriptor(ctx, 'plugin')
          let restored = false
          const restore = () => { if (restored) return; restored = true; if (originalDescriptor) Object.defineProperty(ctx, 'plugin', originalDescriptor); else delete ctx.plugin; state.pluginRestored = true }
          Object.defineProperty(ctx, 'plugin', { configurable: true, writable: true, enumerable: originalDescriptor?.enumerable ?? false, value(child, ...pluginArgs) {
            const expected = ['slots', 'layout', 'sessions', 'remote', 'remote.codexStandby']
            if (!child || typeof child.apply !== 'function' || !Array.isArray(child.inject) || child.inject.length !== expected.length || !expected.every(key => child.inject.includes(key))) return originalPlugin.call(ctx, child, ...pluginArgs)
            const childApply = child.apply, childDescriptors = Object.getOwnPropertyDescriptors(child)
            childDescriptors.apply = { configurable: true, writable: true, enumerable: true, value(panelCtx, ...childArgs) { state.child = true; install(panelCtx); return childApply.call(this, panelCtx, ...childArgs) } }
            restore()
            return originalPlugin.call(ctx, Object.create(Object.getPrototypeOf(child), childDescriptors), ...pluginArgs)
          } })
          try { const result = originalApply.call(this, ctx, ...args); if (result && typeof result.then === 'function') return result.then(value => { restore(); return value }, error => { restore(); throw error }); restore(); return result }
          catch (error) { restore(); throw error }
        } }
        return Object.create(Object.getPrototypeOf(exports), descriptors)
      }
      factories.add(observedFactory)
      return originalLoad.call(this, { ...registration, factory: observedFactory })
    }
    Object.defineProperty(value, 'load', { configurable: true, enumerable: true, get: () => load, set: next => { originalLoad = next } })
    return value
  }
  Object.defineProperty(globalThis, '__ModuleLoader__', { configurable: true, get: () => loader, set: value => { loader = wrap(value) } })
}

try{
 timer=setTimeout(()=>{report.deadlineReached=true;process.stdin.destroy();void browser?.close().catch(()=>{})},85000)
 if(await realpath(project)!==await realpath(process.cwd()))throw fail('PROJECT_CWD_GUARD')
 if(await realpath(sourceScene)!==sourceScene)throw fail('SOURCE_SCENE_GUARD')
 scene=JSON.parse(await readFile(sourceScene,'utf8'))
 check('owned-source-scene',scene.runId===sourceRunId&&scene.phase==='native-turn'&&['parentId','standbyId','threadId','turnId'].every(key=>typeof scene[key]==='string'&&scene[key].length>0))
 const hostClaim=JSON.parse(await readFile(resolve(privateDirectory,'action-host-claim-'+runId+'.json'),'utf8'))
 check('matching-host-claim',hostClaim.runId===runId&&hostClaim.hostModuleSha256===hostModuleSha256&&hostClaim.state==='claimed-never-replay'&&hostClaim.kind==='web-access'&&hostClaim.sourceRunId===sourceRunId)
 await privateRecord('action-claim-'+runId+'.json',{runId,sourceRunId,kind:'web-access',state:'claimed-never-replay',at:new Date().toISOString(),hostModuleSha256});claimed=true
 for await(const chunk of process.stdin){raw+=chunk;if(raw.length>16384)throw fail('STDIN_BOUND')}
 const url=new URL(raw.trim());raw='';if(url.origin!=='http://127.0.0.1:19388'||url.pathname!=='/'||url.username||url.password)throw fail('ISOLATED_URL_GUARD')
 const {chromium}=createRequire(resolve(process.env.STANDBY_PROBE_TOOLS??'/tmp/dsh-standby-dev/desktop-probe-tools','package.json'))('playwright')
 browser=await chromium.launch({channel:'chrome',headless:true});const context=await browser.newContext({locale:'en-US'});page=await context.newPage();page.setDefaultTimeout(8000)
 await page.addInitScript(observeProduction,{allowed:false});await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:budget()})
 const welcome=page.getByRole('dialog').filter({hasText:/Preview Notice|预览/});if(await welcome.isVisible())await welcome.getByRole('button',{name:/^(Continue|继续)$/}).click();await page.keyboard.press('Escape')
 await page.waitForFunction(()=>{const ctx=globalThis.__standbyUiAction?.operationsCtx;return ctx&&ctx.get('sessions').list.getSnapshot().phase==='ready'&&ctx.get('workspaces').list.getSnapshot().phase==='ready'},null,{timeout:budget()})
 report.phase='owned-A-preflight';await selectParent(scene.parentId)
 const before=await ownStatus()
 check('owned-A-terminal-no-pending',before.record.agentId===scene.standbyId&&before.record.parentSessionId===scene.parentId&&before.record.codexThreadId===scene.threadId&&before.record.cwdRealpath===project&&['idle','paused'].includes(before.record.execution)&&!before.record.activeTurnId&&before.messages.length===1&&before.messages.every(row=>row.state==='completed')&&before.approvals.every(row=>!['pending','reply_prepared','unknown'].includes(row.state)))
 workspaceId=before.record.workspaceId
 const workspace=await bounded(page.evaluate(({workspaceId,path})=>{const snap=globalThis.__standbyUiAction.operationsCtx.get('workspaces').list.getSnapshot();const rows=snap.items.filter(row=>row.path===path);return snap.phase==='ready'&&rows.length===1&&rows[0].workspaceId===workspaceId},{workspaceId,path:project}))
 check('reuse-owned-A-workspace',workspace)
 const journalBefore=await journal();report.before={statusSha256:hash(JSON.stringify(before)),journal:journalBefore}
 const requests={send:randomUUID(),stop:randomUUID(),approve:randomUUID()},approvalId='synthetic-absent-'+randomUUID()
 check('synthetic-approval-not-present',!before.approvals.some(row=>row.approvalId===approvalId))
 await saveScene('access-intent',{requestIds:requests,approvalId})
 const priorParents=await bounded(page.evaluate(()=>Object.keys(globalThis.__standbyUiAction.operationsCtx.get('sessions').list.getSnapshot().byId)))
 report.phase='one-parent-B-create';report.mutationUncertain=true;report.invocations.parentCreate++
 const created=await bounded(page.evaluate(workspaceId=>globalThis.__standbyUiAction.operationsCtx.get('remote').session.create({workspaceId}),workspaceId))
 if(!created?.ok||typeof created.value?.sessionId!=='string'||created.value.sessionId===scene.parentId||priorParents.includes(created.value.sessionId))throw fail('PARENT_CREATE_UNCONFIRMED')
 parentB=created.value.sessionId;await saveScene('access-parent-B',{requestIds:requests,approvalId});report.mutationUncertain=false
 report.ids={sourceParentSha256:hash(scene.parentId),parentBSha256:hash(parentB),standbySha256:hash(scene.standbyId),workspaceSha256:hash(workspaceId)}
 await selectParent(parentB)
 try{
  const calls=[['status',[parentB,scene.standbyId]],['send',[parentB,scene.standbyId,requests.send,'Synthetic wrong-parent denial probe','queue',false]],['stop',[parentB,scene.standbyId,requests.stop]],['approve',[parentB,scene.standbyId,requests.approve,approvalId,'decline']]]
  for(const[method,args]of calls){report.phase='wrong-parent-'+method;report.invocations[method]++;report.mutationUncertain=method!=='status';const r=await rpc(method,args);const denied=r.ok===false&&r.error?.code==='codexStandby/ACCESS_DENIED'&&r.error.stage==='ownership';check('wrong-parent-'+method+'-ownership-denied',denied,{accessDenied:r.ok===false&&r.error?.code==='codexStandby/ACCESS_DENIED',ownershipStage:r.error?.stage==='ownership'});report.mutationUncertain=false}
  report.phase='forged-identity-status';report.invocations.forgedStatus++
  const forged=await rpc('status',[parentB,scene.standbyId+'/..'])
  check('forged-identity-rejected-before-store-path',forged.ok===false&&forged.error?.code==='codexStandby/ACCESS_DENIED'&&forged.error.stage==='store.identity',{accessDenied:forged.error?.code==='codexStandby/ACCESS_DENIED',storeIdentityStage:forged.error?.stage==='store.identity'})
 }finally{
  report.phase='owned-A-postflight';await selectParent(scene.parentId);const after=await ownStatus(),journalAfter=await journal();report.after={statusSha256:hash(JSON.stringify(after)),journal:journalAfter};await selectParent(parentB)
  check('owned-A-public-status-unchanged',report.before.statusSha256===report.after.statusSha256)
  check('owned-A-journal-bytes-and-sequence-unchanged',journalBefore.sha256===journalAfter.sha256&&journalBefore.seq===journalAfter.seq&&journalBefore.bytes===journalAfter.bytes)
 }
 report.pass=true;report.phase='completed'
}catch(error){report.failureCode=/^[A-Z0-9_]{1,100}$/.test(error?.probeCode??'')?error.probeCode:'ACCESS_PROBE_FAILED';report.safeErrorName=['Error','TimeoutError','TypeError'].includes(error?.name)?error.name:'OtherError';report.failureSha256=hash(String(error?.message??error))}
finally{clearTimeout(timer);raw='';if(browser)await Promise.race([browser.close().catch(()=>{}),new Promise(r=>setTimeout(r,1000))]);await writeFile(resolve(directory,'result-action-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+runId+'.json'),JSON.stringify(report,null,2),{flag:'wx',mode:0o600});console.log(JSON.stringify({kind:report.kind,runId,pass:report.pass,checkCount:report.checks.length}));process.exitCode=report.pass?0:1}
