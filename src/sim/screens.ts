import { PROFILES, profileById } from './profiles';
import { WIND_PRESETS } from './windfield';
import { COURSES, LESSONS, courseStars, lessonStars, type EnvId } from './lessons';
import { FlightSession, hudMarkup, windForPreset, currentHeading, fmtTime, screenAngle, type FlightResult, type FlightSetup } from './session';
import { SCORE_LABEL, scoreWord } from './scoring';
import { COSMETICS, RANKS, cosmeticById, missionById, rankOf, recordFlight, refreshMissions, saveProgress, loadProgress, type SimProgress } from './progress';
import { SkylineMap, DIST_M, type DistChoice } from './ar-map';
import { TrackingMonitor, ShakeMeter } from './tracking';
import { deviceBasis, enuToSim, videoFocal } from './camera3d';
import { SceneAnalyzer } from '../ar/scene';
import { drawCover } from '../ar/camera';
import { norm } from './vec';
import { sfx } from '../audio';

/**
 * Screens for the Realistic Kite Simulator: the hub, flight setup, the AR
 * safety / permission / scan / origin flow, and the flight summary. They use
 * the host app's screen helpers so the look matches the rest of the game.
 */

export interface SimAppHost {
  show(html: string, opts?: { keepCamera?: boolean; raw?: boolean }): HTMLElement;
  home(): void;
  toast(msg: string, ms?: number): void;
  cleanup(fn: () => void): void;
  vibrate(): boolean;
  lowPower(): boolean;
  /** Opens the rear camera (asks permission). Null if refused/unavailable. */
  openCamera(): Promise<HTMLVideoElement | null>;
  video(): HTMLVideoElement | null;
  stopCamera(): void;
  requestMotion(): Promise<void>;
}

let H: SimAppHost;
let P: SimProgress;
const persist = () => saveProgress(P);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const q = <T extends HTMLElement = HTMLElement>(root: ParentNode, sel: string) => root.querySelector(sel) as T;
const qa = (root: ParentNode, sel: string) => Array.from(root.querySelectorAll<HTMLElement>(sel));
const stars = (n: number) => '★'.repeat(n) + '☆'.repeat(3 - n);
const back = (root: HTMLElement, fn: () => void) => qa(root, '[data-back]').forEach((b) => b.addEventListener('click', fn));
const head = (t: string) => `<div class="header"><button class="back" data-back aria-label="Back">←</button><h2>${t}</h2></div>`;

export function openSimulator(host: SimAppHost) {
  H = host;
  P = loadProgress();
  refreshMissions(P);
  persist();
  hub();
}

// ------------------------------------------------------------- hub

function hub() {
  const r = rankOf(P);
  const nextTxt = r.next ? `${r.toNext} XP${P.bestScore < r.needBest ? ` and a ${r.needBest}+ score` : ''} to ${r.next.name}` : 'Top rank!';
  const lessonsDone = Object.keys(P.lessons).length;
  const root = H.show(`
    ${head('🪁 Kite Flying Simulator')}
    <div class="card sim-rank"><div class="row between"><div><b>${r.rank.icon} ${r.rank.name}</b><div class="small muted">${nextTxt}</div></div><div class="sim-xp"><b>${P.xp}</b><small>XP</small></div></div>
      <div class="meter gold" style="margin-top:8px"><i style="width:${r.next ? Math.min(100, ((P.xp - r.rank.xp) / (r.next.xp - r.rank.xp)) * 100) : 100}%"></i></div></div>
    <p class="small muted" style="margin:10px 2px">Real kite physics: lift, drag, gravity and a stretchy line in a gusty, <b>simulated</b> wind. Fly in a 3D world or over your camera in AR.</p>
    <div class="sim-modes">
      <button data-go="free3d"><span>🌄</span><b>Free Flight 3D</b><small>Choose a kite, wind and place</small></button>
      <button data-go="freear"><span>📷</span><b>AR Free Flight</b><small>Your real sky, with safety checks</small></button>
      <button data-go="academy"><span>🎓</span><b>Training Academy</b><small>${lessonsDone}/8 lessons</small></button>
      <button data-go="courses"><span>⭕</span><b>Precision Challenges</b><small>Ring courses, beat the clock</small></button>
      <button data-go="festival"><span>🎉</span><b>Kite Festival</b><small>Relaxed flying with other kites</small></button>
      <button data-go="progress"><span>🏅</span><b>Missions & Rewards</b><small>${P.tokens} 🎟️ · ${P.unlocked.length} unlocks</small></button>
    </div>
    <button class="btn ghost block" data-go="options">⚙️ Controls & accessibility</button>
    <p class="small muted center" style="margin-top:12px">Everything you can unlock is cosmetic. Every kite flies by the same rules for everyone.</p>`);
  back(root, () => H.home());
  const go: Record<string, () => void> = {
    free3d: () => setupFlight('free', false),
    freear: () => setupFlight('free', true),
    academy,
    courses,
    festival: () => setupFlight('festival', false),
    progress: progressScreen,
    options: () => optionsScreen(hub),
  };
  qa(root, '[data-go]').forEach((b) => b.addEventListener('click', () => (sfx.click(), go[b.dataset.go!]())));
}

