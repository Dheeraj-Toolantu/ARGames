/**
 * Virtual string duel (pech). Entirely digital: two virtual strings and a
 * skill-based exchange instead of button mashing.
 *
 *  - Strings rub while they cross: the faster your string slides over theirs, at a
 *    good tension, the more it wears theirs down (saw).
 *  - Pulling hard into a crossing is an aggressive STRIKE. It takes a moment to land,
 *    so the other player can see it coming and dodge with a quick turn or a dive.
 *  - A dodged strike leaves the attacker OVER-EXTENDED and gives the dodger an
 *    OPENING: a short window where CUT is a clean, heavy cut (the counterattack).
 *  - CUT is also clean against a kite in critical condition or with a badly
 *    tensioned string. Any other CUT is RUSHED: it barely scratches and leaves you
 *    exposed, so spamming CUT loses fights.
 *  - Releasing the line (Dheel) absorbs most saw damage but you cannot attack.
 *  - String tension matters: the sweet spot (optimal) makes every attack stronger;
 *    a slack string is weak, an over-tight one is weak and easier to snap.
 *  - Damage builds up (durability). In Elimination rules one clean cut wins.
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

// ---------------------------------------------------------------- fighting styles

export type Style = 'aggressive' | 'defensive' | 'tactical';

export interface StyleDef {
  name: string;
  icon: string;
  plus: string;
  minus: string;
  /** Multiplier on all damage you deal (saw and strikes). */
  attack: number;
  /** Multiplier on damage you take. */
  taken: number;
  /** Multiplier on air fuel use. */
  fuel: number;
  /** Seconds a strike takes to land (shorter = harder to dodge). */
  windup: number;
  /** Multiplier on clean (counter) cuts. */
  counter: number;
  /** Seconds your opening lasts after a dodge (shorter = needs better timing). */
  opening: number;
}

export const STYLES: Record<Style, StyleDef> = {
  aggressive: { name: 'Aggressive', icon: '⚔️', plus: 'High attack power, fast strikes', minus: 'Burns air fuel 50% faster', attack: 1.35, taken: 1.1, fuel: 1.5, windup: 0.28, counter: 1, opening: 1.4 },
  defensive: { name: 'Defensive', icon: '🛡️', plus: 'Takes 30% less damage, Dheel blocks more', minus: 'Lower attack power', attack: 0.8, taken: 0.7, fuel: 0.9, windup: 0.42, counter: 1, opening: 1.6 },
  tactical: { name: 'Tactical', icon: '🎯', plus: 'Balanced, counter-cuts hit 50% harder', minus: 'Short openings: needs good timing', attack: 1, taken: 1, fuel: 1, windup: 0.34, counter: 1.5, opening: 0.9 },
};

export const isStyle = (s: unknown): s is Style => s === 'aggressive' || s === 'defensive' || s === 'tactical';

// ---------------------------------------------------------------- string tension

export type TensionZone = 'slack' | 'optimal' | 'tight';
export const TENSION_LOW = 0.3;
export const TENSION_HIGH = 0.72;

export function tensionZone(t: number): TensionZone {
  return t < TENSION_LOW ? 'slack' : t > TENSION_HIGH ? 'tight' : 'optimal';
}

/** How much of your attack power the string carries at this tension (peaks mid-zone). */
export function tensionPower(t: number): number {
  if (t < TENSION_LOW) return 0.45 + (t / TENSION_LOW) * 0.45;
  if (t > TENSION_HIGH) return 1 - ((t - TENSION_HIGH) / (1 - TENSION_HIGH)) * 0.35;
  const mid = (TENSION_LOW + TENSION_HIGH) / 2;
  return 1.25 - (Math.abs(t - mid) / (mid - TENSION_LOW)) * 0.2;
}

// ---------------------------------------------------------------- kite condition

export type Condition = 'normal' | 'unstable' | 'hard' | 'critical';
export const CONDITIONS: Record<Condition, { label: string; icon: string }> = {
  normal: { label: 'Normal', icon: '🟢' },
  unstable: { label: 'Slight instability', icon: '🟡' },
  hard: { label: 'Difficult to control', icon: '🟠' },
  critical: { label: 'Critical', icon: '🔴' },
};
/** Damage 0..100 → condition (0–25 normal, 25–50 unstable, 50–75 hard, 75–100 critical). */
export function conditionOf(damage: number): Condition {
  return damage < 25 ? 'normal' : damage < 50 ? 'unstable' : damage < 75 ? 'hard' : 'critical';
}

