/** Plan 12 S12: the city generator's names - original fantasy-English word lists, chosen by integer
 * hash (never Math.random). One `NameBag` per city keeps every name unique within it where the lists
 * allow; when a list runs out it composes a new one ("Upper Saltwharf") rather than repeating. */
import { hash3 } from '../../atlas/childDetail';
import type { CitySite, DistrictKind, LandmarkKind } from './types';

const DISTRICTS: Record<DistrictKind, readonly string[]> = {
  market: ['Old Market', 'Corn Market', 'Haymarket', 'Market Cross', 'Cheapside', 'The Shambles', 'Butter Cross', 'Wool Market', 'Fishmarket', 'Chapmans Square'],
  temple: ['Temple Hill', 'Chantry Close', "Saints' Quarter", 'Bellwether Close', 'Lantern Hill', 'Abbey Green', "Pilgrims' Rest", 'Minster Yard', 'Candlewick', 'Holy Mount'],
  noble: ['High Terrace', 'Kingsgarden', 'Silverhill', 'The Crescent', 'Lordsmeadow', 'Gilded Row', 'Swanmere', 'Rosecourt', 'Velvet Hill', 'Peerless Walk'],
  docks: ['Saltwharf', 'Ropewalk', 'Anchorage', 'Tidegate', 'Gullquay', "Netmakers' Quay", 'Barrelhythe', 'Tarside', 'Keelhaven', 'Brinestead'],
  craft: ["Tanners' Row", "Smiths' Quarter", "Weavers' Yard", "Dyers' Lane", "Coopers' End", "Potters' Field", "Masons' Corner", 'Hammerside', "Chandlers' Close", 'Forgewell'],
  slums: ['The Warrens', 'Ratcatch', 'Mudside', 'Cinderend', 'Gallows End', 'The Sinks', 'Lowditch', 'Crookback', 'Rookery', 'Ragpickers'],
  residential: [
    'Eastbank', 'Millbrook', 'Greenway', 'Elmstead', 'Westfold', 'Barley Hill', 'Applecross', 'Larkspur', 'Thornfield', 'Highcross',
    'Ashby', 'Fernhill', 'Oakhurst', 'Brookside', 'Wrenfield', 'Hollins', 'Cobble Hill', 'Nettlebed', 'Primrose', 'Willowmere',
    'Dovecote', 'Hartwell', 'Bramblegate', 'Sallowfield', 'Kettleby', 'Redbrick', 'Juniper', 'Copperhill', 'Linden', 'Foxholes',
  ],
  castle: ['Castle Ward', 'The Keep', 'Crownhold', 'Old Bailey', 'The Citadel', 'Kingsmote'],
  outside: ['Outfields', 'The Furlongs', 'Hedgeside', 'The Commons', 'Long Acre', 'Meadowend', 'Sheepwash', 'Barrowfield'],
};
const PREFIX = ['Upper', 'Lower', 'Old', 'New', 'Little', 'Great', 'North', 'South', 'East', 'West', 'Far', 'Inner'];

const MAIN_STREETS = ['High Street', 'Kingsway', 'Queensway', 'Broad Street', 'Long Street', 'Market Way', 'Bridge Street', 'Castle Street', 'Abbey Road', 'Watling Way'];
const STREET_BASES = ['Mill', 'King', 'Queen', 'Bridge', 'Church', 'Abbey', 'Market', 'Castle', 'Wool', 'Salt', 'Silver', 'Barrow', 'Bell', 'Lantern', 'Rope', 'Water', 'Hill', 'Wall', 'Well', 'Cross', 'Swan', 'Hart', 'Raven', 'Elm', 'Hay', 'Cheap', 'Pudding', 'Friar'];
const STREET_SUFFIX = ['Street', 'Lane', 'Way', 'Row', 'Road', 'Walk', 'Hill', 'Gate'];
const TRADES = ['Chandlers', 'Coopers', 'Tanners', 'Weavers', 'Fishers', 'Bakers', 'Smiths', 'Masons', 'Drapers', 'Glovers', 'Cutlers', 'Saddlers', 'Vintners', 'Fletchers'];

