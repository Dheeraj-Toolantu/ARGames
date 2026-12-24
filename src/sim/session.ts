import { KiteSim, DT, type SimInput } from './kite';
import { lookFor, type FlyerLook } from '../game/flyer';
import { WindField, defaultWind, WIND_PRESETS, type WindConfig } from './windfield';
import { profileById, type KiteProfile } from './profiles';
import type { Obstacle } from './obstacles';
import { obstacleLabel } from './obstacles';
import { FlightRecorder, type FlightScore } from './scoring';
import { LessonRunner, type CourseDef, type EnvId, type LessonDef, type Ring } from './lessons';
import { Renderer, type Look } from './view';
import { type Cam, deviceBasis, enuToSim, headingOf, lookAt, project, videoFocal } from './camera3d';
import { TRACK_TEXT, TrackingMonitor, ShakeMeter } from './tracking';
import { SkylineMap } from './ar-map';
import { cosmeticById, type SimProgress } from './progress';
import { type V3, add, dot, len, norm, scale, sub, v3 } from './vec';
import { SceneAnalyzer, type SceneResult } from '../ar/scene';
import { drawCover } from '../ar/camera';
import { buzz, sfx } from '../audio';

/**
 * One flight: owns the loop, input, camera, HUD and pause. The physics runs at
 * a fixed 120 Hz no matter the frame rate; the screen only draws the result.
 */

export type FlightKind = 'free' | 'lesson' | 'course' | 'festival';

export interface FlightSetup {
  kind: FlightKind;
  ar: boolean;
  kite: KiteProfile;
  env: EnvId;
  wind: Partial<WindConfig>;
  lineM: number;
  obstacles: Obstacle[];
  /** Obstacles drawn as virtual objects in AR (lesson props). */
  virtualInAr?: Obstacle[];
  lesson?: LessonDef;
  course?: CourseDef;
  rings?: Ring[];
  /** AR: heading the player faces (downwind), from the origin step. */
  h0?: number;
  /** AR: the skyline map from the scan (refined during flight). */
  skyline?: SkylineMap;
  obstacleDist?: number;
}

export interface FlightResult {
  setup: FlightSetup;
  score: FlightScore;
  rings: number;
  lessonDone: boolean;
  lessonFailed: string | null;
  courseTime: number | null;
  strongWindAir: number;
  quit: boolean;
}

export interface SessionHost {
  root: HTMLElement;
  progress: SimProgress;
  vibrate: boolean;
  lowPower: boolean;
  video: HTMLVideoElement | null;
  /** Avatar emoji and name: the flyer on the field looks like your profile. */
  player?: { avatar: string; name: string };
  onExit: (r: FlightResult) => void;
  onSwitchTo3D: () => void;
  persist: () => void;
  /** Opens the app's Settings on top of the paused flight. */
  openSettings?: (parent: HTMLElement, onClose: () => void) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(root: ParentNode, sel: string) => root.querySelector(sel) as T;

const LINE_ICON: Record<string, string> = { taut: '━ taut', slack: '〰 slack', reeling: '⟲ reeling in', paying: '⟳ paying out', vibrating: '≋ humming', obstructed: '⛔ snagged', broken: '✂ broken' };

export function hudMarkup(setup: FlightSetup, p: SimProgress) {
  const hand = p.prefs.hand;
  const easy = p.prefs.easy;
  return `<div class="sim ${hand === 'left' ? 'left-hand' : ''} ${easy ? 'easy' : ''} ${p.prefs.lowDistraction ? 'calm' : ''} ${setup.ar ? 'is-ar' : ''}" id="sim">
    <canvas id="simc"></canvas>
    <div class="sim-top">
      <div class="sim-chip sim-wind" title="Simulated wind"><span class="sim-arrow" id="warrow">➤</span><b id="wkmh">0</b><span class="sim-unit"><small>km/h</small><em>simulated</em></span><span class="sim-gust" id="gust"></span></div>
      <div class="sim-chip"><span>⬆</span><b id="alt">0</b><small>m</small></div>
      <div class="sim-chip"><span>⏱</span><b id="ft">0:00</b></div>
      <button class="sim-chip sim-btn" id="cam" aria-label="Change camera">🎥</button>
      <button class="sim-chip sim-btn" id="pause" aria-label="Pause">⏸</button>
    </div>
    <div class="sim-status" id="status">
      <div class="sim-row"><span>🎯</span><span class="sim-lbl">Stability</span><i class="sim-bar"><b id="stab"></b></i></div>
      <div class="sim-row"><span>🧵</span><span class="sim-lbl">Tension</span><i class="sim-bar ten"><b id="ten"></b></i><small id="tentxt"></small></div>
      <div class="sim-row"><span>📏</span><span class="sim-lbl"><b id="len">0</b> m</span><small id="lstate"></small></div>
      <div class="sim-warn" id="warn" hidden></div>
    </div>
    <div class="sim-obj" id="obj" hidden><div id="objtxt"></div><i class="sim-bar"><b id="objbar"></b></i></div>
    <div class="sim-banner" id="banner" hidden></div>
    <div class="sim-edge" id="edge" hidden>🪁</div>
    <div class="sim-ctrl">
      <button class="sim-hold pull" id="pull" aria-label="Pull: reel line in">⬇<b>PULL</b></button>
      <div class="sim-reel" id="reel" aria-label="Virtual reel: spin clockwise to reel in, anticlockwise to let out"><i></i><span>REEL</span></div>
      <button class="sim-hold release" id="release" aria-label="Release: let line out">⬆<b>RELEASE</b></button>
    </div>
    <div class="sim-steer l" aria-hidden="true">◀</div><div class="sim-steer r" aria-hidden="true">▶</div>
    <button class="btn sim-launch" id="launch">🪁 LAUNCH</button>
    <div class="sim-over" id="over" hidden></div>
  </div>`;
}

export class FlightSession {
  sim: KiteSim;
  wind: WindField;
  rec: FlightRecorder;
  lesson: LessonRunner | null = null;
  renderer = new Renderer();
  others: { sim: KiteSim; look: Look; phase: number }[] = [];
  private ctx: CanvasRenderingContext2D;
  private canvas: HTMLCanvasElement;
  private raf = 0;
  private last = 0;
  private acc = 0;
  private paused = false;
  private userPaused = false;
  private ended = false;
  private steerT = 0;
  private steer = 0;
  private reelHold = 0;
  private reelSpin = 0;
  private reelSpinT = 0;
  private keys = new Set<string>();
  private pointers = new Map<number, { role: 'L' | 'R' | 'orbit'; x: number; y: number }>();
  private view: 'player' | 'wide' | 'orbit' = 'player';
  private orbit = { yaw: 0, pitch: 0.35, dist: 22 };
  private camSmooth: V3 | null = null;
  private track = new TrackingMonitor();
  private shake = new ShakeMeter();
  private orient: { a: number; b: number; g: number; t: number } | null = null;
  private gyroSteer = 0;
  private lastFrameT = 0;
  private lastVideoTime = -1;
  private mask: SceneResult | null = null;
  private analyzer = new SceneAnalyzer(0.5);
  private anCanvas = document.createElement('canvas');
  private anCtx: CanvasRenderingContext2D;
  private anTimer = 0;
  private hudT = 0;
  private quality = 2;
  private frameMs: number[] = [];
  private qT = 0;
  private flightT = 0;
  private strongAir = 0;
  private seen = 0;
  private stabShown = 100;
  private tenTick = 0;
  private wasNear = false;
  private courseStart: number | null = null;
  private courseTime: number | null = null;
  private cleanups: (() => void)[] = [];
  private look: Look;
  private flyerLook: FlyerLook;
  private lastInput: SimInput = { steer: 0, reel: 0 };
  private tugGlow = 0;
  private h0 = 0;
  private obstacles: Obstacle[];
  private mapT = 0;
  private stallShownT = -9;
  private bannerUntil = 0;

