import { describe, expect, it } from 'vitest';
import { BOX_TEXTURES, FRAME_TEXTURES } from '../document/overlays';
import { NINE_PATCHES, boxMargins, boxTextureSource, clampMargins, frameMargins, frameTextureSource, nineSliceMesh, textureTitle, tileCount, tintNumber } from './nineSlice';

const patch = { w: 100, h: 100, top: 20, right: 20, bottom: 20, left: 20 };
const m20 = { top: 20, right: 20, bottom: 20, left: 20 };

/** Quads of a mesh as [x0, y0, x1, y1, u0, v0, u1, v1] (texture px). */
function quads(mesh: ReturnType<typeof nineSliceMesh>, p = patch) {
  const out: number[][] = [];
  for (let q = 0; q < mesh.quads; q++) {
    const i = q * 8;
    const P = mesh.positions;
    const U = mesh.uvs;
    out.push([P[i], P[i + 1], P[i + 4], P[i + 5], U[i] * p.w, U[i + 1] * p.h, U[i + 4] * p.w, U[i + 5] * p.h].map((v) => Math.round(v * 1000) / 1000));
  }
  return out;
}

describe('9-patch table', () => {
  it('has every WD frame and box texture', () => {
    for (const t of FRAME_TEXTURES) expect(NINE_PATCHES.frames[t], t).toBeTruthy();
    for (const t of BOX_TEXTURES) expect(NINE_PATCHES.boxes[t], t).toBeTruthy();
    expect(NINE_PATCHES.boxes.double_pen_opaque.left).toBe(17);
    expect(NINE_PATCHES.boxes.double_pen_opaque.top).toBe(16);
  });

  it('resolves box textures to boxes, frames used as cartouches, or the fallback', () => {
    expect(boxTextureSource('fancy_paper').kind).toBe('boxes');
    expect(boxTextureSource('celtic_dotted')).toMatchObject({ kind: 'frames', name: 'celtic_dotted' });
    expect(boxTextureSource('nope').name).toBe('fancy_paper');
    expect(frameTextureSource('nope').name).toBe('celtic_dotted');
    expect(textureTitle('solid_line_tansparent')).toBe('Solid Line Transparent');
    expect(textureTitle('celtic_woven_1')).toBe('Celtic Woven 1');
  });
});

describe('nineSliceMesh', () => {
  it('stretch: 9 quads, corners keep their size and source rect', () => {
    const q = quads(nineSliceMesh(300, 200, patch, m20, { edges: 'stretch', centre: 'stretch' }));
    expect(q).toHaveLength(9);
    expect(q[0]).toEqual([0, 0, 20, 20, 0, 0, 20, 20]); // TL corner
    expect(q[2]).toEqual([280, 180, 300, 200, 80, 80, 100, 100]); // BR corner
    // centre stretched over the whole middle
    expect(q[8]).toEqual([20, 20, 280, 180, 20, 20, 80, 80]);
  });

  it('tile-fit: whole repeats of the edge, scaled by the margin, ending at the corner', () => {
    // Middle source run is 60 px; dest margins 10 = half scale -> 30 px tiles over 260 px -> 9.
    const m10 = { top: 10, right: 10, bottom: 10, left: 10 };
    const mesh = nineSliceMesh(280, 100, patch, m10, { edges: 'tile', centre: 'none' });
    const top = quads(mesh).filter((q) => q[1] === 0 && q[0] >= 10 && q[2] <= 270);
    expect(top).toHaveLength(9);
    expect(top[0][0]).toBe(10);
    expect(top[top.length - 1][2]).toBe(270);
    for (const t of top) expect(t.slice(4)).toEqual([20, 0, 80, 20]);
    // no centre quad
    expect(quads(mesh).some((q) => q[0] === 10 && q[1] === 10)).toBe(false);
  });

  it('margin scale changes the corner size; a tiny destination clamps margins proportionally', () => {
    const big = quads(nineSliceMesh(400, 400, patch, { top: 40, right: 40, bottom: 40, left: 40 }));
    expect(big[0]).toEqual([0, 0, 40, 40, 0, 0, 20, 20]);
    const c = clampMargins({ top: 30, right: 10, bottom: 10, left: 30 }, 20, 100);
    expect(c.left).toBeCloseTo(15);
    expect(c.right).toBeCloseTo(5);
    expect(c.top).toBe(30);
    const tiny = nineSliceMesh(20, 20, patch, clampMargins(m20, 20, 20));
    // Corners only (middles are zero-size and skipped), each 10x10.
    expect(quads(tiny)).toHaveLength(4);
    expect(quads(tiny)[0]).toEqual([0, 0, 10, 10, 0, 0, 20, 20]);
  });

  it('tileCount is at least 1 and bounded', () => {
    expect(tileCount(0, 60, 1)).toBe(1);
    expect(tileCount(1e9, 1, 1)).toBe(256);
    expect(tileCount(100, 60, 1)).toBe(2);
  });
});

describe('box / frame margins', () => {
  const ctx8k = { canvasWidth: 8192, canvasHeight: 4096 };
  it('box margins scale with the map and marginScale, clamped to the box', () => {
    const m = boxMargins({ texture: 'fancy_paper', rx: 400, ry: 100 }, ctx8k);
    expect(m.top).toBe(32);
    expect(boxMargins({ texture: 'fancy_paper', rx: 400, ry: 100, marginScale: 2 }, ctx8k).left).toBe(64);
    expect(boxMargins({ texture: 'entwined_corner_opaque', rx: 50, ry: 50 }, ctx8k).left).toBe(50);
  });

  it('frame margins are a fraction of the long edge, the same look on 2K and 8K', () => {
    const a = frameMargins({ texture: 'celtic_dotted' }, ctx8k);
    const b = frameMargins({ texture: 'celtic_dotted' }, { canvasWidth: 2048, canvasHeight: 1024 });
    expect(a.top / 8192).toBeCloseTo(b.top / 2048);
    expect(a.top / 8192).toBeCloseTo((0.1 * 291) / 1024);
    expect(frameMargins({ texture: 'hatch_opaque', scale: 2 }, ctx8k).top).toBeCloseTo(2 * frameMargins({ texture: 'hatch_opaque' }, ctx8k).top);
    // Never more than half the canvas per axis pair.
    const huge = frameMargins({ texture: 'celtic_dotted', scale: 32 }, ctx8k);
    expect(huge.top + huge.bottom).toBeLessThanOrEqual(2048 + 1e-6);
  });

  it('tintNumber', () => {
    expect(tintNumber('#ff8000')).toBe(0xff8000);
    expect(tintNumber('bad')).toBe(0xffffff);
  });
});
