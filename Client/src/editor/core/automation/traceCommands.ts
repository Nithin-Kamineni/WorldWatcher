/** Phase 6 automation: trace images (reference pictures, NEVER exported). The same calls as the
 * "Trace image…" menu and the trace options panel (overlay/traceActions.ts): one undo step each.
 * `trace.add` takes an asset id, or an image URL / data URL that the host uploads through the
 * normal asset upload (AutomationHost.uploadImage). */
import type { TraceBlend, TraceItem } from '../document/overlays';
import { addTrace, removeTrace, traceItem, traceItems, updateTrace, type TracePatch } from '../overlay/traceActions';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const BLEND = S.oneOf(['normal', 'multiply', 'screen', 'overlay'], 'Blend mode.');
const FIELDS = {
  cx: S.num('Centre x, image px.'),
  cy: S.num('Centre y, image px.'),
  scale: S.num('Image px per source px.', { minimum: 0.001, maximum: 1024 }),
  rotation: S.num('Degrees clockwise.'),
  opacity: S.num('0..1 (a new trace defaults to 0.5).', { minimum: 0, maximum: 1 }),
  blend: BLEND,
  above: S.bool('Draw over everything (default: above the map, under the grid / labels / overlays).'),
};

interface Fields {
  cx?: number;
  cy?: number;
  scale?: number;
  rotation?: number;
  opacity?: number;
  blend?: TraceBlend;
  above?: boolean;
}

const view = (t: TraceItem) => ({ id: t.id, layer: t.layer, assetId: t.assetId, cx: t.cx, cy: t.cy, scale: t.scale, rotation: ((t.rot ?? 0) * 180) / Math.PI, opacity: t.opacity ?? 0.5, blend: t.blend ?? 'normal', above: !!t.above, locked: !!t.locked, z: t.z ?? 0 });

export function registerTraceCommands(r: CommandRegistry): void {
  r.register<Record<string, never>>({
    name: 'trace.list',
    writes: [],
    description: 'The open map\'s trace images (reference pictures to trace over; never exported).',
    args: S.obj({}),
    run: (ctx) => ({ traces: traceItems(ctx.editor()).map(view) }),
  });

  r.register<Fields & { assetId?: string; url?: string; name?: string; width?: number; height?: number }>({
    name: 'trace.add',
    description:
      'Add a trace image (one undo step; makes an Overlays layer on first use): `assetId` of an uploaded image, or `url` (http(s) or a data: URL) to upload first. Centred on the canvas and contain-fitted unless cx / cy / scale say otherwise. Returns the trace.',
    args: S.obj({
      assetId: S.str('An `assets` row id (an image).', { minLength: 1 }),
      url: S.str('Image URL or data URL to upload instead.', { minLength: 1 }),
      name: S.str('File name for the upload (default trace.png).'),
      width: S.int('The picture\'s natural width, if known with assetId (for fitting).', { minimum: 1 }),
      height: S.int('Natural height.', { minimum: 1 }),
      ...FIELDS,
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      let assetId = a.assetId;
      let width = a.width ?? null;
      let height = a.height ?? null;
      if (!assetId) {
        if (!a.url) throw new AutomationError('trace.add needs assetId or url.');
        if (!ctx.host.uploadImage) throw new AutomationError('This host cannot upload images; upload it first and pass assetId.');
        const up = await ctx.host.uploadImage(a.url, a.name);
        assetId = up.assetId;
        width = up.width;
        height = up.height;
      }
      const id = await addTrace(ed, { assetId, width, height, cx: a.cx, cy: a.cy, scale: a.scale, rot: a.rotation ? (a.rotation * Math.PI) / 180 : undefined, opacity: a.opacity, blend: a.blend, above: a.above });
      const t = id ? traceItem(ed, id) : undefined;
      if (!t) throw new AutomationError('Could not add the trace image (is the Overlays layer locked or hidden?).');
      return view(t);
    },
  });

  r.register<Fields & { id: string; locked?: boolean }>({
    name: 'trace.update',
    description: 'Change a trace image: position, scale, rotation (degrees), opacity, blend, above / below, locked (one undo step).',
    args: S.obj({ id: S.str('Trace id (trace.list).', { minLength: 1 }), ...FIELDS, locked: S.bool('Locked traces can\'t be dragged.') }, ['id']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!traceItem(ed, a.id)) throw new AutomationError(`No trace image "${a.id}".`);
      const p: TracePatch = {};
      if (a.cx !== undefined) p.cx = a.cx;
      if (a.cy !== undefined) p.cy = a.cy;
      if (a.scale !== undefined) p.scale = a.scale;
      if (a.rotation !== undefined) p.rot = (a.rotation * Math.PI) / 180;
      if (a.opacity !== undefined) p.opacity = a.opacity;
      if (a.blend !== undefined) p.blend = a.blend;
      if (a.above !== undefined) p.above = a.above;
      if (a.locked !== undefined) p.locked = a.locked;
      if (!Object.keys(p).length) throw new AutomationError('trace.update needs at least one field.');
      await updateTrace(ed, a.id, p);
      return view(traceItem(ed, a.id)!);
    },
  });

  r.register<{ id: string }>({
    name: 'trace.remove',
    description: 'Remove a trace image from the map (one undo step; the uploaded asset stays).',
    args: S.obj({ id: S.str('Trace id (trace.list).', { minLength: 1 }) }, ['id']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      if (!traceItem(ed, a.id)) throw new AutomationError(`No trace image "${a.id}".`);
      await removeTrace(ed, a.id);
      return { removed: a.id };
    },
  });
}
