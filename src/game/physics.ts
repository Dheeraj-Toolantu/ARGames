import { clamp } from './rng';
import { TENSION_HIGH, TENSION_LOW } from './duel';
import type { WindSample } from './wind';
import { aeroForce, G, RHO } from '../sim/aero';
import { PROFILES, type KiteProfile } from '../sim/profiles';
import type { V3 } from '../sim/vec';

/**
 * Deterministic kite physics for battles, using the simulator's aerodynamics.
 *
 * World units: the visible view is 1 unit tall; y points up (0 = bottom edge).
 * The player's hand (string anchor) sits just under the bottom of the view.
 */

export interface KiteStats {
  /** How quickly the kite answers steering (0..1). */
  agility: number;
  /** Ability to gain altitude (0..1). */
  lift: number;
  /** Resistance to turbulence (0..1). */
  stability: number;
  /** Strength of the string in duels (0..1). */
  stringControl: number;
}

export interface KiteBody {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Visual tilt in radians (follows the nose, plus wobble). */
  angle: number;
  /** Where the kite's nose points, radians from straight up (positive = right). */
  heading: number;
  /** Current string length (grows while the line is let out with Dheel). */
  lineLen: number;
  /** Normal string length. */
  baseLen: number;
  /** 0..1, how taut the string is. */
  tension: number;
  /** Air fuel 0..1. Flying burns it; pulling, tugging and diving burn more. */
  fuel: number;
  /** Seconds left in the "crashed" state (> 0 means grounded). */
  crashed: number;
  /** Cooldown before the next tug is accepted. */
  jumpCooldown: number;
  /** Seconds since the last tug; drives the flash effect. */
  sinceJump: number;
  /** Seconds left in a dive (the kite is hard to hit). */
  diving: number;
  diveCooldown: number;
  /** True while the line is let out (Dheel). */
  slack: boolean;
  /** True while pulling with fuel left (Pull / khench). */
  pulling: boolean;
  /** Seconds in the air (drives the deterministic wobble). */
  age: number;
  /** How far downwind of the hand the kite is (world units, into the screen). */
  z: number;
  vz: number;
  /** Turn rate of the nose, rad/s (the nose has inertia). */
  psiDot: number;
  /** 0..1: how tight the line is holding the kite right now. */
  taut: number;
  /** Real line tension, newtons. */
  lineN: number;
  /** Seconds left of a tug's sharp pull on the line. */
  tugT: number;
  /** Metres per screen unit the kite was last placed with (0 = not yet). */
  uk?: number;
  /**
   * Waiting to be launched, like the simulator: a helper holds the kite up
   * downwind, low over the ground, until LAUNCH. (Counts as down: crashed is
   * held just above 0, so it can't fight or be cut.)
   */
  ready?: boolean;
}

export interface Control {
  /** Target point the finger/hand is pointing at (world units) or null. */
  target: { x: number; y: number } | null;
  /** Joystick / keyboard steering, -1..1 on each axis. */
  steerX: number;
  steerY: number;
  /** Tug: a quick upward jerk on the string this frame. */
  jump: boolean;
  /** Hold to pull the string in hard (khench): faster, saws harder, burns fuel. */
  boost: boolean;
  /** Hold to let the line out (dheel): the kite drifts back and is hard to saw. */
  dheel?: boolean;
  /** Dive in the steering direction this frame. */
  dive?: boolean;
  /**
   * Real-kite steering, -1..1 (+ = clockwise): turns the kite's nose, like the
   * simulator. When set (and there is no target), the kite flies where its nose
   * points instead of being pushed toward the stick.
   */
  turn?: number;
}

export interface StepMods {
  /** Steering multiplier (Speed power-up). */
  speed: number;
  /** User sensitivity setting. */
  sensitivity: number;
  /** Air fuel use multiplier (fighting style). */
  fuel?: number;
  /** Kite damage 0..100: the more damaged, the harder it is to control. */
  damage?: number;
  /** Rough air at the kite (0..1), e.g. just above buildings. */
  rough?: number;
  /** How fast the flyer holding the string is running (world units/s, + = right). */
  runV?: number;
}

