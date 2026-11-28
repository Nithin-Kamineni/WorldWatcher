import { useEffect, type ReactNode } from 'react';
import Popper from '@mui/material/Popper';
import Paper from '@mui/material/Paper';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import ClickAwayListener from '@mui/material/ClickAwayListener';
import CloseIcon from '@mui/icons-material/Close';
import PushPinIcon from '@mui/icons-material/PushPin';
import type { EntityRefType } from '../../utils/bbcode';
import { useCreatureStore, getCreaturesForCampaign } from '../../store/useCreatureStore';
import { useSpellStore, getSpellsForCampaign } from '../../store/useSpellStore';
import { useEncounterStore, getEncountersForCampaign } from '../../store/useEncounterStore';
import { useFactionStore, getFactionsForCampaign } from '../../store/useFactionStore';
import { useArticleStore, getArticleById } from '../../store/useArticleStore';
import { useCampaignStore, getMapsForCampaign } from '../../store/useCampaignStore';
import { useConditionStore } from '../../store/useConditionStore';
import { CreatureExpandedDetails } from '../dm/CreatureExpandedDetails';
import { formatSpellLevel } from '../../types/spell';
import { thinScrollbarSx } from '../../theme/scrollbarSx';
import { su } from '../../theme/uiScale';

export interface HoverCardTarget {
  el: HTMLElement;
  type: EntityRefType;
  id: string;
  /** Clicked: stays open until closed, clicked away from or Escape. Hovered: follows the pointer. */
  pinned: boolean;
}

export interface HoverCardAction {
  label: string;
  onClick: () => void;
}

interface EntityHoverCardProps {
  target: HoverCardTarget | null;
  campaignId: string;
  actions: HoverCardAction[];
  onClose: () => void;
  onPin: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}

const TYPE_LABELS: Record<EntityRefType, string> = {
  npc: 'NPC',
  creature: 'Creature',
  spell: 'Spell',
  encounter: 'Encounter',
  place: 'Place',
  faction: 'Faction',
  situational_table: 'Random table',
  map: 'Map',
  condition: 'Condition',
};

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

function RulesText({ children }: { children: string }) {
  return (
    <Typography variant="body2" sx={{ whiteSpace: 'pre-line', lineHeight: 1.5 }}>
      {children}
    </Typography>
  );
}

/** What a mention's hover card shows: enough to answer the question without opening anything
 * - a creature's numbers, a spell's or condition's full rules text, a faction's description.
 * Reads the same stores the dialogs do, and fetches a creature/spell by id when it is not
 * cached (a compendium entry mentioned from a note the DM has not browsed to yet). */
function CardBody({ type, id, campaignId }: { type: EntityRefType; id: string; campaignId: string }): ReactNode {
  const creaturesByCampaignId = useCreatureStore((s) => s.creaturesByCampaignId);
  const creaturesById = useCreatureStore((s) => s.creaturesById);
  const fetchCreatureById = useCreatureStore((s) => s.fetchCreatureById);
  const spellsByCampaignId = useSpellStore((s) => s.spellsByCampaignId);
  const spellsById = useSpellStore((s) => s.spellsById);
  const fetchSpellById = useSpellStore((s) => s.fetchSpellById);
  const encountersByCampaignId = useEncounterStore((s) => s.encountersByCampaignId);
  const factionsByCampaignId = useFactionStore((s) => s.factionsByCampaignId);
  const articles = useArticleStore((s) => s.articles);
  const mapsByCampaignId = useCampaignStore((s) => s.mapsByCampaignId);
  const conditionsById = useConditionStore((s) => s.byId);
  const fetchConditions = useConditionStore((s) => s.fetchConditions);

  const creature =
    type === 'npc' || type === 'creature'
      ? (getCreaturesForCampaign(creaturesByCampaignId, campaignId).find((c) => c.id === id) ?? creaturesById[id])
      : undefined;
  const spell = type === 'spell' ? (getSpellsForCampaign(spellsByCampaignId, campaignId).find((s) => s.id === id) ?? spellsById[id]) : undefined;

  useEffect(() => {
    if ((type === 'npc' || type === 'creature') && !creature) void fetchCreatureById(id);
    if (type === 'spell' && !spell) void fetchSpellById(id);
    if (type === 'condition') void fetchConditions();
  }, [type, id, creature, spell, fetchCreatureById, fetchSpellById, fetchConditions]);

  switch (type) {
    case 'npc':
    case 'creature':
      if (!creature) return <Typography variant="body2" color="text.secondary">Loading…</Typography>;
      return (
        <>
          <Typography variant="caption" color="text.secondary">
            {[creature.size, creature.type, creature.alignment].filter(Boolean).join(' · ')}
          </Typography>
          <Box sx={{ mt: 1 }}>
            <CreatureExpandedDetails creature={creature} />
          </Box>
        </>
      );
    case 'spell':
      if (!spell) return <Typography variant="body2" color="text.secondary">Loading…</Typography>;
      return (
        <>
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.75 }}>
            {formatSpellLevel(spell.level)} · {spell.school} · {spell.castingTime}
            <br />
            Range {spell.range} · {spell.components} · {spell.duration}
          </Typography>
          <RulesText>{spell.description || 'No description.'}</RulesText>
        </>
      );
    case 'condition': {
      const condition = conditionsById[id];
      if (!condition) return <Typography variant="body2" color="text.secondary">Loading…</Typography>;
      return <RulesText>{condition.description || 'No rules text.'}</RulesText>;
    }
    case 'faction': {
      const faction = getFactionsForCampaign(factionsByCampaignId, campaignId).find((f) => f.id === id);
      return <RulesText>{faction?.description || 'No description.'}</RulesText>;
    }
    case 'encounter': {
      const encounter = getEncountersForCampaign(encountersByCampaignId, campaignId).find((e) => e.id === id);
      return <RulesText>{encounter?.description || 'No description.'}</RulesText>;
    }
    case 'place': {
      const article = getArticleById(articles, id);
      const text = article ? stripHtml(article.body) : '';
      return <RulesText>{text ? (text.length > 600 ? `${text.slice(0, 600)}…` : text) : 'No description.'}</RulesText>;
    }
    case 'map': {
      const map = getMapsForCampaign(mapsByCampaignId, campaignId).find((m) => m.id === id);
      return <RulesText>{map?.description || 'Open it to see the map.'}</RulesText>;
    }
    default:
      return null;
  }
}

