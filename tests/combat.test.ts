import { describe, expect, it } from 'vitest';
import { cleanCutReady, conditionOf, duelTick, newFighter, sawRate, STYLES, tensionPower, tensionZone, type DuelTickInput, type Fighter } from '../src/game/duel';
import { damageHandling, emptyControl, newKite, stepKite, tensionHandling } from '../src/game/physics';
import { Wind } from '../src/game/wind';

const dt = 1 / 60;
const cross = (o: Partial<DuelTickInput> = {}): DuelTickInput => ({ crossing: true, aSpeed: 1, bSpeed: 1, aCut: false, bCut: false, ...o });
/** Run ticks until fn says stop; returns all events seen by a and b. */
function runTicks(a: Fighter, b: Fighter, n: number, inp: (i: number) => DuelTickInput) {
  const aEv: string[] = [];
  const bEv: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = duelTick(a, b, inp(i), dt);
    aEv.push(...r.aEvents);
    bEv.push(...r.bEvents);
  }
  return { aEv, bEv };
}

describe('string tension', () => {
  it('has slack / optimal / tight zones, with the best power in the middle', () => {
    expect(tensionZone(0.1)).toBe('slack');
    expect(tensionZone(0.5)).toBe('optimal');
    expect(tensionZone(0.9)).toBe('tight');
    expect(tensionPower(0.5)).toBeGreaterThan(tensionPower(0.1));
    expect(tensionPower(0.5)).toBeGreaterThan(tensionPower(0.95));
  });
  it('slack = less control, tight = less manoeuvrability', () => {
    expect(tensionHandling(0.05).steer).toBeLessThan(0.6);
    expect(tensionHandling(0.05).turn).toBeGreaterThan(1);
    expect(tensionHandling(0.98).turn).toBeLessThan(0.5);
    expect(tensionHandling(0.5)).toEqual({ turn: 1, steer: 1 });
  });
  it('an optimally tensioned string saws harder', () => {
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    a.tension = 0.5;
    const opt = sawRate(1, a, b);
    a.tension = 0.1;
    expect(sawRate(1, a, b)).toBeLessThan(opt * 0.8);
    a.tension = 0.97;
    expect(sawRate(1, a, b)).toBeLessThan(opt * 0.8);
  });
  it('pulling raises tension and letting line out drops it', () => {
    const k = newKite({ x: 0.5, y: -0.06 });
    const stats = { agility: 0.5, lift: 0.5, stability: 0.5, stringControl: 0.5 };
    const calm = { x: 0, y: 0, kmh: 0 };
    const pull = emptyControl();
    pull.boost = true;
    for (let i = 0; i < 90; i++) stepKite(k, stats, pull, calm, { x: 0.5, y: -0.06 }, dt);
    const pulled = k.tension;
    const dheel = emptyControl();
    dheel.dheel = true;
    for (let i = 0; i < 90; i++) stepKite(k, stats, dheel, calm, { x: 0.5, y: -0.06 }, dt);
    expect(pulled).toBeGreaterThan(0.45);
    expect(k.tension).toBeLessThan(0.3);
  });
});

describe('skill-based fighting', () => {
  it('pulling into a crossing starts a strike that lands after its wind-up', () => {
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    a.pulling = true;
    const { aEv } = runTicks(a, b, 40, () => cross({ aSpeed: 0, bSpeed: 0 }));
    expect(aEv).toContain('strike-start');
    expect(aEv).toContain('strike-hit');
    expect(b.hp).toBeLessThan(95);
  });

  it('a quick turn during the wind-up dodges the strike and opens a counter-cut', () => {
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    a.pulling = true;
    duelTick(a, b, cross({ aSpeed: 0, bSpeed: 0 }), dt);
    expect(a.strike).toBeGreaterThan(0);
    b.evade = 0.32; // quick turn
    const { aEv, bEv } = runTicks(a, b, 30, () => cross({ aSpeed: 0, bSpeed: 0 }));
    expect(aEv).toContain('strike-dodged');
    expect(bEv).toContain('dodged');
    expect(b.hp).toBe(100);
    expect(a.overext).toBeGreaterThan(0);
    expect(b.opening).toBeGreaterThan(0);
    expect(cleanCutReady(b, a, true)).toBe(true);
    const hp = a.hp;
    const r = duelTick(a, b, cross({ aSpeed: 0, bSpeed: 0, bCut: true }), dt);
    expect(r.bCutLanded).toBe(true);
    expect(hp - a.hp).toBeGreaterThan(20);
  });

  it('spamming CUT without an opening does almost nothing', () => {
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    let landed = 0;
    for (let i = 0; i < 300; i++) if (duelTick(a, b, cross({ aSpeed: 0, bSpeed: 0, aCut: true }), dt).aCutLanded) landed++;
    expect(landed).toBe(0);
    expect(100 - b.hp).toBeLessThan(10);
  });

  it('a critical kite can be cut cleanly', () => {
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    b.hp = 20;
    expect(cleanCutReady(a, b, true)).toBe(true);
    expect(cleanCutReady(a, b, false)).toBe(false);
  });

  it('elimination rules: one clean cut wins', () => {
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    a.opening = 1;
    const r = duelTick(a, b, cross({ aSpeed: 0, bSpeed: 0, aCut: true, elim: true }), dt);
    expect(r.winner).toBe('a');
    expect(b.hp).toBe(0);
  });

  it('a wind / height edge saws harder', () => {
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    expect(sawRate(1, a, b, 1.2)).toBeCloseTo(sawRate(1, a, b) * 1.2, 6);
  });
});

