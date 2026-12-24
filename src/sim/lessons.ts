import type { KiteSim, SimInput } from './kite';
import type { GustEvent, WindConfig } from './windfield';
import type { Obstacle } from './obstacles';
import { type V3, len, sub, v3 } from './vec';

/**
 * Training Academy, Precision Challenges and Festival content (BRD §8, §9).
 * Every lesson uses a fixed wind seed and scripted gusts, so the same lesson
 * plays the same way each time (fair, repeatable practice: FR-009, AC-12).
 */

export type Objective =
  | { type: 'launch'; text: string }
  | { type: 'hold'; input: 'pull' | 'release' | 'left' | 'right'; secs: number; text: string }
  | { type: 'altitude'; min: number; secs: number; text: string }
  | { type: 'airborne'; secs: number; text: string }
  | { type: 'lineLen'; min?: number; max?: number; text: string }
  | { type: 'tension'; lo: number; hi: number; secs: number; text: string }
  | { type: 'rings'; text: string }
  | { type: 'recover'; n: number; text: string }
  | { type: 'clear'; min: number; secs: number; text: string }
  | { type: 'land'; maxSpeed: number; within: number; text: string };

export interface Ring {
  c: V3;
  r: number;
}

export type EnvId = 'meadow' | 'beach' | 'rooftop' | 'park';

export interface LessonDef {
  id: string;
  n: number;
  icon: string;
  title: string;
  goal: string;
  tips: string[];
  kite: string;
  lineM: number;
  wind: Partial<WindConfig>;
  env: EnvId;
  obstacles?: Obstacle[];
  rings?: Ring[];
  objectives: Objective[];
  /** Seconds allowed. */
  limit: number;
  /** A snapped line or a crash fails the lesson. */
  failOn: ('snap' | 'crash' | 'collision')[];
  /** AR lesson: best played in AR, still playable in 3D. */
  ar?: boolean;
}

/** A point on the wind window: line length L, elevation and azimuth (deg) from the hand. */
export function windowPoint(L: number, elevDeg: number, azDeg: number, hand = v3(0, 1.3, 0)): V3 {
  const e = (elevDeg * Math.PI) / 180;
  const a = (azDeg * Math.PI) / 180;
  return { x: hand.x + L * Math.cos(e) * Math.sin(a), y: hand.y + L * Math.sin(e), z: hand.z + L * Math.cos(e) * Math.cos(a) };
}

const calmEvents = (list: GustEvent[]) => list;

