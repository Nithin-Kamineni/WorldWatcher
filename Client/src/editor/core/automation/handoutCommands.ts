/** Plan 12 S11 outputs as commands: `handout.render` (F7) and `book.make` (F21). Both are output,
 * never a document write (`writes: []`), and neither is in the map chat's vocabulary.
 *
 * The work needs the browser (the scene, a 2D canvas, HTTP), so it goes through a service that
 * editor/io/handoutService.ts installs when the editor page loads - the OutputService pattern. */
import type { Editor } from '../Editor';
import type { HandoutOptions } from '../handout/handout';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

export interface HandoutRequest extends Partial<HandoutOptions> {
  size?: number;
  title?: string;
  legend?: boolean;
  pins?: boolean;
  /** Save as… the PNG (default false: render only and report). */
  save?: boolean;
}

export interface HandoutOutcome {
  width: number;
  height: number;
  /** Alpha at a corner and at the centre (torn edges leave the corner transparent). */
  cornerAlpha: number;
  centreAlpha: number;
  /** The map has an Unexplored layer with anything hidden. */
  hasUnexplored: boolean;
  saved: boolean;
}

export interface BookRequest {
  title?: string;
  subtitle?: string;
  player?: boolean;
  paper?: 'a4' | 'a3' | 'letter';
  index?: boolean;
  legends?: boolean;
  views?: boolean;
}

export interface BookOutcome {
  assetId: string;
  url: string;
  pages: number;
  maps: number;
  indexEntries: number;
}

export interface HandoutBookService {
  handout(editor: Editor, req: HandoutRequest): Promise<HandoutOutcome>;
  book(editor: Editor, req: BookRequest): Promise<BookOutcome>;
}

let service: HandoutBookService | null = null;

export function setHandoutBookService(s: HandoutBookService | null): void {
  service = s;
}

function handoutBookService(): HandoutBookService {
  if (!service) throw new AutomationError('The editor page is not loaded (no handout service).');
  return service;
}

export function registerHandoutCommands(r: CommandRegistry): void {
  r.register<HandoutRequest>({
    name: 'handout.render',
    writes: [],
    title: 'Handout map',
    description:
      "F7: the players' copy of this map as a picture - aged paper, torn edges, only the explored parts (the Unexplored layer), sketchy guessed coasts, \"here be dragons\" and an optional unreliable cartographer. Rendered like the player publish (GM-only layers left out, pins as ink marks). Writes nothing.",
    args: S.obj({
      size: S.int('Long edge in px, 512..4096 (default 2048).', { minimum: 512, maximum: 4096 }),
      seed: S.int('Tears, stains and mistakes (default 1).', { minimum: 1 }),
      age: S.num('0 fresh .. 1 ancient (default 0.6).', { minimum: 0, maximum: 1 }),
      torn: S.bool('Torn edges (default true).'),
      exploredOnly: S.bool('Hide what the party has not explored (default true).'),
      sketchCoasts: S.bool('Guessed coasts beyond the explored edge (default true).'),
      dragons: S.bool('"Here be dragons" in the unknown (default true).'),
      mistakes: S.num('Unreliable cartographer, 0..1 (default 0).', { minimum: 0, maximum: 1 }),
      title: S.str('Written across the top (default the map name; "" for none).'),
      legend: S.bool('A period legend in the corner (default false).'),
      pins: S.bool('Player-visible places as ink marks (default true).'),
      save: S.bool('Open Save as… for the PNG (default false).'),
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      await ed.idle();
      return handoutBookService().handout(ed, a);
    },
  });

  r.register<BookRequest>({
    name: 'book.make',
    writes: [],
    title: 'Atlas book (PDF)',
    description:
      'F21: ONE PDF atlas of this world - a cover, contents, every published atlas map (hero first, each followed by its detail maps) with a grid reference frame and its legend, this map\'s climate / biome views when it has a generated world, and an index of places with page and grid square. A players\' copy (default) uses player renders and the player filter. Returns the PDF asset.',
    args: S.obj({
      title: S.str('Default "<world> Atlas".'),
      subtitle: S.str('Under the title on the cover.'),
      player: S.bool("Players' copy (default true)."),
      paper: S.oneOf(['a4', 'a3', 'letter'], 'Default a4.'),
      index: S.bool('Index of places (default true).'),
      legends: S.bool('A legend per map (default true).'),
      views: S.bool("This map's climate / biome views (default true; only maps with a generated climate)."),
    }),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      await ed.idle();
      return handoutBookService().book(ed, a);
    },
  });
}
