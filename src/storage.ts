export type ScreenMode = 'portrait' | 'landscape' | 'auto';

export interface Settings {
  sound: boolean;
  music: boolean;
  vibration: boolean;
  handTracking: boolean;
  occlusion: boolean;
  /** 360° battle sky: look around the full circle (turn your phone). Off: a fixed arena. */
  sky360: boolean;
  lowPower: boolean;
  sensitivity: number;
  /** On-screen controls: button size (0.8..1.3) and opacity (0.4..1). */
  padSize: number;
  padOpacity: number;
  /** Battle rules: damage builds up (durability) or one clean cut wins (elimination). */
  battleRules: 'durability' | 'elimination';
  /** Screen orientation: locked portrait (vertical), locked landscape, or follow the phone. */
  orientation: ScreenMode;
  /** Opt-in: share a rough location so nearby players can see and challenge you. */
  showNearby: boolean;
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
  /** Fighting style for battles. */
  style: 'aggressive' | 'defensive' | 'tactical';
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
  // ---- Sky Map (location-based) ----
  /** Caught kites. */
  collection: CaughtKite[];
  /** Species ids ever seen / caught (Kite Dex). */
  dexSeen: string[];
  dexCaught: string[];
  items: { hook: number; silver: number; gold: number };
  /** Wild kite ids already caught or fled (so they don't reappear). */
  doneWild: string[];
  /** Stop id → epoch ms when it can be spun again. */
  stopCooldown: Record<string, number>;
  /** Arena id → epoch ms when it can be challenged again. */
  arenaCooldown: Record<string, number>;
  arenaWins: number;
  /** Metres walked with real GPS. */
  walkedM: number;
  /** Walking-reward milestone reached (km). */
  walkRewardKm: number;
  /** First-run guided tutorial: 'fly' → 'cut' → 'map' → 'done'. */
  tutorial: 'fly' | 'cut' | 'map' | 'done';
}

/** Light-weight copy of world/species CaughtKite to avoid an import cycle. */
export interface CaughtKite {
  uid: string;
  species: string;
  level: number;
  caughtAt: string;
  place: string;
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
  style: 'tactical',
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
    sky360: false,
    lowPower: false,
    sensitivity: 1,
    padSize: 1,
    padOpacity: 0.9,
    battleRules: 'durability',
    orientation: 'portrait',
    showNearby: false,
  },
  history: [],
  preferredMode: null,
  collection: [],
  dexSeen: [],
  dexCaught: [],
  items: { hook: 20, silver: 0, gold: 0 },
  doneWild: [],
  stopCooldown: {},
  arenaCooldown: {},
  arenaWins: 0,
  walkedM: 0,
  walkRewardKm: 0,
  tutorial: 'fly',
});

export function loadSave(storage: Pick<Storage, 'getItem'> = localStorage): SaveData {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return defaultSave();
    const parsed = JSON.parse(raw);
    const d = defaultSave();
    // Players from before the tutorial existed have already learned the game.
    if (!parsed.tutorial && (parsed.xp > 0 || parsed.collection?.length)) parsed.tutorial = 'done';
    return { ...d, ...parsed, settings: { ...d.settings, ...(parsed.settings ?? {}) }, items: { ...d.items, ...(parsed.items ?? {}) } };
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
