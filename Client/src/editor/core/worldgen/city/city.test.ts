/** Plan 12 S12: the city generator. ONE golden for the stage plus behaviour checks. */
import { describe, expect, it } from 'vitest';
import { buildCity, cityFingerprint } from './build';
import { CITY_DEFAULTS, normalizeCitySettings } from './settings';
import { CITY_LAYOUTS, CITY_SIZES, type CityInput, type CityResult, type CitySettings } from './types';

const GRID = 256;

/** A square site, mPerPx 1: an optional river running north to south with a bend, an optional sea
 * along the east edge. The water grid includes the river (as the writer's would). */
function site(size: number, opts: { river?: boolean; sea?: boolean } = {}): CityInput {
  const rivers: CityInput['rivers'] = [];
  if (opts.river) {
    const pts: number[] = [];
    for (let i = 0; i <= 16; i++) {
      const y = (size * i) / 16;
      const t = i / 16;
      pts.push(size * (0.42 + 0.12 * t * (1 - t) * 4 * (t < 0.5 ? 1 : 0.6)), y);
    }
    rivers.push({ points: pts, width: Math.max(18, size / 90) });
  }
  let water: CityInput['water'] = null;
  if (opts.river || opts.sea) {
    const data = new Uint8Array(GRID * GRID);
    const c = size / GRID;
    for (let gy = 0; gy < GRID; gy++)
      for (let gx = 0; gx < GRID; gx++) {
        const x = (gx + 0.5) * c;
        const y = (gy + 0.5) * c;
        if (opts.sea && x > size * (0.8 + 0.04 * Math.sin(y / 300))) data[gy * GRID + gx] = 1;
        for (const r of rivers)
          for (let i = 2; i < r.points.length; i += 2) {
            const ax = r.points[i - 2];
            const ay = r.points[i - 1];
            const bx = r.points[i];
            const by = r.points[i + 1];
            const dx = bx - ax;
            const dy = by - ay;
            const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
            if (Math.hypot(ax + dx * t - x, ay + dy * t - y) <= r.width / 2) data[gy * GRID + gx] = 1;
          }
      }
    water = { w: GRID, h: GRID, data };
  }
  return { width: size, height: size, mPerPx: 1, water, coastFacingDeg: opts.sea ? 90 : undefined, rivers, roads: [] };
}

const settings = (p: Partial<CitySettings> = {}): CitySettings => normalizeCitySettings({ ...CITY_DEFAULTS, seed: 4242, ...p });
const canvasFor: Record<string, number> = { hamlet: 512, village: 1024, town: 2048, city: 4096, metropolis: 4096 };

function isWet(input: CityInput, x: number, y: number): boolean {
  if (!input.water) return false;
  const gx = Math.min(input.water.w - 1, Math.floor((x / input.width) * input.water.w));
  const gy = Math.min(input.water.h - 1, Math.floor((y / input.height) * input.water.h));
  return input.water.data[gy * input.water.w + gx] === 1;
}

function centre(p: number[]): [number, number] {
  let x = 0;
  let y = 0;
  for (let i = 0; i < p.length; i += 2) {
    x += p[i];
    y += p[i + 1];
  }
  return [x / (p.length / 2), y / (p.length / 2)];
}

/** Separating-axis test for two convex polygons; true when they overlap by more than `tol`. */
function overlaps(a: number[], b: number[], tol = 0.01): boolean {
  for (const p of [a, b])
    for (let i = 0; i < p.length; i += 2) {
      const j = (i + 2) % p.length;
      const nx = -(p[j + 1] - p[i + 1]);
      const ny = p[j] - p[i];
      const len = Math.hypot(nx, ny);
      if (len < 1e-9) continue;
      let amin = Infinity;
      let amax = -Infinity;
      let bmin = Infinity;
      let bmax = -Infinity;
      for (let k = 0; k < a.length; k += 2) {
        const d = (a[k] * nx + a[k + 1] * ny) / len;
        amin = Math.min(amin, d);
        amax = Math.max(amax, d);
      }
      for (let k = 0; k < b.length; k += 2) {
        const d = (b[k] * nx + b[k + 1] * ny) / len;
        bmin = Math.min(bmin, d);
        bmax = Math.max(bmax, d);
      }
      if (amax <= bmin + tol || bmax <= amin + tol) return false;
    }
  return true;
}

