/**
 * Virtual string-duel rules (BRD 7.3). Entirely digital: two virtual strings,
 * a "saw" contest while they cross, plus a skill-timed CUT burst.
 */

export interface Pt {
  x: number;
  y: number;
}

/** Returns where segment a1→a2 crosses b1→b2, or null. */
export function segmentIntersection(a1: Pt, a2: Pt, b1: Pt, b2: Pt): Pt | null {
  const rX = a2.x - a1.x;
  const rY = a2.y - a1.y;
  const sX = b2.x - b1.x;
  const sY = b2.y - b1.y;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-9) return null;
  const qpX = b1.x - a1.x;
  const qpY = b1.y - a1.y;
  const t = (qpX * sY - qpY * sX) / denom;
  const u = (qpX * rY - qpY * rX) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: a1.x + t * rX, y: a1.y + t * rY };
}

export interface Fighter {
  /** String health, 0..100. Zero = string is cut. */
  hp: number;
  /** Seconds of shield left. */
  shield: number;
  /** Seconds until CUT can be used again. */
  cutCooldown: number;
  stringControl: number;
  /** Speed power-up / Astra multiplier. */
  speedMod: number;
  /** Line let out (Dheel): this kite can't saw, and takes far less saw damage. */
  slack: boolean;
  /** Seconds of a dive: CUT bursts miss and saw damage is halved. */
  evade: number;
}

export const newFighter = (stringControl: number): Fighter => ({
  hp: 100,
  shield: 0,
  cutCooldown: 0,
  stringControl,
  speedMod: 1,
  slack: false,
  evade: 0,
});

/** How much saw damage gets through a defender's Dheel / dive. */
const guard = (d: Fighter) => (d.slack ? 0.35 : 1) * (d.evade > 0 ? 0.5 : 1);

export const CUT_COOLDOWN = 1.1;

/** Damage per second dealt by an attacker sawing at the defender's string. */
export function sawRate(attackerSpeed: number, attacker: Fighter, defender: Fighter): number {
  if (defender.shield > 0 || attacker.slack) return 0;
  const power = 0.6 + 0.8 * attacker.stringControl;
  const resist = 0.7 + 0.6 * defender.stringControl;
  return ((22 * Math.min(attackerSpeed, 2.5) * power * attacker.speedMod) / resist) * guard(defender);
}

/** Damage from a CUT burst (only lands while strings are crossed). */
export function cutBurst(attacker: Fighter, defender: Fighter): number {
  if (defender.shield > 0 || defender.evade > 0) return 0;
  return 16 * (0.6 + 0.8 * attacker.stringControl) * attacker.speedMod / (0.7 + 0.6 * defender.stringControl);
}

export interface DuelTickInput {
  crossing: boolean;
  aSpeed: number;
  bSpeed: number;
  aCut: boolean;
  bCut: boolean;
}

export interface DuelTickResult {
  aDamage: number;
  bDamage: number;
  aCutLanded: boolean;
  bCutLanded: boolean;
  winner: 'a' | 'b' | null;
}

/**
 * One step of the duel. Pure function over the two fighters; both clients
 * running it with the same inputs get the same result (AC-08).
 */
export function duelTick(a: Fighter, b: Fighter, inp: DuelTickInput, dt: number): DuelTickResult {
  const res: DuelTickResult = { aDamage: 0, bDamage: 0, aCutLanded: false, bCutLanded: false, winner: null };
  a.shield = Math.max(0, a.shield - dt);
  b.shield = Math.max(0, b.shield - dt);
  a.cutCooldown = Math.max(0, a.cutCooldown - dt);
  b.cutCooldown = Math.max(0, b.cutCooldown - dt);
  a.evade = Math.max(0, a.evade - dt);
  b.evade = Math.max(0, b.evade - dt);

  if (inp.crossing) {
    // Whoever pulls faster saws harder.
    res.bDamage += sawRate(inp.aSpeed, a, b) * dt;
    res.aDamage += sawRate(inp.bSpeed, b, a) * dt;
  }
  if (inp.aCut && a.cutCooldown <= 0) {
    a.cutCooldown = CUT_COOLDOWN;
    if (inp.crossing) {
      res.bDamage += cutBurst(a, b);
      res.aCutLanded = b.shield <= 0 && b.evade <= 0;
    }
  }
  if (inp.bCut && b.cutCooldown <= 0) {
    b.cutCooldown = CUT_COOLDOWN;
    if (inp.crossing) {
      res.aDamage += cutBurst(b, a);
      res.bCutLanded = a.shield <= 0 && a.evade <= 0;
    }
  }
  a.hp = Math.max(0, a.hp - res.aDamage);
  b.hp = Math.max(0, b.hp - res.bDamage);
  if (b.hp <= 0 && a.hp > 0) res.winner = 'a';
  else if (a.hp <= 0 && b.hp > 0) res.winner = 'b';
  else if (a.hp <= 0 && b.hp <= 0) res.winner = res.bDamage >= res.aDamage ? 'a' : 'b';
  return res;
}