  constructor(
    public setup: FlightSetup,
    private host: SessionHost,
  ) {
    const p = host.progress;
    this.wind = new WindField(defaultWind(setup.wind));
    this.obstacles = [...setup.obstacles];
    const anchor = setup.ar ? v3(0.2, 1.2, 0.3) : v3(0, 1.3, 0);
    this.sim = new KiteSim({ profile: setup.kite, wind: this.wind, obstacles: this.obstacles, anchor, line: { length: setup.lineM }, assist: p.prefs.assist, seed: Math.floor(Math.random() * 1e6) });
    this.rec = new FlightRecorder({ ringsTotal: setup.rings?.length ?? 0 });
    if (setup.lesson) {
      this.lesson = new LessonRunner(setup.lesson.objectives, setup.rings ?? [], setup.lesson.failOn, setup.lesson.limit);
    } else if (setup.course) {
      this.lesson = new LessonRunner([{ type: 'launch', text: 'Launch the kite' }, { type: 'rings', text: 'Fly through every ring, in order' }], setup.rings ?? [], ['snap'], setup.course.limit);
    }
    if (this.lesson)
      this.lesson.onRing = (i) => {
        this.rec.rings = i + 1;
        sfx.coin();
        this.haptic(25);
        this.flash(`⭕ Ring ${i + 1} of ${setup.rings?.length ?? 0}`, 900);
      };
    this.h0 = setup.h0 ?? 0;
    const skin = cosmeticById(p.equipped.skin);
    const str = cosmeticById(p.equipped.string);
    const trail = cosmeticById(p.equipped.trail);
    this.look = {
      kite: skin?.colors?.length ? [skin.colors[0], skin.colors[1], setup.kite.colors[2]] : [setup.kite.colors[0], setup.kite.colors[1], setup.kite.colors[2]],
      line: str?.colors ?? ['#f4f1e8'],
      trail: trail?.colors ?? null,
    };
    const who = host.player ?? { avatar: '🧑', name: 'You' };
    this.flyerLook = lookFor(who.avatar, who.name, '#e8743b', this.look.kite[0]);
    if (setup.kind === 'festival') this.addFestivalKites();
    this.quality = host.lowPower ? 0 : 2;

    const root = host.root;
    this.canvas = $(root, '#simc');
    this.ctx = this.canvas.getContext('2d')!;
    this.anCtx = this.anCanvas.getContext('2d', { willReadFrequently: true })!;
    if (setup.ar && host.video) {
      host.video.className = 'sim-video';
      root.querySelector('#sim')!.prepend(host.video);
      void host.video.play();
    }
    this.bindInput();
    this.resize();
    const onResize = () => this.resize();
    addEventListener('resize', onResize);
    this.cleanups.push(() => removeEventListener('resize', onResize));
    const onVis = () => {
      if (document.hidden) this.setUserPause(true);
    };
    document.addEventListener('visibilitychange', onVis);
    this.cleanups.push(() => document.removeEventListener('visibilitychange', onVis));
    if (setup.ar || p.prefs.gyro) this.bindOrientation();
    if (setup.ar) {
      this.anTimer = window.setInterval(() => this.analyse(), 160);
      this.cleanups.push(() => clearInterval(this.anTimer));
    }
    this.updateObjective();
    // Test hook in development builds only (stripped from production).
    if (import.meta.env.DEV) (window as unknown as { __sim?: FlightSession }).__sim = this;
    this.last = performance.now();
    this.lastFrameT = this.last;
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.cleanups.forEach((f) => f());
    this.cleanups = [];
  }

