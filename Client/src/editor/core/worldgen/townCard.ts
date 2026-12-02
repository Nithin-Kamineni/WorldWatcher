/** Plan 12 S7: the town card's data (contract `townCardTypes.ts`) - every fact the generator knows
 * about a settlement pin, read from `doc.people` (record v2, `people/societyRecord.ts`), with the
 * DM's overrides (`edits`) on top, plus what lies nearby and the `env:` tags for "Roll encounter
 * here". `setTownFact` writes an override as ONE undo step.
 *
 * Pure apart from the Editor it is handed (no React, no fetch). */
import type { Editor } from '../Editor';
import type { PinItem } from '../document/pins';
import { normalizeFeatureNames } from '../document/featureNames';
import { goodName, peopleKmPerPx, peopleRecordOf, RUIN_TEXT, roughYears, SETTLEMENT_PIN_TIER } from './applyPeople';
import { BIOMES, type BiomeId } from './biomes';
import { GOOD_INFO } from './people/society';
import type { PeopleRecordV2, PeopleSettlementEntry } from './people/societyRecord';
import type { SiteReason } from './people/types';
import { TOWN_FACT_KEYS, type NearbyPlace, type TownCardData, type TownFact, type TownFactKey } from './townCardTypes';

const FACT_LABELS: Record<TownFactKey, string> = {
  people: 'People',
  why: 'Why here',
  export: 'Main export',
  imports: 'Imports',
  faith: 'Faith',
  trade: 'Trade',
  demographics: 'Demographics',
};

/** Pin tier words (2 capital .. 5 village). */
const TIER_WORDS: Record<number, string> = { 1: 'legendary', 2: 'major', 3: 'notable', 4: 'minor', 5: 'local' };

const fmt = (n: number) => n.toLocaleString('en-US');
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** 4,200 / 38,000 / 1.2 million - rounded to two significant figures, never ≈. */
export function roundedPopulation(n: number): string {
  if (n >= 1e6) return `${Math.round(n / 1e5) / 10} million`;
  if (n < 100) return fmt(Math.max(0, Math.round(n)));
  const mag = 10 ** (Math.floor(Math.log10(n)) - 1);
  return fmt(Math.round(n / mag) * mag);
}

const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;

/** The name of the recorded river nearest (x, y) within `maxPx`, when it has one (R9). */
function riverNameNear(editor: Editor, x: number, y: number, maxPx: number): string | null {
  const names = normalizeFeatureNames(editor.doc.featureNames);
  if (!names) return null;
  let best: string | null = null;
  let bestD = maxPx * maxPx;
  for (const r of editor.doc.rivers ?? []) {
    const n = names[r.id];
    if (!n) continue;
    for (let i = 0; i + 1 < r.points.length; i += 2) {
      const d = (r.points[i] - x) ** 2 + (r.points[i + 1] - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = n.name;
      }
    }
  }
  return best;
}

/** "Why here" as a sentence: "Where the Sallow meets the sea", "A harbour on the coast". */
export function whyHereSentence(reason: SiteReason, port: boolean, river: string | null): string {
  const on = river ? ` on the ${river}` : '';
  let s: string;
  switch (reason) {
    case 'harbour':
      s = 'A sheltered harbour on the coast';
      break;
    case 'river-mouth':
      s = river ? `Where the ${river} meets the sea` : 'Where a river meets the sea';
      break;
    case 'confluence':
      s = river ? `Where another river joins the ${river}` : 'Where two rivers meet';
      break;
    case 'ford':
      s = `The ford${on || ' on the river'}`;
      break;
    case 'pass':
      s = 'Guards the road through a mountain pass';
      break;
    case 'mine':
      s = 'Built on the mines in the hills';
      break;
    case 'crossroads':
      s = 'Where the main roads cross';
      break;
    case 'holy':
      s = 'Grew up around a holy site';
      break;
    case 'oasis':
      s = 'Water in the desert - an oasis';
      break;
    case 'farmland':
      s = river ? `Rich farmland${on}` : 'Rich farmland all around';
      break;
    case 'lake':
      s = 'On the shore of a lake';
      break;
    case 'hill':
      s = 'A defensible hilltop';
      break;
    default:
      s = cap(String(reason));
  }
  if (port && reason !== 'harbour' && reason !== 'river-mouth') s += ', and a port';
  return s;
}

/** Wrap-aware distance in image px (globes wrap east-west). */
function distPx(editor: Editor, ax: number, ay: number, bx: number, by: number): number {
  const w = editor.doc.canvas.width;
  let dx = Math.abs(ax - bx);
  if (editor.doc.canvas.projection === 'equirect') dx = Math.min(dx, w - dx);
  return Math.hypot(dx, ay - by);
}

