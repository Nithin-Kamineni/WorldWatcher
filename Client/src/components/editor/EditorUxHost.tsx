import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import HelpOutlineIcon from '@mui/icons-material/HelpOutlined';
import LightbulbIcon from '@mui/icons-material/Lightbulb';
import LightbulbOutlinedIcon from '@mui/icons-material/LightbulbOutlined';
import type { Editor } from '../../editor/core/Editor';
import { classifyCommand, commandTitle, orderEditorEntries, pushRecent, shortDescription } from '../../editor/core/automation/paletteForms';
import { ACTION_BINDINGS, commandBindingId } from '../../editor/core/keymap/bindings';
import { registrySchema, runOrConfirm, setPaletteNavigate } from './paletteRun';
import { AssignKeyDialog, EditorPaletteForm } from './EditorPaletteForm';
import { lightUi, setLightPreview } from '../../editor/core/battle/lightActions';
import { labelUi, setActivePreset } from '../../editor/core/labels/labelActions';
import { overlayUi, setOverlayTemplate, type OverlayTemplates } from '../../editor/core/overlay/overlayActions';
import { usePaletteCommands } from '../../hooks/usePaletteCommands';
import type { PaletteCommand, PaletteRegistration } from '../../store/usePaletteCommandStore';
import { useEditorChromeStore } from '../../store/useEditorChromeStore';
import { su } from '../../theme/uiScale';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { useTutorialStore } from '../../store/useTutorialStore';
import { CommandPalette } from '../shell/CommandPalette';
import { TutorialOverlay } from '../layout/TutorialOverlay';
import { useEditor } from './EditorContext';
import { EditorShortcutsDialog } from './EditorShortcutsDialog';
import { runEditorAction, type EditorActionContext } from './editorActions';
import { useEditorKeymap, withKey } from './editorKeymap';
import { applyLandmass } from '../../editor/core/procgen/applyLandmass';
import { LANDMASS_DEFAULTS, normalizeLandmassParams, randomSeed } from '../../editor/core/procgen/landmass';
import { openLandmassWizard } from '../../store/useLandmassWizardStore';
import { shouldAutoStartTour, startEditorTour } from './editorTour';
import { useLightUiVersion } from './lightUiHooks';
import { showChatAs } from './chat/chatDockState';

/** Page actions the palette shouldn't list twice: the binding (with its dialog) beats the command. */
const ACTION_IDS = new Set(ACTION_BINDINGS.map((a) => a.id));

/** Phase 9 chrome that hangs off the editor page: the command palette ("This page" = every tool,
 * action and automation command), its argument form, the `?` sheet, the tour, and the remembered
 * label preset / overlay templates (ED6a 5). Renders no layout of its own. */
export function EditorUxHost({ actions, worldId, campaignId, ready }: { actions: () => EditorActionContext; worldId: string; campaignId: string | null; ready: boolean }) {
  const editor = useEditor();
  const navigate = useNavigate();
  const navRef = useRef(navigate);
  navRef.current = navigate;
  useEffect(() => setPaletteNavigate((p) => navRef.current(p)), []);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const keys = useEditorKeymap();
  const recent = useEditorUiStore((s) => s.recentPaletteCommands);
  const openForm = useEditorChromeStore((s) => s.openPaletteForm);
  const openAssign = useEditorChromeStore((s) => s.openAssignKey);

  // ---- the palette's "This page" rows
  const registration = useMemo<PaletteRegistration>(() => {
    const mode = editor.doc.mode;
    type Row = PaletteCommand & { tier: number };
    const rows: Row[] = [];
    const remember = (id: string) => {
      const ui = useEditorUiStore.getState();
      ui.setRecentPaletteCommands(pushRecent(ui.recentPaletteCommands, id));
    };
    const act = (id: string) => () => {
      remember(id);
      runEditorAction(id, actionsRef.current());
    };
    for (const tool of editor.tools.values()) {
      if (tool.modes && !tool.modes.includes(mode)) continue;
      const key = keys.toolKey(tool.id);
      const id = `tool.${tool.id}`;
      rows.push({ id, tier: 0, label: tool.label, sublabel: [key ? `${key} · tool` : 'Tool', tool.hint].join(' - '), keywords: ['tool', tool.group], onSelect: act(id) });
    }
    for (const a of ACTION_BINDINGS) {
      if (!a.modes.includes(mode)) continue;
      if (a.id === 'project.publish' && !actionsRef.current().publish.enabled) continue;
      const key = keys.keyFor(a.id);
      rows.push({ id: a.id, tier: 1, label: a.label, sublabel: [key, a.hint].filter(Boolean).join(' - ') || undefined, keywords: [a.id, a.group], onSelect: act(a.id) });
    }
    for (const c of registrySchema()) {
      if (ACTION_IDS.has(c.name)) continue;
      const kind = classifyCommand(c);
      if (kind === 'hidden') continue;
      const id = `cmd:${c.name}`;
      const title = commandTitle(c);
      const key = keys.keyFor(commandBindingId(c.name));
      rows.push({
        id,
        tier: 2,
        label: kind === 'form' ? `${title}…` : title,
        sublabel: [key, shortDescription(c.description)].filter(Boolean).join(' - '),
        keywords: [c.name, 'command'],
        onSelect: () => {
          remember(id);
          if (kind === 'form') openForm({ name: c.name, title, description: c.description });
          else runOrConfirm(editor, c.name, {});
        },
        // Plan/11 UI6 (ED9a 2): a key for ANY command - a form command freezes its arguments first.
        secondary: {
          label: key ? `Change key (${key})…` : 'Assign key…',
          onSelect: () => (kind === 'form' ? openForm({ name: c.name, title, description: c.description, mode: 'assign' }) : openAssign({ name: c.name, title, args: {}, summary: '' })),
        },
      });
    }
    const ordered = orderEditorEntries(rows, recent);
    return { commands: ordered.map(({ tier: _tier, ...cmd }) => cmd) };
  }, [editor, keys, recent, openForm, openAssign]);
  usePaletteCommands('editor', registration);

  // ---- the tour: once, on the first editor open on this PC
  useEffect(() => {
    if (!ready) return;
    const seen = useEditorUiStore.getState().editorTourSeen;
    if (!shouldAutoStartTour(seen, typeof navigator !== 'undefined' && navigator.webdriver === true)) return;
    const t = window.setTimeout(() => startEditorTour(editor.doc.mode), 700);
    return () => window.clearTimeout(t);
  }, [ready, editor]);
  useEffect(
    () => () => {
      if (useTutorialStore.getState().tourId === 'editor') useTutorialStore.getState().stop();
    },
    [],
  );

  useRememberedToolChoices(editor);

  return (
    <>
      <CommandPalette worldId={worldId} campaignId={campaignId ?? undefined} />
      <EditorPaletteForm worldId={worldId} />
      <AssignKeyDialog />
      <EditorShortcutsDialog />
      <TutorialOverlay />
    </>
  );
}

