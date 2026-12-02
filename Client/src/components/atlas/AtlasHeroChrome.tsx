/** The Atlas page's chrome over the hero viewer (Plan/11 UI7, W25 / W26): the glass header
 * (eyebrow "Atlas of <world>", the breadcrumb on detail maps, the map name in the display font)
 * and the top-right toolbar - ONE GM / Players eye, Present, and "Edit map ▾".
 *
 * Page-side on purpose: the viewer chunk (AtlasViewer) takes these as ReactNodes and never imports
 * this file, so the menus' routes and actions stay out of the light viewer. */
import { Fragment, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha, type Theme } from '@mui/material/styles';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import EditIcon from '@mui/icons-material/Edit';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import GroupsIcon from '@mui/icons-material/Groups';
import HikingIcon from '@mui/icons-material/Hiking';
import OpenInFullIcon from '@mui/icons-material/OpenInFull';
import PublishIcon from '@mui/icons-material/Publish';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';
import { su } from '../../theme/uiScale';
import { DISPLAY_FONT } from '../../theme/editorTokens';
import type { BreadcrumbItem } from '../../types/atlas';

/** The floating-chrome surface (editor.glass*), shared by the header and every toolbar control. */
const glassSx =(t: Theme) => ({
  bgcolor: t.palette.editor.glass,
  border: `1px solid ${t.palette.editor.glassBorder}`,
  backdropFilter: t.palette.editor.glassBlur,
  boxShadow: t.palette.editor.glassShadow,
});

export function AtlasHeroHeader({
  worldName,
  atlasHref,
  ancestors,
  name,
  ancestorHref,
  note,
}: {
  worldName: string;
  /** The Atlas overview, linked from the eyebrow; null when this IS the overview. */
  atlasHref: string | null;
  /** The maps above this one (a detail map's breadcrumb), outermost first. */
  ancestors: BreadcrumbItem[];
  ancestorHref: (id: string) => string;
  name: string;
  /** A short line under the name ("Hero map" ...). */
  note?: string | null;
}) {
  const eyebrow = { fontSize: su(11), fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase' as const, lineHeight: 1.4 };
  return (
    <Box
      data-testid="atlas-hero-header"
      sx={(t) => ({
        ...glassSx(t),
        borderRadius: `${su(12)}px`,
        px: `${su(16)}px`,
        pt: `${su(10)}px`,
        pb: `${su(12)}px`,
        maxWidth: `min(${su(560)}px, 100%)`,
        animation: 'atlasHeaderIn 220ms ease-out',
        '@keyframes atlasHeaderIn': { from: { opacity: 0, transform: 'translateY(-4px)' }, to: { opacity: 1, transform: 'none' } },
      })}
    >
      <Box component="nav" aria-label="breadcrumb" data-testid="atlas-breadcrumb" sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 0.75, color: 'text.secondary' }}>
        {atlasHref ? (
          <Link component={RouterLink} to={atlasHref} underline="hover" color="inherit" sx={eyebrow} data-testid="atlas-crumb-atlas">
            Atlas of {worldName}
          </Link>
        ) : (
          <Typography sx={eyebrow}>Atlas of {worldName}</Typography>
        )}
        {ancestors.map((c, i) => (
          <Fragment key={c.id || i}>
            <Box component="span" aria-hidden sx={{ ...eyebrow, opacity: 0.55 }}>
              ›
            </Box>
            <Link component={RouterLink} to={ancestorHref(c.id)} underline="hover" color="inherit" sx={eyebrow} data-testid={`atlas-crumb-${i}`}>
              {c.name}
            </Link>
          </Fragment>
        ))}
      </Box>
      <Typography component="h1" noWrap data-testid="atlas-hero-name" sx={{ fontFamily: DISPLAY_FONT, fontSize: su(28), fontWeight: 700, lineHeight: 1.15, mt: `${su(2)}px`, letterSpacing: '0.005em' }}>
        {name || ' '}
      </Typography>
      {note && <Typography sx={{ fontSize: su(12), color: 'text.secondary', mt: `${su(2)}px` }}>{note}</Typography>}
    </Box>
  );
}

