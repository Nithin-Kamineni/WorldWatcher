/** The command palette's argument form, confirm step and Assign-key dialog (Phase 9; Plan/11 UI6,
 * ED9a 2). A form command's fields are generated from its JSON schema (`paletteForms.ts`); a field
 * that names something on the map is a PICKER (`palettePickers.ts`): a layer, a theme, a floor,
 * "the selection", "Pick on the map…", a snapshot, a faction, a stamp... The same form either runs
 * the command or freezes its arguments for a key (`cmd.<name>`), and a command with a `confirm`
 * asks inside the dialog first. Everything runs through `paletteRun.ts`, the one path a palette
 * row, a confirm and a bound key share. */
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Alert from '@mui/material/Alert';
import Autocomplete, { type AutocompleteRenderInputParams } from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import KeyboardIcon from '@mui/icons-material/Keyboard';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import AdsClickIcon from '@mui/icons-material/AdsClick';
import type { Editor } from '../../editor/core/Editor';
import { ACTIVE_LAYER, SELECTION, SHOWN_FLOOR, argsFromForm, describeFrozenArgs, itemNoun, shortDescription, type FormField, type PickerSpec } from '../../editor/core/automation/paletteForms';
import { createPickerResolver, floorChoices, itemName, layerChoices, pickItemAt, pickerDefault, selectionIds } from '../../editor/core/automation/palettePickers';
import { commandBindingId, editorBindings, type CommandKey } from '../../editor/core/keymap/bindings';
import { setBinding, type Clash } from '../../editor/core/keymap/keymap';
import { keyFromEvent } from '../../editor/core/keymap/keys';
import { setMapPick, subscribeMapPick, mapPick } from '../../editor/core/tools/mapPick';
import { BUILTIN_THEMES } from '../../editor/core/theme';
import { ART_STYLES } from '../../editor/core/assets/styles';
import type { PinEntityType } from '../../editor/core/document/pins';
import { useEditorChromeStore, type AssignKeyRequest } from '../../store/useEditorChromeStore';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { su } from '../../theme/uiScale';
import { useEditor } from './EditorContext';
import { EntityPicker } from './EntityPicker';
import { KeyCaps } from './EditorShortcutsDialog';
import { commandSchema, confirmFor, formFieldsFor, frozenValueName, queryRegistry, runRegistryCommand } from './paletteRun';

type Option = { id: string; name: string };

