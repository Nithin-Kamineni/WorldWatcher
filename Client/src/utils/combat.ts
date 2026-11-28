import type { InitiativeEntry } from '../types/initiative';
import type { PlacedToken } from '../types/token';
import { MASSIVE_DAMAGE_EFFECT } from '../types/effect';
import { abilityModifier, type AbilityScores } from '../types/creature';
import { rollDie, rollExpression } from './dice';
import type { StagePoint } from './tokenDrag';

/* Pure combat rules for the map page: initiative order, HP changes, saving throws and where a
   whole encounter lands. Kept out of MapPage so each rule has a test (utils/combat.test.ts). */

// ---------------------------------------------------------------------------
// Initiative order
// ---------------------------------------------------------------------------

/** Highest roll first. Ties keep their order in `entries` - Array.prototype.sort is stable -
 * which is what Move Up / Move Down relies on to break a tie (see moveInitiativeEntry). Every
 * caller that needs "the turn order" must go through this so they all agree. */
export function sortInitiative(entries: InitiativeEntry[]): InitiativeEntry[] {
  return [...entries].sort((a, b) => (b.roll ?? 0) - (a.roll ?? 0));
}

/** Token ids in the order J/K should visit them: initiative order for every token that has an
 * entry, then any token without one (placed outside combat) in placement order. */
export function tokenCycleOrder(tokens: PlacedToken[], entries: InitiativeEntry[]): string[] {
  const onBoard = new Set(tokens.map((t) => t.id));
  const ordered = sortInitiative(entries)
    .map((e) => e.tokenId)
    .filter((id, i, all) => onBoard.has(id) && all.indexOf(id) === i);
  const seen = new Set(ordered);
  for (const t of tokens) if (!seen.has(t.id)) ordered.push(t.id);
  return ordered;
}

/** The id `direction` steps away from `currentId` in `order`, wrapping. With nothing selected
 * (or a selection no longer in the list) it starts at `fallbackId` - whoever's turn it is -
 * and failing that at the top. */
export function stepInOrder(order: string[], currentId: string | undefined, direction: 1 | -1, fallbackId?: string): string | undefined {
  if (order.length === 0) return undefined;
  const index = currentId ? order.indexOf(currentId) : -1;
  if (index === -1) {
    if (fallbackId && order.includes(fallbackId)) return fallbackId;
    return direction === 1 ? order[0] : order[order.length - 1];
  }
  return order[(index + direction + order.length) % order.length];
}

/**
 * Move Up / Move Down: swaps an entry with its neighbour in turn order. The two swap their
 * initiative COUNTS (each keeps its own modifier, so its d20 is recomputed) and their places in
 * the array, so the swap holds even when the two had tied - the stable sort then breaks the
 * tie the other way. Returns the input unchanged when there is nowhere to move.
 */
export function moveInitiativeEntry(entries: InitiativeEntry[], entryId: string, direction: 'up' | 'down'): InitiativeEntry[] {
  const sorted = sortInitiative(entries);
  const at = sorted.findIndex((e) => e.id === entryId);
  const otherAt = direction === 'up' ? at - 1 : at + 1;
  if (at === -1 || otherAt < 0 || otherAt >= sorted.length) return entries;
  const a = sorted[at];
  const b = sorted[otherAt];
  const next = sorted.map((e) => {
    if (e.id === a.id) return { ...e, roll: b.roll, baseRoll: b.roll - e.modifier };
    if (e.id === b.id) return { ...e, roll: a.roll, baseRoll: a.roll - e.modifier };
    return e;
  });
  [next[at], next[otherAt]] = [next[otherAt], next[at]];
  return next;
}

/** A fresh initiative entry: d20 + modifier. `d20` is injectable for tests. */
export function rollInitiativeEntry(tokenId: string, modifier: number, locked: boolean, d20: () => number = () => rollDie(20)): InitiativeEntry {
  const baseRoll = d20();
  return { id: crypto.randomUUID(), tokenId, baseRoll, modifier, roll: baseRoll + modifier, locked };
}

// ---------------------------------------------------------------------------
// Hit points
// ---------------------------------------------------------------------------

/**
 * One hit of `amount` damage. Temp HP soaks it first (5e), HP floors at 0 - damage past 0 is
 * a death save, or instant death when the overflow reaches max HP, which is flagged here
 * because the floor throws the overflow away (WK6/WK6b). Returns the token unchanged for a
 * non-positive amount.
 */
export function damageToken(t: PlacedToken, amount: number): PlacedToken {
  if (!(amount > 0)) return t;
  const hp = t.hp ?? { current: 0, max: 0 };
  const temp = t.tempHp ?? 0;
  const remaining = Math.max(0, amount - temp);
  const current = Math.max(0, hp.current - remaining);
  const overflow = remaining - hp.current;
  const massive = hp.max > 0 && overflow >= hp.max && !t.effects.includes(MASSIVE_DAMAGE_EFFECT);
  return {
    ...t,
    tempHp: Math.max(0, temp - amount),
    hp: { current, max: hp.max },
    ...(massive ? { effects: [...t.effects, MASSIVE_DAMAGE_EFFECT] } : {}),
  };
}

export function healToken(t: PlacedToken, amount: number): PlacedToken {
  if (!(amount > 0)) return t;
  const hp = t.hp ?? { current: 0, max: 0 };
  return { ...t, hp: { current: Math.min(hp.max, hp.current + amount), max: hp.max } };
}

