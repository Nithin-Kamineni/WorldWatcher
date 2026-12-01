import { describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import {
  ACTIVITY_MAX_ARGS_CHARS,
  ACTIVITY_MAX_CALLS,
  ActivityLog,
  activityLogFor,
  activitySourceKind,
  batchLabel,
  entryCommandsJson,
  filterActivity,
  isLatestStep,
  type ActivityInput,
} from './activityLog';
import { createAutomationRegistry, type AutomationHost } from './index';

const input = (over: Partial<ActivityInput> = {}): ActivityInput => ({
  at: 1000,
  source: 'automation',
  label: 'Batch',
  calls: [{ name: 'layer.add', args: { kind: 'colourPaint' }, ok: true, ms: 3.4 }],
  ok: true,
  steps: 1,
  ms: 5,
  ...over,
});

describe('ActivityLog (Plan/11 §5.6, ED1ba 5)', () => {
  it('maps sources to the four filter families; chat is reserved', () => {
    expect(activitySourceKind('palette')).toBe('palette');
    expect(activitySourceKind('automation')).toBe('bridge');
    expect(activitySourceKind(undefined)).toBe('bridge');
    expect(activitySourceKind('template')).toBe('template');
    expect(activitySourceKind('new-map')).toBe('template');
    expect(activitySourceKind('chat')).toBe('chat');
  });

  it('is a bounded ring, newest first, and tells listeners once per batch', () => {
    const log = new ActivityLog(3);
    let heard = 0;
    const off = log.subscribe(() => heard++);
    for (let i = 1; i <= 5; i++) log.add(input({ label: `b${i}`, at: i }));
    expect(log.size).toBe(3);
    expect(log.list().map((e) => e.label)).toEqual(['b5', 'b4', 'b3']);
    expect(heard).toBe(5);
    expect(log.list()[0].kind).toBe('bridge');
    expect(log.list()[0].calls[0]).toEqual({ name: 'layer.add', argsJson: '{"kind":"colourPaint"}', ok: true, ms: 3 });
    off();
    log.add(input());
    expect(heard).toBe(5);
  });

  it('bounds the calls and the argument JSON it keeps', () => {
    const log = new ActivityLog();
    const many = Array.from({ length: ACTIVITY_MAX_CALLS + 7 }, (_, i) => ({ name: 'label.add', args: { i }, ok: true, ms: 1 }));
    const e = log.add(input({ calls: many }));
    expect(e.calls).toHaveLength(ACTIVITY_MAX_CALLS);
    expect(e.omittedCalls).toBe(7);
    const big = log.add(input({ calls: [{ name: 'scatter.fill', args: { polygon: Array.from({ length: 5000 }, (_, i) => i) }, ok: true, ms: 1 }] }));
    expect(big.calls[0].argsJson.length).toBe(ACTIVITY_MAX_ARGS_CHARS);
    expect(big.calls[0].argsTruncated).toBe(true);
    // A cycle never throws.
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(log.add(input({ calls: [{ name: 'x', args: cyclic, ok: true, ms: 0 }] })).calls[0].argsJson).toMatch(/could not be shown/);
  });

  it('folds back-to-back identical read-only batches into one row', () => {
    const log = new ActivityLog();
    const poll = () => input({ steps: 0, calls: [{ name: 'select.get', args: {}, ok: true, ms: 0 }], label: 'select.get' });
    log.add(poll());
    log.add({ ...poll(), at: 2000 });
    log.add({ ...poll(), at: 3000 });
    expect(log.size).toBe(1);
    expect(log.list()[0]).toMatchObject({ repeat: 3, at: 3000 });
    log.add(input()); // a real edit breaks the run
    log.add(poll());
    expect(log.size).toBe(3);
  });

  it('labels, filters, copies and knows when its step is still the newest', () => {
    expect(batchLabel(['label.add', 'label.add', 'label.add'])).toBe('label.add ×3');
    expect(batchLabel(['scatter.fill', 'a', 'b'])).toBe('scatter.fill and 2 more');
    const log = new ActivityLog();
    log.add(input({ source: 'palette' }));
    log.add(input({ source: 'automation' }));
    expect(filterActivity(log.list(), new Set(['palette'])).map((e) => e.kind)).toEqual(['palette']);
    expect(filterActivity(log.list(), new Set())).toHaveLength(2);
    expect(JSON.parse(entryCommandsJson(log.list()[0]))).toEqual({ label: 'Batch', commands: [{ name: 'layer.add', args: { kind: 'colourPaint' } }] });

    const e = { ok: true, steps: 1, history: { cursor: 2, at: 50, label: 'Paint (via automation)' } };
    expect(isLatestStep(e, { labels: ['x', 'Paint (via automation)'], times: [10, 50], cursor: 2 })).toBe(true);
    expect(isLatestStep(e, { labels: ['x', 'Paint (via automation)', 'y'], times: [10, 50, 60], cursor: 3 })).toBe(false); // something came after
    expect(isLatestStep(e, { labels: ['x', 'Paint (via automation)'], times: [10, 50], cursor: 1 })).toBe(false); // already undone
    expect(isLatestStep({ ...e, steps: 2 }, { labels: ['x', 'Paint (via automation)'], times: [10, 50], cursor: 2 })).toBe(false); // a barrier split it
  });
});

class NoServer implements ProjectApi {
  async saveDocument() {
    return { revision: 2 };
  }
  async missingTiles() {
    return [];
  }
  async putTile() {}
  async fetchTiles() {
    return new Map<string, Uint8Array>();
  }
}

describe('runBatch records every batch in the map Activity log', () => {
  it('records successes with their history step, failures with where they failed, and skips log:false', async () => {
    const ed = await Editor.open(
      { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 2048, height: 1024 }) },
      { api: new NoServer(), codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
    );
    registerBuiltinTools(ed);
    const host = { editor: () => ed, viewSize: () => ({ width: 800, height: 400 }) } as unknown as AutomationHost;
    const registry = createAutomationRegistry();
    const log = activityLogFor(ed);

    const ok = await registry.runBatch(host, [{ name: 'layer.add', args: { kind: 'colourPaint', name: 'Forest' } }], { source: 'palette' });
    expect(ok.ok).toBe(true);
    let row = log.list()[0];
    expect(row).toMatchObject({ kind: 'palette', ok: true, steps: 1 });
    expect(row.calls.map((c) => c.name)).toEqual(['layer.add']);
    expect(row.label).toBe(ed.history.snapshot().labels.at(-1));
    expect(isLatestStep(row, ed.history.snapshot())).toBe(true);

    const bad = await registry.runBatch(host, [
      { name: 'layer.add', args: { kind: 'colourPaint', name: 'Doomed' } },
      { name: 'layer.set', args: { layerId: 'land', locked: true } },
      { name: 'stroke', args: { layerId: 'land', points: [{ x: 0, y: 0 }, { x: 40, y: 40 }] } },
    ]);
    expect(bad.ok).toBe(false);
    row = log.list()[0];
    expect(row).toMatchObject({ kind: 'bridge', ok: false, failedIndex: 2, rolledBack: true, steps: 0 });
    expect(row.calls).toHaveLength(3);
    expect(row.calls[2].ok).toBe(false);
    expect(row.calls[2].error).toMatch(/locked/);
    // The earlier palette step is the newest again after the rollback.
    expect(isLatestStep(log.list()[1], ed.history.snapshot())).toBe(true);

    const before = log.size;
    await registry.runBatch(host, [{ name: 'select.get' }], { source: 'palette', log: false });
    expect(log.size).toBe(before);
    ed.dispose();
  });
});
