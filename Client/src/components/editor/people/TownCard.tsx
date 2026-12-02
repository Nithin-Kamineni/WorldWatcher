/** Plan 12 S7 (preview 6): a town's card. "Click any town to see why it's there, what it sells and
 * what it lacks. Each fact comes from the generator, and you can edit any of them."
 *
 * Shown by the pin tool's selection card for a generated settlement (PinToolOptions). Reads
 * `townCardFor` on every document change (`useEditorVersion`, the inspector's one subscription);
 * every edit goes through `setTownFact` (one undo step; null = back to the generated value).
 *
 *   header   arms · name (display font) · "Town · Lowmarch, Kingdom of Varn" + realm flag · chips
 *   facts    People / Why here / Main export (●●○) / Imports / Faith / Trade - Demographics and
 *            anything past six behind "More facts"; hover shows a pencil, click edits in place
 *   nearby   one-letter badge · name · "4 km · tier 4"; a click selects that pin, a lair links
 *            its creature's stat block
 *   actions  Roll encounter here (tables matching the town's env:) · Make / Open article ·
 *            Make city map (Plan 12 S12: a From-context street map of the town made where it sits,
 *            then opened - `useCityMapRunner`) */
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import Popover from '@mui/material/Popover';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha, darken, lighten, useTheme, type Theme } from '@mui/material/styles';
import ArticleOutlinedIcon from '@mui/icons-material/ArticleOutlined';
import CasinoOutlinedIcon from '@mui/icons-material/CasinoOutlined';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import LocationCityOutlinedIcon from '@mui/icons-material/LocationCityOutlined';
import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import type { Editor } from '../../../editor/core/Editor';
import { editorAtlas } from '../../../editor/core/atlas/editorLinks';
import { selectPin } from '../../../editor/core/atlas/pinActions';
import { blazon } from '../../../editor/core/heraldry';
import { setTownFact, townCardFor } from '../../../editor/core/worldgen/townCard';
import type { NearbyKind, NearbyPlace, TownCardData, TownFact } from '../../../editor/core/worldgen/townCardTypes';
import { articlePath, worldPath } from '../../../routes/paths';
import { DISPLAY_FONT } from '../../../theme/editorTokens';
import { su } from '../../../theme/uiScale';
import { useEditorVersion } from '../EditorContext';
import { useCityMapRunner } from '../useCityMapRunner';
import { EncounterTablesHere } from '../EncounterTablesHere';
import { ArmsSvg } from './ArmsSvg';
import { makeTownArticle } from './townArticle';

const spx = (n: number) => `${su(n)}px`;

/** Facts on screen at rest (People, Why here, Main export, Imports, Faith, Trade); the rest
 * (Demographics) behind "More facts". */
const FACTS_AT_REST = 6;

/** Badge hues per nearby kind - muted, one family with the pin palette; drawn as a tint + ink so
 * they read on both the light and the dark inspector. */
const NEARBY_HUE: Record<NearbyKind, string> = {
  ruin: '#8a7aa6',
  lair: '#6f9a5e',
  source: '#c08a45',
  stronghold: '#7d8a99',
  landmark: '#b9963e',
  settlement: '#5f86b5',
};

const NEARBY_KIND_LABEL: Record<NearbyKind, string> = {
  ruin: 'Ruin',
  lair: 'Lair',
  source: 'Source of the export',
  stronghold: 'Stronghold',
  landmark: 'Landmark',
  settlement: 'Settlement',
};

const RARITY_LABEL = { 1: 'common', 2: 'valuable', 3: 'rare' } as const;

/** The town card for a generated settlement pin, or nothing when `townCardFor` has no data. */
export function TownCard({ editor, pinId, linkedArticleId }: { editor: Editor; pinId: string; linkedArticleId?: string | null }) {
  useEditorVersion();
  const data = townCardFor(editor, pinId);
  if (!data) return null;
  // Keyed by pin: an open fact edit must not carry over to the next town selected.
  return <TownCardBody key={pinId} editor={editor} data={data} linkedArticleId={linkedArticleId ?? null} />;
}

