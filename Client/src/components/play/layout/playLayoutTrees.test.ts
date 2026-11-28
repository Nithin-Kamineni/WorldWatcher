import { describe, expect, it } from 'vitest';
import {
  ALL_LAYOUT_IDS,
  PLAY_LAYOUTS,
  cloneTree,
  moveLeaf,
  nextFreeSlot,
  removeLeaf,
  splitLeaf,
  visibleSlotsOf,
  type LayoutNode,
  type PaneSlot,
  type SplitNode,
} from './playLayoutTrees';

const leaf = (slot: PaneSlot): LayoutNode => ({ type: 'leaf', slot });
const row = (path: string, ...children: LayoutNode[]): SplitNode => ({ type: 'split', direction: 'row', path, children });

/** The tree's shape with generated split paths blanked, so tests can compare structure. */
function shape(node: LayoutNode): unknown {
  return node.type === 'leaf' ? node.slot : { [node.direction]: node.children.map(shape) };
}

describe('presets', () => {
  it.each(ALL_LAYOUT_IDS)('%s lists exactly the slots its tree uses', (id) => {
    expect(visibleSlotsOf(PLAY_LAYOUTS[id].root)).toEqual(PLAY_LAYOUTS[id].slots);
  });
});

describe('nextFreeSlot', () => {
  it('is the lowest slot the tree does not use', () => {
    expect(nextFreeSlot(leaf('p1'))).toBe('p2');
    expect(nextFreeSlot(row('', leaf('p1'), leaf('p3')))).toBe('p2');
    expect(nextFreeSlot(PLAY_LAYOUTS.quad.root)).toBe('p5');
  });

  it('is null when all eight slots are taken', () => {
    const full = row('', ...(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'] as PaneSlot[]).map(leaf));
    expect(nextFreeSlot(full)).toBeNull();
  });
});

describe('splitLeaf', () => {
  it('splitting a lone pane wraps it in a split of the requested axis', () => {
    expect(shape(splitLeaf(leaf('p1'), 'p1', 'p2', 'right'))).toEqual({ row: ['p1', 'p2'] });
    expect(shape(splitLeaf(leaf('p1'), 'p1', 'p2', 'left'))).toEqual({ row: ['p2', 'p1'] });
    expect(shape(splitLeaf(leaf('p1'), 'p1', 'p2', 'down'))).toEqual({ column: ['p1', 'p2'] });
    expect(shape(splitLeaf(leaf('p1'), 'p1', 'p2', 'up'))).toEqual({ column: ['p2', 'p1'] });
  });

  it('along the parent axis inserts a SIBLING - a row of two becomes a row of three, not a nested row', () => {
    const tree = row('', leaf('p1'), leaf('p2'));
    const right = splitLeaf(tree, 'p1', 'p3', 'right');
    expect(shape(right)).toEqual({ row: ['p1', 'p3', 'p2'] });
    expect((right as SplitNode).path).toBe(''); // the existing split, so its remembered sizes survive
    expect(shape(splitLeaf(tree, 'p2', 'p3', 'left'))).toEqual({ row: ['p1', 'p3', 'p2'] });
    expect(shape(splitLeaf(tree, 'p2', 'p3', 'right'))).toEqual({ row: ['p1', 'p2', 'p3'] });
  });

  it('across the parent axis wraps the target leaf in a new split with a fresh, unique path', () => {
    const tree = row('', leaf('p1'), leaf('p2'));
    const out = splitLeaf(tree, 'p2', 'p3', 'down') as SplitNode;
    expect(shape(out)).toEqual({ row: ['p1', { column: ['p2', 'p3'] }] });
    const inner = out.children[1] as SplitNode;
    expect(inner.path).not.toBe('');
    const again = splitLeaf(tree, 'p2', 'p3', 'down') as SplitNode;
    expect((again.children[1] as SplitNode).path).not.toBe(inner.path);
  });

  it('reaches into nested splits', () => {
    const out = splitLeaf(PLAY_LAYOUTS['triple-half'].root, 'p3', 'p4', 'down');
    expect(shape(out)).toEqual({ row: ['p1', { column: ['p2', 'p3', 'p4'] }] });
    const wrapped = splitLeaf(PLAY_LAYOUTS['triple-half'].root, 'p3', 'p4', 'right');
    expect(shape(wrapped)).toEqual({ row: ['p1', { column: ['p2', { row: ['p3', 'p4'] }] }] });
  });

  it('does not mutate the input (a preset constant must never change)', () => {
    const before = JSON.stringify(PLAY_LAYOUTS['triple-half'].root);
    splitLeaf(PLAY_LAYOUTS['triple-half'].root, 'p2', 'p4', 'down');
    splitLeaf(PLAY_LAYOUTS['triple-half'].root, 'p1', 'p4', 'left');
    expect(JSON.stringify(PLAY_LAYOUTS['triple-half'].root)).toBe(before);
  });
});

describe('removeLeaf', () => {
  it('drops the leaf from its split', () => {
    expect(shape(removeLeaf(row('', leaf('p1'), leaf('p2'), leaf('p3')), 'p2')!)).toEqual({ row: ['p1', 'p3'] });
  });

  it('collapses a split left with one child into that child', () => {
    expect(removeLeaf(row('', leaf('p1'), leaf('p2')), 'p1')).toEqual(leaf('p2'));
    const out = removeLeaf(PLAY_LAYOUTS['triple-half'].root, 'p3');
    expect(shape(out!)).toEqual({ row: ['p1', 'p2'] });
  });

  it('keeps the surviving splits and their paths (sizes stay attached)', () => {
    const out = removeLeaf(PLAY_LAYOUTS.quad.root, 'p4') as SplitNode;
    expect(out.path).toBe('');
    expect((out.children[0] as SplitNode).path).toBe('0');
    expect(out.children[1]).toEqual(leaf('p3'));
  });

  it('returns null when the tree would be empty', () => {
    expect(removeLeaf(leaf('p1'), 'p1')).toBeNull();
  });

  it('is a no-op for a slot that is not in the tree', () => {
    const tree = PLAY_LAYOUTS.quad.root;
    expect(removeLeaf(tree, 'p7')).toEqual(tree);
  });
});

describe('moveLeaf (dropping a pane on another pane\'s edge)', () => {
  it('moves the pane, keeping its slot id, to the requested side of the target', () => {
    const tree = row('', leaf('p1'), leaf('p2'), leaf('p3'));
    expect(shape(moveLeaf(tree, 'p1', 'p3', 'right')!)).toEqual({ row: ['p2', 'p3', 'p1'] });
    expect(shape(moveLeaf(tree, 'p3', 'p1', 'left')!)).toEqual({ row: ['p3', 'p1', 'p2'] });
  });

  it('moving onto a perpendicular edge nests the target with the moved pane', () => {
    const tree = row('', leaf('p1'), leaf('p2'), leaf('p3'));
    expect(shape(moveLeaf(tree, 'p1', 'p2', 'down')!)).toEqual({ row: [{ column: ['p2', 'p1'] }, 'p3'] });
  });

  it('collapses the split the pane left behind', () => {
    // p3 leaves the column it shared with p2; that column collapses into p2.
    const out = moveLeaf(PLAY_LAYOUTS['triple-half'].root, 'p3', 'p1', 'up')!;
    expect(shape(out)).toEqual({ row: [{ column: ['p3', 'p1'] }, 'p2'] });
  });

  it('keeps the same set of slots', () => {
    const out = moveLeaf(PLAY_LAYOUTS.quad.root, 'p1', 'p4', 'right')!;
    expect([...visibleSlotsOf(out)].sort()).toEqual(['p1', 'p2', 'p3', 'p4']);
  });

  it('is a no-op (null) for the same pane, or a slot not in the tree', () => {
    const tree = cloneTree(PLAY_LAYOUTS['double-row'].root);
    expect(moveLeaf(tree, 'p1', 'p1', 'left')).toBeNull();
    expect(moveLeaf(tree, 'p5', 'p1', 'left')).toBeNull();
    expect(moveLeaf(tree, 'p1', 'p5', 'left')).toBeNull();
  });
});
