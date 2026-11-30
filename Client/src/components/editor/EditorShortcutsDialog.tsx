import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import SearchIcon from '@mui/icons-material/Search';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import KeyboardIcon from '@mui/icons-material/Keyboard';
import TourIcon from '@mui/icons-material/Tour';
import { FIXED_KEYS } from '../../editor/core/keymap/bindings';
import { keyFromEvent } from '../../editor/core/keymap/keys';
import { MODE_PHRASE, effectiveKey, isCustomised, resetBinding, setBinding, type BindingDef, type BindingMode, type Clash, type KeyMode } from '../../editor/core/keymap/keymap';
import { useEditorChromeStore } from '../../store/useEditorChromeStore';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { editorBindingDefs } from './editorKeymap';
import { startEditorTour } from './editorTour';

/** One key cap per chord part: "Ctrl" "Shift" "W". */
export function KeyCaps({ chord, dim }: { chord: string; dim?: boolean }) {
  if (!chord) return <Typography component="span" variant="caption" color="text.disabled">no key</Typography>;
  const parts = chord === '+' ? ['+'] : chord.endsWith('++') ? [...chord.slice(0, -2).split('+'), '+'] : chord.split('+');
  return (
    <Box component="span" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', opacity: dim ? 0.6 : 1 }}>
      {parts.map((p, i) => (
        <Box
          key={i}
          component="kbd"
          sx={{
            fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
            fontSize: su(12),
            lineHeight: 1,
            minWidth: su(22),
            textAlign: 'center',
            px: 0.75,
            py: 0.5,
            borderRadius: 1,
            border: 1,
            borderColor: 'divider',
            borderBottomWidth: 2,
            bgcolor: 'action.hover',
            color: 'text.primary',
          }}
        >
          {p}
        </Box>
      ))}
    </Box>
  );
}

type Pending = { id: string; key: string; mode: BindingMode; clashes: Clash[]; message: string };

/** The `?` sheet (Plan/06 §2, Phase 9 P1): every remappable key for this map's tools and actions,
 * live, grouped like the rail - click a key to change it (one binding per key per mode; a clash
 * asks to swap), reset one or all; the fixed keys below. It IS the editor's hotkey Preferences. */