/** The palette's form / confirm dialog. Hidden (not closed) while a "Pick on the map…" is armed. */
export function EditorPaletteForm({ worldId }: { worldId: string }) {
  const editor = useEditor();
  const req = useEditorChromeStore((s) => s.paletteForm);
  const close = useEditorChromeStore((s) => s.closePaletteForm);
  const openAssign = useEditorChromeStore((s) => s.openAssignKey);
  const cmd = useMemo(() => (req ? commandSchema(req.name) : undefined), [req]);
  const fields = useMemo<FormField[]>(() => (cmd ? formFieldsFor(cmd) : []), [cmd]);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ args: Record<string, unknown>; message: string } | null>(null);
  const [picking, setPicking] = useState<string | null>(null);

  useEffect(() => {
    if (!cmd) return;
    const init: Record<string, unknown> = {};
    for (const f of fields) {
      if (f.kind === 'picker') init[f.name] = pickerDefault(editor, f);
      else if (f.default !== undefined) init[f.name] = f.kind === 'boolean' ? !!f.default : String(f.default);
    }
    setValues(init);
    setErrors({});
    setBusy(false);
    setConfirm(req?.confirm ?? null);
    setPicking(null);
  }, [cmd, fields, editor, req]);

  // Closing the form (or switching command) disarms a pending map pick.
  useEffect(() => () => setMapPick(editor, null), [editor, req]);

  if (!req || !cmd) return null;
  const assignMode = req.mode === 'assign';
  const set = (name: string, v: unknown) => setValues((x) => ({ ...x, [name]: v }));

  const run = (args: Record<string, unknown>) => {
    setBusy(true);
    void runRegistryCommand(editor, cmd.name, args).then((err) => {
      setBusy(false);
      if (err) {
        setConfirm(null);
        setErrors({ _: err });
      } else close();
    });
  };

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (confirm) return run(confirm.args);
    const { args, frozen, errors: errs } = argsFromForm(cmd.args, fields, values, createPickerResolver(editor));
    if (assignMode) {
      // A key keeps the sentinels ("the selection"), so an empty selection today is fine.
      const keyErrs = Object.fromEntries(Object.entries(errs).filter(([k]) => !(k in frozen) || !isSentinelValue(values[k])));
      setErrors(keyErrs);
      if (Object.keys(keyErrs).length) return;
      openAssign({ name: cmd.name, title: req.title, args: frozen, summary: describe(editor, fields, frozen) });
      return;
    }
    setErrors(errs);
    if (Object.keys(errs).length) return;
    const message = confirmFor(editor, cmd.name, args);
    if (message) return setConfirm({ args, message });
    run(args);
  };

  const assignInstead = () => {
    const { frozen } = argsFromForm(cmd.args, fields, values, createPickerResolver(editor));
    openAssign({ name: cmd.name, title: req.title, args: frozen, summary: describe(editor, fields, frozen) });
  };

  const startPick = (f: FormField) => {
    const p = f.picker as Extract<PickerSpec, { type: 'item' }>;
    setPicking(f.name);
    setMapPick(editor, {
      hint: `Click ${/^[aeiou]/i.test(itemNoun(p.item)) ? 'an' : 'a'} ${itemNoun(p.item).toLowerCase()} on the map`,
      onPick: (s) => {
        const id = pickItemAt(editor, p.item, s.x, s.y, 8 / Math.max(1e-6, editor.camera.zoom || 1));
        if (!id) {
          editor.notify(`No ${itemNoun(p.item).toLowerCase()} there - click on one, or Esc to go back.`, 'info');
          return false;
        }
        set(f.name, p.multiple ? [id] : id);
        setErrors((x) => ({ ...x, [f.name]: '' }));
        setPicking(null);
        return true;
      },
    });
  };

  return (
    <>
      <Dialog open={!picking} onClose={busy ? undefined : close} maxWidth="xs" fullWidth data-testid="palette-form" slotProps={{ paper: { sx: { borderRadius: 3 } } }}>
        <Box component="form" onSubmit={submit} noValidate>
          <DialogTitle sx={{ pb: 0.5 }}>{assignMode ? `Assign a key: ${req.title}` : req.title}</DialogTitle>
          <DialogContent>
            {confirm ? (
              <Alert severity="warning" data-testid="palette-confirm" sx={{ mt: 1 }}>
                {confirm.message}
              </Alert>
            ) : (
              <>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  {assignMode ? 'Choose what the key runs with. "The selection" and "the active layer" mean whatever they are when you press it.' : shortDescription(req.description, 220)}
                </Typography>
                <Stack spacing={2}>
                  {fields.map((f, i) => (
                    <FieldControl key={f.name} editor={editor} worldId={worldId} field={f} autoFocus={i === 0} value={values[f.name]} error={errors[f.name]} onChange={(v) => set(f.name, v)} onPick={() => startPick(f)} />
                  ))}
                </Stack>
              </>
            )}
            {errors._ && (
              <Alert severity="error" sx={{ mt: 2 }} data-testid="palette-form-error">
                {errors._}
              </Alert>
            )}
          </DialogContent>
          <DialogActions>
            {!confirm && !assignMode && (
              <Button onClick={assignInstead} disabled={busy} startIcon={<KeyboardIcon />} data-testid="palette-form-assign" sx={{ mr: 'auto', textTransform: 'none' }}>
                Assign key…
              </Button>
            )}
            <Button onClick={close} disabled={busy} data-testid="palette-form-cancel">
              Cancel
            </Button>
            <Button
              type="submit"
              variant="contained"
              color={confirm ? 'warning' : 'primary'}
              startIcon={assignMode ? <KeyboardIcon /> : <PlayArrowIcon />}
              disabled={busy}
              autoFocus={!!confirm}
              data-testid={confirm ? 'palette-confirm-run' : 'palette-form-run'}
            >
              {busy ? 'Running…' : confirm ? 'Confirm' : assignMode ? 'Choose a key…' : 'Run'}
            </Button>
          </DialogActions>
        </Box>
      </Dialog>
      {picking && <MapPickHint editor={editor} onCancel={() => setPicking(null)} />}
    </>
  );
}