// ---------------------------------------------------------------- fighter

export interface Fighter {
  /** String durability, 100..0 (damage = 100 - hp). Zero = string is cut. */
  hp: number;
  /** Seconds of shield left. */
  shield: number;
  /** Seconds until CUT can be used again. */
  cutCooldown: number;
  stringControl: number;
  /** Speed power-up / Astra multiplier. */
  speedMod: number;
  /** Line let out (Dheel): this kite can't attack, and takes far less saw damage. */
  slack: boolean;
  /** Seconds of evasion (quick turn or dive): strikes and cuts miss. */
  evade: number;
  style: Style;
  /** Current string tension 0..1 (from the kite physics). */
  tension: number;
  /** Pulling the string in right now. */
  pulling: boolean;
  /** > 0: a strike is winding up (seconds until it lands). */
  strike: number;
  /** The opponent evaded during this strike's wind-up. */
  strikeMissed: boolean;
  strikeCooldown: number;
  /** Seconds left exposed after a missed strike or a rushed cut (takes extra damage, can't strike). */
  overext: number;
  /** Seconds left of a clean-cut opening against the opponent (the counterattack window). */
  opening: number;
}

export const newFighter = (stringControl: number, style: Style = 'tactical'): Fighter => ({
  hp: 100,
  shield: 0,
  cutCooldown: 0,
  stringControl,
  speedMod: 1,
  slack: false,
  evade: 0,
  style,
  tension: 0.5,
  pulling: false,
  strike: 0,
  strikeMissed: false,
  strikeCooldown: 0,
  overext: 0,
  opening: 0,
});

export const CUT_COOLDOWN = 1.0;
export const RUSHED_COOLDOWN = 2.0;

const power = (f: Fighter) => 0.6 + 0.8 * f.stringControl;
const resist = (f: Fighter) => 0.7 + 0.6 * f.stringControl;
/** Damage multiplier on a defender from their own state. */
function exposure(d: Fighter): number {
  let k = STYLES[d.style].taken;
  if (d.overext > 0) k *= 1.5;
  if (d.tension > 0.85) k *= 1.25; // an over-tight string snaps more easily
  return k;
}

/** Damage per second dealt by an attacker's string sliding over the defender's. */
export function sawRate(attackerSpeed: number, attacker: Fighter, defender: Fighter, edge = 1): number {
  if (defender.shield > 0 || attacker.slack) return 0;
  const guard = (defender.slack ? (defender.style === 'defensive' ? 0.25 : 0.4) : 1) * (defender.evade > 0 ? 0.5 : 1);
  return (9 * Math.min(attackerSpeed, 2.5) * power(attacker) * tensionPower(attacker.tension) * STYLES[attacker.style].attack * attacker.speedMod * edge * guard * exposure(defender)) / resist(defender);
}

/** Damage of a strike that lands. */
export function strikeDamage(attacker: Fighter, defender: Fighter, edge = 1): number {
  if (defender.shield > 0) return 0;
  return (11 * power(attacker) * tensionPower(attacker.tension) * STYLES[attacker.style].attack * attacker.speedMod * edge * exposure(defender) * (defender.slack ? 0.5 : 1)) / resist(defender);
}

/** Whether a CUT right now would be a clean cut (a counter opening, or a critical kite). */
export function cleanCutReady(attacker: Fighter, defender: Fighter, crossing: boolean): boolean {
  if (!crossing || defender.shield > 0 || defender.evade > 0 || attacker.cutCooldown > 0) return false;
  return attacker.opening > 0 || defender.hp <= 25;
}

export function cleanCutDamage(attacker: Fighter, defender: Fighter): number {
  const k = attacker.opening > 0 ? STYLES[attacker.style].counter : 0.8;
  return (24 * power(attacker) * k * attacker.speedMod * exposure(defender)) / resist(defender);
}

// ---------------------------------------------------------------- one step

export interface DuelTickInput {
  crossing: boolean;
  /** How fast each string is sliding (kite speed). */
  aSpeed: number;
  bSpeed: number;
  aCut: boolean;
  bCut: boolean;
  /** Wind / height advantage multipliers (1 = none). */
  aEdge?: number;
  bEdge?: number;
  /** Elimination rules: one clean cut wins. */
  elim?: boolean;
}

