import { useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogContent from '@mui/material/DialogContent';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import AddIcon from '@mui/icons-material/Add';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import LayersIcon from '@mui/icons-material/Layers';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import SearchIcon from '@mui/icons-material/Search';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import * as libraryApi from '../../api/resources/mapLibrary';
import { assetThumbUrl } from '../../api/client';
import type { ApiMap, ApiMapLibraryItem, ApiMapTagFacet } from '../../api/types';
import { groupMapTagsByNamespace, mapTagValueLabel, toggleMapTag } from '../../utils/mapTags';
import { MapTagChips } from './MapTagChips';
import { su } from '../../theme/uiScale';

const PAGE = 48;
/** Facet values shown per namespace before "more" - `feature:` alone has ~30. */
const FACET_PREVIEW = 10;

interface LibraryInfo {
  creator?: string | null;
  sourceUrl?: string | null;
}

function libraryInfo(item: ApiMapLibraryItem): LibraryInfo {
  const raw = item.raw_data as { library?: LibraryInfo } | null;
  return raw?.library ?? {};
}

interface MapLibraryDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called with the server's copy once a library map has been added to the campaign. */
  onAdd: (libraryMapId: string) => Promise<ApiMap>;
  onOpenAdded: (mapId: string) => void;
}

/** The shared battle-map library (campaign-less maps). Browse by search and faceted tags, preview
 * every floor, and copy one into the current campaign. */
export function MapLibraryDialog({ open, onClose, onAdd, onOpenAdded }: MapLibraryDialogProps) {
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('md'));
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [items, setItems] = useState<ApiMapLibraryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [facets, setFacets] = useState<ApiMapTagFacet[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState<string | null>(null);
  const [added, setAdded] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<ApiMapLibraryItem | null>(null);
  const requestSeq = useRef(0);

  // Debounce typing; chips apply immediately.
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(search), 250);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (!open) return;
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
  }, [open, query, tags]);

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

  return (
    <Dialog open={open} onClose={onClose} fullScreen={fullScreen} fullWidth maxWidth="xl" slotProps={{ paper: { sx: { height: fullScreen ? undefined : '92vh' } } }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 2, py: 1.5, borderBottom: '1px solid', borderColor: 'divider' }}>
        <Typography variant="h6" sx={{ flexGrow: 1 }}>
          Battle-map library
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {total} map{total === 1 ? '' : 's'}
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
        </Box>

        <Box sx={{ flexGrow: 1, overflowY: 'auto', p: 2, minHeight: 0 }}>
          {error && (
            <Typography color="error" variant="body2" sx={{ mb: 2 }}>
              {error}
            </Typography>
          )}
          {!loading && items.length === 0 && !error && (
            <Box sx={{ textAlign: 'center', py: 8 }}>
              <Typography variant="body2" color="text.secondary">
                {total === 0 && !query && tags.length === 0 ? 'The map library is empty.' : 'No library maps match that search or those tags.'}
              </Typography>
            </Box>
          )}
          <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: `repeat(auto-fill, minmax(${su(280)}px, 1fr))` }}>
            {items.map((item) => {
              const info = libraryInfo(item);
              const primary = item.floors.find((f) => f.id === item.primary_floor_id) ?? item.floors[0];
              const addedId = added[item.id];
              return (
                <Paper key={item.id} variant="outlined" sx={{ borderRadius: 2, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                  <Box
                    role="button"
                    tabIndex={0}
                    aria-label={`Preview ${item.name}`}
                    onClick={() => setPreview(item)}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setPreview(item)}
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
                      {item.floors.length > 1 && (
                        <Chip size="small" icon={<LayersIcon />} label={item.floors.length} sx={{ bgcolor: 'background.paper' }} />
                      )}
                      <Chip size="small" icon={<ZoomInIcon />} label="Preview" sx={{ bgcolor: 'background.paper' }} />
                    </Stack>
                  </Box>
                  <Stack spacing={1} sx={{ p: 1.5, flexGrow: 1 }}>
                    <Typography variant="subtitle1" sx={{ fontWeight: 600, lineHeight: 1.2 }}>
                      {item.name}
                    </Typography>
                    {item.floors.length > 1 && (
                      <Typography variant="caption" color="text.secondary">
                        {item.floors.map((f) => f.name).join('  /  ')}
                      </Typography>
                    )}
                    {item.description && (
                      <Typography
                        variant="body2"
                        color="text.secondary"
                        sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
                      >
                        {item.description}
                      </Typography>
                    )}
                    <MapTagChips tags={item.tags} max={8} selected={tags} onClick={toggleTag} />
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
                          onClick={() => void handleAdd(item)}
                        >
                          Add to campaign
                        </Button>
                      )}
                    </Stack>
                  </Stack>
                </Paper>
              );
            })}
          </Box>
          {loading && (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
              <CircularProgress />
            </Box>
          )}
          {!loading && items.length < total && (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}>
              <Button variant="outlined" onClick={loadMore}>
                Show {Math.min(PAGE, total - items.length)} more
              </Button>
            </Box>
          )}
        </Box>
      </DialogContent>
      <MapLibraryPreview item={preview} onClose={() => setPreview(null)} />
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
                {floor.width} × {floor.height} px
              </Typography>
            ) : null}
            <MapTagChips tags={item.tags} />
          </Stack>
        </>
      )}
    </Dialog>
  );
}
