import { type V3, len, sub } from './vec';

/**
 * Approximate obstacle volumes (BRD §10–11). In 3D mode they are placed in the
 * virtual scene; in AR they come from the camera's sky detection (ar-map.ts)
 * and are only approximations, with a confidence value.
 */
export type ObstacleKind = 'building' | 'tree' | 'unknown';

export interface BoxObstacle {
  kind: 'building' | 'unknown';
  id: string;
  min: V3;
  max: V3;
  /** 0..1: how sure we are it is there and what it is. */
  confidence: number;
}

export interface TreeObstacle {
  kind: 'tree';
  id: string;
  /** Trunk: base centre (x, z), radius and height, m. */
  trunk: { x: number; z: number; r: number; h: number };
  /** Canopy: a sphere (centre, radius). */
  canopy: { c: V3; r: number };
  confidence: number;
}

export type Obstacle = BoxObstacle | TreeObstacle;

export interface Contact {
  obstacle: Obstacle;
  /** Outward normal at the contact. */
  n: V3;
  /** Penetration depth (m); > 0 = overlapping. */
  depth: number;
  /** Which part was hit. */
  part: 'wall' | 'roof' | 'canopy' | 'trunk';
}

/** Overlap between a sphere (centre p, radius r) and one obstacle, or null. */
export function contactWith(p: V3, r: number, o: Obstacle): Contact | null {
  if (o.kind === 'tree') {
    const c = o.canopy;
    const d = sub(p, c.c);
    const l = len(d);
    if (l < c.r + r) {
      const n = l > 1e-6 ? { x: d.x / l, y: d.y / l, z: d.z / l } : { x: 0, y: 1, z: 0 };
      return { obstacle: o, n, depth: c.r + r - l, part: 'canopy' };
    }
    const t = o.trunk;
    if (p.y < t.h) {
      const dx = p.x - t.x;
      const dz = p.z - t.z;
      const l2 = Math.hypot(dx, dz);
      if (l2 < t.r + r) {
        const n = l2 > 1e-6 ? { x: dx / l2, y: 0, z: dz / l2 } : { x: 1, y: 0, z: 0 };
        return { obstacle: o, n, depth: t.r + r - l2, part: 'trunk' };
      }
    }
    return null;
  }
  // Box: closest point on the box to the sphere centre.
  const q = { x: clampN(p.x, o.min.x, o.max.x), y: clampN(p.y, o.min.y, o.max.y), z: clampN(p.z, o.min.z, o.max.z) };
  const d = sub(p, q);
  const l = len(d);
  if (l > r) return null;
  if (l > 1e-6) return { obstacle: o, n: { x: d.x / l, y: d.y / l, z: d.z / l }, depth: r - l, part: d.y > Math.abs(d.x) && d.y > Math.abs(d.z) ? 'roof' : 'wall' };
  // Centre inside the box: push out through the nearest face.
  const faces: [number, V3, 'wall' | 'roof'][] = [
    [p.x - o.min.x, { x: -1, y: 0, z: 0 }, 'wall'],
    [o.max.x - p.x, { x: 1, y: 0, z: 0 }, 'wall'],
    [o.max.y - p.y, { x: 0, y: 1, z: 0 }, 'roof'],
    [p.z - o.min.z, { x: 0, y: 0, z: -1 }, 'wall'],
    [o.max.z - p.z, { x: 0, y: 0, z: 1 }, 'wall'],
  ];
  faces.sort((a, b) => a[0] - b[0]);
  return { obstacle: o, n: faces[0][1], depth: faces[0][0] + r, part: faces[0][2] };
}

export function firstContact(p: V3, r: number, list: Obstacle[]): Contact | null {
  let best: Contact | null = null;
  for (const o of list) {
    const c = contactWith(p, r, o);
    if (c && (!best || c.depth > best.depth)) best = c;
  }
  return best;
}

/** Distance from p to the surface of the nearest obstacle (for proximity warnings). */
export function clearance(p: V3, list: Obstacle[]): { d: number; o: Obstacle | null } {
  let d = Infinity;
  let o: Obstacle | null = null;
  for (const ob of list) {
    let dd: number;
    if (ob.kind === 'tree') {
      dd = Math.min(len(sub(p, ob.canopy.c)) - ob.canopy.r, p.y < ob.trunk.h ? Math.hypot(p.x - ob.trunk.x, p.z - ob.trunk.z) - ob.trunk.r : Infinity);
    } else {
      const q = { x: clampN(p.x, ob.min.x, ob.max.x), y: clampN(p.y, ob.min.y, ob.max.y), z: clampN(p.z, ob.min.z, ob.max.z) };
      dd = len(sub(p, q));
    }
    if (dd < d) {
      d = dd;
      o = ob;
    }
  }
  return { d, o };
}

/** Footprint for wind effects: centre (x, z), half-size along x and z, top height, porosity (trees let air through). */
export function footprint(o: Obstacle) {
  if (o.kind === 'tree') {
    const c = o.canopy;
    return { x: c.c.x, z: c.c.z, hx: c.r, hz: c.r, top: c.c.y + c.r, block: 0.5 };
  }
  return { x: (o.min.x + o.max.x) / 2, z: (o.min.z + o.max.z) / 2, hx: (o.max.x - o.min.x) / 2, hz: (o.max.z - o.min.z) / 2, top: o.max.y, block: 0.75 };
}

export const obstacleLabel = (o: Obstacle) => (o.kind === 'tree' ? 'Tree' : o.kind === 'building' ? 'Building' : 'Obstacle');

function clampN(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}
