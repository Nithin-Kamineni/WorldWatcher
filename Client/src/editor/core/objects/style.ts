/** Per-object look edits (Phase 4): the 3 custom-colour masks, HSV, paintable tint, outline and
 * the drop shadow override. The fields live on `PlacedObject` (document/objects.ts) and the
 * ObjectRenderer draws them; this only writes them, omitting each one at its default so a
 * reset leaves the object exactly as if it had never been touched. Pure; `transform.test.ts`. */
import { normalizeShadow, type ObjectShadow, type PlacedObject } from '../document/objects';

const HEX = /^#[0-9a-fA-F]{6}$/;

/** What a style edit changes. A key that is absent is left alone; `null` resets it. */
export interface ObjectStylePatch {
  /** All three custom colours at once (null slots = the art's own colour). null = reset all. */
  colours?: [string | null, string | null, string | null] | null;
  /** One custom colour slot (0..2). */
  colour?: { slot: number; value: string | null };
  /** Hue shift in degrees, saturation and value multipliers. null = reset. */
  hsv?: { h: number; s: number; v: number } | null;
  /** Mix toward `colour` by `amount` 0..1. null (or amount 0) = none. */
  tint?: { colour: string; amount: number } | null;
  /** null (or width 0) = none. */
  outline?: { width: number; colour: string } | null;
  /** An explicit shadow, null = explicitly OFF, 'inherit' = the layer's default. */
  shadow?: ObjectShadow | null | 'inherit';
}

export const DEFAULT_HSV = { h: 0, s: 1, v: 1 } as const;

function omit<K extends keyof PlacedObject>(o: PlacedObject, key: K): PlacedObject {
  if (!(key in o)) return o;
  const n = { ...o };
  delete n[key];
  return n;
}

/** `o` with `patch` applied (a new object; `o` itself when nothing changes in value). */
export function applyStyle(o: PlacedObject, patch: ObjectStylePatch): PlacedObject {
  let n: PlacedObject = { ...o };
  if (patch.colours !== undefined) {
    const c = patch.colours ? (patch.colours.map((v) => (typeof v === 'string' && HEX.test(v) ? v : null)) as [string | null, string | null, string | null]) : null;
    n = c && c.some((v) => v !== null) ? { ...n, colours: c } : omit(n, 'colours');
  }
  if (patch.colour && patch.colour.slot >= 0 && patch.colour.slot <= 2) {
    const c: [string | null, string | null, string | null] = n.colours ? [...n.colours] : [null, null, null];
    c[patch.colour.slot] = typeof patch.colour.value === 'string' && HEX.test(patch.colour.value) ? patch.colour.value : null;
    n = c.some((v) => v !== null) ? { ...n, colours: c } : omit(n, 'colours');
  }
  if (patch.hsv !== undefined) {
    const h = patch.hsv;
    n = h && (h.h !== 0 || h.s !== 1 || h.v !== 1) ? { ...n, hsv: { h: h.h, s: Math.max(0, h.s), v: Math.max(0, h.v) } } : omit(n, 'hsv');
  }
  if (patch.tint !== undefined) {
    const t = patch.tint;
    n = t && t.amount > 0 && HEX.test(t.colour) ? { ...n, tint: { colour: t.colour, amount: Math.min(1, t.amount) } } : omit(n, 'tint');
  }
  if (patch.outline !== undefined) {
    const ol = patch.outline;
    n = ol && ol.width > 0 && HEX.test(ol.colour) ? { ...n, outline: { width: ol.width, colour: ol.colour } } : omit(n, 'outline');
  }
  if (patch.shadow !== undefined) {
    if (patch.shadow === 'inherit') n = omit(n, 'shadow');
    else if (patch.shadow === null) n = { ...n, shadow: null };
    else {
      const sh = normalizeShadow(patch.shadow);
      n = sh ? { ...n, shadow: sh } : omit(n, 'shadow');
    }
  }
  return sameStyle(o, n) ? o : n;
}

/** Whether two objects' look fields are equal in value. */
export function sameStyle(a: PlacedObject, b: PlacedObject): boolean {
  return (
    JSON.stringify([a.colours ?? null, a.hsv ?? null, a.tint ?? null, a.outline ?? null, a.shadow === undefined ? 'inherit' : a.shadow]) ===
    JSON.stringify([b.colours ?? null, b.hsv ?? null, b.tint ?? null, b.outline ?? null, b.shadow === undefined ? 'inherit' : b.shadow])
  );
}
