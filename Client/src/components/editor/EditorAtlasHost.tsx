import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Divider from '@mui/material/Divider';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import ListSubheader from '@mui/material/ListSubheader';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import CheckIcon from '@mui/icons-material/Check';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import LinkIcon from '@mui/icons-material/Link';
import LinkOffIcon from '@mui/icons-material/LinkOff';
import LockPersonIcon from '@mui/icons-material/LockPerson';
import LocationCityOutlinedIcon from '@mui/icons-material/LocationCityOutlined';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import { resolveAtlasLinks } from '../../api/resources/atlas';
import { attachEditorLinks, editorAtlas, refreshEditorLinks } from '../../editor/core/atlas/editorLinks';
import { createLinkResolver } from '../../editor/core/atlas/links';
import { pinGroupStyle, pinGlyph, PIN_ENTITY_LABEL } from '../../editor/core/document/pins';
import type { Editor } from '../../editor/core/Editor';
import {
  PIN_TOOL_ID,
  closePinPicker,
  deletePins,
  hitPin,
  movePinToGroup,
  pinDisplay,
  pinGroups,
  pinLayer,
  pinUi,
  requestPinLink,
  selectPin,
  setPinGmOnly,
  setPinHover,
  setPinLink,
} from '../../editor/core/atlas/pinActions';
import { linkTerritoryFaction } from '../../editor/core/atlas/territoryFaction';
import { PinPreviewCard } from '../atlas/PinPreviewCard';
import { entityHref, prepareOpen } from '../atlas/openEntity';
import { pinMarkerSvg } from '../../editor/core/atlas/pinGlyphPaths';
import { canvasToImage } from '../../editor/core/globe/globeState';
import { peopleFactsForPin } from '../../editor/core/worldgen/applyPeople';
import { cityFactsForPin } from '../../editor/core/worldgen/applyCity';
import { canMakeCityMap } from '../../editor/io/cityMapIo';
import { useCityMapRunner } from './useCityMapRunner';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { EntityPicker } from './EntityPicker';
import { closeFactionPicker, editorCanvasRect, pinHeadViewport, useFactionPickerRequest, usePinUiVersion } from './atlasUi';

/** Re-resolve links this often while the tab is visible (names / colours changed elsewhere). */
const REFRESH_MS = 15000;
/** Hover this long before the preview card shows (the name tag shows at once). */
const CARD_DELAY_MS = 380;

/** The editor's atlas layer (Phase 8): creates the page's ONE link resolver for the world and
 * attaches it to the editor (editorLinks.ts), refreshes it when the tab regains focus and every
 * 15 s while visible, and renders the pin entity picker, the pin hover card, the pin right-click
 * menu and the territory faction picker. One element on the page; nothing here runs per frame
 * except the hover card's position while it is shown. */
export function EditorAtlasHost({ worldId }: { worldId: string }) {
  const editor = useEditor();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const resolver = createLinkResolver((links) => resolveAtlasLinks(worldId, links));
    const detach = attachEditorLinks(editor, { worldId, resolver });
    setReady(true);
    const refresh = () => {
      if (document.visibilityState === 'visible' && (editor.doc.pins.length || editor.doc.regions.some((r) => r.factionId || r.detailProjectId))) refreshEditorLinks(editor);
    };
    const onVis = () => document.visibilityState === 'visible' && refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVis);
    const timer = window.setInterval(refresh, REFRESH_MS);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVis);
      window.clearInterval(timer);
      detach();
      setReady(false);
    };
  }, [editor, worldId]);

  if (!ready) return null;
  return (
    <>
      <PinPickerHost />
      <FactionPickerHost />
      <PinHoverCard />
      <PinContextMenu />
    </>
  );
}

