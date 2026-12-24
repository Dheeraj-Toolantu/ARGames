import type { KiteSim } from './kite';

/**
 * Skill score 0–100 (BRD §14). Six components with fixed weights. A component
 * that a flight gave no chance to show (no gust ever came, no obstacles were
 * near, no rings to fly) is "not rated" and the others are re-weighted, so a
 * calm flight isn't punished for the weather. The summary explains every part.
 */

export type ScoreKey = 'stability' | 'altitude' | 'string' | 'wind' | 'manoeuvre' | 'safety';

export const WEIGHTS: Record<ScoreKey, number> = { stability: 25, altitude: 15, string: 20, wind: 20, manoeuvre: 10, safety: 10 };

export const SCORE_LABEL: Record<ScoreKey, { icon: string; name: string }> = {
  stability: { icon: '🎯', name: 'Stability' },
  altitude: { icon: '📈', name: 'Altitude control' },
  string: { icon: '🧵', name: 'String management' },
  wind: { icon: '🌬️', name: 'Wind adaptation & recovery' },
  manoeuvre: { icon: '🌀', name: 'Manoeuvres' },
  safety: { icon: '🛡️', name: 'Obstacle awareness & landing' },
};

export interface ScorePart {
  key: ScoreKey;
  /** 0–100, or null when not rated this flight. */
  value: number | null;
  weight: number;
  /** Share of the final score after re-weighting, 0..1. */
  share: number;
  why: string;
}

export interface FlightScore {
  total: number;
  parts: ScorePart[];
  airtime: number;
  maxAlt: number;
  stalls: number;
  recoveries: number;
  collisions: number;
  snapped: boolean;
  landing: 'gentle' | 'hard' | 'crash' | 'none';
  /** One-line headline: the best and the weakest rated part. */
  headline: string;
}

