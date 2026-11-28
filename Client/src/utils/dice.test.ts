import { describe, expect, it } from 'vitest';
import {
  formatDiceNotation,
  parseDiceNotation,
  parseRollCommand,
  rollExpression,
  rollParsedNotation,
  toPhysicalNotation,
} from './dice';

const PHYSICAL = [4, 6, 8, 10, 12, 20] as const;

describe('parseDiceNotation', () => {
  it('reads the common shapes', () => {
    expect(parseDiceNotation('8d6')).toEqual({ terms: [{ count: 8, sides: 6 }], modifier: 0, canonical: '8d6' });
    expect(parseDiceNotation('d20')?.canonical).toBe('1d20');
    expect(parseDiceNotation('4D6')?.canonical).toBe('4d6');
    expect(parseDiceNotation('1d20 + 5')).toEqual({ terms: [{ count: 1, sides: 20 }], modifier: 5, canonical: '1d20+5' });
    expect(parseDiceNotation(' 2d6+1d8-1 ')).toEqual({
      terms: [
        { count: 2, sides: 6 },
        { count: 1, sides: 8 },
      ],
      modifier: -1,
      canonical: '2d6+1d8-1',
    });
    expect(parseDiceNotation('1d100')?.canonical).toBe('1d100');
  });

  it('folds several flat terms into one modifier', () => {
    expect(parseDiceNotation('1d20+2+3-1')?.modifier).toBe(4);
    expect(parseDiceNotation('5+1d4')?.canonical).toBe('1d4+5');
  });

  it('refuses anything that is not a dice expression', () => {
    for (const bad of ['', '   ', 'fireball', '8d', 'd', '2d6 3', 'd6d8', '1d20-1d4', '2d1', '3', '+5', '2d6+', '2x6', '0d6', '1d1001', '101d6']) {
      expect(parseDiceNotation(bad), bad).toBeNull();
    }
  });
});

describe('formatDiceNotation', () => {
  it('writes the modifier with its sign, and nothing for 0', () => {
    expect(formatDiceNotation([{ count: 3, sides: 6 }], 2)).toBe('3d6+2');
    expect(formatDiceNotation([{ count: 3, sides: 6 }], -2)).toBe('3d6-2');
    expect(formatDiceNotation([{ count: 3, sides: 6 }])).toBe('3d6');
  });
});

describe('toPhysicalNotation', () => {
  it('splits a multi-term roll into one dice-box group each, modifier on the first', () => {
    expect(toPhysicalNotation(parseDiceNotation('2d6+1d8+3')!, PHYSICAL)).toEqual(['2d6+3', '1d8']);
    expect(toPhysicalNotation(parseDiceNotation('8d6')!, PHYSICAL)).toEqual(['8d6']);
  });

  it('is null when a die has no 3D model', () => {
    expect(toPhysicalNotation(parseDiceNotation('1d100')!, PHYSICAL)).toBeNull();
    expect(toPhysicalNotation(parseDiceNotation('1d6+1d3')!, PHYSICAL)).toBeNull();
  });
});

describe('rollParsedNotation', () => {
  it('stays in range and adds the modifier', () => {
    const lowest = rollParsedNotation(parseDiceNotation('8d6+2')!, () => 0);
    expect(lowest.total).toBe(10);
    expect(lowest.rolls[0].values).toHaveLength(8);
    const highest = rollParsedNotation(parseDiceNotation('8d6+2')!, () => 0.9999);
    expect(highest.total).toBe(50);
  });
});

describe('parseRollCommand', () => {
  it('takes /r and /roll, with an optional label', () => {
    expect(parseRollCommand('/r 2d6+3')).toMatchObject({ notation: { canonical: '2d6+3' }, label: '' });
    expect(parseRollCommand('/roll d20 + 5 stealth check')).toMatchObject({ notation: { canonical: '1d20+5' }, label: 'stealth check' });
    expect(parseRollCommand('  /R 8d6  ')).toMatchObject({ notation: { canonical: '8d6' } });
  });

  it('leaves every other message alone', () => {
    expect(parseRollCommand('the /r key')).toBeNull();
    expect(parseRollCommand('/r')).toBeNull();
    expect(parseRollCommand('/r fireball')).toBeNull();
    expect(parseRollCommand('/reset 2d6')).toBeNull();
  });
});

describe('rollExpression (random tables) is unchanged', () => {
  it('still ignores terms it cannot read', () => {
    const r = rollExpression('1d1 + 3 + junk');
    expect(r.total).toBe(4);
  });
});