/** How the kite's condition affects handling. */
export function damageHandling(damage: number) {
  if (damage >= 75) return { wobble: 0.55, turn: 0.6, steer: 0.7, sink: 0.18 };
  if (damage >= 50) return { wobble: 0.32, turn: 0.8, steer: 0.85, sink: 0 };
  if (damage >= 25) return { wobble: 0.16, turn: 1, steer: 1, sink: 0 };
  return { wobble: 0, turn: 1, steer: 1, sink: 0 };
}

/** How string tension affects handling: slack = free to turn but little control; tight = stiff. */
export function tensionHandling(t: number) {
  if (t < TENSION_LOW) return { turn: 1.6, steer: 0.45 + (t / TENSION_LOW) * 0.55 };
  if (t > TENSION_HIGH) return { turn: 1 - ((t - TENSION_HIGH) / (1 - TENSION_HIGH)) * 0.6, steer: 1 };
  return { turn: 1, steer: 1 };
}

export const GRAVITY = 0.95;
export const GROUND_Y = 0.05;
/** Top of the flight zone; keeps the whole kite on screen. */
export const CEILING_Y = 0.93;

/** Air fuel costs. A full tank lasts about 55 s of calm flying. */
/** Air fuel used per second (idle, pull) or per move: ~90 s of flight, ~30 s of nonstop PULL. */
export const FUEL = { idle: 1 / 90, pull: 1 / 45, tug: 0.012, dive: 0.03, relaunch: 0.4 };

export function newKite(anchor: { x: number; y: number }, lineLen = 1.2): KiteBody {
  return {
    x: anchor.x,
    y: anchor.y + 0.45,
    z: Math.sqrt(Math.max(0, lineLen * lineLen - 0.45 * 0.45)),
    vz: 0,
    psiDot: 0,
    taut: 1,
    lineN: 0,
    tugT: 0,
    vx: 0,
    vy: 0.3,
    angle: 0,
    heading: 0,
    lineLen,
    baseLen: lineLen,
    fuel: 1,
    crashed: 0,
    jumpCooldown: 0,
    sinceJump: 9,
    diving: 0,
    diveCooldown: 0,
    slack: false,
    pulling: false,
    age: 0,
    tension: 0.5,
  };
}

/** How high the helper holds the kite over the ground before launch (screen units, ≈ 2.4 m). */
export const LAUNCH_H = 0.08;
/** Line let out for the launch (the helper walks it out downwind), screen units. */
export const LAUNCH_LEN = 1.65;

/**
 * The helper holds the kite downwind of you, low over the ground, on a short
 * line, ready for LAUNCH (as in the simulator). The line on the reel is kept.
 */
export function holdForLaunch(b: KiteBody, anchor: { x: number; y: number }, bounds: { ground: number; ceiling: number } = { ground: GROUND_Y, ceiling: CEILING_Y }) {
  b.ready = true;
  b.crashed = 0.01;
  b.lineLen = Math.min(b.baseLen, LAUNCH_LEN);
  b.uk = metresPerUnit(b, anchor, bounds.ceiling);
  b.x = anchor.x;
  b.y = Math.max(anchor.y, bounds.ground) + LAUNCH_H;
  onSphere(b, anchor, UNIT_M / b.uk);
  b.vx = b.vy = b.vz = 0;
  b.heading = 0;
  b.psiDot = 0;
  b.angle = 0;
  b.taut = 1;
  b.lineN = 0;
  b.tension = 0.3;
  b.slack = false;
  b.pulling = false;
  b.diving = 0;
  b.tugT = 0;
}

/**
 * LAUNCH: the helper tosses the kite up as they let go (as in the simulator);
 * from then on it is flown by the wind, the line and gravity alone, and the line
 * runs out to the length on the reel. Returns false if it wasn't waiting.
 */
export function launchKite(b: KiteBody): boolean {
  if (!b.ready) return false;
  const Uk = b.uk || UNIT_M;
  b.ready = false;
  b.crashed = 0;
  b.vx = 0;
  b.vy = 3.2 / Uk;
  b.vz = -0.4 / Uk;
  b.taut = 1;
  return true;
}