// ------------------------------------------------------------- flight setup

function setupFlight(kind: 'free' | 'festival', ar: boolean) {
  const pr = P.prefs;
  const envs: { id: EnvId; name: string; icon: string }[] = [
    { id: 'meadow', name: 'Meadow', icon: '🌾' },
    { id: 'beach', name: 'Beach', icon: '🏖️' },
    { id: 'park', name: 'City park', icon: '🌳' },
    { id: 'rooftop', name: 'Rooftops', icon: '🏙️' },
  ];
  const envOk = (id: EnvId) => P.unlocked.includes(`env-${id}`);
  let env: EnvId = (P.equipped.env.replace('env-', '') as EnvId) || 'meadow';
  if (!envOk(env)) env = 'meadow';
  const root = H.show(`
    ${head(kind === 'festival' ? '🎉 Kite Festival' : ar ? '📷 AR Free Flight' : '🌄 Free Flight 3D')}
    <h3 class="sim-h">Kite</h3>
    <div class="sim-pick" id="kites">${PROFILES.map((k) => `<button data-k="${k.id}" class="${k.id === pr.kite ? 'on' : ''}"><b>${esc(k.name)}</b><small>${esc(k.feel)}</small><small class="muted">Best ${k.windKmh[0]}–${k.windKmh[1]} km/h</small></button>`).join('')}</div>
    <h3 class="sim-h">Wind <small class="muted">(simulated)</small></h3>
    <div class="sim-pick wind" id="winds">${WIND_PRESETS.map((w) => `<button data-w="${w.id}" class="${w.id === pr.wind ? 'on' : ''}"><b>${w.name}</b><small>${w.range}</small></button>`).join('')}</div>
    <p class="small" id="fit"></p>
    ${ar ? '' : `<h3 class="sim-h">Place</h3><div class="sim-pick" id="envs">${envs.map((e) => `<button data-e="${e.id}" class="${e.id === env ? 'on' : ''}" ${envOk(e.id) ? '' : 'disabled'}><b>${e.icon} ${e.name}</b><small>${envOk(e.id) ? '' : '🔒 ' + esc(cosmeticById('env-' + e.id)?.how ?? '')}</small></button>`).join('')}</div>`}
    <h3 class="sim-h">Assist</h3>
    <div class="tabs" id="assist"><button data-a="beginner" class="${pr.assist === 'beginner' ? 'on' : ''}">🌱 Beginner</button><button data-a="expert" class="${pr.assist === 'expert' ? 'on' : ''}">🔥 Expert</button></div>
    <p class="small muted" id="assistTxt"></p>
    ${kind === 'free' && !ar ? '<label class="row small" style="margin:8px 0"><input type="checkbox" id="obs"> Add a tree and a building to fly around</label>' : ''}
    <button class="btn blue block" id="go" style="margin-top:12px">${ar ? '📷 Continue to AR setup' : '🪁 Fly!'}</button>`);
  back(root, hub);
  const fit = () => {
    const k = profileById(pr.kite);
    const w = WIND_PRESETS.find((x) => x.id === pr.wind)!;
    const lo = k.windKmh[0];
    const hi = k.windKmh[1];
    q(root, '#fit').innerHTML = w.kmh < lo ? `🍃 That's light for a ${esc(k.name)} (likes ${lo}–${hi} km/h). It may not stay up.` : w.kmh > hi ? `⚠️ Strong for a ${esc(k.name)} (likes ${lo}–${hi} km/h): expect a hard pull. The line can snap.` : `✅ Good wind for a ${esc(k.name)}.`;
    q(root, '#assistTxt').textContent = pr.assist === 'beginner' ? 'Steadier kite, softer stalls, and a slip clutch that lets line out before it snaps.' : 'Raw physics: no help with stability, stalls or line strength.';
  };
  fit();
  const pick = (sel: string, attr: string, set: (v: string) => void) =>
    qa(root, `${sel} [data-${attr}]`).forEach((b) =>
      b.addEventListener('click', () => {
        qa(root, `${sel} [data-${attr}]`).forEach((x) => x.classList.toggle('on', x === b));
        set(b.dataset[attr]!);
        persist();
        fit();
      }),
    );
  pick('#kites', 'k', (v) => (pr.kite = v));
  pick('#winds', 'w', (v) => (pr.wind = v));
  pick('#envs', 'e', (v) => (env = v as EnvId));
  pick('#assist', 'a', (v) => (pr.assist = v as 'beginner' | 'expert'));
  q(root, '#go').addEventListener('click', () => {
    const extra = (q(root, '#obs') as HTMLInputElement | null)?.checked;
    const setup: FlightSetup = {
      kind,
      ar,
      kite: profileById(pr.kite),
      env,
      wind: windForPreset(pr.wind),
      lineM: 25,
      obstacles: extra
        ? [
            { kind: 'tree', id: 'free-tree', trunk: { x: -14, z: 20, r: 0.7, h: 13 }, canopy: { c: { x: -14, y: 16, z: 20 }, r: 5 }, confidence: 1 },
            { kind: 'building', id: 'free-house', min: { x: 16, y: 0, z: 10 }, max: { x: 28, y: 14, z: 22 }, confidence: 1 },
          ]
        : [],
    };
    if (ar) arSafety(setup);
    else fly(setup);
  });
}

