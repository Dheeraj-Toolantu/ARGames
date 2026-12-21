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
}

/**
 * Simulated wind field. Real weather is not needed for the MVP (BRD 7.2):
 * a seeded, smooth field gives every player the same, fair conditions.
 */
export class Wind {
  private phases: number[];
  constructor(private cfg: WindConfig, seed: number) {
    const r = makeRng(seed ^ 0x9e3779b9);
    this.phases = [r() * 6.28, r() * 6.28, r() * 6.28, r() * 6.28];
  }

  sample(t: number): WindSample {
    const { base, gust, turbulence } = this.cfg;
    const p = this.phases;
    // Slow gust envelope plus a faster flutter component.
    const g = Math.sin(t * 0.21 + p[0]) * 0.6 + Math.sin(t * 0.53 + p[1]) * 0.4;
    const x = base + gust * g;
    const y = turbulence * 0.25 * (Math.sin(t * 2.3 + p[2]) + Math.sin(t * 3.7 + p[3]) * 0.5);
    const kmh = Math.round(Math.abs(x) * 40 + 4 + Math.abs(y) * 10);
    return { x, y, kmh };
  }
}
