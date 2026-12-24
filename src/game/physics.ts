import { clamp } from './rng';
import { TENSION_HIGH, TENSION_LOW } from './duel';
import type { WindSample } from './wind';

/**
 * Simplified, deterministic kite physics (BRD 7.2).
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

/**
 * What a running flyer does to the kite through the string. Running away from
 * the kite pulls the line tight and makes extra wind over the sail, so the kite
 * climbs (that is how kites are launched); running towards it lets the line go
 * slack, so it sinks and falls back downwind. Either way the line drags the
 * kite after the flyer, more strongly the tighter it is.
 */
export function runEffect(runV: number, kite: { x: number; y: number }, anchor: { x: number; y: number }, lineLen: number, windX: number) {
  if (!runV) return { ax: 0, ay: 0, tension: 0 };
  const rx = kite.x - anchor.x;
  const ry = kite.y - anchor.y;
  const d = Math.hypot(rx, ry) || 1;
  // Speed of the hand away from the kite, along the line.
  const away = -(runV * rx) / d;
  const taut = clamp((d / lineLen - 0.6) / 0.4, 0, 1);
  let ax = runV * 2.4 * (0.35 + 0.65 * taut);
  let ay = 0;
  let tension = 0;
  if (away > 0) {
    ay += away * 2 * (0.5 + 0.5 * taut);
    tension = away * 0.9 * (0.4 + 0.6 * taut);
  } else {
    ay += away * 1.6;
    ax += windX * -away * 1.2;
    tension = away * 0.8;
  }
  return { ax, ay, tension };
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
export const FUEL = { idle: 1 / 55, pull: 1 / 9, tug: 0.04, dive: 0.06, relaunch: 0.35 };

export function newKite(anchor: { x: number; y: number }, lineLen = 1.2): KiteBody {
  return {
    x: anchor.x,
    y: anchor.y + 0.45,
    vx: 0,
    vy: 0.6,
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

export const emptyControl = (): Control => ({ target: null, steerX: 0, steerY: 0, jump: false, boost: false, dheel: false, dive: false });

/** Shortest signed difference between two angles. */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Advance one kite by dt seconds. Returns events that happened this step.
 *
 * Flight model: like a real fighter kite (patang), the kite flies where its nose
 * points. Steering turns the nose (at a rate set by agility), and part of the push
 * follows the nose, so turns become swooping arcs instead of instant slides. Wind
 * gives lift and drifts the kite downwind; pulling the string in (khench) adds speed,
 * letting it out (dheel) lets the kite fall back on a slack line. Without air fuel
 * the kite loses lift and slowly sinks.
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

  if (b.crashed > 0) {
    b.crashed -= dt;
    b.slack = false;
    b.pulling = false;
    if (b.crashed <= 0) {
      // Relaunch from the player's hand with a little emergency fuel.
      b.x = anchor.x;
      b.y = anchor.y + 0.4;
      b.vx = 0;
      b.vy = 0.8;
      b.heading = 0;
      b.lineLen = b.baseLen;
      b.crashed = 0;
      b.fuel = Math.max(b.fuel, FUEL.relaunch);
    }
    return ev;
  }

  b.age += dt;
  const hadFuel = b.fuel > 0;
  const dmg = damageHandling(mods.damage ?? 0);
  const th = tensionHandling(b.tension);
  const rough = mods.rough ?? 0;
  const fuelK = hadFuel ? 1 : 0.62;
  let ax = 0;
  let ay = -GRAVITY;

  // Lift: kites climb when wind flows over them; stronger wind = more lift.
  const windMag = Math.hypot(wind.x, wind.y);
  ay += (0.78 + 0.3 * s.lift) * (1 + windMag * 0.35) * fuelK - dmg.sink;

  // Wind pushes the kite sideways; turbulence shakes unstable kites more.
  ax += wind.x * 0.9;
  ay += wind.y * (1.3 - s.stability);

  // Line control: let out (dheel) or reel back in.
  b.slack = !!c.dheel;
  if (b.slack) b.lineLen = Math.min(b.baseLen + 0.28, b.lineLen + dt * 0.5);
  else b.lineLen = Math.max(b.baseLen, b.lineLen - dt * 0.35);

  // Steering intent, from the finger/hand target or the joystick.
  const pulling = c.boost && hadFuel && !b.slack;
  const noseMode = c.turn !== undefined && !c.target;
  b.pulling = pulling;
  // Strong wind makes the kite faster; tension and damage change how well it answers.
  const windSpeed = 1 + Math.min(0.6, windMag * 0.9);
  const steerK = (4.5 + 4 * s.agility) * mods.speed * mods.sensitivity * (pulling ? 1.6 : 1) * windSpeed * th.steer * dmg.steer;
  let sx = 0;
  let sy = 0;
  if (c.target) {
    let dx = c.target.x - b.x;
    let dy = c.target.y - b.y;
    const d = Math.hypot(dx, dy);
    const maxPull = 1.2;
    if (d > maxPull) {
      dx = (dx / d) * maxPull;
      dy = (dy / d) * maxPull;
    }
    sx += dx;
    sy += dy;
  }
  sx += c.steerX * 0.55;
  sy += c.steerY * 0.55;
  const sMag = Math.hypot(sx, sy);

  // The nose turns toward the steering direction; with no input it weathervanes
  // upright, leaning a little downwind.
  const want = sMag > 0.02 ? Math.atan2(sx, sy) : clamp(wind.x * 0.5, -0.5, 0.5);
  const turn = (2.4 + 3.2 * s.agility) * mods.speed * th.turn * dmg.turn * dt;
  if (noseMode) {
    const tIn = clamp(c.turn ?? 0, -1, 1);
    if (Math.abs(tIn) > 0.02) {
      // Holding a side spins the nose. A slack line spins it fastest (that is how a
      // patang is turned: ease off, let it spin, then pull when it points right).
      b.heading += tIn * (1.8 + 2.2 * s.agility) * mods.speed * mods.sensitivity * th.turn * dmg.turn * dt;
    } else {
      // Let go and a taut line slowly rights the nose (stable kites faster).
      const right = (0.35 + 0.9 * s.stability) * (b.slack ? 0.3 : 1) * dt;
      b.heading += clamp(angleDiff(want, b.heading), -right, right);
    }
  } else b.heading += clamp(angleDiff(want, b.heading), -turn, turn);
  // Fighter kites are twitchy: turbulence knocks the nose about, stable kites less.
  b.heading += wind.y * (1.25 - s.stability) * dt * 3;
  // A damaged kite and rough air both shake the nose (deterministic, so replays and
  // both phones in a Friend Battle see the same thing for the same inputs).
  const shake = dmg.wobble * Math.sin(b.age * 7.3) * Math.sin(b.age * 2.1 + 1) + rough * (1.3 - s.stability) * Math.sin(b.age * 11 + b.x * 40);
  b.heading += shake * dt * 5;
  if (rough > 0) b.vy += rough * Math.sin(b.age * 9 + b.x * 17) * dt * 1.4;
  b.heading = angleDiff(b.heading, 0);

  // Half of the steering push is direct, half follows the nose.
  const hx = Math.sin(b.heading);
  const hy = Math.cos(b.heading);
  const along = Math.max(0, sx * hx + sy * hy);
  if (noseMode) {
    // The kite flies along its nose, faster in strong wind and when pulled in.
    // On a loose line it barely drives: it just drifts and spins.
    const drive = (0.75 + 0.75 * s.agility) * mods.speed * windSpeed * th.steer * dmg.steer * fuelK * (b.slack ? 0.15 : 1) * (pulling ? 1.9 : 1);
    ax += hx * drive;
    ay += hy * drive;
  } else {
    ax += sx * steerK * 0.5 + hx * along * steerK * 0.55;
    ay += sy * steerK * 0.5 + hy * along * steerK * 0.55;
  }
  if (pulling) {
    // Pulling the string in drives the kite hard along its nose.
    ax += hx * 1.6 * mods.speed;
    ay += hy * 1.6 * mods.speed;
  }
  // The flyer running with the string.
  const run = runEffect(mods.runV ?? 0, b, anchor, b.lineLen, wind.x);
  ax += run.ax;
  ay += run.ay * fuelK;
  if (b.slack) {
    // On a loose line the kite drifts downwind and sinks.
    ax += wind.x * 1.1;
    ay -= 0.35;
  }

  // Air fuel.
  b.fuel -= dt * (FUEL.idle + (pulling ? FUEL.pull : 0)) * (mods.fuel ?? 1);

  // Tug: an instant upward jerk on the string.
  if (c.jump && b.jumpCooldown <= 0) {
    const k = hadFuel ? 1 : 0.35;
    b.vy = Math.max(b.vy, 0) + (0.85 + 0.35 * s.lift) * k;
    b.heading *= 0.5;
    b.jumpCooldown = 0.22;
    b.sinceJump = 0;
    if (hadFuel) b.fuel -= FUEL.tug * (mods.fuel ?? 1);
    ev.jumped = true;
  }

  // Dive: a fast swoop along the steering direction (or the nose).
  if (c.dive && b.diveCooldown <= 0 && hadFuel) {
    const dxn = sMag > 0.02 ? sx / sMag : hx;
    const dyn = sMag > 0.02 ? sy / sMag : hy;
    b.vx += dxn * 1.5;
    b.vy += dyn * 1.5;
    b.heading = Math.atan2(dxn, dyn);
    b.diving = 0.4;
    b.diveCooldown = 1.2;
    b.fuel -= FUEL.dive * (mods.fuel ?? 1);
    ev.dived = true;
  }
  if (hadFuel && b.fuel <= 0) ev.emptied = true;
  b.fuel = clamp(b.fuel, 0, 1);

  b.vx += ax * dt;
  b.vy += ay * dt;

  // Air drag; stable kites settle faster.
  const drag = Math.exp(-dt * (1.5 + s.stability * 1.1));
  b.vx *= drag;
  b.vy *= drag;

  b.x += b.vx * dt;
  b.y += b.vy * dt;

  // String constraint: the kite can't get further from the hand than the line.
  const rx = b.x - anchor.x;
  const ry = b.y - anchor.y;
  const dist = Math.hypot(rx, ry);
  // A kite held down by the top of the sky is still pulling its line straight, so
  // count the line as fully out once the kite can't climb any further.
  const effLen = Math.min(b.lineLen, Math.max(0.3, bounds.ceiling - anchor.y - 0.02));
  const reach = Math.min(1, dist / effLen);
  let taut = 0;
  if (dist > b.lineLen && dist > 1e-6) {
    const nx = rx / dist;
    const ny = ry / dist;
    b.x = anchor.x + nx * b.lineLen;
    b.y = anchor.y + ny * b.lineLen;
    const radial = b.vx * nx + b.vy * ny;
    if (radial > 0) {
      b.vx -= radial * nx;
      b.vy -= radial * ny;
      taut = clamp(radial * 1.5, 0, 1);
    }
    taut = Math.max(taut, clamp((dist - b.lineLen) * 20 + 0.4, 0, 1));
  }
  // String tension: a nearly straight line loaded by wind sits in the sweet spot;
  // pulling in winds it up (too long = too tight), letting out (Dheel) slackens it.
  let target = clamp((reach - 0.7) / 0.3, 0, 1) * 0.45 + Math.min(0.3, windMag * 0.5) + taut * 0.25 + (pulling ? 0.45 : 0) + run.tension;
  if (b.slack) target *= 0.3;
  b.tension += (clamp(target, 0, 1) - b.tension) * Math.min(1, dt * (target > b.tension ? 1.6 : 3));

  // Ceiling: soft bounce at the top of the sky.
  if (b.y > bounds.ceiling) {
    b.y = bounds.ceiling;
    if (b.vy > 0) b.vy *= -0.3;
  }

  // Sides: keep the kite inside the visible view.
  if (bounds.left != null && b.x < bounds.left) {
    b.x = bounds.left;
    if (b.vx < 0) b.vx *= -0.3;
  }
  if (bounds.right != null && b.x > bounds.right) {
    b.x = bounds.right;
    if (b.vx > 0) b.vx *= -0.3;
  }

  // Ground: crash and relaunch.
  if (b.y < bounds.ground) {
    b.y = bounds.ground;
    b.vx = 0;
    b.vy = 0;
    b.crashed = 1.1;
    ev.crashed = true;
    b.diving = 0;
  }

  // The kite body follows its nose, with a flutter that grows in gusts and on a slack line.
  const wobble = wind.y * (1 - s.stability) * 0.6 + (b.slack ? Math.sin(b.sinceJump * 9 + b.x * 30) * 0.25 : 0) + shake * 0.35;
  const look = clamp(b.heading, -2.4, 2.4) * 0.9 + wobble;
  b.angle += angleDiff(look, b.angle) * Math.min(1, dt * 9);
  return ev;
}

export function speedOf(b: KiteBody): number {
  return Math.hypot(b.vx, b.vy);
}
