/** The lasso selection, the in-progress lasso, the paste ghost and the raster clipboard.
 *
 * UI state, NOT document state: none of it is journaled or undoable (Photoshop and Wonderdraft
 * agree - undo rewinds pixels, not selections). Everything that changes pixels through it is a
 * RasterCommand through the editor's funnel (tools/lassoActions.ts).
 *
 * The scene reads it every frame and redraws only when `version` moved; the in-progress lasso
 * bumps `version` per pointer sample WITHOUT notifying React (charter S1). Pure. */
import type { Paths, Pt } from './raster/polygon';
import type { RasterClipboard } from './raster/regionOps';

export class SelectionState {
  /** Committed selection, world px, non-zero fill rule. Empty = nothing selected. */
  paths: Paths = [];
  /** The lasso being drawn (freehand or click-to-polygon), world px, open. */
  draft: Pt[] | null = null;
  /** The live end of a click-to-polygon draft (follows the pointer). */
  draftCursor: Pt | null = null;
  /** A paste being placed: the clipboard's outline shifted by (dx, dy) world px. `anchor` is
   * the pointer position the offset is measured from (set on the first hover). */
  ghost: { dx: number; dy: number; anchor: Pt | null } | null = null;
  clipboard: RasterClipboard | null = null;
  /** Bumped on every change the scene must redraw for. */
  version = 0;

  get active(): boolean {
    return this.paths.length > 0;
  }

  set(paths: Paths): void {
    this.paths = paths;
    this.version++;
  }

  clear(): void {
    if (!this.paths.length && !this.draft && !this.ghost) return;
    this.paths = [];
    this.draft = null;
    this.draftCursor = null;
    this.ghost = null;
    this.version++;
  }

  touch(): void {
    this.version++;
  }
}
