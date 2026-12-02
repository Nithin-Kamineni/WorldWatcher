/** New map (Plan 12 S1, preview 1): ONE screen - kind rail | settings | live preview. Pick what
 * you are mapping on the left, set it in the middle (presets, then one open group at a time,
 * closed groups showing their values), watch it on the right. Create makes the project, queues
 * the recipe (editor/core/newmap/newMapPlan.ts) and opens the editor, which runs it as one undo
 * step. Rendered by NewMapDialog. */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Badge from '@mui/material/Badge';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CasinoIcon from '@mui/icons-material/Casino';
import CloseIcon from '@mui/icons-material/Close';
import { MAX_CANVAS, MIN_CANVAS } from '../../../editor/core/document/createDocument';
import { requestStartUnexplored } from '../../../editor/core/document/unexplored';
import { randomSeed, type LandmassPattern } from '../../../editor/core/procgen/landmass';
import { BUILTIN_THEMES } from '../../../editor/core/theme/builtins';
import { themeSwatches } from '../../../editor/core/theme/resolve';
import {
  ASPECTS,
  FLAT_LONG_SIDES,
  GLOBE_WIDTHS,
  KIND_GROUPS,
  PATTERN_LABEL,
  RELIEF_LABEL,
  applyPreset,
  blankNote,
  canvasSize,
  climateSummary,
  createTimeHint,
  defaultSettings,
  displaySize,
  engineLandSummary,
  engineReliefSummary,
  engineWaterSummary,
  fmtNum,
  kindsInGroup,
  landSummary,
  kmPerPixel,
  latitudeText,
  mapKind,
  NEW_MAP_PEOPLE_DEFAULTS,
  NEW_MAP_MAGIC_DEFAULTS,
  magicSummary,
  peopleSummary,
  planetHint,
  presetsOf,
  scaleLine,
  sizeSummary,
  themeLabel,
  toKm,
  type AtlasKind,
  type BattleKind,
  battleGenSettings,
  battleGenSquares,
  type ClimateSettings,
  type EngineSettings,
  type MapKindId,
  type NewMapPeople,
  type NewMapSettings,
  type Relief,
} from '../../../editor/core/newmap/mapKinds';
import { KingdomsRow } from '../people/PeopleFields';
import { MagicFields } from '../magic/MagicFields';
import { CityFields } from '../city/CityFields';
import { CityPreview } from '../city/CityPreview';
import { CITY_GROUPS, type CityGroupId } from '../city/cityUi';
import { citySummary } from '../../../editor/core/worldgen/city/settings';
import { landmarksDisplay, settlementsDisplay } from '../people/peopleUi';
import { buildNewMapPlan, cityPreviewSettings, layoutSquares, previewInput, solvedWaterLevel } from '../../../editor/core/newmap/newMapPlan';
import { instantiateTemplate, listTemplates, onTemplatesChanged, requestCreationRecipe } from '../../../editor/io/docOps';
import { editorPath } from '../../../routes/paths';
import { useMapProjectStore } from '../../../store/useMapProjectStore';
import { getWorldById, useWorldStore } from '../../../store/useWorldStore';
import { su } from '../../../theme/uiScale';
import { WonderdraftImportDialog } from '../../atlas/WonderdraftImportDialog';
import type { TemplatePick } from '../TemplatePicker';
import { useVttImport } from '../useVttImport';
import { KIND_ICONS } from './kindIcons';
import { AtlasPreview, BattleSchematic } from './PreviewPane';
import { BattleGenFields } from '../battlegen/BattleGenFields';
import { BattleGenPreview } from '../battlegen/BattleGenPreview';
import { battleSummary } from '../../../editor/core/worldgen/battle/settings';
import type { BattleGenKind, BattleSettingsMap } from '../../../editor/core/worldgen/battle/types';
import { groundFlat } from './groundColours';
import { RangeRow, SettingsGroup, SliderRow, StepperRow } from './SettingsGroup';
import { WORLD_LIMITS, erosionLabel, iceCapsLabel, islandsLabel, lakesLabel, rainfallLabel, riversLabel, spreadLabel, temperatureLabel, tiltLabel, volcanismLabel } from '../../../editor/core/worldgen/settings';
import { ImportPane, PartOfWorldPane, TemplatesPane } from './StartFromPanes';

const RAIL_W = su(200);
const SETTINGS_W = su(360);

const PATTERNS: LandmassPattern[] = ['continent', 'archipelago', 'pangaea', 'island', 'uniform'];
const GROUNDS = ['grass', 'dry-grass', 'dirt', 'mud', 'sand', 'rock', 'cobble', 'flagstone', 'planks', 'snow', 'forest-floor', 'swamp', 'water'];
const groundName = (m: string) => m.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Plan 12 S13: what Create adds on top of the preview for kinds with their own generator. */
const KIND_GEN_CAPTION: Partial<Record<MapKindId, string>> = {
  'hex-crawl': 'Create also gives every hex one terrain and scatters a few sites (GM only)',
  'point-crawl': 'Create lays out sites joined by trails, with travel times',
  'sea-chart': 'Create adds depth soundings, currents, ports and reefs',
  underdark: 'Create carves the caverns, tunnels, lakes, fungus forests and sites',
  planar: 'Create draws the planes, their links and portals',
};

const NAME_HINTS: Partial<Record<MapKindId, string>> = {
  world: 'Aerth',
  continent: 'The Northern Reaches',
  kingdom: 'The Kingdom of Varn',
  'hex-crawl': 'The Wildlands',
  'sea-chart': 'The Sea of Gulls',
  city: 'Saltmere',
  town: 'Eskrow',
  underdark: 'The Deep Roads',
  dungeon: 'The Sunken Crypt',
  building: 'The Prancing Pony',
  ship: 'The Grey Gull',
};

/** The value from the render whose key last changed: a new object only when its content did. */
function useStableByKey<T>(value: T, key: string): T {
  const [held, setHeld] = useState({ key, value });
  if (held.key !== key) {
    setHeld({ key, value });
    return value;
  }
  return held.value;
}

