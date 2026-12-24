import { makeRng } from '../game/rng';
import { type V3, add, copy, cross, dot, len, madd, norm, scale, sub, v3 } from './vec';
import { G, aeroForce, type Aero } from './aero';
import { Line, defaultLine, type LineConfig } from './line';
import { clearance, firstContact, type Contact, type Obstacle } from './obstacles';
import type { KiteProfile } from './profiles';
import type { WindField, WindProbe } from './windfield';

/**
 * Kite flight controller (BRD §6, §17.1): a fixed-step simulation of one kite
 * on one line.
 *
 * Every step: read the controls and change the paid-out line → sample the
 * wind at the kite → relative airflow → lift and drag from the sail's
 * orientation (angle of attack, stall) → gravity, line force and contacts →
 * integrate (semi-implicit Euler) → rope shape and obstacle contacts.
 *
 * Orientation: a single-line kite hangs from its bridle, so its sail faces the
 * line, tilted by the bridle angle. The nose points along the "wind window"
 * (the sphere the line allows); steering turns the nose, which tilts the lift
 * sideways, so the kite flies where its nose points. Turning needs airflow.
 */

export const DT = 1 / 120;

export type Phase = 'ready' | 'flying' | 'entangled' | 'landed' | 'crashed' | 'free';

export interface SimInput {
  /** Steering -1 (left) .. 1 (right). */
  steer: number;
  /** -1 reel in (pull) .. 1 pay out (release). */
  reel: number;
}

export interface KiteSimConfig {
  profile: KiteProfile;
  wind: WindField;
  obstacles?: Obstacle[];
  /** Hand position, m. */
  anchor?: V3;
  line?: Partial<LineConfig>;
  /** Beginner: extra self-righting and softer stalls. Expert: plain physics. */
  assist?: 'beginner' | 'expert';
  /** Line strength multiplier (1 = the kite's rated load). */
  lineStrength?: number;
  seed?: number;
  /** Where the kite waits before launch (held up downwind). */
  launchAt?: V3;
}

export interface KiteEvent {
  t: number;
  type: 'launch' | 'collision' | 'canopy' | 'entangled' | 'freed' | 'snap' | 'landed' | 'crashed' | 'stall' | 'recovered';
  detail?: string;
  speed?: number;
}

const KITE_R = 0.35;
/** Branches holding a stuck kite flex: about 3× the line's own stretch. */
const BRANCH_GIVE = 3;

export class KiteSim {
  p: V3;
  v: V3 = v3();
  /** Nose heading in the wind window, radians (0 = up, + = right). */
  psi = 0;
  psiDot = 0;
  phase: Phase = 'ready';
  t = 0;
  line: Line;
  aero: Aero | null = null;
  probe: WindProbe;
  stalled = false;
  /** Sail orientation for drawing: face normal, nose and side vectors. */
  normal: V3 = v3(0, 0, 1);
  nose: V3 = v3(0, 1, 0);
  side: V3 = v3(1, 0, 0);
  /** Canopy inflation 0..1 (soft kites). */
  inflation = 1;
  /** Freeing a kite stuck in a tree: 0..1. */
  freeProgress = 0;
  stuckAt: Contact | null = null;
  /** Distance to the nearest obstacle, m. */
  clearance = Infinity;
  nearest: Obstacle | null = null;
  events: KiteEvent[] = [];
  collisions = 0;
  /** The beginner slip clutch is working this step. */
  clutch = false;
  tail: { p: V3; pp: V3 }[] = [];
  private acc = 0;
  private rng: () => number;
  private canopyT = 0;
  private pullPhase: 'none' | 'pulled' = 'none';
  private lastSteerSign = 0;
  private disturbed = 0;
  private stallT = 0;
  readonly anchor: V3;
  readonly cfg: Required<Omit<KiteSimConfig, 'line' | 'launchAt'>> & { launchAt: V3 };

  constructor(cfg: KiteSimConfig) {
    const anchor = cfg.anchor ?? v3(0, 1.3, 0);
    const lc = defaultLine(cfg.line);
    // A helper holds the kite up downwind with the line just tight.
    const launchAt = cfg.launchAt ?? v3(0, 2.2, Math.sqrt(Math.max(9, (lc.length * 0.995) ** 2 - 0.81)));
    this.cfg = { obstacles: [], assist: 'beginner', lineStrength: 1, seed: 1, ...cfg, anchor, launchAt };
    this.anchor = anchor;
    this.rng = makeRng((cfg.seed ?? 1) * 7919 + 3);
    this.p = copy(launchAt);
    this.line = new Line(lc, anchor, this.p);
    this.line.length = len(sub(launchAt, anchor)) / 0.995;
    this.probe = cfg.wind.probe(this.p, 0);
    this.cfg.wind.obstacles = this.cfg.obstacles;
    this.orient(0);
    this.initTail();
  }

