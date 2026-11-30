import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import BrushIcon from '@mui/icons-material/Brush';
import FormatColorResetIcon from '@mui/icons-material/FormatColorReset';
import PanToolIcon from '@mui/icons-material/PanTool';
import NearMeIcon from '@mui/icons-material/NearMe';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import { landLayerId } from '../../editor/core/procgen/applyLandmass';
import { openLandmassWizard } from '../../store/useLandmassWizardStore';
import TerrainIcon from '@mui/icons-material/Terrain';
import WaterIcon from '@mui/icons-material/Water';
import OpenInFullIcon from '@mui/icons-material/OpenInFull';
import CloseFullscreenIcon from '@mui/icons-material/CloseFullscreen';
import GestureIcon from '@mui/icons-material/Gesture';
import TimelineIcon from '@mui/icons-material/Timeline';
import FormatPaintIcon from '@mui/icons-material/FormatPaint';
import AutoFixNormalIcon from '@mui/icons-material/AutoFixNormal';
import FormatColorFillIcon from '@mui/icons-material/FormatColorFill';
import ColorizeIcon from '@mui/icons-material/Colorize';
import WaterDropIcon from '@mui/icons-material/WaterDrop';
import WavesIcon from '@mui/icons-material/Waves';
import ApprovalIcon from '@mui/icons-material/Approval';
import DeleteSweepIcon from '@mui/icons-material/DeleteSweep';
import ParkIcon from '@mui/icons-material/Park';
import ForestIcon from '@mui/icons-material/Forest';
import RouteIcon from '@mui/icons-material/Route';
import PolylineIcon from '@mui/icons-material/Polyline';
import CategoryOutlinedIcon from '@mui/icons-material/CategoryOutlined';
import FlagIcon from '@mui/icons-material/Flag';
import ExploreIcon from '@mui/icons-material/Explore';
import CropDinIcon from '@mui/icons-material/CropDin';
import TextFieldsIcon from '@mui/icons-material/TextFields';
import StraightenIcon from '@mui/icons-material/Straighten';
import WallpaperIcon from '@mui/icons-material/Wallpaper';
import PlaceIcon from '@mui/icons-material/Place';
import TravelExploreIcon from '@mui/icons-material/TravelExplore';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import BorderOuterIcon from '@mui/icons-material/BorderOuter';
import FenceIcon from '@mui/icons-material/Fence';
import DoorFrontIcon from '@mui/icons-material/DoorFront';
import { TOOL_GROUPS } from '../../editor/core/tools/builtinTools';
import { globeShown, leaveGlobeFor, toolOnGlobe } from '../../editor/core/globe/globeState';
import { useEditorKeymap, withKey } from './editorKeymap';
import { EDITOR_RAIL_WIDTH } from '../../theme/layout';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';

const ICONS: Record<string, ReactElement> = {
  select: <NearMeIcon fontSize="small" sx={{ transform: 'scaleX(-1)' }} />,
  pan: <PanToolIcon fontSize="small" />,
  zoom: <ZoomInIcon fontSize="small" />,
  brush: <BrushIcon fontSize="small" />,
  eraser: <FormatColorResetIcon fontSize="small" />,
  landBrush: <TerrainIcon fontSize="small" />,
  landEraser: <WaterIcon fontSize="small" />,
  raiseCoast: <OpenInFullIcon fontSize="small" />,
  lowerCoast: <CloseFullscreenIcon fontSize="small" />,
  lasso: <GestureIcon fontSize="small" />,
  river: <TimelineIcon fontSize="small" />,
  colourBrush: <FormatPaintIcon fontSize="small" />,
  colourEraser: <AutoFixNormalIcon fontSize="small" />,
  colourFill: <FormatColorFillIcon fontSize="small" />,
  eyedropper: <ColorizeIcon fontSize="small" />,
  freshwaterBrush: <WaterDropIcon fontSize="small" />,
  freshwaterEraser: <FormatColorResetIcon fontSize="small" sx={{ color: 'info.main' }} />,
  lake: <WavesIcon fontSize="small" />,
  stamp: <ApprovalIcon fontSize="small" />,
  objectEraser: <DeleteSweepIcon fontSize="small" />,
  scatter: <ParkIcon fontSize="small" />,
  areaFill: <ForestIcon fontSize="small" />,
  path: <RouteIcon fontSize="small" />,
  pathEdit: <PolylineIcon fontSize="small" />,
  shape: <CategoryOutlinedIcon fontSize="small" />,
  territory: <FlagIcon fontSize="small" />,
  label: <TextFieldsIcon fontSize="small" />,
  box: <CropDinIcon fontSize="small" />,
  cartography: <ExploreIcon fontSize="small" />,
  measure: <StraightenIcon fontSize="small" />,
  trace: <WallpaperIcon fontSize="small" />,
  pin: <PlaceIcon fontSize="small" />,
  // Plan/10 GLB1: the Unexplored brushes (reveal = an explorer's map, hide = the blackout).
  unexploredReveal: <TravelExploreIcon fontSize="small" />,
  unexploredHide: <VisibilityOffIcon fontSize="small" />,
  wall: <BorderOuterIcon fontSize="small" />,
  wallEdit: <FenceIcon fontSize="small" />,
  door: <DoorFrontIcon fontSize="small" />,
};

