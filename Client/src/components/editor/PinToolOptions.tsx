import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import LinkIcon from '@mui/icons-material/Link';
import LinkOffIcon from '@mui/icons-material/LinkOff';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import LockPersonIcon from '@mui/icons-material/LockPerson';
import { PIN_ENTITY_LABEL, PIN_GLYPHS, defaultPinGlyph, pinGlyph, pinGroupStyle, type PinGlyph } from '../../editor/core/document/pins';
import { pinMarkerSvg } from '../../editor/core/atlas/pinGlyphPaths';
import { editorAtlas } from '../../editor/core/atlas/editorLinks';
import {
  movePinToGroup,
  pinDisplay,
  pinGroups,
  pinLayer,
  pinTargetLayer,
  requestPinLink,
  selectedPin,
  setPinGlyph,
  setPinGmOnly,
  setPinLink,
} from '../../editor/core/atlas/pinActions';
import { peopleFactsForPin } from '../../editor/core/worldgen/applyPeople';
import { magicFactsFor, normalizeMagicRecord } from '../../editor/core/worldgen/magic/record';
import { townCardFor } from '../../editor/core/worldgen/townCard';
import { cityFactsForPin } from '../../editor/core/worldgen/applyCity';
import { CityPoiCard } from './CityCards';
import { entityHref, prepareOpen } from '../atlas/openEntity';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';
import { EntityTypeBadge } from './EntityPicker';
import { usePinUiVersion } from './atlasUi';
import { AddPinGroupMenu } from './PinGroupControls';
import { SelectionCard } from './SelectionCard';
import { TownCard } from './people/TownCard';
import { ToolField } from './ToolFields';

export function Marker({ colour, glyph, size }: { colour: string; glyph: PinGlyph; size: number }) {
  return <Box component="span" aria-hidden sx={{ display: 'inline-flex', width: size, height: size, flexShrink: 0, '& svg': { display: 'block', filter: 'drop-shadow(0 1px 1.5px rgba(0,0,0,0.35))' } }} dangerouslySetInnerHTML={{ __html: pinMarkerSvg(colour, glyph, size) }} />;
}

/** The pin tool's panel (Phase 8): with a pin selected, it edits IT - link (change / clear /
 * open), glyph override, GM-only, group (one undo step each); otherwise it shows where new pins
 * go and the map's pin groups. Plan/11 UI2: the selected pin's four controls are its essentials
 * and open in a SelectionCard; "Add pin group" is the only thing under "More". */
