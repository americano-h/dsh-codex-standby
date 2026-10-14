// Preparation only. Installing without both explicit flags performs no operation.
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
export const name = 'codex-standby-product-ui-progress2-parent-cleanup'
export const inject = ['connection', 'webServer', 'subprocess', 'sessions']
const ownedParentSha256 = '366d6fecc30e86831f0202a7390ace1157b5ff95de25cc92427bbef22b14bcc2'
const knownMainSha256 = '33973ac86dfa9a5573c8c1c7f264808a6c3faabba5f94d16e5eb28e2f9fbf91d'
export async function apply(ctx, config = {}) {
  if (config.run !== true || config.cleanup !== true) return
  if (config.expectedMainSha256 !== knownMainSha256 || config.expectedRevision !== 26 || config.expectedExecution !== 'paused') throw new Error('Exact reviewed main, revision 26 and paused state required')
  if (config.selectKnownMain !== undefined && typeof config.selectKnownMain !== 'boolean') throw new Error('Explicit boolean navigation flag required')
  const hash = value => createHash('sha256').update(value).digest('hex')
  const sessions = ctx.sessions.list()
  const parents = sessions.filter(row => hash(row.id) === ownedParentSha256)
  const mains = sessions.filter(row => hash(row.id) === knownMainSha256)
  if (parents.length !== 1 || mains.length !== 1 || parents[0].id === mains[0].id) throw new Error('Exact owned and known main sessions must be uniquely live')
  const nonce = randomUUID(), directory = dirname(fileURLToPath(import.meta.url))
  const hostModuleSha256 = hash(await readFile(fileURLToPath(import.meta.url)))
  const runner = new URL('./product-ui-progress2-parent-cleanup-browser.mjs', import.meta.url)
  runner.searchParams.set('nonce', nonce)
  const argv = [process.execPath, '--input-type=module', '-e', `await import(${JSON.stringify(runner.href)})`, '--', '--cleanup', '--run', `--host-module-sha256=${hostModuleSha256}`]
  const stop = new AbortController()
  const child = ctx.subprocess.spawn({ argv, cwd: resolve(directory, '../..'), stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000 })
  let tail = '', deadlineReached = false
  const stdout = createHash('sha256'), stderr = createHash('sha256')
  child.stdout.on('data', chunk => { stdout.update(chunk); tail = (tail + String(chunk)).slice(-8192) })
  child.stderr.on('data', chunk => stderr.update(chunk))
  const timer = setTimeout(() => { deadlineReached = true; stop.abort(); child.terminate() }, 65000)
  const done = (async () => {
    let outcome, failureSha256
    try { outcome = await child.done } catch (error) { failureSha256 = hash(String(error?.message ?? error)) }
    clearTimeout(timer); child.terminate()
    let exited = false
    try { exited = await child.waitForExit(AbortSignal.timeout(1000)) } catch {}
    let summary = null
    for (const line of tail.trim().split(/\r?\n/).reverse()) {
      try {
        const value = JSON.parse(line), path = typeof value.resultFile === 'string' ? resolve(value.resultFile) : ''
        if (value.kind === 'production-ui-progress-owned-parent-cleanup' && /^[a-f0-9-]{36}$/.test(value.runId) && dirname(path) === directory && path.startsWith(resolve(directory, 'result-product-ui-progress2-parent-cleanup-')) && path.endsWith('.json')) { summary = { runId: value.runId, pass: value.pass === true, resultFile: path }; break }
      } catch {}
    }
    await writeFile(resolve(directory, `result-product-ui-progress2-parent-cleanup-host-${nonce}.json`), JSON.stringify({ kind: 'production-ui-progress-owned-parent-cleanup-host', nonce, hostModuleSha256, configFlags: { run: true, cleanup: true, selectKnownMain: config.selectKnownMain === true, expectedMainSha256: knownMainSha256, expectedRevision: 26, expectedExecution: 'paused' }, deadlineReached, exited, outcome: outcome ? { exitCode: outcome.exitCode, signal: outcome.signal } : null, failureSha256, summary, stdoutSha256: stdout.digest('hex'), stderrSha256: stderr.digest('hex') }, null, 2), { flag: 'wx', mode: 0o600 })
    tail = ''
  })()
  ctx.effect(() => async () => { clearTimeout(timer); stop.abort(); child.terminate(); await done }, 'single owned UI scene cleanup supervisor')
  done.catch(() => ctx.logger.warn('Owned UI cleanup failed; inspect sanitized receipt; no retry.'))
  try { child.stdin.end(JSON.stringify({ url: ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`), parent: parents[0].id, knownMain: mains[0].id, run: true, cleanup: true, selectKnownMain: config.selectKnownMain === true, expectedRevision: 26, expectedExecution: 'paused' })) }
  catch { clearTimeout(timer); stop.abort(); child.terminate(); throw new Error('Authenticated URL transfer failed') }
}