function KindRail({ kind, onPick, templateCount }: { kind: MapKindId; onPick: (k: MapKindId) => void; templateCount: number | null }) {
  return (
    <Box
      component="nav"
      aria-label="Map kind"
      sx={{
        width: RAIL_W,
        flexShrink: 0,
        overflowY: 'auto',
        bgcolor: 'editor.chrome',
        borderRight: 1,
        borderColor: 'editor.chromeBorder',
        py: 1,
      }}
    >
      {KIND_GROUPS.map((g) => (
        <Box key={g.id} sx={{ mb: 1 }}>
          <Typography
            variant="overline"
            color="text.secondary"
            sx={{
              display: 'block',
              px: 2,
              lineHeight: 2.2,
              fontSize: '0.68rem',
            }}
          >
            {g.title}
          </Typography>
          {kindsInGroup(g.id).map((k) => {
            const Icon = KIND_ICONS[k.icon];
            const active = k.id === kind;
            return (
              <ButtonBase
                key={k.id}
                onClick={() => onPick(k.id)}
                aria-current={active ? 'true' : undefined}
                data-testid={`new-map-kind-${k.id}`}
                sx={{
                  width: '100%',
                  justifyContent: 'flex-start',
                  gap: 1.25,
                  px: 2,
                  py: `${su(7)}px`,
                  borderLeft: 3,
                  borderColor: active ? 'primary.main' : 'transparent',
                  bgcolor: active ? 'action.selected' : 'transparent',
                  color: active ? 'text.primary' : 'text.secondary',
                  '&:hover': {
                    bgcolor: active ? 'action.selected' : 'action.hover',
                    color: 'text.primary',
                  },
                }}
              >
                {Icon && <Icon sx={{ fontSize: su(20) }} />}
                <Typography
                  variant="body2"
                  sx={{
                    fontWeight: active ? 600 : 400,
                    flex: 1,
                    textAlign: 'left',
                  }}
                  noWrap
                >
                  {k.title}
                </Typography>
                {k.id === 'templates' && templateCount != null && templateCount > 0 && (
                  <Badge
                    badgeContent={templateCount}
                    color="primary"
                    sx={{
                      mr: 1.25,
                      '& .MuiBadge-badge': {
                        position: 'static',
                        transform: 'none',
                      },
                    }}
                    data-testid="new-map-template-count"
                  />
                )}
              </ButtonBase>
            );
          })}
        </Box>
      ))}
    </Box>
  );
}

