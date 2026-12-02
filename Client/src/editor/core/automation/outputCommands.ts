/** Phase 9 "output" commands: print tiles, the theme manager, save-as-stamp and custom brushes.
 * The project.export options live on `project.export` itself (editorCommands.ts).
 *
 * The document-side work is pure and done here (themeFile.ts builds and applies themes; a theme
 * apply is ONE `editor.patch` = one undo step). What needs the browser - the scene, HTTP, image
 * decoding - goes through an `OutputService` that editor/io/outputService.ts installs when the
 * editor page loads (tests install a fake). */
import type { EditorAssetInfo } from '../assets/types';
import type { Editor } from '../Editor';
import type { Paper } from '../print/printTiles';
import { builtinThemeFile, decodeThemeFile, encodeThemeFile, themeApplyChanges, themeFileName, themeFromDocument, THEME_GROUPS, THEME_GROUP_LABELS, type ThemeFile, type ThemeGroup } from '../theme/themeFile';
import { BUILTIN_THEMES } from '../theme/builtins';
import { AutomationError, type CommandRegistry } from './registry';
import { S } from './schema';

export interface SavedTheme {
  id: string;
  name: string;
  data: ThemeFile;
}

export interface PrintRequest {
  paper: Paper;
  overlapMm?: number;
  marginMm?: number;
  mode?: 'scale' | 'fit';
  pagesX?: number;
  pagesY?: number;
  orientation?: 'auto' | 'portrait' | 'landscape';
  cropMarks?: boolean;
  labels?: boolean;
  overview?: boolean;
  /** Output px per image px for the export the PDF is cut from (default: native, capped at 8K). */
  scale?: number;
  floorId?: string | null;
  includeGrid?: boolean | null;
}

export interface PrintOutcome {
  assetId: string;
  url: string;
  pages: number;
  tiles: number;
  labels: string[];
  orientation: string;
}

export interface CustomBrushRow {
  id: string;
  name: string;
  spacing: number;
  scatter: number;
  rotationJitter: number;
  thumbUrl: string;
}

/** What the browser side supplies. */
export interface OutputService {
  printTiles(editor: Editor, req: PrintRequest, onProgress: (p: { phase: string; progress: number; message: string }) => void): Promise<PrintOutcome>;
  saveSelectionAsStamp(editor: Editor, opts: { name: string; category: string }): Promise<{ asset: EditorAssetInfo; anchor: { x: number; y: number } }>;
  listBrushes(): Promise<CustomBrushRow[]>;
  addBrush(assetId: string, params: { spacing: number; scatter: number; rotationJitter: number }): Promise<CustomBrushRow>;
  /** null = back to the round tip. */
  useBrush(editor: Editor, id: string | null): Promise<CustomBrushRow | null>;
  listThemes(): Promise<SavedTheme[]>;
  createTheme(theme: ThemeFile): Promise<SavedTheme>;
}

let service: OutputService | null = null;

export function setOutputService(s: OutputService | null): void {
  service = s;
}

export function outputService(): OutputService {
  if (!service) throw new AutomationError('The editor page is not loaded (no output service).');
  return service;
}

/** Find a saved theme by id or (case-insensitive) name. */
export async function findSavedTheme(idOrName: string): Promise<SavedTheme> {
  const all = await outputService().listThemes();
  const hit = all.find((t) => t.id === idOrName) ?? all.find((t) => t.name.toLowerCase() === idOrName.toLowerCase());
  if (!hit) throw new AutomationError(`No saved theme "${idOrName}". theme.saved lists them.`);
  return hit;
}

/** Apply a theme (saved or built-in) to the open map for `groups`: ONE undo step. */
export async function applyThemeFile(editor: Editor, theme: ThemeFile, groups: readonly ThemeGroup[] = THEME_GROUPS): Promise<number> {
  const changes = themeApplyChanges({ ...editor.doc }, theme, groups);
  if (!changes.length) return 0;
  const which = groups.length === THEME_GROUPS.length ? '' : ` (${THEME_GROUPS.filter((g) => groups.includes(g)).map((g) => THEME_GROUP_LABELS[g]).join(', ')})`;
  await editor.patch(`Theme: ${theme.name}${which}`, changes);
  return changes.length;
}

const groupsArg = S.arr(S.oneOf(THEME_GROUPS), 'Which parts to apply (default all): water, coast, ground, freshwater, grade, palettes, paths, labels.', { minItems: 1 });