const isSentinelValue = (v: unknown) => v === SELECTION || v === ACTIVE_LAYER || v === SHOWN_FLOOR;

function describe(editor: Editor, fields: readonly FormField[], frozen: Record<string, unknown>): string {
  return describeFrozenArgs(fields, frozen, (f, v) => frozenValueName(editor, f, v));
}

/** One form field. Pickers get a control that names things, never an id box. */
function FieldControl({ editor, worldId, field: f, value, error, autoFocus, onChange, onPick }: { editor: Editor; worldId: string; field: FormField; value: unknown; error?: string; autoFocus: boolean; onChange: (v: unknown) => void; onPick: () => void }) {
  const help = error || f.description;
  const testid = `palette-field-${f.name}`;
  if (f.kind === 'boolean')
    return (
      <FormControlLabel
        control={<Switch checked={value === true} onChange={(_, v) => onChange(v)} slotProps={{ input: { 'data-testid': testid } as Record<string, unknown> }} />}
        label={
          <Box>
            <Typography variant="body2">{f.label}</Typography>
            {help && (
              <Typography variant="caption" color={error ? 'error' : 'text.secondary'}>
                {shortDescription(help, 140)}
              </Typography>
            )}
          </Box>
        }
      />
    );
  if (f.kind === 'picker' && f.picker) return <PickerControl editor={editor} worldId={worldId} field={f} picker={f.picker} value={value} error={error} autoFocus={autoFocus} onChange={onChange} onPick={onPick} />;
  return (
    <TextField
      select={f.kind === 'enum'}
      size="small"
      label={f.label}
      required={f.required}
      autoFocus={autoFocus}
      value={(value as string | undefined) ?? ''}
      onChange={(e) => onChange(e.target.value)}
      error={!!error}
      helperText={help ? shortDescription(help, 160) : undefined}
      type={f.kind === 'number' || f.kind === 'integer' ? 'number' : 'text'}
      slotProps={{ htmlInput: { 'data-testid': testid, min: f.min, max: f.max, step: f.kind === 'integer' ? 1 : 'any' } }}
    >
      {f.kind === 'enum' &&
        (f.options ?? []).map((o) => (
          <MenuItem key={String(o)} value={String(o)}>
            {String(o)}
          </MenuItem>
        ))}
    </TextField>
  );
}

function SelectField({ field: f, value, error, autoFocus, onChange, children, help, extra }: { field: FormField; value: unknown; error?: string; autoFocus: boolean; onChange: (v: string) => void; children: ReactNode; help?: string; extra?: ReactNode }) {
  const text = error || help;
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
      <TextField
        select
        fullWidth
        size="small"
        label={f.label}
        required={f.required}
        autoFocus={autoFocus}
        value={typeof value === 'string' ? value : Array.isArray(value) ? String(value[0] ?? '') : value === null ? '__null' : ''}
        onChange={(e) => onChange(e.target.value)}
        error={!!error}
        helperText={text ? shortDescription(text, 160) : undefined}
        data-testid={`palette-field-${f.name}`}
        data-picker={f.picker?.type}
      >
        {children}
      </TextField>
      {extra}
    </Stack>
  );
}

