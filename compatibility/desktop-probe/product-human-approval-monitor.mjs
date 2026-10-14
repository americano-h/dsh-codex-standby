// Independent read-only monitor of an existing ready checkpoint. Review before mounting.
// Keep the original preparation helper/preset and production plugin alive.
import { constants } from 'node:fs'
import { lstat, open, realpath, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
export const name = 'codex-standby-product-human-approval-monitor'
export const inject = ['connection', 'webServer', 'subprocess', 'sessions', 'agents']
const root = '/tmp/dsh-standby-dev/desktop-approval-checkpoints'
const checkpointName = /^checkpoint-product-human-approval-[a-f0-9-]{36}\.json$/
const knownMainSha = '33973ac86dfa9a5573c8c1c7f264808a6c3faabba5f94d16e5eb28e2f9fbf91d'
const sha = value => createHash('sha256').update(String(value)).digest('hex')
async function readPrivate(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > 16384 || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error('UNSAFE_CHECKPOINT')
    return JSON.parse(await file.readFile('utf8'))
  } finally { await file.close() }
}
export function apply(ctx, config = {}) {
  const keys = ['enabled', 'mode', 'headed', 'expectedMainSha256', 'checkpointPath']
  if (config.enabled !== true || config.mode !== 'monitor' || Object.keys(config).some(key => !keys.includes(key)) || config.expectedMainSha256 !== knownMainSha || typeof config.checkpointPath !== 'string' || (config.headed !== undefined && typeof config.headed !== 'boolean')) throw new Error('MONITOR_ONLY_EXISTING_CHECKPOINT_REQUIRED')
  const directory = dirname(fileURLToPath(import.meta.url)), invocationId = randomUUID()
  const lifetime = new AbortController()
  const report = { kind: 'production-human-approval-monitor-host', invocationId, at: new Date().toISOString(), mode: 'monitor', pass: false, humanUiPositive: false, liveAcceptance: 'unverified' }
  let child, timer, watchdog, done, tail = ''
  const run = async () => {
    let stdoutHash, stderrHash, stdoutBytes = 0, stderrBytes = 0
    try {
      lifetime.signal.throwIfAborted()
      if (ctx.sessions.list().filter(row => sha(row.id) === knownMainSha).length !== 1) throw new Error('KNOWN_MAIN_NOT_LIVE')
      const profile = ctx.get('profileContext')
      if (typeof profile?.dir !== 'string') throw new Error('PUBLIC_PROFILE_UNAVAILABLE')
      const path = resolve(config.checkpointPath)
      if (dirname(path) !== root || !checkpointName.test(path.split('/').at(-1))) throw new Error('CHECKPOINT_PATH_INVALID')
      const info = await lstat(root)
      if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid() || (info.mode & 0o077) || await realpath(root) !== join(await realpath(dirname(root)), root.split('/').at(-1))) throw new Error('CHECKPOINT_ROOT_NOT_PRIVATE')
      report.checkpointPath = path
      const checkpoint = await readPrivate(path)
      if (checkpoint.kind !== 'production-human-approval-checkpoint' || checkpoint.schema !== 1 || checkpoint.profileSha256 !== sha(profile.dir) || checkpoint.prepareHostPid !== process.pid || !['ready', 'approval_pending', 'terminal_observed'].includes(checkpoint.phase)) throw new Error('SAME_LIVE_HOST_OWNED_CHECKPOINT_REQUIRED')
      lifetime.signal.throwIfAborted()
      stdoutHash = createHash('sha256'); stderrHash = createHash('sha256')
      child = ctx.subprocess.spawn({ argv: [process.execPath, join(directory, 'product-human-approval-monitor-browser.mjs')], cwd: directory, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: lifetime.signal, graceMs: 1000 })
      child.stdout.on('data', chunk => { stdoutHash.update(chunk); stdoutBytes += Buffer.byteLength(chunk); tail = (tail + String(chunk)).slice(-16384) })
      child.stderr.on('data', chunk => { stderrHash.update(chunk); stderrBytes += Buffer.byteLength(chunk) })
      watchdog = setTimeout(() => { report.deadlineReached = true; lifetime.abort(); child.terminate() }, 180000)
      child.stdin.end(JSON.stringify({ url: ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`), mode: 'monitor', headed: config.headed === true, expectedMainSha256: knownMainSha, runId: invocationId, checkpointPath: path, checkpoint, hostPid: process.pid, profileSha256: sha(profile.dir) }) + '\n')
      const outcome = await child.done
      report.outcome = { exitCode: outcome.exitCode, signal: outcome.signal }
      for (const line of tail.trim().split(/\r?\n/).reverse()) {
        try {
          const value = JSON.parse(line), resultFile = typeof value.resultFile === 'string' ? resolve(value.resultFile) : ''
          if (value.kind !== 'production-human-approval-monitor-browser' || value.invocationId !== invocationId || value.mode !== 'monitor' || typeof value.pass !== 'boolean' || dirname(resultFile) !== directory || !/^result-product-human-approval-monitor-[a-f0-9TZ.-]+\.json$/.test(resultFile.split('/').at(-1))) continue
          report.summary = { pass: value.pass, phase: value.phase, resultFile }; break
        } catch { /* Only validated sanitized receipts. */ }
      }
      const saved = await readPrivate(path)
      if (saved.kind !== checkpoint.kind || saved.schema !== checkpoint.schema || saved.profileSha256 !== checkpoint.profileSha256 || saved.prepareHostPid !== checkpoint.prepareHostPid || ['runId', 'parentId', 'standbyId', 'threadId', 'messageId', 'preset'].some(key => saved[key] !== checkpoint[key])) throw new Error('CHECKPOINT_IDENTITY_CHANGED')
      const agent = ctx.agents.get(saved.parentId)
      if (!agent || agent.id !== saved.parentId) throw new Error('OWNED_PARENT_NOT_LIVE')
      const names = agent.ctx.tools.schemas(agent).map(row => row.name).filter(value => value.startsWith('codex_standby_')).sort()
      report.visibleStandbyTools = names
      report.modelApprovalEntryAbsent = names.includes('codex_standby_create') && names.includes('codex_standby_send') && !names.some(value => /approv|decision|permission/i.test(value))
      if (!report.modelApprovalEntryAbsent) throw new Error('MODEL_APPROVAL_ENTRY_PRESENT_OR_TOOLS_MISSING')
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
      report.syntheticResourcesRetained = true
      report.keepHelperPresetAndProductionPluginAliveUntilManualReview = true
      tail = ''
      await writeFile(join(directory, `result-product-human-approval-monitor-host-${new Date().toISOString().replace(/[:.]/g, '-')}-${invocationId}.json`), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
    }
  }
  ctx.effect(() => async () => { clearTimeout(timer); lifetime.abort(); child?.terminate(); if (done) await done.catch(() => {}) }, 'human approval read-only monitor cleanup')
  timer = setTimeout(() => { done = run(); done.catch(() => ctx.logger.warn('Human approval monitor evidence write failed.')) }, 0)
}
