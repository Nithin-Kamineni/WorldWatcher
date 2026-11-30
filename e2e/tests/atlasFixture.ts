/** Atlas test data (ED8): an atlas map project with pin groups, pins and territories, and a
 * PUBLISHED render made through the real export job (POST /jobs/export, deflated 2048² RGBA
 * chunks, finish -> PNG + 512² WebP pyramid -> rendered_asset_id / player_asset_id). The render is
 * a generated fantasy-map image (fBm land and sea, coast ring, parchment tint), so screenshots
 * look like a map and pixel reads are deterministic. Used by flows/atlas-page.spec.ts and
 * perf/atlas.perf.spec.ts. */
import { deflateSync } from 'node:zlib';
import { API_URL } from '../env';

type Row = { id: string; slug?: string | null; [k: string]: unknown };
type Api = <T = Row>(method: string, path: string, body?: unknown) => Promise<T>;

export const PIN_GROUPS = {
  cities: { id: 'pins_cities', kind: 'pins', name: 'Cities', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: { colour: '#b23a2a', glyph: 'city' } },
  dungeons: { id: 'pins_dungeons', kind: 'pins', name: 'Dungeons', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: { colour: '#4a3b6b', glyph: 'dungeon' } },
  gm: { id: 'pins_gm', kind: 'pins', name: 'GM notes', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: true, params: { colour: '#2f5d62', glyph: 'note' } },
};
export const REGION_LAYER = { id: 'regions_main', kind: 'regions', name: 'Territories', visible: true, locked: false, opacity: 1, blend: 'normal', gmOnly: false, params: {} };

/** A minimal atlas document in the shape createDocument() makes, plus pins / regions. */
export function atlasDocument(width: number, height: number, extra: { pins?: unknown[]; regions?: unknown[]; pinLayers?: unknown[]; parent?: unknown } = {}) {
  const groups = ['water', 'terrain', 'paths', 'objects', 'regions', 'effects', 'labels', 'overlay'].map((id) => ({ id, layers: [] as unknown[], collapsed: false }));
  groups.find((g) => g.id === 'regions')!.layers.push(REGION_LAYER);
  groups.find((g) => g.id === 'overlay')!.layers.push(...(extra.pinLayers ?? Object.values(PIN_GROUPS)));
  return {
    schemaVersion: 1,
    mode: 'atlas',
    canvas: { width, height, units: { name: 'mi', perPixel: 0.5 }, grid: { kind: 'none', pxPerSquare: 256, feetPerSquare: 5, visible: false, colour: '#000000', opacity: 0.2, hexOrientation: 'flat', lineWidth: 3, offsetX: 0, offsetY: 0, aboveObjects: true, exported: true } },
    themeId: 'adventure',
    themeOverrides: {},
    background: { colour: '#9ec2cc' },
    groups,
    objects: {},
    paths: [],
    regions: extra.regions ?? [],
    labels: [],
    shapes: [],
    overlays: [],
    pins: extra.pins ?? [],
    walls: [],
    doors: [],
    lights: [],
    raster: { tileSize: 512, scale: 0.5, tiles: [] },
    ...(extra.parent ? { parent: extra.parent } : {}),
  };
}

// ------------------------------------------------------------------------------ the render

function hash(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** A coarse fBm heightmap (G x G), upsampled per pixel - fast enough for 8K in node. */
function heightField(G: number, seed: number): Float32Array {
  const out = new Float32Array(G * G);
  for (let y = 0; y < G; y++)
    for (let x = 0; x < G; x++) {
      let v = 0;
      let amp = 1;
      let total = 0;
      for (let o = 0; o < 5; o++) {
        const f = 4 * 2 ** o;
        const fx = (x / G) * f;
        const fy = (y / G) * f;
        const ix = Math.floor(fx);
        const iy = Math.floor(fy);
        const tx = fx - ix;
        const ty = fy - iy;
        const sx = tx * tx * (3 - 2 * tx);
        const sy = ty * ty * (3 - 2 * ty);
        const a = hash(ix, iy, seed + o);
        const b = hash(ix + 1, iy, seed + o);
        const c = hash(ix, iy + 1, seed + o);
        const d = hash(ix + 1, iy + 1, seed + o);
        v += amp * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy);
        total += amp;
        amp *= 0.5;
      }
      // Fall off towards the edges: one continent in the middle.
      const dx = x / G - 0.5;
      const dy = y / G - 0.5;
      out[y * G + x] = v / total - Math.hypot(dx, dy) * 0.9 + 0.12;
    }
  return out;
}

const mix = (a: number[], b: number[], t: number) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const DEEP = [74, 124, 146];
const SHALLOW = [128, 178, 190];
const SAND = [214, 196, 150];
const LOW = [150, 168, 104];
const HIGH = [176, 150, 108];
const PEAK = [222, 214, 196];

