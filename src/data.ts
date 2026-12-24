import type { KiteStats } from './game/physics';
import type { WindConfig } from './game/wind';

export interface KiteDef extends KiteStats {
  id: string;
  name: string;
  /** Four panel colours: top, right, bottom, left. */
  colors: [string, string, string, string];
  tail: string;
  price: number;
}

export const KITES: KiteDef[] = [
  { id: 'rainbow', name: 'Rainbow Patang', colors: ['#ff3b3b', '#ffd400', '#2ecc71', '#2f80ff'], tail: '#ff3bd4', price: 0, agility: 0.55, lift: 0.55, stability: 0.6, stringControl: 0.5 },
  { id: 'ruby', name: 'Ruby Fighter', colors: ['#d7263d', '#8c1c13', '#d7263d', '#1b1b1e'], tail: '#ff5964', price: 300, agility: 0.8, lift: 0.45, stability: 0.4, stringControl: 0.65 },
  { id: 'sapphire', name: 'Sapphire Glide', colors: ['#3a86ff', '#00c2ff', '#3a86ff', '#8338ec'], tail: '#00f5d4', price: 500, agility: 0.5, lift: 0.8, stability: 0.75, stringControl: 0.5 },
  { id: 'sunflower', name: 'Sunflower', colors: ['#ffbe0b', '#fb5607', '#ffbe0b', '#2ec4b6'], tail: '#ffe066', price: 800, agility: 0.65, lift: 0.65, stability: 0.6, stringControl: 0.7 },
  { id: 'royal', name: 'Royal Makar', colors: ['#9d4edd', '#ff006e', '#ffbe0b', '#3a0ca3'], tail: '#ff70a6', price: 1500, agility: 0.75, lift: 0.7, stability: 0.7, stringControl: 0.8 },
];

export const kiteById = (id: string) => KITES.find((k) => k.id === id) ?? KITES[0];

export interface BotDef {
  name: string;
  avatar: string;
  kite: string;
  /** 0..1: reaction speed, aim and cut timing. */
  skill: number;
}

export type Theme = 'morning' | 'windy' | 'battle' | 'city' | 'festival';

export interface LevelDef {
  id: number;
  title: string;
  subtitle: string;
  theme: Theme;
  kind: 'collect' | 'duel' | 'gps' | 'tournament';
  goalCoins: number;
  duration: number;
  wind: WindConfig;
  bots: BotDef[];
  powerUps: boolean;
  reward: number;
  hint: string;
}

export const BOTS: Record<string, BotDef> = {
  pro: { name: 'Patang Pro', avatar: '🧑‍🦱', kite: 'ruby', skill: 0.45 },
  rider: { name: 'KiteRider', avatar: '🧔', kite: 'sapphire', skill: 0.55 },
  sky: { name: 'SkyMaster', avatar: '👩', kite: 'sunflower', skill: 0.68 },
  king: { name: 'GameKing', avatar: '🤴', kite: 'royal', skill: 0.82 },
};

export const LEVELS: LevelDef[] = [
  { id: 1, title: 'Sky Training', subtitle: 'Learn to steer and pull', theme: 'morning', kind: 'collect', goalCoins: 10, duration: 90, wind: { base: 0.05, gust: 0.05, turbulence: 0.1 }, bots: [], powerUps: false, reward: 100, hint: 'Hold left or right to turn the nose. Grab blue wind orbs for air fuel. Hold PULL to dart, tap it to tug.' },
  { id: 2, title: 'Wind Challenge', subtitle: 'Collect 20 coins in the gusts', theme: 'windy', kind: 'collect', goalCoins: 20, duration: 90, wind: { base: 0.25, gust: 0.35, turbulence: 0.55 }, bots: [], powerUps: true, reward: 200, hint: 'Watch the wind arrow and your air fuel: grab the blue wind orbs.' },
  { id: 3, title: 'Kite Battle', subtitle: "Cut an AI rival's string", theme: 'battle', kind: 'duel', goalCoins: 0, duration: 75, wind: { base: 0.12, gust: 0.2, turbulence: 0.3 }, bots: [BOTS.pro], powerUps: true, reward: 300, hint: 'Cross strings and PULL to strike. Red string = dodge with a quick turn, then PULL again in the opening to cut!' },
  { id: 4, title: 'GPS City Challenge', subtitle: 'Fly at 3 real places on the map', theme: 'city', kind: 'gps', goalCoins: 12, duration: 45, wind: { base: 0.15, gust: 0.2, turbulence: 0.3 }, bots: [], powerUps: true, reward: 400, hint: 'Pick a park on the map and collect 12 coins there.' },
  { id: 5, title: 'Champion Cup', subtitle: 'Beat 3 AI rivals in a row', theme: 'festival', kind: 'tournament', goalCoins: 0, duration: 75, wind: { base: 0.15, gust: 0.25, turbulence: 0.35 }, bots: [BOTS.rider, BOTS.sky, BOTS.king], powerUps: true, reward: 1000, hint: 'Three duels, three fighting styles. Dodge, then counter-cut!' },
];

export const AVATARS = ['🧑', '👦', '👧', '🧔', '👩', '🧑‍🦱', '👨‍🦰', '🧕'];
