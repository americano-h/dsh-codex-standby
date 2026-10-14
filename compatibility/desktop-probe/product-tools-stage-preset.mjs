// PREPARE ONLY: parent reviews and mounts this helper before authorizing staging.
// Appends one disabled official preset declaration. Never edits or disposes the live owner.
// ReadDocument and public YAML parser only; no process, model, session, or loader mutation.
import { createHash, randomUUID } from 'node:crypto'
import { readFile, appendFile, writeFile, lstat } from 'node:fs/promises'

export const name = 'codex-standby-product-tools-stage-preset'
export const inject = ['agentPresets', 'loader']
const profilePath = '/Users/mac/.dsh/profiles/desktop/cordis.patch.yml'
const retainedId = 'standby-tools-preset-9c8f3501-d96f-40dd-a89e-ebef5d29ba71'
const declarationId = 'standby-tools-persistent-preset-9c8f3501-d96f-40dd-a89e-ebef5d29ba71'
const presetName = 'Synthetic standby tool acceptance'
const documentSha256 = '4e53c4b27d3c700cb108c125ae8db706fc2b7b33d535b71165e0dfdf6a61c3e5'
const parsedTreeSha256 = '4953e5aadb3a6ea683910892077bc956ba8477a09f635dee8eafa51494586e1d'
const hash = text => createHash('sha256').update(text).digest('hex')
const fail = code => new Error(code)
const allRows = rows => rows.flatMap(row => {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw fail('STAGE_PRESET_ROW_INVALID')
  return [row, ...allRows(Array.isArray(row.config?.plugins) ? row.config.plugins : [])]
})
const duplicate = value => {
  if (!value || typeof value !== 'object') return false
  if (value.id === declarationId || value.id === retainedId) return true
  return Object.values(value).some(duplicate)
}

