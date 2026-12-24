import type { BotDef, KiteDef, LevelDef } from '../data';
import { kiteById } from '../data';
import type { Settings } from '../storage';
import { SceneAnalyzer, isSkyAt, type SceneResult } from '../ar/scene';
import { drawCover } from '../ar/camera';
import type { HandTracker } from '../input/hand';
import { sfx, buzz } from '../audio';
import { makeRng, clamp } from './rng';
import { Wind, type WindSample } from './wind';
import { angleDiff, emptyControl, farScale, newKite, speedOf, stepKite, GROUND_Y, CEILING_Y, LINE_BATTLE, LINE_MAX, LINE_MIN, type Control, type KiteBody, holdForLaunch, launchKite } from './physics';
import { KiteTail } from './tail';
import { drawFlyer, lookFor, type FlyerLook } from './flyer';
import { cleanCutReady, conditionOf, duelTick, isStyle, newFighter, sawRate, segmentIntersection, STYLES, TENSION_LOW, tensionZone, type Condition, type DuelEvent, type Fighter, type Pt, type Style, type TensionZone } from './duel';
import type { NetMsg } from '../net/protocol';
import { drawGround2D, drawItem, drawKite, drawSky2D, makeBackdrop, ScreenRope, type Backdrop, type ItemType } from './render';

export interface GameConfig {
  level: LevelDef;
  mode: 'ar' | '2d';
  kite: KiteDef;
  bot: BotDef | null;
  /** Your avatar and name: they decide how your flyer looks. */
  avatar?: string;
  playerName?: string;
  /** Optional kite for the bot (e.g. an arena champion's wild species). */
  botKite?: KiteDef;
  seed: number;
  settings: Settings;
  /** Live camera feed used as the AR background. */
  video: HTMLVideoElement | null;
  /** Feed used for fingertip tracking (rear camera in AR, front camera in 2D). */
  handVideo: HTMLVideoElement | null;
  handMirror: boolean;
  hand: HandTracker | null;
  goalCoins: number;
  duration: number;
  /** Start-of-match power-ups. */
  startPowers?: Partial<Record<PowerType, number>>;
  /** Friend Battle: the opponent (cfg.bot) is a real player on another phone. */
  net?: NetLink;
  /** Your fighting style, and the opponent's. */
  style?: Style;
  botStyle?: Style;
  /** Durability (damage builds up) or Elimination (one clean cut wins). */
  rules?: 'durability' | 'elimination';
  /** 360° battle sky (all the way round, look with the gyro). Off: a fixed arena. */
  sky360?: boolean;
}

/** Link to a friend's phone. The host runs the authoritative duel. */
export interface NetLink {
  role: 'host' | 'guest';
  send(m: NetMsg): void;
  /** Messages received since the last call. */
  drain(): NetMsg[];
  isAlive(): boolean;
}

export type PowerType = 'shield' | 'speed' | 'magnet';

export interface GameResult {
  score: number;
  coins: number;
  stars: number;
  gems: number;
  won: boolean;
  timeLeft: number;
  duration: number;
  reason: 'goal' | 'timeout' | 'cut' | 'was-cut' | 'quit' | 'opponent-left' | 'draw';
  hpLeft: number;
}

export interface Hud {
  /**
   * In a fight: metres of line still to let out before the kites can fight
   * (both must be up on 60 m or more); 0 once they can.
   */
  toFight: number;
  /** Your kite is held for launch: show the LAUNCH button. */
  canLaunch: boolean;
  /** 360° sky on. */
  sky360: boolean;
  /** Kites on screen (CSS px from the canvas's top left), so the HUD can turn see-through over them. */
  kites: { x: number; y: number }[];
  score: number;
  coins: number;
  goal: number;
  timeLeft: number;
  wind: WindSample;
  /** Air fuel 0..1. */
  fuel: number;
  /** String tension 0..1 and its zone. */
  tension2: number;
  tensionZone: TensionZone;
  /** Damage 0..100 and condition, for you and the opponent. */
  myDamage: number;
  myCondition: Condition;
  foeDamage: number;
  foeCondition: Condition;
  /** A clean CUT is on right now (counter opening, or the foe is critical). */
  cleanCut: boolean;
  /** Seconds left of your counterattack opening. */
  opening: number;
  /** The opponent is winding up a strike at you. */
  incoming: boolean;
  /** You are over-extended (missed strike or rushed cut). */
  overext: boolean;
  /** You are upwind of / above the opponent. */
  windEdge: boolean;
  /** Rough air at your kite (0..1). */
  rough: number;
  /** A sudden gust: -1/1 = coming from that side soon, 0 = none; gustNow = blowing. */
  gustSoon: number;
  gustNow: boolean;
  style: Style;
  rules: 'durability' | 'elimination';
  /** Which way the view faces, degrees (0 = where the battle started). */
  heading: number;
  running: boolean;
  /** Astra (ultimate) charge 0..1, and seconds left while it is active. */
  astra: number;
  astraOn: number;
  /** Line let out (Dheel) right now. */
  slack: boolean;
  /** Line out on the reel, in (game) metres. */
  lineM: number;
  /** Seconds until Dive can be used again. */
  diveCooldown: number;
  tension: number;
  powers: Record<PowerType, number>;
  active: Record<PowerType, number>;
  playerHp: number;
  botHp: number;
  crossing: boolean;
  countdown: number;
  scene: SceneResult | null;
  lowSky: boolean;
  paused: boolean;
  handSeen: boolean;
  cutReady: boolean;
  /** While strings cross: -1 (friend/rival out-pulls you) … +1 (you win the saw). */
  sawEdge: number;
}

interface Item {
  type: ItemType;
  x: number;
  y: number;
  r: number;
  age: number;
  life: number;
  phase: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  color: string;
  size: number;
  text?: string;
}

interface FreeKite {
  body: KiteBody;
  def: KiteDef;
  spin: number;
  t: number;
}

const DT = 1 / 60;
/** Half the distance between the two string anchors in a Friend Battle. */
const NET_HALF_GAP = 0.26;
/** Each flyer can run this far either side of where they start (their marked zone). */
export const ZONE_HALF = 0.22;
/** With the 360° sky off, the battlefield is this wide either side of the middle. */
export const ARENA_HALF = 1.2;

/**
 * One step of a flyer's run: moves only while a run button is held (input -1..1),
 * eases in and stops dead when let go, and never leaves the zone around z.
 */
export function stepRun(a: number, v: number, input: number, z: number, dt: number, half = ZONE_HALF, top = 0.5 * 1.15) {
  const want = input * top;
  v += (want - v) * Math.min(1, dt * 6);
  if (!input && Math.abs(v) < 0.02) v = 0;
  a += v * dt;
  const off = a - z;
  if (Math.abs(off) > half) {
    a = z + Math.sign(off) * half;
    if (Math.sign(v) === Math.sign(off)) v = 0;
  }
  return { a, v };
}
/**
 * The sky wraps all the way round: WORLD_C world units = 360°. A portrait phone
 * screen (aspect ~0.5) then shows about 45°, close to a phone camera's view.
 */
export const WORLD_C = 4;
/** Shortest signed distance on the 360° circle. */
export const wrapC = (d: number) => d - WORLD_C * Math.round(d / WORLD_C);
/** How fast flyers run (world units per second). */
const RUN = 0.5;
/** Nose swing (radians per second) that counts as a quick turn. */
/** Nose swing (rad/s) that counts as a quick turn, if it starts suddenly. */
// Battle kites turn like the simulator's patang (about 1.2–2.5 rad/s flat out),
// so a hard turn from steady flight is a quick turn.
const QUICK_TURN_RATE = 1.15;
/** How far the reel can wind the line in and let it out (view heights). */
export { LINE_MIN, LINE_MAX };
/** Each fighting style's line length for an AI rival (×30 = metres). */
const BOT_LINE: Record<Style, number> = { aggressive: 66 / 30, tactical: 78 / 30, defensive: 88 / 30 };
/** The swing must build up within this long (circling round and round is not a quick turn). */
const QUICK_TURN_WINDOW = 0.5;
const DUEL_EVENTS: DuelEvent[] = ['clean-cut', 'rushed-cut', 'strike-hit', 'strike-dodged', 'dodged', 'strike-start'];
const isDuelEvent = (e: unknown): e is DuelEvent => DUEL_EVENTS.includes(e as DuelEvent);
const KITE_RADIUS = 0.055;
/**
 * How far away the sky looks: kites and the rewards around them (coins, air
 * fuel, stars, power-ups) are drawn at this share of their old size, so they
 * look far out in the sky, about as big as the simulator shows a kite on its line.
 */
export const FAR_DRAW = 0.6;
/** Drawn size for a kite on this much line, relative to the normal 80 m battle line. */
const farRel = (len: number) => farScale(len) / farScale(LINE_BATTLE);
/** Pickup range for those smaller rewards: a little more than they look, so they stay easy to grab. */
const PICK_K = 0.85;

export class Game {
  private ctx: CanvasRenderingContext2D;
  private W = 1;
  private H = 1;
  private dpr = 1;
  private aspect = 1;
  private raf = 0;
  private last = 0;
  private acc = 0;
  private rng: () => number;
  private wind: Wind;
  private windNow: WindSample = { x: 0, y: 0, kmh: 0 };
  private bd: Backdrop;
  private t = 0;

  // Camera: cx = world x at the centre of the screen (wraps round 360°), cy = bottom.
  private cx = 0;
  private cy = 0;
  private lookTarget = { x: 0, y: 0 };
  /** True once the gyroscope drives the view (turn the phone to look around). */
  private gyro = false;
  // Where each flyer stands on the ground, and how fast they are running.
  private pax = 0;
  private bax = 0;
  private pRun = 0;
  private bRun = 0;
  /** Centre of each flyer's running zone. */
  private pax0 = 0;
  private bax0 = 0;
  /** 360° sky on (look all round, no side walls). */
  private wide: boolean;
  /** How far a flyer can run either side of their zone centre. */
  private zoneHalf = ZONE_HALF;
  /** Screen layout in world units: top = highest a kite may fly (under the HUD), floor = roof line height. */
  private stageTop = 1;
  private floorW = 0;
  private orientBase: { a: number; b: number; side: boolean } | null = null;
  /** Camera heading when the gyro was last centred. */
  private cx0 = 0;

  private player: KiteBody;
  private playerTail = new KiteTail();
  private bot: KiteBody | null = null;
  private botTail = new KiteTail();
  private botDef: KiteDef | null = null;
  private pf: Fighter;
  private bf: Fighter | null = null;
  private botBrain = { side: 1, flipIn: 2, aim: { x: 0, y: 0 }, shieldUsed: false, cutDelay: 0, dheel: 0, lane: 1, laneIn: 6, flee: 0, attackIn: 2, pull: 0, reacted: false, dodgeIn: 0 };
  private free: FreeKite[] = [];
  private crossPt: Pt | null = null;
  private sawEdge = 0;
  // Friend Battle state.
  private remote: { dx: number; dy: number; vx: number; vy: number; a: number; tn: number; cr: number; sp: number; pw: number; md?: number; ax?: number; zo?: number; hw?: number; ln?: number; at: number } | null = null;
  private remoteCut = false;
  private netSendIn = 0;
  private duelSendIn = 0;
  private netDeadFor = 0;
  private netWait = 0;

  private items: Item[] = [];
  private spawnIn = 1;
  private particles: Particle[] = [];

  private ctrl: Control = emptyControl();
  private keys = new Set<string>();
  private pointer: { id: number; x: number; y: number; hist: { y: number; t: number }[]; downT: number; downX: number; downY: number } | null = null;
  private jumpQueued = false;
  private cutQueued = false;
  private boostHeld = false;
  // On-screen pad (joystick + buttons) and gamepad.
  private stick = { x: 0, y: 0 };
  private held = { pull: false, dheel: false, runL: false, runR: false };
  /** Real-kite controls: nose turn from the steering zones (-1..1) and the reel (+ = wind in). */
  private turnIn = 0;
  private reelIn = 0;
  private reelKeys = 0;
  private prevPull = false;
  private prevRel = false;
  /** Run input for your flyer, -1..1 (buttons, Q/E keys or the right stick). */
  private runIn = 0;
  /** Where each flyer's string hand is on screen (2D), and their looks. */
  private pHand: Pt | null = null;
  private bHand: Pt | null = null;
  private pLook: FlyerLook | null = null;
  private bLook: FlyerLook | null = null;
  private hurtP = 0;
  private hurtB = 0;
  private lastHp = { p: 100, b: 100 };
  private diveQueued = false;
  private astraQueued = false;
  private padPrev: boolean[] = [];
  private astra = 0;
  private myEdge = 1;
  private roughNow = 0;
  private turns = { p: { h: 0, rate: 0, cd: 0, dir: 0, calm: 0 }, b: { h: 0, rate: 0, cd: 0, dir: 0, calm: 0 } };
  private astraOn = 0;
  private emptyWarned = false;

  private score = 0;
  private coins = 0;
  private starsGot = 0;
  private gems = 0;
  private timeLeft: number;
  private countdown = 3;
  private paused = false;
  private ended = false;
  private endTimer = -1;
  private endResult: GameResult | null = null;
  private powers: Record<PowerType, number> = { shield: 0, speed: 0, magnet: 0 };
  private active: Record<PowerType, number> = { shield: 0, speed: 0, magnet: 0 };

