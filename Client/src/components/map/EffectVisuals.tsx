import { useEffect, useState, type ReactElement } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { EFFECT_GROUP_LABELS, type EffectCatalogEntry } from '../../types/effect';
import { useEffectCatalogStore } from '../../store/useEffectCatalogStore';
import { su } from '../../theme/uiScale';
import { EffectGlyph } from './effectIcons';

/**
 * How a token effect presents itself beyond its badge (MAP3-9).
 *
 * Every effect, wherever it appears, hovers into the same card: for a spell marker, the spell's
 * own artwork as a banner, then what it is (level, school, concentration, duration) and the
 * start of its rules text; for a condition or status, its glyph and rules text. One card, so a
 * DM learns one place to look - and the spell art finally earns its keep without shrinking it
 * into a badge where it would be unreadable.
 */

const CARD_WIDTH = 288;
const BANNER_HEIGHT = 136;
/** The square art tile beside the name - 72 at full scale, never above the art's own size. */
const TILE_SIZE = 72;

/** "Concentration, up to 1 minute" already says concentration; don't say it twice. */
function spellSubtitle(entry: EffectCatalogEntry): string {
  const spell = entry.spell;
  if (!spell) return EFFECT_GROUP_LABELS[entry.group].replace(/s$/, '');
  const level = spell.level === 0 ? `${spell.school ?? 'Spell'} cantrip` : `Level ${spell.level} ${spell.school ?? 'spell'}`;
  const parts = [level];
  if (spell.duration) parts.push(spell.duration);
  else if (spell.concentration) parts.push('Concentration');
  return parts.join(' · ');
}

function useCatalogEntry(name: string): EffectCatalogEntry | undefined {
  const fetchCatalog = useEffectCatalogStore((s) => s.fetchCatalog);
  useEffect(() => {
    void fetchCatalog();
  }, [fetchCatalog]);
  const key = name.trim().toLowerCase();
  return useEffectCatalogStore((s) => s.entries.find((e) => e.name.toLowerCase() === key));
}

/** The hover card itself. Renders for any name - an unknown custom effect still gets its glyph
 * and name, so nothing on a token is ever unexplained. */
export function EffectInfoCard({ name }: { name: string }) {
  const entry = useCatalogEntry(name);
  const image = entry?.spell?.imageUrl;
  const description = entry?.description?.trim();
  // The compendium's spell art comes in two kinds: mostly small square icons (64 or 150px),
  // and a few large book illustrations. Stretching an icon into a banner just shows a blurry
  // crop, so the layout follows the art: a big landscape picture gets the banner, anything
  // else sits as a square tile beside the name at no more than its natural size.
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const banner = !!natural && natural.w >= su(CARD_WIDTH) * 1.5 && natural.w >= natural.h * 1.2;
  const tileSize = Math.min(su(TILE_SIZE), natural ? Math.min(natural.w, natural.h) : su(TILE_SIZE));
  return (
    <Box sx={{ width: su(CARD_WIDTH), overflow: 'hidden' }}>
      {image && banner && (
        <Box
          component="img"
          src={image}
          alt=""
          sx={{ display: 'block', width: '100%', height: su(BANNER_HEIGHT), objectFit: 'cover', bgcolor: 'action.hover' }}
        />
      )}
      <Box sx={{ p: 1.25 }}>
        <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center' }}>
          {image && !banner ? (
            <Box
              component="img"
              src={image}
              alt=""
              onLoad={(e) => {
                const img = e.currentTarget as HTMLImageElement;
                setNatural({ w: img.naturalWidth, h: img.naturalHeight });
              }}
              sx={{
                width: tileSize,
                height: tileSize,
                flexShrink: 0,
                objectFit: 'cover',
                borderRadius: 1.5,
                border: '1px solid',
                borderColor: 'divider',
                bgcolor: 'action.hover',
              }}
            />
          ) : (
            <EffectGlyph name={name} size={su(26)} />
          )}
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="subtitle2" noWrap sx={{ fontWeight: 700, lineHeight: 1.2 }}>
              {name}
            </Typography>
            <Typography variant="caption" color="text.secondary" noWrap component="div">
              {entry ? spellSubtitle(entry) : 'Custom effect'}
            </Typography>
          </Box>
        </Stack>
        {description && (
          <Typography
            variant="caption"
            component="div"
            sx={{
              mt: 0.75,
              whiteSpace: 'pre-line',
              color: 'text.secondary',
              display: '-webkit-box',
              WebkitLineClamp: 7,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
          >
            {description}
          </Typography>
        )}
      </Box>
    </Box>
  );
}

/** Wraps any trigger in the effect's hover card, styled as a paper card rather than MUI's
 * dark tooltip bubble so the art and text read like a compendium entry. */
export function EffectTooltip({
  name,
  children,
  placement = 'top',
}: {
  name: string;
  children: ReactElement;
  placement?: 'top' | 'right' | 'bottom' | 'left';
}) {
  return (
    <Tooltip
      title={<EffectInfoCard name={name} />}
      placement={placement}
      enterDelay={250}
      enterNextDelay={150}
      slotProps={{
        tooltip: {
          sx: {
            p: 0,
            maxWidth: 'none',
            bgcolor: 'background.paper',
            color: 'text.primary',
            border: 1,
            borderColor: 'divider',
            borderRadius: 2,
            boxShadow: 8,
            overflow: 'hidden',
          },
        },
      }}
    >
      {children}
    </Tooltip>
  );
}

/** A small round picture of the effect: the spell's art cropped to a circle when it has some,
 * otherwise its glyph - so picker rows and chips line up whatever the effect is. */
export function EffectAvatar({ name, size }: { name: string; size: number }) {
  const entry = useCatalogEntry(name);
  const image = entry?.spell?.imageUrl;
  if (!image) return <EffectGlyph name={name} size={size} />;
  return (
    <Box
      component="img"
      src={image}
      alt=""
      loading="lazy"
      sx={{
        width: size,
        height: size,
        borderRadius: '50%',
        objectFit: 'cover',
        flexShrink: 0,
        border: '1px solid',
        borderColor: 'divider',
        bgcolor: 'action.hover',
      }}
    />
  );
}

/** The badge on initiative rows: the glyph, with the full hover card. */
export function EffectBadge({ name, size }: { name: string; size: number }) {
  return (
    <EffectTooltip name={name}>
      <Box sx={{ display: 'inline-flex' }} aria-label={name}>
        <EffectGlyph name={name} size={size} />
      </Box>
    </EffectTooltip>
  );
}
