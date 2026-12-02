/** Plan 12 S13: the battle-map generators' controls, shared by the New map screen (Dungeon level,
 * Cave, Wilderness, Building, Ship) and the editor's Map › Generate battle map… dialog, so both
 * say the same thing the same way. One group per generator, at most six controls at rest, the
 * rest behind "More" (SettingsGroup's look). Size comes from the map (Grid group / the canvas),
 * except for buildings (the footprint) and ships (the vessel). */
import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { USE_LABELS } from '../../../editor/core/worldgen/city/record';
import { BUILDING_USES, type BuildingUse } from '../../../editor/core/worldgen/city/types';
import {
  BIOME_LABELS,
  CORRIDOR_LABELS,
  LEVEL_LABELS,
  ROOM_SIZE_LABELS,
  SCENE_LABELS,
  SURROUND_LABELS,
  TRAP_LABELS,
  VESSELS,
  battleSummary,
  normalizeBattleSettings,
} from '../../../editor/core/worldgen/battle/settings';
import {
  CORRIDOR_STYLES,
  DUNGEON_STYLES,
  ROOM_SIZES,
  SHIP_SURROUNDS,
  SHIP_VESSELS,
  WILDERNESS_BIOMES,
  WILDERNESS_SCENES,
  type BattleGenKind,
  type BattleSettingsMap,
  type BuildingSettings,
  type CaveSettings,
  type DungeonSettings,
  type ShipSettings,
  type WildernessSettings,
} from '../../../editor/core/worldgen/battle/types';
import { SettingsGroup, SliderRow } from '../newmap/SettingsGroup';
import { BATTLE_GEN_TITLES } from './battleGenUi';

const toggleSx = { '& .MuiToggleButton-root': { textTransform: 'none', py: 0.25, px: 0.5, typography: 'body2' } } as const;

