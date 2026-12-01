import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import RefreshIcon from '@mui/icons-material/Refresh';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import BookmarksOutlinedIcon from '@mui/icons-material/BookmarksOutlined';
import Divider from '@mui/material/Divider';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import DriveFolderUploadIcon from '@mui/icons-material/DriveFolderUpload';
import { BROWSE_PAGE, ItemsBrowseSection } from '../play/items/ItemsBrowseSection';
import { ItemsSearchFilterBar, type FilterGroupDef } from '../play/items/ItemsSearchFilterBar';
import { ApiAssetCatalog, catalogFacets, isSearchable, searchCatalog, type AssetFacetSet } from '../../editor/core/assets/catalog';
import type { AssetFilters } from '../../editor/core/assets/priority';
import { artStyleLabel, mapArtStyles, styleChipOrder } from '../../editor/core/assets/styles';
import { parsePropAssetId } from '../../editor/core/assets/generatedPropIds';
import { mapKinds, mapKindsOf, suggestedTerms, type SavedAssetFilter } from '../../editor/core/assets/suggest';
import { propThumbUrl } from '../../editor/workers/propsClient';
import type { AssetSourceKind, EditorAssetInfo } from '../../editor/core/assets/types';
import type { Editor } from '../../editor/core/Editor';
import { replaceSubstitute, substituteUi } from '../../editor/core/objects/substitutes';
import { ASSET_THUMB_SIZES, useAssetBrowserStore, type AssetThumbSize } from '../../store/useAssetBrowserStore';
import { useEditorAssetUsageStore } from '../../store/useEditorAssetUsageStore';
import { thinScrollbarSx } from '../../theme/scrollbarSx';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { planPackUpload, type PackFile } from '../../editor/core/assets/packUpload';
import { filesFromDrop, filesFromInput } from './packDrop';
import { STAMP_TOOL_ID } from '../../editor/core/tools/stampTool';
import { AREA_FILL_TOOL_ID, SCATTER_TOOL_ID } from '../../editor/core/tools/scatterTool';

const STAMP_PALETTE_TOOLS = new Set([STAMP_TOOL_ID, SCATTER_TOOL_ID, AREA_FILL_TOOL_ID]);

const ASSET_BROWSER_WIDTH = su(540);
const SOURCE_LABELS: Record<AssetSourceKind, string> = {
  artpack: 'Art packs (FA)',
  symbols: 'Ink symbols (KMA, Sanson, Kenney)',
  community: 'Community packs',
  custom: 'My uploads',
  wonderdraft: 'Wonderdraft',
  generated: 'Generated',
  bank: 'Icons (game-icons.net)',
};
const TILE_BADGE: Partial<Record<AssetSourceKind, string>> = { artpack: 'FA', symbols: 'ink', community: 'pack', custom: 'mine', generated: 'gen', bank: 'icon' };
const MAX_TAG_OPTIONS = 80;
/** Rows per server page (Plan/09 §5.6); the grid shows BROWSE_PAGE more per scroll step. */
const FETCH_PAGE = 120;
const SEARCH_DEBOUNCE_MS = 150;
const EMPTY_FACETS: AssetFacetSet = { total: 0, sources: [], categories: [], packs: [], styles: [], sets: [], tags: [] };

type FilterKey = 'source' | 'category' | 'pack' | 'set' | 'tag';
const NO_FILTERS: Record<FilterKey, string[]> = { source: [], category: [], pack: [], set: [], tag: [] };

/** Editor tools that place from the palette: opening one with nothing picked opens the browser. */
function placesStamps(editor: Editor): boolean {
  const t = editor.activeTool;
  return !!t && t.group === 'objects' && !/eras|select|transform/i.test(t.id);
}

/** The asset browser drawer (Phase 4; Plan/06 §1, hotkey A): search, source / category / pack /
 * set / tag filters, favourites, recent, a paged thumbnail grid ranked by source priority then
 * usefulness (editor/core/assets/priority.ts). Click picks one stamp into the palette the stamp
 * and scatter tools place from; Ctrl/Shift-click adds or removes one for a mix. Drop PNG/WebP
 * files on it (or use Upload) to add them to the global custom library. */
export function AssetBrowser() {
  const editor = useEditor();
  const open = useAssetBrowserStore((s) => s.open);

  // Auto-open when a placing tool becomes active with an empty palette (Plan/06 §1).
  useEffect(() => {
    let lastTool = editor.activeToolId;
    return editor.subscribe(() => {
      if (editor.activeToolId === lastTool) return;
      lastTool = editor.activeToolId;
      if (placesStamps(editor) && !editor.palette.assets.length) useAssetBrowserStore.getState().setOpen(true);
    });
  }, [editor]);

  if (!open) return null;
  return <AssetBrowserDrawer editor={editor} />;
}

