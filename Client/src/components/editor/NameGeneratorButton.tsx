import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Popover from '@mui/material/Popover';
import Select from '@mui/material/Select';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CasinoIcon from '@mui/icons-material/Casino';
import { NAME_KINDS, type NameKind } from '../../editor/core/document/labels';
import { NAME_KIND_LABEL, labelUi } from '../../editor/core/labels/labelActions';
import { generateName, nameSource, nextNameSeed, type NameTableInfo } from '../../editor/core/labels/names';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';

/** "Generate name" (Plan/03 §8, Plan/05 §5): rolls a random table tagged `names:<kind>` - the
 * preset's kind by default - SEEDED (labels/names.ts), so Reroll is the next seed and the same
 * seed gives the same name. Tables are ranked by how useful they've proven (accepting a name is a
 * table use). Used by the label options panel and the in-place editor's toolbar. */
export function NameGeneratorButton({ kind, onAccept, size = 'small', testId = 'name-generator' }: { kind: NameKind; onAccept: (text: string) => void; size?: 'small' | 'medium'; testId?: string }) {
  const editor = useEditor();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [k, setK] = useState<NameKind>(kind);
  const [tables, setTables] = useState<NameTableInfo[] | null>(null);
  const [tableId, setTableId] = useState<string>('');
  const [seed, setSeed] = useState(() => labelUi(editor).nameSeed);
  const [result, setResult] = useState<{ text: string; tableId: string; tableName: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = !!anchor;
  const hasSource = !!nameSource(editor);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const src = nameSource(editor);
    if (!src) return;
    setTables(null);
    src
      .tables(k)
      .then((ts) => !cancelled && setTables(ts))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [editor, k, open]);

  useEffect(() => {
    if (!open || !tables) return;
    let cancelled = false;
    setBusy(true);
    setError(null);
    generateName(editor, k, seed, tableId || undefined)
      .then((r) => {
        if (cancelled) return;
        setResult(r);
        if (!r) setError(tables.length ? 'That table gave nothing - try another.' : `No tables are tagged names:${k} yet.`);
      })
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => !cancelled && setBusy(false));
    return () => {
      cancelled = true;
    };
  }, [editor, k, seed, tableId, tables, open]);

  const reroll = () => {
    const next = nextNameSeed(seed);
    labelUi(editor).nameSeed = next;
    setSeed(next);
  };
  const accept = () => {
    if (!result) return;
    nameSource(editor)?.recordUse?.(result.tableId);
    reroll(); // the next open offers a fresh name
    setAnchor(null);
    onAccept(result.text);
  };

  return (
    <>
      <Tooltip title={hasSource ? `Generate a ${NAME_KIND_LABEL[kind].toLowerCase()} name from your random tables` : 'Name generator unavailable'}>
        <span>
          <IconButton
            size={size}
            aria-label="Generate name"
            data-testid={testId}
            disabled={!hasSource}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              setK(kind);
              setTableId('');
              setAnchor(e.currentTarget);
            }}
            sx={{ width: su(30), height: su(30) }}
          >
            <CasinoIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Popover
        open={open}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { sx: { p: 1.5, width: su(320) }, 'data-testid': `${testId}-popover` } as Record<string, unknown> }}
      >
        <Stack spacing={1}>
          <Stack direction="row" sx={{ gap: 1 }}>
            <Select size="small" value={k} onChange={(e) => (setK(e.target.value as NameKind), setTableId(''))} sx={{ flex: '0 0 auto', fontSize: 'caption.fontSize' }} inputProps={{ 'aria-label': 'Name kind' }} data-testid={`${testId}-kind`}>
              {NAME_KINDS.map((nk) => (
                <MenuItem key={nk} value={nk} dense>
                  {NAME_KIND_LABEL[nk]}
                </MenuItem>
              ))}
            </Select>
            <Select
              size="small"
              displayEmpty
              value={tableId}
              onChange={(e) => setTableId(e.target.value)}
              sx={{ flex: 1, minWidth: 0, fontSize: 'caption.fontSize' }}
              inputProps={{ 'aria-label': 'Name table' }}
              data-testid={`${testId}-table`}
              renderValue={(v) => (v ? (tables?.find((t) => t.id === v)?.name ?? '…') : `Most useful${tables?.[0] ? ` (${tables[0].name})` : ''}`)}
            >
              <MenuItem value="" dense>
                Most useful
              </MenuItem>
              {(tables ?? []).map((t) => (
                <MenuItem key={t.id} value={t.id} dense>
                  {t.name}
                </MenuItem>
              ))}
            </Select>
          </Stack>
          <Box sx={{ minHeight: su(44), display: 'flex', alignItems: 'center', justifyContent: 'center', bgcolor: 'action.hover', borderRadius: 1, px: 1 }}>
            <Typography variant="h6" data-testid={`${testId}-result`} sx={{ textAlign: 'center', opacity: busy ? 0.5 : 1 }}>
              {result?.text ?? (error ? '' : '…')}
            </Typography>
          </Box>
          {(error || result) && (
            <Typography variant="caption" color={error ? 'warning.main' : 'text.secondary'}>
              {error ?? `From "${result!.tableName}"`}
            </Typography>
          )}
          <Stack direction="row" sx={{ justifyContent: 'flex-end', gap: 1 }}>
            <Button size="small" onClick={reroll} disabled={busy} data-testid={`${testId}-reroll`}>
              Reroll
            </Button>
            <Button size="small" variant="contained" onClick={accept} disabled={busy || !result} data-testid={`${testId}-use`}>
              Use name
            </Button>
          </Stack>
        </Stack>
      </Popover>
    </>
  );
}
