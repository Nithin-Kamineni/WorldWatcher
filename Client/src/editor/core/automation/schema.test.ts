import { describe, expect, it } from 'vitest';
import { assertSupported, S, validate } from './schema';

describe('automation schema validator', () => {
  const schema = S.obj(
    {
      name: S.str(undefined, { minLength: 1, maxLength: 5 }),
      kind: S.oneOf(['a', 'b']),
      n: S.int(undefined, { minimum: 0, maximum: 10 }),
      f: S.num(),
      on: S.bool(),
      pts: S.arr(S.obj({ x: S.num(), y: S.num() }, ['x', 'y']), undefined, { minItems: 1, maxItems: 2 }),
      path: S.arr({ type: ['string', 'integer'] }),
      any: S.any(),
    },
    ['name'],
  );

  it('accepts a valid value', () => {
    expect(validate(schema, { name: 'ok', kind: 'a', n: 3, f: 1.5, on: true, pts: [{ x: 1, y: 2 }], path: ['groups', 0], any: { whatever: [1] } })).toEqual([]);
  });

  it('reports every violation with its path', () => {
    const errors = validate(schema, { kind: 'c', n: 2.5, f: 'x', pts: [], path: [1.5], extra: 1 });
    expect(errors).toEqual(
      expect.arrayContaining([
        '$.name: is required',
        expect.stringContaining('$.kind: must be one of'),
        '$.n: expected integer, got number',
        '$.f: expected number, got string',
        '$.pts: needs at least 1 items',
        '$.path[0]: expected string or integer, got number',
        '$.extra: is not a known argument',
      ]),
    );
  });

  it('checks ranges, lengths and nested items', () => {
    expect(validate(schema, { name: '', n: 11 })).toEqual(['$.name: must be at least 1 characters', '$.n: must be <= 10']);
    expect(validate(schema, { name: 'x', pts: [{ x: 1 }, { x: 1, y: 1 }, { x: 2, y: 2 }] })).toEqual(['$.pts: allows at most 2 items', '$.pts[0].y: is required']);
    expect(validate(S.num(), Number.NaN)).toEqual(['$: must be a finite number']);
    // integers satisfy "number"
    expect(validate(S.num(), 3)).toEqual([]);
  });

  it('refuses schema keywords it would silently ignore', () => {
    expect(() => assertSupported({ type: 'object', properties: { a: { type: 'string', pattern: '^x' } as never } })).toThrow(/pattern/);
    expect(() => assertSupported(schema)).not.toThrow();
  });
});