export function EditorShortcutsDialog() {
  const editor = useEditor();
  const open = useEditorChromeStore((s) => s.shortcutsOpen);
  const focusId = useEditorChromeStore((s) => s.shortcutsFocus);
  const close = useEditorChromeStore((s) => s.closeShortcuts);
  const keymap = useEditorUiStore((s) => s.keymap);
  const setKeymap = useEditorUiStore((s) => s.setKeymap);
  const defs = editorBindingDefs(editor);
  const [mode, setMode] = useState<KeyMode>(editor.doc.mode);
  const [scope, setScope] = useState<'mode' | 'both'>('both');
  const [query, setQuery] = useState('');
  const [recording, setRecording] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const rowRefs = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    if (!open) return;
    setMode(editor.doc.mode);
    setRecording(null);
    setError(null);
    setQuery('');
  }, [open, editor]);

  useEffect(() => {
    if (open && focusId) requestAnimationFrame(() => rowRefs.current.get(focusId)?.scrollIntoView({ block: 'center' }));
  }, [open, focusId]);

  const apply = (id: string, key: string, m: BindingMode, swap: boolean) => {
    const res = setBinding(defs, useEditorUiStore.getState().keymap, id, key, m, { swap });
    if (res.ok) {
      setKeymap(res.overrides);
      setError(null);
      setFlash(id);
      window.setTimeout(() => setFlash((f) => (f === id ? null : f)), 1200);
    } else if (res.reason === 'clash') setPending({ id, key, mode: m, clashes: res.clashes, message: res.message });
    else setError({ id, message: res.message });
  };

  // Recording: the next key press (capture phase, so the editor never sees it) becomes the key.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecording(null);
        return;
      }
      const id = recording;
      const def = defs.find((d) => d.id === id);
      if (e.key === 'Backspace' && def) {
        setRecording(null);
        apply(id, '', scope === 'both' ? 'both' : mode, false);
        return;
      }
      const key = keyFromEvent(e);
      if (!key) return; // a bare modifier: keep listening
      setRecording(null);
      apply(id, key, scope === 'both' ? 'both' : mode, false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, scope, mode, defs]);

  // Esc closes the sheet even when focus fell back to the page (after the clash prompt closed).
  useEffect(() => {
    if (!open || recording || pending || confirmReset) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, recording, pending, confirmReset, close]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const shown = defs.filter((d) => d.modes.includes(mode) && (!q || d.label.toLowerCase().includes(q) || (d.hint ?? '').toLowerCase().includes(q) || effectiveKey(d, keymap, mode).toLowerCase() === q));
    const out = new Map<string, BindingDef[]>();
    for (const d of shown) out.set(d.group, [...(out.get(d.group) ?? []), d]);
    return [...out.entries()];
  }, [defs, keymap, mode, query]);

  const anyCustom = Object.keys(keymap).length > 0;
  const pendingDef = pending ? defs.find((d) => d.id === pending.id) : undefined;

  return (
    <>
      <Dialog open={open} onClose={() => (recording ? setRecording(null) : close())} maxWidth="md" fullWidth data-testid="shortcuts-dialog" slotProps={{ paper: { sx: { borderRadius: 3, height: 'min(86vh, 900px)' } } }}>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1.5, pb: 1 }}>
          <KeyboardIcon color="primary" />
          <Box sx={{ flex: 1 }}>
            <Typography variant="h6" component="span" sx={{ fontWeight: 700 }}>
              Keyboard shortcuts
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Click a key to change it - saved on this PC. Ctrl+K finds any command by name.
            </Typography>
          </Box>
        </DialogTitle>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, px: 3, pb: 1.5 }}>
          <TextField
            size="small"
            placeholder="Search actions or keys"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            sx={{ flex: '1 1 220px' }}
            slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }, htmlInput: { 'data-testid': 'shortcuts-search' } }}
          />
          <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_, v) => v && setMode(v)} aria-label="Map mode">
            <ToggleButton value="atlas" data-testid="shortcuts-mode-atlas">Atlas maps</ToggleButton>
            <ToggleButton value="battlemap" data-testid="shortcuts-mode-battlemap">Battlemaps</ToggleButton>
          </ToggleButtonGroup>
          <Tooltip title="Most keys mean the same thing in both map modes; W / Shift+W / O are different tools in each.">
            <ToggleButtonGroup size="small" exclusive value={scope} onChange={(_, v) => v && setScope(v)} aria-label="Change keys for">
              <ToggleButton value="both" data-testid="shortcuts-scope-both">Change in both modes</ToggleButton>
              <ToggleButton value="mode" data-testid="shortcuts-scope-mode">{mode === 'atlas' ? 'Atlas only' : 'Battlemaps only'}</ToggleButton>
            </ToggleButtonGroup>
          </Tooltip>
        </Box>
        <DialogContent dividers sx={{ py: 1 }}>
          {groups.length === 0 && (
            <Typography variant="body2" color="text.secondary" sx={{ p: 3, textAlign: 'center' }}>
              Nothing matches "{query}".
            </Typography>
          )}
          {groups.map(([group, rows]) => (
            <Box key={group} sx={{ mb: 1.5 }}>
              <Typography variant="overline" color="text.secondary" sx={{ display: 'block', letterSpacing: 1, mt: 0.5 }}>
                {group}
              </Typography>
              {rows.map((d) => {
                const key = effectiveKey(d, keymap, mode);
                const custom = isCustomised(d, keymap, mode);
                const rec = recording === d.id;
                return (
                  <Fragment key={d.id}>
                    <Box
                      ref={(el: HTMLElement | null) => {
                        if (el) rowRefs.current.set(d.id, el);
                        else rowRefs.current.delete(d.id);
                      }}
                      data-testid={`shortcut-row-${d.id}`}
                      sx={{
                        display: 'grid',
                        gridTemplateColumns: '1fr auto auto',
                        alignItems: 'center',
                        gap: 1,
                        px: 1,
                        py: 0.5,
                        borderRadius: 1.5,
                        bgcolor: (t) => (flash === d.id ? alpha(t.palette.success.main, 0.2) : focusId === d.id ? t.palette.action.selected : 'transparent'),
                        transition: 'background-color 600ms ease',
                        '&:hover': { bgcolor: (t) => (flash === d.id ? alpha(t.palette.success.main, 0.2) : t.palette.action.hover) },
                      }}
                    >
                      <Box sx={{ minWidth: 0 }}>
                        <Typography variant="body2" sx={{ fontWeight: 500 }} noWrap>
                          {d.label}
                        </Typography>
                        {d.hint && (
                          <Typography variant="caption" color="text.secondary" noWrap component="div" title={d.hint}>
                            {d.hint}
                          </Typography>
                        )}
                      </Box>
                      <Tooltip title={rec ? 'Press the new key - Esc cancels, Backspace removes the key' : 'Change this key'}>
                        <ButtonBase
                          onClick={() => {
                            setError(null);
                            setRecording(rec ? null : d.id);
                          }}
                          data-testid={`shortcut-key-${d.id}`}
                          data-key={key}
                          aria-label={`${d.label}: ${key || 'no key'}. Change`}
                          sx={{
                            minWidth: su(120),
                            justifyContent: 'flex-end',
                            px: 1,
                            py: 0.5,
                            borderRadius: 1.5,
                            border: 1,
                            borderStyle: rec ? 'solid' : 'dashed',
                            borderColor: rec ? 'primary.main' : 'transparent',
                            '&:hover, &.Mui-focusVisible': { borderColor: 'divider' },
                          }}
                        >
                          {rec ? (
                            <Typography variant="caption" color="primary" sx={{ fontWeight: 600, animation: 'wwPulse 1.2s ease-in-out infinite', '@keyframes wwPulse': { '50%': { opacity: 0.45 } } }}>
                              Press a key…
                            </Typography>
                          ) : (
                            <KeyCaps chord={key} />
                          )}
                        </ButtonBase>
                      </Tooltip>
                      <Tooltip title={custom ? `Back to ${effectiveKey(d, {}, mode) || 'no key'}` : 'Default key'}>
                        <span>
                          <IconButton size="small" disabled={!custom} onClick={() => setKeymap(resetBinding(keymap, d.id))} aria-label={`Reset ${d.label}`} data-testid={`shortcut-reset-${d.id}`}>
                            <RestartAltIcon fontSize="small" />
                          </IconButton>
                        </span>
                      </Tooltip>
                    </Box>
                    {error?.id === d.id && (
                      <Alert severity="warning" onClose={() => setError(null)} sx={{ my: 0.5, py: 0 }} data-testid="shortcut-error">
                        {error.message}
                      </Alert>
                    )}
                  </Fragment>
                );
              })}
            </Box>
          ))}
          {!query && (
            <Box sx={{ mt: 1 }}>
              <Typography variant="overline" color="text.secondary" sx={{ display: 'block', letterSpacing: 1 }}>
                Always (not remappable)
              </Typography>
              {FIXED_KEYS.map((f) => (
                <Box key={f.label} sx={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 1, px: 1, py: 0.5 }}>
                  <Typography variant="body2">{f.label}</Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'ui-monospace, Consolas, monospace' }}>
                    {f.keys}
                  </Typography>
                </Box>
              ))}
            </Box>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3 }}>
          <Tooltip title={anyCustom ? 'Every key back to its default' : 'All keys are the defaults'}>
            <span>
              <Button color="inherit" startIcon={<RestartAltIcon />} disabled={!anyCustom} onClick={() => setConfirmReset(true)} data-testid="shortcuts-reset-all">
                Reset all
              </Button>
            </span>
          </Tooltip>
          <Button
            color="inherit"
            startIcon={<TourIcon />}
            onClick={() => {
              close();
              startEditorTour(editor.doc.mode);
            }}
            data-testid="shortcuts-tour"
          >
            Take the tour
          </Button>
          <Box sx={{ flex: 1 }} />
          <Button variant="contained" onClick={close}>
            Done
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!pending} onClose={() => setPending(null)} maxWidth="xs" fullWidth data-testid="shortcut-clash">
        <DialogTitle>Key already in use</DialogTitle>
        <DialogContent>
          <DialogContentText component="div">
            <Typography sx={{ fontWeight: 600, mb: 1 }} data-testid="shortcut-clash-message">
              {pending?.message}
            </Typography>
            {pending && pendingDef && (
              <Typography variant="body2" color="text.secondary">
                Swap gives {[...new Set(pending.clashes.map((c) => c.label))].join(' and ')}{' '}
                {(() => {
                  const old = [...new Set(pending.clashes.map((c) => effectiveKey(pendingDef, keymap, c.mode)))].filter(Boolean);
                  return old.length ? `${pendingDef.label}'s old key (${old.join(' / ')})` : 'no key';
                })()}{' '}
                {pending.clashes.length === 1 ? MODE_PHRASE[pending.clashes[0].mode] : ''}.
              </Typography>
            )}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPending(null)} data-testid="shortcut-clash-cancel">
            Cancel
          </Button>
          <Button
            variant="contained"
            autoFocus
            onClick={() => {
              const p = pending;
              setPending(null);
              if (p) apply(p.id, p.key, p.mode, true);
            }}
            data-testid="shortcut-clash-swap"
          >
            Swap keys
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={confirmReset} onClose={() => setConfirmReset(false)} maxWidth="xs">
        <DialogTitle>Reset every key?</DialogTitle>
        <DialogContent>
          <DialogContentText>All your changed keys go back to the defaults, in both map modes.</DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmReset(false)}>Cancel</Button>
          <Button
            variant="contained"
            color="warning"
            onClick={() => {
              setConfirmReset(false);
              setKeymap({});
            }}
            data-testid="shortcuts-reset-all-confirm"
          >
            Reset all
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