const INN_ADJ = ['Gilded', 'Prancing', 'Drunken', 'Sleeping', 'Rusty', 'Silver', 'Laughing', 'Crooked', 'Golden', 'Wandering', 'Blind', 'Jolly', 'Black', 'Red', 'Green', 'Merry', 'Salty', 'Hungry', 'Painted', 'Lucky'];
const INN_NOUN = ['Stag', 'Pony', 'Goose', 'Griffin', 'Anchor', 'Lantern', 'Barrel', 'Boar', 'Dragon', 'Fiddler', 'Mermaid', 'Owl', 'Kettle', 'Crown', 'Hound', 'Harp', 'Wyvern', 'Tankard', 'Rose', 'Badger'];
const DEITY = ['the Dawn', 'the Morning Star', 'the Silver Flame', 'the Harvest', 'the Seven Lights', 'the Patient Sea', 'the Hearth', 'the Watchful Eye', 'the Lady of Wells', 'the Iron Saint'];
const SAINTS = ['Aldric', 'Brenna', 'Corwin', 'Edda', 'Hal', 'Isolde', 'Merrin', 'Osric', 'Wenna', 'Tobin', 'Agnes', 'Cuthred'];
const FOLK = ['Hesk', 'Marla', 'Old Tom', 'Bram', 'Ysolde', 'Garrick', 'Nell', 'Fenwick', 'Dorcas', 'Pip', 'Alder', 'Mother Rook', 'Jory', 'Wat'];
const SURNAMES = ['Ashcombe', 'Blackmoor', 'Carrow', 'Dunmere', 'Everleigh', 'Fairfax', 'Greaves', 'Harrowgate', 'Ivers', 'Kestrel', 'Lockwood', 'Marchbank', 'Northcote', 'Pellham', 'Ravensworth', 'Stroud', 'Thorne', 'Vane', 'Whitlock', 'Yarrow'];
const GATE_ALT = ["King's Gate", 'Lion Gate', 'Old Gate', 'Bell Gate', 'Moor Gate', 'Hay Gate', "Bishop's Gate", 'Raven Gate', 'Iron Gate', 'Market Gate'];

const CITY_A = ['Ash', 'Bram', 'Cold', 'Elder', 'Fair', 'Glen', 'Hal', 'Iron', 'King', 'Lark', 'Mar', 'North', 'Oak', 'Raven', 'Salt', 'Thorn', 'Wick', 'Wolf', 'Stone', 'Red', 'Elm', 'Bar', 'Dun', 'Ever', 'Hollin', 'Ketter'];
const CITY_B_ANY = ['wick', 'bury', 'ham', 'stead', 'minster', 'by', 'field', 'gate', 'well', 'moor', 'cester', 'dale', 'thorpe', 'ton'];
const CITY_B_WATER: Partial<Record<CitySite, readonly string[]>> = {
  river: ['ford', 'bridge', 'mouth', 'wick', 'brook'],
  coast: ['port', 'haven', 'mouth', 'sea', 'holm'],
  lake: ['mere', 'water', 'holm', 'wick'],
  hilltop: ['hill', 'crag', 'down', 'burgh'],
  cliffside: ['cliff', 'crag', 'scar', 'edge'],
};

/** 0..1 from an integer key, the city's seed and a salt. */
const u = (key: number, seed: number, salt: number) => hash3(key, salt, seed) / 4294967296;
const at = <T>(list: readonly T[], key: number, seed: number, salt: number): T => list[Math.floor(u(key, seed, salt) * list.length) % list.length];

export class NameBag {
  private readonly used = new Set<string>();
  private readonly seed: number;
  constructor(seed: number) {
    this.seed = seed;
  }

  /** The first unused entry, starting at a hashed position; composes when the list is spent. */
  pick(list: readonly string[], key: number, salt: number): string {
    const n = list.length;
    const start = Math.floor(u(key, this.seed, salt) * n) % n;
    for (let i = 0; i < n; i++) {
      const s = list[(start + i) % n];
      if (!this.used.has(s)) return this.take(s);
    }
    for (let i = 0; i < PREFIX.length * n; i++) {
      const s = `${PREFIX[(Math.floor(u(key + i, this.seed, salt + 7) * PREFIX.length) + i) % PREFIX.length]} ${list[(start + i) % n]}`;
      if (!this.used.has(s)) return this.take(s);
    }
    return this.numbered(list[start]);
  }

  /** Builds names from a maker until one is unused (a few tries), else numbers it. */
  make(maker: (k: number) => string, key: number): string {
    for (let i = 0; i < 24; i++) {
      const s = maker(key * 31 + i);
      if (!this.used.has(s)) return this.take(s);
    }
    return this.numbered(maker(key));
  }

  take(s: string): string {
    this.used.add(s);
    return s;
  }

  private numbered(base: string): string {
    for (let i = 2; ; i++) {
      const s = `${base} ${i}`;
      if (!this.used.has(s)) return this.take(s);
    }
  }

  districtName(kind: DistrictKind, key: number): string {
    return this.pick(DISTRICTS[kind], key, 0x0d15 + kind.length);
  }

  mainStreetName(key: number): string {
    return this.pick(MAIN_STREETS, key, 0x5713);
  }

  streetName(key: number): string {
    const s = this.seed;
    return this.make((k) => (u(k, s, 0x5a) < 0.3 ? `${at(TRADES, k, s, 0x5b)}' ${at(['Street', 'Lane', 'Row'], k, s, 0x5c)}` : `${at(STREET_BASES, k, s, 0x5d)} ${at(STREET_SUFFIX, k, s, 0x5e)}`), key);
  }

