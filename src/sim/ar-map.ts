import { BUILDING, CLOUD, GROUND, SKY, VEGETATION, type SceneResult } from '../ar/scene';
import { type Cam, rayAt } from './camera3d';
import type { Obstacle } from './obstacles';

/**
 * AR obstacle map (BRD §10.4, FR-016/FR-017). A phone browser gives us no
 * depth sensor, so this is an honest approximation: while the player looks
 * around, the camera's sky detector records how high trees and buildings rise
 * in each compass direction (a "skyline"). The player says roughly how far away
 * they are (near / medium / far), and each part of the skyline becomes a
 * simple obstacle volume at that distance with a confidence value. The kite can
 * hit these, they cast wind shadow, and the HUD warns before contact.
 */

export const BIN_DEG = 5;
const BINS = 360 / BIN_DEG;

export interface SkyBin {
  /** Top of obstacles here, degrees above the horizon (0 = clear). */
  top: number;
  /** Observations. */
  n: number;
  veg: number;
  bld: number;
}

export const DIST_M = { near: 15, medium: 30, far: 60 } as const;
export type DistChoice = keyof typeof DIST_M;

export class SkylineMap {
  bins: SkyBin[] = Array.from({ length: BINS }, () => ({ top: 0, n: 0, veg: 0, bld: 0 }));

  /** Fraction of directions looked at so far. */
  get coverage() {
    return this.bins.filter((b) => b.n >= 3).length / BINS;
  }

  /**
   * Add one analysed camera frame. `cam` must describe the same pixel grid as
   * the scene (w×h = scene size, focal length scaled to it), in the sim frame.
   */
  addFrame(scene: SceneResult, cam: Cam) {
    const { width: w, height: h, labels } = scene;
    for (let x = 0; x < w; x += 2) {
      let top = -1;
      let cls = 0;
      let lowestSky = -1;
      for (let y = 0; y < h - 1; y++) {
        const l = labels[y * w + x];
        if (l === SKY || l === CLOUD) {
          lowestSky = y;
          continue;
        }
        if ((l === VEGETATION || l === BUILDING) && labels[(y + 1) * w + x] === l) {
          top = y;
          cls = l;
          break;
        }
        if (l === GROUND) break;
      }
      // Use the top of the obstacle, or (if this column is clear) the lowest sky we saw.
      const sy = top >= 0 ? top : lowestSky >= 0 ? lowestSky : -1;
      if (sy < 0) continue;
      const d = rayAt(cam, x + 0.5, sy + 0.5);
      const elev = (Math.asin(Math.max(-1, Math.min(1, d.y))) * 180) / Math.PI;
      const az = (Math.atan2(d.x, d.z) * 180) / Math.PI;
      const b = this.bins[(((Math.round(az / BIN_DEG) % BINS) + BINS) % BINS)];
      const obs = top >= 0 ? Math.max(0, elev) : 0;
      // A clear column only says "nothing above this elevation".
      if (top < 0 && elev > b.top) continue;
      b.top = b.n === 0 ? obs : b.top + (obs - b.top) * 0.25;
      b.n++;
      if (cls === VEGETATION) b.veg++;
      if (cls === BUILDING) b.bld++;
    }
  }

  /** Turn the skyline into obstacle volumes `dist` metres from the hand. */
  obstacles(dist: number, hand = { x: 0, y: 1.3, z: 0 }): Obstacle[] {
    const out: Obstacle[] = [];
    let i = 0;
    const solid = (b: SkyBin) => b.n >= 2 && b.top > 2.5;
    const kind = (b: SkyBin) => (b.bld > b.veg ? 'building' : b.veg > 0 ? 'tree' : 'unknown');
    // Start the scan at a clear bin so groups don't wrap round the circle.
    let start = this.bins.findIndex((b) => !solid(b));
    if (start < 0) start = 0;
    while (i < BINS) {
      const b0 = this.bins[(start + i) % BINS];
      if (!solid(b0)) {
        i++;
        continue;
      }
      const k = kind(b0);
      const group: number[] = [];
      while (i < BINS) {
        const idx = (start + i) % BINS;
        const b = this.bins[idx];
        if (!solid(b) || kind(b) !== k || group.length >= (k === 'tree' ? 4 : 8)) break;
        group.push(idx);
        i++;
      }
      const bins = group.map((g) => this.bins[g]);
      const topDeg = Math.max(...bins.map((b) => b.top));
      const height = hand.y + dist * Math.tan((Math.min(70, topDeg) * Math.PI) / 180);
      const n = bins.reduce((a, b) => a + b.n, 0);
      const purity = bins.reduce((a, b) => a + Math.max(b.veg, b.bld), 0) / Math.max(1, bins.reduce((a, b) => a + b.veg + b.bld, 0));
      const confidence = Math.min(0.9, (n / (n + 12)) * (0.5 + 0.5 * purity));
      const az0 = ((group[0] - 0.5) * BIN_DEG * Math.PI) / 180;
      let az1 = ((group[group.length - 1] + 0.5) * BIN_DEG * Math.PI) / 180;
      if (az1 < az0) az1 += 2 * Math.PI; // group wraps past north
      const id = `ar-${k}-${group[0]}`;
      if (k === 'tree') {
        const mid = (az0 + az1) / 2;
        const width = dist * (az1 - az0);
        const r = Math.max(2, Math.min(8, width / 2));
        const cx = hand.x + Math.sin(mid) * dist;
        const cz = hand.z + Math.cos(mid) * dist;
        const cy = Math.max(r + 0.5, height - r);
        out.push({ kind: 'tree', id, trunk: { x: cx, z: cz, r: 0.5, h: Math.max(1, cy - r * 0.5) }, canopy: { c: { x: cx, y: cy, z: cz }, r }, confidence });
      } else {
        // A box spanning the arc, 8 m deep.
        const pts = [az0, az1].flatMap((a) => [dist, dist + 8].map((d) => ({ x: hand.x + Math.sin(a) * d, z: hand.z + Math.cos(a) * d })));
        out.push({
          kind: k === 'building' ? 'building' : 'unknown',
          id,
          min: { x: Math.min(...pts.map((p) => p.x)), y: 0, z: Math.min(...pts.map((p) => p.z)) },
          max: { x: Math.max(...pts.map((p) => p.x)), y: height, z: Math.max(...pts.map((p) => p.z)) },
          confidence,
        });
      }
    }
    return out;
  }

  /** Skyline top (degrees) towards an azimuth in degrees. */
  topAt(azDeg: number) {
    const b = this.bins[(((Math.round(azDeg / BIN_DEG) % BINS) + BINS) % BINS)];
    return b.n ? b.top : 0;
  }
}
