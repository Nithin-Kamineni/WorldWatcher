/** Token sprites for the Pixi play map (parity T1-T5). One Container per token, rebuilt only
 * when that token's object changes - a token being DRAGGED is moved by setting its container's
 * position, which costs nothing in React (charter S1, parity X2). */
import { CanvasSource, Container, Graphics, Sprite, Text, Texture } from 'pixi.js';
import type { PlacedToken } from '../../types/token';
import { TOKEN_OUTLINE_WIDTH } from '../../types/token';

const TEXTURE_PX = 256;

/** Circular token art, cut once per image URL into a 256² canvas and shared by every token
 * that uses it. A failed load (missing file, an external URL without CORS) resolves to null and
 * the token draws its initial instead - never a broken or tainted texture. */
const textureCache = new Map<string, Promise<Texture | null>>();

async function loadTokenTexture(src: string): Promise<Texture | null> {
  let p = textureCache.get(src);
  // A context-loss rebuild destroys the old Application WITH its textures (PixiHost), and these
  // are shared across Applications: a destroyed one has no source ("reading 'alphaMode'" in the
  // rebuilt scene, EDPa X3). Cut it again from the (HTTP-cached) image.
  if (p && (await p)?.destroyed) {
    textureCache.delete(src);
    p = undefined;
  }
  if (!p) {
    p = new Promise<Texture | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = TEXTURE_PX;
          canvas.height = TEXTURE_PX;
          const g = canvas.getContext('2d')!;
          g.beginPath();
          g.arc(TEXTURE_PX / 2, TEXTURE_PX / 2, TEXTURE_PX / 2, 0, Math.PI * 2);
          g.clip();
          // Cover-fit, like the Konva Image stretched to a square with cornerRadius.
          g.drawImage(img, 0, 0, TEXTURE_PX, TEXTURE_PX);
          resolve(new Texture({ source: new CanvasSource({ resource: canvas, autoGenerateMipmaps: true, scaleMode: 'linear' }) }));
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = src;
    });
    textureCache.set(src, p);
  }
  return p;
}

const LABEL_STYLE = { fontFamily: 'Roboto, Arial, sans-serif', fontSize: 12, fill: '#ffffff', stroke: { color: '#000000', width: 2.5 }, align: 'center' as const };
const BADGE_STYLE = { fontFamily: 'Roboto, Arial, sans-serif', fontSize: 10, fontWeight: 'bold' as const, fill: '#ffffff', align: 'center' as const };

function dashedCircle(g: Graphics, r: number, dash: number, gap: number, width: number, color: number, alpha: number): void {
  const circ = 2 * Math.PI * r;
  const n = Math.max(4, Math.floor(circ / (dash + gap)));
  const step = (Math.PI * 2) / n;
  const on = step * (dash / (dash + gap));
  for (let i = 0; i < n; i++) {
    const a0 = i * step;
    g.moveTo(Math.cos(a0) * r, Math.sin(a0) * r).arc(0, 0, r, a0, a0 + on);
  }
  g.stroke({ width, color, alpha });
}

function badge(parent: Container, x: number, y: number, r: number, fill: string, text?: string): void {
  const c = new Container();
  c.position.set(x, y);
  c.addChild(new Graphics().circle(0, 0, r).fill(fill).stroke({ width: 1, color: 0xffffff }));
  if (text) {
    const t = new Text({ text, style: BADGE_STYLE, resolution: 3 });
    t.anchor.set(0.5);
    c.addChild(t);
  }
  parent.addChild(c);
}

interface TokenNode {
  token: PlacedToken;
  selected: boolean;
  container: Container;
  /** The counter-flip group (art stays upright on a flipped floor, parity C7). */
  inner: Container;
}

export class TokenLayer {
  readonly root = new Container();
  private nodes = new Map<string, TokenNode>();
  private flipH = false;
  private flipV = false;
  private readOnly = false;
  /** Called when an async texture lands, so the view redraws. */
  onChange: () => void = () => {};

  constructor() {
    this.root.eventMode = 'none';
  }

  setOrientation(flipH: boolean, flipV: boolean): void {
    if (flipH === this.flipH && flipV === this.flipV) return;
    this.flipH = flipH;
    this.flipV = flipV;
    for (const n of this.nodes.values()) n.inner.scale.set(flipH ? -1 : 1, flipV ? -1 : 1);
  }

