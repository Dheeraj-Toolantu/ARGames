import './ui/styles.css';
import { AVATARS, BOTS, KITES, LEVELS, kiteById, type BotDef, type LevelDef } from './data';
import { isLevelUnlocked, levelOf, loadSave, starsFor, writeSave, type SaveData } from './storage';
import { Game, type GameResult, type Hud, type PowerType } from './game/engine';
import { CONDITIONS, STYLES, isStyle, type Style } from './game/duel';
import { applyOrientation } from './orientation';
import type { ScreenMode } from './storage';
import { kitePreview } from './game/render';
import { attachVideo, openCamera, stopStream } from './ar/camera';
import { SceneAnalyzer } from './ar/scene';
import { HandTracker } from './input/hand';
import { RUMBLE, buzz, sfx, setMusic, setSound } from './audio';
import { SpawnWatch, bearingName } from './world/alerts';
import type { CatchBoard } from './net/catches';
import { App as CapApp } from '@capacitor/app';
import { CITIES, canCheckIn, distanceM, fetchNearbyParks, formatDistance, nearestCity, type City, type Zone } from './map/zones';
import type { MapHandle } from './map/mapview';
import type { KiteDef } from './data';
import { Encounter } from './game/encounter';
import { SPECIES, speciesById, caughtToKiteDef, skyPower, kiteStats, powerUpCost, MAX_LEVEL, RARITY_COLOR, type CaughtKite } from './world/species';
import { HOOKS, INTERACT_M, overpassPlacesQuery, parsePlaces, virtualPlacesNear, wildKitesNear, type HookType, type LatLng, type Place, type WildKite } from './world/spawns';
import type { SkyMapView } from './world/skymapview';
import { Room, isValidCode, normaliseCode, CODE_LENGTH } from './net/room';
import { PROTOCOL_VERSION, type NetKite, type NetMsg, type NetPlayer } from './net/protocol';
import type { NetLink } from './game/engine';
import { Nearby, cellsFor, fuzz, newSessionId, relayTransport, type NearbyMsg, type NearbyPlayer } from './net/nearby';
import { FIREBASE_CONFIG } from './net/firebase-config';
import { openSimulator, simPrefs, saveSimPrefs } from './sim/screens';
import { deviceBasis } from './sim/camera3d';
import { screenAngle } from './sim/session';
import { inGamoria, gamoriaName, gamoriaRival, reportScore, catchPoints } from './platform';

// ---------------------------------------------------------------- state

const app = document.getElementById('app')!;
const toastEl = document.getElementById('toast')!;

interface Session {
  save: SaveData;
  mode: 'ar' | '2d';
  stream: MediaStream | null;
  video: HTMLVideoElement | null;
  handStream: MediaStream | null;
  handVideo: HTMLVideoElement | null;
  hand: HandTracker | null;
  game: Game | null;
  map: MapHandle | null;
  tour: { round: number; total: number; coins: number; gems: number } | null;
  gps: { lat: number; lng: number; acc: number } | null;
  city: City;
  nearby: Zone[];
  cleanup: (() => void)[];
}

const S: Session = {
  save: loadSave(),
  mode: 'ar',
  stream: null,
  video: null,
  handStream: null,
  handVideo: null,
  hand: null,
  game: null,
  map: null,
  tour: null,
  gps: null,
  city: CITIES[0],
  nearby: [],
  cleanup: [],
};
S.mode = S.save.preferredMode ?? '2d';
setSound(S.save.settings.sound);
void applyOrientation(S.save.settings.orientation);

const persist = () => writeSave(S.save);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = app) => root.querySelector(sel) as T;
const $$ = (sel: string, root: ParentNode = app) => Array.from(root.querySelectorAll<HTMLElement>(sel));

let toastTimer = 0;
function toast(msg: string, ms = 2200) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), ms);
}

function stopCamera() {
  stopStream(S.stream);
  S.stream = null;
  S.video = null;
}
function stopHand() {
  stopStream(S.handStream);
  S.handStream = null;
  S.handVideo = null;
}

/** Tear down the previous screen. Camera stays open unless asked. */
function teardown(keepCamera: boolean) {
  S.cleanup.forEach((f) => f());
  S.cleanup = [];
  S.game?.destroy();
  S.game = null;
  S.map?.destroy();
  S.map = null;
  if (!keepCamera) {
    stopCamera();
    stopHand();
  }
}

function show(html: string, opts: { keepCamera?: boolean; raw?: boolean } = {}): HTMLElement {
  teardown(!!opts.keepCamera);
  app.innerHTML = opts.raw ? html : `<div class="screen"><div class="wrap">${html}</div></div>`;
  $$('[data-click]').forEach((el) => el.addEventListener('click', () => sfx.click()));
  return app.firstElementChild as HTMLElement;
}

const header = (title: string, help?: HelpTopic) =>
  `<div class="header"><button class="back" data-back aria-label="Back">←</button><h2>${title}</h2>${help ? `<button class="help-btn" data-help="${help}" aria-label="How it works">?</button>` : ''}</div>`;
function onBack(fn: () => void = home) {
  $$('[data-back]').forEach((b) => b.addEventListener('click', fn));
}

const kiteImgCache = new Map<string, string>();
/** Resolve a kite id: shop kites ("rainbow"), caught kites ("c:<uid>") or species ("s:<id>"). */
function kiteDefFor(id: string): KiteDef {
  if (id.startsWith('c:')) {
    const c = S.save.collection.find((k) => 'c:' + k.uid === id);
    if (c) return caughtToKiteDef(c);
    return kiteById('rainbow');
  }
  if (id.startsWith('s:')) {
    const sp = speciesById(id.slice(2));
    return { id, name: sp.name, colors: sp.colors, tail: sp.tail, price: 0, ...kiteStats(sp, 1) };
  }
  return kiteById(id);
}
const kiteImg = (id: string, size = 120) => {
  const k = `${id}:${size}`;
  if (!kiteImgCache.has(k)) kiteImgCache.set(k, kitePreview(kiteDefFor(id), size));
  return kiteImgCache.get(k)!;
};
const speciesImg = (id: string, size = 80) => kiteImg('s:' + id, size);

// ---------------------------------------------------------------- splash & sign-in

function splash() {
  show(`
    <div class="splash">
      <div class="brand">🪁 <span>Kite<span class="y">Verse</span></span></div>
      <img class="kite-hero" src="${kiteImg('rainbow', 200)}" alt="" />
      <div>
        <div class="title-xl">KITE<br/>VERSE</div>
        <div class="tagline">Fly • Fight • Catch</div>
      </div>
      <button class="btn" id="start" data-click>${gamoriaRival ? `Fight ${esc(gamoriaRival.name)} (AI rival) ▶` : 'Start Game ▶'}</button>
      <div class="features">
        <span class="pill">📷 Fly in your real sky</span><span class="pill">🌤️ Or play anywhere</span>
        <span class="pill">✂️ Cut rival kites</span><span class="pill">🤝 Battle friends</span>
      </div>
    </div>`);
  $('#start').addEventListener('click', () => (!S.save.name ? signIn() : !S.save.preferredMode ? modeChoice() : afterSignIn()));
}

function signIn() {
  let avatar = S.save.avatar;
  show(`
    <div class="stack center" style="padding-top:6vh">
      <div class="brand" style="justify-content:center">🪁 <span>Kite<span class="y">Verse</span></span></div>
      <h2>Welcome!</h2>
      <p class="muted">Pick a player name and avatar. Your progress is saved on this device.</p>
      <input class="field" id="name" maxlength="16" placeholder="Your player name" value="${esc(S.save.name || gamoriaName)}" autocomplete="nickname" />
      <div class="avatars">${AVATARS.map((a) => `<button data-av="${a}" class="${a === avatar ? 'on' : ''}">${a}</button>`).join('')}</div>
      <button class="btn block" id="go" data-click>Continue as Guest</button>
      <p class="muted small">Your progress is saved on this phone.</p>
    </div>`);
  $$('[data-av]').forEach((b) =>
    b.addEventListener('click', () => {
      avatar = b.dataset.av!;
      $$('[data-av]').forEach((x) => x.classList.toggle('on', x === b));
    }),
  );
  $('#go').addEventListener('click', () => {
    const name = ($('#name') as HTMLInputElement).value.trim().slice(0, 16) || 'Player';
    S.save.name = name;
    S.save.avatar = avatar;
    persist();
    if (!S.save.preferredMode) modeChoice();
    else afterSignIn();
  });
}

/** One-time choice: play anywhere (2D) or in the real sky (AR). Changeable later in the Menu. */
function modeChoice() {
  show(`
    <div class="stack center" style="padding-top:4vh">
      <h2>How do you want to play?</h2>
      <p class="muted small">You can change this any time in the Menu.</p>
      <button class="mode-card" data-pick="2d">
        <span class="mc-icon">🌤️</span>
        <span><b>Play anywhere</b><br/><span class="muted small">Kites fly in a cartoon sky. Works indoors, no camera needed.</span></span>
        <span class="mc-tag">Recommended</span>
      </button>
      <button class="mode-card" data-pick="ar">
        <span class="mc-icon">📷</span>
        <span><b>Sky camera (AR)</b><br/><span class="muted small">Kites fly in your real sky through the camera. Best outdoors.</span></span>
      </button>
    </div>`);
  $$('[data-pick]').forEach((b) =>
    b.addEventListener('click', () => {
      sfx.click();
      S.mode = b.dataset.pick as 'ar' | '2d';
      S.save.preferredMode = S.mode;
      persist();
      afterSignIn();
    }),
  );
}

let rivalUsed = false;
function afterSignIn() {
  // Opened from Gamoria to fight one of its AI rivals: go straight to that duel.
  if (gamoriaRival && !rivalUsed) {
    rivalUsed = true;
    return rivalBattle();
  }
  if (S.save.tutorial === 'fly' || S.save.tutorial === 'cut') tutorialCard();
  else home();
}

/** A duel against the Gamoria AI rival named in the link (a computer player). */
function rivalBattle() {
  const r = gamoriaRival!;
  const kites = ['ruby', 'sapphire', 'sunflower', 'royal'];
  const bot: BotDef = { name: `${r.name} (AI)`, avatar: r.avatar, kite: kites[[...r.name].reduce((a, c) => a + c.charCodeAt(0), 0) % kites.length], skill: r.skill };
  const L: LevelDef = { ...LEVELS[2], id: 0, title: `vs ${r.name}`, subtitle: 'Gamoria AI rival', duration: 75, bots: [bot], reward: 0 };
  toast(`🤖 ${r.name} is a Gamoria AI rival. Cut their string!`, 3500);
  withCamera(() => void play(L, { bot, quick: true, botStyle: r.style }));
}

// ---------------------------------------------------------------- home

/** Main screen: the location-based Sky Map. */
function home() {
  skyMap();
}

/** The Realistic Kite Flying Simulator (3D and AR, physics-based). */
function simulator() {
  openSimulator({
    show: (html, opts) => show(html, opts),
    home,
    toast,
    cleanup: (fn) => S.cleanup.push(fn),
    vibrate: () => S.save.settings.vibration,
    lowPower: () => S.save.settings.lowPower,
    openCamera: async () => {
      try {
        if (!S.stream || !S.video) {
          S.stream = await openCamera('environment');
          S.video = await attachVideo(S.stream);
        }
        return S.video;
      } catch (e) {
        console.warn(e);
        stopCamera();
        return null;
      }
    },
    video: () => S.video,
    stopCamera,
    requestMotion: () => requestMotionPermission(true),
    player: () => ({ avatar: S.save.avatar, name: S.save.name }),
    onFlightScore: (score) => reportScore(score, 'practice'),
    openSettings: (back) => settingsScreen(back),
    settingsOverlay: (parent, onClose) => settingsOverlay(parent, onClose),
  });
}

/** The original 5-level training campaign. */
function campaign() {
  S.tour = null;
  const s = S.save;
  const lv = levelOf(s.xp);
  show(`
    <div class="topbar">
      <button class="back" id="tomap" aria-label="Back to Sky Map">←</button>
      <div class="avatar">${s.avatar}</div>
      <div class="grow"><b>${esc(s.name)}</b><div class="muted small">Rank ${lv} · ${s.xp} XP</div></div>
      <span class="pill">🪙 ${s.coins}</span>
    </div>
    <div class="center" style="margin:4px 0 14px">
      <div class="title-xl" style="font-size:40px">KiteVerse</div>
      <div class="tagline" style="font-size:16px">Feel the real kite fight in Augmented Reality!</div>
    </div>
    <div class="mode-switch" style="margin-bottom:14px">
      <button data-mode="ar" class="${S.mode === 'ar' ? 'on' : ''}">📷 AR Camera</button>
      <button data-mode="2d" class="${S.mode === '2d' ? 'on' : ''}">🌤️ No Camera (2D)</button>
    </div>
    <div class="levels">
      ${LEVELS.map((L) => {
        const unlocked = isLevelUnlocked(s, L.id);
        const stars = s.levelStars[L.id] ?? 0;
        const extra = L.kind === 'gps' ? ` · ${Math.min(3, s.zonesDone.length)}/3 places` : '';
        return `<button class="level lv${L.id} ${unlocked ? '' : 'locked'}" data-level="${L.id}">
          <div class="num">${unlocked ? L.id : '🔒'}</div>
          <div class="grow"><div class="small muted">STAGE ${L.id}</div><h3>${L.title}</h3><div class="small">${L.subtitle}${extra}</div></div>
          <div class="stars">${'★'.repeat(stars)}${'☆'.repeat(3 - stars)}</div>
        </button>`;
      }).join('')}
    </div>
    <div class="nav">
      <button data-go="kites"><span>🪁</span>Kites</button>
      <button data-go="map"><span>🗺️</span>Map</button>
      <button data-go="board"><span>🏆</span>Ranks</button>
      <button data-go="profile"><span>👤</span>Profile</button>
    </div>
    <div class="row" style="margin-top:12px">
      <button class="btn ghost sm grow" data-go="settings">⚙️ Settings</button>
      <button class="btn ghost sm grow" data-go="free">🎈 Free Flight</button>
    </div>
    <p class="muted small center" style="margin-top:16px">Play while standing still in a safe, open area. Never walk, run or cross roads while looking at the screen.</p>
  `);
  $$('[data-mode]').forEach((b) =>
    b.addEventListener('click', () => {
      S.mode = b.dataset.mode as 'ar' | '2d';
      S.save.preferredMode = S.mode;
      persist();
      $$('[data-mode]').forEach((x) => x.classList.toggle('on', x === b));
      sfx.click();
    }),
  );
  $$('[data-level]').forEach((b) =>
    b.addEventListener('click', () => {
      const id = Number(b.dataset.level);
      if (!isLevelUnlocked(S.save, id)) {
        toast(`Finish Stage ${id - 1} to unlock`);
        return;
      }
      sfx.click();
      startLevel(LEVELS[id - 1]);
    }),
  );
  const go: Record<string, () => void> = {
    kites: () => kiteScreen(campaign),
    map: () => mapScreen(),
    board: () => leaderboard(),
    profile: () => profile(),
    settings: () => settingsScreen(),
    free: () => startLevel({ ...LEVELS[0], id: 0, title: 'Free Flight', subtitle: 'Just fly', goalCoins: 9999, duration: 120, powerUps: true, reward: 0, hint: 'Relax and fly. Hold left or right to turn the nose, PULL to dart, and keep grabbing blue wind orbs for fuel.' } as LevelDef),
  };
  $$('[data-go]').forEach((b) => b.addEventListener('click', () => (sfx.click(), go[b.dataset.go!]())));
  $('#tomap').addEventListener('click', home);
}

// ---------------------------------------------------------------- level flow

function startLevel(L: LevelDef) {
  if (L.kind === 'gps') return mapScreen();
  if (L.kind === 'tournament') {
    S.tour = { round: 0, total: 0, coins: 0, gems: 0 };
    return prepare(() => tournamentRound(L));
  }
  prepare(() => play(L, { bot: L.bots[0] ?? null }));
}

/** Kite select → (AR) permission → scan → go. */
function prepare(go: () => void) {
  kiteScreen(home, () => {
    if (S.mode === 'ar') {
      if (S.video && S.stream?.active) go();
      else permissionScreen(go);
    } else go();
  });
}

async function requestMotionPermission(force = false) {
  const DOE = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
  if ((force || S.save.settings.sky360) && typeof DOE?.requestPermission === 'function') {
    try {
      await DOE.requestPermission();
    } catch {
      /* user declined: AR still works without motion look */
    }
  }
}

function permissionScreen(go: () => void) {
  show(`
    ${header('Camera')}
    <div class="stack center" style="padding-top:4vh">
      <div class="big-icon">📷</div>
      <h2>Allow Camera Access</h2>
      <p class="muted">The camera shows your real sky so kites can fly in it. Frames are analysed <b>on this device only</b> and are never uploaded or saved.</p>
      <div class="safety"><span>⚠️</span><span>Stand still in a safe open area and point your phone at open sky. Don't walk, run or cross roads while playing.</span></div>
      <button class="btn blue block" id="allow" data-click>Allow Camera</button>
      <button class="link" id="no">Not now, play in 2D</button>
    </div>`);
  onBack();
  $('#allow').addEventListener('click', async () => {
    await requestMotionPermission(true);
    try {
      S.stream = await openCamera('environment');
      S.video = await attachVideo(S.stream);
      scanScreen(go);
    } catch (e) {
      console.warn(e);
      toast('Camera unavailable: switching to 2D mode', 3000);
      S.mode = '2d';
      go();
    }
  });
  $('#no').addEventListener('click', () => {
    S.mode = '2d';
    go();
  });
}

function scanScreen(go: () => void) {
  const root = show(
    `<div class="scan">
      <div class="top"><span class="pill" id="status">🔍 Scanning your sky…</span></div>
      <div class="panel">
        ${['Sky', 'Clouds', 'Trees', 'Buildings', 'Ground'].map((k) => `<div class="chip" data-k="${k}">${{ Sky: '☁️', Clouds: '🌥️', Trees: '🌳', Buildings: '🏢', Ground: '🟫' }[k]} ${k}<span class="no">…</span></div>`).join('')}
      </div>
      <div class="bottom">
        <div class="card"><div class="row between small"><b>Sky confidence</b><b id="conf">0%</b></div><div class="meter" style="margin-top:6px"><i id="bar"></i></div>
        <p class="small muted" style="margin:8px 0 0">Point at open sky from a safe spot. Hold steady.</p></div>
        <button class="btn block" id="ready" disabled>✅ AR Ready!</button>
        <div class="row"><button class="btn ghost sm grow" id="back">← Back</button><button class="btn ghost sm grow" id="flat">Use 2D instead</button></div>
      </div>
    </div>`,
    { raw: true, keepCamera: true },
  );
  const v = S.video!;
  v.className = 'preview';
  root.prepend(v);
  void v.play();
  const an = new SceneAnalyzer(0.5);
  const c = document.createElement('canvas');
  c.width = 72;
  c.height = Math.round((72 * innerHeight) / innerWidth);
  const cx = c.getContext('2d', { willReadFrequently: true })!;
  let good = 0;
  const timer = window.setInterval(() => {
    if (v.readyState < 2) return;
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    const sc = Math.max(c.width / vw, c.height / vh);
    cx.drawImage(v, (c.width - vw * sc) / 2, (c.height - vh * sc) / 2, vw * sc, vh * sc);
    const r = an.analyze(cx.getImageData(0, 0, c.width, c.height));
    const f = r.fractions;
    const map: Record<string, number> = { Sky: f.sky + f.clouds, Clouds: f.clouds, Trees: f.vegetation, Buildings: f.buildings, Ground: f.ground };
    for (const [k, val] of Object.entries(map)) {
      const el = $(`[data-k="${k}"] span`, root);
      const seen = val > 0.03;
      el.className = seen ? 'ok' : 'no';
      el.textContent = seen ? `✓ ${Math.round(val * 100)}%` : '–';
    }
    const pct = Math.round(r.confidence * 100);
    $('#conf', root).textContent = `${pct}%`;
    $('#bar', root).style.width = `${pct}%`;
    good = r.confidence >= 0.3 ? good + 1 : 0;
    const ready = good >= 3;
    ($('#ready', root) as HTMLButtonElement).disabled = !ready;
    $('#status', root).textContent = r.brightness < 0.15 ? '🌙 Too dark: find more light' : ready ? '✅ Sky detected' : '🔍 Scanning your sky…';
  }, 160);
  S.cleanup.push(() => clearInterval(timer));
  $('#ready', root).addEventListener('click', () => (sfx.click(), go()));
  $('#back', root).addEventListener('click', () => home());
  $('#flat', root).addEventListener('click', () => {
    S.mode = '2d';
    stopCamera();
    go();
  });
}

function kiteScreen(back: () => void, then?: () => void) {
  let idx = Math.max(0, KITES.findIndex((k) => k.id === S.save.selectedKite));
  const keep = !!then;
  show(
    `${header(then ? 'Choose Your Kite' : 'Kites')}
    <div class="row between" style="margin-bottom:8px"><span class="pill">🪙 ${S.save.coins}</span><span class="muted small">Earn coins by flying</span></div>
    <div class="kite-stage"><button class="arrow" id="prev">‹</button><img id="big" alt="" /><button class="arrow" id="next">›</button></div>
    <h2 class="center" id="kname"></h2>
    <div class="card stack" id="stats" style="margin:12px 0"></div>
    <div class="kite-thumbs" id="thumbs"></div>
    <h3 class="sheet-sub" style="margin-top:14px">Fighting style</h3>
    ${stylePickerHtml()}
    <div style="margin-top:16px"><button class="btn block" id="act"></button></div>`,
    { keepCamera: keep },
  );
  onBack(back);
  bindStylePicker(app);
  const render = () => {
    const k = KITES[idx];
    const owned = S.save.unlockedKites.includes(k.id);
    ($('#big') as HTMLImageElement).src = kiteImg(k.id, 180);
    $('#kname').textContent = k.name;
    const bar = (label: string, v: number) => `<div class="stat"><span>${label}</span><div class="meter gold"><i style="width:${Math.round(v * 100)}%"></i></div></div>`;
    $('#stats').innerHTML = bar('Agility', k.agility) + bar('Lift', k.lift) + bar('Stability', k.stability) + bar('String', k.stringControl);
    $('#thumbs').innerHTML = KITES.map(
      (t, i) => `<button data-i="${i}" class="${i === idx ? 'on' : ''}"><img src="${kiteImg(t.id, 60)}" alt="${t.name}" />${S.save.unlockedKites.includes(t.id) ? '' : '<span class="lock">🔒</span>'}</button>`,
    ).join('');
    $$('#thumbs button').forEach((b) => b.addEventListener('click', () => ((idx = Number(b.dataset.i)), render())));
    const act = $('#act') as HTMLButtonElement;
    if (owned) act.textContent = then ? 'Select & Play ▶' : S.save.selectedKite === k.id ? 'Selected ✓' : 'Select';
    else act.textContent = `Unlock for 🪙 ${k.price}`;
    act.disabled = !owned && S.save.coins < k.price;
  };
  $('#prev').addEventListener('click', () => ((idx = (idx + KITES.length - 1) % KITES.length), render()));
  $('#next').addEventListener('click', () => ((idx = (idx + 1) % KITES.length), render()));
  $('#act').addEventListener('click', () => {
    const k = KITES[idx];
    if (!S.save.unlockedKites.includes(k.id)) {
      if (S.save.coins < k.price) return;
      S.save.coins -= k.price;
      S.save.unlockedKites.push(k.id);
      sfx.star();
      toast(`${k.name} unlocked!`);
    }
    S.save.selectedKite = k.id;
    persist();
    sfx.click();
    if (then) then();
    else render();
  });
  render();
}

// ---------------------------------------------------------------- gameplay

async function ensureHand(): Promise<{ hand: HandTracker | null; video: HTMLVideoElement | null; mirror: boolean }> {
  if (!S.save.settings.handTracking) return { hand: null, video: null, mirror: false };
  try {
    toast('Loading fingertip tracking…', 4000);
    if (!S.hand) S.hand = await HandTracker.create();
    if (S.mode === 'ar' && S.video) return { hand: S.hand, video: S.video, mirror: false };
    if (!S.handVideo) {
      S.handStream = await openCamera('user');
      S.handVideo = await attachVideo(S.handStream);
    }
    toast('Show your index finger to the front camera ☝️', 3000);
    return { hand: S.hand, video: S.handVideo, mirror: true };
  } catch (e) {
    console.warn(e);
    toast('Fingertip tracking unavailable: using touch controls', 3000);
    return { hand: null, video: null, mirror: false };
  }
}