// ------------------------------------------------------------- academy & courses

function academy() {
  const root = H.show(`
    ${head('🎓 Training Academy')}
    <p class="small muted">Eight short lessons. Each one uses the same wind every time, so you can practise until it clicks.</p>
    <div class="sim-list">${LESSONS.map((l, i) => {
      const d = P.lessons[l.id];
      const open = i === 0 || !!P.lessons[LESSONS[i - 1].id] || !!d;
      return `<button data-l="${l.id}" ${open ? '' : 'disabled'}><span class="sim-n">${open ? l.icon : '🔒'}</span><span class="grow"><b>${l.n}. ${esc(l.title)}</b><small>${esc(l.goal)}</small></span><span class="sim-stars">${d ? stars(d.stars) : open ? 'New' : ''}</span></button>`;
    }).join('')}</div>`);
  back(root, hub);
  qa(root, '[data-l]').forEach((b) => b.addEventListener('click', () => lessonIntro(b.dataset.l!)));
}

function lessonIntro(id: string) {
  const l = LESSONS.find((x) => x.id === id)!;
  const k = profileById(l.kite);
  const root = H.show(`
    ${head(`${l.icon} ${esc(l.title)}`)}
    <div class="card"><b>Goal</b><p>${esc(l.goal)}</p>
      <ol class="small">${l.objectives.map((o) => `<li>${esc(o.text)}</li>`).join('')}</ol>
      <p class="small muted">Kite: ${esc(k.name)} · Wind: ${Math.round(l.wind.speedKmh ?? 15)} km/h (simulated, same every time) · ⏳ ${l.limit}s</p></div>
    <div class="card" style="margin-top:10px"><b>💡 Tips</b><ul class="small">${l.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>
    <div class="row" style="margin-top:12px"><button class="btn blue grow" id="go3d">🌄 Start in 3D</button>${l.ar ? '<button class="btn ghost grow" id="goar">📷 Try in AR</button>' : ''}</div>`);
  back(root, academy);
  const make = (ar: boolean): FlightSetup => ({ kind: 'lesson', ar, kite: k, env: l.env, wind: l.wind, lineM: l.lineM, obstacles: ar ? [] : [...(l.obstacles ?? [])], virtualInAr: ar ? l.obstacles : undefined, lesson: l, rings: l.rings });
  q(root, '#go3d').addEventListener('click', () => fly(make(false)));
  q(root, '#goar')?.addEventListener('click', () => arSafety(make(true)));
}

function courses() {
  const root = H.show(`
    ${head('⭕ Precision Challenges')}
    <p class="small muted">Fly through every ring in order. Beat the par time for 3 stars.</p>
    <div class="sim-list">${COURSES.map((c) => {
      const d = P.courses[c.id];
      return `<button data-c="${c.id}"><span class="sim-n">${c.icon}</span><span class="grow"><b>${esc(c.title)}</b><small>${esc(c.about)} · ${c.rings.length} rings · par ${c.par}s</small></span><span class="sim-stars">${d ? `${stars(d.stars)}<small>${fmtTime(d.bestTime)}</small>` : 'New'}</span></button>`;
    }).join('')}</div>`);
  back(root, hub);
  qa(root, '[data-c]').forEach((b) =>
    b.addEventListener('click', () => {
      const c = COURSES.find((x) => x.id === b.dataset.c)!;
      fly({ kind: 'course', ar: false, kite: profileById(c.kite), env: c.env, wind: c.wind, lineM: c.lineM, obstacles: [...(c.obstacles ?? [])], course: c, rings: c.rings });
    }),
  );
}

// ------------------------------------------------------------- AR flow

