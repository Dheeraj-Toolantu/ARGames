import { describe, expect, it } from 'vitest';
import { emptyControl, newKite, stepKite, FUEL } from '../src/game/physics';
import { duelTick, newFighter, sawRate } from '../src/game/duel';

const stats = { agility: 0.5, lift: 0.5, stability: 0.5, stringControl: 0.5 };
const calm = { x: 0, y: 0, kmh: 0 };
const anchor = { x: 0.5, y: -0.06 };
const run = (k: ReturnType<typeof newKite>, c = emptyControl(), n = 60) => {
  for (let i = 0; i < n; i++) stepKite(k, stats, c, calm, anchor, 1 / 60);
};

describe('realistic flight', () => {
  it('turns the nose gradually instead of snapping', () => {
    const k = newKite(anchor);
    const c = emptyControl();
    c.steerX = 1;
    stepKite(k, stats, c, calm, anchor, 1 / 60);
    expect(k.heading).toBeGreaterThan(0);
    expect(k.heading).toBeLessThan(0.2);
    run(k, c, 60);
    expect(k.heading).toBeGreaterThan(1.2);
  });

  it('burns air fuel, faster while pulling', () => {
    const a = newKite(anchor);
    const b = newKite(anchor);
    run(a, emptyControl(), 120);
    const pull = emptyControl();
    pull.boost = true;
    run(b, pull, 120);
    expect(a.fuel).toBeCloseTo(1 - 2 * FUEL.idle, 2);
    expect(b.fuel).toBeLessThan(a.fuel - 0.03);
  });

  it('sinks without air fuel and recovers after refuelling', () => {
    const fuelled = newKite(anchor);
    const empty = newKite(anchor);
    empty.fuel = 0;
    // An empty tank weakens the sail: the kite flies lower in the window.
    run(fuelled, emptyControl(), 300);
    run(empty, emptyControl(), 300);
    expect(empty.y).toBeLessThan(fuelled.y - 0.1);
    const pull = emptyControl();
    pull.boost = true;
    run(empty, pull, 1);
    expect(empty.pulling).toBe(false);
  });

  it('relaunches after a crash with emergency fuel', () => {
    const k = newKite(anchor);
    k.fuel = 0;
    k.crashed = 0.01;
    run(k, emptyControl(), 2);
    expect(k.fuel).toBeGreaterThanOrEqual(FUEL.relaunch - 0.01);
  });

  it('Dheel lets the line out and reels it back in', () => {
    const k = newKite(anchor, 1);
    const c = emptyControl();
    c.dheel = true;
    run(k, c, 60);
    expect(k.slack).toBe(true);
    // The line runs out as the kite draws it, and the slack sail loses its pull.
    expect(k.lineLen).toBeGreaterThan(1.04);
    expect(k.tension).toBeLessThan(0.3);
    run(k, emptyControl(), 120);
    expect(k.lineLen).toBe(1);
  });

  it('Dive is a fast swoop with a cooldown and costs fuel', () => {
    // Point the nose and pull hard: the kite swoops that way, much faster than
    // just steering there.
    const k = newKite(anchor);
    const ref = newKite(anchor);
    run(k, emptyControl(), 180);
    run(ref, emptyControl(), 180);
    const x0 = k.x;
    const c = emptyControl();
    c.dive = true;
    c.steerX = 1;
    const fuel0 = k.fuel;
    const ev = stepKite(k, stats, c, calm, anchor, 1 / 60);
    expect(ev.dived).toBe(true);
    expect(k.fuel).toBeLessThan(fuel0 - FUEL.dive + 0.01);
    expect(stepKite(k, stats, c, calm, anchor, 1 / 60).dived).toBe(false);
    const steer = emptyControl();
    steer.steerX = 1;
    run(k, steer, 16);
    run(ref, steer, 18);
    expect(k.x - x0).toBeGreaterThan(0.08);
    expect(Math.hypot(k.vx, k.vy)).toBeGreaterThan(Math.hypot(ref.vx, ref.vy) * 3);
  });
});

describe('battle moves', () => {
  it('Dheel blocks most saw damage but stops you sawing', () => {
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    const full = sawRate(1.5, a, b);
    b.slack = true;
    expect(sawRate(1.5, a, b)).toBeCloseTo(full * 0.4, 5);
    expect(sawRate(1.5, b, a)).toBe(0);
  });

  it('a diving kite dodges CUT', () => {
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    b.evade = 0.4;
    const r = duelTick(a, b, { crossing: true, aSpeed: 0, bSpeed: 0, aCut: true, bCut: false }, 1 / 60);
    expect(r.aCutLanded).toBe(false);
    expect(b.hp).toBe(100);
  });
});