/** strike-dodged: your strike missed; dodged: you dodged theirs (your opening). */
export type DuelEvent = 'clean-cut' | 'rushed-cut' | 'strike-hit' | 'strike-dodged' | 'dodged' | 'strike-start';

export interface DuelTickResult {
  aDamage: number;
  bDamage: number;
  /** A clean cut landed (kept for the effects code). */
  aCutLanded: boolean;
  bCutLanded: boolean;
  aEvents: DuelEvent[];
  bEvents: DuelEvent[];
  winner: 'a' | 'b' | null;
}

function side(att: Fighter, def: Fighter, speed: number, cut: boolean, crossing: boolean, edge: number, elim: boolean, dt: number, ev: DuelEvent[], defEv: DuelEvent[]): number {
  let dmg = 0;
  // Continuous saw.
  if (crossing) dmg += sawRate(speed, att, def, edge) * dt;

  // Aggressive strike: pulling hard into a crossing.
  if (att.strike > 0) {
    if (def.evade > 0) att.strikeMissed = true;
    att.strike -= dt;
    if (att.strike <= 0) {
      att.strike = 0;
      att.strikeCooldown = 0.9;
      if (!crossing) {
        // The strings slid apart: nothing happens.
      } else if (att.strikeMissed) {
        att.overext = 1.2;
        def.opening = STYLES[def.style].opening;
        ev.push('strike-dodged');
        defEv.push('dodged');
      } else {
        dmg += strikeDamage(att, def, edge);
        ev.push('strike-hit');
      }
    }
  } else if (crossing && att.pulling && !att.slack && att.strikeCooldown <= 0 && att.overext <= 0) {
    att.strike = STYLES[att.style].windup;
    att.strikeMissed = false;
    ev.push('strike-start');
  }

  // CUT: clean when you have earned it, rushed otherwise.
  if (cut && att.cutCooldown <= 0) {
    if (cleanCutReady(att, def, crossing)) {
      dmg += elim ? 1000 : cleanCutDamage(att, def);
      att.opening = 0;
      att.cutCooldown = CUT_COOLDOWN;
      ev.push('clean-cut');
    } else if (crossing && def.shield <= 0) {
      dmg += def.evade > 0 ? 0 : 3 * (att.style === 'tactical' ? 0.6 : 1);
      att.cutCooldown = RUSHED_COOLDOWN;
      att.overext = Math.max(att.overext, 0.7);
      ev.push('rushed-cut');
    } else {
      att.cutCooldown = CUT_COOLDOWN;
    }
  }
  return dmg;
}

/**
 * One step of the duel. Pure function over the two fighters; the host runs it
 * for Friend Battles and sends the result, so both phones agree (AC-08).
 */
export function duelTick(a: Fighter, b: Fighter, inp: DuelTickInput, dt: number): DuelTickResult {
  const res: DuelTickResult = { aDamage: 0, bDamage: 0, aCutLanded: false, bCutLanded: false, aEvents: [], bEvents: [], winner: null };
  for (const f of [a, b]) {
    f.shield = Math.max(0, f.shield - dt);
    f.cutCooldown = Math.max(0, f.cutCooldown - dt);
    f.evade = Math.max(0, f.evade - dt);
    f.strikeCooldown = Math.max(0, f.strikeCooldown - dt);
    f.overext = Math.max(0, f.overext - dt);
    f.opening = Math.max(0, f.opening - dt);
  }
  const elim = !!inp.elim;
  res.bDamage = side(a, b, inp.aSpeed, inp.aCut, inp.crossing, inp.aEdge ?? 1, elim, dt, res.aEvents, res.bEvents);
  res.aDamage = side(b, a, inp.bSpeed, inp.bCut, inp.crossing, inp.bEdge ?? 1, elim, dt, res.bEvents, res.aEvents);
  res.aCutLanded = res.aEvents.includes('clean-cut');
  res.bCutLanded = res.bEvents.includes('clean-cut');
  a.hp = Math.max(0, a.hp - res.aDamage);
  b.hp = Math.max(0, b.hp - res.bDamage);
  if (b.hp <= 0 && a.hp > 0) res.winner = 'a';
  else if (a.hp <= 0 && b.hp > 0) res.winner = 'b';
  else if (a.hp <= 0 && b.hp <= 0) res.winner = res.bDamage >= res.aDamage ? 'a' : 'b';
  return res;
}
