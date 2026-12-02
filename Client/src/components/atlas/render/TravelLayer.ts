/** Plan 12 S10 (F1, F2): the party on the atlas - drawn in the Atlas viewer's screen-space layer
 * the way pins are (AtlasScene `screenRoot`: camera position only, never scaled), so the token,
 * the trail and the route keep their screen size at any zoom.
 *
 *   trail     where the party has been - light, dotted (round caps on short dashes)
 *   route     the planned / remaining route - solid amber over a faint dark underlay
 *   day ends  a small dot per day's end, red on an encounter day, a larger one at the end
 *   party     an amber disc with a dark ring, and a "The party" glass tag beside it
 *
 * Pure Pixi, no React and no editor code (it ships in the viewer chunk). Positions are in the
 * ROOT map's px; the scene calls `place(sx, sy, res)` on every zoom (a pan only moves the
 * screenRoot) and hides the layer while the camera's root is another map. */
import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { dashSegments } from '../viewerMath';

export interface AtlasTravelOverlay {
  /** The atlas map (map project) these points are on - drawn only while it is the viewer's root. */
  projectId: string;
  /** The party token, image px; null = not on this map. */
  party: { x: number; y: number } | null;
  /** Where the party has been, flat image px. */
  trail: readonly number[];
  /** The planned (or remaining) route, flat image px. */
  route: readonly number[];
  /** Each day's end along the route. */
  dayEnds: ReadonlyArray<{ x: number; y: number; encounter: boolean }>;
  /** The tag beside the token ("The party"). */
  label?: string;
}

const AMBER = 0xe0a75f;
const INK = 0x1c1a23;
const TRAIL = 0xf4ead6;
const RED = 0xe07a6a;

export class TravelLayer {
  root = new Container();
  private g = new Graphics();
  private tagBg = new Graphics();
  private tag: Text;
  private style: TextStyle;
  private data: AtlasTravelOverlay | null = null;

  constructor(labelPx: number) {
    this.style = new TextStyle({ fontFamily: 'Inter, system-ui, "Segoe UI", sans-serif', fontSize: Math.max(10, labelPx * 0.82), fontWeight: '600', fill: '#f4ecdc' });
    this.tag = new Text({ text: 'The party', style: this.style });
    this.rebuild();
  }

  /** A fresh Application took the old display objects with it (context loss): make new ones. */
  rebuild(): void {
    this.root = new Container();
    this.root.eventMode = 'none';
    this.g = new Graphics();
    this.tagBg = new Graphics();
    this.tag = new Text({ text: this.data?.label ?? 'The party', style: this.style });
    this.root.addChild(this.g, this.tagBg, this.tag);
    this.root.visible = false;
  }

  setData(d: AtlasTravelOverlay | null): void {
    this.data = d;
    const label = d?.label ?? 'The party';
    if (this.tag.text !== label) this.tag.text = label;
  }

  /** The party's root-map px, if there is a token. */
  partyPoint(): { x: number; y: number } | null {
    return this.data?.party ?? null;
  }

  /** Shown only while the camera is rooted in the overlay's map. */
  syncVisible(rootId: string | undefined): void {
    const d = this.data;
    this.root.visible = !!d && (!rootId || rootId === d.projectId) && (!!d.party || d.route.length >= 4 || d.trail.length >= 4);
  }

  /** Redraw for the current zoom: root px -> screenRoot-local px is (x * sx, y * sy). */
  place(sx: number, sy: number, res: number): void {
    const g = this.g;
    g.clear();
    this.tagBg.clear();
    this.tag.visible = false;
    const d = this.data;
    if (!d) return;
    const px = (v: number) => Math.round(v * res) / res;
    const toScreen = (pts: readonly number[]) => {
      const out = new Array<number>(pts.length);
      for (let i = 0; i + 1 < pts.length; i += 2) {
        out[i] = pts[i] * sx;
        out[i + 1] = pts[i + 1] * sy;
      }
      return out;
    };
    const line = (pts: number[]) => {
      g.moveTo(pts[0], pts[1]);
      for (let i = 2; i + 1 < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
    };

    // The trail: short round-capped dashes read as a dotted line.
    if (d.trail.length >= 4) {
      for (const seg of dashSegments(toScreen(d.trail), 2, 7, false)) {
        if (seg.length < 4) continue;
        line(seg);
      }
      g.stroke({ width: 3, color: TRAIL, alpha: 0.9, cap: 'round', join: 'round' });
    }

    // The route: a dark underlay (reads on light parchment and on dark sea alike), then amber.
    if (d.route.length >= 4) {
      const r = toScreen(d.route);
      line(r);
      g.stroke({ width: 7, color: INK, alpha: 0.35, cap: 'round', join: 'round' });
      line(r);
      g.stroke({ width: 4, color: AMBER, alpha: 1, cap: 'round', join: 'round' });
    }

    // Day ends: dark dots ringed in amber, red on an encounter day, a bigger one at the end.
    d.dayEnds.forEach((e, i) => {
      const last = i === d.dayEnds.length - 1;
      const x = px(e.x * sx);
      const y = px(e.y * sy);
      if (e.encounter) g.circle(x, y, last ? 6.5 : 5.5).fill({ color: RED }).stroke({ width: 2, color: INK });
      else g.circle(x, y, last ? 6.5 : 5).fill({ color: INK }).stroke({ width: last ? 2.5 : 2, color: AMBER });
    });

    // The party token + its tag.
    if (d.party) {
      const x = px(d.party.x * sx);
      const y = px(d.party.y * sy);
      g.circle(x, y + 1.5, 13).fill({ color: 0x000000, alpha: 0.25 });
      g.circle(x, y, 11).fill({ color: AMBER }).stroke({ width: 3, color: INK });
      g.circle(x - 3, y - 3.5, 3).fill({ color: 0xffffff, alpha: 0.35 });
      const padX = 8;
      const padY = 3;
      const w = this.tag.width + padX * 2;
      const h = this.tag.height + padY * 2;
      const tx = px(x + 16);
      const ty = px(y - 16 - h / 2);
      this.tagBg.roundRect(tx, ty, w, h, h / 2).fill({ color: 0x14121a, alpha: 0.74 }).stroke({ width: 1, color: 0xffffff, alpha: 0.16 });
      this.tag.position.set(tx + padX, ty + padY);
      this.tag.visible = true;
    }
  }
}
