import { apply as launch } from './product-host.mjs?diagnostic=1'
export const name = 'codex-standby-product-diagnostics'
export const inject = ['connection', 'webServer', 'subprocess']
export async function apply(ctx, config) { await launch(ctx,{mode:config?.mode ?? 'smoke'}) }
