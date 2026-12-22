import type { Settings } from '../storage';
import type { HandTracker } from '../input/hand';
import type { WildKite, HookType } from '../world/spawns';
import { hookReach, hookTouches, newReel, reelParams, stepReel, type ReelParams, type ReelState } from '../world/hooking';
import { drawCover } from '../ar/camera';
import { sfx, buzz } from '../audio';
import { makeRng, clamp } from './rng';
import { drawKite, drawSky2D, drawGround2D, makeBackdrop, type Backdrop } from './render';
import type { KiteDef, Theme } from '../data';

/**
 * Catch encounter (langar). You fly your own kite with a hook hanging under it
 * on a short line. Steer so the hook snags the wild kite's trailing string,
 * then hold Pull to reel it in. It fights back: when it flashes "!" it's about
 * to yank, so ease off until the yank passes, or the strain snaps your line.
 *
 * Catching needs AR (the camera on). In 2D the kite can be watched but not
 * hooked (`canCatch: false`).
 *
 * Coordinates: x in screen heights from the left edge (0..aspect), y in
 * screen heights from the top (0..1, down).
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
  /** Your kite. */
  kite: Pick<KiteDef, 'colors' | 'tail'>;
  /** False = watch only (2D): the kite can be seen but not hooked. */
  canCatch: boolean;
  /** Asked when the hook snags the string: a reason it can't be hooked right now (out of range...), or null. */
  canHook?: () => string | null;
  /** Called when the hook snags the string: uses up one hook. Return null if none are left. */
  takeHook: () => HookType | null;
}

export type EncounterState = 'fly' | 'reel' | 'landing' | 'caught' | 'fled' | 'gone';

export interface EncounterHud {
  state: EncounterState;
  message: string;
  /** Reel-in progress and line strain, 0..1. */
  progress: number;
  strain: number;
  /** The wild kite is about to yank, or yanking now. */
  warn: boolean;
  yank: boolean;
  /** Seconds until the wild kite flies off (while not hooked). */
  timeLeft: number;
}

export interface EncounterResult {
  caught: boolean;
  /** Hooks used. */
  throws: number;
  /** Someone else caught it (or it vanished) during the encounter. */
  gone?: boolean;
}

interface P {
  x: number;
  y: number;
  px: number;
  py: number;
}

const ROPE_N = 14;
const ROPE_SEG = 0.024;
const HOOK_LINE = 0.1;
const FLY_TIME = 90;
const LINE_LEN = 1.05;

export class Encounter {
  private ctx: CanvasRenderingContext2D;
  private W = 1;
  private H = 1;
  private A = 0.5;
  private dpr = 1;
  private raf = 0;
  private last = 0;
  private t = 0;
  private rng: () => number;
  private bd: Backdrop;
  private state: EncounterState = 'fly';
  /** Your kite. */
  private me = { x: 0.3, y: 0.55, vx: 0, vy: 0, angle: 0 };
  private hook: P = { x: 0.3, y: 0.65, px: 0.3, py: 0.65 };
  private meTail: { x: number; y: number }[] = [];
  /** The wild kite and its trailing broken string. */
  private wild = { x: 0.5, y: 0.3, vx: 0, vy: 0, angle: 0, dodgeX: 0, dodgeY: 0, scale: 1, alpha: 1 };
  private rope: P[] = [];
  private wildTail: { x: number; y: number }[] = [];
  private reel: ReelState | null = null;
  private rp: ReelParams;
  private hookType: HookType = 'hook';
  private usedHook: HookType = 'hook';
  private throws = 0;
  private flyLeft = FLY_TIME;
  private pull = false;
  private keys = new Set<string>();
  private steer = { x: 0, y: 0 };
  private pointer: { x: number; y: number } | null = null;
  private message = '';
  private messageT = 0;
  private blockT = 0;
  private landT = 0;
  private ended = false;
  private lastWarn = false;
  private lastYank = false;
  private touching = 0;

  onHud: (h: EncounterHud) => void = () => {};
  onEnd: (r: EncounterResult) => void = () => {};