function arSafety(setup: FlightSetup) {
  const root = H.show(`
    ${head('📷 Before you fly in AR')}
    <div class="stack">
      <div class="safety"><span>🧍</span><span><b>Stand still</b> in a safe, open place. The game pauses if you walk or run.</span></div>
      <div class="safety"><span>🚗</span><span>Stay well away from <b>roads, water, edges, stairs</b> and crowds. Never play while moving.</span></div>
      <div class="safety"><span>⚡</span><span>This kite is virtual, but if you fly real kites: never near <b>power lines</b>, airports or in storms.</span></div>
      <div class="safety"><span>🔍</span><span>Your phone has no depth sensor here, so trees and buildings are <b>estimated</b> from the camera's sky detection. Distances are approximate. Always look around you yourself.</span></div>
      <div class="safety"><span>🌬️</span><span>The wind is <b>simulated</b>. It is not measured from your real weather.</span></div>
    </div>
    <label class="row small" style="margin:14px 2px"><input type="checkbox" id="ok" ${P.prefs.safetyOk ? 'checked' : ''}> I understand and I'm in a safe spot</label>
    <button class="btn blue block" id="go" ${P.prefs.safetyOk ? '' : 'disabled'}>Allow camera & continue</button>
    <button class="btn ghost block" id="play3d">Play in 3D instead</button>
    <p class="small muted center">The camera is used only on this device to find the sky. Nothing is uploaded or saved.</p>`);
  back(root, hub);
  const ok = q<HTMLInputElement>(root, '#ok');
  const go = q<HTMLButtonElement>(root, '#go');
  ok.addEventListener('change', () => {
    go.disabled = !ok.checked;
    P.prefs.safetyOk = ok.checked;
    persist();
  });
  q(root, '#play3d').addEventListener('click', () => fly({ ...setup, ar: false, obstacles: setup.virtualInAr ?? setup.obstacles, virtualInAr: undefined }));
  go.addEventListener('click', async () => {
    go.disabled = true;
    go.textContent = 'Opening camera…';
    await H.requestMotion();
    const v = await H.openCamera();
    if (!v) {
      H.toast('Camera unavailable or not allowed: flying in 3D instead', 3200);
      fly({ ...setup, ar: false, obstacles: setup.virtualInAr ?? setup.obstacles, virtualInAr: undefined });
      return;
    }
    arScan(setup);
  });
}

