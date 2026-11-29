// rbush 4.0.1 ships no types; this is the subset the editor's ObjectIndex uses.
declare module 'rbush' {
  export interface BBox {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }
  export default class RBush<T extends BBox = BBox> {
    constructor(maxEntries?: number);
    insert(item: T): this;
    load(items: readonly T[]): this;
    remove(item: T, equals?: (a: T, b: T) => boolean): this;
    clear(): this;
    search(box: BBox): T[];
    collides(box: BBox): boolean;
    all(): T[];
  }
}
