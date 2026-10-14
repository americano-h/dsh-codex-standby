import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-subprocess'
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry'
import { Config, parseConfig } from './config.ts'
import { createHostAdapter, type ProfileFacts } from './host/adapter.ts'
import { fail, isObject } from './host/seams.ts'
import { StandbyRepository } from './persistence/repository.ts'
import { createConnectionFactory } from './protocol/transport.ts'
import { StandbyService } from './service/standby-service.ts'
import CodexStandby from './service/remote.ts'
import { TYPERT } from '../lib/typert.host.js'

export { Config }
export type { StandbyConfig } from './config.ts'
export * from './types.ts'
export const name = 'codex-standby'
export const inject = ['connection', 'subprocess', 'workspaceRegistry', 'typert']
/** The boot package is launcher-private: inspect the public Context service structurally. */
function profileFacts(ctx: Context): ProfileFacts {
  const value: unknown = ctx.get('profileContext')
  if (!isObject(value) || typeof value.name !== 'string' || typeof value.dir !== 'string' || typeof value.home !== 'string') fail('HOST_VERSION_UNSUPPORTED', 'Launcher profile facts are unavailable.', 'host.profile')
  return { name: value.name, dir: value.dir, home: value.home }
}
export async function apply(ctx: Context, options: unknown): Promise<void> {
  const config = parseConfig(options)
  const host = createHostAdapter(ctx, profileFacts(ctx))
  const repository = await StandbyRepository.open(host.storeRoot)
  const log = ctx.logger('codex-standby')
  const service = new StandbyService({ host, repository, config, factory: createConnectionFactory(ctx), diagnostic: (agentId, stage, code) => { log.warn('standby=%s stage=%s code=%s', agentId, stage, code) } })
  // Register cleanup immediately; reload cannot leave a lock or a process owner behind.
  ctx.effect(() => () => service.dispose(), 'codex-standby cleanup')
  await service.recover()
  ctx.provide('standbyHost', host)
  ctx.provide('standbyService', service)
  // The official generator declares its artifact as unknown; the registry validates it at runtime.
  ctx.typert.register(TYPERT as TypertContribution)
  ctx.plugin(CodexStandby)
  ctx.on('workspace/session-stop', async request => { await service.freezeParent(request.sessionId) })
}
