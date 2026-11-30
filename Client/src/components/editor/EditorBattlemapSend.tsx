/** Phase 7 (Plan/05 §5.1; decisions 2, 3, 8): the battlemap's "Send to campaign map" and "Save to
 * library" - top-bar buttons plus their dialogs. The work is editor/io/battlemapSend.ts; this is
 * the chrome: pick a campaign + target map, see what each floor becomes, watch the render, and -
 * when the map page changed a floor since the last send - choose Replace / Keep / Merge per floor
 * and resend WITHOUT re-rendering. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import LinearProgress from '@mui/material/LinearProgress';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CollectionsBookmarkIcon from '@mui/icons-material/CollectionsBookmark';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import FileUploadIcon from '@mui/icons-material/FileUpload';
import SendIcon from '@mui/icons-material/Send';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { getActiveEditor } from '../../automation/activeEditor';
import { getSendTarget, SendConflictError, type ApiLibrarySaveResult, type ApiSendConflict, type ApiSendResult, type SendChoice } from '../../api/resources/battlemapSend';
import { listLibraryFacets } from '../../api/resources/mapLibrary';
import { listMapFloors, listMaps } from '../../api/resources/maps';
import type { ApiMap, ApiMapFloor } from '../../api/types';
import { floorPlan, suggestedLibraryTags, type FloorRender } from '../../editor/core/battle/sendPayload';
import { SEND_DEFAULT_GRID_SIZE, SEND_GRID_MAX, SEND_GRID_MIN } from '../../editor/core/battle/sendMath';
import { postSend, renderFloors, saveMapToLibrary, type SendProgress } from '../../editor/io/battlemapSend';
import type { EditorScene } from '../../editor/render/EditorScene';
import { mapPath } from '../../routes/paths';
import { useCampaignStore } from '../../store/useCampaignStore';
import { MAP_TAG_NAMESPACES, mapTagNamespace, mapTagValueLabel, parseMapTag, sortMapTags } from '../../utils/mapTags';
import { su } from '../../theme/uiScale';
import { OutputMenuButton } from './EditorOutputMenu';
import { VttExportDialog } from './VttDialogs';
import { useVttImport } from './useVttImport';
import { useEditor, useEditorVersion } from './EditorContext';

type Notify = (message: string, severity?: 'success' | 'info' | 'warning' | 'error') => void;
const NEW_MAP = '__new__';

const CHOICE_LABEL: Record<Exclude<SendChoice, 'auto'>, string> = { replace: "Replace with the editor's", keep: "Keep the map's", merge: 'Merge' };
const CHOICE_HELP: Record<Exclude<SendChoice, 'auto'>, string> = {
  replace: 'The editor’s walls, doors and lights replace the map’s.',
  keep: 'The map keeps its walls, doors and lights; only the image and grid update.',
  merge: 'The editor’s items replace items with the same id; items added on the map page stay.',
};

/** The top bar's output control on battlemaps (Plan/11 §3.12): "Send to map" as the split
 * button's main half, and the shared output menu as its ▾ - with "Save to library" and the
 * Universal VTT items in it. They were three more buttons in the bar until UI1. */
