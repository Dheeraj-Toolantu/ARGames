import type { WildKite } from './spawns';

/** Only kites that popped up this recently count as "just appeared". */
export const FRESH_MS = 90_000;

/**
 * Decides which wild kites are new since the last look, so the app can buzz
 * and chime once per kite. Spawns are the same for everyone at the same place
 * and time, so every nearby player gets the same alert at the same moment.
 */
export class SpawnWatch {
  private seen = new Set<string>();

  /** Kites in `list` not seen before. Ones that appeared long ago (e.g. when the app opens) are noted silently. */
  update(list: WildKite[], now: number): WildKite[] {
    const fresh: WildKite[] = [];
    for (const w of list) {
      if (this.seen.has(w.id)) continue;
      this.seen.add(w.id);
      if (w.appears == null || now - w.appears <= FRESH_MS) fresh.push(w);
    }
    if (this.seen.size > 600) this.seen = new Set([...this.seen].slice(-300));
    return fresh;
  }

  has(id: string) {
    return this.seen.has(id);
  }
}

/** Compass direction from a to b, e.g. "NE". */
export function bearingName(a: { lat: number; lng: number }, b: { lat: number; lng: number }): string {
  const y = b.lat - a.lat;
  const x = (b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180);
  const deg = ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360;
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
}
