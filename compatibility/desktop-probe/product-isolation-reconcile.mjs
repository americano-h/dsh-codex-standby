// Preparation only: reviewer registers and runs explicitly. Default inspect makes no Remote writes.
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
export const name = 'codex-standby-product-isolation-reconcile'
export const inject = ['connection', 'webServer', 'subprocess']
export async function apply(ctx, config = {}) {
  if (Object.keys(config).some(key => key !== 'mode') || !['inspect', 'cleanup'].includes(config.mode ?? 'inspect')) throw new Error('Use mode inspect or cleanup only')
  const mode = config.mode ?? 'inspect', runId = randomUUID(), directory = dirname(fileURLToPath(import.meta.url))
  const stop = new AbortController(), stdoutHash = createHash('sha256'), stderrHash = createHash('sha256')
  let stdoutBytes = 0, stderrBytes = 0, tail = ''
  const child = ctx.subprocess.spawn({ argv: [process.execPath, resolve(directory, 'product-isolation-reconcile-browser.mjs')], cwd: resolve(directory, '../..'), stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000 })
  child.stdout.on('data', chunk => { stdoutHash.update(chunk); stdoutBytes += Buffer.byteLength(chunk); tail = (tail + String(chunk)).slice(-16384) })
  child.stderr.on('data', chunk => { stderrHash.update(chunk); stderrBytes += Buffer.byteLength(chunk) })
  const hash = error => createHash('sha256').update(String(error?.message ?? error)).digest('hex')
  const summary = () => {
    for (const line of tail.trim().split(/\r?\n/).reverse()) {
      try {
        const value = JSON.parse(line)
        if (value.kind !== 'production-desktop-isolation-reconcile' || value.runId !== runId || value.mode !== mode || typeof value.pass !== 'boolean' || typeof value.retainedForHuman !== 'boolean' || !Number.isSafeInteger(value.checks)) continue
        const result = typeof value.resultFile === 'string' ? resolve(value.resultFile) : ''
        if (dirname(result) !== directory || !result.startsWith(resolve(directory, 'result-product-isolation-reconcile-')) || !result.endsWith(`-${runId}.json`)) continue
        return { kind: value.kind, runId, mode, pass: value.pass, checks: value.checks, resultFile: result, retainedForHuman: value.retainedForHuman }
      } catch { /* Do not persist raw output. */ }
    }
    return null
  }
  const done = (async () => {
    let outcome, doneErrorSha256, rangeErrorSha256, exited = false
    try { outcome = await child.done } catch (error) { doneErrorSha256 = hash(error) }
    child.terminate()
    try { exited = await child.waitForExit(AbortSignal.timeout(10000)) } catch (error) { rangeErrorSha256 = hash(error) }
    await writeFile(resolve(directory, `result-product-isolation-reconcile-host-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`), JSON.stringify({ kind: 'production-desktop-isolation-reconcile-host', runId, mode, at: new Date().toISOString(), cancelled: stop.signal.aborted, exited, outcome: outcome ? { exitCode: outcome.exitCode, signal: outcome.signal } : null, doneErrorSha256, rangeErrorSha256, summary: summary(), stdoutBytes, stderrBytes, stdoutSha256: stdoutHash.digest('hex'), stderrSha256: stderrHash.digest('hex') }, null, 2), { flag: 'wx', mode: 0o600 })
    tail = ''
  })()
  ctx.effect(() => async () => { stop.abort(); child.terminate(); await done }, 'reconcile browser managed cleanup')
  done.catch(() => ctx.logger('product-isolation-reconcile').warn('Reconciliation stopped; inspect sanitized evidence.'))
  try { child.stdin.end(JSON.stringify({ runId, mode, authenticatedUrl: ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`) })) }
  catch { stop.abort(); child.terminate(); throw new Error('Private envelope transfer failed') }
}
