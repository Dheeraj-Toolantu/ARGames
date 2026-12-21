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
    expect(b.fuel).toBeLessThan(a.fuel - 0.15);
  });

  it('sinks without air fuel and recovers after refuelling', () => {
    const fuelled = newKite(anchor);
    const empty = newKite(anchor);
    empty.fuel = 0;
    run(fuelled, emptyControl(), 120);
    run(empty, emptyControl(), 120);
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
    expect(k.lineLen).toBeGreaterThan(1.2);
    run(k, emptyControl(), 120);
    expect(k.lineLen).toBe(1);
  });

  it('Dive is a fast swoop with a cooldown and costs fuel', () => {
    const k = newKite(anchor);
    const c = emptyControl();
    c.dive = true;
    c.steerX = 1;
    const ev = stepKite(k, stats, c, calm, anchor, 1 / 60);
    expect(ev.dived).toBe(true);
    expect(k.vx).toBeGreaterThan(1);
    expect(k.fuel).toBeLessThan(1 - FUEL.dive + 0.01);
    expect(stepKite(k, stats, c, calm, anchor, 1 / 60).dived).toBe(false);
  });
});

describe('battle moves', () => {
  it('Dheel blocks most saw damage but stops you sawing', () => {
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    const full = sawRate(1.5, a, b);
    b.slack = true;
    expect(sawRate(1.5, a, b)).toBeCloseTo(full * 0.35, 5);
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

import { wrapC, WORLD_C } from '../src/game/engine';
describe('360° sky', () => {
  it('measures the short way round the circle', () => {
    expect(wrapC(0.5)).toBeCloseTo(0.5);
    expect(wrapC(WORLD_C - 0.5)).toBeCloseTo(-0.5);
    expect(wrapC(-WORLD_C * 3 + 0.25)).toBeCloseTo(0.25);
    expect(Math.abs(wrapC(WORLD_C / 2 + 0.01))).toBeLessThanOrEqual(WORLD_C / 2);
  });
});
