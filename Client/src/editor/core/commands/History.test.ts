import { describe, expect, it } from 'vitest';
import { History, MemorySpillStore, groupLabel, type Command, type SpillStore } from './History';

/** A counter command with a fake payload of `size` bytes that can spill. */
class Bump implements Command<{ n: number }> {
  readonly label: string;
  private payload: Uint8Array | null;
  readonly size: number;
  constructor(label: string, size: number) {
    this.label = label;
    this.size = size;
    this.payload = new Uint8Array(size).fill(7);
  }
  ramBytes() {
    return this.payload ? this.payload.length : 0;
  }
  undo(ctx: { n: number }) {
    if (!this.payload) throw new Error('undo while spilled');
    ctx.n--;
  }
  redo(ctx: { n: number }) {
    if (!this.payload) throw new Error('redo while spilled');
    ctx.n++;
  }
  async spill(store: SpillStore, key: string) {
    await store.put(key, this.payload!);
    const n = this.payload!.length;
    this.payload = null;
    return n;
  }
  async unspill(store: SpillStore, key: string) {
    this.payload = await store.get(key);
    await store.delete(key);
  }
  async dispose(store: SpillStore, key: string) {
    await store.delete(key);
  }
}

function setup(ramCap = 1000, diskCap = 10_000) {
  const store = new MemorySpillStore();
  const dropped: number[] = [];
  const h = new History<{ n: number }>({ ramCapBytes: ramCap, diskCapBytes: diskCap, spill: store, onDropped: (n) => dropped.push(n) });
  return { h, store, dropped, ctx: { n: 0 } };
}

async function apply(h: History<{ n: number }>, ctx: { n: number }, cmd: Bump) {
  cmd.redo(ctx);
  await h.push(cmd);
}

