/** Theme manager (Phase 9; the user's calls 2026-11-29): pick a built-in or saved theme and apply
 * it whole or in parts (Water, Coast, Ground, Freshwater, Grade / vignette, Palettes, Paths,
 * Labels - one undo step), save the map's look as a theme (global, `/editor-themes`), and
 * import / export `.wwtheme.json` files - Wonderdraft `.wonderdraft_theme` files import too.
 * The work is editor/core/theme/themeFile.ts + automation/outputCommands.ts; this is chrome. */
import { useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import FileUploadIcon from '@mui/icons-material/FileUpload';
import SaveIcon from '@mui/icons-material/Save';
import { deleteEditorTheme } from '../../api/resources/editorThemes';
import { saveBytesAs } from '../../desktop/shell';
import { applyThemeFile } from '../../editor/core/automation/outputCommands';
import type { SavedTheme } from '../../editor/core/automation/outputCommands';
import { BUILTIN_THEMES } from '../../editor/core/theme/builtins';
import { parseColour, toHex } from '../../editor/core/theme/resolve';
import { builtinThemeFile, decodeThemeFile, encodeThemeFile, themeFileLook, themeFileName, themeFromDocument, THEME_GROUP_LABELS, THEME_GROUPS, type ThemeFile, type ThemeGroup } from '../../editor/core/theme/themeFile';
import { TEXTURE_FLAT } from '../../editor/core/theme/types';
import { createTheme, listThemes } from '../../editor/io/outputService';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';

type Pick = { kind: 'builtin'; id: string } | { kind: 'saved'; id: string };

function swatches(t: ThemeFile): string[] {
  const look = themeFileLook(t);
  const water = TEXTURE_FLAT.water[look.waterTexture] ?? TEXTURE_FLAT.water.none;
  const hex = (s: string) => toHex(parseColour(s) ?? [0, 0, 0, 1]);
  return [toHex(water), hex(look.groundColour), hex(look.coastColour), hex(look.outlineColour)];
}

export function ThemeManagerDialog({ open, onClose, onNotice }: { open: boolean; onClose: () => void; onNotice: (m: string, s?: 'success' | 'info' | 'warning' | 'error') => void }) {
  const editor = useEditor();
  const [saved, setSaved] = useState<SavedTheme[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [groups, setGroups] = useState<Set<ThemeGroup>>(() => new Set(THEME_GROUPS));
  const [saveName, setSaveName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; severity: 'success' | 'info' | 'warning' | 'error' } | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);

  // Saved themes are written by REST / automation / other tabs: refetch every time it opens.
  const refresh = () =>
    listThemes()
      .then((t) => {
        setSaved(t);
        setLoadError(null);
      })
      .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : String(e)));
  useEffect(() => {
    if (!open) return;
    setMessage(null);
    void refresh();
  }, [open]);

  const builtins = useMemo(() => BUILTIN_THEMES.map((t) => builtinThemeFile(t.id)!), []);
  const chosen: ThemeFile | null = !pick ? null : pick.kind === 'builtin' ? builtins.find((t) => t.baseThemeId === pick.id) ?? null : saved?.find((t) => t.id === pick.id)?.data ?? null;

  const apply = async () => {
    if (!chosen || !groups.size) return;
    setBusy(true);
    try {
      const n = await applyThemeFile(editor, chosen, THEME_GROUPS.filter((g) => groups.has(g)));
      setMessage({ text: n ? `Applied “${chosen.name}”${groups.size < THEME_GROUPS.length ? ` (${groups.size} of ${THEME_GROUPS.length} parts)` : ''}. Ctrl+Z undoes it.` : 'Nothing to change - the map already looks like that.', severity: n ? 'success' : 'info' });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : String(e), severity: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const saveCurrent = async () => {
    const name = saveName.trim();
    if (!name) return;
    setBusy(true);
    try {
      const t = await createTheme(themeFromDocument(editor.doc, name));
      setSaveName('');
      await refresh();
      setPick({ kind: 'saved', id: t.id });
      setMessage({ text: `Saved “${t.name}” - every map can use it now.`, severity: 'success' });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : String(e), severity: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const exportCurrent = async () => {
    const t = chosen ?? themeFromDocument(editor.doc, editor.name);
    const text = encodeThemeFile(t);
    try {
      const r = await saveBytesAs(new TextEncoder().encode(text), { suggestedName: themeFileName(t.name), filters: [{ name: 'WorldWatcher theme', extensions: ['json'] }] });
      if (r.saved) onNotice(`Exported “${t.name}”${r.filePath ? ` to ${r.filePath}` : ''}`, 'success');
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : String(e), severity: 'error' });
    }
  };

  const importFile = async (file: File) => {
    setBusy(true);
    try {
      const decoded = decodeThemeFile(await file.text(), file.name.replace(/\.(wwtheme\.json|json|wonderdraft_theme)$/i, ''));
      const t = await createTheme(decoded.theme);
      await refresh();
      setPick({ kind: 'saved', id: t.id });
      const from = decoded.source === 'wonderdraft' ? ' from Wonderdraft' : '';
      setMessage({ text: `Imported “${t.name}”${from}.${decoded.warnings.length ? ` ${decoded.warnings.join(' ')}` : ''}`, severity: decoded.warnings.length ? 'warning' : 'success' });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : String(e), severity: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (t: SavedTheme) => {
    try {
      await deleteEditorTheme(t.id);
      if (pick?.kind === 'saved' && pick.id === t.id) setPick(null);
      await refresh();
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : String(e), severity: 'error' });
    }
  };

  const card = (t: ThemeFile, p: Pick, extra?: React.ReactNode) => {
    const on = !!pick && pick.kind === p.kind && pick.id === p.id;
    return (
      <Box key={`${p.kind}:${p.id}`} sx={{ position: 'relative' }}>
        <ButtonBase
          onClick={() => setPick(p)}
          aria-pressed={on}
          data-testid={`theme-card-${p.kind}-${p.kind === 'saved' ? t.name : p.id}`}
          sx={{ width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'stretch', borderRadius: 1, border: 2, borderColor: on ? 'primary.main' : 'divider', overflow: 'hidden' }}
        >
          <Box sx={{ display: 'flex', height: su(22) }}>
            {swatches(t).map((c, i) => (
              <Box key={i} sx={{ flex: 1, bgcolor: c }} />
            ))}
          </Box>
          <Typography variant="caption" noWrap sx={{ px: 0.75, py: 0.25, textAlign: 'left' }}>
            {t.name}
          </Typography>
        </ButtonBase>
        {extra}
      </Box>
    );
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth data-testid="theme-manager">
      <DialogTitle>Themes</DialogTitle>
      <DialogContent dividers>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={3}>
          <Box sx={{ flex: 3, minWidth: 0 }}>
            <Typography variant="overline" color="text.secondary">
              Built-in
            </Typography>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))', gap: 1, mb: 2 }}>{builtins.map((t) => card(t, { kind: 'builtin', id: t.baseThemeId }))}</Box>
            <Typography variant="overline" color="text.secondary">
              Saved (every world)
            </Typography>
            {loadError && <Alert severity="error">{loadError}</Alert>}
            {saved && !saved.length && (
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                No saved themes yet. Save this map’s look below, or import a .wwtheme.json / Wonderdraft theme.
              </Typography>
            )}
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))', gap: 1 }}>
              {(saved ?? []).map((t) =>
                card(
                  t.data,
                  { kind: 'saved', id: t.id },
                  <Tooltip title="Delete this saved theme">
                    <IconButton size="small" onClick={() => void remove(t)} sx={{ position: 'absolute', top: 0, right: 0, bgcolor: 'background.paper', '&:hover': { bgcolor: 'background.paper' } }} aria-label={`Delete ${t.name}`}>
                      <DeleteOutlineIcon sx={{ fontSize: su(16) }} />
                    </IconButton>
                  </Tooltip>,
                ),
              )}
            </Box>
          </Box>
          <Box sx={{ flex: 2, minWidth: su(240) }}>
            <Typography variant="overline" color="text.secondary">
              Apply which parts
            </Typography>
            <Stack>
              <FormControlLabel
                control={<Checkbox size="small" checked={groups.size === THEME_GROUPS.length} indeterminate={groups.size > 0 && groups.size < THEME_GROUPS.length} onChange={(e) => setGroups(new Set(e.target.checked ? THEME_GROUPS : []))} />}
                label={<Typography variant="body2" sx={{ fontWeight: 600 }}>Everything</Typography>}
              />
              {THEME_GROUPS.map((g) => (
                <FormControlLabel
                  key={g}
                  sx={{ ml: 2 }}
                  control={
                    <Checkbox
                      size="small"
                      checked={groups.has(g)}
                      onChange={(e) =>
                        setGroups((s) => {
                          const n = new Set(s);
                          if (e.target.checked) n.add(g);
                          else n.delete(g);
                          return n;
                        })
                      }
                      slotProps={{ input: { 'data-testid': `theme-group-${g}` } as never }}
                    />
                  }
                  label={<Typography variant="body2">{THEME_GROUP_LABELS[g]}</Typography>}
                />
              ))}
            </Stack>
            <Button fullWidth variant="contained" sx={{ mt: 1 }} disabled={!chosen || !groups.size || busy} onClick={() => void apply()} data-testid="theme-apply">
              {chosen ? `Apply “${chosen.name}”` : 'Pick a theme'}
            </Button>
          </Box>
        </Stack>
        <Divider sx={{ my: 2 }} />
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'center' } }}>
          <TextField size="small" label="Save this map’s look as" value={saveName} onChange={(e) => setSaveName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void saveCurrent()} sx={{ flex: 1 }} slotProps={{ htmlInput: { 'data-testid': 'theme-save-name', maxLength: 200 } }} />
          <Button startIcon={<SaveIcon />} disabled={!saveName.trim() || busy} onClick={() => void saveCurrent()} data-testid="theme-save">
            Save theme
          </Button>
          <Button startIcon={<FileUploadIcon />} disabled={busy} onClick={() => fileInput.current?.click()} data-testid="theme-import">
            Import…
          </Button>
          <Tooltip title={chosen ? `Export “${chosen.name}”` : 'Export this map’s look'}>
            <Button startIcon={<FileDownloadIcon />} onClick={() => void exportCurrent()} data-testid="theme-export">
              Export…
            </Button>
          </Tooltip>
          <input
            ref={fileInput}
            type="file"
            accept=".json,.wwtheme.json,.wonderdraft_theme,application/json"
            hidden
            data-testid="theme-import-input"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void importFile(f);
            }}
          />
        </Stack>
        {message && (
          <Alert severity={message.severity} sx={{ mt: 2 }} data-testid="theme-message">
            {message.text}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