  get profile() {
    return this.cfg.profile;
  }
  get breakLoad() {
    return this.cfg.profile.maxLoad * this.cfg.lineStrength;
  }
  get altitude() {
    return this.p.y;
  }
  get airborne() {
    return this.phase === 'flying' || this.phase === 'free';
  }
  /** Elevation angle of the kite seen from the hand, degrees. */
  get elevation() {
    const r = sub(this.p, this.anchor);
    return (Math.atan2(r.y, Math.hypot(r.x, r.z)) * 180) / Math.PI;
  }

  launch() {
    if (this.phase !== 'ready') return;
    this.phase = 'flying';
    // The helper tosses it up as they let go (a little harder in beginner mode).
    this.v = v3(0, this.cfg.assist === 'beginner' ? 3.2 : 1.8, -0.4);
    this.event('launch');
  }

  /** Back to the launch spot (after a landing, crash, or a snapped line). */
  relaunch() {
    const lc = this.line.cfg;
    this.p = copy(this.cfg.launchAt);
    this.v = v3();
    this.psi = 0;
    this.psiDot = 0;
    this.line = new Line({ ...lc, length: lc.length }, this.anchor, this.p);
    this.line.length = len(sub(this.p, this.anchor)) / 0.995;
    this.phase = 'ready';
    this.freeProgress = 0;
    this.stuckAt = null;
    this.initTail();
  }

  /** Run fixed steps for the elapsed real time (frame-rate independent). Returns steps run. */
  advance(frameDt: number, input: SimInput, maxSteps = 12): number {
    this.acc = Math.min(this.acc + frameDt, DT * maxSteps);
    let n = 0;
    while (this.acc >= DT) {
      this.step(input);
      this.acc -= DT;
      n++;
    }
    return n;
  }

