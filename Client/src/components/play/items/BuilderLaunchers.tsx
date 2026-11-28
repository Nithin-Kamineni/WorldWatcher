import { useCallback, useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Paper from '@mui/material/Paper';
import Snackbar from '@mui/material/Snackbar';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import CasinoIcon from '@mui/icons-material/Casino';
import FlagOutlinedIcon from '@mui/icons-material/FlagOutlined';
import MapOutlinedIcon from '@mui/icons-material/MapOutlined';
import PersonAddAlt1Icon from '@mui/icons-material/PersonAddAlt1';
import ShieldIcon from '@mui/icons-material/Shield';
import StorefrontIcon from '@mui/icons-material/Storefront';
import { QuickNpcRollDialog } from '../../dm/npc/QuickNpcRollDialog';
import { NpcFormDialog, type NpcRollPrefill } from '../../dm/NpcFormDialog';
import { PlaceBuilderDialog } from '../../world/PlaceBuilderDialog';
import { EncounterBuilderDialog } from '../../dm/encounter/EncounterBuilderDialog';
import { QuickRollPreviewDialog } from '../../dm/randomTables/QuickRollPreviewDialog';
import { findTableByName, loadGeneratorComponents } from '../../dm/randomTables/generatorSlots';
import type { QuickRollSlot } from '../../dm/randomTables/quickRoll';
import { NPC_GENERATOR_SLUGS, npcCreatureFromPrefill, npcPrefillFromEntries, npcSlotMeta } from '../../dm/npc/npcPrefill';
import { PLOT_HOOK_SLOTS, plotHookToQuest, plotHookTitle } from '../../dm/hook/plotHook';
import { ShopBuilderDialog } from '../../dm/shop/ShopBuilderDialog';
import { PLACE_PRESETS, buildPlaceArticle, getPlacePreset, placeSlotLabel, type PlacePreset } from '../../world/placeArticle';
import { useArticleStore } from '../../../store/useArticleStore';
import { useCreatureStore } from '../../../store/useCreatureStore';
import { useEncounterStore } from '../../../store/useEncounterStore';
import { useEncounterDifficultySettingsStore } from '../../../store/useEncounterDifficultySettingsStore';
import { useQuestStore } from '../../../store/useQuestStore';
import { usePlayItemsStore, compositeId } from '../../../store/usePlayItemsStore';
import type { ItemsSurface } from '../layout/playLayoutTrees';
import type { Creature } from '../../../types/creature';
import { su } from '../../../theme/uiScale';

/** Quick access to the generators from inside the Play page's Items sub-windows.
 *
 * Every card's dice button opens a one-screen preview with every table already rolled
 * (QuickRollPreviewDialog / the encounter builder's quick mode): edit inline, reroll a line,
 * Save. That is two clicks for a random NPC, place, tavern, shop, encounter or plot hook. The
 * step-by-step wizards are still one click further away ("Customise tables..." / "Step by
 * step...") for when the DM wants to steer which tables roll. Each launcher owns its dialog
 * chain, so a sub-window only drops the component in. */

interface BuilderLaunchCardProps {
  icon: ReactNode;
  title: string;
  description: string;
  badge?: string;
  buttonLabel: string;
  onLaunch: () => void;
  /** Under the description - one-click presets. */
  chips?: ReactNode;
}

/** Compact sibling of the browse view's full-width builder banner - same visual language
 * (primary-tinted gradient, icon tile, action button) sized for a narrow Play pane. */
function BuilderLaunchCard({ icon, title, description, badge, buttonLabel, onLaunch, chips }: BuilderLaunchCardProps) {
  return (
    <Paper
      variant="outlined"
      onClick={onLaunch}
      sx={{
        p: 1.25,
        mb: 1,
        borderRadius: 2,
        cursor: 'pointer',
        borderColor: 'primary.main',
        background: (theme) => `linear-gradient(135deg, ${theme.palette.primary.main}1f, ${theme.palette.background.paper} 70%)`,
        transition: '150ms',
        '&:hover': { boxShadow: 3, transform: 'translateY(-1px)' },
      }}
    >
      <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center' }}>
        <Box
          sx={{
            width: su(34),
            height: su(34),
            borderRadius: 2,
            bgcolor: 'primary.main',
            color: 'primary.contrastText',
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0,
            '& .MuiSvgIcon-root': { fontSize: su(20) },
          }}
        >
          {icon}
        </Box>
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
            <Typography variant="body2" sx={{ fontWeight: 800 }} noWrap>
              {title}
            </Typography>
            {badge && <Chip size="small" color="primary" label={badge} sx={{ height: su(17), fontSize: su(10), flexShrink: 0 }} />}
          </Stack>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
            {description}
          </Typography>
          {chips && (
            <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.5 }} onClick={(event) => event.stopPropagation()}>
              {chips}
            </Stack>
          )}
        </Box>
        <Button
          size="small"
          variant="contained"
          startIcon={<CasinoIcon sx={{ fontSize: su(16) }} />}
          onClick={(event) => {
            event.stopPropagation();
            onLaunch();
          }}
          sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
        >
          {buttonLabel}
        </Button>
      </Stack>
    </Paper>
  );
}

