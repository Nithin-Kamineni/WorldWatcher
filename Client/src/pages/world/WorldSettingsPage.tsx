import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useRouteIds } from '../../routes/useRouteIds';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import ListItemIcon from '@mui/material/ListItemIcon';
import Chip from '@mui/material/Chip';
import Switch from '@mui/material/Switch';
import Stack from '@mui/material/Stack';
import KeyboardIcon from '@mui/icons-material/Keyboard';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import { SectionLayout } from '../../components/shell/SectionLayout';
import { Breadcrumbs } from '../../components/layout/Breadcrumbs';
import { ShortcutsSettingsDialog } from '../../components/settings/ShortcutsSettingsDialog';
import { RailLabelsSettingItem } from '../../components/settings/RailLabelsSettingItem';
import { UiScaleSettingItem } from '../../components/settings/UiScaleSettingItem';
import { PerformanceSettingItem } from '../../components/settings/PerformanceSettingItem';
import { DesktopSettingsSection } from '../../components/settings/DesktopSettingsSection';
import { AutomationSettingsSection } from '../../components/settings/AutomationSettingsSection';
import { MapChatSettingsSection } from '../../components/settings/MapChatSettingsSection';
import { DiceRollSettingItem } from '../../components/settings/DiceRollSettingItem';
import { HomeWidgetsSettingItem } from '../../components/settings/HomeWidgetsSettingItem';
import { useWorldStore, getWorldById } from '../../store/useWorldStore';
import { useThemeMode } from '../../theme/ThemeModeContext';
import { PageTitle } from '../../components/shell/PageTitle';
import { su } from '../../theme/uiScale';

const COMING_SOON_SECTIONS = ['Profile', 'Publishing', 'Players / invites', 'World settings', 'Integrations'];

export function WorldSettingsPage() {
  const { worldId } = useRouteIds();
  const worlds = useWorldStore((s) => s.worlds);
  const world = getWorldById(worlds, worldId);
  const { mode, toggleMode } = useThemeMode();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // The Home dashboard's "Customize" link lands here with ?section=widgets, pre-expanded.
  const [searchParams] = useSearchParams();

  return (
    <SectionLayout worldId={worldId!}>
      <Breadcrumbs items={[{ label: world?.name ?? '…' }, { label: 'Settings' }]} />
      <PageTitle sx={{ mb: 2 }}>Settings</PageTitle>
      <Paper variant="outlined" sx={{ borderRadius: 3, maxWidth: su(480), overflow: 'hidden' }}>
        <List disablePadding>
          <ListItemButton disableRipple sx={{ cursor: 'default' }}>
            <ListItemText primary="Appearance" secondary="Light / dark theme" />
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <Typography variant="body2" color="text.secondary">
                {mode === 'dark' ? 'Dark' : 'Light'}
              </Typography>
              <Switch checked={mode === 'dark'} onChange={toggleMode} size="small" />
            </Stack>
          </ListItemButton>
          <UiScaleSettingItem />
          <PerformanceSettingItem />
          <DesktopSettingsSection />
          <ListItem disablePadding sx={{ display: 'block' }}>
            <AutomationSettingsSection />
          </ListItem>
          <ListItem disablePadding sx={{ display: 'block' }}>
            <MapChatSettingsSection focus={searchParams.get('section') === 'map-chat'} />
          </ListItem>
          <RailLabelsSettingItem />
          <DiceRollSettingItem />
          <HomeWidgetsSettingItem defaultOpen={searchParams.get('section') === 'widgets'} />
          <ListItemButton onClick={() => setShortcutsOpen(true)}>
            <ListItemIcon sx={{ minWidth: su(36) }}>
              <KeyboardIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Keyboard shortcuts" secondary="Customize map & combat hotkeys" />
            <ChevronRightIcon fontSize="small" color="disabled" />
          </ListItemButton>
          {COMING_SOON_SECTIONS.map((label) => (
            <ListItemButton key={label} disabled>
              <ListItemText primary={label} />
              <Box>
                <Chip label="Soon" size="small" variant="outlined" />
              </Box>
            </ListItemButton>
          ))}
        </List>
      </Paper>

      <ShortcutsSettingsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </SectionLayout>
  );
}
