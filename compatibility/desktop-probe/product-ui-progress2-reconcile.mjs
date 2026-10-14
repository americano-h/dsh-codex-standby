// Preparation only: explicit installation performs one bounded read-only inspection.
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
export const name = 'codex-standby-product-ui-progress2-reconcile'
export const inject = ['connection', 'webServer', 'subprocess', 'sessions']
const parentSha256 = '366d6fecc30e86831f0202a7390ace1157b5ff95de25cc92427bbef22b14bcc2'
export async function apply(ctx) {
  const hash = value => createHash('sha256').update(value).digest('hex')
  const parents = ctx.sessions.list().filter(row => hash(row.id) === parentSha256)
  if (parents.length !== 1) throw new Error('Exact confirmed parent must be uniquely live; no fallback')
  const hostModuleSha256 = hash(await readFile(fileURLToPath(import.meta.url)))
  const nonce = randomUUID(), directory = dirname(fileURLToPath(import.meta.url))
  const runner = new URL('./product-ui-progress2-reconcile-browser.mjs', import.meta.url)
  runner.searchParams.set('nonce', nonce)
  const argv = [process.execPath, '--input-type=module', '-e', `await import(${JSON.stringify(runner.href)})`, '--', '--read-only', `--host-module-sha256=${hostModuleSha256}`]
  const stop = new AbortController()
  const child = ctx.subprocess.spawn({ argv, cwd: resolve(directory, '../..'), stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000 })
  let tail = '', deadlineReached = false
  const stdout = createHash('sha256'), stderr = createHash('sha256')
  child.stdout.on('data', chunk => { stdout.update(chunk); tail = (tail + String(chunk)).slice(-8192) })
  child.stderr.on('data', chunk => stderr.update(chunk))
  const timer = setTimeout(() => { deadlineReached = true; stop.abort(); child.terminate() }, 45000)
  const done = (async () => {
    let outcome, failureSha256
    try { outcome = await child.done } catch (error) { failureSha256 = hash(String(error?.message ?? error)) }
    clearTimeout(timer); child.terminate()
    let exited = false
    try { exited = await child.waitForExit(AbortSignal.timeout(1000)) } catch {}
    let summary = null
    for (const line of tail.trim().split(/\r?\n/).reverse()) {
      try {
        const value = JSON.parse(line), path = resolve(value.resultFile ?? '')
        if (value.kind === 'production-ui-progress-read-only-reconcile' && /^[a-f0-9-]{36}$/.test(value.runId) && dirname(path) === directory && path.startsWith(resolve(directory, 'result-product-ui-progress2-reconcile-')) && path.endsWith('.json')) { summary = { runId: value.runId, pass: value.pass === true, resultFile: path }; break }
      } catch {}
    }
    await writeFile(resolve(directory, `result-product-ui-progress2-reconcile-host-${nonce}.json`), JSON.stringify({ kind: 'production-ui-progress-read-only-reconcile-host', nonce, hostModuleSha256, argvFlags: { readOnly: argv.includes('--read-only'), progress: argv.includes('--progress') }, deadlineReached, exited, outcome: outcome ? { exitCode: outcome.exitCode, signal: outcome.signal } : null, failureSha256, summary, stdoutSha256: stdout.digest('hex'), stderrSha256: stderr.digest('hex') }, null, 2), { flag: 'wx', mode: 0o600 })
    tail = ''
  })()
  ctx.effect(() => async () => { clearTimeout(timer); stop.abort(); child.terminate(); await done }, 'read-only progress scene inspection')
  done.catch(() => ctx.logger.warn('Read-only progress inspection failed; inspect private sanitized receipt'))
  try { child.stdin.end(JSON.stringify({ url: ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`), parent: parents[0].id })) }
  catch { clearTimeout(timer); stop.abort(); child.terminate(); throw new Error('Authenticated URL transfer failed') }
}