/** A small "saved" confirmation shared by the launchers. */
function useSavedSnackbar() {
  const [message, setMessage] = useState<string | null>(null);
  const node = <Snackbar open={!!message} autoHideDuration={3000} onClose={() => setMessage(null)} message={message ?? ''} />;
  return { show: setMessage, node };
}

/** NPC Builder - the dice roll every NPC table at once into an editable preview; Save creates
 * the NPC (and opens it in Stats when there is an Items window to open it in). "Full form..."
 * hands the rolls to the NPC form, "Customise tables..." opens the step-by-step wizard. */
export function NpcBuilderLauncher({ worldId, campaignId, slot }: { worldId: string; campaignId: string; slot?: ItemsSurface }) {
  const addCreatureToCampaign = useCreatureStore((s) => s.addCreatureToCampaign);
  const updateCreatureInCampaign = useCreatureStore((s) => s.updateCreatureInCampaign);
  const focusItemInTab = usePlayItemsStore((s) => s.focusItemInTab);
  const [quickOpen, setQuickOpen] = useState(false);
  const [rollOpen, setRollOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [prefill, setPrefill] = useState<NpcRollPrefill | undefined>();
  const [editing, setEditing] = useState<Creature | undefined>();
  const saved = useSavedSnackbar();

  const closeForm = () => {
    setFormOpen(false);
    setPrefill(undefined);
    setEditing(undefined);
  };

  const loadSlots = useCallback(async (): Promise<QuickRollSlot[] | null> => {
    const components = await loadGeneratorComponents(NPC_GENERATOR_SLUGS, 'NPC', campaignId);
    return components?.map((component) => ({ key: component.outputSlot, label: npcSlotMeta(component.outputSlot).label, tableId: component.tableId })) ?? null;
  }, [campaignId]);

  const prefillFrom = (values: Record<string, string>, slots: QuickRollSlot[]) =>
    npcPrefillFromEntries(slots.map((s) => ({ meta: npcSlotMeta(s.key), value: values[s.key] ?? '' })));

  const created = (creature: Creature) => {
    addCreatureToCampaign(campaignId, creature);
    if (slot) focusItemInTab(campaignId, slot, 'stats', compositeId('creature', creature.id));
    saved.show(`Saved ${creature.name}`);
  };

  return (
    <>
      <BuilderLaunchCard
        icon={<PersonAddAlt1Icon />}
        title="NPC Builder"
        description="Roll a name, look, job, motive and secret into one NPC."
        badge="Multi-table"
        buttonLabel="Roll"
        onLaunch={() => setQuickOpen(true)}
      />
      <QuickRollPreviewDialog
        open={quickOpen}
        onClose={() => setQuickOpen(false)}
        title="Random NPC"
        subtitle="Every NPC table is rolled - edit any line, then save."
        icon={<PersonAddAlt1Icon />}
        loadKey="npc"
        loadSlots={loadSlots}
        unavailableMessage="The NPC Builder generator is not available yet. Run the NPC generator seed, then reopen this dialog."
        saveLabel="Save NPC"
        saveIcon={<PersonAddAlt1Icon />}
        onSave={(values, slots) => {
          created(npcCreatureFromPrefill(prefillFrom(values, slots)));
          setQuickOpen(false);
        }}
        extraActions={(values, slots) => (
          <>
            <Button color="inherit" onClick={() => { setQuickOpen(false); setRollOpen(true); }}>Customise tables…</Button>
            <Button color="inherit" onClick={() => { setEditing(undefined); setPrefill(prefillFrom(values, slots)); setQuickOpen(false); setFormOpen(true); }}>Full form…</Button>
          </>
        )}
      />
      <QuickNpcRollDialog
        open={rollOpen}
        onClose={() => setRollOpen(false)}
        campaignId={campaignId}
        onAddToNew={(rolled) => {
          setEditing(undefined);
          setPrefill(rolled);
          setRollOpen(false);
          setFormOpen(true);
        }}
        onAddToExisting={(creature, rolled) => {
          setEditing(creature);
          setPrefill(rolled);
          setRollOpen(false);
          setFormOpen(true);
        }}
      />
      <NpcFormDialog
        open={formOpen}
        onClose={closeForm}
        campaignId={campaignId}
        worldId={worldId}
        initialCreature={editing}
        prefill={prefill}
        onSubmit={(creature) => {
          if (editing) updateCreatureInCampaign(campaignId, creature);
          else created(creature);
          closeForm();
        }}
      />
      {saved.node}
    </>
  );
}

/** Place Builder - the dice (or a preset chip: Settlement, Tavern, Dungeon, ...) roll the whole
 * place into an editable preview; Create saves it as a structured world article, which lands
 * in the Places sub-window. A preset is a place type with some values pinned (placeArticle.ts),
 * so the Tavern is the Building tables with the type already "Tavern". */
export function PlaceBuilderLauncher({ worldId, campaignId, slot }: { worldId: string; campaignId: string; slot: ItemsSurface }) {
  const [preset, setPreset] = useState<PlacePreset>(PLACE_PRESETS[0]);
  const [quickOpen, setQuickOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const openPreset = (next: PlacePreset) => { setPreset(next); setQuickOpen(true); };
  const focusItem = usePlayItemsStore((s) => s.focusItem);
  const addArticle = useArticleStore((s) => s.addArticle);

  const loadSlots = useCallback(async (): Promise<QuickRollSlot[] | null> => {
    const components = await loadGeneratorComponents([`${preset.placeType}-builder`], 'Builder', campaignId);
    if (!components) return null;
    return components.map((component) => {
      const fixed = preset.fixed?.[component.outputSlot];
      return fixed !== undefined
        ? { key: component.outputSlot, label: placeSlotLabel(component.outputSlot), fixed }
        : { key: component.outputSlot, label: placeSlotLabel(component.outputSlot), tableId: component.tableId };
    });
  }, [preset, campaignId]);

  return (
    <>
      <BuilderLaunchCard
        icon={<MapOutlinedIcon />}
        title="Place Builder"
        description="Roll a settlement, tavern, building, dungeon or country."
        badge="Multi-table"
        buttonLabel="Roll"
        onLaunch={() => openPreset(PLACE_PRESETS[0])}
        chips={PLACE_PRESETS.slice(1, 4).map((p) => (
          <Chip key={p.id} size="small" variant="outlined" clickable label={p.label} onClick={() => openPreset(p)} sx={{ height: su(20), fontSize: su(11) }} />
        ))}
      />
      <QuickRollPreviewDialog
        open={quickOpen}
        onClose={() => setQuickOpen(false)}
        title={`Random ${preset.label.toLowerCase()}`}
        subtitle="Every table is rolled - edit any line, then create the article."
        icon={<MapOutlinedIcon />}
        loadKey={preset.id}
        loadSlots={loadSlots}
        header={
          <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', mb: 1.5 }}>
            {PLACE_PRESETS.map((p) => (
              <Chip key={p.id} size="small" clickable label={p.label} color={p.id === preset.id ? 'primary' : 'default'} variant={p.id === preset.id ? 'filled' : 'outlined'} onClick={() => setPreset(getPlacePreset(p.id))} />
            ))}
          </Stack>
        }
        unavailableMessage={`The ${preset.placeType} builder is not installed. Run the place-builder seed script, then reopen this dialog.`}
        saveLabel={`Create ${preset.label.toLowerCase()}`}
        saveIcon={<AutoAwesomeIcon />}
        canSave={(values) => !!values.name?.trim()}
        onSave={(values, slots) => {
          const article = buildPlaceArticle({ worldId, placeType: preset.placeType, results: values, slotOrder: slots.map((s) => s.key), tags: preset.tags });
          addArticle(article);
          focusItem(campaignId, slot, 'places', article.id);
          setQuickOpen(false);
        }}
        extraActions={() => (
          <Button color="inherit" onClick={() => { setQuickOpen(false); setWizardOpen(true); }}>Step by step…</Button>
        )}
      />
      <PlaceBuilderDialog
        open={wizardOpen}
        worldId={worldId}
        campaignId={campaignId}
        initialType={preset.placeType}
        onClose={() => setWizardOpen(false)}
        onCreated={(article) => {
          focusItem(campaignId, slot, 'places', article.id);
          setWizardOpen(false);
        }}
      />
    </>
  );
}

/** Shop Builder - a Places article plus a shelf of compendium items (stored as references). */
export function ShopBuilderLauncher({ worldId, campaignId, slot }: { worldId: string; campaignId: string; slot: ItemsSurface }) {
  const [open, setOpen] = useState(false);
  const focusItem = usePlayItemsStore((s) => s.focusItem);
  return (
    <>
      <BuilderLaunchCard
        icon={<StorefrontIcon />}
        title="Shop Builder"
        description="Roll a shop, its keeper and magic-item stock by market size."
        badge="Compendium"
        buttonLabel="Roll"
        onLaunch={() => setOpen(true)}
      />
      <ShopBuilderDialog
        open={open}
        worldId={worldId}
        campaignId={campaignId}
        onClose={() => setOpen(false)}
        onCreated={(article) => {
          focusItem(campaignId, slot, 'places', article.id);
          setOpen(false);
        }}
      />
    </>
  );
}

/** Encounter Builder - the dice roll a scene against the assumed party and open on the
 * preview; Add drops it into this campaign and selects it in the Encounters sub-window, and
 * "Save & run on map" saves it and opens the campaign map with it queued. */
export function EncounterBuilderLauncher({ campaignId, slot }: { campaignId: string; slot: ItemsSurface }) {
  const [open, setOpen] = useState(false);
  const addEncounterToCampaign = useEncounterStore((s) => s.addEncounterToCampaign);
  const party = useEncounterDifficultySettingsStore((s) => s.getParty(campaignId));
  const focusItem = usePlayItemsStore((s) => s.focusItem);

  return (
    <>
      <BuilderLaunchCard
        icon={<ShieldIcon />}
        title="Encounter Builder"
        description={`Roll a scene for ${party.partySize} at level ${party.partyLevel}.`}
        badge="Multi-table"
        buttonLabel="Roll"
        onLaunch={() => setOpen(true)}
      />
      <EncounterBuilderDialog
        open={open}
        quick
        showRunOnMap
        campaignId={campaignId}
        partySize={party.partySize}
        partyLevel={party.partyLevel}
        onClose={() => setOpen(false)}
        onAdd={(encounter) => {
          void addEncounterToCampaign(campaignId, encounter);
          focusItem(campaignId, slot, 'encounters', encounter.id);
          setOpen(false);
        }}
      />
    </>
  );
}

/** Plot Hook - premise + twist + climax from the seeded adventure tables, saved as a quest
 * (premise as its description, climax as its objective, twist in the DM notes). */
export function PlotHookLauncher({ campaignId }: { campaignId: string }) {
  const [open, setOpen] = useState(false);
  const addQuestToCampaign = useQuestStore((s) => s.addQuestToCampaign);
  const saved = useSavedSnackbar();

  const loadSlots = useCallback(async (): Promise<QuickRollSlot[] | null> => {
    const tables = await Promise.all(PLOT_HOOK_SLOTS.map((slot) => findTableByName(slot.tableName, campaignId)));
    if (tables.every((table) => !table)) return null;
    return PLOT_HOOK_SLOTS.map((slot, i) => ({ key: slot.key, label: slot.label, tableId: tables[i]?.id, multiline: true }));
  }, [campaignId]);

  return (
    <>
      <BuilderLaunchCard
        icon={<FlagOutlinedIcon />}
        title="Plot Hook"
        description="Roll a premise, a twist and a climax - save it as a quest."
        badge="3 tables"
        buttonLabel="Roll"
        onLaunch={() => setOpen(true)}
      />
      <QuickRollPreviewDialog
        open={open}
        onClose={() => setOpen(false)}
        title="Random plot hook"
        subtitle="Edit any line, then save it as a quest."
        icon={<FlagOutlinedIcon />}
        loadKey="hook"
        loadSlots={loadSlots}
        unavailableMessage="The adventure tables (Adventure Premises, Plot Twists, Adventure Climaxes) are not installed. Run seed_dm_toolkit_tables.py, then reopen this dialog."
        saveLabel="Save as quest"
        saveIcon={<FlagOutlinedIcon />}
        canSave={(values) => !!values.premise?.trim()}
        onSave={(values) => {
          const quest = plotHookToQuest(values);
          addQuestToCampaign(campaignId, quest);
          saved.show(`Saved quest “${plotHookTitle(quest.name)}”`);
          setOpen(false);
        }}
      />
      {saved.node}
    </>
  );
}

/** The Random Tables sub-window's own strip - every builder together, since that tab is where
 * a DM goes to "roll something up" and shouldn't have to know which of the other tabs owns
 * which builder. */
export function AllBuilderLaunchers({ worldId, campaignId, slot }: { worldId: string; campaignId: string; slot: ItemsSurface }) {
  return (
    <>
      <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', mb: 0.75, mt: 0.25 }}>
        <AutoAwesomeIcon sx={{ fontSize: su(15), color: 'text.secondary' }} />
        <Typography variant="overline" color="text.secondary">
          Builders
        </Typography>
      </Stack>
      <NpcBuilderLauncher worldId={worldId} campaignId={campaignId} slot={slot} />
      <PlaceBuilderLauncher worldId={worldId} campaignId={campaignId} slot={slot} />
      <ShopBuilderLauncher worldId={worldId} campaignId={campaignId} slot={slot} />
      <EncounterBuilderLauncher campaignId={campaignId} slot={slot} />
      <PlotHookLauncher campaignId={campaignId} />
    </>
  );
}
