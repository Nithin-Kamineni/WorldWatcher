import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import InputBase from '@mui/material/InputBase';
import Box from '@mui/material/Box';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import ListSubheader from '@mui/material/ListSubheader';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import SearchIcon from '@mui/icons-material/Search';
import { useShellStore } from '../../store/useShellStore';
import { useWorldStore, getCampaignsForWorld } from '../../store/useWorldStore';
import { useCampaignStore } from '../../store/useCampaignStore';
import { useFactionStore, getFactionsForCampaign } from '../../store/useFactionStore';
import { useQuestStore } from '../../store/useQuestStore';
import { useCreatureStore, getCreaturesForCampaign } from '../../store/useCreatureStore';
import { useEncounterStore, getEncountersForCampaign } from '../../store/useEncounterStore';
import { useNoteStore, getNotesForCampaign } from '../../store/useNoteStore';
import { useNavMemoryStore } from '../../store/useNavMemoryStore';
import {
  usePaletteCommandStore,
  type PaletteEntityKind,
  type PaletteEntityRef,
} from '../../store/usePaletteCommandStore';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import * as creaturesApi from '../../api/resources/creatures';
import * as spellsApi from '../../api/resources/spells';
import * as itemsApi from '../../api/resources/items';
import * as conditionsApi from '../../api/resources/conditions';
import { apiCreatureToCreature, apiItemToMagicItem, apiSpellToSpell } from '../../api/adapters';
import type { ApiCondition } from '../../api/types';
import { CreatureStatBlockDialog } from '../dm/CreatureStatBlockDialog';
import { SpellDetailDialog } from '../dm/SpellDetailDialog';
import { MagicItemDetailDialog } from '../dm/MagicItemDetailDialog';
import { canvasSearchText, NOTE_DOC_TYPE_META } from '../../types/noteCanvas';
import { articleTemplate } from '../../types/article';
import { formatSpellLevel, type Spell } from '../../types/spell';
import { getMagicItemRarityOption, type MagicItem } from '../../types/magicItem';
import type { Creature } from '../../types/creature';
import type { Note } from '../../types/note';
import { orderGroups, rankPaletteEntries, topByName, wrapIndex } from './paletteSearch';
import { su } from '../../theme/uiScale';
import { campaignPath, mapPath, notePath, worldPath } from '../../routes/paths';
import { NEW_ENTITY_HOTKEY_LABEL, newEntityHotkey, type NewEntityHotkey } from '../../utils/hotkeys';

/** Where "New NPC / quest / faction" lands - the list page with `?new=1`, which opens its
 * create form (useNewParam). Shared by the palette rows and their Alt+Shift hotkeys. Null when
 * the scope it needs is missing: a quest belongs to a campaign. */
function newEntityPath(kind: NewEntityHotkey, worldId: string | undefined, campaignId: string | undefined): string | null {
  if (!worldId) return null;
  if (kind === 'npc') return worldPath(worldId, '/manager?folder=npcs&new=1');
  if (kind === 'faction') return worldPath(worldId, '/manager?folder=factions&new=1');
  return campaignId ? campaignPath(worldId, campaignId, '/notes?tab=quests&new=1') : null;
}

type PaletteGroup = 'This page' | 'Go to' | 'Jump to' | 'Compendium' | 'Actions';
/** Also the tie-break between groups with an equally good hit: a typed name is most often a
 * lookup, so the compendium beats the campaign's encounters named after the same monster. */
const GROUP_ORDER: readonly PaletteGroup[] = ['This page', 'Go to', 'Compendium', 'Jump to', 'Actions'];
/** Rows shown per group - the list is a launcher, not a browser. */
const GROUP_LIMIT = 20;
/** Compendium hits shown per catalog per query, out of REMOTE_FETCH re-ranked by name. */
const REMOTE_LIMIT = 8;
const REMOTE_FETCH = 40;
const REMOTE_DEBOUNCE_MS = 200;
/** How many entity hits get a page's entity action row ("Add Goblin to map"). */
const ENTITY_ACTION_LIMIT = 5;

