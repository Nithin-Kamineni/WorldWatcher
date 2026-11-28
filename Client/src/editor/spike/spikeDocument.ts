/** The Phase 0 spike's "document": everything the scene is drawn FROM, kept on the CPU.
 *
 * This is the contract PixiHost's rebuild depends on (charter S4) - after a context loss the
 * scene is rebuilt from exactly this, so nothing may live only on the GPU. The real editor
 * document (Phase 1) has the same property with a richer shape. Pure; no Pixi. */
import { Camera } from '../../engine/Camera';
import { SparseMaskTiles } from '../../engine/maskTiles';

export const SPIKE_WORLD_SIZE = 8192;
/** The distance field is 1:4 of the world: 2048². */
export const FIELD_FACTOR = 2; // mask px per field texel (mask is already 1:2)
export const FIELD_SIZE = SPIKE_WORLD_SIZE / 4;
export const SPRITE_FRAMES = 8;
export const SPRITE_FRAME_SIZE = 64;

export interface SpikeDocument {
  worldSize: number;
  land: SparseMaskTiles;
  paint: SparseMaskTiles;
  /** Encoded signed distance field, FIELD_SIZE², see engine/distanceField.ts. */
  field: Uint8Array;
  fieldVersion: number;
  /** x, y, frame, scale per sprite; sorted by y so later rows draw over earlier ones. */
  sprites: Float32Array;
  spriteCount: number;
  camera: Camera;
}

/** Small deterministic PRNG, so every run of the perf harness draws the same scene. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateSprites(count: number, worldSize: number, seed = 7): Float32Array {
  const rand = mulberry32(seed);
  const rows: Array<[number, number, number, number]> = [];
  for (let i = 0; i < count; i++) {
    rows.push([rand() * worldSize, rand() * worldSize, Math.floor(rand() * SPRITE_FRAMES), 0.6 + rand() * 0.6]);
  }
  rows.sort((a, b) => a[1] - b[1]);
  const out = new Float32Array(count * 4);
  rows.forEach((r, i) => out.set(r, i * 4));
  return out;
}

export function createSpikeDocument(spriteCount: number): SpikeDocument {
  const field = new Uint8Array(FIELD_SIZE * FIELD_SIZE).fill(255); // all sea
  return {
    worldSize: SPIKE_WORLD_SIZE,
    land: new SparseMaskTiles({ worldSize: SPIKE_WORLD_SIZE, scale: 0.5, tileSize: 512 }),
    paint: new SparseMaskTiles({ worldSize: SPIKE_WORLD_SIZE, scale: 0.5, tileSize: 512 }),
    field,
    fieldVersion: 0,
    sprites: generateSprites(spriteCount, SPIKE_WORLD_SIZE),
    spriteCount,
    camera: new Camera(),
  };
}

/** A starter continent so a fresh spike has a coastline to look at (and the brush budget is
 * measured against painted content, not an empty map). Deterministic. */
export function paintStarterLand(doc: SpikeDocument, seed = 11): void {
  const rand = mulberry32(seed);
  const c = doc.worldSize / 2;
  for (let i = 0; i < 400; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.pow(rand(), 0.6) * doc.worldSize * 0.32;
    doc.land.stampDab({ x: c + Math.cos(a) * r, y: c + Math.sin(a) * r * 0.75, radius: 160 + rand() * 300, hardness: 0.4, mode: 'add', strength: 1 });
  }
  for (let i = 0; i < 250; i++) {
    const a = rand() * Math.PI * 2;
    const r = rand() * doc.worldSize * 0.25;
    doc.paint.stampDab({ x: c + Math.cos(a) * r, y: c + Math.sin(a) * r * 0.75, radius: 100 + rand() * 200, hardness: 0.2, mode: 'add', strength: 1 });
  }
}