function PickerControl({ editor, worldId, field: f, picker: p, value, error, autoFocus, onChange, onPick }: { editor: Editor; worldId: string; field: FormField; picker: PickerSpec; value: unknown; error?: string; autoFocus: boolean; onChange: (v: unknown) => void; onPick: () => void }) {
  const none = !f.required ? (
    <MenuItem value="">
      <em>Default</em>
    </MenuItem>
  ) : null;
  switch (p.type) {
    case 'layer': {
      const choices = layerChoices(editor, p.kinds);
      const active = choices.find((c) => c.active);
      return (
        <SelectField field={f} value={value} error={error} autoFocus={autoFocus} onChange={onChange} help={choices.length ? undefined : `There is no ${p.kinds?.join(' / ') ?? ''} layer yet - the command makes one.`}>
          {none}
          {active && (
            <MenuItem value={ACTIVE_LAYER} data-testid="palette-option-active">
              The active layer ({active.name})
            </MenuItem>
          )}
          {choices.map((c) => (
            <MenuItem key={c.id} value={c.id}>
              {c.name}
              {c.floor ? ` · ${c.floor}` : ''}
            </MenuItem>
          ))}
        </SelectField>
      );
    }
    case 'floor': {
      const floors = floorChoices(editor);
      const shown = floors.find((x) => x.active);
      return (
        <SelectField field={f} value={value} error={error} autoFocus={autoFocus} onChange={onChange}>
          {none}
          <MenuItem value={SHOWN_FLOOR}>The shown floor{shown ? ` (${shown.name})` : ''}</MenuItem>
          {floors.map((x) => (
            <MenuItem key={x.id} value={x.id}>
              {x.name}
            </MenuItem>
          ))}
        </SelectField>
      );
    }
    case 'theme':
      return (
        <SelectField field={f} value={value} error={error} autoFocus={autoFocus} onChange={onChange}>
          {BUILTIN_THEMES.map((t) => (
            <MenuItem key={t.id} value={t.id}>
              {t.name}
            </MenuItem>
          ))}
        </SelectField>
      );
    case 'tool':
      return (
        <SelectField field={f} value={value} error={error} autoFocus={autoFocus} onChange={onChange}>
          {[...editor.tools.values()]
            .filter((t) => !t.modes || t.modes.includes(editor.doc.mode))
            .map((t) => (
              <MenuItem key={t.id} value={t.id}>
                {t.label}
              </MenuItem>
            ))}
        </SelectField>
      );
    case 'item': {
      const sel = selectionIds(editor, p.item);
      const concrete = (Array.isArray(value) ? value : typeof value === 'string' && value && value !== SELECTION ? [value] : []).filter((x): x is string => typeof x === 'string');
      const concreteKey = concrete.join(',');
      return (
        <SelectField
          field={f}
          value={concrete.length ? concreteKey : value}
          error={error}
          autoFocus={autoFocus}
          onChange={(v) => onChange(v === SELECTION || v === '' ? v : p.multiple ? v.split(',') : v)}
          help={sel.length ? undefined : `Nothing selected - select ${p.multiple ? 'some' : 'one'} first, or pick on the map.`}
          extra={
            <Button size="small" variant="outlined" onClick={onPick} startIcon={<AdsClickIcon />} data-testid={`palette-pick-${f.name}`} sx={{ whiteSpace: 'nowrap', textTransform: 'none', flexShrink: 0, mt: 0.25 }}>
              Pick on map…
            </Button>
          }
        >
          {none}
          <MenuItem value={SELECTION} data-testid="palette-option-selection">
            {sel.length === 0 ? 'The selection (nothing selected)' : sel.length === 1 ? `The selection (${itemName(editor, p.item, sel[0])})` : `The selection (${sel.length})`}
          </MenuItem>
          {concrete.length > 0 && (
            <MenuItem value={concreteKey} data-testid="palette-option-picked">
              {concrete.map((id) => itemName(editor, p.item, id)).join(', ')}
            </MenuItem>
          )}
        </SelectField>
      );
    }
    case 'snapshot':
    case 'brush':
      return <AsyncSelect field={f} value={value} error={error} autoFocus={autoFocus} onChange={onChange} load={p.type === 'snapshot' ? loadSnapshots : loadBrushes} />;
    case 'entity':
      return <EntityField worldId={worldId} field={f} entity={p.entity} value={value} error={error} onChange={onChange} />;
    case 'asset':
      return <AssetField field={f} multiple={p.multiple} custom={p.custom} value={value} error={error} onChange={onChange} />;
    case 'materials':
      return <MultiOptions field={f} value={value} error={error} onChange={onChange} load={loadMaterials} />;
    case 'artStyles':
      return (
        <MultiOptions
          field={f}
          value={value}
          error={error}
          onChange={onChange}
          load={async () => ART_STYLES.filter((s) => s.mode === 'both' || s.mode === editor.doc.mode).map((s) => ({ id: s.id, name: s.label }))}
        />
      );
    case 'file':
      return <FileField field={f} value={value} error={error} onChange={onChange} />;
  }
}

