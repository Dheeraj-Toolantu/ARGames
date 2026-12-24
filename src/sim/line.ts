import { type V3, add, copy, dist, len, scale, sub } from './vec';
import { firstContact, type Obstacle } from './obstacles';
import { G } from './aero';

/**
 * The kite string (BRD §8): a dynamic rope, not a straight line. Shape comes
 * from Verlet integration with distance constraints that only pull (a slack
 * line curves and sags but never pushes). The force on the kite is computed
 * from how far the kite is beyond the paid-out length (elastic, damped), and it
 * is zero when the line is slack.
 */

export type LineState = 'taut' | 'slack' | 'reeling' | 'paying' | 'vibrating' | 'obstructed' | 'broken';

export interface LineConfig {
  /** Paid-out length at the start, m. */
  length: number;
  minLen: number;
  maxLen: number;
  /** Mass per metre, kg/m (cotton/manja kite line ≈ 1 g/m). */
  massPerM: number;
  /** Diameter, m (for line drag). */
  diameter: number;
  /** Stretch at the break load (elasticity / compliance). */
  stretchAtBreak: number;
  /** Damping ratio of the stretch. */
  damping: number;
  /** Rope segments for shape and contacts (fewer on slow phones). */
  segments: number;
  /** Reel speeds, m/s. */
  reelIn: number;
  payOut: number;
}

export const defaultLine = (over: Partial<LineConfig> = {}): LineConfig => ({
  length: 12,
  minLen: 2,
  maxLen: 150,
  massPerM: 0.001,
  diameter: 0.0009,
  stretchAtBreak: 0.04,
  damping: 0.7,
  segments: 24,
  reelIn: 2.6,
  payOut: 3.5,
  ...over,
});

interface RopePt {
  p: V3;
  pp: V3;
}

export class Line {
  length: number;
  broken = false;
  /** Tension at the kite, N (0 when slack). */
  tension = 0;
  /** Smoothed tension for display. */
  shown = 0;
  /** 0..1: how straight/tight the line is. */
  taut = 0;
  obstructed = false;
  /** What touches the line, if anything. */
  touching: string | null = null;
  /** -1 reeling in, +1 paying out, 0 holding. */
  reel = 0;
  private lastT = 0;
  /** Own clock for the vibration wobble (keeps runs deterministic). */
  private phaseT = 0;
  vibration = 0;
  pts: RopePt[] = [];

  constructor(public cfg: LineConfig, public anchor: V3, kite: V3) {
    this.length = cfg.length;
    this.resetShape(kite);
  }