export function PinToolOptions() {
  const editor = useEditor();
  useEditorVersion();
  usePinUiVersion(editor);
  const pin = selectedPin(editor);
  const groups = pinGroups(editor);

  if (!pin) {
    const target = pinLayer(editor, pinTargetLayer(editor));
    return (
      <Stack spacing={1.25} sx={{ mt: 1 }} data-testid="pin-options">
        <Typography variant="caption" color="text.secondary">
          New pins go to
        </Typography>
        {groups.length ? (
          <ToolField id="group">
            <TextField fullWidth select size="small" value={target?.id ?? ''} onChange={(e) => editor.setActiveLayer(e.target.value)} slotProps={{ htmlInput: { 'data-testid': 'pin-target-group' } }}>
              {groups.map((g) => (
                <MenuItem key={g.id} value={g.id} disabled={!g.visible || g.locked}>
                  <GroupLabel name={g.name} colour={pinGroupStyle(g).colour} glyph={pinGroupStyle(g).glyph} gmOnly={g.gmOnly} />
                </MenuItem>
              ))}
            </TextField>
          </ToolField>
        ) : (
          <Typography variant="body2" color="text.secondary">
            A <b>Pins</b> group is made with the first pin.
          </Typography>
        )}
        {/* Same `group` field as the picker above: "which group - or make one" is one choice, and
            with no pins layer yet the button is the only thing on the panel worth clicking. */}
        <ToolField id="group">
          <AddPinGroupMenu variant="button" />
        </ToolField>
      </Stack>
    );
  }

  const layer = pinLayer(editor, pin.layer);
  const style = pinGroupStyle(layer);
  const d = pinDisplay(editor, pin);
  const worldId = editorAtlas(editor)?.worldId ?? '';
  const href = pin.link ? entityHref(worldId, pin.link, d.resolved) : null;
  const glyph = pinGlyph(pin, layer);
  // Plan 12 S6 (RR22): a generated settlement / stronghold / landmark says why it is there. An
  // unlinked generated pin is a place, not a mistake - so it reads as one, not as "unlinked".
  // Plan 12 S8: a ley nexus says why it is there the same way.
  const facts = peopleFactsForPin(editor, pin.id) ?? magicFactsFor(normalizeMagicRecord(editor.doc.magic), pin.id);
  // Plan 12 S12: a city's generated point of interest (inn, temple...) gets its own card below.
  const cityPoi = facts ? null : cityFactsForPin(editor, pin.id);
  const generatedPlace = (!!facts || !!cityPoi) && d.state === 'unlinked';
  const generatedTitle = facts?.title ?? cityPoi?.name ?? '';
  // Plan 12 S7 (preview 6): a generated settlement gets the town card instead of the facts box -
  // while it is unlinked or linked to an article (the one "Make article" made, or one the DM
  // picked). Linked to an NPC / faction / ..., the link card stays the pin's headline.
  const town = !!townCardFor(editor, pin.id) && (!pin.link || pin.link.type === 'article');
  return (
    <Stack spacing={1.25} sx={{ mt: 1 }} data-testid="pin-options">
      <SelectionCard title="pin" count={1} testId="pin-selection" subtitle="Drag to move · arrows nudge · Del removes · Esc deselects">
        <Stack spacing={1.25}>
          {town ? (
            <ToolField id="link">
              <Box sx={{ p: 1.5, borderRadius: 2, border: 1, borderColor: alpha(style.colour, 0.45), bgcolor: 'background.paper' }} data-testid="pin-town" data-state={d.state}>
                <TownCard editor={editor} pinId={pin.id} linkedArticleId={pin.link && d.state !== 'missing' ? pin.link.id : null} />
                <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, mt: 1, pt: 0.75, borderTop: 1, borderColor: 'divider' }}>
                  {d.state === 'missing' && <WarningAmberIcon color="error" sx={{ fontSize: su(15) }} />}
                  <Typography variant="caption" color={d.state === 'missing' ? 'error.main' : 'text.secondary'} noWrap sx={{ flex: 1, minWidth: 0 }} data-testid="pin-link-name">
                    {d.state === 'missing' ? 'The linked article was deleted' : pin.link ? `Article: ${d.text}` : 'No article linked'}
                  </Typography>
                  <Button size="small" startIcon={<LinkIcon />} onClick={() => requestPinLink(editor, pin.id, 'relink')} data-testid="pin-link-change" sx={{ minWidth: 0, flex: 'none' }}>
                    {pin.link ? 'Change' : 'Link…'}
                  </Button>
                  {pin.link && (
                    <Tooltip title="Clear the link" disableInteractive>
                      <IconButton size="small" aria-label="Clear link" onClick={() => void setPinLink(editor, pin.id, null)} data-testid="pin-link-clear">
                        <LinkOffIcon sx={{ fontSize: su(16) }} />
                      </IconButton>
                    </Tooltip>
                  )}
                </Stack>
              </Box>
            </ToolField>
          ) : (
          <ToolField id="link">
            <Box
              sx={{
                p: 1.25,
                borderRadius: 2,
                border: 1,
                borderColor: d.state === 'missing' ? 'error.main' : d.state === 'unlinked' && !generatedPlace ? 'divider' : alpha(style.colour, 0.5),
                borderStyle: d.state === 'unlinked' && !generatedPlace ? 'dashed' : 'solid',
                bgcolor: d.state === 'missing' ? (t) => alpha(t.palette.error.main, 0.08) : alpha(style.colour, 0.07),
              }}
              data-testid="pin-link-card"
              data-state={d.state}
            >
              <Stack direction="row" sx={{ gap: 1.25, alignItems: 'center' }}>
                {pin.link ? <EntityTypeBadge type={pin.link.type} size={su(34)} /> : <Marker colour={style.colour} glyph={glyph} size={su(34)} />}
                <Box sx={{ minWidth: 0, flex: 1 }}>
                  <Typography variant="body2" noWrap sx={{ fontWeight: 700, fontStyle: d.state === 'ok' || generatedPlace ? 'normal' : 'italic', color: d.state === 'missing' ? 'error.main' : undefined }} data-testid="pin-link-name">
                    {generatedPlace ? generatedTitle : d.text}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" noWrap={!generatedPlace} component="div">
                    {d.state === 'missing'
                      ? 'The linked entity was deleted'
                      : pin.link
                        ? `${PIN_ENTITY_LABEL[pin.link.type]}${d.resolved?.subtitle ? ` · ${d.resolved.subtitle.replace(/_/g, ' ')}` : ''}`
                        : generatedPlace
                          ? 'Generated place - link an article to add notes'
                          : 'Link it to show a name and a preview'}
                  </Typography>
                </Box>
                {d.state === 'missing' && <WarningAmberIcon color="error" fontSize="small" />}
              </Stack>
              {facts && (
                <Box data-testid="pin-people-facts" sx={{ mt: 1, pt: 0.75, borderTop: 1, borderColor: alpha(style.colour, 0.25) }}>
                  {!generatedPlace && (
                    <Typography variant="caption" sx={{ fontWeight: 700, display: 'block' }}>
                      {facts.title}
                    </Typography>
                  )}
                  {facts.lines.map((line) => (
                    <Typography key={line} variant="caption" color="text.secondary" component="div" sx={{ lineHeight: 1.5 }}>
                      {line}
                    </Typography>
                  ))}
                </Box>
              )}
              {cityPoi && <CityPoiCard editor={editor} facts={cityPoi} colour={style.colour} showName={!generatedPlace} />}
              {d.resolved?.campaignName && <Chip size="small" variant="outlined" label={d.resolved.campaignName} sx={{ mt: 0.75, height: su(20), fontSize: su(10.5) }} />}
              <Stack direction="row" sx={{ gap: 0.5, mt: 1, flexWrap: 'wrap' }}>
                <Button size="small" variant={pin.link && d.state !== 'missing' ? 'outlined' : 'contained'} startIcon={<LinkIcon />} onClick={() => requestPinLink(editor, pin.id, 'relink')} data-testid="pin-link-change">
                  {pin.link ? 'Change' : 'Link…'}
                </Button>
                {pin.link && (
                  <Button size="small" variant="outlined" startIcon={<LinkOffIcon />} onClick={() => void setPinLink(editor, pin.id, null)} data-testid="pin-link-clear">
                    Clear
                  </Button>
                )}
                {href && (
                  <Tooltip title="Open in a new tab">
                    <Button
                      size="small"
                      startIcon={<OpenInNewIcon />}
                      onClick={() => {
                        prepareOpen(worldId, d.resolved);
                        window.open(href, '_blank', 'noopener');
                      }}
                    >
                      Open
                    </Button>
                  </Tooltip>
                )}
              </Stack>
            </Box>
          </ToolField>
          )}

          <ToolField id="glyph">
            <GlyphPicker colour={style.colour} value={pin.glyph ?? null} fallback={style.glyph !== 'pin' ? style.glyph : defaultPinGlyph(pin.link?.type)} onChange={(g) => void setPinGlyph(editor, pin.id, g)} />
          </ToolField>

          <ToolField id="gmOnly">
            <FormControlLabel
              control={<Switch size="small" checked={!!pin.gmOnly} onChange={(e) => void setPinGmOnly(editor, pin.id, e.target.checked)} slotProps={{ input: { 'aria-label': 'GM-only pin', 'data-testid': 'pin-gm-only' } as Record<string, unknown> }} />}
              label={
                <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
                  <LockPersonIcon sx={{ fontSize: su(16), opacity: 0.8 }} />
                  <Typography variant="body2">GM-only</Typography>
                  {layer?.gmOnly && (
                    <Typography variant="caption" color="text.secondary">
                      (the whole group is)
                    </Typography>
                  )}
                </Stack>
              }
            />
          </ToolField>

          {groups.length > 0 && (
            <ToolField id="group">
              <TextField fullWidth select size="small" label="Group" value={pin.layer} onChange={(e) => void movePinToGroup(editor, pin.id, e.target.value)} slotProps={{ htmlInput: { 'data-testid': 'pin-group' } }}>
                {groups.map((g) => (
                  <MenuItem key={g.id} value={g.id}>
                    <GroupLabel name={g.name} colour={pinGroupStyle(g).colour} glyph={pinGroupStyle(g).glyph} gmOnly={g.gmOnly} />
                  </MenuItem>
                ))}
              </TextField>
            </ToolField>
          )}
        </Stack>
      </SelectionCard>
    </Stack>
  );
}

