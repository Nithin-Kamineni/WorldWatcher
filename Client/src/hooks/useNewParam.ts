import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

/** Honours a one-shot `?new=1` on arrival: calls `onNew` (open the page's create dialog) and
 * then drops the param with a history REPLACE, so Back and refresh land on the plain page
 * rather than reopening the form (checklist F3.3).
 *
 * The top bar's "+New" menu and the command palette both navigate with `?new=1` instead of
 * having a create route per entity. Keyed on the param's presence, not on mount, so picking
 * "New quest" again while already on the Quests tab still opens the form. */
export function useNewParam(onNew: () => void) {
  const [searchParams, setSearchParams] = useSearchParams();
  const wantsNew = searchParams.get('new') === '1';
  const onNewRef = useRef(onNew);

  useEffect(() => {
    onNewRef.current = onNew;
  });

  useEffect(() => {
    if (!wantsNew) return;
    onNewRef.current();
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('new');
        return next;
      },
      { replace: true },
    );
  }, [wantsNew, setSearchParams]);
}