export const LESSONS: LessonDef[] = [
  {
    id: 'basics', n: 1, icon: '🎮', title: 'Controls & basics', env: 'meadow', kite: 'patang', lineM: 20, limit: 120, failOn: [],
    goal: 'Learn the controls before your first real flight.',
    tips: ['Hold PULL to reel line in: the kite climbs and pulls harder.', 'Hold RELEASE to let line out: the kite drifts back and drops.', 'Touch the left or right side of the sky to steer.'],
    wind: { speedKmh: 13, gust: 0, turbulence: 0.1, veerDeg: 0, seed: 11 },
    objectives: [
      { type: 'launch', text: 'Tap LAUNCH: your helper lets the kite go' },
      { type: 'hold', input: 'pull', secs: 1.5, text: 'Hold PULL for a moment' },
      { type: 'hold', input: 'release', secs: 1.5, text: 'Hold RELEASE for a moment' },
      { type: 'hold', input: 'left', secs: 1, text: 'Steer LEFT' },
      { type: 'hold', input: 'right', secs: 1, text: 'Steer RIGHT' },
    ],
  },
  {
    id: 'first', n: 2, icon: '🪁', title: 'First flight', env: 'meadow', kite: 'patang', lineM: 25, limit: 150, failOn: [],
    goal: 'Climb above 15 m and stay up for 30 seconds.',
    tips: ['After launch, short pulls help the kite climb out of the slow air near the ground.', 'Once it’s high, let it settle: a kite flies itself in steady wind.'],
    wind: { speedKmh: 15, gust: 0.2, turbulence: 0.2, veerDeg: 4, seed: 12 },
    objectives: [
      { type: 'launch', text: 'Launch the kite' },
      { type: 'altitude', min: 15, secs: 0.1, text: 'Climb above 15 m' },
      { type: 'airborne', secs: 30, text: 'Stay in the air for 30 s' },
    ],
  },
  {
    id: 'wind', n: 3, icon: '🌬️', title: 'Wind control', env: 'beach', kite: 'patang', lineM: 30, limit: 120, failOn: ['snap'],
    goal: 'Keep flying through a lull and a strong gust.',
    tips: ['In a lull the kite sinks: pull in to make your own airflow.', 'In a strong gust the line pulls hard: let a little line out to ease it.'],
    wind: { speedKmh: 15, gust: 0.15, turbulence: 0.2, veerDeg: 4, seed: 13, events: calmEvents([{ at: 25, dur: 7, speedMul: 0.35 }, { at: 50, dur: 5, speedMul: 1.9 }]) },
    objectives: [
      { type: 'launch', text: 'Launch the kite' },
      { type: 'altitude', min: 15, secs: 0.1, text: 'Climb above 15 m' },
      { type: 'airborne', secs: 45, text: 'Fly through the lull and the gust (45 s)' },
    ],
  },
  {
    id: 'line', n: 4, icon: '🧵', title: 'Line management', env: 'meadow', kite: 'delta', lineM: 20, limit: 180, failOn: ['snap'],
    goal: 'Let line out to 45 m, keep it firm, then reel it back to 25 m.',
    tips: ['Let line out a little at a time: if it goes slack, pull to firm it up.', 'The tension bar should stay in the green.'],
    wind: { speedKmh: 16, gust: 0.25, turbulence: 0.2, veerDeg: 5, seed: 14 },
    objectives: [
      { type: 'launch', text: 'Launch the kite' },
      { type: 'lineLen', min: 45, text: 'Let line out to 45 m' },
      { type: 'tension', lo: 0.05, hi: 0.7, secs: 10, text: 'Keep the line firm (green) for 10 s' },
      { type: 'lineLen', max: 25, text: 'Reel back in to 25 m' },
    ],
  },
  {
    id: 'moves', n: 5, icon: '🌀', title: 'Manoeuvres', env: 'park', kite: 'fighter', lineM: 30, limit: 150, failOn: [],
    goal: 'Steer through 4 rings across the sky.',
    tips: ['A fighter kite turns fast: tap, don’t hold.', 'Steer early. The kite flies where its nose points.'],
    wind: { speedKmh: 14, gust: 0.15, turbulence: 0.15, veerDeg: 3, seed: 15 },
    rings: [
      { c: windowPoint(30, 45, -22), r: 3.6 },
      { c: windowPoint(30, 45, 22), r: 3.6 },
      { c: windowPoint(30, 30, -12), r: 3.6 },
      { c: windowPoint(30, 62, 8), r: 3.6 },
    ],
    objectives: [
      { type: 'launch', text: 'Launch the kite' },
      { type: 'rings', text: 'Fly through every ring, in order' },
    ],
  },
  {
    id: 'recover', n: 6, icon: '🛟', title: 'Stall & recovery', env: 'beach', kite: 'rokkaku', lineM: 30, limit: 150, failOn: ['snap'],
    goal: 'Recover from two sudden drops in the wind.',
    tips: ['When the kite stalls (⚠ STALL) it falls flat: pull firmly to get air over the sail.', 'Once it flies again, stop pulling so it doesn’t over-climb.'],
    wind: { speedKmh: 16, gust: 0.15, turbulence: 0.25, veerDeg: 4, seed: 16, events: [{ at: 22, dur: 3.5, speedMul: 0.15 }, { at: 48, dur: 3.5, speedMul: 0.12 }] },
    objectives: [
      { type: 'launch', text: 'Launch the kite' },
      { type: 'altitude', min: 15, secs: 0.1, text: 'Climb above 15 m' },
      { type: 'recover', n: 2, text: 'Recover from 2 wind drops' },
    ],
  },
  {
    id: 'aware', n: 7, icon: '🌳', title: 'Obstacle awareness', env: 'park', kite: 'patang', lineM: 30, limit: 120, failOn: ['collision'], ar: true,
    goal: 'Fly for 45 s without touching the trees or the building.',
    tips: ['Air behind a tree or building is slow and bumpy: the streaks show it.', 'Watch the clearance warning and steer away early.', 'In AR, this uses what your camera detected around you.'],
    wind: { speedKmh: 15, gust: 0.3, turbulence: 0.3, veerDeg: 8, seed: 17 },
    obstacles: [
      { kind: 'tree', id: 'tree-l', trunk: { x: -13, z: 18, r: 0.7, h: 14 }, canopy: { c: { x: -13, y: 17, z: 18 }, r: 5 }, confidence: 1 },
      { kind: 'tree', id: 'tree-r', trunk: { x: 15, z: 24, r: 0.7, h: 12 }, canopy: { c: { x: 15, y: 15, z: 24 }, r: 4.5 }, confidence: 1 },
      { kind: 'building', id: 'shop', min: { x: 18, y: 0, z: 2 }, max: { x: 30, y: 16, z: 12 }, confidence: 1 },
    ],
    objectives: [
      { type: 'launch', text: 'Launch the kite' },
      { type: 'altitude', min: 12, secs: 0.1, text: 'Climb above 12 m' },
      { type: 'clear', min: 0, secs: 45, text: 'Fly 45 s without touching anything' },
    ],
  },
  {
    id: 'landing', n: 8, icon: '🛬', title: 'Landing', env: 'meadow', kite: 'delta', lineM: 30, limit: 150, failOn: ['snap'],
    goal: 'Bring the kite down gently, close to you.',
    tips: ['Reel in steadily: the kite comes down toward you.', 'Just before it touches the ground, let a little line out so it settles softly.', 'A slow drift down ends in a fall. A dive is a crash.'],
    wind: { speedKmh: 14, gust: 0.15, turbulence: 0.15, veerDeg: 3, seed: 18 },
    objectives: [
      { type: 'launch', text: 'Launch the kite' },
      { type: 'altitude', min: 15, secs: 0.1, text: 'Climb above 15 m' },
      { type: 'land', maxSpeed: 4, within: 22, text: 'Land gently within 22 m of you' },
    ],
  },
];

