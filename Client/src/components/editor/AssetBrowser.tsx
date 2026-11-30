import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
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
import DriveFolderUploadIcon from '@mui/icons-material/DriveFolderUpload';
import { BROWSE_PAGE, ItemsBrowseSection } from '../play/items/ItemsBrowseSection';
import { ItemsSearchFilterBar, type FilterGroupDef } from '../play/items/ItemsSearchFilterBar';
import { ApiAssetCatalog, isSearchable } from '../../editor/core/assets/catalog';
import { assetFacets, filterAssets, searchAssets, type AssetFilters } from '../../editor/core/assets/priority';
import type { AssetSourceKind, EditorAssetInfo } from '../../editor/core/assets/types';
import type { Editor } from '../../editor/core/Editor';
import { ASSET_THUMB_SIZES, useAssetBrowserStore, type AssetThumbSize } from '../../store/useAssetBrowserStore';
import { useEditorAssetUsageStore } from '../../store/useEditorAssetUsageStore';
import { thinScrollbarSx } from '../../theme/scrollbarSx';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { planPackUpload, type PackFile } from '../../editor/core/assets/packUpload';
import { filesFromDrop, filesFromInput } from './packDrop';

const ASSET_BROWSER_WIDTH = su(540);
const SOURCE_LABELS: Record<AssetSourceKind, string> = { community: 'Community packs', custom: 'My uploads', wonderdraft: 'Wonderdraft', generated: 'Generated', bank: 'Icons (game-icons.net)' };
const MAX_TAG_OPTIONS = 80;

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
  const [filters, setFilters] = useState<Record<FilterKey, string[]>>(NO_FILTERS);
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
    void api?.loadAll();
  }, [api]);
  useEffect(() => setLimit(BROWSE_PAGE), [query, filters, view]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` is the catalogue's change counter
  const rows = useMemo(() => (isSearchable(catalog) ? catalog.all().filter((a) => a.kind === 'stamp') : []), [catalog, version]);

  const baseFilters: AssetFilters = useMemo(
    () => ({
      sources: filters.source,
      categories: filters.category,
      packs: filters.pack,
      sets: filters.set,
      tags: filters.tag,
      favoritesOnly: view === 'favorites',
      ids: view === 'recent' ? recent : undefined,
    }),
    [filters, view, recent],
  );

  const ranked = useMemo(() => {
    if (view === 'recent' && !query) {
      // Recent is an order of its own: most recently picked first.
      const byId = new Map(filterAssets(rows, baseFilters).map((a) => [a.id, a]));
      return recent.map((id) => byId.get(id)).filter((a): a is EditorAssetInfo => !!a);
    }
    // Phase 7: a battlemap ranks community -> your packs -> generated -> built-in (priority.ts).
    return searchAssets(rows, { ...baseFilters, query }, { usage, mode });
  }, [rows, baseFilters, query, usage, view, recent, mode]);

  const groups: FilterGroupDef[] = useMemo(() => {
    const scoped = filterAssets(rows, { sources: filters.source, categories: filters.category, packs: filters.pack });
    return [
      { key: 'source', label: 'Source', options: assetFacets(rows, 'sourceKind').map((f) => ({ value: f.value, label: `${SOURCE_LABELS[f.value as AssetSourceKind] ?? f.value} (${f.count})` })) },
      { key: 'category', label: 'Category', options: assetFacets(rows, 'category').map((f) => ({ value: f.value, label: `${f.value} (${f.count})` })) },
      { key: 'pack', label: 'Pack', options: assetFacets(rows, 'pack').map((f) => ({ value: f.value, label: `${f.value} (${f.count})` })) },
      { key: 'set', label: 'Set', options: assetFacets(scoped, 'set').map((f) => ({ value: f.value, label: `${f.value.replace(/^_+/, '').replace(/[_-]+/g, ' ')} (${f.count})` })) },
      { key: 'tag', label: 'Tags', options: assetFacets(scoped, 'tags').slice(0, MAX_TAG_OPTIONS).map((f) => ({ value: f.value, label: `${f.value} (${f.count})` })) },
    ];
  }, [rows, filters.source, filters.category, filters.pack]);

  const picked = useMemo(() => new Set(editor.palette.assets), [editor.palette, paletteVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = useCallback(
    (a: EditorAssetInfo, multi: boolean) => {
      if (multi) editor.palette.toggle(a.id);
      else editor.palette.set([a.id]);
      if (editor.palette.assets.includes(a.id)) useEditorAssetUsageStore.getState().recordUse(a.id);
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

  const narrowed = !!query || view !== 'all' || Object.values(filters).some((v) => v.length > 0);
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
        <ToggleButtonGroup size="small" exclusive value={thumbSize} onChange={(_, v: AssetThumbSize | null) => v && setThumbSize(v)} aria-label="Thumbnail size">
          {ASSET_THUMB_SIZES.map((s) => (
            <ToggleButton key={s} value={s} sx={{ py: 0.25, px: 0.75, fontSize: su(11) }}>
              {s}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Stack>

      {(busy || message || (api && api.loadError)) && (
        <Box sx={{ px: 1.5, pb: 0.5 }}>
          {busy && <Alert severity="info">{busy}</Alert>}
          {!busy && message && (
            <Alert severity={message.severity} onClose={() => setMessage(null)}>
              {message.text}
            </Alert>
          )}
          {!busy && !message && api?.loadError && <Alert severity="error">Could not load the catalogue: {api.loadError}</Alert>}
        </Box>
      )}

      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: 1, pb: 1, ...thinScrollbarSx }}>
        <ItemsBrowseSection
          matched={ranked.length}
          total={rows.length}
          narrowed={narrowed}
          noun="stamps"
          emptyLabel={api && !api.loaded ? 'Loading the catalogue…' : 'No stamps yet - drop PNG / WebP files here.'}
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
        {ranked.slice(0, limit).some((a) => a.credit) && ' · game-icons.net icons are CC BY 3.0 (hover for the author; exports add a credit line)'}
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
      title={`${label} - ${asset.set ?? ''} (${asset.pack ?? asset.source})${asset.credit ? `
${asset.credit} (CC BY 3.0 - exports can carry the credit line)` : ''}`}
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
        <img src={`${asset.thumbUrl}?size=${thumbParam}`} alt={label} loading="lazy" draggable={false} style={{ maxWidth: '92%', maxHeight: '92%', objectFit: 'contain' }} />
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
      {asset.sourceKind !== 'wonderdraft' && (
        <Typography variant="caption" sx={{ position: 'absolute', top: 2, left: 4, fontSize: su(9), color: 'text.secondary', bgcolor: 'background.paper', px: 0.5, borderRadius: 0.5 }}>
          {asset.sourceKind === 'community' ? 'pack' : asset.sourceKind === 'custom' ? 'mine' : asset.sourceKind === 'bank' ? 'icon' : 'gen'}
        </Typography>
      )}
    </Box>
  );
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
