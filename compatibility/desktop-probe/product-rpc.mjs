// Optional Desktop Host helper. Merely creating/importing this file does not activate it.
// Explicitly install this helper only when a live synthetic-parent RPC run is authorized.
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'codex-standby-product-rpc'
export const inject = ['connection', 'webServer', 'subprocess']
export async function apply(ctx, config = {}) {
  const stop = new AbortController()
  const runId = randomUUID()
  const directory = dirname(fileURLToPath(import.meta.url))
  const resultFile = resolve(directory, `result-product-rpc-host-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`)
  const stdoutHash = createHash('sha256')
  const stderrHash = createHash('sha256')
  let stdoutBytes = 0, stderrBytes = 0
  // Only the sanitized runner summary is eligible for the wrapper's result.
  // Neither raw browser errors nor authenticated URL ever enter logs/results.
  let outputTail = ''
  const child = ctx.subprocess.spawn({
    argv: [process.execPath, resolve(directory, 'product-rpc-browser.mjs'), ...(config.headed === true ? ['--headed'] : []), ...(config.continueEvidence ? [`--continue-evidence=${config.continueEvidence}`] : [])],
    cwd: resolve(directory, '../..'),
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    signal: stop.signal, graceMs: 1000,
  })
  child.stdout.on('data', chunk => {
    stdoutHash.update(chunk); stdoutBytes += Buffer.byteLength(chunk)
    outputTail = (outputTail + String(chunk)).slice(-16384)
  })
  child.stderr.on('data', chunk => { stderrHash.update(chunk); stderrBytes += Buffer.byteLength(chunk) })
  const summary = () => {
    for (const line of outputTail.trim().split(/\r?\n/).reverse()) {
      try {
        const value = JSON.parse(line)
        if (value.kind !== 'production-generated-rpc-synthetic-parents' || !/^[a-f0-9-]{36}$/.test(value.runId) || typeof value.pass !== 'boolean' || !Number.isSafeInteger(value.checks)) continue
        const result = typeof value.resultFile === 'string' ? resolve(value.resultFile) : ''
        const prefix = resolve(directory, 'result-product-rpc-')
        if (!result.startsWith(prefix) || dirname(result) !== directory || !result.endsWith('.json')) continue
        return { kind: value.kind, runId: value.runId, pass: value.pass, checks: value.checks, resultFile: result }
      } catch { /* Raw lines are omitted. */ }
    }
    return null
  }
  const done = (async () => {
    let outcome, spawnErrorSha256
    try { outcome = await child.done } catch (error) { spawnErrorSha256 = createHash('sha256').update(String(error?.message ?? error)).digest('hex') }
    child.terminate()
    let exited = false, rangeErrorSha256
    try { exited = await child.waitForExit(AbortSignal.timeout(10000)) } catch (error) { rangeErrorSha256 = createHash('sha256').update(String(error?.message ?? error)).digest('hex') }
    await writeFile(resultFile, JSON.stringify({
      kind: 'production-generated-rpc-host-wrapper', runId, at: new Date().toISOString(),
      cancelled: stop.signal.aborted, outcome: outcome ? { exitCode: outcome.exitCode, signal: outcome.signal } : null,
      exited, spawnErrorSha256, rangeErrorSha256, summary: summary(),
      stdoutBytes, stderrBytes, stdoutSha256: stdoutHash.digest('hex'), stderrSha256: stderrHash.digest('hex'),
    }, null, 2), { flag: 'wx', mode: 0o600 })
    outputTail = ''
  })()
  ctx.effect(() => async () => { stop.abort(); child.terminate(); await done }, 'product-rpc browser cleanup')
  done.catch(() => ctx.logger('product-rpc').warn('RPC verification failed; inspect its private sanitized evidence.'))
  const origin = `http://127.0.0.1:${ctx.webServer.port}`
  // Connection is the official authentication authority; transfer URL only by stdin.
  try { child.stdin.end(ctx.connection.authenticatedUrl(origin)) } catch (error) {
    stop.abort(); child.terminate()
    throw new Error('Authenticated URL transfer failed', { cause: undefined })
  }
}
