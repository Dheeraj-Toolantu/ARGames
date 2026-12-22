/**
 * Shared wild-kite catches. Wild kites are the same for everyone standing in
 * the same place (world/spawns.ts), so once one player catches a kite it must
 * vanish for everyone else too. Each catch is one tiny Firestore document:
 *
 *   kiteCatches/{w_band_cx_cy_win}   { cell, win, at, expireAt }
 *
 * It says only that the kite is gone: not who caught it, and no position
 * beyond the ~2 km cell (the spawn spot itself is public anyway). The first
 * catch wins: the security rules (firebase/kite-nearby.rules) allow creating
 * the document once and never changing it. Documents expire with the spawn.
 */
import { CELL_DEG } from './nearby';
import { SPAWN_WINDOW_MS } from '../world/spawns';

/** Firestore document id for a wild kite id ("w:19:1:2:3" -> "w_19_1_2_3"); null for kites that aren't shared. */
export function catchDocId(wildId: string): string | null {
  return /^w(:-?\d{1,9}){3}:\d{1,9}$/.test(wildId) ? wildId.replace(/:/g, '_') : null;
}

/** The spawn window a wild kite id belongs to. */
export function windowOf(wildId: string): number {
  return Number(wildId.split(':')[4]);
}

/** The ~2 km cell a point is filed under (same grid as Nearby Players). */
export function cellKey(lat: number, lng: number): string {
  return `${Math.floor(lat / CELL_DEG)}:${Math.floor(lng / CELL_DEG)}`;
}

export type ClaimResult = 'won' | 'taken' | 'offline';

export interface CatchBoard {
  /** Watch these cells; onChange gets the ids (wild kite ids) caught by anyone. */
  watch(cells: string[]): void;
  onChange: (caught: Set<string>) => void;
  /** Claim a kite you just caught. 'taken' = someone else was first. */
  claim(w: { id: string; lat: number; lng: number }): Promise<ClaimResult>;
  /** Already caught by someone? */
  isTaken(wildId: string): Promise<boolean>;
  close(): void;
}

/** Keep a catch document a little past the end of its spawn window. */
export const catchExpiry = (win: number) => (win + 1) * SPAWN_WINDOW_MS + 5 * 60 * 1000;

export async function firebaseCatches(conn: Promise<import('./fb').FbConn>): Promise<CatchBoard> {
  const { fs, db } = await conn;
  const col = fs.collection(db, 'kiteCatches');
  let key = '';
  let unwatch: (() => void) | null = null;
  const ref = (docId: string) => fs.doc(col, docId);
  const exists = async (docId: string) => {
    try {
      return (await fs.getDoc(ref(docId))).exists();
    } catch {
      return false;
    }
  };
  const board: CatchBoard = {
    onChange: () => {},
    watch(cells) {
      const k = [...cells].sort().join(',');
      if (k === key) return;
      key = k;
      unwatch?.();
      unwatch = null;
      if (!cells.length) return;
      unwatch = fs.onSnapshot(
        fs.query(col, fs.where('cell', 'in', cells.slice(0, 10))),
        (snap) => {
          const ids = new Set<string>();
          snap.forEach((d) => ids.add(d.id.replace(/_/g, ':')));
          board.onChange(ids);
        },
        (e) => console.warn('catches: watch failed', e),
      );
    },
    async claim(w) {
      const docId = catchDocId(w.id);
      if (!docId) return 'offline';
      const win = windowOf(w.id);
      const write = fs.setDoc(ref(docId), { cell: cellKey(w.lat, w.lng), win, at: fs.serverTimestamp(), expireAt: fs.Timestamp.fromMillis(catchExpiry(win)) });
      try {
        // Offline writes only settle once the server answers: don't wait forever.
        const done = await Promise.race([write.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 6000))]);
        return done ? 'won' : 'offline';
      } catch {
        // Refused: someone created it first (or the rules aren't published yet).
        return (await exists(docId)) ? 'taken' : 'offline';
      }
    },
    async isTaken(wildId) {
      const docId = catchDocId(wildId);
      return docId ? exists(docId) : false;
    },
    close() {
      unwatch?.();
      unwatch = null;
      key = '';
    },
  };
  return board;
}