function generatedFacts(editor: Editor, rec: PeopleRecordV2, s: PeopleSettlementEntry, pin: PinItem): Record<TownFactKey, string> & { rarity?: 1 | 2 | 3; faithNote?: string } {
  const lang = s.culture >= 0 ? (rec.cultures[s.culture]?.language ?? '') : '';
  const people = s.population > 0 ? `${roundedPopulation(s.population)}${lang ? ` · mostly ${lang}` : ''}` : lang ? `Mostly ${lang}` : '';
  const kmPerPx = peopleKmPerPx(editor);
  const riverPx = kmPerPx ? 15 / kmPerPx : Math.max(editor.doc.canvas.width, editor.doc.canvas.height) * 0.02;
  const river = s.reason === 'river-mouth' || s.reason === 'confluence' || s.reason === 'ford' || s.reason === 'farmland' ? riverNameNear(editor, pin.x, pin.y, riverPx) : null;
  const why = whyHereSentence(s.reason, s.port, river);
  const exportText = s.export ? goodName(s.export) : '';
  const imports = (s.imports ?? []).map((g, i) => (i === 0 ? goodName(g) : goodName(g).toLowerCase())).join(', ');
  const faith = s.faith !== undefined && s.faith >= 0 ? (rec.religions[s.faith]?.name ?? '') : '';
  let faithNote: string | undefined;
  if (s.heresy !== undefined && s.heresy >= 0 && rec.heresies[s.heresy]) faithNote = `Heresy: ${rec.heresies[s.heresy].name}`;
  else {
    const front = rec.fronts.find((f) => f.pinId === s.pinId && rec.religions[f.religion]);
    if (front) faithNote = `Missionaries of ${rec.religions[front.religion].name} are winning converts`;
  }
  const trade = (s.trade ?? [])
    .slice(0, 2)
    .map((t) => {
      const what = goodName(t.good);
      const other = t.withName || 'a neighbour';
      return `${what} ${t.dir === 'out' ? 'to' : 'from'} ${other}, ${plural(t.days, 'day')} by ${t.by}`;
    })
    .join('; ');
  const d = s.demographics;
  const demographics = d ? [plural(d.soldiers, 'soldier'), plural(d.inns, 'inn'), plural(d.temples, 'temple'), `${plural(d.casters, 'caster')} for hire`].join(' · ') : '';
  const rarity = s.export ? GOOD_INFO[s.export]?.rarity : undefined;
  return { people, why, export: exportText, imports, faith, trade, demographics, ...(rarity ? { rarity } : {}), ...(faithNote ? { faithNote } : {}) };
}

/** The town card for a generated settlement pin, or null (not a settlement pin / no record). */
export function townCardFor(editor: Editor, pinId: string): TownCardData | null {
  const rec = peopleRecordOf(editor);
  if (!rec) return null;
  const s = rec.settlements.find((e) => e.pinId === pinId);
  const pin = editor.doc.pins.find((p) => p.id === pinId);
  if (!s || !pin) return null;

  const gen = generatedFacts(editor, rec, s, pin);
  const facts: TownFact[] = TOWN_FACT_KEYS.map((key) => {
    const generated = gen[key];
    const edit = s.edits?.[key];
    const f: TownFact = { key, label: FACT_LABELS[key], value: edit ?? generated, generated, edited: edit !== undefined };
    if (key === 'export' && gen.rarity && edit === undefined) f.rarity = gen.rarity;
    if (key === 'faith' && gen.faithNote && edit === undefined) f.note = gen.faithNote;
    return f;
  });

  const kingdom = s.kingdom >= 0 ? rec.kingdoms[s.kingdom] : undefined;
  const realmName = kingdom?.name ?? '';
  const province = kingdom && s.province >= 0 ? (kingdom.provinces[s.province]?.name ?? '') : '';
  const where = province && province !== realmName ? `${province}, ${realmName}` : realmName;
  const tier = pin.tier ?? SETTLEMENT_PIN_TIER[s.tier];

  return {
    pinId,
    name: s.name,
    tier: s.tier,
    kindLabel: cap(s.tier),
    where,
    tierLabel: `Tier ${tier} · ${TIER_WORDS[tier] ?? 'local'}`,
    arms: s.arms ?? null,
    realmArms: kingdom?.arms ?? null,
    realmName,
    facts,
    nearby: nearbyPlaces(editor, rec, s, pin),
    env: envTags(s),
    x: pin.x,
    y: pin.y,
  };
}