  step(input: SimInput) {
    const dt = DT;
    this.t += dt;
    const prof = this.cfg.profile;
    const steer = Math.max(-1, Math.min(1, input.steer || 0));
    let reel = Math.max(-1, Math.min(1, input.reel || 0));
    // Beginner: the reel has a slip clutch. It stops pulling near the limit and
    // lets line run out before it snaps. Expert: no clutch.
    this.clutch = false;
    if (this.cfg.assist === 'beginner' && !this.line.broken && (this.phase === 'flying' || this.phase === 'entangled')) {
      if (this.line.tension / this.breakLoad > 0.7 && reel < 0) {
        reel = 0;
        this.clutch = true;
      }
      // Past 80 % of the break load the clutch lets line out as fast as the kite pulls.
      const k = this.line.stiffness(this.breakLoad) / (this.phase === 'entangled' ? BRANCH_GIVE : 1);
      const d = len(sub(this.p, this.anchor));
      const minLen = d - (0.8 * this.breakLoad) / k;
      if (this.line.length < minLen) {
        this.line.length = Math.min(this.line.cfg.maxLen, minLen);
        this.clutch = true;
      }
    }
    // Winding in against a heavy pull is slow: no reel turns freely under load.
    if (reel < 0 && !this.line.broken) reel *= Math.max(0.2, 1 - 0.8 * (this.line.tension / this.breakLoad));
    if (this.phase !== 'ready' && this.phase !== 'free') this.line.applyReel(reel, dt);
    else this.line.reel = 0;

    const windAt = (q: V3) => this.cfg.wind.sample(q, this.t);
    this.probe = this.cfg.wind.probe(this.p, this.t);

    if (this.phase === 'ready') {
      // Held by a helper downwind until launch.
      this.p = copy(this.cfg.launchAt);
      this.v = v3();
      this.orient(dt);
      this.line.force(this.p, this.v, prof.mass, this.breakLoad);
      this.line.stepShape(dt, this.p, windAt, this.cfg.obstacles);
      this.stepTail(dt);
      return;
    }
    if (this.phase === 'landed' || this.phase === 'crashed') {
      this.v = v3();
      // On the ground: reeling in drags the kite over the grass (friction only).
      if (!this.line.broken) {
        const r = sub(this.p, this.anchor);
        const d = Math.hypot(r.x, r.z);
        const flat = Math.max(0.5, Math.sqrt(Math.max(0, this.line.length ** 2 - (this.anchor.y - this.p.y) ** 2)));
        if (d > flat) {
          this.p = { x: this.anchor.x + (r.x / d) * flat, y: this.p.y, z: this.anchor.z + (r.z / d) * flat };
          this.line.tension = 0.6 * prof.mass * G;
        } else this.line.tension = 0;
        this.line.taut = d > flat * 0.97 ? 1 : 0;
      }
      this.line.stepShape(dt, this.p, windAt, this.cfg.obstacles);
      this.stepTail(dt);
      return;
    }

    if (this.phase === 'entangled') return this.stepEntangled(input, dt, windAt);

    // ---- heading (yaw/roll response) ----
    const vrel0 = sub(this.probe.v, this.v);
    const air = len(vrel0);
    const slack = 1 - this.line.taut;
    const beginner = this.cfg.assist === 'beginner';
    const airK = Math.min(air, 14) / 5;
    let cmd = steer * prof.turnRate * airK * (beginner ? 0.85 : 1);
    // Self-righting (stability): the nose swings back up. A slack line loses it.
    const stab = (prof.stability + (beginner ? 1.1 : 0)) * Math.min(air / 5, 1.6) * (0.3 + 0.7 * (this.phase === 'free' ? 0.2 : 1 - slack));
    cmd += -stab * Math.sin(this.psi);
    // Turbulence and knocks make it wobble.
    const wob = (this.probe.turb * 1.3 + this.disturbed * 4) * Math.sin(this.t * 2.9 + this.rng() * 0.3) * Math.min(1, air / 4);
    cmd += wob;
    this.disturbed = Math.max(0, this.disturbed - dt);
    this.psiDot += (cmd - this.psiDot) * Math.min(1, dt / prof.turnLag);
    this.psi += this.psiDot * dt;
    if (this.psi > Math.PI) this.psi -= 2 * Math.PI;
    if (this.psi < -Math.PI) this.psi += 2 * Math.PI;

    // ---- forces and integration ----
    // A light kite in fast air is "stiff": its aerodynamic damping time
    // m / (ρ·A·V·C) can be shorter than the step, so the force part is sub-stepped
    // (re-evaluating the airflow each time) to stay stable. The outer step stays
    // fixed, so results don't depend on the frame rate.
    const prev = copy(this.p);
    const V0 = len(sub(this.probe.v, this.v)) + 1;
    const tau = prof.mass / (1.225 * prof.area * V0 * 1.6);
    const n = Math.min(16, Math.max(1, Math.ceil(dt / (0.35 * tau))));
    const h = dt / n;
    let a: Aero | null = null;
    for (let i = 0; i < n; i++) {
      this.orient(h);
      const vrel = sub(this.probe.v, this.v);
      this.inflation = prof.inflateMs > 0 ? Math.min(1, (len(vrel) / prof.inflateMs) ** 2) : 1;
      // A slack single line can't hold the sail at its angle: it luffs.
      const eff = this.inflation * (this.phase === 'free' ? 0.55 : 0.45 + 0.55 * this.line.taut);
      a = aeroForce(vrel, this.normal, prof, eff);
      if (beginner && a.stalled) {
        // Assisted mode softens a stall (expert mode uses the plain curve).
        a.lift = scale(a.lift, 1.25);
      }
      let F = v3(0, -prof.mass * G, 0);
      F = add(F, a.lift);
      F = add(F, a.drag);
      // A tail adds a little drag (and steadies the kite, already in its stability).
      if (prof.tailM > 0) F = madd(F, norm(vrel, v3(0, 0, 1)), a.q * 0.004 * prof.tailM);
      F = add(F, this.line.force(this.p, this.v, prof.mass, this.breakLoad));
      if (!this.line.broken) {
        const mid = scale(add(this.p, this.anchor), 0.5);
        F = add(F, this.line.loadOnKite(windAt(mid)));
      }
      if (!this.line.broken && this.line.tension > this.breakLoad) {
        if (this.line.snap()) this.event('snap', `${Math.round(this.line.tension)} N`);
        this.phase = 'free';
      }
      // Semi-implicit Euler.
      this.v = madd(this.v, F, h / prof.mass);
      this.v = scale(this.v, 1 - 0.05 * h); // tiny numerical damping
      // Bounded forces: no kite flies faster than this.
      const sp = len(this.v);
      if (sp > 45) this.v = scale(this.v, 45 / sp);
      this.p = madd(this.p, this.v, h);
      // Keep the line from over-stretching (stiff-spring safety).
      if (!this.line.broken) {
        const r = sub(this.p, this.anchor);
        const d = len(r);
        const maxD = this.line.length * (1 + this.line.cfg.stretchAtBreak * 1.6);
        if (d > maxD) {
          const e = scale(r, 1 / d);
          this.p = madd(this.anchor, e, maxD);
          const vr = dot(this.v, e);
          if (vr > 0) this.v = madd(this.v, e, -vr);
        }
      }
    }
    this.aero = a;
    const wasStalled = this.stalled;
    this.stalled = !!a && a.stalled && a.vrel > 1;
    if (this.stalled && !wasStalled) {
      this.stallT = this.t;
      this.event('stall');
    }
    if (!this.stalled && wasStalled && this.t - this.stallT > 0.4) this.event('recovered');

    this.collide(prev, dt);

    // ---- ground ----
    if (this.p.y < KITE_R) {
      const sp = len(this.v);
      this.p.y = KITE_R;
      if (this.phase === 'free') {
        this.phase = sp > 6 ? 'crashed' : 'landed';
      } else this.phase = sp > 6 ? 'crashed' : 'landed';
      this.event(this.phase === 'crashed' ? 'crashed' : 'landed', undefined, sp);
      this.v = v3();
    }

    const cl = clearance(this.p, this.cfg.obstacles);
    this.clearance = cl.d;
    this.nearest = cl.o;
    this.line.stepShape(dt, this.line.broken ? null : this.p, windAt, this.cfg.obstacles);
    this.stepTail(dt);
  }

