import { makeRng } from '../game/rng';
import type { V3 } from './vec';
import { footprint, type Obstacle } from './obstacles';

/**
 * Simulated wind field (BRD §6.5–6.6). A spatially varying 3D vector field
 * with a base speed and direction, smooth time-correlated gusts, bounded
 * turbulence, wind shear with altitude and approximate wind shadows behind
 * obstacles. All seeded, so a training scenario replays the same gusts.
 *
 * World frame: x right, y up, z away from the player. Direction 0° blows
 * straight away from the player (+z); positive angles veer to the right.
 * The phone does not measure real wind: this is always labelled "simulated".
 */

export interface GustEvent {
  /** Start time, s. */
  at: number;
  dur: number;
  /** Speed multiplier at the peak (0.2 = a lull, 1.8 = a strong gust). */
  speedMul: number;
  /** Direction change at the peak, degrees. */
  dirDeg?: number;
}

export interface WindConfig {
  speedKmh: number;
  dirDeg: number;
  /** Random gust strength 0..1. */
  gust: number;
  /** Turbulence 0..1. */
  turbulence: number;
  /** Slow direction wander, degrees. */
  veerDeg: number;
  /** Shear exponent (wind gets stronger with height). */
  shear: number;
  seed: number;
  /** Scripted gusts and lulls, for training and fair scoring. */
  events?: GustEvent[];
}

export const WIND_PRESETS = [
  { id: 'calm', name: 'Calm', kmh: 2, range: '0–3 km/h' },
  { id: 'light', name: 'Light', kmh: 8, range: '4–10 km/h' },
  { id: 'moderate', name: 'Moderate', kmh: 15, range: '11–20 km/h' },
  { id: 'strong', name: 'Strong', kmh: 25, range: '21–30 km/h' },
  { id: 'vstrong', name: 'Very strong', kmh: 35, range: 'above 30 km/h' },
] as const;
export type WindPresetId = (typeof WIND_PRESETS)[number]['id'];

export const defaultWind = (over: Partial<WindConfig> = {}): WindConfig => ({ speedKmh: 15, dirDeg: 0, gust: 0.4, turbulence: 0.35, veerDeg: 10, shear: 0.14, seed: 1, ...over });

export interface WindProbe {
  v: V3;
  /** Horizontal speed, km/h. */
  kmh: number;
  /** 0..1: how much an obstacle is blocking the air here. */
  shadow: number;
  /** Local turbulence 0..1+. */
  turb: number;
  /** A gust (> 0) or lull (< 0) is blowing now, -1..1. */
  gust: number;
  /** Direction the air blows towards, degrees (0 = away from you). */
  dirDeg: number;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Seeded 1D value noise, -1..1, smooth. */
function noise1(table: Float32Array, t: number) {
  const i = Math.floor(t);
  const f = smooth(t - i);
  const a = table[((i % 256) + 256) % 256];
  const b = table[(((i + 1) % 256) + 256) % 256];
  return a + (b - a) * f;
}

export class WindField {
  private tg: Float32Array;
  private td: Float32Array;
  private perm: Uint8Array;
  private grad: Float32Array;
  obstacles: Obstacle[] = [];

  constructor(public cfg: WindConfig) {
    const r = makeRng(cfg.seed * 9973 + 17);
    this.tg = Float32Array.from({ length: 256 }, () => r() * 2 - 1);
    this.td = Float32Array.from({ length: 256 }, () => r() * 2 - 1);
    this.perm = Uint8Array.from({ length: 512 }, () => Math.floor(r() * 256));
    this.grad = Float32Array.from({ length: 256 * 3 }, () => r() * 2 - 1);
  }

  /** Base speed (m/s) at 10 m. */
  get baseMs() {
    return this.cfg.speedKmh / 3.6;
  }

