/** Globe maths (Plan/10 §4.5, GLB5): the equirectangular map wrapped on a unit sphere, an
 * orthographic globe camera, and every mapping between screen px, (lon, lat) and image px.
 *
 * PURE - no React, no Pixi, no editor imports - because the Atlas page's light viewer reuses it
 * in Session 2 (Plan/10 §4.9: it must never pull the editor bundle in). The globe shader
 * (engine/shaders/globe.ts) does the same sums per pixel; keep the two in step.
 *
 * Conventions (all angles DEGREES at the API, radians inside):
 *   - World axes: +X = (lon 0, lat 0), +Y = (lon 90 E, lat 0), +Z = the north pole.
 *     p(lon, lat) = (cos lat cos lon, cos lat sin lon, sin lat).
 *   - Image (equirectangular, W x H, 2:1): x = (lon + 180) / 360 * W, y = (90 - lat) / 180 * H.
 *     x = 0 is lon -180 (the seam), the centre column is lon 0; lon is reported in [-180, 180).
 *   - View space: x right, y up, z toward the viewer. Orthographic: screen = centre + (vx, -vy) * R.
 *   - The camera looks at (lon, lat) with north up (no roll): view x = east, y = north, z = the
 *     surface normal under the centre. `quaternion` is that rotation (world -> view).
 *   - Zoom 1 = the whole globe, radius GLOBE_FILL x the short side; the most zoomed in shows ~1/12
 *     of the circumference across the screen's width (R = 6 w / pi). */

export type Vec3 = [number, number, number];
/** [x, y, z, w] */
export type Quat = [number, number, number, number];

export interface LonLat {
  /** Degrees, [-180, 180). */
  lon: number;
  /** Degrees, [-90, 90]. */
  lat: number;
}

export interface ScreenHit {
  x: number;
  y: number;
  /** View-space z of the point: > 0 faces the viewer, <= 0 is on the far side. */
  depth: number;
}

export const DEG = Math.PI / 180;
/** Globe radius at zoom 1 as a share of the viewport's short side. */
export const GLOBE_FILL = 0.42;
/** The camera's centre never goes past this latitude (north-up is undefined at the pole). */
export const GLOBE_MAX_LAT = 89;
/** Home: the prime meridian, a little north - most maps put their land there. */
export const GLOBE_HOME: Readonly<{ lon: number; lat: number; zoom: number }> = { lon: 0, lat: 20, zoom: 1 };
/** Inertia time constant (ms) after a drag is released. */
export const GLOBE_INERTIA_MS = 325;

// ------------------------------------------------------------------------------ angles & image

/** Longitude wrapped into [-180, 180). */
export function wrapLon(lon: number): number {
  if (!Number.isFinite(lon)) return 0;
  const l = ((((lon + 180) % 360) + 360) % 360) - 180;
  return l === 180 ? -180 : l;
}

export function clampLat(lat: number, limit = 90): number {
  if (!Number.isFinite(lat)) return 0;
  return Math.max(-limit, Math.min(limit, lat));
}

/** Image x wrapped into [0, W): the map repeats left to right. */
export function wrapImageX(x: number, width: number): number {
  const w = ((x % width) + width) % width;
  return w >= width ? 0 : w;
}

/** Shortest signed longitude difference a - b, in (-180, 180]. */
export function lonDelta(a: number, b: number): number {
  const d = wrapLon(a - b);
  return d === -180 ? 180 : d;
}

export function lonLatToImage(ll: LonLat, width: number, height: number): { x: number; y: number } {
  return { x: wrapImageX(((wrapLon(ll.lon) + 180) / 360) * width, width), y: ((90 - clampLat(ll.lat)) / 180) * height };
}

export function imageToLonLat(x: number, y: number, width: number, height: number): LonLat {
  return { lon: wrapLon((x / width) * 360 - 180), lat: clampLat(90 - (y / height) * 180) };
}

export function lonLatToVec(lon: number, lat: number): Vec3 {
  const l = lon * DEG;
  const p = lat * DEG;
  const c = Math.cos(p);
  return [c * Math.cos(l), c * Math.sin(l), Math.sin(p)];
}

export function vecToLonLat(v: Vec3): LonLat {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  const z = Math.max(-1, Math.min(1, v[2] / len));
  // At a pole longitude is undefined; report 0 rather than atan2's sign games.
  const lon = Math.abs(z) > 1 - 1e-12 ? 0 : Math.atan2(v[1], v[0]) / DEG;
  return { lon: wrapLon(lon), lat: Math.asin(z) / DEG };
}

