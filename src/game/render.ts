import type { KiteDef, Theme } from '../data';
import { makeRng } from './rng';

/** Drawing helpers. All take screen-space pixels. */

/**
 * A 360° panorama for the 2D sky. Positions are world units along the circle
 * (0..C, where C = 360°); the view shows `span` units centred on `cx`.
 */
export interface Backdrop {
  C: number;
  /** Mirrored panorama (the Friend Battle guest sees the world mirrored). */
  mirror: boolean;
  buildings: { x: number; w: number; h: number; kind: number; hue: number }[];
  trees: { x: number; r: number; h: number }[];
  clouds: { x: number; y: number; s: number; speed: number; puffs: { dx: number; dy: number; r: number }[] }[];
  /** Phases of the two seamless hill ranges. */
  hillPh: number[];
  birds: { x: number; y: number; s: number; phase: number; speed: number }[];
}

export interface View {
  cx: number;
  span: number;
  C: number;
  /** Horizon height as a fraction of the screen from the top (default 0.86). */
  horizon?: number;
  /** Compass marks on the ground (only useful in the 360° sky). */
  compass?: boolean;
  /** Scales the height of hills, buildings and trees (the simulator's wider sky). */
  hScale?: number;
}

const wrapTo = (d: number, C: number) => d - C * Math.round(d / C);
/** Screen x of a panorama point, or null when it is out of view. */
function px(v: View, w: number, x: number, margin: number): number | null {
  const sx = (wrapTo(x - v.cx, v.C) + v.span / 2) * (w / v.span);
  return sx < -margin || sx > w + margin ? null : sx;
}

export function makeBackdrop(seed: number, C = 4, mirror = false): Backdrop {
  const r = makeRng(seed);
  const buildings: Backdrop['buildings'] = [];
  // Landmarks so you can tell which way you are facing: a temple to the north,
  // a TV tower to the east, a domed palace to the south, a minaret to the west.
  const landmarks = [
    { x: 0, w: 0.09, h: 0.3, kind: 2 },
    { x: C * 0.25, w: 0.035, h: 0.42, kind: 3 },
    { x: C * 0.5, w: 0.12, h: 0.22, kind: 1 },
    { x: C * 0.75, w: 0.03, h: 0.36, kind: 4 },
  ];
  let x = 0;
  while (x < C - 0.04) {
    const w = 0.028 + r() * 0.06;
    const near = landmarks.some((l) => Math.abs(wrapTo(x + w / 2 - l.x, C)) < l.w * 0.9);
    if (!near) buildings.push({ x, w, h: 0.07 + r() * 0.2, kind: r() < 0.15 ? 1 : r() < 0.1 ? 2 : 0, hue: r() });
    x += w * (0.75 + r() * 0.35);
  }
  for (const l of landmarks) buildings.push({ x: l.x - l.w / 2, w: l.w, h: l.h, kind: l.kind, hue: 0.9 });
  const trees = Array.from({ length: 56 }, () => ({ x: r() * C, r: 0.025 + r() * 0.035, h: 0.04 + r() * 0.05 }));
  const clouds = Array.from({ length: 26 }, () => ({ x: r() * C, y: 0.45 + r() * 0.5, s: 0.6 + r() * 0.9, speed: 0.4 + r() * 0.8, puffs: [] as { dx: number; dy: number; r: number }[] }));
  const birds = Array.from({ length: 14 }, () => ({ x: r() * C, y: 0.55 + r() * 0.35, s: 0.6 + r() * 0.6, phase: r() * 6, speed: 0.03 + r() * 0.04 }));
  // Scenery detail from its own stream, so the skyline stays the same.
  const r2 = makeRng(seed ^ 0x2c1b3c6d);
  const hillPh = Array.from({ length: 10 }, () => r2() * Math.PI * 2);
  for (const c of clouds) {
    // A cumulus: a flat-bottomed row of puffs with a few towering on top.
    const n = 4 + Math.floor(r2() * 3);
    for (let i = 0; i < n; i++) {
      const u = n === 1 ? 0 : i / (n - 1) - 0.5;
      c.puffs.push({ dx: u * 3.4, dy: 0.45 + r2() * 0.2, r: 0.62 + r2() * 0.25 });
    }
    const m = 2 + Math.floor(r2() * 3);
    for (let i = 0; i < m; i++) c.puffs.push({ dx: (r2() - 0.5) * 2.2, dy: 1 + r2() * 0.8, r: 0.6 + r2() * 0.45 });
  }
  if (mirror) {
    const m = (x: number) => (((C - x) % C) + C) % C;
    for (const b of buildings) b.x = (((C - b.x - b.w) % C) + C) % C;
    for (const t of trees) t.x = m(t.x);
    for (const c of clouds) c.x = m(c.x);
    for (const b of birds) b.x = m(b.x);
  }
  return { C, mirror, buildings, trees, clouds, birds, hillPh };
}

interface ThemeDef {
  /** Sky gradient, top to horizon. */
  sky: string[];
  /** Haze colour at the horizon (also used for atmospheric depth). */
  haze: string;
  far: string;
  near: string;
  /** Distant and nearer hills. */
  hills: [string, string];
  ground: string[];
  sun: string | null;
  /** Cloud lit side and shaded underside. */
  cloud: [string, string];
  /** Lit windows at dusk. */
  lights: boolean;
}