interface PlayOpts {
  bot?: BotDef | null;
  zone?: Zone;
  checkedIn?: boolean;
  round?: number;
  arena?: Place;
  botKite?: KiteDef;
  /** Friend Battle against a real player. */
  friend?: { seed: number };
  /** First-run tutorial step. */
  tutorial?: 'fly' | 'cut';
  /** Quick Battle vs AI from the map. */
  quick?: boolean;
  /** Coach tips shown one after another during play. */
  tips?: string[];
  /** Opponent's fighting style (a friend's, or picked for an AI rival). */
  botStyle?: Style;
}

async function play(L: LevelDef, opts: PlayOpts = {}) {
  const isDuel = L.kind === 'duel' || L.kind === 'tournament';
  const kite = kiteDefFor(S.save.selectedKite);
  const root = show(
    `<div class="game">
      <canvas class="main"></canvas>
      <div class="hud${isDuel ? ' duel' : ''}">
        <div class="top strip" id="strip">
          <div class="pill t-timer" id="timer">⏱ 0:00</div>
          ${isDuel ? `<div class="vsbar">
            <div class="vs-side"><b>You</b><div class="meter"><i id="php" style="width:100%"></i></div><span id="phpn">0%</span><em class="vs-cond" id="pcond">🟢</em></div>
            <div class="vs-mid">VS</div>
            <div class="vs-side r"><em class="vs-cond r" id="bcond">🟢</em><span id="bhpn">0%</span><div class="meter red"><i id="bhp" style="width:100%"></i></div><b>${esc(opts.bot?.name ?? 'Rival')}</b></div>
          </div>` : `<div class="goal"><b>🪙 <span id="goaltxt">0 / ${L.goalCoins}</span></b><div class="meter gold"><i id="goalbar"></i></div></div>`}
          ${isDuel ? '' : '<div class="pill t-score">⭐ <span id="score">0</span></div>'}
          <button class="round sm t-pause" id="pause" aria-label="Pause">❚❚</button>
          <div class="brk"></div>
          <div class="chips">
            <div class="chip" id="wind">🌬️ 0</div>
            ${S.mode === 'ar' ? '<div class="chip" id="scene">🔍 Scanning…</div>' : ''}
            ${opts.zone ? `<div class="chip">📍 ${esc(opts.zone.name)}</div>` : ''}
            <div class="chip fuel" id="fuelpill" title="Air fuel"><span>💨</span><div class="meter sky"><i id="fuel" style="width:100%"></i></div></div>
            <div class="chip tension" id="tenspill" title="String tension"><span>🧵 <em id="tenstxt">OK</em></span><div class="tmeter"><i class="z-slack"></i><i class="z-ok"></i><i class="z-tight"></i><b id="tensneedle"></b></div></div>
          </div>
        </div>
        <div class="windfx hidden" id="windfx"></div>
        <div class="hint" id="hint">👆 ${esc(L.hint)}</div>
        ${padHtml(isDuel, L.powerUps)}
        <div class="banner hidden" id="banner"></div>
        <div class="countdown" id="count">3</div>
      </div>
    </div>`,
    { raw: true, keepCamera: true },
  );
  if (S.mode === '2d') stopCamera();
  keepVideoAlive(root);
  const canvas = $('canvas.main', root) as HTMLCanvasElement;
  const handInfo = await ensureHand();
  if (handInfo.video && handInfo.mirror) {
    handInfo.video.className = 'hand-cam';
    $('.hud', root).appendChild(handInfo.video);
    void handInfo.video.play();
  }
  if (!app.contains(canvas)) return; // user left while loading

  const startPowers = isDuel ? { shield: 1, speed: 1, magnet: 1 } : {};
  let net: NetLink | undefined;
  if (opts.friend) {
    if (!FB) return friendBattle();
    const room = FB.room;
    const queue: NetMsg[] = [];
    S.cleanup.push(room.on((m) => queue.push(m)));
    net = { role: room.role, send: (m) => room.send(m), drain: () => queue.splice(0), isAlive: () => room.alive(5000) };
  }
  const game = new Game(canvas, {
    level: L,
    mode: S.mode === 'ar' && S.video ? 'ar' : '2d',
    kite,
    bot: opts.bot ?? null,
    botKite: opts.botKite,
    seed: opts.friend?.seed ?? (Date.now() ^ (L.id * 7919)) >>> 0,
    settings: S.save.settings,
    video: S.mode === 'ar' ? S.video : null,
    handVideo: handInfo.video,
    handMirror: handInfo.mirror,
    hand: handInfo.hand,
    goalCoins: L.goalCoins,
    duration: L.duration,
    startPowers,
    net,
    style: S.save.style,
    avatar: S.save.avatar,
    playerName: S.save.name,
    botStyle: opts.botStyle ?? (opts.bot ? aiStyle(opts.bot) : undefined),
    sky360: opts.friend ? !!FB?.sky360 : opts.tutorial ? false : S.save.settings.sky360,
    rules: opts.friend ? (FB?.rules ?? 'durability') : opts.tutorial ? 'durability' : S.save.settings.battleRules,
  });
  S.game = game;
  (window as unknown as { __game: Game }).__game = game;

  const hintEl = $('#hint', root);
  if (opts.tips?.length) {
    // Coach tips: show each one in turn, then keep the last one up.
    let i = 0;
    hintEl.textContent = opts.tips[0];
    const tipTimer = window.setInterval(() => {
      if (i < opts.tips!.length - 1) hintEl.textContent = opts.tips![++i];
    }, 6000);
    S.cleanup.push(() => clearInterval(tipTimer));
  } else {
    const hintTimer = window.setTimeout(() => (hintEl.style.opacity = '0'), 7000);
    S.cleanup.push(() => clearTimeout(hintTimer));
  }

  game.onToast = (m) => toast(m, 1500);
  game.onHud = (h: Hud) => updateHud(root, h, L, isDuel);
  // Tell the game where the status bar and the buttons are, so the flyers stand in
  // the corners clear of the buttons and kites stay below the status bar.
  const layoutStage = () => {
    const cv = canvas.getBoundingClientRect();
    const strip = root.querySelector('#strip')?.getBoundingClientRect();
    if (!cv.width || !strip) return;
    const hudEl = root.querySelector<HTMLElement>('.hud');
    hudEl?.style.setProperty('--band', `${Math.round(strip.bottom - cv.top)}px`);
    const W = cv.width;
    const H = cv.height;
    const portrait = H > W;
    const rects = [...root.querySelectorAll<HTMLElement>('.pad .tb')].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
    // About half a flyer's width, so they stand fully on screen.
    const half = H * (portrait ? 0.052 : 0.072) * 0.8;
    let floor = 0;
    let left = half + 4;
    let right = W - half - 4;
    if (portrait) {
      // Tall screen: the buttons fill the bottom corners, so the flyers stand on
      // rooftops just above them.
      const col = half * 2.4;
      for (const r of rects) if (r.left - cv.left < col || r.right - cv.left > W - col) floor = Math.max(floor, cv.bottom - r.top + 6);
      floor = Math.min(floor, H * 0.42);
    } else {
      // Wide screen: the flyers stand on the ground, just inside the two button clusters.
      const tall = H * 0.3;
      let l = 0;
      let rr = W;
      for (const r of rects) {
        if (r.bottom - cv.top < H - tall) continue;
        if ((r.left + r.right) / 2 - cv.left < W / 2) l = Math.max(l, r.right - cv.left);
        else rr = Math.min(rr, r.left - cv.left);
      }
      left = Math.max(left, l + half);
      right = Math.min(right, rr - half);
      if (right - left < W * 0.3) [left, right] = [W * 0.2, W * 0.8];
    }
    game.setStage({ top: strip.bottom - cv.top, floor, left, right });
  };
  let stageTimer = 0;
  const relayout = () => {
    clearTimeout(stageTimer);
    stageTimer = window.setTimeout(layoutStage, 220);
  };
  requestAnimationFrame(() => requestAnimationFrame(layoutStage));
  window.addEventListener('resize', relayout);
  window.addEventListener('orientationchange', relayout);
  S.cleanup.push(() => {
    clearTimeout(stageTimer);
    window.removeEventListener('resize', relayout);
    window.removeEventListener('orientationchange', relayout);
  });
  game.onEnd = (r) => {
    if (opts.friend) return friendResult(r);
    if (opts.tutorial) return tutorialAfter(opts.tutorial, r);
    if (opts.quick) return r.reason === 'quit' ? home() : results(L, r, opts);
    if (r.reason === 'quit') return opts.arena ? home() : campaign();
    if (opts.arena) return arenaResult(opts.arena, r, opts.bot!);
    if (L.kind === 'tournament') return tournamentAfter(L, r, opts.bot!);
    results(L, r, opts);
  };

  const power = root.querySelector<HTMLElement>('#power');
  const firePower = () => power && game.usePower(power.dataset.p as PowerType);
  game.onPowerKey = firePower;
  bindPad(root, game, firePower);
  bindTilt(game);
  $('#pause', root).addEventListener('click', () => pauseMenu(root, game, L, opts));
  game.start();
}

/**
 * Real-kite controls, the same as the Kite Simulator: hold the left or right side
 * of the sky to turn the kite's nose, PULL (khench) and RELEASE (dheel) in the
 * bottom corners, the reel (charkhi) in the middle, run buttons above PULL and
 * Shield / Astra above RELEASE.
 */
function padHtml(isDuel: boolean, powers: boolean) {
  const st = S.save.settings;
  return `<section class="pad rk" style="--bs:${st.padSize};--op:${st.padOpacity}">
    <div class="rk-steer" aria-hidden="true"><span class="l"><i class="tri l"></i></span><span class="r"><i class="tri r"></i></span></div>
    <button class="btn rk-launch" data-act="launch" id="launchb" hidden aria-label="Launch: your helper lets go and the wind takes the kite up">🪁 LAUNCH</button>
    <button class="tb rk-pull" data-act="pull" aria-label="Pull: reel in hard (khench). Tap for a tug."><span class="ico">⬇</span><b>PULL</b></button>
    <button class="tb rk-rel" data-act="dheel" aria-label="Release: let the line out (dheel)"><span class="ico">⬆</span><b>RELEASE</b></button>
    <div class="tb rk-reel" data-reel aria-label="Reel: hold the left half to wind line in, the right half to let it out, or spin it"><i></i><b class="ri">−</b><span>REEL</span><b class="ro">+</b><em id="linem">35 m</em></div>
    <button class="tb rk-run l" data-act="runL" aria-label="Run left"><i class="tri l"></i><span class="ico">🏃</span></button>
    <button class="tb rk-run r" data-act="runR" aria-label="Run right"><i class="tri r"></i><span class="ico">🏃</span></button>
    ${powers ? `<button class="tb power-tb rk-power" data-act="power" id="power" data-p="shield"><b>🛡️</b><em>Shield</em><span>x0</span></button>` : ''}
    ${isDuel ? `<button class="tb rk-astra" data-act="astra" id="astra"><span class="ico">🔥</span><b>Astra</b></button>` : ''}
  </section>`;
}

/**
 * Tilt the phone to steer, as in the simulator (Settings: Tilt the Phone to
 * Steer): lean it like a steering wheel, right edge down turns the kite right.
 */
function bindTilt(game: Game) {
  const onO = (e: DeviceOrientationEvent) => {
    if (!simPrefs().gyro || (e.alpha === null && e.beta === null)) return game.setTilt(0);
    const B = deviceBasis(e.alpha ?? 0, e.beta ?? 0, e.gamma ?? 0, screenAngle());
    const roll = (Math.asin(Math.max(-1, Math.min(1, B.right.z))) * 180) / Math.PI;
    game.setTilt(Math.max(-1, Math.min(1, -roll / 25)));
  };
  window.addEventListener('deviceorientation', onO);
  S.cleanup.push(() => window.removeEventListener('deviceorientation', onO));
}

/**
 * Touch, pen and mouse for the pad. Each finger is tracked on its own, so you can
 * steer, pull and run at once. A finger whose release the browser never reported
 * is let go on the next touch event.
 */
function bindPad(root: HTMLElement, game: Game, firePower: () => void) {
  const pad = root.querySelector<HTMLElement>('.pad');
  if (!pad) return;
  const zone = pad.querySelector<HTMLElement>('.rk-steer')!;
  const reel = pad.querySelector<HTMLElement>('[data-reel]')!;
  const reelDisc = reel.querySelector<HTMLElement>('i')!;
  type Finger = { kind: 'steer' | 'btn' | 'reel'; act?: string; side?: number; t0: number; a?: number; at?: number; spun?: number };
  const fingers = new Map<string | number, Finger>();
  const vib = () => S.save.settings.vibration && navigator.vibrate?.(8);
  let reelRate = 0;
  let reelT = 0;
  const tap = (act: string) => {
    if (act === 'launch') game.launch();
    else if (act === 'astra') game.useAstra();
    else if (act === 'power') firePower();
  };
  const refresh = () => {
    const held = new Set<string>();
    let turn = 0;
    for (const f of fingers.values()) {
      if (f.kind === 'btn' && f.act) held.add(f.act);
      if (f.kind === 'steer') turn += f.side!;
    }
    game.setTurn(Math.max(-1, Math.min(1, turn)));
    game.hold('pull', held.has('pull'));
    game.hold('dheel', held.has('dheel'));
    game.hold('runL', held.has('runL'));
    game.hold('runR', held.has('runR'));
    pad.querySelectorAll<HTMLElement>('[data-act]').forEach((b) => b.classList.toggle('down', held.has(b.dataset.act!)));
    zone.dataset.turn = turn < 0 ? 'l' : turn > 0 ? 'r' : '';
  };
  const reelAngle = (x: number, y: number) => {
    const r = reel.getBoundingClientRect();
    return Math.atan2(y - (r.top + r.height / 2), x - (r.left + r.width / 2));
  };
  const start = (id: string | number, el: Element | null, x: number, y: number): boolean => {
    const b = el?.closest<HTMLElement>('[data-act]');
    if (b && pad.contains(b)) {
      fingers.set(id, { kind: 'btn', act: b.dataset.act!, t0: performance.now() });
      vib();
      tap(b.dataset.act!);
      return true;
    }
    if (el && reel.contains(el)) {
      // Hold the left half (−) to wind in, the right half (+) to let line out.
      const r = reel.getBoundingClientRect();
      const side = x < r.left + r.width / 2 ? 1 : -1;
      fingers.set(id, { kind: 'reel', side, t0: performance.now(), a: reelAngle(x, y), at: performance.now(), spun: 0 });
      holdReel(side);
      vib();
      return true;
    }
    if (el && zone.contains(el)) {
      const r = zone.getBoundingClientRect();
      fingers.set(id, { kind: 'steer', side: x < r.left + r.width / 2 ? -1 : 1, t0: performance.now() });
      return true;
    }
    return false;
  };
  const move = (id: string | number, x: number, y: number) => {
    const f = fingers.get(id);
    if (f?.kind !== 'reel') return;
    const a = reelAngle(x, y);
    let d = a - f.a!;
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    const now = performance.now();
    const dt = Math.max(8, now - f.at!) / 1000;
    f.a = a;
    f.at = now;
    f.spun! += Math.abs(d);
    // Holding still keeps the hold going; spinning takes over once it turns.
    if (f.spun! < 0.6) return;
    reel.classList.remove('in', 'out');
    // Clockwise winds in. One turn in ~0.7 s is full speed.
    reelRate = Math.max(-1, Math.min(1, d / dt / ((2 * Math.PI) / 0.7)));
    reelT = now;
    game.setReel(reelRate);
    reelDisc.style.transform = `rotate(${(a * 180) / Math.PI}deg)`;
  };
  const release = (id: string | number) => {
    const f = fingers.get(id);
    if (!f) return;
    fingers.delete(id);
    // A quick tap on PULL is a tug: a sharp jerk that lifts the kite.
    if (f.kind === 'btn' && f.act === 'pull' && performance.now() - f.t0 < 200) game.jump();
    if (f.kind === 'reel') {
      reelRate = 0;
      reelHeld = 0;
      reel.classList.remove('in', 'out');
      game.setReel(0);
    }
  };
  function holdReel(side: number) {
    reelHeld = side;
    reelRate = side * 0.85;
    reelT = performance.now();
    reel.classList.toggle('in', side > 0);
    reel.classList.toggle('out', side < 0);
    game.setReel(reelRate);
  }
  // The reel only turns while the finger keeps spinning it.
  let reelHeld = 0;
  let spinA = 0;
  const reelTimer = window.setInterval(() => {
    if (reelHeld && ![...fingers.values()].some((f) => f.kind === 'reel' && f.spun! >= 0.6)) {
      // A held reel turns on its own: spin the disc to show it.
      spinA += reelHeld * 0.5;
      reelDisc.style.transform = `rotate(${spinA}rad)`;
      reelT = performance.now();
      return;
    }
    if (reelRate && performance.now() - reelT > 140) {
      reelRate = 0;
      game.setReel(0);
    }
  }, 60);
  const all = () => {
    for (const id of [...fingers.keys()]) release(id);
    refresh();
  };
  const ac = new AbortController();
  const o = { passive: false, signal: ac.signal } as AddEventListenerOptions;
  if ('ontouchstart' in window) {
    const reconcile = (e: TouchEvent) => {
      const live = new Set([...e.touches].map((t) => t.identifier));
      for (const id of [...fingers.keys()]) if (!live.has(id as number)) release(id);
    };
    pad.addEventListener('touchstart', (e) => {
      let hit = false;
      for (const t of e.changedTouches) {
        const el = t.target instanceof Element ? t.target : null;
        if (start(t.identifier, el, t.clientX, t.clientY)) hit = true;
      }
      if (hit) e.preventDefault();
      reconcile(e);
      refresh();
    }, o);
    document.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) move(t.identifier, t.clientX, t.clientY);
      if (fingers.size) e.preventDefault();
    }, o);
    const end = (e: TouchEvent) => {
      for (const t of e.changedTouches) release(t.identifier);
      reconcile(e);
      refresh();
    };
    document.addEventListener('touchend', end, { ...o, capture: true });
    document.addEventListener('touchcancel', end, { ...o, capture: true });
  } else {
    pad.addEventListener('pointerdown', (e) => {
      const el = e.target instanceof Element ? e.target : null;
      if (!start('p' + e.pointerId, el, e.clientX, e.clientY)) return;
      e.preventDefault();
      (el as HTMLElement).setPointerCapture?.(e.pointerId);
      refresh();
    }, o);
    pad.addEventListener('pointermove', (e) => move('p' + e.pointerId, e.clientX, e.clientY), o);
    const pend = (e: PointerEvent) => {
      release('p' + e.pointerId);
      refresh();
    };
    pad.addEventListener('pointerup', pend, o);
    pad.addEventListener('pointercancel', pend, o);
    pad.addEventListener('lostpointercapture', pend, o);
  }
  window.addEventListener('blur', all, { signal: ac.signal });
  document.addEventListener('visibilitychange', () => document.hidden && all(), { signal: ac.signal });
  S.cleanup.push(() => {
    ac.abort();
    clearInterval(reelTimer);
  });
}

function fmtTime(s: number) {
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}

const POWER_INFO: Record<PowerType, { icon: string; name: string }> = {
  shield: { icon: '🛡️', name: 'Shield' },
  speed: { icon: '⚡', name: 'Speed' },
  magnet: { icon: '🧲', name: 'Magnet' },
};

/** One power button: it offers whichever power-up helps most right now. */
function pickPower(h: Hud, isDuel: boolean): PowerType {
  const live = (Object.keys(h.active) as PowerType[]).find((p) => h.active[p] > 0);
  if (live) return live;
  const order: PowerType[] = isDuel ? (h.crossing ? ['shield', 'speed', 'magnet'] : ['speed', 'shield', 'magnet']) : ['magnet', 'speed', 'shield'];
  return order.find((p) => h.powers[p] > 0) ?? order[0];
}

/** Status bits turn see-through while a kite flies behind them, so you never lose sight of it. */
function seeThrough(root: HTMLElement, h: Hud) {
  const cv = root.querySelector('canvas.main')?.getBoundingClientRect();
  if (!cv || !h.kites?.length) return;
  const pad = 28;
  root.querySelectorAll<HTMLElement>('.strip > .pill, .strip > .vsbar, .strip > .goal, .chips > *, #windfx, #banner, #hint').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    const hit = h.kites.some((k) => cv.left + k.x > r.left - pad && cv.left + k.x < r.right + pad && cv.top + k.y > r.top - pad && cv.top + k.y < r.bottom + pad);
    if (el.classList.contains('thru') !== hit) el.classList.toggle('thru', hit);
  });
}

