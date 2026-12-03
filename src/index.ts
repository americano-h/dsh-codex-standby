import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-subprocess'
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry'
import { PluginConfig as Config, loadConfig, ProfileSettings } from './config.ts'
import { createHostAdapter, type ProfileFacts } from './host/adapter.ts'
import { createCapabilityRegistry } from './host/capabilities.ts'
import { liveReportTarget, registerDeliveryProjection } from './host/reporting.ts'
import { installSettlementRouting } from './host/settlement.ts'
import { fail, isObject } from './host/seams.ts'
import { StandbyRepository } from './persistence/repository.ts'
import { createConnectionFactory } from './protocol/transport.ts'
import { StandbyService } from './service/standby-service.ts'
import { guardChildRelay, registerProvider } from './tools/index.ts'
import * as standbyTools from './tools/preset.ts'
import CodexStandby, { CodexStandbyPresence } from './service/remote.ts'
import { TYPERT } from '../lib/typert.host.js'

export { Config }
export type { StandbyConfig } from './config.ts'
export * from './types.ts'
export const name = 'codex-standby'
export const inject = ['connection', 'subprocess', 'workspaceRegistry', 'typert', 'agents', 'sessions', 'sessionProjections', 'subagents', 'tools']
/** The boot package is launcher-private: inspect the public Context service structurally. */
function profileFacts(ctx: Context): ProfileFacts {
  const value: unknown = ctx.get('profileContext')
  if (!isObject(value) || typeof value.name !== 'string' || typeof value.dir !== 'string' || typeof value.home !== 'string') fail('HOST_VERSION_UNSUPPORTED', 'Launcher profile facts are unavailable.', 'host.profile')
  return { name: value.name, dir: value.dir, home: value.home }
}
export async function apply(ctx: Context, options: unknown): Promise<void> {
  const profile = profileFacts(ctx)
  const config = await loadConfig(options, profile.dir)
  const host = createHostAdapter(ctx, profile, (parent, child) => config.childPermissions?.[parent + '/' + child])
  const log = ctx.logger('codex-standby')
  const delivery = await registerDeliveryProjection(ctx)
  ctx.effect(() => () => delivery.dispose(), 'codex-standby delivery projection')
  const repository = await StandbyRepository.open(host.storeRoot)
  const service = new StandbyService({ host, repository, config, factory: createConnectionFactory(ctx), reportTarget: record => liveReportTarget(ctx, record, delivery), diagnostic: (agentId, stage, code) => { log.warn('standby=%s stage=%s code=%s', agentId, stage, code) } })
  // Register cleanup immediately; reload cannot leave a lock or a process owner behind.
  ctx.effect(() => () => service.dispose(), 'codex-standby cleanup')
  await service.recover()
  const sharedRegistry = ctx.get('standbyCapabilities') as ReturnType<typeof createCapabilityRegistry> | undefined
  const registry = sharedRegistry ?? createCapabilityRegistry()
  if (!sharedRegistry) ctx.provide('standbyCapabilities', registry)
  ctx.effect(() => registry.register('codex', {
    'session.resume': 'supported', 'turn.steer': 'supported', 'turn.interrupt': 'supported',
    'approval.interactive': 'supported', 'input.request': 'degraded', 'context.compact': 'unsupported',
    'history.read': 'degraded', 'progress.events': 'supported', 'usage.report': 'degraded', 'sandbox.readonly': 'supported',
  }), 'Codex standby capabilities')
  ctx.provide('standbyHost', host)
  ctx.provide('standbyService', service)
  ctx.provide('standbySettings', new ProfileSettings(config, options, () => service.refreshSettings()))
  ctx.effect(() => installSettlementRouting(ctx.subagents, () => log.warn('Could not route standby completion.'), async (child, parentId, seq) => {
    const parent = ctx.agents.get(parentId as typeof child.id)
    if (!parent) return null
    return service.claimNativeOutcome(await host.identity(parent), child.id, seq)
  }), 'codex-standby native settlement')
  ctx.tools.guard(guardChildRelay)
  registerProvider(ctx)
  ctx.plugin(standbyTools, { toolPrefix: 'outsiders_standby_' })
  // The official generator declares its artifact as unknown; the registry validates it at runtime.
  ctx.typert.register(TYPERT as TypertContribution)
  ctx.plugin(CodexStandby)
  ctx.plugin(CodexStandbyPresence)
  ctx.on('workspace/session-stop', async request => { await service.freezeParent(request.sessionId) })
}
