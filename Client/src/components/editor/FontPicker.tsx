/** The label font picker (Phase 8): Wonderdraft's 15 fonts, then the asset bank's "More fonts",
 * each shown in its own face with its style class. Used by the label tool and the scale bar.
 *
 * Faces come from `GET /editor-fonts/{id}.ttf` (the font file behind each MSDF atlas), loaded with
 * the CSS FontFace API the first time the menu opens - never before, so the editor doesn't fetch
 * 50 fonts it may not show. A bank font whose atlas isn't built on this machine is left out (it
 * would lay out but never draw); Wonderdraft's are always listed, as before. */
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import ListSubheader from '@mui/material/ListSubheader';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Typography from '@mui/material/Typography';
import type { SxProps, Theme } from '@mui/material/styles';
import { apiUrl } from '../../api/client';
import { FONT_STYLE_LABELS } from '../../editor/core/labels/bankFonts';
import { DEFAULT_FONT, FONT_INFO, canonicalFamily, fontId, type FontInfo } from '../../editor/core/labels/fonts';
import { su } from '../../theme/uiScale';

interface ServerFontDetail {
  id: string;
  family: string;
  group: 'wonderdraft' | 'bank' | 'fallback';
  styleClass: string | null;
  preview: boolean;
}

let listing: Promise<Map<string, ServerFontDetail> | null> | null = null;

/** GET /editor-fonts once per page: id -> detail, or null when the backend can't say. */
function serverFonts(): Promise<Map<string, ServerFontDetail> | null> {
  if (!listing) {
    listing = (async () => {
      try {
        const res = await fetch(apiUrl('/editor-fonts'));
        if (!res.ok) return null;
        const body = (await res.json()) as { fonts?: string[]; details?: ServerFontDetail[] };
        const details = Array.isArray(body.details) ? body.details : (body.fonts ?? []).map((id) => ({ id, family: id, group: 'wonderdraft' as const, styleClass: null, preview: false }));
        return new Map(details.map((d) => [d.id, d]));
      } catch {
        return null;
      }
    })();
    void listing.then((m) => {
      if (!m) listing = null; // try again next time
    });
  }
  return listing;
}

const faces = new Map<string, Promise<boolean>>();

/** The CSS family name a font's preview face is registered under. */
const faceName = (id: string) => `ww-label-${id}`;

/** Register (once) the preview face of every font that has one. */
function loadPreviewFaces(details: Map<string, ServerFontDetail>, onLoaded: () => void): void {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return;
  for (const d of details.values()) {
    if (!d.preview || faces.has(d.id)) continue;
    const face = new FontFace(faceName(d.id), `url("${apiUrl(`/editor-fonts/${encodeURIComponent(d.id)}.ttf`)}")`, { display: 'swap' });
    const p = face
      .load()
      .then((f) => {
        document.fonts.add(f);
        onLoaded();
        return true;
      })
      .catch(() => false);
    faces.set(d.id, p);
  }
}

function useServerFonts(): Map<string, ServerFontDetail> | null {
  const [fonts, setFonts] = useState<Map<string, ServerFontDetail> | null>(null);
  useEffect(() => {
    let live = true;
    void serverFonts().then((m) => live && setFonts(m));
    return () => {
      live = false;
    };
  }, []);
  return fonts;
}

export interface FontPickerProps {
  value: string;
  onChange: (family: string) => void;
  sx?: SxProps<Theme>;
  testId?: string;
  ariaLabel?: string;
}

function previewFamily(info: Pick<FontInfo, 'id'>, built: Map<string, ServerFontDetail> | null): string {
  return built?.get(info.id)?.preview ? `"${faceName(info.id)}", serif` : 'inherit';
}

export const FontPicker = memo(function FontPicker({ value, onChange, sx, testId, ariaLabel = 'Font' }: FontPickerProps) {
  const built = useServerFonts();
  const [, setFacesVersion] = useState(0);
  const family = canonicalFamily(value || DEFAULT_FONT);

  const options = useMemo(() => {
    // Bank fonts need their atlas on this machine; with no listing at all (backend down) show
    // only Wonderdraft's, as the picker always did.
    const visible = FONT_INFO.filter((f) => f.group === 'wonderdraft' || f.family === family || (built !== null && built.has(f.id)));
    return { wd: visible.filter((f) => f.group === 'wonderdraft'), bank: visible.filter((f) => f.group === 'bank') };
  }, [built, family]);

  // The current value's face is wanted for the closed control too.
  useEffect(() => {
    if (built) loadPreviewFaces(new Map([...built].filter(([id]) => id === fontId(family))), () => setFacesVersion((v) => v + 1));
  }, [built, family]);

  const item = (f: FontInfo): ReactNode => (
    <MenuItem key={f.id} value={f.family} dense data-testid={`font-option-${f.id}`} sx={{ gap: 1, alignItems: 'baseline' }}>
      <Box component="span" sx={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: previewFamily(f, built), fontSize: su(17), lineHeight: 1.3 }}>
        {f.family}
      </Box>
      <Typography component="span" variant="caption" sx={{ color: 'text.secondary', fontSize: su(10), flexShrink: 0 }}>
        {FONT_STYLE_LABELS[f.styleClass]}
      </Typography>
    </MenuItem>
  );
  const header = (label: string, count: number): ReactNode => (
    <ListSubheader key={`h-${label}`} sx={{ lineHeight: `${su(28)}px`, fontSize: su(11), textTransform: 'uppercase', letterSpacing: '0.06em' }}>
      {label} <Box component="span" sx={{ color: 'text.disabled' }}>({count})</Box>
    </ListSubheader>
  );

  return (
    <Select
      size="small"
      value={family}
      onChange={(e) => onChange(e.target.value)}
      onOpen={() => built && loadPreviewFaces(built, () => setFacesVersion((v) => v + 1))}
      renderValue={(v) => (
        <Box component="span" sx={{ fontFamily: previewFamily({ id: fontId(v) }, built), fontSize: su(14) }}>
          {v}
        </Box>
      )}
      sx={{ flex: 1, minWidth: 0, fontSize: 'caption.fontSize', ...(sx as object) }}
      inputProps={{ 'aria-label': ariaLabel }}
      MenuProps={{ slotProps: { paper: { sx: { maxHeight: su(520) } } } }}
      data-testid={testId}
    >
      {header('Wonderdraft', options.wd.length)}
      {options.wd.map(item)}
      {options.bank.length > 0 && header('More fonts', options.bank.length)}
      {options.bank.map(item)}
    </Select>
  );
});