const lineHud = { m: 0, t: 0, dir: 0 };
function updateHud(root: HTMLElement, h: Hud, L: LevelDef, isDuel = false) {
  seeThrough(root, h);
  const lb = root.querySelector<HTMLElement>('#launchb');
  if (lb && lb.hidden === h.canLaunch) lb.hidden = !h.canLaunch;
  const set = (id: string, txt: string) => {
    const el = root.querySelector('#' + id);
    if (el && el.textContent !== txt) el.textContent = txt;
  };
  set('score', String(h.score));
  set('timer', `⏱ ${fmtTime(h.timeLeft)}`);
  const arrow = h.wind.x > 0.05 ? '→' : h.wind.x < -0.05 ? '←' : '·';
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  set('wind', `🌬️ ${arrow} ${h.wind.kmh}${h.sky360 ? ` · 🧭 ${dirs[Math.round(h.heading / 45) % 8]}` : ' km/h'}${h.running ? ' 🏃' : ''}${isDuel && h.windEdge ? ' · 💪 upwind' : ''}`);
  const goal = root.querySelector('#goalbar') as HTMLElement | null;
  if (goal) {
    goal.style.width = `${Math.min(100, (h.coins / Math.max(1, h.goal)) * 100)}%`;
    set('goaltxt', L.goalCoins >= 9999 ? `${h.coins}` : `${h.coins} / ${h.goal}`);
  }
  const fu = root.querySelector('#fuel') as HTMLElement | null;
  if (fu) fu.style.width = `${Math.round(h.fuel * 100)}%`;
  root.querySelector('#fuelpill')?.classList.toggle('low', h.fuel < 0.2);
  const astra = root.querySelector<HTMLElement>('#astra');
  if (astra) {
    astra.style.setProperty('--fill', `${Math.round((h.astraOn > 0 ? h.astraOn / 5 : h.astra) * 100)}%`);
    astra.classList.toggle('ready', h.astra >= 1 && h.astraOn <= 0);
    astra.classList.toggle('on', h.astraOn > 0);
  }
  root.querySelector('[data-act="dheel"]')?.classList.toggle('on', h.slack);
  // Line out, with ▲ / ▼ while it runs out or comes in, and a charkhi tick in
  // the hand every 5 m.
  const lm = h.lineM;
  const dir = lm > lineHud.m ? 1 : lm < lineHud.m ? -1 : 0;
  if (dir) lineHud.t = performance.now();
  if (dir) lineHud.dir = dir;
  const moving = performance.now() - lineHud.t < 350 ? lineHud.dir : 0;
  if (Math.floor(lm / 5) !== Math.floor(lineHud.m / 5) && lineHud.m > 0) S.save.settings.vibration && navigator.vibrate?.(6);
  lineHud.m = lm;
  set('linem', `🧵 ${lm} m${moving > 0 ? ' ▲' : moving < 0 ? ' ▼' : ''}`);
  root.querySelector('#linem')?.classList.toggle('out', moving > 0);
  root.querySelector('#linem')?.classList.toggle('in', moving < 0);
  root.querySelector('[data-act="dive"]')?.classList.toggle('cool', h.diveCooldown > 0);
  root.querySelector('[data-act="pull"]')?.classList.toggle('empty', h.fuel <= 0);
  const php = root.querySelector('#php') as HTMLElement | null;
  if (php) php.style.width = `${100 - h.myDamage}%`;
  const bhp = root.querySelector('#bhp') as HTMLElement | null;
  if (bhp) bhp.style.width = `${100 - h.foeDamage}%`;
  set('phpn', `${Math.round(h.myDamage)}%`);
  set('bhpn', `${Math.round(h.foeDamage)}%`);
  const cond = (id: string, c: keyof typeof CONDITIONS) => {
    set(id, CONDITIONS[c].icon);
    const el = root.querySelector('#' + id);
    el?.setAttribute('data-c', c);
    el?.setAttribute('title', CONDITIONS[c].label);
  };
  cond('pcond', h.myCondition);
  cond('bcond', h.foeCondition);
  root.querySelector('.vsbar')?.classList.toggle('crit', h.myCondition === 'critical');
  // String tension meter.
  const needle = root.querySelector<HTMLElement>('#tensneedle');
  if (needle) needle.style.left = `${Math.round(Math.max(0, Math.min(1, h.tension2)) * 100)}%`;
  set('tenstxt', h.tensionZone === 'slack' ? 'Slack' : h.tensionZone === 'tight' ? 'Tight!' : 'OK');
  const tp = root.querySelector('#tenspill');
  if (tp && tp.getAttribute('data-z') !== h.tensionZone) tp.setAttribute('data-z', h.tensionZone);
  // Wind strategy cues: gusts, rough air near buildings, upwind advantage.
  const gustArrow = h.gustSoon < 0 ? '⬅️' : h.gustSoon > 0 ? '➡️' : '';
  const wfx = h.gustNow ? '💨 GUST! Hold steady' : h.gustSoon ? `${gustArrow} Gust coming` : h.rough > 0.25 ? '🌀 Rough air: climb away from buildings' : '';
  set('windfx', wfx);
  root.querySelector('#windfx')?.classList.toggle('hidden', !wfx);
  root.querySelector('#windfx')?.classList.toggle('warn', h.gustNow || !!h.gustSoon || h.rough > 0.25);
  const pb = root.querySelector<HTMLButtonElement>('#power');
  if (pb) {
    const p = pickPower(h, isDuel);
    if (pb.dataset.p !== p) {
      pb.dataset.p = p;
      pb.querySelector('b')!.textContent = POWER_INFO[p].icon;
      pb.querySelector('em')!.textContent = POWER_INFO[p].name;
    }
    const txt = h.active[p] > 0 ? `${Math.ceil(h.active[p])}s` : `x${h.powers[p]}`;
    const span = pb.querySelector('span')!;
    if (span.textContent !== txt) span.textContent = txt;
    pb.classList.toggle('active', h.active[p] > 0);
    pb.disabled = h.powers[p] <= 0 && h.active[p] <= 0;
  }
  const banner = root.querySelector('#banner') as HTMLElement | null;
  if (banner) {
    let txt = '';
    let mood = '';
    // Kites fight 60–90 m out: until both are up there, the strings can't fight.
    if (h.toFight > 0) txt = `🧵 Line ${h.lineM} m · let it climb to 60 m to fight`;
    else if (h.toFight < 0) txt = '🧵 Rival still climbing to 60 m…';
    else if (h.cleanCut && h.opening > 0) [txt, mood] = ['✂️ OPENING! PULL NOW to cut!', 'win'];
    else if (h.incoming) [txt, mood] = ['⚠️ Attack incoming! Turn the nose hard to dodge', 'lose'];
    else if (h.cleanCut) [txt, mood] = ['✂️ Rival is critical: PULL to cut!', 'win'];
    else if (h.overext) [txt, mood] = ['😵 Over-extended! Recover…', 'lose'];
    else if (h.crossing) {
      mood = h.sawEdge > 0.12 ? 'win' : h.sawEdge < -0.12 ? 'lose' : '';
      txt =
        h.tensionZone === 'slack' ? '🧵 String too slack: PULL to saw' : h.tensionZone === 'tight' && mood !== 'win' ? '🧵 Too tight! Ease off: RELEASE' :
        mood === 'win' ? "🪚 You're winning the saw!" : mood === 'lose' ? '⚠️ Losing the saw! Hold RELEASE or turn away' : '🪚 Strings crossed: PULL to strike';
    }
    if (banner.textContent !== txt) banner.textContent = txt;
    // One message at a time: the round-start tip steps aside for combat calls.
    root.querySelector('#hint')?.classList.toggle('behind', !!txt);
    const cls = `banner ${mood}${txt ? '' : ' hidden'}`;
    if (banner.className !== cls) banner.className = cls;
  }
  const cut = root.querySelector('#cut');
  cut?.classList.toggle('hot', h.cleanCut);
  cut?.classList.toggle('idle', !h.crossing);
  const count = root.querySelector('#count') as HTMLElement;
  if (h.countdown > 0) {
    count.textContent = h.countdown > 0.4 ? String(Math.ceil(h.countdown - 0.4)) : 'Fly!';
    count.classList.remove('hidden');
  } else count.classList.add('hidden');
  if (h.scene) {
    const pct = Math.round(h.scene.confidence * 100);
    set('scene', h.lowSky ? '⚠️ Point at open sky' : h.scene.brightness < 0.15 ? '🌙 Low light' : `✅ Sky ${pct}%`);
  }
}

function pauseMenu(root: HTMLElement, game: Game, L: LevelDef, opts: PlayOpts) {
  game.setPaused(true);
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="card stack center">
      <h2>Paused</h2>
      <p class="muted small">Take a break. Look around and stay safe.</p>
      <button class="btn block" id="resume">▶ Resume</button>
      <button class="btn ghost block" data-help="${L.kind === 'duel' || L.kind === 'tournament' ? 'battle' : 'fly'}">❓ How to play</button>
      <button class="btn ghost block" id="settings">⚙️ Settings</button>
      <button class="btn ghost block" id="rotate">${window.innerWidth > window.innerHeight ? '📱 Play vertically' : '📲 Play horizontally'}</button>
      ${opts.friend ? '<p class="small" style="color:var(--gold)">Friend Battle keeps going while this is open!</p>' : `<button class="btn ghost block" id="restart">↻ Restart</button>
      ${S.mode === 'ar' ? '<button class="btn ghost block" id="to2d">🌤️ Switch to 2D</button>' : ''}`}
      <button class="btn ghost block" id="quit">${opts.friend ? '🏳️ Give Up' : '🏠 Quit to Home'}</button>
    </div>`;
  $('.hud', root).appendChild(ov);
  ov.querySelector('#resume')!.addEventListener('click', () => (ov.remove(), game.setPaused(false)));
  ov.querySelector('#settings')!.addEventListener('click', () => {
    sfx.click();
    settingsOverlay($('.hud', root), () => undefined);
  });
  ov.querySelector('#rotate')?.addEventListener('click', () => {
    sfx.click();
    setScreenMode(window.innerWidth > window.innerHeight ? 'portrait' : 'landscape');
    ov.remove();
    game.setPaused(false);
  });
  ov.querySelector('#restart')?.addEventListener('click', () => play(L, opts));
  ov.querySelector('#to2d')?.addEventListener('click', () => {
    S.mode = '2d';
    stopCamera();
    play(L, opts);
  });
  ov.querySelector('#quit')!.addEventListener('click', () => game.quit());
}

// ---------------------------------------------------------------- rewards & results

const BADGES: { id: string; icon: string; name: string }[] = [
  { id: 'first-flight', icon: '🪁', name: 'First Flight' },
  { id: 'coin-100', icon: '🪙', name: '100 Coins' },
  { id: 'first-cut', icon: '✂️', name: 'First Cut' },
  { id: 'wind-rider', icon: '🌬️', name: 'Wind Rider' },
  { id: 'explorer', icon: '🗺️', name: 'City Explorer' },
  { id: 'champion', icon: '🏆', name: 'Champion' },
  { id: 'gem-hunter', icon: '💎', name: 'Gem Hunter' },
  { id: 'collector', icon: '🎨', name: 'Kite Collector' },
];

function award(L: LevelDef, r: GameResult, extra: { zone?: Zone; checkedIn?: boolean; final?: boolean } = {}) {
  const s = S.save;
  const firstWin = r.won && !(s.levelStars[L.id] > 0);
  let coins = r.coins;
  const levelDone = r.won && (L.kind !== 'tournament' || extra.final);
  if (levelDone) coins += firstWin ? L.reward : Math.round(L.reward / 4);
  if (extra.zone && r.won) coins += extra.zone.reward * (extra.checkedIn ? 2 : 1);
  const xp = Math.round(r.score / 10) + (r.won ? 25 : 5);
  s.coins += coins;
  s.gems += r.gems + (r.won && L.kind === 'tournament' && extra.final ? 50 : 0);
  s.xp += xp;
  s.games++;
  if (r.won) s.wins++;
  s.totalScore += r.score;
  s.bestScore = Math.max(s.bestScore, r.score);
  let stars = 0;
  if (L.id > 0 && L.kind !== 'gps' && L.kind !== 'tournament') {
    stars = starsFor(L.kind, r.won, r.coins, L.goalCoins, r.timeLeft, r.duration);
    s.levelStars[L.id] = Math.max(s.levelStars[L.id] ?? 0, stars);
  }
  const newBadges: string[] = [];
  const give = (id: string, cond: boolean) => {
    if (cond && !s.badges.includes(id)) {
      s.badges.push(id);
      newBadges.push(id);
    }
  };
  give('first-flight', true);
  give('coin-100', s.coins >= 100);
  give('first-cut', r.reason === 'cut');
  give('wind-rider', L.id === 2 && r.won);
  give('gem-hunter', s.gems >= 10);
  give('collector', s.unlockedKites.length >= 3);
  if (r.reason !== 'quit') reportScore(r.score, L.id > 0 ? 'story' : 'solo', r.won);
  s.history.unshift({ date: new Date().toISOString(), level: L.id, score: r.score, won: r.won, mode: S.mode });
  s.history = s.history.slice(0, 30);
  persist();
  return { coins, xp, stars, gems: r.gems, newBadges };
}

function results(L: LevelDef, r: GameResult, opts: PlayOpts) {
  const a = award(L, r, { zone: opts.zone, checkedIn: opts.checkedIn });
  if (opts.zone && r.won && !S.save.zonesDone.includes(opts.zone.id)) {
    S.save.zonesDone.push(opts.zone.id);
    if (S.save.zonesDone.length >= 3) {
      S.save.levelStars[4] = Math.max(S.save.levelStars[4] ?? 0, 3);
      if (!S.save.badges.includes('explorer')) S.save.badges.push('explorer');
    } else S.save.levelStars[4] = S.save.levelStars[4] ?? 0;
    persist();
  }
  const title = r.won ? (r.reason === 'cut' ? 'Kite Cut!' : 'Victory!') : r.reason === 'was-cut' ? 'String Cut!' : "Time's Up!";
  const nextL = LEVELS.find((x) => x.id === L.id + 1);
  show(`
    <div class="stack center" style="padding-top:3vh">
      <div class="trophy">${r.won ? '🏆' : '🪁'}</div>
      <div class="victory">${title}</div>
      <div class="muted">${esc(L.title)}${opts.zone ? ` · ${esc(opts.zone.name)}` : ''}</div>
      ${a.stars ? `<div style="font-size:34px;color:var(--gold)">${'★'.repeat(a.stars)}${'☆'.repeat(3 - a.stars)}</div>` : ''}
      <div class="card"><div class="muted small">Your Score</div><div style="font-size:42px;font-weight:900">${r.score}</div></div>
      <div class="rewards">
        <div><b>🪙</b>+${a.coins}</div><div><b>⭐</b>+${a.xp} XP</div>
      </div>
      ${a.newBadges.length ? `<div class="card small">🎖️ New badge: ${a.newBadges.map((b) => BADGES.find((x) => x.id === b)?.name).join(', ')}</div>` : ''}
      ${!r.won && L.kind === 'collect' ? `<p class="muted small">Collected ${r.coins} of ${L.goalCoins}. Tip: tap or flick up to jump the kite toward high coins.</p>` : ''}
      ${!r.won && r.reason === 'was-cut' ? '<p class="muted small">Tip: use 🛡️ Shield when strings cross, and pull fast (🚀) while sawing.</p>' : ''}
      <button class="btn block" id="cont">${r.won && nextL && !opts.zone && L.id > 0 ? `Next: ${nextL.title} ▶` : 'Continue'}</button>
      <div class="row"><button class="btn ghost grow" id="retry">↻ Retry</button><button class="btn purple grow" id="share">Share Result</button></div>
    </div>`, { keepCamera: true });
  $('#cont').addEventListener('click', () => {
    if (opts.zone) return mapScreen();
    if (r.won && nextL && L.id > 0) return startLevel(nextL);
    if (L.id === 0) home();
    else campaign();
  });
  $('#retry').addEventListener('click', () => (opts.zone || opts.quick ? play(L, opts) : startLevel(L)));
  $('#share').addEventListener('click', () => share(r.score, r.won ? `I scored ${r.score} in ${L.title}!` : `I scored ${r.score} in ${L.title}.`));
}

// ---------------------------------------------------------------- tournament

function tournamentRound(L: LevelDef) {
  const t = S.tour!;
  const bot = L.bots[t.round];
  show(`
    <div class="stack center" style="padding-top:4vh">
      <div class="muted">LEVEL 5 · MULTIPLAYER TOURNAMENT</div>
      <h2 style="font-size:30px">Round ${t.round + 1} of ${L.bots.length}</h2>
      <div class="row" style="justify-content:center;gap:24px;margin:14px 0">
        <div><div class="avatar lg">${S.save.avatar}</div><b>${esc(S.save.name)}</b></div>
        <div style="font-size:40px;font-weight:900;font-style:italic;color:var(--gold)">VS</div>
        <div><div class="avatar lg" style="background:linear-gradient(180deg,#ff6b6b,#c81e1e)">${bot.avatar}</div><b>${bot.name}</b></div>
      </div>
      <div class="card small">${L.bots.map((b, i) => `<div class="row between" style="padding:4px 0"><span>${i < t.round ? '✅' : i === t.round ? '⚔️' : '⏳'} ${b.name}</span><span class="muted">skill ${Math.round(b.skill * 100)}</span></div>`).join('')}</div>
      <p class="muted small">Rivals are computer players while online multiplayer is being built.</p>
      <button class="btn block" id="go">⚔️ Start Battle</button>
      <button class="btn ghost block" id="quit">Leave Tournament</button>
    </div>`, { keepCamera: true });
  $('#go').addEventListener('click', () => play(L, { bot, round: t.round }));
  $('#quit').addEventListener('click', campaign);
}

function tournamentAfter(L: LevelDef, r: GameResult, bot: BotDef) {
  const t = S.tour!;
  t.total += r.score;
  t.coins += r.coins;
  t.gems += r.gems;
  if (!r.won) {
    award(L, r);
    show(`
      <div class="stack center" style="padding-top:6vh">
        <div class="trophy">🪁</div><div class="victory">Knocked Out</div>
        <p class="muted">${bot.name} cut your string in round ${t.round + 1}. Total score ${t.total}.</p>
        <button class="btn block" id="again">↻ Try Tournament Again</button>
        <button class="btn ghost block" id="home">Home</button>
      </div>`);
    $('#again').addEventListener('click', () => startLevel(L));
    $('#home').addEventListener('click', campaign);
    return;
  }
  t.round++;
  if (t.round < L.bots.length) {
    award(L, { ...r, gems: 0 });
    toast(`You beat ${bot.name}!`);
    return tournamentRound(L);
  }
  // Champion!
  const a = award(L, r, { final: true });
  S.save.levelStars[5] = 3;
  if (!S.save.badges.includes('champion')) S.save.badges.push('champion');
  persist();
  const board = [
    { name: S.save.name, avatar: S.save.avatar, pts: t.total, me: true },
    ...L.bots.map((b, i) => ({ name: b.name, avatar: b.avatar, pts: Math.round(t.total * (0.93 - i * 0.05)), me: false })),
  ].sort((x, y) => y.pts - x.pts);
  show(`
    <div class="stack center" style="padding-top:2vh">
      <div class="trophy">🏆</div>
      <div class="victory">Tournament Winner!</div>
      <div class="stack" style="text-align:left">${board.map((p, i) => `<div class="lb-row ${p.me ? 'me' : ''}"><span class="rank">${i + 1}</span><span>${p.avatar}</span><b>${esc(p.name)}</b><span class="pts">${p.pts}</span></div>`).join('')}</div>
      <h3>Rewards</h3>
      <div class="rewards"><div><b>🪙</b>+${a.coins}</div><div><b>🎖️</b>Champion</div></div>
      <button class="btn block" id="claim">Claim Rewards</button>
      <button class="btn purple block" id="share">Share Victory</button>
    </div>`);
  $('#claim').addEventListener('click', () => {
    toast('Rewards added to your wallet!');
    campaign();
  });
  $('#share').addEventListener('click', () => share(t.total, 'I just won the KiteVerse tournament!'));
}

// ---------------------------------------------------------------- map / GPS challenge

function mapScreen() {
  let tab: 'nearby' | 'city' = S.gps ? 'nearby' : 'city';
  show(`
    ${header('GPS City Challenge')}
    <div class="tabs" style="margin-bottom:10px"><button data-tab="nearby">📍 Nearby</button><button data-tab="city">🏙️ City</button></div>
    <div class="row" id="cityrow" style="margin-bottom:10px">
      <select class="field" id="city">${CITIES.map((c) => `<option value="${c.id}" ${c.id === S.city.id ? 'selected' : ''}>${c.name}</option>`).join('')}</select>
    </div>
    <div class="map-wrap"><div class="map" id="map"></div></div>
    <div class="card row between" style="margin:10px 0"><span>🎯 Reach 3 locations</span><b>${Math.min(3, S.save.zonesDone.length)} / 3</b></div>
    <div class="safety small" style="margin-bottom:10px"><span>🛡️</span><span>Only public parks are used. Visit in person only when it's safe and allowed; otherwise use a virtual visit. Never play on roads, rooftops or private property.</span></div>
    <div class="stack" id="zones"><p class="muted center">Loading map…</p></div>
  `);
  onBack(campaign);
  let map: MapHandle | null = null;
  import('./map/mapview')
    .then(({ createMap }) => {
      if (!document.getElementById('map')) return;
      const c = S.gps ?? { lat: S.city.lat, lng: S.city.lng };
      map = createMap($('#map'), c, 12);
      S.map = map;
      map.onZoneClick((z) => zoneSheet(z));
      refresh();
    })
    .catch((e) => {
      console.warn(e);
      $('#map').innerHTML = '<p class="muted center" style="padding:20px">Map could not load (offline?). You can still pick a park below.</p>';
      refresh();
    });

  const zonesNow = () => (tab === 'nearby' && S.nearby.length ? S.nearby : S.city.zones);

  function refresh() {
    $$('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    $('#cityrow').classList.toggle('hidden', tab !== 'city');
    const zones = zonesNow();
    const done = new Set(S.save.zonesDone);
    if (map) {
      map.setZones(zones, done);
      if (tab === 'nearby' && S.gps) {
        map.setPlayer(S.gps.lat, S.gps.lng, S.gps.acc);
        if (S.nearby.length) map.fitZones(zones, S.gps);
        else map.flyTo(S.gps.lat, S.gps.lng, 14);
      } else map.fitZones(zones);
    }
    const list = $('#zones');
    if (tab === 'nearby' && !S.gps) {
      list.innerHTML = `<div class="card stack center"><p>Use your location to find parks near you. Your position stays on this device and is never shared with other players.</p><button class="btn blue block" id="locate">📍 Use My Location</button></div>`;
      $('#locate').addEventListener('click', locate);
      return;
    }
    if (tab === 'nearby' && !S.nearby.length) {
      list.innerHTML = `<div class="card center muted">No named parks found within 2.5 km on OpenStreetMap. Try the City tab.</div>`;
      return;
    }
    list.innerHTML = zones
      .map((z) => {
        const d = S.gps ? formatDistance(distanceM(S.gps.lat, S.gps.lng, z.lat, z.lng)) : '';
        const isDone = done.has(z.id);
        return `<div class="card zone-card ${isDone ? 'done' : ''}"><div class="ic">${isDone ? '✓' : '🪁'}</div>
          <div class="grow"><b>${esc(z.name)}</b><div class="muted small">${d ? d + ' · ' : ''}🪙 ${z.reward} coins${z.source === 'osm' ? ' · OSM park' : ''}</div></div>
          <button class="btn sm" data-z="${esc(z.id)}">${isDone ? 'Replay' : 'Go Now'}</button></div>`;
      })
      .join('');
    $$('[data-z]').forEach((b) => b.addEventListener('click', () => zoneSheet(zones.find((z) => z.id === b.dataset.z)!)));
  }

  function locate() {
    if (!navigator.geolocation) return toast('Location is not available on this device');
    toast('Finding your location…');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        S.gps = { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy };
        S.city = nearestCity(S.gps.lat, S.gps.lng);
        ($('#city') as HTMLSelectElement).value = S.city.id;
        try {
          S.nearby = await fetchNearbyParks(S.gps.lat, S.gps.lng);
        } catch (e) {
          console.warn(e);
          toast('Could not reach OpenStreetMap parks service');
          S.nearby = [];
        }
        if (document.getElementById('zones')) refresh();
      },
      (err) => {
        toast(err.code === err.PERMISSION_DENIED ? 'Location denied: pick a city instead' : 'Location unavailable');
        tab = 'city';
        refresh();
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 },
    );
  }

  function zoneSheet(z: Zone) {
    const here = S.gps ? canCheckIn(z, S.gps.lat, S.gps.lng, S.gps.acc) : false;
    const ov = document.createElement('div');
    ov.className = 'overlay';
    ov.style.position = 'fixed';
    ov.style.zIndex = '20';
    ov.innerHTML = `<div class="card stack center">
      <div style="font-size:48px">🏞️</div><h2>${esc(z.name)}</h2>
      ${S.gps ? `<p class="muted small">${formatDistance(distanceM(S.gps.lat, S.gps.lng, z.lat, z.lng))} away · GPS ±${Math.round(S.gps.acc)} m</p>` : '<p class="muted small">Location off</p>'}
      ${here ? '<p>✅ You are here! Real check-in gives <b>2× coins</b>.</p>' : '<p class="muted small">Not at this park: you can still fly here with a virtual visit.</p>'}
      <button class="btn block" id="fly">${here ? '📍 Check In & Fly' : '🌐 Virtual Visit'}</button>
      <button class="btn ghost block" id="close">Close</button></div>`;
    document.body.appendChild(ov);
    const close = () => ov.remove();
    S.cleanup.push(close);
    ov.querySelector('#close')!.addEventListener('click', close);
    ov.querySelector('#fly')!.addEventListener('click', () => {
      close();
      prepare(() => play(LEVELS[3], { zone: z, checkedIn: here }));
    });
  }

  $$('[data-tab]').forEach((b) =>
    b.addEventListener('click', () => {
      tab = b.dataset.tab as 'nearby' | 'city';
      refresh();
    }),
  );
  $('#city').addEventListener('change', (e) => {
    S.city = CITIES.find((c) => c.id === (e.target as HTMLSelectElement).value) ?? CITIES[0];
    refresh();
  });
  refresh();
}

// ---------------------------------------------------------------- leaderboard / profile / settings

function leaderboard() {
  const demo = [
    { name: 'GameKing', avatar: '🤴', pts: 52480 },
    { name: 'KiteMaster', avatar: '🧔', pts: 49320 },
    { name: 'SkyRider', avatar: '👩', pts: 46210 },
    { name: 'FunPlayer', avatar: '🧑‍🦱', pts: 43770 },
    { name: 'PatangPro', avatar: '👦', pts: 21500 },
    { name: 'KiteRider', avatar: '🧔', pts: 11800 },
    { name: 'SkyMaster', avatar: '👩', pts: 10950 },
  ];
  let tab = 'global';
  show(`${header('Leaderboard')}
    <div class="tabs" style="margin-bottom:12px"><button data-t="global">Global</button><button data-t="city">City</button><button data-t="me">My Games</button></div>
    <div class="stack" id="list"></div>
    <p class="muted small center" style="margin-top:14px">Offline demo rankings. Online leaderboards with server-validated scores arrive with the multiplayer backend.</p>`);
  onBack();
  const render = () => {
    $$('[data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === tab));
    if (tab === 'me') {
      $('#list').innerHTML = S.save.history.length
        ? S.save.history.map((h) => `<div class="lb-row"><span class="rank">${h.won ? '✅' : '✖'}</span><span>${h.level ? 'Stage ' + h.level : 'Free'} · ${h.mode.toUpperCase()}</span><span class="muted small">${new Date(h.date).toLocaleDateString()}</span><span class="pts">${h.score}</span></div>`).join('')
        : '<p class="muted center">No games yet. Go fly!</p>';
      return;
    }
    const rows = (tab === 'city' ? demo.filter((_, i) => i % 2 === 0) : demo).map((d) => ({ ...d, me: false }));
    rows.push({ name: S.save.name || 'You', avatar: S.save.avatar, pts: S.save.totalScore, me: true });
    rows.sort((a, b) => b.pts - a.pts);
    const myRank = rows.findIndex((r) => r.me) + 1;
    $('#list').innerHTML =
      rows.map((r, i) => `<div class="lb-row ${r.me ? 'me' : ''}"><span class="rank">${i + 1}</span><span>${r.avatar}</span><b>${esc(r.name)}</b><span class="pts">${r.pts.toLocaleString()}</span></div>`).join('') +
      `<div class="card center" style="margin-top:6px">🏆 Your Rank #${myRank}${tab === 'city' ? ` in ${S.city.name}` : ''}</div>`;
  };
  $$('[data-t]').forEach((b) => b.addEventListener('click', () => ((tab = b.dataset.t!), render())));
  render();
}

