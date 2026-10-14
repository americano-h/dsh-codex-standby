// Optional one-shot Host preflight. Review before mounting; no scene or Profile writes.
// Read only the configured known-live session's public agentPreset projection.
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'codex-standby-approval-preset-readonly'
export const inject = ['sessions', 'sessionProjections', 'agentPresets']
const root = '/tmp/dsh-standby-dev/desktop-approval-preset-checkpoints'
const sha = value => createHash('sha256').update(String(value)).digest('hex')
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 256
const fail = code => Object.assign(new Error(code), { code })

export function apply(ctx, config = {}) {
  if (config.enabled !== true || config.readOnly !== true || Object.keys(config).some(key => !['enabled', 'readOnly', 'expectedMainSha256'].includes(key)) || !/^[a-f0-9]{64}$/.test(config.expectedMainSha256 ?? '')) throw fail('EXPLICIT_KNOWN_MAIN_REQUIRED')
  const runId = randomUUID(), directory = dirname(fileURLToPath(import.meta.url))
  const report = { kind: 'production-approval-preset-readonly', schema: 1, runId, at: new Date().toISOString(), pass: false, expectedMainSha256: config.expectedMainSha256, sceneMutations: 0 }
  let disposed = false, done
  const run = async () => {
    try {
      if (disposed) throw fail('HELPER_DISPOSED')
      const matches = ctx.sessions.list().filter(session => sha(session.id) === config.expectedMainSha256)
      if (matches.length !== 1) throw fail('KNOWN_MAIN_NOT_LIVE')
      const snapshot = ctx.sessionProjections.snapshot(matches[0], ['agentPreset'])
      const sourcePreset = snapshot.values.agentPreset, defaultPreset = ctx.agentPresets.defaultId
      if (!validId(sourcePreset) || !validId(defaultPreset) || !Number.isSafeInteger(snapshot.asOfSeq) || snapshot.asOfSeq < -1) throw fail('PUBLIC_PRESET_PROJECTION_UNAVAILABLE')
      report.actualPresetSha256 = sha(sourcePreset)
      report.defaultPresetSha256 = sha(defaultPreset)
      report.actualEqualsDefault = sourcePreset === defaultPreset
      report.asOfSeq = snapshot.asOfSeq
      report.scope = 'known-live-session-only; production browser must separately verify current mainView'
      if (disposed) throw fail('HELPER_DISPOSED')
      await mkdir(root, { recursive: true, mode: 0o700 })
      const info = await lstat(root)
      if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid() || (info.mode & 0o077) || await realpath(root) !== join(await realpath(dirname(root)), root.split('/').at(-1))) throw fail('CHECKPOINT_ROOT_NOT_PRIVATE')
      if (disposed) throw fail('HELPER_DISPOSED')
      const checkpointPath = join(root, `checkpoint-product-approval-preset-${runId}.json`)
      const file = await open(checkpointPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
      try {
        await file.writeFile(JSON.stringify({ kind: 'production-approval-preset-checkpoint', schema: 1, runId, observedAt: report.at, hostPid: process.pid, expectedMainSha256: config.expectedMainSha256, asOfSeq: snapshot.asOfSeq, sourcePreset, defaultPreset }, null, 2) + '\n')
      } finally { await file.close() }
      report.checkpointPath = checkpointPath
      report.pass = true
      report.code = 'KNOWN_LIVE_PRESET_OBSERVED'
    } catch (error) {
      report.code = ['HELPER_DISPOSED', 'KNOWN_MAIN_NOT_LIVE', 'PUBLIC_PRESET_PROJECTION_UNAVAILABLE', 'CHECKPOINT_ROOT_NOT_PRIVATE'].includes(error?.code) ? error.code : 'PREFLIGHT_FAILED'
      report.failureSha256 = sha(error?.message ?? error)
    }
    await writeFile(join(directory, `result-product-approval-preset-readonly-${runId}.json`), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  }
  const timer = setTimeout(() => { done = run(); done.catch(() => ctx.logger.warn('Approval preset read-only evidence write failed.')) }, 0)
  ctx.effect(() => async () => { disposed = true; clearTimeout(timer); if (done) await done.catch(() => {}) }, 'approval preset read-only cleanup')
}