function AssetBrowserDrawer({ editor }: { editor: Editor }) {
  const { thumbSize, view, setOpen, setThumbSize, setView } = useAssetBrowserStore();
  const usage = useEditorAssetUsageStore((s) => s.usage);
  const recent = useEditorAssetUsageStore((s) => s.recent);
  const catalog = editor.assets;
  const mode = editor.doc.mode;
  const api = catalog instanceof ApiAssetCatalog ? catalog : null;
  const version = useSyncExternalStore(
    (cb) => catalog.subscribe(cb),
    () => (api ? api.version : 0),
  );
  const paletteVersion = useSyncExternalStore(
    (cb) => editor.palette.subscribe(cb),
    () => editor.palette.version,
  );
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filters, setFilters] = useState<Record<FilterKey, string[]>>(NO_FILTERS);
  // Plan/09 ART1: null = the map's art style (doc.artStyle or the house style), [] = all styles.
  const [styleSel, setStyleSel] = useState<string[] | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  // The doc fields the drawer shows, without re-rendering on every other edit.
  const docArtStyle = useSyncExternalStore((cb) => editor.subscribe(cb), () => editor.doc.artStyle);
  const mapStyles = useMemo(() => mapArtStyles({ mode, artStyle: docArtStyle }), [mode, docArtStyle]);
  const styles = styleSel ?? mapStyles;
  const [limit, setLimit] = useState(BROWSE_PAGE);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; severity: 'success' | 'error' | 'info' } | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);
  // React has no prop for it: a folder picker ("your PNG packs", Plan/05 §4.3).
  useEffect(() => {
    folderRef.current?.setAttribute('webkitdirectory', '');
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [query]);
  useEffect(() => setLimit(BROWSE_PAGE), [debounced, filters, view, styleSel]);

  const baseFilters: AssetFilters = useMemo(
    () => ({
      kind: 'stamp',
      sources: filters.source,
      categories: filters.category,
      packs: filters.pack,
      sets: filters.set,
      tags: filters.tag,
      // Favourites and Recent are the user's own picks: every style.
      styles: view === 'all' ? styles : undefined,
      includeHidden: showHidden,
      favoritesOnly: view === 'favorites',
      ids: view === 'recent' ? recent : undefined,
    }),
    [filters, view, recent, styles, showHidden],
  );

  // Plan/09 §5.6: one ranked page at a time from the server; more as the grid scrolls.
  const [result, setResult] = useState<{ key: string; ids: string[]; total: number; done: boolean }>({ key: '', ids: [], total: 0, done: false });
  const [loading, setLoading] = useState(false);
  const [facets, setFacets] = useState<AssetFacetSet>(EMPTY_FACETS);
  const [grandTotal, setGrandTotal] = useState(0);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const filtersRef = useRef(baseFilters);
  filtersRef.current = baseFilters;
  const queryKey = JSON.stringify([baseFilters, debounced, mode, styles]);
  // Usage only re-ranks inside a page: read at fetch time, so picking a stamp (which records a
  // use) doesn't refetch and reshuffle the grid under the cursor.
  const usageRef = useRef(usage);
  usageRef.current = usage;
  const signals = useMemo(() => ({ mode, styles }), [mode, styles]);

  const fetchPage = useCallback(
    async (key: string, offset: number) => {
      if (!isSearchable(catalog)) return;
      setLoading(true);
      try {
        const page = await searchCatalog(catalog, { ...filtersRef.current, query: debounced }, { ...signals, usage: usageRef.current }, offset, FETCH_PAGE);
        setFetchError(null);
        setResult((r) => {
          if (offset > 0 && r.key !== key) return r; // a stale "more"
          const ids = offset === 0 ? page.items.map((a) => a.id) : [...r.ids, ...page.items.map((a) => a.id).filter((id) => !r.ids.includes(id))];
          return { key, ids, total: page.total, done: offset + page.items.length >= page.total || page.items.length === 0 };
        });
      } catch (e) {
        setFetchError(errorText(e));
      } finally {
        setLoading(false);
      }
    },
    // `signals` covers mode / styles; filters go through the ref (the effect below keys on them).
    [catalog, debounced, signals],
  );

  useEffect(() => {
    void fetchPage(queryKey, 0);
  }, [fetchPage, queryKey]);

  useEffect(() => {
    if (!isSearchable(catalog)) return;
    let live = true;
    catalogFacets(catalog, { ...baseFilters, query: debounced, ids: undefined, favoritesOnly: false })
      .then((f) => live && setFacets(f))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [catalog, baseFilters, debounced]);

  useEffect(() => {
    if (!isSearchable(catalog)) return;
    let live = true;
    catalogFacets(catalog, { kind: 'stamp' })
      .then((f) => live && setGrandTotal(f.total))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [catalog, version]);

  // Rows from the catalogue (so a favourite toggled elsewhere shows at once).
  const ranked = useMemo(
    () => {
      const rows = result.ids.map((id) => catalog.get(id)).filter((a): a is EditorAssetInfo => !!a);
      if (view !== 'recent' || debounced) return rows;
      // Recent is an order of its own: most recently picked first.
      const at = new Map(recent.map((id, i) => [id, i]));
      return rows.sort((a, b) => (at.get(a.id) ?? 1e9) - (at.get(b.id) ?? 1e9));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` is the catalogue's change counter
    [result.ids, catalog, version, view, debounced, recent],
  );
  const matched = result.key === queryKey ? result.total : ranked.length;

  // Grow the server pages with the grid.
  useEffect(() => {
    if (limit > result.ids.length && !result.done && !loading && result.key === queryKey) void fetchPage(queryKey, result.ids.length);
  }, [limit, result, loading, fetchPage, queryKey]);

  const groups: FilterGroupDef[] = useMemo(() => {
    const opts = (list: { value: string; count: number }[], label: (v: string) => string = (v) => v) => list.map((f) => ({ value: f.value, label: `${label(f.value)} (${f.count})` }));
    return [
      { key: 'source', label: 'Source', options: opts(facets.sources, (v) => SOURCE_LABELS[v as AssetSourceKind] ?? v) },
      { key: 'category', label: 'Category', options: opts(facets.categories) },
      { key: 'pack', label: 'Pack', options: opts(facets.packs) },
      { key: 'set', label: 'Set', options: opts(facets.sets, (v) => v.replace(/^_+/, '').replace(/[_-]+/g, ' ')) },
      { key: 'tag', label: 'Tags', options: opts(facets.tags.slice(0, MAX_TAG_OPTIONS)) },
    ];
  }, [facets]);

  const styleCounts = useMemo(() => new Map(facets.styles.map((f) => [f.value, f.count])), [facets.styles]);
  const styleChips = useMemo(() => styleChipOrder(mode, facets.styles.map((f) => f.value)).filter((id) => styleCounts.has(id) || styles.includes(id)), [mode, facets.styles, styleCounts, styles]);
  const toggleStyle = useCallback(
    (id: string) => {
      const cur = styleSel ?? mapStyles;
      const next = cur.includes(id) ? cur.filter((s) => s !== id) : [...cur, id];
      setStyleSel(next);
    },
    [styleSel, mapStyles],
  );
  const styleIsMap = styles.length === mapStyles.length && styles.every((s) => mapStyles.includes(s));
  const saveMapStyle = useCallback(() => {
    if (!styles.length) return;
    void editor.patch('Change art style', [{ path: ['artStyle'], value: [...styles] }]);
    setStyleSel(null);
  }, [editor, styles]);

  // Plan/09 ART7: "Suggested for this map" from what the map is (doc.mapTags).
  const mapTags = useSyncExternalStore((cb) => editor.subscribe(cb), () => editor.doc.mapTags);
  const suggestions = useMemo(() => suggestedTerms({ mode, mapTags }, 10), [mode, mapTags]);
  const kinds = useMemo(() => mapKinds(mode), [mode]);
  const [kindMenu, setKindMenu] = useState<HTMLElement | null>(null);
  const toggleMapKind = useCallback(
    (tag: string) => {
      const cur = editor.doc.mapTags ?? [];
      const next = cur.includes(tag) ? cur.filter((t) => t !== tag) : [...cur, tag];
      void editor.patch('Change map kind', [{ path: ['mapTags'], value: next.length ? next : undefined }]);
    },
    [editor],
  );

  // The `sub:` facet row: what the current results are made of (table, barrel, tree...).
  const subFacets = useMemo(() => facets.tags.filter((t) => t.value.startsWith('sub:')).slice(0, 16), [facets.tags]);
  const toggleTag = useCallback((tag: string) => setFilters((f) => ({ ...f, tag: f.tag.includes(tag) ? f.tag.filter((t) => t !== tag) : [...f.tag, tag] })), []);

  // Saved filter sets ("palettes"), per mode.
  const savedFilters = useAssetBrowserStore((s) => s.savedFilters);
  const mineSaved = useMemo(() => savedFilters.filter((f) => f.mode === mode), [savedFilters, mode]);
  const [savedMenu, setSavedMenu] = useState<HTMLElement | null>(null);
  const saveCurrentFilter = useCallback(() => {
    const name = window.prompt('Name this filter set (styles, filters and search):', debounced || filters.category[0] || 'My stamps');
    if (!name?.trim()) return;
    useAssetBrowserStore.getState().saveFilter({ name: name.trim(), mode, styles: styleSel, filters, query });
    setMessage({ text: `Saved "${name.trim()}".`, severity: 'success' });
  }, [debounced, filters, mode, styleSel, query]);
  const applySaved = useCallback((f: SavedAssetFilter) => {
    setFilters({ ...NO_FILTERS, ...f.filters });
    setStyleSel(f.styles);
    setQuery(f.query);
    setView('all');
  }, [setView]);

  const picked = useMemo(() => new Set(editor.palette.assets), [editor.palette, paletteVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = useCallback(
    (a: EditorAssetInfo, multi: boolean) => {
      // Plan/11 UI4 (W15): "Replace…" on a substituted stamp armed the browser - this pick swaps
      // that one stamp's art (one undo step) instead of changing the palette.
      const replacing = substituteUi(editor).replacing;
      if (replacing) {
        useEditorAssetUsageStore.getState().recordUse(a.id);
        void replaceSubstitute(editor, replacing, a.id);
        return;
      }
      if (multi) editor.palette.toggle(a.id);
      else editor.palette.set([a.id]);
      if (editor.palette.assets.includes(a.id)) {
        useEditorAssetUsageStore.getState().recordUse(a.id);
        // Picking a stamp means "place this": arm the stamp tool unless a tool that already
        // places from the palette (stamp, scatter, area fill) is active. Before this, picking with
        // the brush active left the brush on and the next click painted the floor.
        if (!STAMP_PALETTE_TOOLS.has(editor.activeToolId)) editor.setTool(STAMP_TOOL_ID);
      }
    },
    [editor],
  );

  const toggleFavorite = useCallback(
    (a: EditorAssetInfo) => {
      api?.setFavorite(a.id, !a.isFavorite).catch((e: unknown) => setMessage({ text: `Could not save the favourite: ${errorText(e)}`, severity: 'error' }));
    },
    [api],
  );

  const remove = useCallback(
    (a: EditorAssetInfo) => {
      if (!api || !window.confirm(`Delete "${a.name}" from your uploads? Maps that use it will show a placeholder.`)) return;
      api
        .remove(a.id)
        .then(() => {
          if (editor.palette.assets.includes(a.id)) editor.palette.toggle(a.id);
          useEditorAssetUsageStore.getState().forget(a.id);
        })
        .catch((e: unknown) => setMessage({ text: `Could not delete: ${errorText(e)}`, severity: 'error' }));
    },
    [api, editor],
  );

  // Files or whole folders: a folder becomes a pack (its name) with categories guessed from the
  // folder / file names (editor/core/assets/packUpload.ts).
  const upload = useCallback(
    async (files: PackFile[]) => {
      if (!api) return;
      const { uploads: ok, skipped } = planPackUpload(files.filter((f) => !/(^|[\\/])\./.test(f.path))); // no dotfiles (._x.png, .DS_Store)
      if (skipped.length && !ok.length) setMessage({ text: 'Only PNG and WebP images can be stamps.', severity: 'error' });
      if (!ok.length) return;
      const added: EditorAssetInfo[] = [];
      const failed: string[] = [];
      for (let i = 0; i < ok.length; i++) {
        setBusy(`Uploading ${i + 1} / ${ok.length}${ok[i].pack ? ` to ${ok[i].pack}` : ''}…`);
        try {
          added.push(await api.upload(ok[i].file, { name: ok[i].name, category: ok[i].category, ...(ok[i].pack ? { pack: ok[i].pack! } : {}) }));
        } catch (e) {
          failed.push(`${ok[i].file.name}: ${errorText(e)}`);
        }
      }
      setBusy(null);
      if (added.length) {
        editor.palette.set(added.map((a) => a.id));
        useEditorAssetUsageStore.getState().recordUses(added.map((a) => a.id));
      }
      setMessage(
        failed.length
          ? { text: `${added.length} added; ${failed.length} failed - ${failed.join('; ')}`, severity: 'error' }
          : { text: `${added.length} stamp${added.length === 1 ? '' : 's'} added to your uploads and picked${skipped.length ? ` (${skipped.length} other file${skipped.length === 1 ? '' : 's'} skipped)` : ''}.`, severity: 'success' },
      );
    },
    [api, editor],
  );

  const rescan = useCallback(async () => {
    if (!api) return;
    setBusy('Scanning Wonderdraft packs…');
    try {
      const r = await api.rescanPacks();
      setMessage(
        !r.ok
          ? { text: `Pack scan failed: ${r.problems[0] ?? 'unknown error'}`, severity: 'error' }
          : !r.root
            ? { text: 'No Wonderdraft assets folder on this PC (%APPDATA%\\Wonderdraft\\assets).', severity: 'info' }
            : { text: `Packs scanned: ${r.inserted} new, ${r.updated} updated, ${r.pruned} removed${r.problems.length ? `, ${r.problems.length} unreadable files` : ''}.`, severity: 'success' },
      );
    } catch (e) {
      setMessage({ text: `Pack scan failed: ${errorText(e)}`, severity: 'error' });
    } finally {
      setBusy(null);
    }
  }, [api]);

  const narrowed = !!debounced || view !== 'all' || styles.length > 0 || Object.values(filters).some((v) => v.length > 0);
  const cell = thumbSize;
  const thumbParam = thumbSize > 96 ? 192 : 96;

  return (
    <Box
      data-testid="asset-browser"
      onDragOver={(e) => {
        if (api && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!api) return;
        e.preventDefault();
        setDragging(false);
        void filesFromDrop(e.dataTransfer).then(upload);
      }}
      sx={{
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        width: ASSET_BROWSER_WIDTH,
        maxWidth: '100%',
        zIndex: 5,
        display: 'flex',
        flexDirection: 'column',
        bgcolor: 'background.paper',
        borderLeft: 1,
        borderColor: 'divider',
        boxShadow: 6,
        outline: dragging ? '2px dashed' : 'none',
        outlineColor: 'primary.main',
        outlineOffset: -4,
      }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 1.5, pt: 1 }}>
        <Typography variant="subtitle2" sx={{ flex: 1 }}>
          Assets
        </Typography>
        {picked.size > 0 && (
          <Chip size="small" label={`${picked.size} picked`} onDelete={() => editor.palette.set([])} data-testid="asset-picked-count" />
        )}
        <Tooltip title="Close (A)">
          <IconButton size="small" onClick={() => setOpen(false)} aria-label="Close asset browser">
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Stack>

      <ItemsSearchFilterBar
        search={query}
        onSearchChange={setQuery}
        searchPlaceholder="Search stamps…"
        groups={groups}
        selected={filters}
        onToggle={(key, value) =>
          setFilters((f) => {
            const cur = f[key as FilterKey] ?? [];
            const next = { ...f, [key]: cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value] };
            // Sets and tags are scoped by source/category/pack: drop ones that no longer apply.
            if (key !== 'set' && key !== 'tag') return { ...next, set: [], tag: [] };
            return next;
          })
        }
        onClear={() => setFilters(NO_FILTERS)}
        trailing={
          api && (
            <>
              <Tooltip title="Upload PNG / WebP stamps (or drop files here)">
                <IconButton size="small" onClick={() => fileRef.current?.click()} disabled={!!busy} aria-label="Upload stamps">
                  <UploadFileIcon fontSize="small" />
                </IconButton>
              </Tooltip>
              <Tooltip title="Upload a folder as one of your PNG packs (categories guessed from folder and file names)">
                <IconButton size="small" onClick={() => folderRef.current?.click()} disabled={!!busy} aria-label="Upload a folder" data-testid="asset-upload-folder">
                  <DriveFolderUploadIcon fontSize="small" />
                </IconButton>
              </Tooltip>
              <Tooltip title="Rescan Wonderdraft packs (%APPDATA%\Wonderdraft\assets)">
                <IconButton size="small" onClick={() => void rescan()} disabled={!!busy} aria-label="Rescan Wonderdraft packs">
                  <RefreshIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </>
          )
        }
      />
      <input
        ref={fileRef}
        type="file"
        accept=".png,.webp,image/png,image/webp"
        multiple
        hidden
        data-testid="asset-upload-input"
        onChange={(e) => {
          const files = filesFromInput(e.target.files);
          e.target.value = '';
          void upload(files);
        }}
      />
      <input
        ref={folderRef}
        type="file"
        multiple
        hidden
        data-testid="asset-upload-folder-input"
        onChange={(e) => {
          const files = filesFromInput(e.target.files);
          e.target.value = '';
          void upload(files);
        }}
      />

      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 1.5, pb: 0.5 }}>
        <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, v) => v && setView(v)}>
          <ToggleButton value="all" sx={{ py: 0.25, px: 1, fontSize: su(12) }}>
            All
          </ToggleButton>
          <ToggleButton value="favorites" sx={{ py: 0.25, px: 1, fontSize: su(12) }} data-testid="asset-view-favorites">
            ★ Favourites
          </ToggleButton>
          <ToggleButton value="recent" sx={{ py: 0.25, px: 1, fontSize: su(12) }}>
            Recent
          </ToggleButton>
        </ToggleButtonGroup>
        <Box sx={{ flex: 1 }} />
        <Tooltip title="Saved filter sets">
          <IconButton size="small" onClick={(e) => setSavedMenu(e.currentTarget)} aria-label="Saved filter sets" data-testid="asset-saved-filters">
            <BookmarksOutlinedIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Menu anchorEl={savedMenu} open={!!savedMenu} onClose={() => setSavedMenu(null)}>
          {mineSaved.map((f) => (
            <MenuItem
              key={f.id}
              onClick={() => {
                applySaved(f);
                setSavedMenu(null);
              }}
              data-testid="asset-saved-filter"
              sx={{ fontSize: su(13), gap: 1 }}
            >
              <Box sx={{ flex: 1 }}>{f.name}</Box>
              <IconButton
                size="small"
                aria-label={`Delete ${f.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  useAssetBrowserStore.getState().deleteFilter(f.id);
                }}
                sx={{ p: 0.25 }}
              >
                <CloseIcon sx={{ fontSize: su(14) }} />
              </IconButton>
            </MenuItem>
          ))}
          {mineSaved.length > 0 && <Divider />}
          <MenuItem
            onClick={() => {
              setSavedMenu(null);
              saveCurrentFilter();
            }}
            sx={{ fontSize: su(13) }}
          >
            Save the current filter…
          </MenuItem>
        </Menu>
        <ToggleButtonGroup size="small" exclusive value={thumbSize} onChange={(_, v: AssetThumbSize | null) => v && setThumbSize(v)} aria-label="Thumbnail size">
          {ASSET_THUMB_SIZES.map((s) => (
            <ToggleButton key={s} value={s} sx={{ py: 0.25, px: 0.75, fontSize: su(11) }}>
              {s}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Stack>

      <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 0.5, px: 1.5, pb: 0.5 }} data-testid="asset-style-chips">
        <Typography variant="caption" color="text.secondary" sx={{ mr: 0.5 }}>
          Style
        </Typography>
        <Chip
          size="small"
          label="All styles"
          variant={styles.length === 0 ? 'filled' : 'outlined'}
          color={styles.length === 0 ? 'primary' : 'default'}
          onClick={() => setStyleSel(styles.length === 0 ? null : [])}
          data-testid="asset-style-all"
          sx={{ height: su(22), fontSize: su(11) }}
        />
        {styleChips.map((id) => {
          const on = styles.includes(id);
          return (
            <Chip
              key={id}
              size="small"
              label={`${artStyleLabel(id)}${styleCounts.has(id) ? ` (${styleCounts.get(id)})` : ''}`}
              variant={on ? 'filled' : 'outlined'}
              color={on ? 'primary' : 'default'}
              onClick={() => toggleStyle(id)}
              data-testid="asset-style-chip"
              data-style={id}
              sx={{ height: su(22), fontSize: su(11) }}
            />
          );
        })}
        {!styleIsMap && styles.length > 0 && (
          <Tooltip title="Make these the map's art style (what the browser shows first next time)">
            <Chip size="small" variant="outlined" label="Save as map style" onClick={saveMapStyle} data-testid="asset-style-save" sx={{ height: su(22), fontSize: su(11) }} />
          </Tooltip>
        )}
        <Tooltip title="Show content hidden by default (horror / gore art)">
          <Chip
            size="small"
            variant={showHidden ? 'filled' : 'outlined'}
            label="Gore"
            onClick={() => setShowHidden((v) => !v)}
            sx={{ height: su(22), fontSize: su(11), ml: 'auto' }}
          />
        </Tooltip>
      </Stack>

      <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 0.5, px: 1.5, pb: 0.5 }} data-testid="asset-suggested">
        <Tooltip title="What is this map? Sets the suggestions">
          <Chip
            size="small"
            variant="outlined"
            label={mapKindsOf({ mode, mapTags }).map((k) => k.label).join(' + ') || 'What is this map?'}
            onClick={(e) => setKindMenu(e.currentTarget)}
            onDelete={(e) => setKindMenu((e.currentTarget as HTMLElement).parentElement)}
            deleteIcon={<ArrowDropDownIcon />}
            data-testid="asset-map-kind"
            sx={{ height: su(22), fontSize: su(11), fontWeight: 600 }}
          />
        </Tooltip>
        <Menu anchorEl={kindMenu} open={!!kindMenu} onClose={() => setKindMenu(null)}>
          {kinds.map((k) => (
            <MenuItem key={k.tag} onClick={() => toggleMapKind(k.tag)} selected={(mapTags ?? []).includes(k.tag)} data-testid="asset-map-kind-item" data-tag={k.tag} sx={{ fontSize: su(13) }}>
              {(mapTags ?? []).includes(k.tag) ? '✓ ' : ''}
              {k.label}
            </MenuItem>
          ))}
        </Menu>
        {suggestions.map((t) => (
          <Chip
            key={t}
            size="small"
            label={t}
            variant={debounced === t ? 'filled' : 'outlined'}
            color={debounced === t ? 'secondary' : 'default'}
            onClick={() => setQuery(query === t ? '' : t)}
            data-testid="asset-suggestion"
            sx={{ height: su(22), fontSize: su(11) }}
          />
        ))}
      </Stack>

      {subFacets.length > 0 && (
        <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 0.5, px: 1.5, pb: 0.5 }} data-testid="asset-sub-facets">
          <Typography variant="caption" color="text.secondary" sx={{ mr: 0.5 }}>
            Kind
          </Typography>
          {subFacets.map((f) => {
            const on = filters.tag.includes(f.value);
            return (
              <Chip
                key={f.value}
                size="small"
                label={`${f.value.slice(4).replace(/[-_]+/g, ' ')} (${f.count})`}
                variant={on ? 'filled' : 'outlined'}
                color={on ? 'primary' : 'default'}
                onClick={() => toggleTag(f.value)}
                data-testid="asset-sub-chip"
                sx={{ height: su(20), fontSize: su(10.5) }}
              />
            );
          })}
        </Stack>
      )}

      {(busy || message || fetchError) && (
        <Box sx={{ px: 1.5, pb: 0.5 }}>
          {busy && <Alert severity="info">{busy}</Alert>}
          {!busy && message && (
            <Alert severity={message.severity} onClose={() => setMessage(null)}>
              {message.text}
            </Alert>
          )}
          {!busy && !message && fetchError && <Alert severity="error">Could not load the catalogue: {fetchError}</Alert>}
        </Box>
      )}

      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: 1, pb: 1, ...thinScrollbarSx }}>
        <ItemsBrowseSection
          matched={matched}
          total={Math.max(grandTotal, matched)}
          narrowed={narrowed}
          noun="stamps"
          emptyLabel={loading ? 'Loading the catalogue…' : 'No stamps yet - drop PNG / WebP files here.'}
          limit={limit}
          onShowMore={() => setLimit((l) => l + BROWSE_PAGE)}
        >
          <Box sx={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${su(cell)}px, 1fr))`, gap: su(6), mt: 0.5 }} data-testid="asset-grid">
            {ranked.slice(0, limit).map((a) => (
              <AssetTile
                key={a.id}
                asset={a}
                size={cell}
                thumbParam={thumbParam}
                picked={picked.has(a.id)}
                onPick={pick}
                onFavorite={api ? toggleFavorite : undefined}
                onDelete={api && a.sourceKind === 'custom' ? remove : undefined}
              />
            ))}
          </Box>
        </ItemsBrowseSection>
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ px: 1.5, py: 0.5, borderTop: 1, borderColor: 'divider' }}>
        Click to pick · Ctrl/Shift-click to build a mix · ★ to favourite
        {ranked.slice(0, limit).some((a) => a.credit) && ' · credited art (hover for the credit; exports can add the credit line)'}
      </Typography>
    </Box>
  );
}

function AssetTile({
  asset,
  size,
  thumbParam,
  picked,
  onPick,
  onFavorite,
  onDelete,
}: {
  asset: EditorAssetInfo;
  size: number;
  thumbParam: number;
  picked: boolean;
  onPick: (a: EditorAssetInfo, multi: boolean) => void;
  onFavorite?: (a: EditorAssetInfo) => void;
  onDelete?: (a: EditorAssetInfo) => void;
}) {
  const label = asset.name.replace(/[_-]+/g, ' ');
  return (
    <Box
      role="button"
      tabIndex={0}
      aria-pressed={picked}
      data-testid="asset-tile"
      data-asset-id={asset.id}
      title={`${label} - ${asset.set ?? ''} (${asset.pack ?? asset.source})${asset.footprint ? ` · ${asset.footprint} squares` : ''}${asset.credit ? `
${asset.credit} (exports can carry the credit line)` : ''}`}
      onClick={(e) => onPick(asset, e.ctrlKey || e.metaKey || e.shiftKey)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPick(asset, e.ctrlKey || e.metaKey || e.shiftKey);
        }
      }}
      sx={{
        position: 'relative',
        cursor: 'pointer',
        borderRadius: 1,
        border: 2,
        borderColor: picked ? 'primary.main' : 'transparent',
        bgcolor: picked ? 'action.selected' : 'action.hover',
        '&:hover .asset-tile-actions': { opacity: 1 },
        '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' },
      }}
    >
      <Box
        sx={{
          height: su(size),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          // Checkerboard so white and transparent stamps are both visible.
          backgroundImage: 'linear-gradient(45deg, rgba(128,128,128,.15) 25%, transparent 25%, transparent 75%, rgba(128,128,128,.15) 75%), linear-gradient(45deg, rgba(128,128,128,.15) 25%, transparent 25%, transparent 75%, rgba(128,128,128,.15) 75%)',
          backgroundSize: `${su(16)}px ${su(16)}px`,
          backgroundPosition: `0 0, ${su(8)}px ${su(8)}px`,
        }}
      >
        <AssetThumb asset={asset} label={label} thumbParam={thumbParam} />
      </Box>
      <Typography variant="caption" noWrap sx={{ display: 'block', px: 0.5, fontSize: su(11), lineHeight: 1.6 }}>
        {label}
      </Typography>
      <Stack className="asset-tile-actions" direction="row" sx={{ position: 'absolute', top: 0, right: 0, opacity: asset.isFavorite ? 1 : 0, transition: 'opacity 120ms' }}>
        {onDelete && (
          <IconButton
            size="small"
            aria-label={`Delete ${label}`}
            onClick={(e) => {
              e.stopPropagation();
              onDelete(asset);
            }}
            sx={{ p: 0.25 }}
          >
            <DeleteOutlineIcon sx={{ fontSize: su(16) }} />
          </IconButton>
        )}
        {onFavorite && (
          <IconButton
            size="small"
            aria-label={asset.isFavorite ? `Unfavourite ${label}` : `Favourite ${label}`}
            data-testid="asset-favorite"
            onClick={(e) => {
              e.stopPropagation();
              onFavorite(asset);
            }}
            sx={{ p: 0.25, color: asset.isFavorite ? 'warning.main' : undefined }}
          >
            {asset.isFavorite ? <StarIcon sx={{ fontSize: su(16) }} /> : <StarBorderIcon sx={{ fontSize: su(16) }} />}
          </IconButton>
        )}
      </Stack>
      {TILE_BADGE[asset.sourceKind] && (
        <Typography variant="caption" sx={{ position: 'absolute', top: 2, left: 4, fontSize: su(9), color: 'text.secondary', bgcolor: 'background.paper', px: 0.5, borderRadius: 0.5 }}>
          {TILE_BADGE[asset.sourceKind]}
        </Typography>
      )}
      {asset.footprint && (
        <Typography variant="caption" sx={{ position: 'absolute', bottom: su(20), right: 4, fontSize: su(9), color: 'text.secondary', bgcolor: 'background.paper', px: 0.5, borderRadius: 0.5 }} data-testid="asset-footprint">
          {asset.footprint}
        </Typography>
      )}
    </Box>
  );
}

/** A tile's picture: the server thumbnail, or for a procedural prop (`gen:` id, Plan/09 ART5) one
 * generated by the props worker - only once the tile scrolls into view. */
function AssetThumb({ asset, label, thumbParam }: { asset: EditorAssetInfo; label: string; thumbParam: number }) {
  const prop = parsePropAssetId(asset.thumbUrl);
  const ref = useRef<HTMLDivElement | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!prop) return;
    const el = ref.current;
    if (!el) return;
    let live = true;
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      void propThumbUrl(prop.defId, prop.seed, thumbParam).then((url) => live && setSrc(url));
    });
    io.observe(el);
    return () => {
      live = false;
      io.disconnect();
    };
  }, [prop?.defId, prop?.seed, thumbParam]); // eslint-disable-line react-hooks/exhaustive-deps
  const style = { maxWidth: '92%', maxHeight: '92%', objectFit: 'contain' as const };
  if (!prop) return <img src={`${asset.thumbUrl}?size=${thumbParam}`} alt={label} loading="lazy" draggable={false} style={style} />;
  return (
    <Box ref={ref} sx={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      {src ? <img src={src} alt={label} draggable={false} style={style} /> : <CircularProgress size={su(16)} />}
    </Box>
  );
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