function profile() {
  const s = S.save;
  const rate = s.games ? Math.round((s.wins / s.games) * 100) : 0;
  show(`${header('Profile')}
    <div class="stack center">
      <div class="avatar lg" style="margin:0 auto">${s.avatar}</div>
      <h2>${esc(s.name)}</h2>
      <div class="row" style="justify-content:center"><span class="pill">⭐ ${s.totalScore.toLocaleString()}</span><span class="pill">Rank ${levelOf(s.xp)}</span></div>
      <div class="rewards"><div><b>${s.games}</b>Games</div><div><b>${rate}%</b>Win Rate</div><div><b>${s.bestScore}</b>Best</div></div>
      <h3 style="text-align:left">My Achievements</h3>
      <div class="badges">${BADGES.map((b) => `<div class="${s.badges.includes(b.id) ? '' : 'off'}"><span>${b.icon}</span>${b.name}</div>`).join('')}</div>
      <button class="btn ghost block" id="edit">✏️ Edit name & avatar</button>
    </div>`);
  onBack();
  $('#edit').addEventListener('click', signIn);
}

// ---------------------------------------------------------------- screen orientation

const SCREEN_MODES: { id: ScreenMode; label: string }[] = [
  { id: 'portrait', label: '📱 Vertical' },
  { id: 'landscape', label: '📲 Horizontal' },
  { id: 'auto', label: '🔄 Auto-rotate' },
];
function orientationPickerHtml(): string {
  const cur = S.save.settings.orientation;
  return `<div class="setting col"><span>Screen</span><div class="seg" role="radiogroup" aria-label="Screen orientation">${SCREEN_MODES.map(
    (m) => `<button class="${m.id === cur ? 'on' : ''}" data-orient="${m.id}" role="radio" aria-checked="${m.id === cur}">${m.label}</button>`,
  ).join('')}</div></div>`;
}
function setScreenMode(m: ScreenMode) {
  S.save.settings.orientation = m;
  persist();
  void applyOrientation(m).then((ok) => {
    if (!ok && m !== 'auto') toast(m === 'landscape' ? 'Turn your phone sideways to play horizontally' : 'Turn your phone upright to play vertically');
  });
}
function bindOrientationPicker(root: ParentNode) {
  root.querySelectorAll<HTMLButtonElement>('[data-orient]').forEach((b) =>
    b.addEventListener('click', () => {
      const m = b.dataset.orient as ScreenMode;
      sfx.click();
      setScreenMode(m);
      root.querySelectorAll<HTMLButtonElement>('[data-orient]').forEach((o) => {
        o.classList.toggle('on', o === b);
        o.setAttribute('aria-checked', String(o === b));
      });
    }),
  );
}

/**
 * Every setting in the app, in one place: the Settings screen shows this panel,
 * and the pause menus of battles and the simulator open the same panel on top
 * of the game, so nothing is lost mid-flight.
 */
function settingsPanelHtml(): string {
  const st = S.save.settings;
  const sp = simPrefs();
  const sw = (key: keyof typeof st, label: string, desc = '') =>
    `<label class="setting"><span>${label}${desc ? `<small>${desc}</small>` : ''}</span><span class="switch"><input type="checkbox" data-s="${key}" ${st[key] ? 'checked' : ''}/><i></i></span></label>`;
  const ssw = (key: 'gyro' | 'easy' | 'lowDistraction', label: string, desc = '') =>
    `<label class="setting"><span>${label}${desc ? `<small>${desc}</small>` : ''}</span><span class="switch"><input type="checkbox" data-sp="${key}" ${sp[key] ? 'checked' : ''}/><i></i></span></label>`;
  const sec = (icon: string, title: string, body: string) => `<section class="set-sec"><h3>${icon} ${title}</h3><div class="card">${body}</div></section>`;
  return `<div class="set-panel">
    ${sec('📱', 'General', `
      ${orientationPickerHtml()}
      ${sw('sound', 'Sound Effects')}
      ${sw('music', 'Music')}
      ${sw('vibration', 'Vibration', 'Buzz when a wild kite appears, on hits and catches')}
      ${sw('lowPower', 'Battery Saver', 'Fewer effects and less frequent camera analysis')}`)}
    ${sec('🎮', 'Controls', `
      <div class="setting"><span>Steering Sensitivity <b id="sensv">${st.sensitivity.toFixed(1)}</b><small>Battles and the simulator</small></span><input type="range" min="0.5" max="1.6" step="0.1" value="${st.sensitivity}" id="sens" /></div>
      <div class="setting"><span>Button Size</span><input type="range" min="0.8" max="1.3" step="0.05" value="${st.padSize}" id="padsize" /></div>
      <div class="setting"><span>Button Opacity</span><input type="range" min="0.4" max="1" step="0.05" value="${st.padOpacity}" id="padop" /></div>
      <div class="setting col"><span>Simulator hand</span><div class="seg" id="hand"><button data-h="right" class="${sp.hand === 'right' ? 'on' : ''}">Right-handed</button><button data-h="left" class="${sp.hand === 'left' ? 'on' : ''}">Left-handed</button></div></div>
      ${ssw('gyro', 'Tilt the Phone to Steer', 'Simulator and battles: lean the phone left or right like a steering wheel')}
      ${sw('handTracking', 'Fingertip Tracking', 'Battles: steer with your index finger in front of the camera (on-device). Flick up = tug, pinch = cut.')}`)}
    ${sec('⚔️', 'Battles', `
      ${sw('sky360', '360° Battle Sky', 'On: the sky goes all the way round you; turn your phone to look around. Off (default): a fixed battlefield in front of you.')}
      ${rulesToggleHtml()}`)}
    ${sec('🌬️', 'Kite Simulator', `
      <div class="setting col"><span>Flying assist<small>Beginner: steadier kite, and a slip clutch that lets line out before it snaps</small></span><div class="seg" id="assist"><button data-a="beginner" class="${sp.assist === 'beginner' ? 'on' : ''}">🌱 Beginner</button><button data-a="expert" class="${sp.assist === 'expert' ? 'on' : ''}">🎯 Expert</button></div></div>
      ${ssw('easy', 'Accessibility Preset', 'Bigger buttons, gentler steering, tap PULL/RELEASE instead of holding')}
      ${ssw('lowDistraction', 'Low-distraction HUD', 'Fewer panels on screen while you fly')}`)}
    ${sec('📷', 'AR Camera', `
      ${sw('occlusion', 'AR Occlusion', 'Kites fly behind trees and buildings the camera sees')}`)}
    ${sec('🗺️', 'Map & Nearby Players', `
      <label class="setting"><span>Use My Real Location<small>On: walk in the real world to reach kites (GPS). Off: explore the map virtually, no walking.</small></span><span class="switch"><input type="checkbox" id="gpsmode" ${WORLD.walk !== 'virtual' ? 'checked' : ''}/><i></i></span></label>
      ${nearbyAvailable() ? sw('showNearby', 'Show Me to Nearby Players', 'Players within ~2 km see your name, avatar and rough area (~200 m) and can challenge you. GPS mode only.') : ''}`)}
    <section class="set-sec"><h3>🔒 Privacy</h3><div class="card stack small">
      <span class="muted">Camera frames are processed on this device and never uploaded or stored. Location is used only on the map. It is never shared, unless you turn on "Show Me to Nearby Players": then only your rough area (about 200 m) is shared, while the app is open, through an anonymous Firebase sign-in (no email or account). Progress is stored on this device.</span>
      <button class="btn ghost sm" id="reset">Delete my local data</button>
    </div></section>
    <div class="card small muted" style="margin-top:12px">
      Maps © <a class="link" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors · Tiles by OpenFreeMap · Rendering by MapLibre · Hand tracking by MediaPipe.
    </div>
  </div>`;
}

function bindSettingsPanel(root: HTMLElement) {
  const st = S.save.settings;
  const sp = simPrefs();
  bindOrientationPicker(root);
  bindRulesToggle(root);
  root.querySelectorAll<HTMLInputElement>('[data-s]').forEach((el) =>
    el.addEventListener('change', () => {
      const k = el.dataset.s as keyof typeof st;
      (st as unknown as Record<string, boolean>)[k] = el.checked;
      if (k === 'sound') setSound(st.sound);
      if (k === 'showNearby') nearbySync();
      if (k === 'music') setMusic(st.music);
      if (k === 'sky360' && st.sky360) void requestMotionPermission();
      if (k === 'handTracking' && !st.handTracking) {
        S.hand?.close();
        S.hand = null;
      }
      persist();
      sfx.click();
    }),
  );
  root.querySelectorAll<HTMLInputElement>('[data-sp]').forEach((el) =>
    el.addEventListener('change', () => {
      const k = el.dataset.sp as 'gyro' | 'easy' | 'lowDistraction';
      sp[k] = el.checked;
      if (k === 'gyro' && el.checked) void requestMotionPermission(true);
      if (k === 'easy' && el.checked) {
        sp.assist = 'beginner';
        root.querySelectorAll<HTMLElement>('#assist [data-a]').forEach((b) => b.classList.toggle('on', b.dataset.a === 'beginner'));
      }
      saveSimPrefs();
      sfx.click();
    }),
  );
  const seg = (id: string, attr: string, set: (v: string) => void) =>
    root.querySelectorAll<HTMLButtonElement>(`#${id} [data-${attr}]`).forEach((b) =>
      b.addEventListener('click', () => {
        root.querySelectorAll(`#${id} [data-${attr}]`).forEach((o) => o.classList.toggle('on', o === b));
        set(b.dataset[attr]!);
        saveSimPrefs();
        sfx.click();
      }),
    );
  seg('hand', 'h', (v) => (sp.hand = v === 'left' ? 'left' : 'right'));
  seg('assist', 'a', (v) => (sp.assist = v === 'expert' ? 'expert' : 'beginner'));
  const sens = $('#sens', root) as HTMLInputElement;
  sens.addEventListener('input', () => {
    st.sensitivity = Number(sens.value);
    sp.sensitivity = st.sensitivity;
    $('#sensv', root).textContent = st.sensitivity.toFixed(1);
    persist();
    saveSimPrefs();
  });
  $('#padsize', root).addEventListener('input', (e) => {
    st.padSize = Number((e.target as HTMLInputElement).value);
    document.querySelectorAll<HTMLElement>('.pad').forEach((p) => p.style.setProperty('--bs', String(st.padSize)));
    persist();
  });
  $('#padop', root).addEventListener('input', (e) => {
    st.padOpacity = Number((e.target as HTMLInputElement).value);
    document.querySelectorAll<HTMLElement>('.pad').forEach((p) => p.style.setProperty('--op', String(st.padOpacity)));
    persist();
  });
  $('#gpsmode', root).addEventListener('change', (e) => {
    const gps = (e.target as HTMLInputElement).checked;
    stopGps();
    WORLD.walk = gps ? 'gps' : 'virtual';
    WORLD.lastFix = null;
    WORLD.tooFast = false;
    sfx.click();
  });
  $('#reset', root).addEventListener('click', () => {
    if (!confirm('Delete all progress, coins and settings on this device?')) return;
    localStorage.clear();
    location.reload();
  });
}

function settingsScreen(back?: () => void) {
  show(`${header('Settings')}${settingsPanelHtml()}`);
  if (back) $$('[data-back]').forEach((b) => b.addEventListener('click', back));
  else onBack();
  bindSettingsPanel(app);
}

/** The same Settings panel, on top of a paused game. */
function settingsOverlay(parent: HTMLElement, onClose: () => void) {
  const ov = document.createElement('div');
  ov.className = 'overlay set-over';
  ov.innerHTML = `<div class="card set-card"><div class="header"><button class="back" data-close aria-label="Close settings">←</button><h2>Settings</h2></div>${settingsPanelHtml()}<button class="btn blue block" data-close style="margin-top:12px">Done</button></div>`;
  parent.appendChild(ov);
  bindSettingsPanel(ov);
  ov.querySelectorAll('[data-close]').forEach((b) =>
    b.addEventListener('click', () => {
      ov.parentElement?.removeChild(ov);
      onClose();
    }),
  );
}

// ---------------------------------------------------------------- share

async function share(score: number, text: string) {
  const c = document.createElement('canvas');
  c.width = 1080;
  c.height = 1080;
  const x = c.getContext('2d')!;
  const g = x.createLinearGradient(0, 0, 1080, 1080);
  g.addColorStop(0, '#2b0f6b');
  g.addColorStop(1, '#0b2a8a');
  x.fillStyle = g;
  x.fillRect(0, 0, 1080, 1080);
  const img = new Image();
  img.src = kiteImg(S.save.selectedKite, 400);
  await img.decode().catch(() => undefined);
  x.drawImage(img, 340, 150, 400, 560);
  x.textAlign = 'center';
  x.fillStyle = '#ffcc1a';
  x.font = 'italic 900 84px system-ui, sans-serif';
  x.fillText('KITEVERSE', 540, 120);
  x.fillStyle = '#fff';
  x.font = '800 54px system-ui, sans-serif';
  x.fillText(text.slice(0, 40), 540, 800);
  x.font = '900 120px system-ui, sans-serif';
  x.fillText(`⭐ ${score}`, 540, 940);
  x.font = '600 40px system-ui, sans-serif';
  x.fillStyle = '#b9b2e6';
  x.fillText(`${S.save.name} · Fly · Fight · Catch`, 540, 1030);
  const blob: Blob | null = await new Promise((r) => c.toBlob(r, 'image/png'));
  const url = location.href.split('#')[0];
  const msg = `${text} Come, join me in KiteVerse! ${url}`;
  try {
    if (blob) {
      const file = new File([blob], 'kite-battle.png', { type: 'image/png' });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], text: msg });
        return;
      }
    }
    if (navigator.share) {
      await navigator.share({ text: msg, url });
      return;
    }
  } catch {
    return; // user cancelled
  }
  if (blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'kite-battle.png';
    a.click();
  }
  try {
    await navigator.clipboard.writeText(msg);
    toast('Score card saved, message copied!');
  } catch {
    toast('Score card saved!');
  }
}

// ---------------------------------------------------------------- Sky Map (location-based play)

const WORLD = {
  walk: null as null | 'gps' | 'virtual',
  pos: null as null | (LatLng & { acc: number }),
  watchId: null as number | null,
  lastFix: null as null | (LatLng & { t: number; acc: number }),
  tooFast: false,
  places: [] as Place[],
  placesCenter: null as LatLng | null,
  placesLoading: false,
  view: null as SkyMapView | null,
  wild: [] as WildKite[],
  hook: 'hook' as HookType,
  /** Show the "what next" coach bubble once, after the tutorial catch. */
  coachAfterCatch: false,
  /** The wild kite you're travelling to, how far it was when you set off, and whether your flyer walks there by itself (virtual explore). */
  journey: null as null | { w: WildKite; startM: number; auto: boolean },
};

(window as unknown as { __world: typeof WORLD }).__world = WORLD; // inspection hook for automated tests

/** Shared wild-kite catches (net/catches.ts) and spawn alerts. */
const CATCH = {
  board: null as CatchBoard | null,
  starting: false,
  /** Wild kite ids someone has caught. */
  taken: new Set<string>(),
  watch: new SpawnWatch(),
  /** The encounter in progress, if any. */
  enc: null as Encounter | null,
  encId: '',
};
(window as unknown as { __catch: typeof CATCH }).__catch = CATCH;

const STOP_COOLDOWN_MS = 5 * 60 * 1000;
const ARENA_COOLDOWN_MS = 60 * 60 * 1000;
const ARENA_LOSS_COOLDOWN_MS = 5 * 60 * 1000;
/** Faster than this (m/s, ~30 km/h) we assume a vehicle and pause play. */
const MAX_SPEED_MS = 8.3;

const trainerLevel = () => levelOf(S.save.xp);
const rangeM = () => INTERACT_M + (WORLD.walk === 'gps' && WORLD.pos ? Math.min(WORLD.pos.acc, 30) : 0);
const distTo = (p: LatLng) => (WORLD.pos ? distanceM(WORLD.pos.lat, WORLD.pos.lng, p.lat, p.lng) : Infinity);

function stopGps() {
  if (WORLD.watchId != null) navigator.geolocation?.clearWatch(WORLD.watchId);
  WORLD.watchId = null;
}

function skyMap() {
  S.tour = null;
  if (!WORLD.walk) return skyIntro();
  const s = S.save;
  const root = show(
    `<div class="skymap">
      <div class="map" id="skymap"></div>
      <div class="sm-top">
        <button class="pill" id="me"><span>${s.avatar}</span> Rank ${trainerLevel()}<span class="xpbar"><i style="width:${xpProgress()}%"></i></span></button>
        <div class="grow"></div>
        <span class="pill">🪙 <b id="coins">${s.coins}</b></span>
        <span class="pill">🪝 <b id="hooks">${s.items.hook + s.items.silver + s.items.gold}</b></span>
        <button class="help-btn" data-help="map" aria-label="How it works">?</button>
      </div>
      <div class="coach hidden" id="coach"></div>
      <div class="sm-guide hidden" id="guide" role="status">
        <span class="g-arrow" id="garrow">➤</span>
        <div class="g-body"><b id="gtxt"></b><small id="gsub"></small><div class="meter gold"><i id="gbar"></i></div></div>
        <button class="g-stop" id="gstop" aria-label="Stop travelling">✕</button>
      </div>
      <div class="sm-status"><span class="pill small" id="loc">${WORLD.walk === 'gps' ? '📍 Finding you…' : '🕹️ Virtual explore'}</span>${nearbyAvailable() ? '<button class="pill small" id="people"></button>' : ''}</div>
      <div class="sm-fast hidden" id="fast">🚗 You're moving too fast. Kites hide while you travel. Never play while driving or riding.</div>
      <div class="sm-nearby" id="nearby"></div>
      <button class="round sm-recenter hidden" id="recenter" aria-label="Recenter">🎯</button>
      ${WORLD.walk === 'virtual' ? `<div class="dpad">${(['up', 'left', 'right', 'down'] as const).map((d) => `<button data-dir="${d}" aria-label="${d}">${{ up: '▲', left: '◀', right: '▶', down: '▼' }[d]}</button>`).join('')}</div>` : ''}
      <div class="sm-bottom">
        <button class="sm-btn" id="bag"><span>🎒</span>Bag</button>
        <button class="sm-menu" id="menu" aria-label="Menu"><span>🪁</span></button>
        <button class="sm-btn" id="dex"><span>📖</span>Kites</button>
      </div>
      <button class="sm-battle" id="battle"><span>⚔️</span>Battle</button>
    </div>`,
    { raw: true },
  );
  $('#bag', root).addEventListener('click', () => (sfx.click(), bagScreen()));
  $('#dex', root).addEventListener('click', () => (sfx.click(), dexScreen('mine')));
  $('#menu', root).addEventListener('click', () => (sfx.click(), menuSheet()));
  $('#me', root).addEventListener('click', () => (sfx.click(), profile()));
  $('#battle', root).addEventListener('click', () => (sfx.click(), battleSheet()));
  root.querySelector('#people')?.addEventListener('click', () => (sfx.click(), nearbySheet()));

  const start: LatLng = WORLD.pos ?? { lat: S.city.lat, lng: S.city.lng };
  if (!WORLD.pos && WORLD.walk === 'virtual') WORLD.pos = { ...start, acc: 0 };

  let alive = true;
  $('#gstop', root).addEventListener('click', () => (sfx.click(), endJourney()));
  S.cleanup.push(() => {
    alive = false;
    endJourney(true);
    WORLD.view?.destroy();
    WORLD.view = null;
    stopGps();
  });

  import('./world/skymapview')
    .then(({ SkyMapView }) => {
      if (!alive) return;
      const v = new SkyMapView($('#skymap', root), start, S.save.avatar, rangeM(), (id) => speciesImg(id, 64), S.save.name, kiteById(S.save.selectedKite).colors[0]);
      WORLD.view = v;
      v.onWildClick = (w) => tapWild(w);
      v.onPlaceClick = (p) => (p.kind === 'stop' ? stopSheet(p) : arenaSheet(p));
      v.onFollowChange = (f) => $('#recenter', root).classList.toggle('hidden', f);
      $('#recenter', root).addEventListener('click', () => v.setFollow(true));
      if (WORLD.pos) v.setPlayer(WORLD.pos);
      v.onRotate = () => updateJourney();
      refreshWorld();
      showNearbyPlayers();
    })
    .catch((e) => {
      console.warn(e);
      $('#skymap', root).innerHTML = '<p class="muted center" style="padding:40px 20px">The map could not load. Check your internet connection.</p>';
    });

  if (WORLD.walk === 'gps') startGps();
  else setupDpad(root);
  nearbySync();

  const timer = window.setInterval(() => alive && refreshWorld(), 4000);
  S.cleanup.push(() => clearInterval(timer));
  refreshWorld();
}

function xpProgress() {
  const lv = trainerLevel();
  const cur = 120 * (lv - 1) ** 2;
  const next = 120 * lv ** 2;
  return Math.round(((S.save.xp - cur) / (next - cur)) * 100);
}

function skyIntro() {
  show(`
    <div class="stack center" style="padding-top:5vh">
      <div class="big-icon">🗺️</div>
      <h2>Explore the Sky Map</h2>
      <p class="muted">Wild kites pop up around you in the real world, and your phone buzzes when one appears. Walk to it, turn on AR, fly your kite and snag its string with your hook. Collect hooks at <b>🎐 Kite Stops</b> and battle champions at <b>🏟️ Sky Arenas</b> in real parks and landmarks.</p>
      <div class="safety" style="text-align:left"><span>⚠️</span><span>Be aware of your surroundings. Don't walk into roads, trespass, or play while driving or cycling. Stop walking before you look at the screen.</span></div>
      <button class="btn blue block" id="gps">📍 Use My Location</button>
      <button class="btn ghost block" id="virt">🕹️ Explore Virtually (no walking)</button>
      <p class="muted small">Your location stays on this device and is never shown to other players. To hide kites someone already caught, the app checks the ~2 km area around you for catches.</p>
    </div>`);
  $('#gps').addEventListener('click', () => {
    WORLD.walk = 'gps';
    skyMap();
  });
  $('#virt').addEventListener('click', () => {
    WORLD.walk = 'virtual';
    WORLD.pos = null;
    skyMap();
  });
}

function startGps() {
  if (!navigator.geolocation) {
    toast('Location is not available here: switching to virtual explore', 3000);
    WORLD.walk = 'virtual';
    return skyMap();
  }
  stopGps();
  WORLD.watchId = navigator.geolocation.watchPosition(
    (pos) => onFix(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, pos.coords.speed),
    (err) => {
      if (err.code === err.PERMISSION_DENIED) {
        toast('Location denied: switching to virtual explore', 3000);
        stopGps();
        WORLD.walk = 'virtual';
        skyMap();
      } else {
        const el = document.getElementById('loc');
        if (el) el.textContent = '📡 Waiting for GPS…';
      }
    },
    { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 },
  );
}