/** Great-circle angle between two points (degrees). */
export function angularDistance(a: LonLat, b: LonLat): number {
  const p = lonLatToVec(a.lon, a.lat);
  const q = lonLatToVec(b.lon, b.lat);
  const d = Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]));
  return Math.acos(d) / DEG;
}

// ------------------------------------------------------------------------------ rotation

export interface GlobeBasis {
  /** World direction of view +x (east at the centre). */
  east: Vec3;
  /** World direction of view +y (north at the centre). */
  north: Vec3;
  /** World direction of view +z (the surface normal under the centre, toward the viewer). */
  forward: Vec3;
}

/** North-up basis for a camera centred on (lon, lat). */
export function globeBasis(lon: number, lat: number): GlobeBasis {
  const l = lon * DEG;
  const p = lat * DEG;
  const sl = Math.sin(l);
  const cl = Math.cos(l);
  const sp = Math.sin(p);
  const cp = Math.cos(p);
  return {
    east: [-sl, cl, 0],
    north: [-sp * cl, -sp * sl, cp],
    forward: [cp * cl, cp * sl, sp],
  };
}

/** The world -> view rotation of a basis as a unit quaternion (rows of the matrix = the basis). */
export function quatFromBasis(b: GlobeBasis): Quat {
  // m[r][c]: row r = view axis r expressed in world coordinates.
  const m00 = b.east[0], m01 = b.east[1], m02 = b.east[2];
  const m10 = b.north[0], m11 = b.north[1], m12 = b.north[2];
  const m20 = b.forward[0], m21 = b.forward[1], m22 = b.forward[2];
  const tr = m00 + m11 + m22;
  let x: number, y: number, z: number, w: number;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const n = Math.hypot(x, y, z, w) || 1;
  return [x / n, y / n, z / n, w / n];
}

/** Rotate v by unit quaternion q. */
export function rotateVec(q: Quat, v: Vec3): Vec3 {
  const [qx, qy, qz, qw] = q;
  // t = 2 * cross(q.xyz, v); v' = v + w t + cross(q.xyz, t)
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [v[0] + qw * tx + (qy * tz - qz * ty), v[1] + qw * ty + (qz * tx - qx * tz), v[2] + qw * tz + (qx * ty - qy * tx)];
}

