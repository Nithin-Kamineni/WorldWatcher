import { describe, expect, it } from 'vitest';
import { createDocument, makeLayer } from '../document/createDocument';
import { docHasLabelThinning, labelLayerHiddenAtZoom, labelLayerMinZoom, labelLayersHiddenAtZoom } from './labelThinning';

describe('R2 label thinning by zoom', () => {
  it('a labels layer hides below its minZoom, shows at or above it', () => {
    const l = makeLayer('labels', 'Towns', { minZoom: 0.5 });
    expect(labelLayerMinZoom(l)).toBe(0.5);
    expect(labelLayerHiddenAtZoom(l, 0.25)).toBe(true);
    expect(labelLayerHiddenAtZoom(l, 0.5)).toBe(false);
    expect(labelLayerHiddenAtZoom(l, 2)).toBe(false);
  });

  it('no minZoom, a bad one, or another kind never hides', () => {
    expect(labelLayerHiddenAtZoom(makeLayer('labels', 'A'), 0.01)).toBe(false);
    expect(labelLayerHiddenAtZoom(makeLayer('labels', 'A', { minZoom: 'x' }), 0.01)).toBe(false);
    expect(labelLayerHiddenAtZoom(makeLayer('labels', 'A', { minZoom: -1 }), 0.01)).toBe(false);
    expect(labelLayerHiddenAtZoom(makeLayer('paths', 'A', { minZoom: 1 }), 0.01)).toBe(false);
  });

  it('lists only visible thinned layers (a user-hidden layer is left alone)', () => {
    const doc = createDocument({ mode: 'atlas', width: 1024, height: 512 });
    const g = doc.groups.find((x) => x.layers.length === 0) ?? doc.groups[doc.groups.length - 1];
    const towns = makeLayer('labels', 'Towns', { minZoom: 1 });
    const kingdoms = makeLayer('labels', 'Kingdoms');
    const hidden = { ...makeLayer('labels', 'Villages', { minZoom: 2 }), visible: false };
    g.layers.push(towns, kingdoms, hidden);
    expect(docHasLabelThinning(doc)).toBe(true);
    expect(labelLayersHiddenAtZoom(doc, 0.5)).toEqual([towns.id]);
    expect(labelLayersHiddenAtZoom(doc, 1)).toEqual([]);
    expect(docHasLabelThinning(createDocument({ mode: 'atlas', width: 1024, height: 512 }))).toBe(false);
  });
});
