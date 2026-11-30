/** Every editor tool's rail icon, and each rail category's (AU7). One table, so the rail and the
 * options panel's tool strip can never disagree. A tool with no entry shows its label's first
 * letter rather than an empty button (the texture tools were invisible that way). */
import type { ReactElement } from 'react';
import Typography from '@mui/material/Typography';
import BrushIcon from '@mui/icons-material/Brush';
import FormatColorResetIcon from '@mui/icons-material/FormatColorReset';
import PanToolIcon from '@mui/icons-material/PanTool';
import NearMeIcon from '@mui/icons-material/NearMe';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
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
import TextureIcon from '@mui/icons-material/Texture';
import LayersClearIcon from '@mui/icons-material/LayersClear';
import FilterHdrIcon from '@mui/icons-material/FilterHdr';
import VerticalAlignBottomIcon from '@mui/icons-material/VerticalAlignBottom';
import LightbulbIcon from '@mui/icons-material/Lightbulb';
import FilterVintageIcon from '@mui/icons-material/FilterVintage';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import { su } from '../../theme/uiScale';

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
  // Every tool in TOOL_GROUPS should have an entry here; one without falls back to its
  // label's first letter rather than an empty button (texture tools were invisible that way).
  textureBrush: <TextureIcon fontSize="small" />,
  textureEraser: <LayersClearIcon fontSize="small" />,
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
  // AU5
  elevationRaise: <FilterHdrIcon fontSize="small" />,
  elevationLower: <VerticalAlignBottomIcon fontSize="small" />,
  // battlemap tools that had no icon either
  light: <LightbulbIcon fontSize="small" />,
  filterMask: <FilterVintageIcon fontSize="small" />,
};

const CATEGORY_ICONS: Record<string, ReactElement> = {
  select: ICONS.select,
  view: ICONS.pan,
  land: ICONS.landBrush,
  relief: <FilterHdrIcon fontSize="small" />,
  water: ICONS.freshwaterBrush,
  paint: ICONS.colourBrush,
  symbols: ICONS.scatter,
  paths: ICONS.path,
  regions: ICONS.territory,
  text: ICONS.label,
  overlays: ICONS.cartography,
  pins: ICONS.pin,
  unexplored: ICONS.unexploredHide,
  walls: ICONS.wall,
  lights: <LightbulbIcon fontSize="small" />,
  other: <MoreHorizIcon fontSize="small" />,
};

function Letter({ label }: { label: string }) {
  return (
    <Typography component="span" sx={{ fontWeight: 700, fontSize: su(15), lineHeight: 1 }}>
      {label.charAt(0)}
    </Typography>
  );
}

export function ToolIcon({ id, label }: { id: string; label: string }) {
  return ICONS[id] ?? <Letter label={label} />;
}

export function CategoryIcon({ id, label }: { id: string; label: string }) {
  return CATEGORY_ICONS[id] ?? <Letter label={label} />;
}
