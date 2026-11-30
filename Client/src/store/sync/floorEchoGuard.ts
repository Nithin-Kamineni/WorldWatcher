/** MP22: stops a stale WS echo of this client's own floor PATCH from reverting a newer local change.
 *
 * REST writes broadcast into the floor's WS room with no sender to exclude, so every PATCH comes
 * back as a `floor:updated` echo. The echo of a write made BEFORE a local change (say a fog-explored
 * update) can land AFTER the change (the fog toggle) and, applied wholesale, switch fog back off.
 *
 * The guard tracks which field groups of a floor this client is writing. While a write to a group
 * is in flight - and for a short grace period after it settles, because the WS echo and the HTTP
 * response travel on different connections and either can arrive first - an incoming echo keeps
 * the LOCAL value of that group. Local state is already ahead of anything the server can echo
 * there: the client applied it synchronously before sending. Groups this client did not write are
 * taken from the echo as before, so another device's change to a different group still lands. */

/** How `syncFloorContentChange` splits a floor PATCH. `raw` is the whole raw_data blob
 * (initiative, fog, authoredStage, encounter snapshot/roster and unmodelled keys), which the client
 * rewrites whole; `meta` is flip / rotation / locked encounter. */
export type FloorFieldGroup = 'meta' | 'walls' | 'doors' | 'raw';

export const FLOOR_ECHO_GRACE_MS = 1500;

interface GroupState {
  inFlight: number;
  settledAt: number;
}

export class FloorEchoGuard {
  private readonly floors = new Map<string, Map<FloorFieldGroup, GroupState>>();
  private readonly now: () => number;
  private readonly graceMs: number;

  constructor(now: () => number = () => Date.now(), graceMs = FLOOR_ECHO_GRACE_MS) {
    this.now = now;
    this.graceMs = graceMs;
  }

  private state(floorId: string, group: FloorFieldGroup): GroupState {
    let groups = this.floors.get(floorId);
    if (!groups) {
      groups = new Map();
      this.floors.set(floorId, groups);
    }
    let s = groups.get(group);
    if (!s) {
      s = { inFlight: 0, settledAt: -Infinity };
      groups.set(group, s);
    }
    return s;
  }

  /** A PATCH touching these groups is about to be sent. */
  begin(floorId: string, groups: Iterable<FloorFieldGroup>): void {
    for (const g of groups) this.state(floorId, g).inFlight += 1;
  }

  /** That PATCH settled (resolved or failed). */
  end(floorId: string, groups: Iterable<FloorFieldGroup>): void {
    const t = this.now();
    for (const g of groups) {
      const s = this.state(floorId, g);
      s.inFlight = Math.max(0, s.inFlight - 1);
      s.settledAt = t;
    }
  }

  /** The groups whose echoes must not overwrite local state right now. Empty set = take the echo whole. */
  localGroups(floorId: string): ReadonlySet<FloorFieldGroup> {
    const groups = this.floors.get(floorId);
    const out = new Set<FloorFieldGroup>();
    if (!groups) return out;
    const t = this.now();
    for (const [g, s] of groups) {
      if (s.inFlight > 0 || t - s.settledAt < this.graceMs) out.add(g);
    }
    return out;
  }
}

/** The app-wide guard: `syncFloorContentChange` brackets its PATCH with it, `useMapSession`'s
 * `floor:updated` handler reads it. */
export const floorEchoGuard = new FloorEchoGuard();

/** The same rule for this client's own map PATCHes (`updateMapInCampaign`), keyed by MAP id:
 * `useMapSession` skips a `map:updated` echo while `localGroups(mapId)` is non-empty (ED7a 4). */
export const mapEchoGuard = new FloorEchoGuard();
export const MAP_ECHO_GROUPS: readonly FloorFieldGroup[] = ['meta'];