function onFix(lat: number, lng: number, acc: number, speed: number | null) {
  const now = Date.now();
  const prev = WORLD.lastFix;
  let fast = speed != null && speed > MAX_SPEED_MS;
  if (prev) {
    const d = distanceM(prev.lat, prev.lng, lat, lng);
    const dt = (now - prev.t) / 1000;
    // Ignore movement that fits inside the GPS error so jitter while standing
    // still doesn't look like driving or count as walking.
    const moved = Math.max(0, d - Math.max(acc, prev.acc));
    if (dt >= 1 && moved / dt > MAX_SPEED_MS) fast = true;
    if (!fast && acc <= 35 && moved >= 4 && d < 120) addWalk(moved);
  }
  WORLD.lastFix = { lat, lng, t: now, acc };
  WORLD.tooFast = fast;
  setPos({ lat, lng, acc });
}

function addWalk(d: number) {
  const s = S.save;
  s.walkedM += d;
  const km = Math.floor(s.walkedM / 1000);
  if (km > s.walkRewardKm) {
    s.walkRewardKm = km;
    s.items.hook += 10;
    s.coins += 100;
    toast(`🚶 ${km} km walked! +10 hooks, +100 coins`, 3000);
  }
  persist();
}

function setPos(p: LatLng & { acc: number }) {
  WORLD.pos = p;
  WORLD.view?.setPlayer(p);
  const loc = document.getElementById('loc');
  if (loc) loc.textContent = WORLD.walk === 'gps' ? `📍 GPS ±${Math.round(p.acc)} m` : '🕹️ Virtual explore';
  document.getElementById('fast')?.classList.toggle('hidden', !WORLD.tooFast);
  refreshWorld();
  nearbySync();
}

function setupDpad(root: HTMLElement) {
  const speed = 3; // metres per tick: 12 m/s, a quick virtual jog
  let dir: string | null = null;
  const tick = window.setInterval(() => {
    if (!dir && WORLD.journey?.auto && WORLD.pos) return autoWalk();
    if (!dir || !WORLD.pos) return;
    const dLat = (dir === 'up' ? speed : dir === 'down' ? -speed : 0) / 111320;
    const dLng = (dir === 'right' ? speed : dir === 'left' ? -speed : 0) / (111320 * Math.cos((WORLD.pos.lat * Math.PI) / 180));
    setPos({ lat: WORLD.pos.lat + dLat, lng: WORLD.pos.lng + dLng, acc: 0 });
  }, 1000 / 4);
  S.cleanup.push(() => clearInterval(tick));
  $$('[data-dir]', root).forEach((b) => {
    const on = (e: Event) => {
      e.preventDefault();
      dir = b.dataset.dir!;
      if (WORLD.journey) WORLD.journey.auto = false;
      WORLD.view?.setFollow(true);
    };
    const off = () => (dir = null);
    b.addEventListener('pointerdown', on);
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => b.addEventListener(ev, off));
  });
  const keys: Record<string, string> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
  const kd = (e: KeyboardEvent) => keys[e.key] && ((dir = keys[e.key]), e.preventDefault());
  const ku = (e: KeyboardEvent) => keys[e.key] && (dir = null);
  window.addEventListener('keydown', kd);
  window.addEventListener('keyup', ku);
  S.cleanup.push(() => {
    window.removeEventListener('keydown', kd);
    window.removeEventListener('keyup', ku);
  });
}

function currentWild(): WildKite[] {
  if (!WORLD.pos || WORLD.tooFast) return [];
  const done = new Set(S.save.doneWild);
  const list = wildKitesNear(WORLD.pos, Date.now(), trainerLevel(), 300).filter((w) => !done.has(w.id) && !CATCH.taken.has(w.id));
  if (S.save.tutorial === 'map') {
    // First visit: a guaranteed easy kite right next to the player.
    if (done.has(TUTORIAL_KITE_ID)) {
      S.save.tutorial = 'done';
      persist();
    } else {
      list.unshift({ id: TUTORIAL_KITE_ID, species: speciesById('patang'), level: 1, lat: WORLD.pos.lat + 0.00011, lng: WORLD.pos.lng + 0.00007, expires: Date.now() + 3600_000 });
    }
  }
  return list;
}

function currentPlaces(): Place[] {
  if (!WORLD.pos) return [];
  const p = WORLD.pos;
  if (!WORLD.placesCenter || distanceM(p.lat, p.lng, WORLD.placesCenter.lat, WORLD.placesCenter.lng) > 450) void loadPlaces(p);
  return WORLD.places.length ? WORLD.places : virtualPlacesNear(p);
}

async function loadPlaces(p: LatLng) {
  if (WORLD.placesLoading) return;
  WORLD.placesLoading = true;
  WORLD.placesCenter = { lat: p.lat, lng: p.lng };
  const key = `gy.places.${p.lat.toFixed(3)},${p.lng.toFixed(3)}`;
  try {
    let places: Place[] | null = null;
    try {
      const c = localStorage.getItem(key);
      if (c) {
        const { at, list } = JSON.parse(c);
        if (Date.now() - at < 7 * 864e5) places = list;
      }
    } catch {
      /* ignore */
    }
    if (!places) {
      const res = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        body: 'data=' + encodeURIComponent(overpassPlacesQuery(p)),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
      if (!res.ok) throw new Error('Overpass ' + res.status);
      places = parsePlaces(await res.json(), p);
      try {
        localStorage.setItem(key, JSON.stringify({ at: Date.now(), list: places }));
      } catch {
        /* ignore */
      }
    }
    // Top up quiet areas with virtual stops / arenas so there's always something to do.
    const virt = virtualPlacesNear(p);
    if (places.filter((x) => x.kind === 'stop').length < 3) places = [...places, ...virt.filter((x) => x.kind === 'stop')];
    if (!places.some((x) => x.kind === 'arena')) places = [...places, ...virt.filter((x) => x.kind === 'arena')];
    WORLD.places = places;
  } catch (e) {
    console.warn('places', e);
    WORLD.places = virtualPlacesNear(p);
  } finally {
    WORLD.placesLoading = false;
    refreshWorld();
  }
}

function placeState(p: Place): string {
  const until = (p.kind === 'stop' ? S.save.stopCooldown : S.save.arenaCooldown)[p.id] ?? 0;
  const cool = until > Date.now() ? 'cool' : 'ready';
  return `${cool} ${distTo(p) <= rangeM() ? 'near' : 'far'}`;
}

