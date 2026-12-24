import { describe, expect, it } from 'vitest';
import { emptyControl, launchKite, newKite, stepKite, GROUND_Y } from '../src/game/physics';
import { duelTick, newFighter, segmentIntersection } from '../src/game/duel';
import { Wind } from '../src/game/wind';
import { SceneAnalyzer, isSkyAt } from '../src/ar/scene';
import { canCheckIn, distanceM, parseOverpass, CITIES } from '../src/map/zones';
import { defaultSave, isLevelUnlocked, loadSave, starsFor, writeSave } from '../src/storage';

const stats = { agility: 0.5, lift: 0.5, stability: 0.5, stringControl: 0.5 };
const calm = { x: 0, y: 0, kmh: 0 };
const anchor = { x: 0.3, y: -0.06 };

describe('kite physics', () => {
  it('never lets the kite go further than the string length', () => {
    const k = newKite(anchor, 1);
    const c = emptyControl();
    c.target = { x: 5, y: 5 };
    for (let i = 0; i < 600; i++) stepKite(k, stats, c, calm, anchor, 1 / 60);
    expect(Math.hypot(k.x - anchor.x, k.y - anchor.y)).toBeLessThanOrEqual(1.0001);
    expect(k.tension).toBeGreaterThan(0.3);
  });

  it('a fingertip jump (tug) snaps the line in: the kite surges and climbs', () => {
    const k = newKite(anchor);
    const ref = newKite(anchor);
    for (let i = 0; i < 180; i++) {
      stepKite(k, stats, emptyControl(), calm, anchor, 1 / 60);
      stepKite(ref, stats, emptyControl(), calm, anchor, 1 / 60);
    }
    const c = emptyControl();
    c.jump = true;
    const ev = stepKite(k, stats, c, calm, anchor, 1 / 60);
    stepKite(ref, stats, emptyControl(), calm, anchor, 1 / 60);
    expect(ev.jumped).toBe(true);
    for (let i = 0; i < 8; i++) {
      stepKite(k, stats, emptyControl(), calm, anchor, 1 / 60);
      stepKite(ref, stats, emptyControl(), calm, anchor, 1 / 60);
    }
    expect(Math.hypot(k.vx, k.vy)).toBeGreaterThan(Math.hypot(ref.vx, ref.vy) * 2);
    expect(k.y).toBeGreaterThan(ref.y);
    // Cooldown stops jump spam on the next frame.
    const ev2 = stepKite(k, stats, c, calm, anchor, 1 / 60);
    expect(ev2.jumped).toBe(false);
  });

  it('crashes on the ground, is held for launch again, and flies once launched', () => {
    const k = newKite(anchor);
    k.y = GROUND_Y + 0.001;
    k.vy = -3;
    const ev = stepKite(k, stats, emptyControl(), calm, anchor, 1 / 60);
    expect(ev.crashed).toBe(true);
    for (let i = 0; i < 80; i++) stepKite(k, stats, emptyControl(), calm, anchor, 1 / 60);
    // Picked up again by the helper, held for the next launch (like the simulator).
    expect(k.ready).toBe(true);
    expect(launchKite(k)).toBe(true);
    for (let i = 0; i < 240; i++) stepKite(k, stats, emptyControl(), calm, anchor, 1 / 60);
    expect(k.crashed).toBe(0);
    expect(k.y).toBeGreaterThan(0.2);
  });

  it('steers toward the finger target (by turning its nose there)', () => {
    const k = newKite(anchor);
    const c = emptyControl();
    // A point inside the wind window (a real kite can't hover at its very edge).
    c.target = { x: 0.65, y: 0.6 };
    let best = 9;
    for (let i = 0; i < 300; i++) {
      stepKite(k, stats, c, calm, anchor, 1 / 60);
      best = Math.min(best, Math.hypot(k.x - 0.65, k.y - 0.6));
    }
    expect(best).toBeLessThan(0.15);
  });

  it('is deterministic for the same inputs', () => {
    const run = () => {
      const k = newKite(anchor);
      const w = new Wind({ base: 0.2, gust: 0.3, turbulence: 0.5 }, 42);
      const c = emptyControl();
      for (let i = 0; i < 300; i++) {
        c.jump = i % 40 === 0;
        stepKite(k, stats, c, w.sample(i / 60), anchor, 1 / 60);
      }
      return [k.x, k.y];
    };
    expect(run()).toEqual(run());
  });
});

describe('duel rules', () => {
  it('detects crossing strings', () => {
    expect(segmentIntersection({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 0 }, { x: 0, y: 1 })).toEqual({ x: 0.5, y: 0.5 });
    expect(segmentIntersection({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 })).toBeNull();
  });

  it('the faster saw cuts the other string', () => {
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    let winner: string | null = null;
    for (let i = 0; i < 1000 && !winner; i++) winner = duelTick(a, b, { crossing: true, aSpeed: 1.5, bSpeed: 0.3, aCut: false, bCut: false }, 1 / 60).winner;
    expect(winner).toBe('a');
    expect(a.hp).toBeGreaterThan(b.hp);
  });

  it('CUT only lands while crossing, and shields block it', () => {
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    duelTick(a, b, { crossing: false, aSpeed: 0, bSpeed: 0, aCut: true, bCut: false }, 1 / 60);
    expect(b.hp).toBe(100);
    a.cutCooldown = 0;
    b.shield = 2;
    const r = duelTick(a, b, { crossing: true, aSpeed: 0, bSpeed: 0, aCut: true, bCut: false }, 1 / 60);
    expect(r.aCutLanded).toBe(false);
    expect(b.hp).toBe(100);
    a.cutCooldown = 0;
    b.shield = 0;
    // No opening yet: only a weak rushed cut.
    const r2 = duelTick(a, b, { crossing: true, aSpeed: 0, bSpeed: 0, aCut: true, bCut: false }, 1 / 60);
    expect(r2.aCutLanded).toBe(false);
    expect(r2.aEvents).toContain('rushed-cut');
    expect(b.hp).toBeLessThan(100);
    // With an opening: a clean cut.
    a.cutCooldown = 0;
    a.opening = 0.5;
    const hp = b.hp;
    const r3 = duelTick(a, b, { crossing: true, aSpeed: 0, bSpeed: 0, aCut: true, bCut: false }, 1 / 60);
    expect(r3.aCutLanded).toBe(true);
    expect(hp - b.hp).toBeGreaterThan(15);
  });
});