export function BattlemapSendControls({ worldId, campaignId, scene, disabled, onNotice, onExport }: { worldId: string; campaignId: string | null; scene: () => EditorScene | undefined; disabled?: string; onNotice: Notify; onExport: (opts?: { options?: boolean; tab?: 'image' | 'print' }) => void }) {
  const editor = useEditor();
  const [sendOpen, setSendOpen] = useState(false);
  const [libOpen, setLibOpen] = useState(false);
  const [vttOpen, setVttOpen] = useState(false);
  const vttImport = useVttImport(() => {
    const a = getActiveEditor();
    return a ? { worldId: a.worldId, campaignId: a.campaignId } : null;
  });
  if (editor.doc.mode !== 'battlemap') return null;
  return (
    <Box sx={{ display: 'flex', alignItems: 'center' }}>
      <Tooltip title={disabled ?? 'Render each floor and send it - with walls, doors and lights - to a campaign map. Tokens, initiative and explored fog on the map are kept.'}>
        <span>
          <Button size="small" variant="contained" startIcon={<SendIcon />} disabled={!!disabled} onClick={() => setSendOpen(true)} data-testid="send-to-map" sx={{ whiteSpace: 'nowrap', borderTopRightRadius: 0, borderBottomRightRadius: 0 }}>
            Send to map
          </Button>
        </span>
      </Tooltip>
      <OutputMenuButton
        worldId={worldId}
        onExport={onExport}
        disabled={!!disabled}
        extra={(close) => [
          <MenuItem
            key="library"
            data-testid="save-to-library"
            onClick={() => {
              close();
              setLibOpen(true);
            }}
          >
            <ListItemIcon>
              <CollectionsBookmarkIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Save to the map library…" secondary="Any campaign can use it; re-saving updates it" />
          </MenuItem>,
          <MenuItem
            key="vtt-export"
            data-testid="map-menu-vtt-export"
            onClick={() => {
              close();
              setVttOpen(true);
            }}
          >
            <ListItemIcon>
              <FileDownloadIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Universal VTT (.dd2vtt)…" secondary="For Foundry, Arkenforge, Owlbear…: picture, walls, doors, lights" />
          </MenuItem>,
          <MenuItem
            key="vtt-import"
            data-testid="map-menu-vtt-import"
            disabled={vttImport.busy}
            onClick={() => {
              close();
              vttImport.pick();
            }}
          >
            <ListItemIcon>
              <FileUploadIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary={vttImport.busy ? 'Importing…' : 'Import Universal VTT…'} secondary={vttImport.error ?? 'Opens it as a new battlemap'} />
          </MenuItem>,
        ]}
      />
      {vttImport.element}
      {vttOpen && <VttExportDialog open onClose={() => setVttOpen(false)} />}
      {sendOpen && <SendToMapDialog worldId={worldId} campaignId={campaignId} scene={scene} onClose={() => setSendOpen(false)} onNotice={onNotice} />}
      {libOpen && <SaveToLibraryDialog scene={scene} onClose={() => setLibOpen(false)} onNotice={onNotice} />}
    </Box>
  );
}

