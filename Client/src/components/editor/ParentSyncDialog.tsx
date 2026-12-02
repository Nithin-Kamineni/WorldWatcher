/** "Update the maps above <child>?" (Plan 12 S5, Plan/mockups/12-ui-previews.html preview 4).
 *
 * The DM sees this only when it matters: a clash (the same spot changed on this map AND on a map
 * above since the last sync), or when they asked with Map > "Push to parent…". Rows are the
 * plan's (core/atlas/parentSync.ts `planRows`): one per kind of change, with where it goes ("Goes
 * into Lowmarch only (too small for Varn)"), then one per clash with the two versions as pictures -
 * click the one that stays, or Merge. "Do this without asking when nothing clashes" is the map's
 * push-up switch (doc.parent.pushUp).
 *
 * `ParentSyncHost` (mounted once by EditorPage) also wires the sync into the page: flow-down when
 * the map opens, push-up after each save. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import FormControlLabel from '@mui/material/FormControlLabel';
import Typography from '@mui/material/Typography';
import type { Editor } from '../../editor/core/Editor';
import { planMapsToUpdate, planRows, rowDestination, type ClashPreview, type PushRow } from '../../editor/core/atlas/parentSync';
import { pushUpEnabled } from '../../editor/core/document/parentLink';
import {
  applyPushUp,
  dismissParentSync,
  exclusive,
  flowDownOnOpen,
  onParentSyncRequest,
  pushUpAfterSave,
  setPushUp,
  type ParentSyncRequest,
  type SyncDecision,
} from '../../editor/io/parentSyncIo';
import { su } from '../../theme/uiScale';
import { useEditor, useEditorVersion } from './EditorContext';

/** Runs the sync for the open editor and shows the dialog when it asks. */
export function ParentSyncHost() {
  const editor = useEditor();
  const [req, setReq] = useState<ParentSyncRequest | null>(null);
  useEffect(() => {
    // Flow down once the map is open; push up after every save. Neither can block or fail them.
    void flowDownOnOpen(editor);
    const offSaved = editor.onSaved(() => void pushUpAfterSave(editor));
    const offReq = onParentSyncRequest((r) => {
      if (r.editor === editor) setReq(r);
    });
    return () => {
      offSaved();
      offReq();
    };
  }, [editor]);
  if (!req) return null;
  return <ParentSyncDialog key={req.plan.levels.map((l) => l.changes.map((c) => c.id).join()).join('/')} editor={editor} request={req} onClose={() => setReq(null)} />;
}

