import { describe, expect, it } from 'vitest';
import { emptyControl, holdForLaunch, launchKite, newKite, stepKite, GROUND_Y, LAUNCH_H, LINE_BATTLE, LINE_MIN, type Control } from '../src/game/physics';
import { KITES } from '../src/data';

const kite = KITES[0];
const anchor = { x: 0, y: -0.06 };
const DT = 1 / 60;
const B = { ground: GROUND_Y, ceiling: 0.93 };

function launchIn(w: { x: number; y: number; kmh: number }, s: number, ctl: (t: number) => Partial<Control> = () => ({})) {
  const k = newKite(anchor, LINE_BATTLE);
  holdForLaunch(k, anchor, B);
  for (let i = 0; i < 30; i++) stepKite(k, kite, { ...emptyControl(), turn: 0 }, w, anchor, DT, { speed: 1, sensitivity: 1 }, B);
  const y0 = k.y;
  expect(launchKite(k)).toBe(true);
  let crashes = 0;
  let maxY = -1;
  for (let i = 0; i < s / DT; i++) {
    if (stepKite(k, kite, { ...emptyControl(), turn: 0, ...ctl(i * DT) }, w, anchor, DT, { speed: 1, sensitivity: 1 }, B).crashed) crashes++;
    maxY = Math.max(maxY, k.y);
  }
  return { k, y0, crashes, maxY };
}

describe('battle launch, like the simulator', () => {
  it('a held kite waits low over the ground, counts as down and does not fall', () => {
    const k = newKite(anchor, LINE_BATTLE);
    holdForLaunch(k, anchor, B);
    for (let i = 0; i < 120; i++) stepKite(k, kite, { ...emptyControl(), boost: true, turn: 1 }, { x: 0.1, y: 0, kmh: 12 }, anchor, DT, { speed: 1, sensitivity: 1 }, B);
    expect(k.ready).toBe(true);
    expect(k.crashed).toBeGreaterThan(0);
    expect(k.y).toBeGreaterThan(GROUND_Y);
    expect(k.y).toBeLessThan(GROUND_Y + LAUNCH_H + 0.05);
  });

  for (const [name, w] of [['light', { x: 0.05, y: 0, kmh: 6 }], ['moderate', { x: 0.12, y: 0, kmh: 14 }], ['strong', { x: 0.5, y: 0, kmh: 26 }]] as const) {
    it(`launched in ${name} wind, the wind lifts it up into the sky`, () => {
      const { k, y0, crashes } = launchIn(w, 6);
      console.log(name, 'launch', y0.toFixed(2), '→', k.y.toFixed(2), 'line', (k.lineLen * 30).toFixed(0), 'm', 'crashes', crashes);
      expect(crashes).toBe(0);
      expect(k.y).toBeGreaterThan(y0 + 0.25);
    });
  }

  it('pulling right after the launch helps it climb faster', () => {
    const w = { x: 0.05, y: 0, kmh: 6 };
    const a = launchIn(w, 1.2);
    const b = launchIn(w, 1.2, (t) => ({ boost: t < 1 }));
    expect(b.k.y).toBeGreaterThan(a.k.y);
  });

  it('after a launch the line runs out to fighting length (60 m) and on to the reel', () => {
    const { k, crashes } = launchIn({ x: 0.12, y: 0, kmh: 14 }, 25);
    expect(crashes).toBe(0);
    expect(k.lineLen).toBeGreaterThan(LINE_MIN);
    expect(k.lineLen * 30).toBeGreaterThan(75);
  });

  it('a crashed kite is picked up again for the next launch', () => {
    const k = newKite(anchor, LINE_BATTLE);
    k.y = GROUND_Y + 0.001;
    k.vy = -1;
    stepKite(k, kite, emptyControl(), { x: 0.1, y: 0, kmh: 12 }, anchor, DT, { speed: 1, sensitivity: 1 }, B);
    for (let i = 0; i < 90; i++) stepKite(k, kite, emptyControl(), { x: 0.1, y: 0, kmh: 12 }, anchor, DT, { speed: 1, sensitivity: 1 }, B);
    expect(k.ready).toBe(true);
  });
});