function arScan(setup: FlightSetup) {
  const dist: DistChoice = P.prefs.obstacleDist;
  const root = H.show(
    `<div class="scan sim-scan">
      <div class="top"><span class="pill" id="status">🔍 Checking your phone…</span></div>
      <div class="bottom">
        <div class="card">
          <div class="sim-checks">
            <div id="c-cam">⏳ Camera</div><div id="c-mot">⏳ Motion sensors</div><div id="c-light">⏳ Light</div><div id="c-still">⏳ Holding still</div>
            <div class="muted">ℹ️ No depth sensor: obstacles are estimated (approximate)</div>
          </div>
          <div class="row between small" style="margin-top:8px"><b>Look around slowly, left to right</b><b id="cov">0%</b></div>
          <div class="meter" style="margin-top:6px"><i id="bar"></i></div>
          <p class="small muted" style="margin:6px 0 0" id="found">Found: nothing yet</p>
          <div class="row small" style="margin-top:8px;gap:6px"><span>Trees & buildings are about</span>
            <div class="tabs grow" id="dist">${(['near', 'medium', 'far'] as DistChoice[]).map((d) => `<button data-d="${d}" class="${d === dist ? 'on' : ''}">${DIST_M[d]} m</button>`).join('')}</div></div>
        </div>
        <button class="btn block" id="next" disabled>Next: set launch direction</button>
        <div class="row"><button class="btn ghost sm grow" id="back">← Back</button><button class="btn ghost sm grow" id="flat">Use 3D instead</button></div>
      </div>
    </div>`,
    { raw: true, keepCamera: true },
  );
  const v = H.video()!;
  v.className = 'preview';
  root.prepend(v);
  void v.play();
  const map = new SkylineMap();
  const an = new SceneAnalyzer(0.5);
  const shake = new ShakeMeter();
  const c = document.createElement('canvas');
  c.width = 72;
  c.height = Math.round((72 * innerHeight) / innerWidth);
  const cx = c.getContext('2d', { willReadFrequently: true })!;
  let orient: { a: number; b: number; g: number; t: number } | null = null;
  const onO = (e: DeviceOrientationEvent) => {
    if (e.alpha === null && e.beta === null) return;
    orient = { a: e.alpha ?? 0, b: e.beta ?? 0, g: e.gamma ?? 0, t: performance.now() };
  };
  const onM = (e: DeviceMotionEvent) => e.acceleration && shake.push(e.acceleration.x ?? 0, e.acceleration.y ?? 0, e.acceleration.z ?? 0);
  addEventListener('deviceorientation', onO);
  addEventListener('devicemotion', onM);
  H.cleanup(() => (removeEventListener('deviceorientation', onO), removeEventListener('devicemotion', onM)));
  const started = performance.now();
  let dark = 0;
  let dChoice = dist;
  qa(root, '#dist [data-d]').forEach((b) =>
    b.addEventListener('click', () => {
      dChoice = b.dataset.d as DistChoice;
      P.prefs.obstacleDist = dChoice;
      persist();
      qa(root, '#dist [data-d]').forEach((x) => x.classList.toggle('on', x === b));
    }),
  );
  const set = (id: string, ok: boolean | null, txt: string) => {
    const el = q(root, id);
    el.textContent = `${ok === null ? '⏳' : ok ? '✅' : '⚠️'} ${txt}`;
  };
  const timer = window.setInterval(() => {
    if (v.readyState < 2) return;
    drawCover(cx, v, c.width, c.height);
    const r = an.analyze(cx.getImageData(0, 0, c.width, c.height));
    const motionOk = !!orient && performance.now() - orient.t < 1000;
    const waited = performance.now() - started > 1800;
    set('#c-cam', true, 'Camera');
    set('#c-mot', motionOk ? true : waited ? false : null, motionOk ? 'Motion sensors' : waited ? 'No motion sensors: the view can’t follow your phone (use 3D)' : 'Motion sensors');
    const lightOk = r.brightness >= 0.15;
    dark = lightOk ? 0 : dark + 1;
    set('#c-light', lightOk, lightOk ? 'Enough light' : 'Too dark to see the sky');
    const still = shake.value < 2.2;
    set('#c-still', still, still ? 'Holding still' : 'Please stand still');
    if (motionOk && orient) {
      const B = deviceBasis(orient.a, orient.b, orient.g, screenAngle());
      // Map frames relative to "north" of the sensor frame; the origin step rotates later.
      const f = videoFocal(v.videoWidth, v.videoHeight, innerWidth, innerHeight) * (c.width / innerWidth);
      if (still) map.addFrame(r, { pos: { x: 0, y: 1.5, z: 0 }, fwd: norm(enuToSim(B.fwd, 0)), up: norm(enuToSim(B.up, 0)), right: norm(enuToSim(B.right, 0)), f, w: c.width, h: c.height });
    }
    const cov = Math.round(Math.min(1, map.coverage / 0.3) * 100);
    q(root, '#cov').textContent = `${cov}%`;
    q(root, '#bar').style.width = `${cov}%`;
    const obs = map.obstacles(DIST_M[dChoice]);
    const trees = obs.filter((o) => o.kind === 'tree').length;
    const blds = obs.length - trees;
    q(root, '#found').textContent = obs.length ? `Found (approx.): ${trees} tree area${trees === 1 ? '' : 's'}, ${blds} building/other` : r.confidence > 0.3 ? 'Found: open sky so far' : 'Point at the sky…';
    const ready = motionOk && lightOk && cov >= 100 && r.confidence > 0.15;
    q<HTMLButtonElement>(root, '#next').disabled = !ready;
    q(root, '#status').textContent = !lightOk ? '🌙 Too dark for AR' : !motionOk && waited ? '🧭 No motion sensors' : ready ? '✅ Area checked' : '🔍 Look around slowly…';
    if (dark === 12) lowLight(setup);
    if (!motionOk && waited && performance.now() - started > 4000 && !q(root, '#nomot')) {
      const card = q(root, '.card');
      card.insertAdjacentHTML('beforeend', `<button class="btn blue block" id="nomot" style="margin-top:8px">Play in 3D instead</button>`);
      q(root, '#nomot').addEventListener('click', () => to3D(setup));
    }
  }, 160);
  H.cleanup(() => clearInterval(timer));
  q(root, '#next').addEventListener('click', () => arOrigin(setup, map, DIST_M[dChoice]));
  q(root, '#back').addEventListener('click', () => (H.stopCamera(), hub()));
  q(root, '#flat').addEventListener('click', () => to3D(setup));
}

function lowLight(setup: FlightSetup) {
  const s = document.createElement('div');
  s.className = 'sim-over';
  s.innerHTML = `<div class="sim-card"><div class="big-icon">🌙</div><h3>Too dark for AR</h3><p>Your camera can't see the sky well enough to place the kite safely. Find more light, or fly in the 3D world.</p>
    <button class="btn blue block" data-3d>Play in 3D</button><button class="btn ghost block" data-x>Keep trying</button></div>`;
  document.getElementById('app')!.appendChild(s);
  s.querySelector('[data-3d]')!.addEventListener('click', () => (s.remove(), to3D(setup)));
  s.querySelector('[data-x]')!.addEventListener('click', () => s.remove());
}

function to3D(setup: FlightSetup) {
  H.stopCamera();
  fly({ ...setup, ar: false, obstacles: setup.virtualInAr ?? setup.obstacles, virtualInAr: undefined });
}

