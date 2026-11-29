/** The stamp palette (Phase 4): which assets the object tools place. The asset browser writes it;
 * the stamp tool, scatter brushes and area fill read it. UI state - never journaled.
 *
 * `assets` is the picked set (one for a plain stamp, several for a forest mix / shuffle);
 * `active` is the one the stamp tool places next when shuffle is off. Plain TS. */
export class StampPalette {
  assets: string[] = [];
  active = 0;
  /** Bumped on every change (useSyncExternalStore / renderer ghost). */
  version = 0;
  private readonly subs = new Set<() => void>();

  set(ids: readonly string[], active = 0): void {
    this.assets = [...new Set(ids)];
    this.active = Math.max(0, Math.min(this.assets.length - 1, active));
    this.changed();
  }

  toggle(id: string): void {
    const i = this.assets.indexOf(id);
    if (i >= 0) this.assets = this.assets.filter((a) => a !== id);
    else this.assets = [...this.assets, id];
    this.active = Math.max(0, Math.min(this.assets.length - 1, this.active));
    this.changed();
  }

  get current(): string | null {
    return this.assets[this.active] ?? null;
  }

  subscribe(cb: () => void): () => void {
    this.subs.add(cb);
    return () => this.subs.delete(cb);
  }

  private changed(): void {
    this.version++;
    for (const s of this.subs) s();
  }
}
