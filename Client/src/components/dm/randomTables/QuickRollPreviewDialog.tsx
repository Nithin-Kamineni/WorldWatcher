import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CasinoIcon from '@mui/icons-material/Casino';
import RefreshIcon from '@mui/icons-material/Refresh';
import { useRandomTableStore } from '../../../store/useRandomTableStore';
import { initialSlotValues, rollResultText, type QuickRollSlot } from './quickRoll';
import { su } from '../../../theme/uiScale';

interface QuickRollPreviewDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  /** Changing this reloads the slots and rolls everything again (a preset switch). */
  loadKey: string;
  /** Resolves the tables to roll; `null` means the generator is not installed. */
  loadSlots: () => Promise<QuickRollSlot[] | null>;
  /** Tag ids every roll is constrained by (the builders' "guide the random choices"). */
  filterTagIds?: string[];
  /** Above the fields - preset chips and the like. */
  header?: ReactNode;
  /** Below the fields - e.g. the shop builder's stock list. */
  footer?: ReactNode;
  unavailableMessage: string;
  saveLabel: string;
  saveIcon?: ReactNode;
  /** Return false to keep the dialog open (a failed save). */
  onSave: (values: Record<string, string>, slots: QuickRollSlot[]) => void | boolean | Promise<void | boolean>;
  canSave?: (values: Record<string, string>) => boolean;
  /** Extra buttons left of Save: "Full form...", "Customise tables...". */
  extraActions?: (values: Record<string, string>, slots: QuickRollSlot[]) => ReactNode;
}

/** The one-screen version of the multi-table builders: open it and every table has already
 * been rolled, each result is an editable field with its own reroll, and Save is the only other
 * click. It replaces "pick tables -> continue -> roll all -> review -> continue -> add" for the
 * common case; the step-by-step wizards stay reachable through `extraActions` for when the DM
 * wants to steer the tables first. */
export function QuickRollPreviewDialog({
  open, onClose, title, subtitle, icon, loadKey, loadSlots, filterTagIds, header, footer,
  unavailableMessage, saveLabel, saveIcon, onSave, canSave, extraActions,
}: QuickRollPreviewDialogProps) {
  const roll = useRandomTableStore((s) => s.roll);
  const [slots, setSlots] = useState<QuickRollSlot[] | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [rolling, setRolling] = useState<Set<string>>(new Set());
  const [emptySlots, setEmptySlots] = useState<Set<string>>(new Set());
  const [unavailable, setUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  // The loader is usually an inline closure; keep the latest one without making every render
  // look like a new load request.
  const loadRef = useRef(loadSlots);
  loadRef.current = loadSlots;
  const filterKey = (filterTagIds ?? []).join(',');

  const rollSlot = useCallback(async (slot: QuickRollSlot) => {
    if (!slot.tableId) return;
    setRolling((current) => new Set(current).add(slot.key));
    const result = await roll(slot.tableId, filterKey ? { filter_tag_ids: filterKey.split(',') } : {});
    const text = rollResultText(result);
    setRolling((current) => { const next = new Set(current); next.delete(slot.key); return next; });
    setEmptySlots((current) => { const next = new Set(current); if (text) next.delete(slot.key); else next.add(slot.key); return next; });
    if (text) setValues((current) => ({ ...current, [slot.key]: text }));
  }, [roll, filterKey]);

  const rollAll = useCallback((list: QuickRollSlot[]) => Promise.all(list.filter((slot) => slot.tableId).map(rollSlot)), [rollSlot]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setSlots(null);
    setValues({});
    setEmptySlots(new Set());
    setUnavailable(false);
    setSaving(false);
    void loadRef.current().then((loaded) => {
      if (!active) return;
      if (!loaded) { setUnavailable(true); return; }
      setSlots(loaded);
      setValues(initialSlotValues(loaded));
      void rollAll(loaded);
    });
    return () => { active = false; };
  }, [open, loadKey, rollAll]);

  const busy = rolling.size > 0 || !slots;
  const allowed = !busy && !saving && (canSave ? canSave(values) : true);

  const save = async () => {
    if (!slots || !allowed) return;
    setSaving(true);
    const outcome = await onSave(values, slots);
    if (outcome === false) setSaving(false);
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth slotProps={{ paper: { sx: { borderRadius: 3 } } }}>
      <DialogTitle sx={{ pb: 1 }}>
        <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center' }}>
          {icon && (
            <Box sx={{ width: su(38), height: su(38), borderRadius: 2, bgcolor: 'primary.main', color: 'primary.contrastText', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
              {icon}
            </Box>
          )}
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
            <Typography variant="h6" sx={{ fontWeight: 800 }}>{title}</Typography>
            {subtitle && <Typography variant="body2" color="text.secondary">{subtitle}</Typography>}
          </Box>
          <Button
            size="small"
            variant="outlined"
            startIcon={rolling.size > 0 ? <CircularProgress size={su(14)} /> : <CasinoIcon />}
            disabled={busy}
            onClick={() => slots && void rollAll(slots)}
          >
            Reroll all
          </Button>
        </Stack>
      </DialogTitle>
      <DialogContent dividers>
        {header}
        {unavailable && <Alert severity="warning">{unavailableMessage}</Alert>}
        {!slots && !unavailable && <LinearProgress sx={{ my: 2 }} />}
        {slots && (
          <Stack spacing={1.25}>
            {slots.map((slot) => (
              <Stack key={slot.key} direction="row" spacing={0.75} sx={{ alignItems: 'flex-start' }}>
                <TextField
                  size="small"
                  fullWidth
                  label={slot.label}
                  value={values[slot.key] ?? ''}
                  placeholder={rolling.has(slot.key) ? 'Rolling…' : emptySlots.has(slot.key) ? 'Nothing matched - type your own' : ''}
                  multiline={slot.multiline}
                  minRows={slot.multiline ? 2 : undefined}
                  onChange={(event) => setValues((current) => ({ ...current, [slot.key]: event.target.value }))}
                  slotProps={{ inputLabel: { shrink: true } }}
                />
                {slot.tableId && (
                  <Tooltip title={`Reroll ${slot.label.toLowerCase()}`}>
                    <span>
                      <IconButton aria-label={`Reroll ${slot.label}`} color="primary" disabled={rolling.has(slot.key)} onClick={() => void rollSlot(slot)} sx={{ mt: 0.25 }}>
                        {rolling.has(slot.key) ? <CircularProgress size={su(18)} /> : <RefreshIcon fontSize="small" />}
                      </IconButton>
                    </span>
                  </Tooltip>
                )}
              </Stack>
            ))}
          </Stack>
        )}
        {footer}
      </DialogContent>
      <DialogActions sx={{ px: 2.5, py: 1.5 }}>
        <Button color="inherit" onClick={onClose}>Cancel</Button>
        <Box sx={{ flexGrow: 1 }} />
        {slots && extraActions?.(values, slots)}
        <Button variant="contained" startIcon={saving ? <CircularProgress size={su(16)} color="inherit" /> : saveIcon} disabled={!allowed} onClick={() => void save()}>
          {saveLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
