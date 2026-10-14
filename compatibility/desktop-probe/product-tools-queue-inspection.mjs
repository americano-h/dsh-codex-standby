// Preparation only: explicitly activate to inspect the known fresh synthetic queue.
// No preset registration, inference, restoration, archival, or write RPCs.
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
export const name = 'codex-standby-tools-queue-inspection'
export const inject = ['connection', 'webServer', 'subprocess', 'sessions']
const hash = value => createHash('sha256').update(String(value)).digest('hex')
export function apply(ctx) {
  const targetHash = '4b99ff40e9214477dd49c6c6af7e68d45aa8d12e88c924ee7b7f19b18ecffd87'
  const matches = ctx.sessions.list().filter(session => hash(session.id) === targetHash)
  if (matches.length !== 1) throw new Error('Queue inspection requires exactly one known live synthetic parent')
  const directory = dirname(fileURLToPath(import.meta.url))
  const stop = new AbortController(), runId = randomUUID()
  const child = ctx.subprocess.spawn({ argv: [process.execPath, resolve(directory, 'product-tools-queue-inspection-browser.mjs')], cwd: directory, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000 })
  const stdout = createHash('sha256'), stderr = createHash('sha256')
  child.stdout.on('data', chunk => stdout.update(chunk))
  child.stderr.on('data', chunk => stderr.update(chunk))
  const done = (async () => {
    let exitCode, failureSha256
    try { exitCode = (await child.done).exitCode } catch (error) { failureSha256 = hash(error?.message ?? error) }
    child.terminate()
    let exited = false
    try { exited = await child.waitForExit(AbortSignal.timeout(10000)) } catch { /* Retain exit uncertainty. */ }
    await writeFile(resolve(directory, `result-product-tools-queue-inspection-host-${runId}.json`), JSON.stringify({ kind: 'production-tools-queue-inspection-host', runId, readOnly: true, exitCode, exited, failureSha256, stdoutSha256: stdout.digest('hex'), stderrSha256: stderr.digest('hex') }, null, 2), { flag: 'wx', mode: 0o600 })
  })()
  ctx.effect(() => async () => { stop.abort(); child.terminate(); await done }, 'queue inspection runner cleanup')
  done.catch(() => ctx.logger.warn('Queue inspection evidence write failed.'))
  child.stdin.end(JSON.stringify({ url: ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`), runId, parent: matches[0].id }))
}