function PinPickerHost() {
  const editor = useEditor();
  usePinUiVersion(editor);
  const req = pinUi(editor).picker;
  const pin = req ? editor.vectorItem('pins', req.pinId) : undefined;
  const worldId = editorAtlas(editor)?.worldId ?? '';
  const anchor = pin ? pinHeadViewport(editor, pin) : null;
  return (
    <EntityPicker
      open={!!req && !!pin}
      anchor={anchor}
      worldId={worldId}
      title={req?.mode === 'place' ? 'Link the new pin to…' : 'Link this pin to…'}
      escHint={req?.mode === 'place' ? 'leave unlinked' : 'cancel'}
      onPick={(hit) => {
        if (!req) return;
        closePinPicker(editor);
        // On place, the link joins the "Place pin" step: place + link is ONE undo step (ED8a 3).
        void setPinLink(editor, req.pinId, { type: hit.type, id: hit.id }, req.mode === 'place' ? req.step : null);
      }}
      onClose={() => {
        const placed = req?.mode === 'place';
        closePinPicker(editor);
        if (placed) editor.notify('Pin left unlinked - double-click it (or Enter) to link it.', 'info');
      }}
    />
  );
}

function FactionPickerHost() {
  const editor = useEditor();
  const req = useFactionPickerRequest(editor);
  const worldId = editorAtlas(editor)?.worldId ?? '';
  return (
    <EntityPicker
      open={!!req}
      anchor={req?.anchor ?? null}
      worldId={worldId}
      types={['faction']}
      title="Territory belongs to…"
      escHint="cancel"
      onPick={(hit) => {
        if (!req) return;
        closeFactionPicker(editor);
        void linkTerritoryFaction(editor, req.territoryId, hit.id);
      }}
      onClose={() => closeFactionPicker(editor)}
    />
  );
}

/** The linked entity's preview beside the hovered pin (agent (a)'s PinPreviewCard, shared with the
 * Atlas viewer). Shows after a short hover; follows the pin while the camera moves. */
function PinHoverCard() {
  const editor = useEditor();
  usePinUiVersion(editor);
  const ui = pinUi(editor);
  const hoverId = editor.activeToolId === PIN_TOOL_ID && !ui.picker ? ui.hover : null;
  const [shownId, setShownId] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!hoverId) {
      setShownId(null);
      return;
    }
    const t = window.setTimeout(() => setShownId(hoverId), CARD_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [hoverId]);

  // Clear the hover when the pointer leaves the canvas (the tool only hears moves over it).
  useEffect(() => {
    const canvas = document.querySelector('canvas[data-testid="editor-canvas"]');
    if (!canvas) return;
    const leave = () => setPinHover(editor, null);
    canvas.addEventListener('pointerleave', leave);
    canvas.addEventListener('pointerdown', leave);
    return () => {
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('pointerdown', leave);
    };
  });

  const pin = shownId && shownId === hoverId ? editor.vectorItem('pins', shownId) : undefined;
  // Position follows the camera while shown (one style write per frame, no React).
  useEffect(() => {
    if (!pin) return;
    let raf = 0;
    const place = () => {
      const el = boxRef.current;
      const p = editor.vectorItem('pins', pin.id);
      const at = p ? pinHeadViewport(editor, p) : null;
      if (el && at) {
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        const right = at.x + 26 + w < window.innerWidth - 8;
        const x = right ? at.x + 26 : at.x - 26 - w;
        // Just below the pin's name tag (which floats above the marker), never over it.
        const y = Math.max(8, Math.min(window.innerHeight - h - 8, at.y - 6));
        el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
        el.style.opacity = '1';
      }
      raf = requestAnimationFrame(place);
    };
    raf = requestAnimationFrame(place);
    return () => cancelAnimationFrame(raf);
  }, [editor, pin]);

  if (!pin) return null;
  const layer = pinLayer(editor, pin.layer);
  const style = pinGroupStyle(layer);
  const d = pinDisplay(editor, pin);
  return (
    <Box
      ref={boxRef}
      sx={{ position: 'fixed', left: 0, top: 0, zIndex: (t) => t.zIndex.tooltip, pointerEvents: 'none', opacity: 0, transition: 'opacity 140ms ease-out' }}
      data-testid="pin-hover"
      data-pin-id={pin.id}
    >
      <PinPreviewCard
        link={pin.link}
        entity={d.resolved}
        group={layer ? { name: layer.name, colour: style.colour, glyph: pinGlyph(pin, layer), gmOnly: layer.gmOnly } : undefined}
        gmOnly={!!pin.gmOnly}
        generated={pin.link ? null : (peopleFactsForPin(editor, pin.id) ?? cityPoiPreview(editor, pin.id))}
        hint={pin.link ? 'Double-click to relink · right-click for more' : 'Double-click to link'}
      />
    </Box>
  );
}

