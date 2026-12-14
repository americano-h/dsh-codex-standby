import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type {} from '../service/remote.ts'
import { registerTools } from './index.ts'

/** Scoped tool consumer: the root plugin owns the persistent service and Remote facade. */
export const name = 'codex-standby-tools'
export const inject = ['tools', 'agents', 'subagents', 'standbyService', 'standbyHost']
export const Config = z.object({
  toolPrefix: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).default('outsiders_standby_'),
}).strict()
export type Config = z.infer<typeof Config>

/** Mount this plugin row inside an Agent Preset to select its model tool family. */
export function apply(ctx: Context, config: Config = { toolPrefix: 'outsiders_standby_' }): void {
  const parsed = Config.parse(config)
  ctx.effect(() => registerTools(ctx, ctx.standbyService, ctx.standbyHost, parsed.toolPrefix), 'codex-standby.tools')
}