export function GroupLabel({ name, colour, glyph, gmOnly }: { name: string; colour: string; glyph: PinGlyph; gmOnly?: boolean }) {
  return (
    <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
      <Marker colour={colour} glyph={glyph} size={su(20)} />
      <Typography variant="body2" noWrap>
        {name}
      </Typography>
      {gmOnly && <LockPersonIcon sx={{ fontSize: su(14), color: 'text.secondary' }} />}
    </Stack>
  );
}

/** A grid of the 20 glyphs (plus "Default" = the group's / the link type's). */
export function GlyphPicker({ colour, value, fallback, onChange, label = 'Glyph', defaultLabel = 'Default' }: { colour: string; value: PinGlyph | null; fallback: PinGlyph; onChange: (g: PinGlyph | null) => void; label?: string; defaultLabel?: string }) {
  const [hover, setHover] = useState<string | null>(null);
  const cell = su(30);
  return (
    <Box>
      <Stack direction="row" sx={{ justifyContent: 'space-between', mb: 0.5 }}>
        <Typography variant="caption">{label}</Typography>
        <Typography variant="caption" color="text.secondary" sx={{ textTransform: 'capitalize' }}>
          {hover ?? (value ? value : `${defaultLabel.toLowerCase()} (${fallback})`)}
        </Typography>
      </Stack>
      <Box sx={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${cell}px, 1fr))`, gap: 0.5 }} data-testid="glyph-picker">
        <Tooltip title={`${defaultLabel} (${fallback})`}>
          <ButtonBase
            aria-label={defaultLabel}
            aria-pressed={!value}
            onClick={() => onChange(null)}
            onMouseEnter={() => setHover(defaultLabel.toLowerCase())}
            onMouseLeave={() => setHover(null)}
            sx={glyphCellSx(!value, cell)}
          >
            <Box sx={{ opacity: 0.55, display: 'inline-flex', '& svg': { display: 'block' } }} dangerouslySetInnerHTML={{ __html: pinMarkerSvg(colour, fallback, Math.round(cell * 0.62), { glyphOnly: true }) }} />
          </ButtonBase>
        </Tooltip>
        {PIN_GLYPHS.map((g) => (
          <ButtonBase
            key={g}
            aria-label={`Glyph ${g}`}
            aria-pressed={value === g}
            data-testid={`glyph-${g}`}
            onClick={() => onChange(g)}
            onMouseEnter={() => setHover(g)}
            onMouseLeave={() => setHover(null)}
            sx={glyphCellSx(value === g, cell)}
          >
            <Box sx={{ display: 'inline-flex', '& svg': { display: 'block' } }} dangerouslySetInnerHTML={{ __html: pinMarkerSvg(colour, g, Math.round(cell * 0.62), { glyphOnly: true }) }} />
          </ButtonBase>
        ))}
      </Box>
    </Box>
  );
}

function glyphCellSx(selected: boolean, cell: number) {
  return {
    height: cell,
    borderRadius: 1.25,
    border: 1,
    borderColor: selected ? 'primary.main' : 'transparent',
    bgcolor: selected ? 'action.selected' : 'action.hover',
    transition: 'background-color 100ms, border-color 100ms',
    '&:hover': { bgcolor: 'action.focus' },
  } as const;
}
