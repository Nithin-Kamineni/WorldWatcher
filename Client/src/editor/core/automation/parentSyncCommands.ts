/** Plan 12 S5 automation: "Part of my world" sync - the same code paths as the Map menu's "Update
 * from parent", "Push to parent…" and "Update maps above automatically"
 * (editor/io/parentSyncIo.ts through `AutomationHost.parentSync`).
 *
 * Not map-chat vocabulary: these write OTHER projects (the maps above), which a chat plan's local
 * rewind / replay could never take back. */
import type { Editor } from '../Editor';
import type { PushPlan, SyncDecision } from '../atlas/parentSync';
import { planClashes, planMapsToUpdate } from '../atlas/parentSync';
import { pushUpEnabled } from '../document/parentLink';
import { AutomationError, type AutomationContext, type CommandRegistry } from './registry';
import { S, type JsonSchema } from './schema';

export interface ParentSyncHost {
  /** Flow down now (one undo step when anything changed). */
  pull(editor: Editor): Promise<{ changed: number; kept: number; established: boolean; parentName: string }>;
  /** Simulate a push up the chain; writes nothing. */
  plan(editor: Editor, decisions: Record<string, SyncDecision>): Promise<PushPlan>;
  /** Push up the chain with these clash decisions. */
  push(editor: Editor, decisions: Record<string, SyncDecision>): Promise<{ plan: PushPlan; updated: string[]; clashes: number }>;
}

function host(ctx: AutomationContext): { ed: Editor; h: ParentSyncHost } {
  const ed = ctx.editor();
  if (!ed.doc.parent) throw new AutomationError('The open map is not part of a bigger map (it has no parent).');
  const h = ctx.host.parentSync;
  if (!h) throw new AutomationError('This host cannot sync with parent maps.');
  return { ed, h };
}

/** The plan as JSON: no preview bytes. */
export function planJson(plan: PushPlan): Record<string, unknown> {
  return {
    child: plan.child,
    chain: plan.chain,
    mapsToUpdate: planMapsToUpdate(plan),
    clashes: planClashes(plan).map((c) => c.id),
    levels: plan.levels.map((l) => ({
      level: l.level,
      projectId: l.projectId,
      name: l.name,
      changes: l.changes.filter((c) => !c.tooSmall).map((c) => ({ id: c.id, kind: c.kind, what: c.what, clash: c.clash, mergeable: c.mergeable, ...(c.bbox ? { bbox: c.bbox } : {}) })),
      clashes: l.changes.filter((c) => c.clash && !c.tooSmall).map((c) => c.id),
      tooSmall: l.changes.filter((c) => c.tooSmall).map((c) => ({ id: c.id, what: c.what })),
    })),
  };
}

/** Free-form keys (clash ids), each one of three values. */
const DECISIONS: JsonSchema = {
  type: 'object',
  description: "Clash id (from parent.pushPlan's `clashes`) -> 'parent' (keep the map above's version), 'child' (use this map's) or 'merge' (rasters only: max for land / water / unexplored, average for heights and paint). A clash without one takes 'child'.",
  properties: {},
  additionalProperties: S.oneOf(['parent', 'child', 'merge'], 'Decision.'),
};

export function registerParentSyncCommands(r: CommandRegistry): void {
  r.register<Record<string, never>>({
    name: 'parent.pull',
    description:
      "Bring the parent map's SAVED edits down into the open child map: tiles / paths / territories only the parent changed since the last sync are replaced, ones changed on both maps keep the child's version; feature names merge. ONE undo step \"Updated from <parent>\" when anything changed. A map with no sync base yet just records one. Returns { changed, kept, established, parentName }.",
    args: S.obj({}),
    writes: ['land', 'water', 'elevation', 'ground', 'unexplored', 'paths', 'territories', 'labels'],
    run: async (ctx) => {
      const { ed, h } = host(ctx);
      return h.pull(ed);
    },
  });

  r.register<{ decisions?: Record<string, SyncDecision> }>({
    name: 'parent.pushPlan',
    description:
      'What pushing the open child map up its chain (parent, grandparent, ...) would do, written nowhere: per ancestor its changes, the clashes (same spot changed on both maps since the last sync) and what is too small to show there. Returns { child, chain, mapsToUpdate, clashes: [id], levels: [{ level, projectId, name, changes, clashes, tooSmall }] }.',
    args: S.obj({ decisions: DECISIONS }),
    writes: [],
    run: async (ctx, a) => {
      const { ed, h } = host(ctx);
      return planJson(await h.plan(ed, a.decisions ?? {}));
    },
  });

  r.register<{ decisions?: Record<string, SyncDecision> }>({
    name: 'parent.push',
    description:
      "Push the open child map's edits up the whole chain now (the maps above are saved on the server; this map's sync base is updated, not an undo step - a 'parent' decision also puts the parent's version back here as one undo step). Returns { updated: [map names], clashes, plan }.",
    args: S.obj({ decisions: DECISIONS }),
    writes: ['land', 'water', 'elevation', 'ground', 'unexplored', 'paths', 'territories'],
    barrier: true,
    run: async (ctx, a) => {
      const { ed, h } = host(ctx);
      const out = await h.push(ed, a.decisions ?? {});
      return { updated: out.updated, clashes: out.clashes, plan: planJson(out.plan) };
    },
  });

  r.register<{ on: boolean }>({
    name: 'parent.setPushUp',
    description: "Turn this child map's automatic push-up on or off (\"Update maps above automatically\": on save, edits go up the chain wherever nothing clashes). A setting, not an undo step. Returns { pushUp }.",
    args: S.obj({ on: S.bool('On (default for every child map) or off (only the manual Push to parent).') }, ['on']),
    writes: [],
    run: (ctx, a) => {
      const ed = ctx.editor();
      if (!ed.doc.parent) throw new AutomationError('The open map is not part of a bigger map (it has no parent).');
      if (pushUpEnabled(ed.doc.parent) !== a.on) ed.writeDoc([{ path: ['parent', 'pushUp'], value: a.on }]);
      return { pushUp: a.on };
    },
  });
}