function TownCardBody({ editor, data, linkedArticleId }: { editor: Editor; data: TownCardData; linkedArticleId: string | null }) {
  const worldId = editorAtlas(editor)?.worldId ?? null;
  const [moreFacts, setMoreFacts] = useState(false);
  const atRest = data.facts.slice(0, FACTS_AT_REST);
  const extra = data.facts.slice(FACTS_AT_REST);
  const edited = data.facts.some((f) => f.edited);
  return (
    <Box data-testid="town-card" data-pin={data.pinId} sx={{ display: 'flex', flexDirection: 'column', gap: spx(12) }}>
      <TownHeader data={data} edited={edited} />

      <Box component="dl" sx={{ m: 0, display: 'flex', flexDirection: 'column', gap: spx(2) }}>
        {atRest.map((f) => (
          <FactRow key={f.key} editor={editor} pinId={data.pinId} fact={f} />
        ))}
        {moreFacts && extra.map((f) => <FactRow key={f.key} editor={editor} pinId={data.pinId} fact={f} />)}
      </Box>
      {extra.length > 0 && (
        <ButtonBase
          data-testid="town-facts-more"
          aria-expanded={moreFacts}
          onClick={() => setMoreFacts((v) => !v)}
          sx={{ mt: spx(-8), alignSelf: 'flex-start', gap: spx(2), px: spx(4), py: spx(2), borderRadius: 1, color: 'text.secondary', '&:hover': { bgcolor: 'action.hover' } }}
        >
          {moreFacts ? <ExpandLessIcon sx={{ fontSize: su(15) }} /> : <ExpandMoreIcon sx={{ fontSize: su(15) }} />}
          <Typography sx={{ fontSize: su(11.5) }}>{moreFacts ? 'Fewer facts' : `More facts (${extra.length})`}</Typography>
        </ButtonBase>
      )}

      {data.nearby.length > 0 && <NearbyList editor={editor} worldId={worldId} places={data.nearby} />}

      <TownActions editor={editor} worldId={worldId} data={data} linkedArticleId={linkedArticleId} />
    </Box>
  );
}

// ------------------------------------------------------------------------------ header

function TownHeader({ data, edited }: { data: TownCardData; edited: boolean }) {
  const realmAt = data.realmName ? data.where.lastIndexOf(data.realmName) : -1;
  return (
    <Box sx={{ display: 'flex', gap: spx(12), alignItems: 'center' }}>
      {data.arms && (
        <Tooltip title={`Arms of ${data.name}: ${blazon(data.arms)}`} disableInteractive>
          <Box data-testid="town-arms" sx={{ flex: 'none', display: 'inline-flex', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.25))' }}>
            <ArmsSvg arms={data.arms} size={su(52)} title={`Arms of ${data.name}`} />
          </Box>
        </Tooltip>
      )}
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography
          component="h3"
          data-testid="town-name"
          sx={{ m: 0, fontFamily: DISPLAY_FONT, fontSize: su(19), fontWeight: 700, lineHeight: 1.2, letterSpacing: '0.005em', overflowWrap: 'anywhere' }}
        >
          {data.name}
        </Typography>
        <Typography component="div" data-testid="town-where" sx={{ fontSize: su(12), color: 'text.secondary', mt: spx(2), lineHeight: 1.4 }}>
          {data.kindLabel}
          {data.where && ' · '}
          {data.where && realmAt > 0 ? (
            <>
              {data.where.slice(0, realmAt)}
              <RealmName data={data} />
              {data.where.slice(realmAt + data.realmName.length)}
            </>
          ) : data.where && realmAt === 0 ? (
            <>
              <RealmName data={data} />
              {data.where.slice(data.realmName.length)}
            </>
          ) : (
            data.where
          )}
        </Typography>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: spx(4), mt: spx(6) }}>
          <Chip size="small" variant="outlined" label={data.tierLabel} data-testid="town-tier" sx={chipSx} />
          <Tooltip title={edited ? 'Made by the generator; you have edited some facts' : 'Every fact here comes from the generator - click one to change it'} disableInteractive>
            <Chip size="small" variant="outlined" label={edited ? 'Generated · edited' : 'Generated'} data-testid="town-generated" sx={chipSx} />
          </Tooltip>
        </Box>
      </Box>
    </Box>
  );
}

const chipSx = { height: su(22), fontSize: su(11), color: 'text.secondary', '& .MuiChip-label': { px: spx(8) } } as const;

/** The realm's name with its small flag before it, when the realm has arms. */
function RealmName({ data }: { data: TownCardData }) {
  if (!data.realmArms) return <>{data.realmName}</>;
  return (
    <Tooltip title={`Flag of ${data.realmName}: ${blazon(data.realmArms)}`} disableInteractive>
      <Box component="span" data-testid="town-realm-flag" sx={{ whiteSpace: 'nowrap' }}>
        <Box component="span" sx={{ display: 'inline-flex', verticalAlign: 'middle', mr: spx(4), mt: spx(-2), borderRadius: '2px', overflow: 'hidden', boxShadow: '0 0 0 1px rgba(0,0,0,0.18)' }}>
          <ArmsSvg arms={data.realmArms} size={su(14)} flag title={`Flag of ${data.realmName}`} />
        </Box>
        {data.realmName}
      </Box>
    </Tooltip>
  );
}

