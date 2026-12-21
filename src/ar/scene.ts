/**
 * Lightweight on-device scene understanding (BRD section 6).
 *
 * Runs on a small, downscaled camera frame (e.g. 80x60) every ~150 ms. It is a
 * colour + connectivity heuristic, not a trained model: it finds the sky
 * region connected to the top of the frame, then labels the rest as clouds,
 * vegetation, buildings or ground. Good enough to decide where kites may fly
 * and where coins may spawn; frames never leave the device.
 */

export const SKY = 1;
export const CLOUD = 2;
export const VEGETATION = 3;
export const BUILDING = 4;
export const GROUND = 5;

export interface SceneResult {
  width: number;
  height: number;
  /** Per-pixel class labels (0 = unknown). */
  labels: Uint8Array;
  /** Smoothed sky probability per pixel, 0..1. */
  skyProb: Float32Array;
  /** Fraction of the frame per class. */
  fractions: { sky: number; clouds: number; vegetation: number; buildings: number; ground: number };
  /** 0..1 confidence that there is enough open sky to play. */
  confidence: number;
  /** Mean brightness 0..1 (low-light check). */
  brightness: number;
}

function hsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return [h, s, max / 255];
}

function isSkyColour(h: number, s: number, v: number): boolean {
  const blue = h >= 175 && h <= 255 && s > 0.1 && v > 0.35;
  const overcast = s < 0.16 && v > 0.62; // white/grey cloud cover
  const dusk = (h >= 255 || h <= 40) && s < 0.45 && v > 0.55; // sunset glow
  return blue || overcast || dusk;
}

export class SceneAnalyzer {
  private prob: Float32Array | null = null;

  constructor(private smoothing = 0.55) {}

  reset() {
    this.prob = null;
  }

  analyze(img: { data: Uint8ClampedArray; width: number; height: number }): SceneResult {
    const { data, width: w, height: h } = img;
    const n = w * h;
    const H = new Float32Array(n);
    const S = new Float32Array(n);
    const V = new Float32Array(n);
    let bright = 0;
    for (let i = 0; i < n; i++) {
      const [hh, ss, vv] = hsv(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
      H[i] = hh;
      S[i] = ss;
      V[i] = vv;
      bright += vv;
    }

    // Flood fill sky-coloured pixels connected to the top row, refusing to
    // cross hard edges (so a white wall below a tree line isn't "sky").
    const sky = new Uint8Array(n);
    const stack: number[] = [];
    for (let x = 0; x < w; x++) {
      if (isSkyColour(H[x], S[x], V[x])) {
        sky[x] = 1;
        stack.push(x);
      }
    }
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w;
      const y = (i / w) | 0;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of nb) {
        if (j < 0 || sky[j]) continue;
        if (!isSkyColour(H[j], S[j], V[j])) continue;
        const edge = Math.abs(V[j] - V[i]) + Math.abs(S[j] - S[i]) * 0.7;
        if (edge > 0.14) continue;
        sky[j] = 1;
        stack.push(j);
      }
    }

    // Clouds: bright, low-saturation blobs touching the sky in the upper part
    // of the frame join the sky (kites fly in front of clouds).
    for (let i = 0; i < n; i++) if (sky[i]) stack.push(i);
    const cloudLimit = Math.floor(h * 0.7);
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w;
      const y = (i / w) | 0;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < cloudLimit - 1 ? i + w : -1];
      for (const j of nb) {
        if (j < 0 || sky[j]) continue;
        if (!(S[j] < 0.2 && V[j] > 0.72)) continue;
        sky[j] = 1;
        stack.push(j);
      }
    }

    // Temporal smoothing so the mask doesn't flicker (BRD 6.2 step 14).
    if (!this.prob || this.prob.length !== n) {
      this.prob = new Float32Array(n);
      for (let i = 0; i < n; i++) this.prob[i] = sky[i];
    } else {
      const k = this.smoothing;
      for (let i = 0; i < n; i++) this.prob[i] = this.prob[i] * k + sky[i] * (1 - k);
    }

    const labels = new Uint8Array(n);
    const count = [0, 0, 0, 0, 0, 0];
    let topSky = 0;
    const topRows = Math.max(1, Math.floor(h / 2));
    for (let i = 0; i < n; i++) {
      const y = (i / w) | 0;
      let c: number;
      if (this.prob[i] >= 0.5) {
        c = S[i] < 0.18 && V[i] > 0.7 ? CLOUD : SKY;
        if (y < topRows) topSky++;
      } else if (H[i] >= 60 && H[i] <= 170 && S[i] > 0.15 && V[i] > 0.08) {
        c = VEGETATION;
      } else if (y >= h * 0.72) {
        c = GROUND;
      } else {
        c = BUILDING;
      }
      labels[i] = c;
      count[c]++;
    }

    const skyFrac = (count[SKY] + count[CLOUD]) / n;
    const brightness = bright / n;
    // Confidence: how much of the upper half is open sky, penalised in low light.
    const openness = topSky / (topRows * w);
    const lowLight = brightness < 0.18 ? 0.4 : 1;
    const confidence = Math.min(1, openness * 1.5) * lowLight;

    return {
      width: w,
      height: h,
      labels,
      skyProb: this.prob,
      fractions: {
        sky: count[SKY] / n,
        clouds: count[CLOUD] / n,
        vegetation: count[VEGETATION] / n,
        buildings: count[BUILDING] / n,
        ground: count[GROUND] / n,
      },
      confidence: skyFrac > 0 ? confidence : 0,
      brightness,
    };
  }
}

/** True if the normalised view point (u right, v down, 0..1) is open sky. */
export function isSkyAt(scene: SceneResult, u: number, v: number): boolean {
  const x = Math.min(scene.width - 1, Math.max(0, Math.floor(u * scene.width)));
  const y = Math.min(scene.height - 1, Math.max(0, Math.floor(v * scene.height)));
  return scene.skyProb[y * scene.width + x] >= 0.5;
}