function arOrigin(setup: FlightSetup, map: SkylineMap, distM: number) {
  const root = H.show(
    `<div class="scan sim-scan">
      <div class="top"><span class="pill" id="status">🧭 Set your launch direction</span></div>
      <div class="sim-guide"><div class="sim-guide-arrow">⬆</div><div>Your kite will rise here</div></div>
      <div class="bottom">
        <div class="card"><b>Turn so your back is to the (simulated) wind</b>
          <p class="small muted" style="margin:6px 0">Face the open sky you want to fly in, hold the phone level and still. The kite launches straight ahead.</p>
          <div class="row between small"><span>Steady</span><b id="st">0%</b></div><div class="meter"><i id="bar"></i></div></div>
        <button class="btn block" id="set" disabled>✅ Launch here</button>
        <button class="btn ghost sm block" id="back">← Back to scan</button>
      </div>
    </div>`,
    { raw: true, keepCamera: true },
  );
  const v = H.video()!;
  v.className = 'preview';
  root.prepend(v);
  void v.play();
  let orient: { a: number; b: number; g: number; t: number } | null = null;
  const shake = new ShakeMeter();
  const tm = new TrackingMonitor(0.3, 1.0);
  const onO = (e: DeviceOrientationEvent) => (orient = { a: e.alpha ?? 0, b: e.beta ?? 0, g: e.gamma ?? 0, t: performance.now() });
  const onM = (e: DeviceMotionEvent) => e.acceleration && shake.push(e.acceleration.x ?? 0, e.acceleration.y ?? 0, e.acceleration.z ?? 0);
  addEventListener('deviceorientation', onO);
  addEventListener('devicemotion', onM);
  H.cleanup(() => (removeEventListener('deviceorientation', onO), removeEventListener('devicemotion', onM)));
  let steady = 0;
  const timer = window.setInterval(() => {
    const ok = tm.update({ orientAge: orient ? (performance.now() - orient.t) / 1000 : 9, cameraAge: 0, brightness: 0.5, shake: shake.value, hidden: document.hidden }, 0.1);
    steady = ok && shake.value < 1.6 ? Math.min(1, steady + 0.1) : Math.max(0, steady - 0.2);
    q(root, '#st').textContent = `${Math.round(steady * 100)}%`;
    q(root, '#bar').style.width = `${steady * 100}%`;
    q<HTMLButtonElement>(root, '#set').disabled = steady < 1;
  }, 100);
  H.cleanup(() => clearInterval(timer));
  q(root, '#back').addEventListener('click', () => arScan(setup));
  q(root, '#set').addEventListener('click', () => {
    if (!orient) return;
    const h0 = currentHeading(orient.a, orient.b, orient.g);
    // The scan was recorded with heading 0; rotate the skyline into the flight frame.
    const turned = new SkylineMap();
    const shift = Math.round(((h0 * 180) / Math.PI) / 5);
    turned.bins = map.bins.map((_, i) => map.bins[(((i + shift) % 72) + 72) % 72]);
    const obstacles = [...turned.obstacles(distM), ...(setup.virtualInAr ?? [])];
    fly({ ...setup, ar: true, h0, skyline: turned, obstacleDist: distM, obstacles });
  });
}

// ------------------------------------------------------------- flight

let current: FlightSession | null = null;

function fly(setup: FlightSetup) {
  const root = H.show(hudMarkup(setup, P), { raw: true, keepCamera: setup.ar });
  current?.destroy();
  current = new FlightSession(setup, {
    // The session looks things up inside this element, including #sim itself.
    root: root.parentElement ?? root,
    progress: P,
    vibrate: H.vibrate(),
    lowPower: H.lowPower(),
    video: setup.ar ? H.video() : null,
    persist,
    onExit: (r) => {
      current = null;
      if (setup.ar) H.stopCamera();
      summary(r);
    },
    onSwitchTo3D: () => {
      current = null;
      to3D(setup);
    },
  });
  H.cleanup(() => {
    current?.destroy();
    current = null;
  });
}

// ------------------------------------------------------------- summary

