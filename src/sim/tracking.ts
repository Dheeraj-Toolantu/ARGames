/**
 * AR tracking monitor (BRD §10.3, FR-020, AC-10/AC-11). Pure logic: the
 * session feeds it what the device reports each frame, and it says whether
 * flying may continue. It pauses fast (0.5 s of bad data) and resumes only
 * after 1.2 s of good data, so play never flickers on and off.
 *
 * A phone browser has no ARCore tracking state, so "tracking" here means: the
 * motion sensors are live, the camera image is updating, there is enough light
 * to see the sky, and the phone is being held still (the player isn't walking).
 */

export type TrackReason = 'sensors' | 'camera' | 'dark' | 'moving' | 'hidden';

export interface TrackInput {
  /** Seconds since the last orientation event. */
  orientAge: number;
  /** Seconds since the camera image last changed. */
  cameraAge: number;
  /** Average image brightness 0..1 (from the scene analyser). */
  brightness: number;
  /** Recent acceleration variation (m/s², gravity removed), from devicemotion. */
  shake: number;
  hidden: boolean;
}

export const TRACK_TEXT: Record<TrackReason, { icon: string; title: string; text: string; offer3d?: boolean }> = {
  sensors: { icon: '🧭', title: 'Motion sensors stopped', text: 'Your phone stopped sending its direction. Hold it up again, or switch to 3D.', offer3d: true },
  camera: { icon: '📷', title: 'Camera paused', text: 'The camera image stopped updating. Uncover the lens and hold steady.' },
  dark: { icon: '🌙', title: 'Too dark to track', text: 'There isn’t enough light to see the sky. Move to a brighter spot, or play in 3D instead.', offer3d: true },
  moving: { icon: '🚶', title: 'Please stand still', text: 'You seem to be walking or shaking the phone. Stand still in a safe place to keep flying.' },
  hidden: { icon: '⏸️', title: 'Paused', text: 'The game was in the background.' },
};

export class TrackingMonitor {
  ok = true;
  reason: TrackReason | null = null;
  private bad = 0;
  private good = 0;
  /** Seconds since tracking was last OK. */
  lostFor = 0;

  constructor(
    public loseAfter = 0.5,
    public regainAfter = 1.2,
  ) {}

  /** What's wrong right now, worst first, or null. */
  static check(i: TrackInput): TrackReason | null {
    if (i.hidden) return 'hidden';
    if (i.orientAge > 1.0) return 'sensors';
    if (i.cameraAge > 1.5) return 'camera';
    if (i.brightness < 0.12) return 'dark';
    if (i.shake > 2.6) return 'moving';
    return null;
  }

  update(i: TrackInput, dt: number) {
    const r = TrackingMonitor.check(i);
    if (r) {
      this.bad += dt;
      this.good = 0;
      // Going to the background pauses at once.
      if (this.ok && (this.bad >= this.loseAfter || r === 'hidden')) {
        this.ok = false;
        this.reason = r;
      }
      if (!this.ok) this.reason = r;
    } else {
      this.good += dt;
      this.bad = 0;
      if (!this.ok && this.good >= this.regainAfter) {
        this.ok = true;
        this.reason = null;
      }
    }
    this.lostFor = this.ok ? 0 : this.lostFor + dt;
    return this.ok;
  }
}

/** Rolling acceleration-variation meter for "is the player walking?". */
export class ShakeMeter {
  private samples: number[] = [];
  value = 0;
  push(ax: number, ay: number, az: number) {
    const m = Math.hypot(ax, ay, az);
    this.samples.push(m);
    if (this.samples.length > 40) this.samples.shift();
    const mean = this.samples.reduce((a, b) => a + b, 0) / this.samples.length;
    const v = this.samples.reduce((a, b) => a + (b - mean) ** 2, 0) / this.samples.length;
    this.value = Math.sqrt(v);
  }
}
