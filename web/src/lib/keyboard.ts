// Guards shared by the document-level single-key shortcuts (`/`, j/k, arrows).

/** True for targets where typing is expected, so single-key shortcuts must not fire. */
export function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * True while something sits in the top layer: the syntax-help popover or a <dialog>. A `popover="auto"` is not
 * dismissed by focus moving behind it, so shortcuts that move focus (j/k, `/`) must pause while it is open,
 * whether focus is inside it or still on its trigger button.
 */
export function topLayerOpen(): boolean {
  try {
    return document.querySelector(':popover-open, dialog[open]') !== null;
  } catch {
    // Engines without the Popover API reject the pseudo-class; only dialogs can be open there.
    return document.querySelector('dialog[open]') !== null;
  }
}

/** Whether a global single-key shortcut should ignore this keydown. */
export function shortcutsBlocked(e: KeyboardEvent): boolean {
  return isEditable(e.target) || topLayerOpen();
}