export function apply(ctx, config = {}) {
  if (config.enabled !== true || config.mode !== 'stage-profile') throw fail('STAGE_PRESET_EXPLICIT_MODE_REQUIRED')
  if (Object.keys(config).some(key => !['enabled', 'mode', 'pinPath'].includes(key))) {
    throw fail('STAGE_PRESET_CONFIG_UNSUPPORTED')
  }
  // Separate sanitized pin avoids hashing a Profile that contains its own expected hash.
  // Parent writes this pin wx/0600 for the exact final Profile text that enables this helper.
  if (typeof config.pinPath !== 'string' || !/^\/private\/tmp\/dsh-standby-dev\/desktop-restart-checkpoints\/checkpoint-product-preset-stage-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/.test(config.pinPath)) {
    throw fail('STAGE_PRESET_PROFILE_PIN_PATH_INVALID')
  }
  const pinFile = config.pinPath
  const operationId = randomUUID()
  const resultFile = new URL(`./result-product-tools-stage-preset-${operationId}.json`, import.meta.url)
  let timer, done, stopped = false
  ctx.effect(() => async () => { stopped = true; clearTimeout(timer); await done }, 'stage preset operation cleanup')
  timer = setTimeout(() => {
    done = (async () => {
      const report = { kind: 'disabled-official-preset-profile-staging', pass: false,
        documentSha256, parsedTreeSha256, profileWriteAttempted: false }
      try {
        let pin
        try { pin = JSON.parse(await readFile(pinFile, 'utf8')) } catch { throw fail('STAGE_PRESET_PROFILE_PIN_READ_FAILED') }
        if (!pin || typeof pin !== 'object' || Array.isArray(pin) || Object.keys(pin).length !== 1 ||
          typeof pin.expectedProfileSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(pin.expectedProfileSha256)) {
          throw fail('STAGE_PRESET_PROFILE_PIN_INVALID')
        }
        const expectedProfileSha256 = pin.expectedProfileSha256
        report.expectedProfileSha256 = expectedProfileSha256
        // apply has returned; this cannot wait on its own Loader activation.
        try { await ctx.loader.await() } catch { throw fail('STAGE_PRESET_LOADER_SETTLEMENT_FAILED') }
        if (stopped) throw fail('STAGE_PRESET_DISPOSED')
        let document
        try { document = await ctx.agentPresets.readDocument(retainedId) }
        catch (error) { throw fail(error?.code === 'agent-preset/not-found' ?
          'STAGE_PRESET_TARGET_NOT_FOUND' : 'STAGE_PRESET_TARGET_READ_FAILED') }
        if (document?.agentPreset !== retainedId || document.name !== presetName ||
          document.description !== undefined || typeof document.content !== 'string' ||
          hash(document.content) !== documentSha256) throw fail('STAGE_PRESET_PUBLIC_DOCUMENT_MISMATCH')
        let yaml, include
        try {
          yaml = await ctx.loader.import('js-yaml')
          include = await ctx.loader.import('@deepseek-ai/cordis-plugin-include')
        } catch { throw fail('STAGE_PRESET_PUBLIC_PARSER_IMPORT_FAILED') }
        const load = yaml.load ?? yaml.default?.load
        const dump = yaml.dump ?? yaml.default?.dump
        const { entryListSchema: schema } = include
        if (typeof load !== 'function' || typeof dump !== 'function' || !schema) throw fail('STAGE_PRESET_PUBLIC_PARSER_UNAVAILABLE')
        const options = { schema, noRefs: true, lineWidth: -1 }
        let plugins
        try { plugins = load(document.content, { schema }) } catch { throw fail('STAGE_PRESET_PUBLIC_DOCUMENT_PARSE_FAILED') }
        if (!Array.isArray(plugins) || allRows(plugins).length !== 21 ||
          hash(JSON.stringify(plugins)) !== parsedTreeSha256 || hash(dump(plugins, options)) !== documentSha256) {
          throw fail('STAGE_PRESET_FULL_TREE_MISMATCH')
        }
        const declaration = { id: declarationId, disabled: true, name: '@deepseek-ai/dsh-agent-preset',
          config: { id: retainedId, name: presetName, plugins } }
        const patch = { insert: [declaration] }
        const suffix = '\n' + dump([patch], options)
        const statBefore = await lstat(profilePath)
        if (!statBefore.isFile() || statBefore.isSymbolicLink()) throw fail('STAGE_PRESET_PROFILE_NOT_REGULAR_FILE')
        const before = await readFile(profilePath, 'utf8')
        if (hash(before) !== expectedProfileSha256) throw fail('STAGE_PRESET_PROFILE_BASELINE_MISMATCH')
        let original, combined
        try {
          original = load(before, { schema })
          combined = load(before + suffix, { schema })
        } catch { throw fail('STAGE_PRESET_PROFILE_YAML_PARSE_FAILED') }
        if (!Array.isArray(original) || duplicate(original)) throw fail('STAGE_PRESET_PROFILE_DUPLICATE_OR_INVALID')
        if (!Array.isArray(combined) || combined.length !== original.length + 1 ||
          JSON.stringify(combined.slice(0, -1)) !== JSON.stringify(original) ||
          JSON.stringify(combined.at(-1)) !== JSON.stringify(patch)) throw fail('STAGE_PRESET_APPEND_SEMANTICS_MISMATCH')
        const parsedDeclaration = combined.at(-1)?.insert?.[0]
        if (parsedDeclaration?.disabled !== true || parsedDeclaration.name !== '@deepseek-ai/dsh-agent-preset' ||
          hash(dump(parsedDeclaration.config.plugins, options)) !== documentSha256) throw fail('STAGE_PRESET_APPENDED_DECLARATION_MISMATCH')
        if (stopped) throw fail('STAGE_PRESET_DISPOSED_BEFORE_WRITE')
        // Second read immediately before append: reject changes; never retry an uncertain write.
        const second = await readFile(profilePath, 'utf8')
        const statSecond = await lstat(profilePath)
        if (second !== before || hash(second) !== expectedProfileSha256 || !statSecond.isFile() ||
          statSecond.isSymbolicLink() || statSecond.dev !== statBefore.dev || statSecond.ino !== statBefore.ino) {
          throw fail('STAGE_PRESET_PROFILE_CHANGED_BEFORE_WRITE')
        }
        report.profileBeforeSha256 = hash(before)
        report.appendedPatchSha256 = hash(suffix)
        report.expectedProfileAfterSha256 = hash(before + suffix)
        report.profileWriteAttempted = true
        // Read/compare plus append is not filesystem CAS; an external write after this check is detectable,
        // but cannot be excluded. Report any post-write difference without retrying or rolling it back.
        await appendFile(profilePath, suffix, { encoding: 'utf8', flag: 'a' })
        const after = await readFile(profilePath, 'utf8')
        if (after !== before + suffix) throw fail('STAGE_PRESET_PROFILE_AFTER_WRITE_MISMATCH_NO_RETRY')
        let reread
        try { reread = load(after, { schema }) } catch { throw fail('STAGE_PRESET_PROFILE_REREAD_PARSE_FAILED_NO_RETRY') }
        const staged = reread?.at(-1)?.insert?.[0]
        if (!staged || staged.id !== declarationId || staged.disabled !== true ||
          staged.config?.id !== retainedId || hash(dump(staged.config.plugins, options)) !== documentSha256) {
          throw fail('STAGE_PRESET_PROFILE_REREAD_DECLARATION_MISMATCH_NO_RETRY')
        }
        report.profileAfterSha256 = hash(after)
        report.originalPatchItems = original.length
        report.appendedPatchItems = 1
        report.declaredPresetRows = 21
        report.code = 'STAGE_PRESET_DISABLED_DECLARATION_APPENDED'
        report.pass = true
      } catch (error) {
        report.code = /^STAGE_PRESET_[A-Z0-9_]+$/.test(error?.message ?? '') ? error.message : 'STAGE_PRESET_OPERATION_FAILED'
      }
      await writeFile(resultFile, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
      ctx.logger.info(report.code)
    })().catch(() => ctx.logger.warn('STAGE_PRESET_RESULT_WRITE_FAILED'))
  }, 0)
}