const controlSx = (t: Theme) => ({
  ...glassSx(t),
  height: su(32),
  borderRadius: `${su(8)}px`,
  color: 'text.primary',
  transition: 'background-color 120ms ease, color 120ms ease',
  '&:hover': { bgcolor: t.palette.background.paper },
});

/** ONE GM / Players eye (W25 2): replaces the old "Preview as players" toggle and keeps its testid.
 * The player banner's "Back to GM" does the same. */
export function AtlasEyeToggle({ player, onChange }: { player: boolean; onChange: (player: boolean) => void }) {
  return (
    <Tooltip title={player ? 'Showing what players see: GM-only pins, groups and layers are hidden. Click for the GM view.' : 'GM view. Click to preview the map as your players see it.'}>
      <ButtonBase
        onClick={() => onChange(!player)}
        aria-pressed={player}
        aria-label={player ? 'Viewing as players - switch to the GM view' : 'Viewing as GM - preview as players'}
        data-testid="atlas-player-toggle"
        data-view={player ? 'players' : 'gm'}
        sx={(t) => ({
          ...controlSx(t),
          px: 1.25,
          gap: 0.75,
          fontSize: su(12.5),
          fontWeight: 600,
          ...(player && {
            bgcolor: t.palette.primary.main,
            color: t.palette.primary.contrastText,
            borderColor: t.palette.primary.main,
            '&:hover': { bgcolor: t.palette.primary.dark },
          }),
          '&.Mui-focusVisible': { outline: `2px solid ${t.palette.primary.light}`, outlineOffset: 1 },
        })}
      >
        {player ? <GroupsIcon sx={{ fontSize: su(17) }} /> : <VisibilityOutlinedIcon sx={{ fontSize: su(17) }} />}
        {player ? 'Players' : 'GM'}
      </ButtonBase>
    </Tooltip>
  );
}

/** Plan 12 S10 (F1, F2): opens the travel planner column (GM only - the page leaves it out of
 * the players preview and Present). */
export function AtlasTravelToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <Tooltip title={on ? 'Close the travel planner' : 'Travel: place the party, plan a route, count the days and roll the road'}>
      <ButtonBase
        onClick={() => onChange(!on)}
        aria-pressed={on}
        aria-label={on ? 'Close the travel planner' : 'Open the travel planner'}
        data-testid="atlas-travel-toggle"
        sx={(t) => ({
          ...controlSx(t),
          px: 1.25,
          gap: 0.75,
          fontSize: su(12.5),
          fontWeight: 600,
          ...(on && {
            bgcolor: alpha(t.palette.warning.main, 0.9),
            color: t.palette.getContrastText(t.palette.warning.main),
            borderColor: t.palette.warning.main,
            '&:hover': { bgcolor: t.palette.warning.main },
          }),
          '&.Mui-focusVisible': { outline: `2px solid ${t.palette.primary.light}`, outlineOffset: 1 },
        })}
      >
        <HikingIcon sx={{ fontSize: su(17) }} />
        Travel
      </ButtonBase>
    </Tooltip>
  );
}

export function AtlasPresentButton({ onPresent }: { onPresent: () => void }) {
  return (
    <Tooltip title="Present: the map fullscreen, for the table (Esc leaves)">
      <IconButton onClick={onPresent} aria-label="Present fullscreen" data-testid="atlas-present" sx={(t) => ({ ...controlSx(t), width: su(32) })}>
        <FullscreenIcon sx={{ fontSize: su(20) }} />
      </IconButton>
    </Tooltip>
  );
}

