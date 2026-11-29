/** Universal VTT (`.dd2vtt`) import (Phase 7): the Map menu's and the New-map dialog's "Import
 * Universal VTT…". Flow: editor/io/vttIo.ts. */
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { importVttBlob, type VttImportOutcome } from '../../editor/io/vttIo';
import { editorPath } from '../../routes/paths';

/** A hidden file input + a function that opens it, imports the picked .dd2vtt as a new
 * battlemap and opens it in the editor. */
export function useVttImport(ctx: () => { worldId: string; campaignId: string | null } | null) {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement | null>(null);
  const [state, setState] = useState<{ busy: boolean; error: string | null; result: VttImportOutcome | null }>({ busy: false, error: null, result: null });
  const pick = () => input.current?.click();
  const element = (
    <input
      ref={input}
      type="file"
      accept=".dd2vtt,.uvtt,.df2vtt,application/json"
      hidden
      data-testid="vtt-import-input"
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        const c = ctx();
        if (!file || !c) return;
        setState({ busy: true, error: null, result: null });
        importVttBlob(file, c)
          .then((result) => {
            setState({ busy: false, error: null, result });
            navigate(editorPath(c.worldId, result.projectId));
          })
          .catch((err: unknown) => setState({ busy: false, error: err instanceof Error ? err.message : String(err), result: null }));
      }}
    />
  );
  return { pick, element, ...state };
}