const timed = (f: () => CityResult): [CityResult, number] => {
  const t0 = performance.now();
  const r = f();
  return [r, performance.now() - t0];
};

describe('buildCity', () => {
  it('is deterministic (golden)', () => {
    const input = site(2048, { river: true });
    const a = buildCity(input, settings());
    const b = buildCity(input, settings());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(cityFingerprint(a)).toBe('c6062407'); // change the generator on purpose, then update
  });

  it('builds every size near its target', () => {
    const counts: Record<string, [number, number]> = {};
    for (const size of CITY_SIZES) {
      const n = canvasFor[size];
      const [r, ms] = timed(() => buildCity(site(n, { river: true }), settings({ size })));
      counts[size] = [r.stats.buildings, Math.round(ms)];
      expect(r.stats.buildings).toBe(r.buildings.length);
      if (size === 'hamlet') {
        expect(r.buildings.length).toBeGreaterThanOrEqual(10);
        expect(r.buildings.length).toBeLessThanOrEqual(40);
      }
      if (size === 'metropolis') {
        expect(r.buildings.length).toBeGreaterThanOrEqual(6000);
        expect(r.buildings.length).toBeLessThanOrEqual(12000);
        expect(ms).toBeLessThan(4000);
      }
      if (size === 'town') expect(ms).toBeLessThan(400);
    }
    console.log('city sizes', JSON.stringify(counts));
  });

  it('keeps buildings dry, inside the canvas and apart', () => {
    for (const opts of [{ river: true }, { sea: true }, { river: true, sea: true }]) {
      const input = site(2048, opts);
      const r = buildCity(input, settings({ site: opts.sea ? 'coast' : 'river', districts: ['docks', 'temple', 'noble', 'craft', 'slums', 'outside'] }));
      for (const b of r.buildings) {
        const [x, y] = centre(b.points);
        expect(isWet(input, x, y)).toBe(false);
        for (let i = 0; i < b.points.length; i += 2) {
          expect(b.points[i]).toBeGreaterThanOrEqual(0);
          expect(b.points[i]).toBeLessThanOrEqual(input.width);
          expect(b.points[i + 1]).toBeGreaterThanOrEqual(0);
          expect(b.points[i + 1]).toBeLessThanOrEqual(input.height);
        }
      }
    }
    const v = buildCity(site(1024, { river: true }), settings({ size: 'village', density: 1 }));
    const bs = v.buildings;
    for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) expect(overlaps(bs[i].points, bs[j].points), `${bs[i].ref} x ${bs[j].ref}`).toBe(false);
  });

  it('builds docks only by water', () => {
    const dry = buildCity(site(2048), settings({ site: 'plain', districts: ['docks', 'temple'] }));
    expect(dry.docks).toEqual([]);
    expect(dry.districts.some((d) => d.kind === 'docks')).toBe(false);
    const sea = buildCity(site(2048, { sea: true }), settings({ site: 'coast', districts: ['docks'] }));
    expect(sea.districts.some((d) => d.kind === 'docks')).toBe(true);
    expect(sea.docks.length).toBeGreaterThan(0);
  });

  it('walls iff defended and at least a village; honours the gate count', () => {
    expect(buildCity(site(512), settings({ size: 'hamlet', defences: 'walls' })).wall).toBeNull();
    expect(buildCity(site(1024), settings({ size: 'village', defences: 'none' })).wall).toBeNull();
    const pal = buildCity(site(1024), settings({ size: 'village', defences: 'palisade' })).wall;
    expect(pal?.kind).toBe('palisade');
    expect(pal?.towers).toEqual([]);
    for (const gates of [2, 3, 5]) {
      const r = buildCity(site(2048, { river: true }), settings({ gates }));
      expect(r.wall?.kind).toBe('stone');
      expect(r.wall?.gates.length).toBe(gates);
      expect(r.wall!.towers.length).toBeGreaterThan(3);
      expect(r.wall!.segments.length).toBeGreaterThanOrEqual(gates);
    }
    const cit = buildCity(site(2048), settings({ defences: 'citadel', site: 'plain' }));
    expect(cit.citadel).not.toBeNull();
    expect(cit.buildings.find((b) => b.ref === cit.citadel!.keepRef)?.use).toBe('keep');
  });

  it('bridges a river that a main street crosses', () => {
    const r = buildCity(site(2048, { river: true }), settings({ gates: 4 }));
    expect(r.bridges.length).toBeGreaterThan(0);
    expect(r.streets.filter((s) => s.kind === 'main').length).toBe(4);
    expect(r.streets.length).toBeLessThan(2000);
  });

  it('grows landmarks with the setting and gives the top one the asked tier', () => {
    const input = site(2048, { river: true });
    let last = -1;
    for (const landmarks of [0, 1, 2, 3]) {
      const r = buildCity(input, settings({ landmarks, topTier: 3 }));
      expect(r.landmarks.length).toBeGreaterThan(last);
      last = r.landmarks.length;
      if (landmarks) {
        expect(Math.min(...r.landmarks.map((l) => l.tier))).toBe(3);
        for (const l of r.landmarks) {
          expect(l.why.length).toBeGreaterThan(5);
          expect(r.buildings.some((b) => b.ref === l.buildingRef)).toBe(true);
        }
      }
    }
    const r5 = buildCity(input, settings({ topTier: 5 }));
    expect(r5.landmarks.every((l) => l.tier === 5)).toBe(true);
  });

  it('differs by seed, runs every layout, names things', () => {
    const input = site(2048, { river: true });
    expect(cityFingerprint(buildCity(input, settings({ seed: 1 })))).not.toBe(cityFingerprint(buildCity(input, settings({ seed: 2 }))));
    for (const layout of CITY_LAYOUTS) {
      const r = buildCity(input, settings({ layout, defences: 'citadel' }));
      expect(r.buildings.length).toBeGreaterThan(300);
      expect(r.districts.length).toBeGreaterThan(2);
      for (const d of r.districts) expect(d.outline.length).toBeGreaterThanOrEqual(6);
    }
    const r = buildCity(input, settings({ name: '' }));
    expect(r.name.length).toBeGreaterThan(2);
    expect(r.labels.find((l) => l.kind === 'city')?.text).toBe(r.name);
    for (const l of r.labels.filter((x) => x.kind === 'street')) expect(Math.abs(l.rotation ?? 0)).toBeLessThanOrEqual(Math.PI / 2 + 1e-6);
    const names = r.districts.map((d) => d.name);
    expect(new Set(names).size).toBe(names.length);
    expect(buildCity(input, settings({ labels: false })).labels).toEqual([]);
    expect(buildCity(input, settings({ name: 'Brackenford' })).name).toBe('Brackenford');
  });
});