  private analyzer = new SceneAnalyzer();
  private scene: SceneResult | null = null;
  private sceneCanvas = document.createElement('canvas');
  private maskCanvas = document.createElement('canvas');
  private fgCanvas = document.createElement('canvas');
  private sceneTimer = 0;
  private lowSkyFor = 0;
  private handTimer = 0;
  private hudTimer = 0;

  onHud: (h: Hud) => void = () => {};
  onEnd: (r: GameResult) => void = () => {};
  onToast: (msg: string) => void = () => {};

  constructor(private canvas: HTMLCanvasElement, private cfg: GameConfig) {
    this.ctx = canvas.getContext('2d')!;
    this.rng = makeRng(cfg.seed);
    this.wind = new Wind(cfg.level.wind, cfg.seed);
    this.bd = makeBackdrop(cfg.seed + cfg.level.id, WORLD_C, cfg.net?.role === 'guest');
    this.timeLeft = cfg.duration;
    // AR always looks around the real sky with the gyro.
    this.wide = !!cfg.sky360 || cfg.mode === 'ar';
    this.resize();
    if (cfg.net || cfg.bot) {
      this.pax = -NET_HALF_GAP;
      this.bax = NET_HALF_GAP;
    }
    this.pax0 = this.pax;
    this.bax0 = this.bax;
    this.player = newKite(this.playerAnchor(), LINE_BATTLE);
    this.pf = newFighter(cfg.kite.stringControl, cfg.style ?? 'tactical');
    if (cfg.bot) {
      this.botDef = cfg.botKite ?? kiteById(cfg.bot.kite);
      this.bf = newFighter(this.botDef.stringControl, isStyle(cfg.botStyle) ? cfg.botStyle : 'tactical');
      // Rivals fly their own line: an aggressive fighter a short, quick one; a
      // defensive one far out, high and small. (A remote friend's is synced.)
      this.bot = newKite(this.botAnchor(), cfg.net ? LINE_BATTLE : BOT_LINE[this.bf.style]);
      this.bot.x += 0.1;
    }
    // Like the simulator, every kite starts held up by a helper, waiting for LAUNCH.
    holdForLaunch(this.player, this.playerAnchor());
    if (this.bot && !cfg.net) holdForLaunch(this.bot, this.botAnchor());
    for (const [k, v] of Object.entries(cfg.startPowers ?? {})) this.powers[k as PowerType] = v ?? 0;
    this.bind();
  }

  // ---------- lifecycle ----------

