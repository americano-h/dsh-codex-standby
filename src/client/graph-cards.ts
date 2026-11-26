import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-subagent/client'

type SessionList = ISessions['list']
const nodeSelector = '[data-graph-node]'
const markerSelector = '[data-standby-mode-source], [data-standby-mode], [data-standby-activity-mode]'

/** Keep Better Sidebar in charge of card layout, controls and workflow phase frames. */
export function decorateGraph(list: SessionList, logo: string) {
  const style = document.createElement('style')
  style.textContent = `
      :where([data-graph-node] [class$="_cardText"][style*="line-clamp"]) {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        overflow: hidden;
        overflow-wrap: anywhere;
        margin-top: 2px;
        font-size: 10px;
        line-height: 1.3;
        color: var(--dsw-alias-label-secondary);
      }
      [data-graph-node^="c0de57ab-c0de-8"]::after {
        content: "";
        position: absolute;
        top: 3px;
        right: 3px;
        width: 14px;
        height: 14px;
        pointer-events: none;
        background: center / contain no-repeat url(${JSON.stringify(logo)});
      }
      [data-standby-mode-source] { display: none; }
      [data-standby-mode]::after { content: " · " attr(data-standby-mode); font: inherit; color: inherit; }
      /* With activity in place of a state word the running bar owns ::after
         for its shimmer. Place its mode after the activity and before controls. */
      [data-card-bar][data-standby-activity-mode]::before {
        content: "· " attr(data-standby-activity-mode);
        order: 1;
        flex: none;
        font: inherit;
        color: inherit;
      }
      [data-card-bar][data-standby-activity-mode] > button { order: 2; }
      [data-card-bar][data-standby-activity-mode] > [class$="_barActivity"] { flex: 0 1 auto; }
      [data-graph-node^="c0de57ab-c0de-8"] [class$="_cardBadges"] { padding-inline-end: 14px; }
    `
  document.head.append(style)
  let previous: ReturnType<SessionList['getSnapshot']>['projectionsBySession']
  const continuable = new Set<string>()

  function updateCatalog() {
    const projections = list.getSnapshot().projectionsBySession
    if (previous === projections) return false
    previous = projections
    continuable.clear()
    for (const snapshot of Object.values(projections ?? {})) {
      for (const child of snapshot.values.subagentCatalog ?? []) {
        if (child.mode === 'continuable') continuable.add(child.id)
      }
    }
    return true
  }

  function clear(element: HTMLElement) {
    delete element.dataset.standbyModeSource
    delete element.dataset.standbyMode
    delete element.dataset.standbyActivityMode
  }

  function updateCard(card: Element) {
    // The native chip supplies localized text. The catalog supplies identity,
    // so a one-shot child, workflow, or aggregate never acquires this label.
    const source = continuable.has(card.getAttribute('data-graph-node') ?? '')
      ? card.querySelector<HTMLElement>('[class$="_kindChip"], [class$="_cardMeta"]') : null
    const bar = card.querySelector<HTMLElement>('[data-card-bar]')
    const state = bar?.querySelector<HTMLElement>('[class$="_barState"]')
    const target = state ?? bar
    const label = source?.textContent?.trim()
    for (const element of Array.from(card.querySelectorAll<HTMLElement>(markerSelector))) {
      if (!label || !target || (element !== source && element !== target)) clear(element)
    }
    if (label && source && target) {
      source.dataset.standbyModeSource = ''
      if (state) state.dataset.standbyMode = label
      else target.dataset.standbyActivityMode = label
    }
  }

  function updateCards() {
    document.querySelectorAll(nodeSelector).forEach(updateCard)
  }
  updateCatalog()
  updateCards()
  const unsubscribe = list.subscribe(() => { if (updateCatalog()) updateCards() })
  // React retains ownership of every graph element. Observe only structural
  // changes, localized text and node reuse; our own attributes never retrigger it.
  const observer = new MutationObserver(records => {
    const cards = new Set<Element>()
    for (const record of records) {
      const element = record.target instanceof Element ? record.target : record.target.parentElement
      const card = element?.closest(nodeSelector)
      if (card) cards.add(card)
      else for (const node of Array.from(record.addedNodes)) {
        if (!(node instanceof Element)) continue
        if (node.matches(nodeSelector)) cards.add(node)
        node.querySelectorAll(nodeSelector).forEach(child => cards.add(child))
      }
    }
    cards.forEach(updateCard)
  })
  observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-graph-node'] })
  return () => {
    observer.disconnect()
    unsubscribe()
    document.querySelectorAll<HTMLElement>(markerSelector).forEach(clear)
    style.remove()
  }
}
