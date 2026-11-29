/** Universal VTT (`.dd2vtt`) export dialog (Phase 7, decision 7; import: useVttImport.tsx). The flows are
 * editor/io/vttIo.ts; the format is editor/core/battle/dd2vtt.ts. */
import { useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import LinearProgress from '@mui/material/LinearProgress';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { getActiveEditor } from '../../automation/activeEditor';
import { saveUrlAs } from '../../desktop/shell';
import { buildDd2vtt, VTT_DEFAULT_PX_PER_GRID, VTT_PX_PER_GRID_CHOICES } from '../../editor/core/battle/dd2vtt';
import { docFloors } from '../../editor/core/document/battle';
import { exportVttFloor } from '../../editor/io/vttIo';
import type { ExportProgress } from '../../editor/io/exporter';
import { useEditor } from './EditorContext';

const ALL = '__all__';
const VTT_FILTER = [{ name: 'Universal VTT map', extensions: ['dd2vtt'] }];
const mb = (n: number) => `${(n / 1048576).toFixed(n > 10 * 1048576 ? 0 : 1)} MB`;

/** File > Export "Universal VTT (.dd2vtt)…": the active floor by default, or every floor as one
 * file each, at a chosen px per square. */
export function VttExportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const editor = useEditor();
  const floors = docFloors(editor.doc);
  const [floor, setFloor] = useState<string>(editor.activeFloorId);
  const [ppg, setPpg] = useState<number>(VTT_DEFAULT_PX_PER_GRID);
  const [grid, setGrid] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const targets = floor === ALL ? floors.map((f) => f.id) : [floor];
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a preview of the document as the dialog opens
  const preview = useMemo(() => (open ? buildDd2vtt(editor.doc, targets[0] ?? floors[0].id, ppg) : null), [open, floor, ppg, editor]);

  const run = async () => {
    const active = getActiveEditor();
    if (!active || active.editor !== editor) {
      setError('The map is not on screen.');
      return;
    }
    setBusy(true);
    setError(null);
    setDone([]);
    const ac = new AbortController();
    abort.current = ac;
    const saved: string[] = [];
    try {
      for (let i = 0; i < targets.length; i++) {
        const name = floors.find((f) => f.id === targets[i])?.name ?? targets[i];
        const out = await exportVttFloor(editor, active.scene, { floorId: targets[i], pxPerGrid: ppg, grid }, (p) => setProgress({ ...p, message: targets.length > 1 ? `${name}: ${p.message}` : p.message }), ac.signal);
        const r = await saveUrlAs(out.url, { suggestedName: out.fileName, filters: VTT_FILTER });
        if (r.saved) saved.push(`${r.filePath ?? out.fileName} (${out.width} × ${out.height}, ${mb(out.bytes)})`);
      }
      setDone(saved.length ? saved : ['Not saved.']);
    } catch (e) {
      setError(e instanceof DOMException && e.name === 'AbortError' ? 'Export cancelled.' : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setProgress(null);
      abort.current = null;
    }
  };

  const s = preview?.summary;
  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth data-testid="vtt-export-dialog">
      <DialogTitle>Universal VTT export</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Typography variant="body2" color="text.secondary">
            A .dd2vtt file for Foundry (Universal Battlemap Importer), Arkenforge, Owlbear and others: the picture, walls, doors and lights.
          </Typography>
          {floors.length > 1 && (
            <TextField select size="small" label="Floor" value={floor} onChange={(e) => setFloor(e.target.value)} disabled={busy} slotProps={{ htmlInput: { 'data-testid': 'vtt-floor' } }}>
              {floors.map((f) => (
                <MenuItem key={f.id} value={f.id}>
                  {f.name}
                </MenuItem>
              ))}
              <MenuItem value={ALL}>All floors (one file each)</MenuItem>
            </TextField>
          )}
          <TextField select size="small" label="Pixels per square" value={ppg} onChange={(e) => setPpg(Number(e.target.value))} disabled={busy} helperText="VTTs slow down on huge pictures; 100 is a good default" slotProps={{ htmlInput: { 'data-testid': 'vtt-ppg' } }}>
            {[...new Set<number>([...VTT_PX_PER_GRID_CHOICES, Math.round(editor.doc.canvas.grid.pxPerSquare)])].sort((a, b) => a - b).map((v) => (
              <MenuItem key={v} value={v}>
                {v} px{v === Math.round(editor.doc.canvas.grid.pxPerSquare) ? ' (full size)' : ''}
              </MenuItem>
            ))}
          </TextField>
          <FormControlLabel control={<Checkbox size="small" checked={grid} onChange={(e) => setGrid(e.target.checked)} disabled={busy} />} label="Paint the grid into the picture (the VTT draws its own)" />
          {s && preview && (
            <Typography variant="body2" data-testid="vtt-summary">
              {preview.imageWidth} × {preview.imageHeight} px · {s.squares.x} × {s.squares.y} squares · {s.walls} wall{s.walls === 1 ? '' : 's'}, {s.doors} door{s.doors === 1 ? '' : 's'}, {s.lights} light{s.lights === 1 ? '' : 's'}
            </Typography>
          )}
          {!!s?.secretDoors && <Alert severity="info">{s.secretDoors} secret door{s.secretDoors === 1 ? '' : 's'} will be exported as closed doors - the format has no secret doors.</Alert>}
          {busy && (
            <Stack spacing={0.5}>
              <Typography variant="body2">{progress?.message ?? 'Starting…'}</Typography>
              <LinearProgress variant="determinate" value={Math.round((progress?.progress ?? 0) * 100)} />
            </Stack>
          )}
          {done.length > 0 && (
            <Alert severity="success" data-testid="vtt-export-done">
              {done.map((d) => (
                <div key={d}>{d}</div>
              ))}
            </Alert>
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        {busy ? (
          <Button onClick={() => abort.current?.abort()}>Cancel</Button>
        ) : (
          <Button onClick={onClose}>{done.length ? 'Close' : 'Cancel'}</Button>
        )}
        <Button variant="contained" onClick={() => void run()} disabled={busy} data-testid="vtt-export-run">
          {targets.length > 1 ? `Export ${targets.length} files` : 'Export'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
