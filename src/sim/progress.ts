import type { FlightScore } from './scoring';

/**
 * Simulator progression (BRD §15): ranks, missions and cosmetic unlocks.
 * Nothing here changes physics: every kite flies the same for everyone, and
 * nothing can be bought. Stored separately from the battle game's save.
 */

export const RANKS = [
  { name: 'Beginner', icon: '🌱', xp: 0, best: 0 },
  { name: 'Apprentice', icon: '🪁', xp: 250, best: 40 },
  { name: 'Skilled Flyer', icon: '🎐', xp: 800, best: 55 },
  { name: 'Advanced Flyer', icon: '🌬️', xp: 2000, best: 65 },
  { name: 'Professional', icon: '🏅', xp: 4500, best: 75 },
  { name: 'Kite Master', icon: '👑', xp: 8000, best: 85 },
  { name: 'World Champion', icon: '🏆', xp: 14000, best: 92 },
] as const;

export type CosmeticKind = 'skin' | 'string' | 'trail' | 'env' | 'badge';
export interface Cosmetic {
  id: string;
  kind: CosmeticKind;
  name: string;
  icon: string;
  /** How to earn it. */
  how: string;
  /** Kite colours [sail, accent] for skins; line colour for strings; trail colour. */
  colors?: string[];
  rule: (p: SimProgress) => boolean;
}

export interface MissionDef {
  id: string;
  text: string;
  goal: number;
  unit: string;
  /** Which counter it reads from a flight. */
  stat: 'airtime' | 'flights' | 'rings' | 'recoveries' | 'gentle' | 'score70' | 'strongWind' | 'lessons' | 'noCollisionFlights';
  tokens: number;
}

export interface MissionState {
  id: string;
  progress: number;
  claimed: boolean;
}

export interface SimProgress {
  v: 1;
  xp: number;
  tokens: number;
  flights: number;
  airtime: number;
  bestScore: number;
  lessons: Record<string, { stars: number; best: number }>;
  courses: Record<string, { stars: number; bestTime: number }>;
  unlocked: string[];
  equipped: { skin: string; string: string; trail: string; env: string };
  daily: { day: string; list: MissionState[] };
  weekly: { week: string; list: MissionState[] };
  prefs: {
    kite: string;
    wind: string;
    assist: 'beginner' | 'expert';
    hand: 'right' | 'left';
    gyro: boolean;
    /** Accessibility: bigger buttons, slower steering, no screen shake. */
    easy: boolean;
    sensitivity: number;
    lowDistraction: boolean;
    obstacleDist: 'near' | 'medium' | 'far';
    safetyOk: boolean;
  };
}

const KEY = 'kite-sim-v1';

export const defaultProgress = (): SimProgress => ({
  v: 1,
  xp: 0,
  tokens: 0,
  flights: 0,
  airtime: 0,
  bestScore: 0,
  lessons: {},
  courses: {},
  unlocked: ['skin-classic', 'string-white', 'trail-none', 'env-meadow'],
  equipped: { skin: 'skin-classic', string: 'string-white', trail: 'trail-none', env: 'env-meadow' },
  daily: { day: '', list: [] },
  weekly: { week: '', list: [] },
  prefs: { kite: 'patang', wind: 'moderate', assist: 'beginner', hand: 'right', gyro: false, easy: false, sensitivity: 1, lowDistraction: false, obstacleDist: 'medium', safetyOk: false },
});

export function loadProgress(storage: Pick<Storage, 'getItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): SimProgress {
  const d = defaultProgress();
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return d;
    const p = JSON.parse(raw) as Partial<SimProgress>;
    return {
      ...d,
      ...p,
      equipped: { ...d.equipped, ...(p.equipped ?? {}) },
      prefs: { ...d.prefs, ...(p.prefs ?? {}) },
      lessons: { ...(p.lessons ?? {}) },
      courses: { ...(p.courses ?? {}) },
      unlocked: Array.from(new Set([...d.unlocked, ...(p.unlocked ?? [])])),
      daily: p.daily ?? d.daily,
      weekly: p.weekly ?? d.weekly,
    };
  } catch {
    return d;
  }
}

export function saveProgress(p: SimProgress, storage: Pick<Storage, 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage) {
  try {
    storage?.setItem(KEY, JSON.stringify(p));
  } catch {
    /* storage full or blocked: progress is kept for this session only */
  }
}

export function rankOf(p: Pick<SimProgress, 'xp' | 'bestScore'>) {
  let i = 0;
  for (let k = 0; k < RANKS.length; k++) if (p.xp >= RANKS[k].xp && p.bestScore >= RANKS[k].best) i = k;
  const next = RANKS[i + 1];
  return { index: i, rank: RANKS[i], next, toNext: next ? Math.max(0, next.xp - p.xp) : 0, needBest: next ? next.best : 0 };
}

