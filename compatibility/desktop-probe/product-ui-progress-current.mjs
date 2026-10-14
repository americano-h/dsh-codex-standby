// Explicit fresh import of the reviewed UI helper; all behavior remains in its source.
import { randomUUID } from 'node:crypto'
export const name = 'codex-standby-product-ui-progress-current'
export const inject = ['connection', 'webServer', 'subprocess', 'sessions']
export const generation = 'progress-current-v2-dual-boundary'
export async function apply(ctx, config) {
  const source = new URL('./product-ui-progress.mjs', import.meta.url)
  source.searchParams.set('nonce', randomUUID())
  return (await import(source.href)).apply(ctx, config)
}
