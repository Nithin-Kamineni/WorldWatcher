/** Plan 12 S8: `doc.magic` - what the Magic stage made, keyed by DOCUMENT ids (the geometry lives in
 * the pins / paths / regions / shapes / labels it wrote; this is the facts behind them: why each
 * nexus, zone and island is where it is). GM content - the player filter drops it whole. Written with
 * `editor.patch(['magic'])` inside the "Weave magic" step. Normalising never throws; junk is dropped. */
import { normalizeMagicSettings } from './settings';
import { FAULT_KINDS, NEXUS_KINDS, PLANES, ZONE_KINDS, ZONE_REASONS, type FaultKind, type MagicSettings, type NexusKind, type Plane, type ZoneKind, type ZoneReason } from './types';

export const MAGIC_VERSION = 1;

export interface MagicNexusEntry {
  pinId: string;
  name: string;
  kind: NexusKind;
  degree: number;
  power: number;
  fault: FaultKind;
  onLand: boolean;
  why: string;
}

export interface MagicLineEntry {
  /** A globe line split at the date line has two paths. */
  pathIds: string[];
  name: string;
  fromPinId: string;
  toPinId: string;
  power: number;
  onFault: number;
}

export interface MagicZoneEntry {
  regionId: string;
  name: string;
  kind: ZoneKind;
  plane?: Plane;
  reason: ZoneReason;
  why: string;
  nexusPinId?: string;
}

export interface MagicIslandEntry {
  shapeId: string;
  labelId?: string;
  name: string;
  altitudeM: number;
  motion: 'anchored' | 'drifting';
  heldBy: 'nexus' | 'ley-line' | 'lodestone';
  over: 'land' | 'sea';
  why: string;
  nexusPinId?: string;
}

export interface MagicRecord {
  version: number;
  settings: MagicSettings;
  generatedAt: string;
  nexuses: MagicNexusEntry[];
  leyLines: MagicLineEntry[];
  zones: MagicZoneEntry[];
  islands: MagicIslandEntry[];
}

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const pick = <T extends string>(v: unknown, list: readonly T[], d: T): T => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : d);
const arr = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : []);

export function normalizeMagicRecord(raw: unknown): MagicRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!r.settings || typeof r.settings !== 'object') return null;
  return {
    version: num(r.version, MAGIC_VERSION),
    settings: normalizeMagicSettings(r.settings as Partial<MagicSettings>),
    generatedAt: str(r.generatedAt),
    nexuses: arr(r.nexuses)
      .filter((n) => typeof n.pinId === 'string' && n.pinId)
      .map((n) => ({
        pinId: n.pinId as string,
        name: str(n.name),
        kind: pick(n.kind, NEXUS_KINDS, 'circle'),
        degree: Math.max(0, Math.round(num(n.degree))),
        power: Math.min(3, Math.max(1, Math.round(num(n.power, 1)))),
        fault: pick(n.fault, FAULT_KINDS, 'none'),
        onLand: n.onLand !== false,
        why: str(n.why),
      })),
    leyLines: arr(r.leyLines)
      .filter((l) => ids(l.pathIds).length > 0)
      .map((l) => ({ pathIds: ids(l.pathIds), name: str(l.name), fromPinId: str(l.fromPinId), toPinId: str(l.toPinId), power: Math.min(3, Math.max(1, Math.round(num(l.power, 1)))), onFault: Math.min(1, Math.max(0, num(l.onFault))) })),
    zones: arr(r.zones)
      .filter((z) => typeof z.regionId === 'string' && z.regionId)
      .map((z) => ({
        regionId: z.regionId as string,
        name: str(z.name),
        kind: pick(z.kind, ZONE_KINDS, 'wild'),
        ...(typeof z.plane === 'string' && (PLANES as readonly string[]).includes(z.plane) ? { plane: z.plane as Plane } : {}),
        reason: pick(z.reason, ZONE_REASONS, 'crossing'),
        why: str(z.why),
        ...(typeof z.nexusPinId === 'string' && z.nexusPinId ? { nexusPinId: z.nexusPinId } : {}),
      })),
    islands: arr(r.islands)
      .filter((i) => typeof i.shapeId === 'string' && i.shapeId)
      .map((i) => ({
        shapeId: i.shapeId as string,
        ...(typeof i.labelId === 'string' && i.labelId ? { labelId: i.labelId } : {}),
        name: str(i.name),
        altitudeM: Math.max(0, Math.round(num(i.altitudeM))),
        motion: i.motion === 'drifting' ? 'drifting' : 'anchored',
        heldBy: pick(i.heldBy, ['nexus', 'ley-line', 'lodestone'] as const, 'nexus'),
        over: i.over === 'sea' ? 'sea' : 'land',
        why: str(i.why),
        ...(typeof i.nexusPinId === 'string' && i.nexusPinId ? { nexusPinId: i.nexusPinId } : {}),
      })),
  };
}

