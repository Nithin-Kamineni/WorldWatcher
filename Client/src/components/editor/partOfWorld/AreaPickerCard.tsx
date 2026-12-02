/** The area picker's card (Plan 12 S5, preview 3): "New map from this area".
 *
 * At rest it shows at most six controls (Plan/11 §3.4): the "I'm making a…" chips, Compare with ▾,
 * the size (flat maps only - a globe child's size follows its kind), Name, Cancel and Create. The
 * rest is read-out: Area / Centre / New map / Detail / About, the fit bars of the picked kind and
 * its neighbours, the advice when it does not fit, and the mode in plain words. Progress and the
 * created state stay in the card (detail-progress, detail-created, detail-open). */
import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import LinearProgress from '@mui/material/LinearProgress';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import type { Editor } from '../../../editor/core/Editor';
import { boxForRung, fitBarRungs, formatBoxSize, formatLat, formatZoom, goodZone, pickerRungs, type BoxFacts, type PickerSpace } from '../../../editor/core/atlas/areaPicker';
import { DETAIL_RESOLUTIONS, childCanvasSize, type DetailResolution } from '../../../editor/core/atlas/detailRect';
import { formatLatLon } from '../../../editor/core/atlas/geoFrame';
import { REAL_PLACES, aboutText, fitsText, placeKm } from '../../../editor/core/atlas/realPlaces';
import { MODE_LABEL, fitAdvice, fitFor, formatKmPerPx, modeSentence, type Rung } from '../../../editor/core/atlas/scaleLadder';
import type { CreateDetailInput, DetailProgress } from '../../../editor/io/detailMapIo';
import { su } from '../../../theme/uiScale';
import { cancelDetailPicker, detailUi, updateDetailUi, type DetailUi } from '../detailMapActions';
import { PICKER_CHROME_ATTR, canvasEl, glassSx, spx, verdictColour } from './pickerStyles';

const PLACES_BY_NAME = [...REAL_PLACES].sort((a, b) => a.name.localeCompare(b.name));
const fmt = (n: number) => n.toLocaleString('en-US');

