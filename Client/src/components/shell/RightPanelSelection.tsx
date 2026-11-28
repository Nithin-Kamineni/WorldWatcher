import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Chip from '@mui/material/Chip';
import Avatar from '@mui/material/Avatar';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import LinearProgress from '@mui/material/LinearProgress';
import CloseIcon from '@mui/icons-material/Close';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import { DetailField } from './DetailField';
import { CreatureExpandedDetails } from '../dm/CreatureExpandedDetails';
import { StatBox } from '../dm/CreatureStatBlockDialog';
import { mapSettingLabel } from '../dm/mapSearch';
import { useShellStore, type RightPanelSelection } from '../../store/useShellStore';
import { useFactionStore, getFactionsForCampaign } from '../../store/useFactionStore';
import { useQuestStore, getQuestsForCampaign } from '../../store/useQuestStore';
import { useCreatureStore } from '../../store/useCreatureStore';
import { useEncounterStore, getEncountersForCampaign } from '../../store/useEncounterStore';
import { useCampaignStore, getMapsForCampaign } from '../../store/useCampaignStore';
import { useBastionStore, getBastionsForCampaign } from '../../store/useBastionStore';
import { useBastionFacilityStore } from '../../store/useBastionFacilityStore';
import { getFactionInfluenceOption } from '../../types/faction';
import { QUEST_STATUS_OPTIONS, questProgress } from '../../types/quest';
import { encounterCreatureSummary, getEncounterFallbackImage } from '../../types/encounter';
import { getMapKindOption, getPrimaryFloor } from '../../types/map';
import { BASTION_FACILITY_INSTANCE_STATUS_OPTIONS } from '../../types/bastion';
import type { Creature } from '../../types/creature';
import { su } from '../../theme/uiScale';
import { mapPath } from '../../routes/paths';

type Selected = NonNullable<RightPanelSelection>;

const TYPE_LABEL: Record<Selected['type'], string> = {
  faction: 'Faction',
  quest: 'Quest',
  npc: 'NPC',
  encounter: 'Encounter',
  map: 'Map',
  bastion: 'Bastion',
};

function titleCase(value: string | null | undefined): string {
  return value ? value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '';
}

function joinList(values: string[] | undefined): string {
  return (values ?? []).filter(Boolean).join(', ');
}

/** Name + type caption + close, shared by every entity's body so the panel reads the same
 * whichever list it was opened from. */
function Header({ type, name, image, onClose }: { type: Selected['type']; name: string; image?: string; onClose: () => void }) {
  return (
    <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center', mb: 1.5, pl: 1.5 }}>
      {image !== undefined && (
        <Avatar src={image || undefined} variant="rounded" sx={{ width: su(40), height: su(40) }}>
          {name.charAt(0)}
        </Avatar>
      )}
      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
        <Typography variant="caption" color="text.secondary" sx={{ textTransform: 'uppercase', letterSpacing: 0.4 }}>
          {TYPE_LABEL[type]}
        </Typography>
        <Typography variant="subtitle1" sx={{ fontWeight: 700, lineHeight: 1.25, wordBreak: 'break-word' }}>
          {name}
        </Typography>
      </Box>
      <Tooltip title="Clear selection">
        <IconButton size="small" aria-label="Clear selection" onClick={onClose}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Stack>
  );
}

function Missing({ onClose }: { onClose: () => void }) {
  return (
    <Box sx={{ pl: 1.5 }}>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        That entry is no longer in this list - it may have been deleted or filtered out.
      </Typography>
      <Button size="small" onClick={onClose}>
        Clear
      </Button>
    </Box>
  );
}

function Body({ children }: { children: ReactNode }) {
  return <Box sx={{ pl: 1.5 }}>{children}</Box>;
}

function FactionDetail({ selection, onClose }: { selection: Selected; onClose: () => void }) {
  const factionsByCampaignId = useFactionStore((s) => s.factionsByCampaignId);
  const faction = getFactionsForCampaign(factionsByCampaignId, selection.campaignId).find((f) => f.id === selection.id);
  if (!faction) return <Missing onClose={onClose} />;
  const influence = getFactionInfluenceOption(faction.influence);
  return (
    <>
      <Header type="faction" name={faction.name} image={faction.imageSrc} onClose={onClose} />
      <Body>
        <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', mb: 1.5 }}>
          {faction.factionType && <Chip size="small" variant="outlined" label={faction.factionType} />}
          <Chip size="small" label={`${influence.label} influence`} />
          {faction.powerLabel && <Chip size="small" variant="outlined" label={`Power ${faction.powerLabel}`} />}
        </Stack>
        <DetailField label="Description" value={faction.description} />
        <DetailField label="Governance" value={faction.governance} />
        <DetailField label="Goals" value={joinList(faction.goals)} />
        <DetailField label="Beliefs" value={joinList(faction.beliefs)} />
        <DetailField label="Resources" value={joinList(faction.resources)} />
        <DetailField label="Where" value={faction.locationSummary || joinList(faction.locations)} />
        <DetailField label="Members" value={joinList(faction.members)} />
        <DetailField label="Notes" value={faction.notes} />
      </Body>
    </>
  );
}

