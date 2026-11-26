import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-app-boot'
import { z } from 'zod'
import type {} from '../service/remote.ts'

export const name = 'codex-standby-matrix-preset'
// Presets eagerly activate their tool consumers. Wait for the root service first.
export const inject = ['agentPresets', 'configEditor', 'standbyService', 'standbyHost']
export const Config = z.object({}).strict()
export type Config = z.infer<typeof Config>
const toolsModule = 'dsh-codex-standby/tools'
const toolsId = 'codex-standby-tools'
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** Copy raw entry data: nested groups, isolation and !!js nodes stay declarative. */
export function matrixDefinition(ctx: Context): PresetDefinition {
  const candidates = ctx.configEditor.entries().filter(entry =>
    entry.options.name === '@deepseek-ai/dsh-agent-preset' &&
    isRecord(entry.options.config) && entry.options.config.id === 'standard')
  if (candidates.length !== 1 || candidates[0].disabled) throw new Error('MATRIX_STANDARD_UNAVAILABLE')
  const config: unknown = candidates[0].options.config
  if (!isRecord(config) || !Array.isArray(config.plugins) || config.plugins.length === 0) {
    throw new Error('MATRIX_STANDARD_INVALID')
  }
  const plugins: unknown[] = structuredClone(config.plugins)
  const existing: { row: Record<string, unknown>; enabled: boolean }[] = []
  let collision = false
  function visit(rows: unknown[], enabled: boolean): void {
    for (const row of rows) {
      if (!isRecord(row) || typeof row.name !== 'string') throw new Error('MATRIX_STANDARD_INVALID')
      // Raw conditions are preserved, never evaluated here. Reuse must be unconditionally enabled.
      const active = enabled && (row.disabled === undefined || row.disabled === false) && row.if === undefined
      if (row.name === toolsModule) existing.push({ row, enabled: active })
      if (row.id === toolsId) collision = true
      if (row.group === true && Array.isArray(row.config)) visit(row.config, active)
    }
  }
  visit(plugins, true)
  if (existing.length > 1 || existing.some(item => !item.enabled)) throw new Error('MATRIX_STANDBY_TOOLS_CONFLICT')
  if (existing.length === 0) {
    if (collision) throw new Error('MATRIX_STANDBY_TOOLS_CONFLICT')
    plugins.push({ id: toolsId, name: toolsModule, config: { toolPrefix: 'codex_standby_' } })
  }
  return {
    id: 'matrix', name: 'Matrix Mode', order: 1.5,
    description: 'Standard tools + Codex standby. Claude Code standby is under development. 标准工具 + Codex standby；Claude Code standby 待开发。',
    plugins: plugins as PresetDefinition['plugins'],
  }
}

/** Register an independent preset and own both reload work and registry disposers. */
export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  Config.parse(config)
  let stopped = false
  let dispose: (() => Promise<void>) | undefined
  let current: PresetDefinition | undefined
  let pending: Promise<void> = Promise.resolve()
  ctx.effect(() => async () => {
    stopped = true
    await pending.catch(() => undefined)
    await dispose?.()
    dispose = undefined
  }, 'Matrix preset registration')
  async function reconcile(): Promise<void> {
    if (stopped) return
    let next: PresetDefinition
    try { next = matrixDefinition(ctx) }
    catch (error) {
      await dispose?.()
      dispose = undefined
      current = undefined
      throw error
    }
    if (isDeepStrictEqual(current, next)) return
    await dispose?.()
    dispose = undefined
    current = undefined
    if (stopped) return
    const release = await ctx.agentPresets.register(next)
    if (stopped) await release()
    else { dispose = release; current = next }
  }
  // Keep initial work owned even if the scope is disposed while register awaits.
  pending = reconcile()
  await pending
  ctx.on('app-boot/config-reload', () => {
    pending = pending.then(reconcile).catch(error => {
      ctx.logger.warn(error instanceof Error && /^MATRIX_[A-Z_]+$/.test(error.message)
        ? error.message : 'MATRIX_PRESET_RELOAD_FAILED')
    })
  })
}