function refreshWorld() {
  const wild = currentWild();
  WORLD.wild = wild;
  spawnAlerts(wild);
  syncCatches();
  const places = currentPlaces();
  WORLD.view?.setWild(wild);
  WORLD.view?.setPlaces(places, placeState);
  updateCoach();
  updateJourney();
  const el = document.getElementById('nearby');
  if (!el) return;
  const near = wild
    .map((w) => ({ w, d: distTo(w) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 6);
  el.innerHTML = near.length
    ? `<div class="small muted" style="margin-bottom:4px">Nearby</div>` +
      near
        .map(({ w, d }) => {
          const seen = S.save.dexSeen.includes(w.species.id);
          return `<button class="nb ${d <= rangeM() ? 'in' : ''}" data-nb="${w.id}" title="${seen ? esc(w.species.name) : 'Unknown kite'}"><img src="${speciesImg(w.species.id, 48)}" class="${seen ? '' : 'sil'}" alt="" /><span>${Math.round(d)}m</span></button>`;
        })
        .join('')
    : WORLD.tooFast
      ? ''
      : '<div class="small muted">No kites nearby. Walk around!</div>';
  $$('[data-nb]', el).forEach((b) =>
    b.addEventListener('click', () => {
      const w = wild.find((x) => x.id === b.dataset.nb);
      if (w) tapWild(w);
    }),
  );
}

function tapWild(w: WildKite) {
  if (WORLD.tooFast) return toast("You're moving too fast");
  const d = distTo(w);
  if (d > rangeM()) return travelSheet(w);
  if (CATCH.taken.has(w.id)) return toast('Another player already caught this kite');
  sfx.click();
  // The tutorial kite is practice: it can be caught in 2D too.
  if (S.mode !== 'ar' && w.id !== TUTORIAL_KITE_ID) return arNeededSheet(w);
  void encounter(w, true);
}

// ---------------------------------------------------------------- travelling to a wild kite

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
function bearingTo(p: LatLng): number {
  if (!WORLD.pos) return 0;
  const dx = (p.lng - WORLD.pos.lng) * Math.cos((WORLD.pos.lat * Math.PI) / 180);
  const dy = p.lat - WORLD.pos.lat;
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}
const compassWord = (deg: number) => COMPASS[Math.round(deg / 45) % 8];
const kiteName = (w: WildKite) => (S.save.dexSeen.includes(w.species.id) ? w.species.name : 'Wild kite');
/** Metres left to walk before the kite is in catching range. */
const toGo = (w: WildKite) => Math.max(0, Math.round(distTo(w) - rangeM()));

/** A kite that's too far away: show how far, which way, and offer to go there. */
function travelSheet(w: WildKite) {
  const gps = WORLD.walk === 'gps';
  const need = toGo(w);
  const dir = compassWord(bearingTo(w));
  const mins = Math.max(1, Math.round(need / 1.3 / 60));
  const left = Math.max(0, Math.round((w.expires - Date.now()) / 1000));
  const ov = sheet(`
    <div class="trip">
      <div class="trip-me">${S.save.avatar}</div>
      <div class="trip-path"><i></i><span>${need} m ${dir}</span></div>
      <img src="${speciesImg(w.species.id, 96)}" class="${S.save.dexSeen.includes(w.species.id) ? '' : 'sil'}" alt="" />
    </div>
    <h3>${esc(kiteName(w))} · Lv.${w.level}</h3>
    <p>${gps
      ? `It's <b>${need} m to the ${dir}</b>, about <b>${mins} min</b> on foot. Follow the orange dotted path on the map. Once you're within ${Math.round(rangeM())} m you can catch it.`
      : `It's <b>${need} m to the ${dir}</b>. Your flyer will jog there for you, or steer with the arrows.`}</p>
    <p class="muted small">⏳ It flies away in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}.${gps ? ' 🚦 Watch where you walk: stop before you look at the screen.' : ''}</p>
    <button class="btn blue block" id="trip-go">${gps ? '🧭 Show me the way' : '🏃 Travel there'}</button>
    <button class="btn ghost block" data-close>Not now</button>`);
  $('#trip-go', ov).addEventListener('click', () => {
    ov.remove();
    sfx.click();
    startJourney(w);
  });
}

function startJourney(w: WildKite) {
  WORLD.journey = { w, startM: Math.max(1, toGo(w)), auto: WORLD.walk !== 'gps' };
  WORLD.view?.setRoute(w);
  // Show the whole trip first, then follow the flyer.
  WORLD.view?.fitRoute(w);
  window.setTimeout(() => WORLD.journey && WORLD.view?.setFollow(true), 1800);
  updateJourney();
}

function endJourney(quiet = false) {
  WORLD.journey = null;
  WORLD.view?.setRoute(null);
  document.getElementById('guide')?.classList.add('hidden');
  if (!quiet) WORLD.view?.setFollow(true);
}

/** Virtual explore: the flyer jogs a step towards the kite. */
function autoWalk() {
  const j = WORLD.journey;
  if (!j || !WORLD.pos) return;
  const d = distTo(j.w);
  const step = Math.min(4, Math.max(0, d - rangeM() + 2));
  if (step <= 0) return updateJourney();
  const f = step / d;
  setPos({ lat: WORLD.pos.lat + (j.w.lat - WORLD.pos.lat) * f, lng: WORLD.pos.lng + (j.w.lng - WORLD.pos.lng) * f, acc: 0 });
}

/** Keep the guide banner and the path up to date; arrive when in range. */
function updateJourney() {
  const j = WORLD.journey;
  const el = document.getElementById('guide');
  if (!j || !el) return;
  const w = WORLD.wild.find((x) => x.id === j.w.id);
  if (!w || CATCH.taken.has(j.w.id) || Date.now() > j.w.expires) {
    endJourney();
    toast(CATCH.taken.has(j.w.id) ? 'Someone else caught that kite first!' : 'That kite flew away. Look for another one!', 2600);
    return;
  }
  const need = toGo(w);
  if (need <= 0) {
    endJourney();
    sfx.spawn(RARITY_RANK[w.species.rarity]);
    buzz([40, 60, 40], S.save.settings.vibration);
    toast(`🎉 You reached the ${esc(kiteName(w))}!`, 1800);
    tapWild(w);
    return;
  }
  WORLD.view?.setRoute(w);
  el.classList.remove('hidden');
  const dir = compassWord(bearingTo(w));
  $('#gtxt', el).textContent = `${j.auto ? '🏃 Travelling to' : '🚶 Walk to'} ${kiteName(w)}`;
  $('#gsub', el).textContent = `${need} m to go · head ${dir}${j.auto ? '' : WORLD.walk === 'gps' ? ' · follow the dotted path' : ' · use the arrows'}`;
  ($('#gbar', el) as HTMLElement).style.width = `${Math.round(Math.max(0, Math.min(1, 1 - need / j.startM)) * 100)}%`;
  ($('#garrow', el) as HTMLElement).style.transform = `rotate(${Math.round((WORLD.view?.screenBearing(w) ?? 0) - 90)}deg)`;
}

/** Catching needs AR: offer to turn it on, or just watch the kite in 2D. */
function arNeededSheet(w: WildKite) {
  const ov = sheet(`
    <img src="${speciesImg(w.species.id, 120)}" alt="" style="width:90px;height:126px;object-fit:contain;margin:0 auto" />
    <h3>${S.save.dexSeen.includes(w.species.id) ? esc(w.species.name) : 'A wild kite'} · Lv.${w.level}</h3>
    <p class="muted small">To catch a kite you fly your own kite in <b>AR</b> (camera on) and snag its string with the hook hanging under your kite. In 2D you can watch it but not hook it.</p>
    <button class="btn blue block" id="ar-go">📷 Turn on AR and catch</button>
    <button class="btn ghost block" id="watch">👀 Just watch in 2D</button>
    <button class="btn ghost block" data-close>Not now</button>`);
  $('#ar-go', ov).addEventListener('click', () => {
    ov.remove();
    S.mode = 'ar';
    S.save.preferredMode = 'ar';
    persist();
    void encounter(w, true);
  });
  $('#watch', ov).addEventListener('click', () => {
    ov.remove();
    void encounter(w, false);
  });
}

// ---------------------------------------------------------------- spawn alerts & shared catches

const RARITY_RANK = { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 4 } as const;

/** Buzz, chime and show a banner when a wild kite pops up nearby. */
function spawnAlerts(wild: WildKite[]) {
  if (!WORLD.pos) return;
  const fresh = CATCH.watch.update(
    wild.filter((w) => w.id !== TUTORIAL_KITE_ID),
    Date.now(),
  );
  // No pop-ups while flying the simulator (it has its own focus and sounds).
  if (!fresh.length || document.hidden || CATCH.enc || app.querySelector('.sim, .sim-scan')) return;
  if (document.querySelector('.game')) return; // never interrupt a battle
  const best = fresh.sort((a, b) => RARITY_RANK[b.species.rarity] - RARITY_RANK[a.species.rarity] || distTo(a) - distTo(b))[0];
  kiteAlert(best, fresh.length);
}

let alertTimer = 0;
function kiteAlert(w: WildKite, count: number) {
  const r = RARITY_RANK[w.species.rarity];
  sfx.spawn(r);
  buzz(RUMBLE.spawn(r), S.save.settings.vibration);
  document.getElementById('kalert')?.remove();
  const d = Math.round(distTo(w));
  const inRange = d <= rangeM();
  // Travelling: the sound and buzz are enough, the pop-up would cover the guide.
  if (WORLD.journey && !inRange) return;
  const known = S.save.dexSeen.includes(w.species.id);
  const el = document.createElement('button');
  el.id = 'kalert';
  el.className = `kalert r-${w.species.rarity}`;
  el.innerHTML = `<img src="${speciesImg(w.species.id, 64)}" class="${known ? '' : 'sil'}" alt="" />
    <span class="grow"><b>${r >= 2 ? '✨ ' : ''}A wild ${known ? esc(w.species.name) : w.species.rarity + ' kite'} appeared!</b><br/>
    <small>${d} m ${bearingName(WORLD.pos!, w)} · ${inRange ? 'In range: tap to catch' : `Walk within ${Math.round(rangeM())} m to catch`}${count > 1 ? ` · +${count - 1} more` : ''}</small></span>`;
  el.addEventListener('click', () => {
    el.remove();
    if (!WORLD.view) return skyMap();
    if (inRange || distTo(w) <= rangeM()) tapWild(w);
  });
  app.appendChild(el);
  clearTimeout(alertTimer);
  alertTimer = window.setTimeout(() => el.remove(), 7000);
}

/** Connect to the shared catch board and watch the cells around the player. */
function syncCatches() {
  if (!WORLD.pos) return;
  if (!CATCH.board) {
    if (!CATCH.starting) void startCatches();
    return;
  }
  CATCH.board.watch(cellsFor(WORLD.pos.lat, WORLD.pos.lng));
}

async function startCatches() {
  const be = nearbyBackend();
  if (!be || be.kind !== 'firebase') return;
  CATCH.starting = true;
  try {
    const [{ fbConnect }, { firebaseCatches }] = await Promise.all([import('./net/fb'), import('./net/catches')]);
    const board = await firebaseCatches(fbConnect(FIREBASE_CONFIG, be.emulator));
    board.onChange = onCaughtElsewhere;
    CATCH.board = board;
    syncCatches();
  } catch (e) {
    console.warn('catches unavailable', e);
    // Try again in a minute (offline, or blocked).
    window.setTimeout(() => (CATCH.starting = false), 60_000);
    return;
  }
  CATCH.starting = false;
}

function onCaughtElsewhere(ids: Set<string>) {
  const visible = new Map(WORLD.wild.map((w) => [w.id, w]));
  let goneNear: WildKite | null = null;
  for (const id of ids) {
    if (CATCH.taken.has(id)) continue;
    CATCH.taken.add(id);
    const w = visible.get(id);
    if (w && !S.save.doneWild.includes(id) && distTo(w) <= 300) goneNear = w;
    if (CATCH.enc && CATCH.encId === id) CATCH.enc.gone('Another player caught it first!');
  }
  if (goneNear && !CATCH.enc) {
    sfx.gone();
    toast(`The ${S.save.dexSeen.includes(goneNear.species.id) ? goneNear.species.name : 'wild kite'} ${Math.round(distTo(goneNear))} m away was caught by another player`, 2800);
  }
  if (WORLD.view) {
    WORLD.wild = currentWild();
    WORLD.view.setWild(WORLD.wild);
  }
}

// Keep alerting while the app is open on other screens (home, collection...).
window.setInterval(() => {
  if (WORLD.view || !WORLD.pos || !WORLD.lastFix && WORLD.walk === 'gps') return;
  if (WORLD.walk === 'gps' && Date.now() - (WORLD.lastFix?.t ?? 0) > 5 * 60_000) return;
  WORLD.wild = currentWild();
  spawnAlerts(WORLD.wild);
}, 5000);

// ---------------------------------------------------------------- catch encounter

function hookCount(h: HookType) {
  return S.save.items[h];
}

async function encounter(w: WildKite, wantCatch: boolean) {
  if (!S.save.dexSeen.includes(w.species.id)) {
    S.save.dexSeen.push(w.species.id);
    persist();
  }
  if (S.mode === 'ar' && !(S.video && S.stream?.active)) {
    try {
      S.stream = await openCamera('environment');
      S.video = await attachVideo(S.stream);
    } catch {
      toast('Camera unavailable: you can watch in 2D, but catching needs AR', 3200);
      S.mode = '2d';
    }
  }
  // Catching happens in AR only; in 2D the kite can be watched.
  const canCatch = wantCatch && ((S.mode === 'ar' && !!S.video) || w.id === TUTORIAL_KITE_ID);
  const sp = w.species;
  const root = show(
    `<div class="game">
      <canvas class="main"></canvas>
      <div class="hud">
        <div class="top">
          <button class="round" id="run" aria-label="Run away">🏃</button>
          <div class="grow center">
            <div class="pill" style="display:inline-flex"><b>${esc(sp.name)}</b>&nbsp;Lv.${w.level}</div>
            <div class="small" style="margin-top:4px"><span class="rar" style="background:${RARITY_COLOR[sp.rarity]}">${sp.rarity}</span> ⚡ ${skyPower(sp, w.level)} SP</div>
          </div>
          <button class="help-btn" data-help="catch" aria-label="How to catch">?</button>
        </div>
        <div class="enc-msg hidden" id="msg"></div>
        ${
          canCatch
            ? `<div class="enc-hooks" id="hooks">
          ${(Object.keys(HOOKS) as HookType[]).map((h) => `<button class="power" data-hook="${h}"><b>${HOOKS[h].icon}</b>${HOOKS[h].name.split(' ')[0]} <span>x${hookCount(h)}</span></button>`).join('')}
        </div>
        <button class="enc-pull" id="pull" aria-label="Pull the string">🪢<b>PULL</b></button>
        <div class="enc-time small" id="etime"></div>
        <div class="hint enc-hint" style="bottom:calc(120px + var(--safe-bot))" id="hint">👆 Drag on the sky to fly your kite. Swing the 🪝 hook under it into the wild kite's string, then hold <b>PULL</b> to reel it in. When it flashes <b>!</b> ease off.</div>`
            : `<button class="btn blue enc-ar" id="go-ar">📷 Turn on AR to catch</button>
        <div class="hint enc-hint" style="bottom:calc(120px + var(--safe-bot))" id="hint">👀 Watching only. Drag on the sky to fly beside it. Catching needs AR.</div>`
        }
      </div>
    </div>`,
    { raw: true, keepCamera: true },
  );
  if (S.mode === '2d') stopCamera();
  keepVideoAlive(root);
  const handInfo = await ensureHand();
  if (handInfo.video && handInfo.mirror) {
    handInfo.video.className = 'hand-cam';
    $('.hud', root).appendChild(handInfo.video);
    void handInfo.video.play();
  }
  const canvas = $('canvas.main', root) as HTMLCanvasElement;
  if (!app.contains(canvas)) return;
  if (hookCount(WORLD.hook) <= 0) WORLD.hook = (Object.keys(HOOKS) as HookType[]).find((h) => hookCount(h) > 0) ?? 'hook';
  const hour = new Date().getHours();
  const enc = new Encounter(canvas, {
    wild: w,
    kite: kiteDefFor(S.save.selectedKite),
    canCatch,
    canHook: () => {
      if (CATCH.taken.has(w.id)) return 'Another player already caught it';
      if (WORLD.tooFast) return "You're moving too fast";
      // Stay within range while you catch (GPS can drift a little).
      if (WORLD.walk === 'gps' && distTo(w) > rangeM() * 1.25) return `Too far: get within ${Math.round(rangeM())} m to hook it`;
      return null;
    },
    mode: S.mode === 'ar' && S.video ? 'ar' : '2d',
    video: S.mode === 'ar' ? S.video : null,
    settings: S.save.settings,
    hand: handInfo.hand,
    handVideo: handInfo.video,
    handMirror: handInfo.mirror,
    seed: (Date.now() ^ 0x5bd1e995) >>> 0,
    theme: hour >= 18 || hour < 6 ? 'festival' : 'city',
    takeHook: () => {
      let h = WORLD.hook;
      if (hookCount(h) <= 0) h = (Object.keys(HOOKS) as HookType[]).find((x) => hookCount(x) > 0) ?? h;
      if (hookCount(h) <= 0) return null;
      S.save.items[h]--;
      persist();
      renderHooks();
      return h;
    },
  });
  (window as unknown as { __enc: Encounter }).__enc = enc;
  CATCH.enc = enc;
  CATCH.encId = w.id;
  S.cleanup.push(() => {
    enc.destroy();
    if (CATCH.enc === enc) CATCH.enc = null;
  });
  const pull = document.getElementById('pull');
  if (pull) {
    const on = (e: Event) => {
      e.preventDefault();
      enc.hold(true);
      pull.classList.add('on');
    };
    const off = () => {
      enc.hold(false);
      pull.classList.remove('on');
    };
    pull.addEventListener('pointerdown', on);
    pull.addEventListener('pointerup', off);
    pull.addEventListener('pointercancel', off);
    pull.addEventListener('pointerleave', off);
  }
  document.getElementById('go-ar')?.addEventListener('click', () => {
    S.mode = 'ar';
    S.save.preferredMode = 'ar';
    persist();
    enc.destroy();
    void encounter(w, true);
  });
  const etime = document.getElementById('etime');
  const renderHooks = () => {
    $$('[data-hook]', root).forEach((b) => {
      const h = b.dataset.hook as HookType;
      b.querySelector('span')!.textContent = `x${hookCount(h)}`;
      b.classList.toggle('active', h === WORLD.hook);
      (b as HTMLButtonElement).disabled = hookCount(h) <= 0;
    });
  };
  renderHooks();
  enc.setHook(WORLD.hook);
  $$('[data-hook]', root).forEach((b) =>
    b.addEventListener('click', () => {
      WORLD.hook = b.dataset.hook as HookType;
      enc.setHook(WORLD.hook);
      renderHooks();
      sfx.click();
    }),
  );
  const hint = $('#hint', root);
  const ht = window.setTimeout(() => (hint.style.opacity = '0'), 6000);
  S.cleanup.push(() => clearTimeout(ht));
  const msg = $('#msg', root);
  enc.onHud = (h) => {
    msg.classList.toggle('hidden', !h.message);
    if (h.message && msg.textContent !== h.message) msg.textContent = h.message;
    pull?.classList.toggle('warn', h.warn || h.yank);
    if (etime) etime.textContent = h.state === 'fly' ? `⏳ ${Math.ceil(h.timeLeft)}s` : '';
  };
  $('#run', root).addEventListener('click', () => enc.run());
  enc.onEnd = async (r) => {
    CATCH.enc = null;
    if (r.gone) {
      markWildDone(w.id);
      return home();
    }
    if (!canCatch) return home();
    markWildDone(w.id);
    if (r.caught) {
      // First catch wins: claim it so it disappears for everyone nearby.
      // Virtual explore is for practice: its catches stay on this phone.
      if (CATCH.board && WORLD.walk === 'gps' && w.id !== TUTORIAL_KITE_ID) {
        const res = await CATCH.board.claim(w);
        if (res === 'taken') {
          toast('So close! Another player landed it a moment before you', 3500);
          return home();
        }
      }
      return caughtScreen(w, r.throws);
    }
    if (r.throws > 0 && hookCount('hook') + hookCount('silver') + hookCount('gold') === 0) toast('Out of hooks: visit a Kite Stop 🎐', 3000);
    home();
  };
  enc.start();
}

function markWildDone(id: string) {
  const d = S.save.doneWild;
  if (!d.includes(id)) d.push(id);
  if (d.length > 400) d.splice(0, d.length - 400);
  persist();
}

function nearestPlaceName(): string {
  if (!WORLD.pos) return S.city.name;
  const osm = WORLD.places.filter((p) => p.osm).sort((a, b) => distTo(a) - distTo(b))[0];
  if (osm && distTo(osm) < 400) return osm.name;
  return nearestCity(WORLD.pos.lat, WORLD.pos.lng).name;
}

function caughtScreen(w: WildKite, throws: number) {
  const s = S.save;
  if (w.id === TUTORIAL_KITE_ID) {
    s.tutorial = 'done';
    WORLD.coachAfterCatch = true;
  }
  const sp = w.species;
  const isNew = !s.dexCaught.includes(sp.id);
  const kite: CaughtKite = { uid: Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36), species: sp.id, level: w.level, caughtAt: new Date().toISOString(), place: nearestPlaceName() };
  s.collection.push(kite);
  if (isNew) s.dexCaught.push(sp.id);
  const rarityBonus = { common: 0, uncommon: 20, rare: 60, epic: 150, legendary: 400 }[sp.rarity];
  const xp = 100 + (isNew ? 500 : 0) + (throws === 1 ? 50 : 0);
  reportScore(catchPoints(sp.rarity, isNew, throws === 1), 'solo', true);
  const coins = 15 + rarityBonus;
  s.xp += xp;
  s.coins += coins;
  if (!s.badges.includes('first-flight')) s.badges.push('first-flight');
  if (s.collection.length >= 10 && !s.badges.includes('collector')) s.badges.push('collector');
  persist();
  show(`
    <div class="stack center" style="padding-top:4vh">
      <div class="victory">Gotcha!</div>
      <img src="${speciesImg(sp.id, 200)}" alt="" style="width:170px;height:238px;object-fit:contain;margin:0 auto;filter:drop-shadow(0 10px 30px ${sp.tail}88)" />
      <h2>${esc(sp.name)}</h2>
      <div><span class="rar" style="background:${RARITY_COLOR[sp.rarity]}">${sp.rarity}</span> &nbsp;Lv.${w.level} · ⚡ ${skyPower(sp, w.level)} SP</div>
      ${isNew ? '<div class="card">📖 New Kite Dex entry! +500 XP</div>' : ''}
      ${throws === 1 ? '<div class="small muted">First-hook bonus +50 XP</div>' : ''}
      <div class="rewards"><div><b>⭐</b>+${xp} XP</div><div><b>🪙</b>+${coins}</div><div><b>📍</b>${esc(kite.place)}</div></div>
      <p class="muted small">${esc(sp.blurb)}</p>
      <button class="btn block" id="map">Back to Sky Map</button>
      <div class="row"><button class="btn ghost grow" id="view">View Kite</button><button class="btn purple grow" id="share">Share</button></div>
    </div>`);
  $('#map').addEventListener('click', home);
  $('#view').addEventListener('click', () => kiteDetail(kite));
  $('#share').addEventListener('click', () => {
    S.save.selectedKite = 'c:' + kite.uid;
    void share(skyPower(sp, w.level), `I caught a ${sp.name}!`);
  });
}

// ---------------------------------------------------------------- stops & arenas

function sheet(html: string): HTMLElement {
  const ov = document.createElement('div');
  ov.className = 'overlay sheet';
  ov.innerHTML = `<div class="card stack center">${html}</div>`;
  app.appendChild(ov);
  const close = () => ov.remove();
  S.cleanup.push(close);
  ov.addEventListener('click', (e) => e.target === ov && close());
  ov.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  return ov;
}

function fmtWait(ms: number) {
  const m = Math.ceil(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`;
}

function stopSheet(p: Place) {
  const d = distTo(p);
  const until = S.save.stopCooldown[p.id] ?? 0;
  const wait = until - Date.now();
  const near = d <= rangeM();
  const ov = sheet(`
    <div class="stop-orb ${wait > 0 ? 'cool' : ''}">🎐</div>
    <h2>${esc(p.name)}</h2>
    <div class="muted small">${p.osm ? 'Kite Stop · OpenStreetMap landmark' : 'Kite Stop · virtual'} · ${Math.round(d)} m</div>
    <div id="loot"></div>
    <button class="btn block" id="spin" ${!near || wait > 0 || WORLD.tooFast ? 'disabled' : ''}>${wait > 0 ? `Refills in ${fmtWait(wait)}` : near ? '🌀 Spin for supplies' : `Get within ${Math.round(rangeM())} m`}</button>
    <button class="btn ghost block" data-close>Close</button>`);
  ov.querySelector('#spin')!.addEventListener('click', (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    const r = Math.random;
    const hooks = 3 + Math.floor(r() * 3);
    const silver = r() < 0.3 ? 1 + Math.floor(r() * 2) : 0;
    const gold = trainerLevel() >= 3 && r() < 0.08 ? 1 : 0;
    const coins = 10 + Math.floor(r() * 21);
    const s = S.save;
    s.items.hook += hooks;
    s.items.silver += silver;
    s.items.gold += gold;
    s.coins += coins;
    s.xp += 50;
    s.stopCooldown[p.id] = Date.now() + STOP_COOLDOWN_MS;
    // Forget long-expired cooldowns.
    for (const [k, v] of Object.entries(s.stopCooldown)) if (v < Date.now() - 864e5) delete s.stopCooldown[k];
    persist();
    sfx.star();
    buzz([20, 30, 20], s.settings.vibration);
    ov.querySelector('.stop-orb')!.classList.add('spin');
    ov.querySelector('#loot')!.innerHTML = `<div class="rewards" style="margin-top:8px"><div><b>🪝</b>+${hooks}</div>${silver ? `<div><b>⚪</b>+${silver}</div>` : ''}${gold ? `<div><b>🟡</b>+${gold}</div>` : ''}<div><b>🪙</b>+${coins}</div><div><b>⭐</b>+50</div></div>`;
    btn.textContent = `Refills in ${fmtWait(STOP_COOLDOWN_MS)}`;
    updateTopbar();
    refreshWorld();
  });
}

function updateTopbar() {
  const c = document.getElementById('coins');
  if (c) c.textContent = String(S.save.coins);
  const h = document.getElementById('hooks');
  if (h) h.textContent = String(S.save.items.hook + S.save.items.silver + S.save.items.gold);
}

const CHAMPIONS = ['Raju Manja', 'Sky Rani', 'Captain Dor', 'Pench Master', 'Udaan Queen', 'Kaipo King', 'Firki Fox', 'Lapet Legend'];

function arenaChampion(p: Place): { bot: BotDef; kite: KiteDef; level: number; speciesId: string } {
  let h = 0;
  for (const ch of p.id) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  const strong = SPECIES.filter((x) => x.rarity !== 'common');
  const sp = strong[h % strong.length];
  const level = Math.max(3, Math.min(35, trainerLevel() * 2 + (h % 7)));
  const name = CHAMPIONS[(h >>> 3) % CHAMPIONS.length];
  const kite: KiteDef = { id: 's:' + sp.id, name: sp.name, colors: sp.colors, tail: sp.tail, price: 0, ...kiteStats(sp, level) };
  return { bot: { name, avatar: '🧑‍✈️', kite: 'rainbow', skill: Math.min(0.85, 0.35 + level / 70) }, kite, level, speciesId: sp.id };
}

function arenaSheet(p: Place) {
  const d = distTo(p);
  const near = d <= rangeM();
  const until = S.save.arenaCooldown[p.id] ?? 0;
  const wait = until - Date.now();
  const ch = arenaChampion(p);
  const mine = kiteDefFor(S.save.selectedKite);
  const myPower = S.save.selectedKite.startsWith('c:') ? skyPower(speciesById(S.save.collection.find((c) => 'c:' + c.uid === S.save.selectedKite)?.species ?? 'patang'), S.save.collection.find((c) => 'c:' + c.uid === S.save.selectedKite)?.level ?? 1) : Math.round((mine.agility + mine.lift + mine.stability + mine.stringControl) * 62);
  const ov = sheet(`
    <div style="font-size:52px">🏟️</div>
    <h2>${esc(p.name)}</h2>
    <div class="muted small">Sky Arena · ${p.osm ? 'real park' : 'virtual'} · ${Math.round(d)} m</div>
    <div class="row" style="justify-content:center;gap:16px;margin:6px 0">
      <div><img src="${kiteImg(S.save.selectedKite, 70)}" style="width:60px;height:84px;object-fit:contain" alt="" /><div class="small"><b>You</b><br/>⚡ ${myPower}</div></div>
      <div style="font-size:30px;font-weight:900;font-style:italic;color:var(--gold)">VS</div>
      <div><img src="${speciesImg(ch.speciesId, 70)}" style="width:60px;height:84px;object-fit:contain" alt="" /><div class="small"><b>${esc(ch.bot.name)}</b><br/>⚡ ${skyPower(speciesById(ch.speciesId), ch.level)}</div></div>
    </div>
    <div class="small muted">Beat the champion's ${esc(ch.kite.name)} (Lv.${ch.level}) in a string duel. Win: +200 🪙, +3 🟡 Golden Hooks, +400 XP.</div>
    <button class="btn block" id="fight" ${!near || wait > 0 || WORLD.tooFast ? 'disabled' : ''}>${wait > 0 ? `Arena rests ${fmtWait(wait)}` : near ? '⚔️ Battle' : `Get within ${Math.round(rangeM())} m`}</button>
    <button class="btn ghost block" id="pick">Change battle kite</button>
    <button class="btn ghost block" data-close>Close</button>`);
  ov.querySelector('#pick')!.addEventListener('click', () => dexScreen('mine'));
  ov.querySelector('#fight')!.addEventListener('click', () => {
    const L: LevelDef = {
      id: 0,
      title: p.name,
      subtitle: 'Sky Arena',
      theme: 'battle',
      kind: 'duel',
      goalCoins: 0,
      duration: 75,
      wind: { base: 0.12, gust: 0.22, turbulence: 0.3 },
      bots: [ch.bot],
      powerUps: true,
      reward: 0,
      hint: 'Turn the nose so your string crosses theirs, then PULL to saw. Opening? Pull again to cut. Losing? RELEASE. Astra glowing? Tap it!',
    };
    const go = () => play(L, { bot: ch.bot, botKite: ch.kite, arena: p });
    if (S.mode === 'ar' && !(S.video && S.stream?.active)) permissionScreen(go);
    else go();
  });
}

function arenaResult(p: Place, r: GameResult, bot: BotDef) {
  const s = S.save;
  s.games++;
  if (r.reason !== 'quit') reportScore(r.score + (r.won ? 1500 : 0), 'solo', r.won);
  if (r.won) {
    s.wins++;
    s.arenaWins++;
    s.coins += 200 + r.coins;
    s.items.gold += 3;
    s.xp += 400;
    s.arenaCooldown[p.id] = Date.now() + ARENA_COOLDOWN_MS;
    if (r.reason === 'cut' && !s.badges.includes('first-cut')) s.badges.push('first-cut');
    if (s.arenaWins >= 5 && !s.badges.includes('champion')) s.badges.push('champion');
  } else {
    s.coins += r.coins;
    s.xp += 50;
    s.arenaCooldown[p.id] = Date.now() + ARENA_LOSS_COOLDOWN_MS;
  }
  s.totalScore += r.score;
  s.bestScore = Math.max(s.bestScore, r.score);
  s.history.unshift({ date: new Date().toISOString(), level: 0, score: r.score, won: r.won, mode: S.mode });
  s.history = s.history.slice(0, 30);
  persist();
  show(`
    <div class="stack center" style="padding-top:4vh">
      <div class="trophy">${r.won ? '🏆' : '🪁'}</div>
      <div class="victory">${r.won ? 'Arena Won!' : 'Defeated'}</div>
      <div class="muted">${esc(p.name)} · vs ${esc(bot.name)}</div>
      <div class="card"><div class="muted small">Score</div><div style="font-size:42px;font-weight:900">${r.score}</div></div>
      ${r.won ? `<div class="rewards"><div><b>🪙</b>+${200 + r.coins}</div><div><b>🟡</b>+3</div><div><b>⭐</b>+400</div></div>` : '<p class="muted small">Power up your kite or catch a stronger one, then come back in 5 minutes.</p>'}
      <button class="btn block" id="map">Back to Sky Map</button>
    </div>`);
  $('#map').addEventListener('click', home);
}

// ---------------------------------------------------------------- collection, dex & bag

function dexScreen(tab: 'mine' | 'dex') {
  const s = S.save;
  show(`${header('Kites', 'kites')}
    <div class="tabs" style="margin-bottom:12px"><button data-t="mine" class="${tab === 'mine' ? 'on' : ''}">My Kites (${s.collection.length})</button><button data-t="dex" class="${tab === 'dex' ? 'on' : ''}">Kite Dex ${s.dexCaught.length}/${SPECIES.length}</button></div>
    <div id="body"></div>`);
  onBack();
  $$('[data-t]').forEach((b) => b.addEventListener('click', () => dexScreen(b.dataset.t as 'mine' | 'dex')));
  const body = $('#body');
  if (tab === 'mine') {
    const list = [...s.collection].sort((a, b) => skyPower(speciesById(b.species), b.level) - skyPower(speciesById(a.species), a.level));
    body.innerHTML = list.length
      ? `<div class="kgrid">${list
          .map((c) => {
            const sp = speciesById(c.species);
            const sel = s.selectedKite === 'c:' + c.uid;
            return `<button class="kcell ${sel ? 'sel' : ''}" data-uid="${c.uid}"><span class="pw">⚡${skyPower(sp, c.level)}</span><img src="${speciesImg(sp.id, 80)}" alt="" /><b>${esc(sp.name)}</b><span class="small muted">Lv.${c.level}${sel ? ' · ⚔️' : ''}</span></button>`;
          })
          .join('')}</div>`
      : '<div class="card center stack"><p>No kites yet!</p><p class="muted small">Go to the Sky Map, walk up to a wild kite, turn on AR and snag it with your hook.</p></div>';
    $$('[data-uid]', body).forEach((b) => b.addEventListener('click', () => kiteDetail(s.collection.find((c) => c.uid === b.dataset.uid)!)));
  } else {
    body.innerHTML = `<div class="kgrid">${SPECIES.map((sp, i) => {
      const caught = s.dexCaught.includes(sp.id);
      const seen = caught || s.dexSeen.includes(sp.id);
      return `<div class="kcell ${caught ? '' : 'off'}"><span class="pw">#${String(i + 1).padStart(3, '0')}</span><img src="${speciesImg(sp.id, 80)}" class="${seen ? '' : 'sil'}" alt="" /><b>${seen ? esc(sp.name) : '???'}</b><span class="rar" style="background:${RARITY_COLOR[sp.rarity]}">${sp.rarity}</span></div>`;
    }).join('')}</div>`;
  }
}

function kiteDetail(c: CaughtKite) {
  const s = S.save;
  const sp = speciesById(c.species);
  const st = kiteStats(sp, c.level);
  const cost = powerUpCost(c.level);
  const sel = s.selectedKite === 'c:' + c.uid;
  const bar = (label: string, v: number) => `<div class="stat"><span>${label}</span><div class="meter gold"><i style="width:${Math.round(v * 100)}%"></i></div></div>`;
  show(`${header(esc(sp.name))}
    <div class="stack center">
      <img src="${speciesImg(sp.id, 180)}" alt="" style="width:150px;height:210px;object-fit:contain;margin:0 auto" />
      <div><span class="rar" style="background:${RARITY_COLOR[sp.rarity]}">${sp.rarity}</span> &nbsp;<b>Lv.${c.level}</b> · ⚡ <b>${skyPower(sp, c.level)}</b> SP</div>
      <div class="card stack" style="text-align:left">${bar('Agility', st.agility)}${bar('Lift', st.lift)}${bar('Stability', st.stability)}${bar('String', st.stringControl)}</div>
      <p class="muted small">${esc(sp.blurb)}<br/>Caught at ${esc(c.place)} on ${new Date(c.caughtAt).toLocaleDateString()}.</p>
      <button class="btn block" id="up" ${c.level >= MAX_LEVEL || s.coins < cost ? 'disabled' : ''}>${c.level >= MAX_LEVEL ? 'Max level' : `⬆ Power Up · 🪙 ${cost}`}</button>
      <button class="btn blue block" id="sel" ${sel ? 'disabled' : ''}>${sel ? '⚔️ Battle kite' : 'Set as battle kite'}</button>
      <button class="btn ghost block" id="rel" ${sel ? 'disabled' : ''}>Release (+🪙 ${10 + c.level * 2})</button>
    </div>`);
  onBack(() => dexScreen('mine'));
  $('#up').addEventListener('click', () => {
    if (s.coins < cost || c.level >= MAX_LEVEL) return;
    s.coins -= cost;
    c.level++;
    persist();
    sfx.power();
    kiteImgCache.clear();
    kiteDetail(c);
  });
  $('#sel').addEventListener('click', () => {
    s.selectedKite = 'c:' + c.uid;
    persist();
    toast(`${sp.name} is your battle kite`);
    kiteDetail(c);
  });
  $('#rel').addEventListener('click', () => {
    if (!confirm(`Release ${sp.name} (Lv.${c.level})?`)) return;
    s.collection = s.collection.filter((x) => x.uid !== c.uid);
    s.coins += 10 + c.level * 2;
    persist();
    dexScreen('mine');
  });
}

function bagScreen() {
  const s = S.save;
  const offers: { item: HookType; qty: number; price: number }[] = [
    { item: 'hook', qty: 10, price: 100 },
    { item: 'silver', qty: 5, price: 150 },
    { item: 'gold', qty: 3, price: 250 },
  ];
  show(`${header('Bag', 'bag')}
    <div class="row" style="margin-bottom:12px"><span class="pill">🪙 ${s.coins}</span><span class="pill">🚶 ${(s.walkedM / 1000).toFixed(2)} km</span></div>
    <div class="stack">
      ${(Object.keys(HOOKS) as HookType[]).map((h) => `<div class="card row"><span style="font-size:30px">${HOOKS[h].icon}</span><div class="grow"><b>${HOOKS[h].name}</b><div class="muted small">${HOOKS[h].mult}× catch power</div></div><b style="font-size:22px">x${s.items[h]}</b></div>`).join('')}
    </div>
    <h3 style="margin:18px 0 10px">Shop</h3>
    <div class="stack">
      ${offers.map((o, i) => `<div class="card row"><span style="font-size:26px">${HOOKS[o.item].icon}</span><div class="grow"><b>${o.qty} × ${HOOKS[o.item].name}</b></div><button class="btn sm" data-buy="${i}" ${s.coins < o.price ? 'disabled' : ''}>🪙 ${o.price}</button></div>`).join('')}
    </div>
    <p class="muted small center" style="margin-top:14px">Tip: spin 🎐 Kite Stops for free hooks, and walk 1 km for a bonus.</p>`);
  onBack();
  $$('[data-buy]').forEach((b) =>
    b.addEventListener('click', () => {
      const o = offers[Number(b.dataset.buy)];
      if (s.coins < o.price) return;
      s.coins -= o.price;
      s.items[o.item] += o.qty;
      persist();
      sfx.coin();
      bagScreen();
    }),
  );
}

function menuSheet() {
  const ov = sheet(`
    <h2>Menu</h2>
    <div class="mode-switch" style="width:100%">
      <button data-mode="ar" class="${S.mode === 'ar' ? 'on' : ''}">📷 AR Camera</button>
      <button data-mode="2d" class="${S.mode === '2d' ? 'on' : ''}">🌤️ 2D</button>
    </div>
    <div class="menu-grid">
      <button data-m="friends" class="hot"><span>🤝</span>Friend Battle</button>
      <button data-m="sim" class="hot sim-hot"><span>🌬️</span>Realistic Kite Simulator</button>
      <button data-m="campaign"><span>🎯</span>Training</button>
      <button data-m="dex"><span>📖</span>Kite Dex</button>
      <button data-m="shop"><span>🪁</span>Kite Shop</button>
      <button data-m="board"><span>🏆</span>Ranks</button>
      <button data-m="profile"><span>👤</span>Profile</button>
      <button data-m="settings"><span>⚙️</span>Settings</button>
      <button data-m="free"><span>🎈</span>Free Flight</button>
    </div>
    <button class="btn ghost block" data-close>Close</button>`);
  ov.querySelectorAll<HTMLElement>('[data-mode]').forEach((b) =>
    b.addEventListener('click', () => {
      S.mode = b.dataset.mode as 'ar' | '2d';
      S.save.preferredMode = S.mode;
      persist();
      ov.querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('on', x === b));
      sfx.click();
    }),
  );
  const acts: Record<string, () => void> = {
    friends: () => friendBattle(),
    sim: simulator,
    campaign,
    dex: () => dexScreen('dex'),
    shop: () => kiteScreen(home),
    board: leaderboard,
    profile,
    settings: settingsScreen,
    free: () => startLevel({ ...LEVELS[0], id: 0, title: 'Free Flight', subtitle: 'Just fly', goalCoins: 9999, duration: 120, powerUps: true, reward: 0, hint: 'Relax and fly. Hold left or right to turn the nose, PULL to dart, and keep grabbing blue wind orbs for fuel.' }),
  };
  ov.querySelectorAll<HTMLElement>('[data-m]').forEach((b) => b.addEventListener('click', () => (sfx.click(), acts[b.dataset.m!]())));
}



// ---------------------------------------------------------------- help, coach & tutorial

type HelpTopic = 'map' | 'catch' | 'battle' | 'fly' | 'friend' | 'kites' | 'bag';
const HELP: Record<HelpTopic, { icon: string; title: string; lines: string[] }> = {
  map: {
    icon: '🗺️',
    title: 'The Sky Map',
    lines: [
      '🪁 Wild kites fly around you. Walk close (or use the arrows) and tap one to catch it.',
      '🎐 <b>Kite Stops</b>: spin for free hooks and coins every 5 minutes.',
      '🏟️ <b>Sky Arenas</b>: beat the champion kite for big rewards.',
      '⚔️ <b>Battle</b>: fight a friend live, or practise against the computer.',
      '⭐ Your <b>Rank</b> goes up as you catch kites and win battles.',
    ],
  },
  catch: {
    icon: '🪝',
    title: 'Catching kites',
    lines: [
      '📷 Catching needs <b>AR</b> (camera on). In 2D you can see wild kites on the map and watch them, but not hook them.',
      '📍 Get within range (the circle around you on the map). Kites further away show on the map but can\'t be caught yet.',
      '👆 Drag on the sky to fly <b>your</b> kite. A 🪝 hook swings under it: steer it into the wild kite\'s trailing string to snag it. Each snag uses one hook.',
      '🪢 Hold <b>PULL</b> to reel it in. When it flashes <b>!</b> it\'s about to yank: let go until the yank passes, or the strain snaps your line.',
      '⚪ Silver and 🟡 Golden hooks grab from further away, reel faster and hold harder. Get hooks at Kite Stops.',
      '📳 Your phone buzzes and chimes when a wild kite appears nearby. Everyone close by sees the same kites, and once someone catches one it\'s gone for everybody.',
    ],
  },
  battle: {
    icon: '✂️',
    title: 'Kite battle',
    lines: [
      '◀ ▶ Hold the <b>left or right side</b> of the sky to turn your kite\'s nose. It flies where the nose points, like a real patang. Hold <b>⬇ PULL</b> (khench) to reel in hard: faster, and you saw harder.',
      '🪁 You fly a kite, not a fighter: <b>mashing buttons loses</b>. Every attack can be answered.',
      '✖️ Steer so your string <b>crosses</b> theirs, then hold <b>🪚 Pull</b> to <b>strike</b> (your string glows orange). Their string glowing <b>red</b> = a strike is coming at you.',
      '↺ <b>Quick turn</b>: swing your kite\'s nose hard the other way just before a strike lands to dodge it. The attacker is left <b>over-extended</b> and you get an <b>OPENING</b>.',
      '✂️ <b>Counterattack</b>: during your opening, a fresh <b>PULL</b> (or a sharp <b>RELEASE</b>) while the strings cross is a <b>clean cut</b>. A critical kite (75%+ damage) can also be cut cleanly.',
      '🪢 <b>⬆ RELEASE (Dheel)</b> lets line out: your kite spins freely and their saw barely hurts, but you cannot saw. Line you pull in or let out stays that way. The <b>reel</b> in the middle sets the line length: hold <b>−</b> to wind in (a short line is quick and agile), hold <b>+</b> to let out (up to 96 m: the kite flies far away, high and small, and drifts more slowly), or spin it. A tap on <b>PULL</b> is a <b>tug</b> that lifts the kite.',
      '🧵 <b>String tension</b>: keep the needle in the <b>green</b>. Slack = poor control and a weak saw. Too tight = stiff turns and a string that takes extra damage. Optimal = best combat power.',
      '🌬️ <b>Wind</b>: strong wind makes kites faster, side wind pushes you, and <b>gusts</b> (warned on screen) hit everyone at the same moment. Fly <b>upwind of and above</b> the rival for a sawing edge. Air near buildings is <b>rough</b>: kites shake there.',
      '🩹 <b>Damage</b>: 0–25% normal · 25–50% slight wobble · 50–75% hard to control · 75–100% critical. At 100% your string is cut. In <b>✂️ Elimination</b> rules (Settings) one clean cut wins.',
      '🎭 <b>Styles</b>: ⚔️ Aggressive hits hard but burns fuel. 🛡️ Defensive survives longer but hits softer. 🎯 Tactical is balanced, with the hardest counter-cuts, but its openings are short.',
      '🏃 <b>Run</b> with the ◀🏃 ▶🏃 buttons (keys Q / E). The string drags your kite after you. Run <b>away</b> from your kite and the string tightens and it climbs; run <b>towards</b> it and the line goes slack and it sinks. Your flyer acts out every move: lunging on an attack, bracing when a strike is coming, ducking on a dodge.',
      '🏠 You stand in the bottom-left corner on your own <b>rooftop</b>, your rival bottom-right. You can only run within your rooftop (flags mark the edges), and you stay put unless you hold a run button.',
      '👀 All the status is in the strip at the top. Anything a kite flies behind turns see-through.',
      '🔄 <b>360° Battle Sky</b> (Settings, off by default): the sky goes all the way round. Turn your phone to look around; red arrows on the screen edge show where the rival is. Off: a fixed battlefield with edges.',
      '🔥 <b>Astra</b> fills as you saw, cut and grab fuel. When it glows, tap it: 5 seconds of double-strength string.',
      '💨 Keep an eye on <b>Air fuel</b>. Fly through blue wind orbs to refill, or your kite loses lift.',
      '⌨️ Keyboard: A/D turn the nose · W/S reel in/out · Q/E run · J pull · L release · Space tug · U power · I astra · P pause. 🎮 Gamepads work too (left stick turns and reels, right stick runs).',
    ],
  },
  fly: {
    icon: '🪁',
    title: 'Flying your kite',
    lines: [
      '◀ ▶ Hold the <b>left or right side</b> of the sky to turn the nose. The kite flies where its nose points, so turns swoop like a real patang.',
      '💨 Kites fly on <b>Air fuel</b>. It slowly runs down; fly through the swirling <b>blue wind orbs</b> to refill. Empty = the kite sinks.',
      '⬇ Hold <b>PULL</b> to reel in and dart along the nose (burns more fuel). A quick tap is a <b>tug</b> that jerks it up. Point the nose down and pull to <b>dive</b>. Hold <b>⬆ RELEASE</b> to let the line out, or hold <b>−</b> / <b>+</b> on the <b>reel</b>.',
      '🏃 Hold ◀🏃 or ▶🏃 (Q / E) to run along your rooftop (your flyer never moves on their own). Running away from the kite lifts it like a launch run; running towards it lets it drop. The string drags the kite after you.',
      '🪙 Fly through coins to collect them before the time runs out.',
      '⌨️ Keyboard: WASD steer · Q/E run · J pull · Space tug · Shift dive · L dheel. 🎮 Gamepads work too.',
    ],
  },
  friend: {
    icon: '🤝',
    title: 'Friend Battle',
    lines: [
      '➕ One player taps <b>Create Room</b> and shares the 5-letter code.',
      '🔑 The other taps <b>Join</b> and types the code. Both phones need internet.',
      '✋ The friend taps <b>Ready</b>, then the room creator taps <b>Start</b>.',
      '⚔️ Same rules as every battle: cross strings, strike, dodge, counter-cut. 90 seconds per round.',
      '🎭 Each player picks a fighting style in the lobby. The room creator picks the rules (🩹 Durability or ✂️ Elimination).',
      '🌬️ Both phones get exactly the same wind and gusts.',
    ],
  },
  kites: {
    icon: '📖',
    title: 'Your kites',
    lines: [
      '🪁 Every kite you catch is kept here. "Kite Dex" shows which kinds you have found.',
      '⬆️ <b>Kite Lv</b> makes a kite stronger (⚡ Sky Power). Power it up with coins.',
      '⚔️ marks the kite you battle with. Tap a kite to choose it.',
    ],
  },
  bag: {
    icon: '🎒',
    title: 'Your bag',
    lines: ['🪝 Hooks are used to catch kites. Better hooks catch more easily.', '🪙 Buy hooks with coins, or get them free at 🎐 Kite Stops.'],
  },
};

function helpSheet(topic: HelpTopic) {
  const h = HELP[topic];
  sheet(`
    <div style="font-size:46px">${h.icon}</div>
    <h2>${h.title}</h2>
    <div class="help-lines">${h.lines.map((l) => `<p>${l}</p>`).join('')}</div>
    <button class="btn block" data-close>Got it</button>`);
}

// One listener for every "?" button in the app.
app.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-help]');
  if (!b) return;
  e.stopPropagation();
  sfx.click();
  helpSheet(b.dataset.help as HelpTopic);
});

const TUTORIAL_KITE_ID = 'tutorial-first-kite';
const PRACTICE_BOT: BotDef = { name: 'Coach Kiran', avatar: '🧑‍🏫', kite: 'rainbow', skill: 0.12 };
const TUT_FLY: LevelDef = { ...LEVELS[0], id: 0, title: 'First Flight', goalCoins: 5, duration: 60, powerUps: false, reward: 0, hint: '' };
const TUT_CUT: LevelDef = { ...LEVELS[2], id: 0, title: 'Practice Duel', duration: 60, bots: [PRACTICE_BOT], reward: 0, hint: '' };

/** Coach bubble on the Sky Map during and right after the tutorial. */
function updateCoach() {
  const el = document.getElementById('coach');
  if (!el) return;
  let html = '';
  if (S.save.tutorial === 'map') html = '🪁 A wild kite is right next to you! <b>Tap it</b> to catch it.';
  else if (WORLD.coachAfterCatch) html = 'Great catch! 🎐 Spin <b>Kite Stops</b> for free hooks, or tap <b>⚔️ Battle</b> to fight. Tap <b>?</b> any time for help.';
  el.classList.toggle('hidden', !html);
  if (html && el.dataset.html !== html) {
    el.dataset.html = html;
    el.innerHTML = `<span>${html}</span>${S.save.tutorial === 'map' ? '' : '<button aria-label="Close">✕</button>'}`;
    el.querySelector('button')?.addEventListener('click', () => {
      WORLD.coachAfterCatch = false;
      updateCoach();
    });
  }
}

/** The guided first run: fly → cut → catch, about 90 seconds in all. */
function tutorialCard(note = '') {
  const step = S.save.tutorial;
  if (step !== 'fly' && step !== 'cut') return home();
  const fly = step === 'fly';
  const bullets = fly
    ? ['◀ ▶ Hold the <b>left or right side</b> to turn the nose', '💨 Fly through <b>blue wind orbs</b>: they are your <b>air fuel</b>', '⬇ Hold <b>PULL</b> to dart along the nose, tap it to <b>tug</b> up', '🪙 Grab <b>5 coins</b>']
    : ['✖️ Turn the nose so your string <b>crosses</b> the coach\'s string', '⬇ Hold <b>PULL</b> to saw: a <b>green</b> ring means you\'re winning', '✂️ Opening? Let go and <b>PULL again</b> to cut', '⬆ Losing? Hold <b>RELEASE</b>. 🔥 Tap <b>Astra</b> when it glows'];
  show(`
    <div class="stack center" style="padding-top:3vh">
      <div class="tut-steps">${[1, 2, 3].map((i) => `<i class="${i <= (fly ? 1 : 2) ? 'on' : ''}"></i>`).join('')}</div>
      <div class="muted small">Step ${fly ? 1 : 2} of 3</div>
      ${note ? `<div class="card small">${note}</div>` : ''}
      <div class="big-icon">${fly ? '🪁' : '✂️'}</div>
      <h2>${fly ? 'Fly your kite' : 'Cut a kite'}</h2>
      <div class="card stack tut-list">${bullets.map((b) => `<div>${b}</div>`).join('')}</div>
      <button class="btn block" id="go" data-click>${fly ? "Let's fly ▶" : 'Start practice duel ▶'}</button>
      <button class="link" id="skip">Skip tutorial</button>
    </div>`);
  $('#skip').addEventListener('click', () => {
    S.save.tutorial = 'done';
    persist();
    home();
  });
  $('#go').addEventListener('click', () =>
    withCamera(() =>
      fly
        ? void play(TUT_FLY, { tutorial: 'fly', tips: ['🪁 Tap LAUNCH: your helper lets go and the wind takes the kite up', '◀ ▶ Hold the left or right side to turn the nose (or tilt the phone: Settings)', '💨 Grab the blue wind orbs: they are your air fuel', '⬇ Hold PULL to dart · tap PULL to tug up', '🧵 Hold the reel: − winds line in, + lets it out', '🪙 Fly through 5 coins!'] })
        : void play(TUT_CUT, { tutorial: 'cut', bot: PRACTICE_BOT, tips: ['✖️ Steer so the strings cross', '🔄 Lost the rival? Follow the red arrow', '🪚 Hold PULL to strike and saw: green ring = winning', '🧵 Keep the tension needle in the green', '⚠️ Red string = strike coming: turn the nose hard!', '✂️ Dodged? PULL again now for a clean cut', '⬆ Losing? Hold RELEASE to let line out', '🔥 Astra glowing? Tap it!'] }),
    ),
  );
}

function tutorialAfter(step: 'fly' | 'cut', r: GameResult) {
  if (step === 'fly') {
    S.save.tutorial = 'cut';
    persist();
    return tutorialCard(r.won ? `🎉 ${r.coins} coins! You can fly.` : `You got ${r.coins} coins. Nice try, you'll get better fast!`);
  }
  S.save.tutorial = 'map';
  S.save.coins += 100;
  persist();
  show(`
    <div class="stack center" style="padding-top:3vh">
      <div class="tut-steps"><i class="on"></i><i class="on"></i><i class="on"></i></div>
      <div class="muted small">Step 3 of 3</div>
      <div class="card small">${r.won ? '✂️ You cut the coach\'s kite!' : 'Good effort! Battles get easier with practice.'} +100 🪙</div>
      <div class="big-icon">🗺️</div>
      <h2>Explore the Sky Map</h2>
      <div class="card stack tut-list">
        <div>🪁 <b>Wild kites</b> appear around you. Tap one to catch it.</div>
        <div>🎐 <b>Kite Stops</b> give free hooks.</div>
        <div>⚔️ <b>Battle</b> friends live, or practise against the computer.</div>
        <div>❓ Tap <b>?</b> on any screen for help.</div>
      </div>
      <button class="btn block" id="go" data-click>Open the map ▶</button>
    </div>`);
  $('#go').addEventListener('click', home);
}