  /** "East Gate"; a direction already used falls back to river / sea / the alternates. */
  gateName(bearingDeg: number, key: number, water: 'river' | 'sea' | null, gate: boolean): string {
    const dirs = ['North', 'North-east', 'East', 'South-east', 'South', 'South-west', 'West', 'North-west'];
    const dir = dirs[Math.round((((bearingDeg % 360) + 360) % 360) / 45) % 8];
    const word = gate ? 'Gate' : 'Road';
    const tries = [water === 'river' ? `River ${word}` : water === 'sea' ? (gate ? 'Sea Gate' : 'Shore Road') : '', `${dir} ${word}`].filter(Boolean);
    for (const t of tries) if (!this.used.has(t)) return this.take(t);
    return gate ? this.pick(GATE_ALT, key, 0x6a7e) : this.pick(MAIN_STREETS.map((m) => m.replace('Street', 'Road')), key, 0x6a7f);
  }

  landmarkName(kind: LandmarkKind, key: number, ctx: { gate?: string; district?: string } = {}): string {
    const s = this.seed;
    const folk = (k: number) => at(FOLK, k, s, 0x71);
    const sur = (k: number) => at(SURNAMES, k, s, 0x72);
    const makers: Record<LandmarkKind, (k: number) => string> = {
      inn: (k) => `The ${at(INN_ADJ, k, s, 0x73)} ${at(INN_NOUN, k, s, 0x74)}`,
      tavern: (k) => (u(k, s, 0x75) < 0.5 ? `The ${at(INN_NOUN, k, s, 0x76)} and ${at(INN_NOUN, k, s, 0x77)}` : `The ${at(INN_ADJ, k, s, 0x78)} ${at(INN_NOUN, k, s, 0x79)}`),
      shrine: (k) => `Shrine of St. ${at(SAINTS, k, s, 0x7a)}`,
      temple: (k) => `Temple of ${at(DEITY, k, s, 0x7b)}`,
      guildhall: (k) => (u(k, s, 0x7c) < 0.75 ? `${at(TRADES, k, s, 0x7d)}' Guildhall` : 'Hall of the Merchant Adventurers'),
      smithy: (k) => `${folk(k)}'s Forge`,
      fence: (k) => (u(k, s, 0x7e) < 0.6 ? `${folk(k)}'s Curios` : 'The Back Door Pawn'),
      'thieves-den': (k) => at(['The Undercroft', "The Rat's Nest", 'The Velvet Glove', 'The Quiet Cellar', 'The Lantern Below', 'The Empty Purse'], k, s, 0x7f),
      'haunted-house': (k) => (u(k, s, 0x80) < 0.5 ? `${sur(k)} House` : `the Old ${sur(k)} Place`),
      alchemist: (k) => (u(k, s, 0x81) < 0.5 ? `${folk(k)}'s Tinctures` : `The ${at(['Green', 'Cracked', 'Smoking', 'Blue'], k, s, 0x82)} Alembic`),
      bathhouse: (k) => `The ${at(['Copper', 'Marble', 'Steam', 'Eel', 'Old', 'Hot Spring', 'Lily'], k, s, 0x83)} Baths`,
      stables: (k) => `${folk(k)}'s Livery Stables`,
      library: (k) => (u(k, s, 0x84) < 0.5 ? `The ${at(['Chained', 'Lantern', 'Old', 'Silent', 'Brass'], k, s, 0x85)} Library` : `The Archive of ${at(DEITY, k, s, 0x86).replace(/^the /, '')}`),
      barracks: (k) => (ctx.gate && u(k, s, 0x87) < 0.6 ? `The ${ctx.gate} Barracks` : at(['The Watch House', 'The Guard Hall', 'The Garrison', 'The Old Armoury'], k, s, 0x88)),
      manor: (k) => (u(k, s, 0x89) < 0.5 ? `${sur(k)} Manor` : `${sur(k)} House`),
      warehouse: (k) => (u(k, s, 0x8a) < 0.6 ? `${sur(k)} & Sons Warehouse` : at(['The Salt Store', 'The Wool Store', 'The Customs House', 'The Grain Store'], k, s, 0x8b)),
      lighthouse: (k) => `The ${at(['Gull', "Saint Edda's", 'Beacon Rock', 'Harbour', 'Long Point'], k, s, 0x8c)} Light`,
      graveyard: (k) => `${at(['Ashgrove', 'Old Yew', "Saint Osric's", 'Quietwater', 'Ravenhill', 'Hollowell'], k, s, 0x8d)} Cemetery`,
    };
    return this.make(makers[kind], key);
  }
}

/** A settlement name for when the DM left it blank; the site leans the ending (a river town is
 * more often a -ford or -bridge). */
export function cityName(seed: number, site: CitySite): string {
  const water = CITY_B_WATER[site];
  const ends = water && u(1, seed, 0xc17) < 0.6 ? water : CITY_B_ANY;
  const a = at(CITY_A, 2, seed, 0xc18);
  const b = at(ends, 3, seed, 0xc19);
  return a + b;
}