export const emptyControl = (): Control => ({ target: null, steerX: 0, steerY: 0, jump: false, boost: false, dheel: false, dive: false });

/** Shortest signed difference between two angles. */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// ---------------------------------------------------------------- real kite flight

/**
 * Metres per world unit. The view is 1 unit tall, so the sky in view is about
 * 30 m high, and the HUD's line metres (baseLen × 30) use the same scale.
 */
export const UNIT_M = 30;
const DEG = Math.PI / 180;
const FIGHTER = PROFILES.find((p) => p.id === 'fighter')!;
/** The simulator's first kite: balanced and forgiving. Battle kites handle like it. */
const PATANG = PROFILES.find((p) => p.id === 'patang')!;

/** Fighting line (manja): thin glass-coated cotton, about 0.4 g per metre. */
const LINE_KG_PER_M = 0.0004;
const LINE_DIAM_M = 0.0006;

/** The battle patang's build (shared by every battle kite; stats scale it). */
export const BATTLE_TUNE = { mass: 0.07, cd0: 0.08, bridle: 26, over: 1.03 };

/** The battle kite's sail, from its stats: the same numbers the simulator uses. */
export function battleProfile(s: KiteStats): KiteProfile {
  return {
    ...FIGHTER,
    // A battle patang: paper and bamboo, a little heavier than the simulator's
    // fighter, bridled steeper so it rides firmly on the line instead of floating overhead.
    mass: BATTLE_TUNE.mass,
    cd0: BATTLE_TUNE.cd0,
    bridleDeg: BATTLE_TUNE.bridle,
    area: FIGHTER.area * (0.85 + 0.3 * s.lift),
    clK: FIGHTER.clK * (0.9 + 0.25 * s.lift),
    // Handling: the simulator's Diamond Patang (the kite it starts you on), a
    // little quicker on an agile kite, steadier on a stable one. Its nose turns
    // smoothly and swings back up by itself, so the kite flies calmly where you
    // point it instead of whipping round.
    turnRate: PATANG.turnRate * (0.9 + 0.7 * s.agility),
    turnLag: PATANG.turnLag * (1.1 - 0.4 * s.agility),
    stability: PATANG.stability + 0.5 + 0.8 * s.stability,
  };
}

/**
 * The real wind behind the battle wind. You stand with the wind at your back
 * and look downwind, so the main wind blows into the screen (z). Its strength
 * follows the level's wind (its km/h on the HUD); the sideways part drifts the
 * whole wind window left or right, and turbulence blows up and down.
 */
export function airflow(w: WindSample, rough = 0): V3 {
  const into = (14 + Math.abs(w.x) * 40) / 3.6;
  return { x: w.x * 7, y: w.y * 6 + rough * 1.5, z: into };
}

/** Scales line tension to the duel's 0..1, so steady flight sits in the sweet spot. */
export const TENSION_K = 1.55;
/** Line tension (N) that counts as the duel's "sweet spot" middle, for this wind and sail. */
function tensionRef(p: KiteProfile, air: V3) {
  return 0.5 * RHO * (air.z * air.z + air.x * air.x) * p.area * 1.1 + p.mass * G;
}

/** Put the kite back on its line sphere (keeping x and y), downwind of the hand. */
function onSphere(b: KiteBody, anchor: { x: number; y: number }, k: number) {
  const rx = b.x - anchor.x;
  const ry = b.y - anchor.y;
  const R = b.lineLen * k;
  b.z = Math.sqrt(Math.max(0, R * R - rx * rx - ry * ry));
}

/**
 * Screen scale of the line. A real kite rides high in its wind window (often
 * 60° up) and reaches straight overhead at the top, so the line's reach is fitted
 * to the sky in view: the top of the window sits at the top of the screen.
 * The HUD's line metres stay baseLen × UNIT_M.
 */