const lessonsDone = (p: SimProgress) => Object.keys(p.lessons).length;

export const COSMETICS: Cosmetic[] = [
  { id: 'skin-classic', kind: 'skin', name: 'Classic', icon: '🟥', how: 'Free', colors: [], rule: () => true },
  { id: 'skin-sunset', kind: 'skin', name: 'Sunset', icon: '🌅', how: 'Finish 2 lessons', colors: ['#ff7a3d', '#ffd166'], rule: (p) => lessonsDone(p) >= 2 },
  { id: 'skin-peacock', kind: 'skin', name: 'Peacock', icon: '🦚', how: 'Reach Apprentice', colors: ['#0f9d8a', '#3b5bdb'], rule: (p) => rankOf(p).index >= 1 },
  { id: 'skin-tiger', kind: 'skin', name: 'Tiger', icon: '🐯', how: 'Score 75 or more', colors: ['#f08c00', '#1b1b1b'], rule: (p) => p.bestScore >= 75 },
  { id: 'skin-galaxy', kind: 'skin', name: 'Galaxy', icon: '🌌', how: 'Reach Professional', colors: ['#3b1f6b', '#c77dff'], rule: (p) => rankOf(p).index >= 4 },
  { id: 'skin-gold', kind: 'skin', name: 'Champion Gold', icon: '🥇', how: 'Reach World Champion', colors: ['#f4c430', '#7a5c00'], rule: (p) => rankOf(p).index >= 6 },
  { id: 'string-white', kind: 'string', name: 'Cotton white', icon: '⚪', how: 'Free', colors: ['#f4f1e8'], rule: () => true },
  { id: 'string-manja', kind: 'string', name: 'Pink manja', icon: '🩷', how: 'Fly 10 minutes in total', colors: ['#ff5fa2'], rule: (p) => p.airtime >= 600 },
  { id: 'string-rainbow', kind: 'string', name: 'Rainbow', icon: '🌈', how: 'Finish all 8 lessons', colors: ['#ff595e', '#ffca3a', '#8ac926', '#1982c4', '#6a4c93'], rule: (p) => lessonsDone(p) >= 8 },
  { id: 'trail-none', kind: 'trail', name: 'No trail', icon: '➖', how: 'Free', rule: () => true },
  { id: 'trail-sparkle', kind: 'trail', name: 'Sparkle', icon: '✨', how: 'Earn 3 stars on any course', colors: ['#fff3b0'], rule: (p) => Object.values(p.courses).some((c) => c.stars >= 3) },
  { id: 'trail-ribbon', kind: 'trail', name: 'Ribbon', icon: '🎀', how: 'Claim 5 missions', colors: ['#ff8fab'], rule: (p) => p.tokens >= 5 * 20 },
  { id: 'env-meadow', kind: 'env', name: 'Meadow', icon: '🌾', how: 'Free', rule: () => true },
  { id: 'env-beach', kind: 'env', name: 'Beach', icon: '🏖️', how: 'Finish “Wind control”', rule: (p) => !!p.lessons.wind },
  { id: 'env-park', kind: 'env', name: 'City park', icon: '🌳', how: 'Finish “Manoeuvres”', rule: (p) => !!p.lessons.moves },
  { id: 'env-rooftop', kind: 'env', name: 'Rooftops', icon: '🏙️', how: 'Finish “Obstacle awareness”', rule: (p) => !!p.lessons.aware },
  { id: 'badge-graduate', kind: 'badge', name: 'Academy Graduate', icon: '🎓', how: 'Finish all 8 lessons', rule: (p) => lessonsDone(p) >= 8 },
  { id: 'badge-ringer', kind: 'badge', name: 'Ring Master', icon: '⭕', how: '3 stars on every course', rule: (p) => ['arc', 'zigzag', 'city'].every((c) => (p.courses[c]?.stars ?? 0) >= 3) },
  { id: 'badge-safe', kind: 'badge', name: 'Safe Flyer', icon: '🛡️', how: 'Finish “Obstacle awareness” with 3 stars', rule: (p) => (p.lessons.aware?.stars ?? 0) >= 3 },
];

export const cosmeticById = (id: string) => COSMETICS.find((c) => c.id === id);

