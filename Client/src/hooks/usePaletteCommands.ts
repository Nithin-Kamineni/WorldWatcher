import { useEffect } from 'react';
import { usePaletteCommandStore, type PaletteRegistration } from '../store/usePaletteCommandStore';

/** Adds page-scoped commands to the Ctrl+K palette while the calling component is mounted.
 *
 *   const registration = useMemo(() => ({
 *     commands: [{ id: 'start-combat', label: 'Start combat', onSelect: startCombat }],
 *     entityActions: { creature: (c) => ({ id: `add-${c.id}`, label: `Add ${c.name} to map`, onSelect: () => addToken(c.id) }) },
 *   }), [startCombat, addToken]);
 *   usePaletteCommands('map', registration);
 *
 * Memoise `registration`: a fresh object every render re-registers every render. `source`
 * must be unique per page; a second registration under the same source replaces the first. */
export function usePaletteCommands(source: string, registration: PaletteRegistration) {
  const register = usePaletteCommandStore((s) => s.register);
  const unregister = usePaletteCommandStore((s) => s.unregister);

  useEffect(() => {
    register(source, registration);
  }, [source, registration, register]);

  useEffect(() => () => unregister(source), [source, unregister]);
}