function Toggle<T extends string | number>({ label, value, options, onChange, testId, names }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void; testId: string; names: (v: T) => string }) {
  return (
    <Box>
      <Typography variant="body2" sx={{ mb: 0.5 }}>
        {label}
      </Typography>
      <ToggleButtonGroup exclusive size="small" fullWidth value={value} onChange={(_, v: T | null) => v !== null && onChange(v)} aria-label={label} data-testid={testId} sx={toggleSx}>
        {options.map((o) => (
          <ToggleButton key={String(o)} value={o} data-testid={`${testId}-${o}`}>
            {names(o)}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </Box>
  );
}

function PickField<T extends string>({ label, value, options, onChange, testId, names }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void; testId: string; names: (v: T) => string }) {
  return (
    <TextField select size="small" fullWidth label={label} value={value} onChange={(e) => onChange(e.target.value as T)} data-testid={testId}>
      {options.map((o) => (
        <MenuItem key={o} value={o} data-testid={`${testId}-${o}`}>
          {names(o)}
        </MenuItem>
      ))}
    </TextField>
  );
}

function Flag({ label, checked, onChange, testId }: { label: string; checked: boolean; onChange: (v: boolean) => void; testId: string }) {
  return (
    <FormControlLabel
      sx={{ ml: 0, justifyContent: 'space-between' }}
      labelPlacement="start"
      control={<Switch size="small" checked={checked} onChange={(_, on) => onChange(on)} slotProps={{ input: { 'data-testid': testId } as Record<string, unknown> }} />}
      label={<Typography variant="body2">{label}</Typography>}
    />
  );
}

const amount = (v: number) => (v < 0.15 ? 'None' : v < 0.4 ? 'A little' : v < 0.7 ? 'Some' : 'Lots');
const pct = (v: number) => `${Math.round(v * 100)}%`;
const SHORT_STYLE: Record<DungeonSettings['style'], string> = { stone: 'Stone', crypt: 'Crypt', ruin: 'Ruin', mine: 'Mine' };
const SIDE_NAMES: Record<BuildingSettings['doorSide'], string> = { n: 'North', e: 'East', s: 'South', w: 'West' };

export interface BattleGenFieldsProps<K extends BattleGenKind> {
  kind: K;
  value: BattleSettingsMap[K];
  onChange: (patch: Partial<BattleSettingsMap[K]>) => void;
  open: boolean;
  onToggle: () => void;
  /** Header test id (default `battle-gen-group`). */
  testId?: string;
}

export function BattleGenFields<K extends BattleGenKind>({ kind, value, onChange, open, onToggle, testId = 'battle-gen-group' }: BattleGenFieldsProps<K>) {
  const v = normalizeBattleSettings(kind, value);
  const set = onChange as (patch: Record<string, unknown>) => void;
  const tid = (s: string) => `battle-${kind}-${s}`;
  let body: ReactNode = null;
  let more: ReactNode = null;
  switch (kind) {
    case 'dungeon': {
      const d = v as DungeonSettings;
      body = (
        <>
          <Toggle label="Style" value={d.style} options={DUNGEON_STYLES} onChange={(style) => set({ style })} testId={tid('style')} names={(s) => SHORT_STYLE[s]} />
          <SliderRow label="Rooms" value={d.rooms} display={`${d.rooms} rooms`} min={2} max={40} step={1} ends={['2', '40']} onChange={(n) => set({ rooms: Math.round(n) })} testId={tid('rooms')} />
          <Toggle label="Room size" value={d.roomSize} options={ROOM_SIZES} onChange={(roomSize) => set({ roomSize })} testId={tid('room-size')} names={(s) => ROOM_SIZE_LABELS[s].replace(' rooms', '')} />
          <Toggle label="Corridors" value={d.corridors} options={CORRIDOR_STYLES} onChange={(corridors) => set({ corridors })} testId={tid('corridors')} names={(s) => CORRIDOR_LABELS[s]} />
          <Toggle label="Traps" value={d.traps} options={[0, 1, 2, 3] as const} onChange={(traps) => set({ traps })} testId={tid('traps')} names={(n) => (n === 0 ? 'None' : TRAP_LABELS[n].replace(' traps', '').replace(/^A few/, 'Few').replace(/^./, (c) => c.toUpperCase()))} />
        </>
      );
      more = (
        <>
          <SliderRow label="Loops" value={d.loops} display={amount(d.loops)} min={0} max={1} step={0.05} ends={['A tree', 'Many loops']} onChange={(loops) => set({ loops })} testId={tid('loops')} />
          <SliderRow label="Secret doors" value={d.secretDoors} display={pct(d.secretDoors)} min={0} max={0.6} step={0.05} ends={['None', 'Many']} onChange={(secretDoors) => set({ secretDoors })} testId={tid('secret')} />
          <SliderRow label="Lit rooms" value={d.lit} display={pct(d.lit)} min={0} max={1} step={0.05} ends={['Dark', 'All lit']} onChange={(lit) => set({ lit })} testId={tid('lit')} />
        </>
      );
      break;
    }
    case 'cave': {
      const c = v as CaveSettings;
      body = (
        <>
          <SliderRow label="Openness" value={c.openness} display={c.openness < 0.35 ? 'Tight tunnels' : c.openness > 0.65 ? 'Open caverns' : 'Mixed'} min={0} max={1} step={0.05} ends={['Tunnels', 'Caverns']} onChange={(openness) => set({ openness })} testId={tid('openness')} />
          <SliderRow label="Walls" value={c.twistiness} display={c.twistiness < 0.35 ? 'Smooth' : c.twistiness > 0.65 ? 'Ragged' : 'Natural'} min={0} max={1} step={0.05} ends={['Smooth', 'Twisty']} onChange={(twistiness) => set({ twistiness })} testId={tid('twisty')} />
          <SliderRow label="Water" value={c.water} display={amount(c.water)} min={0} max={1} step={0.05} ends={['Dry', 'Pools and streams']} onChange={(water) => set({ water })} testId={tid('water')} />
          <Toggle label="Height levels" value={c.levels} options={[0, 1, 2, 3] as const} onChange={(levels) => set({ levels })} testId={tid('levels')} names={(n) => LEVEL_LABELS[n].replace('Flat floor', 'Flat').replace('A ledge', '1 ledge').replace(' levels', '')} />
          <SliderRow label="Glowing fungus" value={c.fungus} display={amount(c.fungus)} min={0} max={1} step={0.05} ends={['None', 'Lots']} onChange={(fungus) => set({ fungus })} testId={tid('fungus')} />
          <Flag label="Entrance at the map edge" checked={c.entrance} onChange={(entrance) => set({ entrance })} testId={tid('entrance')} />
        </>
      );
      break;
    }
    case 'wilderness': {
      const w = v as WildernessSettings;
      body = (
        <>
          <PickField label="Scene" value={w.scene} options={WILDERNESS_SCENES} onChange={(scene) => set({ scene })} testId={tid('scene')} names={(s) => SCENE_LABELS[s]} />
          <PickField label="Land" value={w.biome} options={WILDERNESS_BIOMES} onChange={(biome) => set({ biome })} testId={tid('biome')} names={(s) => BIOME_LABELS[s]} />
          <SliderRow label="Trees and plants" value={w.trees} display={amount(w.trees)} min={0} max={1} step={0.05} ends={['Bare', 'Dense']} onChange={(trees) => set({ trees })} testId={tid('trees')} />
          <SliderRow label="Rocks" value={w.rocks} display={amount(w.rocks)} min={0} max={1} step={0.05} ends={['None', 'Lots']} onChange={(rocks) => set({ rocks })} testId={tid('rocks')} />
        </>
      );
      break;
    }
    case 'building': {
      const b = v as BuildingSettings;
      body = (
        <>
          <PickField label="Building" value={b.use} options={BUILDING_USES} onChange={(use) => set({ use: use as BuildingUse })} testId={tid('use')} names={(u) => USE_LABELS[u]} />
          <SliderRow label="Width" value={b.widthSq} display={`${b.widthSq} squares · ${b.widthSq * 5} ft`} min={4} max={40} step={1} onChange={(n) => set({ widthSq: Math.round(n) })} testId={tid('width')} />
          <SliderRow label="Depth" value={b.heightSq} display={`${b.heightSq} squares · ${b.heightSq * 5} ft`} min={4} max={40} step={1} onChange={(n) => set({ heightSq: Math.round(n) })} testId={tid('depth')} />
          <Toggle label="Storeys" value={b.storeys} options={[1, 2, 3, 4] as const} onChange={(storeys) => set({ storeys })} testId={tid('storeys')} names={(n) => String(n)} />
          <Flag label="A cellar below" checked={b.cellar} onChange={(cellar) => set({ cellar })} testId={tid('cellar')} />
          <Toggle label="Front door faces" value={b.doorSide} options={['n', 'e', 's', 'w'] as const} onChange={(doorSide) => set({ doorSide })} testId={tid('door')} names={(s) => SIDE_NAMES[s]} />
        </>
      );
      more = <SliderRow label="Street round it" value={b.margin} display={`${b.margin} squares`} min={0} max={6} step={1} onChange={(n) => set({ margin: Math.round(n) })} testId={tid('margin')} />;
      break;
    }
    default: {
      const s = v as ShipSettings;
      const max = VESSELS[s.vessel].maxDecks;
      const deckOptions = Array.from({ length: max + 1 }, (_, i) => i);
      body = (
        <>
          <PickField label="Vessel" value={s.vessel} options={SHIP_VESSELS} onChange={(vessel) => set({ vessel, decks: Math.min(s.decks, VESSELS[vessel].maxDecks), ...(vessel === 'airship' ? { surround: 'sky' } : s.surround === 'sky' ? { surround: 'sea' } : {}) })} testId={tid('vessel')} names={(n) => `${VESSELS[n].label} · ${VESSELS[n].lengthSq * 5} ft`} />
          {max > 0 ? (
            <Toggle label="Decks below" value={s.decks} options={deckOptions} onChange={(decks) => set({ decks })} testId={tid('decks')} names={(n) => (n === 0 ? 'None' : String(n))} />
          ) : (
            <Typography variant="caption" color="text.secondary">
              One open deck - nothing below it.
            </Typography>
          )}
          <Toggle label="Around it" value={s.surround} options={SHIP_SURROUNDS} onChange={(surround) => set({ surround })} testId={tid('surround')} names={(n) => SURROUND_LABELS[n].replace('At the quay', 'Quay').replace('In the sky', 'Sky')} />
        </>
      );
    }
  }
  return (
    <SettingsGroup id={`battle-${kind}`} title={BATTLE_GEN_TITLES[kind]} summary={battleSummary(kind, v)} open={open} onToggle={onToggle} more={more ?? undefined} testId={testId}>
      {body}
    </SettingsGroup>
  );
}