export const DAILY_POOL: MissionDef[] = [
  { id: 'd-air3', text: 'Fly for 3 minutes', goal: 180, unit: 's', stat: 'airtime', tokens: 20 },
  { id: 'd-flights', text: 'Make 3 flights', goal: 3, unit: '', stat: 'flights', tokens: 15 },
  { id: 'd-rings', text: 'Fly through 8 rings', goal: 8, unit: '', stat: 'rings', tokens: 25 },
  { id: 'd-recover', text: 'Recover from 2 gusts or stalls', goal: 2, unit: '', stat: 'recoveries', tokens: 20 },
  { id: 'd-land', text: 'Make a gentle landing', goal: 1, unit: '', stat: 'gentle', tokens: 15 },
  { id: 'd-score', text: 'Score 70 or more', goal: 1, unit: '', stat: 'score70', tokens: 25 },
  { id: 'd-strong', text: 'Fly 60 s in strong wind', goal: 60, unit: 's', stat: 'strongWind', tokens: 25 },
  { id: 'd-lesson', text: 'Finish a lesson', goal: 1, unit: '', stat: 'lessons', tokens: 20 },
  { id: 'd-clean', text: 'Fly 2 flights without touching anything', goal: 2, unit: '', stat: 'noCollisionFlights', tokens: 15 },
];
export const WEEKLY_POOL: MissionDef[] = [
  { id: 'w-air', text: 'Fly for 30 minutes this week', goal: 1800, unit: 's', stat: 'airtime', tokens: 80 },
  { id: 'w-rings', text: 'Fly through 50 rings', goal: 50, unit: '', stat: 'rings', tokens: 80 },
  { id: 'w-lessons', text: 'Finish 4 lessons', goal: 4, unit: '', stat: 'lessons', tokens: 70 },
  { id: 'w-score', text: 'Score 70+ five times', goal: 5, unit: '', stat: 'score70', tokens: 90 },
];

export const missionById = (id: string) => DAILY_POOL.find((m) => m.id === id) ?? WEEKLY_POOL.find((m) => m.id === id);

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
function weekKey(d: Date) {
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (t.getDay() + 6) % 7; // Monday = 0
  t.setDate(t.getDate() - dow);
  return 'w' + dayKey(t);
}
function pick<T>(pool: T[], n: number, seedStr: string): T[] {
  let h = 2166136261;
  for (const c of seedStr) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const a = [...pool];
  for (let i = a.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    const j = (h >>> 0) % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

/** Refresh missions for today / this week (3 daily, 2 weekly; the same for the whole day). */
export function refreshMissions(p: SimProgress, now = new Date()) {
  const d = dayKey(now);
  if (p.daily.day !== d) p.daily = { day: d, list: pick(DAILY_POOL, 3, d).map((m) => ({ id: m.id, progress: 0, claimed: false })) };
  const w = weekKey(now);
  if (p.weekly.week !== w) p.weekly = { week: w, list: pick(WEEKLY_POOL, 2, w).map((m) => ({ id: m.id, progress: 0, claimed: false })) };
}

export interface FlightSummaryInput {
  score: FlightScore;
  rings: number;
  lessonDone: boolean;
  strongWindAir: number;
}

export interface Awarded {
  xp: number;
  tokens: number;
  newUnlocks: Cosmetic[];
  rankUp: (typeof RANKS)[number] | null;
  missionsDone: MissionDef[];
}

/** Apply one finished flight to progression. Pure apart from mutating `p`. */
export function recordFlight(p: SimProgress, f: FlightSummaryInput, now = new Date()): Awarded {
  refreshMissions(p, now);
  const before = rankOf(p).index;
  const had = new Set(p.unlocked);
  const s = f.score;
  // XP rewards skill and time, capped so grinding a calm hover isn't the best way up.
  const xp = Math.round(Math.min(s.airtime, 300) * 0.35 + s.total * 1.2 + f.rings * 6 + (f.lessonDone ? 40 : 0));
  p.xp += xp;
  p.flights++;
  p.airtime += s.airtime;
  p.bestScore = Math.max(p.bestScore, s.total);
  const stat: Record<MissionDef['stat'], number> = {
    airtime: s.airtime,
    flights: 1,
    rings: f.rings,
    recoveries: s.recoveries,
    gentle: s.landing === 'gentle' ? 1 : 0,
    score70: s.total >= 70 ? 1 : 0,
    strongWind: f.strongWindAir,
    lessons: f.lessonDone ? 1 : 0,
    noCollisionFlights: s.airtime > 20 && s.collisions === 0 ? 1 : 0,
  };
  const missionsDone: MissionDef[] = [];
  for (const m of [...p.daily.list, ...p.weekly.list]) {
    const def = missionById(m.id);
    if (!def || m.claimed) continue;
    m.progress = Math.min(def.goal, m.progress + stat[def.stat]);
    if (m.progress >= def.goal) {
      m.claimed = true;
      p.tokens += def.tokens;
      missionsDone.push(def);
    }
  }
  const newUnlocks: Cosmetic[] = [];
  for (const c of COSMETICS) {
    if (!had.has(c.id) && c.rule(p)) {
      p.unlocked.push(c.id);
      newUnlocks.push(c);
    }
  }
  const after = rankOf(p).index;
  return { xp, tokens: missionsDone.reduce((a, m) => a + m.tokens, 0), newUnlocks, rankUp: after > before ? RANKS[after] : null, missionsDone };
}
