import './ui/styles.css';
import { AVATARS, KITES, LEVELS, kiteById, type BotDef, type LevelDef } from './data';
import { isLevelUnlocked, levelOf, loadSave, starsFor, writeSave, type SaveData } from './storage';
import { Game, type GameResult, type Hud, type PowerType } from './game/engine';
import { kitePreview } from './game/render';
import { attachVideo, openCamera, stopStream } from './ar/camera';
import { SceneAnalyzer } from './ar/scene';
import { HandTracker } from './input/hand';
import { sfx, setMusic, setSound } from './audio';
import { CITIES, canCheckIn, distanceM, fetchNearbyParks, formatDistance, nearestCity, type City, type Zone } from './map/zones';
import type { MapHandle } from './map/mapview';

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
S.mode = S.save.preferredMode ?? ('mediaDevices' in navigator ? 'ar' : '2d');
setSound(S.save.settings.sound);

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

const header = (title: string) => `<div class="header"><button class="back" data-back aria-label="Back">←</button><h2>${title}</h2></div>`;
function onBack(fn: () => void = home) {
  $$('[data-back]').forEach((b) => b.addEventListener('click', fn));
}

const kiteImgCache = new Map<string, string>();
const kiteImg = (id: string, size = 120) => {
  const k = `${id}:${size}`;
  if (!kiteImgCache.has(k)) kiteImgCache.set(k, kitePreview(kiteById(id), size));
  return kiteImgCache.get(k)!;
};

// ---------------------------------------------------------------- splash & sign-in

function splash() {
  show(`
    <div class="splash">
      <div class="brand">🎮 Game<span class="y">Yudhh</span></div>
      <img class="kite-hero" src="${kiteImg('rainbow', 200)}" alt="" />
      <div>
        <div class="title-xl">AR KITE<br/>BATTLE</div>
        <div class="tagline">Fly • Fight • Collect</div>
      </div>
      <button class="btn" id="start" data-click>Start Game ▶</button>
      <div class="features">
        <span class="pill">📷 AR camera</span><span class="pill">🌤️ No-camera 2D</span>
        <span class="pill">👆 Fingertip control</span><span class="pill">🗺️ OpenStreetMap</span>
      </div>
    </div>`);
  $('#start').addEventListener('click', () => (S.save.name ? home() : signIn()));
}

function signIn() {
  let avatar = S.save.avatar;
  show(`
    <div class="stack center" style="padding-top:6vh">
      <div class="brand" style="justify-content:center">🎮 Game<span class="y">Yudhh</span></div>
      <h2>Welcome!</h2>
      <p class="muted">Pick a player name and avatar. Your progress is saved on this device.</p>
      <input class="field" id="name" maxlength="16" placeholder="Your player name" value="${esc(S.save.name)}" autocomplete="nickname" />
      <div class="avatars">${AVATARS.map((a) => `<button data-av="${a}" class="${a === avatar ? 'on' : ''}">${a}</button>`).join('')}</div>
      <button class="btn block" id="go" data-click>Continue as Guest</button>
      <p class="muted small">Google / Apple / mobile sign-in needs the online backend (planned). Guest play works fully offline.</p>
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
    home();
  });
}

// ---------------------------------------------------------------- home

function home() {
  S.tour = null;
  const s = S.save;
  const lv = levelOf(s.xp);
  show(`
    <div class="topbar">
      <div class="avatar">${s.avatar}</div>
      <div class="grow"><b>${esc(s.name)}</b><div class="muted small">Lv.${lv} · ${s.xp} XP</div></div>
      <span class="pill">🪙 ${s.coins}</span><span class="pill">💎 ${s.gems}</span>
    </div>
    <div class="center" style="margin:4px 0 14px">
      <div class="title-xl" style="font-size:40px">AR Kite Battle</div>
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
          <div class="grow"><div class="small muted">LEVEL ${L.id}</div><h3>${L.title}</h3><div class="small">${L.subtitle}${extra}</div></div>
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
        toast(`Finish Level ${id - 1} to unlock`);
        return;
      }
      sfx.click();
      startLevel(LEVELS[id - 1]);
    }),
  );
  const go: Record<string, () => void> = {
    kites: () => kiteScreen(home),
    map: () => mapScreen(),
    board: () => leaderboard(),
    profile: () => profile(),
    settings: () => settingsScreen(),
    free: () => startLevel({ ...LEVELS[0], id: 0, title: 'Free Flight', subtitle: 'Just fly', goalCoins: 9999, duration: 120, powerUps: true, reward: 0, hint: 'Relax and fly. Tap or flick up to jump, drag to steer.' } as LevelDef),
  };
  $$('[data-go]').forEach((b) => b.addEventListener('click', () => (sfx.click(), go[b.dataset.go!]())));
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

