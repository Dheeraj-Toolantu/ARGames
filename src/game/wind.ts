import { makeRng } from './rng';

export interface WindConfig {
  /** Average horizontal wind (view-heights per second); sign = direction. */
  base: number;
  /** Extra gust strength (0 = steady air). */
  gust: number;
  /** Turbulence that makes kites wobble (0..1). */
  turbulence: number;
}

export interface WindSample {
  x: number;
  y: number;
  /** Display speed in km/h for the HUD. */
  kmh: number;
  /** A sudden gust is blowing right now (its direction: -1 or 1). */
  gust?: number;
}

/** A sudden gust: telegraphed a moment before it hits. */
export interface Gust {
  at: number;
  dur: number;
  /** Horizontal push (sign = direction) and an up/down component. */
  x: number;
  y: number;
}

/** Seconds of warning before a gust hits. */
export const GUST_WARNING = 1.3;

/**
 * Simulated wind field. Real weather is not needed for the MVP (BRD 7.2):
 * a seeded, smooth field gives every player the same, fair conditions. In a
 * Friend Battle both phones use the shared match seed and match clock, so the
 * wind, every gust and its timing are identical on both (the guest sees it
 * mirrored, like the rest of its view).
 */
export class Wind {
  private phases: number[];
  readonly gusts: Gust[] = [];
  constructor(private cfg: WindConfig, seed: number) {
    const r = makeRng(seed ^ 0x9e3779b9);
    this.phases = [r() * 6.28, r() * 6.28, r() * 6.28, r() * 6.28];
    // Sudden gusts: more often and stronger in gusty levels.
    const g = makeRng(seed ^ 0x51ed270b);
    const strength = 0.25 + cfg.gust * 0.9;
    for (let t = 5 + g() * 5; t < 900; t += 7 + g() * (14 - cfg.gust * 8)) {
      this.gusts.push({ at: t, dur: 1.2 + g() * 1.2, x: (g() < 0.5 ? -1 : 1) * strength * (0.7 + g() * 0.6), y: (g() - 0.4) * 0.35 });
    }
  }

  /** The gust blowing at time t (with its 0..1 envelope), if any. */
  gustAt(t: number): { g: Gust; k: number } | null {
    for (const g of this.gusts) {
      if (g.at > t) return null;
      if (t < g.at + g.dur) {
        const u = (t - g.at) / g.dur;
        return { g, k: Math.sin(u * Math.PI) ** 2 };
      }
    }
    return null;
  }

  /** The next gust that starts within the warning time, if any. */
  gustSoon(t: number): Gust | null {
    for (const g of this.gusts) {
      if (g.at > t + GUST_WARNING) return null;
      if (g.at > t) return g;
    }
    return null;
  }

  sample(t: number): WindSample {
    const { base, gust, turbulence } = this.cfg;
    const p = this.phases;
    // Slow gust envelope plus a faster flutter component.
    const g = Math.sin(t * 0.21 + p[0]) * 0.6 + Math.sin(t * 0.53 + p[1]) * 0.4;
    let x = base + gust * g;
    let y = turbulence * 0.25 * (Math.sin(t * 2.3 + p[2]) + Math.sin(t * 3.7 + p[3]) * 0.5);
    const sudden = this.gustAt(t);
    if (sudden) {
      x += sudden.g.x * sudden.k;
      y += sudden.g.y * sudden.k + turbulence * 0.2 * Math.sin(t * 13) * sudden.k;
    }
    const kmh = Math.round(Math.abs(x) * 40 + 4 + Math.abs(y) * 10);
    return { x, y, kmh, gust: sudden && sudden.k > 0.2 ? Math.sign(sudden.g.x) : undefined };
  }
}
