// Preparation only. No Profile registration or live execution accompanies this file.
// Explicit enabled:true loads one independent managed A16 partial acceptance helper.
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'codex-standby-product-parent-lifecycle'
export const inject = ['connection', 'webServer', 'subprocess', 'agentPresets', 'loader']
const hash = value => createHash('sha256').update(String(value)).digest('hex')
export function apply(ctx, config = {}) {
  if (config.enabled !== true || Object.keys(config).some(key => !['enabled', 'headed', 'sourcePreset'].includes(key)) || (config.headed !== undefined && typeof config.headed !== 'boolean') || (config.sourcePreset !== undefined && (typeof config.sourcePreset !== 'string' || !config.sourcePreset))) throw new Error('Explicit enabled:true and supported configuration required')
  const directory = dirname(fileURLToPath(import.meta.url)), runId = randomUUID()
  const stop = new AbortController()
  let child, unregister, timer, watchdog, done, tail = ''
  const report = { kind: 'production-parent-lifecycle-host', at: new Date().toISOString(), runSha256: hash(runId), pass: false }
  const file = resolve(directory, `result-product-parent-lifecycle-host-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`)
  const run = async () => {
    let stdoutHash, stderrHash, stdoutBytes = 0, stderrBytes = 0
    try {
      stop.signal.throwIfAborted()
      const sourcePreset = config.sourcePreset ?? ctx.agentPresets.defaultId
      const document = await ctx.agentPresets.readDocument(sourcePreset)
      const yaml = await ctx.loader.import('js-yaml')
      const include = await ctx.loader.import('@deepseek-ai/cordis-plugin-include')
      const load = yaml.load ?? yaml.default?.load
      if (typeof load !== 'function' || !include.entryListSchema) throw new Error('PUBLIC_PRESET_PARSER_UNAVAILABLE')
      const plugins = load(document.content, { schema: include.entryListSchema })
      if (!Array.isArray(plugins)) throw new Error('PRESET_DOCUMENT_INVALID')
      // Copy every declared row, preserving nested composition and !!js conditions.
      // This scenario dispatches child creation by public Remote, never adds tools or providers.
      const preset = `standby-parent-lifecycle-preset-${runId}`
      unregister = await ctx.agentPresets.register({ id: preset, name: 'Synthetic parent lifecycle acceptance', plugins })
      report.sourcePresetSha256 = hash(sourcePreset)
      report.syntheticPresetSha256 = hash(preset)
      report.copiedTopLevelRows = plugins.length
      report.appendedRows = 0
      const roster = await ctx.agentPresets.list()
      if (!roster.some(row => row.id === preset && !row.broken)) throw new Error('SYNTHETIC_PRESET_UNUSABLE')
      stop.signal.throwIfAborted()
      stdoutHash = createHash('sha256'); stderrHash = createHash('sha256')
      child = ctx.subprocess.spawn({
        argv: [process.execPath, resolve(directory, 'product-parent-lifecycle-browser.mjs'), '--run', ...(config.headed ? ['--headed'] : [])],
        cwd: directory, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000,
      })
      child.stdout.on('data', chunk => { stdoutHash.update(chunk); stdoutBytes += Buffer.byteLength(chunk); tail = (tail + String(chunk)).slice(-16384) })
      child.stderr.on('data', chunk => { stderrHash.update(chunk); stderrBytes += Buffer.byteLength(chunk) })
      watchdog = setTimeout(() => { stop.abort(); child.terminate() }, 180000)
      // Authentication and raw ephemeral identity exclusively via stdin, never argv/evidence.
      child.stdin.end(JSON.stringify({ url: ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`), runId, sourcePreset, preset }))
      const outcome = await child.done
      report.outcome = { exitCode: outcome.exitCode, signal: outcome.signal }
      for (const line of tail.trim().split(/\r?\n/).reverse()) {
        try {
          const value = JSON.parse(line), path = typeof value.resultFile === 'string' ? resolve(value.resultFile) : ''
          if (value.kind !== 'production-parent-lifecycle-browser' || value.runSha256 !== hash(runId) || typeof value.pass !== 'boolean' || !Number.isSafeInteger(value.checks) || dirname(path) !== directory || !/^result-product-parent-lifecycle-[0-9TZ.a-f-]+\.json$/.test(path.split('/').at(-1))) continue
          report.summary = { pass: value.pass, checks: value.checks, resultFile: path }
          break
        } catch { /* Do not persist raw output. */ }
      }
    } catch (caught) {
      const message = String(caught?.message ?? caught)
      report.failure = { code: /^[A-Z_]+$/.test(message) ? message : 'HOST_RUN_FAILED', messageSha256: hash(message) }
    } finally {
      clearTimeout(watchdog)
      if (child) {
        child.terminate()
        try { report.exited = await child.waitForExit(AbortSignal.timeout(10000)) } catch (caught) { report.exitErrorSha256 = hash(caught?.message ?? caught) }
      }
      report.stdoutBytes = stdoutBytes; report.stderrBytes = stderrBytes
      if (stdoutHash) report.stdoutSha256 = stdoutHash.digest('hex')
      if (stderrHash) report.stderrSha256 = stderrHash.digest('hex')
      report.cancelled = stop.signal.aborted
      report.syntheticPresetRetainedUntilHelperDisposal = !!unregister
      report.failedRunMustRetainHelperAndPresetUntilOwnedResourcesReviewed = true
      report.pass = report.summary?.pass === true && report.outcome?.exitCode === 0 && report.exited === true && !report.cancelled
      tail = ''
      await writeFile(file, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
    }
  }
  ctx.effect(() => async () => {
    stop.abort(); clearTimeout(timer); child?.terminate()
    if (done) await done.catch(() => {})
    // Never deliberately retire the synthetic definition after an incomplete run.
    // Runtime-only definitions cannot survive Host restart: the coordinator must
    // keep this helper enabled until retained owned parents/standbys are reviewed.
    if (unregister && report.pass) await unregister()
    else if (unregister) ctx.logger.warn('Incomplete parent lifecycle run: retain helper and preset until owned resources are reviewed; no explicit preset unregister was attempted.')
  }, 'parent lifecycle managed runner cleanup')
  // Public preset listing may await Loader; work must start after apply returns.
  timer = setTimeout(() => { done = run(); done.catch(() => ctx.logger.warn('Parent lifecycle sanitized evidence write failed.')) }, 0)
}
