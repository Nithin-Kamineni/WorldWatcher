/** Plan 12 S6 (RR22, RR25, F15): languages from a seed, and names in them.
 *
 * A language is a small phoneme inventory (onsets, vowels, codas), how often syllables close, a few
 * suffixes per kind of name, and one MORPHEME per SiteReason - its word for "ford", "port", "hill",
 * "mouth", "pass", "mine", "holy", "lake"... - so a whole culture's places sound alike and the reason
 * a town is there shapes its name (a ford town of the Valdic ends in their word for ford).
 *
 * Pronounceable by construction: only a word's first syllable may open with a cluster, only its last
 * may close with one, and joins between parts drop or insert a vowel. Pure and seeded (integer hash). */
import { hash } from './grid';
import type { LandmarkKind, SiteReason } from './types';

export type NameKind = 'settlement' | 'kingdom' | 'province' | 'landmark' | 'culture' | 'stronghold';

export interface Language {
  seed: number;
  index: number;
  /** The language's name, e.g. "Valdic". */
  name: string;
  /** Its people / culture, e.g. "Valdi". */
  people: string;
  onsets: string[];
  /** Clusters allowed only at the start of a word. */
  clusters: string[];
  vowels: string[];
  codas: string[];
  /** 0..1 chance a syllable has an onset / a final coda. */
  pOnset: number;
  pCoda: number;
  morphemes: Record<SiteReason, string>;
  /** Fort / castle word. */
  fort: string;
  settlementSuffixes: string[];
  kingdomSuffixes: string[];
  provinceSuffixes: string[];
}

const ONSETS = ['b', 'c', 'd', 'f', 'g', 'h', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'v', 'w', 'z', 'th', 'sh', 'ch', 'y', 'j', 'q'];
const CLUSTERS = ['br', 'dr', 'gr', 'kr', 'tr', 'st', 'sk', 'fr', 'gl', 'bl', 'kh', 'vr', 'sv', 'thr', 'pr', 'gw'];
const VOWELS = ['a', 'e', 'i', 'o', 'u', 'ae', 'ia', 'ei', 'ou', 'y', 'oa', 'au', 'ai'];
const CODAS = ['n', 'r', 'l', 's', 'm', 'th', 'nd', 'rn', 'st', 'k', 'ld', 'x', 'sh', 'g', 'd', 't', 'rk', 'ng', 'll', 'rd'];
const ADJ_SUFFIX = ['ic', 'ish', 'an', 'ese', 'i', 'ari', 'en', 'ine'];
const PEOPLE_SUFFIX = ['i', 'ar', 'en', 'ans', 'iri', 'ok', 'ul', 'ae'];
const KINGDOM_SUFFIX = ['ia', 'and', 'or', 'mar', 'heim', 'oth', 'ara', 'esh', 'un', 'ir', 'ea', 'ost', 'avar', 'ion'];
const PROVINCE_SUFFIX = ['mark', 'dale', 'ath', 'ford', 'reach', 'wold', 'mere', 'march', 'vale', 'holt'];

export const SITE_REASONS: readonly SiteReason[] = ['harbour', 'river-mouth', 'confluence', 'ford', 'pass', 'mine', 'crossroads', 'holy', 'oasis', 'farmland', 'lake', 'hill'];

/** A tiny seeded stream (hash of a counter). */
class Stream {
  private a: number;
  private b: number;
  private i = 0;
  constructor(a: number, b: number) {
    this.a = a | 0;
    this.b = b | 0;
  }
  next(): number {
    return hash(this.a, this.b + Math.imul(++this.i, 0x9e3779b1), 0x7a11e5) / 4294967296;
  }
  int(n: number): number {
    return Math.min(n - 1, Math.floor(this.next() * n));
  }
  pick<T>(xs: readonly T[]): T {
    return xs[this.int(xs.length)];
  }
  /** k distinct items, in a seeded order. */
  some<T>(xs: readonly T[], k: number): T[] {
    const pool = xs.slice();
    const out: T[] = [];
    while (out.length < k && pool.length) out.push(pool.splice(this.int(pool.length), 1)[0]);
    return out;
  }
}

const cap = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);
const isVowel = (c: string): boolean => 'aeiouy'.includes(c);

/** Tidy a joined word: no tripled letters, no doubled vowels i / u / y, no 4-consonant runs. */
function tidy(s: string): string {
  let out = '';
  for (const ch of s) {
    const n = out.length;
    if (n >= 2 && out[n - 1] === ch && out[n - 2] === ch) continue;
    if (n >= 1 && out[n - 1] === ch && (ch === 'i' || ch === 'u' || ch === 'y' || ch === 'h' || ch === 'j' || ch === 'q' || ch === 'w')) continue;
    if (n >= 3 && !isVowel(ch) && !isVowel(out[n - 1]) && !isVowel(out[n - 2]) && !isVowel(out[n - 3])) continue;
    if (n >= 2 && isVowel(ch) && isVowel(out[n - 1]) && isVowel(out[n - 2])) continue;
    out += ch;
  }
  return out;
}

