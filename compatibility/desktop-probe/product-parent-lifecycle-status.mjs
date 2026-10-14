// Independent read-only Host diagnostic. Does not invoke the A16 helper or mutate presets/sessions.
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'codex-standby-parent-lifecycle-status'
export const inject = ['agentPresets', 'loader']
const hash = value => createHash('sha256').update(String(value)).digest('hex')
export function apply(ctx, config = {}) {
  if (config.enabled !== true || Object.keys(config).some(key => !['enabled', 'sourcePreset'].includes(key)) || (config.sourcePreset !== undefined && (typeof config.sourcePreset !== 'string' || !config.sourcePreset))) throw new Error('Explicit enabled:true and supported configuration required')
  const runId = randomUUID(), directory = dirname(fileURLToPath(import.meta.url))
  const stem = `result-product-parent-lifecycle-status-${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}`
  const report = { kind: 'production-parent-lifecycle-status', at: new Date().toISOString(), runSha256: hash(runId), readOnly: true, mutationCalls: 0, checks: [] }
  let timer, cancelled = false
  const save = async phase => {
    const file = resolve(directory, `${stem}-${phase}.json`)
    await writeFile(file, JSON.stringify({ ...report, phase }, null, 2), { flag: 'wx', mode: 0o600 })
    ctx.logger.info(`Parent lifecycle read-only diagnostic ${phase}: ${file}`)
  }
  const bounded = async (label, fn) => {
    const started = Date.now()
    let timeout
    try {
      const value = await Promise.race([Promise.resolve().then(fn), new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('READ_TIMEOUT')), 6000) })])
      return { label, status: 'fulfilled', elapsedMs: Date.now() - started, value }
    } catch (caught) {
      return { label, status: caught?.message === 'READ_TIMEOUT' ? 'timeout' : 'rejected', elapsedMs: Date.now() - started, errorSha256: hash(caught?.message ?? caught), ...(caught?.code === 'agent-preset/not-found' ? { code: caught.code } : {}) }
    } finally { clearTimeout(timeout) }
  }
  const run = async () => {
    const presets = ctx.get('agentPresets'), loader = ctx.get('loader')
    report.checks.push({ label: 'public-services', pass: !!presets && !!loader, readDocumentAvailable: typeof presets?.readDocument === 'function', listAvailable: typeof presets?.list === 'function', loaderImportAvailable: typeof loader?.import === 'function' })
    let defaultId
    try {
      defaultId = presets?.defaultId
      report.checks.push({ label: 'default-id', status: 'fulfilled', defined: typeof defaultId === 'string' && defaultId.length > 0, ...(typeof defaultId === 'string' ? { sha256: hash(defaultId) } : {}) })
    } catch (caught) { report.checks.push({ label: 'default-id', status: 'rejected', errorSha256: hash(caught?.message ?? caught) }) }
    const source = config.sourcePreset ?? defaultId
    report.checks.push({ label: 'source-id', explicit: config.sourcePreset !== undefined, defined: typeof source === 'string' && source.length > 0, ...(typeof source === 'string' ? { sha256: hash(source) } : {}) })
    // Persist the synchronous preflight before a public list potentially awaits Loader.
    await save('preflight')
    if (cancelled) return
    // The reads start independently; a roster/activation stall cannot hide readDocument's outcome.
    const [document, roster] = await Promise.all([
      bounded('source-document', async () => {
        if (typeof source !== 'string' || !source || typeof presets?.readDocument !== 'function') throw new Error('SOURCE_DOCUMENT_UNAVAILABLE')
        const value = await presets.readDocument(source)
        return { sourceMatches: value.agentPreset === source, contentIsString: typeof value.content === 'string', ...(typeof value.content === 'string' ? { bytes: Buffer.byteLength(value.content), contentSha256: hash(value.content) } : {}) }
      }),
      bounded('public-roster', async () => {
        if (typeof presets?.list !== 'function') throw new Error('PUBLIC_ROSTER_UNAVAILABLE')
        const rows = await presets.list()
        if (!Array.isArray(rows)) throw new Error('PUBLIC_ROSTER_INVALID')
        return { count: rows.length, sourcePresent: rows.some(row => row.id === source), sourceBroken: rows.find(row => row.id === source)?.broken !== undefined, synthetic: rows.filter(row => typeof row.id === 'string' && row.id.startsWith('standby-parent-lifecycle-preset-')).map(row => ({ idSha256: hash(row.id), broken: row.broken !== undefined })) }
      }),
    ])
    report.checks.push(document, roster)
    report.checks.push({ label: 'prelude-localization', documentRead: document.status, rosterRead: roster.status, syntheticCount: roster.value?.synthetic.length ?? null, privateRunStageUnavailable: true, noAutomaticRetry: true })
    report.cancelled = cancelled
    await save('final')
  }
  ctx.effect(() => () => { cancelled = true; clearTimeout(timer) }, 'read-only lifecycle diagnostic timer cleanup')
  // Do not await public roster reads inside Loader apply.
  timer = setTimeout(() => { run().catch(caught => ctx.logger.warn(`Parent lifecycle read-only diagnostic failed: ${hash(caught?.message ?? caught)}`)) }, 0)
}
