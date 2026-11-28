import type { ApiCreatureDetail } from '../api/types';
import { emptyTokenResources, RESOURCE_MAX, type TokenResources } from '../types/token';

/** 5e's default when a stat block has legendary actions but does not say how many. */
const DEFAULT_LEGENDARY_ACTIONS = 3;

function clampCount(n: number): number {
  return Math.max(0, Math.min(RESOURCE_MAX, Math.round(n)));
}

/**
 * Reads the per-encounter resources a stat block actually states, for the token resource
 * tracker's "From stat block" button (F1.5). Only what the data really carries:
 *
 * - Legendary actions: the creature has `legendary` action rows (action_type 'legendary'); the
 *   count is the imported 5etools record's `legendaryActions` when present, else 5e's default
 *   of 3 - which is what 5etools itself omits the field for.
 * - Legendary Resistance: parsed from the trait's own name, "Legendary Resistance (3/Day)" -
 *   the first number, i.e. the out-of-lair count.
 * - Spell slots: the 5etools `spellcasting[].spells[level].slots` blocks (2014-style casters).
 *   2024 stat blocks list spells as N/day instead of slots, so those yield none - the DM can
 *   still add counters by hand.
 *
 * Returns null when there is nothing to suggest.
 */
export function suggestResourcesFromCreature(detail: ApiCreatureDetail): TokenResources | null {
  const result = emptyTokenResources();
  const raw = detail.raw_data && typeof detail.raw_data === 'object' ? (detail.raw_data as Record<string, unknown>) : {};

  const hasLegendaryActions = detail.actions.some((a) => a.action_type === 'legendary') || Array.isArray(raw.legendary);
  if (hasLegendaryActions) {
    const stated = typeof raw.legendaryActions === 'number' ? raw.legendaryActions : DEFAULT_LEGENDARY_ACTIONS;
    const max = clampCount(stated);
    result.counters.push({ id: crypto.randomUUID(), name: 'Legendary actions', current: max, max });
  }

  for (const action of detail.actions) {
    const match = /legendary resistance\s*\((\d+)\s*\/\s*day/i.exec(action.name);
    if (match) {
      const max = clampCount(Number(match[1]));
      result.counters.push({ id: crypto.randomUUID(), name: 'Legendary resistance', current: max, max });
      break;
    }
  }

  if (Array.isArray(raw.spellcasting)) {
    for (const block of raw.spellcasting) {
      const spells = block && typeof block === 'object' ? (block as { spells?: unknown }).spells : undefined;
      if (!spells || typeof spells !== 'object') continue;
      for (const [levelKey, entry] of Object.entries(spells as Record<string, unknown>)) {
        const level = Number(levelKey);
        if (!(level >= 1 && level <= result.spellSlots.length)) continue;
        const slots = entry && typeof entry === 'object' ? (entry as { slots?: unknown }).slots : undefined;
        if (typeof slots !== 'number' || !(slots > 0)) continue;
        const max = Math.max(result.spellSlots[level - 1].max, clampCount(slots));
        result.spellSlots[level - 1] = { current: max, max };
      }
    }
  }

  if (result.counters.length === 0 && result.spellSlots.every((s) => s.max === 0)) return null;
  return result;
}

/** Folds a suggestion into what the token already tracks: counters are matched by name
 * (case-insensitive) and keep their current use, slots only ever raise a maximum. Nothing the
 * DM set up by hand is dropped. */
export function mergeResources(existing: TokenResources | undefined, suggested: TokenResources): TokenResources {
  const base = existing ?? emptyTokenResources();
  const counters = [...base.counters];
  for (const s of suggested.counters) {
    if (!counters.some((c) => c.name.trim().toLowerCase() === s.name.toLowerCase())) counters.push(s);
  }
  const spellSlots = base.spellSlots.map((slot, i) => {
    const sug = suggested.spellSlots[i];
    if (!sug || sug.max <= slot.max) return slot;
    return { current: slot.current + (sug.max - slot.max), max: sug.max };
  });
  return { spellSlots, counters };
}
