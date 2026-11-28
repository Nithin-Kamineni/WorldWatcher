import { describe, expect, it } from 'vitest';
import { groupMapTagsByNamespace, mapTagValueLabel, parseMapTag, sortMapTags, toggleMapTag } from './mapTags';

describe('mapTags', () => {
  it('parses namespace:value and rejects malformed tags', () => {
    expect(parseMapTag('site:throne-room')).toEqual({ tag: 'site:throne-room', namespace: 'site', value: 'throne-room' });
    expect(parseMapTag('nocolon')).toBeNull();
    expect(parseMapTag(':value')).toBeNull();
    expect(parseMapTag('env:')).toBeNull();
  });

  it('labels values for display', () => {
    expect(mapTagValueLabel('throne-room')).toBe('Throne room');
    expect(mapTagValueLabel('elemental_fire')).toBe('Elemental fire');
  });

  it('sorts by facet order, unknown namespaces last, and drops garbage', () => {
    const sorted = sortMapTags(['feature:water', 'zzz:x', 'site:inn', 'bad', 'env:forest', 'env:coast']).map((t) => t.tag);
    expect(sorted).toEqual(['env:coast', 'env:forest', 'site:inn', 'feature:water', 'zzz:x']);
  });

  it('groups by namespace in facet order', () => {
    const groups = groupMapTagsByNamespace([{ namespace: 'light' }, { namespace: 'env' }, { namespace: 'light' }]);
    expect(groups.map(([ns, items]) => [ns.id, items.length])).toEqual([
      ['env', 1],
      ['light', 2],
    ]);
  });

  it('toggles a tag and keeps the selection order stable', () => {
    expect(toggleMapTag(['site:inn'], 'env:forest')).toEqual(['env:forest', 'site:inn']);
    expect(toggleMapTag(['env:forest', 'site:inn'], 'env:forest')).toEqual(['site:inn']);
  });
});
