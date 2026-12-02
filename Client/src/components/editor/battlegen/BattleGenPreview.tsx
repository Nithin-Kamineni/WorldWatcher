/** Plan 12 S13: the live preview of a battle-map generator (New map screen, Generate dialog): the
 * pure generator runs on every settings change (tens of ms) and one floor is drawn as a schematic.
 * Floor tabs when the layout has more than one (storeys, cellars, decks). */
import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import type { BattleGenKind, BattleSettingsMap } from '../../../editor/core/worldgen/battle/types';
import { useFit } from '../newmap/useFit';
import { drawBattleLayout } from './drawBattleLayout';
import { useBattleLayout } from './battleGenUi';
import { su } from '../../../theme/uiScale';

export function BattleGenPreview({ kind, settings, compact = false, testId = 'battle-gen-preview' }: { kind: BattleGenKind; settings: Partial<BattleSettingsMap[BattleGenKind]>; compact?: boolean; testId?: string }) {
  const layout = useBattleLayout(kind, settings);
  const [floor, setFloor] = useState(0);
  const ref = useRef<HTMLCanvasElement | null>(null);
  const aspect = layout ? layout.mapW / Math.max(1, layout.mapH) : 1.33;
  const [stageRef, fit] = useFit(aspect);
  const floors = layout?.floors ?? [];
  const fi = Math.min(floor, Math.max(0, floors.length - 1));

  useEffect(() => {
    const c = ref.current;
    if (!c || !layout) return;
    const cell = Math.max(4, Math.min(28, Math.floor((compact ? 520 : 900) / Math.max(layout.mapW, layout.mapH))));
    drawBattleLayout(c, layout, fi, cell);
  }, [layout, fi, compact]);

  return (
    <Stack sx={{ height: '100%', minHeight: 0 }}>
      {floors.length > 1 && (
        <Tabs value={fi} onChange={(_, v: number) => setFloor(v)} variant="scrollable" sx={{ minHeight: 0, px: 2, '& .MuiTab-root': { minHeight: 0, py: 0.75, textTransform: 'none' } }} data-testid={`${testId}-floors`}>
          {floors.map((f, i) => (
            <Tab key={f.id} value={i} label={f.name} data-testid={`${testId}-floor-${i}`} />
          ))}
        </Tabs>
      )}
      <Box
        ref={stageRef}
        sx={(t) => ({
          flex: 1,
          minHeight: compact ? su(220) : 0,
          m: compact ? 0 : 2,
          borderRadius: 2,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          background: `radial-gradient(ellipse at center, ${t.palette.atlas.deskGlow} 0%, ${t.palette.atlas.desk} 75%)`,
          p: compact ? 1 : 2,
        })}
      >
        <canvas ref={ref} data-testid={testId} data-view="battle-gen" data-floors={floors.length} style={{ display: 'block', width: fit.width, height: fit.height, borderRadius: 4, boxShadow: '0 4px 18px rgba(0,0,0,0.3)' }} />
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ px: compact ? 0 : 2, pb: compact ? 0 : 1.5, pt: compact ? 0.75 : 0 }} data-testid={`${testId}-summary`}>
        {layout ? `${layout.summary}. ` : ''}Schematic: floors, walls, doors (secret in violet), lights and props - the art is drawn in the editor.
      </Typography>
    </Stack>
  );
}

