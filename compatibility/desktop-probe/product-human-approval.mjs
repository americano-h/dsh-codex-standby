// Preparation only: optional public Host helper. Never install/run this file automatically.
// prepare-approval creates one ready-only synthetic scene; preflightOnly and monitor are read-only.
// Keep this helper/preset and the production plugin alive until owned resources are reviewed.
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'codex-standby-product-human-approval'
export const inject = ['connection', 'webServer', 'subprocess', 'agentPresets', 'loader', 'sessions', 'agents']
const root = '/tmp/dsh-standby-dev/desktop-approval-checkpoints'
const checkpointName = /^checkpoint-product-human-approval-[a-f0-9-]{36}\.json$/
const sha = value => createHash('sha256').update(String(value)).digest('hex')
const validSha = value => /^[a-f0-9]{64}$/.test(value ?? '')
async function readPrivate(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > 16384 || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error('UNSAFE_CHECKPOINT')
    return JSON.parse(await file.readFile('utf8'))
  } finally { await file.close() }
}
export function apply(ctx, config = {}) {
  const keys = ['enabled', 'mode', 'headed', 'expectedMainSha256', 'sourcePreset', 'scene', 'checkpointPath', 'preflightOnly']
  if (config.enabled !== true || Object.keys(config).some(key => !keys.includes(key)) || !['prepare-approval', 'monitor'].includes(config.mode) || !validSha(config.expectedMainSha256) || (config.headed !== undefined && typeof config.headed !== 'boolean')) throw new Error('EXPLICIT_MODE_AND_KNOWN_MAIN_REQUIRED')
  if (config.mode === 'prepare-approval' && (!['allow-once', 'decline', 'expiry-observe'].includes(config.scene) || config.checkpointPath !== undefined || (config.sourcePreset !== undefined && (typeof config.sourcePreset !== 'string' || !config.sourcePreset)))) throw new Error('ONE_EXPLICIT_FRESH_SCENE_REQUIRED')
  if (config.preflightOnly !== undefined && typeof config.preflightOnly !== 'boolean') throw new Error('PREFLIGHT_FLAG_INVALID')
  if (config.mode === 'monitor' && (typeof config.checkpointPath !== 'string' || config.sourcePreset !== undefined || config.scene !== undefined || config.preflightOnly !== undefined)) throw new Error('MONITOR_REQUIRES_ONLY_EXISTING_CHECKPOINT')
  const directory = dirname(fileURLToPath(import.meta.url)), invocationId = randomUUID()
  const lifetime = new AbortController()
  const report = { kind: 'production-human-approval-host', invocationId, at: new Date().toISOString(), mode: config.mode, preflightOnly: config.preflightOnly === true, pass: false, humanUiPositive: false, liveAcceptance: 'unverified' }
  let child, timer, watchdog, done, unregister, tail = ''
  const run = async () => {
    let stdoutHash, stderrHash, stdoutBytes = 0, stderrBytes = 0
    try {
      lifetime.signal.throwIfAborted()
      const mains = ctx.sessions.list().filter(row => sha(row.id) === config.expectedMainSha256)
      if (mains.length !== 1) throw new Error('KNOWN_MAIN_NOT_LIVE')
      const profile = ctx.get('profileContext')
      if (typeof profile?.dir !== 'string') throw new Error('PUBLIC_PROFILE_UNAVAILABLE')
      const path = config.mode === 'prepare-approval' ? join(root, `checkpoint-product-human-approval-${invocationId}.json`) : resolve(config.checkpointPath)
      if (dirname(path) !== root || !checkpointName.test(path.split('/').at(-1))) throw new Error('CHECKPOINT_PATH_INVALID')
      const privateDirectory = async () => {
        const info = await lstat(root)
        if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid() || (info.mode & 0o077) || await realpath(root) !== join(await realpath(dirname(root)), root.split('/').at(-1))) throw new Error('CHECKPOINT_ROOT_NOT_PRIVATE')
      }
      report.checkpointPath = path
      let checkpoint = null, sourcePreset, preset, plugins, appendedRows = 0
      if (config.mode === 'monitor') {
        await privateDirectory()
        checkpoint = await readPrivate(path)
        if (checkpoint.kind !== 'production-human-approval-checkpoint' || checkpoint.schema !== 1 || checkpoint.profileSha256 !== sha(profile.dir) || checkpoint.prepareHostPid !== process.pid || !['ready', 'approval_pending', 'terminal_observed'].includes(checkpoint.phase)) throw new Error('SAME_LIVE_HOST_OWNED_CHECKPOINT_REQUIRED')
      } else {
        sourcePreset = config.sourcePreset ?? ctx.agentPresets.defaultId
        const document = await ctx.agentPresets.readDocument(sourcePreset)
        const yaml = await ctx.loader.import('js-yaml'), include = await ctx.loader.import('@deepseek-ai/cordis-plugin-include')
        const load = yaml.load ?? yaml.default?.load
        if (typeof load !== 'function' || !include.entryListSchema) throw new Error('PUBLIC_PRESET_PARSER_UNAVAILABLE')
        plugins = load(document.content, { schema: include.entryListSchema })
        if (!Array.isArray(plugins)) throw new Error('PRESET_DOCUMENT_INVALID')
        const rows = values => values.flatMap(row => [row, ...rows(Array.isArray(row.config?.plugins) ? row.config.plugins : [])])
        const toolRows = rows(plugins).filter(row => row.name === 'dsh-codex-standby/tools')
        if (toolRows.length > 1 || toolRows.some(row => row.disabled || (row.config?.toolPrefix ?? 'codex_standby_') !== 'codex_standby_')) throw new Error('PUBLIC_STANDBY_TOOLS_PRESET_UNSUPPORTED')
        if (!toolRows.length) { plugins.push({ id: `standby-tools-${invocationId}`, name: 'dsh-codex-standby/tools', config: { toolPrefix: 'codex_standby_' } }); appendedRows = 1 }
        preset = `standby-human-approval-preset-${invocationId}`
      }
      lifetime.signal.throwIfAborted()
      stdoutHash = createHash('sha256'); stderrHash = createHash('sha256')
      child = ctx.subprocess.spawn({ argv: [process.execPath, join(directory, 'product-human-approval-browser.mjs')], cwd: directory, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: lifetime.signal, graceMs: 1000 })
      let preflightTail = '', preflightSeen = false, continuation
      child.stdout.on('data', chunk => {
        stdoutHash.update(chunk); stdoutBytes += Buffer.byteLength(chunk); tail = (tail + String(chunk)).slice(-16384)
        if (config.mode !== 'prepare-approval' || preflightSeen) return
        if (config.preflightOnly === true) return // Never register or send a preparation continuation.
        preflightTail = (preflightTail + String(chunk)).slice(-16384)
        const lines = preflightTail.split(/\r?\n/); preflightTail = lines.pop() ?? ''
        for (const line of lines) {
          let value; try { value = JSON.parse(line) } catch { continue }
          if (value.kind !== 'production-human-approval-preflight' || value.invocationId !== invocationId || value.mainSha256 !== config.expectedMainSha256 || value.sourcePresetSha256 !== sha(sourcePreset) || value.pass !== true) continue
          preflightSeen = true
          continuation = (async () => {
            lifetime.signal.throwIfAborted()
            await mkdir(root, { recursive: true, mode: 0o700 }); await privateDirectory()
            unregister = await ctx.agentPresets.register({ id: preset, name: 'Synthetic human approval acceptance', plugins })
            if (!(await ctx.agentPresets.list()).some(row => row.id === preset && !row.broken)) throw new Error('COPIED_PRESET_UNUSABLE')
            report.preset = { sourceSha256: sha(sourcePreset), copiedSha256: sha(preset), copiedTopLevelRows: plugins.length - appendedRows, appendedRows }
            lifetime.signal.throwIfAborted()
            child.stdin.end(JSON.stringify({ kind: 'preparation-resources-ready', invocationId, preset }) + '\n')
          })().catch(error => { report.preparationFailureSha256 = sha(error?.message ?? error); lifetime.abort(); child.terminate() })
        }
      })
      child.stderr.on('data', chunk => { stderrHash.update(chunk); stderrBytes += Buffer.byteLength(chunk) })
      watchdog = setTimeout(() => { report.deadlineReached = true; lifetime.abort(); child.terminate() }, 180000)
      child.stdin.write(JSON.stringify({ url: ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`), mode: config.mode, preflightOnly: config.preflightOnly === true, headed: config.headed === true, expectedMainSha256: config.expectedMainSha256, scene: config.scene, runId: invocationId, checkpointPath: path, checkpoint, sourcePreset, preset, hostPid: process.pid, profileSha256: sha(profile.dir) }) + '\n')
      if (config.mode === 'monitor' || config.preflightOnly === true) child.stdin.end()
      const outcome = await child.done
      if (continuation) await continuation
      report.outcome = { exitCode: outcome.exitCode, signal: outcome.signal }
      for (const line of tail.trim().split(/\r?\n/).reverse()) {
        try {
          const value = JSON.parse(line), resultFile = typeof value.resultFile === 'string' ? resolve(value.resultFile) : ''
          if (value.kind !== 'production-human-approval-browser' || value.invocationId !== invocationId || value.mode !== config.mode || typeof value.pass !== 'boolean' || dirname(resultFile) !== directory || !/^result-product-human-approval-[a-f0-9TZ.-]+\.json$/.test(resultFile.split('/').at(-1))) continue
          report.summary = { pass: value.pass, phase: value.phase, resultFile }; break
        } catch { /* Preserve only validated sanitized receipts. */ }
      }
      if (config.preflightOnly === true) {
        report.pass = report.summary?.pass === true && report.summary.phase === 'preflight_observed' && outcome.exitCode === 0
        report.passMeaning = 'Read-only browser current-main and preset guards; no synthetic resources provisioned; A09 unverified.'
        return
      }
      if (!preflightSeen && config.mode === 'prepare-approval') throw new Error('BROWSER_PREFLIGHT_NOT_COMPLETED')
      const saved = await readPrivate(path)
      if (saved.kind !== 'production-human-approval-checkpoint' || saved.profileSha256 !== sha(profile.dir) || saved.prepareHostPid !== process.pid) throw new Error('CHECKPOINT_IDENTITY_CHANGED')
      // Public Agent scope and registry; no private model request body or native store read.
      if (saved.parentId) {
        const agent = ctx.agents.get(saved.parentId)
        if (!agent || agent.id !== saved.parentId) throw new Error('OWNED_PARENT_NOT_LIVE')
        const schemas = agent.ctx.tools.schemas(agent)
        const names = schemas.map(row => row.name).filter(value => value.startsWith('codex_standby_')).sort()
        report.visibleStandbyTools = names
        report.modelApprovalEntryAbsent = names.includes('codex_standby_create') && names.includes('codex_standby_send') && !names.some(value => /approv|decision|permission/i.test(value))
        if (!report.modelApprovalEntryAbsent) throw new Error('MODEL_APPROVAL_ENTRY_PRESENT_OR_TOOLS_MISSING')
      }
      report.pass = report.summary?.pass === true && outcome.exitCode === 0
    } catch (caught) {
      const message = String(caught?.message ?? caught)
      report.failure = { code: /^[A-Z_]+$/.test(message) ? message : 'HOST_RUN_FAILED', messageSha256: sha(message) }
    } finally {
      clearTimeout(watchdog)
      if (child) {
        child.terminate()
        try { report.exited = await child.waitForExit(AbortSignal.timeout(5000)) } catch (caught) { report.exitErrorSha256 = sha(caught?.message ?? caught) }
      }
      report.cancelled = lifetime.signal.aborted
      report.pass &&= report.exited === true && !report.cancelled
      report.stdoutBytes = stdoutBytes; report.stderrBytes = stderrBytes
      if (stdoutHash) report.stdoutSha256 = stdoutHash.digest('hex')
      if (stderrHash) report.stderrSha256 = stderrHash.digest('hex')
      report.syntheticResourcesRetained = !!unregister || config.mode === 'monitor'
      report.keepHelperPresetAndProductionPluginAliveUntilManualReview = true
      tail = ''
      await writeFile(join(directory, `result-product-human-approval-host-${new Date().toISOString().replace(/[:.]/g, '-')}-${invocationId}.json`), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
    }
  }
  ctx.effect(() => async () => {
    clearTimeout(timer); lifetime.abort(); child?.terminate()
    if (done) await done.catch(() => {})
    // No archive, stop, approval reply, or explicit preset retirement on helper disposal.
    // A runtime preset still disappears on Host restart; pending approval then expires.
    if (unregister) ctx.logger.warn('Retained human approval scene: review owned resources before disabling its helper or restarting the Host.')
  }, 'human approval observer cleanup')
  timer = setTimeout(() => { done = run(); done.catch(() => ctx.logger.warn('Human approval helper evidence write failed.')) }, 0)
}
