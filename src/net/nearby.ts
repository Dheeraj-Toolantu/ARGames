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
 * Transport: Supabase Realtime presence + broadcast channels (no database
 * tables). Each phone joins the 4 nearest ~2 km map cells.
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

export interface ChannelHandle {
  update(me: NearbyProfile): void;
  send(m: NearbyMsg): void;
  leave(): void;
}

export interface NearbyTransport {
  join(channel: string, me: NearbyProfile, on: { presence: (list: NearbyProfile[]) => void; message: (m: NearbyMsg) => void }): ChannelHandle;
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
  ].map(([y, x]) => `gykite-nearby:${y}:${x}`);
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

/** Keeps our presence in the right cells and gathers everyone else's. */
export class Nearby {
  players: NearbyPlayer[] = [];
  onPlayers: (list: NearbyPlayer[]) => void = () => {};
  onMessage: (m: NearbyMsg) => void = () => {};
  private channels = new Map<string, { h: ChannelHandle; list: NearbyProfile[] }>();
  private here: { lat: number; lng: number } | null = null;
  private me: NearbyProfile | null = null;
  private lastSent = 0;
  private seen = new Map<string, number>();
  private timer: ReturnType<typeof setInterval>;

  constructor(
    readonly id: string,
    private transport: NearbyTransport,
    private profile: () => Pick<NearbyProfile, 'name' | 'avatar' | 'rank' | 'kite'>,
  ) {
    this.timer = setInterval(() => this.refresh(true), REFRESH_MS);
  }

  /** Call with each GPS fix; pass null to stop sharing (e.g. moving too fast). */
  setPosition(pos: { lat: number; lng: number } | null) {
    if (!pos) {
      this.here = null;
      this.leaveAll();
      this.emit();
      return;
    }
    this.here = { lat: pos.lat, lng: pos.lng };
    this.refresh(false);
  }

  send(m: NearbyMsg) {
    for (const { h } of this.channels.values()) h.send(m);
  }

  stop() {
    clearInterval(this.timer);
    this.leaveAll();
    this.transport.close();
    this.players = [];
  }

  private refresh(force: boolean) {
    if (!this.here) return;
    const f = fuzz(this.here.lat, this.here.lng);
    const moved = !this.me || this.me.lat !== f.lat || this.me.lng !== f.lng;
    const now = Date.now();
    if (!moved && !force && now - this.lastSent < REFRESH_MS) {
      this.emit();
      return;
    }
    this.me = { id: this.id, ...this.profile(), lat: f.lat, lng: f.lng, at: now };
    this.lastSent = now;
    const want = new Set(cellsFor(this.here.lat, this.here.lng));
    for (const [name, c] of this.channels) {
      if (!want.has(name)) {
        c.h.leave();
        this.channels.delete(name);
      }
    }
    for (const name of want) {
      const cur = this.channels.get(name);
      if (cur) cur.h.update(this.me);
      else {
        const entry = { h: null as unknown as ChannelHandle, list: [] as NearbyProfile[] };
        entry.h = this.transport.join(name, this.me, {
          presence: (list) => {
            entry.list = list;
            this.emit();
          },
          message: (m) => {
            if (m.to !== this.id) return;
            // Messages go out on every shared cell: deliver each one only once.
            const key = m.t === 'challenge' ? `c:${m.from.id}:${m.code}` : `d:${m.from}:${m.code}`;
            const now = Date.now();
            for (const [k, t] of this.seen) if (now - t > 120_000) this.seen.delete(k);
            if (this.seen.has(key)) return;
            this.seen.set(key, now);
            this.onMessage(m);
          },
        });
        this.channels.set(name, entry);
      }
    }
    this.emit();
  }

  private leaveAll() {
    for (const c of this.channels.values()) c.h.leave();
    this.channels.clear();
    this.me = null;
  }

  private emit() {
    this.players = this.here ? mergeNearby([...this.channels.values()].map((c) => c.list), this.id, this.here, Date.now()) : [];
    this.onPlayers(this.players);
  }
}

// ---------------------------------------------------------------- transports

/** Supabase Realtime (presence + broadcast). Loaded only when the feature is on. */
export async function supabaseTransport(url: string, key: string, myId: string): Promise<NearbyTransport> {
  const { createClient } = await import('@supabase/supabase-js');
  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, realtime: { params: { eventsPerSecond: 5 } } });
  return {
    join(name, me, on) {
      let current = me;
      const ch = sb.channel(name, { config: { presence: { key: myId, enabled: true }, broadcast: { self: false } } });
      ch.on('presence', { event: 'sync' }, () => {
        const state = ch.presenceState();
        const list: NearbyProfile[] = [];
        for (const metas of Object.values(state)) {
          const p = cleanProfile(metas[metas.length - 1]);
          if (p) list.push(p);
        }
        on.presence(list);
      });
      ch.on('broadcast', { event: 'msg' }, ({ payload }) => {
        const m = cleanMsg(payload);
        if (m) on.message(m);
      });
      ch.subscribe((status) => {
        if (status === 'SUBSCRIBED') void ch.track(current);
      });
      return {
        update(next) {
          current = next;
          void ch.track(next);
        },
        send(m) {
          void ch.send({ type: 'broadcast', event: 'msg', payload: m });
        },
        leave() {
          void ch.untrack().finally(() => sb.removeChannel(ch));
        },
      };
    },
    close() {
      void sb.removeAllChannels();
    },
  };
}

/**
 * Development-only transport: a tiny WebSocket relay (scripts/nearby-relay.mjs)
 * with the same behaviour, so the feature can be tested without a Supabase project.
 */
export function relayTransport(wsUrl: string, myId: string): NearbyTransport {
  const ws = new WebSocket(wsUrl);
  const handlers = new Map<string, { presence: (l: NearbyProfile[]) => void; message: (m: NearbyMsg) => void }>();
  const queue: string[] = [];
  const out = (o: object) => {
    const s = JSON.stringify(o);
    if (ws.readyState === WebSocket.OPEN) ws.send(s);
    else queue.push(s);
  };
  ws.onopen = () => queue.splice(0).forEach((s) => ws.send(s));
  ws.onmessage = (e) => {
    const d = JSON.parse(String(e.data));
    const h = handlers.get(d.ch);
    if (!h) return;
    if (d.op === 'presence') h.presence((d.list as unknown[]).map(cleanProfile).filter((p): p is NearbyProfile => !!p));
    if (d.op === 'msg') {
      const m = cleanMsg(d.msg);
      if (m) h.message(m);
    }
  };
  return {
    join(name, me, on) {
      handlers.set(name, on);
      out({ op: 'join', ch: name, id: myId, me });
      return {
        update: (next) => out({ op: 'update', ch: name, id: myId, me: next }),
        send: (m) => out({ op: 'send', ch: name, msg: m }),
        leave: () => {
          handlers.delete(name);
          out({ op: 'leave', ch: name, id: myId });
        },
      };
    },
    close: () => ws.close(),
  };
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
