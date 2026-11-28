import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from 'react';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import Divider from '@mui/material/Divider';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import { useTheme } from '@mui/material/styles';
import StickyNote2Icon from '@mui/icons-material/StickyNote2Outlined';
import TextFieldsIcon from '@mui/icons-material/TextFields';
import CropSquareIcon from '@mui/icons-material/CropSquare';
import TimelineIcon from '@mui/icons-material/Timeline';
import UndoIcon from '@mui/icons-material/Undo';
import RedoIcon from '@mui/icons-material/Redo';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import ZoomOutIcon from '@mui/icons-material/ZoomOut';
import FitScreenIcon from '@mui/icons-material/FitScreen';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import ContentCopyIcon from '@mui/icons-material/ContentCopyOutlined';
import FlipToFrontIcon from '@mui/icons-material/FlipToFront';
import FlipToBackIcon from '@mui/icons-material/FlipToBack';
import RotateLeftIcon from '@mui/icons-material/RotateLeft';
import RotateRightIcon from '@mui/icons-material/RotateRight';
import TextIncreaseIcon from '@mui/icons-material/TextIncrease';
import TextDecreaseIcon from '@mui/icons-material/TextDecrease';
import HelpOutlineIcon from '@mui/icons-material/HelpOutlineOutlined';
import { useCanvasDoc } from './useCanvasDoc';
import {
  SVG_ORIGIN,
  borderPoint,
  canvasSurfaceSx,
  clampZoom,
  dragWithPointer,
  swatchColors,
  useCanvasViewport,
  type Rect,
} from './canvasShared';
import { SwatchPicker } from './SwatchPicker';
import {
  CANVAS_MIN_ITEM_SIZE,
  FRAME_DEFAULT_SIZE,
  LABEL_DEFAULT_SIZE,
  STICKY_DEFAULT_SIZE,
  emptyWhiteboard,
  type WhiteboardCanvas,
  type WhiteboardConnection,
  type WhiteboardConnectionStyle,
  type WhiteboardItem,
  type WhiteboardItemKind,
} from '../../../types/noteCanvas';
import type { CanvasEditorProps } from './canvasShared';
import { su } from '../../../theme/uiScale';

/** Items are a set (N11: shift/ctrl-click and marquee multi-select); an arrow is selected on
 * its own. An empty `ids` list behaves exactly like null. */
type Selection = { type: 'items'; ids: string[] } | { type: 'connection'; id: string } | null;

const CONNECTION_STYLES: { value: WhiteboardConnectionStyle; label: string }[] = [
  { value: 'arrow', label: 'Arrow' },
  { value: 'line', label: 'Line' },
  { value: 'dashed', label: 'Dashed' },
];

const KEYBOARD_HELP = [
  'Drag empty space to select a group · shift/ctrl+click adds or removes one',
  'Space+drag or middle-drag to pan · wheel to scroll · ctrl+wheel to zoom',
  'Drag any selected item to move the whole selection',
  'Double-click an item to type in it · Esc to stop',
  'Delete removes what is selected · ctrl+D duplicates it · ctrl+A selects all',
  'ctrl+Z undo · ctrl+shift+Z redo',
].join('\n');

/** Arrow-key nudging (checklist U6b): screen direction per key, step in board units, and
 * the gap that ends a burst - presses closer together than this are one undo step. */
const NUDGE_KEYS: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
const NUDGE_STEP = 10;
const NUDGE_BURST_MS = 600;

/** True while the keystroke belongs to something the user is typing in, so the board's own
 * shortcuts (Delete, ctrl+D) don't fire while a sticky's text or the note title has focus. */
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el?.tagName) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable;
}

/** A whiteboard note: sticky notes, text labels and frames you drag around a free canvas,
 * optionally joined by arrows.
 *
 * Deliberately plain DOM rather than Konva (which this app already uses for the battle map):
 * the map draws hundreds of tokens over an image and needs a scene graph, while a board is a
 * few dozen boxes of TEXT that must be selectable, wrap properly and be typed into - all of
 * which HTML does for free and canvas makes you rebuild.
 *
 * Every change flows through useCanvasDoc, which owns undo and the debounced write-back to
 * the note; there is no Save button, the gesture is the commit. */