export type QuickHpKind = 'damage' | 'heal';

export interface QuickHpParse {
  kind: QuickHpKind;
  amount: number;
  /** The dice part, when the entry rolled any - shown back to the DM. */
  rolls: number[];
  /** True when the amount came from dice rather than a typed number. */
  rolled: boolean;
}

/**
 * What the DM typed into the select-a-token-and-type box (report.md: "select the token and
 * type -7"). A leading "+" heals; a leading "-" or a bare value damages - damage is by far the
 * common case. The value may be dice ("8d6", "-2d6+3"), rolled once through utils/dice.
 * Returns null for anything that is not a positive amount.
 */
export function parseQuickHpInput(raw: string): QuickHpParse | null {
  const text = raw.replace(/\s+/g, '');
  if (!text) return null;
  const kind: QuickHpKind = text.startsWith('+') ? 'heal' : 'damage';
  const body = text.replace(/^[+-]/, '');
  if (!body) return null;
  if (/^\d+$/.test(body)) {
    const amount = parseInt(body, 10);
    return amount > 0 ? { kind, amount, rolls: [], rolled: false } : null;
  }
  if (!/^[\dd+]+$/i.test(body) || !/d/i.test(body)) return null;
  const result = rollExpression(body);
  return result.total > 0 ? { kind, amount: result.total, rolls: result.rolls, rolled: true } : null;
}

// ---------------------------------------------------------------------------
// Saving throws
// ---------------------------------------------------------------------------

export type Ability = keyof AbilityScores;
export const ABILITIES: Ability[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

/** Reads a stat block's proficient saves out of its imported 5etools record, whose `save`
 * object looks like `{ "dex": "+5", "wis": "+3" }`. Anything unreadable is skipped. */
export function parseSaveBonuses(raw: unknown): Partial<Record<Ability, number>> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const save = (raw as { save?: unknown }).save;
  if (!save || typeof save !== 'object') return undefined;
  const out: Partial<Record<Ability, number>> = {};
  for (const ability of ABILITIES) {
    const value = (save as Record<string, unknown>)[ability];
    const n = typeof value === 'number' ? value : typeof value === 'string' ? parseInt(value.replace(/\s+/g, ''), 10) : NaN;
    if (Number.isFinite(n)) out[ability] = n;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The bonus a creature adds to a saving throw: its proficient save from the stat block when it
 * has one, else the plain ability modifier. */
export function saveBonus(abilities: AbilityScores, saves: Partial<Record<Ability, number>> | undefined, ability: Ability): number {
  return saves?.[ability] ?? abilityModifier(abilities[ability]);
}

export interface SaveOutcome {
  d20: number;
  total: number;
  success: boolean;
  damage: number;
}

/**
 * One creature's save against an area: d20 + bonus vs DC (a natural 20 is NOT an automatic
 * success on a save in 5e, so it is a plain comparison). A success halves the damage, rounded
 * down, or negates it for "no damage on a save" effects.
 */
export function resolveSave(
  bonus: number,
  dc: number,
  damage: number,
  onSuccess: 'half' | 'none',
  d20: number = rollDie(20),
): SaveOutcome {
  const total = d20 + bonus;
  const success = total >= dc;
  return { d20, total, success, damage: success ? (onSuccess === 'half' ? Math.floor(damage / 2) : 0) : damage };
}

// ---------------------------------------------------------------------------
// Placing a whole encounter
// ---------------------------------------------------------------------------

/**
 * Where `count` new tokens go for "Run on map": the cells nearest `center`, walking outward in
 * rings, skipping any cell already holding a token. With a grid the cells are grid squares
 * (centres), so every token lands on a square; without one the "cells" are `step` px apart.
 * Nearest-first, so a small encounter clusters tightly around the middle of the view.
 */
export function planSpreadPositions(
  count: number,
  center: StagePoint,
  step: number,
  occupied: StagePoint[] = [],
  gridAligned = false,
): StagePoint[] {
  if (count <= 0 || !(step > 0)) return [];
  // On a grid, start from the centre of the square under `center`.
  const origin = gridAligned
    ? { x: Math.floor(center.x / step) * step + step / 2, y: Math.floor(center.y / step) * step + step / 2 }
    : center;
  const taken = (p: StagePoint) => occupied.some((o) => Math.abs(o.x - p.x) < step / 2 && Math.abs(o.y - p.y) < step / 2);
  const out: StagePoint[] = [];
  for (let ring = 0; out.length < count && ring < 64; ring++) {
    const cells: { p: StagePoint; d: number }[] = [];
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dy = -ring; dy <= ring; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        cells.push({ p: { x: origin.x + dx * step, y: origin.y + dy * step }, d: dx * dx + dy * dy });
      }
    }
    cells.sort((a, b) => a.d - b.d);
    for (const { p } of cells) {
      if (out.length >= count) break;
      if (taken(p)) continue;
      out.push(p);
      occupied = [...occupied, p];
    }
  }
  return out;
}

/** Roster entry -> how many more of it to place: its quantity less what is already on the
 * floor from that entry. */
export function remainingToPlace(entries: { id: string; quantity: number }[], placed: { encounterEntryId?: string }[]): { id: string; count: number }[] {
  return entries
    .map((e) => ({ id: e.id, count: Math.max(0, e.quantity - placed.filter((t) => t.encounterEntryId === e.id).length) }))
    .filter((e) => e.count > 0);
}