export function AreaPickerCard({
  editor,
  space,
  state,
  facts,
  placeId,
  parentKind,
  onLocked,
  onCreate,
  onOpen,
}: {
  editor: Editor;
  space: PickerSpace;
  state: DetailUi;
  facts: BoxFacts | null;
  placeId: string | null;
  /** "World", "Continent"... - what the open map is. */
  parentKind: string;
  onLocked: (locked: boolean) => void;
  onCreate: (input: CreateDetailInput, onProgress: (p: DetailProgress) => void) => Promise<string>;
  onOpen: (id: string) => void;
}) {
  const [name, setName] = useState('');
  const [progress, setProgress] = useState<DetailProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [placeAnchor, setPlaceAnchor] = useState<HTMLElement | null>(null);
  const rungs = pickerRungs(space);
  const busy = !!progress && !created && !error;
  const locked = busy || !!created;
  const rung = facts?.rung ?? null;
  const kindLabel = (rung?.label ?? 'detail').toLowerCase();
  const place = placeId ? placeKm(placeId) : null;
  const scaled = !!space.kmPerPx;

  const pick = (r: Rung) => {
    const cur = detailUi(editor).box;
    let centre = cur ? { x: cur.cx, y: cur.cy } : null;
    if (!centre) {
      const el = canvasEl();
      const rc = el?.getBoundingClientRect();
      centre = editor.camera.screenToWorld({ x: (rc?.width ?? 0) / 2, y: (rc?.height ?? 0) / 2 });
    }
    updateDetailUi(editor, { kind: r.id, box: boxForRung(space, r, centre, cur) });
  };

  const create = async () => {
    if (!facts || !rung) return;
    setError(null);
    setProgress({ phase: 'terrain', progress: 0, message: 'Starting…' });
    onLocked(true);
    const finalName = name.trim() || `${editor.name} ${kindLabel}`;
    try {
      const input: CreateDetailInput = {
        rect: facts.rect,
        name: finalName,
        resolution: space.globe ? '8k' : state.resolution,
        ...(facts.frame ? { frame: facts.frame } : {}),
        mode: facts.mode,
        kind: rung.id,
      };
      setCreated(await onCreate(input, setProgress));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setProgress(null);
      onLocked(false);
    }
  };

  const advice = facts && rung && scaled && state.kind && facts.longKm !== null && facts.childKmPerPx !== null ? fitAdvice(rung, facts.longKm, facts.childKmPerPx) : null;
  const flatSizes = facts && !space.globe ? (Object.fromEntries(DETAIL_RESOLUTIONS.map((r) => [r.id, childCanvasSize(facts.rect, r.id)])) as Record<DetailResolution, { width: number; height: number }>) : null;

  return (
    <Box
      {...{ [PICKER_CHROME_ATTR]: '' }}
      data-testid="detail-dialog"
      role="region"
      aria-label="New map from this area"
      sx={{
        ...glassSx,
        position: 'absolute',
        left: spx(12),
        top: spx(12),
        zIndex: 16,
        width: su(340),
        maxHeight: `calc(100% - ${su(24)}px)`,
        overflowY: 'auto',
        display: 'flex',
        flexDirection: 'column',
        gap: spx(12),
        px: spx(14),
        py: spx(12),
        fontVariantNumeric: 'tabular-nums',
      }}
    >
      <Box>
        <Typography sx={{ fontSize: su(15), fontWeight: 600 }}>New map from this area</Typography>
        <Typography sx={{ fontSize: su(12), color: 'text.secondary' }}>{facts ? `Part of ${editor.name}.` : 'Say what you are making first; the box starts at the size that kind usually is.'}</Typography>
      </Box>

      {/* I'm making a… */}
      <Box>
        <Typography sx={{ fontSize: su(11), color: 'text.secondary', textTransform: 'uppercase', letterSpacing: '0.06em', mb: spx(4) }}>I&apos;m making a</Typography>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: spx(6) }} role="group" aria-label="I'm making a">
          {rungs.map((r) => {
            const on = state.kind === r.id;
            return (
              <Box
                key={r.id}
                component="button"
                type="button"
                disabled={locked}
                aria-pressed={on}
                data-testid={`detail-kind-${r.id}`}
                onClick={() => pick(r)}
                title={`${r.label}: usually ${r.minKm >= 1 ? fmt(r.minKm) : r.minKm * 1000 + ' m'}–${fmt(r.maxKm)} km across. ${r.readable}.`}
                sx={{
                  height: su(26),
                  px: spx(10),
                  borderRadius: `${su(13)}px`,
                  border: 1,
                  borderColor: on ? 'primary.main' : 'divider',
                  bgcolor: on ? 'action.selected' : 'transparent',
                  color: on ? 'primary.main' : 'text.secondary',
                  font: 'inherit',
                  fontSize: su(12),
                  fontWeight: on ? 600 : 400,
                  cursor: locked ? 'default' : 'pointer',
                  '&:hover:not(:disabled)': { borderColor: 'primary.main', color: 'text.primary' },
                  '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineOffset: 1 },
                }}
              >
                {r.label}
              </Box>
            );
          })}
        </Box>
      </Box>

      {facts && rung && (
        <>
          <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: spx(12), rowGap: spx(4), fontSize: su(12.5), '& dt': { color: 'text.secondary' }, '& dd': { m: 0 } }}>
            <dt>Area</dt>
            <dd data-testid="detail-area">
              {formatBoxSize(facts)}
              {facts.lat !== null && <Box component="span" sx={{ color: 'text.secondary' }}>{` at ${formatLat(facts.lat)}`}</Box>}
            </dd>
            {facts.lat !== null && facts.lon !== null && (
              <>
                <dt>Centre</dt>
                <dd data-testid="detail-centre">{formatLatLon(facts.lat, facts.lon)}</dd>
              </>
            )}
            <dt>New map</dt>
            <dd data-testid="detail-size">
              {fmt(facts.child.width)} × {fmt(facts.child.height)} px{facts.childKmPerPx !== null ? ` · ${formatKmPerPx(facts.childKmPerPx)}` : ''}
            </dd>
            <dt>Detail</dt>
            <dd data-testid="detail-zoom">
              {facts.zoom >= 1 ? `${formatZoom(facts.zoom)} the ${parentKind.toLowerCase()} map` : `coarser than the ${parentKind.toLowerCase()} map`}
            </dd>
            {facts.areaKm2 !== null && (
              <>
                <dt>About</dt>
                <dd data-testid="detail-about">{capitalise(aboutText(facts.areaKm2))}</dd>
              </>
            )}
          </Box>

          {scaled && facts.longKm !== null && <FitBars rungs={fitBarRungs(rungs, rung.id)} km={facts.longKm} picked={rung.id} />}
          {advice && (
            <Typography data-testid="detail-fit-advice" sx={{ fontSize: su(12), color: 'warning.main' }}>
              {advice}
            </Typography>
          )}

          <Box data-testid="detail-mode" data-mode={facts.mode} sx={{ borderRadius: `${su(8)}px`, bgcolor: 'action.hover', px: spx(10), py: spx(8) }}>
            <Typography sx={{ fontSize: su(10.5), color: 'text.secondary', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{MODE_LABEL[facts.mode]}</Typography>
            <Typography sx={{ fontSize: su(12.5) }}>{modeSentence(facts.mode, editor.name)}</Typography>
          </Box>

          {scaled && (
            <Box>
              <Button
                size="small"
                color="inherit"
                disabled={locked}
                onClick={(e) => setPlaceAnchor(e.currentTarget)}
                endIcon={<ExpandMoreIcon sx={{ fontSize: su(16) }} />}
                data-testid="detail-compare"
                sx={{ textTransform: 'none', fontSize: su(12.5), px: spx(6), ml: spx(-6) }}
              >
                {place ? (
                  <>
                    Compare with&nbsp;<b>{place.name}</b>
                  </>
                ) : (
                  'Compare with a real place'
                )}
              </Button>
              {place && facts.areaKm2 !== null && (
                <Typography data-testid="detail-compare-fits" sx={{ fontSize: su(11.5), color: 'text.secondary' }}>
                  {fitsText(place, facts.areaKm2)}
                </Typography>
              )}
              <Menu anchorEl={placeAnchor} open={!!placeAnchor} onClose={() => setPlaceAnchor(null)} slotProps={{ paper: { sx: { maxHeight: su(420) } } }}>
                <MenuItem dense selected={state.place === 'none'} data-testid="detail-compare-none" onClick={() => (updateDetailUi(editor, { place: 'none' }), setPlaceAnchor(null))}>
                  None
                </MenuItem>
                <MenuItem dense selected={state.place === 'auto'} data-testid="detail-compare-auto" onClick={() => (updateDetailUi(editor, { place: 'auto' }), setPlaceAnchor(null))}>
                  Closest in size
                </MenuItem>
                {PLACES_BY_NAME.map((p) => (
                  <MenuItem key={p.id} dense selected={state.place === p.id} data-testid={`detail-compare-${p.id}`} onClick={() => (updateDetailUi(editor, { place: p.id }), setPlaceAnchor(null))}>
                    {p.name}
                  </MenuItem>
                ))}
              </Menu>
            </Box>
          )}

          <Typography data-testid="detail-look" sx={{ fontSize: su(12), color: 'text.secondary' }}>
            {rung.keepsLook ? `Look: same as ${editor.name}` : 'Look: own default'}
          </Typography>

          {flatSizes && (
            <Box>
              <Typography sx={{ fontSize: su(11), color: 'text.secondary', mb: spx(4) }}>Size</Typography>
              <ToggleButtonGroup exclusive fullWidth size="small" value={state.resolution} onChange={(_, v: DetailResolution | null) => v && updateDetailUi(editor, { resolution: v })} disabled={locked}>
                {DETAIL_RESOLUTIONS.map((r) => (
                  <ToggleButton key={r.id} value={r.id} data-testid={`detail-res-${r.id}`} sx={{ flexDirection: 'column', py: spx(4), lineHeight: 1.2, textTransform: 'none', fontSize: su(12) }}>
                    <span style={{ fontWeight: 600 }}>{r.id === '8k' ? '8K' : r.id}</span>
                    <span style={{ fontSize: su(10.5), opacity: 0.75 }}>
                      {fmt(flatSizes[r.id].width)}×{fmt(flatSizes[r.id].height)}
                    </span>
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>
            </Box>
          )}

          <TextField
            label="Name"
            size="small"
            value={name}
            placeholder={`${editor.name} ${kindLabel}`}
            onChange={(e) => setName(e.target.value)}
            disabled={locked}
            sx={{ mt: spx(6) }}
            slotProps={{ htmlInput: { 'data-testid': 'detail-name' }, inputLabel: { shrink: true } }}
          />
        </>
      )}

      {progress && !created && (
        <Box>
          <LinearProgress variant="determinate" value={Math.round(progress.progress * 100)} sx={{ height: su(6), borderRadius: su(3) }} />
          <Typography sx={{ fontSize: su(11.5), color: 'text.secondary' }} data-testid="detail-progress">
            {progress.message}
          </Typography>
        </Box>
      )}
      {created && (
        <Alert severity="success" data-testid="detail-created" data-project-id={created} sx={{ fontSize: su(12.5) }}>
          Created. Open it now, or keep working here - its outline shows on this map.
        </Alert>
      )}
      {error && (
        <Alert severity="error" sx={{ fontSize: su(12.5) }}>
          {error}
        </Alert>
      )}

      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: spx(8) }}>
        {created ? (
          <>
            <Button size="small" onClick={() => cancelDetailPicker(editor)}>
              Stay here
            </Button>
            <Button size="small" variant="contained" onClick={() => onOpen(created)} data-testid="detail-open">
              Open {kindLabel} map
            </Button>
          </>
        ) : (
          <>
            <Button size="small" onClick={() => cancelDetailPicker(editor)} disabled={busy} data-testid="detail-cancel">
              Cancel
            </Button>
            <Button size="small" variant="contained" onClick={() => void create()} disabled={busy || !facts} data-testid="detail-create">
              Create {kindLabel} map
            </Button>
          </>
        )}
      </Box>
    </Box>
  );
}

