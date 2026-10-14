// Prepared Web-only A03 dual-source runner. Disabled without all explicit authorization flags.
// Read-only preflight reuses one overlay-declared Agent preset; this helper never registers,
// clones or mutates presets: a host row awaiting preset activation could wait on itself.
import { createHash } from 'node:crypto'
import { open, readFile, writeFile, realpath, mkdir, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
export const name = 'codex-standby-dual-source'
export const inject = ['connection', 'webServer', 'subprocess', 'agentPresets', 'loader']
export function apply(ctx, config = {}) {
  if (config.run !== true) return
  let task, disposed = false
  const start = setTimeout(() => { task = run(ctx, config, () => disposed); task.catch(() => ctx.logger('web-dual-source').warn('Dual-source preflight failed; raw error suppressed.')) }, 0)
  ctx.effect(() => async () => { disposed = true; clearTimeout(start); await task }, 'Deferred read-only preset preflight lifecycle')
}
async function run(ctx, config, isDisposed) {
  const deadline = Date.now() + 179000
  const hash = value => createHash('sha256').update(value).digest('hex')
  // The deadline covers preflight too; no unbounded registry or parser await may outlive it.
  const bounded = promise => { let timer; return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('PREFLIGHT_DEADLINE')), Math.max(1, deadline - Date.now())) })]).finally(() => clearTimeout(timer)) }
  let finished = false
  const directory = dirname(fileURLToPath(import.meta.url)), project = resolve(directory, '../..'), runId = config.runId
  if (ctx.get('profileContext')?.name !== 'standby-dev' || ctx.webServer.port !== 19388 || config.expectedPort !== 19388) throw Error('Isolated standby-dev Web profile and port required')
  if (config.authorizeActionWrites !== true || config.authorizeParentPrompt !== true || config.authorizeWorkspaceRegistration !== true || !/^[a-f0-9-]{36}$/.test(runId ?? '')) throw Error('Explicit action/parent-prompt/workspace registration authorization and stable runId required')
  if (typeof config.presetId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(config.presetId)) throw Error('Reviewed declared preset id required')
  if (await realpath(process.cwd()) !== await realpath(project)) throw Error('Reviewed isolated application cwd required')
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
  const report = { kind: 'web-dual-source-host', runId, at: new Date().toISOString(), hostModuleSha256, deadlineReached: false }
  const stop = new AbortController(), stdoutHash = createHash('sha256'), stderrHash = createHash('sha256')
  let stdoutBytes = 0, stderrBytes = 0, tail = '', timer, child
  const runner = new URL('./dual-source-browser.mjs', import.meta.url); runner.searchParams.set('run', runId)
  // Once-only finish: the report is written exactly once regardless of failure and cleanup paths.
  const finish = async () => {
    if (finished) return; finished = true
    if (child) {
      try { const outcome = await child.done; report.outcome = { exitCode: outcome.exitCode, signal: outcome.signal } }
      catch (error) { report.failureSha256 = hash(String(error?.message ?? error)) }
      clearTimeout(timer); child.terminate()
      try { report.exited = await child.waitForExit(AbortSignal.timeout(1000)) } catch { report.exited = false }
    }
    for (const line of tail.split(/\r?\n/).reverse()) {
      try { const row = JSON.parse(line); if (row.kind === 'web-dual-source' && row.runId === runId && typeof row.pass === 'boolean' && Number.isSafeInteger(row.checkCount)) { report.summary = { kind: row.kind, runId, pass: row.pass, checkCount: row.checkCount }; break } } catch {}
    }
    tail = ''; Object.assign(report, { stdoutBytes, stderrBytes, stdoutSha256: stdoutHash.digest('hex'), stderrSha256: stderrHash.digest('hex') })
    await writeFile(resolve(directory, `result-action-host-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
  }
  let sourcePreset
  try {
    report.phase = 'readonly-declared-preset-preflight'
    const presetId = config.presetId
    // readDocument is a synchronous registry lookup; resolve()/diagnostic would wait for the
    // Host Loader tree to settle, which a host row like this helper must never join.
    const document = await bounded(ctx.agentPresets.readDocument(presetId))
    const yaml = await ctx.loader.import('js-yaml'), include = await ctx.loader.import('@deepseek-ai/cordis-plugin-include')
    const load = yaml.load ?? yaml.default?.load
    if (typeof load !== 'function' || !include.entryListSchema) throw Error('PUBLIC_PRESET_PARSER_UNAVAILABLE')
    const plugins = await bounded(Promise.resolve().then(() => load(document.content, { schema: include.entryListSchema })))
    if (!Array.isArray(plugins)) throw Error('DECLARED_PRESET_DOCUMENT_INVALID')
    // Traverse real nesting only: row.config.plugins arrays and group rows whose children live
    // in row.config. `if` fields are loader JS expressions and are never evaluated here.
    const rowsIn = entries => entries.flatMap(row => [row, ...(Array.isArray(row?.config?.plugins) ? rowsIn(row.config.plugins) : []), ...(row?.group === true && Array.isArray(row.config) ? rowsIn(row.config) : [])])
    const declared = rowsIn(plugins), rows = declared.filter(row => row?.name === 'dsh-codex-standby/tools')
    // Reuse only one unconditional top-level exact declaration; nested, grouped, disabled or
    // conditional declarations are reported and block the run instead of being cloned.
    const reusable = rows.length === 1 && rows[0].disabled !== true && rows[0].if === undefined && (rows[0].config?.toolPrefix ?? 'codex_standby_') === 'codex_standby_' && plugins.includes(rows[0])
    if (!reusable) throw Error('DECLARED_PRESET_TOOL_PREFLIGHT_BLOCKED')
    sourcePreset = presetId
    report.preset = { presetId, reusedDeclared: true, registered: false, clonePathRemoved: 'host rows must not await preset activation', defaultIdFact: ctx.agentPresets.defaultId, modelSettingsWritten: false, documentSha256: hash(document.content) }
    if (isDisposed()) throw Error('Helper disposed before spawn')
    report.phase = 'browser-run'
    child = ctx.subprocess.spawn({ argv: [config.nodePath ?? '/Users/mac/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node', '--input-type=module', '-e', `await import(${JSON.stringify(runner.href)})`, '--', `--run-id=${runId}`, `--host-module-sha256=${hostModuleSha256}`, '--authorize-action-writes', '--authorize-parent-prompt', '--authorize-workspace-registration'], cwd: project, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000 })
    child.stdout.on('data', chunk => { stdoutBytes += Buffer.byteLength(chunk); stdoutHash.update(chunk); tail = (tail + String(chunk)).slice(-4096) })
    child.stderr.on('data', chunk => { stderrBytes += Buffer.byteLength(chunk); stderrHash.update(chunk) })
    timer = setTimeout(() => { report.deadlineReached = true; stop.abort(); child.terminate() }, Math.max(1, deadline - Date.now()))
  } catch (error) { report.failureSha256 = hash(String(error?.message ?? error)); report.failureCode = /^[A-Z0-9_]{1,80}$/.test(error?.message ?? '') ? error.message : 'PREFLIGHT_FAILED'; await finish(); return }
  const done = finish()
  ctx.effect(() => async () => { clearTimeout(timer); stop.abort(); child?.terminate(); await done }, 'Web dual-source managed cleanup')
  done.catch(() => ctx.logger('web-dual-source').warn('Web dual-source receipt failed; raw output suppressed.'))
  try { child.stdin.end(JSON.stringify({ url: ctx.connection.authenticatedUrl('http://127.0.0.1:19388/'), sourcePreset, sourceDocumentSha256: report.preset.documentSha256 })) }
  catch { clearTimeout(timer); stop.abort(); child.terminate(); throw Error('Web dual-source URL transfer failed; one-shot claim retained') }
}