export function registerOutputCommands(r: CommandRegistry): void {
  // ---------------------------------------------------------------------------- print

  r.register<PrintRequest>({
    name: 'print.tiles',
    title: 'Print tiles (PDF)',
    description:
      'Save, export, and cut the map into ONE multi-page PDF to print at home: an overview sheet, then one page per tile with crop marks and a "B3" label. Battlemaps print at 1 inch per 5 ft square (mode "scale"); atlas maps fit pagesX x pagesY pages (mode "fit"). The orientation is picked for fewer pages (scale) or the bigger print (fit). Returns the PDF asset.',
    args: S.obj(
      {
        paper: S.oneOf(['a4', 'a3', 'letter'], 'Paper size (300 dpi).'),
        overlapMm: S.num('Overlap between neighbouring pages, mm (default 10).', { minimum: 0, maximum: 20 }),
        marginMm: S.num('Unprinted margin, mm (default 6).', { minimum: 0, maximum: 25 }),
        mode: S.oneOf(['scale', 'fit'], 'Default: scale on battlemaps, fit on atlas maps.'),
        pagesX: S.int('fit: pages across (default 2).', { minimum: 1, maximum: 20 }),
        pagesY: S.int('fit: pages down (default 2).', { minimum: 1, maximum: 20 }),
        orientation: S.oneOf(['auto', 'portrait', 'landscape']),
        cropMarks: S.bool('Default true.'),
        labels: S.bool('Page labels like "B3" (default true).'),
        overview: S.bool('An overview sheet first (default true).'),
        floorId: S.str('Battlemaps: the floor to print (default the one shown).'),
        includeGrid: S.bool('Draw the grid (default: on for battlemaps).'),
      },
      ['paper'],
    ),
    run: async (ctx, a) => {
      const ed = ctx.editor();
      await ed.idle();
      const res = await outputService().printTiles(ed, a, (p) => ctx.host.emit?.('print.progress', { projectId: ed.projectId, ...p }));
      return res;
    },
  });

  // ---------------------------------------------------------------------------- themes

  r.register<Record<string, never>>({
    name: 'theme.saved',
    writes: [],
    title: 'List saved themes',
    description: 'The saved themes (global: every world sees them), plus the built-in ids theme.apply also takes.',
    args: S.obj({}),
    needsEditor: false,
    run: async () => {
      const saved = await outputService().listThemes();
      return { saved: saved.map((t) => ({ id: t.id, name: t.name, baseThemeId: t.data.baseThemeId })), builtins: BUILTIN_THEMES.map((t) => ({ id: t.id, name: t.name })) };
    },
  });

  r.register<{ name: string }>({
    name: 'theme.save',
    title: 'Save theme as…',
    description: "Save the open map's look (theme, overrides, palettes, path colour, its own label presets) as a named theme every map can use.",
    args: S.obj({ name: S.str('Theme name.', { minLength: 1, maxLength: 200 }) }, ['name']),
    run: async (ctx, a) => {
      const t = themeFromDocument(ctx.editor().doc, a.name);
      const saved = await outputService().createTheme(t);
      return { id: saved.id, name: saved.name };
    },
  });

  r.register<{ themeId?: string; builtinId?: string; groups?: ThemeGroup[] }>({
    name: 'theme.apply',
    title: 'Apply theme',
    description: 'Apply a saved theme (themeId: id or name) or a built-in (builtinId, e.g. "feudal"), whole or only some parts (groups). One undo step.',
    args: S.obj({ themeId: S.str('A saved theme id or name.'), builtinId: S.str('A built-in theme id (theme.saved lists them).'), groups: groupsArg }),
    run: async (ctx, a) => {
      if (!a.themeId === !a.builtinId) throw new AutomationError('Pass exactly one of themeId or builtinId.');
      const theme = a.builtinId ? builtinThemeFile(a.builtinId) : (await findSavedTheme(a.themeId!)).data;
      if (!theme) throw new AutomationError(`No built-in theme "${a.builtinId}". theme.saved lists them.`);
      const groups = a.groups?.length ? a.groups : [...THEME_GROUPS];
      const changes = await applyThemeFile(ctx.editor(), theme, groups);
      return { theme: theme.name, groups, changes, themeId: ctx.editor().doc.themeId };
    },
  });

  r.register<{ name?: string }>({
    name: 'theme.export',
    title: 'Export theme file',
    description: "The open map's look as a .wwtheme.json file body (textures by name, never embedded). Returns {fileName, data, text}.",
    args: S.obj({ name: S.str('Theme name (default the map name).', { maxLength: 200 }) }),
    run: (ctx, a) => {
      const ed = ctx.editor();
      const t = themeFromDocument(ed.doc, a.name ?? ed.name);
      const text = encodeThemeFile(t);
      return { fileName: themeFileName(t.name), data: JSON.parse(text) as unknown, text };
    },
  });

  r.register<{ data: unknown; name?: string; save?: boolean }>({
    name: 'theme.import',
    title: 'Import theme file',
    description: 'Read a .wwtheme.json body (object or JSON text) or a Wonderdraft .wonderdraft_theme, and save it as a theme (save: false only checks it). Unknown or invalid settings are skipped and listed in warnings.',
    args: S.obj({ data: { description: 'The file: an object or its JSON text.' }, name: S.str('Name when the file has none.', { maxLength: 200 }), save: S.bool('Default true.') }, ['data']),
    needsEditor: false,
    run: async (_ctx, a) => {
      let decoded;
      try {
        decoded = decodeThemeFile(a.data, a.name ?? 'Imported theme');
      } catch (e) {
        throw new AutomationError(e instanceof Error ? e.message : String(e));
      }
      if (a.save === false) return { id: null, name: decoded.theme.name, source: decoded.source, warnings: decoded.warnings, theme: decoded.theme };
      const saved = await outputService().createTheme(decoded.theme);
      return { id: saved.id, name: saved.name, source: decoded.source, warnings: decoded.warnings };
    },
  });

  // ---------------------------------------------------------------------------- stamps

  r.register<{ name: string; category: string }>({
    name: 'stamp.fromSelection',
    title: 'Save selection as stamp',
    description: 'Render the selected objects (colours, tints and shadows baked) to a trimmed PNG anchored at its bottom centre and add it to your custom stamp library under `category`. Returns the new asset id - place it with stamp.place.',
    args: S.obj({ name: S.str('Stamp name.', { minLength: 1, maxLength: 200 }), category: S.str('Category, e.g. "trees" or "buildings".', { minLength: 1, maxLength: 64 }) }, ['name', 'category']),
    run: async (ctx, a) => {
      const res = await outputService().saveSelectionAsStamp(ctx.editor(), a);
      return { assetId: res.asset.id, name: res.asset.name, category: res.asset.category, width: res.asset.width, height: res.asset.height, anchor: res.anchor };
    },
  });

  // ---------------------------------------------------------------------------- brushes

  r.register<Record<string, never>>({
    name: 'brush.list',
    title: 'List custom brushes',
    description: 'Your custom brush tips (uploaded PNGs, global) with their spacing, scatter and rotation jitter.',
    args: S.obj({}),
    needsEditor: false,
    run: async () => ({ brushes: await outputService().listBrushes() }),
  });

  r.register<{ assetId: string; spacing: number; scatter: number; rotationJitter: number }>({
    name: 'brush.add',
    title: 'Add custom brush',
    description: 'Make an uploaded image (a custom editor asset) a brush tip with these stroke settings. Spacing = gap between dabs as a fraction of the diameter; scatter = fraction of the radius; rotationJitter = fraction of a full turn.',
    args: S.obj(
      {
        assetId: S.str('A custom editor asset id (upload the tip PNG first).', { minLength: 1 }),
        spacing: S.num(undefined, { minimum: 0.02, maximum: 4 }),
        scatter: S.num(undefined, { minimum: 0, maximum: 4 }),
        rotationJitter: S.num(undefined, { minimum: 0, maximum: 1 }),
      },
      ['assetId', 'spacing', 'scatter', 'rotationJitter'],
    ),
    needsEditor: false,
    run: async (_ctx, a) => ({ brush: await outputService().addBrush(a.assetId, a) }),
  });

  r.register<{ id: string }>({
    name: 'brush.use',
    title: 'Use custom brush',
    description: 'Paint with a custom brush tip in the land, colour and texture brushes ("round" or "" = back to the round tip). UI state - not undoable.',
    args: S.obj({ id: S.str('A brush id from brush.list, or "round".') }, ['id']),
    run: async (ctx, a) => {
      const id = a.id && a.id !== 'round' ? a.id : null;
      const brush = await outputService().useBrush(ctx.editor(), id);
      return { active: brush };
    },
  });
}