const capitalise = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** One row per rung: label · a log bar (the good range shaded, a marker where the box is) · the
 * verdict, coloured success / warning / error. */
function FitBars({ rungs, km, picked }: { rungs: Rung[]; km: number; picked: string }) {
  return (
    <Box sx={{ display: 'grid', gap: spx(6) }} data-testid="detail-fit">
      {rungs.map((r) => {
        const f = fitFor(r, km);
        const z = goodZone(r);
        const c = verdictColour(f.verdict);
        return (
          <Box
            key={r.id}
            data-testid={`detail-fit-${r.id}`}
            data-verdict={f.verdict}
            sx={{ display: 'grid', gridTemplateColumns: `${su(76)}px 1fr ${su(78)}px`, gap: spx(10), alignItems: 'center', fontSize: su(12) }}
          >
            <Box component="span" sx={{ fontWeight: r.id === picked ? 600 : 400 }}>
              {r.label}
            </Box>
            <Box sx={{ position: 'relative', height: su(6), borderRadius: su(3), bgcolor: 'action.selected' }} aria-hidden>
              <Box sx={{ position: 'absolute', top: 0, bottom: 0, left: `${z.from * 100}%`, width: `${(z.to - z.from) * 100}%`, borderRadius: su(3), bgcolor: 'success.main', opacity: 0.28 }} />
              <Box
                sx={{
                  position: 'absolute',
                  top: '50%',
                  left: `${f.position * 100}%`,
                  width: su(10),
                  height: su(10),
                  borderRadius: '50%',
                  transform: 'translate(-50%, -50%)',
                  bgcolor: c,
                  border: 2,
                  borderColor: 'background.paper',
                }}
              />
            </Box>
            <Box component="em" sx={{ fontStyle: 'normal', textAlign: 'right', color: c, fontWeight: 600 }}>
              {f.text}
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}