function summary(r: FlightResult) {
  const s = r.score;
  const award = s.airtime > 3 || r.lessonDone ? recordFlight(P, { score: s, rings: r.rings, lessonDone: r.lessonDone, strongWindAir: r.strongWindAir }) : null;
  let extra = '';
  const L = r.setup.lesson;
  if (L && r.lessonDone) {
    const st = lessonStars(s.total);
    const old = P.lessons[L.id];
    P.lessons[L.id] = { stars: Math.max(st, old?.stars ?? 0), best: Math.max(s.total, old?.best ?? 0) };
    extra = `<div class="card sim-win">🎉 <b>Lesson passed!</b> ${stars(st)}</div>`;
  } else if (L && r.lessonFailed) extra = `<div class="card sim-fail">❌ <b>Not passed:</b> ${esc(r.lessonFailed)}</div>`;
  const C = r.setup.course;
  if (C && r.courseTime !== null) {
    const st = courseStars(r.courseTime, C.par);
    const old = P.courses[C.id];
    P.courses[C.id] = { stars: Math.max(st, old?.stars ?? 0), bestTime: Math.min(r.courseTime, old?.bestTime ?? Infinity) };
    extra = `<div class="card sim-win">🏁 <b>${fmtTime(r.courseTime)}</b> (par ${C.par}s) ${stars(st)}</div>`;
  } else if (C) extra = `<div class="card sim-fail">❌ ${esc(r.lessonFailed ?? 'Course not finished')} · ${r.rings}/${C.rings.length} rings</div>`;
  // New unlocks that depend on lesson/course results.
  if (award) {
    for (const c of COSMETICS) if (!P.unlocked.includes(c.id) && c.rule(P)) (P.unlocked.push(c.id), award.newUnlocks.push(c));
  }
  persist();
  const rated = s.parts.filter((p) => p.value !== null);
  const reweighted = rated.length < s.parts.length;
  const root = H.show(`
    ${head('Flight summary')}
    ${extra}
    <div class="card center sim-score"><div class="sim-total">${s.total}</div><div><b>${scoreWord(s.total)}</b></div><div class="small muted">${esc(s.headline)}</div></div>
    <div class="card" style="margin-top:10px"><b>How your score was worked out</b>
      ${s.parts
        .map(
          (p) => `<div class="sim-part ${p.value === null ? 'na' : ''}"><div class="row between"><span>${SCORE_LABEL[p.key].icon} ${SCORE_LABEL[p.key].name} <small class="muted">${p.weight}%</small></span><b>${p.value === null ? 'not rated' : p.value}</b></div>
          ${p.value === null ? '' : `<div class="meter"><i style="width:${p.value}%"></i></div>`}<div class="small muted">${esc(p.why)}${p.value !== null && reweighted ? ` Counts ${Math.round(p.share * 100)}% this flight.` : ''}</div></div>`,
        )
        .join('')}
      ${reweighted ? '<p class="small muted">Parts that this flight gave no chance to show are left out, and the rest are scaled up to 100%.</p>' : ''}
    </div>
    <div class="card sim-stats" style="margin-top:10px">
      <div>⏱ <b>${fmtTime(s.airtime)}</b><small>in the air</small></div><div>⬆ <b>${Math.round(s.maxAlt)} m</b><small>highest</small></div>
      <div>⚠️ <b>${s.stalls}</b><small>stalls</small></div><div>🛟 <b>${s.recoveries}</b><small>recoveries</small></div>
      <div>💥 <b>${s.collisions}</b><small>contacts</small></div><div>🛬 <b>${{ gentle: 'gentle', hard: 'hard', crash: 'crash', none: '–' }[s.landing]}</b><small>landing</small></div>
    </div>
    ${award ? `<div class="card" style="margin-top:10px"><b>Rewards</b><p class="small">+${award.xp} XP${award.tokens ? ` · +${award.tokens} 🎟️` : ''}</p>
      ${award.rankUp ? `<p>🎊 New rank: <b>${award.rankUp.icon} ${award.rankUp.name}</b></p>` : ''}
      ${award.missionsDone.map((m) => `<p class="small">✅ Mission: ${esc(m.text)}</p>`).join('')}
      ${award.newUnlocks.map((c) => `<p class="small">🔓 Unlocked: ${c.icon} ${esc(c.name)}</p>`).join('')}</div>` : '<p class="small muted center">Fly a little longer to earn XP.</p>'}
    <div class="row" style="margin-top:12px"><button class="btn blue grow" id="again">🔄 Fly again</button><button class="btn ghost grow" id="hub">Menu</button></div>`);
  back(root, hub);
  q(root, '#hub').addEventListener('click', hub);
  q(root, '#again').addEventListener('click', () => (r.setup.ar ? arSafety({ ...r.setup, ar: true }) : fly({ ...r.setup, wind: r.setup.kind === 'free' || r.setup.kind === 'festival' ? windForPreset(P.prefs.wind) : r.setup.wind })));
}

// ------------------------------------------------------------- progress & options

