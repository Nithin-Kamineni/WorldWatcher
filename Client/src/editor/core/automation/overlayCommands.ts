/** Phase 6 cartography overlay commands for the automation bridge: boxes / cartouches, the frame,
 * compass roses, windrose rhumb lines and scale bars. Each runs the same code as the box and
 * Cartography tools and their menu (overlay/overlayActions.ts) - one undo step per command, or
 * the batch's step. Rotations are degrees clockwise here (radians in the document). Pure. */
import { compassAssets, isSearchable } from '../assets/catalog';
import { findLayer } from '../document/createDocument';
import { BOX_TEXTURES, FRAME_TEXTURES, frameOf, normalizeOverlay, type OverlayItem, type OverlayKind } from '../document/overlays';
import type { Editor } from '../Editor';
import { ALL_FONT_FAMILIES } from '../labels/fonts';
import { overlayGeometry } from '../overlay/geometry';
import { BOX_STYLE_NAMES, CARTO_KINDS, addOverlay, clearFrame, deleteOverlays, orderOverlay, overlayCtx, overlayUi, patched, selectOverlay, setFrame, updateOverlay, type OverlayOrder } from '../overlay/overlayActions';
import { UNIT_NAMES, scaleBarLength } from '../overlay/scaleBar';
import { scaleBarDays } from '../overlay/scaleBarDays';
import { isTravelPace, TRAVEL_PACES } from '../../../utils/travelPaces';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const HEX = /^#[0-9a-fA-F]{6}$/;
const DEG = Math.PI / 180;
type Args = Record<string, unknown>;

const colour = (d: string) => S.str(`#rrggbb. ${d}`);
const rotation = S.num('Degrees clockwise, default 0.');
const opacity = S.num('0..1, default 1.', { minimum: 0, maximum: 1 });
const layer = S.str('An overlays layer id (default: the active / first one, else a new "Overlays" layer).');
const select = S.bool('Select it afterwards (default true).');

const boxFields = {
  cx: S.num('Centre x, world px.'),
  cy: S.num('Centre y.'),
  width: S.num('Width, px.', { minimum: 1 }),
  height: S.num('Height, px.', { minimum: 1 }),
  rotation,
  texture: S.oneOf(BOX_STYLE_NAMES, 'A WD box (or a frame used as a big cartouche). Default fancy_paper.'),
  tint: colour('Multiplied into the art; #ffffff = as drawn.'),
  marginScale: S.num('Scales the border art, default 1.', { minimum: 0.05, maximum: 32 }),
  opacity,
};
const compassFields = {
  x: S.num('Centre x, world px.'),
  y: S.num('Centre y.'),
  size: S.num('Diameter, px (default 9 % of the long edge).', { minimum: 8 }),
  rotation,
  assetId: S.str('A compass stamp id from overlay.styles (`compasses`), or "" for the built-in drawn rose.'),
  tint: colour('Tint, #ffffff = as drawn.'),
  colours: S.arr(S.str(), 'Custom-colour roses: three #rrggbb slot colours.', { minItems: 3, maxItems: 3 }),
  opacity,
};
const windroseFields = {
  x: S.num('Centre x, world px.'),
  y: S.num('Centre y.'),
  rotation,
  colour: colour('Line colour.'),
  lineWidth: S.num('px.', { minimum: 0.1 }),
  divisions: S.int('Rays, 4..64 (default 16).', { minimum: 4, maximum: 64 }),
  innerRadius: S.num('Rays start here, px (default 0).', { minimum: 0 }),
  outerRadius: S.num('Rays end here, px (default the canvas diagonal: past the map edge).', { minimum: 1 }),
  circles: S.int('Concentric circles, 0..16.', { minimum: 0, maximum: 16 }),
  fadeOut: S.num('0..1 of the ray that fades away (default 0.5).', { minimum: 0, maximum: 1 }),
  opacity,
};
const scaleBarFields = {
  x: S.num('Left end, world px.'),
  y: S.num('Bar centre line, world px.'),
  segmentUnits: S.num('Map units per segment (in the map units, see overlay.styles `units`).', { minimum: 0.0001 }),
  segments: S.int('1..20 (default 4).', { minimum: 1, maximum: 20 }),
  height: S.num('Bar height, px.', { minimum: 1 }),
  lineWidth: S.num('Outline / ticks, px (0 = none).', { minimum: 0 }),
  colours: S.arr(S.str(), '[segment A, segment B, line] as #rrggbb.', { minItems: 3, maxItems: 3 }),
  numbers: S.oneOf(['all', 'ends', 'none']),
  unitLabel: S.str('Text after the last number; "" = the map unit spelled out.'),
  font: S.oneOf(ALL_FONT_FAMILIES, 'Font family.'),
  fontSize: S.num('px.', { minimum: 4 }),
  fontColour: colour('Text colour.'),
  outline: S.any('Text outline: { width px, colour #rrggbb, opacity? } or null.'),
  daysPace: S.oneOf(
    TRAVEL_PACES.map((p) => p.id),
    'Also say how many days of travel the bar is at this pace (a caption + day ticks under it; needs km / mi units or a globe map). Omit = off; overlay.update takes null to turn it off.',
  ),
  opacity,
};

