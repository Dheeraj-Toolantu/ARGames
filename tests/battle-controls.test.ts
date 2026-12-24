import { describe, expect, it } from 'vitest';
import { emptyControl, farScale, newKite, skyFill, stepKite, GROUND_Y, LINE_BATTLE, LINE_MAX, LINE_MIN, type Control } from '../src/game/physics';
import { KITES } from '../src/data';

const kite = KITES[0];
const anchor = { x: 0, y: -0.06 };
const wind = { x: 0.08, y: 0, kmh: 12 };
const DT = 1 / 60;

function fly(seconds: number, ctl: (t: number) => Partial<Control>, k = newKite(anchor, LINE_BATTLE)) {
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
    const k0 = newKite(anchor, LINE_BATTLE);
    fly(12, () => ({}), k0);
    const x0 = k0.x;
    // As in the simulator, a held turn leans the kite over (it doesn't spin round)
    // and it drifts that way while you hold it.
    const { k, path } = fly(1.3, () => ({ turn: 1, boost: true }), k0);
    expect(path[path.length - 1].h).toBeGreaterThan(0.6); // nose now points right
    expect(path[path.length - 1].h).toBeLessThan(1.7); // leaning, not looping
    expect(k.x).toBeGreaterThan(x0 + 0.06); // it flew to the right (slower out at 80 m)
  });

  it('a slack line (release) spins the nose faster than a taut one', () => {
    const a = newKite(anchor, LINE_BATTLE);
    const b = newKite(anchor, LINE_BATTLE);
    fly(12, () => ({}), a);
    fly(12, () => ({}), b);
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
    const k = newKite(anchor, LINE_BATTLE);
    fly(12, () => ({}), k);
    const y0 = k.y;
    // Spin the nose round to point at the ground, then pull.
    fly(1.2, () => ({ turn: 1, dheel: true }), k);
    const { path } = fly(0.8, (t) => ({ boost: t > 0.05 }), k);
    const minY = Math.min(...path.map((p) => p.y));
    expect(minY).toBeLessThan(y0 - 0.15);
    expect(minY).toBeGreaterThanOrEqual(GROUND_Y);
  });

  it('the old stick/target steering still works (bot and hand tracking use it)', () => {
    const k = newKite(anchor, LINE_BATTLE);
    const { k: k2 } = fly(8, () => ({ turn: undefined, target: { x: 0.5, y: 0.7 } }), k);
    expect(k2.x).toBeGreaterThan(0.25);
  });
});

describe('battle kites fly by the simulator\'s aerodynamics', () => {
  const B = { ground: GROUND_Y, ceiling: 0.93 };
  const settle = (k = newKite(anchor, LINE_BATTLE), s = 12, ctl: Partial<Control> = {}) => {
    for (let i = 0; i < s / DT; i++) stepKite(k, kite, { ...emptyControl(), turn: 0, ...ctl }, wind, anchor, DT, { speed: 1, sensitivity: 1 }, B);
    return k;
  };

  it('the line pulls hardest low in the middle of the window (power zone), least near the top', () => {
    const top = settle();
    // Dive into the power zone: nose down, then hold it there with a pull.
    const low = settle(undefined, 9);
    let maxN = 0;
    low.heading = Math.PI;
    for (let i = 0; i < 0.5 / DT; i++) {
      stepKite(low, kite, { ...emptyControl(), turn: 0 }, wind, anchor, DT, { speed: 1, sensitivity: 1 }, B);
      maxN = Math.max(maxN, low.lineN);
    }
    expect(top.y).toBeGreaterThan(0.6);
    expect(maxN).toBeGreaterThan(top.lineN * 2.5);
  });

  it('stronger wind loads the line more', () => {
    const light = newKite(anchor, LINE_BATTLE);
    const strong = newKite(anchor, LINE_BATTLE);
    for (let i = 0; i < 4 / DT; i++) {
      stepKite(light, kite, emptyControl(), { x: 0.05, y: 0, kmh: 6 }, anchor, DT, { speed: 1, sensitivity: 1 }, B);
      stepKite(strong, kite, emptyControl(), { x: 0.6, y: 0, kmh: 28 }, anchor, DT, { speed: 1, sensitivity: 1 }, B);
    }
    expect(strong.lineN).toBeGreaterThan(light.lineN * 2);
  });

  it('pulling in makes extra airflow: the line tightens and the kite speeds up', () => {
    const a = settle();
    const b = settle();
    settle(a, 0.6, {});
    settle(b, 0.6, { boost: true });
    expect(b.lineN).toBeGreaterThan(a.lineN * 1.4);
    expect(b.tension).toBeGreaterThan(0.72);
  });

  it('a slack line luffs the sail: the kite drifts back downwind and sinks', () => {
    const k = settle();
    const z0 = k.z;
    const y0 = k.y;
    settle(k, 1.5, { dheel: true });
    expect(k.z).toBeGreaterThan(z0);
    expect(k.y).toBeLessThan(y0);
    expect(k.tension).toBeLessThan(0.3);
  });
});