/** How far "nearby" reaches: about three days on foot (90 km); without km, 8% of the long edge. */
function nearbyReachPx(editor: Editor): number {
  const k = peopleKmPerPx(editor);
  return k ? 90 / k : Math.max(editor.doc.canvas.width, editor.doc.canvas.height) * 0.08;
}

function distanceText(editor: Editor, px: number): string {
  const k = peopleKmPerPx(editor);
  if (!k) return 'near';
  const km = px * k;
  return `${km < 10 ? Math.max(1, Math.round(km)) : Math.round(km / 5) * 5} km`;
}

/** Up to 5 places nearest first; the export's source always among them. */
function nearbyPlaces(editor: Editor, rec: PeopleRecordV2, s: PeopleSettlementEntry, pin: PinItem): NearbyPlace[] {
  const pins = new Map(editor.doc.pins.map((p) => [p.id, p]));
  const reach = nearbyReachPx(editor);
  const cands: Array<NearbyPlace & { d: number }> = [];
  const add = (p: PinItem | undefined, place: Omit<NearbyPlace, 'x' | 'y' | 'detail'>, detail: string) => {
    if (!p) return;
    const d = distPx(editor, pin.x, pin.y, p.x, p.y);
    if (d > reach) return;
    cands.push({ ...place, detail: `${distanceText(editor, d)}${detail ? ` · ${detail}` : ''}`, x: p.x, y: p.y, d });
  };
  for (const r of rec.ruins) add(pins.get(r.pinId), { kind: 'ruin', letter: 'R', name: r.name, pinId: r.pinId }, RUIN_TEXT[r.reason] ? `abandoned ~${fmt(roughYears(r.yearsAgo))} years ago` : '');
  for (const l of rec.lairs) add(pins.get(l.pinId), { kind: 'lair', letter: 'L', name: l.name, pinId: l.pinId, ...(l.creatureId ? { creatureId: l.creatureId } : {}) }, [l.creatureName, l.terrain].filter(Boolean).join(', '));
  for (const m of rec.landmarks) add(pins.get(m.pinId), { kind: 'landmark', letter: '★', name: m.name, pinId: m.pinId }, `tier ${m.tier}`);
  for (const h of rec.strongholds) add(pins.get(h.pinId), { kind: 'stronghold', letter: 'S', name: h.name, pinId: h.pinId }, h.kind);
  cands.sort((a, b) => a.d - b.d);
  const out: Array<NearbyPlace & { d: number }> = [];
  if (s.exportSource) {
    const d = distPx(editor, pin.x, pin.y, s.exportSource.x, s.exportSource.y);
    out.push({ kind: 'source', letter: 'M', name: s.exportSource.what, detail: 'source of the export', x: s.exportSource.x, y: s.exportSource.y, d });
  }
  for (const c of cands) {
    if (out.length >= 5) break;
    out.push(c);
  }
  return out.sort((a, b) => a.d - b.d).map(({ d: _d, ...p }) => p);
}

/** `env:` tags at the town: its biome's, plus coast for ports and mountain for passes. */
function envTags(s: PeopleSettlementEntry): string[] {
  const tags = new Set<string>();
  const b = s.biome && s.biome in BIOMES ? BIOMES[s.biome as BiomeId] : null;
  if (b) for (const t of b.env) tags.add(t);
  if (s.port || s.reason === 'harbour' || s.reason === 'river-mouth') tags.add('env:coast');
  if (s.reason === 'pass') tags.add('env:mountain');
  if (s.tier === 'capital' || s.tier === 'city') tags.add('env:urban');
  return [...tags];
}

/** Override one fact of a settlement's card (null = back to the generated value): ONE undo step
 * "Edit town". Resolves false when the pin is not a generated settlement or nothing changed. */
export async function setTownFact(editor: Editor, pinId: string, key: TownFactKey, value: string | null): Promise<boolean> {
  if (!TOWN_FACT_KEYS.includes(key)) return false;
  const rec = peopleRecordOf(editor);
  if (!rec) return false;
  const i = rec.settlements.findIndex((e) => e.pinId === pinId);
  if (i < 0) return false;
  const cur = rec.settlements[i];
  const edits = { ...(cur.edits ?? {}) };
  const text = value === null ? null : value.trim().slice(0, 500);
  if (text === null) {
    if (edits[key] === undefined) return false;
    delete edits[key];
  } else {
    if (edits[key] === text) return false;
    edits[key] = text;
  }
  const next: PeopleSettlementEntry = { ...cur };
  if (Object.keys(edits).length) next.edits = edits;
  else delete next.edits;
  const settlements = rec.settlements.slice();
  settlements[i] = next;
  await editor.patch('Edit town', [{ path: ['people'], value: { ...rec, settlements } }]);
  return true;
}