  /** Sail orientation from the line direction, bridle angle and heading. */
  private orient(_dt: number) {
    const prof = this.cfg.profile;
    const r = sub(this.p, this.anchor);
    const er = norm(r, v3(0, 0, 1));
    let up = sub(v3(0, 1, 0), scale(er, er.y));
    if (len(up) < 1e-3) up = v3(0, 0, -1);
    up = norm(up);
    const side = cross(up, er);
    this.nose = add(scale(up, Math.cos(this.psi)), scale(side, Math.sin(this.psi)));
    this.side = cross(this.nose, er);
    if (this.phase === 'free') {
      // No line: the kite weathervanes, tumbling slowly.
      const vrel = norm(sub(this.probe.v, this.v), v3(0, 0, 1));
      this.normal = norm(add(scale(vrel, 0.6), scale(this.nose, 0.8)));
      return;
    }
    // Bridle tilts the sail into the wind; a slack line lets it fall flatter.
    const beta = ((prof.bridleDeg + (1 - this.line.taut) * 24) * Math.PI) / 180;
    const held = norm(add(scale(er, Math.cos(beta)), scale(this.nose, Math.sin(beta))));
    // A slack line holds nothing: the sail swings flat to the airflow and the
    // kite drifts back downwind like a parachute until the line comes tight.
    const slack = this.phase === 'ready' ? 0 : 1 - this.line.taut;
    if (slack > 0.01) {
      const vr = norm(sub(this.probe.v, this.v), er);
      this.normal = norm(add(scale(held, 1 - slack), scale(vr, slack)), held);
    } else this.normal = held;
  }

  private collide(prev: V3, dt: number) {
    const obs = this.cfg.obstacles;
    if (!obs.length) return;
    // Swept check: test along the path so a fast kite can't tunnel through.
    const steps = Math.max(1, Math.ceil(len(sub(this.p, prev)) / (KITE_R * 0.8)));
    let c: Contact | null = null;
    for (let i = 1; i <= steps && !c; i++) {
      const q = madd(prev, sub(this.p, prev), i / steps);
      c = firstContact(q, KITE_R, obs);
      if (c) this.p = q;
    }
    if (!c) {
      this.canopyT = 0;
      return;
    }
    this.p = madd(this.p, c.n, c.depth + 0.01);
    const vn = dot(this.v, c.n);
    const speed = len(this.v);
    if (vn < 0) {
      const e = c.part === 'canopy' ? 0.05 : 0.2;
      this.v = madd(this.v, c.n, -(1 + e) * vn);
      // Friction: branches grab much more than walls.
      this.v = scale(this.v, c.part === 'canopy' ? 0.45 : 0.75);
      if (this.canopyT === 0 || c.part !== 'canopy') {
        this.collisions++;
        this.disturbed = Math.min(1.2, 0.3 + speed * 0.08);
        this.event(c.part === 'canopy' ? 'canopy' : 'collision', c.obstacle.kind, speed);
      }
    }
    if (c.part === 'canopy') {
      this.canopyT += dt;
      const limit = this.cfg.assist === 'beginner' ? 1.1 : 0.6;
      // Sitting in the branches, or a hard hit, tangles the kite.
      if (!this.line.broken && (this.canopyT > limit || (speed > 6 && this.rng() < 0.6))) {
        this.phase = 'entangled';
        this.stuckAt = c;
        this.freeProgress = 0;
        this.pullPhase = 'none';
        this.v = v3();
        this.event('entangled', c.obstacle.id);
      }
    }
  }

