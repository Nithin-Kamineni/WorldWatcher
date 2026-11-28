import type { MouseEvent } from 'react';

/** Controls a table row may carry - clicking one of these runs that control and must not also
 * count as "select this row" for the right panel. */
const INTERACTIVE_SELECTOR =
  'button, a, input, textarea, select, label, [role="button"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="slider"]';

/** True when a row click should select the row: the click landed on the row itself or its
 * plain text, not on a button / link / input inside it. Lets list tables wire a row click to
 * the right panel's selection (checklist F3.1) without hijacking their existing per-cell
 * actions. */
export function isRowSelectClick(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target as HTMLElement | null;
  if (!target) return false;
  const hit = target.closest(INTERACTIVE_SELECTOR);
  return !hit || !event.currentTarget.contains(hit);
}