/** Left tool rail (Plan/06 §1). Tooltips carry name, hotkey and one line (U6). Groups come from
 * TOOL_GROUPS (navigate, land & water, paint); a tool whose `modes` exclude this map's mode is
 * left out, so a battlemap never shows the land tools. */
export function EditorToolRail() {
  const editor = useEditor();
  useEditorVersion();
  const keys = useEditorKeymap();
  const mode = editor.doc.mode;
  const shown = (id: string) => {
    const t = editor.tools.get(id);
    return !!t && (!t.modes || t.modes.includes(mode));
  };
  const groups = TOOL_GROUPS.map((ids) => ids.filter(shown)).filter((ids) => ids.length);
  const onGlobe = globeShown(editor);
  return (
    <Box
      component="nav"
      aria-label="Tools"
      data-tour="editor-rail"
      // Scrolls when the tools outgrow the window (Phase 6 made the rail taller than 900 px);
      // children never shrink, so a button is scrolled to rather than squashed or clipped.
      sx={{ width: EDITOR_RAIL_WIDTH, flex: '0 0 auto', minHeight: 0, overflowY: 'auto', overflowX: 'hidden', scrollbarWidth: 'none', '& > *': { flexShrink: 0 }, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.5, py: 1, borderRight: 1, borderColor: 'divider', bgcolor: 'background.paper' }}
    >
      {groups.map((ids, gi) => (
        <Box key={gi} sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.5, width: '100%' }}>
          {gi > 0 && <Divider flexItem sx={{ my: 0.5 }} />}
          {ids.map((id) => {
            const tool = editor.tools.get(id);
            if (!tool) return null;
            const active = editor.activeToolId === id;
            // Plan/10 §4.6: on the globe, tools that don't work there are greyed; picking one goes Flat.
            const flatOnly = onGlobe && !toolOnGlobe(tool);
            // The live key (Phase 9 keymap): a remap in the `?` sheet shows here at once.
            const hotkey = keys.toolKey(id);
            return (
              <Tooltip
                key={id}
                placement="right"
                title={
                  <Box>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {tool.label} {hotkey && <span style={{ opacity: 0.7 }}>({hotkey})</span>}
                    </Typography>
                    <Typography variant="caption">{tool.hint}</Typography>
                    {flatOnly && (
                      <Typography variant="caption" component="div" sx={{ mt: 0.5, fontStyle: 'italic', opacity: 0.85 }}>
                        Flat view only - picking it switches to the flat view
                      </Typography>
                    )}
                  </Box>
                }
              >
                <IconButton
                  aria-label={hotkey ? `${tool.label} (${hotkey})` : tool.label}
                  aria-pressed={active}
                  data-testid={`tool-${id}`}
                  data-flat-only={flatOnly || undefined}
                  onClick={() => {
                    leaveGlobeFor(editor, tool);
                    editor.setTool(id);
                  }}
                  sx={{
                    opacity: flatOnly ? 0.38 : 1,
                    width: su(40),
                    height: su(40),
                    borderRadius: 1.5,
                    color: active ? 'primary.contrastText' : 'text.secondary',
                    bgcolor: active ? 'primary.main' : 'transparent',
                    '&:hover': { bgcolor: active ? 'primary.dark' : 'action.hover' },
                  }}
                >
                  {ICONS[id]}
                </IconButton>
              </Tooltip>
            );
          })}
        </Box>
      ))}
      {landLayerId(editor) && (
        <>
          <Divider flexItem sx={{ my: 0.5 }} />
          <Tooltip
            placement="right"
            title={
              <Box>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  Landmass wizard {keys.keyFor('landmass.wizard') && <span style={{ opacity: 0.7 }}>({keys.keyFor('landmass.wizard')})</span>}
                </Typography>
                <Typography variant="caption">Generate a continent, islands or a pangaea from a seed.</Typography>
              </Box>
            }
          >
            <IconButton
              aria-label={withKey('Landmass wizard', keys.keyFor('landmass.wizard'))}
              data-testid="tool-landmass-wizard"
              onClick={openLandmassWizard}
              sx={{ width: su(40), height: su(40), borderRadius: 1.5, color: 'text.secondary', '&:hover': { bgcolor: 'action.hover' } }}
            >
              <AutoAwesomeIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </>
      )}
    </Box>
  );
}
