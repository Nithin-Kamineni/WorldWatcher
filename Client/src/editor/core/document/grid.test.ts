import { describe, expect, it } from 'vitest';
import { cellName } from './grid';

describe('cellName', () => {
  it('names squares like a printed battlemap', () => {
    expect(cellName(0, 0, 140)).toBe('A1');
    expect(cellName(2 * 140 + 5, 6 * 140 + 1, 140)).toBe('C7');
    expect(cellName(25 * 140, 0, 140)).toBe('Z1');
    expect(cellName(26 * 140, 0, 140)).toBe('AA1');
    expect(cellName(-1, 5, 140)).toBe('-');
  });
});
