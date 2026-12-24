/**
 * Gamoria platform bridge. When KiteVerse runs inside Gamoria (an iframe on the
 * same origin, opened with ?embed=1), finished rounds are reported to the site,
 * which records them on its leaderboards. Outside Gamoria (the APK, a direct
 * link) everything here does nothing.
 */

const params = new URLSearchParams(location.search);

/** True when the game is embedded in a Gamoria page. */
export const inGamoria = params.get('embed') === '1' && window.parent !== window;

/** The Gamoria player's display name, if signed in there. */
export const gamoriaName = inGamoria ? (params.get('name') ?? '').trim().slice(0, 16) : '';

/**
 * An AI rival picked on Gamoria (?rival=Name&rskill=0.6&rav=🧔&rstyle=aggressive).
 * The game opens straight into a duel against them. They are computer players
 * and the game always says so.
 */
export const gamoriaRival = (() => {
  if (!inGamoria) return null;
  const name = (params.get('rival') ?? '').replace(/[<>&"']/g, '').trim().slice(0, 18);
  if (!name) return null;
  const skill = Math.min(0.9, Math.max(0.2, Number(params.get('rskill')) || 0.5));
  const avatar = [...(params.get('rav') ?? '🤖')].slice(0, 2).join('') || '🤖';
  const st = params.get('rstyle');
  const style = st === 'aggressive' || st === 'defensive' || st === 'tactical' ? st : 'tactical';
  return { name, skill, avatar, style } as const;
})();

/** Gamoria's per-game score limit for KiteVerse (keep in step with games.js and firestore.rules). */
export const MAX_SCORE = 20000;

export type ScoreMode = 'solo' | 'story' | 'practice' | 'online';

// Gamoria accepts one score every 4 seconds per player, so close results wait their turn.
const GAP_MS = 4500;
let lastSent = 0;
let queue: { score: number; mode: ScoreMode; won?: boolean }[] = [];
let timer = 0;

function flush() {
  timer = 0;
  const next = queue.shift();
  if (!next) return;
  const wait = lastSent + GAP_MS - Date.now();
  if (wait > 0) {
    queue.unshift(next);
    timer = window.setTimeout(flush, wait);
    return;
  }
  lastSent = Date.now();
  window.parent.postMessage({ gamoria: 'score', ...next }, location.origin);
  if (queue.length) timer = window.setTimeout(flush, GAP_MS);
}

/** Report a finished round to Gamoria. Scores of 0 are skipped. */
export function reportScore(score: number, mode: ScoreMode, won?: boolean) {
  if (!inGamoria) return;
  const s = Math.max(0, Math.min(MAX_SCORE, Math.round(score)));
  if (!s) return;
  queue.push(won === undefined ? { score: s, mode } : { score: s, mode, won });
  queue = queue.slice(-3);
  if (!timer) flush();
}

/** Points for catching a wild kite: rarer and new-to-the-Dex kites score more. */
export function catchPoints(rarity: string, isNew: boolean, firstThrow: boolean) {
  const r: Record<string, number> = { common: 0, uncommon: 250, rare: 750, epic: 1500, legendary: 4000 };
  return 500 + (r[rarity] ?? 0) + (isNew ? 1000 : 0) + (firstThrow ? 200 : 0);
}