  // ------------------------------------------------------------- loop

  private frame(now: number) {
    if (this.ended) return;
    this.raf = requestAnimationFrame((t) => this.frame(t));
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.adaptQuality(dt * 1000);
    const input = this.readInput(dt);
    // A sharp pull after a still moment reads as a tug for the flyer's arms.
    if (input.reel < -0.5 && this.lastInput.reel >= -0.1) this.tugGlow = 1;
    this.tugGlow = Math.max(0, this.tugGlow - dt * 3);
    this.lastInput = input;

    // AR safety: pause while tracking is unreliable.
    if (this.setup.ar) {
      const v = this.host.video;
      if (v && v.currentTime !== this.lastVideoTime) {
        this.lastVideoTime = v.currentTime;
        this.lastFrameT = now;
      }
      const ok = this.track.update(
        {
          orientAge: this.orient ? (now - this.orient.t) / 1000 : 9,
          cameraAge: (now - this.lastFrameT) / 1000,
          brightness: this.mask?.brightness ?? 0.5,
          shake: this.shake.value,
          hidden: document.hidden,
        },
        dt,
      );
      this.setTrackPause(!ok);
    }

    if (!this.paused) {
      this.acc = Math.min(this.acc + dt, DT * 12);
      while (this.acc >= DT) {
        this.acc -= DT;
        this.stepOnce(input);
      }
    }
    this.render(dt);
    this.hudT += dt;
    if (this.hudT > 0.1) {
      this.hudT = 0;
      this.updateHud();
    }
  }

  private stepOnce(input: SimInput) {
    const sim = this.sim;
    sim.step(input);
    for (const o of this.others) o.sim.step(this.aiInput(o));
    this.rec.sample(sim, input.steer, DT);
    if (sim.phase === 'flying') {
      this.flightT += DT;
      if (sim.probe.kmh > 21) this.strongAir += DT;
    }
    if (this.lesson) {
      this.lesson.step(sim, input, DT);
      const p = this.lesson.p;
      if (this.setup.course && this.courseStart === null && sim.phase !== 'ready') this.courseStart = sim.t;
      if (p.done && !this.ended) {
        if (this.setup.course && this.courseStart !== null) this.courseTime = sim.t - this.courseStart;
        this.finishSoon(true);
      } else if (p.failed && !this.ended) this.finishSoon(false);
    }
    this.reactToEvents();
  }

  private finishing = false;
  private finishSoon(ok: boolean) {
    if (this.finishing) return;
    this.finishing = true;
    if (ok) sfx.win();
    else sfx.lose();
    this.flash(ok ? (this.setup.course ? '🏁 Course complete!' : '🎉 Lesson complete!') : `❌ ${this.lesson?.p.failed ?? ''}`, 1800);
    setTimeout(() => this.exit(false), 1700);
  }

  exit(quit: boolean) {
    if (this.ended) return;
    this.ended = true;
    this.destroy();
    const score = this.rec.finish(this.sim);
    this.host.onExit({
      setup: this.setup,
      score,
      rings: this.lesson?.p.ringIndex ?? 0,
      lessonDone: !!this.lesson?.p.done && !!this.setup.lesson,
      lessonFailed: this.lesson?.p.failed ?? null,
      courseTime: this.courseTime,
      strongWindAir: this.strongAir,
      quit,
    });
  }

  private reactToEvents() {
    const ev = this.sim.events;
    for (; this.seen < ev.length; this.seen++) {
      const e = ev[this.seen];
      switch (e.type) {
        case 'stall':
          if (this.sim.t - this.stallShownT > 3) {
            this.stallShownT = this.sim.t;
            this.haptic(40);
          }
          break;
        case 'collision':
          sfx.crash();
          this.haptic([60, 40, 60]);
          this.flash(`💥 Hit the ${e.detail === 'building' ? 'building' : 'obstacle'}!`, 1200);
          break;
        case 'canopy':
          this.haptic([30, 30, 30]);
          this.flash('🌿 Brushed the branches!', 1000);
          break;
        case 'entangled':
          sfx.crash();
          this.haptic([80, 50, 80, 50, 80]);
          break;
        case 'freed':
          sfx.star();
          this.haptic(30);
          this.flash('🎉 Freed! Fly it away from the tree.', 1600);
          break;
        case 'snap':
          sfx.cut();
          this.haptic([200]);
          this.flash('✂ The line snapped! The kite drifts away…', 2200);
          break;
        case 'landed':
          sfx.jump();
          this.haptic(30);
          break;
        case 'crashed':
          sfx.crash();
          this.haptic([120, 60, 120]);
          break;
        case 'launch':
          sfx.click();
          break;
      }
    }
    if (this.seen > ev.length) this.seen = ev.length;
  }

  // ------------------------------------------------------------- input