function QuestDetail({ selection, onClose }: { selection: Selected; onClose: () => void }) {
  const questsByCampaignId = useQuestStore((s) => s.questsByCampaignId);
  const factionsByCampaignId = useFactionStore((s) => s.factionsByCampaignId);
  const quest = getQuestsForCampaign(questsByCampaignId, selection.campaignId).find((q) => q.id === selection.id);
  if (!quest) return <Missing onClose={onClose} />;
  const { done, total } = questProgress(quest.objectives);
  const factionNames = getFactionsForCampaign(factionsByCampaignId, selection.campaignId)
    .filter((f) => quest.relatedFactionIds.includes(f.id))
    .map((f) => f.name);
  return (
    <>
      <Header type="quest" name={quest.name} onClose={onClose} />
      <Body>
        <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', mb: 1.5 }}>
          <Chip size="small" label={QUEST_STATUS_OPTIONS.find((o) => o.value === quest.status)?.label ?? quest.status} />
          {quest.difficulty && <Chip size="small" variant="outlined" label={quest.difficulty} />}
        </Stack>
        {total > 0 && (
          <DetailField
            label={`Objectives - ${done} of ${total}`}
            value={<LinearProgress variant="determinate" value={Math.round((done / total) * 100)} sx={{ mt: 0.5, borderRadius: 1 }} />}
          />
        )}
        <DetailField label="Description" value={quest.description} />
        <DetailField label="Location" value={quest.location} />
        <DetailField label="NPCs" value={joinList(quest.npcs)} />
        <DetailField label="Factions" value={joinList(factionNames)} />
        <DetailField label="Rewards" value={quest.rewards} />
        <DetailField label="Notes" value={quest.notes} />
      </Body>
    </>
  );
}

function NpcDetail({ selection, onClose }: { selection: Selected; onClose: () => void }) {
  // The NPC list is a server-paged browse, so the row is normally on the current page - read
  // it from there (it then follows edits made in the table), and fetch by id only otherwise.
  const fromBrowse = useCreatureStore((s) => s.creatureBrowse?.items.find((c) => c.id === selection.id));
  const fetchCreatureById = useCreatureStore((s) => s.fetchCreatureById);
  const [fetched, setFetched] = useState<{ id: string; creature: Creature | null } | null>(null);

  useEffect(() => {
    if (fromBrowse) return;
    let cancelled = false;
    void fetchCreatureById(selection.id).then((creature) => {
      if (!cancelled) setFetched({ id: selection.id, creature: creature ?? null });
    });
    return () => {
      cancelled = true;
    };
  }, [fromBrowse, selection.id, fetchCreatureById]);

  const creature = fromBrowse ?? (fetched?.id === selection.id ? fetched.creature : undefined);
  if (creature === undefined) return <LinearProgress sx={{ mx: 1.5 }} />;
  if (creature === null) return <Missing onClose={onClose} />;
  return (
    <>
      <Header type="npc" name={creature.name} image={creature.tokenImage} onClose={onClose} />
      <Body>
        <CreatureExpandedDetails creature={creature} />
      </Body>
    </>
  );
}

function EncounterDetail({ selection, onClose }: { selection: Selected; onClose: () => void }) {
  const encountersByCampaignId = useEncounterStore((s) => s.encountersByCampaignId);
  const encounter = getEncountersForCampaign(encountersByCampaignId, selection.campaignId).find((e) => e.id === selection.id);
  if (!encounter) return <Missing onClose={onClose} />;
  const xp = encounter.computedXp ?? encounter.combatBlock?.computedXp;
  return (
    <>
      <Header type="encounter" name={encounter.name} image={getEncounterFallbackImage(encounter)} onClose={onClose} />
      <Body>
        <Stack direction="row" spacing={1} useFlexGap sx={{ justifyContent: 'space-around', flexWrap: 'wrap', mb: 1.5 }}>
          <StatBox label="CR" value={encounter.challengeRating || '—'} />
          <StatBox label="XP" value={xp?.toLocaleString() ?? '—'} />
        </Stack>
        <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', mb: 1.5 }}>
          {encounter.primaryType && <Chip size="small" color="primary" variant="outlined" label={titleCase(encounter.primaryType)} />}
          <Chip size="small" label={titleCase(encounter.status)} />
          {encounter.theme && <Chip size="small" variant="outlined" label={encounter.theme} />}
        </Stack>
        <DetailField label="Creatures" value={encounterCreatureSummary(encounter)} />
        <DetailField label="Objective" value={encounter.objective ?? ''} />
        <DetailField label="Description" value={encounter.description} />
        <DetailField label="Where" value={joinList(encounter.possibleLocations)} />
        <DetailField label="Tags" value={joinList(encounter.tags)} />
      </Body>
    </>
  );
}