const THEMES: Record<Theme, ThemeDef> = {
  morning: { sky: ['#2f74e8', '#5d9df5', '#a9d3ff', '#e4f3ff'], haze: '#eaf5ff', far: '#9db3cf', near: '#6a7f9c', hills: ['#a9bfd8', '#7f9f8a'], ground: ['#86c56c', '#5ea84f', '#3f8a3c'], sun: '#fff6c8', cloud: ['#ffffff', '#d5e1f2'], lights: false },
  windy: { sky: ['#3a62c4', '#6b93df', '#aac4ef', '#e1eafa'], haze: '#e4ebf7', far: '#98a7c0', near: '#5f6d88', hills: ['#a6b3c9', '#7b9283'], ground: ['#8cbb70', '#63984f', '#467a3d'], sun: null, cloud: ['#f4f7fc', '#a9b6cc'], lights: false },
  battle: { sky: ['#1557e0', '#3f8cf5', '#8fc6ff', '#dcefff'], haze: '#e3f1ff', far: '#8ea7c9', near: '#56708f', hills: ['#a2b9d6', '#729a7f'], ground: ['#7cbc63', '#55a04a', '#367c35'], sun: '#ffffff', cloud: ['#ffffff', '#d2deef'], lights: false },
  city: { sky: ['#3488f0', '#68aef8', '#b4dbff', '#eef8ff'], haze: '#f0f7ff', far: '#a9b7c9', near: '#6e7f97', hills: ['#b2c2d4', '#86a690'], ground: ['#90c67c', '#69a85b', '#4a8a44'], sun: '#fff3b0', cloud: ['#ffffff', '#dae4f2'], lights: false },
  festival: { sky: ['#1d0b45', '#5a1f6e', '#c0397a', '#ff9e5e'], haze: '#ffb07a', far: '#6e3b6e', near: '#35193f', hills: ['#8a4a72', '#4a2a48'], ground: ['#4f4234', '#3d3228', '#2a221b'], sun: '#ffd27a', cloud: ['#ffc9b8', '#8a4f8a'], lights: true },
};

/** Smooth, seamless hill height (0..1) around the 360° panorama. */
function hillAt(bd: Backdrop, layer: 0 | 1, x: number): number {
  const ks = layer === 0 ? [2, 5, 9, 17, 29] : [3, 7, 13, 23, 41];
  const amp = [0.42, 0.28, 0.16, 0.09, 0.05];
  const ph = bd.hillPh;
  let v = 0;
  for (let i = 0; i < ks.length; i++) v += amp[i] * Math.sin((2 * Math.PI * ks[i] * x) / bd.C + ph[layer * 5 + i]);
  return 0.5 + v * 0.55;
}

const spriteCache = new Map<string, HTMLCanvasElement>();
function cloudSprite(c: Backdrop['clouds'][number], idx: number, r: number, th: ThemeDef, key: string): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const k = `${key}:${idx}:${Math.round(r)}`;
  const hit = spriteCache.get(k);
  if (hit) return hit;
  if (spriteCache.size > 160) spriteCache.clear();
  const W = Math.ceil(r * 6.4);
  const H = Math.ceil(r * 3.6);
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  const cx = W / 2;
  const base = H * 0.78;
  // Body: each puff is a lit sphere, painted from the back (the towering tops)
  // to the front (the low row), so every puff casts a soft shade on the one
  // behind it and the cloud has real volume.
  const order = [...c.puffs].sort((a, b) => b.dy - a.dy);
  for (const p of order) {
    const px = cx + p.dx * r;
    const py = base - p.dy * r;
    const R = p.r * r;
    // A soft shade on the puffs behind, just outside this one.
    const ao = g.createRadialGradient(px + R * 0.15, py + R * 0.1, R * 0.8, px + R * 0.15, py + R * 0.1, R * 1.25);
    ao.addColorStop(0, 'rgba(60,70,100,0.14)');
    ao.addColorStop(1, 'rgba(60,70,100,0)');
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = ao;
    g.fillRect(px - R * 1.4, py - R * 1.4, R * 2.8, R * 2.8);
    g.globalCompositeOperation = 'source-over';
    const sph = g.createRadialGradient(px - R * 0.38, py - R * 0.45, R * 0.06, px, py, R);
    sph.addColorStop(0, '#ffffff');
    sph.addColorStop(0.45, th.cloud[0]);
    sph.addColorStop(0.85, mix(th.cloud[0], th.cloud[1], 0.4));
    sph.addColorStop(1, mix(th.cloud[0], th.cloud[1], 0.75));
    g.fillStyle = sph;
    g.beginPath();
    g.arc(px, py, R, 0, Math.PI * 2);
    g.fill();
  }
  // Flat, darker base.
  g.globalCompositeOperation = 'source-atop';
  const bg = g.createLinearGradient(0, base - r * 0.5, 0, base + r * 0.4);
  bg.addColorStop(0, 'rgba(0,0,0,0)');
  bg.addColorStop(1, th.cloud[1]);
  g.fillStyle = bg;
  g.fillRect(0, base - r * 0.5, W, r);
  // A soft, slightly flat base instead of round puff bottoms.
  g.globalCompositeOperation = 'destination-out';
  const cut = g.createLinearGradient(0, base - r * 0.15, 0, base + r * 0.45);
  cut.addColorStop(0, 'rgba(0,0,0,0)');
  cut.addColorStop(1, 'rgba(0,0,0,1)');
  g.fillStyle = cut;
  g.fillRect(0, base - r * 0.15, W, H);
  g.globalCompositeOperation = 'source-atop';
  // Sunlit rims on the top puffs.
  for (const p of c.puffs) {
    if (p.dy < 0.6) continue;
    const px = cx + p.dx * r - p.r * r * 0.25;
    const py = base - p.dy * r - p.r * r * 0.35;
    const hg = g.createRadialGradient(px, py, 0, px, py, p.r * r);
    hg.addColorStop(0, 'rgba(255,255,255,0.75)');
    hg.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = hg;
    g.fillRect(px - p.r * r, py - p.r * r, p.r * r * 2, p.r * r * 2);
  }
  g.globalCompositeOperation = 'source-over';
  spriteCache.set(k, cv);
  return cv;
}