export interface RecorderOpts {
  /** Altitude band that counts as "good" flying, m. */
  altBand?: [number, number];
  /** Rings/checkpoints for this flight, if any. */
  ringsTotal?: number;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class FlightRecorder {
  airtime = 0;
  maxAlt = 0;
  private wobble = 0;
  private wobbleT = 0;
  private stallT = 0;
  private inBand = 0;
  private goodLine = 0;
  private slackAir = 0;
  private challenges: { t: number; kind: 'stall' | 'gust' | 'lull'; ok: boolean | null }[] = [];
  private lastGust = 0;
  private nearT = 0;
  private nearNow = false;
  private nearEpisodes = 0;
  private obstaclesSeen = false;
  rings = 0;
  ringsTotal: number;
  altBand: [number, number];
  private seenEvents = 0;

  constructor(opts: RecorderOpts = {}) {
    this.altBand = opts.altBand ?? [12, 80];
    this.ringsTotal = opts.ringsTotal ?? 0;
  }

  /** Call once per fixed sim step with the input used. */
  sample(sim: KiteSim, steer: number, dt: number) {
    for (; this.seenEvents < sim.events.length; this.seenEvents++) {
      const e = sim.events[this.seenEvents];
      if (e.type === 'stall') this.challenges.push({ t: sim.t, kind: 'stall', ok: null });
    }
    // Events array is capped; keep the cursor valid.
    if (this.seenEvents > sim.events.length) this.seenEvents = sim.events.length;

    const flying = sim.phase === 'flying';
    if (flying && sim.altitude > 1.5) {
      this.airtime += dt;
      this.maxAlt = Math.max(this.maxAlt, sim.altitude);
      // Stability: unwanted heading motion while the pilot isn't steering.
      if (Math.abs(steer) < 0.15) {
        this.wobble += sim.psiDot * sim.psiDot * dt + Math.abs(Math.sin(sim.psi)) * 0.3 * dt;
        this.wobbleT += dt;
      }
      if (sim.stalled) this.stallT += dt;
      if (sim.altitude >= this.altBand[0] && sim.altitude <= this.altBand[1]) this.inBand += dt;
      const r = sim.line.tension / sim.breakLoad;
      // Firm (the line is straight and holding the kite) but well below the break load.
      if (sim.line.taut > 0.7 && r < 0.75) this.goodLine += dt;
      if (sim.line.taut < 0.3) this.slackAir += dt;
      // Gusts and lulls are chances to show wind control.
      const g = sim.probe.gust;
      if (g > 0.45 && this.lastGust <= 0.45) this.challenges.push({ t: sim.t, kind: 'gust', ok: null });
      if (g < -0.4 && this.lastGust >= -0.4) this.challenges.push({ t: sim.t, kind: 'lull', ok: null });
      this.lastGust = g;
    }
    // A challenge is passed when the kite is still up and flying cleanly 4 s later.
    for (const c of this.challenges) {
      if (c.ok !== null) continue;
      if (sim.phase !== 'flying' && sim.phase !== 'entangled') c.ok = false;
      else if (sim.t - c.t > 4) c.ok = sim.phase === 'flying' && !sim.stalled && sim.altitude > 3;
    }
    // Obstacle awareness: time and episodes spent closer than 3 m.
    if (sim.cfg.obstacles.length) {
      if (sim.clearance < 12) this.obstaclesSeen = true;
      const near = sim.clearance < 3 && sim.airborne;
      if (near) this.nearT += dt;
      if (near && !this.nearNow) this.nearEpisodes++;
      this.nearNow = near;
    }
  }

  finish(sim: KiteSim): FlightScore {
    const parts: ScorePart[] = [];
    const add = (key: ScoreKey, value: number | null, why: string) => parts.push({ key, value: value === null ? null : Math.round(Math.max(0, Math.min(100, value))), weight: WEIGHTS[key], share: 0, why });
    const air = this.airtime;
    const enough = air >= 8;

    if (!enough) add('stability', null, 'Fly for at least 8 seconds to be rated.');
    else {
      const rms = Math.sqrt(this.wobble / Math.max(1, this.wobbleT));
      const stallFrac = this.stallT / air;
      add('stability', 100 - rms * 70 - stallFrac * 120, `Smoothness while not steering, minus time stalled (${Math.round(stallFrac * 100)}% of flight).`);
    }

    if (!enough) add('altitude', null, 'Not enough flying time.');
    else {
      const f = this.inBand / air;
      add('altitude', f * 100, `${Math.round(f * 100)}% of flying time inside the target height band ${this.altBand[0]}–${this.altBand[1]} m (best ${Math.round(this.maxAlt)} m).`);
    }

    const snapped = sim.line.broken;
    if (!enough && !snapped) add('string', null, 'Not enough flying time.');
    else {
      const f = enough ? this.goodLine / air : 0;
      const slack = enough ? this.slackAir / air : 0;
      add('string', f * 100 - slack * 40 - (snapped ? 60 : 0), `${Math.round(f * 100)}% of the time the line was firm but safe${snapped ? '; the line snapped (−60)' : ''}${slack > 0.1 ? `; slack for ${Math.round(slack * 100)}%` : ''}.`);
    }

    const done = this.challenges.filter((c) => c.ok !== null);
    if (!done.length) add('wind', null, 'No strong gust, lull or stall happened, so this isn’t rated.');
    else {
      const ok = done.filter((c) => c.ok).length;
      add('wind', (ok / done.length) * 100, `Recovered cleanly from ${ok} of ${done.length} gusts, lulls or stalls.`);
    }

    if (!this.ringsTotal) add('manoeuvre', null, 'No rings or gates in this flight.');
    else add('manoeuvre', (this.rings / this.ringsTotal) * 100, `Flew through ${this.rings} of ${this.ringsTotal} rings.`);

    const landing = this.landingKind(sim);
    if (!this.obstaclesSeen && landing === 'none') add('safety', null, 'No obstacles nearby and no landing, so this isn’t rated.');
    else {
      let v = 100;
      const notes: string[] = [];
      if (sim.collisions) {
        v -= sim.collisions * 25;
        notes.push(`${sim.collisions} contact${sim.collisions > 1 ? 's' : ''} (−25 each)`);
      }
      if (this.nearEpisodes) {
        v -= this.nearEpisodes * 8 + this.nearT * 2;
        notes.push(`flew within 3 m of an obstacle ${this.nearEpisodes}× (−)`);
      }
      if (landing === 'gentle') notes.push('gentle landing');
      if (landing === 'hard') {
        v -= 15;
        notes.push('hard landing (−15)');
      }
      if (landing === 'crash') {
        v -= 40;
        notes.push('crash (−40)');
      }
      add('safety', v, notes.length ? notes.join(', ') + '.' : 'Kept a safe distance from every obstacle.');
    }

    const rated = parts.filter((p) => p.value !== null);
    const wsum = rated.reduce((s, p) => s + p.weight, 0);
    let total = 0;
    for (const p of rated) {
      p.share = p.weight / wsum;
      total += (p.value as number) * p.share;
    }
    if (!rated.length) total = 0;
    const sorted = [...rated].sort((a, b) => (b.value as number) - (a.value as number));
    const headline = sorted.length
      ? `Best: ${SCORE_LABEL[sorted[0].key].name}. Work on: ${SCORE_LABEL[sorted[sorted.length - 1].key].name}.`
      : 'Get the kite up for a few seconds to earn a score.';
    return {
      total: Math.round(total),
      parts,
      airtime: air,
      maxAlt: this.maxAlt,
      stalls: this.challenges.filter((c) => c.kind === 'stall').length,
      recoveries: done.filter((c) => c.ok).length,
      collisions: sim.collisions,
      snapped,
      landing,
      headline,
    };
  }

  private landingKind(sim: KiteSim): FlightScore['landing'] {
    const last = [...sim.events].reverse().find((e) => e.type === 'landed' || e.type === 'crashed');
    if (!last) return 'none';
    if (last.type === 'crashed') return 'crash';
    return (last.speed ?? 0) <= 4 ? 'gentle' : 'hard';
  }
}

/** Plain-language rating for a score. */
export function scoreWord(s: number) {
  return s >= 90 ? 'Outstanding' : s >= 75 ? 'Great' : s >= 60 ? 'Good' : s >= 40 ? 'Getting there' : 'Keep practising';
}

export const clampScore = (v: number) => Math.round(clamp01(v / 100) * 100);