/** Screen px a right-button press may travel and still be a click (right-drag pans). */
const CLICK_PX = 4;

/** Plan 12 S12: a city's generated point of interest, in the hover card's title + lines shape. */
function cityPoiPreview(editor: Editor, pinId: string): { title: string; lines: string[] } | null {
  const f = cityFactsForPin(editor, pinId);
  if (!f) return null;
  return { title: f.name, lines: [[f.kindLabel, f.district].filter(Boolean).join(' · '), f.why].filter(Boolean) };
}

/** Right-click on a pin (U10) while the pin tool is active: link / change link, open the entity,
 * clear the link, GM-only, move to another group, delete. Every entry is the action the panel,
 * keys and automation run (atlas/pinActions.ts). */
function PinContextMenu() {
  const editor = useEditor();
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);

  useEffect(() => {
    let down: { x: number; y: number } | null = null;
    const isCanvas = (t: EventTarget | null) => t instanceof HTMLCanvasElement && t.dataset.testid === 'editor-canvas';
    const onDown = (e: PointerEvent) => {
      if (e.button === 2 && isCanvas(e.target)) down = { x: e.clientX, y: e.clientY };
    };
    const onContext = (e: MouseEvent) => {
      if (!isCanvas(e.target) || editor.activeToolId !== PIN_TOOL_ID) return;
      const start = down;
      down = null;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > CLICK_PX) return;
      const r = editorCanvasRect();
      if (!r) return;
      const world = canvasToImage(editor, e.clientX - r.left, e.clientY - r.top);
      const hit = world ? hitPin(editor, world.x, world.y) : null;
      if (!hit) return;
      selectPin(editor, hit.id);
      setPinHover(editor, null);
      setMenu({ x: e.clientX, y: e.clientY, id: hit.id });
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('contextmenu', onContext, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('contextmenu', onContext, true);
    };
  }, [editor]);

  const city = useCityMapRunner(editor);
  const pin = menu ? editor.vectorItem('pins', menu.id) : undefined;
  const close = () => setMenu(null);
  const act = (fn: () => unknown) => () => {
    close();
    void Promise.resolve(fn());
  };
  if (!pin) return <Menu open={false} />;
  const d = pinDisplay(editor, pin);
  const layer = pinLayer(editor, pin.layer);
  const worldId = editorAtlas(editor)?.worldId ?? '';
  const href = pin.link ? entityHref(worldId, pin.link, d.resolved) : null;
  const groups = pinGroups(editor);
  return (
    <Menu
      open={!!menu}
      onClose={close}
      anchorReference="anchorPosition"
      anchorPosition={menu ? { top: menu.y, left: menu.x } : undefined}
      slotProps={{ list: { dense: true, 'aria-label': 'Pin actions' } as Record<string, unknown>, paper: { sx: { minWidth: su(220) } } }}
      data-testid="pin-context-menu"
    >
      <MenuItem disabled dense sx={{ opacity: '1 !important' }}>
        <ListItemIcon>
          <Box component="span" sx={{ display: 'inline-flex', '& svg': { display: 'block' } }} dangerouslySetInnerHTML={{ __html: pinMarkerSvg(pinGroupStyle(layer).colour, pinGlyph(pin, layer), 20) }} />
        </ListItemIcon>
        <ListItemText
          primary={d.text}
          secondary={pin.link ? PIN_ENTITY_LABEL[pin.link.type] + (d.resolved?.campaignName ? ` · ${d.resolved.campaignName}` : '') : 'Not linked yet'}
          slotProps={{ primary: { sx: { fontWeight: 700, color: d.state === 'missing' ? 'error.main' : undefined } } }}
        />
      </MenuItem>
      <Divider />
      <MenuItem dense onClick={act(() => requestPinLink(editor, pin.id, 'relink'))} data-testid="pinmenu-link">
        <ListItemIcon>
          <LinkIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>{pin.link ? 'Change link…' : 'Link…'}</ListItemText>
        <Typography variant="caption" color="text.secondary" sx={{ ml: 2 }}>
          Enter
        </Typography>
      </MenuItem>
      <MenuItem
        dense
        disabled={!href}
        onClick={act(() => {
          if (!href || !pin.link) return;
          prepareOpen(worldId, d.resolved);
          window.open(href, '_blank', 'noopener');
        })}
        data-testid="pinmenu-open"
      >
        <ListItemIcon>
          <OpenInNewIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>{pin.link ? `Open ${PIN_ENTITY_LABEL[pin.link.type].toLowerCase()}` : 'Open'}</ListItemText>
      </MenuItem>
      <MenuItem dense disabled={!pin.link} onClick={act(() => setPinLink(editor, pin.id, null))} data-testid="pinmenu-clear">
        <ListItemIcon>
          <LinkOffIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>Clear link</ListItemText>
      </MenuItem>
      <MenuItem dense onClick={act(() => setPinGmOnly(editor, pin.id, !pin.gmOnly))} data-testid="pinmenu-gm">
        <ListItemIcon>{pin.gmOnly ? <CheckIcon fontSize="small" /> : <LockPersonIcon fontSize="small" />}</ListItemIcon>
        <ListItemText>GM-only</ListItemText>
      </MenuItem>
      {canMakeCityMap(editor, pin.id) && (
        <MenuItem
          dense
          disabled={!!city.busy}
          onClick={act(() => {
            editor.notify('Making a city map - it opens when it is ready…', 'info');
            return city.makeCity(pin.id);
          })}
          data-testid="pin-menu-make-city"
        >
          <ListItemIcon>
            <LocationCityOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{city.busy ? 'Making a city map…' : 'Make a city map'}</ListItemText>
        </MenuItem>
      )}
      {groups.length > 1 && <Divider />}
      {groups.length > 1 && <ListSubheader sx={{ lineHeight: 2.2, bgcolor: 'transparent' }}>Move to group</ListSubheader>}
      {groups.length > 1 &&
        groups.map((g) => (
          <MenuItem key={g.id} dense disabled={g.id === pin.layer} onClick={act(() => movePinToGroup(editor, pin.id, g.id))} data-testid={`pinmenu-group-${g.id}`}>
            <ListItemIcon>
              <Box sx={{ width: su(12), height: su(12), borderRadius: '50%', bgcolor: pinGroupStyle(g).colour, ml: 0.5 }} />
            </ListItemIcon>
            <ListItemText>{g.name}</ListItemText>
            {g.id === pin.layer && <CheckIcon fontSize="small" sx={{ ml: 1, opacity: 0.6 }} />}
          </MenuItem>
        ))}
      <Divider />
      <MenuItem dense onClick={act(() => deletePins(editor, [pin.id]))} data-testid="pinmenu-delete" sx={{ color: 'error.main' }}>
        <ListItemIcon>
          <DeleteOutlineIcon fontSize="small" color="error" />
        </ListItemIcon>
        <ListItemText>Delete</ListItemText>
        <Typography variant="caption" color="text.secondary" sx={{ ml: 2 }}>
          Del
        </Typography>
      </MenuItem>
    </Menu>
  );
}

export type { Editor };
