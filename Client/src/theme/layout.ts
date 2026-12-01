import { su } from './uiScale';

/** Every chrome measurement that scales with the UI scale, in one place.
 *
 * They live here rather than beside the components that use them for two reasons. The first
 * is honest bookkeeping: this is the full list of what `su` touches outside the MUI theme, so
 * "why is the shell this size" has one answer to read. The second is mechanical - these are
 * computed values now, not literals, and an exported computed value in a file that also
 * exports a component is exactly what React Fast Refresh cannot handle (oxlint's
 * react(only-export-components)).
 *
 * Map and note-canvas geometry is deliberately NOT here; see theme/uiScale.ts. */

/** Height of the global top bar. */
export const TOP_BAR_HEIGHT = su(56);

/** Type size of the rail's WORLD / CAMPAIGN group headings, floored at 6px because below that
 * they stop being words. The letter-spacing goes away at the floor, where its 3px matters. */
export const RAIL_HEADING_FONT_SIZE = Math.max(su(11), 6);
export const RAIL_HEADING_LETTER_SPACING = RAIL_HEADING_FONT_SIZE >= 7 ? 0.4 : 0;

/** Type size of the short name under each icon when labels are on. Same 6px floor, same
 * reason: "Encounters" is the longest of them and it has to fit the rail's width. */
export const RAIL_ITEM_LABEL_FONT_SIZE = Math.max(su(10), 6);

/** Narrowest either rail may get: wide enough for "CAMPAIGN", which both modes show.
 *
 * DERIVED, not guessed. The heading's type floor means it stops shrinking at small scales
 * while `su(62)` keeps going, which is what clipped it to "AMPAIGN" in the first place - so
 * the floor has to track the heading's own metrics, not be a constant somebody eyeballed
 * (a 36px constant was tried and was 8px short at scale 0.6). 0.62em is a conservative
 * average advance for uppercase Segoe UI; +6 is the breathing room that absorbs the
 * approximation. Predicts 64px at scale 1, where "CAMPAIGN" measures 58. */
const HEADING_WIDEST_CHARS = 'CAMPAIGN'.length;
const RAIL_MIN_WIDTH =
  Math.ceil(HEADING_WIDEST_CHARS * (RAIL_HEADING_FONT_SIZE * 0.62 + RAIL_HEADING_LETTER_SPACING)) + 6;

/** Icon rail: with the short labels drawn under the icons (Settings > "Icon rail labels" on),
 * and the default icon-only rail. The latter is wider than an icon strictly needs because its
 * glyphs are drawn big - with no label under them the glyph IS the button, so it gets the room
 * the two lines of text used to take. Both are held open by RAIL_MIN_WIDTH. */
export const ICON_RAIL_WIDTH = Math.max(su(64), RAIL_MIN_WIDTH);
export const ICON_RAIL_WIDTH_COMPACT = Math.max(su(62), RAIL_MIN_WIDTH);

/** Context sidebar. Expanded is a little wider than the original 220 so the World manager's
 * grouped nav (icon + label + chevron) fits without its labels truncating; collapsed is just
 * enough for the reopen button - deliberately a visible strip rather than nothing, so the
 * sidebar can always be found again. */
export const SIDEBAR_WIDTH = su(232);
export const COLLAPSED_SIDEBAR_WIDTH = su(36);

/** Right panel: full detail width, the icon-only width it falls back to when given no
 * children, and the floating show/hide arrow.
 *
 * That arrow is deliberately outside the layout flow (the panel "will not occupy space in any
 * page, will be just floating"), which means it sits ON TOP of whatever is flush against the
 * right edge. A page whose right edge carries controls - the Play workspace's rightmost pane
 * header - reserves HANDLE_WIDTH of padding so its buttons stay clickable. */
export const RIGHT_PANEL_WIDTH = su(300);
export const RIGHT_PANEL_ICON_ONLY_WIDTH = su(56);
/** Wider width used while the panel shows a selected list row's detail (checklist F3.1) - a
 * stat block and a map preview need more room than the article side panel. */
export const RIGHT_PANEL_DETAIL_WIDTH = su(400);
export const RIGHT_PANEL_HANDLE_WIDTH = su(20);

/** Map page's own right-hand rail and its two panel widths. */
export const MAP_RAIL_WIDTH = su(56);
export const MAP_PANEL_WIDTH = su(300);
export const MAP_WIDE_PANEL_WIDTH = su(420);

// ---- Map editor chrome (Plan/06 §1, Plan/11 §3.3). The canvas itself is never UI-scaled. ----
export const EDITOR_TOPBAR_HEIGHT = su(48);
export const EDITOR_RAIL_WIDTH = su(52);
export const EDITOR_STATUS_HEIGHT = su(28);
/** Plan/11 UI2: the inspector (Tool · Layers · Style) is wider than the Phase 9 stacked panel it
 * replaced (su(300)), so a 7-tool strip fits on one row (D6). */
export const EDITOR_INSPECTOR_WIDTH = su(320);
/** Plan/11 UI8: the map chat as its own column ("Beside the map"), and how much the inspector
 * widens by when the chat is a tab in it ("In the panel", the default). */
export const EDITOR_CHAT_WIDTH = su(420);
export const EDITOR_CHAT_PANEL_EXTRA = su(100);
/** Plan/11 UI1: the view cluster on the canvas (zoom · fit · grid · minimap · globe · eye). */
export const EDITOR_VIEW_CLUSTER_HEIGHT = su(36);
/** How far the bottom-right canvas chrome (cluster, minimap, progress cards) sits off the edge,
 * and the gap between those stacked pieces. One column, so they can never overlap (T7). */
export const EDITOR_CANVAS_CHROME_INSET = su(12);
export const EDITOR_CANVAS_CHROME_GAP = su(8);
/** Phase 9: the minimap's long edge on screen (its render is always 256 px). Plan/11 §3.6 took
 * it from su(320) to su(240): it shares the bottom-right column with the cluster and the
 * progress cards now, and at su(320) that column ate the corner of the map. */
export const EDITOR_MINIMAP_SIZE = su(240);
/** Plan/11 UI5 (W7): the asset browser drawer, anchored to the inspector's left edge. The
 * bottom-right canvas chrome steps left by this much while it is open, so the drawer never sits
 * under the view cluster. */
export const EDITOR_ASSET_DRAWER_WIDTH = su(540);