describe('fighting styles', () => {
  it('aggressive hits harder and burns more fuel; defensive takes less damage', () => {
    const ag = newFighter(0.5, 'aggressive');
    const tac = newFighter(0.5, 'tactical');
    const def = newFighter(0.5, 'defensive');
    const target = newFighter(0.5);
    expect(sawRate(1, ag, target)).toBeGreaterThan(sawRate(1, tac, target));
    expect(sawRate(1, def, target)).toBeLessThan(sawRate(1, tac, target));
    expect(sawRate(1, tac, def)).toBeLessThan(sawRate(1, tac, target));
    expect(STYLES.aggressive.fuel).toBeGreaterThan(STYLES.tactical.fuel);
    expect(STYLES.tactical.counter).toBeGreaterThan(STYLES.aggressive.counter);
    expect(STYLES.tactical.opening).toBeLessThan(STYLES.defensive.opening);
  });
});

describe('damage and durability', () => {
  it('has four condition stages', () => {
    expect(conditionOf(10)).toBe('normal');
    expect(conditionOf(30)).toBe('unstable');
    expect(conditionOf(60)).toBe('hard');
    expect(conditionOf(80)).toBe('critical');
  });
  it('a more damaged kite handles worse', () => {
    expect(damageHandling(10).wobble).toBe(0);
    expect(damageHandling(30).wobble).toBeGreaterThan(0);
    expect(damageHandling(60).turn).toBeLessThan(1);
    expect(damageHandling(90).steer).toBeLessThan(damageHandling(60).steer);
    expect(damageHandling(90).sink).toBeGreaterThan(0);
  });
  it('100% damage cuts the string', () => {
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    b.hp = 0.01;
    expect(duelTick(a, b, cross({ aSpeed: 2 }), dt).winner).toBe('a');
  });
});

describe('wind strategy', () => {
  const cfg = { base: 0.15, gust: 0.3, turbulence: 0.3 };
  it('gusts are identical for every player with the same seed', () => {
    const w1 = new Wind(cfg, 1234);
    const w2 = new Wind(cfg, 1234);
    expect(w1.gusts.length).toBeGreaterThan(10);
    expect(w1.gusts).toEqual(w2.gusts);
    for (let t = 0; t < 60; t += 0.37) expect(w1.sample(t)).toEqual(w2.sample(t));
    expect(new Wind(cfg, 99).gusts).not.toEqual(w1.gusts);
  });
  it('warns before a gust and then blows harder', () => {
    const w = new Wind(cfg, 7);
    const g = w.gusts[0];
    expect(w.gustSoon(g.at - 0.5)).toBe(g);
    expect(w.gustAt(g.at - 0.5)).toBeNull();
    const mid = w.gustAt(g.at + g.dur / 2);
    expect(mid?.k).toBeCloseTo(1, 3);
    expect(w.sample(g.at + g.dur / 2).gust).toBe(Math.sign(g.x));
  });
  it('strong wind makes the kite faster', () => {
    const stats = { agility: 0.5, lift: 0.5, stability: 0.5, stringControl: 0.5 };
    const anchor = { x: 0.5, y: -0.06 };
    const go = (wx: number) => {
      const k = newKite(anchor);
      const c = emptyControl();
      c.steerX = 1;
      let dist = 0;
      for (let i = 0; i < 40; i++) {
        const x0 = k.x;
        const y0 = k.y;
        stepKite(k, stats, c, { x: wx, y: 0, kmh: 0 }, anchor, dt);
        dist += Math.hypot(k.x - x0, k.y - y0);
      }
      return dist;
    };
    expect(go(0.6)).toBeGreaterThan(go(0));
  });
});
