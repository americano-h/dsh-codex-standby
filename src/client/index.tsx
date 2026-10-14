import type { Context } from '@deepseek-ai/cordis'
import React from 'react'
import { RemoteStreamCarrierError } from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import TYPERT_REMOTE from '../../lib/typert.remote-client.js'
import { StandbyPanel } from './standby-panel.tsx'

export const name = 'codex-standby-client'
export const inject = ['remote']

/** Mount the generated contribution before resolving the namespace dependency. */
export async function apply(ctx: Context): Promise<void> {
  await ctx.remote.$mount(TYPERT_REMOTE)
  ctx.plugin({
    inject: ['slots', 'layout', 'sessions', 'remote', 'remote.codexStandby'],
    apply: mountPanel,
  })
}

function mountPanel(ctx: Context): void {
  const carrierEnded = () => new RemoteStreamCarrierError('Standby event connection ended.')
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: 'codex-standby',
  }, () => <StandbyPanel ctx={ctx} carrierEnded={carrierEnded} />))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: 'codex-standby', label: 'Codex standby', order: 90,
  }, () => <span aria-hidden="true">C</span>))
}
