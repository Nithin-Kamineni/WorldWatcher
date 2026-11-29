import { describe, expect, it } from 'vitest';
import { createDocument, makeLayer } from '../document/createDocument';
import { setIn } from '../commands/commands';
import type { Layer, MapProjectDoc } from '../document/types';
import { canonicalJson, gmOnlyRenderedLayerIds, renderKeys } from './renderKey';

function base(): { doc: MapProjectDoc; stamps: Layer; labels: Layer; pins: Layer } {
  let doc = createDocument({ mode: 'atlas', width: 2048, height: 1024 });
  const stamps = { ...makeLayer('stamps', 'Trees'), id: 'st' };
  const labels = { ...makeLayer('labels', 'Labels'), id: 'lb' };
  const pins = { ...makeLayer('pins', 'Towns'), id: 'pn' };
  doc = {
    ...doc,
    groups: doc.groups.map((g) =>
      g.id === 'objects' ? { ...g, layers: [stamps, pins] } : g.id === 'labels' ? { ...g, layers: [labels] } : g,
    ),
    objects: { st: [{ id: 'o1', assetId: 'a', x: 10, y: 20 } as never, { id: 'o2', assetId: 'a', x: 30, y: 40 } as never] },
    labels: [{ id: 'l1', layer: 'lb', x: 5, y: 5, text: 'Aldmark' } as never],
    pins: [{ id: 'p1', layer: 'pn', x: 1, y: 2 }],
    raster: { ...doc.raster, tiles: [{ layer: 'land', key: 1, hash: 'h1' }] },
  };
  return { doc, stamps, labels, pins };
}

const withLayer = (doc: MapProjectDoc, id: string, patch: Partial<Layer>): MapProjectDoc => ({
  ...doc,
  groups: doc.groups.map((g) => ({ ...g, layers: g.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) })),
});

describe('renderKeys', () => {
  it('canonical JSON sorts keys at every level', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}');
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
  });

  it('is stable across a JSON round trip with reordered keys (the server stores JSONB)', () => {
    const { doc } = base();
    const reordered = JSON.parse(canonicalJson(doc)) as MapProjectDoc; // keys now sorted
    expect(renderKeys(reordered)).toEqual(renderKeys(doc));
  });

  it('ignores what never renders: pins, pin groups, layer names, trace images, raw, schemaVersion', () => {
    const { doc } = base();
    const k = renderKeys(doc);
    expect(renderKeys({ ...doc, pins: [...doc.pins, { id: 'p2', layer: 'pn', x: 9, y: 9, gmOnly: true }] })).toEqual(k);
    expect(renderKeys(withLayer(doc, 'pn', { gmOnly: true, params: { colour: '#ff0000' } }))).toEqual(k);
    expect(renderKeys(withLayer(doc, 'st', { name: 'Forest' }))).toEqual(k);
    expect(renderKeys({ ...doc, raw: { wonderdraft: { report: [] } }, schemaVersion: 99 })).toEqual(k);
    expect(renderKeys({ ...doc, overlays: [{ id: 't', layer: 'ov', kind: 'trace', x: 0, y: 0 } as never] })).toEqual(k);
    expect(k.split).toBe(false);
  });

  it('changes with anything that renders, and stamp order does not matter', () => {
    const { doc } = base();
    const k = renderKeys(doc);
    const moved = setIn(doc, ['objects', 'st'], [doc.objects.st[0], { ...doc.objects.st[1], x: 31 }]) as MapProjectDoc;
    expect(renderKeys(moved).gm).not.toBe(k.gm);
    const swapped = setIn(doc, ['objects', 'st'], [doc.objects.st[1], doc.objects.st[0]]) as MapProjectDoc;
    expect(renderKeys(swapped)).toEqual(k);
    expect(renderKeys({ ...doc, raster: { ...doc.raster, tiles: [{ layer: 'land', key: 1, hash: 'h2' }] } }).gm).not.toBe(k.gm);
    expect(renderKeys({ ...doc, themeId: 'ink' }).gm).not.toBe(k.gm);
    expect(renderKeys(withLayer(doc, 'st', { visible: false })).gm).not.toBe(k.gm);
    expect(renderKeys({ ...doc, labels: [{ ...doc.labels[0], text: 'Aldmarch' } as never] }).gm).not.toBe(k.gm);
  });

  it('a GM-only layer splits the renders: GM key ignores the flag, the player key drops the layer', () => {
    const { doc } = base();
    const k = renderKeys(doc);
    const gm = withLayer(doc, 'lb', { gmOnly: true });
    const kg = renderKeys(gm);
    expect(kg.split).toBe(true);
    expect(gmOnlyRenderedLayerIds(gm)).toEqual(new Set(['lb']));
    expect(kg.gm).toBe(k.gm);
    expect(kg.player).not.toBe(k.player);
    // Editing the GM-only layer changes the GM render only.
    const edited = { ...gm, labels: [{ ...gm.labels[0], text: 'Secret' } as never] };
    expect(renderKeys(edited).player).toBe(kg.player);
    expect(renderKeys(edited).gm).not.toBe(kg.gm);
  });
});
