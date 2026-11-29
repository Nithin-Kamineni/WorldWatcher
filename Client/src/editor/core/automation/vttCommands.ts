/** Phase 7 automation: Universal VTT (`.dd2vtt`) export and import - the same code paths as the
 * editor's Map menu "Universal VTT (.dd2vtt)…" and "Import Universal VTT…" (editor/io/vttIo.ts via
 * AutomationHost.exportVtt / importVtt). `vtt.preview` is pure: the file minus its picture. */
import { buildDd2vtt, clampPxPerGrid, VTT_DEFAULT_PX_PER_GRID, VTT_MAX_PX_PER_GRID, VTT_MIN_PX_PER_GRID } from '../battle/dd2vtt';
import { docFloors } from '../document/battle';
import type { Editor } from '../Editor';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

const PPG = S.int(`Image px per square in the file (${VTT_MIN_PX_PER_GRID}-${VTT_MAX_PX_PER_GRID}, default ${VTT_DEFAULT_PX_PER_GRID}; VTTs struggle with 8K pictures).`, { minimum: VTT_MIN_PX_PER_GRID, maximum: VTT_MAX_PX_PER_GRID });

function floorsFor(ed: Editor, floorId: string | undefined, all: boolean | undefined): string[] {
  if (ed.doc.mode !== 'battlemap') throw new AutomationError('Universal VTT files are made from battlemaps.');
  const floors = docFloors(ed.doc).map((f) => f.id);
  if (all) return floors;
  const id = floorId ?? ed.activeFloorId;
  if (!floors.includes(id)) throw new AutomationError(`No floor "${id}" (floors: ${floors.join(', ')}).`);
  return [id];
}

export function registerVttCommands(r: CommandRegistry): void {
  r.register<{ floorId?: string; pxPerGrid?: number }>({
    name: 'vtt.preview',
    description:
      'The Universal VTT (.dd2vtt) file the open battlemap floor would export, WITHOUT its picture: { file, imageWidth, imageHeight, summary }. Walls, doors (portals) and lights are in grid units; light range = dim radius in squares; secret doors come out closed.',
    args: S.obj({ floorId: S.str('Floor id (default: the active floor).'), pxPerGrid: PPG }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      const [floorId] = floorsFor(ed, a.floorId, false);
      return buildDd2vtt(ed.doc, floorId, clampPxPerGrid(a.pxPerGrid ?? VTT_DEFAULT_PX_PER_GRID));
    },
  });

  r.register<{ floorId?: string; pxPerGrid?: number; grid?: boolean; allFloors?: boolean }>({
    name: 'vtt.export',
    description:
      "Render a battlemap floor and write its Universal VTT (.dd2vtt) file for Foundry / Arkenforge / Owlbear etc. (picture resized to pxPerGrid, walls, doors, lights, ambient from the floor's night filter). One file per floor; allFloors exports each. Returns { files: [{ floorId, url, fileName, bytes, width, height, summary }] } - `url` downloads the file (kept an hour). Progress: `vtt.progress` events.",
    args: S.obj({
      floorId: S.str('Floor id (default: the active floor).'),
      pxPerGrid: PPG,
      grid: S.bool("Paint the editor's grid into the picture (default false: the VTT draws its own)."),
      allFloors: S.bool('One file per floor (default false).'),
    }),
    barrier: true,
    run: async (ctx, a) => {
      const ed = ctx.editor();
      const floors = floorsFor(ed, a.floorId, a.allFloors);
      if (!ctx.host.exportVtt) throw new AutomationError('This host cannot export Universal VTT files.');
      await ed.idle();
      const pxPerGrid = clampPxPerGrid(a.pxPerGrid ?? VTT_DEFAULT_PX_PER_GRID);
      const files = [];
      for (const floorId of floors)
        files.push(await ctx.host.exportVtt(ed, { floorId, pxPerGrid, grid: a.grid === true }, (p) => ctx.host.emit?.('vtt.progress', { projectId: ed.projectId, floorId, ...p })));
      return { files };
    },
  });

  r.register<{ path?: string; base64?: string; url?: string; fileName?: string; name?: string; worldId?: string; campaignId?: string | null }>({
    name: 'vtt.import',
    description:
      'Import a Universal VTT file (.dd2vtt / .uvtt / .df2vtt) as a NEW battlemap project: canvas = the picture at its pixels_per_grid, the picture as a locked "Imported map" stamp layer (part of the art), walls, doors (open/closed) and lights (range squares -> dim ft, bright = half). Give exactly one of path (a file on this PC), base64 (the file\'s bytes) or url. Does NOT open it (use project.open). Returns { projectId, name, width, height, summary }.',
    args: S.obj({
      path: S.str('A .dd2vtt / .uvtt / .df2vtt file on this PC.', { minLength: 1 }),
      base64: S.str("The file's bytes, base64 (or a data: URL).", { minLength: 1 }),
      url: S.str('A URL to fetch the file from (e.g. a vtt.export url).', { minLength: 1 }),
      fileName: S.str('File name for base64 / url input (names the map when `name` is absent).'),
      name: S.str('Project name (default: the file name).'),
      worldId: S.str("World id (default: the open map's world)."),
      campaignId: { type: ['string', 'null'], description: "Campaign id (default: the open map's campaign)." },
    }),
    needsEditor: false,
    barrier: true,
    run: async (ctx, a) => {
      const given = [a.path, a.base64, a.url].filter((v) => v !== undefined).length;
      if (given !== 1) throw new AutomationError('Give exactly one of path, base64 or url.');
      if (!ctx.host.importVtt) throw new AutomationError('This host cannot import Universal VTT files.');
      return ctx.host.importVtt(a);
    },
  });
}