export interface CourseDef {
  id: string;
  icon: string;
  title: string;
  about: string;
  kite: string;
  lineM: number;
  wind: Partial<WindConfig>;
  env: EnvId;
  rings: Ring[];
  /** Time for a 3-star run, s. */
  par: number;
  limit: number;
  obstacles?: Obstacle[];
}

export const COURSES: CourseDef[] = [
  {
    id: 'arc', icon: '🌈', title: 'Rainbow Arc', about: 'A wide arc across the sky. Gentle wind.', kite: 'patang', lineM: 30, env: 'meadow', par: 45, limit: 120,
    wind: { speedKmh: 14, gust: 0.15, turbulence: 0.15, veerDeg: 3, seed: 31 },
    rings: [-34, -18, 0, 18, 34].map((az, i) => ({ c: windowPoint(30, 32 + Math.sin((i / 4) * Math.PI) * 24, az), r: 3.5 })),
  },
  {
    id: 'zigzag', icon: '⚡', title: 'Zig-Zag Gusts', about: 'Low-high rings in a gusty sea breeze.', kite: 'fighter', lineM: 32, env: 'beach', par: 55, limit: 140,
    wind: { speedKmh: 18, gust: 0.5, turbulence: 0.35, veerDeg: 8, seed: 32 },
    rings: [
      { c: windowPoint(32, 28, -25), r: 3.4 },
      { c: windowPoint(32, 58, -10), r: 3.4 },
      { c: windowPoint(32, 28, 6), r: 3.4 },
      { c: windowPoint(32, 58, 20), r: 3.4 },
      { c: windowPoint(32, 30, 32), r: 3.4 },
    ],
  },
  {
    id: 'city', icon: '🏙️', title: 'Rooftop Slalom', about: 'Thread rings between buildings. Rough air in their shadow.', kite: 'stunt', lineM: 34, env: 'rooftop', par: 60, limit: 150,
    wind: { speedKmh: 17, gust: 0.35, turbulence: 0.35, veerDeg: 6, seed: 33 },
    obstacles: [
      { kind: 'building', id: 'tower-l', min: { x: -30, y: 0, z: 6 }, max: { x: -17, y: 21, z: 18 }, confidence: 1 },
      { kind: 'building', id: 'tower-r', min: { x: 17, y: 0, z: 10 }, max: { x: 28, y: 18, z: 22 }, confidence: 1 },
    ],
    rings: [
      { c: windowPoint(34, 50, -26), r: 3.4 },
      { c: windowPoint(34, 36, 0), r: 3.4 },
      { c: windowPoint(34, 52, 26), r: 3.4 },
      { c: windowPoint(34, 66, 0), r: 3.4 },
    ],
  },
];

