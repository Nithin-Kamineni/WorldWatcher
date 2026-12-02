/** Plan 12 S8: the Magic stage's settings - clamped, so a hand-written or older record can never
 * reach the generator out of range. Off by default everywhere: a map has no magic until the DM turns
 * the Magic group on (New map) or runs Map › World › Magic. */
import type { MagicSettings } from './types';

export const MAGIC_DEFAULTS: Omit<MagicSettings, 'seed'> = { ley: 0.5, wild: 1, dead: 1, planar: 1, islands: 2 };

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function normalizeMagicSettings(p: Partial<MagicSettings> | null | undefined): MagicSettings {
  const s = p ?? {};
  const d = MAGIC_DEFAULTS;
  return {
    seed: (Math.floor(num(s.seed, 1)) >>> 0) as number,
    ley: clamp(num(s.ley, d.ley), 0, 1),
    wild: Math.round(clamp(num(s.wild, d.wild), 0, 3)),
    dead: Math.round(clamp(num(s.dead, d.dead), 0, 3)),
    planar: Math.round(clamp(num(s.planar, d.planar), 0, 3)),
    islands: Math.round(clamp(num(s.islands, d.islands), 0, 8)),
  };
}

/** How many nexuses the ley setting asks for (before the map runs out of room). */
export function nexusTarget(ley: number): number {
  return ley <= 0 ? 0 : Math.round(4 + ley * 20);
}

export const ZONE_LEVEL_WORDS = ['None', 'Few', 'Some', 'Many'] as const;

export function leyLabel(v: number): string {
  return v <= 0 ? 'No ley lines' : v < 0.3 ? 'Few ley lines' : v < 0.7 ? 'Ley lines' : 'Dense ley web';
}

/** The closed Magic line: "Off", or "Ley lines · 2 floating isles" (preview 1). */
export function magicSummary(s: Omit<MagicSettings, 'seed'> | null): string {
  if (!s) return 'Off';
  const parts: string[] = [];
  if (s.ley > 0) parts.push(leyLabel(s.ley));
  const zones = s.wild + s.dead + s.planar;
  if (zones) parts.push(`${ZONE_LEVEL_WORDS[Math.min(3, Math.max(s.wild, s.dead, s.planar))].toLowerCase()} zones`);
  if (s.islands) parts.push(`${s.islands} floating isle${s.islands === 1 ? '' : 's'}`);
  return parts.length ? parts.join(' · ') : 'On, nothing chosen';
}

/** The ley slider's value word (its title already says "Ley lines"). */
export function leyAmountLabel(v: number): string {
  return v <= 0 ? 'None' : v < 0.3 ? 'Few' : v < 0.7 ? 'Some' : v < 0.9 ? 'Many' : 'Dense web';
}
