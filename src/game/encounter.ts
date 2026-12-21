import type { Settings } from '../storage';
import type { HandTracker } from '../input/hand';
import type { WildKite, HookType, ThrowQuality } from '../world/spawns';
import { catchChance, throwQuality } from '../world/spawns';
import { drawCover } from '../ar/camera';
import { sfx, buzz } from '../audio';
import { makeRng, clamp } from './rng';
import { drawKite, drawSky2D, drawGround2D, makeBackdrop, type Backdrop } from './render';
import type { Theme } from '../data';

/**
 * Catch encounter: a wild kite flutters in the sky and the player flicks a
 * hook at it with a fingertip. A shrinking ring rewards good timing, and
 * spinning the hook before the flick throws a curve for a bonus.
 */

export interface EncounterConfig {
  wild: WildKite;
  mode: 'ar' | '2d';
  video: HTMLVideoElement | null;
  settings: Settings;
  hand: HandTracker | null;
  handVideo: HTMLVideoElement | null;
  handMirror: boolean;
  seed: number;
  theme: Theme;
  /** Called when a throw starts; return false if no hook of this type is left. */
  takeHook: () => HookType | null;
}

export type EncounterState = 'aim' | 'flying' | 'capture' | 'caught' | 'fled';

export interface EncounterHud {
  state: EncounterState;
  message: string;
  ring: number;
  ringColor: string;
  curveReady: boolean;
}

export interface EncounterResult {
  caught: boolean;
  throws: number;
  quality: ThrowQuality;
  curve: boolean;
}

interface Ball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  z: number;
  spin: number;
  curve: boolean;
  hook: HookType;
}

const REST = { x: 0.5, y: 0.86 };
const FLIGHT_T = 0.55;
const G = 2.2;

export class Encounter {
  private ctx: CanvasRenderingContext2D;
  private W = 1;
  private H = 1;
  private dpr = 1;
  private raf = 0;
  private last = 0;
  private t = 0;
  private rng: () => number;
  private bd: Backdrop;
  private state: EncounterState = 'aim';
  private kite = { x: 0.5, y: 0.35, baseX: 0.5, baseY: 0.32, dodge: 0, dodgeV: 0, angle: 0 };
  private tail: { x: number; y: number }[] = [];
  private ball: Ball | null = null;
  private grab: { id: number; pts: { x: number; y: number; t: number }[]; spinAcc: number; lastAng: number | null } | null = null;
  private dragPos: { x: number; y: number } | null = null;
  private capture = { t: 0, wobbles: 0, success: false, quality: 'none' as ThrowQuality, curve: false };
  private message = '';
  private messageT = 0;
  private throws = 0;
  private spinFx = 0;
  private dodgedThisThrow = false;
  private ended = false;
  private pendingHook: HookType = 'hook';

  onHud: (h: EncounterHud) => void = () => {};
  onEnd: (r: EncounterResult) => void = () => {};

  constructor(private canvas: HTMLCanvasElement, private cfg: EncounterConfig) {
    this.ctx = canvas.getContext('2d')!;
    this.rng = makeRng(cfg.seed);
    this.bd = makeBackdrop(cfg.seed);
    this.resize();
    window.addEventListener('resize', this.onResize);
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointercancel', this.onUp);
  }

