import { catchChance, HOOKS, type HookType } from './spawns';
import type { Species } from './species';

/**
 * Hook catching (langar): fly your own kite with a hook hanging under it, snag
 * the wild kite's trailing string, then reel it in. The wild kite fights back
 * with yanks: keep pulling through a yank and the strain builds until the line
 * snaps; ease off while it yanks and pull in between.
 *
 * Pure rules, no drawing, so they can be tested.
 */

export interface Pt {
  x: number;
  y: number;
}

/** Distance from p to the segment a-b. */
export function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

/** True when the hook is within reach of the trailing string (a polyline) or the kite itself. */
export function hookTouches(hook: Pt, line: Pt[], reach: number): boolean {
  for (let i = 1; i < line.length; i++) if (segDist(hook, line[i - 1], line[i]) <= reach) return true;
  return line.length > 0 && Math.hypot(hook.x - line[0].x, hook.y - line[0].y) <= reach * 1.6;
}

/** How far the hook reaches (world units): better hooks grab from a little further. */
export const hookReach = (h: HookType) => 0.028 + (HOOKS[h].mult - 1) * 0.012;

export interface ReelParams {
  /** Progress per second while pulling (0..1 scale). */
  rate: number;
  /** Average seconds between yanks. */
  every: number;
  /** Strain added per second when you keep pulling through a yank. */
  gain: number;
}

/** Harder kites (rare, high level) reel in slower and yank more often; better hooks grip harder. */
export function reelParams(s: Species, level: number, hook: HookType): ReelParams {
  const chance = catchChance(s, level, hook, 'none', false);
  const difficulty = 1 - catchChance(s, level, 'hook', 'none', false);
  return {
    rate: 0.11 + 0.24 * chance,
    every: Math.max(0.9, 2.6 - 1.6 * difficulty),
    gain: (1.3 + 1.4 * difficulty) / HOOKS[hook].mult,
  };
}

export interface ReelState {
  progress: number;
  strain: number;
  /** Seconds of warning left before the next yank (> 0 = it's about to pull). */
  warn: number;
  /** Seconds left in the current yank. */
  yank: number;
  /** Seconds until the next warning. */
  next: number;
}

export const WARN_S = 0.55;
export const YANK_S = 0.75;

export function newReel(p: ReelParams, rng: () => number): ReelState {
  return { progress: 0.05, strain: 0, warn: 0, yank: 0, next: p.every * (0.4 + rng() * 0.4) };
}

export type ReelOutcome = 'reeling' | 'caught' | 'snapped';

/** One step of the tug of war. `pulling` = the player is holding Pull. */
export function stepReel(st: ReelState, p: ReelParams, pulling: boolean, dt: number, rng: () => number): ReelOutcome {
  if (st.yank > 0) {
    st.yank -= dt;
    if (pulling) st.strain += p.gain * dt;
    else st.strain = Math.max(0, st.strain - 0.9 * dt);
    st.progress = Math.max(0, st.progress - 0.08 * dt);
    if (st.yank <= 0) st.next = p.every * (0.6 + rng() * 0.8);
  } else if (st.warn > 0) {
    st.warn -= dt;
    if (st.warn <= 0) st.yank = YANK_S;
    if (pulling) st.progress += p.rate * dt * 0.6;
    st.strain = Math.max(0, st.strain - 0.6 * dt);
  } else {
    st.next -= dt;
    if (st.next <= 0) st.warn = WARN_S;
    if (pulling) st.progress += p.rate * dt;
    else st.progress = Math.max(0, st.progress - 0.04 * dt);
    st.strain = Math.max(0, st.strain - 0.6 * dt);
  }
  if (st.strain >= 1) return 'snapped';
  if (st.progress >= 1) {
    st.progress = 1;
    return 'caught';
  }
  return 'reeling';
}
