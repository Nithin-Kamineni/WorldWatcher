/** Plan 12 S12: what the city generator knows about a point-of-interest pin and a building shape,
 * shown in the pin and shape selection cards (the same place a generated settlement shows its town
 * card or a ley nexus its facts). Both end in "Make battle map": the building's interior as a new
 * battlemap, opened once it is made (`useCityMapRunner`). Selection cards, not tool controls, so
 * they sit outside the essentials table (Plan/11 §3.4). */
import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import GridOnOutlinedIcon from '@mui/icons-material/GridOnOutlined';
import type { Editor } from '../../editor/core/Editor';
import { PIN_TOOL_ID, selectPin } from '../../editor/core/atlas/pinActions';
import type { CityBuildingInfo, CityLandmarkFacts } from '../../editor/core/worldgen/applyCity';
import { su } from '../../theme/uiScale';
import { useCityMapRunner } from './useCityMapRunner';

const spx = (n: number) => `${su(n)}px`;
const btnSx = { fontSize: su(12), minHeight: su(28), textTransform: 'none', whiteSpace: 'nowrap', alignSelf: 'flex-start', '& .MuiButton-startIcon': { mr: spx(4) } } as const;
const iconSx = { fontSize: `${su(16)}px !important` };

/** Metres for the footprint line: whole metres from 10 up, one decimal below. */
const metres = (m: number) => (m >= 10 ? String(Math.round(m)) : (Math.round(m * 10) / 10).toString());

function BattleMapButton({ editor, target, testId, what }: { editor: Editor; target: string; testId: string; what: string }) {
  const run = useCityMapRunner(editor);
  const busy = run.busy === `battle:${target}`;
  return (
    <Tooltip title={busy ? 'Making the battle map…' : `A battlemap of ${what}'s interior, generated when it opens`} disableInteractive>
      <span style={{ alignSelf: 'flex-start' }}>
        <Button
          size="small"
          variant="outlined"
          disabled={!!run.busy}
          startIcon={<GridOnOutlinedIcon sx={iconSx} />}
          onClick={() => void run.makeBattle(target)}
          data-testid={testId}
          data-state={busy ? 'busy' : 'idle'}
          sx={btnSx}
        >
          {busy ? 'Making…' : 'Make battle map'}
        </Button>
      </span>
    </Tooltip>
  );
}

/** A generated point of interest (inn, temple, guildhall...) on a city map. `showName` is false
 * when the pin card's own headline already reads the name. */
export function CityPoiCard({ editor, facts, colour, showName = true }: { editor: Editor; facts: CityLandmarkFacts; colour: string; showName?: boolean }) {
  return (
    <Box data-testid="city-poi-card" sx={{ mt: 1, pt: 0.75, borderTop: 1, borderColor: alpha(colour, 0.25), display: 'flex', flexDirection: 'column', gap: spx(4) }}>
      {showName && (
        <Typography variant="body2" sx={{ fontWeight: 700 }} noWrap data-testid="city-poi-name">
          {facts.name}
        </Typography>
      )}
      <Typography variant="caption" color="text.secondary" component="div" noWrap data-testid="city-poi-kind">
        {[facts.kindLabel, facts.district].filter(Boolean).join(' · ')}
      </Typography>
      {facts.why && (
        <Typography variant="caption" component="div" sx={{ lineHeight: 1.5, color: 'text.primary' }} data-testid="city-poi-why">
          {facts.why}
        </Typography>
      )}
      <BattleMapButton editor={editor} target={facts.pinId} testId="city-poi-battlemap" what={facts.name} />
    </Box>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: `${su(72)}px 1fr`, gap: spx(6), alignItems: 'baseline' }}>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      <Typography variant="caption" component="div" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {children}
      </Typography>
    </Box>
  );
}

/** A generated building shape: use, district, storeys, footprint and the point of interest in it. */
export function CityBuildingCard({ editor, info }: { editor: Editor; info: CityBuildingInfo }) {
  const name = info.landmark?.name ?? `this ${info.useLabel.toLowerCase()}`;
  return (
    <Box data-testid="city-building-card" sx={{ mt: 0.75, pt: 0.75, borderTop: 1, borderColor: 'divider', display: 'flex', flexDirection: 'column', gap: spx(3) }}>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.6 }}>
        Building
      </Typography>
      <Row label="Use">
        <span data-testid="city-building-use">{info.useLabel}</span>
      </Row>
      {info.district && <Row label="District">{info.district}</Row>}
      <Row label="Storeys">{info.storeys}</Row>
      <Row label="Footprint">
        <span data-testid="city-building-footprint">
          {metres(info.widthM)} × {metres(info.heightM)} m
        </span>
      </Row>
      {info.landmark && (
        <Row label="Inside">
          <Box
            component="button"
            type="button"
            onClick={() => {
              editor.setTool(PIN_TOOL_ID);
              selectPin(editor, info.landmark!.pinId);
            }}
            data-testid="city-building-landmark"
            sx={{ p: 0, border: 0, bgcolor: 'transparent', font: 'inherit', fontWeight: 600, color: 'primary.main', cursor: 'pointer', textAlign: 'left', '&:hover': { textDecoration: 'underline' } }}
          >
            {info.landmark.name}
          </Box>
        </Row>
      )}
      <Box sx={{ mt: spx(4) }}>
        <BattleMapButton editor={editor} target={info.shapeId} testId="city-building-battlemap" what={name} />
      </Box>
    </Box>
  );
}
