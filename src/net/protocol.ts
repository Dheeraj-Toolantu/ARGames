/** Messages exchanged between two players' phones in a Friend Battle. */

export interface NetKite {
  name: string;
  colors: [string, string, string, string];
  tail: string;
  agility: number;
  lift: number;
  stability: number;
  stringControl: number;
}

export interface NetPlayer {
  name: string;
  avatar: string;
  kite: NetKite;
  power: number;
  /** Protocol version, so old app builds can be told to update. */
  v: number;
}

export const PROTOCOL_VERSION = 3;

export type NetMsg =
  | { t: 'hello'; p: NetPlayer; ack?: boolean }
  | { t: 'ready'; ready: boolean }
  | { t: 'start'; seed: number; round: number }
  | { t: 'rematch' }
  | { t: 'bye' }
  | { t: 'ping'; ts: number }
  | { t: 'pong'; ts: number }
  /**
   * Kite state, relative to the sender's own string anchor (x mirrored by the receiver).
   * pw: 1 = Speed power, 2 = Astra (bit flags). md: 1 = Dheel (line out), 2 = diving.
   * ax: where the sender stands on the 360° circle (sender's own coordinates).
   */
  | { t: 'st'; dx: number; dy: number; vx: number; vy: number; a: number; tn: number; cr: number; sp: number; pw: number; md?: number; ax?: number }
  /** Guest → host: CUT pressed / shield used. */
  | { t: 'cut' }
  | { t: 'shield' }
  /** Host → guest: authoritative duel state. a = host, b = guest. ev = whose CUT just landed. */
  | { t: 'duel'; ahp: number; bhp: number; ash: number; bsh: number; acl: number; bcl: number; w: 'a' | 'b' | 'draw' | null; ev: 'a' | 'b' | null; tl: number };

export const isNetMsg = (m: unknown): m is NetMsg => !!m && typeof m === 'object' && typeof (m as { t?: unknown }).t === 'string';