  start() {
    this.last = performance.now();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.last = now;
      if (this.cfg.hand && this.cfg.handVideo) {
        try {
          this.cfg.hand.update(this.cfg.handVideo, this.cfg.handMirror, now);
        } catch {
          /* skip frame */
        }
        if (this.cfg.hand.jumpQueued) {
          this.cfg.hand.jumpQueued = false;
          const tip = this.cfg.hand.state.tip;
          // Fingertip flick: throw toward where the finger points.
          if (this.state === 'aim') this.throwBall(((tip?.u ?? 0.5) - REST.x) / FLIGHT_T, (this.kite.y - REST.y - 0.5 * G * FLIGHT_T * FLIGHT_T) / FLIGHT_T, false);
        }
        this.cfg.hand.cutQueued = false;
      }
      this.update(dt);
      this.render();
    };
    this.raf = requestAnimationFrame(loop);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize);
  }

  setHook(h: HookType) {
    this.pendingHook = h;
  }

  // ---------------------------------------------------------------- input

  private onResize = () => this.resize();

  private resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = this.cfg.settings.lowPower ? 1 : Math.min(2, window.devicePixelRatio || 1);
    this.W = Math.max(1, Math.round(r.width * this.dpr));
    this.H = Math.max(1, Math.round(r.height * this.dpr));
    this.canvas.width = this.W;
    this.canvas.height = this.H;
  }

  private norm(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  }

  private onDown = (e: PointerEvent) => {
    if (this.state !== 'aim' || this.grab) return;
    const p = this.norm(e);
    if (p.y < 0.45) return; // flick from the lower half of the screen
    this.canvas.setPointerCapture?.(e.pointerId);
    this.grab = { id: e.pointerId, pts: [{ ...p, t: performance.now() }], spinAcc: 0, lastAng: null };
    this.dragPos = p;
  };

  private onMove = (e: PointerEvent) => {
    const g = this.grab;
    if (!g || g.id !== e.pointerId) return;
    const p = this.norm(e);
    const now = performance.now();
    g.pts.push({ ...p, t: now });
    while (g.pts.length > 2 && now - g.pts[0].t > 100) g.pts.shift();
    this.dragPos = p;
    // Circling the hook builds spin for a curve throw.
    const ang = Math.atan2(p.y - REST.y, (p.x - REST.x) * (this.W / this.H));
    if (g.lastAng != null && Math.hypot(p.x - REST.x, p.y - REST.y) < 0.2) {
      let d = ang - g.lastAng;
      if (d > Math.PI) d -= 2 * Math.PI;
      if (d < -Math.PI) d += 2 * Math.PI;
      g.spinAcc += d;
    }
    g.lastAng = ang;
  };

  private onUp = (e: PointerEvent) => {
    const g = this.grab;
    if (!g || g.id !== e.pointerId) return;
    this.grab = null;
    this.dragPos = null;
    const a = g.pts[0];
    const b = g.pts[g.pts.length - 1];
    const dt = Math.max(0.016, (b.t - a.t) / 1000);
    const vx = (b.x - a.x) / dt;
    const vy = (b.y - a.y) / dt;
    if (vy > -0.8) return; // not a flick up: hook returns to hand
    const curve = Math.abs(g.spinAcc) > Math.PI * 2;
    // Map finger speed to how high the hook lands: a firm flick (~3-5 screen
    // heights per second) reaches kite height; weak flicks fall short.
    const p = -vy;
    const yEnd = p < 2 ? 0.45 + (2 - p) * 0.15 : clamp(0.45 - (p - 2) * 0.0625, 0.02, 0.45);
    const tvy = (yEnd - REST.y - 0.5 * G * FLIGHT_T * FLIGHT_T) / FLIGHT_T;
    const tvx = clamp(vx * 0.5, -1.5, 1.5);
    this.throwBall(tvx, tvy, curve);
  };

  private throwBall(vx: number, vy: number, curve: boolean) {
    if (this.state !== 'aim') return;
    const hook = this.cfg.takeHook();
    if (!hook) {
      this.say('Out of hooks! Visit a Kite Stop.');
      return;
    }
    this.throws++;
    this.dodgedThisThrow = false;
    this.ball = { x: REST.x, y: REST.y, vx, vy, z: 0, spin: curve ? 18 : 4, curve, hook };
    this.state = 'flying';
    sfx.jump();
    buzz(15, this.cfg.settings.vibration);
  }

  // ---------------------------------------------------------------- simulation

  private ringScale() {
    // 1 = big ring, 0 = smallest; loops every ~1.6 s.
    return 1 - ((this.t * 0.62) % 1);
  }

  private kiteR() {
    // Kite hit radius in screen heights.
    return 0.075 + Math.min(0.03, this.cfg.wild.level * 0.0008);
  }

  private say(msg: string) {
    this.message = msg;
    this.messageT = 1.6;
  }

  private update(dt: number) {
    this.t += dt;
    this.messageT = Math.max(0, this.messageT - dt);
    this.spinFx = Math.max(0, this.spinFx - dt);
    const k = this.kite;
    const s = this.cfg.wild.species;

    // Wild kite flutters in a lazy figure-eight; agile species move more.
    if (this.state !== 'capture' && this.state !== 'caught') {
      const amp = 0.12 + s.agility * 0.12;
      k.baseX = 0.5 + Math.sin(this.t * (0.5 + s.agility * 0.4)) * amp;
      k.baseY = 0.32 + Math.sin(this.t * (0.9 + s.agility * 0.5)) * 0.06;
      k.dodgeV *= Math.exp(-dt * 3);
      k.dodge += k.dodgeV * dt;
      k.dodge *= Math.exp(-dt * 0.8);
      k.x = clamp(k.baseX + k.dodge, 0.15, 0.85);
      k.y = k.baseY;
      k.angle = Math.sin(this.t * 3) * 0.12 + k.dodgeV * 0.05;
    }
    if (this.state === 'fled') {
      k.y -= dt * 0.6;
      k.x += dt * 0.4;
    }

    const b = this.ball;
    if (this.state === 'flying' && b) {
      b.z += dt / FLIGHT_T;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.vy += G * dt;
      if (b.curve) b.vx += Math.sin(this.t * 10) * dt * 0.6;
      // Gentle aim assist near the end of the flight so close throws count.
      if (b.z > 0.6) b.x += (k.x - b.x) * Math.min(1, dt * 2.5);
      // Agile kites sometimes dodge late.
      if (!this.dodgedThisThrow && b.z > 0.45) {
        this.dodgedThisThrow = true;
        if (this.rng() < s.agility * 0.3) {
          k.dodgeV = (this.rng() < 0.5 ? -1 : 1) * (1.2 + s.agility);
        }
      }
      if (b.z >= 1) this.resolveHit(b);
    } else if (this.state === 'capture') {
      this.updateCapture(dt);
    }

    // Tail trails behind the kite.
    this.tail.unshift({ x: k.x * this.W, y: k.y * this.H + this.H * 0.06 });
    for (let i = 1; i < this.tail.length; i++) this.tail[i].y += this.H * 0.0018;
    if (this.tail.length > 16) this.tail.length = 16;

    this.onHud({
      state: this.state,
      message: this.messageT > 0 ? this.message : '',
      ring: this.ringScale(),
      ringColor: this.ringColor(),
      curveReady: !!this.grab && Math.abs(this.grab.spinAcc) > Math.PI * 2,
    });
  }

  private resolveHit(b: Ball) {
    const k = this.kite;
    const aspect = this.W / this.H;
    const dist = Math.hypot((b.x - k.x) * aspect, b.y - k.y);
    const R = this.kiteR();
    if (dist > R * 1.15) {
      this.state = 'aim';
      this.ball = null;
      this.say(dist < R * 2 ? 'So close!' : 'Missed!');
      return;
    }
    const ring = this.ringScale();
    const ringR = R * (0.35 + ring * 0.9);
    const q = throwQuality(ring, dist <= ringR);
    const chance = catchChance(this.cfg.wild.species, this.cfg.wild.level, b.hook, q, b.curve);
    const success = this.rng() < chance;
    this.capture = { t: 0, wobbles: success ? 3 : Math.floor(this.rng() * 3), success, quality: q, curve: b.curve };
    this.state = 'capture';
    this.ball = { ...b, x: k.x, y: k.y + 0.02 };
    const label = { none: '', nice: 'Nice!', great: 'Great!', excellent: 'Excellent!' }[q];
    this.say([label, b.curve ? 'Curve!' : ''].filter(Boolean).join(' ') || 'Hooked!');
    sfx.coin();
  }

  private updateCapture(dt: number) {
    const c = this.capture;
    c.t += dt;
    const wobbleEnd = 0.6 + c.wobbles * 0.75;
    if (c.t < wobbleEnd) return;
    if (c.success) {
      this.state = 'caught';
      this.say('Gotcha! Kite caught!');
      sfx.win();
      buzz([30, 40, 80], this.cfg.settings.vibration);
      this.finish(true, 1.6);
      return;
    }
    // Broke free.
    sfx.crash();
    this.ball = null;
    if (this.rng() < this.cfg.wild.species.fleeRate + this.throws * 0.03) {
      this.state = 'fled';
      this.say('Oh no! The kite flew away…');
      this.finish(false, 1.8);
    } else {
      this.state = 'aim';
      this.say('It broke free!');
    }
  }

  private finish(caught: boolean, delay: number) {
    if (this.ended) return;
    this.ended = true;
    window.setTimeout(() => this.onEnd({ caught, throws: this.throws, quality: this.capture.quality, curve: this.capture.curve }), delay * 1000);
  }

  /** Player chose to run away. */
  run() {
    if (this.ended) return;
    this.ended = true;
    this.onEnd({ caught: false, throws: this.throws, quality: 'none', curve: false });
  }

  private ringColor() {
    const r = this.cfg.wild.species.catchRate * (1 - Math.min(0.5, (this.cfg.wild.level - 1) * 0.012));
    return r > 0.4 ? '#22c55e' : r > 0.25 ? '#facc15' : r > 0.12 ? '#f97316' : '#ef4444';
  }

  // ---------------------------------------------------------------- render

  private render() {
    const { ctx, W, H } = this;
    if (this.cfg.mode === 'ar' && this.cfg.video) {
      drawCover(ctx, this.cfg.video, W, H);
    } else {
      drawSky2D(ctx, W, H, this.cfg.theme, this.bd, this.t, 0.1);
      drawGround2D(ctx, W, H, this.cfg.theme, this.bd);
    }
    const k = this.kite;
    const s = this.cfg.wild.species;
    const size = H * (0.07 + Math.min(0.025, this.cfg.wild.level * 0.0007));
    const kx = k.x * W;
    const ky = k.y * H;

    // Broken string drifting from the wild kite.
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.lineWidth = Math.max(1, H * 0.0015);
    ctx.beginPath();
    ctx.moveTo(kx, ky + size * 0.2);
    ctx.quadraticCurveTo(kx + Math.sin(this.t) * H * 0.05, ky + H * 0.12, kx - H * 0.03, ky + H * 0.22);
    ctx.stroke();

    const inCapture = this.state === 'capture' || this.state === 'caught';
    if (!inCapture) {
      drawKite(ctx, kx, ky, size, k.angle, s, this.tail, { glow: s.rarity === 'legendary' || s.rarity === 'epic' ? s.tail : undefined });
      if (this.state === 'aim' || this.state === 'flying') {
        // Target ring.
        const R = this.kiteR() * H;
        ctx.lineWidth = Math.max(2, H * 0.004);
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath();
        ctx.arc(kx, ky, R * 1.25, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = this.ringColor();
        ctx.beginPath();
        ctx.arc(kx, ky, R * (0.35 + this.ringScale() * 0.9), 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    if (this.state === 'fled') {
      drawKite(ctx, kx, ky, size, this.t * 3, s, [], { alpha: 0.7 });
    }

    // Hook ball.
    let bx: number;
    let by: number;
    let scale = 1;
    let rot = 0;
    if (this.ball && (this.state === 'flying' || inCapture)) {
      const b = this.ball;
      bx = b.x * W;
      by = b.y * H;
      scale = this.state === 'flying' ? 1 / (1 + b.z * 1.6) : 0.45;
      rot = this.t * b.spin;
      if (this.state === 'capture') {
        // Wobble.
        const c = this.capture;
        const phase = c.t - 0.6;
        rot = phase > 0 ? Math.sin(phase * Math.PI * 2 / 0.75) * 0.5 : 0;
        by = ky + H * 0.04;
      }
      if (this.state === 'caught') {
        by = ky + H * 0.04;
        rot = 0;
        this.sparkle(bx, by);
      }
    } else if (this.state === 'aim') {
      const p = this.dragPos ?? REST;
      bx = p.x * W;
      by = p.y * H;
      rot = this.grab ? Math.abs(this.grab.spinAcc) * 2 : 0;
    } else {
      bx = -999;
      by = -999;
    }
    if (bx > -900) this.drawHook(bx, by, H * 0.055 * scale, rot, this.ball?.hook ?? this.pendingHook);

    if (this.state === 'aim' && !this.grab && this.throws === 0) {
      // Flick hint arrow.
      const a = (Math.sin(this.t * 3) + 1) / 2;
      ctx.fillStyle = `rgba(255,255,255,${0.4 + a * 0.4})`;
      ctx.font = `800 ${Math.round(H * 0.03)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('⬆ Flick up to throw', W / 2, H * (0.76 - a * 0.02));
    }
  }

  private sparkle(x: number, y: number) {
    const { ctx, H } = this;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + this.t * 2;
      const r = H * (0.05 + ((this.t * 0.5) % 0.05));
      ctx.fillStyle = '#ffe066';
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * r, y + Math.sin(a) * r, H * 0.006, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawHook(x: number, y: number, r: number, rot: number, hook: HookType) {
    const { ctx } = this;
    const col = hook === 'gold' ? ['#fff3b0', '#f59e0b', '#92400e'] : hook === 'silver' ? ['#ffffff', '#cbd5e1', '#475569'] : ['#ffd1e8', '#ff2d95', '#7a0b45'];
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    const g = ctx.createRadialGradient(-r * 0.3, -r * 0.3, r * 0.1, 0, 0, r);
    g.addColorStop(0, col[0]);
    g.addColorStop(0.6, col[1]);
    g.addColorStop(1, col[2]);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    // Spool band + hook.
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = r * 0.14;
    ctx.beginPath();
    ctx.ellipse(0, 0, r, r * 0.35, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#1f2937';
    ctx.lineWidth = r * 0.16;
    ctx.beginPath();
    ctx.arc(0, -r * 0.05, r * 0.35, Math.PI * 0.1, Math.PI * 1.2);
    ctx.stroke();
    ctx.restore();
  }

  /** Test hook. */
  debug() {
    const r = this.canvas.getBoundingClientRect();
    return { state: this.state, kite: { x: r.left + this.kite.x * r.width, y: r.top + this.kite.y * r.height }, ring: this.ringScale(), throws: this.throws };
  }
}
