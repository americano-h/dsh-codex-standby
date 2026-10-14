// A07 host runner. Explicit prepare/verify only; never quits or restarts Desktop.
import { constants } from 'node:fs'
import { mkdir, open, realpath, stat, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'codex-standby-product-restart'
export const inject = ['connection', 'webServer', 'subprocess']
const root = '/tmp/dsh-standby-dev/desktop-restart-checkpoints'
const filename = /^checkpoint-product-restart-[0-9a-f-]{36}\.json$/
const hash = value => createHash('sha256').update(String(value)).digest('hex')
export async function apply(ctx, config) {
  if (!['prepare', 'verify'].includes(config?.mode)) throw new Error('Explicit restart prepare or verify mode required')
  const profile = ctx.get('profileContext')
  if (typeof profile?.dir !== 'string') throw new Error('Public profile context unavailable')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const checkpointDir = await realpath(root)
  const directory = await stat(checkpointDir)
  if (!directory.isDirectory() || directory.uid !== process.getuid() || (directory.mode & 0o077) !== 0) throw new Error('Checkpoint directory must be private and user-owned')
  const checkpointPath = config.mode === 'prepare' ? join(checkpointDir, `checkpoint-product-restart-${randomUUID()}.json`) : resolve(config.checkpointPath ?? '')
  if (dirname(checkpointPath) !== checkpointDir || !filename.test(checkpointPath.split('/').at(-1))) throw new Error('Checkpoint must be one known private restart file')
  let checkpoint = null
  if (config.mode === 'verify') {
    const file = await open(checkpointPath, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > 32768 || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()) throw new Error('Unsafe checkpoint')
      checkpoint = JSON.parse(await file.readFile('utf8'))
    } finally { await file.close() }
    if (checkpoint.kind !== 'production-restart-checkpoint' || checkpoint.phase !== 'prepared' || checkpoint.profileSha256 !== hash(profile.dir) || checkpoint.prepareHostPid === process.pid) throw new Error('Checkpoint requires same profile, prepared phase and a different host process')
  }
  const resultDir = dirname(fileURLToPath(import.meta.url))
  const lifetime = new AbortController()
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const child = ctx.subprocess.spawn({
    argv: [process.execPath, join(resultDir, 'product-restart-browser.mjs')],
    cwd: resultDir, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, graceMs: 1000, signal: lifetime.signal,
  })
  const stdoutHash = createHash('sha256'), stderrHash = createHash('sha256')
  let stdoutBytes = 0, stderrBytes = 0, outputTail = ''
  child.stdout.on('data', chunk => {
    stdoutHash.update(chunk); stdoutBytes += Buffer.byteLength(chunk)
    outputTail = (outputTail + String(chunk)).slice(-16384)
  })
  child.stderr.on('data', chunk => { stderrHash.update(chunk); stderrBytes += Buffer.byteLength(chunk) })
  const summary = () => {
    for (const line of outputTail.trim().split(/\r?\n/).reverse()) {
      try {
        const value = JSON.parse(line)
        const phases = ['initial', 'parent_create_intent', 'standby_create_intent', 'first_turn_pending', 'pause_intent', 'prepared', 'recall_send_intent', 'recall_pending', 'archive_intent', 'parent_archive_intent', 'verified', 'manual_review']
        if (value.kind !== 'production-desktop-restart' || value.mode !== config.mode || typeof value.pass !== 'boolean' || !phases.includes(value.phase) || value.checkpointPath !== checkpointPath) continue
        const resultFile = typeof value.resultFile === 'string' ? resolve(value.resultFile) : ''
        if (dirname(resultFile) !== resultDir || !resultFile.startsWith(join(resultDir, `result-product-restart-${config.mode}-`)) || !resultFile.endsWith('.json')) continue
        return { kind: value.kind, mode: value.mode, pass: value.pass, phase: value.phase, resultFile, checkpointPath }
      } catch { /* Raw child output is omitted from evidence. */ }
    }
    return null
  }
  const done = (async () => {
    let outcome, processErrorSha256, exitErrorSha256
    try { outcome = await child.done } catch (error) { processErrorSha256 = hash(error?.message ?? error) }
    child.terminate()
    let exited = false
    try { exited = await child.waitForExit(AbortSignal.timeout(10000)) } catch (error) { exitErrorSha256 = hash(error?.message ?? error) }
    await writeFile(join(resultDir, `result-product-restart-host-${stamp}.json`), JSON.stringify({
      kind: 'production-restart-host', mode: config.mode, checkpointPath, time: stamp, cancelled: lifetime.signal.aborted,
      outcome: outcome ? { exitCode: outcome.exitCode, signal: outcome.signal } : null,
      exited, processErrorSha256, exitErrorSha256, summary: summary(), stdoutBytes, stderrBytes,
      stdoutSha256: stdoutHash.digest('hex'), stderrSha256: stderrHash.digest('hex'),
    }, null, 2), { mode: 0o600, flag: 'wx' })
    outputTail = ''
  })()
  ctx.effect(() => async () => { lifetime.abort(); child.terminate(); await done }, 'restart runner cleanup')
  done.catch(() => ctx.logger('product-restart').warn('Restart runner failed; inspect private sanitized evidence.'))
  try {
    child.stdin.end(JSON.stringify({ url: ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`), mode: config.mode, checkpoint, checkpointPath, hostPid: process.pid, profileSha256: hash(profile.dir) }))
  } catch {
    lifetime.abort(); child.terminate()
    throw new Error('Authenticated envelope transfer failed')
  }
}
