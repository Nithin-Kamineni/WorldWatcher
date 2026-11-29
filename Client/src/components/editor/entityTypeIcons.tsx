import type { ReactElement } from 'react';
import ArticleOutlinedIcon from '@mui/icons-material/ArticleOutlined';
import PersonOutlineIcon from '@mui/icons-material/PersonOutlineOutlined';
import ShieldOutlinedIcon from '@mui/icons-material/ShieldOutlined';
import AssignmentOutlinedIcon from '@mui/icons-material/AssignmentOutlined';
import MapOutlinedIcon from '@mui/icons-material/MapOutlined';
import StickyNote2OutlinedIcon from '@mui/icons-material/StickyNote2Outlined';
import TravelExploreIcon from '@mui/icons-material/TravelExplore';
import type { PinEntityType } from '../../editor/core/document/pins';

/** Per-type icon and accent (the picker, the pin panel, the context menu). */
export const ENTITY_TYPE_ICON: Record<PinEntityType, (size: number) => ReactElement> = {
  article: (s) => <ArticleOutlinedIcon sx={{ fontSize: s }} />,
  npc: (s) => <PersonOutlineIcon sx={{ fontSize: s }} />,
  faction: (s) => <ShieldOutlinedIcon sx={{ fontSize: s }} />,
  quest: (s) => <AssignmentOutlinedIcon sx={{ fontSize: s }} />,
  map: (s) => <MapOutlinedIcon sx={{ fontSize: s }} />,
  note: (s) => <StickyNote2OutlinedIcon sx={{ fontSize: s }} />,
  project: (s) => <TravelExploreIcon sx={{ fontSize: s }} />,
};
export const ENTITY_TYPE_ACCENT: Record<PinEntityType, string> = {
  article: '#5c7cfa',
  npc: '#e8590c',
  faction: '#c92a2a',
  quest: '#e0a800',
  map: '#2b8a3e',
  note: '#7048e8',
  project: '#1098ad',
};
