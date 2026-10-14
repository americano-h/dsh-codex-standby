import type { Context } from '@deepseek-ai/cordis'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { apply as launchProductBrowser } from './product-host.mjs'
import { run as runDesktopRecovery } from '../codex-protocol/desktop-recovery.mjs'

export const name = 'codex-standby-desktop-probe'
import CodexStandbyProbe, {configureApprovalProbe,configureDirectSendProbe} from '/tmp/dsh-standby-dev/typert-probe/packages/probe/lib/types/index.js'
import {createApprovalProbe} from './approval.mjs'
import {createDirectSendProbe} from './direct-send.mjs'
import {attachReadOnlyLifecycleProbe} from './lifecycle.mjs'
import {runActualLifecycle} from './actual-lifecycle.mjs'
import {runEnvironmentProbe} from './environment.mjs'
import { TYPERT } from '/tmp/dsh-standby-dev/typert-probe/packages/probe/lib/typert.host.js'
export const inject = ['connection', 'webServer', 'subprocess', 'workspaceRegistry', 'typert', 'tools', 'sessionPersistence', 'storageDomain']

export async function apply(ctx: Context, config: {attempt?: number} = {}) {
  if (config.attempt === 19) {
    const rows = [...ctx.loader.entries()].map(row => ({id:row.options?.id,name:row.options?.name,state:row.fiber?.state}))
    await writeFile('/tmp/dsh-standby-dev/product-loader-diagnostics.json', JSON.stringify({time:new Date().toISOString(),rows},null,2),{mode:0o600})
    await launchProductBrowser(ctx,{mode:'smoke'})
    return
  }
  await mkdir('/tmp/dsh-standby-dev/desktop-probe-results', {recursive: true, mode: 0o700})
  await writeFile('/tmp/dsh-standby-dev/desktop-probe-results/entry.json', JSON.stringify({build:'v9', attempt:config.attempt}), {mode:0o600})
  try { ctx.typert.register(TYPERT) } catch (error) {
    await writeFile('/tmp/dsh-standby-dev/desktop-probe-results/registration.json', JSON.stringify({build:'v9', error:String(error)}), {mode:0o600})
    if (!ctx.typert.local.list().some(row => row.endpoint?.includes('codexStandbyProbe'))) throw error
  }
  ctx.plugin(CodexStandbyProbe)
  const archiveProbe=attachReadOnlyLifecycleProbe(ctx)
  await writeFile('/tmp/dsh-standby-dev/desktop-probe-results/lifecycle.json',JSON.stringify(archiveProbe.snapshot()),{mode:0o600})
  ctx.on('dispose',archiveProbe.dispose)
  const lifecycle = new AbortController()
  const approval = createApprovalProbe(ctx, {signal:lifecycle.signal,outputDir:'/Users/mac/d/dsh-subagents/dsh-codex-standby/compatibility/desktop-probe'})
  configureApprovalProbe(approval)
  const direct=createDirectSendProbe(ctx,{signal:lifecycle.signal,outputDir:'/Users/mac/d/dsh-subagents/dsh-codex-standby/compatibility/desktop-probe'})
  configureDirectSendProbe(direct)
  const archiveRun = config.attempt === 16 ? runActualLifecycle(ctx,{node:'/opt/homebrew/bin/node',outputDir:'/Users/mac/d/dsh-subagents/dsh-codex-standby/compatibility/desktop-probe',signal:lifecycle.signal}) : Promise.resolve()
  const approvalRun = config.attempt === 14 ? approval.run() : Promise.resolve()
  const environmentRun=config.attempt===18?runEnvironmentProbe(ctx,{node:'/opt/homebrew/bin/node',outputDir:'/Users/mac/d/dsh-subagents/dsh-codex-standby/compatibility/desktop-probe',signal:lifecycle.signal}):Promise.resolve()
  const recovery = config.attempt === 8 ? runDesktopRecovery(ctx, {node: '/opt/homebrew/bin/node', outputDir: '/Users/mac/d/dsh-subagents/dsh-codex-standby/compatibility/codex-protocol', signal: lifecycle.signal}).catch(async error => {
    await writeFile('/tmp/dsh-standby-dev/desktop-probe-results/recovery-launch.json', JSON.stringify({error: String(error).replace(/https?:\/\/\S+/g, '<url>')}), {mode: 0o600})
  }) : Promise.resolve()
  ctx.on('dispose', async () => { lifecycle.abort(); await recovery; await approvalRun; await archiveRun; await environmentRun; await direct.dispose() })
  const resultDir = '/tmp/dsh-standby-dev/desktop-probe-results'
  await mkdir(resultDir, {recursive: true, mode: 0o700})
  const evidence = {build: 'probe-v8', attempt: config.attempt, type: 'desktop-host-result', pid: process.pid, version: '0.2.0-rc.2', time: new Date().toISOString(), loaded: true, subprocessAvailable: !!ctx.subprocess, archiveRegistryAvailable: Array.isArray(ctx.workspaceRegistry.archivedSessionIds), profileContextAvailable:!!ctx.profileContext?.dir, profileDataDirectoryDerived: ctx.profileContext?.dir ? join(ctx.profileContext.dir,'plugin-data','codex-standby').startsWith(ctx.profileContext.dir) : false}
  await writeFile(join(resultDir, 'host.json'), JSON.stringify(evidence, null, 2), {mode: 0o600})
  const child = ctx.subprocess.spawn({argv: ['/opt/homebrew/bin/node', '/Users/mac/d/dsh-subagents/dsh-codex-standby/compatibility/desktop-probe/browser.mjs', ...(config.attempt===14?['--approval']:[]),...(config.attempt===17?['--direct']:[])], cwd: '/tmp/dsh-standby-dev', stdio: {stdin: 'pipe', stdout: 'pipe', stderr: 'pipe'}, graceMs: 1000})
  const url = ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`)
  child.stdin!.end(url)
  let output = ''
  child.stdout!.on('data', chunk => { output += String(chunk) })
  child.stderr!.on('data', chunk => { output += String(chunk).replace(/https?:\/\/\S+/g, '<url>') })
  const done = child.done.then(async outcome => {
    child.terminate()
    const stopped = await child.waitForExit(AbortSignal.timeout(10000))
    await writeFile(join(resultDir, `browser-attempt-${config.attempt??0}.json`), JSON.stringify({outcome, stopped, output}, null, 2), {mode: 0o600,flag:'wx'})
  }, async error => {
    await writeFile(join(resultDir, `browser-attempt-${config.attempt??0}.json`), JSON.stringify({failure: String(error).replace(/https?:\/\/\S+/g, '<url>')}, null, 2), {mode: 0o600})
  })
  ctx.on('dispose', async () => { child.terminate(); await done })
}