// ------------------------------------------------------------- objective engine

export interface LessonProgress {
  index: number;
  /** 0..1 progress on the current objective. */
  frac: number;
  done: boolean;
  failed: string | null;
  ringIndex: number;
  /** Seconds on the clock. */
  t: number;
}

export class LessonRunner {
  p: LessonProgress = { index: 0, frac: 0, done: false, failed: null, ringIndex: 0, t: 0 };
  private acc = 0;
  private recovered = 0;
  private lastEvent = 0;
  private wasDown = false;
  rings: Ring[];
  onRing?: (i: number) => void;

  constructor(
    public objectives: Objective[],
    rings: Ring[] = [],
    public failOn: LessonDef['failOn'] = [],
    public limit = 180,
  ) {
    this.rings = rings;
  }

  get current(): Objective | null {
    return this.objectives[this.p.index] ?? null;
  }

  /** Call once per fixed step. */
  step(sim: KiteSim, input: SimInput, dt: number) {
    const p = this.p;
    if (p.done || p.failed) return;
    p.t += dt;
    for (; this.lastEvent < sim.events.length; this.lastEvent++) {
      const e = sim.events[this.lastEvent];
      if (e.type === 'snap' && this.failOn.includes('snap')) p.failed = 'The line snapped. Ease off when the tension bar turns red.';
      if (e.type === 'crashed' && this.failOn.includes('crash')) p.failed = 'The kite crashed.';
      if ((e.type === 'collision' || e.type === 'canopy') && this.failOn.includes('collision')) p.failed = `The kite hit ${e.detail === 'tree' || e.type === 'canopy' ? 'a tree' : 'a building'}.`;
    }
    if (p.failed) return;
    if (p.t > this.limit) {
      p.failed = 'Out of time.';
      return;
    }
    // Rings can be flown any time after launch (they're the objective in courses).
    if (this.rings.length && p.ringIndex < this.rings.length && sim.airborne) {
      const r = this.rings[p.ringIndex];
      if (len(sub(sim.p, r.c)) < r.r) {
        p.ringIndex++;
        this.onRing?.(p.ringIndex - 1);
      }
    }
    const o = this.current;
    if (!o) {
      p.done = true;
      return;
    }
    const flying = sim.phase === 'flying';
    let complete = false;
    switch (o.type) {
      case 'launch':
        complete = sim.phase !== 'ready';
        p.frac = complete ? 1 : 0;
        break;
      case 'hold': {
        const on = o.input === 'pull' ? input.reel < -0.5 : o.input === 'release' ? input.reel > 0.5 : o.input === 'left' ? input.steer < -0.4 : input.steer > 0.4;
        this.acc = on ? this.acc + dt : Math.max(0, this.acc - dt * 0.5);
        p.frac = Math.min(1, this.acc / o.secs);
        complete = this.acc >= o.secs;
        break;
      }
      case 'altitude':
        this.acc = flying && sim.altitude >= o.min ? this.acc + dt : 0;
        p.frac = Math.min(1, flying ? sim.altitude / o.min : 0);
        complete = this.acc >= o.secs;
        break;
      case 'airborne':
        this.acc = flying && sim.altitude > 2 ? this.acc + dt : 0;
        p.frac = Math.min(1, this.acc / o.secs);
        complete = this.acc >= o.secs;
        break;
      case 'lineLen':
        if (o.min !== undefined) {
          p.frac = Math.min(1, sim.line.length / o.min);
          complete = sim.line.length >= o.min && flying;
        } else {
          const start = 45;
          p.frac = Math.max(0, Math.min(1, (start - sim.line.length) / (start - (o.max ?? 0))));
          complete = sim.line.length <= (o.max ?? 0) && flying;
        }
        break;
      case 'tension': {
        const r = sim.line.tension / sim.breakLoad;
        // Firm means the line is straight and holding the kite (or pulling hard enough), but safe.
        this.acc = flying && (r >= o.lo || sim.line.taut > 0.7) && r <= o.hi ? this.acc + dt : Math.max(0, this.acc - dt);
        p.frac = Math.min(1, this.acc / o.secs);
        complete = this.acc >= o.secs;
        break;
      }
      case 'rings':
        p.frac = this.rings.length ? p.ringIndex / this.rings.length : 1;
        complete = p.ringIndex >= this.rings.length;
        break;
      case 'recover': {
        // A wind drop or stall that takes the kite low/slow, then it climbs back above 10 m.
        const down = flying && (sim.stalled || sim.probe.gust < -0.5);
        if (down) this.wasDown = true;
        if (this.wasDown && flying && !sim.stalled && sim.probe.gust > -0.3 && sim.altitude > 10) {
          this.wasDown = false;
          this.recovered++;
        }
        if (!flying && sim.phase !== 'entangled' && sim.phase !== 'ready') {
          p.failed = 'The kite came down. Pull in firmly when it stalls.';
          return;
        }
        p.frac = Math.min(1, this.recovered / o.n);
        complete = this.recovered >= o.n;
        break;
      }
      case 'clear':
        this.acc = flying ? this.acc + dt : this.acc;
        p.frac = Math.min(1, this.acc / o.secs);
        complete = this.acc >= o.secs;
        break;
      case 'land': {
        const last = [...sim.events].reverse().find((e) => e.type === 'landed' || e.type === 'crashed');
        if (sim.phase === 'landed' && last) {
          const d = Math.hypot(sim.p.x - sim.anchor.x, sim.p.z - sim.anchor.z);
          if ((last.speed ?? 0) <= o.maxSpeed && d <= o.within) complete = true;
          else {
            p.failed = d > o.within ? `Landed ${Math.round(d)} m away. Reel in more before landing.` : 'Too fast: that was a hard landing.';
            return;
          }
        } else if (sim.phase === 'crashed') {
          p.failed = 'That was a crash. Glide it down slowly.';
          return;
        }
        p.frac = flying ? Math.max(0, Math.min(1, 1 - sim.altitude / 20)) : 0;
        break;
      }
    }
    if (complete) {
      p.index++;
      p.frac = 0;
      this.acc = 0;
      if (p.index >= this.objectives.length) p.done = true;
    }
  }
}

/** Stars for a finished lesson (score-based). */
export const lessonStars = (score: number) => (score >= 80 ? 3 : score >= 55 ? 2 : 1);
/** Stars for a ring course (time-based). */
export const courseStars = (t: number, par: number) => (t <= par ? 3 : t <= par * 1.5 ? 2 : 1);