  /**
   * Stuck in a tree (a game mechanic, BRD §11.2): free it with gentle tugs:
   * pull until the line is firm, then let it go slack, a few times. Wiggling the
   * steering helps a little. Yanking too hard can still snap the line.
   */
  private stepEntangled(input: SimInput, dt: number, windAt: (p: V3) => V3) {
    const prof = this.cfg.profile;
    this.v = v3();
    // The line only pulls when it's shorter than the distance to the stuck kite.
    // The branches bend a little, so tension builds more gently than in open air.
    this.line.force(this.p, this.v, prof.mass, this.breakLoad, BRANCH_GIVE);
    const ratio = this.line.tension / this.breakLoad;
    if (this.line.tension > this.breakLoad) {
      if (this.line.snap()) this.event('snap', `${Math.round(this.line.tension)} N`);
      this.phase = 'free';
      this.stuckAt = null;
      return;
    }
    if (this.pullPhase === 'none' && ratio > 0.2) this.pullPhase = 'pulled';
    if (this.pullPhase === 'pulled' && ratio < 0.06) {
      this.pullPhase = 'none';
      this.freeProgress += 0.28 + this.rng() * 0.08;
    }
    const s = Math.sign(Math.round(input.steer || 0));
    if (s && s !== this.lastSteerSign) this.freeProgress += 0.03;
    if (s) this.lastSteerSign = s;
    // Wind tugs at it too.
    this.freeProgress += this.probe.gust > 0.4 ? dt * 0.05 : 0;
    this.psi = Math.sin(this.t * 5) * 0.4 * ratio;
    this.orient(dt);
    if (this.freeProgress >= 1 && this.stuckAt) {
      const n = this.stuckAt.n;
      this.p = madd(this.p, norm(add(n, v3(0, 1.2, 0))), 1.2);
      this.v = scale(norm(add(n, v3(0, 1, 0))), 2);
      this.phase = 'flying';
      this.stuckAt = null;
      this.canopyT = 0;
      this.disturbed = 0.6;
      this.event('freed');
    }
    this.line.stepShape(dt, this.p, windAt, this.cfg.obstacles);
    this.stepTail(dt);
  }

  private initTail() {
    const n = this.cfg.profile.tailM > 0 ? 10 : 0;
    this.tail = [];
    for (let i = 0; i < n; i++) {
      const q = v3(this.p.x, this.p.y - 0.3 - i * 0.22, this.p.z);
      this.tail.push({ p: q, pp: copy(q) });
    }
  }

  private stepTail(dt: number) {
    const n = this.tail.length;
    if (!n) return;
    const seg = this.cfg.profile.tailM / n;
    const root = madd(this.p, this.nose, -0.35);
    const w = this.probe.v;
    for (let i = 0; i < n; i++) {
      const q = this.tail[i];
      const vx = (q.p.x - q.pp.x) * 0.96;
      const vy = (q.p.y - q.pp.y) * 0.96;
      const vz = (q.p.z - q.pp.z) * 0.96;
      q.pp = copy(q.p);
      const k = 2.5 * dt;
      q.p = { x: q.p.x + vx + (w.x * dt - vx) * k, y: q.p.y + vy - G * dt * dt * 0.5 + (w.y * dt - vy) * k, z: q.p.z + vz + (w.z * dt - vz) * k };
    }
    for (let it = 0; it < 3; it++) {
      let prev = root;
      for (let i = 0; i < n; i++) {
        const q = this.tail[i];
        const d = sub(q.p, prev);
        const l = len(d) || 1;
        q.p = madd(prev, d, seg / l);
        prev = q.p;
      }
    }
  }

  private event(type: KiteEvent['type'], detail?: string, speed?: number) {
    this.events.push({ t: this.t, type, detail, speed });
    if (this.events.length > 200) this.events.shift();
  }
}
