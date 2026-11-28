import { useEffect, useRef } from 'react';

/** The item a deep link (`?open=<id>`) should open now, or null: the id is set, has not been
 * opened yet, and its row is loaded. Pure so the "wait for the list, open once" rule is
 * testable without React. */
export function findDeepLinkTarget<T extends { id: string }>(
  id: string | undefined,
  items: readonly T[],
  alreadyOpenedId: string | null,
): T | null {
  if (!id || id === alreadyOpenedId) return null;
  return items.find((item) => item.id === id) ?? null;
}

/** Opens one row of a list on arrival - the command palette and saved views send `?open=<id>`
 * to a list page whose rows may still be loading (checklist CK1). Fires once per id: closing
 * the dialog does not reopen it when the list re-renders, but a new id opens again. */
export function useDeepLinkOpen<T extends { id: string }>(id: string | undefined, items: readonly T[], open: (item: T) => void) {
  const openedIdRef = useRef<string | null>(null);
  const openRef = useRef(open);

  useEffect(() => {
    openRef.current = open;
  });

  useEffect(() => {
    const target = findDeepLinkTarget(id, items, openedIdRef.current);
    if (!target) return;
    openedIdRef.current = target.id;
    openRef.current(target);
  }, [id, items]);
}