// ------------------------------------------------------------------------------ facts

function RarityDots({ rarity }: { rarity: 1 | 2 | 3 }) {
  return (
    <Tooltip title={`Value: ${RARITY_LABEL[rarity]}`} disableInteractive>
      <Box component="span" data-testid="town-export-rarity" data-rarity={rarity} aria-label={`Value: ${RARITY_LABEL[rarity]}`} sx={{ color: 'warning.main', letterSpacing: '1px', fontSize: su(11), whiteSpace: 'nowrap', flex: 'none' }}>
        {'●'.repeat(rarity)}
        <Box component="span" sx={{ opacity: 0.35 }}>
          {'○'.repeat(3 - rarity)}
        </Box>
      </Box>
    </Tooltip>
  );
}

/** One fact: label | value. Hover (or keyboard focus) shows a pencil; a click on the value or the
 * pencil edits in place - Enter or click-away saves (one undo step), Esc cancels. An edited fact
 * says so and offers Reset (back to the generated value, also one step). */
function FactRow({ editor, pinId, fact }: { editor: Editor; pinId: string; fact: TownFact }) {
  const [draft, setDraft] = useState<string | null>(null);
  const done = useRef(false);
  const editing = draft !== null;
  const start = () => {
    done.current = false;
    setDraft(fact.value);
  };
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = draft?.trim() ?? '';
    setDraft(null);
    if (!save || next === fact.value) return;
    // An empty value or the generated text again = back to the generator.
    void setTownFact(editor, pinId, fact.key, !next || next === fact.generated ? null : next);
  };
  const onKey = (e: KeyboardEvent) => {
    // Keep Enter / Esc / typed letters away from the editor's keymap (Esc would deselect the pin).
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    }
  };
  return (
    <Box
      data-testid={`town-fact-${fact.key}`}
      data-edited={fact.edited ? 'true' : undefined}
      sx={{
        display: 'grid',
        gridTemplateColumns: `${spx(78)} minmax(0, 1fr)`,
        columnGap: spx(8),
        alignItems: 'baseline',
        px: spx(6),
        py: spx(4),
        mx: spx(-6),
        borderRadius: `${su(6)}px`,
        '&:hover, &:focus-within': { bgcolor: editing ? 'transparent' : 'action.hover' },
        '&:hover .town-fact-pencil, &:focus-within .town-fact-pencil': { opacity: 1 },
      }}
    >
      <Typography component="dt" sx={{ fontSize: su(12), color: 'text.secondary', m: 0 }}>
        {fact.label}
      </Typography>
      <Box component="dd" sx={{ m: 0, minWidth: 0 }}>
        {editing ? (
          <TextField
            autoFocus
            fullWidth
            size="small"
            multiline
            maxRows={4}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKey}
            onBlur={() => finish(true)}
            placeholder={fact.generated}
            slotProps={{ htmlInput: { 'data-testid': 'town-fact-input', 'aria-label': fact.label, style: { fontSize: su(12.5) } } }}
            sx={{ '& .MuiInputBase-root': { py: spx(4), px: spx(6) } }}
          />
        ) : (
          <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: spx(4) }}>
            <Box
              role="button"
              tabIndex={0}
              onClick={start}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'F2') {
                  e.preventDefault();
                  e.stopPropagation();
                  start();
                }
              }}
              aria-label={`${fact.label}: ${fact.value}. Click to edit`}
              sx={{ flex: 1, minWidth: 0, cursor: 'text', outline: 'none', display: 'flex', alignItems: 'baseline', gap: spx(8), flexWrap: 'wrap' }}
            >
              <Typography component="span" data-testid="town-fact-value" sx={{ fontSize: su(12.5), lineHeight: 1.45, overflowWrap: 'anywhere', fontStyle: fact.value ? 'normal' : 'italic', color: fact.value ? 'text.primary' : 'text.disabled' }}>
                {fact.value || 'Not known'}
              </Typography>
              {fact.rarity && <RarityDots rarity={fact.rarity} />}
            </Box>
            <Tooltip title={`Edit ${fact.label.toLowerCase()}`} disableInteractive>
              <IconButton
                className="town-fact-pencil"
                size="small"
                aria-label={`Edit ${fact.label}`}
                data-testid="town-fact-edit"
                onClick={start}
                sx={{ flex: 'none', width: su(22), height: su(22), mt: spx(-2), opacity: 0, transition: 'opacity 120ms', color: 'text.secondary' }}
              >
                <EditOutlinedIcon sx={{ fontSize: su(14) }} />
              </IconButton>
            </Tooltip>
          </Box>
        )}
        {!editing && fact.note && (
          <Typography component="div" data-testid="town-fact-note" sx={{ fontSize: su(11), color: 'text.secondary', mt: spx(1) }}>
            {fact.note}
          </Typography>
        )}
        {!editing && fact.edited && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: spx(6), mt: spx(2) }}>
            <Tooltip title={fact.generated ? `Generated: ${fact.generated}` : 'The generator had nothing here'} disableInteractive>
              <Typography component="span" data-testid="town-fact-edited" sx={{ fontSize: su(10.5), color: 'text.secondary', fontStyle: 'italic' }}>
                edited
              </Typography>
            </Tooltip>
            <ButtonBase
              data-testid="town-fact-reset"
              onClick={() => void setTownFact(editor, pinId, fact.key, null)}
              sx={{ fontSize: su(10.5), color: 'primary.main', borderRadius: 0.5, px: spx(2), '&:hover': { textDecoration: 'underline' } }}
            >
              Reset
            </ButtonBase>
          </Box>
        )}
      </Box>
    </Box>
  );
}