async function requestMotionPermission() {
  const DOE = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
  if (S.save.settings.motionLook && typeof DOE?.requestPermission === 'function') {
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
    await requestMotionPermission();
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
    <div style="margin-top:16px"><button class="btn block" id="act"></button></div>`,
    { keepCamera: keep },
  );
  onBack(back);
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
}

async function play(L: LevelDef, opts: PlayOpts = {}) {
  const isDuel = L.kind === 'duel' || L.kind === 'tournament';
  const kite = kiteById(S.save.selectedKite);
  const root = show(
    `<div class="game">
      <canvas class="main"></canvas>
      <div class="hud">
        <div class="top">
          <div class="pill"><span>${S.save.avatar}</span> Lv.${levelOf(S.save.xp)}</div>
          <div class="pill" id="timer">⏱ 0:00</div>
          <div class="grow"></div>
          <div class="pill">⭐ <span id="score">0</span></div>
        </div>
        <div style="position:absolute;left:10px;top:calc(56px + var(--safe-top));display:grid;gap:6px;pointer-events:none">
          <div class="pill" id="wind">🌬️ Wind 0 km/h</div>
          ${S.mode === 'ar' ? '<div class="pill" id="scene">🔍 Scanning…</div>' : ''}
          ${opts.zone ? `<div class="pill">📍 ${esc(opts.zone.name)}</div>` : ''}
          ${isDuel ? `<div class="pill hp"><span>You</span><div class="meter"><i id="php" style="width:100%"></i></div></div>
            <div class="pill hp"><span>${esc(opts.bot?.name ?? 'Rival')}</span><div class="meter red"><i id="bhp" style="width:100%"></i></div></div>` : ''}
          <div class="pill hp"><span>⚡</span><div class="meter gold"><i id="energy" style="width:100%"></i></div></div>
        </div>
        ${!isDuel ? `<div class="goal"><div class="row between small"><b>🪙 ${L.goalCoins >= 9999 ? 'Free flight' : `Collect ${L.goalCoins} coins`}</b><b id="goaltxt">0 / ${L.goalCoins}</b></div><div class="meter gold" style="margin-top:6px"><i id="goalbar"></i></div></div>` : ''}
        <div class="hint" id="hint">👆 ${esc(L.hint)}</div>
        <div class="controls">
          <button class="round" id="pause" aria-label="Pause">❚❚</button>
          ${L.powerUps ? (['shield', 'speed', 'magnet'] as PowerType[]).map((p) => `<button class="power" data-p="${p}"><b>${{ shield: '🛡️', speed: '⚡', magnet: '🧲' }[p]}</b>${p[0].toUpperCase() + p.slice(1)} <span>x0</span></button>`).join('') : ''}
          <div class="grow"></div>
          <button class="round gold" id="boost" aria-label="Boost">🚀</button>
          ${isDuel ? '<button class="round red" id="cut">CUT</button>' : '<button class="round blue" id="jump" aria-label="Jump">⬆</button>'}
        </div>
        <div class="banner hidden" id="banner">Cut Opponent's String!</div>
        <div class="countdown" id="count">3</div>
      </div>
    </div>`,
    { raw: true, keepCamera: true },
  );
  if (S.mode === '2d') stopCamera();
  const canvas = $('canvas.main', root) as HTMLCanvasElement;
  const handInfo = await ensureHand();
  if (handInfo.video && handInfo.mirror) {
    handInfo.video.className = 'hand-cam';
    $('.hud', root).appendChild(handInfo.video);
    void handInfo.video.play();
  }
  if (!app.contains(canvas)) return; // user left while loading

  const startPowers = isDuel ? { shield: 1, speed: 1, magnet: 1 } : {};
  const game = new Game(canvas, {
    level: L,
    mode: S.mode === 'ar' && S.video ? 'ar' : '2d',
    kite,
    bot: opts.bot ?? null,
    seed: (Date.now() ^ (L.id * 7919)) >>> 0,
    settings: S.save.settings,
    video: S.mode === 'ar' ? S.video : null,
    handVideo: handInfo.video,
    handMirror: handInfo.mirror,
    hand: handInfo.hand,
    goalCoins: L.goalCoins,
    duration: L.duration,
    startPowers,
  });
  S.game = game;
  (window as unknown as { __game: Game }).__game = game;

  const hintEl = $('#hint', root);
  const hintTimer = window.setTimeout(() => (hintEl.style.opacity = '0'), 7000);
  S.cleanup.push(() => clearTimeout(hintTimer));

  game.onToast = (m) => toast(m, 1500);
  game.onHud = (h: Hud) => updateHud(root, h, L);
  game.onEnd = (r) => {
    if (r.reason === 'quit') return home();
    if (L.kind === 'tournament') return tournamentAfter(L, r, opts.bot!);
    results(L, r, opts);
  };

  const press = (id: string, fn: () => void) => {
    const el = root.querySelector('#' + id);
    el?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      fn();
    });
  };
  press('jump', () => game.jump());
  press('cut', () => game.cut());
  const boost = $('#boost', root);
  boost.addEventListener('pointerdown', (e) => (e.preventDefault(), game.setBoost(true)));
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => boost.addEventListener(ev, () => game.setBoost(false)));
  $$('[data-p]', root).forEach((b) => b.addEventListener('pointerdown', (e) => (e.preventDefault(), game.usePower(b.dataset.p as PowerType))));
  $('#pause', root).addEventListener('click', () => pauseMenu(root, game, L, opts));
  game.start();
}

function fmtTime(s: number) {
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}

function updateHud(root: HTMLElement, h: Hud, L: LevelDef) {
  const set = (id: string, txt: string) => {
    const el = root.querySelector('#' + id);
    if (el && el.textContent !== txt) el.textContent = txt;
  };
  set('score', String(h.score));
  set('timer', `⏱ ${fmtTime(h.timeLeft)}`);
  const arrow = h.wind.x > 0.05 ? '→' : h.wind.x < -0.05 ? '←' : '·';
  set('wind', `🌬️ ${arrow} ${h.wind.kmh} km/h`);
  const goal = root.querySelector('#goalbar') as HTMLElement | null;
  if (goal) {
    goal.style.width = `${Math.min(100, (h.coins / Math.max(1, h.goal)) * 100)}%`;
    set('goaltxt', L.goalCoins >= 9999 ? `${h.coins}` : `${h.coins} / ${h.goal}`);
  }
  const en = root.querySelector('#energy') as HTMLElement | null;
  if (en) en.style.width = `${Math.round(h.energy * 100)}%`;
  const php = root.querySelector('#php') as HTMLElement | null;
  if (php) php.style.width = `${h.playerHp}%`;
  const bhp = root.querySelector('#bhp') as HTMLElement | null;
  if (bhp) bhp.style.width = `${h.botHp}%`;
  for (const b of $$('[data-p]', root)) {
    const p = b.dataset.p as PowerType;
    const span = b.querySelector('span')!;
    const txt = h.active[p] > 0 ? `${Math.ceil(h.active[p])}s` : `x${h.powers[p]}`;
    if (span.textContent !== txt) span.textContent = txt;
    b.classList.toggle('active', h.active[p] > 0);
    (b as HTMLButtonElement).disabled = h.powers[p] <= 0 && h.active[p] <= 0;
  }
  const banner = root.querySelector('#banner') as HTMLElement | null;
  banner?.classList.toggle('hidden', !h.crossing);
  root.querySelector('#cut')?.classList.toggle('hot', h.crossing && h.cutReady);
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
      <button class="btn ghost block" id="restart">↻ Restart</button>
      ${S.mode === 'ar' ? '<button class="btn ghost block" id="to2d">🌤️ Switch to 2D</button>' : ''}
      <button class="btn ghost block" id="quit">🏠 Quit to Home</button>
    </div>`;
  $('.hud', root).appendChild(ov);
  ov.querySelector('#resume')!.addEventListener('click', () => (ov.remove(), game.setPaused(false)));
  ov.querySelector('#restart')!.addEventListener('click', () => play(L, opts));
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
        <div><b>🪙</b>+${a.coins}</div><div><b>💎</b>+${a.gems}</div><div><b>⭐</b>+${a.xp} XP</div>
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
    home();
  });
  $('#retry').addEventListener('click', () => (opts.zone ? play(L, opts) : startLevel(L)));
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
  $('#quit').addEventListener('click', home);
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
    $('#home').addEventListener('click', home);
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
      <div class="rewards"><div><b>🪙</b>+${a.coins}</div><div><b>💎</b>+${a.gems + 50}</div><div><b>🎖️</b>Champion</div></div>
      <button class="btn block" id="claim">Claim Rewards</button>
      <button class="btn purple block" id="share">Share Victory</button>
    </div>`);
  $('#claim').addEventListener('click', () => {
    toast('Rewards added to your wallet!');
    home();
  });
  $('#share').addEventListener('click', () => share(t.total, 'I just won the AR Kite Battle tournament!'));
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
  onBack();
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
        ? S.save.history.map((h) => `<div class="lb-row"><span class="rank">${h.won ? '✅' : '✖'}</span><span>${h.level ? 'Level ' + h.level : 'Free'} · ${h.mode.toUpperCase()}</span><span class="muted small">${new Date(h.date).toLocaleDateString()}</span><span class="pts">${h.score}</span></div>`).join('')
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
      <div class="row" style="justify-content:center"><span class="pill">⭐ ${s.totalScore.toLocaleString()}</span><span class="pill">Lv.${levelOf(s.xp)}</span></div>
      <div class="rewards"><div><b>${s.games}</b>Games</div><div><b>${rate}%</b>Win Rate</div><div><b>${s.bestScore}</b>Best</div></div>
      <h3 style="text-align:left">My Achievements</h3>
      <div class="badges">${BADGES.map((b) => `<div class="${s.badges.includes(b.id) ? '' : 'off'}"><span>${b.icon}</span>${b.name}</div>`).join('')}</div>
      <button class="btn ghost block" id="edit">✏️ Edit name & avatar</button>
    </div>`);
  onBack();
  $('#edit').addEventListener('click', signIn);
}

