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
  clouds: { x: number; y: number; s: number; speed: number }[];
  birds: { x: number; y: number; s: number; phase: number; speed: number }[];
}

export interface View {
  cx: number;
  span: number;
  C: number;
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
  const clouds = Array.from({ length: 26 }, () => ({ x: r() * C, y: 0.45 + r() * 0.5, s: 0.6 + r() * 0.9, speed: 0.4 + r() * 0.8 }));
  const birds = Array.from({ length: 14 }, () => ({ x: r() * C, y: 0.55 + r() * 0.35, s: 0.6 + r() * 0.6, phase: r() * 6, speed: 0.03 + r() * 0.04 }));
  if (mirror) {
    const m = (x: number) => (((C - x) % C) + C) % C;
    for (const b of buildings) b.x = (((C - b.x - b.w) % C) + C) % C;
    for (const t of trees) t.x = m(t.x);
    for (const c of clouds) c.x = m(c.x);
    for (const b of birds) b.x = m(b.x);
  }
  return { C, mirror, buildings, trees, clouds, birds };
}

const THEMES: Record<Theme, { sky: string[]; far: string; near: string; ground: string[]; sun: string | null }> = {
  morning: { sky: ['#3f8cff', '#8fcaff', '#d9f1ff'], far: '#9db8d9', near: '#5f7896', ground: ['#7fc46a', '#4f9a45'], sun: '#fff6c8' },
  windy: { sky: ['#4a78d8', '#91b7f0', '#dce9fb'], far: '#9aaac4', near: '#5d6b85', ground: ['#86b86a', '#55894a'], sun: null },
  battle: { sky: ['#1f6dff', '#6fb4ff', '#c8e7ff'], far: '#8aa6cc', near: '#4e6688', ground: ['#77b85f', '#3f8a3c'], sun: '#ffffff' },
  city: { sky: ['#4b9dff', '#a5d4ff', '#eaf7ff'], far: '#a8b8cc', near: '#6d7f99', ground: ['#8cc478', '#5e9c57'], sun: '#fff3b0' },
  festival: { sky: ['#2b1055', '#c0397a', '#ffae6b'], far: '#7a3f74', near: '#3d1f45', ground: ['#5a4a3a', '#3a2e24'], sun: '#ffd27a' },
};

export function drawSky2D(ctx: CanvasRenderingContext2D, w: number, h: number, theme: Theme, bd: Backdrop, t: number, windX: number, view: View = { cx: 0, span: w / h, C: bd.C }) {
  const th = THEMES[theme];
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, th.sky[0]);
  g.addColorStop(0.55, th.sky[1]);
  g.addColorStop(1, th.sky[2]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // The sun stays in one direction, so it moves across the screen as you turn.
  const sunX = th.sun ? px(view, w, bd.C * (bd.mirror ? -0.08 : 0.08), h * 0.25) : null;
  if (th.sun && sunX != null) {
    const sx = sunX;
    const sy = h * (theme === 'festival' ? 0.62 : 0.14);
    const sg = ctx.createRadialGradient(sx, sy, 0, sx, sy, h * 0.18);
    sg.addColorStop(0, th.sun);
    sg.addColorStop(0.25, th.sun + 'cc');
    sg.addColorStop(1, th.sun + '00');
    ctx.fillStyle = sg;
    ctx.fillRect(sx - h * 0.2, sy - h * 0.2, h * 0.4, h * 0.4);
  }

  // Clouds drift with the wind, all the way round.
  for (const c of bd.clouds) {
    const x = c.x + t * 0.012 * c.speed * (0.3 + windX * 4);
    const cx = px(view, w, x, h * 0.15);
    if (cx == null) continue;
    drawCloud(ctx, cx, h * (1 - c.y), h * 0.05 * c.s, theme === 'festival' ? 'rgba(255,200,220,0.55)' : 'rgba(255,255,255,0.85)');
  }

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
}

