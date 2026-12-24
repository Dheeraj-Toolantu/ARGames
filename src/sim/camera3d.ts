import { type V3, add, cross, dot, norm, scale, sub, v3 } from './vec';

/**
 * A pinhole camera in the sim frame (x right, y up, z downwind) and the maths
 * that turns phone orientation into one.
 */
export interface Cam {
  pos: V3;
  right: V3;
  up: V3;
  fwd: V3;
  /** Focal length in pixels. */
  f: number;
  w: number;
  h: number;
}

export interface Proj {
  x: number;
  y: number;
  /** Depth along the view direction, m. */
  z: number;
  /** Pixels per metre at this depth. */
  s: number;
}

export function project(c: Cam, p: V3): Proj | null {
  const d = sub(p, c.pos);
  const z = dot(d, c.fwd);
  if (z < 0.15) return null;
  const s = c.f / z;
  return { x: c.w / 2 + dot(d, c.right) * s, y: c.h / 2 - dot(d, c.up) * s, z, s };
}

/** Direction of the ray through screen pixel (sx, sy). */
export function rayAt(c: Cam, sx: number, sy: number): V3 {
  const x = (sx - c.w / 2) / c.f;
  const y = -(sy - c.h / 2) / c.f;
  return norm(add(add(c.fwd, scale(c.right, x)), scale(c.up, y)));
}

/** A camera at `pos` looking at `target` with the world up kept level. */
export function lookAt(pos: V3, target: V3, f: number, w: number, h: number): Cam {
  const fwd = norm(sub(target, pos), v3(0, 0, 1));
  let right = cross(v3(0, 1, 0), fwd);
  right = norm(right, v3(1, 0, 0));
  const up = cross(fwd, right);
  return { pos, right, up, fwd, f, w, h };
}

/** Clip a 3D segment to the camera's near plane and project it. */
export function projectSeg(c: Cam, a: V3, b: V3): [Proj, Proj] | null {
  const near = 0.2;
  const za = dot(sub(a, c.pos), c.fwd);
  const zb = dot(sub(b, c.pos), c.fwd);
  if (za < near && zb < near) return null;
  let p = a;
  let q = b;
  if (za < near) p = add(a, scale(sub(b, a), (near - za) / (zb - za)));
  if (zb < near) q = add(b, scale(sub(a, b), (near - zb) / (za - zb)));
  const pa = project(c, p);
  const pb = project(c, q);
  return pa && pb ? [pa, pb] : null;
}

// ------------------------------------------------------------- phone orientation

export interface Basis {
  fwd: V3;
  up: V3;
  right: V3;
}

/**
 * Camera basis in an east-north-up frame from DeviceOrientation angles
 * (degrees) and the screen rotation angle. R = Rz(α)·Rx(β)·Ry(γ) maps device
 * axes to the earth frame; the rear camera looks along device −Z.
 */
export function deviceBasis(alpha: number, beta: number, gamma: number, screenAngle = 0): Basis {
  const D = Math.PI / 180;
  const cX = Math.cos(beta * D), sX = Math.sin(beta * D);
  const cY = Math.cos(gamma * D), sY = Math.sin(gamma * D);
  const cZ = Math.cos(alpha * D), sZ = Math.sin(alpha * D);
  const dx = v3(cZ * cY - sZ * sX * sY, cY * sZ + cZ * sX * sY, -cX * sY);
  const dy = v3(-cX * sZ, cZ * cX, sX);
  const dz = v3(cY * sZ * sX + cZ * sY, sZ * sY - cZ * cY * sX, cX * cY);
  const fwd = scale(dz, -1);
  const a = (((screenAngle % 360) + 360) % 360);
  // Screen "up" and "right" follow how the phone is turned.
  let up = dy;
  let right = dx;
  if (a === 90) {
    up = dx;
    right = scale(dy, -1);
  } else if (a === 270) {
    up = scale(dx, -1);
    right = dy;
  } else if (a === 180) {
    up = scale(dy, -1);
    right = scale(dx, -1);
  }
  return { fwd, up, right };
}

/** Compass-style heading (radians, clockwise from the frame's north) of a direction. */
export const headingOf = (v: V3) => Math.atan2(v.x, v.y);

/** East-north-up → sim frame, where `h0` is the heading the player faces (downwind). */
export function enuToSim(v: V3, h0: number): V3 {
  const s = Math.sin(h0);
  const c = Math.cos(h0);
  return { x: v.x * c - v.y * s, y: v.z, z: v.x * s + v.y * c };
}

/** Pitch of a sim-frame direction above the horizon, degrees. */
export const pitchOf = (v: V3) => (Math.asin(Math.max(-1, Math.min(1, v.y))) * 180) / Math.PI;

/** Focal length in screen pixels for a camera video drawn "cover" into w×h. */
export function videoFocal(vw: number, vh: number, w: number, h: number, longFovDeg = 64) {
  const long = Math.max(vw, vh) || 1;
  const fVideo = long / 2 / Math.tan(((longFovDeg / 2) * Math.PI) / 180);
  const sc = Math.max(w / (vw || 1), h / (vh || 1));
  return fVideo * sc;
}
