/** New map > Start from (Plan 12 S1): Part of my world, My templates, Import. Each fills the
 * settings + preview columns with its own content. */
import { useEffect, useMemo } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import { assetThumbUrl } from '../../../api/client';
import { useMapProjectStore } from '../../../store/useMapProjectStore';
import { su } from '../../../theme/uiScale';
import { TemplatePicker, type TemplatePick } from '../TemplatePicker';
import { KIND_ICONS } from './kindIcons';

function PaneHeader({ title, text }: { title: string; text: string }) {
  return (
    <Box sx={{ mb: 2 }}>
      <Typography variant="h6" sx={{ fontFamily: (t) => t.palette.atlas.displayFont }}>
        {title}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {text}
      </Typography>
    </Box>
  );
}

/** "Part of my world": S5 builds the area picker; until then, open a map and use Map › Detail map. */
export function PartOfWorldPane({ worldId, onOpen }: { worldId: string; onOpen: (projectId: string) => void }) {
  const loadForWorld = useMapProjectStore((s) => s.loadForWorld);
  const projects = useMapProjectStore((s) => s.projects);
  const loading = useMapProjectStore((s) => s.loading);
  useEffect(() => {
    void loadForWorld(worldId);
  }, [worldId, loadForWorld]);
  const maps = useMemo(() => projects.filter((p) => p.worldId === worldId && p.mode === 'atlas').sort((a, b) => (a.parentProjectId ? 1 : 0) - (b.parentProjectId ? 1 : 0) || a.name.localeCompare(b.name)), [projects, worldId]);
  return (
    <Box sx={{ p: 3, overflow: 'auto', height: '100%' }}>
      <PaneHeader title="Part of my world" text="A detailed map of an area of one of your maps: its coasts, rivers and borders carry over and get finer detail." />
      <Alert severity="info" variant="outlined" sx={{ mb: 2 }}>
        Open the map, then <b>Map › Detail map</b> and drag a box over the area. Picking the area right here is coming in a later update.
      </Alert>
      {!maps.length && (
        <Typography variant="body2" color="text.secondary">
          {loading ? 'Loading your maps…' : 'This world has no atlas maps yet - make a World, Continent or Kingdom first.'}
        </Typography>
      )}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: `repeat(auto-fill, minmax(${su(220)}px, 1fr))`,
          gap: 1.5,
        }}
      >
        {maps.map((p) => {
          const art = p.renderedAssetId ?? p.thumbnailAssetId;
          return (
            <Box
              key={p.id}
              sx={{
                border: 1,
                borderColor: 'divider',
                borderRadius: 1.5,
                overflow: 'hidden',
                bgcolor: 'background.paper',
              }}
              data-testid={`new-map-part-${p.id}`}
            >
              <Box
                sx={{
                  height: su(120),
                  bgcolor: 'atlas.parchment',
                  background: art ? `center / cover no-repeat url(${assetThumbUrl(art, 480)})` : undefined,
                }}
              />
              <Stack direction="row" sx={{ alignItems: 'center', p: 1, gap: 1 }}>
                <Box sx={{ minWidth: 0, flex: 1 }}>
                  <Typography variant="subtitle2" noWrap>
                    {p.name}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {p.parentProjectId ? 'Detail map' : 'Top-level map'} · {p.width.toLocaleString('en-US')} × {p.height.toLocaleString('en-US')}
                  </Typography>
                </Box>
                <Button size="small" endIcon={<OpenInNewIcon fontSize="small" />} onClick={() => onOpen(p.id)} sx={{ textTransform: 'none' }}>
                  Open
                </Button>
              </Stack>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

export function TemplatesPane({ value, onChange, name, onName, onCount }: { value: TemplatePick | null; onChange: (p: TemplatePick | null) => void; name: string; onName: (v: string) => void; onCount: (n: number) => void }) {
  return (
    <Box sx={{ p: 3, overflow: 'auto', height: '100%' }}>
      <PaneHeader title="My templates" text="Maps you saved as templates. A new map starts as a copy of one - land, stamps, labels and all." />
      <TextField
        size="small"
        label="Name"
        value={name}
        onChange={(e) => onName(e.target.value)}
        placeholder={value?.name ?? 'Name of the new map'}
        sx={{ mb: 2, width: su(360) }}
        slotProps={{ htmlInput: { 'data-testid': 'new-map-name' } }}
      />
      <TemplatePicker value={value} onChange={onChange} onCount={onCount} />
    </Box>
  );
}

function ImportCard({ icon, title, text, action, onClick, disabled, testId }: { icon: string; title: string; text: string; action: string; onClick?: () => void; disabled?: boolean; testId?: string }) {
  const Icon = KIND_ICONS[icon];
  return (
    <ButtonBase
      onClick={onClick}
      disabled={disabled || !onClick}
      data-testid={testId}
      sx={{
        display: 'flex',
        alignItems: 'flex-start',
        textAlign: 'left',
        gap: 1.5,
        p: 2,
        border: 1,
        borderColor: 'divider',
        borderRadius: 1.5,
        bgcolor: 'background.paper',
        '&:hover': { borderColor: 'primary.main' },
        '&.Mui-disabled': { opacity: 0.6 },
      }}
    >
      {Icon && <Icon sx={{ color: 'primary.main', mt: 0.25 }} />}
      <Box sx={{ flex: 1 }}>
        <Typography variant="subtitle2">{title}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          {text}
        </Typography>
        {onClick && (
          <Typography variant="body2" color="primary" sx={{ fontWeight: 600 }}>
            {action}
          </Typography>
        )}
      </Box>
    </ButtonBase>
  );
}

export function ImportPane({ onVtt, vttBusy, vttError, onWonderdraft, atlasAllowed }: { onVtt: () => void; vttBusy: boolean; vttError: string | null; onWonderdraft: () => void; atlasAllowed: boolean }) {
  return (
    <Box sx={{ p: 3, overflow: 'auto', height: '100%' }}>
      <PaneHeader title="Import" text="Bring in a map made somewhere else. It opens in the editor as a new map." />
      <Stack spacing={1.5} sx={{ maxWidth: su(640) }}>
        <ImportCard
          icon="dungeon"
          title="Universal VTT file"
          text="A .dd2vtt / .uvtt from Dungeondraft, DungeonFog and others: the picture as a battle map, with its walls, doors and lights."
          action={vttBusy ? 'Importing…' : 'Choose a file…'}
          onClick={vttBusy ? undefined : onVtt}
          testId="new-map-import-vtt"
        />
        {vttError && <Alert severity="error">Universal VTT import failed: {vttError}</Alert>}
        <ImportCard
          icon="world"
          title="Wonderdraft map"
          text="A .wonderdraft_map: land, paint, stamps, paths and labels. Missing assets are swapped for the nearest match and listed in a report."
          action="Pick a map…"
          onClick={atlasAllowed ? onWonderdraft : undefined}
          testId="new-map-import-wonderdraft"
        />
        <ImportCard icon="import" title="A picture to trace" text="Make the map first (any kind above), then Map › Trace image puts your picture under it to draw over." action="" />
      </Stack>
    </Box>
  );
}
