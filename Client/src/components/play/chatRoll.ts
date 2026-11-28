import type { RollCommand } from '../../utils/dice';

/** One rolled group as it landed: the 3D table's DiceGroupResult, or utils/dice's RNG outcome. */
export interface RolledGroup {
  sides: number;
  values: number[];
}

function escapeHtml(input: string): string {
  return input.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The chat message a `/r` command logs, as HTML (chat bodies are HTML - CLAUDE.md):
 * `<p>Rolled <strong>2d6+3</strong> stealth: 4 + 2 + 3 = <strong>9</strong></p>`.
 *
 * `modifier` is the notation's flat modifier and is added here, once - the faces in `groups`
 * never include it. `note` is appended in muted words, for a roll that had to be made without
 * the 3D dice. */
export function formatRollMessage(command: RollCommand, groups: RolledGroup[], modifier: number, note?: string): string {
  const faces = groups.flatMap((g) => g.values);
  const total = faces.reduce((a, b) => a + b, 0) + modifier;
  const parts = faces.map(String);
  let breakdown = parts.join(' + ');
  if (modifier > 0) breakdown += ` + ${modifier}`;
  if (modifier < 0) breakdown += ` − ${-modifier}`;
  const label = command.label ? ` ${escapeHtml(command.label)}` : '';
  // A single die with no modifier: "1d20: 14" says it all, "14 = 14" is noise.
  const body = faces.length === 1 && modifier === 0 ? `<strong>${total}</strong>` : `${breakdown} = <strong>${total}</strong>`;
  const suffix = note ? ` <em>(${escapeHtml(note)})</em>` : '';
  return `<p>Rolled <strong>${escapeHtml(command.notation.canonical)}</strong>${label}: ${body}${suffix}</p>`;
}

/** The message for a roll whose dice never settled (the table was swept or another throw
 * cleared it) - logged rather than dropped, so a typed `/r` never silently vanishes. */
export function formatInterruptedRoll(command: RollCommand): string {
  const label = command.label ? ` ${escapeHtml(command.label)}` : '';
  return `<p>Rolled <strong>${escapeHtml(command.notation.canonical)}</strong>${label}: <em>interrupted before the dice settled - roll again</em></p>`;
}

/** The text of an HTML chat body, for recognising a command typed into the rich composer. */
export function htmlToCommandText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}
