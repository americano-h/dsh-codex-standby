import React from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { InputTriggerCandidate as Row } from '@deepseek-ai/dsh-client-ui-input-trigger/src/types.ts'
import type { Translate } from './locale.ts'
import { valueOf } from './standby-panel.tsx'

const current = 'Standby child conversations'
const other = 'Standby other conversations'
type SessionId = Parameters<Context['remote']['outsidersStandby']['children']>[0]
type Controller = ReturnType<Context['inputTriggers']['sessionOf']>

// A retained child has a composer but no root Agent for our Remote calls.
export function isChildComposer(ctx: Context, id: SessionId) {
  return !!ctx.sessions.binding(id)?.session.getSnapshot().subagent
}

export function registerConversations(ctx: Context, t: Translate) {
  const api = ctx.remote.outsidersStandby
  const nativeText = ctx.locale.bind('reference')
  const states = new Map<SessionId, { controller: Controller; others: readonly Row[] }>()
  const catalog = new Map<SessionId, Set<string>>()
  // Work on the per-composer public snapshot. The same native list serves mouse and keyboard.
  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay', id: 'codex-standby-mentions', order: 1,
  }, function GroupConversations({ sessionId }) {
    React.useEffect(() => {
      const scope = ctx.sessions.scope(sessionId)
      if (!scope) return
      const controller = ctx.inputTriggers.sessionOf(scope)
      const state = { controller, others: [] as readonly Row[] }
      states.set(sessionId, state)
      const update = () => {
        const menu = controller.menu.getSnapshot()
        if (!menu.open || menu.hit?.trigger !== '@' || !menu.groups.some(g => g.source === current && g.items.some(row => row.value === 'expand'))) return
        const group = menu.groups.find(g => g.source === 'reference')
        if (!group || group.status !== 'ready') return
        const native = group.items.filter(row => row.icon === 'session')
        if (!native.length) return
        const ids = catalog.get(sessionId)
        state.others = native.filter(row => row.section !== nativeText('section.subagents') && ![...(ids ?? [])].some(id => row.value?.includes(id)))
        const files = group.items.filter(row => row.icon !== 'session')
        const groups = menu.groups.map(g => g === group ? { ...g, items: files } : g)
        const highlight = menu.highlight?.source === 'reference' && menu.highlight.index >= files.length
          ? { source: current, index: 0 } : menu.highlight
        controller.menu.set({ ...menu, groups, highlight })
      }
      const dispose = controller.menu.subscribe(update)
      update()
      return () => { dispose(); states.delete(sessionId); catalog.delete(sessionId) }
    }, [sessionId])
    return null
  }))

  ctx.effect(() => ctx.inputTriggers.registerSource({
    trigger: '@', name: current, order: 1, showGroupTitle: false,
    async candidates({ sessionId }, req) {
      if (req.quoted || isChildComposer(ctx, sessionId) || !valueOf(await api.settings()).enabled) return []
      const rows = valueOf(await api.children(sessionId))
      if (req.signal.aborted) return []
      catalog.set(sessionId, new Set(rows.map(row => row.id)))
      const section = t('Child conversations')
      const children: Row[] = rows.flatMap(row => {
        const provider = row.codex ? 'Codex' : row.id.startsWith('a97164a7-a971-8') ? 'Antigravity' : ''
        if (!(row.title + ' ' + provider).toLowerCase().includes(req.query.toLowerCase())) return []
        return [{ name: provider || row.title, label: row.title, value: row.id, section, icon: 'session' }]
      })
      return [...children, { name: t('Other conversations'), value: 'expand', section, drill: true }]
    },
    onPick({ session, candidate }) {
      const state = states.get(session.sessionId)
      if (candidate.value === 'expand') {
        const hit = state?.controller.menu.getSnapshot().hit
        if (state && hit) queueMicrotask(() => state.controller.toggleSource(other, hit))
        return 'handled'
      }
      const label = candidate.label || candidate.name
      return { insert: { source: current, ref: JSON.stringify([session.sessionId, candidate.value]), label, appearance: 'session', clipboardText: '@' + label } }
    },
    codec: { clipboardText: () => '@' + t('Child conversations'), async serialize(ref, signal) {
      signal.throwIfAborted()
      const [parent, child] = JSON.parse(ref) as [SessionId, string]
      if (ctx.sidebarRight.mounted.getSnapshot() !== parent) throw new Error(t('Return to the conversation where you selected Codex.'))
      const history = valueOf(await api.readChild(parent, child))
      signal.throwIfAborted()
      return '<referenced_conversation>\n' + history + '\n</referenced_conversation>'
    } },
  }))
  ctx.effect(() => ctx.inputTriggers.registerSource({
    trigger: '@', name: other, order: 2, showGroupTitle: false,
    async candidates({ sessionId }) {
      const state = states.get(sessionId)
      if (state?.controller.launcher.getSnapshot() !== other) return []
      return state.others.map(row => ({ ...row, section: t('Other conversations') }))
    },
    onPick({ candidate }) {
      const entry = JSON.parse(candidate.value ?? '{}') as { kind?: string; mention?: string; label?: string }
      if (entry.kind === 'session' && entry.mention && entry.label) return { insert: {
        source: 'reference', ref: entry.mention, label: entry.label, appearance: 'session', clipboardText: entry.mention,
      } }
    },
  }))
}
