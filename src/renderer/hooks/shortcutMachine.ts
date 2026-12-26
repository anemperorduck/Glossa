export type ShortcutIntent = 'quote' | 'translate' | 'search' | 'escape' | null;

export interface KeyEventLike {
  code: string;
  key?: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  target?: EventTarget | null;
}

export interface EditableCheckTarget {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
}

/**
 * Checks whether focus or event target resides inside an editable control
 * where Q/T must pass through untouched for normal typing (spec §4.2).
 */
export function isEditableElement(el: unknown): boolean {
  if (!el || typeof el !== 'object') return false;
  const node = el as EditableCheckTarget;
  if (node.isContentEditable === true) return true;

  const tag = (node.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }

  if (typeof node.closest === 'function') {
    try {
      if (node.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
        return true;
      }
    } catch {
      // ignore detached / non-element nodes
    }
  }

  return false;
}

/**
 * Pure state machine deciding whether a keydown event triggers a reader shortcut (spec §4.2):
 * - Uses physical e.code ('KeyQ' / 'KeyT') so Windows Chinese IME active state still works reliably
 * - Never triggers when focus/target is editable
 * - Never triggers when Ctrl / Alt / Meta modifiers are held (for Q/T)
 * - Only triggers Q/T when there is a non-empty selection in the reader
 */
export function resolveReaderShortcut(
  event: KeyEventLike,
  opts: {
    hasReaderSelection: boolean;
    activeElement?: unknown;
  }
): ShortcutIntent {
  // Ctrl+F / Cmd+F opens lightweight in-book search regardless of selection
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.code === 'KeyF') {
    return 'search';
  }

  if (event.code === 'Escape' || event.key === 'Escape') {
    return 'escape';
  }

  // Guard editable elements (both activeElement and event.target)
  if (isEditableElement(opts.activeElement) || isEditableElement(event.target)) {
    return null;
  }

  // Ignore modifier combinations for single-key Q / T
  if (event.ctrlKey || event.altKey || event.metaKey) {
    return null;
  }

  if (!opts.hasReaderSelection) {
    return null;
  }

  // Physical key code guarantees reliability even when Chinese IME produces e.key === 'Process'
  if (event.code === 'KeyQ') {
    return 'quote';
  }
  if (event.code === 'KeyT') {
    return 'translate';
  }

  return null;
}
