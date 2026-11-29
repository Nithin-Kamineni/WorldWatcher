import { useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import InputBase from '@mui/material/InputBase';
import LinearProgress from '@mui/material/LinearProgress';
import Popover from '@mui/material/Popover';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import SearchIcon from '@mui/icons-material/Search';
import { ENTITY_TYPE_ACCENT, ENTITY_TYPE_ICON } from './entityTypeIcons';
import { searchAtlasEntities } from '../../api/resources/atlas';
import { PIN_ENTITY_LABEL, PIN_ENTITY_TYPES, type PinEntityType } from '../../editor/core/document/pins';
import type { EntitySearchHit } from '../../types/atlas';
import { su } from '../../theme/uiScale';

export function EntityTypeBadge({ type, size = su(30) }: { type: PinEntityType; size?: number }) {
  const c = ENTITY_TYPE_ACCENT[type];
  return (
    <Box sx={{ width: size, height: size, flexShrink: 0, borderRadius: 1.5, display: 'grid', placeItems: 'center', color: c, bgcolor: alpha(c, 0.14), border: `1px solid ${alpha(c, 0.35)}` }}>
      {ENTITY_TYPE_ICON[type](Math.round(size * 0.6))}
    </Box>
  );
}

/** Search-as-you-type entity picker (Phase 8): the world's articles, map projects, and the NPCs,
 * factions, quests, battle maps and notes of EVERY campaign of the world (4R), each with its type
 * icon and a campaign chip. Type chips filter; ↑/↓ move, Enter picks, Esc closes (the caller
 * decides what Esc means - a just-placed pin stays unlinked). A popover beside the anchor (the
 * pin or the territory), so the map stays in view. */
export function EntityPicker({
  open,
  anchor,
  worldId,
  types,
  title,
  escHint,
  onPick,
  onClose,
}: {
  open: boolean;
  /** Viewport px (the pin's head). */
  anchor: { x: number; y: number } | null;
  worldId: string;
  /** Restrict to these types (factions for a territory). Default all. */
  types?: readonly PinEntityType[];
  title: string;
  /** What Esc does, shown in the footer ("leave unlinked", "cancel"). */
  escHint: string;
  onPick: (hit: EntitySearchHit) => void;
  onClose: () => void;
}) {
  const allowed = useMemo(() => (types?.length ? [...types] : [...PIN_ENTITY_TYPES]), [types]);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<PinEntityType | null>(null);
  const [hits, setHits] = useState<EntitySearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQ('');
    setFilter(null);
    setActive(0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    const want = filter ? [filter] : allowed;
    const h = setTimeout(() => {
      searchAtlasEntities(worldId, q, want, 40)
        .then((rows) => {
          if (cancelled) return;
          setHits(rows);
          setError(null);
          setActive(0);
        })
        .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
        .finally(() => !cancelled && setLoading(false));
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(h);
    };
  }, [open, q, filter, allowed, worldId]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(hits.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const hit = hits[active];
      if (hit) onPick(hit);
    } else if (e.key === 'Tab' && allowed.length > 1) {
      // Tab cycles the type filter.
      e.preventDefault();
      const order: Array<PinEntityType | null> = [null, ...allowed];
      const i = order.indexOf(filter);
      setFilter(order[(i + (e.shiftKey ? order.length - 1 : 1)) % order.length]);
    }
    e.stopPropagation();
  };

  return (
    <Popover
      open={open && !!anchor}
      onClose={onClose}
      anchorReference="anchorPosition"
      anchorPosition={anchor ? { top: anchor.y, left: anchor.x } : undefined}
      anchorOrigin={{ vertical: 'center', horizontal: 'right' }}
      transformOrigin={{ vertical: 'top', horizontal: 'left' }}
      marginThreshold={12}
      slotProps={{ paper: { elevation: 12, sx: { width: su(380), maxHeight: su(520), display: 'flex', flexDirection: 'column', borderRadius: 2.5, overflow: 'hidden', ml: 2.5 } } }}
      data-testid="entity-picker"
      onKeyDown={onKey}
    >
      <Box sx={{ px: 1.5, pt: 1.25, pb: 1 }}>
        <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.6 }}>
          {title}
        </Typography>
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, px: 1, py: 0.5, borderRadius: 1.5, bgcolor: 'action.hover', border: 1, borderColor: 'divider', '&:focus-within': { borderColor: 'primary.main', bgcolor: 'background.default' } }}>
          <SearchIcon sx={{ fontSize: su(18), color: 'text.secondary' }} />
          <InputBase
            autoFocus
            fullWidth
            placeholder={`Search ${allowed.length === 1 ? PIN_ENTITY_LABEL[allowed[0]].toLowerCase() + 's' : 'articles, NPCs, factions, quests…'}`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            inputProps={{ 'aria-label': 'Search entities', 'data-testid': 'entity-picker-search', role: 'combobox', 'aria-expanded': true, 'aria-controls': 'entity-picker-list', 'aria-activedescendant': hits[active] ? `entity-hit-${active}` : undefined }}
            sx={{ fontSize: su(14) }}
          />
        </Stack>
        {allowed.length > 1 && (
          <Stack direction="row" sx={{ gap: 0.5, flexWrap: 'wrap', mt: 1 }}>
            <Chip size="small" label="All" variant={filter === null ? 'filled' : 'outlined'} color={filter === null ? 'primary' : 'default'} onClick={() => setFilter(null)} sx={{ height: su(22), fontSize: su(11) }} />
            {allowed.map((t) => (
              <Chip
                key={t}
                size="small"
                icon={ENTITY_TYPE_ICON[t](su(14))}
                label={PIN_ENTITY_LABEL[t]}
                variant={filter === t ? 'filled' : 'outlined'}
                onClick={() => setFilter(filter === t ? null : t)}
                data-testid={`entity-filter-${t}`}
                sx={{ height: su(22), fontSize: su(11), ...(filter === t ? { bgcolor: alpha(ENTITY_TYPE_ACCENT[t], 0.2), borderColor: ENTITY_TYPE_ACCENT[t] } : {}), '& .MuiChip-icon': { color: ENTITY_TYPE_ACCENT[t] } }}
              />
            ))}
          </Stack>
        )}
      </Box>
      <Box sx={{ height: 2 }}>{loading && <LinearProgress sx={{ height: 2 }} />}</Box>
      <Box ref={listRef} id="entity-picker-list" role="listbox" sx={{ flex: 1, minHeight: 0, overflowY: 'auto', py: 0.5 }}>
        {error && (
          <Typography variant="body2" color="error" sx={{ px: 2, py: 1.5 }}>
            {error}
          </Typography>
        )}
        {!error && !loading && hits.length === 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 2, textAlign: 'center' }}>
            {q ? `Nothing named "${q}" in this world.` : 'Nothing to link yet in this world.'}
          </Typography>
        )}
        {hits.map((h, i) => (
          <Stack
            key={`${h.type}:${h.id}`}
            id={`entity-hit-${i}`}
            data-index={i}
            data-testid="entity-hit"
            data-entity-id={h.id}
            role="option"
            aria-selected={i === active}
            direction="row"
            onMouseEnter={() => setActive(i)}
            onClick={() => onPick(h)}
            sx={{
              alignItems: 'center',
              gap: 1.25,
              mx: 0.75,
              px: 1,
              py: 0.75,
              borderRadius: 1.5,
              cursor: 'pointer',
              bgcolor: i === active ? 'action.selected' : 'transparent',
              transition: 'background-color 80ms',
            }}
          >
            <EntityTypeBadge type={h.type} />
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>
                {highlight(h.name, q)}
              </Typography>
              <Typography variant="caption" color="text.secondary" noWrap component="div" sx={{ textTransform: 'capitalize' }}>
                {PIN_ENTITY_LABEL[h.type]}
                {h.subtitle ? ` · ${h.subtitle.replace(/_/g, ' ')}` : ''}
              </Typography>
            </Box>
            {h.campaignName && <Chip size="small" variant="outlined" label={h.campaignName} sx={{ maxWidth: su(120), height: su(20), fontSize: su(10.5), flexShrink: 0 }} />}
          </Stack>
        ))}
      </Box>
      <Stack direction="row" sx={{ px: 1.5, py: 0.75, gap: 1.5, borderTop: 1, borderColor: 'divider', bgcolor: 'action.hover' }}>
        <KeyHint k="↑↓" label="choose" />
        <KeyHint k="Enter" label="link" />
        {allowed.length > 1 && <KeyHint k="Tab" label="type" />}
        <KeyHint k="Esc" label={escHint} />
      </Stack>
    </Popover>
  );
}

function KeyHint({ k, label }: { k: string; label: string }) {
  return (
    <Typography variant="caption" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontSize: su(11) }}>
      <Box component="kbd" sx={{ px: 0.6, borderRadius: 0.75, border: 1, borderColor: 'divider', bgcolor: 'background.paper', fontFamily: 'inherit', fontSize: su(10.5), lineHeight: 1.5 }}>
        {k}
      </Box>
      {label}
    </Typography>
  );
}

function highlight(name: string, q: string): React.ReactNode {
  const t = q.trim();
  if (!t) return name;
  const i = name.toLowerCase().indexOf(t.toLowerCase());
  if (i < 0) return name;
  return (
    <>
      {name.slice(0, i)}
      <Box component="mark" sx={{ bgcolor: 'transparent', color: 'primary.main', fontWeight: 800 }}>
        {name.slice(i, i + t.length)}
      </Box>
      {name.slice(i + t.length)}
    </>
  );
}