export function NewMapScreen({ onClose, worldId, campaignId, defaultKind, pxLong }: { onClose: () => void; worldId: string; campaignId: string | null; defaultKind: MapKindId; pxLong: number }) {
  const navigate = useNavigate();
  const create = useMapProjectStore((s) => s.create);
  const worlds = useWorldStore((s) => s.worlds);
  const worldName = getWorldById(worlds, worldId)?.name;

  const [kindId, setKindId] = useState<MapKindId>(defaultKind);
  const [settings, setSettings] = useState<NewMapSettings>(() => defaultSettings(defaultKind, { pxLong, seed: randomSeed() }));
  const [name, setName] = useState('');
  const [group, setGroup] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<TemplatePick | null>(null);
  const [templateCount, setTemplateCount] = useState<number | null>(null);
  const [wdOpen, setWdOpen] = useState(false);
  const vtt = useVttImport(() => ({ worldId, campaignId }));
  // The rail's "My templates" count (both modes; the pane refreshes it too).
  useEffect(() => {
    let live = true;
    const load = () =>
      void listTemplates()
        .then((rows) => live && setTemplateCount(rows.length))
        .catch(() => undefined);
    load();
    const off = onTemplatesChanged(load);
    return () => {
      live = false;
      off();
    };
  }, []);

  const kind = mapKind(kindId);
  const atlas = kind.flavour === 'atlas' ? (kind as AtlasKind) : null;
  const battle = kind.flavour === 'battle' ? (kind as BattleKind) : null;
  // S12: settlement kinds show the city generator's five groups (ids `city-<group>`) before Size.
  const cityGroupIds = atlas?.city ? CITY_GROUPS.map((g) => `city-${g}`) : [];
  const groups = atlas ? (atlas.generates ? ['land', 'relief', ...(atlas.engine ? ['water'] : []), 'climate', ...(atlas.engine && settings.land ? ['people', 'magic'] : []), 'size', 'look'] : [...cityGroupIds, 'size', 'look']) : battle ? [...(battle.presets.length > 1 ? ['layout'] : []), ...(settings.battleGen ? ['battle-gen'] : []), 'grid', ...(settings.battleGen ? [] : ['look'])] : [];
  const openGroup = group === null ? (groups[0] ?? null) : groups.includes(group) ? group : null;

  const pickKind = (id: MapKindId) => {
    setKindId(id);
    setError(null);
    setGroup(null);
    if (mapKind(id).flavour !== 'start')
      setSettings((s) =>
        defaultSettings(id, {
          pxLong: s.kind === id ? s.pxLong : pxLong,
          seed: s.seed,
        }),
      );
  };
  /** A change to the shape or look: the preset chip no longer describes it. */
  const tweak = (patch: Partial<NewMapSettings>) => setSettings((s) => ({ ...s, ...patch, preset: '' }));
  const set = (patch: Partial<NewMapSettings>) => setSettings((s) => ({ ...s, ...patch }));
  const setLand = (patch: Partial<NonNullable<NewMapSettings['land']>>) => setSettings((s) => (s.land ? { ...s, land: { ...s.land, ...patch }, preset: '' } : s));
  const setWorld = (patch: Partial<EngineSettings>) => setSettings((s) => (s.world ? { ...s, world: { ...s.world, ...patch }, preset: '' } : s));
  /** Plan 12 S13: a generated battle map's settings; a building or a ship sizes the grid. */
  const setBattleGen = (patch: Partial<BattleSettingsMap[BattleGenKind]>) =>
    setSettings((s) => {
      if (!s.battleGen) return s;
      const { seed: _seed, ...rest } = patch as { seed?: number };
      void _seed;
      const battleGen = { ...s.battleGen, settings: { ...s.battleGen.settings, ...rest } };
      const [squaresX, squaresY] = battleGenSquares(battleGen, [s.squaresX, s.squaresY]);
      return { ...s, battleGen, squaresX, squaresY, preset: '' };
    });
  const battleGenFull = battleGenSettings(settings);
  /** World and Continent make their land with the world engine (Plan 12 S2). */
  const engine = !!atlas?.engine;

  const colours = useMemo(() => {
    const t = BUILTIN_THEMES.find((x) => x.id === settings.theme) ?? BUILTIN_THEMES[0];
    const [water, ground, coast] = themeSwatches(t);
    return { water, ground, coast };
  }, [settings.theme]);
  // Keyed on content, so a change that does not touch the picture (name, unexplored) redraws nothing.
  const inputKey = JSON.stringify([settings.kind, settings.land, settings.world, settings.seed, settings.relief, settings.climate, settings.people, settings.sizeKm, settings.pxLong, settings.aspect, colours]);
  const input = useStableByKey(previewInput(settings, colours), inputKey);
  // S12: settlement kinds preview the city generator instead (keyed on content, like `input`).
  const cityPreview = useStableByKey(cityPreviewSettings(settings), JSON.stringify([settings.city, settings.seed]));

  const { width, height } = kind.flavour === 'start' ? { width: 0, height: 0 } : canvasSize(settings);
  const tooBig = width > MAX_CANVAS || height > MAX_CANVAS;
  const tooSmall = kind.flavour !== 'start' && (width < MIN_CANVAS || height < MIN_CANVAS);
  const note = blankNote(kind, settings);
  const secs = createTimeHint(settings);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (kindId === 'templates') {
        if (!pick) return;
        const made = await instantiateTemplate(pick.id, {
          worldId,
          campaignId,
          name: name.trim() || pick.name,
        });
        onClose();
        navigate(editorPath(made.worldId, made.projectId));
        return;
      }
      // S12: a settlement takes the map's name (empty = the generator names it).
      const forPlan = settings.city ? { ...settings, city: { ...settings.city, name: name.trim() } } : settings;
      const plan = buildNewMapPlan(forPlan, solvedWaterLevel(settings)?.waterLevel);
      const row = await create({
        worldId,
        campaignId,
        name: name.trim() || (kind.flavour === 'battle' ? kind.title : `New ${kind.title.toLowerCase()}`),
        ...plan.create,
      });
      if (plan.startUnexplored) requestStartUnexplored(row.id);
      if (plan.recipe) requestCreationRecipe(row.id, plan.recipe);
      onClose();
      navigate(editorPath(worldId, row.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string) => setGroup(openGroup === id ? '' : id);
  const groupProps = (id: string) => ({
    id,
    open: openGroup === id,
    onToggle: () => toggle(id),
  });

  // ---------------------------------------------------------------- settings groups

  const coastSlider = settings.land && (
    <SliderRow
      label="Coastline"
      value={settings.land.roughness}
      display={settings.land.roughness < 0.4 ? 'Smooth' : settings.land.roughness > 0.65 ? 'Ragged' : 'Rough'}
      min={0}
      max={1}
      step={0.05}
      onChange={(v) => setLand({ roughness: v })}
      testId="new-map-roughness"
    />
  );

  const landGroup = atlas?.generates && (
    <SettingsGroup {...groupProps('land')} title="Land" summary={engine ? engineLandSummary(settings.land, settings.world) : landSummary(settings.land)}>
      {settings.land && engine && settings.world ? (
        <>
          <SliderRow label="Land vs sea" value={settings.land.landPct} display={`${Math.round(settings.land.landPct)}% land`} min={5} max={95} onChange={(v) => setLand({ landPct: v })} testId="new-map-land-pct" />
          <StepperRow label="Continents" value={settings.world.continents} min={WORLD_LIMITS.continents[0]} max={WORLD_LIMITS.continents[1]} onChange={(v) => setWorld({ continents: v })} testId="new-map-continents" />
          <SliderRow
            label="Continent sizes"
            value={settings.world.sizeSpread}
            display={spreadLabel(settings.world.sizeSpread)}
            min={0}
            max={1}
            step={0.05}
            ends={['All similar', 'One giant']}
            disabled={settings.world.continents === 1}
            hint="One continent"
            onChange={(v) => setWorld({ sizeSpread: v })}
            testId="new-map-spread"
          />
          <SliderRow label="Islands" value={settings.world.islands} display={islandsLabel(settings.world.islands)} min={0} max={1} step={0.05} onChange={(v) => setWorld({ islands: v })} testId="new-map-islands" />
          {coastSlider}
        </>
      ) : settings.land ? (
        <>
          <SliderRow label="Land vs sea" value={settings.land.landPct} display={`${Math.round(settings.land.landPct)}% land`} min={5} max={95} onChange={(v) => setLand({ landPct: v })} testId="new-map-land-pct" />
          <TextField select size="small" label="Continents" value={settings.land.pattern} onChange={(e) => setLand({ pattern: e.target.value as LandmassPattern })} slotProps={{ htmlInput: { 'data-testid': 'new-map-pattern' } }}>
            {PATTERNS.map((p) => (
              <MenuItem key={p} value={p}>
                {PATTERN_LABEL[p]}
              </MenuItem>
            ))}
          </TextField>
          {coastSlider}
          <SliderRow label="Islands" value={settings.land.detail} display={settings.land.detail <= 3 ? 'Few' : settings.land.detail >= 6 ? 'Many' : 'Some'} min={1} max={8} onChange={(v) => setLand({ detail: v })} testId="new-map-detail" />
        </>
      ) : (
        <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
          <Typography variant="body2" color="text.secondary">
            No land - the map starts as open sea. Paint land with the land brush (B) or the landmass wizard (Ctrl+G).
          </Typography>
          <Button size="small" variant="outlined" onClick={() => setSettings((s) => applyPreset(s, presetsOf(kind)[0].id))} sx={{ textTransform: 'none' }}>
            Generate land
          </Button>
        </Stack>
      )}
    </SettingsGroup>
  );

  const reliefToggle = (
    <ToggleButtonGroup exclusive size="small" fullWidth value={settings.relief} onChange={(_, v: Relief | null) => v && tweak({ relief: v })} aria-label={engine ? 'Mountains' : 'Relief'}>
      {(['none', 'some', 'rugged'] as Relief[]).map((r) => (
        <ToggleButton key={r} value={r} data-testid={`new-map-relief-${r}`} sx={{ textTransform: 'none' }}>
          {r === 'none' ? 'None' : r === 'some' ? 'Some' : 'Rugged'}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );

  const reliefGroup = atlas?.generates && (
    <SettingsGroup {...groupProps('relief')} title="Relief" summary={engine && settings.world ? engineReliefSummary(settings.world, settings.relief) : RELIEF_LABEL[settings.relief]}>
      {engine && settings.world ? (
        <>
          <StepperRow label="Plates" value={settings.world.plates} min={WORLD_LIMITS.plates[0]} max={WORLD_LIMITS.plates[1]} onChange={(v) => setWorld({ plates: v })} testId="new-map-plates" />
          <SliderRow
            label="Volcanism"
            value={settings.world.volcanism}
            display={volcanismLabel(settings.world.volcanism).replace(/^./, (c) => c.toUpperCase())}
            min={0}
            max={1}
            step={0.05}
            onChange={(v) => setWorld({ volcanism: v })}
            testId="new-map-volcanism"
          />
          <SliderRow
            label="Erosion"
            value={settings.world.erosion}
            display={erosionLabel(settings.world.erosion).replace(/^./, (c) => c.toUpperCase())}
            min={0}
            max={1}
            step={0.05}
            ends={['Young, sharp', 'Old, worn']}
            onChange={(v) => setWorld({ erosion: v })}
            testId="new-map-erosion"
          />
          <Box>
            <Typography variant="body2" sx={{ mb: 0.5 }}>
              Mountains
            </Typography>
            {reliefToggle}
          </Box>
          <Typography variant="caption" color="text.secondary">
            Ranges rise where plates collide; island arcs and hotspot chains bring the volcanoes. Drawn as contours and hill shade in the editor.
          </Typography>
        </>
      ) : (
        <>
          {reliefToggle}
          <Typography variant="caption" color="text.secondary">
            Ground climbs inland from the coast with seeded mountain ridges - today&apos;s elevation generator, drawn as contours and hill shade in the editor.
          </Typography>
        </>
      )}
    </SettingsGroup>
  );

  // Plan 12 S3: engine kinds only - the other land kinds have no water stage yet.
  const waterGroup = atlas?.generates && engine && (
    <SettingsGroup {...groupProps('water')} title="Water" summary={settings.world ? engineWaterSummary(settings.world) : 'No land'}>
      {settings.world ? (
        <>
          <SliderRow
            label="Rivers"
            value={settings.world.rivers}
            display={riversLabel(settings.world.rivers).replace(/^./, (c) => c.toUpperCase())}
            min={0}
            max={1}
            step={0.05}
            ends={['Few, big', 'Dense']}
            onChange={(v) => setWorld({ rivers: v })}
            testId="new-map-rivers"
          />
          <SliderRow
            label="Lakes"
            value={settings.world.lakes}
            display={lakesLabel(settings.world.lakes).replace(/^./, (c) => c.toUpperCase())}
            min={0}
            max={1}
            step={0.05}
            onChange={(v) => setWorld({ lakes: v })}
            testId="new-map-lakes"
          />
          <Typography variant="caption" color="text.secondary">
            Rivers run downhill, join on the way and split only in deltas; dry closed basins become salt lakes and salt flats. Every river can be re-drawn in the editor.
          </Typography>
        </>
      ) : (
        <Typography variant="body2" color="text.secondary">
          No land - no rivers or lakes.
        </Typography>
      )}
    </SettingsGroup>
  );

  // Plan 12 S4: engine kinds pass these to world.generate; the other land kinds' climate shapes only
  // their stand-in previews (they have no climate stage), so they get temperature, rain and where.
  const setClimate = (patch: Partial<ClimateSettings>) => tweak({ climate: { ...settings.climate, ...patch } });
  const flatMap = atlas?.projection === 'flat';
  const cap = (t: string) => t.replace(/^./, (c) => c.toUpperCase());
  const latitudeRow = flatMap && (
    <RangeRow
      label="Latitudes"
      value={[settings.climate.latSouth, settings.climate.latNorth]}
      display={`${latitudeText(settings.climate.latNorth)} – ${latitudeText(settings.climate.latSouth)}`}
      min={-90}
      max={90}
      minDistance={2}
      ends={['South pole', 'North pole']}
      onChange={([south, north]) => setClimate({ latSouth: south, latNorth: north })}
      testId="new-map-latitudes"
    />
  );
  const climateGroup = atlas?.generates && (
    <SettingsGroup
      {...groupProps('climate')}
      title="Climate"
      summary={climateSummary(settings.climate, { engine, flat: flatMap })}
      more={
        engine ? (
          <>
            <StepperRow label="Moons" value={settings.climate.moons} min={WORLD_LIMITS.moons[0]} max={WORLD_LIMITS.moons[1]} onChange={(v) => setClimate({ moons: v })} testId="new-map-moons" />
            <SliderRow
              label="Ice caps"
              value={settings.climate.iceCaps}
              display={cap(iceCapsLabel(settings.climate.iceCaps))}
              min={-1}
              max={1}
              step={0.05}
              ends={['Less', 'More']}
              onChange={(v) => setClimate({ iceCaps: v })}
              testId="new-map-ice-caps"
            />
          </>
        ) : undefined
      }
    >
      <SliderRow
        label="Temperature"
        value={settings.climate.temperature}
        display={`${temperatureLabel(settings.climate.temperature)} · ${fmtNum(settings.climate.temperature)} °C`}
        min={WORLD_LIMITS.temperature[0]}
        max={WORLD_LIMITS.temperature[1]}
        step={0.5}
        ends={['Ice age', 'Hothouse']}
        onChange={(v) => setClimate({ temperature: v })}
        testId="new-map-temperature"
      />
      <SliderRow
        label="Rainfall"
        value={settings.climate.rainfall}
        display={cap(rainfallLabel(settings.climate.rainfall))}
        min={0}
        max={1}
        step={0.05}
        ends={['Arid', 'Soaked']}
        onChange={(v) => setClimate({ rainfall: v })}
        testId="new-map-rainfall"
      />
      {engine && (
        <SliderRow
          label="Tilt & seasons"
          value={settings.climate.tilt}
          display={`${fmtNum(settings.climate.tilt)}° · ${tiltLabel(settings.climate.tilt)}`}
          min={WORLD_LIMITS.tilt[0]}
          max={WORLD_LIMITS.tilt[1]}
          step={0.5}
          ends={['No seasons', 'Extreme']}
          onChange={(v) => setClimate({ tilt: v })}
          testId="new-map-tilt"
        />
      )}
      {latitudeRow}
      {engine && (
        <FormControlLabel
          sx={{ ml: 0, justifyContent: 'space-between' }}
          labelPlacement="start"
          control={<Switch size="small" checked={settings.climate.paintBiomes} onChange={(_, v) => set({ climate: { ...settings.climate, paintBiomes: v } })} slotProps={{ input: { 'data-testid': 'new-map-paint-biomes' } as Record<string, unknown> }} />}
          label={
            <Typography variant="body2">
              Paint biomes{' '}
              <Typography component="span" variant="caption" color="text.secondary">
                - onto a Biomes texture layer
              </Typography>
            </Typography>
          }
        />
      )}
      <Typography variant="caption" color="text.secondary">
        {engine
          ? 'Winds, currents and mountains place the rain; tilt sets the seasons. The Biomes and Climate previews are what Create makes.'
          : 'Shapes the Climate and Biomes previews only - this kind has no climate stage yet.'}
      </Typography>
    </SettingsGroup>
  );

  // Plan 12 S6: "Life and people (optional)" - off by default; on, Create settles the world it makes.
  const people = settings.people;
  const setPeople = (patch: Partial<NewMapPeople>) => set({ people: { ...(settings.people ?? NEW_MAP_PEOPLE_DEFAULTS), ...patch } });
  const peopleGroup = engine && settings.land && (
    <SettingsGroup {...groupProps('people')} title="People" summary={peopleSummary(people)}>
      <FormControlLabel
        sx={{ ml: 0, justifyContent: 'space-between' }}
        labelPlacement="start"
        control={<Switch size="small" checked={!!people} onChange={(_, v) => set({ people: v ? NEW_MAP_PEOPLE_DEFAULTS : null })} slotProps={{ input: { 'data-testid': 'new-map-people-on' } as Record<string, unknown> }} />}
        label={<Typography variant="body2">Settle the world</Typography>}
      />
      {people && (
        <>
          <KingdomsRow value={people.kingdoms} onChange={(v) => setPeople({ kingdoms: v })} testId="new-map-people-kingdoms" />
          <SliderRow label="Settlements" value={people.settlements} display={settlementsDisplay(people.settlements)} min={0} max={2} step={0.1} ends={['Sparse', 'Dense']} onChange={(v) => setPeople({ settlements: v })} testId="new-map-people-settlements" />
          <StepperRow label="Cultures" value={people.cultures} min={1} max={6} onChange={(v) => setPeople({ cultures: v })} testId="new-map-people-cultures" unit={(v) => `${v} ${v === 1 ? 'language' : 'languages'}`} />
          <SliderRow label="Landmarks" value={people.landmarks} display={landmarksDisplay(people.landmarks, kmPerPixel(settings) !== null)} min={0} max={20} onChange={(v) => setPeople({ landmarks: v })} testId="new-map-people-landmarks" />
        </>
      )}
      <Typography variant="caption" color="text.secondary">
        {people
          ? 'Towns where the land favours them, roads, kingdoms on ridges and rivers, a few languages that name everything. The Kingdoms preview is what Create makes.'
          : 'Off by default. Turn it on to grow kingdoms, towns, roads and names on the world - or later from Map › People and kingdoms.'}
      </Typography>
    </SettingsGroup>
  );

  // Plan 12 S8: Magic (optional) - off by default; on, Create weaves it after People (same step).
  const magic = settings.magic;
  const magicGroup = engine && settings.land && (
    <SettingsGroup {...groupProps('magic')} title="Magic" summary={magicSummary(magic)}>
      <FormControlLabel
        sx={{ ml: 0, justifyContent: 'space-between' }}
        labelPlacement="start"
        control={<Switch size="small" checked={!!magic} onChange={(_, v) => set({ magic: v ? NEW_MAP_MAGIC_DEFAULTS : null })} slotProps={{ input: { 'data-testid': 'new-map-magic-on' } as Record<string, unknown> }} />}
        label={<Typography variant="body2">Weave magic</Typography>}
      />
      {magic && <MagicFields value={magic} onChange={(patch) => set({ magic: { ...(settings.magic ?? NEW_MAP_MAGIC_DEFAULTS), ...patch } })} testIdPrefix="new-map-magic" />}
      <Typography variant="caption" color="text.secondary">
        {magic
          ? 'Ley lines follow the faults and ridges; zones and floating islands are placed by rule. The preview does not show magic.'
          : 'Off by default. Turn it on for ley lines along the faults, wild and dead magic, thin places to other planes and floating islands - or later from Map › World › Magic.'}
      </Typography>
    </SettingsGroup>
  );

  // Plan 12 S12: City and Town - the city generator's groups (shared with Map › World › City or
  // town…), in this screen's one-open-group rule. The settlement's name is the map's Name above.
  const cityOpen = openGroup?.startsWith('city-') ? (openGroup.slice(5) as CityGroupId) : null;
  const cityGroups = atlas?.city && settings.city && (
    <CityFields
      value={settings.city}
      onChange={(patch) => setSettings((s) => (s.city ? { ...s, city: { ...s.city, ...patch }, preset: '' } : s))}
      open={cityOpen}
      onToggle={(g) => toggle(`city-${g}`)}
      groupTestIdPrefix="new-map-group-city"
      showName={false}
    />
  );

  const globe = atlas?.projection === 'equirect';
  const sizeGroup = atlas && (
    <SettingsGroup {...groupProps('size')} title={globe ? 'Size' : 'Size & scale'} summary={sizeSummary(settings)}>
      {settings.sizeKm != null && (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
          <TextField
            size="small"
            type="number"
            label={globe ? 'Equator' : 'Across'}
            value={Math.round(displaySize(settings.sizeKm, settings.unit) * 100) / 100}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (v > 0) set({ sizeKm: toKm(v, settings.unit) });
            }}
            helperText={globe ? planetHint(settings.sizeKm) : `about ${fmtNum(displaySize(settings.sizeKm, settings.unit === 'km' ? 'mi' : 'km'))} ${settings.unit === 'km' ? 'mi' : 'km'}`}
            sx={{ flex: 1 }}
            slotProps={{
              htmlInput: { min: 0.01, 'data-testid': 'new-map-size' },
            }}
          />
          <ToggleButtonGroup exclusive size="small" value={settings.unit} onChange={(_, v: 'km' | 'mi' | null) => v && set({ unit: v })} aria-label="Unit" sx={{ mt: '2px' }}>
            <ToggleButton value="km" data-testid="new-map-unit-km" sx={{ textTransform: 'none', px: 1.5 }}>
              km
            </ToggleButton>
            <ToggleButton value="mi" data-testid="new-map-unit-mi" sx={{ textTransform: 'none', px: 1.5 }}>
              mi
            </ToggleButton>
          </ToggleButtonGroup>
        </Stack>
      )}
      {settings.sizeKm == null && (
        <Typography variant="body2" color="text.secondary">
          A diagram has no distances - only the picture size matters.
        </Typography>
      )}
      <Box>
        <Typography variant="body2" sx={{ mb: 0.5 }}>
          Picture size
        </Typography>
        <ToggleButtonGroup exclusive size="small" fullWidth value={settings.pxLong} onChange={(_, v: number | null) => v && set({ pxLong: v })} aria-label="Picture size">
          {(globe ? GLOBE_WIDTHS : FLAT_LONG_SIDES).map((w) => (
            <ToggleButton
              key={w}
              value={w}
              data-testid={`new-map-px-${w}`}
              sx={{
                textTransform: 'none',
                flexDirection: 'column',
                lineHeight: 1.2,
                py: 0.5,
              }}
            >
              {w / 1024}K
              {w > 8192 && (
                <Typography component="span" variant="caption" color="text.secondary" sx={{ fontSize: '0.62rem' }}>
                  experimental
                </Typography>
              )}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Box>
      {!globe && (
        <TextField
          select
          size="small"
          label="Shape"
          value={ASPECTS.find((a) => Math.abs(a.value - settings.aspect) < 1e-6)?.value ?? settings.aspect}
          onChange={(e) => set({ aspect: Number(e.target.value) })}
          slotProps={{ htmlInput: { 'data-testid': 'new-map-aspect' } }}
        >
          {ASPECTS.map((a) => (
            <MenuItem key={a.label} value={a.value}>
              {a.label}
            </MenuItem>
          ))}
        </TextField>
      )}
    </SettingsGroup>
  );

  const lookGroup = atlas && (
    <SettingsGroup {...groupProps('look')} title="Look" summary={`${themeLabel(settings.theme)}${settings.startUnexplored ? ' · unexplored' : ''}`}>
      <Box
        role="radiogroup"
        aria-label="Theme"
        sx={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: 0.75,
        }}
      >
        {BUILTIN_THEMES.map((t) => (
          <ButtonBase
            key={t.id}
            role="radio"
            aria-checked={t.id === settings.theme}
            data-testid={`new-map-theme-${t.id}`}
            onClick={() => tweak({ theme: t.id })}
            sx={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'stretch',
              borderRadius: 1,
              border: 2,
              borderColor: t.id === settings.theme ? 'primary.main' : 'divider',
              overflow: 'hidden',
            }}
          >
            <Box sx={{ display: 'flex', height: su(18) }}>
              {themeSwatches(t).map((c, i) => (
                <Box key={i} sx={{ flex: 1, bgcolor: c }} />
              ))}
            </Box>
            <Typography variant="caption" noWrap sx={{ px: 0.5, textAlign: 'center' }}>
              {t.name}
            </Typography>
          </ButtonBase>
        ))}
      </Box>
      <FormControlLabel
        control={
          <Checkbox
            size="small"
            checked={settings.startUnexplored}
            onChange={(_, v) => set({ startUnexplored: v })}
            slotProps={{
              input: { 'data-testid': 'new-map-start-unexplored' } as Record<string, unknown>,
            }}
          />
        }
        label={
          <Typography variant="body2">
            Start unexplored{' '}
            <Typography component="span" variant="caption" color="text.secondary">
              - players see only what you reveal (F)
            </Typography>
          </Typography>
        }
      />
    </SettingsGroup>
  );

  const layoutMin = layoutSquares(settings.layout);
  const layoutGroup = battle && battle.presets.length > 1 && (
    <SettingsGroup {...groupProps('layout')} title="Start with" summary={battle.presets.find((p) => p.id === settings.preset)?.name ?? (settings.battleGen ? 'Custom' : 'Empty')}>
      <Stack spacing={1} role="radiogroup" aria-label="Starting layout">
        {battle.presets.map((p) => {
          const on = p.id === settings.preset;
          return (
            <ButtonBase
              key={p.id}
              role="radio"
              aria-checked={on}
              data-testid={`new-map-preset-${p.id}`}
              onClick={() => setSettings((s) => applyPreset(s, p.id))}
              sx={{
                display: 'block',
                textAlign: 'left',
                p: 1.25,
                borderRadius: 1.5,
                border: 1,
                borderColor: on ? 'primary.main' : 'divider',
                boxShadow: on ? (t) => `0 0 0 1px ${t.palette.primary.main}` : 'none',
              }}
            >
              <Typography variant="subtitle2">{p.gen ? p.name : p.layout ? `${p.name} · ${p.squares[0]} × ${p.squares[1]}` : 'Empty'}</Typography>
              <Typography variant="caption" color="text.secondary">
                {p.description ?? 'Just the grid - draw rooms with walls (W) and shapes (U).'}
              </Typography>
            </ButtonBase>
          );
        })}
      </Stack>
    </SettingsGroup>
  );

  // Plan 12 S13: the kind's generator, shared with Map › Generate battle map… (BattleGenFields).
  const battleGenGroup = battle && settings.battleGen && battleGenFull && (
    <BattleGenFields kind={settings.battleGen.kind} value={battleGenFull} onChange={setBattleGen} open={openGroup === 'battle-gen'} onToggle={() => toggle('battle-gen')} testId="new-map-group-battle-gen" />
  );
  /** A building or a ship sets its own grid. */
  const genSized = settings.battleGen?.kind === 'building' || settings.battleGen?.kind === 'ship';
  const num = (v: string) => Math.max(0, Math.round(Number(v) || 0));
  const gridGroup = battle && (
    <SettingsGroup {...groupProps('grid')} title="Grid" summary={sizeSummary(settings)}>
      <Stack direction="row" spacing={1}>
        <TextField
          size="small"
          type="number"
          label="Squares across"
          disabled={genSized}
          value={settings.squaresX}
          onChange={(e) =>
            set({
              squaresX: Math.max(layoutMin?.[0] ?? 1, num(e.target.value)),
            })
          }
          slotProps={{
            htmlInput: {
              min: layoutMin?.[0] ?? 1,
              'data-testid': 'new-map-squares-x',
            },
          }}
        />
        <TextField
          size="small"
          type="number"
          label="Squares down"
          disabled={genSized}
          value={settings.squaresY}
          onChange={(e) =>
            set({
              squaresY: Math.max(layoutMin?.[1] ?? 1, num(e.target.value)),
            })
          }
          slotProps={{
            htmlInput: {
              min: layoutMin?.[1] ?? 1,
              'data-testid': 'new-map-squares-y',
            },
          }}
        />
      </Stack>
      <TextField
        size="small"
        type="number"
        label="px per square"
        value={settings.pxPerSquare}
        onChange={(e) => set({ pxPerSquare: Math.max(8, num(e.target.value)) })}
        helperText="140 is the VTT norm · 5 ft squares"
        slotProps={{
          htmlInput: { min: 8, 'data-testid': 'new-map-px-per-square' },
        }}
      />
      {genSized && (
        <Typography variant="caption" color="text.secondary" data-testid="new-map-grid-from-gen">
          Sized to the {settings.battleGen?.kind === 'ship' ? 'vessel and the water round it' : 'footprint and the street round it'}.
        </Typography>
      )}
      {layoutMin && (
        <Typography variant="caption" color="text.secondary">
          The layout needs at least {layoutMin[0]} × {layoutMin[1]} squares; a bigger grid centres it.
        </Typography>
      )}
    </SettingsGroup>
  );

  const battleLook = battle && (
    <SettingsGroup {...groupProps('look')} title="Look" summary={settings.ground ? `${groundName(settings.ground)} ground` : 'No ground'}>
      <TextField select size="small" label="Ground" value={settings.ground ?? ''} onChange={(e) => set({ ground: e.target.value || null })} slotProps={{ htmlInput: { 'data-testid': 'new-map-ground' } }}>
        <MenuItem value="">None</MenuItem>
        {GROUNDS.map((g) => (
          <MenuItem key={g} value={g}>
            <Box
              component="span"
              sx={{
                width: su(12),
                height: su(12),
                borderRadius: '2px',
                bgcolor: groundFlat(g),
                display: 'inline-block',
                mr: 1,
                verticalAlign: 'middle',
              }}
            />
            {groundName(g)}
          </MenuItem>
        ))}
      </TextField>
      <Typography variant="caption" color="text.secondary">
        Covers the whole map in one material; paint over it in the editor.
      </Typography>
    </SettingsGroup>
  );

  // ---------------------------------------------------------------- layout

  const presets = atlas && atlas.presets.length > 1 ? atlas.presets : [];
  const createLabel = kindId === 'templates' ? 'Create from template' : `Create ${kind.flavour === 'battle' ? kind.title.toLowerCase() : kind.title.toLowerCase()}`;
  const canCreate = kind.flavour === 'start' ? kindId === 'templates' && !!pick : !tooBig && !tooSmall;

  return (
    <Stack sx={{ height: '100%', minHeight: 0 }}>
      {/* Header */}
      <Stack
        direction="row"
        sx={{
          alignItems: 'center',
          px: 2.5,
          py: 1.25,
          borderBottom: 1,
          borderColor: 'editor.chromeBorder',
          bgcolor: 'editor.chrome',
        }}
      >
        <Typography variant="h6" component="h2" sx={{ flex: 1, fontFamily: (t) => t.palette.atlas.displayFont }}>
          {worldName ? `New map in ${worldName}` : 'New map'}
        </Typography>
        <Tooltip title="Close (Esc)">
          <IconButton onClick={onClose} disabled={busy} aria-label="Close" size="small">
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Stack>

      {/* Body */}
      <Stack direction="row" sx={{ flex: 1, minHeight: 0 }}>
        <KindRail kind={kindId} onPick={pickKind} templateCount={templateCount} />
        {kind.flavour === 'start' ? (
          <Box sx={{ flex: 1, minWidth: 0 }}>
            {kindId === 'templates' && <TemplatesPane value={pick} onChange={setPick} name={name} onName={setName} onCount={setTemplateCount} />}
            {kindId === 'import' && <ImportPane onVtt={vtt.pick} vttBusy={vtt.busy} vttError={vtt.error} onWonderdraft={() => setWdOpen(true)} atlasAllowed />}
            {kindId === 'part-of-world' && (
              <PartOfWorldPane
                worldId={worldId}
                onOpen={(id) => {
                  onClose();
                  navigate(editorPath(worldId, id));
                }}
              />
            )}
          </Box>
        ) : (
          <>
            {/* Settings */}
            <Stack
              sx={{
                width: SETTINGS_W,
                flexShrink: 0,
                borderRight: 1,
                borderColor: 'divider',
                minHeight: 0,
              }}
            >
              <Box sx={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
                <Box sx={{ px: 2, pt: 2, pb: 1.5 }}>
                  <TextField
                    size="small"
                    fullWidth
                    label="Name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoFocus
                    placeholder={settings.city ? `${NAME_HINTS[kindId] ?? ''} - or leave empty for a generated name` : (NAME_HINTS[kindId] ?? `New ${kind.title.toLowerCase()}`)}
                    slotProps={{ htmlInput: { 'data-testid': 'new-map-name' } }}
                    sx={{ mb: 2 }}
                  />
                  <Typography
                    variant="h6"
                    sx={{
                      fontFamily: (t) => t.palette.atlas.displayFont,
                      lineHeight: 1.2,
                    }}
                    data-testid="new-map-kind-title"
                  >
                    {kind.title}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {kind.description}
                  </Typography>
                  {presets.length > 0 && (
                    <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.75, mt: 1.5 }} role="radiogroup" aria-label="Preset">
                      {presets.map((p) => (
                        <Chip
                          key={p.id}
                          role="radio"
                          aria-checked={p.id === settings.preset}
                          label={p.name}
                          size="small"
                          color={p.id === settings.preset ? 'primary' : 'default'}
                          variant={p.id === settings.preset ? 'filled' : 'outlined'}
                          onClick={() => setSettings((s) => applyPreset(s, p.id))}
                          data-testid={`new-map-preset-${p.id}`}
                        />
                      ))}
                      {!settings.preset && <Chip size="small" label="Custom" variant="outlined" disabled sx={{ borderStyle: 'dashed' }} />}
                    </Stack>
                  )}
                  {note && (
                    <Alert severity="info" variant="outlined" sx={{ mt: 1.5, py: 0 }} data-testid="new-map-blank-note">
                      {note}
                    </Alert>
                  )}
                </Box>
                <Box sx={{ borderTop: 1, borderColor: 'divider' }}>
                  {landGroup}
                  {reliefGroup}
                  {waterGroup}
                  {climateGroup}
                  {peopleGroup}
                  {magicGroup}
                  {cityGroups}
                  {sizeGroup}
                  {lookGroup}
                  {layoutGroup}
                  {battleGenGroup}
                  {gridGroup}
                  {battleLook}
                </Box>
                {tooBig && (
                  <Alert severity="error" sx={{ m: 2 }}>
                    The largest map is {MAX_CANVAS.toLocaleString()} px on a side.
                  </Alert>
                )}
                {tooSmall && (
                  <Alert severity="error" sx={{ m: 2 }}>
                    The smallest map is {MIN_CANVAS} px on a side.
                  </Alert>
                )}
              </Box>
              {/* Settings footer: the scale and the seed */}
              <Box
                sx={{
                  px: 2,
                  py: 1.25,
                  borderTop: 1,
                  borderColor: 'divider',
                  bgcolor: 'editor.chrome',
                }}
              >
                {atlas && settings.sizeKm != null && globe && (
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                    Equator {fmtNum(displaySize(settings.sizeKm, settings.unit))} {settings.unit} · {planetHint(settings.sizeKm)}
                  </Typography>
                )}
                <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
                  <Typography variant="caption" color="text.secondary" sx={{ flex: 1, minWidth: 0 }} data-testid="new-map-scale">
                    {scaleLine(settings)}
                  </Typography>
                  {((atlas && (settings.land || settings.city || atlas.kindGen)) || settings.battleGen) && (
                    <Stack direction="row" sx={{ alignItems: 'center', flexShrink: 0 }}>
                      <Typography variant="caption" color="text.secondary">
                        Seed{' '}
                        <Box
                          component="span"
                          data-testid="new-map-seed"
                          sx={{
                            fontVariantNumeric: 'tabular-nums',
                            color: 'text.primary',
                          }}
                        >
                          {settings.seed}
                        </Box>
                      </Typography>
                      <Tooltip title="New seed - same settings, a different map">
                        <IconButton size="small" onClick={() => set({ seed: randomSeed() })} data-testid="new-map-reroll" aria-label="New seed">
                          <CasinoIcon sx={{ fontSize: su(18) }} />
                        </IconButton>
                      </Tooltip>
                    </Stack>
                  )}
                </Stack>
              </Box>
            </Stack>
            {/* Preview */}
            <Box sx={{ flex: 1, minWidth: 0, minHeight: 0 }}>
              {cityPreview ? (
                <CityPreview key={kindId} settings={cityPreview} sizeKm={settings.sizeKm} aspect={settings.aspect} />
              ) : input ? (
                <AtlasPreview
                  key={kindId}
                  input={input}
                  globeAvailable={!!globe}
                  blank={!settings.land}
                  unit={settings.unit}
                  caption={
                    atlas?.kindGen
                      ? `Preview: ${settings.land ? 'the land' : 'an empty sheet'}. ${KIND_GEN_CAPTION[kindId] ?? 'The generator runs on Create'} - one undo step.`
                      : !settings.land
                      ? 'Preview: an empty sheet. Nothing is generated for this kind yet.'
                      : engine
                        ? 'Preview: the world engine - plates, mountains, rivers, climate, biomes and kingdoms, the same world Create makes.'
                        : "Preview: today's generator. Climate, biomes and kingdoms are quick stand-ins until the world engine lands."
                  }
                />
              ) : settings.battleGen && battleGenFull ? (
                <BattleGenPreview key={kindId} kind={settings.battleGen.kind} settings={battleGenFull} testId="new-map-preview" />
              ) : (
                <BattleSchematic settings={settings} />
              )}
            </Box>
          </>
        )}
      </Stack>

      {error && (
        <Alert severity="error" sx={{ mx: 2, mb: 1 }}>
          {error}
        </Alert>
      )}

      {/* Footer */}
      <Stack
        direction="row"
        spacing={1}
        sx={{
          alignItems: 'center',
          justifyContent: 'flex-end',
          px: 2.5,
          py: 1.25,
          borderTop: 1,
          borderColor: 'editor.chromeBorder',
          bgcolor: 'editor.chrome',
        }}
      >
        <Box sx={{ flex: 1 }}>
          {settings.battleGen && battleGenFull && (
            <Typography variant="caption" color="text.secondary" data-testid="new-map-battle-summary">
              {battleSummary(settings.battleGen.kind, battleGenFull)}
            </Typography>
          )}
          {kind.flavour === 'atlas' && settings.city && (
            <Typography variant="caption" color="text.secondary" data-testid="new-map-city-summary">
              {citySummary(settings.city)}
            </Typography>
          )}
          {kind.flavour === 'atlas' && settings.land && (
            <Typography variant="caption" color="text.secondary">
              {engine && settings.world
                ? `${engineLandSummary(settings.land, settings.world)} · ${settings.world.plates} plates · ${RELIEF_LABEL[settings.relief].toLowerCase()}`
                : `${Math.round(settings.land.landPct)}% land · ${PATTERN_LABEL[settings.land.pattern]} · ${RELIEF_LABEL[settings.relief].toLowerCase()}`}
            </Typography>
          )}
        </Box>
        <Button onClick={onClose} disabled={busy}>
          {kind.flavour === 'start' && kindId !== 'templates' ? 'Close' : 'Cancel'}
        </Button>
        {(kind.flavour !== 'start' || kindId === 'templates') && (
          <Button variant="contained" onClick={() => void submit()} disabled={busy || !canCreate} data-testid="new-map-create" sx={{ textTransform: 'none', minWidth: su(160) }}>
            {busy ? 'Creating…' : createLabel}
            {!busy && secs > 0 && (
              <Typography component="span" variant="caption" sx={{ ml: 1, opacity: 0.8 }}>
                about {secs} s
              </Typography>
            )}
          </Button>
        )}
      </Stack>
      {vtt.element}
      <WonderdraftImportDialog
        open={wdOpen}
        onClose={() => setWdOpen(false)}
        worldId={worldId}
        campaignId={campaignId}
        onOpenProject={(id) => {
          setWdOpen(false);
          onClose();
          navigate(editorPath(worldId, id));
        }}
      />
    </Stack>
  );
}