export function drawSky2D(ctx: CanvasRenderingContext2D, w: number, h: number, theme: Theme, bd: Backdrop, t: number, windX: number, view: View = { cx: 0, span: w / h, C: bd.C }) {
  const th = THEMES[theme];
  const horizon = h * (view.horizon ?? 0.86);
  const g = ctx.createLinearGradient(0, 0, 0, horizon);
  g.addColorStop(0, th.sky[0]);
  g.addColorStop(0.35, th.sky[1]);
  g.addColorStop(0.75, th.sky[2]);
  g.addColorStop(1, th.sky[3]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // The sun stays in one direction, so it moves across the screen as you turn.
  const sunX = th.sun ? px(view, w, bd.C * (bd.mirror ? -0.08 : 0.08), h * 0.6) : null;
  if (th.sun && sunX != null) {
    const sx = sunX;
    const sy = h * (theme === 'festival' ? 0.66 : 0.14);
    // Wide warm bloom lighting up the sky around the sun.
    const bloom = ctx.createRadialGradient(sx, sy, 0, sx, sy, h * 0.6);
    bloom.addColorStop(0, th.sun + '66');
    bloom.addColorStop(0.35, th.sun + '22');
    bloom.addColorStop(1, th.sun + '00');
    ctx.fillStyle = bloom;
    ctx.fillRect(sx - h * 0.6, sy - h * 0.6, h * 1.2, h * 1.2);
    // Faint rays turning slowly.
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(t * 0.02);
    ctx.fillStyle = th.sun + '14';
    for (let i = 0; i < 12; i++) {
      ctx.rotate(Math.PI / 6);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(h * 0.55, -h * 0.03);
      ctx.lineTo(h * 0.55, h * 0.03);
      ctx.fill();
    }
    ctx.restore();
    const sg = ctx.createRadialGradient(sx, sy, 0, sx, sy, h * 0.11);
    sg.addColorStop(0, '#ffffff');
    sg.addColorStop(0.28, th.sun);
    sg.addColorStop(0.42, th.sun + 'aa');
    sg.addColorStop(1, th.sun + '00');
    ctx.fillStyle = sg;
    ctx.fillRect(sx - h * 0.12, sy - h * 0.12, h * 0.24, h * 0.24);
  }

  // Clouds drift with the wind, all the way round. Higher ones are bigger and
  // brighter; low ones are smaller and fade into the haze.
  for (let i = 0; i < bd.clouds.length; i++) {
    const c = bd.clouds[i];
    const x = c.x + t * 0.012 * c.speed * (0.3 + windX * 4);
    const r = h * 0.05 * c.s * (0.55 + c.y * 0.6);
    const cx = px(view, w, x, r * 3.4);
    if (cx == null) continue;
    const cy = h * (1 - c.y);
    const spr = cloudSprite(c, i, r, th, theme);
    ctx.globalAlpha = Math.min(1, 0.45 + (c.y - 0.4) * 1.4);
    if (spr) ctx.drawImage(spr, cx - spr.width / 2, cy - spr.height * 0.78);
    else drawCloud(ctx, cx, cy, r, th.cloud[0]);
  }
  ctx.globalAlpha = 1;

  // Ambient birds: scenery only, never targets (BRD 6.1).
  ctx.strokeStyle = theme === 'festival' ? 'rgba(40,10,40,0.6)' : 'rgba(30,40,60,0.55)';
  ctx.lineWidth = Math.max(1, h * 0.0025);
  for (const b of bd.birds) {
    const bx = px(view, w, b.x + t * b.speed * 0.5, h * 0.05);
    if (bx == null) continue;
    const by = h * (1 - b.y) + Math.sin(t * 0.8 + b.phase) * h * 0.01;
    const flap = Math.sin(t * 9 + b.phase) * 0.5 + 0.5;
    const s = h * 0.012 * b.s;
    ctx.beginPath();
    ctx.moveTo(bx - s, by - s * flap * 0.6);
    ctx.quadraticCurveTo(bx - s * 0.4, by - s * 0.1, bx, by);
    ctx.quadraticCurveTo(bx + s * 0.4, by - s * 0.1, bx + s, by - s * flap * 0.6);
    ctx.stroke();
  }

  // Haze band along the horizon.
  const hz = ctx.createLinearGradient(0, horizon - h * 0.3, 0, horizon);
  hz.addColorStop(0, th.haze + '00');
  hz.addColorStop(1, th.haze + 'aa');
  ctx.fillStyle = hz;
  ctx.fillRect(0, horizon - h * 0.3, w, h * 0.3);
}

/** Mix two colours (hex or rgb()/rgba()), t = 0..1 towards b. */
function mix(a: string, b: string, t: number): string {
  const ca = rgbOf(a);
  const cb = rgbOf(b);
  const m = (i: number) => Math.round(ca[i] + (cb[i] - ca[i]) * t);
  return `rgb(${m(0)},${m(1)},${m(2)})`;
}
function rgbOf(c: string): number[] {
  if (c[0] === '#') {
    const n = parseInt(c.slice(1, 7), 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  }
  const m = c.match(/[\d.]+/g);
  return m ? m.slice(0, 3).map(Number) : [255, 255, 255];
}

function shade(hex: string, k: number): string {
  // k < 0 darkens, k > 0 lightens.
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) => Math.round(k < 0 ? c * (1 + k) : c + (255 - c) * k);
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

export function drawGround2D(ctx: CanvasRenderingContext2D, w: number, h: number, theme: Theme, bd: Backdrop, view: View = { cx: 0, span: w / h, C: bd.C }) {
  const th = THEMES[theme];
  const base = h * (view.horizon ?? 0.86);
  const unit = w / view.span;
  const sgn = bd.mirror ? -1 : 1;
  const hh = h * (view.hScale ?? 1);

  // Two ranges of hills behind the city, fading into the haze.
  for (const layer of [0, 1] as const) {
    const top = layer === 0 ? hh * 0.19 : hh * 0.1;
    const step = Math.max(4, Math.round(w / 140));
    ctx.beginPath();
    ctx.moveTo(0, base);
    for (let sx = 0; sx <= w + step; sx += step) {
      const wx = view.cx + (sx / w - 0.5) * view.span;
      ctx.lineTo(sx, base - top * hillAt(bd, layer, sgn * wx) - hh * 0.01);
    }
    ctx.lineTo(w, base);
    ctx.closePath();
    const hg = ctx.createLinearGradient(0, base - top, 0, base);
    hg.addColorStop(0, th.hills[layer]);
    hg.addColorStop(1, th.haze);
    ctx.fillStyle = hg;
    ctx.globalAlpha = layer === 0 ? 0.75 : 0.9;
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Skyline: towers, domes, temple spires and the four landmarks. Each block is
  // lit from above with a shaded side, rooftop clutter and windows.
  const sunLeft = !bd.mirror;
  for (const b of bd.buildings) {
    const bxl = px(view, w, b.x, b.w * unit + h * 0.1);
    if (bxl == null) continue;
    const bx = bxl;
    const bw = b.w * unit;
    const bh = b.h * hh;
    const col = b.hue > 0.5 ? th.far : th.near;
    const body = ctx.createLinearGradient(0, base - bh, 0, base);
    body.addColorStop(0, shade(col, 0.12));
    body.addColorStop(1, shade(col, -0.12));
    ctx.fillStyle = body;
    if (b.kind === 3) {
      // TV tower: a thin mast with a pod.
      ctx.fillRect(bx + bw * 0.4, base - bh, bw * 0.2, bh);
      ctx.beginPath();
      ctx.ellipse(bx + bw / 2, base - bh * 0.78, bw * 0.75, bw * 0.35, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(bx + bw * 0.1, base - bh * 0.79, bw * 0.8, bw * 0.06);
      ctx.fillStyle = shade(col, -0.2);
      ctx.fillRect(bx + bw / 2 - 1, base - bh - bw * 1.2, 2, bw * 1.2);
      ctx.fillStyle = '#ff4d4d';
      ctx.fillRect(bx + bw / 2 - 2, base - bh - bw * 1.2 - 2, 4, 4);
      continue;
    }
    if (b.kind === 4) {
      // Minaret.
      ctx.fillRect(bx, base - bh, bw, bh);
      ctx.fillRect(bx - bw * 0.2, base - bh * 0.7, bw * 1.4, bh * 0.04);
      ctx.beginPath();
      ctx.arc(bx + bw / 2, base - bh, bw * 0.6, Math.PI, 0);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(bx + bw * 0.1, base - bh - bw * 0.5);
      ctx.lineTo(bx + bw / 2, base - bh - bw * 1.6);
      ctx.lineTo(bx + bw * 0.9, base - bh - bw * 0.5);
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.fillRect(sunLeft ? bx + bw * 0.65 : bx, base - bh, bw * 0.35, bh);
      continue;
    }
    ctx.fillRect(bx, base - bh, bw, bh);
    // 2.5D: the block has depth. We see the roof and the side facing the middle
    // of the screen, receding towards the vanishing point.
    {
      const mid = bx + bw / 2;
      const dir = mid < w / 2 ? 1 : -1;
      const dx = dir * Math.min(bw * 0.5, bw * 0.12 + (Math.abs(mid - w / 2) / w) * bw * 0.8);
      const dy = -Math.min(bw * 0.28, hh * 0.012);
      const top = base - bh;
      const xe = dir > 0 ? bx + bw : bx;
      const sideG = ctx.createLinearGradient(xe, 0, xe + dx, 0);
      sideG.addColorStop(0, shade(col, -0.3));
      sideG.addColorStop(1, shade(col, -0.18));
      ctx.fillStyle = sideG;
      ctx.beginPath();
      ctx.moveTo(xe, top);
      ctx.lineTo(xe + dx, top + dy);
      ctx.lineTo(xe + dx, base + dy * 0.2);
      ctx.lineTo(xe, base);
      ctx.closePath();
      ctx.fill();
      if (b.kind === 0) {
        ctx.fillStyle = shade(col, 0.22);
        ctx.beginPath();
        ctx.moveTo(bx, top);
        ctx.lineTo(bx + bw, top);
        ctx.lineTo(bx + bw + dx, top + dy);
        ctx.lineTo(bx + dx, top + dy);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = body;
    }
    if (b.kind === 1) {
      ctx.beginPath();
      ctx.arc(bx + bw / 2, base - bh, bw * 0.45, Math.PI, 0);
      ctx.fill();
      const dg = ctx.createRadialGradient(bx + bw * 0.38, base - bh - bw * 0.2, 0, bx + bw / 2, base - bh, bw * 0.45);
      dg.addColorStop(0, 'rgba(255,255,255,0.35)');
      dg.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = dg;
      ctx.beginPath();
      ctx.arc(bx + bw / 2, base - bh, bw * 0.45, Math.PI, 0);
      ctx.fill();
      ctx.fillStyle = shade(col, -0.2);
      ctx.fillRect(bx + bw / 2 - 1, base - bh - bw * 0.75, 2, bw * 0.3);
    } else if (b.kind === 2) {
      ctx.beginPath();
      ctx.moveTo(bx, base - bh);
      ctx.lineTo(bx + bw / 2, base - bh - bw * 0.9);
      ctx.lineTo(bx + bw, base - bh);
      ctx.fill();
      // Temple flag.
      ctx.fillStyle = '#ff8a1f';
      ctx.beginPath();
      ctx.moveTo(bx + bw / 2, base - bh - bw * 0.9);
      ctx.lineTo(bx + bw / 2 + bw * 0.22, base - bh - bw * 0.98);
      ctx.lineTo(bx + bw / 2, base - bh - bw * 1.06);
      ctx.fill();
    } else {
      // Windows: a grid, some lit.
      const rows = Math.floor(bh / (hh * 0.022));
      for (let i = 1; i < rows; i++) {
        for (let j = 0; j < 3; j++) {
          const lit = ((i * 7 + j * 13 + Math.floor(b.hue * 97)) % 9) < (th.lights ? 5 : 2);
          ctx.fillStyle = lit ? (th.lights ? 'rgba(255,214,120,0.85)' : 'rgba(255,250,225,0.45)') : 'rgba(20,30,55,0.28)';
          ctx.fillRect(bx + bw * (0.15 + j * 0.28), base - bh + i * hh * 0.022, bw * 0.15, hh * 0.009);
        }
      }
      // Rooftop: a parapet, and a water tank or an antenna on some.
      ctx.fillStyle = shade(col, -0.25);
      ctx.fillRect(bx - 1, base - bh, bw + 2, Math.max(1.5, hh * 0.004));
      const roof = Math.floor(b.hue * 10) % 3;
      if (roof === 0) ctx.fillRect(bx + bw * 0.6, base - bh - hh * 0.014, bw * 0.24, hh * 0.014);
      else if (roof === 1) ctx.fillRect(bx + bw * 0.3, base - bh - hh * 0.03, 1.5, hh * 0.03);
    }
    // Light falls across the front face from the sun's side.
    const lg = ctx.createLinearGradient(bx, 0, bx + bw, 0);
    lg.addColorStop(0, sunLeft ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.12)');
    lg.addColorStop(1, sunLeft ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.1)');
    ctx.fillStyle = lg;
    ctx.fillRect(bx, base - bh, bw, bh);
  }
  // Atmospheric depth: the bottom of the skyline melts into the haze.
  const mist = ctx.createLinearGradient(0, base - hh * 0.12, 0, base);
  mist.addColorStop(0, th.haze + '00');
  mist.addColorStop(1, th.haze + '66');
  ctx.fillStyle = mist;
  ctx.fillRect(0, base - hh * 0.12, w, hh * 0.12);

  // Ground: grass with mown stripes running away from you.
  const gg = ctx.createLinearGradient(0, base, 0, h);
  gg.addColorStop(0, th.ground[0]);
  gg.addColorStop(0.4, th.ground[1]);
  gg.addColorStop(1, th.ground[2]);
  ctx.fillStyle = gg;
  ctx.fillRect(0, base, w, h - base);
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  for (let i = 0; i < 6; i++) {
    const y0 = base + (h - base) * ((i / 6) ** 1.6);
    const y1 = base + (h - base) * (((i + 0.5) / 6) ** 1.6);
    ctx.fillRect(0, y0, w, y1 - y0);
  }
  // Perspective: field lines running away from you to a vanishing point above
  // the horizon. The near ground pans faster than the far, so turning feels 3D.
  {
    const vx = w / 2;
    const vy = base - h * 0.3;
    const tcut = (h - base) / (h - vy);
    const stepW = 0.16;
    const first = Math.round(view.cx / stepW);
    ctx.lineWidth = Math.max(1, h * 0.002);
    for (let k = -14; k <= 14; k++) {
      const X = (first + k) * stepW;
      const xb = vx + (X - view.cx) * unit * 1.7;
      const xt = xb + (vx - xb) * tcut;
      if (Math.max(xb, xt) < -10 || Math.min(xb, xt) > w + 10) continue;
      ctx.strokeStyle = (first + k) % 2 === 0 ? 'rgba(255,255,255,0.1)' : 'rgba(0,40,0,0.08)';
      ctx.beginPath();
      ctx.moveTo(xt, base);
      ctx.lineTo(xb, h);
      ctx.stroke();
    }
    // Depth shading: the near ground is darker, the far ground fades into the light.
    const dg = ctx.createLinearGradient(0, base, 0, h);
    dg.addColorStop(0, 'rgba(255,255,240,0.12)');
    dg.addColorStop(0.5, 'rgba(0,0,0,0)');
    dg.addColorStop(1, 'rgba(0,20,0,0.22)');
    ctx.fillStyle = dg;
    ctx.fillRect(0, base, w, h - base);
  }
  // Trees in front of the skyline: shaded canopies, lit from above.
  const leaf = theme === 'festival' ? ['#3c5236', '#1f2c1c'] : ['#4fa356', '#1f5f2b'];
  for (const t of bd.trees) {
    const tx = px(view, w, t.x, t.r * hh * 2);
    if (tx == null) continue;
    const r = t.r * hh;
    const cy = base - t.h * hh * 0.7;
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.beginPath();
    ctx.ellipse(tx, base + hh * 0.004, r * 1.2, r * 0.18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#5b3a22';
    ctx.fillRect(tx - hh * 0.004, base - t.h * hh * 0.6, hh * 0.008, t.h * hh * 0.6);
    const cg = ctx.createLinearGradient(0, cy - r, 0, cy + r);
    cg.addColorStop(0, leaf[0]);
    cg.addColorStop(1, leaf[1]);
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(tx, cy, r, 0, Math.PI * 2);
    ctx.arc(tx - r * 0.6, base - t.h * hh * 0.5, r * 0.7, 0, Math.PI * 2);
    ctx.arc(tx + r * 0.6, base - t.h * hh * 0.5, r * 0.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,220,0.16)';
    ctx.beginPath();
    ctx.arc(tx - r * 0.3, cy - r * 0.35, r * 0.45, 0, Math.PI * 2);
    ctx.fill();
  }
  // Compass marks along the ground: N E S W and the steps between.
  ctx.font = `800 ${Math.round(h * 0.016)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  for (let i = 0; i < (view.compass === false ? 0 : 8); i++) {
    const x = px(view, w, ((bd.mirror ? -1 : 1) * bd.C * i) / 8, 40);
    if (x == null) continue;
    ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.85)';
    ctx.fillText(names[i], x, base + h * 0.028);
  }
  // A soft vignette pulls the eye to the middle of the sky.
  const vg = ctx.createRadialGradient(w / 2, h * 0.45, Math.min(w, h) * 0.45, w / 2, h * 0.45, Math.max(w, h) * 0.85);
  vg.addColorStop(0, 'rgba(0,0,30,0)');
  vg.addColorStop(1, 'rgba(0,0,30,0.22)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, w, h);
}

export function drawCloud(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.arc(x + r * 1.1, y + r * 0.2, r * 0.8, 0, Math.PI * 2);
  ctx.arc(x - r * 1.1, y + r * 0.25, r * 0.7, 0, Math.PI * 2);
  ctx.arc(x + r * 0.3, y - r * 0.5, r * 0.75, 0, Math.PI * 2);
  ctx.fill();
}

export function drawString(ctx: CanvasRenderingContext2D, ax: number, ay: number, kx: number, ky: number, tension: number, color = 'rgba(255,255,255,0.9)', width = 1.5, opts: { slack?: boolean; windX?: number; glow?: string; far?: number } = {}) {
  const mx = (ax + kx) / 2;
  const my = (ay + ky) / 2;
  const len = Math.hypot(kx - ax, ky - ay);
  // A loose line hangs in a deep curve and is blown downwind; a taut one is almost
  // straight. A long line (far, in screen units of real length) sags more.
  const longK = Math.min(1.8, Math.sqrt(Math.max(0.5, (opts.far ?? 1.15) / 1.15)));
  const sag = len * (opts.slack ? 0.3 : 0.18) * longK * (1 - Math.min(1, tension) * (opts.slack ? 0.4 : 0.92));
  const drift = (opts.windX ?? 0) * len * 0.25;
  ctx.save();
  if (opts.glow) {
    ctx.shadowColor = opts.glow;
    ctx.shadowBlur = width * 6;
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.quadraticCurveTo(mx + sag * 0.3 + drift, my + sag, kx, ky);
  ctx.stroke();
  ctx.restore();
}

export function drawKite(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  angle: number,
  def: Pick<KiteDef, 'colors' | 'tail'>,
  tail: { x: number; y: number }[],
  opts: { glow?: string; alpha?: number; shield?: boolean; t?: number; flutter?: number; fire?: boolean } = {},
) {
  ctx.save();
  ctx.globalAlpha = opts.alpha ?? 1;
  // Tail ribbon (a rope simulated by the engine), tapering towards the end.
  if (tail.length > 1) {
    ctx.strokeStyle = def.tail;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 1; i < tail.length; i++) {
      ctx.lineWidth = size * 0.085 * (1 - (i / tail.length) * 0.55);
      ctx.beginPath();
      ctx.moveTo(tail[i - 1].x, tail[i - 1].y);
      ctx.lineTo(tail[i].x, tail[i].y);
      ctx.stroke();
    }
    ctx.fillStyle = def.tail;
    for (let i = 3; i < tail.length; i += 4) {
      const p = tail[i];
      ctx.beginPath();
      ctx.moveTo(p.x - size * 0.12, p.y - size * 0.06);
      ctx.lineTo(p.x + size * 0.12, p.y + size * 0.06);
      ctx.lineTo(p.x + size * 0.12, p.y - size * 0.06);
      ctx.lineTo(p.x - size * 0.12, p.y + size * 0.06);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.translate(x, y);
  ctx.rotate(angle);
  if (opts.glow) {
    ctx.shadowColor = opts.glow;
    ctx.shadowBlur = size * 0.6;
  }
  if (opts.fire) {
    // Astra: a ring of fire around the kite.
    const ft = opts.t ?? 0;
    const fg = ctx.createRadialGradient(0, 0, size * 0.3, 0, 0, size * 1.5);
    fg.addColorStop(0, 'rgba(255,200,80,0.55)');
    fg.addColorStop(0.6, 'rgba(255,90,20,0.3)');
    fg.addColorStop(1, 'rgba(255,60,0,0)');
    ctx.fillStyle = fg;
    ctx.beginPath();
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const rr = size * (1.25 + Math.sin(a * 5 + ft * 14) * 0.16);
      ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    ctx.fill();
  }
  // The paper sail breathes in the wind: it narrows and bows slightly.
  const fl = (opts.flutter ?? 0) * Math.sin((opts.t ?? 0) * 17 + x * 0.01);
  ctx.scale(1 - Math.abs(fl) * 0.08, 1);
  const w = size * 0.62;
  const top = -size * 0.75;
  const bot = size * 0.95;
  const midY = -size * 0.12;
  // How far the bow (kamaan) bends back: more when the sail fills with wind.
  const bowLift = size * (0.25 + fl * 0.08);
  // Sail outline: the top edges follow the bow's curve, the lower edges are
  // straight paper edges down to the tail end of the spine.
  const sail = new Path2D();
  sail.moveTo(0, top);
  sail.quadraticCurveTo(w * 0.55, midY - bowLift * 0.9, w, midY);
  sail.lineTo(0, bot);
  sail.lineTo(-w, midY);
  sail.quadraticCurveTo(-w * 0.55, midY - bowLift * 0.9, 0, top);
  sail.closePath();
  // Four paper panels.
  const pts: [number, number][] = [
    [0, top],
    [w, midY],
    [0, bot],
    [-w, midY],
  ];
  ctx.save();
  ctx.clip(sail);
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    ctx.fillStyle = def.colors[i];
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(a[0] * 1.3, a[1] * 1.3);
    ctx.lineTo(b[0] * 1.3, b[1] * 1.3);
    ctx.closePath();
    ctx.fill();
  }
  ctx.shadowBlur = 0;
  // Sunlight shining through thin paper: bright in the middle of each half,
  // the sail billows so one side is a little darker (it swaps as it flutters).
  const lit = ctx.createRadialGradient(-w * 0.2, midY - size * 0.05, size * 0.05, 0, midY, size * 1.05);
  lit.addColorStop(0, 'rgba(255,255,240,0.38)');
  lit.addColorStop(0.55, 'rgba(255,255,240,0.08)');
  lit.addColorStop(1, 'rgba(0,0,20,0.28)');
  ctx.fillStyle = lit;
  ctx.fillRect(-w * 1.2, top * 1.2, w * 2.4, (bot - top) * 1.3);
  const billow = ctx.createLinearGradient(-w, 0, w, 0);
  const side = 0.1 + fl * 0.12;
  billow.addColorStop(0, `rgba(0,0,30,${Math.max(0, side).toFixed(3)})`);
  billow.addColorStop(0.5, 'rgba(0,0,30,0)');
  billow.addColorStop(1, `rgba(0,0,30,${Math.max(0, 0.08 - fl * 0.12).toFixed(3)})`);
  ctx.fillStyle = billow;
  ctx.fillRect(-w * 1.2, top * 1.2, w * 2.4, (bot - top) * 1.3);
  // Paper fibres and the soft shadow the spars cast on the sail.
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = Math.max(0.5, size * 0.01);
  ctx.beginPath();
  for (let i = -3; i <= 3; i++) {
    ctx.moveTo(-w + i * size * 0.18, bot);
    ctx.lineTo(w + i * size * 0.18, top);
  }
  ctx.stroke();
  ctx.strokeStyle = 'rgba(0,0,0,0.14)';
  ctx.lineWidth = size * 0.07;
  ctx.beginPath();
  ctx.moveTo(size * 0.035, top);
  ctx.lineTo(size * 0.035, bot);
  ctx.moveTo(-w, midY + size * 0.03);
  ctx.quadraticCurveTo(0, midY - bowLift + size * 0.03, w, midY + size * 0.03);
  ctx.stroke();
  ctx.restore();
  // Folded paper rim around the edge.
  ctx.strokeStyle = 'rgba(40,20,10,0.35)';
  ctx.lineWidth = Math.max(0.8, size * 0.022);
  ctx.stroke(sail);
  // Tukkal: the little paper triangle at the bottom of a patang.
  ctx.fillStyle = def.colors[2];
  ctx.beginPath();
  ctx.moveTo(0, bot - size * 0.05);
  ctx.lineTo(size * 0.16, bot + size * 0.17);
  ctx.lineTo(-size * 0.16, bot + size * 0.17);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fill();
  ctx.fillStyle = def.colors[2];
  ctx.beginPath();
  ctx.moveTo(0, bot - size * 0.02);
  ctx.lineTo(size * 0.12, bot + size * 0.14);
  ctx.lineTo(-size * 0.12, bot + size * 0.14);
  ctx.closePath();
  ctx.fill();
  // Bamboo spars: the straight spine (dhaddha) and the curved bow (kamaan),
  // with a highlight along each.
  ctx.lineCap = 'round';
  const spar = (wd: number, col: string) => {
    ctx.strokeStyle = col;
    ctx.lineWidth = wd;
    ctx.beginPath();
    ctx.moveTo(0, top - size * 0.02);
    ctx.lineTo(0, bot);
    ctx.moveTo(-w * 1.02, midY);
    ctx.quadraticCurveTo(0, midY - bowLift, w * 1.02, midY);
    ctx.stroke();
  };
  spar(Math.max(1.2, size * 0.05), '#8a5a2b');
  ctx.save();
  ctx.translate(-size * 0.01, -size * 0.008);
  spar(Math.max(0.6, size * 0.016), 'rgba(255,230,170,0.75)');
  ctx.restore();
  // Bridle (kanni): two threads from the spine meet where the string is tied.
  if (opts.t != null) {
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = Math.max(0.8, size * 0.018);
    ctx.beginPath();
    ctx.moveTo(0, top * 0.55);
    ctx.lineTo(size * 0.06, size * 0.2);
    ctx.lineTo(0, bot * 0.7);
    ctx.stroke();
  }
  // A glint of sun on the paper that slides as the kite turns.
  const gl = Math.sin(angle * 2 + (opts.t ?? 0) * 0.7);
  if (gl > 0.2) {
    ctx.save();
    ctx.clip(sail);
    const gx = gl * w * 0.6;
    const sh = ctx.createLinearGradient(gx - size * 0.25, top, gx + size * 0.25, bot);
    sh.addColorStop(0, 'rgba(255,255,255,0)');
    sh.addColorStop(0.5, `rgba(255,255,255,${(0.22 * (gl - 0.2)).toFixed(3)})`);
    sh.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sh;
    ctx.fillRect(-w * 1.2, top, w * 2.4, bot - top);
    ctx.restore();
  }
  if (opts.shield) {
    ctx.strokeStyle = 'rgba(120,220,255,0.9)';
    ctx.lineWidth = size * 0.08;
    ctx.beginPath();
    ctx.arc(0, size * 0.05, size * 1.15, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(120,220,255,0.15)';
    ctx.fill();
  }
  ctx.restore();
}

export type ItemType = 'coin' | 'star' | 'gem' | 'shield' | 'speed' | 'magnet' | 'fuel';

export function drawItem(ctx: CanvasRenderingContext2D, type: ItemType, x: number, y: number, r: number, t: number, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  if (type === 'coin') {
    const sx = Math.abs(Math.cos(t * 3));
    ctx.scale(0.35 + 0.65 * sx, 1);
    const g = ctx.createRadialGradient(-r * 0.3, -r * 0.3, r * 0.1, 0, 0, r);
    g.addColorStop(0, '#fff6a8');
    g.addColorStop(0.5, '#ffcc1a');
    g.addColorStop(1, '#d98a00');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#a86200';
    ctx.lineWidth = r * 0.12;
    ctx.stroke();
    starPath(ctx, 0, 0, r * 0.5, r * 0.22);
    ctx.fillStyle = '#fff3b0';
    ctx.fill();
  } else if (type === 'fuel') {
    // Air fuel: a swirling ball of wind.
    const pulse = 1 + Math.sin(t * 4) * 0.07;
    ctx.scale(pulse, pulse);
    ctx.shadowColor = '#2fa8ff';
    ctx.shadowBlur = r * 1.2;
    const g = ctx.createRadialGradient(-r * 0.25, -r * 0.25, r * 0.1, 0, 0, r);
    g.addColorStop(0, '#e9fbff');
    g.addColorStop(0.5, '#3fb6ff');
    g.addColorStop(1, '#1563d6');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#0b3d91';
    ctx.lineWidth = Math.max(1.5, r * 0.1);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = Math.max(1.5, r * 0.13);
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const a0 = t * 4 + (i * Math.PI * 2) / 3;
      ctx.beginPath();
      ctx.arc(0, 0, r * (0.45 + i * 0.18), a0, a0 + 2.1);
      ctx.stroke();
    }
  } else if (type === 'star') {
    ctx.rotate(Math.sin(t * 2) * 0.2);
    ctx.shadowColor = '#ffe066';
    ctx.shadowBlur = r;
    starPath(ctx, 0, 0, r * 1.15, r * 0.5);
    ctx.fillStyle = '#ffd60a';
    ctx.fill();
  } else if (type === 'gem') {
    ctx.shadowColor = '#7df9ff';
    ctx.shadowBlur = r;
    ctx.fillStyle = '#4cc9f0';
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.lineTo(r * 0.9, -r * 0.2);
    ctx.lineTo(0, r);
    ctx.lineTo(-r * 0.9, -r * 0.2);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.lineTo(r * 0.35, -r * 0.2);
    ctx.lineTo(-r * 0.35, -r * 0.2);
    ctx.closePath();
    ctx.fill();
  } else {
    const col = type === 'shield' ? '#3a86ff' : type === 'speed' ? '#ffbe0b' : '#ff006e';
    const pulse = 1 + Math.sin(t * 5) * 0.08;
    ctx.scale(pulse, pulse);
    ctx.fillStyle = col;
    ctx.shadowColor = col;
    ctx.shadowBlur = r;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${r * 1.1}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(type === 'shield' ? '🛡' : type === 'speed' ? '⚡' : '🧲', 0, r * 0.08);
  }
  ctx.restore();
}

function starPath(ctx: CanvasRenderingContext2D, x: number, y: number, R: number, r: number) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rad = i % 2 === 0 ? R : r;
    ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
  }
  ctx.closePath();
}

/** A static kite preview for menus. */
export function kitePreview(def: KiteDef, size = 120): string {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size * 1.4;
  const ctx = c.getContext('2d')!;
  const tail = Array.from({ length: 14 }, (_, i) => ({ x: size / 2 + Math.sin(i * 0.7) * size * 0.08, y: size * 0.75 + i * size * 0.045 }));
  drawKite(ctx, size / 2, size * 0.42, size * 0.38, 0, def, tail, { glow: 'rgba(255,255,255,0.5)' });
  return c.toDataURL();
}

/**
 * A battle kite string that behaves like the simulator's line: a light rope of
 * points pulled down by its weight and along by the wind, held by distance
 * constraints that only pull (a slack line curves and sags, a tight one runs
 * straight). Worked in screen pixels between the flyer's hand and the kite.
 */
export class ScreenRope {
  private x: number[] = [];
  private y: number[] = [];
  private px: number[] = [];
  private py: number[] = [];
  private lastT = -1;
  constructor(private n = 22) {}

  private reset(ax: number, ay: number, kx: number, ky: number) {
    this.x = []; this.y = []; this.px = []; this.py = [];
    for (let i = 0; i <= this.n; i++) {
      const u = i / this.n;
      const X = ax + (kx - ax) * u;
      const Y = ay + (ky - ay) * u;
      this.x.push(X); this.y.push(Y); this.px.push(X); this.py.push(Y);
    }
  }

  /**
   * Move the rope on to time `t` (s). `tension` 0..1, `slack` when line is given,
   * `windX` -1..1 across the screen, `H` the screen height (sets gravity's scale).
   */
  step(t: number, ax: number, ay: number, kx: number, ky: number, tension: number, slack: boolean, windX: number, H: number) {
    const d = Math.hypot(kx - ax, ky - ay);
    const n = this.n;
    if (!this.x.length || this.lastT < 0 || t < this.lastT || Math.hypot(this.x[n] - kx, this.y[n] - ky) > H * 0.25 || Math.hypot(this.x[0] - ax, this.y[0] - ay) > H * 0.25) this.reset(ax, ay, kx, ky);
    const dt = Math.min(1 / 20, Math.max(0, t - (this.lastT < 0 ? t : this.lastT)));
    this.lastT = t;
    // Paid-out line beyond the straight distance: a tight line is nearly
    // straight (only its weight bows it), a slack one hangs in a deep curve.
    const T = Math.max(0, Math.min(1, tension));
    const extra = slack ? 0.2 + 0.1 * (1 - T) : 0.006 + 0.07 * (1 - T) * (1 - T);
    const seg = (d * (1 + extra)) / n;
    if (dt > 0) {
      const g = H * 0.9 * dt * dt;
      const wind = windX * H * 0.35 * dt * dt * (slack ? 1.6 : 0.6);
      for (let i = 1; i < n; i++) {
        const vx = (this.x[i] - this.px[i]) * 0.97;
        const vy = (this.y[i] - this.py[i]) * 0.97;
        this.px[i] = this.x[i];
        this.py[i] = this.y[i];
        this.x[i] += vx + wind;
        this.y[i] += vy + g;
      }
    }
    this.x[0] = ax; this.y[0] = ay; this.x[n] = kx; this.y[n] = ky;
    for (let it = 0; it < 8; it++) {
      for (let i = 0; i < n; i++) {
        const dx = this.x[i + 1] - this.x[i];
        const dy = this.y[i + 1] - this.y[i];
        const L = Math.hypot(dx, dy);
        if (L <= seg || L < 1e-6) continue; // pull only
        const k = (L - seg) / L;
        const wa = i === 0 ? 0 : i + 1 === n ? 1 : 0.5;
        const wb = i + 1 === n ? 0 : i === 0 ? 1 : 0.5;
        this.x[i] += dx * k * wa; this.y[i] += dy * k * wa;
        this.x[i + 1] -= dx * k * wb; this.y[i + 1] -= dy * k * wb;
      }
    }
  }

  draw(ctx: CanvasRenderingContext2D, color: string, width: number, glow?: string) {
    if (this.x.length < 2) return;
    ctx.save();
    if (glow) {
      ctx.shadowColor = glow;
      ctx.shadowBlur = width * 6;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(this.x[0], this.y[0]);
    for (let i = 1; i < this.x.length; i++) ctx.lineTo(this.x[i], this.y[i]);
    ctx.stroke();
    ctx.restore();
  }
}