function metresPerUnit(b: KiteBody, anchor: { x: number; y: number }, ceiling: number) {
  const len = b.lineLen;
  // The window's top sits just above the top of the sky, so a kite climbing to it
  // is held there on a tight line instead of flying over and falling back.
  // A longer line reaches a little higher on screen, but mostly it carries the
  // kite further away: more metres per screen unit (it drifts across the sky
  // more slowly) and it is drawn smaller (farScale).
  const room = Math.max(0.3, (ceiling - anchor.y) * BATTLE_TUNE.over);
  return (UNIT_M * len) / (room * skyFill(len));
}

/**
 * Shortest and longest fighting line on the reel (screen units; ×30 = metres):
 * kites fight 60 to 100 m out, as long as the simulator's line. After a launch the line is shorter while it pays
 * out up to the reel's length.
 */
export const LINE_MIN = 2.0;
export const LINE_MAX = 100 / 30;
/** The normal battle line: 80 m. */
export const LINE_BATTLE = 80 / 30;
/** The normal battle line (35 m). */
export const LINE_REF = 1.15;

/** How much of the sky the wind window spans for a line this long. */
export function skyFill(baseLen: number) {
  return Math.min(1, 0.95 * Math.pow(Math.max(0.1, baseLen) / LINE_REF, 0.35));
}

/** How large a kite on this much line is drawn: a kite far out looks small. */
export function farScale(lineLen: number) {
  return clamp(Math.pow(LINE_REF / Math.max(0.1, lineLen), 0.8), 0.38, 1.3);
}

/**
 * Advance one kite by dt seconds. Returns events that happened this step.
 *
 * Flight model: the same laws as the Realistic Kite Simulator (src/sim/). The
 * kite is a sail on a line, flying in 3D: x across the screen, y up, and z
 * downwind, away from you (you see the wind window from behind, like a real
 * flyer). Each moment:
 *  - the airflow over the sail is the wind minus the kite's own velocity;
 *  - the bridle holds the sail at an angle to the line, tilted toward the nose,
 *    so lift (CL = k·sin 2α, with a stall) and drag (CD) act on it, plus gravity;
 *  - the line only pulls: it holds the kite at its length and its tension is
 *    whatever force that takes. A slack line can't hold the sail, so it luffs;
 *  - steering turns the nose (faster in more airflow), and stability rights it.
 * So the kite flies where its nose points, pulls hardest low in the middle of
 * the window (the power zone) and slows and floats at the edges and top.
 * Pulling the line in (khench) makes extra airflow, so the kite speeds up and
 * climbs; letting it out (dheel) slackens the line, and the kite drifts back
 * downwind and sinks. Running with the string moves your hand, and the line
 * drags the kite after it.
 *
 * Game rules on top: air fuel (an empty tank weakens the sail), damage, tugs,
 * dives and the duel tension (0..1) worked out from the real line tension.
 */