/** ED6a 5: the label tool's active preset (per map mode) and the box / cartography tools' string
 * choices (texture, font, compass, style - never sizes, which depend on the map) survive a reload. */
function useRememberedToolChoices(editor: Editor): void {
  useEffect(() => {
    const ui = useEditorUiStore.getState();
    const mode = editor.doc.mode;
    const preset = ui.labelPresetByMode[mode];
    if (preset) setActivePreset(editor, preset);
    for (const [kind, fields] of Object.entries(ui.overlayTemplates))
      if (kind in overlayUi(editor).templates && Object.keys(fields).length) setOverlayTemplate(editor, kind as keyof OverlayTemplates, fields as never);
    let lastPreset = labelUi(editor).presetId;
    let lastTemplates = overlayUi(editor).templates;
    return editor.subscribe(() => {
      const p = labelUi(editor).presetId;
      if (p !== lastPreset) {
        lastPreset = p;
        useEditorUiStore.getState().setLabelPreset(mode, p);
      }
      const t = overlayUi(editor).templates;
      if (t !== lastTemplates) {
        lastTemplates = t;
        const store = useEditorUiStore.getState();
        for (const [kind, tpl] of Object.entries(t)) {
          const strings: Record<string, string> = {};
          for (const [k, v] of Object.entries(tpl as Record<string, unknown>)) if (typeof v === 'string') strings[k] = v;
          const prev = store.overlayTemplates[kind] ?? {};
          if (Object.keys(strings).length !== Object.keys(prev).length || Object.entries(strings).some(([k, v]) => prev[k] !== v)) store.setOverlayTemplate(kind, strings);
        }
      }
    });
  }, [editor]);
}

/** Top bar "?": the keyboard shortcuts sheet (and from there, the tour). */
export function EditorHelpButton() {
  const keys = useEditorKeymap();
  const open = useEditorChromeStore((s) => s.openShortcuts);
  const key = keys.keyFor('help.shortcuts');
  return (
    <Tooltip title={withKey('Every keyboard shortcut, and the tour. Change any key there too', key)}>
      <Button
        size="small"
        onClick={() => open()}
        data-tour="editor-help"
        data-testid="editor-help"
        startIcon={<HelpOutlineIcon sx={{ fontSize: su(14) }} />}
        sx={{ minWidth: 0, py: 0, px: 0.75, fontSize: su(12), fontWeight: 400, textTransform: 'none', color: 'text.secondary', '& .MuiButton-startIcon': { mr: 0.5 } }}
      >
        {key ? `Keys ${key}` : 'Keys'}
      </Button>
    </Tooltip>
  );
}

/** ED7a 13: "Preview lighting" on battlemaps, whatever tool is active. Plan/11 §3.12 moved it
 * from the top bar into the view cluster - it is view state, like the grid and the players eye. */
