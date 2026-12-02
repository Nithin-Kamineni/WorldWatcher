/** Plan 12 S7 (F8): seeded arms that always obey the rule of tincture.
 *
 * Integer hashes only (no Math.random, no trig), so a seed gives the same arms everywhere. Choices
 * are weighted the way real rolls of arms are: a plain field with an ordinary and a charge is the
 * common case, one or three charges far more common than two, quarterly / chequy and friends rarer.
 * A town differences its realm's arms (`parent`): the field, ordinary and tinctures stay, and it adds
 * a mark (bordure, canton, chief, label) and / or swaps the charge for one that suits the place. */
import type { Arms, ArmsOptions, ChargeCount, ChargeKind, Division, MarkKind, Ordinary, Tincture } from './types';
import { chargeOnOrdinary, contrasts, isCompact, isCounterchanged, isDivided, isFur, isMetal, markOnOrdinary } from './rules';

// ------------------------------------------------------------------------------ hashing

/** 32-bit integer hash of a list of integers (murmur3-style finaliser per word). */
export function hash32(...xs: number[]): number {
  let h = 0x811c9dc5;
  for (const x of xs) {
    h = Math.imul(h ^ (x | 0), 0x01000193);
    h ^= h >>> 15;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return h >>> 0;
}

class Rng {
  private n = 0;
  private readonly seed: number;
  constructor(seed: number) {
    this.seed = seed;
  }
  next(): number {
    return hash32(this.seed, this.n++, 0x2545f491);
  }
  /** True with probability pct / 100. */
  chance(pct: number): boolean {
    return this.next() % 100 < pct;
  }
  weighted<T>(items: ReadonlyArray<readonly [T, number]>): T {
    let total = 0;
    for (const [, w] of items) total += w;
    if (total <= 0) return items[0][0];
    let r = this.next() % total;
    for (const [v, w] of items) {
      if (r < w) return v;
      r -= w;
    }
    return items[items.length - 1][0];
  }
}

// ------------------------------------------------------------------------------ weights

const TINCTURE_WEIGHT: Record<Tincture, number> = { or: 18, argent: 17, gules: 20, azure: 18, vert: 8, purpure: 3, sable: 10, ermine: 3 };

const DIVISION_WEIGHT: ReadonlyArray<readonly [Division, number]> = [
  ['plain', 62],
  ['per-pale', 7],
  ['per-fess', 5],
  ['per-bend', 4],
  ['per-bend-sinister', 1],
  ['per-chevron', 3],
  ['per-saltire', 2],
  ['quarterly', 5],
  ['paly', 2],
  ['barry', 3],
  ['bendy', 2],
  ['chequy', 2],
  ['gyronny', 2],
];

const ORDINARY_WEIGHT: ReadonlyArray<readonly [Ordinary, number]> = [
  ['chief', 14],
  ['fess', 12],
  ['chevron', 14],
  ['bend', 10],
  ['pale', 6],
  ['cross', 8],
  ['saltire', 6],
  ['bend-sinister', 2],
  ['pile', 3],
  ['bordure', 6],
  ['canton', 2],
];

const CHARGE_WEIGHT: ReadonlyArray<readonly [ChargeKind, number]> = [
  ['lion', 14],
  ['eagle', 10],
  ['mullet', 10],
  ['fleur-de-lis', 7],
  ['cross-pattee', 6],
  ['crescent', 6],
  ['roundel', 6],
  ['lozenge', 4],
  ['tower', 5],
  ['stag', 4],
  ['boar', 4],
  ['bear', 3],
  ['wolf', 3],
  ['horse', 2],
  ['griffin', 4],
  ['dragon', 3],
  ['fish', 3],
  ['sun', 4],
  ['key', 3],
  ['crown', 4],
  ['sword', 3],
  ['hammer', 1],
  ['anchor', 2],
  ['ship', 2],
  ['tree', 3],
  ['wheat-sheaf', 2],
  ['grapes', 1],
  ['wheel', 2],
  ['bell', 1],
  ['axe', 1],
];

const SIMPLE_PARTITIONS: readonly Division[] = ['per-pale', 'per-fess', 'per-bend', 'per-bend-sinister', 'per-chevron', 'per-saltire', 'quarterly'];

/** Counterchanged ordinaries that read well across each simple partition. */
const COUNTERCHANGE_ORDINARIES: Partial<Record<Division, Ordinary[]>> = {
  'per-pale': ['fess', 'chevron', 'bend', 'saltire', 'cross', 'pale'],
  'per-fess': ['pale', 'chevron', 'cross', 'saltire', 'bend'],
  'per-bend': ['pale', 'fess', 'chevron'],
  'per-bend-sinister': ['pale', 'fess'],
  'per-chevron': ['pale'],
  quarterly: ['bend', 'saltire'],
  'per-saltire': ['cross'],
};

/** Counts a counterchanged charge may take on each partition (where the halves fall). */
const COUNTERCHANGE_COUNTS: Partial<Record<Division, ChargeCount[]>> = {
  'per-pale': [1, 3],
  'per-fess': [1, 3],
  'per-bend': [1],
  'per-bend-sinister': [1],
  'per-chevron': [3],
  'per-saltire': [1],
  quarterly: [1],
};

// ------------------------------------------------------------------------------ tinctures

function tinctureWeights(prefer: readonly Tincture[] | undefined, ok: (t: Tincture) => boolean, boost = 5): Array<[Tincture, number]> {
  const out: Array<[Tincture, number]> = [];
  for (const t of Object.keys(TINCTURE_WEIGHT) as Tincture[]) {
    if (!ok(t)) continue;
    const p = prefer?.indexOf(t) ?? -1;
    out.push([t, TINCTURE_WEIGHT[t] * (p === 0 ? boost * 2 : p > 0 ? boost : 1)]);
  }
  return out;
}

/** Ermine against argent passes the rule but reads as white on white, so the generator avoids it. */
const legible = (a: Tincture, b: Tincture): boolean => contrasts(a, b) && !((a === 'ermine' && b === 'argent') || (a === 'argent' && b === 'ermine'));

function pickOn(rng: Rng, prefer: readonly Tincture[] | undefined, grounds: readonly Tincture[], allowErmine = true, avoid: ReadonlyArray<Tincture | undefined> = []): Tincture {
  const items = tinctureWeights(prefer, (t) => grounds.every((g) => legible(g, t)) && (allowErmine || !isFur(t)), 4).map(([t, w]): [Tincture, number] => [t, avoid.includes(t) ? 0 : w]);
  if (items.length && items.every(([, w]) => w === 0)) for (const it of items) it[1] = 1;
  return items.length ? rng.weighted(items) : grounds.some(isMetal) ? 'sable' : 'or';
}

// ------------------------------------------------------------------------------ charges

function pickCharge(rng: Rng, motifs: readonly ChargeKind[] | undefined, compactOnly: boolean, not?: ChargeKind): ChargeKind | null {
  const ok = (k: ChargeKind) => k !== not && (!compactOnly || isCompact(k));
  const m = (motifs ?? []).filter(ok);
  if (m.length && rng.chance(72)) return rng.weighted(m.map((k, i): [ChargeKind, number] => [k, Math.max(1, 6 - i)]));
  const pool = CHARGE_WEIGHT.filter(([k]) => ok(k));
  return pool.length ? rng.weighted(pool) : null;
}

/** Counts allowed with an ordinary, for a charge on the field / on the ordinary. */
function allowedCounts(ordinary: Ordinary | undefined, compact: boolean): Array<[ChargeCount, number]> {
  switch (ordinary) {
    case undefined:
    case 'chief':
    case 'bordure':
    case 'canton':
    case 'label':
      return [
        [1, 45],
        [2, 13],
        [3, 42],
      ];
    case 'fess':
      return compact
        ? [
            [1, 30],
            [2, 15],
            [3, 55],
          ]
        : [
            [2, 25],
            [3, 75],
          ];
    case 'chevron':
      return [[3, 1]];
    case 'pale':
    case 'bend':
    case 'bend-sinister':
      return compact
        ? [
            [1, 25],
            [2, 30],
            [3, 45],
          ]
        : [[2, 1]];
    case 'cross':
    case 'saltire':
    case 'pile':
      return compact ? [[1, 1]] : [];
  }
}

// ------------------------------------------------------------------------------ primary arms

function plainArms(rng: Rng, motifs: readonly ChargeKind[] | undefined, prefer: readonly Tincture[] | undefined): Arms {
  const field = rng.weighted(tinctureWeights(prefer, () => true));
  const a: Arms = { field: { division: 'plain', tinctures: [field] } };
  if (rng.chance(58)) {
    const kind = rng.weighted(ORDINARY_WEIGHT);
    a.ordinary = { kind, tincture: pickOn(rng, prefer, [field]) };
  }
  const wantCharge = !a.ordinary || rng.chance(72);
  if (!wantCharge) return a;
  // A big charge with an ordinary that would have to carry it (cross, saltire, pile) is swapped
  // for a compact one; failing that the arms keep only the ordinary.
  const ord = a.ordinary?.kind;
  let kind = pickCharge(rng, motifs, false);
  if (kind && !allowedCounts(ord, isCompact(kind)).length) kind = pickCharge(rng, motifs, true);
  if (!kind) return a;
  const counts = allowedCounts(ord, isCompact(kind));
  if (!counts.length) return a;
  const count = rng.weighted(counts);
  a.charge = { kind, tincture: 'or', count };
  const on = chargeOnOrdinary(a);
  const ground = on && a.ordinary ? a.ordinary.tincture : field;
  // "Between" charges often share the ordinary's tincture; charges on it often take the field's.
  const echo = on ? field : a.ordinary?.tincture;
  a.charge.tincture = echo && legible(ground, echo) && rng.chance(40) ? echo : pickOn(rng, prefer, [ground], false);
  return a;
}

function dividedArms(rng: Rng, division: Division, motifs: readonly ChargeKind[] | undefined, prefer: readonly Tincture[] | undefined): Arms {
  let pair: [Tincture, Tincture];
  if (rng.chance(10)) {
    pair = ['ermine', rng.weighted(tinctureWeights(prefer, (t) => !isMetal(t) && !isFur(t)))];
  } else {
    const metal = rng.weighted(tinctureWeights(prefer, isMetal));
    const colour = rng.weighted(tinctureWeights(prefer, (t) => !isMetal(t) && !isFur(t)));
    pair = [metal, colour];
  }
  if (rng.chance(50)) pair = [pair[1], pair[0]];
  const a: Arms = { field: { division, tinctures: pair } };
  const cc = pair[1]; // a counterchanged element shows tinctures[1] over the first half
  const hasErmine = pair.includes('ermine');
  const simple = SIMPLE_PARTITIONS.includes(division);
  const mode = rng.weighted<'alone' | 'charge' | 'ordinary' | 'ermine'>(
    simple
      ? [
          ['alone', 33],
          ['charge', 47],
          ['ordinary', COUNTERCHANGE_ORDINARIES[division] ? 12 : 0],
          ['ermine', hasErmine ? 0 : 8],
        ]
      : [
          ['alone', 72],
          ['ermine', hasErmine ? 0 : 28],
        ],
  );
  if (mode === 'charge') {
    // a beast counterchanged per saltire breaks into four pieces; keep those to simple shapes
    const kind = pickCharge(rng, motifs, division === 'per-saltire');
    const counts = COUNTERCHANGE_COUNTS[division] ?? [1];
    if (kind) a.charge = { kind, tincture: cc, count: counts.length > 1 ? (rng.chance(60) ? counts[0] : counts[1]) : counts[0] };
  } else if (mode === 'ordinary') {
    const kinds = COUNTERCHANGE_ORDINARIES[division] ?? ['pale'];
    a.ordinary = { kind: kinds[rng.next() % kinds.length], tincture: cc };
  } else if (mode === 'ermine') {
    a.ordinary = { kind: rng.weighted<Ordinary>([['chief', 5], ['bordure', 3], ['canton', 2]]), tincture: 'ermine' };
  }
  return a;
}

// ------------------------------------------------------------------------------ differencing

const MARK_WEIGHT: ReadonlyArray<readonly [MarkKind, number]> = [
  ['bordure', 35],
  ['label', 25],
  ['canton', 20],
  ['chief', 20],
];

function markAllowed(a: Arms, kind: MarkKind): boolean {
  const o = a.ordinary?.kind;
  switch (kind) {
    case 'bordure':
      return o !== 'bordure';
    case 'canton':
      return o !== 'chief' && o !== 'canton';
    case 'chief':
      // a chief pushes the charges down; with a fess, chevron, bend... it would sit on them
      return !o || o === 'bordure';
    case 'label':
      return o !== 'label';
  }
}

function addMark(rng: Rng, a: Arms, prefer: readonly Tincture[] | undefined): void {
  const kinds = MARK_WEIGHT.filter(([k]) => markAllowed(a, k));
  if (!kinds.length) return;
  const kind = rng.weighted(kinds);
  a.mark = { kind, tincture: 'or' };
  const onChief = markOnOrdinary(a);
  if (!onChief && isDivided(a)) {
    const hasErmine = a.field.tinctures.includes('ermine');
    // a counterchanged label or canton over counterchanged charges merges with them: make it ermine,
    // or (on a field that is already half ermine) a bordure instead
    const overCharges = (kind === 'label' || kind === 'canton') && !!a.charge && isCounterchanged(a, a.charge.tincture);
    if (overCharges && hasErmine) a.mark.kind = 'bordure';
    a.mark.tincture = !hasErmine && (overCharges || rng.chance(40)) ? 'ermine' : (a.field.tinctures[1] ?? a.field.tinctures[0]);
    return;
  }
  const ord = a.ordinary;
  let grounds: Tincture[];
  if (onChief && ord) grounds = isCounterchanged(a, ord.tincture) ? [...a.field.tinctures] : [ord.tincture];
  else grounds = [a.field.tinctures[0]];
  // a mark in the ordinary's or the charge's tincture reads as part of them (a canton over a lion's
  // paw), so those are down-weighted
  a.mark.tincture = pickOn(rng, prefer, grounds, true, [ord?.tincture, a.charge?.tincture]);
}

function changeCharge(rng: Rng, a: Arms, motifs: readonly ChargeKind[] | undefined): boolean {
  if (!a.charge) return false;
  const on = chargeOnOrdinary(a);
  const needCompact = on || (a.ordinary ? !allowedCounts(a.ordinary.kind, false).some(([n]) => n === a.charge?.count) : false);
  const kind = pickCharge(rng, motifs, needCompact, a.charge.kind);
  if (!kind || kind === a.charge.kind) return false;
  a.charge = { ...a.charge, kind };
  return true;
}

function cloneArms(a: Arms): Arms {
  const out: Arms = { field: { division: a.field.division, tinctures: [...a.field.tinctures] as Arms['field']['tinctures'] } };
  if (a.ordinary) out.ordinary = { ...a.ordinary };
  if (a.charge) out.charge = { ...a.charge };
  return out;
}

// ------------------------------------------------------------------------------ API

/** Seeded arms. With `parent` they difference the parent's arms (same field and tinctures). */
export function armsFor(opts: ArmsOptions): Arms {
  const rng = new Rng(hash32(opts.seed | 0, 0x48455241));
  const motifs = opts.motifs;
  const prefer = opts.prefer;
  if (opts.parent) {
    const a = cloneArms(opts.parent);
    const mode = a.charge
      ? rng.weighted<'mark' | 'charge' | 'both'>([
          ['mark', 55],
          ['charge', 25],
          ['both', 20],
        ])
      : 'mark';
    let changed = false;
    if (mode !== 'mark') changed = changeCharge(rng, a, motifs);
    if (mode !== 'charge' || !changed) addMark(rng, a, prefer);
    return a;
  }
  const division = rng.weighted(DIVISION_WEIGHT);
  return division === 'plain' ? plainArms(rng, motifs, prefer) : dividedArms(rng, division, motifs, prefer);
}

// ------------------------------------------------------------------------------ colour -> tincture

/** The tincture nearest a '#rrggbb' colour (a kingdom's map colour), by hue / lightness bands. */
export function nearestTincture(hex: string): Tincture {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
  if (!m) return 'gules';
  let s = m[1];
  if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
  const n = parseInt(s, 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (l < 0.13) return 'sable';
  if (sat < 0.16 || d < 0.08) return l > 0.58 ? 'argent' : 'sable';
  let h: number;
  if (max === r) h = (((g - b) / d) % 6) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  if (h < 0) h += 360;
  if (h < 22 || h >= 335) return 'gules';
  if (h < 38) return l > 0.5 ? 'or' : 'gules'; // orange: light ones gold, dark ones red
  if (h < 72) return l > 0.82 && sat < 0.5 ? 'argent' : 'or';
  if (h < 170) return 'vert';
  if (h < 258) return 'azure';
  return 'purpure';
}

// ------------------------------------------------------------------------------ place -> motifs

const GOOD_MOTIFS: Record<string, ChargeKind[]> = {
  grain: ['wheat-sheaf', 'wheel'],
  wool: ['wheat-sheaf', 'roundel'],
  cattle: ['bear', 'wheat-sheaf'],
  horses: ['horse', 'wheel'],
  fish: ['fish', 'anchor', 'ship'],
  salt: ['lozenge', 'roundel', 'ship'],
  timber: ['tree', 'axe', 'stag'],
  furs: ['bear', 'wolf', 'stag'],
  wine: ['grapes', 'bell'],
  'olive-oil': ['tree', 'grapes'],
  cotton: ['wheat-sheaf', 'roundel'],
  spices: ['ship', 'sun', 'crescent'],
  dyes: ['lozenge', 'roundel'],
  silk: ['lozenge', 'crescent'],
  pearls: ['roundel', 'fish', 'crescent'],
  amber: ['roundel', 'sun'],
  marble: ['tower', 'lozenge'],
  coal: ['hammer', 'tower'],
  iron: ['hammer', 'sword', 'tower'],
  copper: ['hammer', 'bell', 'wheel'],
  tin: ['hammer', 'bell'],
  silver: ['key', 'crescent', 'hammer'],
  gold: ['sun', 'crown', 'key'],
  gems: ['lozenge', 'crown', 'mullet'],
  mithril: ['mullet', 'hammer', 'tower'],
  adamantine: ['hammer', 'tower', 'sword'],
  cloth: ['wheel', 'lozenge'],
  tools: ['hammer', 'axe', 'wheel'],
};

const REASON_MOTIFS: Record<string, ChargeKind[]> = {
  harbour: ['anchor', 'ship', 'fish'],
  'river-mouth': ['ship', 'fish', 'anchor'],
  confluence: ['fish', 'wheel', 'key'],
  ford: ['key', 'tower', 'fish'],
  pass: ['tower', 'eagle', 'key'],
  mine: ['hammer', 'tower', 'key'],
  crossroads: ['wheel', 'key', 'mullet'],
  holy: ['cross-pattee', 'sun', 'bell'],
  oasis: ['tree', 'sun', 'crescent'],
  farmland: ['wheat-sheaf', 'boar', 'tree'],
  lake: ['fish', 'crescent', 'ship'],
  hill: ['tower', 'stag', 'eagle'],
};

const ASPECT_MOTIFS: Record<string, ChargeKind[]> = {
  sea: ['fish', 'anchor', 'ship'],
  harvest: ['wheat-sheaf', 'grapes'],
  forge: ['hammer', 'wheel'],
  sun: ['sun', 'mullet'],
  moon: ['crescent', 'mullet'],
  forest: ['tree', 'stag'],
  storm: ['eagle', 'griffin'],
  death: ['sword', 'bell'],
  war: ['sword', 'axe', 'lion'],
  ancestors: ['crown', 'tower'],
  sky: ['eagle', 'mullet'],
  flame: ['dragon', 'sun'],
  // terrain / place words a caller may pass as the aspect
  mountains: ['tower', 'eagle'],
  river: ['fish', 'key'],
  desert: ['crescent', 'sun'],
};

const TIER_MOTIFS: Record<string, ChargeKind[]> = {
  capital: ['crown', 'lion', 'eagle'],
  city: ['tower', 'key', 'lion'],
  town: [],
  village: [],
};

/** Charges that suit a place, best first: its trade, why it grew, its port, its faith, its rank. */
export function motifsFor(place: { export?: string; reason?: string; port?: boolean; aspect?: string; tier?: string }): ChargeKind[] {
  const out: ChargeKind[] = [];
  const add = (ks: readonly ChargeKind[] | undefined) => {
    for (const k of ks ?? []) if (!out.includes(k)) out.push(k);
  };
  if (place.tier === 'capital') add(TIER_MOTIFS.capital);
  if (place.export) add(GOOD_MOTIFS[place.export]);
  if (place.reason) add(REASON_MOTIFS[place.reason]);
  if (place.port) add(['anchor', 'ship', 'fish']);
  if (place.aspect) add(ASPECT_MOTIFS[place.aspect]);
  if (place.tier && place.tier !== 'capital') add(TIER_MOTIFS[place.tier]);
  return out;
}
