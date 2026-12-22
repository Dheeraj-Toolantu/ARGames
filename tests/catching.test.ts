import { describe, expect, it } from 'vitest';
import { SPAWN_WINDOW_MS, wildKitesNear } from '../src/world/spawns';
import { speciesById, SPECIES } from '../src/world/species';
import { hookTouches, newReel, reelParams, segDist, stepReel } from '../src/world/hooking';
import { SpawnWatch, bearingName, FRESH_MS } from '../src/world/alerts';
import { catchDocId, catchExpiry, cellKey, windowOf } from '../src/net/catches';
import { cellsFor } from '../src/net/nearby';
import { makeRng } from '../src/game/rng';

const here = { lat: 19.0269, lng: 72.8383 };
const START = 1_800_000_000_000;

describe('spawn alerts', () => {
  it('alert once per kite as kites pop up, not for old ones on opening', () => {
    const watch = new SpawnWatch();
    const at = (min: number) => START + min * 60_000;
    // Opening the app 4 minutes into the window: only kites from the last 90 s alert.
    const first = watch.update(wildKitesNear(here, at(4), 5), at(4));
    for (const w of first) expect(at(4) - w.appears!).toBeLessThanOrEqual(FRESH_MS);
    let alerted = first.length;
    for (let m = 4.1; m <= 6; m += 0.1) alerted += watch.update(wildKitesNear(here, at(m), 5), at(m)).length;
    expect(alerted).toBeGreaterThan(0);
    // Nothing alerts twice.
    expect(watch.update(wildKitesNear(here, at(6), 5), at(6))).toEqual([]);
  });
  it('two players at the same spot get the same alerts', () => {
    const a = new SpawnWatch();
    const b = new SpawnWatch();
    const t = START + 2 * 60_000;
    a.update(wildKitesNear(here, t, 5), t);
    b.update(wildKitesNear(here, t, 5), t);
    const t2 = t + 40_000;
    expect(a.update(wildKitesNear(here, t2, 5), t2).map((w) => w.id)).toEqual(b.update(wildKitesNear(here, t2, 5), t2).map((w) => w.id));
  });
  it('names the direction', () => {
    expect(bearingName(here, { lat: here.lat + 0.001, lng: here.lng })).toBe('N');
    expect(bearingName(here, { lat: here.lat, lng: here.lng - 0.001 })).toBe('W');
  });
});

describe('shared catches', () => {
  it('turn wild ids into Firestore ids and back', () => {
    const w = wildKitesNear(here, START + 6 * 60_000, 5)[0];
    const id = catchDocId(w.id)!;
    expect(id).toMatch(/^w_-?\d+_-?\d+_-?\d+_\d+$/);
    expect(id.replace(/_/g, ':')).toBe(w.id);
    expect(windowOf(w.id)).toBe(Math.floor((START + 6 * 60_000) / SPAWN_WINDOW_MS));
    expect(catchDocId('tutorial')).toBeNull();
    expect(catchDocId('w:1:2:3:x')).toBeNull();
  });
  it('a kite is filed under one of the cells every nearby player watches', () => {
    for (const w of wildKitesNear(here, START + 6 * 60_000, 5, 300)) expect(cellsFor(here.lat, here.lng)).toContain(cellKey(w.lat, w.lng));
  });
  it('the record lasts past the spawn but not long', () => {
    const w = wildKitesNear(here, START + 6 * 60_000, 5)[0];
    const exp = catchExpiry(windowOf(w.id));
    expect(exp).toBeGreaterThan(w.expires);
    expect(exp - w.expires).toBeLessThan(15 * 60_000);
  });
});

describe('hook catching', () => {
  it('the hook catches on the trailing string', () => {
    const line = [{ x: 0, y: 0 }, { x: 0, y: 0.3 }];
    expect(segDist({ x: 0.02, y: 0.15 }, line[0], line[1])).toBeCloseTo(0.02);
    expect(hookTouches({ x: 0.02, y: 0.15 }, line, 0.03)).toBe(true);
    expect(hookTouches({ x: 0.1, y: 0.15 }, line, 0.03)).toBe(false);
  });
  const play = (speciesId: string, level: number, hook: 'hook' | 'gold', strategy: 'smart' | 'always') => {
    const p = reelParams(speciesById(speciesId), level, hook);
    const rng = makeRng(7);
    const st = newReel(p, rng);
    for (let t = 0; t < 60; t += 1 / 60) {
      const pulling = strategy === 'always' || st.yank <= 0;
      const out = stepReel(st, p, pulling, 1 / 60, rng);
      if (out !== 'reeling') return { out, t };
    }
    return { out: 'timeout', t: 60 };
  };
  it('easing off during yanks lands the kite; pulling through them snaps the line', () => {
    const common = SPECIES.find((s) => s.rarity === 'common')!.id;
    const rare = SPECIES.find((s) => s.rarity === 'epic' || s.rarity === 'legendary')!.id;
    expect(play(common, 5, 'hook', 'smart').out).toBe('caught');
    expect(play(rare, 30, 'hook', 'always').out).toBe('snapped');
  });
  it('rare, high-level kites take longer; a gold hook helps', () => {
    const common = SPECIES.find((s) => s.rarity === 'common')!;
    const rare = SPECIES.find((s) => s.rarity === 'legendary')!;
    const pc = reelParams(common, 5, 'hook');
    const pr = reelParams(rare, 30, 'hook');
    expect(pr.rate).toBeLessThan(pc.rate);
    expect(pr.every).toBeLessThan(pc.every);
    const pg = reelParams(rare, 30, 'gold');
    expect(pg.rate).toBeGreaterThan(pr.rate);
    expect(pg.gain).toBeLessThan(pr.gain);
    const a = play(rare.id, 30, 'hook', 'smart');
    const b = play(rare.id, 30, 'gold', 'smart');
    expect(b.out).toBe('caught');
    if (a.out === 'caught') expect(b.t).toBeLessThan(a.t);
  });
  it('letting go loses progress', () => {
    const p = reelParams(SPECIES[0], 5, 'hook');
    const rng = makeRng(1);
    const st = newReel(p, rng);
    st.next = 99;
    for (let i = 0; i < 60; i++) stepReel(st, p, true, 1 / 60, rng);
    const got = st.progress;
    for (let i = 0; i < 120; i++) stepReel(st, p, false, 1 / 60, rng);
    expect(st.progress).toBeLessThan(got);
  });
});
