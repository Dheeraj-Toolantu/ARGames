import type { KiteDef } from '../data';

/** Wild kite species found on the Sky Map. All original designs. */

export type Rarity = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';

export interface Species {
  id: string;
  name: string;
  rarity: Rarity;
  colors: [string, string, string, string];
  tail: string;
  /** Base stats 0..1 before level scaling. */
  agility: number;
  lift: number;
  stability: number;
  stringControl: number;
  /** Chance a single perfect-neutral throw catches it (0..1). */
  catchRate: number;
  /** Chance it flies away after breaking free. */
  fleeRate: number;
  blurb: string;
}

export const RARITY_WEIGHT: Record<Rarity, number> = { common: 60, uncommon: 25, rare: 11, epic: 3.5, legendary: 0.5 };
export const RARITY_COLOR: Record<Rarity, string> = { common: '#9ca3af', uncommon: '#22c55e', rare: '#3b82f6', epic: '#a855f7', legendary: '#f59e0b' };

export const SPECIES: Species[] = [
  { id: 'patang', name: 'Patang', rarity: 'common', colors: ['#ff3b3b', '#ffd400', '#2ecc71', '#2f80ff'], tail: '#ff3bd4', agility: 0.45, lift: 0.5, stability: 0.55, stringControl: 0.4, catchRate: 0.5, fleeRate: 0.1, blurb: 'The everyday rainbow kite of every rooftop and park.' },
  { id: 'chaand', name: 'Chaand-Tara', rarity: 'common', colors: ['#1e3a8a', '#fde047', '#1e3a8a', '#fde047'], tail: '#fef08a', agility: 0.4, lift: 0.55, stability: 0.6, stringControl: 0.4, catchRate: 0.5, fleeRate: 0.1, blurb: 'Moon and star. Loves calm evening breezes.' },
  { id: 'guddi', name: 'Guddi Sparrow', rarity: 'common', colors: ['#a16207', '#fbbf24', '#a16207', '#78350f'], tail: '#fcd34d', agility: 0.55, lift: 0.4, stability: 0.45, stringControl: 0.35, catchRate: 0.55, fleeRate: 0.12, blurb: 'Small, quick and a little shy.' },
  { id: 'tukkal', name: 'Tukkal', rarity: 'common', colors: ['#16a34a', '#ffffff', '#ea580c', '#ffffff'], tail: '#f97316', agility: 0.5, lift: 0.45, stability: 0.5, stringControl: 0.45, catchRate: 0.48, fleeRate: 0.1, blurb: 'A sturdy fighter with a long tail.' },
  { id: 'dart', name: 'Rocket Dart', rarity: 'uncommon', colors: ['#dc2626', '#f8fafc', '#dc2626', '#0f172a'], tail: '#ef4444', agility: 0.75, lift: 0.45, stability: 0.4, stringControl: 0.55, catchRate: 0.35, fleeRate: 0.15, blurb: 'Darts sideways the moment you aim.' },
  { id: 'lotus', name: 'Lotus Glider', rarity: 'uncommon', colors: ['#ec4899', '#f9a8d4', '#ec4899', '#be185d'], tail: '#fbcfe8', agility: 0.45, lift: 0.75, stability: 0.65, stringControl: 0.45, catchRate: 0.35, fleeRate: 0.12, blurb: 'Floats high above park lakes.' },
  { id: 'peacock', name: 'Mor Peacock', rarity: 'rare', colors: ['#0e7490', '#16a34a', '#1d4ed8', '#0f766e'], tail: '#22d3ee', agility: 0.6, lift: 0.7, stability: 0.6, stringControl: 0.6, catchRate: 0.22, fleeRate: 0.2, blurb: 'Fans its tail when the wind picks up.' },
  { id: 'tiger', name: 'Tiger Stripe', rarity: 'rare', colors: ['#f97316', '#111827', '#f97316', '#111827'], tail: '#fb923c', agility: 0.7, lift: 0.55, stability: 0.55, stringControl: 0.7, catchRate: 0.2, fleeRate: 0.2, blurb: 'A fearless duel kite with a razor-sharp (virtual) string.' },
  { id: 'phoenix', name: 'Fire Phoenix', rarity: 'epic', colors: ['#ef4444', '#f59e0b', '#fde047', '#dc2626'], tail: '#f97316', agility: 0.75, lift: 0.8, stability: 0.6, stringControl: 0.75, catchRate: 0.12, fleeRate: 0.25, blurb: 'Seen glowing over festival skies.' },
  { id: 'dragon', name: 'Thunder Dragon', rarity: 'epic', colors: ['#7c3aed', '#0ea5e9', '#7c3aed', '#1e1b4b'], tail: '#38bdf8', agility: 0.8, lift: 0.65, stability: 0.75, stringControl: 0.75, catchRate: 0.1, fleeRate: 0.25, blurb: 'Rides storm gusts that ground other kites.' },
  { id: 'makar', name: 'Golden Makar', rarity: 'legendary', colors: ['#facc15', '#f59e0b', '#fde68a', '#b45309'], tail: '#fef3c7', agility: 0.85, lift: 0.85, stability: 0.85, stringControl: 0.85, catchRate: 0.05, fleeRate: 0.3, blurb: 'A legend of Makar Sankranti. Few have ever caught one.' },
];

export const speciesById = (id: string) => SPECIES.find((s) => s.id === id) ?? SPECIES[0];

import type { CaughtKite } from '../storage';
export type { CaughtKite };

const STAT_KEYS = ['agility', 'lift', 'stability', 'stringControl'] as const;

/** Stats grow a little with level (max 40). */
export function kiteStats(s: Species, level: number) {
  const k = 1 + (Math.min(40, level) - 1) * 0.012;
  const out = {} as Record<(typeof STAT_KEYS)[number], number>;
  for (const key of STAT_KEYS) out[key] = Math.min(0.97, s[key] * k);
  return out;
}

/** "Sky Power": one number that sums a kite up, like a combat rating. */
export function skyPower(s: Species, level: number): number {
  const st = kiteStats(s, level);
  return Math.round((st.agility + st.lift + st.stability + st.stringControl) * (40 + level * 22));
}

/** Turn a caught kite into something the flight engine can fly. */
export function caughtToKiteDef(c: CaughtKite): KiteDef {
  const s = speciesById(c.species);
  return { id: 'c:' + c.uid, name: s.name, colors: s.colors, tail: s.tail, price: 0, ...kiteStats(s, c.level) };
}

export const powerUpCost = (level: number) => 40 + level * 25;
export const MAX_LEVEL = 40;