/** ⚔️ Battle button on the map: all the ways to fight in one place. */
// ---------------------------------------------------------------- fighting styles

/** Each AI rival keeps one fighting style, picked from its name. */
function aiStyle(bot: BotDef): Style {
  let h = 0;
  for (const c of bot.name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (['aggressive', 'defensive', 'tactical'] as const)[h % 3];
}

/** Three chips for picking a fighting style; saves the choice. */
function stylePickerHtml(): string {
  const cur = S.save.style;
  return `<div class="style-pick" role="radiogroup" aria-label="Fighting style">${(Object.keys(STYLES) as Style[])
    .map((k) => {
      const d = STYLES[k];
      return `<button class="style-chip${k === cur ? ' on' : ''}" data-style="${k}" role="radio" aria-checked="${k === cur}"><b>${d.icon} ${d.name}</b><small class="plus">+ ${d.plus}</small><small class="minus">− ${d.minus}</small></button>`;
    })
    .join('')}</div>`;
}
function bindStylePicker(root: ParentNode, onChange?: (s: Style) => void) {
  root.querySelectorAll<HTMLButtonElement>('[data-style]').forEach((b) =>
    b.addEventListener('click', () => {
      const st = b.dataset.style;
      if (!isStyle(st)) return;
      sfx.click();
      S.save.style = st;
      persist();
      root.querySelectorAll<HTMLButtonElement>('[data-style]').forEach((o) => {
        o.classList.toggle('on', o === b);
        o.setAttribute('aria-checked', String(o === b));
      });
      onChange?.(st);
    }),
  );
}
function rulesToggleHtml(): string {
  const r = S.save.settings.battleRules;
  return `<div class="rules-pick"><span class="muted small">Battle rules</span><div class="row">
    <button class="btn sm ${r === 'durability' ? '' : 'ghost'}" data-rules="durability">🩹 Durability</button>
    <button class="btn sm ${r === 'elimination' ? '' : 'ghost'}" data-rules="elimination">✂️ Elimination</button></div>
    <small class="muted" id="rules-desc">${r === 'durability' ? 'Damage builds up 0→100%. At 100% the string is cut.' : 'One clean cut ends the battle instantly.'}</small></div>`;
}
function bindRulesToggle(root: ParentNode, onChange?: () => void) {
  root.querySelectorAll<HTMLButtonElement>('[data-rules]').forEach((b) =>
    b.addEventListener('click', () => {
      const r = b.dataset.rules === 'elimination' ? 'elimination' : 'durability';
      sfx.click();
      S.save.settings.battleRules = r;
      persist();
      root.querySelectorAll<HTMLButtonElement>('[data-rules]').forEach((o) => o.classList.toggle('ghost', o.dataset.rules !== r));
      const d = root.querySelector('#rules-desc');
      if (d) d.textContent = r === 'durability' ? 'Damage builds up 0→100%. At 100% the string is cut.' : 'One clean cut ends the battle instantly.';
      onChange?.();
    }),
  );
}

function battleSheet() {
  const arenas = currentPlaces()
    .filter((p) => p.kind === 'arena')
    .map((p) => ({ p, d: distTo(p) }))
    .sort((a, b) => a.d - b.d);
  const near = arenas[0];
  const ov = sheet(`
    <h2>⚔️ Battle</h2>
    <button class="battle-opt" data-b="friend"><span>🤝</span><span><b>Friend Battle</b><br/><small>Live 1 vs 1 with a friend's phone</small></span></button>
    <button class="battle-opt" data-b="ai"><span>🤖</span><span><b>Quick Battle</b><br/><small>Practise against the computer</small></span></button>
    <button class="battle-opt" data-b="arena" ${near ? '' : 'disabled'}><span>🏟️</span><span><b>Nearest Arena</b><br/><small>${near ? `${esc(near.p.name)} · ${formatDistance(near.d)}` : 'No arena nearby yet'}</small></span></button>
    <h3 class="sheet-sub">Your fighting style</h3>
    ${stylePickerHtml()}
    ${rulesToggleHtml()}
    <button class="btn ghost block" data-help="battle">❓ How battles work</button>
    <button class="btn ghost block" data-close>Close</button>`);
  bindStylePicker(ov);
  bindRulesToggle(ov);
  const pick = (id: string, fn: () => void) => ov.querySelector(`[data-b="${id}"]`)!.addEventListener('click', () => (sfx.click(), fn()));
  pick('friend', () => friendBattle());
  pick('ai', () => {
    const rank = trainerLevel();
    const pool = [BOTS.rider, BOTS.sky, BOTS.pro, BOTS.king].filter(Boolean);
    const base = pool[Math.floor(Math.random() * pool.length)];
    const bot: BotDef = { ...base, skill: Math.min(0.8, 0.25 + rank * 0.04) };
    const L: LevelDef = { ...LEVELS[2], id: 0, title: 'Quick Battle', subtitle: 'vs AI', duration: 75, bots: [bot], reward: 0 };
    withCamera(() => void play(L, { bot, quick: true }));
  });
  pick('arena', () => near && (ov.remove(), arenaSheet(near.p)));
}


// ---------------------------------------------------------------- Nearby players (opt-in, Firebase)

const NB = {
  nearby: null as Nearby | null,
  starting: false,
  players: [] as NearbyPlayer[],
  /** Players whose challenges are ignored for this session. */
  ignored: new Set<string>(),
  lastChallengeAt: 0,
  /** Room code of a challenge we sent and are waiting on. */
  outgoing: null as null | { to: string; name: string; code: string },
  incomingOpen: false,
};

type NearbyBackend = { kind: 'firebase'; emulator?: { firestore: { host: string; port: number }; auth: string } } | { kind: 'relay'; url: string };
function nearbyBackend(): NearbyBackend | null {
  if (import.meta.env.DEV) {
    // Automated tests: a local relay or the Firebase emulators.
    const relay = localStorage.getItem('gy.nearbyRelay');
    if (relay) return { kind: 'relay', url: relay };
    const emu = localStorage.getItem('gy.nearbyEmulator');
    if (emu) return { kind: 'firebase', emulator: JSON.parse(emu) };
  }
  return FIREBASE_CONFIG.apiKey ? { kind: 'firebase' } : null;
}
const nearbyAvailable = () => !!nearbyBackend();

/** Start, update or stop sharing, following the safety rules in net/nearby.ts. */
function nearbySync() {
  const on = S.save.settings.showNearby && nearbyAvailable();
  const sharing = on && WORLD.walk === 'gps' && !!WORLD.pos && !WORLD.tooFast;
  if (!on || WORLD.walk !== 'gps') {
    if (NB.nearby) {
      NB.nearby.stop();
      NB.nearby = null;
      NB.players = [];
      showNearbyPlayers();
    }
    updatePeoplePill();
    return;
  }
  if (!NB.nearby && !NB.starting && sharing) void startNearby();
  NB.nearby?.setPosition(sharing ? WORLD.pos : null);
  updatePeoplePill();
}

async function startNearby() {
  const be = nearbyBackend();
  if (!be) return;
  NB.starting = true;
  try {
    const transport =
      be.kind === 'relay' ? relayTransport(be.url, newSessionId()) : await import('./net/nearby-firebase').then((m) => m.firebaseTransport(FIREBASE_CONFIG, be.emulator));
    if (!S.save.settings.showNearby) return transport.close();
    const nb = new Nearby(transport, () => {
      const k = kiteDefFor(S.save.selectedKite);
      return { name: S.save.name || 'Player', avatar: S.save.avatar, rank: trainerLevel(), kite: k.name };
    });
    nb.onPlayers = (list) => {
      NB.players = list;
      showNearbyPlayers();
    };
    nb.onMessage = onNearbyMsg;
    NB.nearby = nb;
    nearbySync();
  } catch (e) {
    console.warn(e);
    toast('Nearby players are unavailable right now');
  } finally {
    NB.starting = false;
  }
}

function updatePeoplePill() {
  const el = document.getElementById('people');
  if (!el) return;
  const st = S.save.settings;
  el.textContent = !st.showNearby ? '👥 Nearby: off' : WORLD.walk !== 'gps' ? '👥 Needs GPS' : WORLD.tooFast ? '👥 Paused' : `👥 ${NB.players.length} nearby`;
  el.classList.toggle('on', st.showNearby && NB.players.length > 0);
}

function showNearbyPlayers() {
  WORLD.view?.setPlayers(NB.players, (id) => {
    const p = NB.players.find((x) => x.id === id);
    if (p) playerSheet(p);
  });
  updatePeoplePill();
  const list = document.getElementById('nb-list');
  if (list) list.innerHTML = nearbyListHtml();
}

const fmtNear = (m: number) => (m < 1000 ? `~${m} m` : `~${(m / 1000).toFixed(1)} km`);

function nearbyListHtml() {
  if (!NB.players.length) return '<p class="muted small">No one nearby right now. Players who turn this on within about 2 km show up here and on the map.</p>';
  return NB.players
    .map(
      (p) => `<div class="nb-row"><span class="nb-av">${esc(p.avatar)}</span><span class="grow"><b>${esc(p.name)}</b><br/><small class="muted">Rank ${p.rank} · ${esc(p.kite)} · ${fmtNear(p.distM)}</small></span><button class="btn sm" data-challenge="${esc(p.id)}">⚔️</button></div>`,
    )
    .join('');
}

function nearbySheet() {
  const st = S.save.settings;
  if (!st.showNearby) {
    const ov = sheet(`
      <div style="font-size:46px">👥</div>
      <h2>Nearby players</h2>
      <div class="help-lines">
        <p>👀 See other kite fliers within about 2 km, and challenge them to a live battle.</p>
        <p>📍 Others only see your <b>rough area</b> (about 200 m), never your exact spot. Only your name, avatar, Rank and battle kite are shared.</p>
        <p>🔒 You're only visible while this is on and the map is using GPS. It pauses when you're in a vehicle, and you vanish when you close the app.</p>
        <p>🙋 Only share with people you'd be happy to meet in a public park.</p>
      </div>
      <button class="btn block" id="nb-on">Turn on</button>
      <button class="btn ghost block" data-close>Not now</button>`);
    ov.querySelector('#nb-on')!.addEventListener('click', () => {
      st.showNearby = true;
      persist();
      ov.remove();
      if (WORLD.walk !== 'gps') toast('Nearby players need GPS: Menu → Use GPS', 3500);
      nearbySync();
      nearbySheet();
    });
    return;
  }
  const ov = sheet(`
    <h2>👥 Nearby players</h2>
    ${WORLD.walk !== 'gps' ? '<p class="small">📍 Switch to GPS (Menu → Use GPS) to see and be seen by nearby players.</p>' : WORLD.tooFast ? '<p class="small">🚗 Paused while you are moving fast.</p>' : ''}
    <div class="nb-list" id="nb-list">${nearbyListHtml()}</div>
    <p class="muted small">Others see your rough area only (about 200 m).</p>
    <button class="btn ghost block" id="nb-off">Turn off (hide me)</button>
    <button class="btn ghost block" data-close>Close</button>`);
  ov.querySelector('#nb-off')!.addEventListener('click', () => {
    st.showNearby = false;
    persist();
    nearbySync();
    ov.remove();
    toast('You are hidden from nearby players');
  });
  ov.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-challenge]');
    if (!b) return;
    const p = NB.players.find((x) => x.id === b.dataset.challenge);
    if (p) void challengePlayer(p);
  });
}