export function LightingPreviewButton() {
  const editor = useEditor();
  // Not useEditorVersion(): the mode never changes for an open editor, and the preview flag has
  // its own version - a per-edit re-render here was part of the stroke-end commit cost.
  useLightUiVersion(editor);
  const keys = useEditorKeymap();
  if (editor.doc.mode !== 'battlemap') return null;
  const on = lightUi(editor).preview;
  return (
    <Tooltip title={withKey(on ? 'Lighting preview on: lights and night filters drawn live. Click to see the map unlit.' : 'Lighting preview off: the map unlit. Click to draw lights and night live.', keys.keyFor('view.lighting'))}>
      <ToggleButton
        size="small"
        value="lighting"
        selected={on}
        onChange={() => setLightPreview(editor, !on)}
        aria-label="Preview lighting"
        data-tour="editor-preview-lighting"
        data-testid="topbar-preview-lighting"
        sx={{ height: su(28), py: 0, px: 1, gap: 0.5, border: 0, textTransform: 'none', borderRadius: `${su(8)}px`, color: 'text.secondary', '&.Mui-selected': { color: 'warning.main' } }}
      >
        {on ? <LightbulbIcon sx={{ fontSize: su(16), color: 'warning.main' }} /> : <LightbulbOutlinedIcon sx={{ fontSize: su(16) }} />}
        <Typography component="span" sx={{ fontSize: su(12) }}>
          Lighting
        </Typography>
      </ToggleButton>
    </Tooltip>
  );
}

/** U9: the empty canvas teaches the first move - with the live keys (a remap shows here too).
 *
 * Plan/11 §3.6 / target T4: a new atlas map was three clicks from its first land (card → wizard →
 * Generate). "Generate a continent" is now ONE click - a fresh seed and the defaults, the same
 * call the wizard makes - and "Options…" is the second path for anyone who wants to steer it. */
export function EmptyCanvasHint() {
  const editor = useEditor();
  const keys = useEditorKeymap();
  const [generating, setGenerating] = useState(false);
  const brush = keys.keyFor('brush.smart');
  const help = keys.keyFor('help.shortcuts');
  if (editor.doc.mode === 'atlas') {
    // AU4: a new atlas map is open sea, and most tools (freshwater, lakes, texture on land) draw
    // nothing until there is land - so the first step is offered as buttons, not a sentence.
    const wizardKey = keys.keyFor('landmass.wizard');
    const landKey = keys.toolKey('landBrush');
    const generate = () => {
      setGenerating(true);
      const p = normalizeLandmassParams({ ...LANDMASS_DEFAULTS, seed: randomSeed() });
      void applyLandmass(editor, p, 'replace')
        .then((out) => {
          if (out.applied) editor.notify(`Generated a continent (seed ${p.seed}): ${(out.land * 100).toFixed(1)}% land. Ctrl+Z undoes it; Options… changes it.`, 'success');
        })
        .catch((e: unknown) => editor.notify(`Could not generate land: ${e instanceof Error ? e.message : String(e)}`, 'error'))
        .finally(() => setGenerating(false));
    };
    return (
      <Stack spacing={1} sx={{ alignItems: 'center' }} data-testid="editor-empty-hint">
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          This map is all sea. Start with land:
        </Typography>
        <Stack direction="row" spacing={1}>
          <Button size="small" variant="contained" disabled={generating} onClick={generate} data-testid="empty-generate-continent" startIcon={<AutoAwesomeIcon sx={{ fontSize: su(16) }} />} sx={{ textTransform: 'none' }}>
            {generating ? 'Generating…' : 'Generate a continent'}
          </Button>
          <Button size="small" onClick={openLandmassWizard} data-testid="empty-generate-land" sx={{ textTransform: 'none', color: 'inherit' }}>
            {withKey('Options…', wizardKey)}
          </Button>
          <Button
            size="small"
            variant="outlined"
            onClick={() => editor.setTool('landBrush')}
            data-testid="empty-paint-land"
            sx={{ textTransform: 'none' }}
          >
            {withKey('Paint land by hand', landKey)}
          </Button>
        </Stack>
        {/* Plan/11 UI8 (§5.9, D18): the chat line - opens the preview in its remembered layout. */}
        <Typography variant="caption" sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }} data-testid="empty-chat-line">
          Or describe it in words:
          <Button
            size="small"
            onClick={() => showChatAs(useEditorUiStore.getState().chatLayout)}
            data-testid="empty-open-chat"
            startIcon={<AutoAwesomeIcon sx={{ fontSize: `${su(14)}px !important` }} />}
            sx={{ textTransform: 'none', py: 0, minWidth: 0 }}
          >
            {withKey('Map chat', keys.keyFor('chat.toggle'))}
          </Button>
          <Typography component="span" sx={{ fontSize: su(10), fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'text.secondary' }}>
            coming soon
          </Typography>
        </Typography>
        <Typography variant="caption" sx={{ opacity: 0.8 }}>
          Space+drag to pan, wheel to zoom{help ? ` · ${help} for every key` : ''}
        </Typography>
      </Stack>
    );
  }
  const parts = [withKey('Paint the floor', brush), withKey('· draw walls', keys.keyFor('tool.wall')), '· Space+drag to pan, wheel to zoom'];
  return (
    <Typography variant="body2" data-testid="editor-empty-hint">
      {parts.join(' ')}
      {help ? ` · ${help} for every key` : ''}
    </Typography>
  );
}

