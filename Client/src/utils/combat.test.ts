import { describe, expect, it } from 'vitest';
import type { InitiativeEntry } from '../types/initiative';
import type { PlacedToken } from '../types/token';
import { MASSIVE_DAMAGE_EFFECT } from '../types/effect';
import {
  damageToken,
  healToken,
  moveInitiativeEntry,
  parseQuickHpInput,
  parseSaveBonuses,
  planSpreadPositions,
  remainingToPlace,
  resolveSave,
  saveBonus,
  sortInitiative,
  stepInOrder,
  tokenCycleOrder,
} from './combat';

const entry = (id: string, roll: number, modifier = 0): InitiativeEntry => ({
  id,
  tokenId: `t-${id}`,
  baseRoll: roll - modifier,
  modifier,
  roll,
});

const token = (id: string, extra: Partial<PlacedToken> = {}): PlacedToken => ({
  id,
  tokenId: id,
  name: id,
  imageSrc: '',
  x: 0,
  y: 0,
  size: 60,
  outlineColor: '#fff',
  effects: [],
  ...extra,
});

describe('sortInitiative', () => {
  it('orders highest roll first and keeps array order on a tie', () => {
    const sorted = sortInitiative([entry('a', 10), entry('b', 18), entry('c', 10), entry('d', 3)]);
    expect(sorted.map((e) => e.id)).toEqual(['b', 'a', 'c', 'd']);
  });
});

describe('tokenCycleOrder / stepInOrder (J/K)', () => {
  const tokens = [token('t-a'), token('t-b'), token('t-c'), token('loose')];
  const entries = [entry('a', 5), entry('b', 20), entry('c', 12)];

  it('visits tokens in initiative order, then tokens without an entry', () => {
    expect(tokenCycleOrder(tokens, entries)).toEqual(['t-b', 't-c', 't-a', 'loose']);
  });

  it('skips entries whose token is gone', () => {
    expect(tokenCycleOrder([token('t-a')], entries)).toEqual(['t-a']);
  });

  it('steps and wraps both ways, starting from the fallback when nothing is selected', () => {
    const order = ['t-b', 't-c', 't-a'];
    expect(stepInOrder(order, 't-b', 1)).toBe('t-c');
    expect(stepInOrder(order, 't-a', 1)).toBe('t-b');
    expect(stepInOrder(order, 't-b', -1)).toBe('t-a');
    expect(stepInOrder(order, undefined, 1, 't-c')).toBe('t-c');
    expect(stepInOrder(order, undefined, 1)).toBe('t-b');
    expect(stepInOrder(order, undefined, -1)).toBe('t-a');
    expect(stepInOrder([], undefined, 1)).toBeUndefined();
  });
});

describe('moveInitiativeEntry (Move Up / Move Down)', () => {
  it('swaps counts with the neighbour and recomputes the d20 from each modifier', () => {
    const next = moveInitiativeEntry([entry('a', 18, 2), entry('b', 12, 4)], 'b', 'up');
    const order = sortInitiative(next);
    expect(order.map((e) => e.id)).toEqual(['b', 'a']);
    expect(order[0]).toMatchObject({ id: 'b', roll: 18, baseRoll: 14 });
    expect(order[1]).toMatchObject({ id: 'a', roll: 12, baseRoll: 10 });
  });

  it('breaks a tie the other way', () => {
    const next = moveInitiativeEntry([entry('a', 10), entry('b', 10)], 'a', 'down');
    expect(sortInitiative(next).map((e) => e.id)).toEqual(['b', 'a']);
  });

  it('does nothing at either end', () => {
    const entries = [entry('a', 10), entry('b', 5)];
    expect(moveInitiativeEntry(entries, 'a', 'up')).toBe(entries);
    expect(moveInitiativeEntry(entries, 'b', 'down')).toBe(entries);
    expect(moveInitiativeEntry(entries, 'zzz', 'up')).toBe(entries);
  });
});

describe('damageToken / healToken', () => {
  it('soaks temp HP first and floors HP at 0', () => {
    const t = damageToken(token('x', { hp: { current: 10, max: 10 }, tempHp: 3 }), 8);
    expect(t.tempHp).toBe(0);
    expect(t.hp).toEqual({ current: 5, max: 10 });
    expect(damageToken(token('x', { hp: { current: 4, max: 10 } }), 9).hp).toEqual({ current: 0, max: 10 });
  });

  it('flags massive damage when the overflow reaches max HP', () => {
    const t = damageToken(token('x', { hp: { current: 6, max: 6 } }), 12);
    expect(t.effects).toContain(MASSIVE_DAMAGE_EFFECT);
    expect(damageToken(token('x', { hp: { current: 6, max: 6 } }), 11).effects).not.toContain(MASSIVE_DAMAGE_EFFECT);
  });

  it('heals up to max and ignores non-positive amounts', () => {
    expect(healToken(token('x', { hp: { current: 2, max: 10 } }), 20).hp).toEqual({ current: 10, max: 10 });
    const t = token('x', { hp: { current: 2, max: 10 } });
    expect(damageToken(t, 0)).toBe(t);
    expect(healToken(t, -1)).toBe(t);
  });
});

