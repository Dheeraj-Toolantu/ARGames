import type { KiteBody } from './physics';

/** Kite size in world units (the view is 1 unit tall); must match the renderer. */
export const KITE_SIZE = 0.06;
const SEGMENTS = 14;
const SEG_LEN = 0.0125;

/**
 * Kite tail as a light rope (Verlet integration): it hangs under gravity, streams
 * downwind, whips round in turns and flutters, instead of just tracing the path.
 */
export class KiteTail {
  pts: { x: number; y: number; px: number; py: number }[] = [];
  private t = 0;

  /** Where the tail is tied on: the bottom tip of the kite, rotated with it. */
  static root(k: KiteBody) {
    const d = KITE_SIZE * 0.95;
    return { x: k.x - Math.sin(k.angle) * d, y: k.y - Math.cos(k.angle) * d };
  }

  step(k: KiteBody, windX: number, dt: number) {
    this.t += dt;
    const r = KiteTail.root(k);
    if (!this.pts.length || Math.hypot(this.pts[0].x - r.x, this.pts[0].y - r.y) > 0.3) {
      // (Re)start hanging straight down, e.g. after a relaunch.
      this.pts = Array.from({ length: SEGMENTS }, (_, i) => ({ x: r.x, y: r.y - i * SEG_LEN, px: r.x, py: r.y - i * SEG_LEN }));
    }
    const p = this.pts;
    p[0].px = p[0].x;
    p[0].py = p[0].y;
    p[0].x = r.x;
    p[0].y = r.y;
    const dt2 = dt * dt;
    for (let i = 1; i < p.length; i++) {
      const q = p[i];
      const vx = (q.x - q.px) * 0.96;
      const vy = (q.y - q.py) * 0.96;
      q.px = q.x;
      q.py = q.y;
      // Gravity, wind drag and a flutter that is stronger towards the end.
      const flutter = Math.sin(this.t * 14 + i * 0.9) * 0.9 * (i / p.length);
      q.x += vx + (windX * 1.6 + flutter * 0.6) * dt2 * 10;
      q.y += vy - 0.55 * dt2 * 10;
    }
    for (let it = 0; it < 3; it++) {
      for (let i = 1; i < p.length; i++) {
        const a = p[i - 1];
        const b = p[i];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1e-6;
        const diff = (d - SEG_LEN) / d;
        if (i === 1) {
          b.x -= dx * diff;
          b.y -= dy * diff;
        } else {
          a.x += dx * diff * 0.5;
          a.y += dy * diff * 0.5;
          b.x -= dx * diff * 0.5;
          b.y -= dy * diff * 0.5;
        }
      }
    }
  }
}