export function drawGround2D(ctx: CanvasRenderingContext2D, w: number, h: number, theme: Theme, bd: Backdrop, view: View = { cx: 0, span: w / h, C: bd.C }) {
  const th = THEMES[theme];
  const base = h * 0.86;
  const unit = w / view.span;
  // Skyline: towers, domes, temple spires and the four landmarks.
  for (const b of bd.buildings) {
    const bxl = px(view, w, b.x, b.w * unit + h * 0.1);
    if (bxl == null) continue;
    const bx = bxl;
    const bw = b.w * unit;
    const bh = b.h * h;
    ctx.fillStyle = b.hue > 0.5 ? th.far : th.near;
    if (b.kind === 3) {
      // TV tower: a thin mast with a pod.
      ctx.fillRect(bx + bw * 0.4, base - bh, bw * 0.2, bh);
      ctx.beginPath();
      ctx.ellipse(bx + bw / 2, base - bh * 0.78, bw * 0.75, bw * 0.35, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(bx + bw / 2 - 1, base - bh - bw * 1.2, 2, bw * 1.2);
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
      continue;
    }
    ctx.fillRect(bx, base - bh, bw, bh);
    if (b.kind === 1) {
      ctx.beginPath();
      ctx.arc(bx + bw / 2, base - bh, bw * 0.45, Math.PI, 0);
      ctx.fill();
      ctx.fillRect(bx + bw / 2 - 1, base - bh - bw * 0.75, 2, bw * 0.3);
    } else if (b.kind === 2) {
      ctx.beginPath();
      ctx.moveTo(bx, base - bh);
      ctx.lineTo(bx + bw / 2, base - bh - bw * 0.9);
      ctx.lineTo(bx + bw, base - bh);
      ctx.fill();
    } else {
      // Windows
      ctx.fillStyle = theme === 'festival' ? 'rgba(255,214,120,0.55)' : 'rgba(255,255,255,0.25)';
      const rows = Math.floor(bh / (h * 0.022));
      for (let i = 1; i < rows; i++) {
        for (let j = 0; j < 3; j++) {
          ctx.fillRect(bx + bw * (0.15 + j * 0.28), base - bh + i * h * 0.022, bw * 0.15, h * 0.008);
        }
      }
    }
  }
  const gg = ctx.createLinearGradient(0, base, 0, h);
  gg.addColorStop(0, th.ground[0]);
  gg.addColorStop(1, th.ground[1]);
  ctx.fillStyle = gg;
  ctx.fillRect(0, base, w, h - base);
  // Trees in front of the skyline.
  for (const t of bd.trees) {
    const tx = px(view, w, t.x, t.r * h * 2);
    if (tx == null) continue;
    ctx.fillStyle = '#5b3a22';
    ctx.fillRect(tx - h * 0.004, base - t.h * h * 0.6, h * 0.008, t.h * h * 0.6);
    ctx.fillStyle = theme === 'festival' ? '#2f3d2a' : '#2f7d3b';
    ctx.beginPath();
    ctx.arc(tx, base - t.h * h * 0.7, t.r * h, 0, Math.PI * 2);
    ctx.arc(tx - t.r * h * 0.6, base - t.h * h * 0.5, t.r * h * 0.7, 0, Math.PI * 2);
    ctx.arc(tx + t.r * h * 0.6, base - t.h * h * 0.5, t.r * h * 0.7, 0, Math.PI * 2);
    ctx.fill();
  }
  // Compass marks along the ground: N E S W and the steps between.
  ctx.font = `800 ${Math.round(h * 0.016)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  for (let i = 0; i < 8; i++) {
    const x = px(view, w, ((bd.mirror ? -1 : 1) * bd.C * i) / 8, 40);
    if (x == null) continue;
    ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.85)';
    ctx.fillText(names[i], x, base + h * 0.028);
  }
}

/** The kite flyer standing on the ground; legs swing while running. */
export function drawRunner(ctx: CanvasRenderingContext2D, x: number, h: number, run: number, t: number, shirt: string, accent: string) {
  if (x < -h * 0.1 || x > ctx.canvas.width + h * 0.1) return;
  const s = h * 0.05;
  const foot = h * 0.975;
  const hip = foot - s * 0.75;
  const neck = hip - s * 0.75;
  const speed = Math.min(1, Math.abs(run) / 0.4);
  const ph = t * 14;
  const swing = Math.sin(ph) * 0.7 * speed;
  const dir = run >= 0 ? 1 : -1;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#2b2b3a';
  ctx.lineWidth = s * 0.16;
  // Legs
  for (const k of [swing, -swing]) {
    ctx.beginPath();
    ctx.moveTo(x, hip);
    ctx.lineTo(x + Math.sin(k) * s * 0.45 * dir, hip + Math.cos(k) * s * 0.75);
    ctx.stroke();
  }
  // Body leans into the run.
  const lean = 0.25 * speed * dir;
  const nx = x + Math.sin(lean) * s * 0.75;
  ctx.strokeStyle = shirt;
  ctx.lineWidth = s * 0.3;
  ctx.beginPath();
  ctx.moveTo(x, hip);
  ctx.lineTo(nx, neck);
  ctx.stroke();
  // Arm up, holding the string (the string's end is just above the hand).
  ctx.strokeStyle = '#8d5a3b';
  ctx.lineWidth = s * 0.13;
  ctx.beginPath();
  ctx.moveTo(nx, neck + s * 0.1);
  ctx.lineTo(nx + s * 0.05, neck - s * 0.5);
  ctx.stroke();
  // Head with a cap in the kite's colour.
  ctx.fillStyle = '#8d5a3b';
  ctx.beginPath();
  ctx.arc(nx, neck - s * 0.22, s * 0.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(nx, neck - s * 0.28, s * 0.21, Math.PI, 0);
  ctx.fill();
  // Charkhi (spool) in the other hand.
  ctx.fillStyle = '#d9a441';
  ctx.beginPath();
  ctx.arc(nx - s * 0.3 * dir, hip - s * 0.15, s * 0.12, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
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

export function drawString(ctx: CanvasRenderingContext2D, ax: number, ay: number, kx: number, ky: number, tension: number, color = 'rgba(255,255,255,0.9)', width = 1.5, opts: { slack?: boolean; windX?: number; glow?: string } = {}) {
  const mx = (ax + kx) / 2;
  const my = (ay + ky) / 2;
  const len = Math.hypot(kx - ax, ky - ay);
  // A loose line hangs in a deep curve and is blown downwind; a taut one is almost straight.
  const sag = len * (opts.slack ? 0.3 : 0.18) * (1 - Math.min(1, tension) * (opts.slack ? 0.4 : 1));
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
  const pts: [number, number][] = [
    [0, top],
    [w, midY],
    [0, bot],
    [-w, midY],
  ];
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    ctx.fillStyle = def.colors[i];
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.closePath();
    ctx.fill();
  }
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(60,30,10,0.8)';
  ctx.lineWidth = Math.max(1, size * 0.04);
  ctx.beginPath();
  ctx.moveTo(0, top);
  ctx.lineTo(0, bot);
  ctx.moveTo(-w, midY);
  ctx.quadraticCurveTo(0, midY - size * (0.25 + fl * 0.08), w, midY);
  ctx.stroke();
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
