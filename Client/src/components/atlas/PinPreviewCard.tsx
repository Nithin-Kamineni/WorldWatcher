/** The hover card for an atlas pin or territory (ED8). Shared: the Atlas viewer shows it on
 * hover, and the editor's pin tool reuses it for its own hover.
 *
 * Presentational only - it gets the resolved entity (editor/core/atlas/links.ts, live name, never
 * stored text) and renders one layout per type: article (cover, category, excerpt), NPC
 * (portrait, role, facts), faction (colour, type, power), quest (status, giver), map / detail map
 * (thumbnail), note (first lines). Campaign-scoped kinds get a campaign chip. A deleted entity is
 * a "Missing link" card in the warning style; a pin with no link is an "Unlinked pin". */
import { memo } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Paper from '@mui/material/Paper';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import { alpha, useTheme } from '@mui/material/styles';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import LinkOffIcon from '@mui/icons-material/LinkOff';
import LockIcon from '@mui/icons-material/Lock';
import { assetThumbUrl } from '../../api/client';
import { PIN_ENTITY_LABEL, type PinGlyph, type PinLink } from '../../editor/core/document/pins';
import type { ResolvedEntity } from '../../editor/core/atlas/links';
import { pinMarkerSvg } from '../../editor/core/atlas/pinGlyphPaths';
import { su } from '../../theme/uiScale';
import { DISPLAY_FONT } from '../../theme/editorTokens';

export interface PinPreviewCardProps {
  /** What the pin points at; omitted = an unlinked pin. */
  link?: PinLink;
  /** The resolved entity; undefined while loading. */
  entity?: ResolvedEntity;
  /** The pin group (marker colour + glyph + name) - shown as the card's badge. */
  group?: { name: string; colour: string; glyph: PinGlyph; gmOnly?: boolean };
  /** The pin itself is GM-only (lock badge in GM view). */
  gmOnly?: boolean;
  /** Footer hint, e.g. "Click to open". Omit for none. */
  hint?: string;
  /** Card width in px (defaults to su(300)). */
  width?: number;
  /** Plan 12 S6: what the world builder knows about a generated place (`peopleFactsForPin`); an
   * unlinked pin with it shows these facts instead of the unlinked warning. */
  generated?: { title: string; lines: string[] } | null;
}

function MarkerIcon({ colour, glyph, size }: { colour: string; glyph: PinGlyph; size: number }) {
  return (
    <Box
      component="span"
      aria-hidden
      sx={{ display: 'inline-flex', width: size, height: size, flexShrink: 0, '& svg': { display: 'block' } }}
      dangerouslySetInnerHTML={{ __html: pinMarkerSvg(colour, glyph, size) }}
    />
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography sx={{ fontSize: su(10), letterSpacing: '0.08em', textTransform: 'uppercase', color: 'text.secondary', lineHeight: 1.3 }}>{label}</Typography>
      <Typography sx={{ fontSize: su(13), fontWeight: 600, lineHeight: 1.35, textTransform: 'capitalize' }} noWrap>
        {value}
      </Typography>
    </Box>
  );
}

