import type { Context } from '@deepseek-ai/cordis'
import React, { useMemo, useSyncExternalStore } from 'react'
import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type {
  AgentPresetLabelInjected, AgentPresetLabelProps, AgentPresetOption,
  AgentPresetSeatInjected, AgentPresetSeatProps, AgentPresetSeatState, AgentPresetSettingsState,
} from '@deepseek-ai/dsh-client-ui-agent-preset/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SnapshotSelectorHook, StoredEntry } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'

const HERO = 'conversation.hero.agentPreset'
const HEADER = 'conversation.session.header.actions'
const LOCALE = 'settings.agentPreset'
type Target = typeof HERO | typeof HEADER
type Roster = { options: readonly AgentPresetOption[] }

/** Project immutable display data; repeated reads retain their snapshot identity. */
export function createMatrixNameProjection<T extends Roster>(): (snapshot: T, active: string) => T {
  const cache = new WeakMap<T, Map<string, T>>()
  return (snapshot, active) => {
    const name = /^zh(?:-|$)/i.test(active) ? 'Matrix 模式' : 'Matrix Mode'
    const cached = cache.get(snapshot)?.get(name)
    if (cached) return cached
    let changed = false
    const options = snapshot.options.map(option => {
      if (option.id !== 'matrix' || option.name === name) return option
      changed = true
      return Object.freeze({ ...option, name })
    })
    const projected = changed ? { ...snapshot, options } : snapshot
    if (changed) { Object.freeze(options); Object.freeze(projected) }
    let names = cache.get(snapshot)
    if (!names) cache.set(snapshot, names = new Map())
    names.set(name, projected)
    return projected
  }
}

function localeSource(locale: Pick<LocaleRuntime, 'getSnapshot' | 'subscribe'>) {
  // The public methods use their receiver; do not pass them unbound to React.
  return {
    getSnapshot: () => locale.getSnapshot(),
    subscribe: (listener: () => void) => locale.subscribe(listener),
  }
}

function useLocalizedSelector<T extends Roster>(
  source: SnapshotSelectorHook<T>,
  locale: ReturnType<typeof localeSource>,
  project: ReturnType<typeof createMatrixNameProjection<T>>,
): SnapshotSelectorHook<T> {
  const { active } = useSyncExternalStore(locale.subscribe, locale.getSnapshot, locale.getSnapshot)
  return useMemo(() => <Selected,>(
    selector: (snapshot: T) => Selected,
    equal?: (left: Selected, right: Selected) => boolean,
  ) => source(snapshot => selector(project(snapshot, active)), equal), [source, active, project])
}

function supported(entry: StoredEntry, target: Target): boolean {
  return (target !== HEADER || entry.options.id === 'agent-preset')
    && typeof entry.component === 'function' && typeof entry.inject === 'function'
    && entry.locale === LOCALE && !entry.children && !entry.store
}

function registerShadow(ctx: Context, target: Target, native: StoredEntry) {
  const locale = localeSource(ctx.locale)
  const entries = ctx.slots.entries(target)
  let priority = (native.options.priority ?? 0) - 1
  while (entries.some(entry => (target !== HEADER || entry.options.id === 'agent-preset')
    && (entry.options.priority ?? 0) === priority)) priority--

  // StoredEntry deliberately erases the component and inject types. The public
  // native declarations restore these two known cells at this checked boundary.
  if (target === HERO) {
    const Component = native.component as React.ComponentType<AgentPresetSeatProps>
    const inject = native.inject as unknown as (sessionId: AgentPresetSeatProps['sessionId']) => AgentPresetSeatInjected
    const project = createMatrixNameProjection<AgentPresetSeatState>()
    function MatrixSeat(props: AgentPresetSeatProps) {
      const useAgentPresetSeat = useLocalizedSelector(props.useAgentPresetSeat, locale, project)
      return <Component {...props} useAgentPresetSeat={useAgentPresetSeat} />
    }
    const dispose = ctx.slots.register({ name: HERO, priority, locale: LOCALE, inject }, MatrixSeat)
    return { component: MatrixSeat, dispose }
  }
  const Component = native.component as React.ComponentType<AgentPresetLabelProps>
  const inject = native.inject as unknown as (sessionId: AgentPresetLabelProps['sessionId']) => AgentPresetLabelInjected
  const project = createMatrixNameProjection<AgentPresetSettingsState>()
  function MatrixLabel(props: AgentPresetLabelProps) {
    const useAgentPresets = useLocalizedSelector(props.useAgentPresets, locale, project)
    return <Component {...props} useAgentPresets={useAgentPresets} />
  }
  const dispose = ctx.slots.register({
    name: HEADER, id: 'agent-preset', order: native.options.order,
    priority, locale: LOCALE, inject,
  }, MatrixLabel)
  return { component: MatrixLabel, dispose }
}

/** Shadow the native two display cells for each declaration lifetime. */
export function mountMatrixName(ctx: Context): void {
  for (const target of [HERO, HEADER] as const) ctx.slots.inject(target, () => {
    let native: StoredEntry | undefined
    let shadow: ReturnType<typeof registerShadow> | undefined
    let stopped = false
    let reconciling = false
    const reconcile = () => {
      if (stopped || reconciling) return
      reconciling = true
      try {
        const entries = ctx.slots.entries(target)
        const candidates = entries.filter(entry => entry.component !== shadow?.component && supported(entry, target))
        const next = candidates.length === 1 ? candidates[0] : undefined
        if (next === native && (!shadow || entries.some(entry => entry.component === shadow?.component))) return
        const previous = shadow
        shadow = undefined
        native = next
        previous?.dispose()
        if (next) shadow = registerShadow(ctx, target, next)
      } finally { reconciling = false }
    }
    const unsubscribe = ctx.slots.subscribe(target, reconcile)
    // The public mutation event is synchronous. Remove a native-dependent shadow
    // immediately on unload; the batched subscription alone leaves a stale gap.
    const offChanged = ctx.on('slots/changed', key => { if (key === target) reconcile() })
    const dispose = () => {
      if (stopped) return
      stopped = true
      unsubscribe()
      offChanged()
      shadow?.dispose()
      shadow = undefined
      native = undefined
    }
    try { reconcile() } catch (error) { dispose(); throw error }
    return dispose
  })
}
