import { describe, expect, it } from 'vitest';
import { APPEAR_SPREAD, SPAWN_WINDOW_MS, catchChance, parsePlaces, pickSpecies, throwQuality, virtualPlacesNear, wildKitesNear } from '../src/world/spawns';
import { SPECIES, kiteStats, skyPower, speciesById } from '../src/world/species';
import { distanceM } from '../src/map/zones';

const shivaji = { lat: 19.0269, lng: 72.8383 };
// 6 minutes into a spawn window: by then every kite of the window has appeared.
const T = 1_800_000_000_000 + 6 * 60 * 1000;

describe('wild kite spawns', () => {
  it('are deterministic for the same place and time', () => {
    const a = wildKitesNear(shivaji, T, 5);
    const b = wildKitesNear(shivaji, T + 1000, 5);
    expect(a.map((w) => w.id)).toEqual(b.map((w) => w.id));
    expect(a.length).toBeGreaterThan(3);
  });

  it('stay within the radius and have not expired', () => {
    for (const w of wildKitesNear(shivaji, T, 5, 300)) {
      expect(distanceM(shivaji.lat, shivaji.lng, w.lat, w.lng)).toBeLessThanOrEqual(300);
      expect(w.expires).toBeGreaterThan(T);
      expect(w.level).toBeGreaterThanOrEqual(1);
    }
  });

  it('rotate to new kites in the next time window', () => {
    const a = new Set(wildKitesNear(shivaji, T, 5).map((w) => w.id));
    const b = wildKitesNear(shivaji, T + SPAWN_WINDOW_MS, 5).map((w) => w.id);
    expect(b.some((id) => !a.has(id))).toBe(true);
  });

  it('pop up one by one through the window, and stay put once they appear', () => {
    const start = 1_800_000_000_000;
    const counts = [0, 0.1, 0.2, 0.3, APPEAR_SPREAD].map((f) => wildKitesNear(shivaji, start + f * SPAWN_WINDOW_MS + 1, 5).length);
    for (let i = 1; i < counts.length; i++) expect(counts[i]).toBeGreaterThanOrEqual(counts[i - 1]);
    expect(counts[counts.length - 1]).toBeGreaterThan(counts[0] + 2);
    const early = wildKitesNear(shivaji, start + 0.2 * SPAWN_WINDOW_MS, 5);
    const later = new Map(wildKitesNear(shivaji, start + 0.4 * SPAWN_WINDOW_MS, 5).map((w) => [w.id, w]));
    for (const w of early) {
      expect(w.appears).toBeLessThanOrEqual(start + 0.2 * SPAWN_WINDOW_MS);
      expect(later.get(w.id)?.species.id).toBe(w.species.id);
    }
  });

  it('a nearby player sees the same kites in the overlap', () => {
    const near = { lat: shivaji.lat + 0.0005, lng: shivaji.lng };
    const a = new Map(wildKitesNear(shivaji, T, 5).map((w) => [w.id, w]));
    const shared = wildKitesNear(near, T, 5).filter((w) => a.has(w.id));
    expect(shared.length).toBeGreaterThan(0);
    for (const w of shared) expect(a.get(w.id)!.species.id).toBe(w.species.id);
  });

  it('legendaries are rare, commons common', () => {
    const counts: Record<string, number> = {};
    for (let i = 0; i < 10000; i++) {
      const r = pickSpecies(i / 10000).rarity;
      counts[r] = (counts[r] ?? 0) + 1;
    }
    expect(counts.common).toBeGreaterThan(5000);
    expect(counts.legendary ?? 0).toBeLessThan(100);
  });
});

describe('places', () => {
  it('virtual stops and arenas exist everywhere', () => {
    const p = virtualPlacesNear(shivaji);
    expect(p.some((x) => x.kind === 'stop')).toBe(true);
    expect(p.some((x) => x.kind === 'arena')).toBe(true);
    expect(virtualPlacesNear(shivaji).map((x) => x.id)).toEqual(p.map((x) => x.id));
  });

  it('turns OSM parks into arenas and landmarks into stops', () => {
    const places = parsePlaces(
      {
        elements: [
          { type: 'way', id: 1, center: { lat: 19.027, lon: 72.838 }, tags: { name: 'Shivaji Park', leisure: 'park' } },
          { type: 'node', id: 2, lat: 19.026, lon: 72.837, tags: { name: 'Statue', historic: 'monument' } },
          { type: 'node', id: 3, lat: 19.026, lon: 72.837, tags: { name: 'Private Club', leisure: 'park', access: 'private' } },
        ],
      },
      shivaji,
    );
    expect(places.find((p) => p.name === 'Shivaji Park')?.kind).toBe('arena');
    expect(places.find((p) => p.name === 'Statue')?.kind).toBe('stop');
    expect(places.some((p) => p.name === 'Private Club')).toBe(false);
  });
});

describe('catching', () => {
  it('better hooks, rings and curves raise the chance', () => {
    const sp = speciesById('tiger');
    const base = catchChance(sp, 10, 'hook', 'none', false);
    expect(catchChance(sp, 10, 'gold', 'none', false)).toBeGreaterThan(base);
    expect(catchChance(sp, 10, 'hook', 'excellent', false)).toBeGreaterThan(catchChance(sp, 10, 'hook', 'nice', false));
    expect(catchChance(sp, 10, 'hook', 'none', true)).toBeGreaterThan(base);
    expect(catchChance(sp, 30, 'hook', 'none', false)).toBeLessThan(base);
  });

  it('chance stays a probability', () => {
    for (const sp of SPECIES) {
      const c = catchChance(sp, 1, 'gold', 'excellent', true);
      expect(c).toBeGreaterThan(0);
      expect(c).toBeLessThan(1);
    }
  });

  it('ring quality thresholds', () => {
    expect(throwQuality(0.2, true)).toBe('excellent');
    expect(throwQuality(0.5, true)).toBe('great');
    expect(throwQuality(0.9, true)).toBe('nice');
    expect(throwQuality(0.2, false)).toBe('none');
  });

  it('power grows with level and stats stay below 1', () => {
    const sp = speciesById('makar');
    expect(skyPower(sp, 20)).toBeGreaterThan(skyPower(sp, 5));
    const st = kiteStats(sp, 40);
    for (const v of Object.values(st)) expect(v).toBeLessThan(1);
  });
});
