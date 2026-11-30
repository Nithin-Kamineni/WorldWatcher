/** The stamp tool S (Phase 4, Plan/03 §6, Wonderdraft's Symbol tool): click to place ONE object
 * from the stamp palette on the active stamps layer (or the first one; "Symbols" is added on the
 * first click of a map that has none - the same rule as every object tool, objects/stampsLayer.ts).
 *
 * Options (numbers only - booleans are 0/1 sliders): scale, rotation (degrees, clockwise), mirror,
 * shuffle (a random palette entry per click), random rotation (+/- degrees), random scale
 * (+/- fraction), random flip, and the seed. All randomness is the seed through an integer hash
 * (objects/random.ts), and the seed advances after every placement, so the ghost shows exactly
 * the stamp the next click places, and automation replays it.
 *
 * The ghost (objects/ghost.ts) follows the pointer via onHover - no React state on move (S1); the
 * ObjectRenderer draws it at order 14. Keys: [ / ] scale, , / . rotate 15 degrees. One undo step
 * per click ("Place <asset name>"). */
import { newObjectId, type PlacedObject } from '../document/objects';
import type { Editor } from '../Editor';
import { footprintScale } from '../objects/footprint';
import { clearObjectGhost, setObjectGhost } from '../objects/ghost';
import { nextObjectSeed, seededRng } from '../objects/random';
import { ensureStampsLayer, findStampsLayer } from '../objects/stampsLayer';
import { battleGridSnap } from '../battle/battleSnap';
import type { Tool, ToolOptionValues } from './types';

export const STAMP_TOOL_ID = 'stamp';

const DEG = Math.PI / 180;
export const STAMP_SCALE_MIN = 0.05;
export const STAMP_SCALE_MAX = 8;

/** The object the stamp tool places at (x, y) with these options - no id (the caller gives it
 * one), or null when the palette is empty. Deterministic in (palette, options, x, y). */
export function stampAt(editor: Editor, x: number, y: number, o: ToolOptionValues = editor.toolOptions(STAMP_TOOL_ID)): Omit<PlacedObject, 'id'> | null {
  const pal = editor.palette;
  if (!pal.assets.length) return null;
  const rng = seededRng(Math.floor(o.seed ?? 1) >>> 0);
  // Always draw the same number of values, so turning one option on doesn't reshuffle the others.
  const rPick = rng();
  const rRot = rng();
  const rScale = rng();
  const rFlip = rng();
  const asset = (o.shuffle ?? 0) >= 0.5 && pal.assets.length > 1 ? pal.assets[Math.floor(rPick * pal.assets.length)] : (pal.current ?? pal.assets[0]);
  const rotDeg = (o.rotation ?? 0) + (rRot * 2 - 1) * (o.jitterRotation ?? 0);
  // Plan/09 ART2b: on a battlemap the art's px per square sets its size against the grid.
  const grid = footprintScale(editor.assets.get(asset), editor.doc);
  const scale = Math.min(STAMP_SCALE_MAX * grid, Math.max(STAMP_SCALE_MIN, (o.scale ?? 1) * grid * (1 + (rScale * 2 - 1) * (o.jitterScale ?? 0))));
  const flipX = ((o.mirror ?? 0) >= 0.5) !== ((o.randomFlip ?? 0) >= 0.5 && rFlip < 0.5);
  const out: Omit<PlacedObject, 'id'> = { asset, x, y };
  const rot = (((rotDeg % 360) + 360) % 360) * DEG;
  if (rot > 1e-9) out.rot = rot;
  if (Math.abs(scale - 1) > 1e-9) out.scale = scale;
  if (flipX) out.flipX = true;
  // Plan/09 ART5: flat decals (puddle, blood) never take the battlemap layer's drop shadow.
  if (editor.doc.mode === 'battlemap' && editor.assets.get(asset)?.noShadow) out.shadow = null;
  return out;
}

/** Place one stamp as the tool would (one undo step; a new "Symbols" layer first if the map has
 * none). Advances the seed on success. Resolves the placed object, or null (notice shown). */