function PinPreviewCardImpl({ link, entity, group, gmOnly, hint, width, generated }: PinPreviewCardProps) {
  const theme = useTheme();
  const w = width ?? su(300);
  const loading = !!link && !entity;
  const missing = !!entity?.missing;
  const unlinked = !link;
  const type = link?.type;
  const img = entity?.imageAssetId ? assetThumbUrl(entity.imageAssetId, 480) : null;
  const typeLabel = type ? PIN_ENTITY_LABEL[type] : 'Pin';
  const warn = theme.palette.warning.main;

  const shell = (children: React.ReactNode, tone: 'normal' | 'warn' = 'normal') => (
    <Paper
      elevation={8}
      data-testid="pin-preview-card"
      sx={{
        width: w,
        overflow: 'hidden',
        borderRadius: `${su(10)}px`,
        border: '1px solid',
        borderColor: tone === 'warn' ? alpha(warn, 0.6) : 'divider',
        bgcolor: tone === 'warn' ? (theme.palette.mode === 'dark' ? alpha(warn, 0.08) : '#fffaf0') : 'background.paper',
        backdropFilter: 'blur(6px)',
        pointerEvents: 'none',
      }}
    >
      {children}
    </Paper>
  );

  const header = (title: string, subtitle?: string | null) => (
    <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: su(10) / 8 }}>
      {group && <MarkerIcon colour={group.colour} glyph={group.glyph} size={su(26)} />}
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography sx={{ fontFamily: DISPLAY_FONT, fontSize: su(17), fontWeight: 700, lineHeight: 1.2 }} noWrap data-testid="pin-preview-title">
          {title}
        </Typography>
        <Typography sx={{ fontSize: su(11.5), color: 'text.secondary', lineHeight: 1.4, textTransform: 'capitalize' }} noWrap>
          {[typeLabel, subtitle].filter(Boolean).join(' · ')}
        </Typography>
      </Box>
      {(gmOnly || group?.gmOnly) && (
        <Chip size="small" icon={<LockIcon sx={{ fontSize: `${su(12)}px !important` }} />} label="GM" sx={{ height: su(20), fontSize: su(10.5), '& .MuiChip-label': { px: 0.75 } }} />
      )}
    </Box>
  );

  // Plan 12 S6: an unlinked GENERATED place (a town the world builder made) is not a mistake -
  // it shows what the generator knows about it instead of the unlinked warning.
  if (unlinked && generated)
    return shell(
      <Box sx={{ p: 1.5, display: 'flex', flexDirection: 'column', gap: 0.75 }} data-testid="pin-preview-generated">
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: su(10) / 8 }}>
          {group && <MarkerIcon colour={group.colour} glyph={group.glyph} size={su(26)} />}
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <Typography sx={{ fontFamily: DISPLAY_FONT, fontSize: su(17), fontWeight: 700, lineHeight: 1.2 }} noWrap data-testid="pin-preview-title">
              {generated.title}
            </Typography>
            {generated.lines[0] && (
              <Typography sx={{ fontSize: su(11.5), color: 'text.secondary', lineHeight: 1.4 }} noWrap>
                {generated.lines[0]}
              </Typography>
            )}
          </Box>
          {(gmOnly || group?.gmOnly) && (
            <Chip size="small" icon={<LockIcon sx={{ fontSize: `${su(12)}px !important` }} />} label="GM" sx={{ height: su(20), fontSize: su(10.5), '& .MuiChip-label': { px: 0.75 } }} />
          )}
        </Box>
        {generated.lines.slice(1).map((l) => (
          <Typography key={l} sx={{ fontSize: su(12.5), lineHeight: 1.45, color: 'text.secondary' }}>
            {l}
          </Typography>
        ))}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.25 }}>
          <Chip size="small" variant="outlined" label="Generated" sx={{ height: su(20), fontSize: su(10.5), '& .MuiChip-label': { px: 0.75 } }} />
          <Box sx={{ flex: 1 }} />
          {hint && <Typography sx={{ fontSize: su(10.5), color: 'text.disabled', letterSpacing: '0.04em' }}>{hint}</Typography>}
        </Box>
      </Box>,
    );

  if (unlinked)
    return shell(
      <Box sx={{ p: 1.5, display: 'flex', gap: 1, alignItems: 'center' }}>
        <LinkOffIcon sx={{ color: warn, fontSize: su(22) }} />
        <Box>
          <Typography sx={{ fontWeight: 700, fontSize: su(14) }} data-testid="pin-preview-title">
            Unlinked pin
          </Typography>
          <Typography sx={{ fontSize: su(12), color: 'text.secondary' }}>Link it to an article, NPC, faction, quest, map or note in the editor.</Typography>
        </Box>
      </Box>,
      'warn',
    );

  if (missing)
    return shell(
      <Box sx={{ p: 1.5, display: 'flex', gap: 1, alignItems: 'center' }}>
        <WarningAmberIcon sx={{ color: warn, fontSize: su(22) }} />
        <Box>
          <Typography sx={{ fontWeight: 700, fontSize: su(14) }} data-testid="pin-preview-title">
            Missing link
          </Typography>
          <Typography sx={{ fontSize: su(12), color: 'text.secondary' }}>The {typeLabel.toLowerCase()} this pin pointed at was deleted. Relink or remove the pin in the editor.</Typography>
        </Box>
      </Box>,
      'warn',
    );

  if (loading)
    return shell(
      <Box sx={{ p: 1.5 }}>
        <Skeleton variant="text" width="60%" height={su(24)} />
        <Skeleton variant="text" width="35%" />
        <Skeleton variant="rounded" height={su(44)} sx={{ mt: 0.5 }} />
      </Box>,
    );

  const e = entity!;
  const facts = e.facts ?? [];
  const showBanner = !!img && (type === 'article' || type === 'map' || type === 'project');
  const portrait = !!img && type === 'npc';
  const factionSwatch = type === 'faction';
  const excerptLines = type === 'note' ? 4 : type === 'article' ? 4 : 3;

  return shell(
    <>
      {showBanner && (
        <Box sx={{ position: 'relative', height: su(type === 'article' ? 120 : 140), bgcolor: 'action.hover', overflow: 'hidden' }}>
          <Box component="img" src={img!} alt="" loading="lazy" sx={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
          <Box sx={{ position: 'absolute', inset: 0, background: 'linear-gradient(180deg, rgba(0,0,0,0) 55%, rgba(0,0,0,0.35) 100%)' }} />
        </Box>
      )}
      {factionSwatch && <Box sx={{ height: su(6), bgcolor: e.colour ?? group?.colour ?? 'primary.main' }} />}
      <Box sx={{ p: 1.5, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box sx={{ display: 'flex', gap: 1.25, alignItems: 'center' }}>
          {portrait && (
            <Box component="img" src={img!} alt="" sx={{ width: su(52), height: su(52), borderRadius: '50%', objectFit: 'cover', flexShrink: 0, border: '2px solid', borderColor: 'divider' }} />
          )}
          {factionSwatch && img && (
            <Box component="img" src={img} alt="" sx={{ width: su(44), height: su(44), borderRadius: `${su(6)}px`, objectFit: 'cover', flexShrink: 0 }} />
          )}
          <Box sx={{ flex: 1, minWidth: 0 }}>{header(e.name ?? '…', e.subtitle)}</Box>
        </Box>
        {(facts.length > 0 || factionSwatch) && (
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1 }}>
            {factionSwatch && e.colour && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                <Box sx={{ width: su(14), height: su(14), borderRadius: `${su(3)}px`, bgcolor: e.colour, boxShadow: `inset 0 0 0 1px ${alpha('#000', 0.25)}` }} />
                <Typography sx={{ fontSize: su(12), fontFamily: 'monospace', color: 'text.secondary' }}>{e.colour}</Typography>
              </Box>
            )}
            {facts.slice(0, 4).map((f) => (
              <Fact key={f.label} label={f.label} value={f.value} />
            ))}
          </Box>
        )}
        {e.excerpt ? (
          <Typography
            sx={{
              fontSize: su(12.5),
              lineHeight: 1.5,
              color: 'text.secondary',
              display: '-webkit-box',
              WebkitLineClamp: excerptLines,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
              fontStyle: type === 'note' ? 'normal' : undefined,
            }}
          >
            {e.excerpt}
          </Typography>
        ) : null}
        {(e.campaignName || hint) && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.25 }}>
            {e.campaignName && (
              <Chip size="small" variant="outlined" label={e.campaignName} sx={{ height: su(20), fontSize: su(10.5), maxWidth: '65%', '& .MuiChip-label': { px: 0.75 } }} />
            )}
            <Box sx={{ flex: 1 }} />
            {hint && <Typography sx={{ fontSize: su(10.5), color: 'text.disabled', letterSpacing: '0.04em' }}>{hint}</Typography>}
          </Box>
        )}
      </Box>
    </>,
  );
}

export const PinPreviewCard = memo(PinPreviewCardImpl);
