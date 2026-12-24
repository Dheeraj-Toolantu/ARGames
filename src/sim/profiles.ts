/**
 * Data-driven kite profiles (Realistic Kite Simulator, BRD §7). Every kite uses
 * the same physics; only these numbers differ. Values are plausible for real
 * kites of each type and tuned in playtests, not measured.
 */
export type KiteShape = 'diamond' | 'fighter' | 'rokkaku' | 'delta' | 'box' | 'parafoil' | 'stunt';

export interface KiteProfile {
  id: string;
  name: string;
  shape: KiteShape;
  feel: string;
  /** kg */
  mass: number;
  /** Reference (sail) area, m² */
  area: number;
  /** Span / height ratio (drawing and handling). */
  aspect: number;
  /** Lift slope k in CL = k·sin(2α) (flat-plate style curve). */
  clK: number;
  /** Drag: CD = cd0 + cdK·sin²α (+ extra past the stall). */
  cd0: number;
  cdK: number;
  /** Critical angle of attack, degrees: past it lift falls and drag rises. */
  stallDeg: number;
  /** Bridle angle, degrees: how far the line attachment tilts the sail into the wind. */
  bridleDeg: number;
  /** How fast it turns at full steering (rad/s at 5 m/s of airflow). */
  turnRate: number;
  /** Self-righting: how strongly the nose returns upward (roll/yaw stability). */
  stability: number;
  /** Seconds the heading takes to answer (rotational inertia). */
  turnLag: number;
  /** Line attachment height below the centre of mass, m (only used for drawing). */
  bridleDrop: number;
  /** Line breaks above this tension, N. */
  maxLoad: number;
  /** Flexible canopy: needs this much airflow (m/s) to inflate fully (0 = rigid). */
  inflateMs: number;
  /** Comfortable wind range, km/h (shown to the player). */
  windKmh: [number, number];
  colors: [string, string, string, string];
  tail: string;
  /** Tail length, m (0 = none). */
  tailM: number;
}

export const PROFILES: KiteProfile[] = [
  {
    id: 'patang', name: 'Diamond Patang', shape: 'diamond', feel: 'Balanced and forgiving: the best first kite.',
    mass: 0.09, area: 0.45, aspect: 1, clK: 1.0, cd0: 0.08, cdK: 1.15, stallDeg: 40, bridleDeg: 18,
    turnRate: 1.17, stability: 1.3, turnLag: 0.35, bridleDrop: 0.15, maxLoad: 60, inflateMs: 0,
    windKmh: [8, 25], colors: ['#ff3b3b', '#ffd400', '#2ecc71', '#2f80ff'], tail: '#ff3bd4', tailM: 2.2,
  },
  {
    id: 'fighter', name: 'Fighter Kite', shape: 'fighter', feel: 'Agile and twitchy: it goes where its nose points, so keep correcting.',
    mass: 0.06, area: 0.33, aspect: 1.05, clK: 0.95, cd0: 0.06, cdK: 1.05, stallDeg: 32, bridleDeg: 14,
    turnRate: 2.47, stability: 0.6, turnLag: 0.18, bridleDrop: 0.12, maxLoad: 40, inflateMs: 0,
    windKmh: [6, 20], colors: ['#7c3aed', '#f8fafc', '#7c3aed', '#f8fafc'], tail: '#ffffff', tailM: 0,
  },
  {
    id: 'rokkaku', name: 'Rokkaku', shape: 'rokkaku', feel: 'Six-sided and steady: hangs in the sky with little fuss.',
    mass: 0.25, area: 1.1, aspect: 0.8, clK: 0.95, cd0: 0.1, cdK: 1.25, stallDeg: 45, bridleDeg: 20,
    turnRate: 0.65, stability: 2.1, turnLag: 0.55, bridleDrop: 0.2, maxLoad: 120, inflateMs: 0,
    windKmh: [10, 32], colors: ['#dc2626', '#fbbf24', '#111827', '#fbbf24'], tail: '#dc2626', tailM: 0,
  },
  {
    id: 'delta', name: 'Delta', shape: 'delta', feel: 'A glider: climbs in light air and floats when the wind drops.',
    mass: 0.15, area: 0.9, aspect: 1.9, clK: 1.15, cd0: 0.06, cdK: 1.0, stallDeg: 38, bridleDeg: 15,
    turnRate: 0.98, stability: 1.5, turnLag: 0.4, bridleDrop: 0.15, maxLoad: 80, inflateMs: 0,
    windKmh: [5, 20], colors: ['#0ea5e9', '#f97316', '#0ea5e9', '#facc15'], tail: '#f97316', tailM: 1.2,
  },
  {
    id: 'box', name: 'Box Kite', shape: 'box', feel: 'A 3D frame of two cells: heavy, very stable, wants strong wind.',
    mass: 0.35, area: 1.2, aspect: 0.6, clK: 0.85, cd0: 0.12, cdK: 1.3, stallDeg: 50, bridleDeg: 22,
    turnRate: 0.52, stability: 2.5, turnLag: 0.6, bridleDrop: 0.25, maxLoad: 140, inflateMs: 0,
    windKmh: [15, 38], colors: ['#16a34a', '#fef08a', '#16a34a', '#fef08a'], tail: '#16a34a', tailM: 0,
  },
  {
    id: 'parafoil', name: 'Parafoil', shape: 'parafoil', feel: 'A soft canopy with no spars: powerful once inflated, it collapses in weak air.',
    mass: 0.2, area: 1.5, aspect: 1.6, clK: 1.1, cd0: 0.11, cdK: 1.05, stallDeg: 30, bridleDeg: 21,
    turnRate: 0.78, stability: 1.6, turnLag: 0.45, bridleDrop: 0.6, maxLoad: 170, inflateMs: 3.2,
    windKmh: [12, 35], colors: ['#ec4899', '#f472b6', '#8b5cf6', '#a78bfa'], tail: '#8b5cf6', tailM: 0,
  },
  {
    id: 'stunt', name: 'Stunt Kite', shape: 'stunt', feel: 'Fast and precise: turns on the spot for rings and figure eights.',
    mass: 0.15, area: 0.7, aspect: 2.2, clK: 1.05, cd0: 0.07, cdK: 1.0, stallDeg: 34, bridleDeg: 16,
    turnRate: 3.38, stability: 0.55, turnLag: 0.15, bridleDrop: 0.15, maxLoad: 100, inflateMs: 0,
    windKmh: [10, 30], colors: ['#111827', '#ef4444', '#facc15', '#111827'], tail: '#ef4444', tailM: 0,
  },
];

export const profileById = (id: string) => PROFILES.find((p) => p.id === id) ?? PROFILES[0];

/** Wingspan in metres, for drawing. */
export const spanOf = (p: KiteProfile) => Math.sqrt(p.area * p.aspect) * 1.15;