function ProgressBlock({ progress, onCancel }: { progress: SendProgress | null; onCancel: () => void }) {
  const pct = Math.round((progress?.progress ?? 0) * 100);
  return (
    <Box sx={{ mt: 2 }} data-testid="send-progress">
      <Stack direction="row" sx={{ alignItems: 'center', mb: 0.5 }}>
        <Typography variant="body2" sx={{ flex: 1 }} noWrap>
          {progress?.floorCount && progress.floorCount > 1 && progress.phase === 'rendering' ? `Floor ${progress.floorIndex} of ${progress.floorCount} · ` : ''}
          {progress?.message ?? 'Starting…'}
        </Typography>
        <Typography variant="caption" color="text.secondary" sx={{ mx: 1 }}>
          {pct}%
        </Typography>
        <Button size="small" onClick={onCancel}>
          Cancel
        </Button>
      </Stack>
      <LinearProgress variant="determinate" value={pct} />
    </Box>
  );
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ------------------------------------------------------------------------------ send

function SendToMapDialog({ worldId, campaignId, scene, onClose, onNotice }: { worldId: string; campaignId: string | null; scene: () => EditorScene | undefined; onClose: () => void; onNotice: Notify }) {
  const editor = useEditor();
  useEditorVersion();
  const campaigns = useCampaignStore((s) => s.campaigns);
  const campaignsLoaded = useCampaignStore((s) => s.campaignsLoaded);
  const fetchCampaigns = useCampaignStore((s) => s.fetchCampaigns);
  const worldCampaigns = useMemo(() => campaigns.filter((c) => c.worldId === worldId), [campaigns, worldId]);
  const [campaign, setCampaign] = useState<string>(campaignId ?? '');
  const [maps, setMaps] = useState<ApiMap[]>([]);
  const [target, setTarget] = useState<string>(NEW_MAP);
  const [mapFloors, setMapFloors] = useState<ApiMapFloor[]>([]);
  const [mapName, setMapName] = useState(editor.name);
  const [gridSize, setGridSize] = useState(SEND_DEFAULT_GRID_SIZE);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<SendProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<ApiSendConflict[] | null>(null);
  const [choices, setChoices] = useState<Record<string, Exclude<SendChoice, 'auto'>>>({});
  const [result, setResult] = useState<ApiSendResult | null>(null);
  const renders = useRef<Map<string, FloorRender> | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!campaignsLoaded) void fetchCampaigns();
  }, [campaignsLoaded, fetchCampaigns]);
  useEffect(() => {
    if (!campaign && worldCampaigns.length) setCampaign(worldCampaigns[0].id);
  }, [campaign, worldCampaigns]);

  // The campaign's maps + the project's linked map (the default target).
  useEffect(() => {
    if (!campaign) return;
    let live = true;
    void Promise.all([listMaps({ campaign_id: campaign, limit: 200 }), getSendTarget(editor.projectId, campaign)])
      .then(([page, t]) => {
        if (!live) return;
        setMaps(page.items);
        setTarget(t.linked_map?.id ?? NEW_MAP);
        if (t.linked_map) setGridSize(t.linked_map.grid_size);
      })
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [campaign, editor.projectId]);

  useEffect(() => {
    if (target === NEW_MAP) {
      setMapFloors([]);
      return;
    }
    let live = true;
    void listMapFloors(target)
      .then((f) => live && setMapFloors(f))
      .catch(() => live && setMapFloors([]));
    const m = maps.find((x) => x.id === target);
    if (m) setGridSize(m.grid_size);
    return () => {
      live = false;
    };
  }, [target, maps]);

  const plan = useMemo(() => floorPlan(editor.doc, mapFloors), [editor.doc, mapFloors]);
  const unreviewed = plan.rows.reduce((n, r) => n + r.unreviewedWalls, 0);

  const run = async (withChoices: Record<string, Exclude<SendChoice, 'auto'>>) => {
    const s = scene();
    if (!s) return;
    setBusy(true);
    setError(null);
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      renders.current ??= await renderFloors(s, editor, setProgress, ctl.signal);
      setProgress((p) => ({ ...(p ?? { floorIndex: 0, floorCount: 0, floorName: null }), phase: 'sending', progress: 0.97, message: 'Updating the campaign map…' }));
      const res = await postSend(editor, renders.current, { campaignId: campaign, mapId: target === NEW_MAP ? null : target, mapName, gridSize, choices: withChoices });
      setResult(res);
      setConflicts(null);
      onNotice(res.created_map ? `Created "${res.map.name}"` : `Updated "${res.map.name}"`, 'success');
    } catch (e) {
      if (e instanceof SendConflictError) {
        setConflicts(e.conflicts);
        setChoices((c) => Object.fromEntries(e.conflicts.map((x) => [x.editor_floor_id, c[x.editor_floor_id] ?? 'merge'])));
      } else if (!(e instanceof DOMException && e.name === 'AbortError')) setError(errorText(e));
      if (!(e instanceof SendConflictError)) renders.current = null;
    } finally {
      setBusy(false);
      setProgress(null);
      abort.current = null;
    }
  };

  const close = () => {
    abort.current?.abort();
    onClose();
  };
  const canSend = !!campaign && !busy && (target !== NEW_MAP || !!mapName.trim());

  return (
    <Dialog open onClose={busy ? undefined : close} maxWidth="sm" fullWidth data-testid="send-dialog">
      <DialogTitle>Send to campaign map</DialogTitle>
      <DialogContent>
        {result ? (
          <Stack spacing={1.5} sx={{ pt: 1 }} data-testid="send-result">
            <Alert severity="success">
              {result.created_map ? 'Created' : 'Updated'} <b>{result.map.name}</b> - {result.floors.length - result.kept_floors.length} floor{result.floors.length - result.kept_floors.length === 1 ? '' : 's'} from the editor
              {result.created_floors.length ? ` (${result.created_floors.length} new)` : ''}.
            </Alert>
            {result.kept_floors.length > 0 && (
              <Typography variant="body2" color="text.secondary">
                Kept on the map (not in the editor): {result.kept_floors.map((f) => f.name).join(', ')}
              </Typography>
            )}
          </Stack>
        ) : (
          <Stack spacing={2} sx={{ pt: 1 }}>
            <TextField select size="small" label="Campaign" value={campaign} onChange={(e) => setCampaign(e.target.value)} disabled={busy} slotProps={{ htmlInput: { 'data-testid': 'send-campaign' } }}>
              {worldCampaigns.map((c) => (
                <MenuItem key={c.id} value={c.id}>
                  {c.name}
                </MenuItem>
              ))}
            </TextField>
            {campaign && (
              <TextField select size="small" label="Map" value={target} onChange={(e) => setTarget(e.target.value)} disabled={busy} slotProps={{ htmlInput: { 'data-testid': 'send-target' } }}>
                <MenuItem value={NEW_MAP}>
                  <i>New map</i>
                </MenuItem>
                {maps.map((m) => (
                  <MenuItem key={m.id} value={m.id}>
                    {m.name}
                  </MenuItem>
                ))}
              </TextField>
            )}
            <Stack direction="row" spacing={1}>
              {target === NEW_MAP && <TextField size="small" label="Map name" value={mapName} onChange={(e) => setMapName(e.target.value)} disabled={busy} sx={{ flex: 1 }} />}
              <TextField
                size="small"
                type="number"
                label="Grid on the map (px / square)"
                value={gridSize}
                onChange={(e) => setGridSize(Math.max(SEND_GRID_MIN, Math.min(SEND_GRID_MAX, Math.round(Number(e.target.value) || SEND_DEFAULT_GRID_SIZE))))}
                disabled={busy}
                sx={{ width: su(260) }}
                helperText="Token size on the play map; the grid lines up whatever you pick."
              />
            </Stack>
            <Box>
              <Typography variant="overline" color="text.secondary">
                Floors
              </Typography>
              <Stack spacing={0.5} data-testid="send-floors">
                {plan.rows.map((r) => (
                  <Stack key={r.floorId} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                    <Typography variant="body2" sx={{ fontWeight: 600, minWidth: su(160) }} noWrap>
                      {r.name}
                    </Typography>
                    <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }} noWrap>
                      {r.mapFloorId ? `updates "${r.mapFloorName}"` : 'new floor'} · {r.walls} walls · {r.doors} doors · {r.lights} lights
                    </Typography>
                    {r.unreviewedWalls > 0 && <Chip size="small" color="warning" variant="outlined" label={`${r.unreviewedWalls} unreviewed`} />}
                  </Stack>
                ))}
                {plan.keptOnMap.map((f) => (
                  <Stack key={f.id} direction="row" spacing={1} sx={{ alignItems: 'center', opacity: 0.7 }}>
                    <Typography variant="body2" sx={{ minWidth: su(160) }} noWrap>
                      {f.name}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      only on the map - kept
                    </Typography>
                  </Stack>
                ))}
              </Stack>
            </Box>
            {unreviewed > 0 && (
              <Alert severity="warning" icon={<WarningAmberIcon />} data-testid="send-unreviewed">
                {unreviewed} auto-wall candidate{unreviewed === 1 ? '' : 's'} not reviewed yet - they are sent as walls. Accept or delete them first if some are wrong.
              </Alert>
            )}
            {conflicts && (
              <Alert severity="info" data-testid="send-conflicts">
                <Typography variant="body2" sx={{ mb: 1 }}>
                  The map page changed these floors since the last send. Choose what to do with each:
                </Typography>
                <Stack spacing={1}>
                  {conflicts.map((c) => (
                    <Box key={c.editor_floor_id}>
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>
                        {c.name} <span style={{ fontWeight: 400 }}>({c.fields.join(', ')} edited on the map)</span>
                      </Typography>
                      <ToggleButtonGroup
                        size="small"
                        exclusive
                        value={choices[c.editor_floor_id] ?? 'merge'}
                        onChange={(_, v: Exclude<SendChoice, 'auto'> | null) => v && setChoices((x) => ({ ...x, [c.editor_floor_id]: v }))}
                        data-testid={`send-choice-${c.editor_floor_id}`}
                      >
                        {(['replace', 'keep', 'merge'] as const).map((k) => (
                          <Tooltip key={k} title={CHOICE_HELP[k]}>
                            <ToggleButton value={k} data-testid={`send-choice-${c.editor_floor_id}-${k}`}>
                              {CHOICE_LABEL[k]}
                            </ToggleButton>
                          </Tooltip>
                        ))}
                      </ToggleButtonGroup>
                    </Box>
                  ))}
                </Stack>
              </Alert>
            )}
            {error && <Alert severity="error">{error}</Alert>}
            {busy && <ProgressBlock progress={progress} onCancel={() => abort.current?.abort()} />}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        {result ? (
          <>
            <Button onClick={close}>Close</Button>
            <Button variant="contained" component={RouterLink} to={mapPath(worldId, result.map.campaign_id ?? campaign, result.map.id)} data-testid="send-open-map">
              Open map
            </Button>
          </>
        ) : (
          <>
            <Button onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button variant="contained" startIcon={<SendIcon />} disabled={!canSend} onClick={() => void run(conflicts ? choices : {})} data-testid="send-confirm">
              {conflicts ? 'Send with these choices' : target === NEW_MAP ? 'Create map' : 'Update map'}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------ library

/** Values the tag dialog offers as one-click chips for the namespaces the document can judge. */
const QUICK: Record<string, string[]> = {
  floors: ['single', 'multi'],
  size: ['small', 'medium', 'large'],
  light: ['day', 'night', 'dark', 'magical', 'lava-lit'],
};

function SaveToLibraryDialog({ scene, onClose, onNotice }: { scene: () => EditorScene | undefined; onClose: () => void; onNotice: Notify }) {
  const editor = useEditor();
  const [name, setName] = useState(editor.name);
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<string[]>(() => sortMapTags(suggestedLibraryTags(editor.doc)).map((t) => t.tag));
  const [vocab, setVocab] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<SendProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ApiLibrarySaveResult | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    void listLibraryFacets({})
      .then((f) => live && setVocab(f.map((x) => x.tag)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const toggle = (tag: string) => {
    const p = parseMapTag(tag)!;
    // floors / size are single-valued; the rest are sets.
    const single = p.namespace === 'floors' || p.namespace === 'size';
    setTags((cur) => {
      const has = cur.includes(tag);
      const base = single ? cur.filter((t) => parseMapTag(t)?.namespace !== p.namespace) : cur.filter((t) => t !== tag);
      return sortMapTags(has ? base : [...base, tag]).map((t) => t.tag);
    });
  };

  const save = async () => {
    const s = scene();
    if (!s) return;
    setBusy(true);
    setError(null);
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      const res = await saveMapToLibrary(s, editor, { name: name.trim(), description: description.trim() || null, tags }, setProgress, ctl.signal);
      setResult(res);
      onNotice(res.created ? `"${res.map.name}" added to the map library` : `Library map "${res.map.name}" updated`, 'success');
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(errorText(e));
    } finally {
      setBusy(false);
      setProgress(null);
      abort.current = null;
    }
  };
  const close = () => {
    abort.current?.abort();
    onClose();
  };
  const free = tags.filter((t) => !QUICK[parseMapTag(t)?.namespace ?? '']);

  return (
    <Dialog open onClose={busy ? undefined : close} maxWidth="sm" fullWidth data-testid="library-dialog">
      <DialogTitle>Save to the map library</DialogTitle>
      <DialogContent>
        {result ? (
          <Alert severity="success" sx={{ mt: 1 }} data-testid="library-result" data-map-id={result.map.id}>
            {result.created ? 'Added' : 'Updated'} <b>{result.map.name}</b> in the map library ({result.map.floors.length} floor{result.map.floors.length === 1 ? '' : 's'}). Campaigns add it from Maps → Map library; saving again updates this entry.
          </Alert>
        ) : (
          <Stack spacing={2} sx={{ pt: 1 }}>
            <TextField size="small" label="Name" value={name} onChange={(e) => setName(e.target.value)} required disabled={busy} slotProps={{ htmlInput: { 'data-testid': 'library-name' } }} />
            <TextField size="small" label="Description" value={description} onChange={(e) => setDescription(e.target.value)} multiline minRows={2} disabled={busy} />
            {Object.entries(QUICK).map(([ns, values]) => {
              const meta = mapTagNamespace(ns);
              return (
                <Stack key={ns} direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
                  <Typography variant="body2" color="text.secondary" sx={{ minWidth: su(110) }}>
                    {meta.label}
                  </Typography>
                  {values.map((v) => {
                    const tag = `${ns}:${v}`;
                    const on = tags.includes(tag);
                    return <Chip key={tag} size="small" label={mapTagValueLabel(v)} color={on ? meta.color : 'default'} variant={on ? 'filled' : 'outlined'} onClick={() => toggle(tag)} disabled={busy} data-testid={`library-tag-${ns}-${v}`} />;
                  })}
                </Stack>
              );
            })}
            <Autocomplete
              multiple
              freeSolo
              size="small"
              options={vocab.filter((t) => !QUICK[parseMapTag(t)?.namespace ?? ''])}
              value={free}
              disabled={busy}
              onChange={(_, next) => {
                const clean = (next as string[]).map((t) => t.trim().toLowerCase().replace(/\s+/g, '-')).filter((t) => parseMapTag(t));
                setTags(sortMapTags([...tags.filter((t) => QUICK[parseMapTag(t)?.namespace ?? '']), ...clean]).map((t) => t.tag));
              }}
              renderValue={(value, getItemProps) =>
                value.map((t, index) => {
                  const p = parseMapTag(t);
                  const { key, ...rest } = getItemProps({ index });
                  return <Chip key={key} {...rest} size="small" color={mapTagNamespace(p?.namespace ?? '').color} label={p ? `${mapTagNamespace(p.namespace).label}: ${mapTagValueLabel(p.value)}` : t} />;
                })
              }
              renderInput={(params) => <TextField {...params} label="More tags" placeholder={`${MAP_TAG_NAMESPACES[0].id}:forest, site:crypt, encounter:ambush…`} />}
            />
            <Typography variant="caption" color="text.secondary">
              Floors, size and light are pre-filled from the map; walls, doors and lights go with it into every campaign that adds it.
            </Typography>
            {error && <Alert severity="error">{error}</Alert>}
            {busy && <ProgressBlock progress={progress} onCancel={() => abort.current?.abort()} />}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        {result ? (
          <Button variant="contained" onClick={close}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button variant="contained" startIcon={<CollectionsBookmarkIcon />} disabled={busy || !name.trim()} onClick={() => void save()} data-testid="library-confirm">
              Save to library
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}