function ParentSyncDialog({ editor, request, onClose }: { editor: Editor; request: ParentSyncRequest; onClose: () => void }) {
  useEditorVersion();
  const { plan } = request;
  const rows = useMemo(() => planRows(plan), [plan]);
  const [decisions, setDecisions] = useState<Record<string, SyncDecision>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const always = pushUpEnabled(editor.doc.parent);
  const maps = planMapsToUpdate(plan);

  const notNow = () => {
    if (busy) return;
    dismissParentSync(editor, plan);
    onClose();
  };

  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await exclusive(editor, () => applyPushUp(editor, decisions));
      editor.notify(out.updated.length ? `Updated ${joinNames(out.updated)}.` : 'The maps above already match.', 'success');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={notNow}
      maxWidth={false}
      data-testid="parent-sync-dialog"
      aria-labelledby="parent-sync-title"
      slotProps={{ paper: { sx: { width: su(620), maxWidth: 'calc(100vw - 32px)', bgcolor: 'editor.chrome', border: 1, borderColor: 'editor.chromeBorder', borderRadius: `${su(14)}px`, backgroundImage: 'none' } } }}
    >
      <Box sx={{ px: `${su(20)}px`, pt: `${su(18)}px`, pb: `${su(6)}px` }}>
        <Typography id="parent-sync-title" component="h2" sx={{ m: 0, fontSize: su(20), fontWeight: 600, fontFamily: (t) => t.palette.atlas.displayFont }}>
          Update the maps above {plan.child.name}?
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, fontSize: su(13) }}>
          Your edits will be shrunk into each map above, inside this area only.
        </Typography>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, px: `${su(20)}px`, py: `${su(10)}px`, fontSize: su(12.5), color: 'text.secondary' }} data-testid="parent-sync-chain">
        <Chip current>{plan.child.name}</Chip>
        {plan.chain.map((m) => (
          <Box key={m.projectId} component="span" sx={{ display: 'contents' }}>
            <Box component="span" aria-hidden sx={{ color: 'text.disabled' }}>
              →
            </Box>
            <Chip>{m.name}</Chip>
          </Box>
        ))}
      </Box>
      <Box sx={{ px: `${su(20)}px`, pb: 1, maxHeight: '55vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1 }}>
        {rows.map((r) => (
          <Row key={r.key} row={r} decision={r.clash ? (decisions[r.clash.id] ?? 'child') : 'child'} childName={plan.child.name} onDecide={(d) => r.clash && setDecisions((s) => ({ ...s, [r.clash!.id]: d }))} disabled={busy} />
        ))}
        {!rows.length && (
          <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
            Nothing to send up.
          </Typography>
        )}
        {error && (
          <Typography variant="body2" color="error" role="alert">
            {error}
          </Typography>
        )}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: `${su(20)}px`, py: `${su(12)}px`, borderTop: 1, borderColor: 'editor.chromeBorder' }}>
        <FormControlLabel
          sx={{ mr: 'auto', '& .MuiFormControlLabel-label': { fontSize: su(13) } }}
          control={<Checkbox size="small" checked={always} onChange={(e) => setPushUp(editor, e.target.checked)} slotProps={{ input: { 'data-testid': 'parent-sync-always' } as object }} />}
          label="Do this without asking when nothing clashes"
        />
        <Button onClick={notNow} disabled={busy} data-testid="parent-sync-not-now">
          Not now
        </Button>
        <Button variant="contained" onClick={() => void apply()} disabled={busy || !maps} data-testid="parent-sync-apply">
          {busy ? 'Updating…' : `Update ${maps} map${maps === 1 ? '' : 's'}`}
        </Button>
      </Box>
    </Dialog>
  );
}

function joinNames(names: string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function Chip({ current, children }: { current?: boolean; children: ReactNode }) {
  return (
    <Box
      component="span"
      sx={{
        px: `${su(10)}px`,
        py: `${su(3)}px`,
        borderRadius: 99,
        bgcolor: current ? 'warning.main' : 'action.hover',
        color: current ? 'warning.contrastText' : 'text.primary',
        fontWeight: current ? 600 : 400,
      }}
    >
      {children}
    </Box>
  );
}

function Row({ row, decision, childName, onDecide, disabled }: { row: PushRow; decision: SyncDecision; childName: string; onDecide: (d: SyncDecision) => void; disabled: boolean }) {
  const clash = row.clash;
  return (
    <Box
      data-testid={clash ? 'parent-sync-clash' : 'parent-sync-row'}
      data-change-id={clash?.id}
      sx={{ p: `${su(12)}px`, borderRadius: 1.5, border: 1, borderColor: clash ? 'warning.main' : 'editor.chromeBorder', bgcolor: clash ? 'action.hover' : 'transparent' }}
    >
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography sx={{ fontSize: su(14), fontWeight: 500 }}>{row.what}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ fontSize: su(12.5) }}>
            {clash ? `You also changed this on ${row.clashMap} since the last update. Which one stays?` : rowDestination(row)}
          </Typography>
        </Box>
        {!clash && (
          <Typography component="span" sx={{ fontSize: su(12), color: 'success.main', whiteSpace: 'nowrap' }}>
            No clash
          </Typography>
        )}
      </Box>
      {clash && (
        <>
          <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1.25, mt: 0.75 }}>
            <Pick testId="parent-sync-keep-parent" selected={decision === 'parent'} onClick={() => onDecide('parent')} disabled={disabled} caption={`${row.clashMap}'s version`} preview={clash.preview} side="parent" />
            <Pick testId="parent-sync-use-child" selected={decision === 'child'} onClick={() => onDecide('child')} disabled={disabled} caption={`${childName}'s version`} preview={clash.preview} side="child" />
          </Box>
          {clash.mergeable && (
            <Button size="small" sx={{ mt: 0.75 }} variant={decision === 'merge' ? 'contained' : 'text'} onClick={() => onDecide('merge')} disabled={disabled} data-testid="parent-sync-merge" aria-pressed={decision === 'merge'}>
              Merge both
            </Button>
          )}
        </>
      )}
    </Box>
  );
}