function checkColours(a: Args): void {
  if (a.daysPace !== undefined && a.daysPace !== null && !isTravelPace(a.daysPace)) throw new AutomationError(`daysPace "${String(a.daysPace)}" is not one of ${TRAVEL_PACES.map((p) => p.id).join(', ')}.`);
  for (const k of ['tint', 'colour', 'fontColour']) if (a[k] !== undefined && !HEX.test(String(a[k]))) throw new AutomationError(`${k} "${String(a[k])}" is not #rrggbb.`);
  for (const k of ['colours']) if (Array.isArray(a[k]) && !(a[k] as unknown[]).every((c) => HEX.test(String(c)))) throw new AutomationError(`${k} must be three #rrggbb colours.`);
}

function checkLayer(ed: Editor, id: unknown): void {
  if (id === undefined) return;
  const l = findLayer(ed.doc, String(id));
  if (!l) throw new AutomationError(`No layer "${String(id)}".`);
  if (l.kind !== 'overlays') throw new AutomationError(`"${l.name}" is a ${l.kind} layer, not an overlays layer.`);
}

/** Command args -> item fields (degrees -> radians, width / height -> half sizes, "" asset -> null). */
function toFields(a: Args): Args {
  const out: Args = { ...a };
  delete out.select;
  delete out.order;
  if (a.rotation !== undefined) {
    const r = Number(a.rotation) * DEG;
    out.rot = Math.atan2(Math.sin(r), Math.cos(r));
    delete out.rotation;
  }
  if (a.width !== undefined) {
    out.rx = Number(a.width) / 2;
    delete out.width;
  }
  if (a.height !== undefined && a.kind !== 'scaleBar') {
    out.ry = Number(a.height) / 2;
    delete out.height;
  }
  if (a.assetId === '') out.assetId = null;
  return out;
}

/** Item -> result: rotation in degrees, a box's width / height, and its bounds. */
export function overlayOut(ed: Editor, o: OverlayItem): Args {
  const { rot, ...rest } = o as OverlayItem & { rot?: number };
  const out: Args = { ...rest };
  if (o.kind === 'box' || o.kind === 'compass' || o.kind === 'windrose' || o.kind === 'trace') out.rotation = rot ? Math.round((rot / DEG) * 1000) / 1000 : 0;
  if (o.kind === 'box') {
    out.width = o.rx * 2;
    out.height = o.ry * 2;
  }
  const ctx = overlayCtx(ed);
  if (o.kind === 'scaleBar') {
    out.lengthPx = Math.round(scaleBarLength(o, ctx.perPixel) * 100) / 100;
    const days = scaleBarDays(o, ctx);
    if (days) out.days = { days: Math.round(days.days * 100) / 100, text: days.text, ticks: days.ticks.length };
  }
  const b = overlayGeometry(o, ctx).bounds;
  out.bounds = { x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY };
  return out;
}

function need(ed: Editor, id: string): OverlayItem {
  const o = ed.vectorItem('overlays', id);
  if (!o) throw new AutomationError(`No overlay "${id}".`);
  return o;
}

async function add(ed: Editor, kind: 'box' | 'compass' | 'windrose' | 'scaleBar', a: Args) {
  checkColours(a);
  checkLayer(ed, a.layer);
  if (kind === 'compass' && typeof a.assetId === 'string' && a.assetId) {
    await ed.assets.ensure([a.assetId]);
    if (!ed.assets.get(a.assetId)) throw new AutomationError(`No editor asset "${a.assetId}" (see overlay.styles).`);
  }
  const o = await addOverlay(ed, { ...toFields({ ...a, kind }), kind } as never);
  if (!o) throw new AutomationError(ed.vectorEditBlocker('overlays', (a.layer as string | undefined) ?? ed.activeLayerId) ?? `The ${kind} was not added (invalid fields?).`);
  if (a.select === false) selectOverlay(ed, null);
  return { id: o.id, layerId: o.layer, item: overlayOut(ed, o) };
}

