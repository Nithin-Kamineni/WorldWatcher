import { describe, expect, it } from 'vitest';
import { parseRollCommand } from '../../utils/dice';
import { formatInterruptedRoll, formatRollMessage, htmlToCommandText } from './chatRoll';

describe('formatRollMessage', () => {
  it('shows each face, the modifier and the total', () => {
    const cmd = parseRollCommand('/r 2d6+3 stealth')!;
    expect(formatRollMessage(cmd, [{ sides: 6, values: [4, 2] }], 3)).toBe(
      '<p>Rolled <strong>2d6+3</strong> stealth: 4 + 2 + 3 = <strong>9</strong></p>',
    );
  });

  it('writes a negative modifier as a subtraction', () => {
    const cmd = parseRollCommand('/r 1d20-1')!;
    expect(formatRollMessage(cmd, [{ sides: 20, values: [11] }], -1)).toContain('11 − 1 = <strong>10</strong>');
  });

  it('keeps a lone die short', () => {
    const cmd = parseRollCommand('/r d20')!;
    expect(formatRollMessage(cmd, [{ sides: 20, values: [14] }], 0)).toBe('<p>Rolled <strong>1d20</strong>: <strong>14</strong></p>');
  });

  it('escapes the label and appends a note', () => {
    const cmd = parseRollCommand('/r 1d100 <b>loot</b>')!;
    const html = formatRollMessage(cmd, [{ sides: 100, values: [42] }], 0, 'no 3D d100');
    expect(html).toContain('&lt;b&gt;loot&lt;/b&gt;');
    expect(html).toContain('<em>(no 3D d100)</em>');
  });
});

describe('formatInterruptedRoll', () => {
  it('names the roll that never settled', () => {
    expect(formatInterruptedRoll(parseRollCommand('/r 8d6')!)).toContain('<strong>8d6</strong>');
  });
});

describe('htmlToCommandText', () => {
  it('reads a composer body back to the typed command', () => {
    expect(htmlToCommandText('<p>/r 2d6&nbsp;+ 3</p>')).toBe('/r 2d6 + 3');
    expect(parseRollCommand(htmlToCommandText('<p>/roll 1d20+5 to hit</p>'))?.label).toBe('to hit');
  });
});
