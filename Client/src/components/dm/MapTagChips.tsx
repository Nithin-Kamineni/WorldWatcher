import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import { mapTagNamespace, mapTagValueLabel, sortMapTags } from '../../utils/mapTags';

interface MapTagChipsProps {
  tags: readonly string[] | undefined;
  /** Show at most this many, then a "+N" chip whose tooltip lists the rest. */
  max?: number;
  /** Highlights tags that are currently active filters. */
  selected?: readonly string[];
  onClick?: (tag: string) => void;
}

/** A map's tags as small chips coloured by facet (environment, site, good-for, ...). Shared by the
 * campaign map list and the map library, so a tag reads the same in both. */
export function MapTagChips({ tags, max, selected, onClick }: MapTagChipsProps) {
  const sorted = sortMapTags(tags ?? []);
  if (sorted.length === 0) return null;
  const shown = max === undefined ? sorted : sorted.slice(0, max);
  const hidden = sorted.slice(shown.length);
  return (
    <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap' }}>
      {shown.map((t) => {
        const ns = mapTagNamespace(t.namespace);
        const active = selected?.includes(t.tag) ?? false;
        return (
          <Tooltip key={t.tag} title={ns.label} disableInteractive>
            <Chip
              size="small"
              label={mapTagValueLabel(t.value)}
              color={ns.color}
              variant={active ? 'filled' : 'outlined'}
              onClick={
                onClick
                  ? (e) => {
                      e.stopPropagation();
                      onClick(t.tag);
                    }
                  : undefined
              }
            />
          </Tooltip>
        );
      })}
      {hidden.length > 0 && (
        <Tooltip title={hidden.map((t) => `${mapTagNamespace(t.namespace).label}: ${mapTagValueLabel(t.value)}`).join(', ')}>
          <Chip size="small" variant="outlined" label={`+${hidden.length}`} />
        </Tooltip>
      )}
    </Stack>
  );
}
