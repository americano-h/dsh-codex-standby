// Read-only diagnosis of the one failed synthetic-parent prompt; no new preset or prompt.
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
export const name = 'codex-standby-tools-diagnostic'
export const inject = ['connection', 'webServer', 'subprocess', 'agentPresets', 'sessions']
export function apply(ctx, config = {}) {
  const targetHash = '4cc06783d9433154bdcd152c80ec609be5fdd32130226161c179be78859392b0'
  const matches = ctx.sessions.list().filter(session => createHash('sha256').update(session.id).digest('hex') === targetHash)
  if (matches.length !== 1) throw new Error('Diagnostic target must be exactly one live synthetic session')
  const directory = dirname(fileURLToPath(import.meta.url))
  const stop = new AbortController(), runId = randomUUID()
  const child = ctx.subprocess.spawn({ argv: [process.execPath, resolve(directory, 'product-tools-browser.mjs'), ...(config.inspectTools === true ? ['--inspect-tools'] : config.continueTools === true ? ['--continue-tools', '--queue'] : ['--diagnose'])], cwd: directory, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000 })
  const stdout = createHash('sha256'), stderr = createHash('sha256')
  child.stdout.on('data', chunk => stdout.update(chunk))
  child.stderr.on('data', chunk => stderr.update(chunk))
  const done = (async () => {
    let exitCode, failureSha256
    try { exitCode = (await child.done).exitCode } catch (error) { failureSha256 = createHash('sha256').update(String(error?.message ?? error)).digest('hex') }
    child.terminate()
    let exited = false
    try { exited = await child.waitForExit(AbortSignal.timeout(10000)) } catch { /* Exit uncertainty is retained. */ }
    await writeFile(resolve(directory, `result-product-tools-diagnostic-host-${runId}.json`), JSON.stringify({ kind: 'production-tools-diagnostic-host', runId, exitCode, exited, failureSha256, stdoutSha256: stdout.digest('hex'), stderrSha256: stderr.digest('hex') }, null, 2), { flag: 'wx', mode: 0o600 })
  })()
  ctx.effect(() => async () => { stop.abort(); child.terminate(); await done }, 'tools diagnostic cleanup')
  done.catch(() => ctx.logger.warn('Diagnostic evidence write failed.'))
  child.stdin.end(JSON.stringify({ url: ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`), runId, diagnosticParent: matches[0].id, sourcePreset: ctx.agentPresets.defaultId, preset: 'standby-tools-preset-9c8f3501-d96f-40dd-a89e-ebef5d29ba71', inspectEvidence: 'result-product-tools-2026-10-11T05-47-07-203Z-25fd1215-5b6b-4fd6-88dd-0f86c51ae980.json', diagnoseEvidence: 'result-product-tools-2026-10-11T05-31-44-757Z-9c8f3501-d96f-40dd-a89e-ebef5d29ba71.json' }))
}
