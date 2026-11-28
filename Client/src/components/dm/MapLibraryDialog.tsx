import { useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import AddIcon from '@mui/icons-material/Add';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import EditIcon from '@mui/icons-material/Edit';
import GridOnIcon from '@mui/icons-material/GridOn';
import LayersIcon from '@mui/icons-material/Layers';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import SearchIcon from '@mui/icons-material/Search';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import * as libraryApi from '../../api/resources/mapLibrary';
import { assetThumbUrl } from '../../api/client';
import type { ApiMap, ApiMapLibraryItem, ApiMapLibrarySuggestion, ApiMapTagFacet } from '../../api/types';
import { useTagStore } from '../../store/useTagStore';
import { tagKey } from '../../types/tag';
import { groupMapTagsByNamespace, mapTagValueLabel, toggleMapTag } from '../../utils/mapTags';
import { MapTagChips } from './MapTagChips';
import { ConfirmDeleteDialog } from './ConfirmDeleteDialog';
import { TagPicker } from './randomTables/TagPicker';
import { su } from '../../theme/uiScale';

const PAGE = 48;
/** Facet values shown per namespace before "more" - `feature:` alone has ~30. */
const FACET_PREVIEW = 10;
const SUGGEST_LIMIT = 48;

interface LibraryInfo {
  creator?: string | null;
  sourceUrl?: string | null;
}

function libraryInfo(item: ApiMapLibraryItem): LibraryInfo {
  const raw = item.raw_data as { library?: LibraryInfo } | null;
  return raw?.library ?? {};
}

/** Set to open the dialog on "Suggested for <encounter>" (ML3) instead of the plain browse view. */
export interface MapLibrarySuggestFor {
  encounterId: string;
  encounterName: string;
}

interface MapLibraryDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called with the server's copy once a library map has been added to the campaign. */
  onAdd: (libraryMapId: string) => Promise<ApiMap>;
  onOpenAdded: (mapId: string) => void;
  suggestFor?: MapLibrarySuggestFor;
}

type Mode = 'suggest' | 'browse';

/** The shared battle-map library (campaign-less maps). Browse by search and faceted tags, preview
 * every floor, copy one into the current campaign, and edit / re-tag / delete library entries.
 * With `suggestFor` it opens on the maps ranked for that encounter. */
