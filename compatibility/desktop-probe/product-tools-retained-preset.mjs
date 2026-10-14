// PREPARE ONLY. Explicit enabled:true and mode:'inspect' or mode:'retain' required.
// Inspect reads public documents and writes only hashes/codes/counts. Retain only registers.
// Never starts a browser, process, model, or session. Keep the original live helper mounted.
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'

export const name = 'codex-standby-product-tools-retained-preset'
export const inject = ['agentPresets', 'loader']
const runId = '9c8f3501-d96f-40dd-a89e-ebef5d29ba71'
const presetId = `standby-tools-preset-${runId}`
const presetName = 'Synthetic standby tool acceptance'
const sourceIdSha256 = 'fe6d3468cf5c74d8ec2a95b40f2e05338c37a4202f8fad692d2b64a9cf9b468a'
const presetIdSha256 = 'd9078ab7a9406ce635f5e33706405752ccf8c9bb965f48bc5a52377f4ccd2ebe'
const hash = value => createHash('sha256').update(String(value)).digest('hex')
const fail = code => new Error(code)
const rowsIn = rows => rows.flatMap(row => {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw fail('RETAINED_PRESET_INVALID_ROW')
  return [row, ...rowsIn(Array.isArray(row.config?.plugins) ? row.config.plugins : [])]
})