  private bindInput() {
    const root = this.host.root;
    const easy = this.host.progress.prefs.easy;
    const hold = (id: string, v: number) => {
      const b = $(root, id);
      let on = false;
      const down = (e: PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (easy) {
          // Accessibility: tap to start, tap again to stop.
          on = !on;
          this.reelHold = on ? v : 0;
          b.classList.toggle('on', on);
          if (on) $(root, v < 0 ? '#release' : '#pull').classList.remove('on');
          return;
        }
        b.setPointerCapture(e.pointerId);
        this.reelHold = v;
        b.classList.add('on');
      };
      const up = () => {
        if (easy) return;
        if (this.reelHold === v) this.reelHold = 0;
        b.classList.remove('on');
      };
      b.addEventListener('pointerdown', down);
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('lostpointercapture', up);
    };
    hold('#pull', -1);
    hold('#release', 1);

    // Virtual reel: spin it like a charkhi.
    const reel = $(root, '#reel');
    let lastA: number | null = null;
    let lastT = 0;
    const ang = (e: PointerEvent) => {
      const r = reel.getBoundingClientRect();
      return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2));
    };
    reel.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      reel.setPointerCapture(e.pointerId);
      lastA = ang(e);
      lastT = performance.now();
    });
    reel.addEventListener('pointermove', (e) => {
      if (lastA === null) return;
      const a = ang(e);
      let d = a - lastA;
      if (d > Math.PI) d -= 2 * Math.PI;
      if (d < -Math.PI) d += 2 * Math.PI;
      const now = performance.now();
      const dt = Math.max(8, now - lastT) / 1000;
      lastA = a;
      lastT = now;
      // Clockwise (positive on screen) reels in. One turn in ~0.7 s is full speed.
      const rate = d / dt / ((2 * Math.PI) / 0.7);
      this.reelSpin = Math.max(-1, Math.min(1, -rate));
      this.reelSpinT = now;
      (reel.firstElementChild as HTMLElement).style.transform = `rotate(${(a * 180) / Math.PI}deg)`;
    });
    const endReel = () => {
      lastA = null;
      this.reelSpin = 0;
    };
    reel.addEventListener('pointerup', endReel);
    reel.addEventListener('pointercancel', endReel);

    // Steering zones: left/right halves of the screen (the lower area in orbit view).
    const sim = $(root, '#sim');
    sim.addEventListener('pointerdown', (e) => {
      const t = e.target as HTMLElement;
      if (t.closest('button, .sim-reel, .sim-over, .sim-top')) return;
      const w = innerWidth;
      const orbitArea = this.view === 'orbit' && e.clientY < innerHeight * 0.45;
      this.pointers.set(e.pointerId, { role: orbitArea ? 'orbit' : e.clientX < w / 2 ? 'L' : 'R', x: e.clientX, y: e.clientY });
      sim.setPointerCapture(e.pointerId);
    });
    sim.addEventListener('pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      if (p.role === 'orbit') {
        this.orbit.yaw -= (e.clientX - p.x) * 0.006;
        this.orbit.pitch = Math.max(0.05, Math.min(1.2, this.orbit.pitch + (e.clientY - p.y) * 0.004));
      } else p.role = e.clientX < innerWidth / 2 ? 'L' : 'R';
      p.x = e.clientX;
      p.y = e.clientY;
    });
    const endP = (e: PointerEvent) => this.pointers.delete(e.pointerId);
    sim.addEventListener('pointerup', endP);
    sim.addEventListener('pointercancel', endP);
    sim.addEventListener(
      'wheel',
      (e) => {
        if (this.view === 'orbit') this.orbit.dist = Math.max(8, Math.min(70, this.orbit.dist + e.deltaY * 0.02));
      },
      { passive: true },
    );

    const kd = (e: KeyboardEvent) => {
      this.keys.add(e.key.toLowerCase());
      if (e.key === ' ') this.launch();
      if (e.key === 'Escape' || e.key.toLowerCase() === 'p') this.setUserPause(!this.userPaused);
    };
    const ku = (e: KeyboardEvent) => this.keys.delete(e.key.toLowerCase());
    addEventListener('keydown', kd);
    addEventListener('keyup', ku);
    this.cleanups.push(() => (removeEventListener('keydown', kd), removeEventListener('keyup', ku)));

    $(root, '#launch').addEventListener('click', () => this.launch());
    $(root, '#pause').addEventListener('click', () => this.setUserPause(true));
    const camBtn = $(root, '#cam');
    if (this.setup.ar) camBtn.hidden = true;
    camBtn.addEventListener('click', () => {
      this.view = this.view === 'player' ? 'wide' : this.view === 'wide' ? 'orbit' : 'player';
      this.camSmooth = null;
      this.flash(this.view === 'player' ? '🎥 Player view' : this.view === 'wide' ? '🎥 Wide view' : '🎥 Free camera: drag the sky to look around', 1500);
    });
  }

  private bindOrientation() {
    const onO = (e: DeviceOrientationEvent) => {
      if (e.alpha === null && e.beta === null) return;
      this.orient = { a: e.alpha ?? 0, b: e.beta ?? 0, g: e.gamma ?? 0, t: performance.now() };
      if (this.host.progress.prefs.gyro) {
        const B = deviceBasis(this.orient.a, this.orient.b, this.orient.g, screenAngle());
        // Tilt like a steering wheel: right edge down steers right.
        const roll = (Math.asin(Math.max(-1, Math.min(1, B.right.z))) * 180) / Math.PI;
        this.gyroSteer = Math.max(-1, Math.min(1, -roll / 25));
      }
    };
    const onM = (e: DeviceMotionEvent) => {
      const a = e.acceleration;
      if (a && a.x !== null) this.shake.push(a.x ?? 0, a.y ?? 0, a.z ?? 0);
    };
    addEventListener('deviceorientation', onO);
    addEventListener('devicemotion', onM);
    this.cleanups.push(() => (removeEventListener('deviceorientation', onO), removeEventListener('devicemotion', onM)));
  }

  private readInput(dt: number): SimInput {
    const p = this.host.progress.prefs;
    let target = 0;
    for (const q of this.pointers.values()) if (q.role !== 'orbit') target += q.role === 'L' ? -1 : 1;
    if (this.keys.has('arrowleft') || this.keys.has('a')) target -= 1;
    if (this.keys.has('arrowright') || this.keys.has('d')) target += 1;
    if (p.gyro && Math.abs(this.gyroSteer) > 0.08) target += this.gyroSteer;
    target = Math.max(-1, Math.min(1, target)) * p.sensitivity * (p.easy ? 0.75 : 1);
    // Smooth the steering so a tap is a nudge, not a jerk.
    const rate = 6;
    this.steer += Math.max(-rate * dt, Math.min(rate * dt, target - this.steer));
    let reel = this.reelHold;
    if (!reel && performance.now() - this.reelSpinT < 140) reel = this.reelSpin;
    if (this.keys.has('arrowup') || this.keys.has('w')) reel = -1;
    if (this.keys.has('arrowdown') || this.keys.has('s')) reel = 1;
    this.steerT = target;
    return { steer: this.steer, reel };
  }

  private launch() {
    const s = this.sim;
    if (this.paused) return;
    if (s.phase === 'ready') s.launch();
    else if (s.phase === 'landed' || s.phase === 'crashed' || s.phase === 'free') {
      s.relaunch();
      this.seen = s.events.length;
    }
  }

  // ------------------------------------------------------------- pause & tracking

  private trackPaused = false;
  private setTrackPause(on: boolean) {
    if (on === this.trackPaused && !on) return;
    this.trackPaused = on;
    this.paused = this.userPaused || this.trackPaused;
    if (this.userPaused) return;
    const over = $(this.host.root, '#over');
    if (on) {
      const r = this.track.reason ?? 'sensors';
      const t = TRACK_TEXT[r];
      const key = `track-${r}`;
      if (over.dataset.k === key) return;
      over.dataset.k = key;
      over.hidden = false;
      over.innerHTML = `<div class="sim-card"><div class="big-icon">${t.icon}</div><h3>${t.title}</h3><p>${t.text}</p>
        <p class="small muted">The kite is frozen in place until tracking is steady again. Then point your phone back toward the arrow and the flight continues.</p>
        <div class="sim-relocate">⬆ Look toward your launch direction</div>
        ${t.offer3d ? '<button class="btn blue block" data-to3d>Switch to 3D</button>' : ''}
        <button class="btn ghost block" data-exit>End flight</button></div>`;
      over.querySelector('[data-to3d]')?.addEventListener('click', () => (this.destroy(), (this.ended = true), this.host.onSwitchTo3D()));
      over.querySelector('[data-exit]')?.addEventListener('click', () => this.exit(true));
      this.haptic([40, 40, 40]);
    } else if (over.dataset.k?.startsWith('track-')) {
      over.hidden = true;
      over.dataset.k = '';
      this.flash('✅ Tracking steady: flying again', 1200);
    }
  }

  /** Settings changed while paused: apply them to this flight. */
  private applyPrefs() {
    const p = this.host.progress.prefs;
    this.sim.cfg.assist = p.assist;
    if (p.gyro && !this.orient) this.bindOrientation();
    const el = $(this.host.root, '#sim');
    el.classList.toggle('calm', p.lowDistraction);
    el.classList.toggle('easy', p.easy);
    el.classList.toggle('left-hand', p.hand === 'left');
  }

  private setUserPause(on: boolean) {
    if (this.ended) return;
    this.userPaused = on;
    this.paused = on || this.trackPaused;
    const over = $(this.host.root, '#over');
    if (!on) {
      over.hidden = true;
      over.dataset.k = '';
      if (this.trackPaused) this.setTrackPause(true);
      return;
    }
    const p = this.host.progress.prefs;
    over.dataset.k = 'pause';
    over.hidden = false;
    over.innerHTML = `<div class="sim-card"><h3>⏸ Paused</h3>
      <button class="btn blue block" data-resume>▶ Resume</button>
      <button class="btn ghost block" data-settings>⚙️ Settings</button>
      <button class="btn ghost block" data-end>🏁 End flight & see score</button></div>`;
    over.querySelector('[data-settings]')!.addEventListener('click', () => this.host.openSettings?.(over, () => this.applyPrefs()));
    over.querySelector('[data-resume]')!.addEventListener('click', () => this.setUserPause(false));
    over.querySelector('[data-end]')!.addEventListener('click', () => this.exit(true));
  }

  // ------------------------------------------------------------- camera & drawing

  private resize() {
    const q = this.quality;
    const dpr = Math.min(devicePixelRatio || 1, q === 2 ? 2 : q === 1 ? 1.5 : 1);
    this.canvas.width = Math.round(innerWidth * dpr);
    this.canvas.height = Math.round(innerHeight * dpr);
    this.canvas.style.width = innerWidth + 'px';
    this.canvas.style.height = innerHeight + 'px';
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.anCanvas.width = 72;
    this.anCanvas.height = Math.max(32, Math.round((72 * innerHeight) / innerWidth));
  }

  private camera(w: number, h: number): Cam {
    const sim = this.sim;
    if (this.setup.ar) {
      const o = this.orient;
      const B = o ? deviceBasis(o.a, o.b, o.g, screenAngle()) : { fwd: v3(0, 1, 0.6), up: v3(0, -0.6, 1), right: v3(1, 0, 0) };
      const v = this.host.video;
      const f = v ? videoFocal(v.videoWidth, v.videoHeight, w, h) : h * 0.9;
      return { pos: v3(0, 1.5, 0), fwd: norm(enuToSim(B.fwd, this.h0)), up: norm(enuToSim(B.up, this.h0)), right: norm(enuToSim(B.right, this.h0)), f, w, h };
    }
    const f = h / 2 / Math.tan((30 * Math.PI) / 180);
    const kite = sim.p;
    let pos: V3;
    let target: V3;
    if (this.view === 'orbit') {
      const mid = scale(add(kite, sim.anchor), 0.5);
      const o = this.orbit;
      pos = add(mid, v3(Math.sin(o.yaw) * -o.dist * Math.cos(o.pitch), Math.max(1, o.dist * Math.sin(o.pitch)), -Math.cos(o.yaw) * o.dist * Math.cos(o.pitch)));
      pos.y = Math.max(0.6, pos.y);
      target = mid;
    } else if (this.view === 'wide') {
      pos = v3(0, 5, -16);
      target = add(scale(kite, 0.6), scale(v3(0, 6, 12), 0.4));
    } else {
      return this.flyerCam(w, h);
    }
    // Smooth the look target so the view glides rather than jitters.
    this.camSmooth = this.camSmooth ? add(this.camSmooth, scale(sub(target, this.camSmooth), 0.08)) : target;
    return lookAt(pos, this.camSmooth, f, w, h);
  }

  private camYaw = 0;
  private camPitch = 0.3;
  private camF = 0;
  /**
   * The default view, framed like the kite battles: you stand at the bottom of
   * the screen with the skyline behind, the kite up in the sky. The lens widens
   * as the kite climbs so both stay in view; only for a kite almost overhead does
   * the horizon slide down out of the picture.
   */
  private flyerCam(w: number, h: number): Cam {
    const kite = this.sim.p;
    const pos = v3(0.6, 0.95, -6);
    const d = sub(kite, pos);
    const elev = Math.atan2(d.y, Math.hypot(d.x, d.z));
    const yawWant = Math.atan2(d.x, d.z) * 0.85;
    const HZ = 0.3; // horizon this far below the middle (fraction of the height)
    const TOP = 0.36; // kite at most this far above the middle
    const fit = (f: number) => Math.atan((HZ * h) / f) + Math.atan((TOP * h) / f);
    let lo = 0.45 * h;
    let hi = 0.95 * h;
    let f = hi;
    if (fit(hi) < elev) {
      for (let i = 0; i < 18; i++) {
        f = (lo + hi) / 2;
        if (fit(f) > elev) lo = f;
        else hi = f;
      }
    }
    let pitch = Math.atan((HZ * h) / f);
    pitch = Math.max(pitch, elev - Math.atan((TOP * h) / f));
    const k = this.camF ? 0.08 : 1;
    this.camF += (f - this.camF) * k;
    this.camPitch += (pitch - this.camPitch) * k;
    this.camYaw += (yawWant - this.camYaw) * k;
    const cp = Math.cos(this.camPitch);
    const fwd = v3(Math.sin(this.camYaw) * cp, Math.sin(this.camPitch), Math.cos(this.camYaw) * cp);
    return lookAt(pos, add(pos, fwd), this.camF, w, h);
  }

  private render(dt: number) {
    const w = innerWidth;
    const h = innerHeight;
    const ctx = this.ctx;
    const cam = this.camera(w, h);
    ctx.clearRect(0, 0, w, h);
    // In AR the camera <video> sits behind this transparent canvas.
    this.renderer.draw(ctx, {
      cam,
      sim: this.sim,
      others: this.others,
      look: this.look,
      env: this.setup.env,
      obstacles: this.obstacles,
      drawn: this.setup.ar ? this.setup.virtualInAr ?? [] : undefined,
      wind: this.wind,
      rings: this.setup.rings,
      ringIndex: this.lesson?.p.ringIndex ?? 0,
      ar: this.setup.ar,
      mask: this.mask,
      showVolumes: this.setup.ar,
      t: this.sim.t,
      dt: this.paused ? 0 : dt,
      quality: this.quality,
      showPlayer: true,
      flyer: this.flyerLook,
      input: this.lastInput,
      tug: this.tugGlow,
    });
    // Off-screen kite: an arrow on the edge pointing to it.
    const edge = $(this.host.root, '#edge');
    const kp = project(cam, this.sim.p);
    const off = !kp || kp.x < 0 || kp.x > w || kp.y < 0 || kp.y > h;
    edge.hidden = !off;
    if (off) {
      const d = sub(this.sim.p, cam.pos);
      const ax = dot(d, cam.right);
      const ay = dot(d, cam.up);
      const a = Math.atan2(-ay, ax);
      const r = Math.min(w, h) * 0.42;
      edge.style.left = `${w / 2 + Math.cos(a) * r}px`;
      edge.style.top = `${h / 2 + Math.sin(a) * r}px`;
      edge.style.setProperty('--a', `${(a * 180) / Math.PI + 90}deg`);
    }
    // Relocalisation arrow while tracking is lost.
    if (this.trackPaused) {
      const el = this.host.root.querySelector<HTMLElement>('.sim-relocate');
      if (el) {
        const d = v3(0, 0.5, 1);
        const ax = dot(d, cam.right);
        const az = dot(d, cam.fwd);
        const ay = dot(d, cam.up);
        const a = (Math.atan2(ax, Math.abs(az) < 0.2 ? ay : az) * 180) / Math.PI;
        el.style.setProperty('--a', `${a}deg`);
      }
    }
  }

  private adaptQuality(ms: number) {
    this.frameMs.push(ms);
    if (this.frameMs.length > 90) this.frameMs.shift();
    this.qT += ms;
    if (this.qT < 2500 || this.frameMs.length < 60) return;
    this.qT = 0;
    const avg = this.frameMs.reduce((a, b) => a + b, 0) / this.frameMs.length;
    const old = this.quality;
    if (avg > 26 && this.quality > 0) this.quality--;
    else if (avg < 15 && this.quality < 2 && !this.host.lowPower) this.quality++;
    if (old !== this.quality) this.resize();
  }

  // ------------------------------------------------------------- AR analysis

  private analyse() {
    const v = this.host.video;
    if (!v || v.readyState < 2) return;
    const c = this.anCanvas;
    drawCover(this.anCtx, v, c.width, c.height);
    const r = this.analyzer.analyze(this.anCtx.getImageData(0, 0, c.width, c.height));
    this.mask = r;
    // Keep refining the obstacle map while flying (only when tracking is good).
    if (this.setup.skyline && this.track.ok && this.orient) {
      const cam = this.camera(innerWidth, innerHeight);
      const k = c.width / innerWidth;
      this.setup.skyline.addFrame(r, { ...cam, f: cam.f * k, w: c.width, h: c.height });
      this.mapT += 0.16;
      if (this.mapT > 3) {
        this.mapT = 0;
        const next = this.setup.skyline.obstacles(this.setup.obstacleDist ?? 30);
        this.obstacles.length = 0;
        this.obstacles.push(...next, ...(this.setup.virtualInAr ?? []));
      }
    }
  }

  // ------------------------------------------------------------- festival AI

  private addFestivalKites() {
    const kites = ['rokkaku', 'delta', 'fighter', 'box'];
    const spots = [v3(-26, 1.3, -4), v3(22, 1.3, 2), v3(-12, 1.3, 10), v3(36, 1.3, -6)];
    kites.forEach((id, i) => {
      const prof = profileById(id);
      const sim = new KiteSim({ profile: prof, wind: this.wind, anchor: spots[i], line: { length: 26 + i * 6 }, launchAt: add(spots[i], v3(0, 1, 24 + i * 6)), assist: 'beginner', seed: 100 + i });
      sim.launch();
      this.others.push({ sim, look: { kite: [prof.colors[0], prof.colors[1], prof.colors[2]], line: ['#fdf6e3'], trail: null }, phase: i * 1.7 });
    });
  }

  private aiInput(o: { sim: KiteSim; phase: number }): SimInput {
    const s = o.sim;
    if (s.phase === 'landed' || s.phase === 'crashed' || s.phase === 'free') {
      if (Math.random() < 0.002) {
        s.relaunch();
        s.launch();
      }
      return { steer: 0, reel: 0 };
    }
    // Gentle figure-eights, holding a firm line.
    const want = Math.sin(s.t * 0.35 + o.phase) * 0.6;
    const r = s.line.tension / s.breakLoad;
    return { steer: Math.max(-1, Math.min(1, (want - s.psi) * 1.5)), reel: r < 0.04 ? -0.6 : r > 0.6 ? 0.6 : 0 };
  }

  // ------------------------------------------------------------- HUD

  private updateHud() {
    const root = this.host.root;
    const sim = this.sim;
    const probe = sim.probe;
    const cam = this.camera(innerWidth, innerHeight);
    // Wind arrow relative to the view.
    const wv = probe.v;
    const a = Math.atan2(dot(wv, cam.right), dot(wv, norm(v3(cam.fwd.x, 0, cam.fwd.z), v3(0, 0, 1))));
    $(root, '#warrow').style.transform = `rotate(${(a * 180) / Math.PI - 90}deg)`;
    $(root, '#wkmh').textContent = String(Math.round(probe.kmh));
    const gust = $(root, '#gust');
    gust.textContent = probe.gust > 0.35 ? '💨 gust' : probe.gust < -0.35 ? '🍃 lull' : probe.shadow > 0.3 ? '🌀 rough air' : '';
    $(root, '#alt').textContent = String(Math.max(0, Math.round(sim.altitude - 0.3)));
    const ft = Math.floor(this.flightT);
    $(root, '#ft').textContent = `${Math.floor(ft / 60)}:${String(ft % 60).padStart(2, '0')}`;
    // Stability (smoothed): heading wobble and bank.
    const stab = sim.airborne ? Math.max(0, 100 - Math.abs(sim.psiDot) * 45 - Math.abs(Math.sin(sim.psi)) * 35 - (sim.stalled ? 40 : 0)) : 100;
    this.stabShown += (stab - this.stabShown) * 0.3;
    const sb = $(root, '#stab');
    sb.style.width = `${this.stabShown}%`;
    sb.className = this.stabShown > 65 ? 'ok' : this.stabShown > 35 ? 'mid' : 'bad';
    const ratio = sim.line.broken ? 0 : sim.line.tension / sim.breakLoad;
    const tb = $(root, '#ten');
    tb.style.width = `${Math.min(100, ratio * 100)}%`;
    tb.className = ratio > 0.85 ? 'bad' : ratio > 0.65 ? 'mid' : 'ok';
    $(root, '#tentxt').textContent = sim.line.broken ? '✂' : ratio > 0.85 ? '⚠ high' : ratio < 0.02 && sim.line.taut < 0.5 ? 'slack' : `${sim.line.tension < 9.5 ? sim.line.tension.toFixed(1) : Math.round(sim.line.tension)} N`;
    $(root, '#len').textContent = String(Math.round(sim.line.length));
    $(root, '#lstate').textContent = (LINE_ICON[sim.line.state()] ?? '') + (sim.clutch ? ' · clutch' : '');
    if (ratio > 0.8 && sim.airborne) {
      this.tenTick += 0.1;
      if (this.tenTick > 0.4) {
        this.tenTick = 0;
        this.haptic(12);
      }
    }
    // Obstacle warning (never rewards getting close).
    const warn = $(root, '#warn');
    const near = sim.nearest && sim.clearance < 6 && sim.airborne;
    warn.hidden = !near;
    if (near && sim.nearest) {
      const d = Math.max(0, sim.clearance);
      warn.className = 'sim-warn ' + (d < 2.5 ? 'bad' : 'mid');
      warn.innerHTML = `⚠️ ${obstacleLabel(sim.nearest)} ${d.toFixed(1)} m${this.setup.ar ? ` <small>(approx. ${Math.round(sim.nearest.confidence * 100)}%)</small>` : ''}`;
      if (!this.wasNear) this.haptic(20);
    }
    this.wasNear = !!near;
    // Banner: the most important thing right now.
    const banner = $(root, '#banner');
    let msg = '';
    if (performance.now() < this.bannerUntil) msg = banner.dataset.flash ?? '';
    else if (sim.phase === 'entangled') msg = `🌳 Stuck in the tree! <b>Pull</b> until the line is firm, then <b>release</b>. Repeat to tug it free.<i class="sim-bar"><b class="ok" style="width:${Math.round(sim.freeProgress * 100)}%"></b></i>`;
    else if (sim.stalled && sim.airborne) msg = '⚠️ <b>STALL</b>: the kite is falling flat. Pull in to get air over the sail.';
    else if (sim.phase === 'ready') msg = probe.kmh < 5 ? '🍃 Very little wind. Pull hard right after launch, or try a lighter kite.' : '🪁 Your helper is holding the kite downwind. Tap <b>LAUNCH</b>.';
    else if (sim.phase === 'landed') msg = '🛬 Landed. Tap <b>LAUNCH</b> to fly again.';
    else if (sim.phase === 'crashed') msg = '💥 Crashed. Tap <b>LAUNCH</b> to try again.';
    else if (sim.phase === 'free') msg = '✂ Line broken. Tap <b>LAUNCH</b> for a new kite and line.';
    banner.hidden = !msg;
    if (msg && banner.innerHTML !== msg) banner.innerHTML = msg;
    const launch = $(root, '#launch');
    launch.hidden = !(sim.phase === 'ready' || sim.phase === 'landed' || sim.phase === 'crashed' || sim.phase === 'free');
    launch.textContent = sim.phase === 'ready' ? '🪁 LAUNCH' : '🔄 RELAUNCH';
    this.updateObjective();
  }

  private flash(html: string, ms: number) {
    const banner = $(this.host.root, '#banner');
    banner.dataset.flash = html;
    banner.innerHTML = html;
    banner.hidden = false;
    this.bannerUntil = performance.now() + ms;
  }

  private updateObjective() {
    const box = $(this.host.root, '#obj');
    if (!this.lesson) {
      box.hidden = true;
      return;
    }
    const o = this.lesson.current;
    const p = this.lesson.p;
    box.hidden = false;
    const n = this.lesson.objectives.length;
    const remain = Math.max(0, Math.ceil(this.lesson.limit - p.t));
    $(this.host.root, '#objtxt').innerHTML = o ? `<small>Step ${Math.min(n, p.index + 1)} of ${n} · ⏳ ${remain}s</small> ${o.text}` : '✅ Done!';
    $(this.host.root, '#objbar').style.width = `${Math.round((o ? p.frac : 1) * 100)}%`;
  }

  private haptic(p: number | number[]) {
    buzz(p, this.host.vibrate);
  }
}

