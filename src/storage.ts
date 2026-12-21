export interface Settings {
  sound: boolean;
  music: boolean;
  vibration: boolean;
  handTracking: boolean;
  occlusion: boolean;
  motionLook: boolean;
  lowPower: boolean;
  sensitivity: number;
}

export interface HistoryEntry {
  date: string;
  level: number;
  score: number;
  won: boolean;
  mode: 'ar' | '2d';
}

export interface SaveData {
  version: 1;
  name: string;
  avatar: string;
  coins: number;
  gems: number;
  xp: number;
  selectedKite: string;
  unlockedKites: string[];
  /** Best stars (0..3) per level id. */
  levelStars: Record<number, number>;
  bestScore: number;
  totalScore: number;
  zonesDone: string[];
  badges: string[];
  games: number;
  wins: number;
  settings: Settings;
  history: HistoryEntry[];
  preferredMode: 'ar' | '2d' | null;
}

const KEY = 'gameyudhh.kite.save.v1';

export const defaultSave = (): SaveData => ({
  version: 1,
  name: '',
  avatar: '🧑',
  coins: 0,
  gems: 0,
  xp: 0,
  selectedKite: 'rainbow',
  unlockedKites: ['rainbow'],
  levelStars: {},
  bestScore: 0,
  totalScore: 0,
  zonesDone: [],
  badges: [],
  games: 0,
  wins: 0,
  settings: {
    sound: true,
    music: false,
    vibration: true,
    handTracking: false,
    occlusion: true,
    motionLook: true,
    lowPower: false,
    sensitivity: 1,
  },
  history: [],
  preferredMode: null,
});

export function loadSave(storage: Pick<Storage, 'getItem'> = localStorage): SaveData {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return defaultSave();
    const parsed = JSON.parse(raw);
    const d = defaultSave();
    return { ...d, ...parsed, settings: { ...d.settings, ...(parsed.settings ?? {}) } };
  } catch {
    return defaultSave();
  }
}

export function writeSave(s: SaveData, storage: Pick<Storage, 'setItem'> = localStorage) {
  try {
    storage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage full or blocked: play continues without saving */
  }
}

export const levelOf = (xp: number) => 1 + Math.floor(Math.sqrt(xp / 120));

export function isLevelUnlocked(s: SaveData, id: number): boolean {
  if (id === 1) return true;
  return (s.levelStars[id - 1] ?? 0) > 0;
}

export function starsFor(kind: string, won: boolean, coins: number, goal: number, timeLeft: number, duration: number): number {
  if (!won) return 0;
  if (kind === 'duel' || kind === 'tournament') return timeLeft > duration * 0.5 ? 3 : timeLeft > duration * 0.2 ? 2 : 1;
  const extra = coins - goal;
  return timeLeft > duration * 0.4 || extra >= 5 ? 3 : timeLeft > duration * 0.15 ? 2 : 1;
}
