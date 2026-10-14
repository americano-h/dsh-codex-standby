// Preparation only. Public read-only inspection of the known 4f255 A03 owner.
// 9c8 retained-preset parent is a different owner and must not substitute for this one.
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
export const name = 'codex-standby-product-queue-reconcile'
export const inject = ['connection', 'webServer', 'subprocess', 'sessions']
const hash = value => createHash('sha256').update(String(value)).digest('hex')
export function apply(ctx, config = {}) {
  if (config.enabled !== true || Object.keys(config).some(key => key !== 'enabled')) throw new Error('Explicit enabled:true required')
  const matches = ctx.sessions.list().filter(row => hash(row.id) === '4b99ff40e9214477dd49c6c6af7e68d45aa8d12e88c924ee7b7f19b18ecffd87')
  if (matches.length !== 1) throw new Error('KNOWN_A03_OWNER_NOT_AVAILABLE_NO_REPLACEMENT')
  const directory = dirname(fileURLToPath(import.meta.url)), runId = randomUUID(), stop = new AbortController()
  let timer, child, watchdog, done
  const run = async () => {
    const report = { kind: 'production-queue-reconcile-host', runSha256: hash(runId), readOnly: true, mutationCalls: 0 }
    const stdout = createHash('sha256'), stderr = createHash('sha256')
    try {
      stop.signal.throwIfAborted()
      child = ctx.subprocess.spawn({ argv: [process.execPath, resolve(directory, 'product-queue-reconcile-browser.mjs'), '--run'], cwd: directory, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000 })
      child.stdout.on('data', chunk => stdout.update(chunk)); child.stderr.on('data', chunk => stderr.update(chunk))
      watchdog = setTimeout(() => { stop.abort(); child.terminate() }, 120000)
      child.stdin.end(JSON.stringify({ url: ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`), runId, parent: matches[0].id }))
      report.exitCode = (await child.done).exitCode
    } catch (caught) { report.failureSha256 = hash(caught?.message ?? caught) }
    finally {
      clearTimeout(watchdog)
      if (child) {
        child.terminate()
        try { report.exited = await child.waitForExit(AbortSignal.timeout(10000)) } catch (caught) { report.exitErrorSha256 = hash(caught?.message ?? caught) }
      }
      report.cancelled = stop.signal.aborted
      report.stdoutSha256 = stdout.digest('hex'); report.stderrSha256 = stderr.digest('hex')
      await writeFile(resolve(directory, `result-product-queue-reconcile-host-${runId}.json`), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
    }
  }
  ctx.effect(() => async () => { stop.abort(); clearTimeout(timer); child?.terminate(); if (done) await done.catch(() => {}) }, 'read-only queue reconcile cleanup')
  timer = setTimeout(() => { done = run(); done.catch(() => ctx.logger.warn('Queue reconcile sanitized evidence write failed.')) }, 0)
}