function playerSheet(p: NearbyPlayer) {
  const ov = sheet(`
    <div style="font-size:52px">${esc(p.avatar)}</div>
    <h2>${esc(p.name)}</h2>
    <div class="muted small">Rank ${p.rank} · flies ${esc(p.kite)} · ${fmtNear(p.distM)} away</div>
    <button class="btn block" id="ch">⚔️ Challenge to a battle</button>
    <button class="btn ghost block" data-close>Close</button>`);
  ov.querySelector('#ch')!.addEventListener('click', () => void challengePlayer(p));
}

async function challengePlayer(p: NearbyPlayer) {
  const nb = NB.nearby;
  if (!nb) return;
  const wait = 20000 - (Date.now() - NB.lastChallengeAt);
  if (wait > 0) return toast(`Wait ${Math.ceil(wait / 1000)} s before sending another challenge`);
  NB.lastChallengeAt = Date.now();
  if (FB) leaveRoom();
  toast(`Creating a battle room for ${p.name}…`);
  try {
    const room = await Room.create();
    bindRoom(room);
    NB.outgoing = { to: p.id, name: p.name, code: room.code };
    const me = myNearbyProfile(nb);
    if (me) nb.send({ t: 'challenge', to: p.id, from: me, code: room.code });
    friendLobby();
    toast(`Challenge sent to ${p.name}! Waiting for them to accept…`, 3500);
  } catch (e) {
    toast((e as Error).message, 3500);
  }
}

function myNearbyProfile(nb: Nearby) {
  const pos = WORLD.pos;
  if (!pos) return null;
  const k = kiteDefFor(S.save.selectedKite);
  // Never the exact position: the same ~220 m snapped spot as our presence.
  const f = fuzz(pos.lat, pos.lng);
  return { id: nb.id, name: S.save.name || 'Player', avatar: S.save.avatar, rank: trainerLevel(), kite: k.name, lat: f.lat, lng: f.lng, at: Date.now() };
}

function onNearbyMsg(m: NearbyMsg) {
  const nb = NB.nearby;
  if (!nb) return;
  if (m.t === 'decline') {
    if (NB.outgoing && NB.outgoing.code === m.code && NB.outgoing.to === m.from) {
      const name = NB.outgoing.name;
      NB.outgoing = null;
      if (FB && FB.room.code === m.code && !FB.friend) {
        leaveRoom();
        if (document.getElementById('roomcode')) home();
      }
      toast(m.busy ? `${name} is busy right now` : `${name} declined the challenge`, 3000);
    }
    return;
  }
  // Incoming challenge.
  const from = m.from;
  const reply = (busy: boolean) => nb.send({ t: 'decline', to: from.id, from: nb.id, code: m.code, busy });
  if (NB.ignored.has(from.id)) return;
  if (NB.incomingOpen || FB || S.game || !document.getElementById('skymap')) return reply(true);
  NB.incomingOpen = true;
  sfx.power();
  buzz([60, 40, 60], S.save.settings.vibration);
  const ov = sheet(`
    <div style="font-size:52px">${esc(from.avatar)}</div>
    <h2>${esc(from.name)} challenges you!</h2>
    <div class="muted small">Rank ${from.rank} · flies ${esc(from.kite)}</div>
    <button class="btn block" id="acc">⚔️ Accept</button>
    <div class="row" style="width:100%"><button class="btn ghost grow" id="dec">Decline</button><button class="btn ghost grow" id="ign">Ignore player</button></div>`);
  let answered = false;
  const close = (fn?: () => void) => {
    answered = true;
    NB.incomingOpen = false;
    ov.remove();
    fn?.();
  };
  const expire = window.setTimeout(() => !answered && close(() => reply(false)), 45000);
  // Tapping outside the sheet closes it: treat that as a decline.
  ov.addEventListener('click', (e) => {
    if (e.target === ov && !answered) {
      answered = true;
      NB.incomingOpen = false;
      reply(false);
    }
  });
  S.cleanup.push(() => {
    clearTimeout(expire);
    if (!answered) {
      NB.incomingOpen = false;
      reply(true);
    }
  });
  ov.querySelector('#acc')!.addEventListener('click', () => close(() => friendBattle(m.code)));
  ov.querySelector('#dec')!.addEventListener('click', () => close(() => reply(false)));
  ov.querySelector('#ign')!.addEventListener('click', () =>
    close(() => {
      NB.ignored.add(from.id);
      reply(false);
      toast(`You won't see challenges from ${from.name} this session`);
    }),
  );
}

// ---------------------------------------------------------------- Friend Battle (real-time multiplayer)

interface FriendState {
  room: Room;
  friend: NetPlayer | null;
  friendReady: boolean;
  meReady: boolean;
  round: number;
  wins: number;
  losses: number;
  inGame: boolean;
  /** Last known name of the friend, kept after they leave. */
  friendName: string;
  /** Set by whichever Friend Battle screen is showing. */
  onChange: () => void;
  /** Battle rules for the current round (the host's choice). */
  rules?: 'durability' | 'elimination';
  /** 360° sky for the current round (the host's choice). */
  sky360?: boolean;
}
let FB: FriendState | null = null;
const FRIEND_LEVEL: LevelDef = { ...LEVELS[2], id: 3, title: 'Friend Battle', subtitle: 'Live 1 vs 1', duration: 90, bots: [], hint: 'Turn the nose so your string crosses theirs, then PULL to saw. Opening? Pull again to cut. Losing? RELEASE. Astra glowing? Tap it!' };

const kitePower = (k: Pick<KiteDef, 'agility' | 'lift' | 'stability' | 'stringControl'>) => Math.round((k.agility + k.lift + k.stability + k.stringControl) * 250);

function myNetPlayer(): NetPlayer {
  const k = kiteDefFor(S.save.selectedKite);
  return {
    v: PROTOCOL_VERSION,
    name: S.save.name || 'Player',
    avatar: S.save.avatar,
    power: kitePower(k),
    style: S.save.style,
    kite: { name: k.name, colors: k.colors, tail: k.tail, agility: k.agility, lift: k.lift, stability: k.stability, stringControl: k.stringControl },
  };
}

/** Never trust what the other phone sends: clamp numbers, check colours, trim text. */
function cleanPlayer(p: NetPlayer): NetPlayer {
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);
  const col = (v: unknown, d: string) => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : d);
  const str = (v: unknown, d: string, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : d);
  const k = (p?.kite ?? {}) as Partial<NetKite>;
  const c = Array.isArray(k.colors) ? k.colors : [];
  const kite: NetKite = {
    name: str(k.name, 'Kite', 24),
    colors: [col(c[0], '#ff3b3b'), col(c[1], '#ffd400'), col(c[2], '#2ecc71'), col(c[3], '#2f80ff')],
    tail: col(k.tail, '#ff3bd4'),
    agility: num(k.agility, 0.5),
    lift: num(k.lift, 0.5),
    stability: num(k.stability, 0.5),
    stringControl: num(k.stringControl, 0.5),
  };
  return { v: typeof p?.v === 'number' ? p.v : 0, name: str(p?.name, 'Friend', 16), avatar: str(p?.avatar, '🙂', 4), power: kitePower(kite), kite, style: isStyle(p?.style) ? p.style : 'tactical' };
}

const netKiteDef = (k: NetKite): KiteDef => ({ id: 'friend', price: 0, ...k });

function bindRoom(room: Room) {
  FB = { room, friend: null, friendReady: false, meReady: false, round: 0, wins: 0, losses: 0, inGame: false, friendName: 'Your friend', onChange: () => undefined };
  const fb = FB;
  const hello = (ack: boolean) => room.send({ t: 'hello', p: myNetPlayer(), ack });
  room.on((m) => {
    if (FB !== fb) return;
    switch (m.t) {
      case 'hello':
        fb.friend = cleanPlayer(m.p);
        fb.friendName = fb.friend.name;
        if (fb.friend.v !== PROTOCOL_VERSION) toast('Your friend has a different app version: please both update.', 4000);
        if (!m.ack) hello(true);
        break;
      case 'ready':
        fb.friendReady = !!m.ready;
        break;
      case 'start':
        if (room.role === 'guest' && !fb.inGame) {
          if (!fb.meReady) return;
          fb.round = m.round;
          fb.rules = m.rules === 'elimination' ? 'elimination' : 'durability';
          fb.sky360 = m.sky360 === true;
          startFriendGame(m.seed >>> 0);
        }
        return;
      case 'bye':
        if (fb.inGame) return; // the game screen handles it
        if (fb.friend) toast(`${fb.friend.name} left the room`);
        fb.friend = null;
        fb.friendReady = false;
        break;
      default:
        return;
    }
    fb.onChange();
  });
  room.onStatus((st) => {
    if (FB !== fb) return;
    if (st === 'connected') hello(false);
    else {
      fb.friend = null;
      fb.friendReady = false;
    }
    fb.onChange();
  });
  if (room.status === 'connected') hello(false);
}

function leaveRoom() {
  FB?.room.close();
  FB = null;
}

function setReady(on: boolean) {
  if (!FB) return;
  FB.meReady = on;
  FB.room.send({ t: 'ready', ready: on });
}

/** In AR mode, make sure the camera is running before the battle starts. */
function withCamera(then: () => void) {
  if (S.mode === 'ar' && !(S.video && S.stream?.active)) permissionScreen(then);
  else then();
}

/** Entry point: lobby if already in a room, otherwise Create / Join. */
function friendBattle(joinCode = ''): void {
  if (FB) return friendLobby();
  show(`
    ${header('Friend Battle', 'friend')}
    <div class="stack center" style="padding-top:2vh">
      <div class="big-icon">🤝</div>
      <h2>Battle a friend, live</h2>
      <p class="muted small">Both phones need internet. One of you creates a room, the other joins with its code. You can be in the same park or in different cities.</p>
      <button class="btn block" id="create" data-click>➕ Create Room</button>
      <div class="card stack" style="width:100%">
        <b>Join a friend's room</b>
        <input class="field code-input" id="code" maxlength="${CODE_LENGTH + 2}" placeholder="CODE" value="${esc(joinCode)}" autocapitalize="characters" autocomplete="off" spellcheck="false" inputmode="text" />
        <button class="btn blue block" id="join" data-click>Join ▶</button>
      </div>
      <p class="muted small" id="status"></p>
    </div>`, { keepCamera: true });
  onBack();
  const status = $('#status');
  const busy = (on: boolean, msg = '') => {
    ($('#create') as HTMLButtonElement).disabled = on;
    ($('#join') as HTMLButtonElement).disabled = on;
    status.textContent = msg;
  };
  $('#create').addEventListener('click', async () => {
    busy(true, 'Creating room…');
    try {
      const room = await Room.create();
      if (!app.contains(status)) return room.close();
      bindRoom(room);
      friendLobby();
    } catch (e) {
      busy(false, (e as Error).message);
    }
  });
  const join = async () => {
    const code = normaliseCode(($('#code') as HTMLInputElement).value);
    if (!isValidCode(code)) return busy(false, `Enter the ${CODE_LENGTH}-letter room code.`);
    busy(true, 'Joining room…');
    try {
      const room = await Room.join(code);
      if (!app.contains(status)) return room.close();
      bindRoom(room);
      friendLobby();
    } catch (e) {
      busy(false, (e as Error).message);
    }
  };
  $('#join').addEventListener('click', join);
  $('#code').addEventListener('keydown', (e) => (e as KeyboardEvent).key === 'Enter' && join());
  if (joinCode) void join();
}

function playerCard(p: NetPlayer | null, tag: string, ready: boolean) {
  if (!p) return `<div class="card fb-player waiting"><div class="fb-av">⏳</div><b>Waiting for friend…</b><span class="muted small">Share the room code</span></div>`;
  return `<div class="card fb-player">
      <div class="fb-av">${esc(p.avatar)}</div>
      <b>${esc(p.name)}</b><span class="muted small">${tag}</span>
      <img src="${kitePreview(netKiteDef(p.kite), 70)}" alt="" />
      <span class="small">${esc(p.kite.name)} · ⚡${p.power}</span>
      <span class="small">${STYLES[isStyle(p.style) ? p.style : 'tactical'].icon} ${STYLES[isStyle(p.style) ? p.style : 'tactical'].name}</span>
      <span class="fb-ready ${ready ? 'on' : ''}">${ready ? '✔ Ready' : 'Not ready'}</span>
    </div>`;
}

function friendLobby(): void {
  const fb = FB;
  if (!fb) return friendBattle();
  fb.inGame = false;
  const room = fb.room;
  const host = room.role === 'host';
  show(`
    ${header('Friend Battle', 'friend')}
    <div class="stack center">
      <div class="muted small">Room code</div>
      <div class="room-code" id="roomcode">${room.code}</div>
      <button class="btn purple sm" id="invite" data-click>📨 Invite Friend</button>
      <div class="pill" id="netstatus"></div>
      <div class="fb-vs" id="players"></div>
      <div class="muted small" id="tally"></div>
      <div class="row" style="width:100%">
        <button class="btn ghost grow" id="kite" data-click>🪁 Change Kite</button>
        <button class="btn ghost grow" id="mode" data-click></button>
      </div>
      ${stylePickerHtml()}
      ${host ? rulesToggleHtml() : '<div class="muted small" id="fbrules"></div>'}
      <button class="btn block" id="go" data-click></button>
      <button class="link" id="leave">Leave room</button>
    </div>`, { keepCamera: true });
  const render = () => {
    if (!app.contains($('#players'))) return;
    const me = myNetPlayer();
    const meReady = host || fb.meReady;
    const friendReady = host ? fb.friendReady : true;
    $('#players').innerHTML = playerCard(me, host ? 'You · host' : 'You', meReady) + '<div class="fb-vsl">VS</div>' + playerCard(fb.friend, host ? 'Friend' : 'Host', fb.friend ? friendReady : false);
    const st = room.status;
    $('#netstatus').textContent = st === 'closed' ? '🔴 Room closed' : st === 'connected' ? `🟢 Connected${room.rtt ? ` · ${Math.round(room.rtt)} ms` : ''}` : '🟡 Waiting for a friend to join…';
    $('#tally').textContent = fb.round ? `Rounds: ${fb.round} · You ${fb.wins} – ${fb.losses} ${fb.friend?.name ?? 'Friend'}` : 'Each battle lasts 90 seconds. Cut their string to win early!';
    $('#mode').textContent = S.mode === 'ar' ? '📷 AR mode' : '🌤️ 2D mode';
    const fr = $('#fbrules');
    if (fr) fr.textContent = `Rules are set by the host${fb.rules ? `: ${fb.rules === 'elimination' ? '✂️ Elimination' : '🩹 Durability'}` : ''}`;
    const go = $('#go') as HTMLButtonElement;
    if (st === 'closed') {
      go.textContent = 'Find another room';
      go.disabled = false;
    } else if (host) {
      go.textContent = !fb.friend ? 'Waiting for friend…' : fb.friendReady ? '⚔️ Start Battle!' : `Waiting for ${fb.friend.name} to be ready…`;
      go.disabled = !fb.friend || !fb.friendReady;
    } else {
      go.textContent = fb.meReady ? 'Ready ✓ (waiting for host to start)' : "✋ I'm Ready";
      go.disabled = !fb.friend;
    }
  };
  bindStylePicker(app, () => {
    room.send({ t: 'hello', p: myNetPlayer(), ack: true });
    render();
  });
  bindRulesToggle(app);
  fb.onChange = render;
  const rttTimer = window.setInterval(render, 2000);
  S.cleanup.push(() => clearInterval(rttTimer), () => (fb.onChange = () => undefined));
  render();

  const leave = () => {
    leaveRoom();
    home();
  };
  onBack(leave);
  $('#leave').addEventListener('click', leave);
  $('#invite').addEventListener('click', () => inviteFriend(room.code));
  $('#kite').addEventListener('click', () => {
    setReady(false);
    kiteScreen(friendLobby, () => {
      room.send({ t: 'hello', p: myNetPlayer(), ack: true });
      friendLobby();
    });
  });
  $('#mode').addEventListener('click', () => {
    S.mode = S.mode === 'ar' ? '2d' : 'ar';
    S.save.preferredMode = S.mode;
    persist();
    if (S.mode === '2d') stopCamera();
    if (!host && fb.meReady) setReady(false);
    render();
  });
  $('#go').addEventListener('click', () => {
    if (room.status === 'closed') {
      leaveRoom();
      return friendBattle();
    }
    if (host) {
      if (!fb.friend || !fb.friendReady) return;
      withCamera(() => {
        if (FB !== fb || !fb.friend || !fb.friendReady || room.status !== 'connected') return friendLobby();
        const seed = (Math.random() * 2 ** 32) >>> 0;
        fb.round++;
        fb.rules = S.save.settings.battleRules;
        fb.sky360 = S.save.settings.sky360;
        room.send({ t: 'start', seed, round: fb.round, rules: fb.rules, sky360: fb.sky360 });
        startFriendGame(seed);
      });
    } else if (fb.meReady) {
      setReady(false);
      render();
    } else {
      withCamera(() => {
        if (FB !== fb) return friendBattle();
        setReady(true);
        friendLobby();
      });
    }
  });
}

function inviteFriend(code: string) {
  const web = /^https?:$/.test(location.protocol) && !nativeApp && !/^(localhost|127\.)/.test(location.hostname);
  const url = web ? `${location.origin}${location.pathname}?room=${code}` : '';
  const text = `Battle me in KiteVerse! 🪁 Open the game, tap Menu → Friend Battle → Join, and enter room code ${code}.`;
  const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };
  if (nav.share) {
    nav.share({ title: 'KiteVerse', text, url: url || undefined }).catch(() => undefined);
    return;
  }
  const all = url ? `${text} ${url}` : text;
  navigator.clipboard?.writeText(all).then(
    () => toast('Invite copied: paste it to your friend'),
    () => toast(`Room code: ${code}`, 4000),
  );
}

function startFriendGame(seed: number): void {
  const fb = FB;
  if (!fb?.friend) return friendLobby();
  fb.inGame = true;
  fb.meReady = false;
  fb.friendReady = false;
  const f = fb.friend;
  const bot: BotDef = { name: f.name, avatar: f.avatar, kite: 'rainbow', skill: 1 };
  void play(FRIEND_LEVEL, { bot, botKite: netKiteDef(f.kite), friend: { seed }, botStyle: f.style });
}

function friendResult(r: GameResult): void {
  const fb = FB;
  const name = fb?.friend?.name ?? fb?.friendName ?? 'Your friend';
  if (fb) fb.inGame = false;
  if (r.reason === 'quit') {
    if (fb) fb.losses++;
    return friendLobby();
  }
  const draw = r.reason === 'draw';
  if (fb && !draw) r.won ? fb.wins++ : fb.losses++;
  reportScore(r.score + (r.won ? 1000 : 0), 'online', draw ? undefined : r.won);
  const coins = r.won ? 150 : draw ? 80 : 50;
  const xp = r.won ? 40 : draw ? 25 : 15;
  S.save.coins += coins;
  S.save.xp += xp;
  persist();
  const title = draw ? "It's a Draw!" : r.won ? (r.reason === 'opponent-left' ? 'You Win!' : r.reason === 'cut' ? 'Kite Cut!' : 'Victory!') : r.reason === 'was-cut' ? 'String Cut!' : 'Defeat';
  const sub =
    r.reason === 'opponent-left' ? `${esc(name)} left or lost connection.` : draw ? 'Both kites held on.' : r.won ? `You beat ${esc(name)}!` : `${esc(name)} won this round.`;
  const stillHere = !!fb && fb.room.status === 'connected';
  show(`
    <div class="stack center" style="padding-top:3vh">
      <div class="trophy">${r.won ? '🏆' : draw ? '🤝' : '🪁'}</div>
      <div class="victory">${title}</div>
      <div class="muted">${sub}</div>
      ${fb ? `<div class="card"><div class="muted small">Score this session</div><div style="font-size:34px;font-weight:900">You ${fb.wins} – ${fb.losses}</div><div class="muted small">${esc(name)}</div></div>` : ''}
      <div class="rewards"><div><b>🪙</b>+${coins}</div><div><b>⭐</b>+${xp} XP</div><div><b>❤️</b>${Math.round(r.hpLeft)} HP</div></div>
      ${stillHere ? '<button class="btn block" id="again" data-click>⚔️ Battle Again</button>' : ''}
      <div class="row" style="width:100%"><button class="btn ghost grow" id="leave">${stillHere ? 'Leave Room' : 'Back'}</button><button class="btn purple grow" id="share">Share</button></div>
    </div>`, { keepCamera: true });
  $('#again')?.addEventListener('click', friendLobby);
  $('#leave').addEventListener('click', () => {
    if (stillHere) {
      leaveRoom();
      home();
    } else {
      leaveRoom();
      friendBattle();
    }
  });
  $('#share').addEventListener('click', () => share(r.score, r.won ? `I just won a live kite battle against ${name}! 🪁` : `Epic live kite battle against ${name}! 🪁`));
}

/**
 * Keep the camera <video> attached to the page while a game screen is up.
 * Some Android WebViews pause a detached video, which froze the AR background.
 */
function keepVideoAlive(root: HTMLElement) {
  if (S.mode !== 'ar' || !S.video) return;
  S.video.className = 'bg-video';
  root.prepend(S.video);
  void S.video.play().catch(() => undefined);
}

// ---------------------------------------------------------------- boot

if (S.save.settings.music) setMusic(true);
// No service worker inside the Android app: the files are already bundled.
const nativeApp = !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
// Android hardware back button: close sheets, pause games, go back a screen.
if (nativeApp) {
  void CapApp.addListener('backButton', () => {
    const simResume = app.querySelector<HTMLElement>('.sim-over:not([hidden]) [data-resume]');
    if (simResume) return simResume.click();
    const overlay = app.querySelector('.overlay');
    if (overlay) {
      const resume = overlay.querySelector<HTMLElement>('#resume');
      if (resume) resume.click();
      else overlay.remove();
      return;
    }
    const target = app.querySelector<HTMLElement>('[data-back], #back, #run, #pause');
    if (target) return target.click();
    if (app.querySelector('#skymap') || app.querySelector('.splash')) void CapApp.minimizeApp();
    else home();
  });
}
if ('serviceWorker' in navigator && import.meta.env.PROD && !nativeApp && !inGamoria) {
  navigator.serviceWorker.register('./sw.js').catch(() => undefined);
}
// Stop sharing with nearby players while the app is in the background.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) NB.nearby?.setPosition(null);
  else nearbySync();
});
// Tell a Friend Battle opponent right away when this app is closed.
window.addEventListener('pagehide', () => FB?.room.send({ t: 'bye' }));
const roomParam = normaliseCode(new URLSearchParams(location.search).get('room') ?? '');
if (roomParam && isValidCode(roomParam) && S.save.name) {
  history.replaceState(null, '', location.pathname);
  friendBattle(roomParam);
} else splash();
