import { apply as launch } from './product-host.mjs'
export const name = 'codex-standby-product-ui-acceptance'
export const inject = ['connection', 'webServer', 'subprocess']
export async function apply(ctx) { await launch(ctx, { mode: 'ui' }) }