  sync(tokens: readonly PlacedToken[], selectedIds: readonly string[], readOnly: boolean): void {
    if (readOnly !== this.readOnly) {
      // The DM-only badges come and go with readOnly: rebuild every token.
      this.readOnly = readOnly;
      for (const [id, n] of this.nodes) {
        n.container.destroy({ children: true });
        this.nodes.delete(id);
      }
    }
    const selected = new Set(selectedIds);
    const seen = new Set<string>();
    tokens.forEach((token, index) => {
      seen.add(token.id);
      const isSel = selected.has(token.id);
      let node = this.nodes.get(token.id);
      if (!node || node.token !== token || node.selected !== isSel) {
        if (node && node.token.imageSrc === token.imageSrc && node.token.size === token.size && node.token.name === token.name && !needsRebuild(node.token, token) && node.selected === isSel) {
          // Only the position changed: the common case while a session runs.
          node.container.position.set(token.x, token.y);
          node.token = token;
        } else {
          if (node) node.container.destroy({ children: true });
          node = this.build(token, isSel);
          this.nodes.set(token.id, node);
        }
      }
      if (this.root.getChildIndex(node.container) !== index) this.root.setChildIndex(node.container, Math.min(index, this.root.children.length - 1));
    });
    for (const [id, n] of this.nodes) {
      if (seen.has(id)) continue;
      n.container.destroy({ children: true });
      this.nodes.delete(id);
    }
  }

  /** Move one token's drawing without touching its data (a drag in progress). */
  setDragPosition(id: string, x: number, y: number): void {
    this.nodes.get(id)?.container.position.set(x, y);
  }

  /** Put a dragged token back where its data says (after the drop, the page may snap it). */
  resetPosition(id: string): void {
    const n = this.nodes.get(id);
    if (n) n.container.position.set(n.token.x, n.token.y);
  }

  private build(token: PlacedToken, selected: boolean): TokenNode {
    const container = new Container();
    container.position.set(token.x, token.y);
    container.eventMode = 'none';
    const inner = new Container();
    inner.scale.set(this.flipH ? -1 : 1, this.flipV ? -1 : 1);
    container.addChild(inner);
    this.root.addChild(container);
    const r = token.size / 2;

    // Art, or the initial on a grey disc until (or unless) the art loads.
    const art = new Container();
    inner.addChild(art);
    const placeholder = new Container();
    placeholder.addChild(new Graphics().circle(0, 0, r).fill('#546e7a'));
    const initial = new Text({ text: token.name.charAt(0).toUpperCase() || '?', style: { ...BADGE_STYLE, fontSize: Math.max(6, r) }, resolution: 2 });
    initial.anchor.set(0.5);
    placeholder.addChild(initial);
    art.addChild(placeholder);
    if (token.imageSrc) {
      void loadTokenTexture(token.imageSrc).then((tex) => {
        if (!tex || container.destroyed) return;
        const sprite = new Sprite(tex);
        sprite.anchor.set(0.5);
        sprite.width = token.size;
        sprite.height = token.size;
        art.removeChildren().forEach((c) => c.destroy({ children: true }));
        art.addChild(sprite);
        this.onChange();
      });
    }

    const rings = new Graphics();
    const bloodied = !!token.hp && token.hp.max > 0 && token.hp.current <= token.hp.max / 2;
    if (bloodied) rings.circle(0, 0, r).fill({ color: '#ff1744', alpha: 0.1 });
    if (token.relationTint) rings.circle(0, 0, r).fill({ color: token.relationTint, alpha: 0.16 });
    rings.circle(0, 0, r).stroke({ width: TOKEN_OUTLINE_WIDTH, color: token.outlineColor });
    if (token.isCurrentTurn) rings.circle(0, 0, r + 4).stroke({ width: 3, color: '#ffd700', alpha: 0.9 });
    inner.addChild(rings);
    if (selected && !this.readOnly) {
      const sel = new Graphics();
      dashedCircle(sel, r + (token.isCurrentTurn ? 9 : 4), 6, 4, 2.5, 0x29b6f6, 0.95);
      inner.addChild(sel);
    }

    const label = new Text({ text: token.name, style: { ...LABEL_STYLE, wordWrap: true, wordWrapWidth: Math.max(token.size, 80) }, resolution: 2 });
    label.anchor.set(0.5, 0);
    label.position.set(0, r + 4);
    inner.addChild(label);

    if (token.effects.length > 0) badge(inner, r * 0.7, -r * 0.7, 8, '#c0392b', String(token.effects.length));
    if (token.concentrating) badge(inner, r * 0.7, r * 0.7, 8, '#1e88e5');
    if (token.reactionSpent) badge(inner, -r * 0.7, r * 0.7, 8, '#757575');
    if (!this.readOnly && token.tempHp && token.tempHp > 0) badge(inner, -r * 0.7, -r * 0.7, 9, '#26a69a', String(token.tempHp));
    return { token, selected, container, inner };
  }

  destroy(): void {
    this.root.destroy({ children: true });
    this.nodes.clear();
  }
}

/** Anything drawn other than position. */
function needsRebuild(a: PlacedToken, b: PlacedToken): boolean {
  return (
    a.outlineColor !== b.outlineColor ||
    a.relationTint !== b.relationTint ||
    !!a.isCurrentTurn !== !!b.isCurrentTurn ||
    (a.hp?.current ?? null) !== (b.hp?.current ?? null) ||
    (a.hp?.max ?? null) !== (b.hp?.max ?? null) ||
    a.effects.length !== b.effects.length ||
    !!a.concentrating !== !!b.concentrating ||
    !!a.reactionSpent !== !!b.reactionSpent ||
    (a.tempHp ?? 0) !== (b.tempHp ?? 0)
  );
}