async function loadSnapshots(): Promise<Option[]> {
  const rows = await queryRegistry<Array<{ id: string; name: string; auto?: boolean; createdAt?: string }>>('snapshot.list');
  return rows.map((r) => ({ id: r.id, name: `${r.name}${r.auto ? ' (auto)' : ''}${r.createdAt ? ` · ${new Date(r.createdAt).toLocaleString()}` : ''}` }));
}
async function loadBrushes(): Promise<Option[]> {
  const res = await queryRegistry<{ brushes: Option[] }>('brush.list');
  return res.brushes.map((b) => ({ id: b.id, name: b.name }));
}
async function loadMaterials(): Promise<Option[]> {
  return queryRegistry<Option[]>('material.list');
}

function useOptions(load: () => Promise<Option[]>): { options: Option[]; loading: boolean; failed: string | null } {
  const [state, setState] = useState<{ options: Option[]; loading: boolean; failed: string | null }>({ options: [], loading: true, failed: null });
  const loadRef = useRef(load);
  useEffect(() => {
    let live = true;
    loadRef
      .current()
      .then((options) => live && setState({ options, loading: false, failed: null }))
      .catch((e: unknown) => live && setState({ options: [], loading: false, failed: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
    };
  }, []);
  return state;
}

function AsyncSelect({ field, value, error, autoFocus, onChange, load }: { field: FormField; value: unknown; error?: string; autoFocus: boolean; onChange: (v: unknown) => void; load: () => Promise<Option[]> }) {
  const { options, loading, failed } = useOptions(load);
  return (
    <SelectField field={field} value={value} error={error || failed || undefined} autoFocus={autoFocus} onChange={onChange} help={loading ? 'Loading…' : options.length ? undefined : 'None yet.'}>
      {options.map((o) => (
        <MenuItem key={o.id} value={o.id}>
          {o.name}
        </MenuItem>
      ))}
    </SelectField>
  );
}

function MultiOptions({ field, value, error, onChange, load }: { field: FormField; value: unknown; error?: string; onChange: (v: unknown) => void; load: () => Promise<Option[]> }) {
  const { options, loading } = useOptions(load);
  const ids = Array.isArray(value) ? (value as string[]) : [];
  const picked = ids.map((id) => options.find((o) => o.id === id) ?? { id, name: id });
  return (
    <Autocomplete
      multiple
      size="small"
      loading={loading}
      options={options}
      value={picked}
      getOptionLabel={(o) => o.name}
      isOptionEqualToValue={(a, b) => a.id === b.id}
      onChange={(_, v) => onChange(v.map((o) => o.id))}
      renderInput={(params) => <TextField {...params} label={field.label} error={!!error} helperText={error || undefined} data-testid={`palette-field-${field.name}`} />}
    />
  );
}

function AssetField({ field, multiple, custom, value, error, onChange }: { field: FormField; multiple: boolean; custom: boolean; value: unknown; error?: string; onChange: (v: unknown) => void }) {
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<Option[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    const t = window.setTimeout(() => {
      queryRegistry<{ items: Option[] }>('asset.search', { query, limit: 30, ...(custom ? { sources: ['custom'] } : {}) })
        .then((res) => {
          if (!live) return;
          setOptions(res.items.map((i) => ({ id: i.id, name: i.name })));
          setNames((n) => ({ ...n, ...Object.fromEntries(res.items.map((i) => [i.id, i.name])) }));
        })
        .catch(() => live && setOptions([]));
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [query, custom]);
  const ids = Array.isArray(value) ? (value as string[]) : typeof value === 'string' && value ? [value] : [];
  const picked = ids.map((id) => ({ id, name: names[id] ?? id }));
  const input = (params: AutocompleteRenderInputParams) => (
    <TextField {...params} label={field.label} required={field.required} error={!!error} helperText={error || 'Type to search the catalogue'} data-testid={`palette-field-${field.name}`} />
  );
  if (multiple)
    return (
      <Autocomplete
        multiple
        size="small"
        options={options}
        value={picked}
        filterOptions={(x) => x}
        getOptionLabel={(o) => o.name}
        isOptionEqualToValue={(a, b) => a.id === b.id}
        onInputChange={(_, v, reason) => reason === 'input' && setQuery(v)}
        onChange={(_, v) => onChange(v.map((o) => o.id))}
        renderInput={input}
      />
    );
  return (
    <Autocomplete
      size="small"
      options={options}
      value={picked[0] ?? null}
      filterOptions={(x) => x}
      getOptionLabel={(o) => o.name}
      isOptionEqualToValue={(a, b) => a.id === b.id}
      onInputChange={(_, v, reason) => reason === 'input' && setQuery(v)}
      onChange={(_, v) => onChange(v?.id ?? '')}
      renderInput={input}
    />
  );
}

function EntityField({ worldId, field, entity, value, error, onChange }: { worldId: string; field: FormField; entity: 'faction' | 'link'; value: unknown; error?: string; onChange: (v: unknown) => void }) {
  const [open, setOpen] = useState<{ x: number; y: number } | null>(null);
  const [name, setName] = useState<string | null>(null);
  const label = value === null ? 'None (clear the link)' : value ? (name ?? 'Picked') : 'Not chosen';
  return (
    <Stack spacing={0.5}>
      <Typography variant="caption" color={error ? 'error' : 'text.secondary'}>
        {field.label}
        {field.required ? ' *' : ''}
      </Typography>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Button
          size="small"
          variant="outlined"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setOpen({ x: r.left, y: r.bottom });
          }}
          data-testid={`palette-field-${field.name}`}
          sx={{ textTransform: 'none', flex: 1, justifyContent: 'flex-start' }}
        >
          {label}
        </Button>
        {field.nullable && (
          <Button size="small" onClick={() => onChange(null)} sx={{ textTransform: 'none' }}>
            None
          </Button>
        )}
      </Stack>
      {error && (
        <Typography variant="caption" color="error">
          {error}
        </Typography>
      )}
      <EntityPicker
        open={!!open}
        anchor={open}
        worldId={worldId}
        types={entity === 'faction' ? (['faction'] as PinEntityType[]) : undefined}
        title={entity === 'faction' ? 'Pick a faction' : 'Link to…'}
        escHint="cancel"
        onPick={(hit) => {
          setName(hit.name);
          onChange(entity === 'faction' ? hit.id : { type: hit.type, id: hit.id });
          setOpen(null);
        }}
        onClose={() => setOpen(null)}
      />
    </Stack>
  );
}

function FileField({ field, value, error, onChange }: { field: FormField; value: unknown; error?: string; onChange: (v: unknown) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [bad, setBad] = useState<string | null>(null);
  return (
    <Stack spacing={0.5}>
      <Button size="small" variant="outlined" onClick={() => ref.current?.click()} data-testid={`palette-field-${field.name}`} sx={{ textTransform: 'none', justifyContent: 'flex-start' }}>
        {value && fileName ? fileName : `Choose a ${field.label.toLowerCase()}…`}
      </Button>
      {(error || bad) && (
        <Typography variant="caption" color="error">
          {bad ?? error}
        </Typography>
      )}
      <input
        ref={ref}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          void file.text().then((txt) => {
            try {
              onChange(JSON.parse(txt));
              setFileName(file.name);
              setBad(null);
            } catch {
              setBad(`${file.name} is not a JSON theme file.`);
            }
          });
        }}
      />
    </Stack>
  );
}

/** "Click a label on the map · Esc goes back": a glass banner over the canvas while a pick is
 * armed. Esc (or the button) disarms and brings the form back. */
function MapPickHint({ editor, onCancel }: { editor: Editor; onCancel: () => void }) {
  const [hint, setHint] = useState(() => mapPick(editor)?.hint ?? '');
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  useEffect(
    () =>
      subscribeMapPick(editor, () => {
        const p = mapPick(editor);
        if (p) setHint(p.hint);
      }),
    [editor],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setMapPick(editor, null);
      cancelRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editor]);
  return (
    <Box
      data-testid="palette-map-pick"
      sx={(t) => ({
        position: 'fixed',
        top: su(64),
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: t.zIndex.modal + 1,
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        px: 2,
        py: 0.75,
        borderRadius: `${su(12)}px`,
        bgcolor: t.palette.editor.glass,
        border: `1px solid ${t.palette.editor.glassBorder}`,
        backdropFilter: t.palette.editor.glassBlur,
        boxShadow: t.palette.editor.glassShadow,
      })}
    >
      <AdsClickIcon sx={{ fontSize: su(18), color: 'primary.main' }} />
      <Typography variant="body2">{hint}</Typography>
      <Typography variant="caption" color="text.secondary">
        · Space+drag pans · Esc goes back
      </Typography>
      <Button
        size="small"
        onClick={() => {
          setMapPick(editor, null);
          onCancel();
        }}
        sx={{ textTransform: 'none' }}
        data-testid="palette-map-pick-cancel"
      >
        Back
      </Button>
    </Box>
  );
}