describe('parseQuickHpInput', () => {
  it('reads -N and bare N as damage and +N as healing', () => {
    expect(parseQuickHpInput('-7')).toMatchObject({ kind: 'damage', amount: 7, rolled: false });
    expect(parseQuickHpInput('7')).toMatchObject({ kind: 'damage', amount: 7 });
    expect(parseQuickHpInput('+5')).toMatchObject({ kind: 'heal', amount: 5 });
  });

  it('rolls dice once', () => {
    const r = parseQuickHpInput('-2d6+3');
    expect(r?.kind).toBe('damage');
    expect(r?.rolled).toBe(true);
    expect(r?.rolls).toHaveLength(2);
    expect(r!.amount).toBeGreaterThanOrEqual(5);
    expect(r!.amount).toBeLessThanOrEqual(15);
  });

  it('rejects junk and zero', () => {
    expect(parseQuickHpInput('')).toBeNull();
    expect(parseQuickHpInput('-')).toBeNull();
    expect(parseQuickHpInput('0')).toBeNull();
    expect(parseQuickHpInput('abc')).toBeNull();
    expect(parseQuickHpInput('-7x')).toBeNull();
  });
});

describe('saving throws', () => {
  const abilities = { str: 8, dex: 14, con: 10, int: 10, wis: 12, cha: 6 };

  it('parses a 5etools save block', () => {
    expect(parseSaveBonuses({ save: { dex: '+5', wis: '+3' } })).toEqual({ dex: 5, wis: 3 });
    expect(parseSaveBonuses({ save: { con: 4 } })).toEqual({ con: 4 });
    expect(parseSaveBonuses({})).toBeUndefined();
    expect(parseSaveBonuses(null)).toBeUndefined();
  });

  it('uses the proficient save when there is one, else the ability modifier', () => {
    expect(saveBonus(abilities, { dex: 5 }, 'dex')).toBe(5);
    expect(saveBonus(abilities, { dex: 5 }, 'cha')).toBe(-2);
    expect(saveBonus(abilities, undefined, 'dex')).toBe(2);
  });

  it('halves (rounded down) on a success, full on a failure, meets-the-DC succeeds', () => {
    expect(resolveSave(2, 15, 27, 'half', 13)).toEqual({ d20: 13, total: 15, success: true, damage: 13 });
    expect(resolveSave(2, 15, 27, 'half', 12)).toEqual({ d20: 12, total: 14, success: false, damage: 27 });
    expect(resolveSave(0, 10, 27, 'none', 20).damage).toBe(0);
    // A natural 20 is not an automatic success on a save.
    expect(resolveSave(-5, 30, 10, 'half', 20).success).toBe(false);
  });
});

describe('planSpreadPositions (Run on map)', () => {
  it('fills the square under the centre first, then the nearest ring', () => {
    const ps = planSpreadPositions(5, { x: 105, y: 105 }, 50, [], true);
    expect(ps[0]).toEqual({ x: 125, y: 125 });
    // The next four are the orthogonal neighbours (distance 1) before any diagonal.
    const rest = ps.slice(1).map((p) => `${p.x},${p.y}`).sort();
    expect(rest).toEqual(['125,175', '125,75', '175,125', '75,125'].sort());
  });

  it('never lands on an occupied cell or on another new token', () => {
    const ps = planSpreadPositions(9, { x: 0, y: 0 }, 10, [{ x: 0, y: 0 }]);
    expect(ps).toHaveLength(9);
    expect(ps.some((p) => p.x === 0 && p.y === 0)).toBe(false);
    expect(new Set(ps.map((p) => `${p.x},${p.y}`)).size).toBe(9);
  });

  it('returns nothing for a zero count or step', () => {
    expect(planSpreadPositions(0, { x: 0, y: 0 }, 10)).toEqual([]);
    expect(planSpreadPositions(3, { x: 0, y: 0 }, 0)).toEqual([]);
  });

  it('counts what is still to place per roster entry', () => {
    expect(
      remainingToPlace(
        [
          { id: 'gob', quantity: 4 },
          { id: 'boss', quantity: 1 },
        ],
        [{ encounterEntryId: 'gob' }, { encounterEntryId: 'boss' }, {}],
      ),
    ).toEqual([{ id: 'gob', count: 3 }]);
  });
});
