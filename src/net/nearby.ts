/**
 * Nearby players: opt-in, coarse, live presence of other players around you.
 *
 * Privacy rules (enforced here, not just in the UI):
 * - Off until the player turns it on, and only with a real GPS fix: never in
 *   virtual explore, and never while moving at vehicle speed. You can only see
 *   others while you are sharing yourself.
 * - Positions are snapped to a ~220 m grid before leaving the phone.
 * - Only name, avatar, Rank and battle-kite name are shared. A new random id is
 *   used every time the app starts, so sessions can't be linked.
 * - Presence is ephemeral: a player disappears when they close the app, turn
 *   the feature off, or stop updating.
 *
 * Transport: Firebase (Firestore + anonymous sign-in), see nearby-firebase.ts.
 * Each phone publishes itself in its own ~2 km map cell and watches the 4
 * nearest cells.
 */

export interface NearbyProfile {
  id: string;
  name: string;
  avatar: string;
  rank: number;
  kite: string;
  /** Snapped (fuzzed) position. */
  lat: number;
  lng: number;
  /** Epoch ms of the last update. */
  at: number;
}

export interface NearbyPlayer extends NearbyProfile {
  /** Approximate distance from you in metres (rounded to 100 m). */
  distM: number;
}

export type NearbyMsg =
  | { t: 'challenge'; to: string; from: NearbyProfile; code: string }
  | { t: 'decline'; to: string; from: string; code: string; busy?: boolean };

/** Our own presence as published: the profile plus the cell it is filed under. */
export type PublishedProfile = NearbyProfile & { cell: string };

export interface NearbyTransport {
  /** Our session id (the anonymous account id on Firebase). */
  readonly id: string;
  /** Publish our presence (null = remove it) and watch these cells for others. */
  setPresence(me: PublishedProfile | null, watch: string[]): void;
  /** Everyone currently present in the watched cells (us included). */
  onPresence: (list: NearbyProfile[]) => void;
  /** Send a message to another player. */
  send(m: NearbyMsg): void;
  /** Messages addressed to us. */
  onMessage: (m: NearbyMsg) => void;
  close(): void;
}

/** ~220 m snapping grid for shared positions. */
export const FUZZ_DEG = 0.002;
/** ~2.2 km presence cells. */
export const CELL_DEG = 0.02;
/** Show players up to this far away. */
export const NEARBY_MAX_M = 2500;
/** Ignore presences not refreshed for this long. */
export const STALE_MS = 3 * 60 * 1000;
/** How often to refresh our own presence. */
export const REFRESH_MS = 30 * 1000;

export function fuzz(lat: number, lng: number): { lat: number; lng: number } {
  const snap = (v: number) => Math.round(Math.round(v / FUZZ_DEG) * FUZZ_DEG * 1e6) / 1e6;
  return { lat: snap(lat), lng: snap(lng) };
}

/**
 * The 4 cells around a point: the cell you're in plus the 3 neighbours
 * on the sides you are closest to. Anyone within half a cell (~1.1 km) is
 * always in a shared cell; players further away usually are too.
 */
export function cellsFor(lat: number, lng: number): string[] {
  const fy = lat / CELL_DEG;
  const fx = lng / CELL_DEG;
  const cy = Math.floor(fy);
  const cx = Math.floor(fx);
  const dy = fy - cy < 0.5 ? -1 : 1;
  const dx = fx - cx < 0.5 ? -1 : 1;
  return [
    [cy, cx],
    [cy + dy, cx],
    [cy, cx + dx],
    [cy + dy, cx + dx],
  ].map(([y, x]) => `${y}:${x}`);
}

