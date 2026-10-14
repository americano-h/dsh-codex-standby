// Prepared Web-only A01/A04 runner. Disabled without all explicit authorization flags.
import { createHash } from 'node:crypto'
import { open, readFile, writeFile, realpath, mkdir, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
export const name = 'codex-standby-web-ui-action'
export const inject = ['connection', 'webServer', 'subprocess']
export async function apply(ctx, config = {}) {
  if (config.run !== true) return
  if (ctx.get('profileContext')?.name !== 'standby-dev' || ctx.webServer.port !== 19388 || config.expectedPort !== 19388) throw Error('Isolated standby-dev Web profile and port required')
  if (config.authorizeActionWrites !== true || config.authorizeSteer !== true || config.authorizeWorkspaceRegistration !== true || !/^[a-f0-9-]{36}$/.test(config.runId ?? '')) throw Error('Explicit action/steer/workspace registration authorization and stable runId required')
  const directory = dirname(fileURLToPath(import.meta.url)), project = resolve(directory, '../..'), runId = config.runId
  if (await realpath(process.cwd()) !== await realpath(project)) throw Error('Reviewed isolated application cwd required')
  const hash = value => createHash('sha256').update(value).digest('hex')
  const hostModuleSha256 = hash(await readFile(fileURLToPath(import.meta.url)))
  const claimsDirectory = '/Users/mac/.dsh/profiles/standby-dev/plugin-data/web-probe-claims'
  const pluginDataDirectory = dirname(claimsDirectory)
  if (await realpath(pluginDataDirectory) !== pluginDataDirectory) throw Error('Private claim parent must be canonical')
  await mkdir(claimsDirectory, { mode: 0o700, recursive: true })
  if (await realpath(claimsDirectory) !== claimsDirectory || ((await stat(claimsDirectory)).mode & 0o777) !== 0o700) throw Error('Private claims directory must be canonical and 0700')
  // Durable before spawning: loader restart/reload cannot replay this runId, even on failure.
  let claim
  try { claim = await open(resolve(claimsDirectory, `action-host-claim-${runId}.json`), 'wx', 0o600) }
  catch (error) { if (error?.code === 'EEXIST') return; throw Error('One-shot claim unavailable') }
  try { await claim.writeFile(JSON.stringify({ runId, at: new Date().toISOString(), hostModuleSha256, state: 'claimed-never-replay' })); await claim.sync() } finally { await claim.close() }
  const dirHandle = await open(claimsDirectory, 'r'); try { await dirHandle.sync() } finally { await dirHandle.close() }
  const report = { kind: 'web-ui-action-host', runId, at: new Date().toISOString(), hostModuleSha256, deadlineReached: false }
  const stop = new AbortController(), stdoutHash = createHash('sha256'), stderrHash = createHash('sha256')
  let stdoutBytes = 0, stderrBytes = 0, tail = '', timer, child
  const runner = new URL('./action-browser.mjs', import.meta.url); runner.searchParams.set('run', runId)
  const finish = async () => {
    if (child) {
      try { const outcome = await child.done; report.outcome = { exitCode: outcome.exitCode, signal: outcome.signal } }
      catch (error) { report.failureSha256 = hash(String(error?.message ?? error)) }
      clearTimeout(timer); child.terminate()
      try { report.exited = await child.waitForExit(AbortSignal.timeout(1000)) } catch { report.exited = false }
    }
    for (const line of tail.split(/\r?\n/).reverse()) {
      try { const row = JSON.parse(line); if (row.kind === 'web-ui-action' && row.runId === runId && typeof row.pass === 'boolean' && Number.isSafeInteger(row.checkCount)) { report.summary = { kind: row.kind, runId, pass: row.pass, checkCount: row.checkCount }; break } } catch {}
    }
    tail = ''; Object.assign(report, { stdoutBytes, stderrBytes, stdoutSha256: stdoutHash.digest('hex'), stderrSha256: stderrHash.digest('hex') })
    await writeFile(resolve(directory, `result-action-host-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  }
  try {
    child = ctx.subprocess.spawn({ argv: [config.nodePath ?? '/Users/mac/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node', '--input-type=module', '-e', `await import(${JSON.stringify(runner.href)})`, '--', `--run-id=${runId}`, `--host-module-sha256=${hostModuleSha256}`, '--authorize-action-writes', '--authorize-steer', '--authorize-workspace-registration'], cwd: project, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000 })
    child.stdout.on('data', chunk => { stdoutBytes += Buffer.byteLength(chunk); stdoutHash.update(chunk); tail = (tail + String(chunk)).slice(-4096) })
    child.stderr.on('data', chunk => { stderrBytes += Buffer.byteLength(chunk); stderrHash.update(chunk) })
    timer = setTimeout(() => { report.deadlineReached = true; stop.abort(); child.terminate() }, 179000)
  } catch (error) { report.failureSha256 = hash(String(error?.message ?? error)); await finish(); return }
  const done = finish()
  ctx.effect(() => async () => { clearTimeout(timer); stop.abort(); child.terminate(); await done }, 'Web action managed cleanup')
  done.catch(() => ctx.logger('web-action').warn('Web action receipt failed; raw output suppressed.'))
  try { child.stdin.end(ctx.connection.authenticatedUrl('http://127.0.0.1:19388/')) }
  catch { clearTimeout(timer); stop.abort(); child.terminate(); throw Error('Web action URL transfer failed; one-shot claim retained') }
}