export function MapLibraryDialog({ open, onClose, onAdd, onOpenAdded, suggestFor }: MapLibraryDialogProps) {
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('md'));
  const [mode, setMode] = useState<Mode>(suggestFor ? 'suggest' : 'browse');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [items, setItems] = useState<ApiMapLibraryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [facets, setFacets] = useState<ApiMapTagFacet[]>([]);
  const [suggested, setSuggested] = useState<ApiMapLibrarySuggestion[]>([]);
  const [wanted, setWanted] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState<string | null>(null);
  const [added, setAdded] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<ApiMapLibraryItem | null>(null);
  const [editing, setEditing] = useState<ApiMapLibraryItem | null>(null);
  const [deleting, setDeleting] = useState<ApiMapLibraryItem | null>(null);
  const requestSeq = useRef(0);
  const encounterId = suggestFor?.encounterId;

  useEffect(() => {
    if (open) setMode(encounterId ? 'suggest' : 'browse');
  }, [open, encounterId]);

  // Debounce typing; chips apply immediately.
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(search), 250);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (!open || mode !== 'browse') return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    Promise.all([libraryApi.listLibraryMaps({ q: query, tags, limit: PAGE, offset: 0 }), libraryApi.listLibraryFacets({ q: query, tags })])
      .then(([page, nextFacets]) => {
        if (seq !== requestSeq.current) return;
        setItems(page.items);
        setTotal(page.meta.total);
        setFacets(nextFacets);
      })
      .catch((err: unknown) => {
        if (seq === requestSeq.current) setError(err instanceof Error ? err.message : 'Could not load the map library');
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoading(false);
      });
  }, [open, mode, query, tags]);

  useEffect(() => {
    if (!open || mode !== 'suggest' || !encounterId) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    libraryApi
      .suggestLibraryMaps({ encounterId, limit: SUGGEST_LIMIT })
      .then((result) => {
        if (seq !== requestSeq.current) return;
        setSuggested(result.items);
        setWanted(result.wanted);
      })
      .catch((err: unknown) => {
        if (seq === requestSeq.current) setError(err instanceof Error ? err.message : 'Could not suggest maps');
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoading(false);
      });
  }, [open, mode, encounterId]);

  const loadMore = () => {
    const seq = requestSeq.current;
    setLoading(true);
    libraryApi
      .listLibraryMaps({ q: query, tags, limit: PAGE, offset: items.length })
      .then((page) => {
        if (seq !== requestSeq.current) return;
        setItems((prev) => [...prev, ...page.items.filter((m) => !prev.some((p) => p.id === m.id))]);
        setTotal(page.meta.total);
      })
      .catch(() => undefined)
      .finally(() => setLoading(false));
  };

  const facetGroups = useMemo(() => groupMapTagsByNamespace(facets), [facets]);
  const toggleTag = (tag: string) => setTags((prev) => toggleMapTag(prev, tag));
  /** A tag clicked on a suggested card switches to browsing by that tag. */
  const browseByTag = (tag: string) => {
    setTags([tag]);
    setMode('browse');
  };

  const handleAdd = async (item: ApiMapLibraryItem) => {
    setAdding(item.id);
    try {
      const copy = await onAdd(item.id);
      setAdded((prev) => ({ ...prev, [item.id]: copy.id }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the map');
    } finally {
      setAdding(null);
    }
  };

  const replaceItem = (next: ApiMapLibraryItem) => {
    setItems((prev) => prev.map((m) => (m.id === next.id ? next : m)));
    setSuggested((prev) => prev.map((m) => (m.id === next.id ? { ...m, ...next } : m)));
    setPreview((prev) => (prev?.id === next.id ? next : prev));
  };

  const confirmDelete = async () => {
    const target = deleting;
    setDeleting(null);
    if (!target) return;
    try {
      await libraryApi.deleteLibraryMap(target.id);
      setItems((prev) => prev.filter((m) => m.id !== target.id));
      setSuggested((prev) => prev.filter((m) => m.id !== target.id));
      setTotal((n) => Math.max(0, n - 1));
      setPreview((prev) => (prev?.id === target.id ? null : prev));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the map');
    }
  };

  const filters = (
    <Stack spacing={2}>
      {facetGroups.map(([ns, values]) => {
        const isOpen = !!expanded[ns.id];
        const selectedHere = values.filter((v) => tags.includes(v.tag));
        const visible = isOpen ? values : [...selectedHere, ...values.filter((v) => !tags.includes(v.tag)).slice(0, FACET_PREVIEW)];
        return (
          <Box key={ns.id}>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5, fontWeight: 600 }}>
              {ns.label}
            </Typography>
            <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap' }}>
              {visible.map((facet) => {
                const active = tags.includes(facet.tag);
                return (
                  <Chip
                    key={facet.tag}
                    size="small"
                    color={active ? ns.color : 'default'}
                    variant={active ? 'filled' : 'outlined'}
                    label={`${facet.label || mapTagValueLabel(facet.value)} (${facet.count})`}
                    onClick={() => toggleTag(facet.tag)}
                  />
                );
              })}
              {values.length > visible.length && (
                <Chip size="small" variant="outlined" label={`+${values.length - visible.length} more`} onClick={() => setExpanded((p) => ({ ...p, [ns.id]: true }))} />
              )}
              {isOpen && values.length > FACET_PREVIEW && (
                <Chip size="small" variant="outlined" label="less" onClick={() => setExpanded((p) => ({ ...p, [ns.id]: false }))} />
              )}
            </Stack>
          </Box>
        );
      })}
      {facetGroups.length === 0 && !loading && (
        <Typography variant="body2" color="text.secondary">
          No tags to filter by.
        </Typography>
      )}
    </Stack>
  );

  const suggestPanel = (
    <Stack spacing={1.5}>
      <Typography variant="body2">
        Ranked by how well each map's tags fit <strong>{suggestFor?.encounterName}</strong>: where it happens (environment, site) counts most, then what
        kind of scene it is, its theme and its light.
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
        Looking for
      </Typography>
      {wanted.length > 0 ? (
        <MapTagChips tags={wanted} selected={wanted} onClick={browseByTag} />
      ) : (
        !loading && (
          <Typography variant="body2" color="text.secondary">
            This encounter has no environment, site or theme to match on. Tag it (for example env:forest) or browse the library instead.
          </Typography>
        )
      )}
      <Typography variant="caption" color="text.secondary">
        Click a tag to browse every map with it.
      </Typography>
    </Stack>
  );

  const shown: (ApiMapLibraryItem & Partial<Pick<ApiMapLibrarySuggestion, 'matched' | 'score'>>)[] = mode === 'suggest' ? suggested : items;
  const headerCount = mode === 'suggest' ? `${suggested.length} suggested` : `${total} map${total === 1 ? '' : 's'}`;

  return (
    <Dialog open={open} onClose={onClose} fullScreen={fullScreen} fullWidth maxWidth="xl" slotProps={{ paper: { sx: { height: fullScreen ? undefined : '92vh' } } }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 2, py: 1.5, borderBottom: '1px solid', borderColor: 'divider', flexWrap: 'wrap' }} useFlexGap>
        <Typography variant="h6" sx={{ flexGrow: 1 }}>
          {mode === 'suggest' && suggestFor ? `Maps suggested for ${suggestFor.encounterName}` : 'Battle-map library'}
        </Typography>
        {suggestFor && (
          <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_e, next: Mode | null) => next && setMode(next)}>
            <ToggleButton value="suggest">
              <AutoAwesomeIcon fontSize="small" sx={{ mr: 0.5 }} />
              Suggested
            </ToggleButton>
            <ToggleButton value="browse">All maps</ToggleButton>
          </ToggleButtonGroup>
        )}
        <Typography variant="body2" color="text.secondary">
          {headerCount}
        </Typography>
        <IconButton onClick={onClose} aria-label="Close map library">
          <CloseIcon />
        </IconButton>
      </Stack>
      <DialogContent sx={{ p: 0, display: 'flex', flexDirection: { xs: 'column', md: 'row' }, minHeight: 0 }}>
        <Box
          sx={{
            width: { md: su(340) },
            flexShrink: 0,
            p: 2,
            borderRight: { md: '1px solid' },
            borderBottom: { xs: '1px solid', md: 'none' },
            borderColor: 'divider',
            overflowY: 'auto',
            maxHeight: { xs: '40vh', md: 'none' },
          }}
        >
          {mode === 'suggest' ? (
            suggestPanel
          ) : (
            <>
              <TextField
                fullWidth
                size="small"
                placeholder="Search maps, places, tags…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                sx={{ mb: 2 }}
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <SearchIcon fontSize="small" />
                      </InputAdornment>
                    ),
                  },
                }}
              />
              {tags.length > 0 && (
                <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', mb: 2, alignItems: 'center' }}>
                  <MapTagChips tags={tags} selected={tags} onClick={toggleTag} />
                  <Button size="small" onClick={() => setTags([])}>
                    Clear
                  </Button>
                </Stack>
              )}
              {filters}
            </>
          )}
        </Box>

        <Box sx={{ flexGrow: 1, overflowY: 'auto', p: 2, minHeight: 0 }}>
          {error && (
            <Typography color="error" variant="body2" sx={{ mb: 2 }}>
              {error}
            </Typography>
          )}
          {!loading && shown.length === 0 && !error && (
            <Box sx={{ textAlign: 'center', py: 8 }}>
              <Typography variant="body2" color="text.secondary">
                {mode === 'suggest'
                  ? 'No library map matches this encounter yet.'
                  : total === 0 && !query && tags.length === 0
                    ? 'The map library is empty.'
                    : 'No library maps match that search or those tags.'}
              </Typography>
            </Box>
          )}
          <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: `repeat(auto-fill, minmax(${su(280)}px, 1fr))` }}>
            {shown.map((item) => (
              <LibraryMapCard
                key={item.id}
                item={item}
                highlighted={mode === 'suggest' ? (item.matched ?? []) : tags}
                onTagClick={mode === 'suggest' ? browseByTag : toggleTag}
                addedId={added[item.id]}
                adding={adding}
                onAdd={() => void handleAdd(item)}
                onOpenAdded={onOpenAdded}
                onPreview={() => setPreview(item)}
                onEdit={() => setEditing(item)}
                onDelete={() => setDeleting(item)}
              />
            ))}
          </Box>
          {loading && (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
              <CircularProgress />
            </Box>
          )}
          {mode === 'browse' && !loading && items.length < total && (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}>
              <Button variant="outlined" onClick={loadMore}>
                Show {Math.min(PAGE, total - items.length)} more
              </Button>
            </Box>
          )}
        </Box>
      </DialogContent>
      <MapLibraryPreview item={preview} onClose={() => setPreview(null)} />
      <LibraryMapEditDialog
        item={editing}
        onClose={() => setEditing(null)}
        onSaved={(next) => {
          replaceItem(next);
          setEditing(null);
        }}
      />
      <ConfirmDeleteDialog
        open={!!deleting}
        itemName={deleting?.name ?? ''}
        itemType="library map"
        description="will be removed from the shared map library. Copies already added to campaigns are kept."
        onCancel={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
      />
    </Dialog>
  );
}

