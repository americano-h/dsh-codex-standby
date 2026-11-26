// Better Sidebar 0.33 renders a native transcript button, a menu and an
// optional diagnostics button. Its retained 0.24 stylesheet gives all three
// equal width and omits the menu's positioning. Keep the native controls.
const footer = '[class$="_popFoot"]'
const more = '[class$="_jumpMore"]'
const menu = '[role="menu"]'
const detail = '[role="dialog"] [class$="_popCard"]'
const standbyNode = '[data-graph-node^="c0de57ab-c0de-8"]'

export function decorateGraphDetails(logo: string) {
  const style = document.createElement('style')
  style.textContent = `
    ${detail} ${footer}:has(> ${more}) { align-items: center; flex-wrap: wrap; gap: 6px; }
    ${detail} ${footer} > button:first-child { flex: 1 0 max-content; white-space: nowrap; }
    ${detail} ${footer} > ${more} {
      position: relative; display: inline-flex; flex: 0 0 28px; width: 28px;
    }
    ${detail} ${more} > button,
    ${detail} ${footer} > button[class*="_popActionIcon"] {
      box-sizing: border-box; width: 28px; flex: 0 0 28px;
      padding-inline: 0; align-items: center; justify-content: center;
    }
    ${detail} ${more} > ${menu} {
      position: absolute; inset: auto 0 calc(100% + 6px) auto; z-index: 4;
      box-sizing: border-box; display: flex; flex-direction: column;
      width: max-content; min-width: 152px; padding: 4px;
      background: var(--dsw-alias-bg-layer-1);
      border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px;
      box-shadow: var(--dsw-shadow-lv3);
    }
    ${detail} ${more} [role="menuitem"] {
      box-sizing: border-box; width: 100%; white-space: nowrap; justify-content: flex-start;
    }
    body[data-standby-graph-detail] ${detail}:has(${more}) [class$="_popGlyph"] {
      display: inline-flex; width: 14px; height: 14px; flex: none;
      background: center / contain no-repeat url(${JSON.stringify(logo)});
    }
    body[data-standby-graph-detail] ${detail}:has(${more}) [class$="_popGlyph"] > svg { visibility: hidden; }
  `
  document.head.append(style)

  function click(event: MouseEvent) {
    if (!(event.target instanceof Element)) return
    // The native dialog is portalled outside the graph. Use the originating
    // node's id, since distinct agents may have identical titles.
    const card = event.target.closest('[data-graph-node]')
    if (card || !event.target.closest(detail)) {
      document.body.toggleAttribute('data-standby-graph-detail', !!card?.matches(standbyNode))
    }
    const item = event.target.closest('button[role="menuitem"]')
    const dropdown = item?.parentElement
    const group = dropdown?.parentElement
    if (!item || !dropdown?.matches(menu) || !group?.matches(more) || !group.parentElement?.matches(footer) || !group.closest(detail)) return

    // The caret's accessible name is the native main-window option in the
    // current language. Only redirect its one sibling; unexpected menu shapes
    // and the main-window command keep their original handlers.
    const mainLabel = group.querySelector(':scope > button[aria-haspopup="menu"]')?.getAttribute('aria-label')
    const items = Array.from(dropdown.querySelectorAll(':scope > button[role="menuitem"]'))
    const main = items.find(option => option.textContent?.trim() === mainLabel)
    const transcript = group.previousElementSibling
    if (items.length !== 2 || !main || item === main || !(transcript instanceof HTMLButtonElement) || transcript.disabled) return
    event.preventDefault()
    event.stopPropagation()
    // Reuse the native action, including its child address, current pane,
    // existing-tab reuse, popup dismissal and main-window fallback.
    transcript.click()
  }
  document.addEventListener('click', click, true)
  return () => {
    document.removeEventListener('click', click, true)
    document.body.removeAttribute('data-standby-graph-detail')
    style.remove()
  }
}