export function stepKite(
  b: KiteBody,
  s: KiteStats,
  c: Control,
  wind: WindSample,
  anchor: { x: number; y: number },
  dt: number,
  mods: StepMods = { speed: 1, sensitivity: 1 },
  bounds: { ground: number; ceiling: number; left?: number; right?: number } = { ground: GROUND_Y, ceiling: CEILING_Y },
): { jumped: boolean; crashed: boolean; dived: boolean; emptied: boolean } {
  const ev = { jumped: false, crashed: false, dived: false, emptied: false };
  b.jumpCooldown = Math.max(0, b.jumpCooldown - dt);
  b.diveCooldown = Math.max(0, b.diveCooldown - dt);
  b.diving = Math.max(0, b.diving - dt);
  b.sinceJump += dt;
  b.tugT = Math.max(0, (b.tugT ?? 0) - dt);

  if (b.ready) {
    // Held up by the helper: it waits on the short launch line, nodding in the wind.
    b.age += dt;
    b.crashed = 0.01;
    const Uk = b.uk || metresPerUnit(b, anchor, bounds.ceiling);
    b.x = anchor.x;
    b.y = Math.max(anchor.y, bounds.ground) + LAUNCH_H + 0.004 * Math.sin(b.age * 3.1);
    onSphere(b, anchor, UNIT_M / Uk);
    b.angle = 0.12 * Math.sin(b.age * 2.3) + wind.x * 0.4;
    return ev;
  }
  if (b.crashed > 0) {
    b.crashed -= dt;
    b.slack = false;
    b.pulling = false;
    b.lineN = 0;
    if (b.crashed <= 0) {
      // The helper picks the kite up again for a fresh launch, with a little emergency fuel.
      holdForLaunch(b, anchor, bounds);
      b.fuel = Math.max(b.fuel, FUEL.relaunch);
    }
    return ev;
  }

  b.age += dt;
  // The kite moves in metres. Its screen place is read with the scale it was
  // drawn with, and written with the scale for the line now out.
  const Uk = b.uk || metresPerUnit(b, anchor, bounds.ceiling);
  const P = battleProfile(s);
  const hadFuel = b.fuel > 0;
  const dmg = damageHandling(mods.damage ?? 0);
  const th = tensionHandling(b.tension);
  const rough = mods.rough ?? 0;
  const air = airflow(wind, rough * Math.sin(b.age * 9 + b.x * 17));

  // ---- the line: let out (dheel), pull in (khench), tug ----
  b.slack = !!c.dheel;
  const pulling = c.boost && hadFuel && !b.slack;
  b.pulling = pulling;
  // Line speed, m/s (+ = paying out). The flyer's hands: pulling draws line in
  // hand over hand; otherwise they let it slide back to the normal length.
  let lineV: number;
  // Line lengths in real metres (the HUD's); positions use the screen fit (Uk).
  const lenM = b.lineLen * UNIT_M;
  const baseM = b.baseLen * UNIT_M;
  // Letting out (dheel): the line runs free off the reel, so it pays out only as
  // fast as the kite draws it (with a little friction), up to the extra length.
  const maxM = Math.min(LINE_MAX, b.baseLen + 0.28) * UNIT_M;
  // While the line is still paying out after a launch, a pull draws in what is out.
  const minM = (b.lineLen < LINE_MIN ? Math.max(0.6, b.lineLen - 0.32) : Math.max(LINE_MIN, b.baseLen - 0.32)) * UNIT_M;
  if (b.slack) lineV = 0;
  else if (b.tugT > 0) lineV = -9;
  // Khench: hand over hand, in strokes (fast draw, short reach for the next grip).
  else if (pulling) lineV = lenM > minM ? -3.4 * mods.speed * (1 + 0.45 * Math.sin(b.age * Math.PI * 2 * 2.2)) : 0;
  // Line taken in by a pull slips back out only while the kite pulls on it; line
  // let out on the reel runs out as fast as the kite draws it.
  // (The charkhi's drag acts as a brake: the harder the kite pulls, the faster
  // the line runs, so the kite keeps flying as it goes back.)
  // Like a flyer, the line is given while the kite rides high, and held while a
  // low kite climbs back.
  else if (lenM > baseM) lineV = -11;
  else lineV = 0;
  // Letting line out on the reel: the charkhi is a brake. Line runs out only while
  // the kite pulls harder than the brake, so the line stays tight and the kite
  // keeps flying as it goes back (the faster the wind, the faster it runs out).

  const returning = !b.slack && !(b.tugT > 0) && !pulling;
  const braking = returning && lenM < baseM - 1e-6;

  // ---- steering: turn the nose ----
  // Real-kite steering (turn) spins the nose directly. A finger/hand target or the
  // stick asks for a direction instead, and the nose is turned toward it.
  let tIn = 0;
  let sx = 0;
  let sy = 0;
  if (c.target) {
    sx += c.target.x - b.x;
    sy += c.target.y - b.y;
  }
  sx += c.steerX * 0.55;
  sy += c.steerY * 0.55;
  const sMag = Math.hypot(sx, sy);
  const noseMode = c.turn !== undefined && !c.target;
  if (noseMode) tIn = clamp(c.turn ?? 0, -1, 1);
  else if (sMag > 0.02) tIn = clamp(angleDiff(Math.atan2(sx, sy), b.heading) * 1.8, -1, 1);

  const vk = { x: b.vx * Uk, y: b.vy * Uk, z: b.vz * Uk };
  const airSpeed = Math.hypot(air.x - vk.x, air.y - vk.y, air.z - vk.z);
  const airK = Math.min(airSpeed, 14) / 5;
  const looseK = 0.3 + 0.7 * b.taut;
  // Turning needs airflow over the sail, but a sail with no load on its line
  // pivots freely (that is how a patang is turned: ease off, let it spin).
  // Steering the nose on a held line works as in the simulator: by the airflow alone.
  const simLike = noseMode && !b.slack;
  const spinAir = simLike ? airK : b.taut * airK + (1 - b.taut) * 1.6;
  let cmd = tIn * P.turnRate * spinAir * mods.speed * mods.sensitivity * th.turn * dmg.turn;
  // Stability rights the nose (it swings back up), as in the simulator: all the
  // time, so holding a turn leans the kite over and it drifts that way, and only
  // a long hold brings it right round. Steering, it pulls a little less (a
  // fighter can still loop); a slack line loses it, so a patang eased off spins.
  // (Point-to-steer, used by rivals and fingertip tracking, flies to its point.)
  cmd += -P.stability * Math.min(airSpeed / 5, 1.6) * looseK * Math.sin(b.heading) * (Math.abs(tIn) < 0.02 || simLike ? 1 : noseMode ? 0.7 : 0);
  // Turbulence, a damaged sail and rough air above buildings knock the nose about
  // (deterministic, so both phones in a Friend Battle see the same thing).
  const shake = dmg.wobble * Math.sin(b.age * 7.3) * Math.sin(b.age * 2.1 + 1) + rough * (1.3 - s.stability) * Math.sin(b.age * 11 + b.x * 40);
  cmd += (wind.y * (1.25 - s.stability) * 3 + shake * 5) * Math.min(1, airSpeed / 4);
  b.psiDot += (cmd - b.psiDot) * Math.min(1, dt / P.turnLag);
  b.heading = angleDiff(b.heading + b.psiDot * dt, 0);

  // ---- tug and dive ----
  if (c.jump && b.jumpCooldown <= 0) {
    // A sharp jerk on the string: the line snaps in, the nose comes up and the kite surges.
    b.tugT = hadFuel ? 0.14 : 0.06;
    b.heading *= 0.5;
    b.psiDot *= 0.3;
    b.jumpCooldown = 0.22;
    b.sinceJump = 0;
    if (hadFuel) b.fuel -= FUEL.tug * (mods.fuel ?? 1);
    ev.jumped = true;
  }
  if (c.dive && b.diveCooldown <= 0 && hadFuel) {
    // Point the nose and pull hard: the kite swoops that way.
    const dxn = sMag > 0.02 ? sx / sMag : Math.sin(b.heading);
    const dyn = sMag > 0.02 ? sy / sMag : Math.cos(b.heading);
    b.heading = Math.atan2(dxn, dyn);
    b.psiDot = 0;
    b.tugT = 0.3;
    b.diving = 0.4;
    b.diveCooldown = 1.2;
    b.fuel -= FUEL.dive * (mods.fuel ?? 1);
    ev.dived = true;
  }

  // ---- forces and integration (SI units, sub-stepped like the simulator) ----
  const fuelK = hadFuel ? 1 : 0.3;
  const sailK = fuelK * (1 - dmg.sink * 1.5);
  // The flyer's hand moves when they run (the anchor already moves with them);
  // the line pulls on the kite relative to the hand.
  const hand = { x: (mods.runV ?? 0) * Uk, y: 0, z: 0 };
  let p = { x: (b.x - anchor.x) * Uk, y: (b.y - anchor.y) * Uk, z: b.z * Uk };
  let v = { ...vk };
  let L = lenM;
  const tau = P.mass / (RHO * P.area * (airSpeed + 1) * 1.6);
  const n = Math.min(24, Math.max(2, Math.ceil(dt / Math.min(0.006, 0.35 * tau))));
  const h = dt / n;
  let lineN = 0;
  for (let i = 0; i < n; i++) {
    const L2 = L + lineV * h;
    // Coming back to the normal length, the hands stop right at it.
    L = returning ? (lineV < 0 ? Math.max(baseM, L2) : Math.min(baseM, L2)) : Math.max(0.3 * UNIT_M, L2);
    // Sail orientation: from the line direction, the bridle and the nose.
    const d0 = Math.hypot(p.x, p.y, p.z) || 1e-6;
    const er = { x: p.x / d0, y: p.y / d0, z: p.z / d0 };
    let up = { x: -er.x * er.y, y: 1 - er.y * er.y, z: -er.z * er.y };
    const ul = Math.hypot(up.x, up.y, up.z);
    up = ul > 1e-3 ? { x: up.x / ul, y: up.y / ul, z: up.z / ul } : { x: 0, y: 0, z: -1 };
    // Toward screen-right on the window: up × er.
    const side = { x: up.y * er.z - up.z * er.y, y: up.z * er.x - up.x * er.z, z: up.x * er.y - up.y * er.x };
    const cs = Math.cos(b.heading);
    const sn = Math.sin(b.heading);
    const nose = { x: up.x * cs + side.x * sn, y: up.y * cs + side.y * sn, z: up.z * cs + side.z * sn };
    const beta = (P.bridleDeg + (1 - b.taut) * 24) * DEG;
    let nrm = { x: er.x * Math.cos(beta) + nose.x * Math.sin(beta), y: er.y * Math.cos(beta) + nose.y * Math.sin(beta), z: er.z * Math.cos(beta) + nose.z * Math.sin(beta) };
    const vrel = { x: air.x - v.x, y: air.y - v.y, z: air.z - v.z };
    const vl = Math.hypot(vrel.x, vrel.y, vrel.z);
    // A slack line holds nothing: the sail swings flat to the airflow, like a parachute.
    const loose = 1 - b.taut;
    if (loose > 0.01 && vl > 1e-3) {
      nrm = { x: nrm.x * (1 - loose) + (vrel.x / vl) * loose, y: nrm.y * (1 - loose) + (vrel.y / vl) * loose, z: nrm.z * (1 - loose) + (vrel.z / vl) * loose };
      const nl = Math.hypot(nrm.x, nrm.y, nrm.z) || 1;
      nrm = { x: nrm.x / nl, y: nrm.y / nl, z: nrm.z / nl };
    }
    const a = aeroForce(vrel, nrm, P, sailK * (0.45 + 0.55 * b.taut));
    // The line's own weight and the wind's drag on it hang on the kite (the same
    // load as the simulator's line: half its weight, half its drag).
    const lineW = -0.5 * LINE_KG_PER_M * L * G * b.taut;
    const lineD = 0.5 * RHO * (air.x * air.x + air.z * air.z) * LINE_DIAM_M * L * 1.1 * 0.5;
    const au = Math.hypot(air.x, air.z) || 1;
    const F = {
      x: a.lift.x + a.drag.x + (air.x / au) * lineD,
      y: a.lift.y + a.drag.y - P.mass * G + lineW,
      z: a.lift.z + a.drag.z + (air.z / au) * lineD,
    };
    v = { x: v.x + (F.x / P.mass) * h, y: v.y + (F.y / P.mass) * h, z: v.z + (F.z / P.mass) * h };
    const damp = 1 - 0.05 * h;
    v = { x: v.x * damp, y: v.y * damp, z: v.z * damp };
    const sp = Math.hypot(v.x, v.y, v.z);
    if (sp > 45) v = { x: (v.x * 45) / sp, y: (v.y * 45) / sp, z: (v.z * 45) / sp };
    p = { x: p.x + v.x * h, y: p.y + v.y * h, z: p.z + v.z * h };
    // The line only pulls: it holds the kite at its length (moving with the reel).
    const d = Math.hypot(p.x, p.y, p.z) || 1e-6;
    const e = { x: p.x / d, y: p.y / d, z: p.z / d };
    let pulled = false;
    if (b.slack && d > L && L < maxM) {
      // Free-running line: it follows the kite out.
      L = Math.min(maxM, d);
      lineN += 0.25;
      if (d <= L) {
        b.taut += (0.15 - b.taut) * Math.min(1, h / 0.08);
        continue;
      }
    }
    if (d >= L) {
      p = { x: e.x * L, y: e.y * L, z: e.z * L };
      const vr = (v.x - hand.x) * e.x + v.y * e.y + v.z * e.z;
      if (braking && vr > 0) {
        // Brake force a little under the line's normal pull: the kite slips it slowly.
        // A flyer holds the line harder when the kite gets low (e.y = sin of its height).
        // Right after a launch the flyer lets the line run freely up to fighting
        // length (a light brake), still holding it when the kite gets low.
        const climb = b.lineLen < LINE_MIN && e.y > 0.55;
        const brakeN = (0.09 * tensionRef(P, air) + 0.1) * (climb ? 0.45 : 1) * (1 + 4 * clamp((0.62 - e.y) / 0.25, 0, 1));
        const dvMax = (brakeN * h) / P.mass;
        const dv = Math.min(vr, dvMax);
        v = { x: v.x - e.x * dv, y: v.y - e.y * dv, z: v.z - e.z * dv };
        lineN += (P.mass * dv) / h;
        // What the brake could not stop runs off the reel.
        L = Math.min(baseM, L + Math.min(climb ? 16 : 8, vr - dv) * h);
      } else if (vr > lineV) {
        const dv = vr - lineV;
        v = { x: v.x - e.x * dv, y: v.y - e.y * dv, z: v.z - e.z * dv };
        lineN += (P.mass * dv) / h;
      }
      pulled = true;
    }
    b.taut += ((pulled ? 1 : 0) - b.taut) * Math.min(1, h / 0.08);
  }
  lineN /= n;
  b.lineN = lineN;
  b.lineLen = L / UNIT_M;
  const Uo = metresPerUnit(b, anchor, bounds.ceiling);
  b.uk = Uo;
  b.x = anchor.x + p.x / Uo;
  b.y = anchor.y + p.y / Uo;
  b.z = p.z / Uo;
  b.vx = v.x / Uo;
  b.vy = v.y / Uo;
  b.vz = v.z / Uo;

  // Air fuel.
  b.fuel -= dt * (FUEL.idle + (pulling ? FUEL.pull : 0)) * (mods.fuel ?? 1);
  if (hadFuel && b.fuel <= 0) ev.emptied = true;
  b.fuel = clamp(b.fuel, 0, 1);

  // Duel tension 0..1 from the real line tension: about 0.45 when the line is
  // loaded by the wind, more when pulling or in the power zone, 0 when slack.
  const ref = tensionRef(P, air);
  let target = clamp((lineN / ref) * TENSION_K, 0, 1);
  if (b.slack) target *= 0.3;
  b.tension += (target - b.tension) * Math.min(1, dt * (target > b.tension ? 4 : 3));

  // Top of the sky and the sides of a fixed arena: the kite is held there, still
  // on its line (it slides further downwind instead).
  let held = false;
  if (b.y > bounds.ceiling) {
    b.y = bounds.ceiling;
    if (b.vy > 0) b.vy *= -0.2;
    held = true;
  }
  if (bounds.left != null && b.x < bounds.left) {
    b.x = bounds.left;
    if (b.vx < 0) b.vx *= -0.2;
    held = true;
  }
  if (bounds.right != null && b.x > bounds.right) {
    b.x = bounds.right;
    if (b.vx > 0) b.vx *= -0.2;
    held = true;
  }
  if (held) onSphere(b, anchor, UNIT_M / Uo);

  // Ground: crash and relaunch.
  if (b.y < bounds.ground) {
    b.y = bounds.ground;
    b.vx = 0;
    b.vy = 0;
    b.vz = 0;
    b.crashed = 1.1;
    ev.crashed = true;
    b.diving = 0;
  }

  // The kite body follows its nose, with a flutter that grows in gusts and on a slack line.
  const wobble = wind.y * (1 - s.stability) * 0.6 + (1 - b.taut) * Math.sin(b.age * 9 + b.x * 30) * 0.3 + shake * 0.35;
  const look = clamp(b.heading, -2.4, 2.4) * 0.9 + wobble;
  b.angle += angleDiff(look, b.angle) * Math.min(1, dt * 9);
  return ev;
}

export function speedOf(b: KiteBody): number {
  return Math.hypot(b.vx, b.vy);
}