/** Join two parts: vowel-vowel drops the first's last vowel, a consonant pile gets a linking vowel. */
function join(a: string, b: string, link: string): string {
  if (!a) return b;
  if (!b) return a;
  const ea = a[a.length - 1];
  const sb = b[0];
  if (isVowel(ea) && isVowel(sb)) return a.slice(0, -1) + b;
  const tailC = a.length >= 2 && !isVowel(a[a.length - 1]) && !isVowel(a[a.length - 2]);
  const headC = b.length >= 2 && !isVowel(b[0]) && !isVowel(b[1]);
  if (!isVowel(ea) && !isVowel(sb) && (tailC || headC)) return a + link + b;
  return a + b;
}

function syllable(L: Pick<Language, 'onsets' | 'clusters' | 'vowels' | 'codas' | 'pOnset' | 'pCoda'>, r: Stream, first: boolean, last: boolean): string {
  let s = '';
  if (r.next() < L.pOnset) s += first && L.clusters.length && r.next() < 0.3 ? r.pick(L.clusters) : r.pick(L.onsets);
  s += r.pick(L.vowels);
  if (last ? r.next() < L.pCoda : r.next() < L.pCoda * 0.35) {
    const c = r.pick(L.codas);
    s += last ? c : c[0];
  }
  return s;
}

function word(L: Pick<Language, 'onsets' | 'clusters' | 'vowels' | 'codas' | 'pOnset' | 'pCoda'>, r: Stream, syl: number): string {
  let w = '';
  for (let k = 0; k < syl; k++) {
    const s = syllable(L, r, k === 0, k === syl - 1);
    w = w ? join(w, s, L.vowels[0][0]) : s;
  }
  return tidy(w);
}

const SALT: Record<NameKind, number> = { settlement: 11, kingdom: 23, province: 37, landmark: 41, culture: 53, stronghold: 67 };

/** Language `index` of a run seeded `seed`. */
export function languageFor(seed: number, index: number): Language {
  const r = new Stream(hash(seed, index, 0x1a96), 0x4c41);
  const vowels = ['a', ...r.some(VOWELS.slice(1), 3 + r.int(3))];
  const base = {
    onsets: r.some(ONSETS, 8 + r.int(6)),
    clusters: r.some(CLUSTERS, r.int(5)),
    vowels,
    codas: r.some(CODAS, 3 + r.int(5)),
    pOnset: 0.75 + r.next() * 0.2,
    pCoda: 0.3 + r.next() * 0.45,
  };
  const morphemes = {} as Record<SiteReason, string>;
  const used = new Set<string>();
  for (const reason of SITE_REASONS) {
    let m = '';
    for (let t = 0; t < 12 && (!m || used.has(m)); t++) {
      const sr = new Stream(hash(seed, index, 0x30 + t), SITE_REASONS.indexOf(reason));
      m = tidy(syllable({ ...base, pCoda: Math.max(0.6, base.pCoda) }, sr, false, true));
    }
    used.add(m);
    morphemes[reason] = m;
  }
  let fort = '';
  for (let t = 0; t < 12 && (!fort || used.has(fort)); t++) fort = tidy(syllable({ ...base, pCoda: 0.9 }, new Stream(hash(seed, index, 0x50 + t), 99), false, true));
  const lang: Language = {
    seed,
    index,
    name: '',
    people: '',
    ...base,
    morphemes,
    fort,
    settlementSuffixes: [0, 1, 2].map((k) => tidy(syllable({ ...base, pCoda: 0.7 }, new Stream(hash(seed, index, 0x70 + k), 7), false, true))),
    kingdomSuffixes: r.some(KINGDOM_SUFFIX, 3),
    provinceSuffixes: r.some(PROVINCE_SUFFIX, 2),
  };
  const root = word(lang, r, 1 + r.int(2)).replace(/[aeiouy]+$/, '') || word(lang, r, 2);
  lang.name = cap(tidy(join(root, r.pick(ADJ_SUFFIX), 'a')));
  lang.people = cap(tidy(join(root, r.pick(PEOPLE_SUFFIX), 'a')));
  return lang;
}

/** A root of 1-3 syllables that reads well (2..9 letters). */
function root(lang: Language, r: Stream, minSyl: number, maxSyl: number): string {
  let w = '';
  for (let t = 0; t < 6; t++) {
    w = word(lang, r, minSyl + r.int(maxSyl - minSyl + 1));
    if (w.length >= 3 && w.length <= 9) break;
  }
  return w;
}

