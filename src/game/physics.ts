import { clamp } from './rng';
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
  /** Visual tilt in radians. */
  angle: number;
  /** Maximum string length. */
  lineLen: number;
  /** 0..1, how taut the string is. */
  tension: number;
  /** Boost energy 0..1. */
  energy: number;
  /** Seconds left in the "crashed" state (> 0 means grounded). */
  crashed: number;
  /** Cooldown before the next fingertip jump is accepted. */
  jumpCooldown: number;
  /** Seconds since the last jump; drives the jump flash effect. */
  sinceJump: number;
}

export interface Control {
  /** Target point the finger/hand is pointing at (world units) or null. */
  target: { x: number; y: number } | null;
  /** Keyboard / on-screen steering, -1..1 on each axis. */
  steerX: number;
  steerY: number;
  /** Fingertip flick / tap: make the kite jump upward this frame. */
  jump: boolean;
  /** Hold to burn boost energy. */
  boost: boolean;
}

export interface StepMods {
  /** Steering multiplier (Speed power-up). */
  speed: number;
  /** User sensitivity setting. */
  sensitivity: number;
}

export const GRAVITY = 0.95;
export const GROUND_Y = 0.05;
/** Top of the flight zone; keeps the whole kite on screen. */
export const CEILING_Y = 0.93;

export function newKite(anchor: { x: number; y: number }, lineLen = 1.2): KiteBody {
  return {
    x: anchor.x,
    y: anchor.y + 0.45,
    vx: 0,
    vy: 0.6,
    angle: 0,
    lineLen,
    tension: 0,
    energy: 1,
    crashed: 0,
    jumpCooldown: 0,
    sinceJump: 9,
  };
}

export const emptyControl = (): Control => ({ target: null, steerX: 0, steerY: 0, jump: false, boost: false });

/** Advance one kite by dt seconds. Returns events that happened this step. */
export function stepKite(
  b: KiteBody,
  s: KiteStats,
  c: Control,
  wind: WindSample,
  anchor: { x: number; y: number },
  dt: number,
  mods: StepMods = { speed: 1, sensitivity: 1 },
  bounds: { ground: number; ceiling: number; left?: number; right?: number } = { ground: GROUND_Y, ceiling: CEILING_Y },
): { jumped: boolean; crashed: boolean } {
  const ev = { jumped: false, crashed: false };
  b.jumpCooldown = Math.max(0, b.jumpCooldown - dt);
  b.sinceJump += dt;

  if (b.crashed > 0) {
    b.crashed -= dt;
    if (b.crashed <= 0) {
      // Relaunch from the player's hand.
      b.x = anchor.x;
      b.y = anchor.y + 0.4;
      b.vx = 0;
      b.vy = 0.8;
      b.crashed = 0;
    }
    b.energy = Math.min(1, b.energy + dt * 0.2);
    return ev;
  }

  let ax = 0;
  let ay = -GRAVITY;

  // Lift: kites climb when wind flows over them; stronger wind = more lift.
  const windMag = Math.hypot(wind.x, wind.y);
  ay += (0.78 + 0.3 * s.lift) * (1 + windMag * 0.35);

  // Wind pushes the kite sideways; turbulence shakes unstable kites more.
  ax += wind.x * 0.9;
  ay += wind.y * (1.3 - s.stability);

  // Steering.
  const boosting = c.boost && b.energy > 0.02;
  const steerK = (4.5 + 4 * s.agility) * mods.speed * mods.sensitivity * (boosting ? 1.8 : 1);
  if (c.target) {
    let dx = c.target.x - b.x;
    let dy = c.target.y - b.y;
    const d = Math.hypot(dx, dy);
    const maxPull = 1.2;
    if (d > maxPull) {
      dx = (dx / d) * maxPull;
      dy = (dy / d) * maxPull;
    }
    ax += dx * steerK;
    ay += dy * steerK;
  }
  ax += c.steerX * steerK * 0.55;
  ay += c.steerY * steerK * 0.55;

  if (boosting) b.energy = Math.max(0, b.energy - dt * 0.45);
  else b.energy = Math.min(1, b.energy + dt * 0.12);

  // Fingertip jump: an instant upward tug on the string.
  if (c.jump && b.jumpCooldown <= 0) {
    b.vy = Math.max(b.vy, 0) + 0.85 + 0.35 * s.lift;
    b.jumpCooldown = 0.22;
    b.sinceJump = 0;
    ev.jumped = true;
  }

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
  b.tension += (taut - b.tension) * Math.min(1, dt * 6);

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
  }

  const wobble = wind.y * (1 - s.stability) * 0.6;
  b.angle += (clamp(b.vx * 0.35 + wobble, -0.7, 0.7) - b.angle) * Math.min(1, dt * 8);
  return ev;
}

export function speedOf(b: KiteBody): number {
  return Math.hypot(b.vx, b.vy);
}
