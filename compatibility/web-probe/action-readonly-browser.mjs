// Read-only diagnostic of one explicitly owned synthetic scene. Never sends or creates.
import {createRequire} from 'node:module'
import {createHash,randomUUID} from 'node:crypto'
import {readFile,writeFile,realpath} from 'node:fs/promises'
import {dirname,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
const flags=process.argv.slice((process.argv[1]??'').startsWith('--')?1:2).filter(x=>x!=='--')
if(flags.length!==1||!/^--host-module-sha256=[a-f0-9]{64}$/.test(flags[0]))throw Error('Reviewed host hash required')
const hostModuleSha256=flags[0].split('=')[1], runId=randomUUID(), sceneRunId='b7bb7506-8817-4a89-bdb5-46a2903a0f8e'
const scenePath='/Users/mac/.dsh/profiles/standby-dev/plugin-data/web-probe-claims/scene-native-turn-b7bb7506-8817-4a89-bdb5-46a2903a0f8e-2026-10-11T10-23-44-355Z.json'
const directory=dirname(fileURLToPath(import.meta.url)), hash=value=>createHash('sha256').update(String(value)).digest('hex')
const safe=value=>typeof value==='string'&&/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value)?value:'other-'+hash(value)
function syntheticCommandDisplayForms(command) {
  const single = `'${command.replaceAll("'", "'\\''")}'`
  const double = `"${command.replace(/[\\"$`]/g, value => `\\${value}`)}"`
  return [{ form: 'literal', value: command }, ...['/bin/sh', '/bin/bash', '/bin/zsh'].flatMap(shell => [{ form: `${shell}:single`, value: `${shell} -lc ${single}` }, { form: `${shell}:double`, value: `${shell} -lc ${double}` }])]
}
const started=Date.now(),deadline=started+55000
const report={kind:'web-action-readonly',runId,sceneRunId,at:new Date().toISOString(),hostModuleSha256,browserModuleSha256:hash(await readFile(fileURLToPath(import.meta.url))),pass:false,noDomainWrites:true,steps:[],dom:{},phase:'initializing'}
let browser,page,raw='',timer,scene,state,output,events
const timeout=()=>Math.max(1,Math.min(3000,deadline-Date.now()))
async function bounded(promise){let t;try{return await Promise.race([promise,new Promise((_,reject)=>{t=setTimeout(()=>reject(Object.assign(Error('Bounded timeout'),{name:'TimeoutError'})),timeout())})])}finally{clearTimeout(t)}}
async function step(id,fn){report.phase=id;const at=Date.now();try{const value=await bounded(Promise.resolve().then(fn));report.steps.push({id,ok:true,elapsedMs:Date.now()-at});return value}catch(error){report.steps.push({id,ok:false,elapsedMs:Date.now()-at,safeErrorName:safe(error?.name),errorSha256:hash(error?.message??error)});return undefined}}
async function rpc(method,args){const arity={status:2,output:5,events:4};if(args.length!==arity[method])throw Error('Readonly RPC guard');const r=await bounded(page.evaluate(async ({method,args})=>globalThis.__standbyUiAction.ctx.get('remote').codexStandby[method](...args),{method,args}));if(!r?.ok)throw Error('Public readonly RPC failed');return r.value}
async function pages(method){let cursor;const seen=new Set(),items=[];let partial=false,error=false;for(let n=0;n<12;n++){const r=await rpc(method,method==='output'?[scene.parentId,scene.standbyId,scene.turnId,cursor,100]:[scene.parentId,scene.standbyId,cursor,100]);items.push(...(method==='output'?r.items:r.events));partial ||= r.partial===true;error ||= !!r.errorCode;if(!r.nextCursor)return {items,complete:true,partial,error,pageCount:n+1};if(seen.has(r.nextCursor))throw Error('Cursor loop');seen.add(r.nextCursor);cursor=r.nextCursor}throw Error('Page bound')}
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