export async function apply(ctx, config = {}) {
  if (config.enabled !== true) throw fail('RETAINED_PRESET_EXPLICIT_ENABLE_REQUIRED')
  if (Object.keys(config).some(key => !['enabled', 'mode', 'expectedSourceDocumentSha256', 'expectedPresetDocumentSha256'].includes(key))) {
    throw fail('RETAINED_PRESET_CONFIG_UNSUPPORTED')
  }
  if (config.mode !== 'inspect' && config.mode !== 'retain') throw fail('RETAINED_PRESET_MODE_REQUIRED')
  if (config.mode === 'inspect') {
    if (config.expectedSourceDocumentSha256 !== undefined || config.expectedPresetDocumentSha256 !== undefined) {
      throw fail('RETAINED_PRESET_INSPECT_CONFIG_UNSUPPORTED')
    }
    const inspectionId = randomUUID()
    const resultFile = new URL(`./result-product-tools-retained-preset-inspect-${inspectionId}.json`, import.meta.url)
    let timer, done, stopped = false
    ctx.effect(() => async () => { stopped = true; clearTimeout(timer); await done }, 'retained preset inspection cleanup')
    timer = setTimeout(() => {
      done = (async () => {
        const report = { kind: 'retained-preset-public-document-inspection', pass: false,
          sourceIdSha256, presetIdSha256 }
        try {
          // apply has returned; awaiting Loader here also lets the existing owner finish registration.
          try { await ctx.loader.await() } catch { throw fail('RETAINED_PRESET_INSPECT_LOADER_SETTLEMENT_FAILED') }
          if (stopped) throw fail('RETAINED_PRESET_INSPECT_DISPOSED')
          const source = ctx.agentPresets.defaultId
          if (typeof source !== 'string' || hash(source) !== sourceIdSha256) {
            throw fail('RETAINED_PRESET_SOURCE_ID_MISMATCH')
          }
          let sourceDocument, targetDocument
          try { sourceDocument = await ctx.agentPresets.readDocument(source) }
          catch { throw fail('RETAINED_PRESET_SOURCE_READ_FAILED') }
          try { targetDocument = await ctx.agentPresets.readDocument(presetId) }
          catch (error) { throw fail(error?.code === 'agent-preset/not-found' ?
            'RETAINED_PRESET_INSPECT_TARGET_NOT_FOUND' : 'RETAINED_PRESET_EXISTING_READ_FAILED') }
          if (sourceDocument?.agentPreset !== source || targetDocument?.agentPreset !== presetId ||
            typeof sourceDocument.content !== 'string' || typeof targetDocument.content !== 'string') {
            throw fail('RETAINED_PRESET_INSPECT_DOCUMENT_INVALID')
          }
          const yaml = await ctx.loader.import('js-yaml')
          const include = await ctx.loader.import('@deepseek-ai/cordis-plugin-include')
          const load = yaml.load ?? yaml.default?.load
          if (typeof load !== 'function' || !include.entryListSchema) throw fail('RETAINED_PRESET_PUBLIC_PARSER_UNAVAILABLE')
          const sourceRows = load(sourceDocument.content, { schema: include.entryListSchema })
          const targetRows = load(targetDocument.content, { schema: include.entryListSchema })
          if (!Array.isArray(sourceRows) || !Array.isArray(targetRows)) throw fail('RETAINED_PRESET_SOURCE_TREE_INVALID')
          const original = rowsIn(sourceRows), retained = rowsIn(targetRows)
          const added = retained.filter(row => row.id === `standby-tools-${runId}` || row.id === `official-codex-tool-${runId}`)
          if (original.length !== 19 || retained.length !== 21 || added.length !== 2) {
            throw fail('RETAINED_PRESET_INSPECT_ROW_COUNT_MISMATCH')
          }
          const sourceTreeSha256 = hash(JSON.stringify(sourceRows))
          const retainedSourceTreeSha256 = hash(JSON.stringify(targetRows.filter(row =>
            row.id !== `standby-tools-${runId}` && row.id !== `official-codex-tool-${runId}`)))
          if (sourceTreeSha256 !== retainedSourceTreeSha256 || targetDocument.name !== presetName ||
            targetDocument.description !== undefined) throw fail('RETAINED_PRESET_INSPECT_FULL_TREE_MISMATCH')
          const standby = added.find(row => row.id === `standby-tools-${runId}`)
          const official = added.find(row => row.id === `official-codex-tool-${runId}`)
          if (!standby || !official || hash(JSON.stringify(standby)) !== hash(JSON.stringify({
            id: `standby-tools-${runId}`, name: 'dsh-codex-standby/tools', config: { toolPrefix: 'codex_standby_' },
          })) || hash(JSON.stringify(official)) !== hash(JSON.stringify({
            id: `official-codex-tool-${runId}`, name: '@deepseek-ai/dsh-tool-subagent', config: {
              provider: 'codex', toolName: 'subagent_codex', backgroundMode: 'one-shot', maxDepth: 'provider-managed',
            },
          }))) throw fail('RETAINED_PRESET_INSPECT_ADDED_ROWS_MISMATCH')
          report.sourceDocumentSha256 = hash(sourceDocument.content)
          report.presetDocumentSha256 = hash(targetDocument.content)
          report.sourceDeclaredRows = original.length
          report.presetDeclaredRows = retained.length
          report.sourceRowConfigSerializationSha256 = original.map(row => hash(JSON.stringify(row.config ?? null)))
          report.sourceParsedTreeSerializationSha256 = hash(JSON.stringify(sourceRows))
          report.presetParsedTreeSerializationSha256 = hash(JSON.stringify(targetRows))
          report.pass = true
          report.code = 'RETAINED_PRESET_INSPECT_COMPLETE'
        } catch (error) {
          report.code = /^RETAINED_PRESET_[A-Z0-9_]+$/.test(error?.message ?? '') ? error.message : 'RETAINED_PRESET_INSPECT_FAILED'
        }
        await writeFile(resultFile, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
        ctx.logger.info(report.code)
      })().catch(() => ctx.logger.warn('RETAINED_PRESET_INSPECT_RESULT_WRITE_FAILED'))
    }, 0)
    return
  }
  const expectedSourceSha256 = config.expectedSourceDocumentSha256
  if (typeof expectedSourceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expectedSourceSha256)) {
    throw fail('RETAINED_PRESET_SOURCE_DOCUMENT_SHA256_REQUIRED')
  }
  const expectedContentSha256 = config.expectedPresetDocumentSha256
  if (typeof expectedContentSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expectedContentSha256)) {
    throw fail('RETAINED_PRESET_DOCUMENT_SHA256_REQUIRED')
  }
  if (hash(presetId) !== presetIdSha256) throw fail('RETAINED_PRESET_ID_MISMATCH')
  let unregister, stopped = false, ready
  ctx.effect(() => async () => {
    stopped = true
    await ready?.catch(() => {})
    // Existing definitions never supply this disposer and never become ours.
    if (unregister) {
      const release = unregister; unregister = undefined
      try { await release() } catch { throw fail('RETAINED_PRESET_OWNED_RELEASE_FAILED') }
    }
  }, 'retained preset registration cleanup')
  ready = Promise.resolve().then(async () => {
    const source = ctx.agentPresets.defaultId
    if (typeof source !== 'string' || hash(source) !== sourceIdSha256) {
      throw fail('RETAINED_PRESET_SOURCE_ID_MISMATCH')
    }
    let sourceDocument
    try { sourceDocument = await ctx.agentPresets.readDocument(source) }
    catch { throw fail('RETAINED_PRESET_SOURCE_READ_FAILED') }
    if (sourceDocument?.agentPreset !== source || typeof sourceDocument.content !== 'string') {
      throw fail('RETAINED_PRESET_SOURCE_DOCUMENT_INVALID')
    }
    if (hash(sourceDocument.content) !== expectedSourceSha256) throw fail('RETAINED_PRESET_SOURCE_DOCUMENT_SHA256_MISMATCH')
    // These are public parser exports, imported through the public Host Loader seam.
    let yaml, include
    try {
      yaml = await ctx.loader.import('js-yaml')
      include = await ctx.loader.import('@deepseek-ai/cordis-plugin-include')
    } catch { throw fail('RETAINED_PRESET_PUBLIC_PARSER_IMPORT_FAILED') }
    const load = yaml.load ?? yaml.default?.load
    const dump = yaml.dump ?? yaml.default?.dump
    const { entryListSchema } = include
    if (typeof load !== 'function' || typeof dump !== 'function' || !entryListSchema) {
      throw fail('RETAINED_PRESET_PUBLIC_PARSER_UNAVAILABLE')
    }
    let plugins
    try { plugins = load(sourceDocument.content, { schema: entryListSchema }) }
    catch { throw fail('RETAINED_PRESET_SOURCE_PARSE_FAILED') }
    if (!Array.isArray(plugins)) throw fail('RETAINED_PRESET_SOURCE_TREE_INVALID')
    const declared = rowsIn(plugins)
    if (declared.length !== 19) throw fail('RETAINED_PRESET_SOURCE_ROW_COUNT_MISMATCH')
    const standbyId = `standby-tools-${runId}`
    const officialId = `official-codex-tool-${runId}`
    if (declared.some(row => row.id === standbyId || row.id === officialId ||
      row.name === 'dsh-codex-standby/tools' ||
      (row.name === '@deepseek-ai/dsh-tool-subagent' && row.config?.toolName === 'subagent_codex'))) {
      throw fail('RETAINED_PRESET_SOURCE_ALREADY_CONTAINS_TOOLS')
    }
    // Preserve the full declarative tree, including nested rows and !!js expressions.
    plugins.push({ id: standbyId, name: 'dsh-codex-standby/tools', config: { toolPrefix: 'codex_standby_' } })
    plugins.push({ id: officialId, name: '@deepseek-ai/dsh-tool-subagent', config: {
      provider: 'codex', toolName: 'subagent_codex', backgroundMode: 'one-shot', maxDepth: 'provider-managed',
    } })
    let expectedContent
    try { expectedContent = dump(plugins, { schema: entryListSchema, noRefs: true, lineWidth: -1 }) }
    catch { throw fail('RETAINED_PRESET_SERIALIZATION_FAILED') }
    if (hash(expectedContent) !== expectedContentSha256) throw fail('RETAINED_PRESET_FULL_TREE_SHA256_MISMATCH')
    const matches = document => document?.agentPreset === presetId && document.name === presetName &&
      document.description === undefined && typeof document.content === 'string' &&
      hash(document.content) === expectedContentSha256
    let existing, missing = false
    try { existing = await ctx.agentPresets.readDocument(presetId) }
    catch (error) {
      if (error?.code !== 'agent-preset/not-found') throw fail('RETAINED_PRESET_EXISTING_READ_FAILED')
      missing = true
    }
    if (stopped) throw fail('RETAINED_PRESET_DISPOSED_DURING_PREPARATION')
    if (!missing) {
      if (!matches(existing)) throw fail('RETAINED_PRESET_EXISTING_DEFINITION_MISMATCH')
      ctx.logger.info(`RETAINED_PRESET_EXISTING_VERIFIED ${presetIdSha256} ${expectedContentSha256}`)
      return
    }
    try { unregister = await ctx.agentPresets.register({ id: presetId, name: presetName, plugins }) }
    catch { throw fail('RETAINED_PRESET_REGISTER_FAILED_NO_RETRY') }
    // No roster audit here: list() can await this Host row's own Loader activation.
    let registered
    try { registered = await ctx.agentPresets.readDocument(presetId) }
    catch { throw fail('RETAINED_PRESET_REGISTERED_READ_FAILED') }
    if (!matches(registered)) throw fail('RETAINED_PRESET_REGISTERED_DEFINITION_MISMATCH')
    ctx.logger.info(`RETAINED_PRESET_REGISTERED ${presetIdSha256} ${expectedContentSha256}`)
  })
  try { await ready }
  catch (error) {
    // Release only a registration we actually created; never touch an existing owner.
    if (unregister) {
      const release = unregister; unregister = undefined
      try { await release() } catch { throw fail('RETAINED_PRESET_OWNED_RELEASE_FAILED') }
    }
    throw error
  }
}
