import { describe, expect, it } from 'vitest';
import { emptyControl, newKite, stepKite, GROUND_Y, type Control } from '../src/game/physics';
import { KITES } from '../src/data';

const kite = KITES[0];
const anchor = { x: 0, y: -0.06 };
const wind = { x: 0.08, y: 0, kmh: 12 };
const DT = 1 / 60;

function fly(seconds: number, ctl: (t: number) => Partial<Control>, k = newKite(anchor, 1.15)) {
  let crashes = 0;
  const path: { x: number; y: number; h: number }[] = [];
  for (let i = 0; i < seconds / DT; i++) {
    const c = { ...emptyControl(), turn: 0, ...ctl(i * DT) };
    if (stepKite(k, kite, c, wind, anchor, DT, { speed: 1, sensitivity: 1 }).crashed) crashes++;
    path.push({ x: k.x, y: k.y, h: k.heading });
  }
  return { k, crashes, path };
}

describe('real-kite battle controls (nose steering)', () => {
  it('with no input the kite stays up and its nose rights itself', () => {
    const { k, crashes } = fly(12, () => ({}));
    expect(crashes).toBe(0);
    expect(k.y).toBeGreaterThan(0.45);
    expect(Math.abs(k.heading)).toBeLessThan(0.6);
  });

  it('holding a side turns the nose that way, and the kite follows it', () => {
    const k0 = newKite(anchor, 1.15);
    fly(3, () => ({}), k0);
    const x0 = k0.x;
    const { k, path } = fly(0.5, () => ({ turn: 1, boost: true }), k0);
    expect(path[path.length - 1].h).toBeGreaterThan(0.6); // nose now points right
    fly(0.8, () => ({ boost: true }), k);
    expect(k.x).toBeGreaterThan(x0 + 0.1); // it flew to the right
  });

  it('a slack line (release) spins the nose faster than a taut one', () => {
    const a = newKite(anchor, 1.15);
    const b = newKite(anchor, 1.15);
    fly(3, () => ({}), a);
    fly(3, () => ({}), b);
    const h0a = a.heading;
    const h0b = b.heading;
    fly(1.2, () => ({ dheel: true }), a);
    fly(1.2, () => ({ boost: true }), b);
    const ra = fly(0.25, () => ({ turn: 1, dheel: true }), a).path;
    const rb = fly(0.25, () => ({ turn: 1, boost: true }), b).path;
    expect(ra[ra.length - 1].h - ra[0].h).toBeGreaterThan(rb[rb.length - 1].h - rb[0].h);
    expect(Number.isFinite(h0a + h0b)).toBe(true);
  });

  it('pointing the nose down and pulling dives fast (and can crash)', () => {
    const k = newKite(anchor, 1.15);
    fly(4, () => ({}), k);
    const y0 = k.y;
    // Spin the nose round to point at the ground, then pull.
    fly(0.7, () => ({ turn: 1, dheel: true }), k);
    const { path } = fly(0.6, (t) => ({ boost: t > 0.05 }), k);
    const minY = Math.min(...path.map((p) => p.y));
    expect(minY).toBeLessThan(y0 - 0.15);
    expect(minY).toBeGreaterThanOrEqual(GROUND_Y);
  });

  it('the old stick/target steering still works (bot and hand tracking use it)', () => {
    const k = newKite(anchor, 1.15);
    const { k: k2 } = fly(3, () => ({ turn: undefined, target: { x: 0.5, y: 0.7 } }), k);
    expect(k2.x).toBeGreaterThan(0.25);
  });
});