function settingsScreen() {
  const st = S.save.settings;
  const sw = (key: keyof typeof st, label: string, desc = '') =>
    `<label class="setting"><span>${label}${desc ? `<small>${desc}</small>` : ''}</span><span class="switch"><input type="checkbox" data-s="${key}" ${st[key] ? 'checked' : ''}/><i></i></span></label>`;
  show(`${header('Settings')}
    <div class="card">
      ${sw('sound', 'Sound Effects')}
      ${sw('music', 'Music')}
      ${sw('vibration', 'Vibration')}
      ${sw('handTracking', 'Fingertip Tracking', 'Control the kite with your index finger via camera (on-device ML). Flick up = jump, pinch = cut.')}
      ${sw('occlusion', 'AR Occlusion', 'Kites fly behind trees and buildings seen by the camera')}
      ${sw('motionLook', 'Motion Look', 'Turn your phone to look around the AR sky')}
      ${sw('lowPower', 'Battery Saver', 'Fewer effects and less frequent scene analysis')}
      <div class="setting"><span>Steering Sensitivity</span><input type="range" min="0.5" max="1.6" step="0.1" value="${st.sensitivity}" id="sens" /></div>
    </div>
    <div class="card stack small" style="margin-top:12px">
      <b>Privacy</b>
      <span class="muted">Camera frames are processed on this device and never uploaded or stored. Location is used only on the map screen when you tap "Use My Location", and is not shared with other players. Progress is stored in this browser.</span>
      <button class="btn ghost sm" id="reset">Delete my local data</button>
    </div>
    <div class="card small muted" style="margin-top:12px">
      Maps © <a class="link" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors · Tiles by OpenFreeMap · Rendering by MapLibre · Hand tracking by MediaPipe.
    </div>`);
  onBack();
  $$('[data-s]').forEach((el) =>
    el.addEventListener('change', () => {
      const k = el.dataset.s as keyof typeof st;
      (st as unknown as Record<string, boolean>)[k] = (el as HTMLInputElement).checked;
      if (k === 'sound') setSound(st.sound);
      if (k === 'music') setMusic(st.music);
      if (k === 'handTracking' && !st.handTracking) {
        S.hand?.close();
        S.hand = null;
      }
      persist();
      sfx.click();
    }),
  );
  $('#sens').addEventListener('input', (e) => {
    st.sensitivity = Number((e.target as HTMLInputElement).value);
    persist();
  });
  $('#reset').addEventListener('click', () => {
    if (!confirm('Delete all progress, coins and settings on this device?')) return;
    localStorage.clear();
    location.reload();
  });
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
  x.fillText('AR KITE BATTLE', 540, 120);
  x.fillStyle = '#fff';
  x.font = '800 54px system-ui, sans-serif';
  x.fillText(text.slice(0, 40), 540, 800);
  x.font = '900 120px system-ui, sans-serif';
  x.fillText(`⭐ ${score}`, 540, 940);
  x.font = '600 40px system-ui, sans-serif';
  x.fillStyle = '#b9b2e6';
  x.fillText(`${S.save.name} · GameYudhh`, 540, 1030);
  const blob: Blob | null = await new Promise((r) => c.toBlob(r, 'image/png'));
  const url = location.href.split('#')[0];
  const msg = `${text} Come, join me in GameYudhh AR Kite Battle! ${url}`;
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

// ---------------------------------------------------------------- boot

if (S.save.settings.music) setMusic(true);
// No service worker inside the Android app: the files are already bundled.
const nativeApp = !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
if ('serviceWorker' in navigator && import.meta.env.PROD && !nativeApp) {
  navigator.serviceWorker.register('./sw.js').catch(() => undefined);
}
splash();