export function quatConjugate(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

// ------------------------------------------------------------------------------ camera

/** The globe view's camera. Mutable and per-frame like the flat `Camera` (never in React). */
export class GlobeCamera {
  lon = GLOBE_HOME.lon;
  lat = GLOBE_HOME.lat;
  zoom = GLOBE_HOME.zoom;
  /** Viewport in CSS px (the view sets it every frame). */
  width = 1;
  height = 1;
  /** Bumped on every change, so a renderer can skip work when nothing moved. */
  version = 0;
  /** Inertia, degrees per ms. */
  private vLon = 0;
  private vLat = 0;
  private lastDragAt = -1;
  /** An eased move (double-click centre, Home). */
  private target: { lon: number; lat: number; zoom: number } | null = null;

  setViewport(width: number, height: number): void {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.zoom = this.clampZoom(this.zoom);
    this.version++;
  }

  /** Radius (CSS px) at zoom 1. */
  baseRadius(): number {
    return GLOBE_FILL * Math.min(this.width, this.height);
  }

  /** Radius (CSS px) now. */
  radius(): number {
    return this.baseRadius() * this.zoom;
  }

  /** The most zoomed in: ~1/12 of the circumference across the screen's width. */
  maxZoom(): number {
    return Math.max(1, (6 * this.width) / Math.PI / this.baseRadius());
  }

  clampZoom(z: number): number {
    if (!Number.isFinite(z)) return 1;
    return Math.max(1, Math.min(this.maxZoom(), z));
  }

  basis(): GlobeBasis {
    return globeBasis(this.lon, this.lat);
  }

  /** World -> view rotation (north up). */
  get quaternion(): Quat {
    return quatFromBasis(this.basis());
  }

  get moving(): boolean {
    return !!this.target || this.vLon !== 0 || this.vLat !== 0;
  }

  /** Jump to (lon, lat) [and zoom] - no easing, inertia stopped. */
  lookAt(lon: number, lat: number, zoom?: number): void {
    this.stop();
    this.lon = wrapLon(lon);
    this.lat = clampLat(lat, GLOBE_MAX_LAT);
    if (zoom !== undefined) this.zoom = this.clampZoom(zoom);
    this.version++;
  }

  /** Ease to (lon, lat, zoom) over a few frames (`step` drives it). */
  easeTo(lon: number, lat: number, zoom = this.zoom): void {
    this.vLon = this.vLat = 0;
    this.target = { lon: wrapLon(lon), lat: clampLat(lat, GLOBE_MAX_LAT), zoom: this.clampZoom(zoom) };
  }

  home(): void {
    this.easeTo(GLOBE_HOME.lon, GLOBE_HOME.lat, GLOBE_HOME.zoom);
  }

  stop(): void {
    this.vLon = this.vLat = 0;
    this.target = null;
  }

  /** A rotate drag moved by (dx, dy) screen px at time `t` (ms). The point under the centre
   * moves with the pointer; north stays up. */
  dragBy(dx: number, dy: number, t?: number): void {
    if (!dx && !dy) return;
    this.target = null;
    const k = 1 / DEG / Math.max(1e-6, this.radius());
    const dLon = -dx * k;
    const dLat = dy * k;
    this.lon = wrapLon(this.lon + dLon);
    this.lat = clampLat(this.lat + dLat, GLOBE_MAX_LAT);
    this.version++;
    if (t !== undefined) {
      const dt = this.lastDragAt >= 0 ? Math.max(1, Math.min(64, t - this.lastDragAt)) : 16;
      // Smoothed velocity (deg / ms) for the fling.
      this.vLon = this.vLon * 0.5 + (dLon / dt) * 0.5;
      this.vLat = this.vLat * 0.5 + (dLat / dt) * 0.5;
      this.lastDragAt = t;
    }
  }

  /** The drag ended at `t` (ms): keep spinning if it was still moving. */
  release(t: number): void {
    const stale = this.lastDragAt < 0 || t - this.lastDragAt > 80;
    this.lastDragAt = -1;
    if (stale || Math.hypot(this.vLon, this.vLat) < 0.002) this.vLon = this.vLat = 0;
  }

  /** Advance inertia / easing by dt ms. Returns whether anything moved. */
  step(dt: number): boolean {
    const d = Math.max(0, Math.min(100, dt));
    if (this.target) {
      const a = 1 - Math.exp(-d / 90);
      const t = this.target;
      const dl = lonDelta(t.lon, this.lon);
      this.lon = wrapLon(this.lon + dl * a);
      this.lat = this.lat + (t.lat - this.lat) * a;
      this.zoom = this.zoom + (t.zoom - this.zoom) * a;
      if (Math.abs(lonDelta(t.lon, this.lon)) < 0.01 && Math.abs(t.lat - this.lat) < 0.01 && Math.abs(t.zoom - this.zoom) < 0.001) {
        this.lon = t.lon;
        this.lat = t.lat;
        this.zoom = t.zoom;
        this.target = null;
      }
      this.version++;
      return true;
    }
    if (!this.vLon && !this.vLat) return false;
    this.lon = wrapLon(this.lon + this.vLon * d);
    const lat = clampLat(this.lat + this.vLat * d, GLOBE_MAX_LAT);
    if (lat !== this.lat + this.vLat * d) this.vLat = 0; // hit the pole limit
    this.lat = lat;
    const decay = Math.exp(-d / GLOBE_INERTIA_MS);
    this.vLon *= decay;
    this.vLat *= decay;
    if (Math.hypot(this.vLon, this.vLat) < 0.0004) this.vLon = this.vLat = 0;
    this.version++;
    return true;
  }

  /** Zoom by `factor` keeping the point under (sx, sy) where it is (when it is on the globe). */
  zoomAt(sx: number, sy: number, factor: number): void {
    const next = this.clampZoom(this.zoom * factor);
    if (next === this.zoom) return;
    this.target = null;
    const before = this.screenToLonLat(sx, sy);
    this.zoom = next;
    if (before) {
      // Two fixed-point passes: exact at the centre, within a fraction of a px elsewhere.
      for (let i = 0; i < 2; i++) {
        const after = this.screenToLonLat(sx, sy);
        if (!after) break;
        this.lon = wrapLon(this.lon + lonDelta(before.lon, after.lon));
        this.lat = clampLat(this.lat + (before.lat - after.lat), GLOBE_MAX_LAT);
      }
    }
    this.version++;
  }

  /** Double-click: ease the point under (sx, sy) to the centre. False when off the globe. */
  centreOn(sx: number, sy: number): boolean {
    const ll = this.screenToLonLat(sx, sy);
    if (!ll) return false;
    this.easeTo(ll.lon, ll.lat);
    return true;
  }

  // -------------------------------------------------------------------------- projection

  /** Screen (CSS px) -> the point on the globe, or null off the sphere. */
  screenToLonLat(sx: number, sy: number): LonLat | null {
    const r = this.radius();
    const vx = (sx - this.width / 2) / r;
    const vy = (this.height / 2 - sy) / r;
    const r2 = vx * vx + vy * vy;
    if (!(r2 <= 1)) return null;
    const vz = Math.sqrt(1 - r2);
    const b = this.basis();
    const w: Vec3 = [
      b.east[0] * vx + b.north[0] * vy + b.forward[0] * vz,
      b.east[1] * vx + b.north[1] * vy + b.forward[1] * vz,
      b.east[2] * vx + b.north[2] * vy + b.forward[2] * vz,
    ];
    return vecToLonLat(w);
  }

  /** (lon, lat) -> screen (CSS px) and depth (> 0 = the visible side). */
  lonLatToScreen(lon: number, lat: number): ScreenHit {
    const p = lonLatToVec(lon, lat);
    const b = this.basis();
    const vx = p[0] * b.east[0] + p[1] * b.east[1] + p[2] * b.east[2];
    const vy = p[0] * b.north[0] + p[1] * b.north[1] + p[2] * b.north[2];
    const vz = p[0] * b.forward[0] + p[1] * b.forward[1] + p[2] * b.forward[2];
    const r = this.radius();
    return { x: this.width / 2 + vx * r, y: this.height / 2 - vy * r, depth: vz };
  }

  /** Screen -> image px of a W x H equirectangular map, or null off the sphere. */
  screenToImage(sx: number, sy: number, width: number, height: number): { x: number; y: number } | null {
    const ll = this.screenToLonLat(sx, sy);
    return ll ? lonLatToImage(ll, width, height) : null;
  }

  imageToScreen(x: number, y: number, width: number, height: number): ScreenHit {
    const ll = imageToLonLat(x, y, width, height);
    return this.lonLatToScreen(ll.lon, ll.lat);
  }

  /** The image point under the screen centre. */
  centreImage(width: number, height: number): { x: number; y: number } {
    return lonLatToImage({ lon: this.lon, lat: this.lat }, width, height);
  }
}

/** Screen px per image px at the globe's centre (vertical; horizontal is x cos(lat)). */
export function globeScreenPerImagePx(cam: GlobeCamera, imageHeight: number): number {
  return (cam.radius() * Math.PI) / Math.max(1, imageHeight);
}

/** A flat camera (screen = world * zoom + offset) that matches the globe at its centre: the image
 * point under the centre sits at the screen centre at the globe's local scale. The flat tools'
 * screen-px tolerances (pin hit tests, label handles) read the flat camera, so the globe view keeps
 * the editor's camera on this while it shows; "Open flat view here" is this camera. */
export function tangentCamera(cam: GlobeCamera, imageWidth: number, imageHeight: number): { x: number; y: number; zoom: number } {
  const zoom = globeScreenPerImagePx(cam, imageHeight);
  const c = cam.centreImage(imageWidth, imageHeight);
  return { x: cam.width / 2 - c.x * zoom, y: cam.height / 2 - c.y * zoom, zoom };
}

/** The globe zoom that shows about as much of the map as a flat view `flatZoom` (screen px per
 * image px) does: the same image px per screen px at the centre. */
export function globeZoomForFlat(cam: GlobeCamera, flatZoom: number, imageHeight: number): number {
  const r = (flatZoom * imageHeight) / Math.PI;
  return cam.clampZoom(r / cam.baseRadius());
}

/** "25°E 20°N" */
export function formatLonLat(ll: LonLat, digits = 0): string {
  const lon = Math.abs(ll.lon).toFixed(digits);
  const lat = Math.abs(ll.lat).toFixed(digits);
  return `${lon}°${ll.lon < 0 ? 'W' : 'E'} ${lat}°${ll.lat < 0 ? 'S' : 'N'}`;
}