import { wrapC, WORLD_C, stepRun, ZONE_HALF, ARENA_HALF } from '../src/game/engine';
describe('360° sky', () => {
  it('measures the short way round the circle', () => {
    expect(wrapC(0.5)).toBeCloseTo(0.5);
    expect(wrapC(WORLD_C - 0.5)).toBeCloseTo(-0.5);
    expect(wrapC(-WORLD_C * 3 + 0.25)).toBeCloseTo(0.25);
    expect(Math.abs(wrapC(WORLD_C / 2 + 0.01))).toBeLessThanOrEqual(WORLD_C / 2);
  });
});

describe('running with the string', () => {
  const fly = (runV: number, kiteX = 0.5, n = 60, after = 0) => {
    const anchor = { x: 0.5, y: -0.06 };
    const k = newKite(anchor);
    k.x = kiteX;
    k.y = 0.9;
    k.vx = 0;
    k.vy = 0;
    k.tension = 0.5;
    for (let i = 0; i < n; i++) {
      anchor.x += runV / 60;
      stepKite(k, stats, emptyControl(), calm, anchor, 1 / 60, { speed: 1, sensitivity: 1, runV });
    }
    for (let i = 0; i < after; i++) stepKite(k, stats, emptyControl(), calm, anchor, 1 / 60);
    return k;
  };
  it('the kite follows a flyer who runs sideways', () => {
    // The line drags it after you, and it flies back over your head.
    const still = fly(0, 0.5, 60, 120);
    const left = fly(-0.5, 0.5, 60, 120);
    const right = fly(0.5, 0.5, 60, 120);
    expect(left.x).toBeLessThan(still.x - 0.08);
    expect(right.x).toBeGreaterThan(still.x + 0.08);
  });
  it('running away from the kite tightens the string and speeds it up; running towards it slackens the string', () => {
    // Kite to the right of the flyer: running left = away, right = towards.
    const still = fly(0, 1.2, 40);
    const away = fly(-0.5, 1.2, 40);
    const towards = fly(0.5, 1.2, 40);
    expect(away.tension).toBeGreaterThan(still.tension);
    expect(towards.tension).toBeLessThan(still.tension * 0.5);
    expect(Math.hypot(away.vx, away.vy)).toBeGreaterThan(Math.hypot(still.vx, still.vy));
  });
});

describe('flyer zone and arena', () => {
  it('a flyer never moves unless a run button is held', () => {
    let s = { a: -0.26, v: 0 };
    for (let i = 0; i < 300; i++) s = stepRun(s.a, s.v, 0, -0.26, 1 / 60);
    expect(s.a).toBe(-0.26);
    expect(s.v).toBe(0);
  });

  it('holding run moves the flyer, letting go stops them', () => {
    let s = { a: 0, v: 0 };
    for (let i = 0; i < 20; i++) s = stepRun(s.a, s.v, 1, 0, 1 / 60);
    expect(s.a).toBeGreaterThan(0.03);
    for (let i = 0; i < 60; i++) s = stepRun(s.a, s.v, 0, 0, 1 / 60);
    const at = s.a;
    for (let i = 0; i < 60; i++) s = stepRun(s.a, s.v, 0, 0, 1 / 60);
    expect(s.a).toBe(at);
  });

  it('running never leaves the zone, either way', () => {
    let s = { a: 0.1, v: 0 };
    for (let i = 0; i < 600; i++) s = stepRun(s.a, s.v, 1, 0.1, 1 / 60);
    expect(s.a).toBeCloseTo(0.1 + ZONE_HALF, 6);
    for (let i = 0; i < 600; i++) s = stepRun(s.a, s.v, -1, 0.1, 1 / 60);
    expect(s.a).toBeCloseTo(0.1 - ZONE_HALF, 6);
  });

  it('with the 360° sky off, kites stay inside the arena walls', () => {
    const k = newKite({ x: 0, y: 0 }, 1.15);
    k.x = ARENA_HALF - 0.01;
    k.vx = 3;
    const c = emptyControl();
    for (let i = 0; i < 30; i++) stepKite(k, stats, c, { x: 0.3, y: 0, kmh: 10 }, { x: ARENA_HALF - 0.3, y: -0.06 }, 1 / 60, { speed: 1, sensitivity: 1 }, { ground: -0.1, ceiling: 1.2, left: -ARENA_HALF, right: ARENA_HALF });
    expect(k.x).toBeLessThanOrEqual(ARENA_HALF);
  });
});
