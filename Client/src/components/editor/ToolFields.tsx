import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { essentialsFor } from '../../editor/core/tools/toolEssentials';
import { useEditorUiStore } from '../../store/useEditorUiStore';
import { su } from '../../theme/uiScale';

/** Plan/11 UI2 §3.4: "essentials first". Every control a tool's options offer is wrapped in a
 * `<ToolField id="…">`; `editor/core/tools/toolEssentials.ts` names the <= 6 a DM touches most,
 * and everything else is hidden behind ONE "More ▸" disclosure, remembered per tool.
 *
 * Context rather than child inspection, because a tool's controls are spread over several
 * components (the generic size / strength sliders in EditorToolOptions plus the tool's own
 * panel), and all of them must share one disclosure. A field outside a host - a layer card, a
 * dialog - renders as it always did, so the wrapper is safe to use anywhere. */

interface ToolFieldsCtx {
  essentials: readonly string[] | null;
  moreOpen: boolean;
  register: (id: string, essential: boolean) => void;
}

const Ctx = createContext<ToolFieldsCtx | null>(null);

/** One control (a slider row, a picker, an action row). `id` is the name used in
 * `TOOL_ESSENTIALS`; an id the table does not list is a "More" control. */
export function ToolField({ id, children }: { id: string; children: ReactNode }) {
  const ctx = useContext(Ctx);
  const essential = !ctx?.essentials || ctx.essentials.includes(id);
  const register = ctx?.register;
  useEffect(() => register?.(id, essential), [register, id, essential]);
  if (!ctx) return <>{children}</>;
  if (!essential && !ctx.moreOpen) return null;
  return (
    <Box data-tool-field={id} data-more={essential ? undefined : 'true'}>
      {children}
    </Box>
  );
}

/** Wraps a tool's whole options body. Renders `children`, then "More ▸" when any field in them
 * is not an essential. Nothing here runs per pointer move - the panel re-renders only when the
 * tool, its options or the document change. */
export function ToolFieldsHost({ toolId, children }: { toolId: string; children: ReactNode }) {
  const essentials = essentialsFor(toolId);
  const moreOpen = useEditorUiStore((s) => s.toolMoreOpen[toolId] ?? false);
  const setMoreOpen = useEditorUiStore((s) => s.setToolMoreOpen);
  // Which ids the body actually rendered, so "More" only appears when there is something under
  // it. Fields are stable per tool, so this settles after one extra render on a tool switch.
  const extras = useRef(new Set<string>());
  const [extraCount, setExtraCount] = useState(0);
  const seenTool = useRef(toolId);
  if (seenTool.current !== toolId) {
    seenTool.current = toolId;
    extras.current = new Set();
  }
  const register = useCallback((id: string, essential: boolean) => {
    if (essential || extras.current.has(id)) return;
    extras.current.add(id);
    setExtraCount(extras.current.size);
  }, []);
  useEffect(() => setExtraCount(extras.current.size), [toolId]);
  const ctx = useMemo<ToolFieldsCtx>(() => ({ essentials, moreOpen, register }), [essentials, moreOpen, register]);
  return (
    <Ctx.Provider value={ctx}>
      {children}
      {extraCount > 0 && essentials && (
        <ButtonBase
          data-testid="tool-more"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen(toolId, !moreOpen)}
          sx={{ mt: 0.75, px: 0.5, py: 0.25, borderRadius: 1, width: '100%', justifyContent: 'flex-start', gap: 0.5, minHeight: su(28), '&:hover': { bgcolor: 'action.hover' } }}
        >
          {moreOpen ? <ExpandLessIcon sx={{ fontSize: su(16) }} /> : <ExpandMoreIcon sx={{ fontSize: su(16) }} />}
          <Typography variant="caption" color="text.secondary">
            {moreOpen ? 'Less' : `More (${extraCount})`}
          </Typography>
        </ButtonBase>
      )}
    </Ctx.Provider>
  );
}
