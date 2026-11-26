import type { Context } from '@deepseek-ai/cordis'
import type { ConversationNodeDefinition, ConversationStartMatch } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '../types.js'
import type {} from '@deepseek-ai/dsh-agent'

export type StandbyCardData = { id: string; summary?: string; name?: string; status?: string }
declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap { 'standby-inline': StandbyCardData }
}

type CardState = { seq: number; card?: StandbyCardData }
const uuid = /^[a-f0-9-]{36}$/i
function receiptId(content: readonly { type: string; text?: string }[]): string | undefined {
  for (const part of content) {
    if (part.type !== 'text' || !part.text?.startsWith('{')) continue
    try {
      const value = JSON.parse(part.text)
      if (value?.accepted === true && typeof value.agentId === 'string' && uuid.test(value.agentId)) return value.agentId
    } catch { /* The standard tool result can also contain prose. */ }
  }
}

function report(event: ConversationStartMatch['event']) {
  const message = event.type === 'user/message' ? event.data : event.type === 'agent/inbox/spliced'
    ? event.data.inserted.find(message => message.source.kind === 'codex-standby-report') : undefined
  if (!message || message.source.kind !== 'codex-standby-report') return
  const name = /^Codex Standby (.*) · (completed|interrupted|failed)$/.exec(message.source.summary)?.[1]
  const { standbyId, excerpt, status } = message.source
  if (standbyId && uuid.test(standbyId)) return { key: message.id, card: { id: standbyId, name, summary: excerpt ?? '', status } }
  // Existing Web transcripts carry the plugin's fixed report header inside the typed notice.
  const text = message.content.find(part => part.type === 'text')?.text ?? ''
  const legacy = /^\[Codex Standby [^\n]* · (completed|failed|interrupted)\] Standby ([a-f0-9-]{36}), turn [^\n]*\n([\s\S]*)$/i.exec(text)
  if (legacy) return { key: message.id, card: { id: legacy[2]!, name, status: legacy[1]!, summary: legacy[3]! } }
}

/** Place standby inside the host transcript even when its tool inspector is collapsed. */
const definition: ConversationNodeDefinition<CardState> = {
  kind: 'standby-inline', target: 'chat',
  match(event) {
    if (event.type === 'tool/call' && event.data.name === 'outsiders_standby_create') return { id: event.data.callId, role: 'start' }
    if (event.type === 'tool/result' && receiptId(event.data.message.content)) return { id: event.data.message.source.callId, role: 'update' }
    const notification = report(event)
    if (notification) return { id: notification.key, role: 'start' }
    return null
  },
  start(_context, { event }) {
    const notification = report(event)
    if (notification) return { seq: event.seq, card: notification.card }
    return { seq: event.seq }
  },
  update(context, { event }) {
    if (event.type !== 'tool/result') return context.state
    const id = receiptId(event.data.message.content)
    return id ? { seq: event.seq, card: { id } } : context.state
  },
  buildViewNode(context) {
    if (!context.state?.card || !context.start) return null
    return { key: context.key, id: context.id, target: 'chat', kind: 'standby-inline',
      location: context.start.location, visibility: 'visible', groupTree: 'turn', anchorSeq: context.state.seq, data: context.state.card }
  },
}
export function registerConversationCards(ctx: Context): void {
  ctx.uiConversation.events.register(definition)
}