  constructor(private canvas: HTMLCanvasElement, private cfg: EncounterConfig) {
    this.ctx = canvas.getContext('2d')!;
    this.rng = makeRng(cfg.seed);
    this.bd = makeBackdrop(cfg.seed);
    this.rp = reelParams(cfg.wild.species, cfg.wild.level, 'hook');
    this.resize();
    this.me.x = this.A * 0.3;
    this.hook = { x: this.me.x, y: this.me.y + HOOK_LINE, px: this.me.x, py: this.me.y + HOOK_LINE };
    this.wild.x = this.A * 0.62;
    for (let i = 0; i < ROPE_N; i++) this.rope.push({ x: this.wild.x, y: this.wild.y + 0.05 + i * ROPE_SEG, px: this.wild.x, py: this.wild.y + 0.05 + i * ROPE_SEG });
    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKey);
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointercancel', this.onUp);
    if (!cfg.canCatch) this.say('👀 Watching only. Turn on AR to hook this kite.', 6);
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
        this.cfg.hand.jumpQueued = false;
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
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKey);
  }

  setHook(h: HookType) {
    this.hookType = h;
  }

  /** Hold to pull the string in (reel when hooked; fly faster otherwise). */
  hold(on: boolean) {
    this.pull = on;
  }

  /** On-screen stick, -1..1 (y up). */
  setStick(x: number, y: number) {
    this.steer.x = x;
    this.steer.y = y;
  }

  /** Someone else caught it (or it is no longer there): it flies away. */
  gone(msg: string) {
    if (this.ended || this.state === 'landing' || this.state === 'caught') return;
    this.state = 'gone';
    this.reel = null;
    this.say(msg, 3);
    this.finish({ caught: false, throws: this.throws, gone: true }, 2.4);
  }

  /** Player chose to leave. */
  run() {
    if (this.ended) return;
    this.ended = true;
    this.onEnd({ caught: false, throws: this.throws });
  }

  // ---------------------------------------------------------------- input

  private onResize = () => this.resize();

  private resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = this.cfg.settings.lowPower ? 1 : Math.min(2, window.devicePixelRatio || 1);
    this.W = Math.max(1, Math.round(r.width * this.dpr));
    this.H = Math.max(1, Math.round(r.height * this.dpr));
    this.A = this.W / this.H;
    this.canvas.width = this.W;
    this.canvas.height = this.H;
  }

  private toWorld(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.height, y: (e.clientY - r.top) / r.height };
  }

  private onDown = (e: PointerEvent) => {
    this.canvas.setPointerCapture?.(e.pointerId);
    this.pointer = this.toWorld(e);
  };
  private onMove = (e: PointerEvent) => {
    if (this.pointer) this.pointer = this.toWorld(e);
  };
  private onUp = () => {
    this.pointer = null;
  };
  private onKey = (e: KeyboardEvent) => {
    const k = e.key.toLowerCase();
    if (e.type === 'keydown') this.keys.add(k);
    else this.keys.delete(k);
  };

  private say(msg: string, s = 2.2) {
    this.message = msg;
    this.messageT = s;
  }

  // ---------------------------------------------------------------- simulation

  private wind() {
    return 0.04 + Math.sin(this.t * 0.31) * 0.05 + Math.sin(this.t * 1.7) * 0.012;
  }

  private update(dt: number) {
    this.t += dt;
    this.messageT = Math.max(0, this.messageT - dt);
    this.blockT = Math.max(0, this.blockT - dt);
    const wx = this.wind();
    this.flyMe(dt, wx);
    this.swingHook(dt);
    this.flyWild(dt);
    this.stepRope(dt, wx);

    if (this.state === 'fly' && this.cfg.canCatch) {
      this.flyLeft -= dt;
      if (this.flyLeft <= 0) {
        this.state = 'fled';
        this.say(`The ${this.cfg.wild.species.name} drifted away…`, 3);
        sfx.lose();
        this.finish({ caught: false, throws: this.throws }, 2.2);
      } else this.tryHook(dt);
    } else if (this.state === 'reel' && this.reel) {
      const out = stepReel(this.reel, this.rp, this.pull || this.keys.has(' ') || this.keys.has('j'), dt, this.rng);
      const warn = this.reel.warn > 0;
      const yank = this.reel.yank > 0;
      if (warn && !this.lastWarn) {
        sfx.click();
        buzz(25, this.cfg.settings.vibration);
      }
      if (yank && !this.lastYank) {
        sfx.jump();
        buzz([60, 30, 60], this.cfg.settings.vibration);
        this.me.vx += (this.wild.x > this.me.x ? 1 : -1) * 0.5;
        this.me.vy -= 0.35;
      }
      this.lastWarn = warn;
      this.lastYank = yank;
      if (this.reel.strain > 0.7 && Math.floor(this.t * 8) % 2 === 0) sfx.saw();
      if (out === 'caught') this.landed();
      else if (out === 'snapped') this.snapped();
    } else if (this.state === 'landing') {
      this.landT += dt;
      const hand = this.handPos();
      const k = Math.min(1, dt * 3);
      this.wild.x += (hand.x - this.wild.x) * k;
      this.wild.y += (hand.y - 0.12 - this.wild.y) * k;
      this.wild.scale = Math.max(0.2, 1 - this.landT * 0.5);
      if (this.landT > 1.3) {
        this.state = 'caught';
        this.wild.alpha = 0;
        sfx.win();
        buzz([40, 40, 120], this.cfg.settings.vibration);
        this.finish({ caught: true, throws: this.throws }, 0.9);
      }
    } else if (this.state === 'fled' || this.state === 'gone') {
      this.wild.y -= dt * 0.5;
      this.wild.x += dt * 0.35;
      this.wild.alpha = Math.max(0, this.wild.alpha - dt * 0.5);
    }

    this.onHud({
      state: this.state,
      message: this.messageT > 0 ? this.message : '',
      progress: this.reel?.progress ?? 0,
      strain: this.reel?.strain ?? 0,
      warn: (this.reel?.warn ?? 0) > 0,
      yank: (this.reel?.yank ?? 0) > 0,
      timeLeft: Math.max(0, this.flyLeft),
    });
  }

  private handPos() {
    return { x: this.A / 2, y: 1.06 };
  }

  /** Your kite: steer it toward your finger (or with the stick / arrow keys). */
  private flyMe(dt: number, wx: number) {
    const m = this.me;
    const sens = clamp(this.cfg.settings.sensitivity || 1, 0.5, 1.6);
    const K = (...ks: string[]) => ks.some((k) => this.keys.has(k));
    const sx = clamp(this.steer.x + (K('arrowright', 'd') ? 1 : 0) - (K('arrowleft', 'a') ? 1 : 0), -1, 1);
    const sy = clamp(this.steer.y + (K('arrowup', 'w') ? 1 : 0) - (K('arrowdown', 's') ? 1 : 0), -1, 1);
    let target = this.pointer;
    const tip = this.cfg.hand?.state.tip;
    if (!target && tip) target = { x: tip.u * this.A, y: tip.v };
    const fast = this.state === 'fly' && this.pull ? 1.4 : 1;
    let dvx: number;
    let dvy: number;
    if (target) {
      // The kite flies to where you point (a little above the finger, so it isn't hidden).
      dvx = clamp((target.x - m.x) * 4, -1, 1) * 0.9 * fast * sens;
      dvy = clamp((target.y - 0.06 - m.y) * 4, -1, 1) * 0.9 * fast * sens;
    } else {
      dvx = sx * 0.8 * fast * sens;
      dvy = -sy * 0.8 * fast * sens + 0.05; // a kite left alone sinks slowly
    }
    const k = Math.min(1, dt * 3.2);
    m.vx += (dvx + wx * 0.6 - m.vx) * k;
    m.vy += (dvy - m.vy) * k;
    m.x += m.vx * dt;
    m.y += m.vy * dt;
    // The string: reeling in pulls your kite down towards your hand.
    const hand = this.handPos();
    const len = LINE_LEN * (this.reel ? 1 - 0.45 * this.reel.progress : this.state === 'landing' ? 0.5 : 1);
    const dx = m.x - hand.x;
    const dy = m.y - hand.y;
    const d = Math.hypot(dx, dy);
    if (d > len) {
      m.x = hand.x + (dx / d) * len;
      m.y = hand.y + (dy / d) * len;
    }
    m.x = clamp(m.x, 0.05, this.A - 0.05);
    m.y = clamp(m.y, 0.08, 0.78);
    m.angle = clamp(m.vx * 0.5, -0.6, 0.6) + Math.sin(this.t * 2.3) * 0.05;
    this.meTail.unshift({ x: m.x, y: m.y + 0.06 });
    for (let i = 1; i < this.meTail.length; i++) this.meTail[i].y += 0.0016;
    if (this.meTail.length > 14) this.meTail.length = 14;
  }

  /** The hook swings on a short line under your kite. */
  private swingHook(dt: number) {
    const h = this.hook;
    const top = { x: this.me.x, y: this.me.y + 0.045 };
    if (this.reel || this.state === 'landing') {
      // Hooked: the hook holds the end of the wild kite's string.
      const end = this.rope[this.rope.length - 1];
      h.px = h.x;
      h.py = h.y;
      h.x += (end.x - h.x) * 0.5;
      h.y += (end.y - h.y) * 0.5;
      return;
    }
    const vx = (h.x - h.px) * 0.985;
    const vy = (h.y - h.py) * 0.985;
    h.px = h.x;
    h.py = h.y;
    h.x += vx;
    h.y += vy + 1.4 * dt * dt;
    const dx = h.x - top.x;
    const dy = h.y - top.y;
    const d = Math.hypot(dx, dy) || 1;
    h.x = top.x + (dx / d) * HOOK_LINE;
    h.y = top.y + (dy / d) * HOOK_LINE;
  }

  private flyWild(dt: number) {
    const w = this.wild;
    const s = this.cfg.wild.species;
    if (this.state === 'fly') {
      // A lazy figure-eight; agile kites roam more and dodge your hook.
      const amp = Math.min(0.14 + s.agility * 0.12, this.A * 0.3);
      const bx = this.A * 0.55 + Math.sin(this.t * (0.45 + s.agility * 0.35)) * amp;
      const by = 0.28 + Math.sin(this.t * (0.8 + s.agility * 0.45)) * 0.07;
      if (this.cfg.canCatch) {
        const dx = w.x - this.hook.x;
        const dy = w.y + 0.12 - this.hook.y;
        const d = Math.hypot(dx, dy);
        if (d < 0.2 && d > 0.001) {
          const push = s.agility * 0.9 * (1 - d / 0.2);
          w.dodgeX += (dx / d) * push * dt;
          w.dodgeY += (dy / d) * push * dt * 0.5;
        }
      }
      w.dodgeX *= Math.exp(-dt * 0.6);
      w.dodgeY *= Math.exp(-dt * 0.6);
      const tx = clamp(bx + w.dodgeX, 0.1, this.A - 0.1);
      const ty = clamp(by + w.dodgeY, 0.1, 0.5);
      w.vx = (tx - w.x) * 2;
      w.vy = (ty - w.y) * 2;
      w.x += w.vx * dt;
      w.y += w.vy * dt;
      w.angle = Math.sin(this.t * 3) * 0.12 + w.vx * 0.3;
    } else if (this.state === 'reel' && this.reel) {
      // Hooked: it thrashes at the end of the line, harder when it yanks.
      const r = this.reel;
      const thrash = r.yank > 0 ? 0.06 : r.warn > 0 ? 0.03 : 0.015;
      const end = this.hook;
      const tx = clamp(end.x + Math.sin(this.t * 5) * thrash * 2, 0.08, this.A - 0.08);
      const ty = clamp(end.y - 0.3 + (r.yank > 0 ? -0.06 : 0) + Math.sin(this.t * 7) * thrash, 0.06, 0.6);
      w.x += (tx - w.x) * Math.min(1, dt * 3);
      w.y += (ty - w.y) * Math.min(1, dt * 3);
      w.angle = Math.sin(this.t * (r.yank > 0 ? 14 : 6)) * (r.yank > 0 ? 0.45 : 0.2);
    }
    this.wildTail.unshift({ x: w.x, y: w.y + 0.06 });
    for (let i = 1; i < this.wildTail.length; i++) this.wildTail[i].y += 0.0016;
    if (this.wildTail.length > 16) this.wildTail.length = 16;
  }

  /** The wild kite's broken string trails below it like a rope. */
  private stepRope(dt: number, wx: number) {
    const r = this.rope;
    r[0].x = this.wild.x;
    r[0].y = this.wild.y + 0.05 * this.wild.scale;
    for (let i = 1; i < r.length; i++) {
      const q = r[i];
      const vx = (q.x - q.px) * 0.97;
      const vy = (q.y - q.py) * 0.97;
      q.px = q.x;
      q.py = q.y;
      q.x += vx + wx * 20 * dt * dt;
      q.y += vy + 0.6 * dt * dt;
    }
    const hooked = !!this.reel;
    for (let it = 0; it < 4; it++) {
      for (let i = 1; i < r.length; i++) {
        const a = r[i - 1];
        const b = r[i];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1;
        const diff = (d - ROPE_SEG) / d;
        if (i === 1) {
          b.x -= dx * diff;
          b.y -= dy * diff;
        } else {
          a.x += dx * diff * 0.5;
          a.y += dy * diff * 0.5;
          b.x -= dx * diff * 0.5;
          b.y -= dy * diff * 0.5;
        }
      }
      if (hooked) {
        // The end of the string is caught on your hook, which hangs from your kite.
        const end = r[r.length - 1];
        const top = { x: this.me.x, y: this.me.y + 0.045 };
        const dx = end.x - top.x;
        const dy = end.y - top.y;
        const d = Math.hypot(dx, dy) || 1;
        if (d > HOOK_LINE) {
          end.x = top.x + (dx / d) * HOOK_LINE;
          end.y = top.y + (dy / d) * HOOK_LINE;
        }
      }
    }
  }

  private tryHook(dt: number) {
    if (!hookTouches(this.hook, this.rope, hookReach(this.hookType))) {
      this.touching = 0;
      return;
    }
    this.touching += dt;
    if (this.touching < 0.08 || this.blockT > 0) return;
    const why = this.cfg.canHook?.();
    if (why) {
      this.say(why, 2.5);
      this.blockT = 2.5;
      return;
    }
    const h = this.cfg.takeHook();
    if (!h) {
      this.say('Out of hooks! Visit a Kite Stop 🎐', 3);
      this.blockT = 3;
      return;
    }
    this.usedHook = h;
    this.throws++;
    this.rp = reelParams(this.cfg.wild.species, this.cfg.wild.level, h);
    this.reel = newReel(this.rp, this.rng);
    this.state = 'reel';
    // Hang the string's end on the hook.
    const end = this.rope[this.rope.length - 1];
    end.x = end.px = this.hook.x;
    end.y = end.py = this.hook.y;
    this.say('Hooked! Hold PULL to reel it in. Ease off when it flashes "!"', 3);
    sfx.power();
    buzz([30, 30, 80], this.cfg.settings.vibration);
  }

  private landed() {
    this.state = 'landing';
    this.landT = 0;
    this.say(`Reeling in the ${this.cfg.wild.species.name}!`, 2);
    sfx.star();
  }

  private snapped() {
    this.reel = null;
    this.lastWarn = this.lastYank = false;
    sfx.cut();
    buzz([120, 50, 40], this.cfg.settings.vibration);
    const s = this.cfg.wild.species;
    if (this.rng() < s.fleeRate * 0.6 + this.throws * 0.06) {
      this.state = 'fled';
      this.say(`Snap! The ${s.name} got away.`, 3);
      this.finish({ caught: false, throws: this.throws }, 2.2);
      return;
    }
    this.state = 'fly';
    this.blockT = 1.2;
    this.wild.dodgeY -= 0.12;
    this.say('Snap! Your line broke. Hook it again, and ease off when it yanks.', 3);
  }

  private finish(r: EncounterResult, delay: number) {
    if (this.ended) return;
    this.ended = true;
    window.setTimeout(() => this.onEnd(r), delay * 1000);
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
    const X = (x: number) => x * H;
    const s = this.cfg.wild.species;
    const w = this.wild;
    const size = H * (0.065 + Math.min(0.022, this.cfg.wild.level * 0.0006));
    const lw = Math.max(1.2, H * 0.0016);

    // Wild kite: its trailing broken string first, then the kite.
    if (w.alpha > 0) {
      ctx.globalAlpha = w.alpha;
      const warn = (this.reel?.warn ?? 0) > 0;
      const yank = (this.reel?.yank ?? 0) > 0;
      ctx.strokeStyle = yank ? 'rgba(255,90,90,0.95)' : 'rgba(255,255,255,0.75)';
      ctx.lineWidth = lw * (this.reel ? 1.3 : 1);
      ctx.beginPath();
      this.rope.forEach((p, i) => (i ? ctx.lineTo(X(p.x), X(p.y)) : ctx.moveTo(X(p.x), X(p.y))));
      ctx.stroke();
      const tail = this.wildTail.map((p) => ({ x: X(p.x), y: X(p.y) }));
      drawKite(ctx, X(w.x), X(w.y), size * w.scale, w.angle, s, tail, {
        glow: warn || yank ? 'rgba(255,60,60,0.9)' : s.rarity === 'legendary' || s.rarity === 'epic' ? s.tail : undefined,
        t: this.t,
        flutter: 0.6,
      });
      if (warn || yank) {
        ctx.fillStyle = yank ? '#ff3b3b' : '#ffd23b';
        ctx.font = `900 ${Math.round(H * 0.05)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText('!', X(w.x), X(w.y) - size * 1.3);
      }
      ctx.globalAlpha = 1;
    }

    // Your string from your hand to your kite.
    const hand = this.handPos();
    const m = this.me;
    const slack = this.reel ? 0.1 : 0.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(X(hand.x), X(hand.y));
    ctx.quadraticCurveTo(X((hand.x + m.x) / 2 + 0.08 * slack), X((hand.y + m.y) / 2 + 0.1 * slack), X(m.x), X(m.y) + size * 0.2);
    ctx.stroke();
    const meTail = this.meTail.map((p) => ({ x: X(p.x), y: X(p.y) }));
    drawKite(ctx, X(m.x), X(m.y), size, m.angle, this.cfg.kite, meTail, { t: this.t, flutter: 0.4 });

    // The hook on its short line (not in watch-only mode).
    if (this.cfg.canCatch && this.state !== 'caught') {
      const top = { x: m.x, y: m.y + 0.045 };
      ctx.strokeStyle = 'rgba(30,30,30,0.85)';
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(X(top.x), X(top.y));
      ctx.lineTo(X(this.hook.x), X(this.hook.y));
      ctx.stroke();
      const near = this.state === 'fly' && hookTouches(this.hook, this.rope, hookReach(this.hookType) * 3);
      this.drawHook(X(this.hook.x), X(this.hook.y), H * 0.022, Math.atan2(this.hook.x - top.x, this.hook.y - top.y), this.reel ? this.usedHook : this.hookType, near);
    }

    if (this.state === 'landing' || this.state === 'caught') this.sparkle(X(w.x), X(w.y));
    if (this.reel) this.drawMeters();
  }

  private drawMeters() {
    const { ctx, W, H } = this;
    const r = this.reel!;
    const bw = Math.min(W * 0.6, H * 0.42);
    const bh = Math.max(8, H * 0.014);
    const x = (W - bw) / 2 + bh * 2;
    const y = H * 0.8;
    const bar = (yy: number, v: number, col: string, label: string) => {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(x, yy, bw, bh);
      ctx.fillStyle = col;
      ctx.fillRect(x, yy, bw * clamp(v, 0, 1), bh);
      ctx.fillStyle = '#fff';
      ctx.font = `800 ${Math.round(bh * 1.1)}px system-ui, sans-serif`;
      ctx.textAlign = 'right';
      ctx.fillText(label, x - 6, yy + bh * 0.95);
    };
    bar(y, r.progress, '#22c55e', 'Reel');
    bar(y + bh * 1.8, r.strain, r.strain > 0.7 ? '#ef4444' : '#f59e0b', 'Strain');
  }

  private sparkle(x: number, y: number) {
    const { ctx, H } = this;
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + this.t * 2;
      const r = H * (0.05 + ((this.t * 0.5) % 0.05));
      ctx.fillStyle = '#ffe066';
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * r, y + Math.sin(a) * r, H * 0.006, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** A metal hook (langar), coloured by type. */
  private drawHook(x: number, y: number, r: number, rot: number, hook: HookType, glow: boolean) {
    const { ctx } = this;
    const col = hook === 'gold' ? '#f5b70b' : hook === 'silver' ? '#e2e8f0' : '#ff2d95';
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-rot);
    if (glow) {
      ctx.shadowColor = col;
      ctx.shadowBlur = r * 1.5;
    }
    ctx.strokeStyle = col;
    ctx.lineCap = 'round';
    ctx.lineWidth = r * 0.32;
    // Shank and two curved prongs.
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.9);
    ctx.lineTo(0, r * 0.4);
    ctx.stroke();
    for (const sd of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(0, r * 0.4);
      ctx.quadraticCurveTo(sd * r * 0.9, r * 0.6, sd * r * 0.75, -r * 0.15);
      ctx.stroke();
    }
    ctx.fillStyle = '#1f2937';
    ctx.beginPath();
    ctx.arc(0, -r * 0.9, r * 0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** Test hook: screen positions (CSS px) of your kite, the hook, the wild kite and the middle of its string. */
  debug() {
    const r = this.canvas.getBoundingClientRect();
    const px = (p: { x: number; y: number }) => ({ x: r.left + p.x * r.height, y: r.top + p.y * r.height });
    const mid = this.rope[Math.floor(this.rope.length * 0.6)];
    return {
      state: this.state,
      hook: px(this.hook),
      me: px(this.me),
      string: px(mid),
      kite: px(this.wild),
      throws: this.throws,
      progress: this.reel?.progress ?? 0,
      strain: this.reel?.strain ?? 0,
      warn: (this.reel?.warn ?? 0) > 0,
      yank: (this.reel?.yank ?? 0) > 0,
    };
  }
}
