import type { RollResult } from '../../../types/randomTable';

/** One line of a one-screen "roll everything, then save" preview (QuickRollPreviewDialog).
 *
 * A slot either rolls a random table (`tableId`) or carries a value a preset pinned in advance
 * (`fixed` - the Tavern preset's building type, say). Either way it ends up as editable text:
 * the preview is where the DM tweaks a result, not a separate review step. */
export interface QuickRollSlot {
  key: string;
  label: string;
  tableId?: string;
  fixed?: string;
  /** Long prose (a premise, a read-aloud) gets a multi-line field. */
  multiline?: boolean;
}

/** The text a roll produced, as every builder already flattens it: the format's combined text
 * when it has one, otherwise the rolled rows joined. Empty string = nothing matched. */
export function rollResultText(result: RollResult | null | undefined): string {
  if (!result) return '';
  if (result.combinedText) return result.combinedText;
  return result.items
    .map((item) => item.resolvedText ?? item.text ?? item.refHydrated?.name ?? '')
    .filter(Boolean)
    .join(' · ');
}

/** The values a freshly loaded slot list starts from: every pinned value, nothing rolled yet. */
export function initialSlotValues(slots: QuickRollSlot[]): Record<string, string> {
  return Object.fromEntries(slots.filter((slot) => slot.fixed !== undefined).map((slot) => [slot.key, slot.fixed as string]));
}
