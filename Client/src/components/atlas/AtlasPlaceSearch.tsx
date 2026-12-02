/** Plan 12 S9: world-wide place search for the Atlas viewer (mock-up 8, "Search and seamless
 * zoom"). Type a name and every level answers - world, kingdom, province, city maps and the pins,
 * labels and territories on them; each result shows its path up the chain ("Town · Aerth › Varn ›
 * Lowmarch") and picking one flies there.
 *
 * The search itself is the caller's (`searchAtlasPlaces` bound to world / player view), so the
 * player filter stays server-side. Here: a 160 ms debounce, a sequence number so a slow answer to
 * an old query never overwrites a newer one, a spinner while one is in flight, and the combobox
 * keys (Up / Down move, Enter picks, Escape clears).
 *
 * Unstyled container on purpose - the legend (or the viewer) supplies the surface. While a query
 * is typed the root carries `data-atlas-search-active="true"`, which the legend uses to swap its
 * key out for the results without any wiring. */
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import InputBase from '@mui/material/InputBase';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import SearchIcon from '@mui/icons-material/Search';
import CloseIcon from '@mui/icons-material/Close';
import MapOutlinedIcon from '@mui/icons-material/MapOutlined';
import PlaceOutlinedIcon from '@mui/icons-material/PlaceOutlined';
import TextFieldsIcon from '@mui/icons-material/TextFields';
import HexagonOutlinedIcon from '@mui/icons-material/HexagonOutlined';
import type { AtlasPlaceHit } from '../../types/atlas';
import { su } from '../../theme/uiScale';

export interface AtlasPlaceSearchProps {
  /** The viewer passes `searchAtlasPlaces` bound to the world / player view. */
  search: (q: string) => Promise<AtlasPlaceHit[]>;
  onPick: (hit: AtlasPlaceHit) => void;
  autoFocus?: boolean;
}

const DEBOUNCE_MS = 160;
const VISIBLE_ROWS = 8;
const ROW_H = 46;

const KIND_ICON: Record<AtlasPlaceHit['kind'], ReactNode> = {
  map: <MapOutlinedIcon />,
  pin: <PlaceOutlinedIcon />,
  label: <TextFieldsIcon />,
  territory: <HexagonOutlinedIcon />,
};
const KIND_NAME: Record<AtlasPlaceHit['kind'], string> = { map: 'Map', pin: 'Pin', label: 'Label', territory: 'Territory' };

/** "subtitle · Aerth › Varn › Lowmarch" - a map's chain ends with the map itself, so it is left
 * out there. */
function placeHitPath(hit: AtlasPlaceHit): string {
  const chain = hit.kind === 'map' ? hit.chain.slice(0, -1) : hit.chain;
  const path = chain.map((c) => c.name).join(' › ');
  return [hit.subtitle, path].filter(Boolean).join(' · ');
}

/** The name with the first case-insensitive match of the query in bold. */
function Highlighted({ name, needle }: { name: string; needle: string }) {
  const at = needle ? name.toLowerCase().indexOf(needle.toLowerCase()) : -1;
  if (at < 0) return <>{name}</>;
  return (
    <>
      {name.slice(0, at)}
      <Box component="b" sx={{ fontWeight: 700, color: 'text.primary' }}>
        {name.slice(at, at + needle.length)}
      </Box>
      {name.slice(at + needle.length)}
    </>
  );
}