export function registerOverlayCommands(r: CommandRegistry): void {
  r.register<Args>({
    name: 'box.add',
    writes: ['cartography', 'layers'],
    description:
      'Add a 9-patch text box / cartouche like the box tool (Shift+X): centre, width, height, rotation, a WD box texture (or a frame for a big cartouche), tint, margin scale. Boxes draw under the labels, so a label on one sits on it. One undo step. Returns { id, layerId, item }.',
    args: S.obj({ ...boxFields, layer, select }, ['cx', 'cy', 'width', 'height']),
    run: (ctx, a) => add(ctx.editor(), 'box', a),
  });

  r.register<Args>({
    name: 'box.update',
    description: 'Change a box: any of its fields, and/or stacking (`order`: front, forward, backward, back among the boxes of its layer). One undo step. Returns { item }.',
    args: S.obj({ id: S.str('Box id.', { minLength: 1 }), ...boxFields, order: S.oneOf(['front', 'forward', 'backward', 'back']) }, ['id']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const cur = need(ed, String(a.id));
      if (cur.kind !== 'box') throw new AutomationError(`"${cur.id}" is a ${cur.kind}, not a box - use overlay.update.`);
      return update(ed, cur, a);
    },
  });

  r.register<Args>({
    name: 'frame.set',
    writes: ['cartography', 'layers'],
    description: `Turn the map frame on and/or restyle it (one per map, round the whole canvas, exported): texture (${FRAME_TEXTURES.join(', ')}), tint, scale (1 = about 3 % of the long edge), opacity. One undo step. Returns { item }.`,
    args: S.obj({ texture: S.oneOf(FRAME_TEXTURES), tint: colour('Tint.'), scale: S.num('Thickness multiplier, default 1.', { minimum: 0.05, maximum: 32 }), opacity, layer }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      checkColours(a);
      checkLayer(ed, a.layer);
      const f = await setFrame(ed, a as never);
      if (!f) throw new AutomationError(ed.vectorEditBlocker('overlays', (a.layer as string | undefined) ?? frameOf(ed.doc.overlays)?.layer ?? ed.activeLayerId) ?? 'The frame was not set.');
      return { item: overlayOut(ed, frameOf(ed.doc.overlays) ?? f) };
    },
  });

  r.register<Record<string, never>>({
    name: 'frame.clear',
    description: 'Remove the map frame (no-op when there is none). One undo step. Returns { removed }.',
    args: S.obj({}),
    run: async (ctx) => ({ removed: await clearFrame(ctx.editor()) }),
  });

  r.register<Args>({
    name: 'compass.add',
    writes: ['cartography', 'layers'],
    description: 'Add a compass rose like the Cartography tool: a catalogue compass stamp (`assetId`, see overlay.styles) or the built-in drawn rose; size, rotation, tint, custom colours. One undo step. Returns { id, layerId, item }.',
    args: S.obj({ ...compassFields, layer, select }, ['x', 'y']),
    run: (ctx, a) => add(ctx.editor(), 'compass', a),
  });

  r.register<Args>({
    name: 'windrose.add',
    writes: ['cartography', 'layers'],
    description: 'Add windrose rhumb lines (WD windrose): `divisions` rays from the inner to the outer radius, fading out over `fadeOut`, optional circles. The default reach is past the map edge. One undo step. Returns { id, layerId, item }.',
    args: S.obj({ ...windroseFields, layer, select }, ['x', 'y']),
    run: (ctx, a) => add(ctx.editor(), 'windrose', a),
  });

  r.register<Args>({
    name: 'scaleBar.add',
    writes: ['cartography', 'layers'],
    description:
      'Add a scale bar tied to the map units (doc.canvas.units): `segments` alternating blocks of `segmentUnits` units each, numbers above the ticks, the unit name after the last one. `daysPace` (slow / normal / fast / mounted / boat / airship) adds travel days under it. Unset fields get a nice default for this map. One undo step. Returns { id, layerId, item } (item.lengthPx = the bar in image px; item.days = { days, text, ticks } when daysPace is on and the map has a real scale).',
    args: S.obj({ ...scaleBarFields, layer, select }, ['x', 'y']),
    run: (ctx, a) => add(ctx.editor(), 'scaleBar', a),
  });

  r.register<{ id: string; fields?: Args; order?: OverlayOrder }>({
    name: 'overlay.update',
    description:
      'Change any overlay (box, frame, compass, windrose, scaleBar): `fields` merges into it (the same names as the add commands; `rotation` in degrees, a box\'s width / height; null removes an optional field), and/or `order`. One undo step. Returns { item }.',
    args: S.obj({ id: S.str('Overlay id.', { minLength: 1 }), fields: S.any('Fields to change.'), order: S.oneOf(['front', 'forward', 'backward', 'back']) }, ['id']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const cur = need(ed, a.id);
      if (a.fields !== undefined && (typeof a.fields !== 'object' || a.fields === null || Array.isArray(a.fields))) throw new AutomationError('fields must be an object.');
      return update(ed, cur, { ...(a.fields ?? {}), order: a.order });
    },
  });

  r.register<{ ids: string[] }>({
    name: 'overlay.delete',
    description: 'Delete overlays by id (unknown ids are ignored; the frame too). One undo step. Returns { removed }.',
    args: S.obj({ ids: S.arr(S.str(), 'Overlay ids.', { minItems: 1, maxItems: 100000 }) }, ['ids']),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const have = a.ids.filter((id) => ed.vectorItem('overlays', id));
      for (const id of have) {
        const blocked = ed.vectorEditBlocker('overlays', ed.vectorItem('overlays', id)!.layer);
        if (blocked) throw new AutomationError(blocked);
      }
      await deleteOverlays(ed, have);
      return { removed: have.length };
    },
  });

  r.register<{ kind?: OverlayKind; layer?: string }>({
    name: 'overlay.list',
    writes: [],
    description: 'Every overlay (optionally one `kind` and/or `layer`), bottom to top per layer. Each has its fields, `rotation` in degrees and `bounds`. Returns { total, overlays, selected }.',
    args: S.obj({ kind: S.oneOf(['box', 'frame', 'compass', 'windrose', 'scaleBar', 'trace']), layer: S.str('An overlays layer id.') }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      let all = ed.doc.overlays.slice();
      if (a.kind) all = all.filter((o) => o.kind === a.kind);
      if (a.layer) all = all.filter((o) => o.layer === a.layer);
      all.sort((p, q) => (p.layer === q.layer ? (p.z ?? 0) - (q.z ?? 0) || (p.id < q.id ? -1 : 1) : p.layer < q.layer ? -1 : 1));
      return { total: all.length, overlays: all.map((o) => overlayOut(ed, o)), selected: overlayUi(ed).selected };
    },
  });

  r.register<Record<string, never>>({
    name: 'overlay.styles',
    writes: [],
    description: 'What the overlay commands accept: box textures (`boxes`, plus `frames` usable as cartouches), frame textures, the compass stamps in the catalogue ({ id, name, customColours }), fonts, and the map units the scale bar uses. Returns { boxes, frames, compasses, fonts, units }.',
    args: S.obj({}),
    run: async (ctx) => {
      const ed = ctx.editor();
      const cat = ed.assets;
      const compasses = isSearchable(cat) ? (await compassAssets(cat)).map((x) => ({ id: x.id, name: x.name, customColours: x.customColours })) : [];
      const u = ed.doc.canvas.units;
      return { boxes: [...BOX_TEXTURES], frames: [...FRAME_TEXTURES], compasses, fonts: [...ALL_FONT_FAMILIES], units: { name: u.name, label: UNIT_NAMES[u.name], perPixel: u.perPixel } };
    },
  });
}

