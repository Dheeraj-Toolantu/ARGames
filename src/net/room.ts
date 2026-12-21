import { Peer, type DataConnection, type PeerOptions } from 'peerjs';
import { isNetMsg, type NetMsg } from './protocol';

/**
 * Peer-to-peer room for Friend Battles (WebRTC data channel via PeerJS).
 * The PeerJS cloud only introduces the two phones; game data then flows
 * directly between them (or through PeerJS's free TURN relay when a
 * network blocks direct connections). No game server to run.
 *
 * To use your own signalling server, set VITE_PEER_HOST / VITE_PEER_PORT /
 * VITE_PEER_PATH / VITE_PEER_SECURE at build time (see `npm run peer-server`).
 */

export type RoomStatus = 'waiting' | 'connected' | 'closed';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PREFIX = 'gykite-v1-';
export const CODE_LENGTH = 5;

export function makeCode(rand: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < CODE_LENGTH; i++) s += ALPHABET[Math.floor(rand() * ALPHABET.length)];
  return s;
}

export function normaliseCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/I|L/g, '1').slice(0, CODE_LENGTH);
}

export const isValidCode = (c: string) => c.length === CODE_LENGTH && [...c].every((ch) => ALPHABET.includes(ch));

function peerOptions(): PeerOptions {
  const opts: PeerOptions = { debug: 0 };
  // Runtime override (used by automated tests); otherwise build-time env.
  let o: Partial<PeerOptions> | null = null;
  try {
    o = JSON.parse(localStorage.getItem('gy.peerServer') ?? 'null');
  } catch {
    /* ignore */
  }
  const env = import.meta.env;
  if (o) Object.assign(opts, o);
  else if (env.VITE_PEER_HOST) {
    opts.host = env.VITE_PEER_HOST;
    opts.port = Number(env.VITE_PEER_PORT || 443);
    opts.path = env.VITE_PEER_PATH || '/';
    opts.secure = env.VITE_PEER_SECURE !== 'false';
  }
  return opts;
}

type Listener = (m: NetMsg) => void;

export class Room {
  status: RoomStatus = 'waiting';
  lastHeard = 0;
  rtt = 0;
  private conn: DataConnection | null = null;
  private listeners = new Set<Listener>();
  private statusListeners = new Set<(s: RoomStatus) => void>();
  private timer = 0;

  private constructor(
    private peer: Peer,
    readonly role: 'host' | 'guest',
    readonly code: string,
  ) {
    peer.on('disconnected', () => {
      // Lost the signalling server only; the data channel may still be fine.
      if (!peer.destroyed) peer.reconnect();
    });
    this.timer = window.setInterval(() => {
      if (this.conn?.open) this.send({ t: 'ping', ts: performance.now() });
    }, 1000);
  }

  /** Create a room and wait for the signalling server to register its code. */
  static create(): Promise<Room> {
    return new Promise((resolve, reject) => {
      let tries = 0;
      const attempt = () => {
        const code = makeCode();
        const peer = new Peer(PREFIX + code.toLowerCase(), peerOptions());
        let settled = false;
        peer.on('open', () => {
          settled = true;
          const room = new Room(peer, 'host', code);
          peer.on('connection', (c) => room.accept(c));
          resolve(room);
        });
        peer.on('error', (err: Error & { type?: string }) => {
          if (settled) return;
          peer.destroy();
          if (err.type === 'unavailable-id' && ++tries < 4) return attempt();
          reject(new Error(friendlyError(err)));
        });
      };
      attempt();
    });
  }

  /** Join a friend's room by code. */
  static join(code: string): Promise<Room> {
    return new Promise((resolve, reject) => {
      const peer = new Peer(peerOptions());
      let done = false;
      const fail = (msg: string) => {
        if (done) return;
        done = true;
        peer.destroy();
        reject(new Error(msg));
      };
      const timeout = window.setTimeout(() => fail('Could not reach that room. Check the code and your internet.'), 20000);
      peer.on('error', (err: Error & { type?: string }) => fail(friendlyError(err)));
      peer.on('open', () => {
        const conn = peer.connect(PREFIX + code.toLowerCase(), { reliable: true, serialization: 'json' });
        conn.on('open', () => {
          if (done) return;
          done = true;
          clearTimeout(timeout);
          const room = new Room(peer, 'guest', code);
          room.attach(conn);
          resolve(room);
        });
        conn.on('error', () => fail('Connection to your friend failed.'));
      });
    });
  }

  private accept(c: DataConnection) {
    // One friend per room.
    if (this.conn?.open) {
      c.on('open', () => c.close());
      return;
    }
    c.on('open', () => this.attach(c));
  }

  private attach(c: DataConnection) {
    this.conn = c;
    this.lastHeard = performance.now();
    this.setStatus('connected');
    c.on('data', (d) => {
      this.lastHeard = performance.now();
      if (!isNetMsg(d)) return;
      if (d.t === 'ping') return this.send({ t: 'pong', ts: d.ts });
      if (d.t === 'pong') {
        this.rtt = performance.now() - d.ts;
        return;
      }
      this.listeners.forEach((l) => l(d));
    });
    c.on('close', () => {
      if (this.conn !== c) return;
      this.conn = null;
      // A host can wait for the friend to reconnect; a guest's room is gone.
      this.setStatus(this.role === 'host' && !this.peer.destroyed ? 'waiting' : 'closed');
    });
  }

  private setStatus(s: RoomStatus) {
    this.status = s;
    this.statusListeners.forEach((l) => l(s));
  }

  send(m: NetMsg) {
    if (this.conn?.open) this.conn.send(m);
  }

  on(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  onStatus(l: (s: RoomStatus) => void): () => void {
    this.statusListeners.add(l);
    return () => this.statusListeners.delete(l);
  }

  /** True if we heard from the friend in the last few seconds. */
  alive(ms = 6000): boolean {
    return !!this.conn?.open && performance.now() - this.lastHeard < ms;
  }

  close() {
    try {
      this.send({ t: 'bye' });
    } catch {
      /* ignore */
    }
    clearInterval(this.timer);
    this.listeners.clear();
    this.statusListeners.clear();
    window.setTimeout(() => {
      this.conn?.close();
      this.peer.destroy();
    }, 150);
    this.status = 'closed';
  }
}

function friendlyError(err: Error & { type?: string }): string {
  switch (err.type) {
    case 'peer-unavailable':
      return 'Room not found. Check the code, and make sure your friend is still in the room.';
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed':
      return 'Could not reach the battle server. Check your internet connection.';
    case 'browser-incompatible':
      return 'This browser does not support online battles.';
    default:
      return 'Connection problem: ' + (err.message || err.type || 'unknown');
  }
}