/** The card an @-mention shows on hover (report.md section 3: the information popup was a
 * click, a 250 ms wait, and a whole pane taken over). Hovering opens it, moving onto it keeps
 * it, clicking the mention pins it; its buttons are where the old click destinations went. */
export function EntityHoverCard({ target, campaignId, actions, onClose, onPin, onPointerEnter, onPointerLeave }: EntityHoverCardProps) {
  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, onClose]);

  const open = !!target && target.el.isConnected;
  const card = (
    <Paper
      elevation={8}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
      sx={{ width: su(340), maxWidth: 'calc(100vw - 32px)', borderRadius: 2, overflow: 'hidden', border: 1, borderColor: target?.pinned ? 'primary.main' : 'divider' }}
    >
      {target && (
        <>
          <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, px: 1.5, pt: 1 }}>
            <Box sx={{ flexGrow: 1, minWidth: 0 }}>
              <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.4 }}>
                {TYPE_LABELS[target.type]}
              </Typography>
              <Typography variant="subtitle2" noWrap sx={{ fontWeight: 700 }}>
                {target.el.textContent}
              </Typography>
            </Box>
            {target.pinned ? (
              <Tooltip title="Close (Esc)">
                <IconButton size="small" aria-label="Close" onClick={onClose}>
                  <CloseIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            ) : (
              <Tooltip title="Pin (or click the mention)">
                <IconButton size="small" aria-label="Pin this card" onClick={onPin}>
                  <PushPinIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
          </Stack>
          <Box sx={{ px: 1.5, py: 1, maxHeight: su(360), overflowY: 'auto', ...thinScrollbarSx }}>
            <CardBody type={target.type} id={target.id} campaignId={campaignId} />
          </Box>
          {actions.length > 0 && (
            <Stack direction="row" sx={{ gap: 0.5, px: 1, pb: 1, justifyContent: 'flex-end' }}>
              {actions.map((a) => (
                <Button key={a.label} size="small" onClick={a.onClick}>
                  {a.label}
                </Button>
              ))}
            </Stack>
          )}
        </>
      )}
    </Paper>
  );

  return (
    <Popper
      open={open}
      anchorEl={target?.el ?? null}
      placement="bottom-start"
      sx={{ zIndex: (theme) => theme.zIndex.tooltip }}
      modifiers={[{ name: 'flip', enabled: true }, { name: 'preventOverflow', options: { padding: 8 } }]}
    >
      {target?.pinned ? (
        <ClickAwayListener
          onClickAway={(e) => {
            // A click on the mention itself is the mention's business (it re-pins), not "away".
            if (target.el.contains(e.target as Node)) return;
            onClose();
          }}
        >
          {card}
        </ClickAwayListener>
      ) : (
        card
      )}
    </Popper>
  );
}