async function update(ed: Editor, cur: OverlayItem, a: Args) {
  if (!CARTO_KINDS.has(cur.kind)) throw new AutomationError(`"${cur.id}" is a ${cur.kind} - not edited by these commands.`);
  const blocked = ed.vectorEditBlocker('overlays', cur.layer);
  if (blocked) throw new AutomationError(blocked);
  checkColours(a);
  if (a.layer !== undefined) checkLayer(ed, a.layer);
  if (cur.kind === 'box' && a.texture !== undefined && !BOX_STYLE_NAMES.includes(String(a.texture))) throw new AutomationError(`Unknown box texture "${String(a.texture)}" (see overlay.styles).`);
  if (cur.kind === 'frame' && a.texture !== undefined && !(FRAME_TEXTURES as readonly string[]).includes(String(a.texture))) throw new AutomationError(`Unknown frame texture "${String(a.texture)}".`);
  const fields = toFields({ ...a, kind: cur.kind });
  delete fields.id;
  delete fields.kind;
  const next = patched(cur, fields);
  if (!normalizeOverlay(next)) throw new AutomationError('That would make an invalid overlay.');
  await updateOverlay(ed, next, `Edit ${cur.kind === 'scaleBar' ? 'scale bar' : cur.kind === 'windrose' ? 'rhumb lines' : cur.kind}`);
  if (a.order) await orderOverlay(ed, cur.id, a.order as OverlayOrder);
  return { item: overlayOut(ed, need(ed, cur.id)) };
}