function MapDetail({ selection, onClose }: { selection: Selected; onClose: () => void }) {
  const navigate = useNavigate();
  const mapsByCampaignId = useCampaignStore((s) => s.mapsByCampaignId);
  const campaigns = useCampaignStore((s) => s.campaigns);
  const map = getMapsForCampaign(mapsByCampaignId, selection.campaignId).find((m) => m.id === selection.id);
  if (!map) return <Missing onClose={onClose} />;
  const floor = getPrimaryFloor(map);
  const worldId = campaigns.find((c) => c.id === selection.campaignId)?.worldId;
  return (
    <>
      <Header type="map" name={map.name} onClose={onClose} />
      <Body>
        {floor?.imageSrc && (
          <Box
            component="img"
            src={floor.imageSrc}
            alt={map.name}
            sx={{ width: '100%', borderRadius: 2, border: '1px solid', borderColor: 'divider', mb: 1.5, display: 'block' }}
          />
        )}
        {worldId && (
          <Button
            size="small"
            variant="contained"
            startIcon={<OpenInNewIcon />}
            onClick={() => navigate(mapPath(worldId, selection.campaignId, map.id))}
            sx={{ mb: 1.5 }}
          >
            Open map
          </Button>
        )}
        <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', mb: 1.5 }}>
          {map.kinds.map((kind) => {
            const option = getMapKindOption(kind);
            return <Chip key={kind} size="small" color={option.color} variant="outlined" label={option.label} />;
          })}
          {map.floors.length > 1 && <Chip size="small" label={`${map.floors.length} floors`} />}
        </Stack>
        <DetailField label="Description" value={map.description} />
        <DetailField label="Location" value={map.location} />
        <DetailField label="Setting" value={map.setting ? mapSettingLabel(map.setting) : ''} />
        <DetailField label="Activity" value={map.activity} />
        {(map.customDetails ?? []).map((detail) => (
          <DetailField key={detail.id} label={detail.label || 'Detail'} value={detail.value} />
        ))}
      </Body>
    </>
  );
}

function BastionDetail({ selection, onClose }: { selection: Selected; onClose: () => void }) {
  const bastionsByCampaignId = useBastionStore((s) => s.bastionsByCampaignId);
  const facilityCatalog = useBastionFacilityStore((s) => s.facilityBrowse?.items);
  const bastion = getBastionsForCampaign(bastionsByCampaignId, selection.campaignId).find((b) => b.id === selection.id);
  if (!bastion) return <Missing onClose={onClose} />;
  return (
    <>
      <Header type="bastion" name={bastion.name} onClose={onClose} />
      <Body>
        <Stack direction="row" spacing={1} useFlexGap sx={{ justifyContent: 'space-around', flexWrap: 'wrap', mb: 1.5 }}>
          <StatBox label="Treasury" value={`${bastion.treasury} gp`} />
          <StatBox label="Facilities" value={bastion.facilities.length} />
        </Stack>
        <DetailField label="Owner" value={bastion.ownerName} />
        {bastion.facilities.length > 0 && (
          <DetailField
            label="Facilities"
            value={
              <Stack spacing={0.25}>
                {bastion.facilities.map((instance) => {
                  const name =
                    instance.customName || facilityCatalog?.find((f) => f.id === instance.facilityId)?.name || 'Facility';
                  const status = BASTION_FACILITY_INSTANCE_STATUS_OPTIONS.find((o) => o.value === instance.status)?.label;
                  return (
                    <Typography key={instance.id} variant="body2">
                      {name}
                      {status && instance.status !== 'built' ? (
                        <Typography component="span" variant="body2" color="text.secondary">
                          {` · ${status}`}
                        </Typography>
                      ) : null}
                    </Typography>
                  );
                })}
              </Stack>
            }
          />
        )}
        <DetailField label="Notes" value={bastion.notes} />
      </Body>
    </>
  );
}

/** The right panel's compact detail view for whatever row is selected in one of the six list
 * pages - Factions, Quests, NPCs, Encounters, Maps, Bastions (checklist F3.1). SectionLayout
 * renders it whenever a page passes no `right` content of its own and something is selected.
 *
 * It is a glance view, not a second editor: each body reads the entity straight from the
 * store the list already filled, so an edit made in the table or its dialog shows up here
 * without a refetch. The full card / edit form stays where it was, on the row's own actions. */
export function RightPanelSelection({ selection }: { selection: Selected }) {
  const select = useShellStore((s) => s.select);
  const onClose = () => select(null);
  switch (selection.type) {
    case 'faction':
      return <FactionDetail selection={selection} onClose={onClose} />;
    case 'quest':
      return <QuestDetail selection={selection} onClose={onClose} />;
    case 'npc':
      return <NpcDetail selection={selection} onClose={onClose} />;
    case 'encounter':
      return <EncounterDetail selection={selection} onClose={onClose} />;
    case 'map':
      return <MapDetail selection={selection} onClose={onClose} />;
    case 'bastion':
      return <BastionDetail selection={selection} onClose={onClose} />;
  }
}