  resetShape(kite: V3) {
    const n = this.cfg.segments;
    this.pts = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const p = { x: this.anchor.x + (kite.x - this.anchor.x) * u, y: this.anchor.y + (kite.y - this.anchor.y) * u, z: this.anchor.z + (kite.z - this.anchor.z) * u };
      this.pts.push({ p, pp: copy(p) });
    }
  }

  /** Spring constant for the current length: stretches `stretchAtBreak` at the break load. */
  stiffness(breakLoad: number) {
    return breakLoad / (this.cfg.stretchAtBreak * Math.max(1, this.length));
  }

  /** Change the paid-out length. `cmd` -1..1: negative reels in, positive pays out. */
  applyReel(cmd: number, dt: number) {
    const c = this.cfg;
    this.reel = Math.abs(cmd) < 0.05 ? 0 : Math.sign(cmd);
    const rate = cmd < 0 ? cmd * c.reelIn : cmd * c.payOut;
    this.length = Math.max(c.minLen, Math.min(c.maxLen, this.length + rate * dt));
  }

  /**
   * Line force on the kite (towards the anchor), N, and the tension.
   * A unilateral constraint: zero while the kite is within the paid-out length.
   */
  /**
   * Line force on the kite (pull only). `give` > 1 adds extra stretch in series,
   * e.g. springy branches holding a stuck kite.
   */
  force(kite: V3, vel: V3, kiteMass: number, breakLoad: number, give = 1): V3 {
    if (this.broken) {
      this.tension = 0;
      return { x: 0, y: 0, z: 0 };
    }
    const r = sub(kite, this.anchor);
    const d = len(r);
    const e = scale(r, 1 / Math.max(1e-6, d));
    const stretch = d - this.length;
    this.taut = Math.max(0, Math.min(1, (d - this.length * 0.97) / (this.length * 0.03)));
    if (stretch <= 0) {
      this.tension = 0;
      return { x: 0, y: 0, z: 0 };
    }
    const k = this.stiffness(breakLoad) / give;
    const c = 2 * this.cfg.damping * Math.sqrt(k * kiteMass);
    const vr = vel.x * e.x + vel.y * e.y + vel.z * e.z;
    const T = Math.max(0, k * stretch + c * vr);
    this.tension = T;
    return scale(e, -T);
  }

  /** Extra pull of the line itself on the kite: half its weight, and its drag in the wind. */
  loadOnKite(windAtMid: V3): V3 {
    if (this.broken) return { x: 0, y: 0, z: 0 };
    const L = this.length;
    const w = -0.5 * this.cfg.massPerM * L * G * this.taut;
    const U = Math.hypot(windAtMid.x, windAtMid.z);
    const drag = 0.5 * 1.225 * U * U * this.cfg.diameter * L * 1.1 * 0.5;
    const ux = U > 1e-6 ? windAtMid.x / U : 0;
    const uz = U > 1e-6 ? windAtMid.z / U : 1;
    return { x: ux * drag, y: w, z: uz * drag };
  }

  /** Break the line (once). */
  snap() {
    if (this.broken) return false;
    this.broken = true;
    this.tension = 0;
    return true;
  }

  /** Update the rope shape: gravity, wind drag, pull-only distance constraints and obstacle contacts. */
  stepShape(dt: number, kite: V3 | null, wind: (p: V3) => V3, obstacles: Obstacle[]) {
    this.phaseT += dt;
    const n = this.pts.length - 1;
    const seg = this.length / n;
    // Vibration: rapid tension changes make the line hum and twitch.
    const dT = Math.abs(this.tension - this.lastT) / Math.max(1e-3, dt);
    this.lastT = this.tension;
    this.vibration = Math.min(1, this.vibration * Math.exp(-dt * 4) + dT * 0.0015);
    this.shown += (this.tension - this.shown) * Math.min(1, dt * 8);
    const g = -G * dt * dt;
    for (let i = 1; i <= n; i++) {
      if (i === n && kite && !this.broken) continue;
      const q = this.pts[i];
      const w = wind(q.p);
      const vx = (q.p.x - q.pp.x) * 0.985;
      const vy = (q.p.y - q.pp.y) * 0.985;
      const vz = (q.p.z - q.pp.z) * 0.985;
      q.pp = copy(q.p);
      // Light line: the air drags it along (strongest when slack).
      const drag = 0.9 * dt;
      q.p = { x: q.p.x + vx + (w.x * dt - vx) * drag, y: q.p.y + vy + g * 0.35 + (w.y * dt - vy) * drag, z: q.p.z + vz + (w.z * dt - vz) * drag };
    }
    this.pts[0].p = copy(this.anchor);
    if (kite && !this.broken) this.pts[n].p = copy(kite);
    this.obstructed = false;
    this.touching = null;
    for (let it = 0; it < 6; it++) {
      for (let i = 0; i < n; i++) {
        const a = this.pts[i];
        const b = this.pts[i + 1];
        const d = dist(a.p, b.p);
        if (d <= seg || d < 1e-6) continue; // pull only: a slack line just curves
        const diff = (d - seg) / d;
        const fixedA = i === 0;
        const fixedB = i + 1 === n && kite && !this.broken;
        const wa = fixedA ? 0 : fixedB ? 1 : 0.5;
        const wb = fixedB ? 0 : fixedA ? 1 : 0.5;
        const dx = (b.p.x - a.p.x) * diff;
        const dy = (b.p.y - a.p.y) * diff;
        const dz = (b.p.z - a.p.z) * diff;
        a.p = { x: a.p.x + dx * wa, y: a.p.y + dy * wa, z: a.p.z + dz * wa };
        b.p = { x: b.p.x - dx * wb, y: b.p.y - dy * wb, z: b.p.z - dz * wb };
      }
      for (let i = 1; i < n; i++) {
        const q = this.pts[i];
        if (q.p.y < 0.02) q.p.y = 0.02; // lies on the ground
        const c = obstacles.length ? firstContact(q.p, 0.05, obstacles) : null;
        if (c) {
          q.p = add(q.p, scale(c.n, c.depth));
          this.obstructed = true;
          this.touching = c.obstacle.kind;
        }
      }
    }
    if (this.vibration > 0.05 && kite) {
      // A small, damped wobble perpendicular to the line.
      // A smooth standing wave along the whole line (it hums when tension jumps).
      const s0 = Math.sin(this.phaseT * 38) * this.vibration * 0.05;
      for (let i = 1; i < n; i++) this.pts[i].p.x += s0 * Math.sin((Math.PI * i) / n);
    }
  }

  state(): LineState {
    if (this.broken) return 'broken';
    if (this.obstructed) return 'obstructed';
    if (this.reel < 0) return 'reeling';
    if (this.reel > 0 && this.taut < 0.5) return 'paying';
    if (this.vibration > 0.35) return 'vibrating';
    return this.taut > 0.5 ? 'taut' : 'slack';
  }

  /** How far the rope bows away from a straight line, m (slack indicator; sag or wind bow). */
  sag(): number {
    const n = this.pts.length - 1;
    const a = this.pts[0].p;
    const b = this.pts[n].p;
    const ab = sub(b, a);
    const L2 = Math.max(1e-9, ab.x * ab.x + ab.y * ab.y + ab.z * ab.z);
    let worst = 0;
    for (let i = 1; i < n; i++) {
      const ap = sub(this.pts[i].p, a);
      const t = Math.max(0, Math.min(1, (ap.x * ab.x + ap.y * ab.y + ap.z * ab.z) / L2));
      const d = len(sub(ap, scale(ab, t)));
      if (d > worst) worst = d;
    }
    return worst;
  }
}
