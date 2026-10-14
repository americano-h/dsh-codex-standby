import { mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { join } from 'node:path'
export const name = 'codex-standby-product-browser'
export const inject = ['connection', 'webServer', 'subprocess']
export async function apply(ctx, config) {
  const stop = new AbortController()
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const resultDir = '/Users/mac/d/dsh-subagents/dsh-codex-standby/compatibility/desktop-probe'
  const rows = [...ctx.loader.entries()].filter(row => row.options?.id?.includes('standby')).map(row => {
    const inject = row.fiber?.runtime?.inject ?? []
    const names = Array.isArray(inject) ? inject : Object.keys(inject)
    return { id:row.id, name:row.options.name, disabled:row.disabled, state:row.fiber?.state ?? null,
      missing:names.filter(key => row.ctx.get(key) === undefined), errorName:row.fiber?._error?.name ?? null,
      errorCode:typeof row.fiber?._error?.code === 'string' ? row.fiber._error.code : null }
  })
  await mkdir(resultDir, {recursive: true})
  await writeFile(join(resultDir, `result-product-loader-${stamp}.json`), JSON.stringify({kind:'public-loader-production-observation', time:stamp, rows},null,2), {mode:0o600,flag:'wx'})
  const child = ctx.subprocess.spawn({
    argv: [process.execPath, join(resultDir, 'product-browser.mjs'), ...(config?.mode === 'smoke' ? ['--read-only'] : [])],
    cwd: '/Users/mac/d/dsh-subagents/dsh-codex-standby',
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, graceMs: 1000, signal: stop.signal,
  })
  const origin = `http://127.0.0.1:${ctx.webServer.port}`
  child.stdin.end(ctx.connection.authenticatedUrl(origin))
  const stdoutHash = createHash('sha256'), stderrHash = createHash('sha256')
  let stdoutBytes = 0, stderrBytes = 0, outputTail = ''
  child.stdout.on('data', chunk => { stdoutHash.update(chunk); stdoutBytes += Buffer.byteLength(chunk); outputTail = (outputTail + String(chunk)).slice(-20000) })
  child.stderr.on('data', chunk => { stderrHash.update(chunk); stderrBytes += Buffer.byteLength(chunk) })
  const summary = () => {
    for (const line of outputTail.trim().split(/\r?\n/).reverse()) {
      try {
        const value = JSON.parse(line)
        if (value.type !== 'standby-product-result' || typeof value.pass !== 'boolean' || !/^[a-f0-9-]{36}$/.test(value.runId)) continue
        const resultPath = resolve(value.resultPath ?? '')
        if (dirname(resultPath) !== resultDir || !resultPath.startsWith(join(resultDir, 'result-product-browser-')) || !resultPath.endsWith('.json')) continue
        return { type: value.type, pass: value.pass, runId: value.runId, resultPath, checks: Array.isArray(value.checks) ? value.checks.length : null }
      } catch { /* Raw lines are omitted. */ }
    }
    return null
  }
  const done = (async () => {
    let outcome, doneErrorSha256, exitErrorSha256, exited = false
    try { outcome = await child.done } catch (error) { doneErrorSha256 = createHash('sha256').update(String(error?.message ?? error)).digest('hex') }
    child.terminate()
    try { exited = await child.waitForExit(AbortSignal.timeout(10000)) } catch (error) { exitErrorSha256 = createHash('sha256').update(String(error?.message ?? error)).digest('hex') }
    await writeFile(join(resultDir, `result-product-ui-${stamp}.json`), JSON.stringify({kind:'product-desktop-browser', mode:config?.mode ?? 'ui', time:stamp, origin, cancelled:stop.signal.aborted, outcome:outcome ? {exitCode:outcome.exitCode, signal:outcome.signal} : null, exited, doneErrorSha256, exitErrorSha256, summary:summary(), stdoutBytes, stderrBytes, stdoutSha256:stdoutHash.digest('hex'), stderrSha256:stderrHash.digest('hex')}, null, 2), {mode:0o600, flag:'wx'})
    outputTail = ''
  })()
  ctx.effect(() => async () => { stop.abort(); child.terminate(); await done }, 'product-browser cleanup')
  done.catch(() => ctx.logger('product-browser').warn('Browser verification failed; inspect its private result.'))
}
