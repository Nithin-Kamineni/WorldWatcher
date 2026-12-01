/** The cross-tool "double-click a label to edit it" rule (Plan/11 UI4, ED6a 5).
 *
 * Before UI4 this lived in `LabelTextEditor` and only worked from the select and pan tools. The
 * rule now is: a double-click on a label opens it for typing WHATEVER tool is active, unless
 *
 * - that tool is the label tool, which runs its own double-click (it also selects a word while a
 *   session is open), or
 * - that tool has a draft in progress that a double-click FINISHES - path, wall, river, territory,
 *   shape, measure. They answer `Tool.midDraft`.
 *
 * `render/CanvasInput.ts` runs it on the second press, BEFORE the tool sees it, so the click that
 * opens the label does not also paint a dab, place a stamp or add a point. Pure except for the
 * two editor writes it ends with; `labelDoubleClick.test.ts`. */
import type { Editor } from '../Editor';
import type { PointerSample } from '../tools/types';
import { LABEL_TOOL_ID, beginLabelEdit, hitLabel, worldPx } from './labelActions';

/** Screen px the two presses may be apart. */
export const LABEL_DBL_PX = 6;
/** Window between them, ms. */
export const LABEL_DBL_MS = 400;
/** Screen px around a label that counts as "on it" (the label tool uses 8 for its handles). */
export const LABEL_HIT_PX = 6;

/** A press that landed on a label. */
export interface LabelPress {
  time: number;
  sx: number;
  sy: number;
  id: string;
}

/** Feed every left press here. `consumed` = the press opened a label and the tool must not see
 * it; `last` is the state to keep for the next press. */
export function labelDoubleClickPress(editor: Editor, s: PointerSample, last: LabelPress | null): { last: LabelPress | null; consumed: boolean } {
  const tool = editor.activeTool;
  // The label tool owns its own double-click, including "select the word" inside a session.
  if (tool?.id === LABEL_TOOL_ID) return { last: null, consumed: false };
  const hit = hitLabel(editor, s.x, s.y, worldPx(editor, LABEL_HIT_PX));
  const next = hit ? { time: s.time, sx: s.sx, sy: s.sy, id: hit.id } : null;
  if (!hit || !last || last.id !== hit.id) return { last: next, consumed: false };
  if (s.time - last.time >= LABEL_DBL_MS || Math.hypot(s.sx - last.sx, s.sy - last.sy) > LABEL_DBL_PX) return { last: next, consumed: false };
  // A tool mid-draft keeps its double-click: it means "finish this".
  if (tool?.midDraft?.(editor)) return { last: next, consumed: false };
  editor.setTool(LABEL_TOOL_ID);
  beginLabelEdit(editor, hit.id);
  return { last: null, consumed: true };
}