/** Assign a key to a palette command with frozen arguments. The next key press is the key; a
 * clash asks to swap (the other binding loses its key), a reserved key says why. */
export function AssignKeyDialog() {
  const editor = useEditor();
  const req = useEditorChromeStore((s) => s.assignKey);
  const close = useEditorChromeStore((s) => s.closeAssignKey);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<{ key: string; clashes: Clash[]; message: string } | null>(null);
  const reqRef = useRef<AssignKeyRequest | null>(req);
  reqRef.current = req;

  const apply = (key: string, swap: boolean) => {
    const r = reqRef.current;
    if (!r) return;
    const id = commandBindingId(r.name);
    const entry: CommandKey = { name: r.name, args: r.args, label: r.title, ...(r.summary ? { summary: r.summary } : {}) };
    const ui = useEditorUiStore.getState();
    const defs = editorBindings(editor.tools.values(), { ...ui.commandKeys, [id]: entry });
    const res = setBinding(defs, ui.keymap, id, key, 'both', { swap });
    if (res.ok) {
      ui.setCommandKey(id, entry, res.overrides);
      editor.notify(`${key} now runs ${r.title}${r.summary ? ` (${r.summary})` : ''}. Change it in the ? sheet.`, 'success');
      setPending(null);
      setMessage(null);
      close();
    } else if (res.reason === 'clash') setPending({ key, clashes: res.clashes, message: res.message });
    else setMessage(res.message);
  };

  useEffect(() => {
    if (!req || pending) return;
    setMessage(null);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        close();
        return;
      }
      const key = keyFromEvent(e);
      if (!key) return;
      apply(key, false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req, pending]);

  if (!req) return null;
  return (
    <Dialog open onClose={close} maxWidth="xs" fullWidth data-testid="assign-key-dialog" slotProps={{ paper: { sx: { borderRadius: 3 } } }}>
      <DialogTitle sx={{ pb: 0.5 }}>Assign a key</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {req.title}
        </Typography>
        {req.summary && (
          <Typography variant="caption" color="text.secondary" data-testid="assign-key-summary">
            {req.summary}
          </Typography>
        )}
        {pending ? (
          <Alert severity="warning" sx={{ mt: 2 }} data-testid="assign-key-clash">
            {pending.message}. Swap takes it from {[...new Set(pending.clashes.map((c) => c.label))].join(' and ')}, which is then left without a key.
          </Alert>
        ) : (
          <Box sx={{ mt: 2, py: 2, textAlign: 'center', borderRadius: 2, border: 1, borderColor: 'divider', borderStyle: 'dashed' }} data-testid="assign-key-capture">
            <Typography variant="body2" color="text.secondary">
              Press the key or chord you want (Esc cancels)
            </Typography>
            <Box sx={{ mt: 1, display: 'flex', justifyContent: 'center' }}>
              <KeyCaps chord="Ctrl+Alt+?" dim />
            </Box>
          </Box>
        )}
        {message && (
          <Alert severity="error" sx={{ mt: 2 }} data-testid="assign-key-error">
            {message}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={pending ? () => setPending(null) : close} data-testid="assign-key-cancel">
          {pending ? 'Pick another key' : 'Cancel'}
        </Button>
        {pending && (
          <Button variant="contained" color="warning" onClick={() => apply(pending.key, true)} data-testid="assign-key-swap">
            Swap
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