export const NEXUS_LABELS: Record<NexusKind, string> = { tower: 'Ley tower', temple: 'Ley temple', mithril: 'Mithril deep', circle: 'Standing stones', maelstrom: 'Maelstrom' };
export const ZONE_LABELS: Record<ZoneKind, string> = { wild: 'Wild magic', dead: 'Dead magic', planar: 'Thin place' };
export const PLANE_LABELS: Record<Plane, string> = { feywild: 'the Feywild', shadowfell: 'the Shadowfell', fire: 'the Plane of Fire', water: 'the Plane of Water', air: 'the Plane of Air', earth: 'the Plane of Earth', astral: 'the Astral Sea' };

/** One line for menus: "21 nexuses · 31 ley lines · 6 zones · 2 floating isles". */
export function magicRecordSummary(r: MagicRecord): string {
  const bits: string[] = [];
  const say = (n: number, one: string, many: string) => n && bits.push(`${n} ${n === 1 ? one : many}`);
  say(r.leyLines.length, 'ley line', 'ley lines');
  say(r.nexuses.length, 'nexus', 'nexuses');
  say(r.zones.length, 'zone', 'zones');
  say(r.islands.length, 'floating isle', 'floating isles');
  return bits.length ? bits.join(' · ') : 'Nothing magical';
}

/** The facts card for a generated pin / region / shape (title + lines), or null. */
export function magicFactsFor(r: MagicRecord | null | undefined, id: string): { title: string; lines: string[] } | null {
  if (!r) return null;
  const n = r.nexuses.find((x) => x.pinId === id);
  if (n) {
    const lines = [NEXUS_LABELS[n.kind], n.why];
    const zs = r.zones.filter((z) => z.nexusPinId === id).map((z) => `${ZONE_LABELS[z.kind]}${z.plane ? ` (${PLANE_LABELS[z.plane]})` : ''}: ${z.name}`);
    const isl = r.islands.filter((i) => i.nexusPinId === id).map((i) => `Above it: ${i.name}, ${i.altitudeM.toLocaleString('en-US')} m up`);
    return { title: n.name, lines: [...lines, ...zs, ...isl] };
  }
  const z = r.zones.find((x) => x.regionId === id);
  if (z) return { title: z.name, lines: [`${ZONE_LABELS[z.kind]}${z.plane ? ` - ${PLANE_LABELS[z.plane]}` : ''}`, z.why] };
  const i = r.islands.find((x) => x.shapeId === id || x.labelId === id);
  if (i) return { title: i.name, lines: [`Floating island, ${i.altitudeM.toLocaleString('en-US')} m above the ${i.over}`, i.motion === 'drifting' ? 'Drifting' : 'Anchored', i.why] };
  const l = r.leyLines.find((x) => x.pathIds.includes(id));
  if (l) return { title: l.name, lines: [`Ley line, power ${l.power}`, `${Math.round(l.onFault * 100)}% of it runs along faults and ridges`] };
  return null;
}
