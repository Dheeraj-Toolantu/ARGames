import { makeRng } from '../game/rng';
import { distanceM } from '../map/zones';
import { RARITY_WEIGHT, SPECIES, type Species } from './species';

/**
 * Deterministic world: everyone standing in the same place at the same time
 * sees the same wild kites, stops and arenas, without needing a server.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

export interface WildKite extends LatLng {
  id: string;
  species: Species;
  level: number;
  /** Epoch ms when it flies away. */
  expires: number;
  /** Epoch ms when it first appears (kites pop up through each window). */
  appears?: number;
}

export interface Place extends LatLng {
  id: string;
  name: string;
  kind: 'stop' | 'arena';
  /** True if it comes from a real OpenStreetMap feature. */
  osm: boolean;
}

export const SPAWN_CELL_M = 70;
export const SPAWN_WINDOW_MS = 10 * 60 * 1000;
export const SPAWN_CHANCE = 0.22;
/** Kites appear spread over the first part of each window. */
export const APPEAR_SPREAD = 0.45;
/** How close you must be to tap a kite, stop or arena. */
export const INTERACT_M = 70;

function hash(...parts: number[]): number {
  let h = 2166136261 >>> 0;
  for (const p of parts) {
    h ^= p | 0;
    h = Math.imul(h, 16777619) >>> 0;
    h ^= (p * 1e3) | 0;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

const mPerDegLat = 111320;
const mPerDegLng = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180);

/** Grid cell of a point; cells are ~cellM metres square (fixed per latitude band). */
export function cellOf(p: LatLng, cellM: number): { cx: number; cy: number } {
  const band = Math.round(p.lat); // keeps lng cell width stable within a band
  return { cx: Math.floor((p.lng * mPerDegLng(band)) / cellM), cy: Math.floor((p.lat * mPerDegLat) / cellM) };
}

function cellCenter(cx: number, cy: number, cellM: number, band: number): LatLng {
  return { lat: ((cy + 0.5) * cellM) / mPerDegLat, lng: ((cx + 0.5) * cellM) / mPerDegLng(band) };
}

export function pickSpecies(r: number): Species {
  const total = SPECIES.reduce((a, s) => a + RARITY_WEIGHT[s.rarity], 0);
  let x = r * total;
  for (const s of SPECIES) {
    x -= RARITY_WEIGHT[s.rarity];
    if (x <= 0) return s;
  }
  return SPECIES[0];
}

/** Wild kites within radiusM of a point at time `now`. */
export function wildKitesNear(p: LatLng, now: number, trainerLevel: number, radiusM = 300): WildKite[] {
  const win = Math.floor(now / SPAWN_WINDOW_MS);
  const band = Math.round(p.lat);
  const { cx, cy } = cellOf(p, SPAWN_CELL_M);
  const span = Math.ceil(radiusM / SPAWN_CELL_M);
  const out: WildKite[] = [];
  for (let dx = -span; dx <= span; dx++) {
    for (let dy = -span; dy <= span; dy++) {
      const r = makeRng(hash(cx + dx, cy + dy, win, band));
      if (r() > SPAWN_CHANCE) continue;
      const c = cellCenter(cx + dx, cy + dy, SPAWN_CELL_M, band);
      const pos = {
        lat: c.lat + ((r() - 0.5) * SPAWN_CELL_M * 0.8) / mPerDegLat,
        lng: c.lng + ((r() - 0.5) * SPAWN_CELL_M * 0.8) / mPerDegLng(band),
      };
      if (distanceM(p.lat, p.lng, pos.lat, pos.lng) > radiusM) continue;
      const species = pickSpecies(r());
      const cap = Math.min(35, 5 + trainerLevel * 2);
      const level = 1 + Math.floor(r() * cap);
      // Stagger lifetimes so kites don't all vanish at once.
      const expires = (win + 1) * SPAWN_WINDOW_MS - Math.floor(r() * 3 * 60 * 1000);
      if (expires <= now) continue;
      // Kites pop up at different moments through the window (drawn last, so the
      // rest of the spawn stays the same), which is what makes the alerts fire.
      const appears = win * SPAWN_WINDOW_MS + Math.floor(r() * SPAWN_WINDOW_MS * APPEAR_SPREAD);
      if (appears > now) continue;
      out.push({ id: `w:${band}:${cx + dx}:${cy + dy}:${win}`, species, level, expires, appears, ...pos });
    }
  }
  return out;
}

/**
 * Fallback stops and arenas when OpenStreetMap data can't be loaded: one
 * stop per ~250 m cell and one arena per ~900 m cell, at stable spots.
 */
export function virtualPlacesNear(p: LatLng, radiusM = 700): Place[] {
  const out: Place[] = [];
  const band = Math.round(p.lat);
  for (const [kind, cellM, chance] of [
    ['stop', 250, 0.85],
    ['arena', 900, 0.9],
  ] as const) {
    const { cx, cy } = cellOf(p, cellM);
    const span = Math.ceil(radiusM / cellM) + 1;
    for (let dx = -span; dx <= span; dx++) {
      for (let dy = -span; dy <= span; dy++) {
        const r = makeRng(hash(cx + dx, cy + dy, kind === 'stop' ? 11 : 29, band));
        if (r() > chance) continue;
        const c = cellCenter(cx + dx, cy + dy, cellM, band);
        const pos = {
          lat: c.lat + ((r() - 0.5) * cellM * 0.6) / mPerDegLat,
          lng: c.lng + ((r() - 0.5) * cellM * 0.6) / mPerDegLng(band),
        };
        if (distanceM(p.lat, p.lng, pos.lat, pos.lng) > radiusM) continue;
        const n = Math.floor(r() * 1000);
        out.push({ id: `v${kind}:${band}:${cx + dx}:${cy + dy}`, name: kind === 'stop' ? `Kite Stop #${n}` : `Sky Arena #${n}`, kind, osm: false, ...pos });
      }
    }
  }
  return out;
}

interface OsmEl {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

/**
 * Real places from OpenStreetMap: named parks become Sky Arenas (the biggest
 * open spaces), public landmarks such as artworks, fountains, monuments and
 * viewpoints become Kite Stops.
 */
export function parsePlaces(json: { elements?: OsmEl[] }, near: LatLng, maxStops = 25, maxArenas = 4): Place[] {
  const stops: Place[] = [];
  const arenas: Place[] = [];
  const seen = new Set<string>();
  for (const el of json.elements ?? []) {
    const c = el.center ?? (el.lat != null && el.lon != null ? { lat: el.lat, lon: el.lon } : null);
    const t = el.tags ?? {};
    if (!c || !t.name || t.access === 'private' || t.access === 'no') continue;
    const key = `${t.name}@${c.lat.toFixed(4)},${c.lon.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const place = { id: `osm:${el.type}/${el.id}`, name: t.name, lat: c.lat, lng: c.lon, osm: true };
    if (t.leisure === 'park') arenas.push({ ...place, kind: 'arena' });
    else stops.push({ ...place, kind: 'stop' });
  }
  const byDist = (a: Place, b: Place) => distanceM(near.lat, near.lng, a.lat, a.lng) - distanceM(near.lat, near.lng, b.lat, b.lng);
  stops.sort(byDist);
  arenas.sort(byDist);
  // Parks beyond the arena limit still make good stops.
  const extra = arenas.slice(maxArenas).map((a) => ({ ...a, kind: 'stop' as const }));
  return [...arenas.slice(0, maxArenas), ...stops.slice(0, maxStops), ...extra.slice(0, Math.max(0, maxStops - stops.length))];
}

export function overpassPlacesQuery(p: LatLng, radiusM = 800): string {
  const a = `(around:${radiusM},${p.lat},${p.lng})`;
  return `[out:json][timeout:20];(
    way["leisure"="park"]["name"]${a};relation["leisure"="park"]["name"]${a};
    node["tourism"~"^(artwork|viewpoint|attraction)$"]["name"]${a};
    node["historic"~"^(monument|memorial)$"]["name"]${a};
    node["amenity"="fountain"]["name"]${a};
  );out center 80;`;
}

// ---------------------------------------------------------------- catching

export type ThrowQuality = 'none' | 'nice' | 'great' | 'excellent';

export const HOOKS = {
  hook: { name: 'Hook', mult: 1, icon: '🪝' },
  silver: { name: 'Silver Hook', mult: 1.5, icon: '⚪' },
  gold: { name: 'Golden Hook', mult: 2, icon: '🟡' },
} as const;
export type HookType = keyof typeof HOOKS;

/** Ring size at the moment of a hit (1 = biggest, 0 = smallest) → quality. */
export function throwQuality(ring: number, insideRing: boolean): ThrowQuality {
  if (!insideRing) return 'none';
  if (ring < 0.35) return 'excellent';
  if (ring < 0.65) return 'great';
  return 'nice';
}

const QUALITY_MULT: Record<ThrowQuality, number> = { none: 1, nice: 1.15, great: 1.5, excellent: 1.9 };

/** Probability that a hit catches the kite. Higher-level kites are harder. */
export function catchChance(s: Species, level: number, hook: HookType, q: ThrowQuality, curve: boolean): number {
  const levelPenalty = 1 - Math.min(0.5, (level - 1) * 0.012);
  const base = Math.min(0.95, s.catchRate * levelPenalty);
  const mult = HOOKS[hook].mult * QUALITY_MULT[q] * (curve ? 1.4 : 1);
  return Math.min(0.99, 1 - Math.pow(1 - base, mult));
}