/** "Edit map ▾" (W25 2): Open in the editor · Set as hero map · Open full size · Publish now. */
export function AtlasEditMenu({
  editorHref,
  fullSizeHref,
  hero,
  onMakeHero,
  publish,
}: {
  editorHref: string;
  /** Only on the overview (the single-map page already is full size). */
  fullSizeHref: string | null;
  /** null = not offered here (a detail map can't be the hero). */
  hero: { isHero: boolean } | null;
  onMakeHero: () => void;
  /** null = up to date (the item is hidden); else where publishing happens. */
  publish: { href: string; neverPublished: boolean } | null;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  return (
    <>
      <Button
        size="small"
        variant="contained"
        disableElevation
        startIcon={<EditIcon sx={{ fontSize: `${su(16)}px !important` }} />}
        endIcon={<ArrowDropDownIcon sx={{ fontSize: `${su(18)}px !important`, ml: -0.5 }} />}
        onClick={(e) => setAnchor(e.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        data-testid="atlas-edit-menu"
        sx={(t) => ({ height: su(32), borderRadius: `${su(8)}px`, textTransform: 'none', fontSize: su(12.5), fontWeight: 600, px: 1.5, boxShadow: t.palette.editor.glassShadow })}
      >
        Edit map
      </Button>
      <Menu
        anchorEl={anchor}
        open={!!anchor}
        onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: { sx: { mt: 0.75, minWidth: su(260), borderRadius: `${su(10)}px` } }, list: { dense: true } }}
      >
        <MenuItem component={RouterLink} to={editorHref} onClick={close} data-testid="atlas-edit-open">
          <ListItemIcon>
            <EditIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Open in the editor" />
        </MenuItem>
        {hero && (
          <MenuItem
            disabled={hero.isHero}
            onClick={() => {
              close();
              onMakeHero();
            }}
            data-testid="atlas-set-hero"
          >
            <ListItemIcon>{hero.isHero ? <StarIcon fontSize="small" sx={{ color: 'warning.main' }} /> : <StarBorderIcon fontSize="small" />}</ListItemIcon>
            <ListItemText primary={hero.isHero ? "This is the world's hero map" : 'Set as hero map'} secondary={hero.isHero ? undefined : 'Shown first on the Atlas page'} />
          </MenuItem>
        )}
        {fullSizeHref && (
          <MenuItem component={RouterLink} to={fullSizeHref} onClick={close} data-testid="atlas-open-full">
            <ListItemIcon>
              <OpenInFullIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Open full size" />
          </MenuItem>
        )}
        {publish && <Divider />}
        {publish && (
          // Publishing renders the map, and only the editor can render it: this opens the editor,
          // whose Back button publishes and brings you back here.
          <MenuItem component={RouterLink} to={publish.href} onClick={close} data-testid="atlas-publish-now">
            <ListItemIcon>
              <PublishIcon fontSize="small" sx={{ color: 'warning.main' }} />
            </ListItemIcon>
            <ListItemText
              primary="Publish now"
              secondary={publish.neverPublished ? 'Not published yet. Opens the editor; Back publishes it' : 'Changed since the last publish. Opens the editor; Back publishes it'}
              slotProps={{ secondary: { sx: { maxWidth: su(240), whiteSpace: 'normal' } } }}
            />
          </MenuItem>
        )}
      </Menu>
    </>
  );
}

/** Shown for a moment on entering Present: how to leave. */
export function PresentHint() {
  return (
    <Box
      data-testid="atlas-present-hint"
      sx={(t) => ({
        position: 'absolute',
        top: su(16),
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 6,
        pointerEvents: 'none',
        px: 1.75,
        py: 0.75,
        borderRadius: `${su(18)}px`,
        fontSize: su(13),
        fontWeight: 600,
        color: '#f4ecdc',
        bgcolor: alpha('#0b0d14', 0.66),
        backdropFilter: t.palette.editor.glassBlur,
        animation: 'atlasPresentHint 3.2s ease forwards',
        '@keyframes atlasPresentHint': { '0%': { opacity: 0 }, '10%': { opacity: 1 }, '75%': { opacity: 1 }, '100%': { opacity: 0 } },
      })}
    >
      Press Esc to leave
    </Box>
  );
}