export function AtlasPlaceSearch({ search, onPick, autoFocus = false }: AtlasPlaceSearchProps): ReactElement {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<AtlasPlaceHit[]>([]);
  /** The query `hits` answers - the empty state is only true for THAT query. */
  const [answered, setAnswered] = useState('');
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(0);
  const seq = useRef(0);
  const searchRef = useRef(search);
  searchRef.current = search;
  const listRef = useRef<HTMLDivElement | null>(null);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const needle = q.trim();

  useEffect(() => {
    const my = ++seq.current;
    if (!needle) {
      setHits([]);
      setAnswered('');
      setLoading(false);
      setFailed(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setLoading(true);
      searchRef.current(needle).then(
        (res) => {
          if (my !== seq.current) return;
          setHits(res);
          setAnswered(needle);
          setActive(0);
          setFailed(false);
          setLoading(false);
        },
        () => {
          if (my !== seq.current) return;
          setHits([]);
          setAnswered(needle);
          setFailed(true);
          setLoading(false);
        },
      );
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [needle]);

  // Keep the active row in view while arrowing through a long list.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const clear = () => {
    setQ('');
    setActive(0);
  };
  const pick = (hit: AtlasPlaceHit) => {
    onPick(hit);
    clear();
  };

  const showList = !!needle;
  const fresh = answered === needle;
  // While a newer query is in flight the previous answer stays up (dimmed), so typing never
  // flashes an empty list; Enter still picks from it.
  const activeHit = showList ? hits[active] : undefined;

  return (
    <Box data-atlas-search-active={showList ? 'true' : 'false'} sx={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <Box
        sx={(t) => ({
          display: 'flex',
          alignItems: 'center',
          gap: 0.75,
          px: 1,
          height: su(34),
          borderRadius: `${su(8)}px`,
          bgcolor: 'action.hover',
          border: 1,
          borderColor: 'transparent',
          transition: 'border-color 120ms ease, background-color 120ms ease',
          '&:focus-within': { borderColor: 'primary.main', bgcolor: 'background.paper', boxShadow: `0 0 0 ${su(3)}px ${alpha(t.palette.primary.main, 0.14)}` },
        })}
      >
        <SearchIcon sx={{ fontSize: su(17), color: 'text.secondary' }} />
        <InputBase
          value={q}
          autoFocus={autoFocus}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          placeholder="Search every map"
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              e.stopPropagation();
              if (!hits.length) return;
              const step = e.key === 'ArrowDown' ? 1 : -1;
              setActive((a) => (a + step + hits.length) % hits.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              if (activeHit) pick(activeHit);
            } else if (e.key === 'Escape' && q) {
              e.preventDefault();
              e.stopPropagation();
              clear();
            }
          }}
          inputProps={{
            'aria-label': 'Search places on every map',
            'data-testid': 'atlas-search',
            role: 'combobox',
            'aria-autocomplete': 'list',
            'aria-expanded': showList,
            'aria-controls': listId,
            'aria-activedescendant': activeHit ? `${baseId}-opt-${active}` : undefined,
            autoComplete: 'off',
            spellCheck: false,
          }}
          sx={{ flex: 1, fontSize: su(13) }}
        />
        {loading && <CircularProgress size={su(14)} thickness={5} aria-label="Searching" data-testid="atlas-search-busy" />}
        {q && (
          <IconButton size="small" onClick={clear} aria-label="Clear search" sx={{ p: 0.25 }}>
            <CloseIcon sx={{ fontSize: su(15) }} />
          </IconButton>
        )}
      </Box>

      {showList && (
        <Box
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label="Places"
          aria-busy={loading}
          sx={{ mt: 0.75, maxHeight: su(ROW_H) * VISIBLE_ROWS + su(4), overflowY: 'auto', display: 'grid', gap: '2px', alignContent: 'start', opacity: fresh ? 1 : 0.6, transition: 'opacity 120ms ease' }}
        >
          {hits.length > 0
            ? hits.map((h, i) => {
                const on = i === active;
                return (
                  <ButtonBase
                    key={`${h.kind}:${h.projectId}:${h.id}`}
                    id={`${baseId}-opt-${i}`}
                    role="option"
                    aria-selected={on}
                    data-index={i}
                    data-testid="atlas-search-hit"
                    data-kind={h.kind}
                    data-project={h.projectId}
                    tabIndex={-1}
                    onMouseEnter={() => setActive(i)}
                    onMouseDown={(e) => e.preventDefault() /* keep focus in the input */}
                    onClick={() => pick(h)}
                    sx={(t) => ({
                      width: '100%',
                      minHeight: su(ROW_H),
                      justifyContent: 'flex-start',
                      alignItems: 'center',
                      gap: 1,
                      px: 1,
                      py: 0.6,
                      borderRadius: `${su(8)}px`,
                      textAlign: 'left',
                      bgcolor: on ? alpha(t.palette.primary.main, t.palette.mode === 'dark' ? 0.2 : 0.12) : 'transparent',
                      transition: 'background-color 80ms ease',
                    })}
                  >
                    <Box
                      component="span"
                      aria-label={KIND_NAME[h.kind]}
                      sx={(t) => ({
                        width: su(26),
                        height: su(26),
                        flexShrink: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderRadius: `${su(7)}px`,
                        color: on ? 'primary.main' : 'text.secondary',
                        bgcolor: on ? alpha(t.palette.primary.main, 0.14) : t.palette.action.hover,
                        '& svg': { fontSize: su(16) },
                      })}
                    >
                      {KIND_ICON[h.kind]}
                    </Box>
                    <Box sx={{ minWidth: 0, flex: 1 }}>
                      <Typography noWrap sx={{ fontSize: su(13), fontWeight: 500, color: 'text.primary', lineHeight: 1.3 }}>
                        <Highlighted name={h.name} needle={needle} />
                      </Typography>
                      <Typography noWrap sx={{ fontSize: su(11.5), color: 'text.secondary', lineHeight: 1.3 }}>
                        {placeHitPath(h)}
                      </Typography>
                    </Box>
                  </ButtonBase>
                );
              })
            : fresh && (
                <Typography data-testid="atlas-search-empty" sx={{ px: 1, py: 1, fontSize: su(12.5), color: 'text.secondary' }}>
                  {failed ? 'Search failed - try again.' : `No places called “${needle}”`}
                </Typography>
              )}
        </Box>
      )}
    </Box>
  );
}
