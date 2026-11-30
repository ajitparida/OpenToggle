/**
 * Shared keyboard shortcut helpers used across global navigation,
 * view search inputs, and modal/drawer dismissal.
 */

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export function hasOpenModalDialog(): boolean {
  if (typeof document === 'undefined') return false;
  return document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
}

export function focusPrimarySearchInput(): boolean {
  if (typeof document === 'undefined') return false;
  const candidates = Array.from(
    document.querySelectorAll<HTMLInputElement>('[data-shortcut-search="primary"]')
  );
  const visible = candidates.find(
    (el) => !el.disabled && el.offsetParent !== null && el.getClientRects().length > 0
  );
  if (!visible) return false;
  visible.focus();
  visible.select();
  return true;
}