// ------------------------------------------------------------------------------ nearby

function badgeColours(theme: Theme, kind: NearbyKind) {
  const hue = NEARBY_HUE[kind];
  const dark = theme.palette.mode === 'dark';
  return { bgcolor: alpha(hue, dark ? 0.24 : 0.16), color: dark ? lighten(hue, 0.35) : darken(hue, 0.35) };
}

function NearbyList({ editor, worldId, places }: { editor: Editor; worldId: string | null; places: NearbyPlace[] }) {
  const theme = useTheme();
  return (
    <Box data-testid="town-nearby">
      <Typography sx={{ fontSize: su(10.5), letterSpacing: '0.07em', textTransform: 'uppercase', fontWeight: 600, color: 'text.secondary', mb: spx(6) }}>Nearby</Typography>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: spx(4) }}>
        {places.map((p, i) => {
          const body: ReactNode = (
            <>
              <Tooltip title={NEARBY_KIND_LABEL[p.kind]} disableInteractive>
                <Box
                  component="span"
                  aria-label={NEARBY_KIND_LABEL[p.kind]}
                  sx={{ ...badgeColours(theme, p.kind), width: su(22), height: su(22), flex: 'none', borderRadius: `${su(6)}px`, display: 'grid', placeItems: 'center', fontSize: su(11), fontWeight: 700 }}
                >
                  {p.letter}
                </Box>
              </Tooltip>
              <Box sx={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
                <Typography component="div" noWrap sx={{ fontSize: su(12.5), lineHeight: 1.3 }}>
                  {p.name}
                </Typography>
                <Typography component="div" noWrap sx={{ fontSize: su(11), color: 'text.secondary', lineHeight: 1.3 }}>
                  {p.detail}
                </Typography>
              </Box>
            </>
          );
          const rowSx = { display: 'flex', alignItems: 'center', gap: spx(8), px: spx(8), py: spx(6), borderRadius: `${su(8)}px`, bgcolor: 'action.hover', minWidth: 0 } as const;
          return (
            <Box key={`${p.kind}-${p.pinId ?? i}`} data-testid="town-nearby-row" data-kind={p.kind} data-pin={p.pinId} sx={{ display: 'flex', alignItems: 'center', gap: spx(2) }}>
              {p.pinId ? (
                <Tooltip title="Select it on the map" disableInteractive>
                  <ButtonBase onClick={() => selectPin(editor, p.pinId!)} sx={{ ...rowSx, flex: 1, '&:hover': { bgcolor: 'action.selected' } }}>
                    {body}
                  </ButtonBase>
                </Tooltip>
              ) : (
                <Box sx={{ ...rowSx, flex: 1 }}>{body}</Box>
              )}
              {p.creatureId && worldId && (
                <Tooltip title="Open its stat block in the compendium (new tab)" disableInteractive>
                  <IconButton
                    size="small"
                    aria-label="Open stat block"
                    data-testid="town-nearby-creature"
                    onClick={() => window.open(worldPath(worldId, `/compendium?creature=${p.creatureId}`), '_blank', 'noopener')}
                    sx={{ flex: 'none', width: su(28), height: su(28), color: 'text.secondary' }}
                  >
                    <MenuBookOutlinedIcon sx={{ fontSize: su(16) }} />
                  </IconButton>
                </Tooltip>
              )}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

// ------------------------------------------------------------------------------ actions

function TownActions({ editor, worldId, data, linkedArticleId }: { editor: Editor; worldId: string | null; data: TownCardData; linkedArticleId: string | null }) {
  const navigate = useNavigate();
  const [rollAnchor, setRollAnchor] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const city = useCityMapRunner(editor);
  const cityBusy = city.busy === `city:${data.pinId}`;
  const btnSx = { fontSize: su(12), minHeight: su(30), textTransform: 'none', whiteSpace: 'nowrap', '& .MuiButton-startIcon': { mr: spx(4) } } as const;
  const iconSx = { fontSize: `${su(16)}px !important` };
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: spx(6), pt: spx(10), borderTop: 1, borderColor: 'divider' }}>
      <Button
        size="small"
        variant="text"
        color="inherit"
        startIcon={<CasinoOutlinedIcon sx={iconSx} />}
        onClick={(e) => setRollAnchor(e.currentTarget)}
        data-testid="town-roll-encounter"
        sx={{ ...btnSx, justifyContent: 'flex-start', color: 'text.secondary' }}
      >
        Roll encounter here
      </Button>
      <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: spx(6) }}>
        {linkedArticleId && worldId ? (
          <Button size="small" variant="outlined" startIcon={<OpenInNewIcon sx={iconSx} />} onClick={() => navigate(articlePath(worldId, linkedArticleId))} data-testid="town-make-article" data-state="open" sx={btnSx}>
            Open article
          </Button>
        ) : (
          <Tooltip title={worldId ? 'A GM-only article with these facts, linked to this pin' : 'This map belongs to no world'} disableInteractive>
            <span>
              <Button
                fullWidth
                size="small"
                variant="outlined"
                disabled={busy || !worldId}
                startIcon={<ArticleOutlinedIcon sx={iconSx} />}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await makeTownArticle(editor, worldId, data);
                  } finally {
                    setBusy(false);
                  }
                }}
                data-testid="town-make-article"
                data-state="make"
                sx={btnSx}
              >
                {busy ? 'Making…' : 'Make article'}
              </Button>
            </span>
          </Tooltip>
        )}
        <Tooltip title={cityBusy ? (city.message ?? `Making a street map of ${data.name}…`) : `A street map of ${data.name}, made from where it sits`} disableInteractive>
          <span>
            <Button
              fullWidth
              size="small"
              variant="contained"
              disableElevation
              disabled={!!city.busy}
              startIcon={<LocationCityOutlinedIcon sx={iconSx} />}
              onClick={() => void city.makeCity(data.pinId)}
              data-testid="town-make-city"
              data-state={cityBusy ? 'busy' : 'idle'}
              sx={btnSx}
            >
              {cityBusy ? 'Making…' : 'Make city map'}
            </Button>
          </span>
        </Tooltip>
      </Box>
      {cityBusy && city.message && (
        <Typography data-testid="town-make-city-progress" sx={{ fontSize: su(11), color: 'text.secondary' }} noWrap>
          {city.message}
        </Typography>
      )}
      <Popover
        open={!!rollAnchor}
        anchorEl={rollAnchor}
        onClose={() => setRollAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        slotProps={{ paper: { 'data-testid': 'town-encounter-popover', sx: { width: su(320), px: spx(12), py: spx(10) } } as Record<string, unknown> }}
      >
        <Typography sx={{ fontSize: su(13), fontWeight: 600 }}>Encounters near {data.name}</Typography>
        {data.env.length ? (
          <>
            <Typography sx={{ fontSize: su(11), color: 'text.secondary', mb: spx(6) }}>Random tables tagged for the land around it</Typography>
            <EncounterTablesHere env={data.env} worldId={worldId} campaignId={null} testIdPrefix="town-encounter" title={null} showRoll />
          </>
        ) : (
          <Typography data-testid="town-encounter-tables-empty" sx={{ fontSize: su(11.5), color: 'text.secondary', mt: spx(4) }}>
            The generator has no terrain tags for this town.
          </Typography>
        )}
      </Popover>
    </Box>
  );
}