export function WhiteboardEditor({ canvas, onPersist }: CanvasEditorProps) {
  const theme = useTheme();
  const initial = canvas?.kind === 'whiteboard' ? canvas : emptyWhiteboard();
  const { doc, commit, update, beginHistory, undo, redo, canUndo, canRedo, pending } = useCanvasDoc<WhiteboardCanvas>(
    onPersist as (canvas: WhiteboardCanvas) => void,
    initial,
  );

  const [selection, setSelection] = useState<Selection>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  /** Arrow-drawing mode, and the item the arrow starts from once one is picked. */
  const [connecting, setConnecting] = useState(false);
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  /** The rubber-band rectangle while a marquee drag is in progress, in board coordinates. */
  const [marquee, setMarquee] = useState<Rect | null>(null);
  /** Space held = pan mode, since a plain drag on empty board now draws a marquee. */
  const [spaceHeld, setSpaceHeld] = useState(false);
  const spaceHeldRef = useRef(false);
  /** Space only means "pan" with the pointer over the board - elsewhere on the page (an
   * article page scrolls) it keeps doing whatever it normally does. */
  const pointerOverBoardRef = useRef(false);

  const viewport = useCanvasViewport(doc.view, (view) => update((d) => ({ ...d, view })));
  const editingRef = useRef<string | null>(null);
  const lastNudgeAt = useRef(0);
  editingRef.current = editingId;

  const ordered = useMemo(() => [...doc.items].sort((a, b) => a.z - b.z), [doc.items]);
  const selectedIds = useMemo(() => (selection?.type === 'items' ? selection.ids : []), [selection]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  /** The contextual row edits one item in full; a group gets the subset that applies to all. */
  const selectedItem = selectedIds.length === 1 ? doc.items.find((i) => i.id === selectedIds[0]) ?? null : null;
  const selectedGroup = selectedIds.length > 1 ? doc.items.filter((i) => selectedSet.has(i.id)) : [];
  const selectedConnection =
    selection?.type === 'connection' ? doc.connections.find((c) => c.id === selection.id) ?? null : null;
  const selectOne = (id: string) => setSelection({ type: 'items', ids: [id] });

  const patchItem = (id: string, patch: Partial<WhiteboardItem>, history = true) =>
    (history ? commit : update)((d) => ({ ...d, items: d.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) }));

  /** One commit for the whole set, so undo brings a deleted group back in one step. */
  const removeItems = (ids: string[]) => {
    if (ids.length === 0) return;
    const doomed = new Set(ids);
    commit((d) => ({
      ...d,
      items: d.items.filter((i) => !doomed.has(i.id)),
      // An arrow with a missing end is not a drawable thing - it goes with the item.
      connections: d.connections.filter((c) => !doomed.has(c.fromId) && !doomed.has(c.toId)),
    }));
    setSelection(null);
  };

  const addItem = (kind: WhiteboardItemKind) => {
    const size = kind === 'frame' ? FRAME_DEFAULT_SIZE : kind === 'label' ? LABEL_DEFAULT_SIZE : STICKY_DEFAULT_SIZE;
    const at = viewport.center();
    const zValues = doc.items.map((i) => i.z);
    // Cascade successive additions instead of stacking them all on the middle of the screen,
    // which buries each new item under the last one.
    const offset = (doc.items.length % 6) * 26;
    const item: WhiteboardItem = {
      id: crypto.randomUUID(),
      kind,
      // Frames are backdrops: a new one goes behind everything so it doesn't swallow the
      // stickies it is drawn around.
      x: Math.round(at.x - size.width / 2 + offset),
      y: Math.round(at.y - size.height / 2 + offset * 0.8),
      width: size.width,
      height: size.height,
      text: '',
      color: kind === 'sticky' ? 'yellow' : kind === 'frame' ? 'grey' : 'blue',
      fontSize: kind === 'label' ? 22 : 14,
      // A wall of perfectly square stickies is harder to read than a slightly untidy one.
      rotation: kind === 'sticky' ? Math.round((Math.random() - 0.5) * 4) : 0,
      z: kind === 'frame' ? Math.min(0, ...zValues) - 1 : Math.max(0, ...zValues) + 1,
    };
    commit((d) => ({ ...d, items: [...d.items, item] }));
    selectOne(item.id);
    setEditingId(item.id);
  };

  /** Copies every selected item, plus the arrows that run between two of them (an arrow to
   * something outside the selection stays with the original), and selects the copies. */
  const duplicateItems = (ids: string[]) => {
    const sources = doc.items.filter((i) => ids.includes(i.id)).sort((a, b) => a.z - b.z);
    if (sources.length === 0) return;
    const topZ = Math.max(0, ...doc.items.map((i) => i.z));
    const idMap = new Map(sources.map((src) => [src.id, crypto.randomUUID()]));
    const copies: WhiteboardItem[] = sources.map((src, index) => ({
      ...src,
      id: idMap.get(src.id)!,
      x: src.x + 24,
      y: src.y + 24,
      z: topZ + 1 + index,
    }));
    const copiedConnections: WhiteboardConnection[] = doc.connections
      .filter((c) => idMap.has(c.fromId) && idMap.has(c.toId))
      .map((c) => ({ ...c, id: crypto.randomUUID(), fromId: idMap.get(c.fromId)!, toId: idMap.get(c.toId)! }));
    commit((d) => ({ ...d, items: [...d.items, ...copies], connections: [...d.connections, ...copiedConnections] }));
    setSelection({ type: 'items', ids: copies.map((c) => c.id) });
  };

  /** Recolours the whole selection as one undo step. */
  const recolorItems = (ids: string[], color: string) => {
    const targets = new Set(ids);
    commit((d) => ({ ...d, items: d.items.map((i) => (targets.has(i.id) ? { ...i, color } : i)) }));
  };

  const raise = (id: string, toFront: boolean) => {
    const zValues = doc.items.map((i) => i.z);
    patchItem(id, { z: toFront ? Math.max(0, ...zValues) + 1 : Math.min(0, ...zValues) - 1 });
  };

  const handleItemPointerDown = (e: ReactPointerEvent, item: WhiteboardItem) => {
    if (editingId === item.id) return;
    e.stopPropagation();

    if (connecting) {
      if (!connectFrom) {
        setConnectFrom(item.id);
        return;
      }
      if (connectFrom !== item.id) {
        const connection: WhiteboardConnection = {
          id: crypto.randomUUID(),
          fromId: connectFrom,
          toId: item.id,
          label: '',
          style: 'arrow',
        };
        commit((d) => ({ ...d, connections: [...d.connections, connection] }));
        setSelection({ type: 'connection', id: connection.id });
      }
      setConnectFrom(null);
      return;
    }

    // shift / ctrl / cmd + click toggles one item in or out of the selection, without moving it.
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      setSelection((prev) => {
        const ids = prev?.type === 'items' ? prev.ids : [];
        return { type: 'items', ids: ids.includes(item.id) ? ids.filter((id) => id !== item.id) : [...ids, item.id] };
      });
      return;
    }

    // Grabbing a member of a multi-selection drags the whole group; grabbing anything else
    // selects just that item and drags it alone.
    const inGroup = selectedSet.has(item.id) && selectedIds.length > 1;
    const movingIds = inGroup ? selectedIds : [item.id];
    if (!inGroup) selectOne(item.id);
    const origins = new Map(doc.items.filter((i) => movingIds.includes(i.id)).map((i) => [i.id, { x: i.x, y: i.y }]));
    let moved = false;
    dragWithPointer(e, (dx, dy) => {
      if (!moved) {
        if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
        // History is pushed once, at the point the drag becomes a drag - so undo restores
        // where the group was before this move rather than one mouse-move ago, in one step.
        moved = true;
        beginHistory();
      }
      const zoom = doc.view.zoom;
      update((d) => ({
        ...d,
        items: d.items.map((i) => {
          const origin = origins.get(i.id);
          return origin ? { ...i, x: Math.round(origin.x + dx / zoom), y: Math.round(origin.y + dy / zoom) } : i;
        }),
      }));
    }, () => {
      // A click (no drag) on a group member narrows the selection to it, as in any editor.
      if (!moved && inGroup) selectOne(item.id);
    });
  };

  /** Pointer-down on empty board. Space / middle button pans; a plain drag draws a marquee and
   * selects every item it touches (shift / ctrl adds to the current selection); a plain click
   * clears the selection. */
  const handleCanvasPointerDown = (e: ReactPointerEvent) => {
    if (e.button === 1 || (e.button === 0 && spaceHeldRef.current)) {
      e.preventDefault();
      viewport.startPan(e);
      return;
    }
    if (e.button !== 0) return;
    setEditingId(null);
    setConnectFrom(null);
    if (connecting) {
      // Arrow mode keeps the old behaviour: empty space pans, so a long arrow is reachable.
      setSelection(null);
      viewport.startPan(e);
      return;
    }
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const base = additive && selection?.type === 'items' ? selection.ids : [];
    const start = viewport.toCanvas(e.clientX, e.clientY);
    const items = doc.items;
    let moved = false;
    dragWithPointer(
      e,
      (dx, dy, ev) => {
        if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
        moved = true;
        const cur = viewport.toCanvas(ev.clientX, ev.clientY);
        const rect: Rect = {
          x: Math.min(start.x, cur.x),
          y: Math.min(start.y, cur.y),
          width: Math.abs(cur.x - start.x),
          height: Math.abs(cur.y - start.y),
        };
        setMarquee(rect);
        const hit = items
          .filter((i) => i.x < rect.x + rect.width && i.x + i.width > rect.x && i.y < rect.y + rect.height && i.y + i.height > rect.y)
          .map((i) => i.id);
        setSelection({ type: 'items', ids: Array.from(new Set([...base, ...hit])) });
      },
      () => {
        setMarquee(null);
        if (!moved && !additive) setSelection(null);
      },
    );
  };

  const handleResizePointerDown = (e: ReactPointerEvent, item: WhiteboardItem) => {
    e.stopPropagation();
    const startW = item.width;
    const startH = item.height;
    let started = false;
    dragWithPointer(e, (dx, dy) => {
      if (!started) {
        started = true;
        beginHistory();
      }
      const zoom = doc.view.zoom;
      update((d) => ({
        ...d,
        items: d.items.map((i) =>
          i.id === item.id
            ? {
                ...i,
                width: Math.max(CANVAS_MIN_ITEM_SIZE, Math.round(startW + dx / zoom)),
                height: Math.max(CANVAS_MIN_ITEM_SIZE / 2, Math.round(startH + dy / zoom)),
              }
            : i,
        ),
      }));
    });
  };

  const fitToContent = () => {
    const el = viewport.ref.current;
    if (!el || doc.items.length === 0) return;
    const rect = el.getBoundingClientRect();
    const minX = Math.min(...doc.items.map((i) => i.x));
    const minY = Math.min(...doc.items.map((i) => i.y));
    const maxX = Math.max(...doc.items.map((i) => i.x + i.width));
    const maxY = Math.max(...doc.items.map((i) => i.y + i.height));
    const pad = 80;
    const zoom = clampZoom(Math.min(rect.width / (maxX - minX + pad), rect.height / (maxY - minY + pad), 1.2));
    update((d) => ({
      ...d,
      view: {
        zoom,
        x: rect.width / 2 - ((minX + maxX) / 2) * zoom,
        y: rect.height / 2 - ((minY + maxY) / 2) * zoom,
      },
    }));
  };

  // A board opened for the first time (its view is still the untouched default) starts
  // centred on its content rather than in the top-left corner - the origin is an arbitrary
  // place for a canvas, and a board restored from a saved view is left exactly as it was.
  const centredOnce = useRef(false);
  useEffect(() => {
    if (centredOnce.current) return;
    centredOnce.current = true;
    const view = doc.view;
    if (doc.items.length > 0 && view.x === 0 && view.y === 0 && view.zoom === 1) fitToContent();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Space-to-pan. Its own listener with no deps (the shortcut effect below re-binds every
  // render); ignored while typing, so a space in a sticky stays a space.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || !pointerOverBoardRef.current || isTypingTarget(e.target) || editingRef.current !== null) return;
      e.preventDefault();
      if (!spaceHeldRef.current) {
        spaceHeldRef.current = true;
        setSpaceHeld(true);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      spaceHeldRef.current = false;
      setSpaceHeld(false);
    };
    const reset = () => {
      spaceHeldRef.current = false;
      setSpaceHeld(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', reset);
    };
  }, []);

  // Board-level shortcuts. Bound to the window rather than the canvas so they work without
  // the surface itself having focus, and skipped whenever something is being typed into.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEditingId(null);
        setConnecting(false);
        setConnectFrom(null);
        return;
      }
      if (editingRef.current !== null || isTypingTarget(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelection({ type: 'items', ids: doc.items.map((i) => i.id) });
        return;
      }
      if (!selection) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        if (selection.type === 'items') removeItems(selection.ids);
        else {
          commit((d) => ({ ...d, connections: d.connections.filter((c) => c.id !== selection.id) }));
          setSelection(null);
        }
        return;
      }
      if (mod && e.key.toLowerCase() === 'd' && selection.type === 'items' && selection.ids.length > 0) {
        e.preventDefault();
        duplicateItems(selection.ids);
        return;
      }
      // Arrow keys move the selection (Shift = 5x). A burst is one undo step, like a drag:
      // the first press commits, the rest update in place.
      const arrow = NUDGE_KEYS[e.key];
      if (arrow && !mod && !e.altKey && selection.type === 'items' && selection.ids.length > 0) {
        e.preventDefault();
        const step = e.shiftKey ? NUDGE_STEP * 5 : NUDGE_STEP;
        const ids = new Set(selection.ids);
        const move = (d: WhiteboardCanvas): WhiteboardCanvas => ({
          ...d,
          items: d.items.map((i) => (ids.has(i.id) ? { ...i, x: i.x + arrow[0] * step, y: i.y + arrow[1] * step } : i)),
        });
        const now = Date.now();
        if (now - lastNudgeAt.current > NUDGE_BURST_MS) commit(move);
        else update(move);
        lastNudgeAt.current = now;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const rectOf = (item: WhiteboardItem): Rect => ({ x: item.x, y: item.y, width: item.width, height: item.height });
  const itemsById = new Map(doc.items.map((i) => [i.id, i]));
  const edgeColor = theme.palette.mode === 'dark' ? 'rgba(220,228,236,0.75)' : 'rgba(40,50,62,0.65)';

  return (
    <Stack sx={{ height: '100%', minHeight: 0 }}>
      {/* Toolbar */}
      <Paper
        variant="outlined"
        sx={{ borderRadius: 0, borderLeft: 0, borderRight: 0, px: 1.25, py: 0.75, flexShrink: 0 }}
      >
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
          <Button size="small" variant="outlined" startIcon={<StickyNote2Icon fontSize="small" />} onClick={() => addItem('sticky')}>
            Sticky
          </Button>
          <Button size="small" variant="outlined" startIcon={<TextFieldsIcon fontSize="small" />} onClick={() => addItem('label')}>
            Label
          </Button>
          <Button size="small" variant="outlined" startIcon={<CropSquareIcon fontSize="small" />} onClick={() => addItem('frame')}>
            Frame
          </Button>
          <Tooltip title="Draw an arrow: click the item it starts from, then the one it points at">
            <Button
              size="small"
              variant={connecting ? 'contained' : 'outlined'}
              color={connecting ? 'secondary' : 'primary'}
              startIcon={<TimelineIcon fontSize="small" />}
              onClick={() => {
                setConnecting((on) => !on);
                setConnectFrom(null);
              }}
            >
              Connect
            </Button>
          </Tooltip>

          <Divider orientation="vertical" flexItem sx={{ mx: 0.5 }} />

          <Tooltip title="Undo (ctrl+Z)">
            <span>
              <IconButton size="small" aria-label="Undo" disabled={!canUndo} onClick={undo}>
                <UndoIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title="Redo (ctrl+shift+Z)">
            <span>
              <IconButton size="small" aria-label="Redo" disabled={!canRedo} onClick={redo}>
                <RedoIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>

          <Divider orientation="vertical" flexItem sx={{ mx: 0.5 }} />

          <Tooltip title="Zoom out">
            <IconButton size="small" aria-label="Zoom out" onClick={() => viewport.zoomBy(1 / 1.2)}>
              <ZoomOutIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Typography variant="caption" sx={{ width: su(42), textAlign: 'center', color: 'text.secondary' }}>
            {Math.round(doc.view.zoom * 100)}%
          </Typography>
          <Tooltip title="Zoom in">
            <IconButton size="small" aria-label="Zoom in" onClick={() => viewport.zoomBy(1.2)}>
              <ZoomInIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title="Fit the whole board on screen">
            <span>
              <IconButton size="small" aria-label="Fit board" disabled={doc.items.length === 0} onClick={fitToContent}>
                <FitScreenIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>

          <Box sx={{ flexGrow: 1 }} />

          <Typography variant="caption" color="text.secondary">
            {pending ? 'Saving…' : 'Saved'}
          </Typography>
          <Tooltip title={<Box sx={{ whiteSpace: 'pre-line' }}>{KEYBOARD_HELP}</Box>}>
            <IconButton size="small" aria-label="Whiteboard shortcuts">
              <HelpOutlineIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Stack>

        {/* Contextual row - only what the current selection can actually be given. */}
        {selectedItem && (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1, mt: 1 }}>
            <SwatchPicker value={selectedItem.color} onChange={(color) => patchItem(selectedItem.id, { color })} />
            <Divider orientation="vertical" flexItem sx={{ mx: 0.5 }} />
            <Tooltip title="Smaller text">
              <IconButton
                size="small"
                aria-label="Smaller text"
                onClick={() => patchItem(selectedItem.id, { fontSize: Math.max(10, selectedItem.fontSize - 2) })}
              >
                <TextDecreaseIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Bigger text">
              <IconButton
                size="small"
                aria-label="Bigger text"
                onClick={() => patchItem(selectedItem.id, { fontSize: Math.min(48, selectedItem.fontSize + 2) })}
              >
                <TextIncreaseIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            {selectedItem.kind === 'sticky' && (
              <>
                <Tooltip title="Tilt left">
                  <IconButton
                    size="small"
                    aria-label="Tilt left"
                    onClick={() => patchItem(selectedItem.id, { rotation: selectedItem.rotation - 3 })}
                  >
                    <RotateLeftIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                <Tooltip title="Tilt right">
                  <IconButton
                    size="small"
                    aria-label="Tilt right"
                    onClick={() => patchItem(selectedItem.id, { rotation: selectedItem.rotation + 3 })}
                  >
                    <RotateRightIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </>
            )}
            <Tooltip title="Bring to front">
              <IconButton size="small" aria-label="Bring to front" onClick={() => raise(selectedItem.id, true)}>
                <FlipToFrontIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Send to back">
              <IconButton size="small" aria-label="Send to back" onClick={() => raise(selectedItem.id, false)}>
                <FlipToBackIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Duplicate (ctrl+D)">
              <IconButton size="small" aria-label="Duplicate" onClick={() => duplicateItems([selectedItem.id])}>
                <ContentCopyIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Delete (Del)">
              <IconButton size="small" color="error" aria-label="Delete item" onClick={() => removeItems([selectedItem.id])}>
                <DeleteOutlineIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
        )}

        {selectedGroup.length > 1 && (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1, mt: 1 }}>
            <Typography variant="caption" sx={{ fontWeight: 700 }}>
              {selectedGroup.length} selected
            </Typography>
            <SwatchPicker
              value={selectedGroup.every((i) => i.color === selectedGroup[0].color) ? selectedGroup[0].color : ''}
              onChange={(color) => recolorItems(selectedIds, color)}
            />
            <Divider orientation="vertical" flexItem sx={{ mx: 0.5 }} />
            <Tooltip title="Duplicate all (ctrl+D)">
              <IconButton size="small" aria-label="Duplicate selection" onClick={() => duplicateItems(selectedIds)}>
                <ContentCopyIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Delete all (Del)">
              <IconButton size="small" color="error" aria-label="Delete selection" onClick={() => removeItems(selectedIds)}>
                <DeleteOutlineIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Typography variant="caption" color="text.secondary">
              Drag any of them to move the group
            </Typography>
          </Stack>
        )}

        {selectedConnection && (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1, mt: 1 }}>
            <ToggleButtonGroup
              size="small"
              exclusive
              value={selectedConnection.style}
              onChange={(_e, value) =>
                value &&
                commit((d) => ({
                  ...d,
                  connections: d.connections.map((c) => (c.id === selectedConnection.id ? { ...c, style: value } : c)),
                }))
              }
            >
              {CONNECTION_STYLES.map((style) => (
                <ToggleButton key={style.value} value={style.value}>
                  {style.label}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
            <TextField
              size="small"
              placeholder="Arrow label"
              value={selectedConnection.label}
              onChange={(e) =>
                update((d) => ({
                  ...d,
                  connections: d.connections.map((c) =>
                    c.id === selectedConnection.id ? { ...c, label: e.target.value } : c,
                  ),
                }))
              }
              sx={{ width: su(200) }}
            />
            <Tooltip title="Delete arrow (Del)">
              <IconButton
                size="small"
                color="error"
                aria-label="Delete arrow"
                onClick={() => {
                  commit((d) => ({ ...d, connections: d.connections.filter((c) => c.id !== selectedConnection.id) }));
                  setSelection(null);
                }}
              >
                <DeleteOutlineIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
        )}
      </Paper>

      {/* Canvas */}
      <Box
        ref={viewport.ref}
        sx={(t) => ({
          position: 'relative',
          flexGrow: 1,
          minHeight: 0,
          overflow: 'hidden',
          touchAction: 'none',
          cursor: connecting ? 'crosshair' : viewport.panning ? 'grabbing' : spaceHeld ? 'grab' : 'default',
          ...canvasSurfaceSx(t, doc.view),
        })}
        onPointerDown={handleCanvasPointerDown}
        onPointerEnter={() => {
          pointerOverBoardRef.current = true;
        }}
        onPointerLeave={() => {
          pointerOverBoardRef.current = false;
        }}
      >
        <Box
          sx={{ position: 'absolute', left: 0, top: 0, transformOrigin: '0 0' }}
          style={{ transform: `translate(${doc.view.x}px, ${doc.view.y}px) scale(${doc.view.zoom})` }}
        >
          {/* Arrows, under every item: an arrow is a relationship between things, not a thing
              you stack on top of them. */}
          <Box
            component="svg"
            sx={{ position: 'absolute', left: -SVG_ORIGIN, top: -SVG_ORIGIN, pointerEvents: 'none' }}
            width={SVG_ORIGIN * 2}
            height={SVG_ORIGIN * 2}
          >
            <defs>
              <marker id="wb-arrowhead" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto">
                <path d="M0,0 L10,4 L0,8 z" fill={edgeColor} />
              </marker>
            </defs>
            <g transform={`translate(${SVG_ORIGIN},${SVG_ORIGIN})`}>
              {doc.connections.map((connection) => {
                const from = itemsById.get(connection.fromId);
                const to = itemsById.get(connection.toId);
                if (!from || !to) return null;
                const start = borderPoint(rectOf(to), rectOf(from));
                const end = borderPoint(rectOf(from), rectOf(to));
                const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
                const isSelected = selection?.type === 'connection' && selection.id === connection.id;
                return (
                  <g key={connection.id}>
                    {/* Invisible fat line: a 2px stroke is not a click target. */}
                    <line
                      x1={start.x}
                      y1={start.y}
                      x2={end.x}
                      y2={end.y}
                      stroke="transparent"
                      strokeWidth={14}
                      style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                      onPointerDown={(e) => {
                        if (spaceHeldRef.current || e.button === 1) return;
                        e.stopPropagation();
                        setSelection({ type: 'connection', id: connection.id });
                      }}
                    />
                    <line
                      x1={start.x}
                      y1={start.y}
                      x2={end.x}
                      y2={end.y}
                      stroke={isSelected ? theme.palette.primary.main : edgeColor}
                      strokeWidth={isSelected ? 3 : 2}
                      strokeDasharray={connection.style === 'dashed' ? '7 6' : undefined}
                      markerEnd={connection.style === 'arrow' ? 'url(#wb-arrowhead)' : undefined}
                    />
                    {connection.label && (
                      <text
                        x={mid.x}
                        y={mid.y - 6}
                        textAnchor="middle"
                        fontSize={13}
                        fill={theme.palette.text.secondary}
                        style={{ paintOrder: 'stroke', stroke: theme.palette.background.default, strokeWidth: 4 }}
                      >
                        {connection.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          </Box>

          {ordered.map((item) => {
            const colors = swatchColors(theme, item.color);
            const isSelected = selectedSet.has(item.id);
            const isEditing = editingId === item.id;
            const isConnectSource = connectFrom === item.id;
            const isFrame = item.kind === 'frame';
            const isLabel = item.kind === 'label';
            return (
              <Box
                key={item.id}
                sx={{
                  position: 'absolute',
                  boxSizing: 'border-box',
                  display: 'flex',
                  flexDirection: 'column',
                  borderRadius: isLabel ? 1 : isFrame ? 2 : 1.5,
                  p: isFrame ? 1 : 1.25,
                  cursor: isEditing ? 'text' : 'move',
                  bgcolor: isLabel ? 'transparent' : isFrame ? `${colors.accent}14` : colors.bg,
                  color: isLabel ? 'text.primary' : colors.text,
                  border: isFrame ? 2 : isLabel ? 1 : 0,
                  borderStyle: isFrame ? 'dashed' : 'solid',
                  borderColor: isFrame ? colors.accent : isLabel ? (isSelected ? 'primary.main' : 'transparent') : 'transparent',
                  boxShadow: isLabel || isFrame ? 'none' : 3,
                  outline: isSelected ? 2 : isConnectSource ? 2 : 0,
                  outlineStyle: 'solid',
                  outlineColor: isConnectSource ? 'secondary.main' : 'primary.main',
                  outlineOffset: 2,
                }}
                style={{
                  left: item.x,
                  top: item.y,
                  width: item.width,
                  height: item.height,
                  zIndex: item.z + 1000,
                  transform: item.rotation ? `rotate(${item.rotation}deg)` : undefined,
                }}
                // Keyboard reach (checklist U6b): Tab focuses an item, which selects it; Enter
                // edits it; the board's arrow keys move it. Only keyboard focus selects - a click
                // also focuses, and must not undo a shift-click multi-selection.
                tabIndex={0}
                aria-label={`${item.kind}${item.text ? `: ${item.text}` : ''}`}
                onFocus={(e) => {
                  if (e.target === e.currentTarget && e.currentTarget.matches(':focus-visible') && !isSelected) selectOne(item.id);
                }}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget || e.key !== 'Enter' || isEditing) return;
                  e.preventDefault();
                  selectOne(item.id);
                  setEditingId(item.id);
                }}
                onPointerDown={(e) => {
                  // Space / middle button pans from anywhere, items included.
                  if (spaceHeldRef.current || e.button === 1) return;
                  handleItemPointerDown(e, item);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  selectOne(item.id);
                  setEditingId(item.id);
                }}
              >
                {isEditing ? (
                  <Box
                    component="textarea"
                    autoFocus
                    value={item.text}
                    onChange={(e: ChangeEvent<HTMLTextAreaElement>) =>
                      // No history per keystroke - beginHistory ran when editing started.
                      update((d) => ({
                        ...d,
                        items: d.items.map((i) => (i.id === item.id ? { ...i, text: e.target.value } : i)),
                      }))
                    }
                    onFocus={beginHistory}
                    onBlur={() => setEditingId(null)}
                    onPointerDown={(e: ReactPointerEvent) => e.stopPropagation()}
                    sx={{
                      flexGrow: 1,
                      width: '100%',
                      border: 0,
                      outline: 'none',
                      resize: 'none',
                      bgcolor: 'transparent',
                      color: 'inherit',
                      font: 'inherit',
                      fontFamily: 'inherit',
                      p: 0,
                    }}
                    style={{ fontSize: item.fontSize, fontWeight: isLabel ? 700 : 400 }}
                  />
                ) : (
                  <Typography
                    component="div"
                    sx={{
                      flexGrow: 1,
                      minHeight: 0,
                      overflow: 'hidden',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      fontWeight: isLabel ? 700 : 400,
                      opacity: item.text ? 1 : 0.55,
                      alignSelf: isFrame ? 'flex-start' : undefined,
                    }}
                    style={{ fontSize: item.fontSize }}
                  >
                    {item.text || (isFrame ? 'Frame' : isLabel ? 'Label' : 'Double-click to write…')}
                  </Typography>
                )}

                {isSelected && !isEditing && selectedIds.length === 1 && (
                  <Box
                    onPointerDown={(e) => handleResizePointerDown(e, item)}
                    sx={{
                      position: 'absolute',
                      right: -5,
                      bottom: -5,
                      width: 14,
                      height: 14,
                      borderRadius: '3px',
                      bgcolor: 'primary.main',
                      cursor: 'nwse-resize',
                    }}
                  />
                )}
              </Box>
            );
          })}

          {marquee && (
            <Box
              sx={{ position: 'absolute', pointerEvents: 'none', borderStyle: 'dashed', borderColor: 'primary.main', bgcolor: 'action.selected' }}
              style={{
                left: marquee.x,
                top: marquee.y,
                width: marquee.width,
                height: marquee.height,
                // Board space is scaled by the zoom; keep the outline one screen pixel wide.
                borderWidth: 1 / doc.view.zoom,
                zIndex: 1_000_000,
              }}
            />
          )}
        </Box>

        {doc.items.length === 0 && (
          <Stack
            spacing={1.5}
            sx={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}
          >
            <StickyNote2Icon sx={{ fontSize: su(56), color: 'text.disabled' }} />
            <Typography variant="body2" color="text.secondary" sx={{ maxWidth: su(420), textAlign: 'center' }}>
              An empty board. Add a sticky note, a label or a frame from the toolbar, then drag things around -
              double-click any item to write in it.
            </Typography>
          </Stack>
        )}

        {connecting && (
          <Paper
            elevation={4}
            sx={{ position: 'absolute', left: '50%', bottom: su(16), transform: 'translateX(-50%)', px: 2, py: 0.75, borderRadius: 5 }}
          >
            <Typography variant="caption">
              {connectFrom ? 'Now click the item the arrow points at' : 'Click the item the arrow starts from'} · Esc to stop
            </Typography>
          </Paper>
        )}
      </Box>
    </Stack>
  );
}