describe('the reel: line length and a kite flying far away', () => {
  const B = { ground: GROUND_Y, ceiling: 0.93 };
  const step = (k: ReturnType<typeof newKite>, w = { x: 0.3, y: 0, kmh: 16 }, ctl: Partial<Control> = {}) =>
    stepKite(k, kite, { ...emptyControl(), turn: 0, ...ctl }, w, anchor, DT, { speed: 1, sensitivity: 1 }, B);

  it('a longer line is drawn smaller (further away) and spans a bit more sky', () => {
    expect(farScale(2.4)).toBeLessThan(farScale(1.15) * 0.6);
    expect(farScale(0.7)).toBeGreaterThan(farScale(1.15));
    expect(skyFill(0.7)).toBeLessThan(skyFill(1.15));
    expect(skyFill(LINE_MAX)).toBeLessThanOrEqual(1);
    // Battle kites fight 60 to 100 m out, on an 80 m line.
    expect(Math.round(LINE_MIN * 30)).toBe(60);
    expect(Math.round(LINE_MAX * 30)).toBe(100);
    expect(Math.round(LINE_BATTLE * 30)).toBe(80);
  });

  it('letting line out on the reel runs it out under load: the kite goes far away and keeps flying', () => {
    const k = newKite(anchor, LINE_MIN);
    for (let i = 0; i < 4 / DT; i++) step(k);
    const y0 = k.y;
    const z0 = k.z * (k.uk ?? 0);
    let minY = 9;
    let crashes = 0;
    for (let i = 0; i < 10 / DT; i++) {
      k.baseLen = Math.min(LINE_MAX, k.lineLen + 0.12); // holding + on the reel
      if (step(k).crashed) crashes++;
      minY = Math.min(minY, k.y);
      expect(k.taut).toBeGreaterThan(0.5); // the brake keeps the line tight
    }
    expect(crashes).toBe(0);
    expect(k.lineLen * 30).toBeGreaterThan(60 + 15);
    expect(minY).toBeGreaterThan(y0 - 0.25);
    expect(k.z * (k.uk ?? 0)).toBeGreaterThan(z0 + 10); // metres further downwind
  });

  it('a stronger wind takes line out faster', () => {
    const run = (wx: number) => {
      const k = newKite(anchor, LINE_MIN);
      const w = { x: wx, y: 0, kmh: 0 };
      for (let i = 0; i < 4 / DT; i++) step(k, w);
      for (let i = 0; i < 6 / DT; i++) {
        k.baseLen = Math.min(LINE_MAX, k.lineLen + 0.12);
        step(k, w);
      }
      return k.lineLen;
    };
    expect(run(0.6)).toBeGreaterThan(run(0.05) + 0.3);
  });

  it('winding in shortens the line quickly and brings the kite close', () => {
    const k = newKite(anchor, LINE_BATTLE);
    for (let i = 0; i < 4 / DT; i++) step(k);
    k.baseLen = LINE_MIN;
    for (let i = 0; i < 3 / DT; i++) step(k);
    expect(k.lineLen).toBeLessThan(LINE_MIN + 0.15);
  });

  it('a kite on a long line crosses the sky more slowly than on a short one', () => {
    const cross = (L: number) => {
      const k = newKite(anchor, L);
      for (let i = 0; i < 3 / DT; i++) step(k);
      const x0 = k.x;
      for (let i = 0; i < 1.2 / DT; i++) step(k, undefined, { turn: 1 });
      let s = 0;
      for (let i = 0; i < 1 / DT; i++) {
        const px = k.x;
        const py = k.y;
        step(k);
        s += Math.hypot(k.x - px, k.y - py);
      }
      return s + 0 * x0;
    };
    expect(cross(LINE_MAX)).toBeLessThan(cross(LINE_MIN));
  });
});
