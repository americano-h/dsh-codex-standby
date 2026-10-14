// Preparation only: host-only observer; no Profile changes, standby writes or inference.
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
export const name = 'codex-standby-web-action-readonly'
export const inject = ['connection', 'webServer', 'subprocess']
export async function apply(ctx, config = {}) {
  if (config.run !== true) return
  if (ctx.get('profileContext')?.name !== 'standby-dev' || config.expectedPort !== 19388 || ctx.webServer.port !== 19388) throw Error('Isolated standby-dev Web profile and port required')
  const directory = dirname(fileURLToPath(import.meta.url)), runId = randomUUID()
  const hash = value => createHash('sha256').update(value).digest('hex')
  const hostModuleSha256 = hash(await readFile(fileURLToPath(import.meta.url)))
  const file = resolve(directory, `result-action-readonly-host-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`)
  const stop = new AbortController(), stdoutHash = createHash('sha256'), stderrHash = createHash('sha256')
  let stdoutBytes = 0, stderrBytes = 0, tail = '', deadlineReached = false
  const runner = new URL('./action-readonly-browser.mjs', import.meta.url); runner.searchParams.set('run', runId)
  const child = ctx.subprocess.spawn({
    argv: [config.nodePath ?? '/Users/mac/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node', '--input-type=module', '-e', `await import(${JSON.stringify(runner.href)})`, '--', `--host-module-sha256=${hostModuleSha256}`],
    cwd: resolve(directory, '../..'), stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000,
  })
  child.stdout.on('data', chunk => { stdoutBytes += Buffer.byteLength(chunk); stdoutHash.update(chunk); tail = (tail + String(chunk)).slice(-4096) })
  child.stderr.on('data', chunk => { stderrBytes += Buffer.byteLength(chunk); stderrHash.update(chunk) })
  const timer = setTimeout(() => { deadlineReached = true; stop.abort(); child.terminate() }, 60000)
  const done = (async () => {
    let outcome, failureSha256, summary = null
    try { outcome = await child.done } catch (error) { failureSha256 = hash(String(error?.message ?? error)) }
    clearTimeout(timer); child.terminate()
    let exited = false; try { exited = await child.waitForExit(AbortSignal.timeout(1000)) } catch {}
    for (const line of tail.split(/\r?\n/).reverse()) {
      try { const x = JSON.parse(line); if (x.kind === 'web-action-readonly' && typeof x.pass === 'boolean' && /^[a-f0-9-]{36}$/.test(x.runId) && Number.isSafeInteger(x.checkCount)) { summary = { kind: x.kind, pass: x.pass, runId: x.runId, checkCount: x.checkCount }; break } } catch {}
    }
    tail = ''
    await writeFile(file, JSON.stringify({ kind: 'web-action-readonly-host', runId, at: new Date().toISOString(), hostModuleSha256, noStandbyWrites: true, deadlineReached, exited, outcome: outcome ? { exitCode: outcome.exitCode, signal: outcome.signal } : null, failureSha256, summary, stdoutBytes, stderrBytes, stdoutSha256: stdoutHash.digest('hex'), stderrSha256: stderrHash.digest('hex') }, null, 2), { flag: 'wx', mode: 0o600 })
  })()
  ctx.effect(() => async () => { clearTimeout(timer); stop.abort(); child.terminate(); await done }, 'Web action read-only managed cleanup')
  done.catch(() => ctx.logger.warn('Web action read-only evidence failed; no raw subprocess output logged.'))
  try { child.stdin.end(ctx.connection.authenticatedUrl('http://127.0.0.1:19388/')) }
  catch { clearTimeout(timer); stop.abort(); child.terminate(); throw Error('Web action read-only URL transfer failed') }
}
