// Review before mounting. One public title rename of this exact owned ready scene; no retries.
import { constants } from 'node:fs'
import { lstat, open, realpath, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
export const name = 'codex-standby-product-human-approval-rename'
export const inject = ['sessions', 'sessionTitle', 'sessionProjections']
const root = '/tmp/dsh-standby-dev/desktop-approval-checkpoints'
const nonce = '9baea172-ebae-495b-9607-d6aafa9fdaca'
const ownedParent = 'session-49ed13b9-b421-46a1-9dc6-58bb0d7b86a3'
const ownedPath = join(root, `checkpoint-product-human-approval-${nonce}.json`)
const title = 'A09 审批测试 · 9baea172'
const sha = value => createHash('sha256').update(String(value)).digest('hex')
export function apply(ctx, config = {}) {
  const keys = ['execute', 'expectedParentSha256', 'checkpointPath', 'desiredTitle']
  if (config.execute !== true || Object.keys(config).some(key => !keys.includes(key)) || config.expectedParentSha256 !== sha(ownedParent) || config.checkpointPath !== ownedPath || config.desiredTitle !== title) throw new Error('EXACT_OWNED_RENAME_CONFIG_REQUIRED')
  let timer, done, disposed = false
  async function run() {
    const report = { kind: 'production-human-approval-owned-rename', at: new Date().toISOString(), invocationId: randomUUID(), pass: false, checks: [], parentSha256: sha(ownedParent), renameAttempted: false, renameUncertain: false, sceneMutations: 0 }
    const check = (name, pass) => { report.checks.push({ name, pass: !!pass }); if (!pass) throw new Error('OWNED_RENAME_GUARD_FAILED') }
    try {
      const info = await lstat(root)
      check('private-checkpoint-root', info.isDirectory() && !info.isSymbolicLink() && info.uid === process.getuid() && !(info.mode & 0o077) && await realpath(root) === join(await realpath(dirname(root)), root.split('/').at(-1)))
      const fd = await open(ownedPath, constants.O_RDONLY | constants.O_NOFOLLOW)
      let cp
      try { const stat = await fd.stat(); check('private-checkpoint-file', stat.isFile() && stat.size <= 16384 && stat.uid === process.getuid() && !(stat.mode & 0o077)); cp = JSON.parse(await fd.readFile('utf8')) } finally { await fd.close() }
      check('exact-ready-checkpoint-and-live-host', cp.kind === 'production-human-approval-checkpoint' && cp.schema === 1 && cp.runId === nonce && cp.phase === 'ready' && cp.prepareHostPid === 65628 && process.pid === 65628 && cp.parentId === ownedParent && cp.profileSha256 === sha(ctx.get('profileContext')?.dir))
      const matches = ctx.sessions.list().filter(session => session.id === ownedParent && sha(session.id) === config.expectedParentSha256)
      check('one-live-owned-parent', matches.length === 1)
      const before = ctx.sessionProjections.snapshot(matches[0], ['title'])
      report.beforeTitleSha256 = sha(before.values.title ?? '')
      check('not-disposed-before-rename', !disposed)
      report.renameAttempted = true; report.renameUncertain = true
      const accepted = await ctx.sessionTitle.rename(matches[0], title)
      report.renameUncertain = false; report.acceptedSeq = accepted.eventSeq
      const after = ctx.sessionProjections.snapshot(matches[0], ['title'])
      check('accepted-public-title-and-projection-match', accepted.title === title && Number.isSafeInteger(accepted.eventSeq) && after.values.title === title)
      report.title = title; report.pass = true
    } catch (error) { report.failure = { code: 'OWNED_RENAME_FAILED', messageSha256: sha(error?.message ?? error) } }
    finally { await writeFile(join(dirname(fileURLToPath(import.meta.url)), `result-product-human-approval-rename-${report.invocationId}.json`), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 }) }
  }
  ctx.effect(() => async () => { disposed = true; clearTimeout(timer); if (done) await done.catch(() => {}) }, 'owned scene title rename cleanup')
  timer = setTimeout(() => { done = run(); done.catch(() => ctx.logger.warn('Owned title rename evidence write failed.')) }, 0)
}