export function renderChunk(W: number, H: number, cx0: number, cy0: number, cw: number, ch: number, field: Float32Array, G: number, seed: number): Buffer {
  const buf = Buffer.allocUnsafe(cw * ch * 4);
  let i = 0;
  for (let y = 0; y < ch; y++) {
    const gy = ((cy0 + y) / H) * (G - 1);
    const y0 = Math.floor(gy);
    const ty = gy - y0;
    const y1 = Math.min(G - 1, y0 + 1);
    for (let x = 0; x < cw; x++) {
      const gx = ((cx0 + x) / W) * (G - 1);
      const x0 = Math.floor(gx);
      const tx = gx - x0;
      const x1 = Math.min(G - 1, x0 + 1);
      const h0 = field[y0 * G + x0] + (field[y0 * G + x1] - field[y0 * G + x0]) * tx;
      const h1 = field[y1 * G + x0] + (field[y1 * G + x1] - field[y1 * G + x0]) * tx;
      const n = (hash(cx0 + x, cy0 + y, seed) - 0.5) * 0.012;
      const h = h0 + (h1 - h0) * ty + n;
      let c: number[];
      if (h < 0.42) c = mix(DEEP, SHALLOW, Math.max(0, (h - 0.25) / 0.17));
      else if (h < 0.445) c = mix(SHALLOW, SAND, (h - 0.42) / 0.025);
      else if (h < 0.452) c = [96, 78, 54]; // coastline ink
      else if (h < 0.6) c = mix(LOW, HIGH, (h - 0.452) / 0.148);
      else c = mix(HIGH, PEAK, Math.min(1, (h - 0.6) / 0.15));
      // Parchment grain.
      const g = 1 + (hash(cx0 + x, cy0 + y, seed + 99) - 0.5) * 0.05;
      buf[i++] = Math.max(0, Math.min(255, c[0] * g));
      buf[i++] = Math.max(0, Math.min(255, c[1] * g));
      buf[i++] = Math.max(0, Math.min(255, c[2] * g));
      buf[i++] = 255;
    }
  }
  return buf;
}

/** Publishes a generated render for a project through the real export job. */
/** Plan/10 GLB2: paint a parchment "terra incognita" (faint hatching, a ragged edge) over every
 * pixel with x >= fromX - what a player render looks like where the map isn't explored yet. */
function paintBlackout(buf: Buffer, cx0: number, cy0: number, cw: number, ch: number, fromX: number, seed: number): void {
  for (let y = 0; y < ch; y++) {
    const gy = cy0 + y;
    // A ragged, deterministic edge (+-24 px).
    const edge = fromX + (hash(0, gy >> 4, seed + 7) - 0.5) * 48;
    for (let x = 0; x < cw; x++) {
      const gx = cx0 + x;
      if (gx < edge) continue;
      const i = (y * cw + x) * 4;
      const hatch = (gx + gy) % 11 === 0 ? 0.86 : 1;
      const g = (1 + (hash(gx, gy, seed + 31) - 0.5) * 0.04) * hatch;
      const torn = gx - edge < 6 ? 0.72 : 1;
      buf[i] = Math.min(255, 226 * g * torn);
      buf[i + 1] = Math.min(255, 208 * g * torn);
      buf[i + 2] = Math.min(255, 168 * g * torn);
    }
  }
}

export async function publishGeneratedRender(api: Api, projectId: string, width: number, height: number, opts: { variant?: 'gm' | 'player' | 'both'; seed?: number; blackoutFromX?: number } = {}): Promise<void> {
  const chunk = 2048;
  const seed = opts.seed ?? 7;
  const G = 384;
  const field = heightField(G, seed);
  const job = await api<{ job_id: string }>('POST', '/jobs/export', { project_id: projectId, width, height, chunk_size: chunk, variant: opts.variant ?? 'both' });
  const cols = Math.ceil(width / chunk);
  const rows = Math.ceil(height / chunk);
  for (let cy = 0; cy < rows; cy++)
    for (let cx = 0; cx < cols; cx++) {
      const cw = Math.min(chunk, width - cx * chunk);
      const ch = Math.min(chunk, height - cy * chunk);
      const raw = renderChunk(width, height, cx * chunk, cy * chunk, cw, ch, field, G, seed);
      if (opts.blackoutFromX !== undefined) paintBlackout(raw, cx * chunk, cy * chunk, cw, ch, opts.blackoutFromX, seed);
      const body = deflateSync(raw, { level: 1 });
      // A chunk PUT is idempotent. Two specs publishing at once keep the single-process test backend
      // busy long enough for undici to reuse a keep-alive socket the server already closed
      // (ECONNRESET), so a network error - never an HTTP error - is retried.
      let res: Response | undefined;
      for (let attempt = 0; ; attempt++) {
        try {
          res = await fetch(`${API_URL}/jobs/${job.job_id}/chunks/${cx}/${cy}`, { method: 'PUT', headers: { 'content-encoding': 'deflate', 'content-type': 'application/octet-stream' }, body });
          break;
        } catch (err) {
          if (attempt >= 3) throw err;
          await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
        }
      }
      if (!res.ok) throw new Error(`chunk ${cx},${cy}: ${res.status} ${await res.text()}`);
    }
  await api('POST', `/jobs/${job.job_id}/finish`);
  const t0 = Date.now();
  for (;;) {
    const s = await api<{ status: string; error?: string; message?: string }>('GET', `/jobs/${job.job_id}`);
    if (s.status === 'done') return;
    if (s.status === 'failed' || s.status === 'cancelled') throw new Error(`export job ${s.status}: ${s.message ?? s.error ?? ''}`);
    if (Date.now() - t0 > 120_000) throw new Error('export job timed out');
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** n pins spread over the land-ish middle of a w x h map, deterministic. */
export function scatterPins(n: number, w: number, h: number, layerIds: string[], links: Array<{ type: string; id: string } | undefined>): unknown[] {
  const out: unknown[] = [];
  for (let i = 0; i < n; i++) {
    const x = Math.round(w * (0.18 + 0.64 * hash(i, 1, 3)));
    const y = Math.round(h * (0.18 + 0.64 * hash(i, 2, 3)));
    const link = links[i % links.length];
    out.push({ id: `pin_${i}`, layer: layerIds[i % layerIds.length], x, y, ...(link ? { link } : {}) });
  }
  return out;
}
