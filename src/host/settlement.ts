// Compatibility boundary for the exact dsh-subagent peer pinned in package.json.
// DSH routes one completion per activation. An activation can consume several
// native turns, potentially from different senders, before it becomes idle.
import type { MessageRecord, TurnOutcome } from '../types.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SubagentResult } from '@deepseek-ai/dsh-subagent'
import { finalAssistantOutput } from '@deepseek-ai/dsh-subagent/src/assistant-output.ts'

type Session = Agent['session']
type Events = Awaited<ReturnType<Session['readEvents']>>
type MessageSource = Extract<Events[number], { type: 'user/message' }>['data']['source']

function origin(source: MessageSource, parent: string) {
  if (source.kind === 'user') return 'human'
  if (source.kind === 'agent-message' && source.senderSessionId === parent) return 'parent_agent'
  return undefined
}

export function turnOrigin(events: Events, parent: string): MessageRecord['source'] | undefined {
  const first = events.find(event => event.type === 'user/message' &&
    (event.data.source.kind === 'user' || event.data.source.kind === 'agent-message'))
  return first?.type === 'user/message' ? origin(first.data.source, parent) : undefined
}

interface Activation {
  provider: string
  kind: string
  accepted: boolean
  delivery: string
  ancestors: string[]
  handle: { agent: Agent }
}
interface Manager {
  notifySettlement(activation: Activation, result: SubagentResult): void
}

export function installSettlementRouting(
  runtime: unknown,
  diagnostic: () => void,
  claim: (child: Agent, parent: string, seq: number) => Promise<TurnOutcome | null | undefined>,
): () => void {
  const manager = (runtime as { manager?: Manager }).manager
  if (typeof manager?.notifySettlement !== 'function') throw new Error('Unsupported DSH standby settlement interface.')
  const original = manager.notifySettlement
  const previous = Object.getOwnPropertyDescriptor(manager, 'notifySettlement')
  const handled = new WeakSet<Activation>()
  function route(this: Manager, activation: Activation, terminal: SubagentResult) {
    if (activation.provider !== 'codex-standby' || activation.kind !== 'local') {
      return original.call(this, activation, terminal)
    }
    if (!activation.accepted || activation.delivery !== 'parent' || handled.has(activation)) return
    handled.add(activation)
    const parent = activation.ancestors.at(-1)
    const agent = activation.handle.agent
    async function report(manager: Manager) {
      // Each local activation creates or resumes its Session. Exclude both the
      // inherited fork and every turn persisted before this resume.
      const session = agent.session
      const from = session.firstLiveSeq
      const end = session.seq
      if (!parent || parent !== session.header.parentSession ||
          !Number.isSafeInteger(from) || from < 0 || !Number.isSafeInteger(end) || from > end) {
        diagnostic()
        return
      }
      const events = await session.readEvents(from, end)
      const starts = events.flatMap((event, index) => event.type === 'turn/start' ? [index] : [])
      for (const [position, start] of starts.entries()) {
        const turn = events.slice(start, starts[position + 1])
        if (turnOrigin(turn, parent) !== 'parent_agent') continue
        const outcome = await claim(agent, parent, turn[0]!.seq)
        if (outcome === null) continue
        if (outcome === undefined) {
          original.call(manager, activation, { stopReason: terminal.stopReason === 'aborted' ? 'aborted' : 'error', output: [], diagnostic: 'CODEX_OUTCOME_UNAVAILABLE' })
          continue
        }
        const excerpt = (outcome.text || '').slice(0, 12000)
        if (outcome.status === 'completed') {
          const summary = starts.length === 1 && terminal.stopReason === 'completed' ? terminal.output : finalAssistantOutput(turn)
          original.call(manager, activation, { stopReason: 'completed', output: summary?.length ? summary : [{ type: 'text', text: excerpt }] })
        } else {
          const details = [outcome.errorCode, outcome.error?.category,
            outcome.error?.httpStatusCode ? 'HTTP ' + outcome.error.httpStatusCode : undefined,
            outcome.emptyOutputCode === outcome.errorCode ? undefined : outcome.emptyOutputCode,
            outcome.usage ? outcome.usage.totalTokens + ' tokens' : undefined].filter(Boolean).join(' · ')
          original.call(manager, activation, {
            stopReason: outcome.status === 'interrupted' ? 'aborted' : 'error',
            output: outcome.partial && excerpt ? [{ type: 'text', text: excerpt }] : [],
            diagnostic: 'Codex Standby ' + outcome.turnId + ' · ' + details,
          })
        }
      }
      // The host can reject or stop admission before the child has a turn.
      if (!starts.length || starts.length === 1 && !events.some(event => event.type === 'user/message')) {
        const admitted = events.flatMap(event => event.type === 'agent/inbox/spliced' ? event.data.inserted : [])
        if (admitted.length && admitted.every(message => origin(message.source, parent) === 'parent_agent')) {
          original.call(manager, activation, { stopReason: terminal.stopReason === 'aborted' ? 'aborted' : 'error', output: [] })
        }
      }
    }
    void report(this).catch(diagnostic)
  }
  manager.notifySettlement = route
  return () => {
    if (manager.notifySettlement !== route) return
    if (previous) Object.defineProperty(manager, 'notifySettlement', previous)
    else Reflect.deleteProperty(manager, 'notifySettlement')
  }
}