function distanceM(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Never trust what other phones send: clamp and trim every field. */
export function cleanProfile(p: unknown): NearbyProfile | null {
  if (!p || typeof p !== 'object') return null;
  const o = p as Record<string, unknown>;
  const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
  const id = str(o.id, 40);
  const lat = num(o.lat);
  const lng = num(o.lng);
  if (!id || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) return null;
  const f = fuzz(lat, lng); // re-snap in case a modified client sent a precise spot
  return {
    id,
    name: str(o.name, 16) || 'Player',
    avatar: str(o.avatar, 4) || '🙂',
    rank: Math.max(1, Math.min(99, Math.floor(num(o.rank)) || 1)),
    kite: str(o.kite, 24) || 'Kite',
    lat: f.lat,
    lng: f.lng,
    at: Math.floor(num(o.at)) || 0,
  };
}

/** Merge presences from several cells into one sorted, de-duplicated list. */
export function mergeNearby(lists: Iterable<NearbyProfile[]>, myId: string, here: { lat: number; lng: number }, now: number, maxM = NEARBY_MAX_M): NearbyPlayer[] {
  const best = new Map<string, NearbyProfile>();
  for (const list of lists) {
    for (const p of list) {
      if (p.id === myId || now - p.at > STALE_MS) continue;
      const cur = best.get(p.id);
      if (!cur || p.at > cur.at) best.set(p.id, p);
    }
  }
  const out: NearbyPlayer[] = [];
  for (const p of best.values()) {
    const d = distanceM(here.lat, here.lng, p.lat, p.lng);
    if (d <= maxM) out.push({ ...p, distM: Math.max(100, Math.round(d / 100) * 100) });
  }
  return out.sort((a, b) => a.distM - b.distM || a.name.localeCompare(b.name)).slice(0, 20);
}

export const newSessionId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/** Keeps our presence in the right cell and gathers everyone else's. */
export class Nearby {
  players: NearbyPlayer[] = [];
  onPlayers: (list: NearbyPlayer[]) => void = () => {};
  onMessage: (m: NearbyMsg) => void = () => {};
  private present: NearbyProfile[] = [];
  private here: { lat: number; lng: number } | null = null;
  private me: PublishedProfile | null = null;
  private lastSent = 0;
  private seen = new Map<string, number>();
  private timer: ReturnType<typeof setInterval>;

  constructor(
    private transport: NearbyTransport,
    private profile: () => Pick<NearbyProfile, 'name' | 'avatar' | 'rank' | 'kite'>,
  ) {
    transport.onPresence = (list) => {
      this.present = list;
      this.emit();
    };
    transport.onMessage = (m) => this.receive(m);
    this.timer = setInterval(() => this.refresh(true), REFRESH_MS);
  }

  get id() {
    return this.transport.id;
  }

  /** Call with each GPS fix; pass null to stop sharing (e.g. moving too fast). */
  setPosition(pos: { lat: number; lng: number } | null) {
    if (!pos) {
      if (this.here || this.me) this.transport.setPresence(null, []);
      this.here = null;
      this.me = null;
      this.present = [];
      this.emit();
      return;
    }
    this.here = { lat: pos.lat, lng: pos.lng };
    this.refresh(false);
  }

  send(m: NearbyMsg) {
    this.transport.send(m);
  }

  stop() {
    clearInterval(this.timer);
    this.transport.setPresence(null, []);
    this.transport.close();
    this.players = [];
  }

  private refresh(force: boolean) {
    if (!this.here) return;
    const f = fuzz(this.here.lat, this.here.lng);
    const moved = !this.me || this.me.lat !== f.lat || this.me.lng !== f.lng;
    const now = Date.now();
    if (!moved && !force && now - this.lastSent < REFRESH_MS) return this.emit();
    const cells = cellsFor(this.here.lat, this.here.lng);
    this.me = { id: this.transport.id, ...this.profile(), lat: f.lat, lng: f.lng, at: now, cell: cells[0] };
    this.lastSent = now;
    this.transport.setPresence(this.me, cells);
    this.emit();
  }

  private receive(m: NearbyMsg) {
    if (m.to !== this.transport.id) return;
    // Deliver each message once, even if the transport repeats it.
    const key = m.t === 'challenge' ? `c:${m.from.id}:${m.code}` : `d:${m.from}:${m.code}`;
    const now = Date.now();
    for (const [k, t] of this.seen) if (now - t > 120_000) this.seen.delete(k);
    if (this.seen.has(key)) return;
    this.seen.set(key, now);
    this.onMessage(m);
  }

  private emit() {
    this.players = this.here ? mergeNearby([this.present], this.transport.id, this.here, Date.now()) : [];
    this.onPlayers(this.players);
  }
}

// ---------------------------------------------------------------- dev transport

/**
 * Development-only transport: a tiny WebSocket relay (scripts/nearby-relay.mjs)
 * that behaves like the Firebase one, so the feature can be tested offline.
 */
export function relayTransport(wsUrl: string, id: string): NearbyTransport {
  const ws = new WebSocket(wsUrl);
  const queue: string[] = [];
  const out = (o: object) => {
    const s = JSON.stringify(o);
    if (ws.readyState === WebSocket.OPEN) ws.send(s);
    else queue.push(s);
  };
  const t: NearbyTransport = {
    id,
    onPresence: () => {},
    onMessage: () => {},
    setPresence: (me, watch) => out({ op: 'presence', id, me, watch }),
    send: (m) => out({ op: 'send', msg: m }),
    close: () => ws.close(),
  };
  ws.onopen = () => queue.splice(0).forEach((s) => ws.send(s));
  ws.onmessage = (e) => {
    const d = JSON.parse(String(e.data));
    if (d.op === 'presence') t.onPresence((d.list as unknown[]).map(cleanProfile).filter((p): p is NearbyProfile => !!p));
    if (d.op === 'msg') {
      const m = cleanMsg(d.msg);
      if (m) t.onMessage(m);
    }
  };
  return t;
}

export function cleanMsg(m: unknown): NearbyMsg | null {
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  const s = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
  if (o.t === 'challenge') {
    const from = cleanProfile(o.from);
    const code = s(o.code, 8).toUpperCase();
    if (!from || !/^[A-Z0-9]{5}$/.test(code)) return null;
    return { t: 'challenge', to: s(o.to, 40), from, code };
  }
  if (o.t === 'decline') return { t: 'decline', to: s(o.to, 40), from: s(o.from, 40), code: s(o.code, 8), busy: o.busy === true };
  return null;
}
