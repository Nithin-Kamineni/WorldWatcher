import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import CircularProgress from '@mui/material/CircularProgress';
import TablePagination from '@mui/material/TablePagination';
import FormControlLabel from '@mui/material/FormControlLabel';
import Switch from '@mui/material/Switch';
import AddIcon from '@mui/icons-material/Add';
import SearchIcon from '@mui/icons-material/Search';
import BadgeIcon from '@mui/icons-material/Badge';
import CasinoIcon from '@mui/icons-material/Casino';
import { CreaturesTable } from './CreaturesTable';
import { NpcFormDialog, type NpcRollPrefill } from './NpcFormDialog';
import { QuickNpcRollDialog } from './npc/QuickNpcRollDialog';
import { CreatureStatBlockDialog } from './CreatureStatBlockDialog';
import { ConfirmDeleteDialog } from './ConfirmDeleteDialog';
import { FilterBar } from './FilterBar';
import { FilterChipGroup } from './FilterChipGroup';
import { useCreatureStore } from '../../store/useCreatureStore';
import { useArticleStore } from '../../store/useArticleStore';
import { useNpcCardReturnStore } from '../../store/useNpcCardReturnStore';
import { buildLinkedArticle } from '../../types/article';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useNewParam } from '../../hooks/useNewParam';
import { useShellStore } from '../../store/useShellStore';
import { CREATURE_IMPORTANCE_OPTIONS, CREATURE_RELATION_OPTIONS, type Creature } from '../../types/creature';
import { su } from '../../theme/uiScale';
import { articlePath } from '../../routes/paths';

const RETURN_STATE_MAX_AGE_MS = 15 * 60 * 1000;

interface NpcsSectionProps {
  campaignId: string;
  /** Pre-fills the search box - the World manager's Overview sends a search hit here. */
  initialSearch?: string;
  /** World this NpcsSection is rendered under, if any - threaded into NpcFormDialog so it
   * can offer the "also create a world article" checkbox (issue 4c/4g). Omit when this
   * section is rendered without a world in scope. */
  worldId?: string;
  /** Opens this NPC's card on arrival. NPCs have no detail route - this section IS their
   * view - so a search hit, a history row or a saved view sends the id here instead of
   * filtering the list by name and leaving the DM to click again (OVW6). */
  initialOpenId?: string;
}

const PAGE_SIZE_OPTIONS = [25, 50, 100, 200];
const DEFAULT_PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 350;

function toggleInArray(arr: string[], value: string): string[] {
  return arr.includes(value) ? arr.filter((v) => v !== value) : [...arr, value];
}