  start() {
    this.last = performance.now();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      const elapsed = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      this.frame(now, elapsed);
    };
    this.raf = requestAnimationFrame(loop);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.unbind();
  }

  setPaused(p: boolean) {
    if (this.ended) return;
    this.paused = p;
    this.emitHud();
  }

  isPaused() {
    return this.paused;
  }

  quit() {
    this.cfg.net?.send({ t: 'bye' });
    this.finish(false, 'quit', 0);
  }

  // ---------- input ----------

  private onResize = () => this.resize();
  private onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    const k = e.key.toLowerCase();
    this.keys.add(k);
    // Same layout as Yodhha: WASD steer · J pull · K cut · L dheel · Shift dive · Space tug · U power · I astra.
    if (k === ' ') this.jumpQueued = true;
    if (e.key === 'Enter') this.launchQueued = true;
    if (k === 'k' || k === 'c') this.cutQueued = true;
    if (e.key === 'Shift') this.diveQueued = true;
    if (k === 'i') this.astraQueued = true;
    if (k === 'u') this.onPowerKey();
    if (e.key === '1') this.usePower('shield');
    if (e.key === '2') this.usePower('speed');
    if (e.key === '3') this.usePower('magnet');
    if (e.key === 'Escape' || e.key.toLowerCase() === 'p') this.setPaused(!this.paused);
    if ([' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) e.preventDefault();
  };
  private onKeyUp = (e: KeyboardEvent) => this.keys.delete(e.key.toLowerCase());
  private onPointerDown = (e: PointerEvent) => {
    if (this.pointer) return;
    this.canvas.setPointerCapture?.(e.pointerId);
    const now = performance.now();
    this.pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, hist: [{ y: e.clientY, t: now }], downT: now, downX: e.clientX, downY: e.clientY };
  };
  private onPointerMove = (e: PointerEvent) => {
    const p = this.pointer;
    if (!p || p.id !== e.pointerId) return;
    const now = performance.now();
    p.x = e.clientX;
    p.y = e.clientY;
    p.hist.push({ y: e.clientY, t: now });
    while (p.hist.length > 2 && now - p.hist[0].t > 90) p.hist.shift();
    // Flick up = jump.
    const dtMs = now - p.hist[0].t;
    if (dtMs > 10) {
      const vy = (p.hist[0].y - e.clientY) / dtMs; // px/ms, positive = up
      if (vy * 1000 > this.H / this.dpr * 1.6) {
        this.jumpQueued = true;
        p.hist = [{ y: e.clientY, t: now }];
      }
    }
  };
  private onPointerUp = (e: PointerEvent) => {
    const p = this.pointer;
    if (!p || p.id !== e.pointerId) return;
    const ms = performance.now() - p.downT;
    const quick = ms < 220 && Math.hypot(e.clientX - p.downX, e.clientY - p.downY) < 14;
    // Tap = jump; a short upward swipe = jump too.
    const swipeUp = ms < 350 && p.downY - e.clientY > (this.H / this.dpr) * 0.08;
    if (quick || swipeUp) this.jumpQueued = true;
    this.pointer = null;
  };
  private onOrient = (e: DeviceOrientationEvent) => {
    if (!this.wide || e.alpha == null || e.beta == null) return;
    // Held sideways, the phone's tilt axes swap: re-centre whenever the screen turns.
    const sideways = this.W > this.H;
    if (!this.orientBase || this.orientBase.side !== sideways) {
      this.cx0 = this.orientBase ? this.cx : 0;
      this.orientBase = { a: e.alpha, b: e.beta, side: sideways };
    }
    this.gyro = true;
    let da = this.orientBase.a - e.alpha;
    if (da > 180) da -= 360;
    if (da < -180) da += 360;
    // Turning round 360° pans across the whole sky.
    this.lookTarget.x = this.cx0 + (da / 360) * WORLD_C;
    // Tilting up looks higher (portrait only: held sideways, beta no longer means tilt).
    this.lookTarget.y = sideways ? 0 : clamp((e.beta - this.orientBase.b) / 50, -0.15, 0.35);
  };
  private onVisibility = () => {
    if (document.hidden) this.setPaused(true);
  };

  private bind() {
    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('deviceorientation', this.onOrient);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
  }

  private unbind() {
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('deviceorientation', this.onOrient);
    document.removeEventListener('visibilitychange', this.onVisibility);
  }

  /** On-screen buttons. */
  jump() {
    this.jumpQueued = true;
  }
  cut() {
    this.cutQueued = true;
  }
  setBoost(on: boolean) {
    this.boostHeld = on;
  }
  /** Joystick, -1..1 each axis (y up). */
  setStick(x: number, y: number) {
    this.stick.x = x;
    this.stick.y = y;
  }
  /** Steering zones: -1 = hold left, +1 = hold right (turns the nose). */
  /** LAUNCH: the helper lets go and the wind takes your kite up (as in the simulator). */
  launch() {
    if (this.paused || this.countdown > 0 || this.endResult) {
      return false;
    }
    if (!this.player.ready) return false;
    launchKite(this.player);
    this.readyFor = 0;
    sfx.jump();
    this.burst(this.player.x, this.player.y, 8, 'rgba(255,255,255,0.8)', 0.006);
    return true;
  }
  private readyFor = 0;
  /** Both kites are out 60 m or more, so the strings can fight. */
  private fightReady = false;
  /** The strings, drawn as ropes like the simulator's line. */
  private pRope = new ScreenRope();
  private bRope = new ScreenRope();
  private botReadyFor = 0;
  private launchQueued = false;
  /** A steady 0..1 from the seed (the rival's launch delay). */
  private seedFrac() {
    return ((this.cfg.seed * 9301 + 49297) % 233280) / 233280;
  }

  /** Phone tilt steering, -1..1 (0 = off or level). Smoothed like the simulator's. */
  setTilt(v: number) {
    this.tiltIn = clamp(v, -1, 1);
  }
  private tiltIn = 0;
  /** Eased steering (see gatherControl). */
  private turnS = 0;
  private wantPrev = 0;
  /** When the player last flicked the steering hard over. */
  private flickT = -9;
  private tiltS = 0;

  setTurn(v: number) {
    this.turnIn = clamp(v, -1, 1);
  }
  /** Virtual reel: + winds the line in (shorter), - lets it out. */
  setReel(v: number) {
    this.reelIn = clamp(v, -1, 1);
  }
  hold(act: 'pull' | 'dheel' | 'runL' | 'runR', on: boolean) {
    this.held[act] = on;
  }
  dive() {
    this.diveQueued = true;
  }
  useAstra() {
    this.astraQueued = true;
  }
  /** Called for the U key / gamepad: the UI decides which power-up fits. */
  onPowerKey: () => void = () => {};
  usePower(p: PowerType) {
    if (this.paused || this.ended || this.countdown > 0 || this.powers[p] <= 0 || this.active[p] > 0) return;
    this.powers[p]--;
    this.active[p] = p === 'shield' ? 3.5 : p === 'speed' ? 6 : 8;
    if (p === 'shield') this.pf.shield = 3.5;
    sfx.power();
    buzz(30, this.cfg.settings.vibration);
    this.emitHud();
  }

  // ---------- coordinates ----------

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = this.cfg.settings.lowPower ? 1 : Math.min(2, window.devicePixelRatio || 1);
    this.W = Math.max(1, Math.round(rect.width * this.dpr));
    this.H = Math.max(1, Math.round(rect.height * this.dpr));
    this.canvas.width = this.W;
    this.canvas.height = this.H;
    this.aspect = this.W / this.H;
    const sw = 72;
    this.sceneCanvas.width = sw;
    this.sceneCanvas.height = Math.max(24, Math.round(sw / this.aspect));
    this.maskCanvas.width = this.sceneCanvas.width;
    this.maskCanvas.height = this.sceneCanvas.height;
    this.fgCanvas.width = Math.round(this.W / 2);
    this.fgCanvas.height = Math.round(this.H / 2);
  }

  private sx(x: number) {
    return (wrapC(x - this.cx) + this.aspect / 2) * this.H;
  }
  /** Screen x of a point that hangs off a kite (string ends, tail): no wrap jump. */
  private sxRel(base: number, x: number) {
    return this.sx(base) + (x - base) * this.H;
  }
  /** Left edge of the view in world units. */
  private get left() {
    return this.cx - this.aspect / 2;
  }
  private sy(y: number) {
    return this.H - (y - this.cy) * this.H;
  }
  /** Client (CSS px) → world. */
  private clientToWorld(clientX: number, clientY: number): Pt {
    const r = this.canvas.getBoundingClientRect();
    const u = (clientX - r.left) / r.width;
    const v = (clientY - r.top) / r.height;
    return { x: this.left + u * this.aspect, y: this.cy + (1 - v) };
  }

  /** Your hand (the string's end): where you stand, just under the bottom of the view. */
  private playerAnchor(): Pt {
    return { x: this.pax, y: this.cy + this.floorW - 0.06 };
  }
  private botAnchor(): Pt {
    return { x: this.bax, y: this.cy + this.floorW - 0.06 };
  }
  private bounds() {
    // 360°: no side walls, the sky goes all the way round. Otherwise a fixed arena.
    const ground = this.cy + this.floorW + GROUND_Y;
    // Kites never fly up behind the status bar.
    const ceiling = this.cy + Math.max(this.floorW + 0.3, Math.min(CEILING_Y, this.stageTop - 0.05));
    if (this.wide) return { ground, ceiling };
    // Fixed battlefield: the screen's own edges are the walls.
    const half = Math.min(ARENA_HALF, this.aspect / 2 - 0.02);
    return { ground, ceiling, left: -half, right: half };
  }

  /**
   * The page tells the game where its HUD and buttons are (CSS px from the canvas
   * edges): top = bottom of the status bar, floor = how high the roof line must be
   * to clear the buttons, left / right = where the two flyers stand (screen x).
   * With the 360° sky off, the flyers stand in the corners and the view is fixed.
   */
  setStage(st: { top: number; floor: number; left: number; right: number }) {
    const k = this.dpr / this.H;
    this.stageTop = 1 - st.top * k;
    if (this.wide) return;
    this.floorW = Math.max(0, st.floor * k);
    const half = this.aspect / 2;
    const L = st.left * k - half;
    const R = st.right * k - half;
    this.zoneHalf = clamp((R - L) * 0.12, 0.04, ZONE_HALF);
    const p0 = L + this.zoneHalf;
    const b0 = R - this.zoneHalf;
    this.shiftFrame('p', p0 - this.pax0);
    this.pax0 = p0;
    if (this.bot) this.shiftFrame('b', b0 - this.bax0);
    this.bax0 = b0;
    this.keepInZone('p');
    if (this.bot) this.keepInZone('b');
  }

  /** Centre of a flyer's zone, on the same lap of the circle as the flyer. */
  private zoneOf(who: 'p' | 'b') {
    const a = who === 'p' ? this.pax : this.bax;
    return a + wrapC((who === 'p' ? this.pax0 : this.bax0) - a);
  }

  /** Keep a flyer inside their marked zone; true when they are at its edge. */
  private keepInZone(who: 'p' | 'b') {
    const z = this.zoneOf(who);
    const a = who === 'p' ? this.pax : this.bax;
    const off = a - z;
    if (Math.abs(off) <= this.zoneHalf) return false;
    const fix = Math.sign(off) * this.zoneHalf - off;
    if (who === 'p') {
      this.pax += fix;
      if (Math.sign(this.pRun) === Math.sign(off)) this.pRun = 0;
    } else {
      this.bax += fix;
      if (Math.sign(this.bRun) === Math.sign(off)) this.bRun = 0;
    }
    return true;
  }

  /** Move a flyer, their kite and its tail by dx (keeps everyone on the same lap of the circle). */
  private shiftFrame(who: 'p' | 'b', dx: number) {
    if (!dx) return;
    const k = who === 'p' ? this.player : this.bot;
    const tail = who === 'p' ? this.playerTail : this.botTail;
    if (who === 'p') this.pax += dx;
    else this.bax += dx;
    if (k) k.x += dx;
    for (const q of tail.pts) {
      q.x += dx;
      q.px += dx;
    }
  }

  /** Camera: the gyroscope when you turn the phone, otherwise it follows your kite (and the rival when close). */
  private updateCamera(elapsed: number) {
    if (!this.wide) {
      // Fixed battlefield: the whole fight is on one screen.
      this.cx = 0;
      this.cy += (this.lookTarget.y - this.cy) * Math.min(1, elapsed * 8);
      return;
    }
    let target: number;
    let k: number;
    if (this.gyro) {
      target = this.lookTarget.x;
      k = 8;
    } else {
      const px = this.player.x;
      // Frame your kite and you (the flyer) together, and the rival when close.
      let c = this.player.crashed > 0 ? this.pax : px + wrapC(this.pax - px) * 0.42;
      if (this.bot && Math.abs(wrapC(this.bot.x - px)) < this.aspect * 0.75) c = px + wrapC(this.bot.x - px) * 0.35 + wrapC(this.pax - px) * 0.25;
      // ...but the kite itself always stays on screen.
      const half = this.aspect * 0.36;
      const kOff = wrapC(px - c);
      if (Math.abs(kOff) > half && this.player.crashed <= 0) c = px - Math.sign(kOff) * half;
      target = c;
      // Never let your own kite leave the screen.
      const off = Math.abs(wrapC(this.player.x - this.cx)) - this.aspect * 0.36;
      k = off > 0 ? 9 : 3.5;
    }
    if (!this.wide) {
      // Fixed battlefield: never look past its edges.
      const lim = Math.max(0, ARENA_HALF - this.aspect / 2);
      target = clamp(target, -lim, lim);
    }
    this.cx += wrapC(target - this.cx) * Math.min(1, elapsed * k);
    this.cx = wrapC(this.cx);
    this.cy += (this.lookTarget.y - this.cy) * Math.min(1, elapsed * 8);
  }

  /** You run only while a run button (Q / E, right stick) is held, and only inside your zone. */
  private runFlyers(dt: number) {
    const input = this.player.crashed > 0 ? 0 : this.runIn;
    const r = stepRun(this.pax, this.pRun, input, this.zoneOf('p'), dt, this.zoneHalf, RUN * 1.15);
    this.pax = r.a;
    this.pRun = r.v;
    // Keep you on the camera's lap of the circle, and the rival on yours.
    this.shiftFrame('p', wrapC(this.pax - this.cx) - (this.pax - this.cx));
    if (this.bot) this.shiftFrame('b', wrapC(this.bax - this.pax) - (this.bax - this.pax));
  }

  // ---------- main loop ----------

  private frame(now: number, elapsed: number) {
    this.updateCamera(elapsed);

    if (this.cfg.mode === 'ar' && this.cfg.video) {
      this.sceneTimer -= elapsed;
      if (this.sceneTimer <= 0) {
        this.sceneTimer = this.cfg.settings.lowPower ? 0.3 : 0.15;
        this.runScene();
      }
    }
    if (this.cfg.hand && this.cfg.handVideo) {
      this.handTimer -= elapsed;
      if (this.handTimer <= 0) {
        this.handTimer = this.cfg.settings.lowPower ? 0.08 : 0.045;
        try {
          this.cfg.hand.update(this.cfg.handVideo, this.cfg.handMirror, now);
        } catch {
          /* model hiccup: ignore this frame */
        }
      }
    }

    // A Friend Battle keeps running while the menu is open: the friend can't be paused.
    if (!this.paused || this.cfg.net) {
      this.acc += elapsed;
      let steps = 0;
      while (this.acc >= DT && steps < 6) {
        this.update(DT);
        this.acc -= DT;
        steps++;
      }
    }
    this.render();
    this.hudTimer -= elapsed;
    if (this.hudTimer <= 0) {
      this.hudTimer = 0.1;
      this.emitHud();
    }
  }

  private runScene() {
    const v = this.cfg.video!;
    if (v.readyState < 2) return;
    const sctx = this.sceneCanvas.getContext('2d', { willReadFrequently: true })!;
    drawCover(sctx, v, this.sceneCanvas.width, this.sceneCanvas.height);
    const img = sctx.getImageData(0, 0, this.sceneCanvas.width, this.sceneCanvas.height);
    this.scene = this.analyzer.analyze(img);
    // Occlusion mask: opaque where the camera sees non-sky (trees, buildings).
    const mctx = this.maskCanvas.getContext('2d')!;
    const m = mctx.createImageData(this.maskCanvas.width, this.maskCanvas.height);
    const p = this.scene.skyProb;
    for (let i = 0; i < p.length; i++) {
      m.data[i * 4 + 3] = Math.round(clamp((0.62 - p[i]) * 4, 0, 1) * 255);
    }
    mctx.putImageData(m, 0, 0);
  }

  private gatherControl(): Control {
    const c = this.ctrl;
    c.target = null;
    const K = (...ks: string[]) => ks.some((k) => this.keys.has(k));
    // Real-kite steering, like the simulator: left/right turn the nose.
    c.steerX = 0;
    c.steerY = 0;
    // Tilt the phone to steer (simulator setting): a small dead zone, then smoothed
    // so it nudges the nose instead of jerking it.
    const tilt = Math.abs(this.tiltIn) > 0.08 ? this.tiltIn : 0;
    this.tiltS += clamp(tilt - this.tiltS, -0.1, 0.1);
    // Like the simulator, the steering is eased in (about 1/6 s to full), so a
    // tap is a nudge and a hold a smooth, steady turn.
    const want = clamp(this.turnIn + this.tiltS + (K('arrowright', 'd') ? 1 : 0) - (K('arrowleft', 'a') ? 1 : 0), -1, 1);
    // A sudden hard steer (from level, or the other way) is how you quick-turn out of a strike.
    if (Math.abs(want) > 0.85 && (Math.abs(this.wantPrev) < 0.3 || Math.sign(want) !== Math.sign(this.wantPrev))) this.flickT = this.t;
    this.wantPrev = want;
    this.turnS += clamp(want - this.turnS, -0.1, 0.1);
    if (Math.abs(this.turnS) < 0.01 && want === 0) this.turnS = 0;
    c.turn = this.turnS;
    this.reelKeys = (K('arrowup', 'w') ? 1 : 0) - (K('arrowdown', 's') ? 1 : 0);
    if (Math.abs(this.stick.x) + Math.abs(this.stick.y) > 0.01) {
      c.turn = undefined;
      c.steerX = this.stick.x;
      c.steerY = this.stick.y;
    }
    // Hold a finger down on the sky to pull the string; let go to glide.
    const holding = !!this.pointer && performance.now() - this.pointer.downT > 260;
    c.boost = this.boostHeld || this.held.pull || K('j') || holding;
    c.dheel = this.held.dheel || K('l');
    this.runIn = (this.held.runR || K('e') ? 1 : 0) - (this.held.runL || K('q') ? 1 : 0);
    this.readPad(c);
    if (this.pointer) c.target = this.clientToWorld(this.pointer.x, this.pointer.y);
    // A fresh pull (khench) or release (dheel) while the strings cross is how a real
    // kite fighter cuts: it lands as a clean cut when there's an opening.
    const pullEdge = c.boost && !this.prevPull;
    const relEdge = !!c.dheel && !this.prevRel;
    this.prevPull = c.boost;
    this.prevRel = !!c.dheel;
    if ((pullEdge || relEdge) && this.bot && this.bf && this.crossPt && cleanCutReady(this.pf, this.bf, true)) this.cutQueued = true;
    const hand = this.cfg.hand;
    if (hand) {
      if (!c.target && hand.state.tip) {
        c.target = { x: this.left + hand.state.tip.u * this.aspect, y: this.cy + (1 - hand.state.tip.v) };
      }
      if (hand.jumpQueued) this.jumpQueued = true;
      if (hand.cutQueued) this.cutQueued = true;
      hand.jumpQueued = false;
      hand.cutQueued = false;
    }
    c.jump = this.jumpQueued;
    this.jumpQueued = false;
    c.dive = this.diveQueued;
    this.diveQueued = false;
    return c;
  }

  /** Gamepad, Yodhha layout: stick steer · X pull · Y cut · LB/LT dheel · B dive · A tug · RB power · RT astra. */
  private readPad(c: Control) {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads && [...pads].find((p) => p && p.connected);
    if (!pad) return;
    const ax = pad.axes[0] || 0;
    const ay = pad.axes[1] || 0;
    if (Math.abs(ax) > 0.2) c.turn = ax;
    if (Math.abs(ay) > 0.2) this.reelKeys = -ay;
    // Right stick runs your flyer left and right.
    if (Math.abs(pad.axes[2] || 0) > 0.25) this.runIn = pad.axes[2];
    const B = (i: number) => !!pad.buttons[i]?.pressed;
    if (B(14)) c.turn = -1;
    if (B(15)) c.turn = 1;
    if (B(12)) this.reelKeys = 1;
    if (B(13)) this.reelKeys = -1;
    if (B(2)) c.boost = true;
    if (B(4) || B(6)) c.dheel = true;
    const tap = (i: number) => B(i) && !this.padPrev[i];
    if (tap(0)) this.jumpQueued = true;
    if (tap(1)) this.diveQueued = true;
    if (tap(3)) this.cutQueued = true;
    if (tap(5)) this.onPowerKey();
    if (tap(7)) this.astraQueued = true;
    if (tap(9)) this.setPaused(!this.paused);
    this.padPrev = pad.buttons.map((b) => b.pressed);
  }

  private update(dt: number) {
    this.t += dt;
    this.windNow = this.wind.sample(this.t);
    // The guest sees the battle mirrored, so its wind blows the other way.
    if (this.cfg.net?.role === 'guest') this.windNow = { ...this.windNow, x: -this.windNow.x };
    if (this.cfg.net) this.pumpNet(dt);
    if (this.endResult && this.endResult.reason === 'quit') return;
    for (const k of Object.keys(this.active) as PowerType[]) this.active[k] = Math.max(0, this.active[k] - dt);

    if (this.countdown > 0) {
      const before = Math.ceil(this.countdown);
      // Friend Battle: hold at "3" until the friend's game is running too.
      const waiting = this.cfg.net && !this.remote && this.countdown > 2.9;
      if (waiting) {
        this.netWait += dt;
        if (this.netWait > 25 && !this.endResult) {
          this.onToast('Your friend did not join the battle.');
          this.finish(true, 'opponent-left', 0.3);
        }
      } else this.countdown -= dt;
      if (Math.ceil(this.countdown) !== before) sfx.click();
      // The helpers hold the kites up, ready to launch.
      stepKite(this.player, this.cfg.kite, emptyControl(), this.windNow, this.playerAnchor(), dt, { speed: 1, sensitivity: 1 }, this.bounds());
      if (this.bot && this.botDef && !this.cfg.net) stepKite(this.bot, this.botDef, emptyControl(), this.windNow, this.botAnchor(), dt, { speed: 1, sensitivity: 1 }, this.bounds());
      this.recordTails();
      this.updateParticles(dt);
      return;
    }

    if (this.endTimer >= 0) {
      this.endTimer -= dt;
      this.updateFree(dt);
      this.updateParticles(dt);
      if (this.endTimer < 0 && this.endResult) {
        this.ended = true;
        this.onEnd(this.endResult);
      }
      return;
    }

    this.timeLeft -= dt;

    // AR safety/quality: not enough sky → pause spawning, prompt the player.
    if (this.cfg.mode === 'ar') {
      const low = !this.scene || this.scene.confidence < 0.22;
      this.lowSkyFor = low ? this.lowSkyFor + dt : 0;
    }

    const c = this.gatherControl();
    const pa = this.playerAnchor();
    if (this.player.ready) {
      // Waiting for LAUNCH. If you don't, the helper lets go by themselves.
      this.readyFor += dt;
      if (this.launchQueued || c.jump || this.readyFor > 6) this.launch();
    } else this.readyFor = 0;
    this.launchQueued = false;
    const mods = {
      speed: this.active.speed > 0 ? 1.5 : 1,
      sensitivity: this.cfg.settings.sensitivity,
      fuel: this.bot ? STYLES[this.pf.style].fuel : 1,
      damage: this.bot ? 100 - this.pf.hp : 0,
      rough: this.rough(this.player),
      runV: this.pRun,
    };
    this.roughNow = mods.rough;
    this.astraOn = Math.max(0, this.astraOn - dt);
    if (this.astraOn > 0) mods.speed *= 1.15;
    // The reel (charkhi): wind in for a short, tight line, let out to fly further.
    // Like the simulator, holding Pull also winds line in and Release pays it out.
    // The reel winds about 12 m of line a second; the line runs out only as fast as
    // the kite draws it.
    const reel = clamp(this.reelIn + this.reelKeys, -1, 1);
    if (reel && this.player.crashed <= 0) {
      const p = this.player;
      // The reel stays just ahead of the line actually out, so it stops when you stop.
      // (Still paying out after a launch: the reel just sets how far it will go.)
      p.baseLen = p.lineLen < LINE_MIN ? clamp(p.baseLen - reel * dt * 0.4, LINE_MIN, LINE_MAX) : clamp(p.baseLen - reel * dt * 0.4, Math.max(LINE_MIN, p.lineLen - 0.12), Math.min(LINE_MAX, p.lineLen + 0.12));
    }
    const ev = stepKite(this.player, this.cfg.kite, c, this.windNow, pa, dt, mods, this.bounds());
    // Line pulled in (khench) stays in, and line given out (dheel) stays out:
    // the charkhi takes up the difference, as in a real fight.
    const k = this.player;
    if (k.pulling && k.lineLen >= LINE_MIN && k.lineLen < k.baseLen) k.baseLen = Math.max(LINE_MIN, k.lineLen);
    if (k.slack && k.lineLen > k.baseLen) k.baseLen = Math.min(LINE_MAX, k.lineLen);
    this.runFlyers(dt);
    this.conditionFx(dt);
    this.pf.slack = this.player.slack;
    if (ev.dived) {
      this.pf.evade = 0.4;
      sfx.jump();
      this.burst(this.player.x, this.player.y, 8, 'rgba(160,230,255,0.8)', 0.006);
    }
    if (ev.emptied && !this.emptyWarned) {
      this.emptyWarned = true;
      this.onToast('💨 Out of air fuel! Fly through the blue wind orbs');
    }
    if (this.player.fuel > 0.25) this.emptyWarned = false;
    this.tryAstra();
    if (ev.jumped) {
      sfx.jump();
      this.burst(this.player.x, this.player.y - 0.04, 6, 'rgba(255,255,255,0.8)', 0.006);
    }
    if (ev.crashed) {
      sfx.crash();
      buzz([40, 30, 40], this.cfg.settings.vibration);
      this.score = Math.max(0, this.score - 10);
      this.floatText(this.player.x, this.player.y + 0.08, '-10', '#ff6b6b');
    }

    if (this.cfg.net) this.updateRemote(dt);
    else if (this.bot && this.bf && this.botDef && this.cfg.bot) this.updateBot(dt);
    this.updateDuel(dt);
    this.updateItems(dt);
    this.updateFree(dt);
    this.updateParticles(dt);
    this.recordTails();

    // Win / lose checks.
    if (this.cfg.level.kind === 'duel' || this.cfg.level.kind === 'tournament') {
      if (this.cfg.net) {
        // Host decides the timeout (see updateDuel); the guest waits for its verdict,
        // but gives up if it never comes.
        if (this.timeLeft < -8) this.finish(false, 'opponent-left', 0.5);
      } else if (this.timeLeft <= 0) {
        const won = this.pf.hp >= (this.bf?.hp ?? 0);
        this.finish(won, 'timeout', 0.8);
      }
    } else {
      if (this.coins >= this.cfg.goalCoins) this.finish(true, 'goal', 1.2);
      else if (this.timeLeft <= 0) this.finish(false, 'timeout', 0.6);
    }
  }

  private recordTails() {
    const w = this.windNow.x;
    this.playerTail.step(this.player, w, DT);
    if (this.bot) this.botTail.step(this.bot, w, DT);
  }

  /** Astra: a 5-second burst (saw and CUT x1.8, faster kite) once the meter is full. */
  private tryAstra() {
    const want = this.astraQueued;
    this.astraQueued = false;
    if (!want) return;
    if (!this.bot) return this.onToast('Astra works in kite battles.');
    if (this.astraOn > 0) return;
    if (this.astra < 1) return this.onToast(`🔥 Astra is charging (${Math.floor(this.astra * 100)}%): saw, CUT and grab fuel to fill it`);
    this.astra = 0;
    this.astraOn = 5;
    sfx.power();
    buzz([30, 30, 60], this.cfg.settings.vibration);
    this.burst(this.player.x, this.player.y, 24, '#ff9f1c', 0.009);
    this.floatText(this.player.x, this.player.y + 0.1, '🔥 ASTRA!', '#ffb347');
  }

  private charge(v: number) {
    if (!this.bot || this.astraOn > 0) return;
    const was = this.astra;
    this.astra = Math.min(1, this.astra + v);
    if (was < 1 && this.astra >= 1) this.onToast('🔥 Astra ready! Tap ASTRA (I)');
  }

  private updateBot(dt: number) {
    const bot = this.bot!;
    const bf = this.bf!;
    const def = this.cfg.bot!;
    const brain = this.botBrain;
    const pa = this.playerAnchor();
    const ba = this.botAnchor();
    const skill = def.skill;

    // Rivals step about inside their own zone: closer to you to fight, back to the far edge when losing.
    const gap = wrapC(this.pax - this.bax);
    brain.laneIn -= dt;
    if (brain.laneIn <= 0) {
      brain.lane *= -1;
      brain.laneIn = 6 + this.rng() * 5;
    }
    if (brain.flee <= 0 && bf.hp < this.pf.hp - 12 && this.crossPt && this.rng() < dt * 0.35 * (0.4 + skill)) {
      brain.flee = 2.5 + this.rng() * 2.5;
      this.onToast(`🛡️ ${def.name} is backing off: go after the kite!`);
    }
    let goal: number;
    if (brain.flee > 0) {
      brain.flee -= dt;
      goal = this.bax - Math.sign(gap || 1) * 1.2;
    } else {
      goal = this.bax + gap - brain.lane * 0.36;
    }
    const z = this.zoneOf('b');
    goal = clamp(goal, z - this.zoneHalf, z + this.zoneHalf);
    const d = goal - this.bax;
    // After running off they walk back slowly, so chasing them pays off.
    const pace = brain.flee > 0 || Math.abs(gap) < 0.9 ? 1 : 0.45;
    const want = Math.abs(d) > 0.05 ? Math.sign(d) * Math.min(RUN * (0.6 + 0.4 * skill) * pace, Math.abs(d) * 3) : 0;
    this.bRun += (want - this.bRun) * Math.min(1, dt * 5);
    this.bax += this.bRun * dt;
    this.keepInZone('b');
    brain.flipIn -= dt;
    if (brain.flipIn <= 0) {
      brain.side *= -1;
      brain.flipIn = 1.2 + this.rng() * (2.4 - skill * 1.2);
    }
    // Aim at a point across the player's string so the two strings cross,
    // sweeping side to side to make the strings slide.
    let aim: Pt;
    const p = this.player;
    const orb = bot.fuel < 0.3 ? this.nearestFuel(bot) : null;
    if (orb) {
      aim = { x: bot.x + wrapC(orb.x - bot.x), y: orb.y };
    } else if (p.crashed > 0 || brain.flee > 0) {
      aim = { x: ba.x - 0.15 + Math.sin(this.t * 0.7) * 0.2, y: ba.y + 0.85 };
    } else {
      const along = 0.55 + 0.15 * Math.sin(this.t * 0.9);
      const mx = pa.x + (p.x - pa.x) * along;
      const my = pa.y + (p.y - pa.y) * along;
      const dx = p.x - pa.x;
      const dy = p.y - pa.y;
      const len = Math.hypot(dx, dy) || 1;
      const off = 0.22 * brain.side;
      aim = { x: mx + (-dy / len) * off, y: my + (dx / len) * off + 0.15 };
    }
    // Reaction lag + aim noise for lower-skill bots.
    const noise = (1 - skill) * 0.25;
    aim.x += (this.rng() - 0.5) * noise;
    aim.y += (this.rng() - 0.5) * noise;
    const react = Math.min(1, dt * (1.5 + skill * 4));
    brain.aim.x += (aim.x - brain.aim.x) * react;
    brain.aim.y += (aim.y - brain.aim.y) * react;

    const crossing = this.crossPt != null;
    // Losing the saw? Skilled rivals let the line out (Dheel).
    const losing = crossing && this.sawEdge > 0.3;
    if (losing && !brain.dheel && this.rng() < skill * dt * 1.2) brain.dheel = 0.5 + this.rng() * 0.5;
    brain.dheel = Math.max(0, brain.dheel - dt);
    // Attacks come in short pulls (a strike), not a constant pull: a long pull
    // winds the string too tight.
    brain.attackIn -= dt;
    if (crossing && brain.attackIn <= 0 && bf.overext <= 0 && brain.dheel <= 0) {
      brain.pull = 0.35 + skill * 0.2;
      brain.attackIn = 2.6 - skill * 1.4 + this.rng() * 1.2;
    }
    // Skilled rivals feather the string between fights to keep its tension optimal.
    if (!crossing && brain.dheel <= 0 && bot.tension < TENSION_LOW - 0.02 && this.rng() < skill * dt * 4) brain.pull = Math.max(brain.pull, 0.18);
    brain.pull = Math.max(0, brain.pull - dt);
    // Seeing your strike coming, a skilled rival quick-turns out of the way.
    if (this.pf.strike > 0 && !brain.reacted) {
      brain.reacted = true;
      if (this.rng() < skill * 0.85) brain.dodgeIn = 0.05 + (1 - skill) * 0.2;
    }
    if (this.pf.strike <= 0) brain.reacted = false;
    if (brain.dodgeIn > 0) {
      brain.dodgeIn -= dt;
      if (brain.dodgeIn <= 0) this.quickTurn('b', bot, bf);
    }
    // Like a careful flyer: never aim too near the ground, and when low with the
    // nose pointing down, turn up first (a patang's nose takes a moment to come round).
    const gnd = this.bounds().ground;
    const aimY = Math.max(brain.aim.y, gnd + 0.3);
    const lowDown = bot.y < gnd + 0.28 && Math.cos(bot.heading) < 0.2;
    const ctl: Control = {
      target: lowDown ? { x: bot.x, y: bot.y + 0.6 } : { x: brain.aim.x, y: aimY },
      steerX: 0,
      steerY: 0,
      jump: bot.y < this.cy + 0.3 && this.rng() < 0.08,
      boost: brain.pull > 0,
      dheel: brain.dheel > 0,
      dive: false,
    };
    const scale = 0.55 + skill * 0.45;
    if (bot.ready) {
      // The rival's helper launches it a moment after it is ready.
      this.botReadyFor += dt;
      if (this.botReadyFor > 0.6 + (this.seedFrac() * 0.6)) {
        launchKite(bot);
        this.botReadyFor = 0;
      }
    }
    const bev = stepKite(bot, this.botDef!, ctl, this.windNow, ba, dt, { speed: scale, sensitivity: 1, fuel: STYLES[bf.style].fuel, damage: 100 - bf.hp, rough: this.rough(bot), runV: this.bRun }, this.bounds());
    bf.slack = bot.slack;
    bf.tension = bot.tension;
    bf.pulling = bot.pulling;
    if (bev.dived) bf.evade = 0.4;

    // Defensive shield once per match when in trouble.
    if (!brain.shieldUsed && crossing && bf.hp < 40 && this.rng() < skill * 0.05) {
      brain.shieldUsed = true;
      bf.shield = 3;
      this.onToast(`${def.name} raised a shield!`);
    }
  }

  /** A quick turn: the kite whips round and slips out of a strike or cut. */
  private quickTurn(who: 'p' | 'b', k: KiteBody, f: Fighter) {
    const tr = this.turns[who];
    if (tr.cd > 0 || k.crashed > 0) return;
    tr.cd = 1;
    f.evade = Math.max(f.evade, 0.32);
    if (who === 'b') {
      const dir = this.rng() < 0.5 ? -1 : 1;
      k.heading += dir * 1.3;
      k.vx += dir * 0.7;
    }
    this.burst(k.x, k.y, 6, 'rgba(160,230,255,0.85)', 0.005);
  }

  /** Watches how fast each kite's nose swings: a fast enough swing is a quick turn. */
  private trackTurn(who: 'p' | 'b', k: KiteBody, f: Fighter, dt: number) {
    const tr = this.turns[who];
    tr.cd = Math.max(0, tr.cd - dt);
    const d = angleDiff(k.heading, tr.h);
    tr.h = k.heading;
    tr.rate += (Math.abs(d) / dt - tr.rate) * Math.min(1, dt * 12);
    // Remember when the nose was last steady or swinging the other way.
    const dir = Math.sign(d);
    if (tr.rate < 0.55 || (dir !== 0 && dir !== tr.dir)) tr.calm = this.t;
    if (dir !== 0) tr.dir = dir;
    // (Your flick of the steering counts once the nose has started to swing.)
    const flick = who === 'p' && this.t - this.flickT < 0.35 && tr.rate > 0.6;
    if ((flick || (tr.rate > QUICK_TURN_RATE && this.t - tr.calm < QUICK_TURN_WINDOW)) && tr.cd <= 0 && k.crashed <= 0) {
      this.quickTurn(who, k, f);
      if (who === 'p' && this.bf && this.bf.strike > 0) this.floatText(k.x, k.y + 0.08, '↺ Quick turn!', '#a0e7ff');
    }
  }

  /** Rough air: just above rooftops, and close to the ground. */
  private rough(k: KiteBody): number {
    if (k.crashed > 0) return 0;
    const yRel = k.y - this.cy;
    let r = yRel < 0.26 ? ((0.26 - yRel) / 0.26) * 0.5 : 0;
    if (this.cfg.mode !== 'ar') {
      const top = this.skyline(k.x);
      if (top > 0 && yRel < top + 0.17) r = Math.max(r, clamp(1 - (yRel - top) / 0.17, 0, 1));
    }
    return r * (0.55 + this.cfg.level.wind.turbulence * 0.6);
  }

  /** Height of the skyline under world x (view-heights above the bottom of the view). */
  private skyline(x: number): number {
    const C = WORLD_C;
    const u = ((x % C) + C) % C;
    let top = 0;
    for (const b of this.bd.buildings) {
      const rel = (((u - b.x) % C) + C) % C;
      if (rel <= b.w) top = Math.max(top, 0.14 + b.h);
    }
    return top;
  }

  /** Wind and height advantage: being upwind of, or above, the other kite. */
  private edgeOf(att: KiteBody, def: KiteBody): number {
    let e = 1;
    const wx = this.windNow.x;
    if (Math.abs(wx) > 0.05 && wrapC(def.x - att.x) * Math.sign(wx) > 0.04) e += 0.12;
    if (att.y - def.y > 0.06) e += 0.1;
    return e;
  }

  private updateDuel(dt: number) {
    const wantCut = this.cutQueued;
    this.cutQueued = false;
    if (!this.bot || !this.bf) {
      if (wantCut) this.onToast('No opponent here: use CUT in Kite Battle.');
      return;
    }
    const pa = this.playerAnchor();
    const ba = this.botAnchor();
    const alive = this.player.crashed <= 0 && this.bot.crashed <= 0;
    // Kites fight only once both are up in the sky on 60 m of line or more.
    this.fightReady = alive && this.player.lineLen >= LINE_MIN - 0.01 && this.bot.lineLen >= LINE_MIN - 0.01;
    this.crossPt = this.fightReady ? segmentIntersection(pa, this.player, ba, this.bot) : null;
    const crossing = this.crossPt != null;
    this.pf.speedMod = (this.active.speed > 0 ? 1.4 : 1) * (this.astraOn > 0 ? 1.8 : 1);
    this.pf.tension = this.player.tension;
    this.pf.pulling = this.player.pulling;
    this.pf.slack = this.player.slack;
    this.trackTurn('p', this.player, this.pf, dt);
    if (!this.cfg.net) this.trackTurn('b', this.bot, this.bf, dt);
    const aEdge = this.edgeOf(this.player, this.bot);
    const bEdge = this.edgeOf(this.bot, this.player);
    this.myEdge = aEdge;
    if (crossing) {
      // Who is sawing harder right now? Drives the saw marker colour and the HUD tip.
      const mine = sawRate(speedOf(this.player), this.pf, this.bf, aEdge);
      const theirs = sawRate(this.remote?.sp ?? speedOf(this.bot), this.bf, this.pf, bEdge);
      const edge = mine + theirs > 0 ? (mine - theirs) / (mine + theirs) : 0;
      this.sawEdge += (edge - this.sawEdge) * Math.min(1, dt * 6);
    } else this.sawEdge = 0;
    if (this.cfg.net) return this.updateNetDuel(dt, wantCut, crossing, aEdge, bEdge);
    // Lower-skill bots hit more gently so new players can learn.
    const skill = this.cfg.bot!.skill;
    this.bf.speedMod = 0.55 + 0.45 * skill;
    // The bot cuts when it has earned a clean cut (after a short reaction), and
    // only rarely rushes one.
    let botCut = false;
    const brain = this.botBrain;
    if (cleanCutReady(this.bf, this.pf, crossing)) {
      brain.cutDelay = brain.cutDelay > 0 ? brain.cutDelay - dt : 0.12 + (1 - skill) * 0.5;
      if (brain.cutDelay <= dt) {
        botCut = this.rng() < 0.4 + skill * 0.6;
        brain.cutDelay = 0;
      }
    } else {
      brain.cutDelay = 0;
      botCut = crossing && this.rng() < (1 - skill) * dt * 0.25;
    }
    const res = duelTick(this.pf, this.bf, { crossing, aSpeed: speedOf(this.player), bSpeed: speedOf(this.bot), aCut: wantCut, bCut: botCut, aEdge, bEdge, elim: this.cfg.rules === 'elimination' }, dt);
    this.charge(res.bDamage * 0.011 + (res.aCutLanded ? 0.1 : 0));
    this.sparks(crossing);
    this.duelEffects(wantCut, crossing, res.aEvents, res.bEvents, res.winner);
  }

  private duelEffects(wantCut: boolean, crossing: boolean, aEv: DuelEvent[], bEv: DuelEvent[], winner: 'a' | 'b' | null) {
    if (!this.bot) return;
    if (wantCut && !crossing) this.onToast('Cross strings first, then pull to cut!');
    const at = this.crossPt ?? { x: this.player.x, y: this.player.y };
    const name = this.cfg.bot?.name ?? 'Rival';
    for (const e of aEv) {
      if (e === 'clean-cut') {
        sfx.cut();
        buzz(60, this.cfg.settings.vibration);
        this.burst(at.x, at.y, 22, '#ffe066', 0.011);
        this.floatText(at.x, at.y + 0.06, '✂️ CLEAN CUT!', '#ffe066');
      } else if (e === 'rushed-cut') {
        this.floatText(at.x, at.y + 0.06, 'Rushed cut: wait for an opening', '#ffb3b3');
      } else if (e === 'strike-hit') {
        sfx.saw();
        buzz(25, this.cfg.settings.vibration);
        this.burst(at.x, at.y, 10, '#fff2a8', 0.008);
        this.floatText(at.x, at.y + 0.06, '💥 Strike!', '#fff2a8');
      } else if (e === 'strike-dodged') {
        this.floatText(at.x, at.y + 0.06, `${name} dodged! Recover`, '#ffb3b3');
      } else if (e === 'dodged') {
        sfx.power();
        buzz([15, 30, 15], this.cfg.settings.vibration);
        this.floatText(this.player.x, this.player.y + 0.1, '↺ Dodged! PULL NOW!', '#7dffb0');
      }
    }
    for (const e of bEv) {
      if (e === 'clean-cut') {
        sfx.cut();
        this.burst(at.x, at.y, 14, '#ff6b6b', 0.009);
        this.floatText(at.x, at.y + 0.06, `${name} cut you!`, '#ff8080');
      } else if (e === 'strike-hit') {
        buzz(20, this.cfg.settings.vibration);
        this.burst(at.x, at.y, 8, '#ff9b9b', 0.007);
      } else if (e === 'strike-dodged') {
        this.floatText(this.bot.x, this.bot.y + 0.1, `${name} over-extended!`, '#7dffb0');
      }
    }
    if (winner === 'a') {
      this.free.push({ body: this.bot, def: this.botDef!, spin: 2.5, t: 0 });
      this.bot = null;
      this.score += 500 + Math.round(this.pf.hp * 5);
      this.floatText(this.player.x, this.player.y + 0.1, 'KITE CUT! +500', '#ffe066');
      sfx.win();
      this.finish(true, 'cut', 2.2);
    } else if (winner === 'b') {
      this.free.push({ body: this.player, def: this.cfg.kite, spin: -2.5, t: 0 });
      sfx.lose();
      this.finish(false, 'was-cut', 2.2);
    }
  }

  // ---------- Friend Battle (network) ----------

  private pumpNet(dt: number) {
    const net = this.cfg.net!;
    for (const m of net.drain()) {
      switch (m.t) {
        case 'st':
          this.remote = { ...m, at: this.t };
          break;
        case 'cut':
          if (net.role === 'host') this.remoteCut = true;
          break;
        case 'shield':
          if (net.role === 'host' && this.bf) this.bf.shield = 3.5;
          if (this.bot) this.onToast(`${this.cfg.bot!.name} raised a shield!`);
          break;
        case 'duel':
          if (net.role === 'guest') this.applyHostDuel(m);
          break;
        case 'bye':
          if (!this.endResult) {
            this.onToast(`${this.cfg.bot!.name} left the battle.`);
            this.finish(true, 'opponent-left', 1.2);
          }
          break;
      }
    }
    if (this.endResult) return;
    // Connection watchdog.
    this.netDeadFor = net.isAlive() ? 0 : this.netDeadFor + dt;
    if (this.netDeadFor > 4 && this.countdown <= 0) {
      this.onToast('Connection to your friend was lost.');
      this.finish(true, 'opponent-left', 1.2);
      return;
    }
    // Send our kite ~20 times a second, relative to our own anchor.
    this.netSendIn -= dt;
    if (this.netSendIn <= 0) {
      this.netSendIn = 0.05;
      const pa = this.playerAnchor();
      const p = this.player;
      const r3 = (v: number) => Math.round(v * 1000) / 1000;
      const evading = p.diving > 0 || this.pf.evade > 0;
      net.send({ t: 'st', dx: r3(p.x - pa.x), dy: r3(p.y - pa.y), vx: r3(p.vx), vy: r3(p.vy), a: r3(p.angle), tn: r3(p.tension), cr: r3(p.crashed), sp: r3(speedOf(p)), pw: (this.active.speed > 0 ? 1 : 0) | (this.astraOn > 0 ? 2 : 0), md: (p.slack ? 1 : 0) | (evading ? 2 : 0) | (p.pulling ? 4 : 0) | (p.ready ? 8 : 0), ax: r3(this.pax), zo: r3((this.pax - this.pax0) / this.zoneHalf), hw: r3(this.aspect / 2), ln: r3(p.lineLen) });
    }
  }

  /** Place the friend's kite from their last update, mirrored into our view. */
  private updateRemote(dt: number) {
    const r = this.remote;
    const bot = this.bot;
    if (!r || !bot) return;
    // The friend's view is mirrored, so their spot on the circle is at -ax in ours.
    // Fixed battlefield: the friend stands in our right corner; screens can differ
    // in width, so their sideways moves are scaled to ours.
    const ks = !this.wide && r.hw ? this.aspect / 2 / r.hw : 1;
    if (!this.wide && r.zo != null) {
      const target = this.bax0 - r.zo * this.zoneHalf;
      this.bax += (target - this.bax) * Math.min(1, dt * 18);
    } else if (r.ax != null) {
      const target = this.pax + wrapC(-r.ax - this.pax);
      this.bax += wrapC(target - this.bax) * Math.min(1, dt * 18);
    }
    // Their line length, so a friend flying far out looks far away here too.
    if (typeof r.ln === 'number' && Number.isFinite(r.ln)) bot.lineLen = clamp(r.ln, 0.3, LINE_MAX);
    const ba = this.botAnchor();
    const age = Math.min(0.15, this.t - r.at);
    const tx = ba.x - (r.dx + r.vx * age) * ks;
    const ty = ba.y + r.dy + r.vy * age;
    const k = Math.min(1, dt * 18);
    // Snap on big jumps (relaunch after a crash) instead of sliding across the sky.
    if (Math.hypot(tx - bot.x, ty - bot.y) > 0.5) {
      bot.x = tx;
      bot.y = ty;
    } else {
      bot.x += (tx - bot.x) * k;
      bot.y += (ty - bot.y) * k;
    }
    bot.vx = -r.vx * ks;
    bot.vy = r.vy;
    bot.angle = -r.a;
    bot.tension = r.tn;
    bot.slack = !!((r.md ?? 0) & 1);
    bot.pulling = !!((r.md ?? 0) & 4);
    bot.crashed = Math.max(0, r.cr - age);
    bot.ready = !!((r.md ?? 0) & 8);
  }

  private updateNetDuel(dt: number, wantCut: boolean, crossing: boolean, aEdge: number, bEdge: number) {
    const net = this.cfg.net!;
    const bf = this.bf!;
    const bot = this.bot!;
    if (net.role === 'guest') {
      // The host runs the real duel; we only forward our actions.
      if (wantCut) {
        if (this.pf.cutCooldown <= 0) net.send({ t: 'cut' });
        if (!crossing) this.onToast('Cross strings first, then CUT!');
      }
      for (const f of [this.pf, bf]) {
        f.cutCooldown = Math.max(0, f.cutCooldown - dt);
        f.shield = Math.max(0, f.shield - dt);
        f.opening = Math.max(0, f.opening - dt);
        f.strike = Math.max(0, f.strike - dt);
        f.overext = Math.max(0, f.overext - dt);
      }
      this.pf.evade = Math.max(0, this.pf.evade - dt);
      this.sparks(crossing);
      return;
    }
    const pw = this.remote?.pw ?? 0;
    const md = this.remote?.md ?? 0;
    bf.speedMod = (pw & 1 ? 1.4 : 1) * (pw & 2 ? 1.8 : 1);
    bf.slack = !!(md & 1);
    bf.pulling = !!(md & 4);
    bf.tension = bot.tension;
    if (md & 2) bf.evade = Math.max(bf.evade, 0.12);
    const bCut = this.remoteCut;
    this.remoteCut = false;
    const res = duelTick(this.pf, bf, { crossing, aSpeed: speedOf(this.player), bSpeed: this.remote?.sp ?? speedOf(bot), aCut: wantCut, bCut, aEdge, bEdge, elim: this.cfg.rules === 'elimination' }, dt);
    this.charge(res.bDamage * 0.011 + (res.aCutLanded ? 0.1 : 0));
    this.sparks(crossing);
    let w: 'a' | 'b' | 'draw' | null = res.winner;
    if (!w && this.timeLeft <= 0) w = Math.abs(this.pf.hp - bf.hp) < 0.5 ? 'draw' : this.pf.hp > bf.hp ? 'a' : 'b';
    this.duelSendIn -= dt;
    const ev = res.aCutLanded ? 'a' : res.bCutLanded ? 'b' : null;
    const events = res.aEvents.length || res.bEvents.length;
    if (this.duelSendIn <= 0 || ev || w || events) {
      this.duelSendIn = 0.05;
      const r1 = (v: number) => Math.round(v * 10) / 10;
      const r2 = (v: number) => Math.round(v * 100) / 100;
      net.send({
        t: 'duel',
        ahp: r1(this.pf.hp),
        bhp: r1(bf.hp),
        ash: r1(this.pf.shield),
        bsh: r1(bf.shield),
        acl: r1(this.pf.cutCooldown),
        bcl: r1(bf.cutCooldown),
        w,
        ev,
        tl: r1(this.timeLeft),
        ht: r2(this.t),
        ao: r2(this.pf.opening),
        bo: r2(bf.opening),
        aw: r2(this.pf.strike),
        bw: r2(bf.strike),
        ae: r2(this.pf.overext),
        be: r2(bf.overext),
        ea: res.aEvents.length ? res.aEvents : undefined,
        eb: res.bEvents.length ? res.bEvents : undefined,
      });
    }
    if (w === 'draw') this.finishDraw();
    else if (w && !res.winner) this.finish(w === 'a', 'timeout', 0.8);
    else this.duelEffects(wantCut, crossing, res.aEvents, res.bEvents, res.winner);
  }

  /** Guest: adopt the host's duel state. The host is "a"; we are "b". */
  private applyHostDuel(m: Extract<NetMsg, { t: 'duel' }>) {
    if (this.endResult || !this.bf) return;
    this.charge(Math.max(0, this.bf.hp - m.ahp) * 0.011 + (m.ev === 'b' ? 0.1 : 0));
    this.pf.hp = m.bhp;
    this.bf.hp = m.ahp;
    this.pf.shield = m.bsh;
    this.bf.shield = m.ash;
    this.pf.cutCooldown = m.bcl;
    this.bf.cutCooldown = m.acl;
    this.pf.opening = m.bo ?? 0;
    this.bf.opening = m.ao ?? 0;
    this.pf.strike = m.bw ?? 0;
    this.bf.strike = m.aw ?? 0;
    this.pf.overext = m.be ?? 0;
    this.bf.overext = m.ae ?? 0;
    // Keep the match clock (and so the wind and gusts) in step with the host's.
    if (m.ht != null && Math.abs(this.t - m.ht) > 0.12) this.t = m.ht;
    if (Math.abs(this.timeLeft - m.tl) > 1) this.timeLeft = m.tl;
    if (m.w === 'draw') return this.finishDraw();
    const flip = (x: 'a' | 'b' | null) => (x === 'a' ? 'b' : x === 'b' ? 'a' : null);
    const winner = flip(m.w);
    if (winner && this.timeLeft <= 0.5 && !m.ev) {
      this.finish(winner === 'a', 'timeout', 0.8);
      return;
    }
    const mine = (m.eb ?? []).filter(isDuelEvent);
    const theirs = (m.ea ?? []).filter(isDuelEvent);
    this.duelEffects(false, this.crossPt != null, mine, theirs, winner);
  }

  private finishDraw() {
    this.onToast('Time! It\'s a draw.');
    this.finish(false, 'draw', 0.8);
  }

  private sparks(crossing: boolean) {
    if (crossing && this.crossPt) {
      if (this.rng() < 0.5) {
        this.particles.push({ x: this.crossPt.x, y: this.crossPt.y, vx: (this.rng() - 0.5) * 0.6, vy: (this.rng() - 0.3) * 0.6, life: 0.3, max: 0.3, color: '#fff7b0', size: 0.006 });
      }
      if (this.rng() < 0.15) sfx.saw();
    }
  }

  private updateItems(dt: number) {
    const lvl = this.cfg.level;
    const maxItems = lvl.kind === 'duel' || lvl.kind === 'tournament' ? 4 : 6;
    const lowSky = this.cfg.mode === 'ar' && this.lowSkyFor > 1;
    this.spawnIn -= dt;
    if (this.spawnIn <= 0 && this.items.length < maxItems && !lowSky) {
      this.spawnIn = 0.55 + this.rng() * 0.6;
      this.spawnItem();
    }
    const magnet = this.active.magnet > 0;
    const p = this.player;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      it.age += dt;
      if (magnet && it.type !== 'shield' && it.type !== 'speed' && it.type !== 'magnet') {
        const dx = wrapC(p.x - it.x);
        const dy = p.y - it.y;
        const d = Math.hypot(dx, dy);
        if (d < 0.45 && d > 1e-4) {
          it.x += (dx / d) * dt * 0.9;
          it.y += (dy / d) * dt * 0.9;
        }
      }
      if (p.crashed <= 0 && Math.hypot(wrapC(p.x - it.x), p.y + 0.01 * FAR_DRAW - it.y) < (KITE_RADIUS + it.r) * PICK_K) {
        this.collect(it);
        this.items.splice(i, 1);
        continue;
      }
      // AI rivals need air fuel too (on this phone only: a friend's phone has its own orbs).
      const b = this.bot;
      if (it.type === 'fuel' && b && !this.cfg.net && b.crashed <= 0 && Math.hypot(wrapC(b.x - it.x), b.y + 0.01 * FAR_DRAW - it.y) < (KITE_RADIUS + it.r) * PICK_K) {
        b.fuel = Math.min(1, b.fuel + 0.3);
        this.burst(it.x, it.y, 8, '#7fdcff', 0.006);
        this.items.splice(i, 1);
        continue;
      }
      if (it.age > it.life) this.items.splice(i, 1);
    }
  }

  private spawnItem() {
    const lvl = this.cfg.level;
    const r = this.rng();
    let type: ItemType = 'coin';
    const duel = lvl.kind === 'duel' || lvl.kind === 'tournament';
    const lowest = Math.min(this.player.fuel, this.bot && !this.cfg.net ? this.bot.fuel : 1);
    const orbs = this.items.filter((i) => i.type === 'fuel').length;
    const fuelChance = lowest < 0.45 ? 0.55 : duel ? 0.35 : 0.2;
    if ((lowest < 0.5 && orbs === 0) || r < fuelChance) type = 'fuel';
    else if (lvl.powerUps && r < fuelChance + 0.09) type = (['shield', 'speed', 'magnet'] as const)[Math.floor(this.rng() * 3)];
    else if (r < fuelChance + 0.19) type = 'star';
    else if (r < fuelChance + 0.22) type = 'gem';
    for (let attempt = 0; attempt < 14; attempt++) {
      const u = 0.08 + this.rng() * 0.84;
      // Open sky only: under the status bar and above the flyers.
      const vTop = 1 - this.stageTop + 0.05;
      const vBot = Math.max(vTop + 0.15, 1 - this.floorW - 0.25);
      const v = vTop + this.rng() * (vBot - vTop);
      // In AR, only spawn where the camera sees open sky (BRD 6.4).
      if (this.cfg.mode === 'ar' && this.scene && !isSkyAt(this.scene, u, v)) continue;
      const x = this.left + u * this.aspect;
      const y = this.cy + (1 - v);
      const pa = this.playerAnchor();
      if (Math.hypot(wrapC(x - pa.x), y - pa.y) > this.player.lineLen * 0.98 + 0.4) continue; // reachable (you can run)
      this.items.push({ type, x, y, r: type === 'coin' ? 0.028 : type === 'fuel' ? 0.036 : 0.032, age: 0, life: 9 + this.rng() * 5, phase: this.rng() * 6 });
      return;
    }
  }

  private collect(it: Item) {
    const v = this.cfg.settings.vibration;
    switch (it.type) {
      case 'fuel':
        this.player.fuel = Math.min(1, this.player.fuel + 0.3);
        this.charge(0.06);
        sfx.power();
        buzz(15, v);
        this.floatText(it.x, it.y, '+💨 fuel', '#7fdcff');
        this.burst(it.x, it.y, 12, '#7fdcff', 0.007);
        return;
      case 'coin':
        this.coins++;
        this.score += 10;
        sfx.coin();
        buzz(12, v);
        this.floatText(it.x, it.y, '+10', '#ffe066');
        break;
      case 'star':
        this.starsGot++;
        this.score += 50;
        sfx.star();
        buzz(20, v);
        this.floatText(it.x, it.y, '+50 ★', '#ffd60a');
        break;
      case 'gem':
        this.gems++;
        this.score += 100;
        sfx.star();
        buzz([20, 20, 20], v);
        this.floatText(it.x, it.y, '+1 💎', '#7df9ff');
        break;
      default:
        this.powers[it.type]++;
        sfx.power();
        this.floatText(it.x, it.y, `+1 ${it.type}`, '#ffffff');
    }
    this.burst(it.x, it.y, 10, it.type === 'gem' ? '#7df9ff' : '#ffd60a', 0.007);
  }

  private nearestFuel(k: KiteBody): Item | null {
    let best: Item | null = null;
    let bd = 0.9;
    for (const it of this.items) {
      if (it.type !== 'fuel') continue;
      const d = Math.hypot(wrapC(it.x - k.x), it.y - k.y);
      if (d < bd) {
        bd = d;
        best = it;
      }
    }
    return best;
  }

  private updateFree(dt: number) {
    for (const f of this.free) {
      f.t += dt;
      f.body.vx += (this.windNow.x * 1.2 + 0.15 * Math.sign(f.spin)) * dt;
      f.body.vy += (-0.25 + Math.sin(f.t * 3) * 0.3) * dt;
      f.body.x += f.body.vx * dt;
      f.body.y += f.body.vy * dt;
      f.body.angle += f.spin * dt;
    }
    this.free = this.free.filter((f) => f.t < 4);
  }

  private updateParticles(dt: number) {
    for (const p of this.particles) {
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (!p.text) p.vy -= 0.6 * dt;
    }
    this.particles = this.particles.filter((p) => p.life > 0);
  }

  private burst(x: number, y: number, n: number, color: string, size: number) {
    if (this.cfg.settings.lowPower) n = Math.ceil(n / 2);
    for (let i = 0; i < n; i++) {
      const a = this.rng() * Math.PI * 2;
      const s = 0.2 + this.rng() * 0.5;
      this.particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.5 + this.rng() * 0.3, max: 0.8, color, size });
    }
  }

  private floatText(x: number, y: number, text: string, color: string) {
    this.particles.push({ x, y, vx: 0, vy: 0.18, life: 1, max: 1, color, size: 0.03, text });
  }

  private finish(won: boolean, reason: GameResult['reason'], delay: number) {
    if (this.endResult) return;
    this.countdown = 0;
    if (won && reason !== 'cut') this.score += Math.max(0, Math.round(this.timeLeft * 5));
    if (won && reason === 'goal') sfx.win();
    if (!won && reason === 'timeout') sfx.lose();
    this.endResult = {
      score: this.score,
      coins: this.coins,
      stars: this.starsGot,
      gems: this.gems,
      won,
      timeLeft: Math.max(0, this.timeLeft),
      duration: this.cfg.duration,
      reason,
      hpLeft: this.pf.hp,
    };
    if (reason === 'quit') {
      this.ended = true;
      this.onEnd(this.endResult);
      return;
    }
    this.endTimer = delay;
  }

  // ---------- rendering ----------

  /** A tag on the bottom edge pointing to a flyer who has run off screen. */
  private flyerMarker(side: -1 | 1, label: string, col: string, row = 0) {
    const { ctx, W, H } = this;
    const fs = Math.round(H * 0.017);
    ctx.font = `800 ${fs}px system-ui, sans-serif`;
    const text = side < 0 ? `◀ ${label}` : `${label} ▶`;
    const w = ctx.measureText(text).width + fs;
    const y = H * 0.975 - row * fs * 1.9;
    const x = side < 0 ? fs * 0.5 : W - w - fs * 0.5;
    ctx.fillStyle = col;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.roundRect(x, y - fs * 1.1, w, fs * 1.6, fs * 0.8);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.fillText(text, x + fs * 0.5, y + fs * 0.1);
  }

  /** Both kite flyers on the ground, posed by what their kites are doing. */
  private drawFlyers() {
    const { ctx, H } = this;
    // Bigger on a short (horizontal) screen so the flyers stay readable.
    const S = H * (this.W > this.H ? 0.072 : 0.052);
    const foot = H * 0.975 - this.floorW * H;
    // A drop in string strength makes that flyer flinch.
    const dt = 1 / 60;
    if (this.pf.hp < this.lastHp.p - 0.4) this.hurtP = 1;
    if (this.bf && this.bf.hp < this.lastHp.b - 0.4) this.hurtB = 1;
    this.lastHp = { p: this.pf.hp, b: this.bf?.hp ?? 100 };
    this.hurtP = Math.max(0, this.hurtP - dt * 2.5);
    this.hurtB = Math.max(0, this.hurtB - dt * 2.5);
    // Each flyer's zone: a raised rooftop terrace you can run along, flags at its limits.
    this.drawZone('p', this.sxRel(this.player.x, this.zoneOf('p')), foot, S, '#2463eb');
    if (this.bot) this.drawZone('b', this.sxRel(this.bot.x, this.zoneOf('b')), foot, S, '#c0392b');
    this.pLook ??= lookFor(this.cfg.avatar ?? '🧑', this.cfg.playerName ?? 'You', '#2463eb', this.cfg.kite.colors[0]);
    this.bHand = null;
    if (this.bot && this.botDef && this.cfg.bot) {
      this.bLook ??= lookFor(this.cfg.bot.avatar, this.cfg.bot.name, '#c0392b', this.botDef.colors[0]);
      const b = this.bot;
      const bf = this.bf;
      this.bHand = drawFlyer(ctx, this.sxRel(b.x, this.bax), foot, S * 0.94, this.bLook, {
        run: this.bRun,
        kx: this.sx(b.x),
        ky: this.sy(b.y),
        pull: b.pulling,
        slack: b.slack,
        tug: b.sinceJump < 0.3 ? 1 - b.sinceJump / 0.3 : 0,
        strike: (bf?.strike ?? 0) > 0,
        guard: this.pf.strike > 0,
        evade: (bf?.evade ?? 0) > 0 || b.diving > 0,
        hurt: this.hurtB,
        down: b.crashed > 0,
        t: this.t + 1.3,
      });
    }
    const p = this.player;
    const meX = this.sxRel(p.x, this.pax);
    if (meX < -S || meX > this.W + S) this.flyerMarker(meX < 0 ? -1 : 1, '🏃 You', '#2463eb');
    if (this.bot && this.cfg.bot) {
      const bx = this.sxRel(this.bot.x, this.bax);
      if (bx < -S || bx > this.W + S) this.flyerMarker(bx < 0 ? -1 : 1, `🏃 ${this.cfg.bot.name}`, '#c0392b', 1);
    }
    this.pHand = drawFlyer(ctx, meX, foot, S, this.pLook, {
      run: this.pRun,
      kx: this.sx(p.x),
      ky: this.sy(p.y),
      pull: p.pulling,
      slack: p.slack,
      tug: p.sinceJump < 0.3 ? 1 - p.sinceJump / 0.3 : 0,
      strike: this.pf.strike > 0,
      guard: (this.bf?.strike ?? 0) > 0,
      evade: this.pf.evade > 0 || p.diving > 0,
      hurt: this.hurtP,
      down: p.crashed > 0 || this.endResult?.reason === 'was-cut',
      t: this.t,
    });
  }

  /** A 3D rooftop terrace under a flyer: the zone they can run in. */
  private drawZone(who: 'p' | 'b', cxs: number, foot: number, S: number, team: string) {
    const { ctx, W, H } = this;
    const hw = this.zoneHalf * H + S * 0.45;
    if (cxs + hw < -20 || cxs - hw > W + 20) return;
    // Sides converge on a vanishing point above the horizon.
    const vx = W / 2;
    const vy = foot - H * 0.42;
    const back = foot - S * 0.55;
    // The roof's front edge: off the bottom of the screen, or (when the roof is
    // raised above the buttons) a ledge with the building's face below it.
    const ledge = Math.min(H + 2, foot + S * 0.45);
    let fl = cxs - hw;
    let fr = cxs + hw;
    // With the fixed battlefield the terraces run out to the screen corners.
    if (!this.wide) {
      if (who === 'p') fl = Math.min(fl, -S);
      else fr = Math.max(fr, W + S);
    }
    const k = (ledge - back) / (ledge - vy);
    const toV = (x: number) => x + (vx - x) * k;
    const bl = toV(fl);
    const br = toV(fr);
    // Roof surface.
    const fw = ctx.createLinearGradient(0, back, 0, ledge);
    fw.addColorStop(0, '#d8cbb3');
    fw.addColorStop(1, '#a8977a');
    ctx.fillStyle = fw;
    ctx.beginPath();
    ctx.moveTo(bl, back);
    ctx.lineTo(br, back);
    ctx.lineTo(fr, ledge);
    ctx.lineTo(fl, ledge);
    ctx.closePath();
    ctx.fill();
    // Tiles running away from you.
    ctx.strokeStyle = 'rgba(90,70,40,0.18)';
    ctx.lineWidth = Math.max(1, H * 0.0015);
    ctx.beginPath();
    for (let i = 1; i < 8; i++) {
      const xf = fl + ((fr - fl) * i) / 8;
      ctx.moveTo(toV(xf), back);
      ctx.lineTo(xf, ledge);
    }
    for (let j = 1; j < 3; j++) {
      const y = back + (ledge - back) * (j / 3) ** 1.4;
      const kk = (ledge - y) / (ledge - vy);
      ctx.moveTo(fl + (vx - fl) * kk, y);
      ctx.lineTo(fr + (vx - fr) * kk, y);
    }
    ctx.stroke();
    if (ledge < H) {
      // The building below the roof: a lit front face with windows, and a shaded
      // side face turned towards the middle of the screen.
      const inner = who === 'p' ? fr : fl;
      const dir = who === 'p' ? 1 : -1;
      const depth = S * 0.5 * dir;
      ctx.fillStyle = '#7d6a55';
      ctx.beginPath();
      ctx.moveTo(inner, ledge);
      ctx.lineTo(inner + depth, ledge - S * 0.25);
      ctx.lineTo(inner + depth, H);
      ctx.lineTo(inner, H);
      ctx.closePath();
      ctx.fill();
      const face = ctx.createLinearGradient(0, ledge, 0, H);
      face.addColorStop(0, '#c9b393');
      face.addColorStop(1, '#8f7a5f');
      ctx.fillStyle = face;
      ctx.fillRect(fl, ledge, fr - fl, H - ledge);
      // Ledge lip.
      ctx.fillStyle = '#efe4cf';
      ctx.fillRect(fl, ledge, fr - fl, Math.max(2, S * 0.08));
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.fillRect(fl, ledge + S * 0.08, fr - fl, S * 0.06);
      // Windows.
      const ww = S * 0.42;
      const wh = S * 0.55;
      for (let y = ledge + S * 0.45; y < H - wh * 0.5; y += wh * 1.9) {
        for (let x = fl + S * 0.35; x < fr - ww; x += ww * 2.1) {
          const lit = ((Math.floor(x / ww) * 7 + Math.floor(y / wh) * 3) % 5) === 0;
          ctx.fillStyle = lit ? 'rgba(255,214,140,0.85)' : 'rgba(40,55,80,0.55)';
          ctx.fillRect(x, y, ww, wh);
          ctx.fillStyle = 'rgba(255,255,255,0.25)';
          ctx.fillRect(x, y, ww, Math.max(1, wh * 0.12));
        }
      }
    }
    // Back parapet: a low wall with a lit top edge, in the team colour.
    const pw = S * 0.16;
    ctx.fillStyle = '#b9a98c';
    ctx.fillRect(bl, back - pw, br - bl, pw);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fillRect(bl, back - pw, br - bl, Math.max(1, pw * 0.22));
    ctx.fillStyle = team;
    ctx.globalAlpha = 0.85;
    ctx.fillRect(bl, back - pw * 0.45, br - bl, pw * 0.2);
    ctx.globalAlpha = 1;
    // Flag posts at the limits of the run; the one you're pressed against flashes.
    const off = (who === 'p' ? this.pax : this.bax) - this.zoneOf(who);
    const zl = cxs - this.zoneHalf * H - S * 0.3;
    const zr = cxs + this.zoneHalf * H + S * 0.3;
    for (const side of [-1, 1]) {
      const x = toV(side < 0 ? zl : zr);
      const hot = Math.abs(off) > this.zoneHalf - 0.01 && Math.sign(off) === side;
      const ph = S * 1.25;
      ctx.fillStyle = '#6b4a2b';
      ctx.fillRect(x - S * 0.03, back - ph, S * 0.06, ph);
      const wave = Math.sin(this.t * 6 + side) * S * 0.05;
      ctx.fillStyle = hot && Math.sin(this.t * 20) > 0 ? '#ffd23f' : team;
      ctx.beginPath();
      ctx.moveTo(x, back - ph);
      ctx.quadraticCurveTo(x - side * S * 0.2, back - ph + S * 0.05 + wave, x - side * S * 0.36, back - ph + S * 0.12);
      ctx.lineTo(x, back - ph + S * 0.28);
      ctx.closePath();
      ctx.fill();
    }
  }

  private render() {
    const { ctx, W, H } = this;
    const ar = this.cfg.mode === 'ar' && this.cfg.video;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (ar) {
      drawCover(ctx, this.cfg.video!, W, H);
      // Light AR "transformation" of the sky: a soft tint and wind streaks.
      ctx.fillStyle = 'rgba(80,140,255,0.06)';
      ctx.fillRect(0, 0, W, H);
    } else {
      drawSky2D(ctx, W, H, this.cfg.level.theme, this.bd, this.t, this.windNow.x, { cx: this.cx, span: this.aspect, C: WORLD_C, horizon: 0.86 - this.floorW });
    }
    this.drawWindStreaks();
    if (!ar) {
      drawGround2D(ctx, W, H, this.cfg.level.theme, this.bd, { cx: this.cx, span: this.aspect, C: WORLD_C, horizon: 0.86 - this.floorW, compass: this.wide });
      this.drawFlyers();
    }

    // Items
    for (const it of this.items) {
      const fade = Math.min(1, it.age * 4, (it.life - it.age) * 2);
      const bob = Math.sin(this.t * 2 + it.phase) * 0.008 * FAR_DRAW;
      drawItem(ctx, it.type, this.sx(it.x), this.sy(it.y + bob), it.r * H * FAR_DRAW, this.t + it.phase, fade);
    }

    // About the size the simulator shows a kite this far out (smaller on a longer line).
    const size = H * 0.05 * FAR_DRAW;
    const pa = this.playerAnchor();
    // Strings
    if (this.endResult?.reason !== 'was-cut') {
      // In 2D the string starts at the flyer's raised hand.
      const hand = !ar && this.pHand ? this.pHand : { x: this.sxRel(this.player.x, pa.x), y: this.sy(pa.y) };
      const striking = this.pf.strike > 0;
      this.pRope.step(this.t, hand.x, hand.y, this.sx(this.player.x), this.sy(this.player.y) + size * 0.2 * farRel(this.player.lineLen), this.player.tension, this.player.slack || this.player.crashed > 0, this.windNow.x, H);
      this.pRope.draw(ctx, this.astraOn > 0 || striking ? 'rgba(255,190,90,1)' : 'rgba(255,255,255,0.95)', Math.max(1.2, H * 0.0015) * (this.astraOn > 0 || striking ? 1.6 : 1), this.astraOn > 0 || striking ? '#ff7b00' : undefined);
    }
    if (this.bot) {
      const ba = this.botAnchor();
      const bs = this.cfg.net ? !!((this.remote?.md ?? 0) & 1) : this.bot.slack;
      // A rival's strike winding up shows as a glowing, thicker string: your cue to quick-turn.
      const theyStrike = (this.bf?.strike ?? 0) > 0;
      const bh = !ar && this.bHand ? this.bHand : { x: this.sxRel(this.bot.x, ba.x), y: this.sy(ba.y) };
      this.bRope.step(this.t, bh.x, bh.y, this.sx(this.bot.x), this.sy(this.bot.y) + size * 0.2 * farRel(this.bot.lineLen), this.bot.tension, bs || this.bot.crashed > 0, this.windNow.x, H);
      this.bRope.draw(ctx, theyStrike ? 'rgba(255,60,60,1)' : 'rgba(255,90,90,0.95)', Math.max(1.2, H * 0.0015) * (theyStrike ? 2 : 1), theyStrike ? '#ff2020' : undefined);
    }
    // Kites
    for (const f of this.free) {
      drawKite(ctx, this.sx(f.body.x), this.sy(f.body.y), size, f.body.angle, f.def, [], { alpha: Math.max(0, 1 - f.t / 4), t: this.t, flutter: 1.2 });
    }
    if (this.bot && this.botDef) {
      const bS = size * farRel(this.bot.lineLen);
      drawKite(ctx, this.sx(this.bot.x), this.sy(this.bot.y), bS, this.bot.angle, this.botDef, this.screenTail(this.botTail, bS / size), {
        alpha: this.bot.crashed > 0 && !this.bot.ready ? 0.5 : 1,
        shield: (this.bf?.shield ?? 0) > 0,
        t: this.t,
        flutter: 0.3 + Math.abs(this.windNow.y) + (1 - this.bot.tension) * 0.5,
        fire: this.cfg.net ? !!((this.remote?.pw ?? 0) & 2) : false,
      });
      // A small name tag, in scale with a far-away kite (still readable).
      const fs = Math.max(10, Math.round(H * 0.014));
      ctx.font = `600 ${fs}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      const label = this.cfg.bot!.name;
      const lw = ctx.measureText(label).width + fs * 0.9;
      // Keep the name tag fully on screen.
      const lx = clamp(this.sx(this.bot.x), lw / 2 + 4, W - lw / 2 - 4);
      if (Math.abs(this.sx(this.bot.x) - lx) > lw) ctx.globalAlpha = 0;
      const ty = this.sy(this.bot.y) - size * 1.7 - fs * 1.4;
      ctx.fillRect(lx - lw / 2, ty, lw, fs * 1.4);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, lx, ty + fs * 1.05);
      ctx.globalAlpha = 1;
    }
    if (this.endResult?.reason !== 'was-cut') {
      const jumpGlow = this.player.sinceJump < 0.25 ? 'rgba(255,255,255,0.9)' : this.active.speed > 0 ? 'rgba(255,200,0,0.9)' : undefined;
      const pS = size * farRel(this.player.lineLen);
      drawKite(ctx, this.sx(this.player.x), this.sy(this.player.y), pS, this.player.angle, this.cfg.kite, this.screenTail(this.playerTail, pS / size), {
        alpha: this.player.crashed > 0 && !this.player.ready ? 0.5 : this.player.fuel <= 0 ? 0.8 : 1,
        glow: jumpGlow ?? (this.player.diving > 0 ? 'rgba(150,230,255,0.9)' : undefined),
        shield: this.pf.shield > 0,
        t: this.t,
        flutter: 0.3 + Math.abs(this.windNow.y) + (1 - this.player.tension) * 0.5 + (this.player.slack ? 0.8 : 0),
        fire: this.astraOn > 0,
      });
      if (this.active.magnet > 0) {
        ctx.strokeStyle = 'rgba(255,0,110,0.35)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(this.sx(this.player.x), this.sy(this.player.y), 0.45 * H * (0.9 + Math.sin(this.t * 6) * 0.05), 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Occlusion: draw the camera's non-sky regions (trees, buildings) back
    // over the kites so they appear to fly behind them (BRD FR-008).
    if (ar && this.cfg.settings.occlusion && this.scene && !this.cfg.settings.lowPower) {
      const f = this.fgCanvas.getContext('2d')!;
      f.globalCompositeOperation = 'source-over';
      f.clearRect(0, 0, this.fgCanvas.width, this.fgCanvas.height);
      drawCover(f, this.cfg.video!, this.fgCanvas.width, this.fgCanvas.height);
      f.globalCompositeOperation = 'destination-in';
      f.imageSmoothingEnabled = true;
      f.drawImage(this.maskCanvas, 0, 0, this.fgCanvas.width, this.fgCanvas.height);
      f.globalCompositeOperation = 'source-over';
      ctx.drawImage(this.fgCanvas, 0, 0, W, H);
    }

    // Crossing indicator
    if (this.crossPt) {
      const x = this.sx(this.crossPt.x);
      const y = this.sy(this.crossPt.y);
      // Green = you're winning the saw, red = you're losing it.
      const e = this.sawEdge;
      const clean = !!this.bf && cleanCutReady(this.pf, this.bf, true);
      const col = clean ? '60,255,140' : e > 0.12 ? '80,230,120' : e < -0.12 ? '255,80,80' : '255,240,120';
      const r = H * (clean ? 0.04 + Math.sin(this.t * 14) * 0.008 : 0.026 + Math.sin(this.t * 20) * 0.004);
      if (clean) {
        ctx.font = `900 ${Math.round(H * 0.03)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.lineWidth = 5;
        ctx.strokeStyle = 'rgba(0,0,0,0.6)';
        ctx.strokeText('✂️ PULL!', x, y - r * 1.6);
        ctx.fillStyle = '#7dffb0';
        ctx.fillText('✂️ PULL!', x, y - r * 1.6);
      }
      const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 2.6);
      glow.addColorStop(0, `rgba(${col},0.55)`);
      glow.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, r * 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(${col},0.95)`;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
      // Saw meter under the crossing: how far the balance tips your way.
      const w = H * 0.09;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(x - w / 2, y + r * 1.8, w, H * 0.01);
      ctx.fillStyle = `rgb(${col})`;
      const mid = x;
      const len = (w / 2) * Math.max(-1, Math.min(1, e));
      ctx.fillRect(Math.min(mid, mid + len), y + r * 1.8, Math.abs(len), H * 0.01);
      ctx.fillStyle = '#fff';
      ctx.fillRect(mid - 1, y + r * 1.8 - 2, 2, H * 0.01 + 4);
    }

    // Particles
    for (const p of this.particles) {
      const a = Math.max(0, p.life / p.max);
      if (p.text) {
        ctx.globalAlpha = a;
        ctx.font = `800 ${Math.round(p.size * H)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(0,0,0,0.5)';
        ctx.strokeText(p.text, this.sx(p.x), this.sy(p.y));
        ctx.fillStyle = p.color;
        ctx.fillText(p.text, this.sx(p.x), this.sy(p.y));
        ctx.globalAlpha = 1;
      } else {
        ctx.fillStyle = p.color;
        ctx.globalAlpha = a;
        ctx.beginPath();
        ctx.arc(this.sx(p.x), this.sy(p.y), p.size * H, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }

    // A gust is coming: wind arrows on the side it blows from.
    const gs = this.gustSoonDir();
    if (gs) {
      const from = gs > 0 ? 0 : W;
      ctx.save();
      ctx.globalAlpha = 0.55 + Math.sin(this.t * 12) * 0.35;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(2, H * 0.004);
      for (let i = 0; i < 3; i++) {
        const yy = H * (0.35 + i * 0.08);
        const x0 = from + gs * H * 0.02;
        const x1 = x0 + gs * H * 0.07;
        ctx.beginPath();
        ctx.moveTo(x0, yy);
        ctx.lineTo(x1, yy);
        ctx.lineTo(x1 - gs * H * 0.02, yy - H * 0.015);
        ctx.moveTo(x1, yy);
        ctx.lineTo(x1 - gs * H * 0.02, yy + H * 0.015);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Off-screen kites: an arrow on the screen edge, with how far round to turn.
    if (this.bot && this.bf && this.endResult == null) this.edgeArrow(this.bot, this.cfg.bot?.name ?? 'Rival', '#ff5b5b');
    if (this.player.crashed <= 0) this.edgeArrow(this.player, 'Your kite', '#4cc9f0');

    // Finger / fingertip indicators
    const tip = this.cfg.hand?.state.tip;
    if (tip) {
      const x = tip.u * W;
      const y = tip.v * H;
      ctx.fillStyle = this.cfg.hand!.state.pinching ? 'rgba(255,80,80,0.85)' : 'rgba(0,255,200,0.75)';
      ctx.beginPath();
      ctx.arc(x, y, H * 0.018, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    if (this.pointer) {
      const r = this.canvas.getBoundingClientRect();
      const x = (this.pointer.x - r.left) * this.dpr;
      const y = (this.pointer.y - r.top) * this.dpr;
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, H * 0.03, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  private edgeArrow(k: KiteBody, label: string, color: string) {
    const { ctx, W, H } = this;
    const x = this.sx(k.x);
    const m = H * 0.03;
    if (x > -m && x < W + m) return;
    const right = x > W;
    const deg = Math.round(Math.abs((wrapC(k.x - this.cx) / WORLD_C) * 360));
    const ax = right ? W - H * 0.035 : H * 0.035;
    const ay = clamp(this.sy(k.y), H * 0.3, H * 0.62);
    const pulse = 1 + Math.sin(this.t * 6) * 0.1;
    const r = H * 0.026 * pulse;
    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = Math.max(2, H * 0.003);
    ctx.beginPath();
    const dir = right ? 1 : -1;
    ctx.moveTo(ax + dir * r, ay);
    ctx.lineTo(ax - dir * r * 0.7, ay - r);
    ctx.lineTo(ax - dir * r * 0.7, ay + r);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.font = `800 ${Math.round(H * 0.017)}px system-ui, sans-serif`;
    ctx.textAlign = right ? 'right' : 'left';
    const tx = right ? ax - r * 1.1 : ax + r * 1.1;
    const txt = `${label} ${deg}°`;
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.strokeText(txt, tx, ay + H * 0.045);
    ctx.fillStyle = '#fff';
    ctx.fillText(txt, tx, ay + H * 0.045);
    ctx.restore();
  }

  /** The tail on screen, shrunk with its kite when the kite is far out (k < 1). */
  private screenTail(tail: KiteTail, k = 1) {
    const base = tail.pts[0]?.x ?? 0;
    const pts = tail.pts.map((p) => ({ x: this.sxRel(base, p.x), y: this.sy(p.y) }));
    if (k === 1 || !pts.length) return pts;
    const o = pts[0];
    return pts.map((p) => ({ x: o.x + (p.x - o.x) * k, y: o.y + (p.y - o.y) * k }));
  }

  private drawWindStreaks() {
    if (this.cfg.settings.lowPower) return;
    const { ctx, W, H } = this;
    const wx = this.windNow.x;
    const n = Math.round(4 + Math.abs(wx) * 14);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = Math.max(1, H * 0.0018);
    for (let i = 0; i < n; i++) {
      const seed = i * 97.31;
      const speed = 0.3 + ((seed * 13) % 1) * 0.6;
      const yy = ((seed * 7.7) % 1) * 0.6 + 0.05;
      const xx = ((this.t * speed * (0.2 + Math.abs(wx)) * Math.sign(wx || 1) + (seed % 1)) % 1.2 + 1.2) % 1.2 - 0.1;
      const len = (0.03 + Math.abs(wx) * 0.08) * W;
      ctx.beginPath();
      ctx.moveTo(xx * W, yy * H);
      ctx.lineTo(xx * W - len * Math.sign(wx || 1), yy * H + Math.sin(this.t + i) * 3);
      ctx.stroke();
    }
  }

  /** Smoke from badly damaged kites, swirls in rough air. */
  private conditionFx(dt: number) {
    const fx = (k: KiteBody | null, dmg: number) => {
      if (!k || k.crashed > 0) return;
      const rate = dmg >= 75 ? 14 : dmg >= 50 ? 5 : 0;
      if (rate && this.rng() < rate * dt) {
        const c = dmg >= 75 ? 'rgba(70,70,70,0.6)' : 'rgba(140,140,140,0.45)';
        this.particles.push({ x: k.x + (this.rng() - 0.5) * 0.03, y: k.y - 0.03, vx: -this.windNow.x * 0.3, vy: 0.08, life: 0.9, max: 0.9, color: c, size: 0.008 + this.rng() * 0.006 });
      }
    };
    fx(this.player, 100 - this.pf.hp);
    if (this.bf) fx(this.bot, 100 - this.bf.hp);
    if (this.roughNow > 0.35 && this.rng() < this.roughNow * dt * 10 && !this.cfg.settings.lowPower) {
      const k = this.player;
      this.particles.push({ x: k.x + (this.rng() - 0.5) * 0.12, y: k.y + (this.rng() - 0.5) * 0.08, vx: (this.rng() - 0.5) * 0.4, vy: (this.rng() - 0.5) * 0.4, life: 0.5, max: 0.5, color: 'rgba(255,255,255,0.55)', size: 0.004 });
    }
  }

  private gustSoonDir(): number {
    const g = this.wind.gustSoon(this.t);
    if (!g) return 0;
    const dir = Math.sign(g.x);
    return this.cfg.net?.role === 'guest' ? -dir : dir;
  }

  private emitHud() {
    this.onHud({
      score: this.score,
      coins: this.coins,
      goal: this.cfg.goalCoins,
      timeLeft: Math.max(0, this.timeLeft),
      wind: this.windNow,
      fuel: this.player.fuel,
      tension2: this.player.tension,
      tensionZone: tensionZone(this.player.tension),
      myDamage: 100 - this.pf.hp,
      myCondition: conditionOf(100 - this.pf.hp),
      foeDamage: 100 - (this.bf?.hp ?? 100),
      foeCondition: conditionOf(100 - (this.bf?.hp ?? 100)),
      cleanCut: !!this.bf && cleanCutReady(this.pf, this.bf, this.crossPt != null),
      opening: this.pf.opening,
      incoming: (this.bf?.strike ?? 0) > 0,
      overext: this.pf.overext > 0,
      windEdge: this.myEdge > 1.05 && this.crossPt != null,
      rough: this.roughNow,
      gustSoon: this.gustSoonDir(),
      gustNow: this.windNow.gust != null,
      style: this.pf.style,
      rules: this.cfg.rules ?? 'durability',
      heading: Math.round(((((this.cfg.net?.role === 'guest' ? -this.cx : this.cx) / WORLD_C) * 360) % 360 + 360) % 360),
      running: Math.abs(this.pRun) > 0.12,
      astra: this.astra,
      astraOn: this.astraOn,
      slack: this.player.slack,
      lineM: Math.round(this.player.lineLen * 30),
      diveCooldown: this.player.diveCooldown,
      tension: this.player.tension,
      powers: { ...this.powers },
      active: { ...this.active },
      playerHp: this.pf.hp,
      botHp: this.bf?.hp ?? 0,
      crossing: this.crossPt != null,
      countdown: this.countdown,
      scene: this.scene,
      lowSky: this.cfg.mode === 'ar' && this.lowSkyFor > 1,
      paused: this.paused,
      handSeen: !!this.cfg.hand?.state.tip,
      cutReady: this.pf.cutCooldown <= 0,
      sawEdge: this.sawEdge,
      sky360: this.wide,
      canLaunch: !!this.player.ready && this.countdown <= 0 && !this.endResult,
      toFight: this.bot && !this.fightReady && !this.player.ready && this.player.crashed <= 0 ? Math.max(0, Math.ceil((LINE_MIN - this.player.lineLen) * 30)) || (this.bot.lineLen < LINE_MIN ? -1 : 0) : 0,
      kites: [this.player, this.bot].filter((k): k is KiteBody => !!k).map((k) => ({ x: this.sx(k.x) / this.dpr, y: this.sy(k.y) / this.dpr })),
    });
  }

  /** Test hook: a compact snapshot of game state. */
  debugState() {
    return { player: { ...this.player }, items: this.items.length, score: this.score, coins: this.coins, t: this.t, countdown: this.countdown, botHp: this.bf?.hp, playerHp: this.pf.hp };
  }
}
