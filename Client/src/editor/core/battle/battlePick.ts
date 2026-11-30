/** What Select (V) picks on a battlemap besides stamps (ED7a 1): a light's handle, a wall or door
 * line, or a point of the selected wall. The select tool hands such a press to the light tool /
 * the wall edit tool (their gestures, their one-step drags), so V never needs Shift+W or O first.
 * The context menus use the same test to decide whose menu a right-click opens. No React. */
import type { Editor } from '../Editor';
import { LIGHT_TOOL_ID, hitLight } from './lightActions';
import { WALL_EDIT_TOOL_ID, hitWallOrDoor, worldPx } from './wallActions';
import { WALL_HANDLE_PX, WALL_HIT_PX, hitVertex } from './walls';
import { wallUi } from './wallUi';

export type BattlePick = { tool: typeof LIGHT_TOOL_ID; id: string } | { tool: typeof WALL_EDIT_TOOL_ID; coll: 'walls' | 'doors'; id: string };

/** The battle item under (x, y) image px, or null (always null on an atlas map). Lights first
 * (a small handle that may sit on a wall), then a point of the selected wall, then a wall/door. */
export function pickBattleItem(editor: Editor, x: number, y: number): BattlePick | null {
  if (editor.doc.mode !== 'battlemap') return null;
  const light = hitLight(editor, x, y);
  if (light) return { tool: LIGHT_TOOL_ID, id: light.id };
  const sel = wallUi(editor).selected;
  if (sel) {
    const it = editor.vectorItem(sel.coll, sel.id);
    if (it && hitVertex(it.points, x, y, worldPx(editor, WALL_HANDLE_PX + 1)) >= 0) return { tool: WALL_EDIT_TOOL_ID, coll: sel.coll, id: sel.id };
  }
  const hit = hitWallOrDoor(editor, x, y, worldPx(editor, WALL_HIT_PX));
  return hit ? { tool: WALL_EDIT_TOOL_ID, coll: hit.coll, id: hit.item.id } : null;
}