// ------------------------------------------------------------------ look sheet (opt-in)
// $env:CITY_SHEET='<dir>'; npx vitest run src/editor/core/worldgen/city/city.test.ts -t "look sheet"
// writes one PNG per case - look at a change before shipping it.
const ENV: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const SHEET = ENV.CITY_SHEET;
type NodeMods = { mkdirSync(p: string, o: object): void; writeFileSync(p: string, b: Uint8Array): void; join(...p: string[]): string; deflateSync(b: Uint8Array): Uint8Array };
async function nodeMods(): Promise<NodeMods> {
  const spec = (x: string) => x;
  const [fs, path, zlib] = await Promise.all([import(/* @vite-ignore */ spec('node:fs')), import(/* @vite-ignore */ spec('node:path')), import(/* @vite-ignore */ spec('node:zlib'))]);
  return { mkdirSync: fs.mkdirSync, writeFileSync: fs.writeFileSync, join: path.join, deflateSync: zlib.deflateSync };
}
type RGB = [number, number, number];

describe.skipIf(!SHEET)('look sheet', () => {
  it('writes PNGs', async () => {
    const nm = await nodeMods();
    const crcT = new Uint32Array(256).map((_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
    const crc = (b: Uint8Array) => {
      let c = 0xffffffff;
      for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const png = (w: number, h: number, rgb: Uint8Array) => {
      const raw = new Uint8Array(h * (w * 3 + 1));
      for (let y = 0; y < h; y++) raw.set(rgb.subarray(y * w * 3, (y + 1) * w * 3), y * (w * 3 + 1) + 1);
      const chunk = (type: string, data: Uint8Array) => {
        const out = new Uint8Array(12 + data.length);
        const dv = new DataView(out.buffer);
        dv.setUint32(0, data.length);
        for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
        out.set(data, 8);
        dv.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
        return out;
      };
      const ihdr = new Uint8Array(13);
      const dv = new DataView(ihdr.buffer);
      dv.setUint32(0, w);
      dv.setUint32(4, h);
      ihdr[8] = 8;
      ihdr[9] = 2;
      const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', new Uint8Array(nm.deflateSync(raw))), chunk('IEND', new Uint8Array(0))];
      const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        out.set(p, at);
        at += p.length;
      }
      return out;
    };
    const draw = (input: CityInput, r: CityResult, file: string, crop: number) => {
      const OUT = 1200;
      const span = input.width * crop;
      const ox = r.centre.x - span / 2;
      const oy = r.centre.y - span / 2;
      const k = OUT / span;
      const img = new Uint8Array(OUT * OUT * 3);
      for (let i = 0; i < OUT * OUT; i++) img.set([236, 226, 200], i * 3);
      const fill = (p: number[], c: RGB) => {
        const n = p.length / 2;
        let y0 = Infinity;
        let y1 = -Infinity;
        for (let i = 1; i < p.length; i += 2) {
          y0 = Math.min(y0, (p[i] - oy) * k);
          y1 = Math.max(y1, (p[i] - oy) * k);
        }
        for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(OUT - 1, Math.ceil(y1)); y++) {
          const xs: number[] = [];
          const sy = y + 0.5;
          for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            const ay = (p[2 * i + 1] - oy) * k;
            const by = (p[2 * j + 1] - oy) * k;
            if (ay <= sy !== by <= sy) xs.push((p[2 * i] - ox) * k + ((sy - ay) / (by - ay)) * (p[2 * j] - p[2 * i]) * k);
          }
          xs.sort((a, b) => a - b);
          for (let q = 0; q + 1 < xs.length; q += 2)
            for (let x = Math.max(0, Math.round(xs[q])); x < Math.min(OUT, Math.round(xs[q + 1])); x++) img.set(c, (y * OUT + x) * 3);
        }
      };
      const line = (pts: number[], w: number, c: RGB) => {
        const hw = Math.max(0.6 / k, w / 2);
        for (let i = 2; i < pts.length; i += 2) {
          const dx = pts[i] - pts[i - 2];
          const dy = pts[i + 1] - pts[i - 1];
          const l = Math.hypot(dx, dy) || 1;
          const nx = (-dy / l) * hw;
          const ny = (dx / l) * hw;
          fill([pts[i - 2] + nx, pts[i - 1] + ny, pts[i] + nx, pts[i + 1] + ny, pts[i] - nx, pts[i + 1] - ny, pts[i - 2] - nx, pts[i - 1] - ny], c);
        }
      };
      const dot = (x: number, y: number, rad: number, c: RGB) => {
        const p: number[] = [];
        for (let i = 0; i < 8; i++) p.push(x + rad * Math.cos((i * Math.PI) / 4), y + rad * Math.sin((i * Math.PI) / 4));
        fill(p, c);
      };
      if (input.water) {
        const cw = input.width / input.water.w;
        for (let y = 0; y < input.water.h; y++)
          for (let x = 0; x < input.water.w; x++) if (input.water.data[y * input.water.w + x]) fill([x * cw, y * cw, (x + 1) * cw, y * cw, (x + 1) * cw, (y + 1) * cw, x * cw, (y + 1) * cw], [120, 160, 190]);
      }
      const DC: Record<string, RGB> = { market: [230, 200, 120], temple: [210, 200, 230], noble: [200, 225, 200], docks: [190, 205, 215], craft: [225, 200, 175], slums: [205, 190, 180], residential: [236, 226, 200], castle: [200, 200, 200], outside: [225, 230, 195] };
      for (const d of r.districts) fill(d.outline, DC[d.kind]);
      for (const f of r.fields) fill(f.points, [200, 215, 150]);
      for (const p of r.plazas) fill(p.points, [245, 235, 210]);
      for (const s of r.streets) line(s.points, s.width, s.kind === 'main' ? [180, 150, 110] : [210, 195, 165]);
      for (const b of r.bridges) fill(b.points, [140, 100, 60]);
      for (const d of r.docks) fill(d.points, [120, 85, 50]);
      const BC: Record<string, RGB> = { keep: [60, 60, 70], temple: [110, 90, 150], manor: [90, 120, 80], warehouse: [110, 100, 90], farm: [150, 120, 70], stall: [200, 120, 40], hall: [80, 80, 120], inn: [180, 60, 40], tower: [50, 50, 50] };
      for (const b of r.buildings) fill(b.points, BC[b.use] ?? [150, 80, 60]);
      for (const d of r.districts) line([...d.outline, d.outline[0], d.outline[1]], 1 / k, [150, 130, 100]);
      if (r.wall) for (const s of r.wall.segments) line(s, Math.max(3, 2.5 / k), [70, 65, 60]);
      if (r.citadel) line([...r.citadel.loop, r.citadel.loop[0], r.citadel.loop[1]], Math.max(3, 2 / k), [40, 40, 50]);
      if (r.wall) for (const t of r.wall.towers) dot(t.x, t.y, 3.5 / k, [50, 45, 40]);
      if (r.wall) for (const g of r.wall.gates) dot(g.x, g.y, 6 / k, [30, 120, 30]);
      for (const l of r.landmarks) dot(l.x, l.y, (l.tier <= 3 ? 7 : l.tier === 4 ? 5 : 4) / k, [200, 30, 30]);
      nm.writeFileSync(nm.join(SHEET!, file), png(OUT, OUT, img));
    };
    nm.mkdirSync(SHEET!, { recursive: true });
    const cases: [string, CityInput, Partial<CitySettings>, number][] = [
      ['town-river-organic', site(2048, { river: true }), {}, 0.5],
      ['town-coast-docks', site(2048, { sea: true }), { site: 'coast', districts: ['docks', 'temple', 'noble', 'craft', 'slums', 'outside'] }, 0.5],
      ['town-grid-citadel', site(2048, { river: true }), { layout: 'grid', defences: 'citadel' }, 0.5],
      ['town-radial', site(2048), { layout: 'radial', site: 'plain' }, 0.5],
      ['town-terraced', site(2048, { sea: true }), { layout: 'terraced', site: 'coast', districts: ['docks', 'noble', 'outside'] }, 0.5],
      ['hamlet', site(512, { river: true }), { size: 'hamlet' }, 0.6],
      ['village-palisade', site(1024, { river: true }), { size: 'village', defences: 'palisade' }, 0.6],
      ['city', site(4096, { river: true, sea: true }), { size: 'city', site: 'river', districts: ['docks', 'temple', 'noble', 'craft', 'slums', 'outside'] }, 0.6],
      ['metropolis', site(4096, { river: true }), { size: 'metropolis', defences: 'citadel' }, 1],
      ['town-detail', site(2048, { river: true }), {}, 0.18],
    ];
    for (const [name, input, p, crop] of cases) draw(input, buildCity(input, settings(p)), `${name}.png`, crop);
  });
});
