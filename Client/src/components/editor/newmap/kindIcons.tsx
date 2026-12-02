/** The New map rail's icons, keyed by `MapKind.icon` (editor/core/newmap/mapKinds.ts). */
import type { SvgIconComponent } from '@mui/icons-material';
import BookmarksIcon from '@mui/icons-material/BookmarksOutlined';
import CottageIcon from '@mui/icons-material/CottageOutlined';
import CropFreeIcon from '@mui/icons-material/CropFreeOutlined';
import DirectionsBoatIcon from '@mui/icons-material/DirectionsBoatOutlined';
import FileUploadIcon from '@mui/icons-material/FileUploadOutlined';
import FlagIcon from '@mui/icons-material/FlagOutlined';
import ForestIcon from '@mui/icons-material/ForestOutlined';
import HexagonIcon from '@mui/icons-material/HexagonOutlined';
import HomeWorkIcon from '@mui/icons-material/HomeWorkOutlined';
import HubIcon from '@mui/icons-material/HubOutlined';
import LandscapeIcon from '@mui/icons-material/LandscapeOutlined';
import LandslideIcon from '@mui/icons-material/LandslideOutlined';
import LocationCityIcon from '@mui/icons-material/LocationCityOutlined';
import MeetingRoomIcon from '@mui/icons-material/MeetingRoomOutlined';
import PublicIcon from '@mui/icons-material/PublicOutlined';
import RouteIcon from '@mui/icons-material/RouteOutlined';
import SailingIcon from '@mui/icons-material/SailingOutlined';
import TerrainIcon from '@mui/icons-material/TerrainOutlined';

export const KIND_ICONS: Record<string, SvgIconComponent> = {
  world: PublicIcon,
  continent: LandscapeIcon,
  kingdom: FlagIcon,
  hex: HexagonIcon,
  point: RouteIcon,
  sea: SailingIcon,
  city: LocationCityIcon,
  town: CottageIcon,
  underdark: TerrainIcon,
  planar: HubIcon,
  dungeon: MeetingRoomIcon,
  cave: LandslideIcon,
  wilderness: ForestIcon,
  building: HomeWorkIcon,
  ship: DirectionsBoatIcon,
  part: CropFreeIcon,
  templates: BookmarksIcon,
  import: FileUploadIcon,
};