  /** Gust factor and direction offset at time t. */
  private gustAt(t: number) {
    const c = this.cfg;
    const g = noise1(this.tg, t / 4.5) * 0.7 + noise1(this.tg, t / 1.6 + 50) * 0.3;
    let mul = 1 + c.gust * 0.55 * Math.max(-0.65, g);
    let dir = c.veerDeg * noise1(this.td, t / 9);
    let ev = 0;
    for (const e of c.events ?? []) {
      if (t < e.at || t > e.at + e.dur) continue;
      const u = (t - e.at) / e.dur;
      const env = u < 0.25 ? smooth(u / 0.25) : u > 0.75 ? smooth((1 - u) / 0.25) : 1;
      mul *= 1 + (e.speedMul - 1) * env;
      dir += (e.dirDeg ?? 0) * env;
      ev = Math.max(ev, Math.abs(e.speedMul - 1) * env) * Math.sign(e.speedMul - 1 || 1);
    }
    return { mul: Math.max(0, mul), dir, gust: Math.abs(ev) > 0.05 ? Math.sign(ev) * Math.min(1, Math.abs(ev)) : Math.max(-1, Math.min(1, c.gust * g * 1.6)) };
  }

  /** Smooth 3D vector noise (each component -1..1). */
  private vnoise(x: number, y: number, z: number) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const zi = Math.floor(z);
    const fx = smooth(x - xi);
    const fy = smooth(y - yi);
    const fz = smooth(z - zi);
    const out = [0, 0, 0];
    const P = this.perm;
    for (let c = 0; c < 8; c++) {
      const dx = c & 1;
      const dy = (c >> 1) & 1;
      const dz = (c >> 2) & 1;
      const w = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz);
      const h = P[(P[(P[(xi + dx) & 255] + yi + dy) & 255] + zi + dz) & 255];
      out[0] += w * this.grad[h * 3];
      out[1] += w * this.grad[h * 3 + 1];
      out[2] += w * this.grad[h * 3 + 2];
    }
    return out;
  }

  probe(p: V3, t: number): WindProbe {
    const c = this.cfg;
    const g = this.gustAt(t);
    const dirDeg = c.dirDeg + g.dir;
    const dr = (dirDeg * Math.PI) / 180;
    const wx = Math.sin(dr);
    const wz = Math.cos(dr);
    // Wind shear: slower near the ground, stronger higher up.
    const h = Math.max(0.3, p.y);
    let U = this.baseMs * g.mul * Math.pow(h / 10, c.shear);
    if (p.y < 0.3) U *= Math.max(0, p.y / 0.3);
    let turb = c.turbulence;
    let shadow = 0;
    let up = 0;
    for (const o of this.obstacles) {
      const f = footprint(o);
      const rx = p.x - f.x;
      const rz = p.z - f.z;
      // Distance downwind of the obstacle and sideways from its centre line.
      const along = rx * wx + rz * wz;
      const lat = Math.abs(rx * wz - rz * wx);
      const half = Math.abs(f.hx * wz) + Math.abs(f.hz * wx);
      const deep = Math.abs(f.hx * wx) + Math.abs(f.hz * wz);
      const H = f.top;
      const behind = along - deep;
      if (behind > -deep && behind < 10 * H) {
        const k = Math.max(0, behind) / (10 * H);
        const width = half + Math.max(0, behind) * 0.15;
        if (lat < width && p.y < H * (1.25 + 0.4 * k)) {
          const hf = p.y < H ? 1 : Math.max(0, 1 - (p.y - H) / (0.25 * H + 0.4 * k * H));
          const s = f.block * Math.pow(1 - k, 1.4) * (1 - 0.4 * (lat / width)) * hf * o.confidence;
          shadow = Math.max(shadow, s);
          // Rough, swirling air in the wake and near the edges.
          turb += 0.9 * s + (lat > half * 0.7 ? 0.25 * (1 - k) : 0);
        }
      } else if (behind < -deep && behind > -deep - 2 * H && lat < half && p.y < H * 1.6) {
        // Air rides up over the obstacle's windward side.
        up = Math.max(up, 0.35 * (1 - (-deep - behind) / (2 * H)) * o.confidence);
      }
    }
    U *= 1 - shadow;
    const n = this.vnoise(p.x * 0.11 + t * 0.35 * wx, p.y * 0.11, p.z * 0.11 + t * 0.35 * wz + t * 0.15);
    const tA = Math.min(1.2, turb) * 0.4 * (U + 0.6 * this.baseMs * shadow);
    const v = { x: wx * U + n[0] * tA, y: up * U + n[1] * tA * 0.6, z: wz * U + n[2] * tA };
    return { v, kmh: Math.hypot(v.x, v.z) * 3.6, shadow, turb: Math.min(1.5, turb), gust: g.gust, dirDeg };
  }

  sample(p: V3, t: number): V3 {
    return this.probe(p, t).v;
  }
}
