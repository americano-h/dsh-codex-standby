// Preparation only. Not registered in Profile; no live run before reviewer approval.
// Creates only one fresh empty session-temp cwd; public managed child, auth via stdin.
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
export const name = 'codex-standby-product-isolation2'
export const inject = ['connection', 'webServer', 'subprocess']
export async function apply(ctx, config = {}) {
  if (Object.keys(config).some(key => !['run', 'mode'].includes(key)) || (config.run !== undefined && typeof config.run !== 'boolean') || (config.mode !== undefined && config.mode !== 'isolation')) throw new Error('Use run: true, mode: isolation to enable')
  if (config.run !== true) return
  if (config.mode !== 'isolation') throw new Error('Explicit isolation mode required')
  const runId = randomUUID(), directory = dirname(fileURLToPath(import.meta.url))
  const cwd = await realpath(await mkdtemp(join(tmpdir(), `standby-isolation2-${runId}-`)))
  const cwdSha256 = createHash('sha256').update(cwd).digest('hex')
  const stop = new AbortController(), stdoutHash = createHash('sha256'), stderrHash = createHash('sha256')
  let stdoutBytes = 0, stderrBytes = 0, outputTail = ''
  const child = ctx.subprocess.spawn({ argv: [process.execPath, resolve(directory, 'product-isolation2-browser.mjs')], cwd: resolve(directory, '../..'), stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000 })
  child.stdout.on('data', chunk => { stdoutHash.update(chunk); stdoutBytes += Buffer.byteLength(chunk); outputTail = (outputTail + String(chunk)).slice(-16384) })
  child.stderr.on('data', chunk => { stderrHash.update(chunk); stderrBytes += Buffer.byteLength(chunk) })
  const summary = () => {
    for (const line of outputTail.trim().split(/\r?\n/).reverse()) {
      try {
        const value = JSON.parse(line)
        if (value.kind !== 'production-desktop-isolation' || value.runId !== runId || typeof value.pass !== 'boolean' || typeof value.retainedForHuman !== 'boolean' || !Number.isSafeInteger(value.checks)) continue
        const result = typeof value.resultFile === 'string' ? resolve(value.resultFile) : ''
        if (dirname(result) !== directory || !result.startsWith(resolve(directory, 'result-product-isolation2-')) || !result.endsWith(`-${runId}.json`)) continue
        return { kind: value.kind, runId, pass: value.pass, checks: value.checks, resultFile: result, retainedForHuman: value.retainedForHuman }
      } catch { /* No raw browser output persisted. */ }
    }
    return null
  }
  const errorHash = error => createHash('sha256').update(String(error?.message ?? error)).digest('hex')
  const done = (async () => {
    let outcome, doneErrorSha256, rangeErrorSha256, cwdCleanupErrorSha256
    try { outcome = await child.done } catch (error) { doneErrorSha256 = errorHash(error) }
    child.terminate()
    let exited = false
    try { exited = await child.waitForExit(AbortSignal.timeout(10000)) } catch (error) { rangeErrorSha256 = errorHash(error) }
    const result = summary()
    let emptyCwdRemoved = false
    if (exited && result?.pass && !result.retainedForHuman) {
      try {
        // Check exact fresh absolute directory before removing; never recursive.
        if (await realpath(cwd) !== cwd || dirname(cwd) !== await realpath(tmpdir()) || !cwd.split('/').at(-1).startsWith(`standby-isolation2-${runId}-`)) throw new Error('Temporary cwd guard failed')
        await rmdir(cwd); emptyCwdRemoved = true
      } catch (error) { cwdCleanupErrorSha256 = errorHash(error) }
    }
    await writeFile(resolve(directory, `result-product-isolation2-host-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`), JSON.stringify({ kind: 'production-desktop-isolation-host', runId, at: new Date().toISOString(), cancelled: stop.signal.aborted, cwdSha256, emptyCwdRemoved, cwdCleanupErrorSha256, exited, outcome: outcome ? { exitCode: outcome.exitCode, signal: outcome.signal } : null, doneErrorSha256, rangeErrorSha256, summary: result, stdoutBytes, stderrBytes, stdoutSha256: stdoutHash.digest('hex'), stderrSha256: stderrHash.digest('hex') }, null, 2), { flag: 'wx', mode: 0o600 })
    outputTail = ''
  })()
  ctx.effect(() => async () => { stop.abort(); child.terminate(); await done }, 'isolation browser managed cleanup')
  done.catch(() => ctx.logger('product-isolation2').warn('Isolation verification stopped; inspect sanitized evidence.'))
  try { child.stdin.end(JSON.stringify({ runId, mode: 'isolation', cwd, authenticatedUrl: ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`) })) }
  catch { stop.abort(); child.terminate(); throw new Error('Private envelope transfer failed') }
}