interface PaletteEntry {
  id: string;
  group: PaletteGroup;
  label: string;
  sublabel?: string;
  keywords?: string[];
  /** Matched after the label - a note's text, so a search can find what is written IN a note
   * (or on a whiteboard sticky), not just its title. */
  searchText?: string;
  /** Set for an entity hit, so a page's `entityActions` can add a row for it. */
  entity?: PaletteEntityRef;
  onSelect: () => void;
  /** Right-click / Ctrl+Enter (a page's row: the editor's "Assign key…"). */
  secondary?: { label: string; onSelect: () => void };
}

/** What the palette is showing in a popup after you picked an entity - so a lookup from the
 * Play page (or anywhere) never leaves the page. */
type Preview =
  | { kind: 'creature'; creature: Creature }
  | { kind: 'spell'; spell: Spell }
  | { kind: 'item'; item: MagicItem }
  | { kind: 'condition'; condition: ApiCondition }
  | null;

interface RemoteHits {
  creatures: Creature[];
  spells: Spell[];
  items: MagicItem[];
}
const EMPTY_REMOTE: RemoteHits = { creatures: [], spells: [], items: [] };

/** A note's searchable text: the HTML body flattened for a text note, the canvas projection
 * for a whiteboard or content tree. */
function noteText(note: Note): string {
  if (note.docType !== 'text') return canvasSearchText(note.canvas);
  return note.body.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

function stripHtml(text: string): string {
  return text.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
}

interface CommandPaletteProps {
  worldId?: string;
  /** The campaign in effect - the URL's, or the world's remembered active campaign. */
  campaignId?: string;
}

export function CommandPalette({ worldId, campaignId }: CommandPaletteProps) {
  const navigate = useNavigate();
  const open = useShellStore((s) => s.paletteOpen);
  const setOpen = useShellStore((s) => s.setPaletteOpen);
  const setNewWorldOpen = useShellStore((s) => s.setNewWorldDialogOpen);
  const setNewCampaignOpen = useShellStore((s) => s.setNewCampaignDialogOpen);
  const setActiveCampaign = useNavMemoryStore((s) => s.setActiveCampaign);
  const lastArticleCategory = useNavMemoryStore((s) => s.lastArticleCategory);
  const pageRegistrations = usePaletteCommandStore((s) => s.bySource);

  const worlds = useWorldStore((s) => s.worlds);
  const fetchWorlds = useWorldStore((s) => s.fetchWorlds);
  const campaigns = useCampaignStore((s) => s.campaigns);
  const fetchCampaigns = useCampaignStore((s) => s.fetchCampaigns);

  const factionsByCampaignId = useFactionStore((s) => s.factionsByCampaignId);
  const fetchFactionsForCampaign = useFactionStore((s) => s.fetchFactionsForCampaign);
  const questsByCampaignId = useQuestStore((s) => s.questsByCampaignId);
  const fetchQuestsForCampaign = useQuestStore((s) => s.fetchQuestsForCampaign);
  const creaturesByCampaignId = useCreatureStore((s) => s.creaturesByCampaignId);
  const fetchCreaturesForCampaign = useCreatureStore((s) => s.fetchCreaturesForCampaign);
  const fetchCreatureById = useCreatureStore((s) => s.fetchCreatureById);
  const encountersByCampaignId = useEncounterStore((s) => s.encountersByCampaignId);
  const fetchEncountersForCampaign = useEncounterStore((s) => s.fetchEncountersForCampaign);
  const mapsByCampaignId = useCampaignStore((s) => s.mapsByCampaignId);
  const notes = useNoteStore((s) => s.notes);
  const ensureNotesSeeded = useNoteStore((s) => s.ensureSeeded);
  const fetchMapsForCampaign = useCampaignStore((s) => s.fetchMapsForCampaign);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [preview, setPreview] = useState<Preview>(null);
  const [conditions, setConditions] = useState<ApiCondition[]>([]);
  const [remote, setRemote] = useState<RemoteHits>(EMPTY_REMOTE);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const rowRefs = useRef(new Map<number, HTMLDivElement>());
  /** The row whose right-click menu is open. */
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; entry: PaletteEntry } | null>(null);

  // Global Ctrl/Cmd+K
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(true);
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [setOpen]);

  // Alt+Shift+N / Q / F: straight to the create form (CK4). Deferred a tick like the dice
  // hotkey, so a page that claims the chord (the map's rebindable shortcuts) wins.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const kind = newEntityHotkey(e);
      if (!kind) return;
      const path = newEntityPath(kind, worldId, campaignId);
      if (!path) return;
      window.setTimeout(() => {
        if (e.defaultPrevented) return;
        setOpen(false);
        navigate(path);
      }, 0);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [worldId, campaignId, navigate, setOpen]);

  useEffect(() => {
    if (!open) return;
    fetchWorlds();
    fetchCampaigns();
    if (campaignId) {
      fetchFactionsForCampaign(campaignId);
      fetchQuestsForCampaign(campaignId);
      fetchCreaturesForCampaign(campaignId);
      fetchEncountersForCampaign(campaignId);
      fetchMapsForCampaign(campaignId);
      void ensureNotesSeeded(campaignId);
    }
  }, [
    open,
    campaignId,
    fetchWorlds,
    fetchCampaigns,
    fetchFactionsForCampaign,
    fetchQuestsForCampaign,
    fetchCreaturesForCampaign,
    fetchEncountersForCampaign,
    fetchMapsForCampaign,
    ensureNotesSeeded,
  ]);

  // Conditions are a short fixed list (~15 rows), so they are fetched once and matched here.
  const conditionsLoaded = useRef(false);
  useEffect(() => {
    if (!open || conditionsLoaded.current) return;
    conditionsLoaded.current = true;
    conditionsApi
      .listConditions({ limit: 200 })
      // Several sources define the same condition (two "Prone" rows); show each name once.
      .then((page) => setConditions(page.items.filter((c, i, all) => all.findIndex((o) => o.name.toLowerCase() === c.name.toLowerCase()) === i)))
      .catch(() => {
        conditionsLoaded.current = false;
      });
  }, [open]);

  // The compendium is thousands of rows on the server, so it is searched there. A request id
  // drops any answer that arrives after a newer query.
  const debouncedQ = useDebouncedValue(query.trim(), REMOTE_DEBOUNCE_MS);
  const remoteRequestId = useRef(0);
  useEffect(() => {
    if (!open || debouncedQ.length < 2) {
      setRemote(EMPTY_REMOTE);
      setRemoteLoading(false);
      return;
    }
    const requestId = ++remoteRequestId.current;
    setRemoteLoading(true);
    const base = {
      ...(campaignId ? { campaign_id: campaignId, scope: 'own_or_global' } : {}),
      q: debouncedQ,
      limit: REMOTE_FETCH,
      offset: 0,
    };
    Promise.allSettled([
      creaturesApi.listCreatures({ ...base, category: 'monster' }),
      spellsApi.listSpells(base),
      itemsApi.listItems(base),
    ]).then(([c, s, i]) => {
      if (requestId !== remoteRequestId.current) return;
      setRemote({
        creatures: c.status === 'fulfilled' ? topByName(c.value.items.map(apiCreatureToCreature), debouncedQ, REMOTE_LIMIT) : [],
        spells: s.status === 'fulfilled' ? topByName(s.value.items.map(apiSpellToSpell), debouncedQ, REMOTE_LIMIT) : [],
        items: i.status === 'fulfilled' ? topByName(i.value.items.map(apiItemToMagicItem), debouncedQ, REMOTE_LIMIT) : [],
      });
      setRemoteLoading(false);
    });
  }, [open, debouncedQ, campaignId]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  // `palette.open {query}` (Phase 9): type the requested text in once, on open.
  const pendingQuery = useShellStore((s) => s.paletteQuery);
  useEffect(() => {
    if (!open || pendingQuery === null) return;
    setQuery(pendingQuery);
    useShellStore.setState({ paletteQuery: null });
  }, [open, pendingQuery]);

  const close = () => {
    setOpen(false);
    setQuery('');
  };

  const go = (path: string) => {
    close();
    navigate(path);
  };

  /** Opens a creature (monster or NPC) in the stat-block popup. List rows can lack actions,
   * so the full record is fetched (and cached by the store) first. */
  const showCreature = (id: string, fallback?: Creature) => {
    close();
    void fetchCreatureById(id).then((full) => {
      const creature = full ?? fallback;
      if (creature) setPreview({ kind: 'creature', creature });
    });
  };

  const entries = useMemo<PaletteEntry[]>(() => {
    const list: PaletteEntry[] = [];

    // ---- This page: commands the mounted page registered ----
    Object.entries(pageRegistrations).forEach(([source, reg]) =>
      (reg.commands ?? []).forEach((cmd) =>
        list.push({
          id: `page-${source}-${cmd.id}`,
          group: 'This page',
          label: cmd.label,
          sublabel: cmd.sublabel,
          keywords: cmd.keywords,
          onSelect: () => {
            close();
            cmd.onSelect();
          },
          secondary: cmd.secondary
            ? {
                label: cmd.secondary.label,
                onSelect: () => {
                  close();
                  cmd.secondary!.onSelect();
                },
              }
            : undefined,
        }),
      ),
    );

    // ---- Go to: static sitemap entries ----
    list.push({ id: 'go-dashboard', group: 'Go to', label: 'Dashboard', keywords: ['home'], onSelect: () => go('/dashboard') });

    if (worldId) {
      list.push({ id: 'go-home', group: 'Go to', label: 'World Home', onSelect: () => go(worldPath(worldId, '/home')) });
      list.push({ id: 'go-manager', group: 'Go to', label: 'World Manager', onSelect: () => go(worldPath(worldId, '/manager')) });
      list.push({ id: 'go-atlas', group: 'Go to', label: 'Atlas', sublabel: 'Coming soon', onSelect: () => go(worldPath(worldId, '/atlas')) });
      list.push({ id: 'go-timeline', group: 'Go to', label: 'Timeline', sublabel: 'Coming soon', onSelect: () => go(worldPath(worldId, '/timeline')) });
      list.push({ id: 'go-compendium', group: 'Go to', label: 'Compendium', onSelect: () => go(worldPath(worldId, '/compendium')) });
      list.push({ id: 'go-tools', group: 'Go to', label: 'Tools', sublabel: 'Coming soon', onSelect: () => go(worldPath(worldId, '/tools')) });
      list.push({ id: 'go-world-settings', group: 'Go to', label: 'World settings', onSelect: () => go(worldPath(worldId, '/settings')) });
    }

    if (worldId && campaignId) {
      list.push({ id: 'go-play', group: 'Go to', label: 'Play', keywords: ['run', 'session'], onSelect: () => go(campaignPath(worldId, campaignId, '/play')) });
      list.push({ id: 'go-notes-folders', group: 'Go to', label: 'Notes - Folders', onSelect: () => go(campaignPath(worldId, campaignId, '/notes?tab=folders')) });
      list.push({ id: 'go-notes-plots', group: 'Go to', label: 'Notes - Plots', onSelect: () => go(campaignPath(worldId, campaignId, '/notes?tab=plots')) });
      list.push({ id: 'go-notes-quests', group: 'Go to', label: 'Notes - Quests', onSelect: () => go(campaignPath(worldId, campaignId, '/notes?tab=quests')) });
      list.push({ id: 'go-tables', group: 'Go to', label: 'Random Tables', onSelect: () => go(campaignPath(worldId, campaignId, '/tables')) });
      list.push({ id: 'go-encounters', group: 'Go to', label: 'Encounters', onSelect: () => go(campaignPath(worldId, campaignId, '/encounters')) });
      list.push({ id: 'go-maps', group: 'Go to', label: 'Maps', onSelect: () => go(campaignPath(worldId, campaignId, '/maps')) });
      list.push({ id: 'go-characters', group: 'Go to', label: 'Players', onSelect: () => go(worldPath(worldId, '/manager?folder=characters')) });
      list.push({ id: 'go-bastions', group: 'Go to', label: 'Bastions', onSelect: () => go(worldPath(worldId, '/manager?folder=places-bastions')) });
      list.push({ id: 'go-campaign-settings', group: 'Go to', label: 'Campaign settings', onSelect: () => go(campaignPath(worldId, campaignId, '/settings')) });
    }

    // ---- Jump to: live data ----
    worlds.forEach((w) =>
      list.push({ id: `world-${w.id}`, group: 'Jump to', label: w.name, sublabel: 'World', onSelect: () => go(worldPath(w.id, '/home')) }),
    );
    if (worldId) {
      getCampaignsForWorld(campaigns, worldId).forEach((c) =>
        list.push({
          id: `campaign-${c.id}`,
          group: 'Jump to',
          label: c.name,
          sublabel: c.id === campaignId ? 'Campaign (active)' : 'Campaign - make active',
          onSelect: () => {
            setActiveCampaign(worldId, c.id);
            go(worldPath(worldId, '/home'));
          },
        }),
      );
    }
    if (worldId && campaignId) {
      getFactionsForCampaign(factionsByCampaignId, campaignId).forEach((f) =>
        list.push({
          id: `faction-${f.id}`,
          group: 'Jump to',
          label: f.name,
          sublabel: 'Faction',
          // Opens that faction's card, not just its list (CK1) - FactionsSection reads ?open=.
          onSelect: () => go(worldPath(worldId, `/manager?folder=factions&open=${f.id}`)),
        }),
      );
      (questsByCampaignId[campaignId] ?? []).forEach((q) =>
        list.push({
          id: `quest-${q.id}`,
          group: 'Jump to',
          label: q.name,
          sublabel: 'Quest',
          // Opens the quest itself (CK1) - QuestsSection reads ?open=.
          onSelect: () => go(campaignPath(worldId, campaignId, `/notes?tab=quests&open=${q.id}`)),
        }),
      );
      getCreaturesForCampaign(creaturesByCampaignId, campaignId)
        .filter((c) => c.category === 'npc')
        .forEach((c) =>
          list.push({
            id: `npc-${c.id}`,
            group: 'Jump to',
            label: c.name,
            sublabel: ['NPC', c.profession].filter(Boolean).join(' · '),
            keywords: ['npc'],
            entity: { kind: 'npc', id: c.id, name: c.name },
            // Opens the NPC in place, like a compendium hit, instead of the World manager
            // folder: from the Play page a lookup should never leave the page.
            onSelect: () => showCreature(c.id, c),
          }),
        );
      getNotesForCampaign(notes, campaignId).forEach((n) =>
        list.push({
          id: `note-${n.id}`,
          group: 'Jump to',
          label: n.name,
          sublabel: n.docType === 'text' ? 'Note' : NOTE_DOC_TYPE_META[n.docType].label,
          searchText: noteText(n),
          onSelect: () => go(notePath(worldId, campaignId, n.id)),
        }),
      );
      getEncountersForCampaign(encountersByCampaignId, campaignId).forEach((e) =>
        list.push({
          id: `encounter-${e.id}`,
          group: 'Jump to',
          label: e.name,
          sublabel: 'Encounter',
          // Deep-links to the row rather than the list: EncountersPage reads ?encounter= and
          // opens it, which is the whole point of picking one by name in the palette.
          onSelect: () => go(campaignPath(worldId, campaignId, `/encounters?encounter=${e.id}`)),
        }),
      );
      (mapsByCampaignId[campaignId] ?? []).forEach((m) =>
        list.push({
          id: `map-${m.id}`,
          group: 'Jump to',
          label: m.name,
          sublabel: 'Map',
          onSelect: () => go(mapPath(worldId, campaignId, m.id)),
        }),
      );
    }

    // ---- Compendium: opens in a popup, never leaves the page ----
    conditions.forEach((c) =>
      list.push({
        id: `condition-${c.id}`,
        group: 'Compendium',
        label: c.name,
        // 'condition', 'disease' or 'status' - the table holds all three.
        sublabel: c.condition_type ? c.condition_type.charAt(0).toUpperCase() + c.condition_type.slice(1) : 'Condition',
        keywords: ['condition', c.condition_type ?? ''].filter(Boolean),
        entity: { kind: 'condition', id: c.id, name: c.name },
        onSelect: () => {
          close();
          setPreview({ kind: 'condition', condition: c });
        },
      }),
    );
    remote.creatures.forEach((c) =>
      list.push({
        id: `creature-${c.id}`,
        group: 'Compendium',
        label: c.name,
        sublabel: ['Creature', c.cr ? `CR ${c.cr}` : '', [c.size, c.type].filter(Boolean).join(' ')].filter(Boolean).join(' · '),
        keywords: ['monster', 'creature'],
        entity: { kind: 'creature', id: c.id, name: c.name },
        onSelect: () => showCreature(c.id, c),
      }),
    );
    remote.spells.forEach((s) =>
      list.push({
        id: `spell-${s.id}`,
        group: 'Compendium',
        label: s.name,
        sublabel: ['Spell', formatSpellLevel(s.level), s.school].filter(Boolean).join(' · '),
        keywords: ['spell'],
        entity: { kind: 'spell', id: s.id, name: s.name },
        onSelect: () => {
          close();
          setPreview({ kind: 'spell', spell: s });
        },
      }),
    );
    remote.items.forEach((i) =>
      list.push({
        id: `item-${i.id}`,
        group: 'Compendium',
        label: i.name,
        sublabel: ['Magic item', getMagicItemRarityOption(i.rarity).label].join(' · '),
        keywords: ['item', 'magic item'],
        entity: { kind: 'item', id: i.id, name: i.name },
        onSelect: () => {
          close();
          setPreview({ kind: 'item', item: i });
        },
      }),
    );

    // ---- Actions ----
    list.push({ id: 'new-world', group: 'Actions', label: 'New world', onSelect: () => { close(); setNewWorldOpen(true); } });
    if (worldId) {
      list.push({ id: 'new-campaign', group: 'Actions', label: 'New campaign', onSelect: () => { close(); setNewCampaignOpen(true); } });
    }
    if (worldId && campaignId) {
      list.push({ id: 'new-session-prep', group: 'Actions', label: 'New session prep', onSelect: () => go(campaignPath(worldId, campaignId, '/notes?tab=folders&newSession=1')) });
      list.push({ id: 'new-quest', group: 'Actions', label: 'New quest', sublabel: NEW_ENTITY_HOTKEY_LABEL.quest, keywords: ['create'], onSelect: () => go(newEntityPath('quest', worldId, campaignId)!) });
      list.push({ id: 'new-encounter', group: 'Actions', label: 'New encounter', onSelect: () => go(campaignPath(worldId, campaignId, '/encounters?new=1')) });
      list.push({ id: 'new-map', group: 'Actions', label: 'New map', onSelect: () => go(campaignPath(worldId, campaignId, '/maps?new=1')) });
      list.push({ id: 'new-bastion', group: 'Actions', label: 'New bastion', onSelect: () => go(worldPath(worldId, '/manager?folder=places-bastions&new=1')) });
    }
    if (worldId) {
      list.push({ id: 'new-npc', group: 'Actions', label: 'New NPC', sublabel: NEW_ENTITY_HOTKEY_LABEL.npc, keywords: ['create'], onSelect: () => go(newEntityPath('npc', worldId, campaignId)!) });
      list.push({ id: 'new-faction', group: 'Actions', label: 'New faction', sublabel: NEW_ENTITY_HOTKEY_LABEL.faction, keywords: ['create'], onSelect: () => go(newEntityPath('faction', worldId, campaignId)!) });
      // The article page starts on the last template used; "choose type" forces the picker.
      list.push({
        id: 'new-article',
        group: 'Actions',
        label: 'New article',
        sublabel: lastArticleCategory ? articleTemplate(lastArticleCategory).label : undefined,
        keywords: ['create', 'entry'],
        onSelect: () => go(worldPath(worldId, '/manager/entry/new')),
      });
      if (lastArticleCategory) {
        list.push({
          id: 'new-article-pick',
          group: 'Actions',
          label: 'New article - choose type',
          keywords: ['create', 'entry'],
          onSelect: () => go(worldPath(worldId, '/manager/entry/new?pick=1')),
        });
      }
    }

    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    worldId,
    campaignId,
    worlds,
    campaigns,
    factionsByCampaignId,
    questsByCampaignId,
    creaturesByCampaignId,
    encountersByCampaignId,
    mapsByCampaignId,
    notes,
    conditions,
    remote,
    pageRegistrations,
    lastArticleCategory,
  ]);

  /** Every visible row, in display order: groups sorted by their best hit, each capped. This
   * flat order is what the arrow keys walk and what Enter picks from. */
  const { sections, flat } = useMemo(() => {
    const hasQuery = query.trim().length > 0;
    // The compendium is a lookup, not a menu: it only shows once something is typed.
    const candidates = hasQuery ? entries : entries.filter((e) => e.group !== 'Compendium');
    const ranked = rankPaletteEntries(candidates, query).map((r) => ({
      entry: r.snippet ? { ...r.entry, sublabel: `${r.entry.sublabel ? `${r.entry.sublabel} - ` : ''}${r.snippet}` } : r.entry,
      rank: r.rank,
      group: r.entry.group,
    }));

    // A page's entity actions ("Add Goblin to map") ride along with the top entity hits.
    if (hasQuery) {
      const actions = Object.entries(pageRegistrations).flatMap(([source, reg]) => (reg.entityActions ? [[source, reg.entityActions] as const] : []));
      if (actions.length > 0) {
        const extra: typeof ranked = [];
        ranked
          .filter((r) => r.entry.entity)
          .slice(0, ENTITY_ACTION_LIMIT)
          .forEach((r) => {
            const entity = r.entry.entity!;
            for (const [source, byKind] of actions) {
              const cmd = byKind[entity.kind as PaletteEntityKind]?.(entity);
              if (!cmd) continue;
              extra.push({
                rank: r.rank,
                group: 'This page',
                entry: {
                  id: `page-${source}-${cmd.id}`,
                  group: 'This page',
                  label: cmd.label,
                  sublabel: cmd.sublabel,
                  onSelect: () => {
                    close();
                    cmd.onSelect();
                  },
                },
              });
            }
          });
        ranked.push(...extra);
      }
    }

    const groups = orderGroups(ranked, GROUP_ORDER, hasQuery);
    const out: { group: PaletteGroup; rows: { entry: PaletteEntry; index: number }[] }[] = [];
    const flatList: PaletteEntry[] = [];
    for (const group of groups) {
      const rows = ranked
        .filter((r) => r.group === group)
        .slice(0, GROUP_LIMIT)
        .map((r) => {
          flatList.push(r.entry);
          return { entry: r.entry, index: flatList.length - 1 };
        });
      out.push({ group, rows });
    }
    return { sections: out, flat: flatList };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, query, pageRegistrations]);

  useEffect(() => {
    rowRefs.current.get(activeIndex)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const onInputKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => wrapIndex(i, e.key === 'ArrowDown' ? 1 : -1, flat.length));
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      // Ctrl+Enter: the row's second action (Plan/11 UI6 "Assign key…"), when it has one.
      e.preventDefault();
      flat[activeIndex]?.secondary?.onSelect();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      flat[activeIndex]?.onSelect();
    }
  };

  const searchingCompendium = remoteLoading && query.trim().length >= 2;

  return (
    <>
      <Dialog open={open} onClose={close} maxWidth="sm" fullWidth slotProps={{ paper: { sx: { borderRadius: 3 } } }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2, py: 1.5, borderBottom: 1, borderColor: 'divider' }}>
          <SearchIcon color="disabled" />
          <InputBase
            autoFocus
            fullWidth
            placeholder="Search, jump to, or look up anything…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
            inputProps={{
              role: 'combobox',
              'aria-expanded': true,
              'aria-controls': 'command-palette-list',
              'aria-activedescendant': flat[activeIndex] ? `palette-row-${activeIndex}` : undefined,
            }}
          />
        </Box>
        <Box id="command-palette-list" role="listbox" sx={{ maxHeight: su(420), overflowY: 'auto' }}>
          {flat.length === 0 && (
            <Typography variant="body2" color="text.secondary" sx={{ p: 3, textAlign: 'center' }}>
              {searchingCompendium ? 'Searching the compendium…' : 'No matches.'}
            </Typography>
          )}
          {sections.map(({ group, rows }) => (
            <List key={group} dense subheader={<ListSubheader disableSticky>{group}</ListSubheader>}>
              {rows.map(({ entry, index }) => (
                <ListItemButton
                  key={entry.id}
                  id={`palette-row-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  selected={index === activeIndex}
                  ref={(el: HTMLDivElement | null) => {
                    if (el) rowRefs.current.set(index, el);
                    else rowRefs.current.delete(index);
                  }}
                  onMouseMove={() => {
                    if (index !== activeIndex) setActiveIndex(index);
                  }}
                  onClick={entry.onSelect}
                  onContextMenu={(e) => {
                    if (!entry.secondary) return;
                    e.preventDefault();
                    setActiveIndex(index);
                    setRowMenu({ x: e.clientX, y: e.clientY, entry });
                  }}
                  data-has-secondary={entry.secondary ? 'true' : undefined}
                >
                  <ListItemText primary={entry.label} secondary={entry.sublabel} />
                </ListItemButton>
              ))}
            </List>
          ))}
          {searchingCompendium && flat.length > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 2, pb: 1 }}>
              Searching the compendium…
            </Typography>
          )}
        </Box>
        <Box sx={{ px: 2, py: 0.75, borderTop: 1, borderColor: 'divider' }}>
          <Typography variant="caption" color="text.secondary">
            ↑↓ to move · Enter to open{flat[activeIndex]?.secondary ? ` · Ctrl+Enter or right-click: ${flat[activeIndex]!.secondary!.label}` : ''} · Esc to close
          </Typography>
        </Box>
        <Menu
          open={!!rowMenu}
          onClose={() => setRowMenu(null)}
          anchorReference="anchorPosition"
          anchorPosition={rowMenu ? { top: rowMenu.y, left: rowMenu.x } : undefined}
          data-testid="palette-row-menu"
        >
          <MenuItem
            dense
            data-testid="palette-row-secondary"
            onClick={() => {
              const entry = rowMenu?.entry;
              setRowMenu(null);
              entry?.secondary?.onSelect();
            }}
          >
            {rowMenu?.entry.secondary?.label}
          </MenuItem>
        </Menu>
      </Dialog>

      <CreatureStatBlockDialog
        open={preview?.kind === 'creature'}
        creature={preview?.kind === 'creature' ? preview.creature : null}
        worldId={worldId}
        onClose={() => setPreview(null)}
      />
      <SpellDetailDialog
        open={preview?.kind === 'spell'}
        spell={preview?.kind === 'spell' ? preview.spell : null}
        onClose={() => setPreview(null)}
      />
      <MagicItemDetailDialog
        open={preview?.kind === 'item'}
        item={preview?.kind === 'item' ? preview.item : null}
        onClose={() => setPreview(null)}
      />
      <Dialog open={preview?.kind === 'condition'} onClose={() => setPreview(null)} maxWidth="sm" fullWidth>
        {preview?.kind === 'condition' && (
          <>
            <DialogTitle sx={{ fontWeight: 700 }}>{preview.condition.name}</DialogTitle>
            <DialogContent>
              <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
                {preview.condition.description ? stripHtml(preview.condition.description) : 'No description.'}
              </Typography>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setPreview(null)}>Close</Button>
            </DialogActions>
          </>
        )}
      </Dialog>
    </>
  );
}