try {
 timer=setTimeout(()=>{report.deadlineReached=true;process.stdin.destroy();void browser?.close().catch(()=>{})},55000)
 report.phase='read-owned-scene'
 if(await realpath(scenePath)!==scenePath)throw Error('Scene path must be canonical')
 scene=JSON.parse(await readFile(scenePath,'utf8'))
 if(scene.runId!==sceneRunId||scene.phase!=='native-turn'||!['parentId','standbyId','threadId','turnId'].every(k=>typeof scene[k]==='string'&&scene[k].length>0))throw Error('Owned scene guard')
 report.ids=Object.fromEntries(['parentId','standbyId','threadId','turnId'].map(k=>[k+'Sha256',hash(scene[k])]))
 report.phase='read-authenticated-stdin'
 for await(const chunk of process.stdin){raw+=chunk;if(raw.length>16384)throw Error('Stdin bound')}
 const url=new URL(raw.trim());raw='';if(url.origin!=='http://127.0.0.1:19388'||url.pathname!=='/'||url.username||url.password)throw Error('Isolated URL required')
 const {chromium}=createRequire(resolve(process.env.STANDBY_PROBE_TOOLS??'/tmp/dsh-standby-dev/desktop-probe-tools','package.json'))('playwright')
 report.phase='browser-launch'
 browser=await chromium.launch({channel:'chrome',headless:true});const context=await browser.newContext({locale:'en-US'});page=await context.newPage();page.setDefaultTimeout(2500)
 report.phase='public-ui-bootstrap'
 await page.addInitScript(observeProduction,{allowed:false});await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:10000})
 const welcome=page.getByRole('dialog').filter({hasText:/Preview Notice|预览/});if(await welcome.isVisible())await welcome.getByRole('button',{name:/^(Continue|继续)$/}).click()
 await page.keyboard.press('Escape')
 report.phase='public-services-ready'
 await page.waitForFunction(()=>globalThis.__standbyUiAction?.operationsCtx?.get('sessions').list.getSnapshot().phase==='ready',null,{timeout:10000})
 report.phase='select-owned-parent'
 await page.evaluate(id=>globalThis.__standbyUiAction.operationsCtx.get('uiWorkspace').openSession(id),scene.parentId)
 await page.waitForFunction(id=>{const rows=Object.values(globalThis.__standbyUiAction.ctx.get('sessions').list.getSnapshot().byId).filter(r=>(r.retainedBy.mainView??0)>0);return rows.length===1&&rows[0].id===id},scene.parentId,{timeout:10000})
 state=await step('public-status',()=>rpc('status',[scene.parentId,scene.standbyId]))
 output=await step('public-output-all-pages',()=>pages('output'))
 events=await step('public-events-all-pages',()=>pages('events'))
 const prefix='STANDBY_WEB_ACTION_'+sceneRunId.replaceAll('-',''),oldAnswer=prefix+'_OLD'
 const filePath='/Users/mac/d/dsh-subagents/dsh-codex-standby/package.json'
  const validationCode = 'const fs=require("node:fs"),assert=require("node:assert/strict");const p=JSON.parse(fs.readFileSync("/Users/mac/d/dsh-subagents/dsh-codex-standby/package.json","utf8"));assert.equal(p.name,"dsh-codex-standby");assert.equal(p.version,"0.3.0-dev.1")'
  const command = `sleep 2 && sed -n '1,3p' '${filePath}' && '/Users/mac/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node' -e '${validationCode}' && printf '${prefix}_BEGIN\\n' && sleep 20 && printf '${prefix}_END\\n'`
 const expectedLines=['{','  "name": "dsh-codex-standby",','  "version": "0.3.0-dev.1",',prefix+'_BEGIN',prefix+'_END']
 if(state)report.status={execution:safe(state.record.execution),lifecycle:safe(state.record.lifecycle),sameThread:state.record.codexThreadId===scene.threadId,activeTurn:!!state.record.activeTurnId,messageCount:state.messages.length,messageStates:state.messages.map(r=>safe(r.state)),pendingApprovalCount:state.approvals.filter(r=>['pending','reply_prepared'].includes(r.state)).length,outcomes:state.outcomes.map(r=>({status:safe(r.status),sameTurn:r.turnId===scene.turnId})),oldAnswerMatched:state.record.lastOutcome?.text===oldAnswer}
 if(output){const commands=output.items.filter(r=>r.kind==='commandExecution');report.output={complete:output.complete,partial:output.partial,error:output.error,pageCount:output.pageCount,count:output.items.length,kinds:[...new Set(output.items.map(r=>safe(r.kind)))],commands:commands.map(r=>({completed:r.completed,truncated:r.truncated,displayMatched:syntheticCommandDisplayForms(command).some(form=>form.value===r.details?.command),exitCode:typeof r.details?.exitCode==='number'?r.details.exitCode:null,sameTurn:r.turnId===scene.turnId,textSha256:hash(r.text),exactFiveLines:JSON.stringify((r.text??'').trimEnd().split(/\r?\n/))===JSON.stringify(expectedLines)})),oldAnswerPresent:output.items.some(r=>r.kind==='agentMessage'&&r.text===oldAnswer)}}
 if(events)report.events={complete:events.complete,count:events.items.length,pageCount:events.pageCount,kinds:[...new Set(events.items.map(r=>safe(r.kind)))],dataTypes:[...new Set(events.items.map(r=>safe(r.data?.type)))],dataKinds:[...new Set(events.items.map(r=>safe(r.data?.kind)))]}
 const panel=page.getByTestId('codex-standby-panel')
 await step('open-panel',async()=>{if(!await panel.isVisible())await page.getByText('Codex standby',{exact:true}).click();await panel.getByRole('heading',{name:'Create standby',exact:true}).waitFor()})
 const ownName='Web UI action '+sceneRunId.slice(0,8)
 await step('choose-owned-standby',async()=>{const row=panel.getByRole('complementary',{name:'Standby directory'}).getByRole('button').filter({has:page.locator('strong').filter({hasText:new RegExp('^'+ownName+'$')})});report.dom.ownedRows=await row.count();await row.click();await panel.locator('main').getByRole('heading',{name:ownName,exact:true}).waitFor()})
 const card=panel.locator('main details').filter({has:page.locator('summary').filter({hasText:/^Command ·/})}).first()
 const form=panel.locator('form').filter({has:page.getByLabel('Message Codex standby',{exact:true})})
 await step('dom-counts',async()=>{for(const [k,l] of Object.entries({main:panel.locator('main'),details:panel.locator('main details'),summaries:panel.locator('main details summary'),commandExact:panel.locator('main details summary').filter({hasText:/^Command ·/}),commandContains:panel.locator('main details summary').filter({hasText:/Command/}),card,pre:card.locator('pre'),message:panel.getByLabel('Message Codex standby',{exact:true}),forms:panel.locator('form'),relativeForm:form,delivery:panel.getByLabel('Delivery mode',{exact:true}),checkboxes:panel.getByRole('checkbox'),send:form.getByRole('button',{name:'Send',exact:true})}))report.dom[k]=await l.count()})
 await step('current-card-wait',()=>card.waitFor({timeout:2500}))
 await step('current-card-open',async()=>{if(!await card.evaluate(n=>n.open))await card.locator('summary').click()})
 await step('current-pre-BEGIN',()=>card.locator('pre').first().filter({hasText:prefix+'_BEGIN'}).waitFor({timeout:2500}))
 await step('ui-command-exact-five-lines',async()=>{const text=await card.locator('pre').first().innerText();report.dom.commandExactFiveLines=JSON.stringify(text.trimEnd().split(/\r?\n/))===JSON.stringify(expectedLines)})
 await step('ui-original-final-answer',async()=>{const answer=panel.locator('main pre').filter({hasText:new RegExp('^'+oldAnswer+'$')});report.dom.originalFinalAnswerExactCount=await answer.count();await answer.first().waitFor({timeout:2500});report.dom.originalFinalAnswerVisible=await answer.first().isVisible()})
 await step('textarea-visible-enabled',async()=>{const l=panel.getByLabel('Message Codex standby',{exact:true});report.dom.textareaVisible=await l.isVisible();report.dom.textareaEnabled=await l.isEnabled()})
 // Authorized local draft changes only; clear using a held element, never submit.
 if(state&&['idle','paused'].includes(state.record.execution)&&!state.record.activeTurnId&&state.messages.every(row=>row.state==='completed')&&state.approvals.every(row=>!['pending','reply_prepared'].includes(row.state))){
  await step('local-draft-label-diagnostic',async()=>{
   const stableForm=panel.locator('main > form').filter({has:page.locator('textarea')}),textarea=stableForm.locator('textarea'),exactLabel=panel.getByLabel('Message Codex standby',{exact:true})
   const hintText='Best effort at the next step boundary. It may not interrupt a running command.',draft='READONLY_LOCAL_DRAFT_LABEL_PROBE',observation={}
   report.localDraft=observation
   const counts=async()=>({exactLabel:await exactLabel.count(),exactTextboxRole:await panel.getByRole('textbox',{name:'Message Codex standby',exact:true}).count(),relativeForm:await form.count(),stableForm:await stableForm.count(),stableTextarea:await textarea.count(),stableSend:await stableForm.getByRole('button',{name:'Send',exact:true}).count(),relativeHint:await form.getByText(hintText,{exact:true}).count(),stableHint:await stableForm.getByText(hintText,{exact:true}).count()})
   observation.before=await counts()
   if(observation.before.stableForm!==1||observation.before.stableTextarea!==1||observation.before.stableSend!==1)throw Error('Stable owned form uniqueness guard')
   const heldTextarea=await textarea.elementHandle()
   if(!heldTextarea)throw Error('Missing owned textarea')
   observation.originalEmpty=await heldTextarea.inputValue()===''
   if(!observation.originalEmpty)throw Error('Fresh local draft must be empty')
   const delivery=stableForm.getByLabel('Delivery mode',{exact:true}),originalDelivery=await delivery.inputValue()
   try {
    await heldTextarea.fill(draft)
    await delivery.selectOption('steer')
    observation.after=await counts()
    observation.textareaTextContentMatch=await heldTextarea.evaluate((node,text)=>node.textContent===text,draft)
    observation.labelTextStartsWithExpected=await heldTextarea.evaluate(node=>node.closest('label')?.textContent?.trim().startsWith('Message Codex standby')===true)
    observation.draftValueMatch=await heldTextarea.inputValue()===draft
    observation.stableHintVisible=await stableForm.getByText(hintText,{exact:true}).isVisible()
    observation.relativeHintVisible=await form.getByText(hintText,{exact:true}).isVisible()
   } finally {
    await heldTextarea.fill('')
    observation.restoredEmpty=await heldTextarea.inputValue()===''
    await delivery.selectOption(originalDelivery)
    observation.deliveryRestored=await delivery.inputValue()===originalDelivery
    observation.restored=await counts()
    await heldTextarea.dispose()
   }
  })
 }else report.deliverySelectionSkipped='owned-turn-not-confirmed-quiescent'
 report.pass=!!state&&!!output?.complete&&!!events?.complete
}catch(error){report.safeErrorName=safe(error?.name);report.failureSha256=hash(error?.message??error)}finally{
 clearTimeout(timer);raw='';if(browser)await Promise.race([browser.close().catch(()=>{}),new Promise(r=>setTimeout(r,1000))]);report.elapsedMs=Date.now()-started
 await writeFile(resolve(directory,'result-action-readonly-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+runId+'.json'),JSON.stringify(report,null,2),{flag:'wx',mode:0o600})
 console.log(JSON.stringify({kind:report.kind,runId,pass:report.pass,checkCount:report.steps.length}));process.exitCode=report.pass?0:1
}