interface LibraryMapCardProps {
  item: ApiMapLibraryItem;
  /** Tags drawn filled: the active filters, or what matched the encounter. */
  highlighted: readonly string[];
  onTagClick: (tag: string) => void;
  addedId?: string;
  adding: string | null;
  onAdd: () => void;
  onOpenAdded: (mapId: string) => void;
  onPreview: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

function LibraryMapCard({ item, highlighted, onTagClick, addedId, adding, onAdd, onOpenAdded, onPreview, onEdit, onDelete }: LibraryMapCardProps) {
  const info = libraryInfo(item);
  const primary = item.floors.find((f) => f.id === item.primary_floor_id) ?? item.floors[0];
  return (
    <Paper variant="outlined" sx={{ borderRadius: 2, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
      <Box
        role="button"
        tabIndex={0}
        aria-label={`Preview ${item.name}`}
        onClick={onPreview}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onPreview()}
        sx={{ position: 'relative', aspectRatio: '4 / 3', overflow: 'hidden', bgcolor: 'action.hover', cursor: 'zoom-in' }}
      >
        {primary && (
          <Box
            component="img"
            loading="lazy"
            src={assetThumbUrl(primary.background_asset_id, 480)}
            alt={item.name}
            // Absolutely positioned so a tall map's intrinsic height cannot stretch the card.
            sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        )}
        <Stack direction="row" spacing={0.5} sx={{ position: 'absolute', top: 8, right: 8 }}>
          {item.grid_enabled && (
            <Tooltip title={`Grid calibrated: ${item.grid_size}px squares`}>
              <Chip size="small" icon={<GridOnIcon />} label="Grid" sx={{ bgcolor: 'background.paper' }} />
            </Tooltip>
          )}
          {item.floors.length > 1 && <Chip size="small" icon={<LayersIcon />} label={item.floors.length} sx={{ bgcolor: 'background.paper' }} />}
          <Chip size="small" icon={<ZoomInIcon />} label="Preview" sx={{ bgcolor: 'background.paper' }} />
        </Stack>
      </Box>
      <Stack spacing={1} sx={{ p: 1.5, flexGrow: 1 }}>
        <Stack direction="row" spacing={0.5} sx={{ alignItems: 'flex-start' }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 600, lineHeight: 1.2, flexGrow: 1, minWidth: 0 }}>
            {item.name}
          </Typography>
          <Tooltip title="Edit name, description and tags">
            <IconButton size="small" aria-label={`Edit ${item.name}`} onClick={onEdit}>
              <EditIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title="Delete from the library">
            <IconButton size="small" aria-label={`Delete ${item.name}`} onClick={onDelete}>
              <DeleteOutlineIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Stack>
        {item.floors.length > 1 && (
          <Typography variant="caption" color="text.secondary">
            {item.floors.map((f) => f.name).join('  /  ')}
          </Typography>
        )}
        {item.description && (
          <Typography variant="body2" color="text.secondary" sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
            {item.description}
          </Typography>
        )}
        <MapTagChips tags={item.tags} max={8} selected={highlighted} onClick={onTagClick} />
        <Box sx={{ flexGrow: 1 }} />
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Typography variant="caption" color="text.secondary" noWrap sx={{ flexGrow: 1, minWidth: 0 }}>
            {info.creator ? `by ${info.creator}` : ''}
          </Typography>
          {info.sourceUrl && (
            <Tooltip title="Original source">
              <IconButton size="small" component="a" href={info.sourceUrl} target="_blank" rel="noopener noreferrer">
                <OpenInNewIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
          {addedId ? (
            <Button size="small" variant="outlined" color="success" startIcon={<CheckIcon />} onClick={() => onOpenAdded(addedId)}>
              Open
            </Button>
          ) : (
            <Button
              size="small"
              variant="contained"
              startIcon={adding === item.id ? <CircularProgress size={14} color="inherit" /> : <AddIcon />}
              disabled={adding !== null}
              sx={{ whiteSpace: 'nowrap', flexShrink: 0 }}
              onClick={onAdd}
            >
              Add to campaign
            </Button>
          )}
        </Stack>
      </Stack>
    </Paper>
  );
}

/** Edits a library entry's name, description and tags (ML4). Tags use the shared TagPicker over
 * the global vocabulary, so a new tag typed here ("env:sewer") joins the same `tag` table. */
function LibraryMapEditDialog({ item, onClose, onSaved }: { item: ApiMapLibraryItem | null; onClose: () => void; onSaved: (next: ApiMapLibraryItem) => void }) {
  const vocabulary = useTagStore((s) => s.tags);
  const fetchTags = useTagStore((s) => s.fetchTags);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tagIds, setTagIds] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchTags();
  }, [fetchTags]);