export function NpcsSection({ campaignId, worldId, initialSearch, initialOpenId }: NpcsSectionProps) {
  const navigate = useNavigate();
  // Open when a search arrives pre-filled, so the filter narrowing the list is visible.
  const [filterOpen, setFilterOpen] = useState(Boolean(initialSearch));
  const [search, setSearch] = useState(initialSearch ?? '');
  const debouncedSearch = useDebouncedValue(search, SEARCH_DEBOUNCE_MS);

  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [allCampaigns, setAllCampaigns] = useState(false);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingCreature, setEditingCreature] = useState<Creature | undefined>(undefined);
  const [npcPrefill, setNpcPrefill] = useState<NpcRollPrefill | undefined>(undefined);
  const [quickRollOpen, setQuickRollOpen] = useState(false);
  const [viewingCreature, setViewingCreature] = useState<Creature | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Creature | null>(null);
  const [relationFilter, setRelationFilter] = useState<string[]>([]);
  const [importanceFilter, setImportanceFilter] = useState<string[]>([]);
  const [pendingReopenId, setPendingReopenId] = useState<string | null>(null);
  // Row click -> the shell's right-panel detail view (checklist F3.1).
  const selection = useShellStore((s) => s.selection);
  const select = useShellStore((s) => s.select);

  // "New NPC" from the top bar / palette (?folder=npcs&new=1).
  useNewParam(() => {
    setEditingCreature(undefined);
    setNpcPrefill(undefined);
    setDialogOpen(true);
  });

  const creatureBrowse = useCreatureStore((s) => s.creatureBrowse);
  const creatureBrowseLoading = useCreatureStore((s) => s.creatureBrowseLoading);
  const fetchCreatureBrowse = useCreatureStore((s) => s.fetchCreatureBrowse);
  const addCreatureToCampaign = useCreatureStore((s) => s.addCreatureToCampaign);
  const updateCreatureInCampaign = useCreatureStore((s) => s.updateCreatureInCampaign);
  const deleteCreatureFromCampaign = useCreatureStore((s) => s.deleteCreatureFromCampaign);
  const fetchCreatureById = useCreatureStore((s) => s.fetchCreatureById);

  // By id, not from the current page: the NPC may sit on any page of the list.
  useEffect(() => {
    if (!initialOpenId) return;
    let cancelled = false;
    void fetchCreatureById(initialOpenId).then((creature) => {
      if (!cancelled && creature) setViewingCreature(creature);
    });
    return () => {
      cancelled = true;
    };
  }, [initialOpenId, fetchCreatureById]);

  const scope = allCampaigns ? 'all' : 'own_or_global';

  const filterSignature = JSON.stringify({ scope, debouncedSearch, relationFilter, importanceFilter });
  useEffect(() => {
    setPage(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterSignature]);

  useEffect(() => {
    fetchCreatureBrowse({
      campaignId,
      category: 'npc',
      scope,
      page: page + 1,
      pageSize,
      search: debouncedSearch,
      relation: relationFilter,
      importance: importanceFilter,
    });
  }, [campaignId, scope, page, pageSize, debouncedSearch, relationFilter, importanceFilter, fetchCreatureBrowse]);

  const handleChangeRowsPerPage = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setPageSize(Number(e.target.value));
    setPage(0);
  };

  /** Restore the NPC card + filters the user was on before jumping to its article (see
   * CreatureStatBlockDialog's "view/add article" button) - a one-shot consume on mount, so a
   * normal (non-"back") visit to this folder never re-triggers it. */
  useEffect(() => {
    const pending = useNpcCardReturnStore.getState().pending;
    if (
      !pending ||
      pending.worldId !== worldId ||
      pending.campaignId !== campaignId ||
      Date.now() - pending.setAt > RETURN_STATE_MAX_AGE_MS
    ) {
      return;
    }
    useNpcCardReturnStore.getState().clearPending();
    setSearch(pending.search);
    setRelationFilter(pending.relationFilter);
    setImportanceFilter(pending.importanceFilter);
    setAllCampaigns(pending.allCampaigns);
    setPendingReopenId(pending.creatureId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const items = useMemo(() => creatureBrowse?.items ?? [], [creatureBrowse]);

  useEffect(() => {
    if (!pendingReopenId) return;
    const found = items.find((c) => c.id === pendingReopenId);
    if (found) {
      setViewingCreature(found);
      setPendingReopenId(null);
    }
  }, [pendingReopenId, items]);

  const total = creatureBrowse?.total ?? 0;
  const hasActiveFilters = relationFilter.length > 0 || importanceFilter.length > 0;
  const isFiltered = !!debouncedSearch || hasActiveFilters;

  return (
    <Box>
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 3 }}>
        <Typography variant="h5" component="h2">
          NPCs
        </Typography>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Tooltip title="This campaign's homebrew and the shared reference library are always shown. Turn this on to also include homebrew from every other campaign.">
            <FormControlLabel
              sx={{ mr: 0.5 }}
              control={<Switch size="small" checked={allCampaigns} onChange={(e) => setAllCampaigns(e.target.checked)} />}
              label={<Typography variant="body2">All campaigns</Typography>}
            />
          </Tooltip>
          <Tooltip title="Search & filter">
            <IconButton color={filterOpen ? 'primary' : 'default'} onClick={() => setFilterOpen((v) => !v)}>
              <SearchIcon />
            </IconButton>
          </Tooltip>
          <Button variant="outlined" startIcon={<CasinoIcon />} onClick={() => setQuickRollOpen(true)}>
            Quick NPC Roll
          </Button>
          <Button
            variant="contained"
            startIcon={<AddIcon />}
            onClick={() => {
              setEditingCreature(undefined);
              setNpcPrefill(undefined);
              setDialogOpen(true);
            }}
          >
            Add NPC
          </Button>
        </Stack>
      </Stack>

      {filterOpen && (
        <FilterBar
          search={search}
          onSearchChange={setSearch}
          searchPlaceholder="Search NPCs by name or traits…"
          hasActiveFilters={hasActiveFilters}
          onClearFilters={() => {
            setRelationFilter([]);
            setImportanceFilter([]);
          }}
        >
          <FilterChipGroup
            label="Relation"
            options={CREATURE_RELATION_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            selected={relationFilter}
            onToggle={(v) => setRelationFilter((prev) => toggleInArray(prev, v))}
          />
          <FilterChipGroup
            label="Importance"
            options={CREATURE_IMPORTANCE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            selected={importanceFilter}
            onToggle={(v) => setImportanceFilter((prev) => toggleInArray(prev, v))}
          />
        </FilterBar>
      )}

      {creatureBrowseLoading && items.length === 0 ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
          <CircularProgress />
        </Box>
      ) : total === 0 ? (
        <Box sx={{ textAlign: 'center', py: 8, px: 3, borderRadius: 4, border: '1px dashed', borderColor: 'divider' }}>
          <BadgeIcon sx={{ fontSize: su(56), mb: 1, color: 'text.disabled' }} />
          <Typography variant="h6" sx={{ mb: 0.5 }}>
            No NPCs yet
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {isFiltered ? 'Nothing matches your search/filters.' : 'Add one to get started.'}
          </Typography>
        </Box>
      ) : (
        <>
          <Box sx={{ opacity: creatureBrowseLoading ? 0.6 : 1, transition: 'opacity 0.15s' }}>
            <CreaturesTable
              creatures={items}
              category="npc"
              onView={(creature) => setViewingCreature(creature)}
              onEdit={(creature) => {
                setEditingCreature(creature);
                setNpcPrefill(undefined);
                setDialogOpen(true);
              }}
              onDelete={(creature) => setDeleteTarget(creature)}
              onUpdateCreature={(creature) => updateCreatureInCampaign(campaignId, creature)}
              selectedId={selection?.type === 'npc' ? selection.id : undefined}
              onSelect={(creature) => select({ type: 'npc', id: creature.id, campaignId })}
            />
          </Box>
          <TablePagination
            component="div"
            count={total}
            page={page}
            onPageChange={(_e, newPage) => setPage(newPage)}
            rowsPerPage={pageSize}
            onRowsPerPageChange={handleChangeRowsPerPage}
            rowsPerPageOptions={PAGE_SIZE_OPTIONS}
          />
        </>
      )}

      <NpcFormDialog
        open={dialogOpen}
        onClose={() => {
          setDialogOpen(false);
          setNpcPrefill(undefined);
        }}
        initialCreature={editingCreature}
        campaignId={campaignId}
        worldId={worldId}
        prefill={npcPrefill}
        onSubmit={(creature, articleOutcome) => {
          if (editingCreature) updateCreatureInCampaign(campaignId, creature);
          else addCreatureToCampaign(campaignId, creature);
          setDialogOpen(false);
          setEditingCreature(undefined);
          setNpcPrefill(undefined);
          if (worldId && articleOutcome) navigate(articlePath(worldId, articleOutcome.createdArticleId));
        }}
      />
      <QuickNpcRollDialog
        open={quickRollOpen}
        onClose={() => setQuickRollOpen(false)}
        campaignId={campaignId}
        onAddToNew={(prefill) => {
          setEditingCreature(undefined);
          setNpcPrefill(prefill);
          setQuickRollOpen(false);
          setDialogOpen(true);
        }}
        onAddToExisting={(creature, prefill) => {
          setEditingCreature(creature);
          setNpcPrefill(prefill);
          setQuickRollOpen(false);
          setDialogOpen(true);
        }}
      />
      <CreatureStatBlockDialog
        open={!!viewingCreature}
        creature={viewingCreature}
        worldId={worldId}
        onClose={() => setViewingCreature(null)}
        onViewArticle={(creature, articleId) => {
          if (!worldId) return;
          useNpcCardReturnStore.getState().setPending({
            worldId,
            campaignId,
            creatureId: creature.id,
            search,
            relationFilter,
            importanceFilter,
            allCampaigns,
            setAt: Date.now(),
          });
          navigate(articlePath(worldId, articleId, `?from=npcs&fromLabel=${encodeURIComponent('NPCs')}`));
        }}
        onAddArticle={(creature) => {
          if (!worldId) return;
          const article = buildLinkedArticle(worldId, 'npc', creature.id, creature.name);
          useArticleStore.getState().addArticle(article);
          useNpcCardReturnStore.getState().setPending({
            worldId,
            campaignId,
            creatureId: creature.id,
            search,
            relationFilter,
            importanceFilter,
            allCampaigns,
            setAt: Date.now(),
          });
          navigate(articlePath(worldId, article.id, `?from=npcs&fromLabel=${encodeURIComponent('NPCs')}`));
        }}
      />
      <ConfirmDeleteDialog
        open={!!deleteTarget}
        itemName={deleteTarget?.name ?? ''}
        itemType="NPC"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) deleteCreatureFromCampaign(campaignId, deleteTarget.id);
          setDeleteTarget(null);
        }}
      />
    </Box>
  );
}