describe('History', () => {
  it('undo and redo move the cursor and the state', async () => {
    const { h, ctx } = setup();
    await apply(h, ctx, new Bump('a', 10));
    await apply(h, ctx, new Bump('b', 10));
    expect(ctx.n).toBe(2);
    expect(await h.undo(ctx)).toBe(true);
    expect(ctx.n).toBe(1);
    expect(h.canRedo).toBe(true);
    expect(await h.redo(ctx)).toBe(true);
    expect(ctx.n).toBe(2);
    expect(await h.redo(ctx)).toBe(false);
    expect(h.snapshot()).toMatchObject({ labels: ['a', 'b'], cursor: 2 });
  });

  it('a new command discards the redo branch', async () => {
    const { h, ctx } = setup();
    await apply(h, ctx, new Bump('a', 10));
    await apply(h, ctx, new Bump('b', 10));
    await h.undo(ctx);
    await apply(h, ctx, new Bump('c', 10));
    expect(h.snapshot().labels).toEqual(['a', 'c']);
    expect(h.canRedo).toBe(false);
  });

  it('past the RAM cap the OLDEST entries spill to disk, and come back for undo (S6)', async () => {
    const { h, ctx, store } = setup(1000);
    for (const l of ['a', 'b', 'c', 'd']) await apply(h, ctx, new Bump(l, 400));
    const snap = h.snapshot();
    expect(snap.ramBytes).toBeLessThanOrEqual(1000);
    expect(snap.spilled).toBe(2); // a and b
    expect(store.data.size).toBe(2);
    // Undo all the way back: every spilled entry is read back first.
    for (let i = 0; i < 4; i++) expect(await h.undo(ctx)).toBe(true);
    expect(ctx.n).toBe(0);
    // And redo all the way forward again.
    for (let i = 0; i < 4; i++) expect(await h.redo(ctx)).toBe(true);
    expect(ctx.n).toBe(4);
  });

  it('only past the disk cap are the oldest steps dropped - and it says so', async () => {
    const { h, ctx, dropped } = setup(100, 900);
    for (let i = 0; i < 6; i++) await apply(h, ctx, new Bump(`s${i}`, 400));
    expect(dropped.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    const snap = h.snapshot();
    expect(snap.diskBytes).toBeLessThanOrEqual(900);
    expect(snap.labels[snap.labels.length - 1]).toBe('s5');
    expect(snap.cursor).toBe(snap.labels.length);
  });

  it('undo presses queue and run in order, never concurrently', async () => {
    const { h, ctx } = setup();
    for (let i = 0; i < 5; i++) await apply(h, ctx, new Bump(`s${i}`, 10));
    await Promise.all([h.undo(ctx), h.undo(ctx), h.undo(ctx)]);
    expect(ctx.n).toBe(2);
    await h.goTo(ctx, 5);
    expect(ctx.n).toBe(5);
    await h.goTo(ctx, 0);
    expect(ctx.n).toBe(0);
  });

  it('discarding a redo branch deletes its spilled data', async () => {
    const { h, ctx, store } = setup(100);
    for (let i = 0; i < 3; i++) await apply(h, ctx, new Bump(`s${i}`, 400));
    await h.goTo(ctx, 0);
    const before = store.data.size;
    await apply(h, ctx, new Bump('new', 10));
    expect(store.data.size).toBeLessThanOrEqual(before);
    expect(h.snapshot().labels).toEqual(['new']);
  });

  it('a group records everything pushed into it as ONE step, tagged with its source', async () => {
    const { h, ctx } = setup();
    await apply(h, ctx, new Bump('user', 10));
    h.beginGroup({ source: 'automation' });
    expect(h.grouping).toBe(true);
    await apply(h, ctx, new Bump('a', 10));
    await apply(h, ctx, new Bump('b', 10));
    // Undo is refused while the group is half built.
    expect(await h.undo(ctx)).toBe(false);
    expect(ctx.n).toBe(3);
    expect(await h.endGroup()).toBe(true);
    const snap = h.snapshot();
    expect(snap.labels).toEqual(['user', 'a and b (via automation)']);
    expect(snap.sources).toEqual([null, 'automation']);
    expect(await h.undo(ctx)).toBe(true);
    expect(ctx.n).toBe(1); // both a and b
    expect(await h.redo(ctx)).toBe(true);
    expect(ctx.n).toBe(3);
  });

  it('an empty group records nothing; an explicit label wins; groups spill and restore', async () => {
    const { h, ctx, store } = setup(100);
    h.beginGroup({ source: 'automation' });
    expect(await h.endGroup()).toBe(false);
    expect(h.snapshot().labels).toEqual([]);
    h.beginGroup({ label: 'Paint a forest', source: 'automation' });
    for (const l of ['x', 'y', 'z', 'w']) await apply(h, ctx, new Bump(l, 400));
    await h.endGroup();
    await apply(h, ctx, new Bump('later', 400));
    expect(h.snapshot().labels[0]).toBe('Paint a forest (via automation)');
    expect(h.snapshot().spilled).toBeGreaterThan(0);
    expect(store.data.size).toBeGreaterThan(0);
    await h.goTo(ctx, 0);
    expect(ctx.n).toBe(0);
    await h.goTo(ctx, 2);
    expect(ctx.n).toBe(5);
  });

  it('a push queued before endGroup still joins the group (decided at call time)', async () => {
    const { h, ctx } = setup();
    h.beginGroup({});
    const cmd = new Bump('late', 10);
    cmd.redo(ctx);
    const pushed = h.push(cmd);
    const ended = h.endGroup();
    await Promise.all([pushed, ended]);
    expect(h.snapshot().labels).toEqual(['late']);
  });
});

describe('groupLabel (ED5a 10)', () => {
  const L = (...labels: string[]) => groupLabel(labels.map((label) => ({ label })));
  it('reads like a sentence, not a comma list', () => {
    expect(L('Paint Forest')).toBe('Paint Forest');
    expect(L('Add path', 'Add path', 'Add path')).toBe('Add path ×3');
    expect(L('Add layer "Overlays"', 'Add frame')).toBe('Add frame');
    expect(L('Add layer "B"')).toBe('Add layer "B"');
    expect(L('Paint Forest', 'Paint Land')).toBe('Paint Forest and Paint Land');
    expect(L('Generate landmass', 'Set theme', 'Add label', 'Add label')).toBe('Generate landmass and 2 more steps');
  });
});

describe('History.discardRedo (ED1ba 8)', () => {
  it('drops the redo branch for good', async () => {
    const h = new History<{ n: number }>({ ramCapBytes: 1 << 20, diskCapBytes: 1 << 30, spill: new MemorySpillStore() });
    const ctx = { n: 0 };
    const cmd = (label: string): Command<{ n: number }> => ({ label, ramBytes: () => 1, undo: (c) => void c.n--, redo: (c) => void c.n++ });
    ctx.n++;
    await h.push(cmd('a'));
    await h.undo(ctx);
    expect(h.canRedo).toBe(true);
    expect(await h.discardRedo()).toBe(1);
    expect(h.canRedo).toBe(false);
    expect(h.snapshot().labels).toEqual([]);
  });
});

describe('History map-chat steps (Plan/11 UI9)', () => {
  it('a chat group reads "Map chat: …", never "(via automation)"', async () => {
    const { h, ctx } = setup();
    h.beginGroup({ label: 'Islands · Raise land', source: 'chat' });
    await apply(h, ctx, new Bump('a', 10));
    await h.endGroup();
    h.beginGroup({ label: 'Map chat: Islands · Rivers', source: 'chat' });
    await apply(h, ctx, new Bump('b', 10));
    await h.endGroup();
    expect(h.snapshot().labels).toEqual(['Map chat: Islands · Raise land', 'Map chat: Islands · Rivers']);
    expect(h.snapshot().sources).toEqual(['chat', 'chat']);
  });

  it('mergeLast folds the newest n steps into ONE step; undo/redo move all of them', async () => {
    const { h, ctx } = setup();
    await apply(h, ctx, new Bump('user', 10));
    for (const l of ['a', 'b', 'c']) await apply(h, ctx, new Bump(l, 10));
    expect(await h.mergeLast(3, { label: 'Map chat: Islands', source: 'chat' })).toBe(true);
    const snap = h.snapshot();
    expect(snap.labels).toEqual(['user', 'Map chat: Islands']);
    expect(snap.sources).toEqual([null, 'chat']);
    expect(snap.cursor).toBe(2);
    expect(ctx.n).toBe(4);
    await h.undo(ctx);
    expect(ctx.n).toBe(1);
    await h.redo(ctx);
    expect(ctx.n).toBe(4);
  });

  it('mergeLast reads spilled entries back first, and the merged step spills and restores', async () => {
    const { h, ctx, store } = setup(500);
    for (const l of ['a', 'b', 'c', 'd']) await apply(h, ctx, new Bump(l, 300));
    expect(h.snapshot().spilled).toBeGreaterThan(0);
    await h.mergeLast(4, { label: 'Map chat: Big' });
    // Caps are enforced again: the merged 1200 B step is over the 500 B cap, so it spilled whole.
    expect(h.snapshot().labels).toEqual(['Map chat: Big']);
    expect(h.snapshot().spilled).toBe(1);
    expect(store.data.size).toBe(4);
    await h.undo(ctx);
    expect(ctx.n).toBe(0);
    await h.redo(ctx);
    expect(ctx.n).toBe(4);
  });

  it('mergeLast clamps n, merges nothing for 0, and refuses a redo branch or an open group', async () => {
    const { h, ctx } = setup();
    expect(await h.mergeLast(2, { label: 'x' })).toBe(false);
    await apply(h, ctx, new Bump('a', 10));
    await apply(h, ctx, new Bump('b', 10));
    expect(await h.mergeLast(0, { label: 'x' })).toBe(false);
    await h.undo(ctx);
    await expect(h.mergeLast(1, { label: 'x' })).rejects.toThrow(/redo branch/);
    await h.redo(ctx);
    h.beginGroup({});
    await expect(h.mergeLast(1, { label: 'x' })).rejects.toThrow(/group/);
    await h.endGroup();
    expect(await h.mergeLast(9, { label: 'All' })).toBe(true);
    expect(h.snapshot().labels).toEqual(['All']);
  });
});