  useEffect(() => {
    setName(item?.name ?? '');
    setDescription(item?.description ?? '');
    setTagIds(null);
    setError(null);
  }, [item]);

  // Until the user touches the picker the map's own tags are shown and are not sent, so a tag
  // missing from the cached vocabulary can never be dropped by a name-only edit.
  const idByKey = useMemo(() => new Map(vocabulary.map((t) => [tagKey(t), t.id])), [vocabulary]);
  const keyById = useMemo(() => new Map(vocabulary.map((t) => [t.id, tagKey(t)])), [vocabulary]);
  const shownIds = tagIds ?? (item?.tags ?? []).map((t) => idByKey.get(t)).filter((id): id is string => !!id);

  const save = async () => {
    if (!item) return;
    setSaving(true);
    setError(null);
    try {
      const tags = tagIds ? tagIds.map((id) => keyById.get(id)).filter((t): t is string => !!t) : undefined;
      const next = await libraryApi.updateLibraryMap(item.id, { name: name.trim(), description: description.trim() || null, ...(tags ? { tags } : {}) });
      onSaved(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the map');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={!!item} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Edit library map</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} fullWidth required size="small" />
          <TextField label="Description" value={description} onChange={(e) => setDescription(e.target.value)} fullWidth multiline minRows={2} size="small" />
          <TagPicker selectedTagIds={shownIds} onChange={setTagIds} label="Tags" placeholder="env:forest, site:tavern…" defaultNamespace="feature" />
          <Typography variant="caption" color="text.secondary">
            Edits are kept in the database and survive a re-seed; they are not written back to the library's manifest.json.
          </Typography>
          {error && (
            <Typography color="error" variant="body2">
              {error}
            </Typography>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={saving || !name.trim()} onClick={() => void save()}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function MapLibraryPreview({ item, onClose }: { item: ApiMapLibraryItem | null; onClose: () => void }) {
  const [floorIndex, setFloorIndex] = useState(0);
  useEffect(() => setFloorIndex(0), [item]);
  const floor = item?.floors[floorIndex] ?? item?.floors[0];
  return (
    <Dialog open={!!item} onClose={onClose} maxWidth="lg" fullWidth>
      {item && (
        <>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 2, py: 1 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 600, flexGrow: 1 }}>
              {item.name}
            </Typography>
            <IconButton onClick={onClose} aria-label="Close preview">
              <CloseIcon />
            </IconButton>
          </Stack>
          {item.floors.length > 1 && (
            <Tabs value={floorIndex} onChange={(_, v: number) => setFloorIndex(v)} variant="scrollable" sx={{ px: 2 }}>
              {item.floors.map((f) => (
                <Tab key={f.id} label={f.name} />
              ))}
            </Tabs>
          )}
          <Box sx={{ p: 2, display: 'flex', justifyContent: 'center', bgcolor: 'action.hover' }}>
            {floor && (
              <Box
                component="img"
                src={assetThumbUrl(floor.background_asset_id, 960)}
                alt={`${item.name} - ${floor.name}`}
                sx={{ maxWidth: '100%', maxHeight: '70vh', objectFit: 'contain' }}
              />
            )}
          </Box>
          <Stack spacing={1} sx={{ p: 2 }}>
            {item.description && <Typography variant="body2">{item.description}</Typography>}
            {floor?.width && floor.height ? (
              <Typography variant="caption" color="text.secondary">
                {floor.width} × {floor.height} px{item.grid_enabled ? ` · grid calibrated (${item.grid_size}px squares)` : ''}
              </Typography>
            ) : null}
            <MapTagChips tags={item.tags} />
          </Stack>
        </>
      )}
    </Dialog>
  );
}
