import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-subagent'

export const rolePrefix = 'You are the native intermediary for Codex standby for the lifetime of this conversation.'

/** Catalog membership is the read boundary. The inherited parent prefix is never exported. */
export async function children(ctx: Context, parent: Agent) {
  const rows = await ctx.subagents.listDescendants(parent.id)
  return rows.flatMap(row => row.kind === 'child' && row.parentId === parent.id && row.mode !== 'external'
    ? [{ id: String(row.id), title: row.label || row.id, codex: row.id.startsWith('c0de57ab-c0de-8') }] : [])
}

export async function readChild(ctx: Context, parent: Agent, id: string): Promise<string> {
  const rows = await children(ctx, parent)
  if (!rows.some(row => row.id === id)) throw new Error('The selected conversation is outside this parent session.')
  const query = ctx.get('sessionQuery') as { observeSession(id: Agent['id'], options: { projectionMode: 'none' }): Promise<Disposable & {
    events: ReturnType<Agent['session']['snapshotEvents']>; inheritedEventCount: number
  }> } | undefined
  if (!query) throw new Error('DSH session history is unavailable.')
  using child = await query.observeSession(id as Agent['id'], { projectionMode: 'none' })
  const turns: string[] = []
  for (const event of child.events.slice(child.inheritedEventCount)) {
    const origin: string | undefined = event.type === 'user/message' ? event.data.source.kind : undefined
    if (origin && !['user', 'agent-message'].includes(origin)) continue
    const message = event.type === 'user/message' ? event.data : event.type === 'assistant/message' ? event.data.message : undefined
    if (!message) continue
    const blocks = message.content
    const instruction = origin === 'agent-message'
      ? blocks.slice(0, 2).findIndex(part => part.type === 'text' && part.text.startsWith(rolePrefix))
      : -1
    // The bridge sends one task block. Omit DSH's sender and trailing delivery
    // instructions. Older transcripts stored the task inside the role block.
    const role = blocks[instruction]
    const legacy = role?.type === 'text' ? role.text.split('\n\n').slice(1).join('\n\n') : ''
    const visible = instruction < 0 ? blocks : blocks.slice(instruction + 1, instruction + 2)
    const text = (legacy || visible.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')).trim()
    if (text) turns.push((event.type === 'user/message' ? 'Q' : 'A') + ': ' + text)
  }
  return turns.join('\n\n')
}