function img(w: number, h: number, fn: (x: number, y: number) => [number, number, number]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      const i = (y * w + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  return { data, width: w, height: h };
}

describe('scene analysis', () => {
  it('finds blue sky above a tree line and ground', () => {
    const frame = img(40, 30, (_x, y) => (y < 15 ? [90, 160, 240] : y < 22 ? [40, 120, 40] : [110, 90, 70]));
    const r = new SceneAnalyzer().analyze(frame);
    expect(r.fractions.sky).toBeGreaterThan(0.4);
    expect(r.fractions.vegetation).toBeGreaterThan(0.15);
    expect(r.confidence).toBeGreaterThan(0.9);
    expect(isSkyAt(r, 0.5, 0.1)).toBe(true);
    expect(isSkyAt(r, 0.5, 0.9)).toBe(false);
  });

  it('reports low confidence indoors (no sky at the top)', () => {
    const frame = img(40, 30, () => [120, 100, 80]);
    const r = new SceneAnalyzer().analyze(frame);
    expect(r.confidence).toBeLessThan(0.2);
  });

  it('does not leak sky into a white wall separated by a dark edge', () => {
    const frame = img(40, 30, (_x, y) => (y < 10 ? [90, 160, 240] : y < 13 ? [30, 30, 30] : [235, 235, 235]));
    const r = new SceneAnalyzer().analyze(frame);
    expect(isSkyAt(r, 0.5, 0.8)).toBe(false);
  });
});

describe('maps & zones', () => {
  it('measures distance', () => {
    const d = distanceM(19.0269, 72.8383, 18.9294, 72.8277);
    expect(d).toBeGreaterThan(10000);
    expect(d).toBeLessThan(12000);
  });

  it('only allows check-in inside the zone with a usable GPS fix', () => {
    const z = CITIES[0].zones[0];
    expect(canCheckIn(z, z.lat, z.lng, 20)).toBe(true);
    expect(canCheckIn(z, z.lat, z.lng, 500)).toBe(false);
    expect(canCheckIn(z, z.lat + 0.02, z.lng, 20)).toBe(false);
  });

  it('parses Overpass parks and skips private ones', () => {
    const zones = parseOverpass(
      {
        elements: [
          { type: 'way', id: 1, center: { lat: 1.001, lon: 1 }, tags: { name: 'Far Park' } },
          { type: 'way', id: 2, center: { lat: 1.0001, lon: 1 }, tags: { name: 'Near Park' } },
          { type: 'way', id: 3, center: { lat: 1, lon: 1 }, tags: { name: 'Club', access: 'private' } },
          { type: 'way', id: 4, center: { lat: 1, lon: 1 }, tags: {} },
        ],
      },
      1,
      1,
    );
    expect(zones.map((z) => z.name)).toEqual(['Near Park', 'Far Park']);
  });
});

describe('save data', () => {
  it('round-trips and merges new default settings', () => {
    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const s = defaultSave();
    s.coins = 123;
    writeSave(s, store);
    const raw = JSON.parse([...mem.values()][0]);
    delete raw.settings.lowPower;
    mem.set([...mem.keys()][0], JSON.stringify(raw));
    const back = loadSave(store);
    expect(back.coins).toBe(123);
    expect(back.settings.lowPower).toBe(false);
  });

  it('gives new players the tutorial but not players who already played', () => {
    const at = (save: object) => loadSave({ getItem: () => JSON.stringify(save) }).tutorial;
    expect(loadSave({ getItem: () => null }).tutorial).toBe('fly');
    expect(at({ name: 'New' })).toBe('fly');
    expect(at({ name: 'Old', xp: 500 })).toBe('done');
    expect(at({ name: 'Old', collection: [{}] })).toBe('done');
    expect(at({ name: 'Mid', xp: 50, tutorial: 'cut' })).toBe('cut');
  });

  it('unlocks levels in order and scores stars', () => {
    const s = defaultSave();
    expect(isLevelUnlocked(s, 1)).toBe(true);
    expect(isLevelUnlocked(s, 2)).toBe(false);
    s.levelStars[1] = 1;
    expect(isLevelUnlocked(s, 2)).toBe(true);
    expect(starsFor('collect', false, 10, 10, 50, 90)).toBe(0);
    expect(starsFor('collect', true, 10, 10, 50, 90)).toBe(3);
  });
});

describe('scene clouds', () => {
  it('treats white clouds inside blue sky as sky (cloud class)', () => {
    const frame = img(40, 30, (x, y) => (y < 15 ? (x > 10 && x < 20 && y > 3 && y < 8 ? [248, 248, 252] : [80, 150, 240]) : [40, 110, 40]));
    const r = new SceneAnalyzer().analyze(frame);
    expect(isSkyAt(r, 15 / 40, 5 / 30)).toBe(true);
    expect(r.fractions.clouds).toBeGreaterThan(0.02);
  });
});