export function screenAngle() {
  const so = screen.orientation as ScreenOrientation | undefined;
  if (so && typeof so.angle === 'number') return so.angle;
  const w = window as unknown as { orientation?: number };
  return typeof w.orientation === 'number' ? (w.orientation + 360) % 360 : 0;
}

/** Wind settings for a preset id. Free flight uses a fresh seed each time. */
export function windForPreset(id: string, seed = Math.floor(Math.random() * 1e6)): Partial<WindConfig> {
  const p = WIND_PRESETS.find((w) => w.id === id) ?? WIND_PRESETS[2];
  const gust = { calm: 0.2, light: 0.3, moderate: 0.4, strong: 0.5, vstrong: 0.55 }[p.id] ?? 0.4;
  const turbulence = { calm: 0.15, light: 0.25, moderate: 0.35, strong: 0.45, vstrong: 0.5 }[p.id] ?? 0.35;
  return { speedKmh: p.kmh, gust, turbulence, veerDeg: 8, seed };
}

/** Heading the phone camera faces now (for the AR origin step). */
export function currentHeading(alpha: number, beta: number, gamma: number) {
  return headingOf(deviceBasis(alpha, beta, gamma, screenAngle()).fwd);
}

export const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const ringsDist = (rings: Ring[]) => rings.reduce((a, r, i) => (i ? a + len(sub(r.c, rings[i - 1].c)) : 0), 0);
