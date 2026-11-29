import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import { su } from '../../theme/uiScale';
import { MEASURE_TOOL_ID, measureOptions, measureReadout, measureState } from '../../editor/core/tools/measureTool';
import { useEditor } from './EditorContext';

/** The measure tool's live readout: a small DOM label next to the measurement's last point. It
 * follows the rubber band, so it is written straight into the DOM from a rAF loop that compares
 * the measure state / camera versions - never through React state (S1), and it never touches the
 * document. Hidden unless the measure tool is active and there is a distance to show. */
export function MeasureReadout() {
  const editor = useEditor();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let raf = 0;
    let last = '';
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const el = ref.current;
      if (!el) return;
      const active = editor.activeToolId === MEASURE_TOOL_ID;
      const st = measureState(editor);
      const o = measureOptions(editor);
      const u = editor.doc.canvas.units;
      const key = active ? `${st.version}|${editor.camera.version}|${o.area}|${o.interval}|${u.perPixel}|${u.name}` : '';
      if (key === last) return;
      last = key;
      const r = active ? measureReadout(editor) : null;
      if (!r) {
        el.style.display = 'none';
        return;
      }
      const p = editor.camera.worldToScreen(r.at);
      el.style.display = 'block';
      el.style.transform = `translate(${Math.round(p.x + 14)}px, ${Math.round(p.y - 10)}px)`;
      el.textContent = r.area ? `${r.distance}\n${r.area}` : r.distance;
      el.dataset.units = String(r.units);
      if (r.area2 !== null) el.dataset.area = String(r.area2);
      else delete el.dataset.area;
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [editor]);

  return (
    <Box
      ref={ref}
      data-testid="measure-readout"
      sx={{
        display: 'none',
        position: 'absolute',
        left: 0,
        top: 0,
        pointerEvents: 'none',
        whiteSpace: 'pre',
        bgcolor: 'rgba(20,20,20,0.82)',
        color: '#ffd54f',
        fontSize: su(13),
        fontWeight: 600,
        px: 0.75,
        py: 0.25,
        borderRadius: 1,
        zIndex: 2,
      }}
    />
  );
}