function progressScreen() {
  refreshMissions(P);
  persist();
  const r = rankOf(P);
  const mission = (m: { id: string; progress: number; claimed: boolean }) => {
    const d = missionById(m.id);
    if (!d) return '';
    const pct = Math.round((m.progress / d.goal) * 100);
    return `<div class="sim-part"><div class="row between"><span>${m.claimed ? '✅' : '🎯'} ${esc(d.text)}</span><small>${d.tokens} 🎟️</small></div><div class="meter"><i style="width:${pct}%"></i></div></div>`;
  };
  const kinds: [string, string][] = [['skin', 'Kite looks'], ['string', 'Strings'], ['trail', 'Trails'], ['env', 'Places'], ['badge', 'Badges']];
  const root = H.show(`
    ${head('🏅 Missions & Rewards')}
    <div class="card"><b>${r.rank.icon} ${r.rank.name}</b> · ${P.xp} XP · best score ${P.bestScore}
      <div class="sim-ranks">${RANKS.map((k, i) => `<span class="${i <= r.index ? 'on' : ''}" title="${k.name}: ${k.xp} XP, best ${k.best}+">${k.icon}</span>`).join('')}</div></div>
    <div class="card" style="margin-top:10px"><b>Today</b>${P.daily.list.map(mission).join('')}</div>
    <div class="card" style="margin-top:10px"><b>This week</b>${P.weekly.list.map(mission).join('')}</div>
    ${kinds
      .map(
        ([k, name]) => `<h3 class="sim-h">${name}</h3><div class="sim-cos">${COSMETICS.filter((c) => c.kind === k)
          .map((c) => {
            const have = P.unlocked.includes(c.id);
            const on = (P.equipped as Record<string, string>)[k] === c.id;
            return `<button data-cos="${c.id}" class="${on ? 'on' : ''}" ${have && k !== 'badge' ? '' : 'disabled'}><span>${have ? c.icon : '🔒'}</span><b>${esc(c.name)}</b><small>${have ? (on ? 'In use' : k === 'badge' ? 'Earned' : 'Tap to use') : esc(c.how)}</small></button>`;
          })
          .join('')}</div>`,
      )
      .join('')}`);
  back(root, hub);
  qa(root, '[data-cos]').forEach((b) =>
    b.addEventListener('click', () => {
      const c = cosmeticById(b.dataset.cos!)!;
      (P.equipped as Record<string, string>)[c.kind] = c.id;
      persist();
      sfx.click();
      progressScreen();
    }),
  );
}

function optionsScreen(done: () => void) {
  const p = P.prefs;
  const root = H.show(`
    ${head('⚙️ Controls & accessibility')}
    <div class="card sim-opts">
      <label><span>Hand</span><div class="tabs" id="hand"><button data-h="right" class="${p.hand === 'right' ? 'on' : ''}">Right-handed</button><button data-h="left" class="${p.hand === 'left' ? 'on' : ''}">Left-handed</button></div></label>
      <label><span>Steering sensitivity <b id="sv">${p.sensitivity.toFixed(1)}</b></span><input type="range" id="sens" min="0.4" max="1.6" step="0.1" value="${p.sensitivity}"></label>
      <label class="row"><input type="checkbox" id="gyro" ${p.gyro ? 'checked' : ''}> Tilt the phone to steer (optional)</label>
      <label class="row"><input type="checkbox" id="easy" ${p.easy ? 'checked' : ''}> Accessibility preset: bigger buttons, gentler steering, tap-to-hold PULL/RELEASE</label>
      <label class="row"><input type="checkbox" id="calm" ${p.lowDistraction ? 'checked' : ''}> Low-distraction HUD (fewer panels)</label>
    </div>
    <div class="card small" style="margin-top:10px"><b>How to fly</b>
      <ul><li><b>Steer</b>: touch and hold the left or right side of the sky.</li>
      <li><b>PULL</b> reels line in: more lift and more pull. <b>RELEASE</b> lets line out: the kite drifts back and drops.</li>
      <li><b>Reel</b>: spin the wheel clockwise to reel in, anticlockwise to let out.</li>
      <li>Keyboard: ←/→ steer, ↑ pull, ↓ release, Space launch, P pause.</li>
      <li>Icons and words show every state too, not just colours.</li></ul></div>
    <button class="btn blue block" id="ok" style="margin-top:12px">Done</button>`);
  back(root, done);
  qa(root, '#hand [data-h]').forEach((b) => b.addEventListener('click', () => (qa(root, '#hand [data-h]').forEach((x) => x.classList.toggle('on', x === b)), (p.hand = b.dataset.h as 'left' | 'right'), persist())));
  const sens = q<HTMLInputElement>(root, '#sens');
  sens.addEventListener('input', () => ((p.sensitivity = Number(sens.value)), (q(root, '#sv').textContent = p.sensitivity.toFixed(1)), persist()));
  const box = (id: string, set: (v: boolean) => void) => q<HTMLInputElement>(root, id).addEventListener('change', (e) => (set((e.target as HTMLInputElement).checked), persist()));
  box('#gyro', async (v) => {
    p.gyro = v;
    if (v) await H.requestMotion();
  });
  box('#easy', (v) => {
    p.easy = v;
    if (v) p.assist = 'beginner';
  });
  box('#calm', (v) => (p.lowDistraction = v));
  q(root, '#ok').addEventListener('click', done);
}
