/** Plan 12 S8: the Magic stage's input - the people stage's coarse grid (land, height, forest,
 * volcanoes, deposits) plus a fault field (the world's, resampled; else ridge lines guessed from the
 * heights) and the old battlefields. Pure. */
import type { PeopleInput } from '../people/types';
import { guessFaults, type FaultField } from './faults';
import type { MagicInput } from './types';

export function magicInputFrom(p: PeopleInput, opts: { faults?: (FaultField & { w: number; h: number }) | null; battlefields?: MagicInput['battlefields'] } = {}): MagicInput {
  const { w, h } = p;
  let fault: Uint8Array;
  let faultKind: Uint8Array;
  const f = opts.faults;
  if (f && f.w > 0 && f.h > 0) {
    fault = new Uint8Array(w * h);
    faultKind = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(f.h - 1, Math.floor(((y + 0.5) * f.h) / h));
      for (let x = 0; x < w; x++) {
        const sx = Math.min(f.w - 1, Math.floor(((x + 0.5) * f.w) / w));
        // the strongest of the source px this cell covers (a thin fault must not vanish when shrunk)
        const rx = Math.max(1, Math.round(f.w / w));
        const ry = Math.max(1, Math.round(f.h / h));
        let best = 0;
        let kind = 0;
        for (let a = 0; a < ry; a++)
          for (let b = 0; b < rx; b++) {
            const yy = Math.min(f.h - 1, sy - (ry >> 1) + a);
            const xx = Math.min(f.w - 1, Math.max(0, sx - (rx >> 1) + b));
            const s = f.fault[Math.max(0, yy) * f.w + xx];
            if (s > best) {
              best = s;
              kind = f.faultKind[Math.max(0, yy) * f.w + xx];
            }
          }
        fault[y * w + x] = best;
        faultKind[y * w + x] = kind;
      }
    }
  } else ({ fault, faultKind } = guessFaults(w, h, p.land, p.elevM, p.wrapX));
  return {
    w,
    h,
    canvas: { ...p.canvas },
    wrapX: p.wrapX,
    kmPerPx: p.kmPerPx,
    land: p.land,
    elevM: p.elevM,
    forest: p.forest,
    fault,
    faultKind,
    volcanoes: p.volcanoes.map((v) => ({ ...v })),
    deposits: p.deposits.map((d) => ({ ...d })),
    battlefields: (opts.battlefields ?? []).map((b) => ({ ...b })),
  };
}
