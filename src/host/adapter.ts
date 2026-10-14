import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-client-connection'
import { resolveChildCwd } from '@deepseek-ai/dsh-subagent'
import { realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { digest, fail } from './seams.ts'
import type { ParentIdentity } from '../types.ts'

/** Profile facts are launcher-owned; this narrow view never imports boot implementation values. */
export interface ProfileFacts { name: string; dir: string; home: string }
export interface StandbyHost {
  readonly profileId: string
  readonly storeRoot: string
  readonly codexHomeFingerprint: string
  identity(agent: Agent | undefined): Promise<ParentIdentity>
  archived(parentSessionId: string): boolean
  requireOperator(caller: Context): void
}
export function createHostAdapter(ctx: Context, profile: ProfileFacts): StandbyHost {
  if (!profile.dir || !profile.home || !profile.name) fail('HOST_VERSION_UNSUPPORTED', 'Launcher profile facts are unavailable.', 'host.profile')
  const profileId = digest(profile.dir)
  return {
    profileId,
    storeRoot: join(profile.dir, 'plugin-data', 'codex-standby'),
    // Launcher home is DSH_HOME; Codex defaults to the operating system user's home.
    codexHomeFingerprint: digest(process.env.CODEX_HOME ?? join(homedir(), '.codex')),
    async identity(agent) {
      if (!agent || typeof agent.id !== 'string' || !agent.id || agent.session.id !== agent.id) fail('ACCESS_DENIED', 'A real host Agent is required.', 'host.identity')
      let cwdRealpath: string
      try {
        cwdRealpath = await realpath(resolveChildCwd('codex-standby', undefined, agent.session.header.cwd))
        if (!(await stat(cwdRealpath)).isDirectory()) fail('WORKSPACE_UNAVAILABLE', 'Workspace is unavailable.', 'host.cwd')
      } catch { fail('WORKSPACE_UNAVAILABLE', 'Workspace is unavailable.', 'host.cwd') }
      const workspace = ctx.workspaceRegistry.list().find(item => item.sessionIds.includes(agent.id))
      if (!workspace) fail('WORKSPACE_UNAVAILABLE', 'Parent session has no registered workspace.', 'host.workspace')
      return { hostProfileId: profileId, parentSessionId: agent.id, workspaceId: workspace.id, cwdRealpath }
    },
    archived(parentSessionId) { return ctx.workspaceRegistry.archivedSessionIds.some(id => id === parentSessionId) },
    requireOperator(caller) {
      // Invocation belongs to the Gateway-derived caller, not the root captured at boot.
      if (!caller?.invocation || caller.invocation.peer !== caller.connection.operator) fail('ACCESS_DENIED', 'An authenticated operator invocation is required.', 'remote.operator')
    },
  }
}
