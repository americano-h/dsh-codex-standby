// Preparation only. Explicitly load this optional Host helper for an authorized live run.
// No private imports, fake Agent, provider registration, or existing preset mutation.
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// Resolve public dependencies through the Host Loader, whose deployment base
// includes the bundled packages. Bare project-relative imports are unreliable
// because this optional probe deliberately has no separate dependency install.
export const name = 'codex-standby-product-tools'
export const inject = ['connection', 'webServer', 'subprocess', 'agentPresets', 'subagents', 'loader']
const hash = value => createHash('sha256').update(String(value)).digest('hex')
export function apply(ctx, config = {}) {
  const directory = dirname(fileURLToPath(import.meta.url))
  const runId = randomUUID()
  const stop = new AbortController()
  let child, unregister, timer, done, tail = ''
  const resultFile = resolve(directory, `result-product-tools-host-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`)
  const report = { kind: 'production-model-tools-host', runId, at: new Date().toISOString(), pass: false }
  const rowsIn = rows => rows.flatMap(row => [row, ...rowsIn(Array.isArray(row.config?.plugins) ? row.config.plugins : [])])
  const run = async () => {
    try {
      stop.signal.throwIfAborted()
      const providers = ctx.subagents.list()
      report.providersBefore = providers
      if (!providers.includes('codex')) throw new Error('OFFICIAL_CODEX_PROVIDER_UNAVAILABLE')
      if (providers.some(id => /standby/i.test(id))) throw new Error('STANDBY_UNEXPECTEDLY_REGISTERED_AS_PROVIDER')
      const source = config.sourcePreset ?? ctx.agentPresets.defaultId
      const document = await ctx.agentPresets.readDocument(source)
      // EntryTree.import is the documented public plugin-module import method.
      // Include publishes the official !!js schema; js-yaml is its public parser.
      // No loader.internal, mounted entries, guessed filesystem or pnpm-store paths.
      const yaml = await ctx.loader.import('js-yaml')
      const include = await ctx.loader.import('@deepseek-ai/cordis-plugin-include')
      const load = yaml.load ?? yaml.default?.load
      const { entryListSchema } = include
      if (typeof load !== 'function' || !entryListSchema) throw new Error('PUBLIC_PRESET_PARSER_UNAVAILABLE')
      const plugins = load(document.content, { schema: entryListSchema })
      if (!Array.isArray(plugins)) throw new Error('PUBLIC_PRESET_DOCUMENT_INVALID')
      // Roundtrip the entire declared entry list, including !!js conditions and nested rows.
      // No inferred reconstruction from tool inventory, mounted fibers, or user logs.
      const declared = rowsIn(plugins)
      const standby = declared.filter(row => row.name === 'dsh-codex-standby/tools')
      if (standby.length > 1 || standby.some(row => row.disabled || (row.config?.toolPrefix ?? 'codex_standby_') !== 'codex_standby_')) throw new Error('EXISTING_STANDBY_TOOL_COMPOSITION_UNSUPPORTED')
      if (!standby.length) plugins.push({ id: `standby-tools-${runId}`, name: 'dsh-codex-standby/tools', config: { toolPrefix: 'codex_standby_' } })
      const official = declared.filter(row => row.name === '@deepseek-ai/dsh-tool-subagent' && row.config?.toolName === 'subagent_codex')
      if (official.length > 1 || official.some(row => row.disabled || row.config.provider !== 'codex' || (row.config.backgroundMode ?? 'one-shot') !== 'one-shot' || row.config.maxDepth !== 'provider-managed' || row.config.agentOptions || row.config.modelSelectionSettings)) throw new Error('EXISTING_OFFICIAL_TOOL_COMPOSITION_UNSUPPORTED')
      if (!official.length) plugins.push({ id: `official-codex-tool-${runId}`, name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'codex', toolName: 'subagent_codex', backgroundMode: 'one-shot', maxDepth: 'provider-managed' } })
      const preset = `standby-tools-preset-${runId}`
      unregister = await ctx.agentPresets.register({ id: preset, name: 'Synthetic standby tool acceptance', plugins })
      report.sourcePresetSha256 = hash(source)
      report.syntheticPresetSha256 = hash(preset)
      report.copiedDeclaredRows = declared.length
      report.appendedRows = plugins.length - load(document.content, { schema: entryListSchema }).length
      stop.signal.throwIfAborted()
      // This deferred task runs after apply returns. The public audit may await the Host Loader.
      const roster = await ctx.agentPresets.list()
      if (!roster.some(row => row.id === preset && !row.broken)) throw new Error('SYNTHETIC_PRESET_UNUSABLE')
      const stdoutHash = createHash('sha256'), stderrHash = createHash('sha256')
      child = ctx.subprocess.spawn({
        argv: [process.execPath, resolve(directory, 'product-tools-browser.mjs'), ...(config.headed === true ? ['--headed'] : []), ...(config.exerciseQueue === true ? ['--queue'] : [])],
        cwd: resolve(directory, '../..'), stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: stop.signal, graceMs: 1000,
      })
      child.stdout.on('data', chunk => { stdoutHash.update(chunk); tail = (tail + String(chunk)).slice(-16384) })
      child.stderr.on('data', chunk => stderrHash.update(chunk))
      // Secrets and raw ephemeral identities travel by stdin only; never stdout or argv.
      child.stdin.end(JSON.stringify({ runId, sourcePreset: source, preset, url: ctx.connection.authenticatedUrl(`http://127.0.0.1:${ctx.webServer.port}`) }))
      const outcome = await child.done
      child.terminate()
      report.childExited = await child.waitForExit(AbortSignal.timeout(10000))
      report.exitCode = outcome.exitCode
      report.stdoutSha256 = stdoutHash.digest('hex')
      report.stderrSha256 = stderrHash.digest('hex')
      for (const line of tail.trim().split(/\r?\n/).reverse()) {
        try {
          const value = JSON.parse(line)
          if (value.kind !== 'production-model-tools-browser' || value.runId !== runId || typeof value.pass !== 'boolean') continue
          const path = resolve(value.resultFile)
          if (dirname(path) !== directory || !path.startsWith(resolve(directory, 'result-product-tools-')) || !path.endsWith('.json')) continue
          report.summary = { pass: value.pass, checks: value.checks, resultFile: path }
          report.pass = value.pass && outcome.exitCode === 0 && report.childExited
          break
        } catch { /* Raw subprocess text remains excluded. */ }
      }
      report.providersAfter = ctx.subagents.list()
      if (JSON.stringify([...report.providersBefore].sort()) !== JSON.stringify([...report.providersAfter].sort())) report.pass = false
    } catch (error) {
      // Only our constant errors may appear verbatim; SDK diagnostics may contain identities.
      const message = String(error?.message ?? error)
      report.failure = { code: /^[A-Z_]+$/.test(message) ? message : 'HOST_RUN_FAILED', messageSha256: hash(message) }
    } finally {
      tail = ''
      if (child) {
        child.terminate()
        try { report.childExited = await child.waitForExit(AbortSignal.timeout(10000)) } catch (error) { report.cleanupErrorSha256 = hash(error?.message ?? error) }
      }
      // Retain the synthetic definition while this helper lives. This keeps synthetic
      // history resumable until deliberate helper disposal; never mutate a user definition.
      report.syntheticDefinitionRetainedUntilHelperDisposal = !!unregister
      report.cancelled = stop.signal.aborted
      await writeFile(resultFile, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
    }
  }
  ctx.effect(() => async () => {
    stop.abort(); clearTimeout(timer); child?.terminate()
    if (done) await done.catch(() => {})
    if (unregister) await unregister()
  }, 'product-tools managed runner cleanup')
  timer = setTimeout(() => {
    done = run()
    done.catch(() => ctx.logger.warn('Tool acceptance evidence write failed.'))
  }, 0)
}