export async function placeStamp(editor: Editor, x: number, y: number): Promise<PlacedObject | null> {
  const o = editor.toolOptions(STAMP_TOOL_ID);
  const s = stampAt(editor, x, y, o);
  if (!s) {
    editor.notify('Pick a stamp in the asset browser (A) first.', 'warning');
    return null;
  }
  const layerId = await ensureStampsLayer(editor);
  const obj: PlacedObject = { id: newObjectId(), ...s };
  const name = editor.assets.get(s.asset)?.name ?? 'stamp';
  const ok = await editor.editObjects(layerId, `Place ${name}`, { put: [obj], remove: [] });
  if (!ok) return null;
  editor.setToolOptions(STAMP_TOOL_ID, { seed: nextObjectSeed(Math.floor(o.seed ?? 1) >>> 0) });
  return obj;
}

export function stampTool(): Tool {
  return {
    id: STAMP_TOOL_ID,
    label: 'Stamp',
    hotkey: 'S',
    group: 'objects',
    hint: 'Click to place the picked stamp ([ ] scale, , . rotate); shuffle picks a random one from the palette',
    cursor: 'crosshair',
    layerKinds: ['stamps'],
    // Plan/10 §4.6: placed at the globe's projected point, at the stamp's normal scale.
    globe: true,
    options: {
      extra: [
        { key: 'scale', label: 'Scale', min: STAMP_SCALE_MIN, max: 4, step: 0.05, default: 1 },
        { key: 'rotation', label: 'Rotation', min: -180, max: 180, step: 1, default: 0, hint: 'Degrees, clockwise' },
        { key: 'mirror', label: 'Mirror', min: 0, max: 1, step: 1, default: 0, hint: 'Flip left-right' },
        { key: 'shuffle', label: 'Shuffle', min: 0, max: 1, step: 1, default: 0, hint: 'A random stamp from the palette on every click' },
        { key: 'jitterRotation', label: 'Random rotation', min: 0, max: 180, step: 1, default: 0, hint: '+/- degrees per click' },
        { key: 'jitterScale', label: 'Random scale', min: 0, max: 0.9, step: 0.05, default: 0, hint: '+/- fraction of the scale per click' },
        { key: 'randomFlip', label: 'Random flip', min: 0, max: 1, step: 1, default: 0, hint: 'Mirror half of the stamps at random' },
        { key: 'seed', label: 'Seed', min: 0, max: 9999, step: 1, default: 1, hint: 'Advances after every placement' },
      ],
    },
    onDown(editor, s) {
      if (s.button !== 0) return;
      // Phase 7: on a battlemap the anchor snaps to square centres (Alt: free).
      const p = battleGridSnap(editor, s.x, s.y, s.alt, 'centre');
      void placeStamp(editor, p.x, p.y);
    },
    onHover(editor, s) {
      const { x, y } = battleGridSnap(editor, s.x, s.y, s.alt, 'centre');
      setObjectGhost(editor, findStampsLayer(editor), () => {
        const o = stampAt(editor, x, y);
        return o ? [{ id: 'ghost', ...o }] : [];
      });
    },
    onKey(editor, e) {
      if (e.ctrl || e.alt) return false;
      const o = editor.toolOptions(STAMP_TOOL_ID);
      if (e.key === '[' || e.key === ']' || e.key === '{' || e.key === '}') {
        const up = e.key === ']' || e.key === '}';
        const next = Math.min(4, Math.max(STAMP_SCALE_MIN, Math.round((o.scale ?? 1) * (up ? 1.25 : 0.8) * 100) / 100));
        editor.setToolOptions(STAMP_TOOL_ID, { scale: next });
        return true;
      }
      if (e.key === ',' || e.key === '.') {
        let r = (o.rotation ?? 0) + (e.key === '.' ? 15 : -15);
        if (r > 180) r -= 360;
        if (r < -180) r += 360;
        editor.setToolOptions(STAMP_TOOL_ID, { rotation: r });
        return true;
      }
      return false;
    },
    onCancel(editor) {
      clearObjectGhost(editor);
    },
    // ED4a 4: the ghost leaves with the pointer.
    onLeave(editor) {
      clearObjectGhost(editor);
    },
  };
}
