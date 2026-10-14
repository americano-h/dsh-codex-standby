// Preparation only. Read retained scene through generated public RPC; never native/domain writes.
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'codex-standby-product-ui-action-readonly-diagnostic'
export const inject = ['connection', 'webServer', 'subprocess', 'sessions']
export async function apply(ctx, config = {}) {
  if (config.run !== true) return
  if (config.expectedOwnedParentSha256 !== 'fca04796915ba05b61c8526030af80c25c45248a17f24967878424540919d978' || config.expectedStandbySha256 !== '9c350d6269a80ce84d22c066ff472d2f1542c9b1b5c37e9776c6ce017afe58a2') throw new Error('Frozen owned scene hashes required')
  if (config.expectedMainSha256 !== '33973ac86dfa9a5573c8c1c7f264808a6c3faabba5f94d16e5eb28e2f9fbf91d') throw new Error('Exact reviewed synthetic initial main SHA-256 is required')
  const known = ctx.sessions.list().filter(session => createHash('sha256').update(session.id).digest('hex') === config.expectedMainSha256)
  if (known.length !== 1) throw new Error('Known synthetic main must be exactly one live host session')
  // Host list confirms identity/liveness; mainView itself is a client retention source.
  // Browser independently checks its initial public mainView snapshot before any write.
  const runId = randomUUID()
  const directory = dirname(fileURLToPath(import.meta.url))
  const resultFile = resolve(directory, `result-product-ui-action-readonly-diagnostic-host-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`)
  const stop = new AbortController()
  const stdoutHash = createHash('sha256'), stderrHash = createHash('sha256')
  let stdoutBytes = 0, stderrBytes = 0, outputTail = '', deadlineReached = false
  // Each process gets a fresh nonce import even if the optional wrapper is cached.
  const runner = new URL('./product-ui-action-readonly-diagnostic-browser.mjs', import.meta.url)
  runner.searchParams.set('nonce', runId)
  const hostModuleSha256 = createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex')
  const hostLoadedApplySha256 = createHash('sha256').update(Function.prototype.toString.call(apply)).digest('hex')
  const argv = [process.execPath, '--input-type=module', '-e', `await import(${JSON.stringify(runner.href)})`, '--', `--expected-main-sha256=${config.expectedMainSha256}`, `--expected-parent-sha256=${config.expectedOwnedParentSha256}`, `--expected-standby-sha256=${config.expectedStandbySha256}`, `--host-module-sha256=${hostModuleSha256}`]
  const child = ctx.subprocess.spawn({
    argv,
    cwd: resolve(directory, '../..'), stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000,
  })
  child.stdout.on('data', chunk => { stdoutHash.update(chunk); stdoutBytes += Buffer.byteLength(chunk); outputTail = (outputTail + String(chunk)).slice(-16384) })
  child.stderr.on('data', chunk => { stderrHash.update(chunk); stderrBytes += Buffer.byteLength(chunk) })
  // Browser has a 60s budget; managed host stops it at 65s.
  const timer = setTimeout(() => { deadlineReached = true; stop.abort(); child.terminate() }, 65000)
  const done = (async () => {
    let outcome, failureSha256
    try { outcome = await child.done } catch (error) { failureSha256 = createHash('sha256').update(String(error?.message ?? error)).digest('hex') }
    clearTimeout(timer)
    child.terminate()
    let exited = false
    try { exited = await child.waitForExit(AbortSignal.timeout(1000)) } catch { /* Host receipt records unconfirmed exit. */ }
    let summary = null
    for (const line of outputTail.trim().split(/\r?\n/).reverse()) {
      try {
        const value = JSON.parse(line)
        const candidate = typeof value.resultFile === 'string' ? resolve(value.resultFile) : ''
        if (value.kind !== 'production-ui-action-readonly-diagnostic' || !/^[a-f0-9-]{36}$/.test(value.runId) || typeof value.pass !== 'boolean' || !Number.isSafeInteger(value.checks)) continue
        if (dirname(candidate) !== directory || !candidate.startsWith(resolve(directory, 'result-product-ui-action-readonly-diagnostic-')) || !candidate.endsWith('.json')) continue
        summary = { kind: value.kind, runId: value.runId, pass: value.pass, checks: value.checks, resultFile: candidate }; break
      } catch { /* Never persist raw output. */ }
    }
    await writeFile(resultFile, JSON.stringify({ kind: 'production-ui-action-readonly-diagnostic-host', runId, at: new Date().toISOString(), hostModuleSha256, hostLoadedApplySha256, noDomainWrites: true, ownershipHashes: { main: config.expectedMainSha256, parent: config.expectedOwnedParentSha256, standby: config.expectedStandbySha256 }, deadlineReached, cancelled: stop.signal.aborted, outcome: outcome ? { exitCode: outcome.exitCode, signal: outcome.signal } : null, exited, failureSha256, summary, stdoutBytes, stderrBytes, stdoutSha256: stdoutHash.digest('hex'), stderrSha256: stderrHash.digest('hex') }, null, 2), { flag: 'wx', mode: 0o600 })
    outputTail = ''
  })()
  ctx.effect(() => async () => { clearTimeout(timer); stop.abort(); child.terminate(); await done }, 'product-ui-action-readonly-diagnostic managed cleanup')
  done.catch(() => ctx.logger.warn('UI action verification failed; inspect its private sanitized evidence.'))
  try { child.stdin.end(ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`)) }
  catch { clearTimeout(timer); stop.abort(); child.terminate(); throw new Error('Authenticated URL transfer failed') }
}
