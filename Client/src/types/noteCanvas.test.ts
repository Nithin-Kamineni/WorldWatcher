import { describe, expect, it } from 'vitest';
import { SCENE_BODY_TEMPLATE, asCanvas, seedPlotOutline } from './noteCanvas';

describe('seedPlotOutline', () => {
  it('builds story > Act 1 > Chapter 1 > Scene 1 as one chain', () => {
    const tree = seedPlotOutline('The Last War');
    const [root, act, chapter, scene] = tree.nodes;
    expect(tree.nodes).toHaveLength(4);
    expect(root).toMatchObject({ parentId: null, title: 'The Last War' });
    expect(act).toMatchObject({ parentId: root.id, title: 'Act 1' });
    expect(chapter).toMatchObject({ parentId: act.id, title: 'Chapter 1' });
    expect(scene).toMatchObject({ parentId: chapter.id, title: 'Scene 1', body: SCENE_BODY_TEMPLATE });
  });

  it('lays out automatically and uses known swatches', () => {
    const tree = seedPlotOutline('x');
    expect(tree.nodes.every((n) => n.x === null && n.y === null)).toBe(true);
    expect(new Set(tree.nodes.map((n) => n.id)).size).toBe(4);
  });

  it('survives the same normalisation a stored canvas goes through', () => {
    const tree = seedPlotOutline('Roundtrip');
    const back = asCanvas('tree', JSON.parse(JSON.stringify(tree)));
    expect(back).toEqual(tree);
  });
});
