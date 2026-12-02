/** F20: real places at the same scale (Plan 12 S5). "Compare with France" lays a real country's
 * outline over the area picker so a DM can see that a kingdom is the size of Spain, and the card
 * says what the box is "about" ("a little more land than Africa").
 *
 * Outlines: Natural Earth 1:110m admin-0 countries (public domain, naturalearthdata.com), the
 * main polygon of each (plus big islands for island nations), simplified with Douglas-Peucker and
 * rounded to 0.01 degree - `data/realPlaces.json`, ~24 kB. They are projected to km with a
 * sinusoidal projection about each outline's own centre (the same family as geoFrame.ts), which
 * keeps areas true. Sizes of things too small to have an outline at 1:110m (cities, continents)
 * are plain numbers in `KNOWN_AREAS`.
 *
 * Pure. `realPlaces.test.ts` pins the areas against the published figures. */
import raw from './data/realPlaces.json';

export interface RealPlace {
  id: string;
  name: string;
  /** Rings of [lon, lat] degrees, open (last != first). */
  rings: Array<Array<[number, number]>>;
}

export interface PlaceKm {
  id: string;
  name: string;
  /** Rings of flat [east, north, east, north, ...] km about the place's centre. */
  rings: number[][];
  areaKm2: number;
  /** Bounding box of the rings, km. */
  widthKm: number;
  heightKm: number;
}

const R_KM = 40075 / (2 * Math.PI);
const D2R = Math.PI / 180;

export const REAL_PLACES: readonly RealPlace[] = raw as unknown as RealPlace[];

function ringArea(r: number[]): number {
  let a = 0;
  for (let i = 0; i < r.length; i += 2) {
    const j = (i + 2) % r.length;
    a += r[i] * r[j + 1] - r[j] * r[i + 1];
  }
  return Math.abs(a) / 2;
}

const cache = new Map<string, PlaceKm>();

/** A place projected to km about its own centre (cached). */
export function placeKm(id: string): PlaceKm | null {
  const hit = cache.get(id);
  if (hit) return hit;
  const p = REAL_PLACES.find((q) => q.id === id);
  if (!p) return null;
  let lonMin = Infinity;
  let lonMax = -Infinity;
  let latMin = Infinity;
  let latMax = -Infinity;
  for (const ring of p.rings)
    for (const [lon, lat] of ring) {
      lonMin = Math.min(lonMin, lon);
      lonMax = Math.max(lonMax, lon);
      latMin = Math.min(latMin, lat);
      latMax = Math.max(latMax, lat);
    }
  const lon0 = (lonMin + lonMax) / 2;
  const lat0 = (latMin + latMax) / 2;
  const rings = p.rings.map((ring) => {
    const out: number[] = [];
    for (const [lon, lat] of ring) out.push((lon - lon0) * D2R * R_KM * Math.cos(lat * D2R), (lat - lat0) * D2R * R_KM);
    return out;
  });
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const r of rings)
    for (let i = 0; i < r.length; i += 2) {
      x0 = Math.min(x0, r[i]);
      x1 = Math.max(x1, r[i]);
      y0 = Math.min(y0, r[i + 1]);
      y1 = Math.max(y1, r[i + 1]);
    }
  // Centre the box on (0, 0) so the overlay can sit in the middle of the picker's box.
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  for (const r of rings)
    for (let i = 0; i < r.length; i += 2) {
      r[i] -= cx;
      r[i + 1] -= cy;
    }
  const out: PlaceKm = { id: p.id, name: p.name, rings, areaKm2: rings.reduce((s, r) => s + ringArea(r), 0), widthKm: x1 - x0, heightKm: y1 - y0 };
  cache.set(id, out);
  return out;
}

/** Areas of things the outlines don't cover (km²), for the "About" line. */
export const KNOWN_AREAS: ReadonlyArray<{ name: string; km2: number }> = [
  { name: 'Asia', km2: 44_580_000 },
  { name: 'Africa', km2: 30_370_000 },
  { name: 'North America', km2: 24_710_000 },
  { name: 'South America', km2: 17_840_000 },
  { name: 'Europe', km2: 10_180_000 },
  { name: 'Australia', km2: 7_690_000 },
  { name: 'Greenland', km2: 2_166_000 },
  { name: 'the Mediterranean Sea', km2: 2_500_000 },
  { name: 'France', km2: 551_700 },
  { name: 'Spain', km2: 505_990 },
  { name: 'Germany', km2: 357_000 },
  { name: 'Japan', km2: 377_975 },
  { name: 'Italy', km2: 301_340 },
  { name: 'Britain', km2: 209_331 },
  { name: 'Ireland', km2: 84_421 },
  { name: 'Sicily', km2: 25_711 },
  { name: 'Wales', km2: 20_779 },
  { name: 'Cyprus', km2: 9_251 },
  { name: 'Mallorca', km2: 3_640 },
  { name: 'Greater London', km2: 1_572 },
  { name: 'Paris', km2: 105 },
  { name: 'Manhattan', km2: 59 },
  { name: 'Venice', km2: 7.6 },
  { name: 'the City of London', km2: 2.9 },
  { name: 'Monaco', km2: 2.0 },
  { name: 'Vatican City', km2: 0.49 },
];

/** "a little more land than Africa", "about the size of France", "about half the size of Wales". */
export function aboutText(areaKm2: number): string {
  if (!(areaKm2 > 0)) return '';
  let best = KNOWN_AREAS[0];
  let bestD = Infinity;
  for (const a of KNOWN_AREAS) {
    const d = Math.abs(Math.log(areaKm2 / a.km2));
    if (d < bestD) {
      bestD = d;
      best = a;
    }
  }
  const r = areaKm2 / best.km2;
  if (r >= 0.9 && r <= 1.1) return `about the size of ${best.name}`;
  if (r > 1.1 && r < 1.4) return `a little bigger than ${best.name}`;
  if (r >= 1.4) return `about ${Math.round(r * 2) / 2}× ${best.name}`;
  if (r < 0.9 && r > 0.7) return `a little smaller than ${best.name}`;
  if (r <= 0.7 && r > 0.4) return `about half the size of ${best.name}`;
  return `about a third of ${best.name}`;
}

/** "France fits here 3 times" / "fits here once" / "is bigger than this". */
export function fitsText(place: PlaceKm, areaKm2: number): string {
  const n = areaKm2 / place.areaKm2;
  if (n < 0.95) return `${place.name} is ${(1 / n).toFixed(1)}× this area`;
  if (n < 1.5) return `${place.name} fits here about once`;
  return `${place.name} fits here ${n < 10 ? n.toFixed(1).replace(/\.0$/, '') : Math.round(n)} times`;
}

/** The default comparison for a box `km` across: the outline closest in size. */
export function defaultPlaceFor(longKm: number): string {
  let best = REAL_PLACES[0].id;
  let bestD = Infinity;
  for (const p of REAL_PLACES) {
    const k = placeKm(p.id)!;
    const d = Math.abs(Math.log(Math.max(k.widthKm, k.heightKm) / longKm));
    if (d < bestD) {
      bestD = d;
      best = p.id;
    }
  }
  return best;
}
