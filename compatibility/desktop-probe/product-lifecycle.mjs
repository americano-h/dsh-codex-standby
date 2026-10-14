// Preparation only: no registration/config patch accompanies this optional Host helper.
// A live run requires explicit config.enabled === true and separately authorized installation.
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'codex-standby-product-lifecycle'
export const inject = ['connection', 'webServer', 'subprocess']
export async function apply(ctx, config = {}) {
  if (config.enabled !== true) throw new Error('Lifecycle runner requires explicit enabled:true')
  if (Object.keys(config).some(key => !['enabled', 'headed'].includes(key)) || (config.headed !== undefined && typeof config.headed !== 'boolean')) throw new Error('Unsupported lifecycle configuration')
  const directory = dirname(fileURLToPath(import.meta.url))
  const runNonce = randomUUID()
  const hash = value => createHash('sha256').update(String(value)).digest('hex')
  const stop = new AbortController()
  const stdoutHash = createHash('sha256'), stderrHash = createHash('sha256')
  let stdoutBytes = 0, stderrBytes = 0, tail = ''
  const child = ctx.subprocess.spawn({
    argv: [process.execPath, resolve(directory, 'product-lifecycle-browser.mjs'), '--run', ...(config.headed ? ['--headed'] : [])],
    cwd: directory, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000,
  })
  child.stdout.on('data', chunk => { stdoutHash.update(chunk); stdoutBytes += Buffer.byteLength(chunk); tail = (tail + String(chunk)).slice(-16384) })
  child.stderr.on('data', chunk => { stderrHash.update(chunk); stderrBytes += Buffer.byteLength(chunk) })
  const summary = () => {
    for (const line of tail.trim().split(/\r?\n/).reverse()) {
      try {
        const value = JSON.parse(line)
        const file = typeof value.resultFile === 'string' ? resolve(value.resultFile) : ''
        if (value.kind !== 'production-desktop-lifecycle' || typeof value.pass !== 'boolean' || !Number.isSafeInteger(value.checks) || dirname(file) !== directory || !/^result-product-lifecycle-[0-9TZ.a-f-]+\.json$/.test(file.split('/').at(-1))) continue
        return { kind: value.kind, pass: value.pass, checks: value.checks, resultFile: file }
      } catch { /* Raw output never enters evidence. */ }
    }
    return null
  }
  const done = (async () => {
    let outcome, processErrorSha256, exitErrorSha256
    try { outcome = await child.done } catch (caught) { processErrorSha256 = hash(caught?.message ?? caught) }
    child.terminate()
    let exited = false
    try { exited = await child.waitForExit(AbortSignal.timeout(10000)) } catch (caught) { exitErrorSha256 = hash(caught?.message ?? caught) }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    await writeFile(resolve(directory, `result-product-lifecycle-host-${stamp}-${runNonce}.json`), JSON.stringify({
      kind: 'production-desktop-lifecycle-host', at: new Date().toISOString(), cancelled: stop.signal.aborted,
      outcome: outcome ? { exitCode: outcome.exitCode, signal: outcome.signal } : null, exited,
      processErrorSha256, exitErrorSha256, summary: summary(), stdoutBytes, stderrBytes,
      stdoutSha256: stdoutHash.digest('hex'), stderrSha256: stderrHash.digest('hex'),
    }, null, 2), { mode: 0o600, flag: 'wx' })
    tail = ''
  })()
  ctx.effect(() => async () => { stop.abort(); child.terminate(); await done }, 'lifecycle browser cleanup')
  done.catch(() => ctx.logger('product-lifecycle').warn('Lifecycle runner failed; inspect sanitized evidence.'))
  try { child.stdin.end(ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`)) }
  catch { stop.abort(); child.terminate(); throw new Error('Authenticated URL transfer failed') }
}