const LANDMARK_ADJ = ['Ashen', 'Sundered', 'Hollow', 'Silent', 'Black', 'Grey', 'Weeping', 'Broken', 'Gilded', 'Pale', 'Crimson', 'Drowned', 'Iron', 'Moonlit', 'Old', 'Whispering', 'Shattered', 'Bleak', 'Sunken', 'Thorned'];
const LANDMARK_NOUN = ['Spire', 'Barrow', 'Stones', 'Hollow', 'Cairn', 'Henge', 'Pillar', 'Maw', 'Crown', 'Throne'];

/** Kind-specific landmark nouns (landmarkName). */
const KIND_NOUNS: Record<LandmarkKind, string[]> = {
  lair: ['Spire', 'Maw', 'Lair', 'Roost', 'Den', 'Crag'],
  mine: ['Delve', 'Mine', 'Diggings', 'Deeps', 'Shafts'],
  ruins: ['Ruins', 'Fallen Halls', 'Broken Keep', 'Old City', 'Barrow'],
  grove: ['Grove', 'Wood', 'Glade', 'Thicket', 'Bower'],
  lighthouse: ['Light', 'Beacon', 'Lamp', 'Lantern'],
  battlefield: ['Field', 'Fields', 'Bones', 'Last Stand', 'Graves'],
  holy: ['Shrine', 'Sanctum', 'Spring', 'Stones', 'Font', 'Chapel'],
  portal: ['Gate', 'Door', 'Arch', 'Threshold', 'Ring'],
  camp: ['Camp', 'Hideout', 'Den', 'Lair', 'Stockade'],
  tower: ['Tower', 'Spire', 'Watch', 'Eyrie', 'Needle'],
};

/** A descriptive landmark name of a given kind: "The Ashen Spire", "Barrow of Kelvor", "Kelvor's Delve". */
export function landmarkName(lang: Language, kind: LandmarkKind, seed: number): string {
  const r = new Stream(hash(lang.seed, lang.index, SALT.landmark), seed);
  const noun = r.pick(KIND_NOUNS[kind]);
  const form = r.int(3);
  if (form === 0 && !noun.includes(' ')) return `The ${r.pick(LANDMARK_ADJ)} ${noun}`;
  const n = cap(root(lang, r, 2, 2));
  if (form !== 2) return `${noun} of ${n}`;
  return `${n}'s ${noun}`;
}

/** A name in `lang`. Pure: the same (lang, kind, seed, reason) always gives the same name; callers
 * re-roll the seed on a clash. */
export function makeName(lang: Language, kind: NameKind, seed: number, reason?: SiteReason): string {
  const r = new Stream(hash(lang.seed, lang.index, SALT[kind]), seed);
  const link = lang.vowels[0][0];
  switch (kind) {
    case 'settlement': {
      const p = r.next();
      if (reason && reason !== 'farmland' && p < 0.45) return cap(tidy(join(root(lang, r, 1, 2), lang.morphemes[reason], link)));
      if (p < 0.72) return cap(tidy(join(root(lang, r, 1, 2), r.pick(lang.settlementSuffixes), link)));
      return cap(root(lang, r, 2, 3));
    }
    case 'kingdom': {
      const p = r.next();
      const base = cap(root(lang, r, 2, 2));
      if (p < 0.35) return cap(tidy(join(base.toLowerCase(), r.pick(lang.kingdomSuffixes), link)));
      if (p < 0.55) return `Kingdom of ${base}`;
      if (p < 0.63) return `Principality of ${base}`;
      if (p < 0.7) return `${base} Realm`;
      if (p < 0.78) return `Grand Duchy of ${base}`;
      return cap(root(lang, r, 3, 3));
    }
    case 'province': {
      if (r.next() < 0.5) return cap(root(lang, r, 1, 2)) + r.pick(lang.provinceSuffixes);
      return cap(root(lang, r, 2, 3));
    }
    case 'culture':
      return lang.people;
    case 'stronghold':
      return cap(tidy(join(root(lang, r, 1, 1), lang.fort, link)));
    case 'landmark': {
      if (r.next() < 0.5) return `The ${r.pick(LANDMARK_ADJ)} ${r.pick(LANDMARK_NOUN)}`;
      return `${r.pick(LANDMARK_NOUN)} of ${cap(root(lang, r, 2, 2))}`;
    }
  }
}

/** Re-roll until the name is new to `used` (then remember it). */
export function uniqueName(used: Set<string>, make: (attempt: number) => string): string {
  let n = '';
  for (let a = 0; a < 24; a++) {
    n = make(a);
    if (n && !used.has(n)) {
      used.add(n);
      return n;
    }
  }
  const romans = ['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
  for (const rn of romans) {
    const m = `${n} ${rn}`;
    if (!used.has(m)) {
      used.add(m);
      return m;
    }
  }
  let k = 11;
  while (used.has(`${n} ${k}`)) k++;
  used.add(`${n} ${k}`);
  return `${n} ${k}`;
}
