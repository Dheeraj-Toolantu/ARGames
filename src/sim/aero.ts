import { type V3, dot, norm, scale, sub, len } from './vec';
import type { KiteProfile } from './profiles';

/** Air density at sea level, kg/m³. */
export const RHO = 1.225;
export const G = 9.81;
const DEG = Math.PI / 180;

/**
 * Lift and drag coefficients across the angle of attack (BRD §6.3). A flat-plate
 * style curve, CL = k·sin(2α), with a stall: past the critical angle lift falls
 * away and drag rises. Negative angles give negative lift.
 */
export function coeffs(alpha: number, p: KiteProfile): { cl: number; cd: number; stalled: boolean } {
  const a = Math.abs(alpha);
  const crit = p.stallDeg * DEG;
  let cl = p.clK * Math.sin(2 * a);
  let cd = p.cd0 + p.cdK * Math.sin(a) ** 2;
  const stalled = a > crit;
  if (stalled) {
    // Past the critical angle the flow separates: the sail acts like a flat
    // plate (normal force only, CN ≈ 1.15), so lift falls and drag rises.
    const k = Math.min(1, (a - crit) / (12 * DEG));
    const plateCl = 1.15 * Math.sin(a) * Math.cos(a);
    cl = cl * (1 - k) + plateCl * k;
    cd += 0.12 * k;
  }
  return { cl: Math.sign(alpha) * cl, cd, stalled };
}

export interface Aero {
  lift: V3;
  drag: V3;
  /** Angle of attack, radians. */
  alpha: number;
  cl: number;
  cd: number;
  /** Dynamic pressure ½ρV², Pa. */
  q: number;
  /** Relative airflow speed, m/s. */
  vrel: number;
  stalled: boolean;
}

/**
 * Aerodynamic force on the sail from the relative airflow Vrel = Vair − Vkite
 * (BRD §6.2): L = ½ρV²·A·CL perpendicular to the flow, D = ½ρV²·A·CD along it.
 * `normal` is the sail's face normal (pointing downwind side); `eff` scales the
 * force (canopy inflation, a luffing sail on a slack line).
 */
export function aeroForce(vrel: V3, normal: V3, p: KiteProfile, eff = 1): Aero {
  const V = len(vrel);
  if (V < 1e-4) return { lift: { x: 0, y: 0, z: 0 }, drag: { x: 0, y: 0, z: 0 }, alpha: 0, cl: 0, cd: 0, q: 0, vrel: 0, stalled: false };
  const f = scale(vrel, 1 / V);
  const s = Math.max(-1, Math.min(1, dot(f, normal)));
  const alpha = Math.asin(s);
  const { cl, cd, stalled } = coeffs(alpha, p);
  const q = 0.5 * RHO * V * V;
  const qa = q * p.area * eff;
  // Lift acts at right angles to the flow, on the side the sail faces.
  const liftDir = norm(sub(normal, scale(f, s)));
  // cl carries the sign: a negative angle pushes the other way.
  return { lift: scale(liftDir, qa * cl), drag: scale(f, qa * cd), alpha, cl, cd, q, vrel: V, stalled };
}
