/**
 * Optional fingertip control using MediaPipe Hand Landmarker (BRD FR-010).
 * Runs fully on-device. Index fingertip = pointer, quick upward flick = jump,
 * thumb–index pinch = CUT.
 */
import type { HandLandmarker } from '@mediapipe/tasks-vision';

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm';
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export interface HandState {
  /** Index fingertip in normalised screen coords (0..1, y down), or null. */
  tip: { u: number; v: number } | null;
  pinching: boolean;
}

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private lastTs = -1;
  private lastTip: { u: number; v: number; t: number } | null = null;
  private wasPinching = false;
  private flickCooldown = 0;
  state: HandState = { tip: null, pinching: false };
  /** Edge-triggered gesture flags; read and clear each frame. */
  jumpQueued = false;
  cutQueued = false;

  static async create(): Promise<HandTracker> {
    const vision = await import('@mediapipe/tasks-vision');
    const base = import.meta.env.DEV ? WASM_CDN : new URL('./mediapipe', document.baseURI).href.replace(/\/$/, '');
    const fileset = await vision.FilesetResolver.forVisionTasks(base);
    const t = new HandTracker();
    const make = (delegate: 'GPU' | 'CPU') =>
      vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate },
        runningMode: 'VIDEO',
        numHands: 1,
      });
    try {
      t.landmarker = await make('GPU');
    } catch {
      t.landmarker = await make('CPU'); // no WebGL2: slower but works
    }
    return t;
  }

  /** Call ~15–30×/s with the current video frame. */
  update(video: HTMLVideoElement, mirror: boolean, now: number) {
    if (!this.landmarker || video.readyState < 2) return;
    const ts = Math.floor(now);
    if (ts <= this.lastTs) return;
    this.lastTs = ts;
    const res = this.landmarker.detectForVideo(video, ts);
    const lm = res.landmarks?.[0];
    if (!lm) {
      this.state = { tip: null, pinching: false };
      this.lastTip = null;
      return;
    }
    const tip = lm[8];
    const thumb = lm[4];
    const u = mirror ? 1 - tip.x : tip.x;
    const v = tip.y;
    const pinch = Math.hypot(tip.x - thumb.x, tip.y - thumb.y) < 0.055;

    // Flick: fingertip moves up fast.
    this.flickCooldown = Math.max(0, this.flickCooldown - 1);
    if (this.lastTip) {
      const dtS = Math.max(0.001, (now - this.lastTip.t) / 1000);
      const vy = (v - this.lastTip.v) / dtS; // negative = moving up
      if (vy < -1.6 && this.flickCooldown === 0) {
        this.jumpQueued = true;
        this.flickCooldown = 6;
      }
    }
    if (pinch && !this.wasPinching) this.cutQueued = true;
    this.wasPinching = pinch;
    this.lastTip = { u, v, t: now };
    this.state = { tip: { u, v }, pinching: pinch };
  }

  close() {
    this.landmarker?.close();
    this.landmarker = null;
  }
}