function Pick({ testId, selected, onClick, disabled, caption, preview, side }: { testId: string; selected: boolean; onClick: () => void; disabled: boolean; caption: string; preview?: ClashPreview; side: 'parent' | 'child' }) {
  return (
    <Box
      component="button"
      type="button"
      data-testid={testId}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      sx={{
        p: 0,
        m: 0,
        position: 'relative',
        cursor: 'pointer',
        borderRadius: 1,
        overflow: 'hidden',
        border: 2,
        borderColor: selected ? 'warning.main' : 'transparent',
        bgcolor: 'atlas.parchment',
        height: su(110),
        font: 'inherit',
        '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 },
      }}
    >
      {preview ? <Thumb preview={preview} side={side} /> : null}
      <Box component="span" sx={{ position: 'absolute', left: 6, bottom: 6, fontSize: su(11), bgcolor: 'rgba(0,0,0,0.6)', color: '#fff', px: 0.75, borderRadius: 0.5 }}>
        {caption}
        {selected ? ' ✓' : ''}
      </Box>
    </Box>
  );
}

/** A tile thumbnail, coloured by what the layer is (coast = land over sea, heights = grey, paint =
 * its own colours over parchment). Map geometry - not scaled with the UI. */
function Thumb({ preview, side }: { preview: ClashPreview; side: 'parent' | 'child' }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const n = preview.size;
    const src = side === 'parent' ? preview.parent : preview.child;
    const img = new ImageData(n, n);
    const [lo, hi] = RAMPS[preview.layerKind] ?? RAMPS.land!;
    for (let i = 0; i < n * n; i++) {
      const o = i * 4;
      if (preview.channels === 4) {
        const a = src[o + 3] / 255;
        img.data[o] = src[o] + 230 * (1 - a);
        img.data[o + 1] = src[o + 1] + 220 * (1 - a);
        img.data[o + 2] = src[o + 2] + 198 * (1 - a);
      } else {
        const t = src[i] / 255;
        img.data[o] = lo[0] + (hi[0] - lo[0]) * t;
        img.data[o + 1] = lo[1] + (hi[1] - lo[1]) * t;
        img.data[o + 2] = lo[2] + (hi[2] - lo[2]) * t;
      }
      img.data[o + 3] = 255;
    }
    c.width = n;
    c.height = n;
    c.getContext('2d')?.putImageData(img, 0, 0);
  }, [preview, side]);
  return <canvas ref={ref} style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover', imageRendering: 'auto' }} />;
}

const RAMPS: Partial<Record<string, [[number, number, number], [number, number, number]]>> = {
  land: [[58, 92, 118], [214, 196, 150]],
  freshwater: [[214, 196, 150], [70, 130, 170]],
  unexplored: [[214, 196, 150], [30, 28, 34]],
  elevation: [[40, 40, 40], [240, 240, 240]],
  texturePaint: [[214, 196, 150], [96, 128, 70]],
  colourPaint: [[214, 196, 150], [96, 128, 70]],
};
