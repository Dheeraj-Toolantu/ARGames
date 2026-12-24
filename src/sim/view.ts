import { type Cam, type Proj, project, projectSeg } from './camera3d';
import type { KiteSim } from './kite';
import type { Obstacle, BoxObstacle, TreeObstacle } from './obstacles';
import { type KiteProfile, spanOf } from './profiles';
import type { Ring, EnvId } from './lessons';
import type { WindField } from './windfield';
import { type V3, add, dot, len, madd, norm, scale, sub, v3 } from './vec';
import { BUILDING, VEGETATION, type SceneResult } from '../ar/scene';

/**
 * Perspective renderer for the simulator (3D and AR). Canvas 2D only, so it
 * runs in the Android WebView without WebGL. Painter's algorithm: far things
 * first. Every drawn object comes from the simulation state; nothing here
 * changes it.
 */

export interface Look {
  /** Kite sail colours [main, accent, trim]. */
  kite: string[];
  line: string[];
  trail: string[] | null;
}

export interface FrameInput {
  cam: Cam;
  sim: KiteSim;
  others?: { sim: KiteSim; look: Look }[];
  look: Look;
  env: EnvId;
  obstacles: Obstacle[];
  wind: WindField;
  rings?: Ring[];
  ringIndex?: number;
  ar: boolean;
  /** AR: live sky/obstacle labels for occlusion (screen-aligned). */
  mask?: SceneResult | null;
  /** AR: draw approximate obstacle outlines (for nearby ones). */
  showVolumes?: boolean;
  /** Obstacles to draw (default: all in 3D, none in AR where the real ones are on camera). */
  drawn?: Obstacle[];
  t: number;
  dt: number;
  /** 0 low, 1 medium, 2 high. */
  quality: number;
  showPlayer: boolean;
}

interface Particle {
  p: V3;
  life: number;
  age: number;
}

const ENV: Record<EnvId, { sky: string[]; ground: string[]; far: string; haze: string; sun: string }> = {
  meadow: { sky: ['#3f5f96', '#c98a6b', '#ffcf8f'], ground: ['#8aa04a', '#55772a'], far: '#7d8c62', haze: 'rgba(255,214,160,0.55)', sun: '#fff2c4' },
  beach: { sky: ['#2f6fb8', '#8fb6d8', '#ffe2b8'], ground: ['#ecd7a4', '#d4b277'], far: '#2f7fb0', haze: 'rgba(255,236,210,0.5)', sun: '#fff7da' },
  park: { sky: ['#466aa3', '#d79b72', '#ffd69a'], ground: ['#7c9c45', '#4c7027'], far: '#5f7a4c', haze: 'rgba(255,214,160,0.5)', sun: '#fff0c0' },
  rooftop: { sky: ['#283766', '#b96f78', '#ffad73'], ground: ['#9a958d', '#77736c'], far: '#3d4266', haze: 'rgba(255,170,120,0.45)', sun: '#ffe1b0' },
};

/** Fixed golden-hour sun: low, ahead and to the left. */
export const SUN_DIR = norm(v3(-0.55, 0.22, 0.8));

const hash = (s: string) => {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
};

/** Decorative scenery far outside the flying area (never collides). */
const DECOR: Record<EnvId, TreeObstacle[]> = (() => {
  const mk = (id: string, x: number, z: number, r: number): TreeObstacle => ({ kind: 'tree', id, trunk: { x, z, r: r * 0.12, h: r * 1.6 }, canopy: { c: { x, y: r * 2.1, z }, r }, confidence: 1 });
  const ring = (seed: string, n: number) => {
    const r = hash(seed);
    return Array.from({ length: n }, (_, i) => {
      const a = -1.5 + (3 * i) / n + r() * 0.2;
      const d = 110 + r() * 90;
      return mk(`${seed}${i}`, Math.sin(a) * d, Math.cos(a) * d, 5 + r() * 4);
    });
  };
  return { meadow: ring('m', 9), park: ring('p', 16), beach: [], rooftop: [] };
})();

export class Renderer {
  particles: Particle[] = [];
  private trail: V3[] = [];
  private rng = hash('wind');

  draw(ctx: CanvasRenderingContext2D, f: FrameInput) {
    const { cam } = f;
    if (!f.ar) this.drawBackground(ctx, f);
    // Painter's sort.
    type Item = { z: number; draw: () => void };
    const items: Item[] = [];
    const depth = (p: V3) => dot(sub(p, cam.pos), cam.fwd);
    const solid = f.drawn ?? (f.ar ? [] : [...f.obstacles, ...DECOR[f.env]]);
    for (const o of solid) {
      const c = o.kind === 'tree' ? o.canopy.c : scale(add(o.min, o.max), 0.5);
      items.push({ z: depth(c), draw: () => (o.kind === 'tree' ? this.drawTree(ctx, cam, o, f.quality) : this.drawBox(ctx, cam, o as BoxObstacle, f)) });
    }
    if (f.rings) {
      f.rings.forEach((r, i) => {
        if (i < (f.ringIndex ?? 0)) return;
        items.push({ z: depth(r.c), draw: () => this.drawRing(ctx, cam, r, i, i === (f.ringIndex ?? 0), f) });
      });
    }
    for (const o of f.others ?? []) items.push({ z: depth(o.sim.p), draw: () => this.drawKiteAndLine(ctx, cam, o.sim, o.look, f, false) });
    items.push({ z: depth(f.sim.p), draw: () => this.drawKiteAndLine(ctx, cam, f.sim, f.look, f, true) });
    if (f.showPlayer && !f.ar) items.push({ z: depth(f.sim.anchor), draw: () => this.drawPlayer(ctx, cam, f.sim) });
    items.sort((a, b) => b.z - a.z);
    for (const it of items) it.draw();
    this.drawWind(ctx, f);
    if (f.ar && f.showVolumes) this.drawVolumes(ctx, cam, f);
  }

  // ------------------------------------------------------------- sky & ground

  private drawBackground(ctx: CanvasRenderingContext2D, f: FrameInput) {
    const { cam } = f;
    const e = ENV[f.env];
    const { w, h } = cam;
    const flat = norm(v3(cam.fwd.x, 0, cam.fwd.z), v3(0, 0, 1));
    const hz = project(cam, add(cam.pos, scale(flat, 1e5)));
    const horizon = hz ? hz.y : cam.fwd.y > 0 ? h * 1.2 : -h * 0.2;
    const sky = ctx.createLinearGradient(0, horizon - h * 1.1, 0, horizon);
    sky.addColorStop(0, e.sky[0]);
    sky.addColorStop(0.62, e.sky[1]);
    sky.addColorStop(1, e.sky[2]);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, Math.max(0, Math.min(h, horizon + 2)));
    // Sun and glow.
    const sp = project(cam, add(cam.pos, scale(SUN_DIR, 1e4)));
    if (sp) {
      const g = ctx.createRadialGradient(sp.x, sp.y, 0, sp.x, sp.y, h * 0.55);
      g.addColorStop(0, 'rgba(255,240,200,0.75)');
      g.addColorStop(0.15, 'rgba(255,200,130,0.35)');
      g.addColorStop(1, 'rgba(255,170,90,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = e.sun;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, Math.max(6, cam.f * 0.012), 0, Math.PI * 2);
      ctx.fill();
    }
    // Soft clouds, fixed in the world far away.
    const cr = hash('clouds' + f.env);
    for (let i = 0; i < 7; i++) {
      const a = -1.3 + i * 0.45 + cr() * 0.2;
      const el = 0.12 + cr() * 0.25;
      const dir = norm(v3(Math.sin(a), el, Math.cos(a)));
      const drift = f.t * 0.004;
      const p = project(cam, add(cam.pos, scale(norm(v3(dir.x + drift, dir.y, dir.z)), 800)));
      if (!p) continue;
      const r = 60 * p.s * (0.7 + cr());
      ctx.fillStyle = 'rgba(255,236,220,0.5)';
      for (let k = 0; k < 4; k++) {
        ctx.beginPath();
        ctx.ellipse(p.x + (k - 1.5) * r * 0.6, p.y + Math.sin(k * 2.1) * r * 0.12, r * 0.55, r * 0.26, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (horizon >= h) return;
    // Far scenery band on the horizon.
    this.drawFar(ctx, cam, f.env, horizon);
    // Ground.
    const gy = Math.max(0, horizon);
    const gr = ctx.createLinearGradient(0, gy, 0, h);
    gr.addColorStop(0, e.haze);
    gr.addColorStop(0.08, e.ground[0]);
    gr.addColorStop(1, e.ground[1]);
    ctx.fillStyle = gr;
    ctx.fillRect(0, gy, w, h - gy);
    // Mowing stripes / sand ripples / rooftop tiles give a sense of depth.
    const stripe = f.env === 'rooftop' ? 'rgba(0,0,0,0.07)' : f.env === 'beach' ? 'rgba(160,120,60,0.08)' : 'rgba(30,60,10,0.10)';
    ctx.fillStyle = stripe;
    for (let z = -6; z < 220; z += 12) {
      const q = [v3(-160, 0, z), v3(160, 0, z), v3(160, 0, z + 6), v3(-160, 0, z + 6)].map((p) => project(cam, p));
      if (q.some((x) => !x)) continue;
      ctx.beginPath();
      q.forEach((p, i) => (i ? ctx.lineTo(p!.x, p!.y) : ctx.moveTo(p!.x, p!.y)));
      ctx.fill();
    }
    if (f.env === 'rooftop') {
      // Parapet edge in front of the player.
      ctx.strokeStyle = 'rgba(60,55,50,0.6)';
      ctx.lineWidth = 3;
      const s = projectSeg(cam, v3(-60, 0.9, 60), v3(60, 0.9, 60));
      if (s) {
        ctx.beginPath();
        ctx.moveTo(s[0].x, s[0].y);
        ctx.lineTo(s[1].x, s[1].y);
        ctx.stroke();
      }
    }
  }

  private drawFar(ctx: CanvasRenderingContext2D, cam: Cam, env: EnvId, horizon: number) {
    const e = ENV[env];
    const pts: { x: number; y: number }[] = [];
    const r = hash('far' + env);
    const heights = Array.from({ length: 48 }, () => r());
    for (let i = 0; i <= 96; i++) {
      const a = -Math.PI + (i / 96) * Math.PI * 2;
      const k = heights[i % 48];
      let hgt: number;
      if (env === 'rooftop') hgt = 18 + Math.floor(k * 6) * 12; // city towers
      else if (env === 'beach') hgt = 0; // open sea
      else hgt = 12 + Math.sin(i * 0.7) * 10 + k * 14; // hills
      const p = project(cam, v3(Math.sin(a) * 900, hgt, Math.cos(a) * 900));
      if (p) pts.push({ x: p.x, y: p.y });
      if (env === 'rooftop' && p) {
        const p2 = project(cam, v3(Math.sin(a + 0.03) * 900, hgt, Math.cos(a + 0.03) * 900));
        if (p2) pts.push({ x: p2.x, y: p2.y });
      }
    }
    if (pts.length < 2) return;
    pts.sort((a, b) => a.x - b.x);
    ctx.fillStyle = e.far;
    ctx.globalAlpha = 0.75;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, horizon + 2);
    for (const p of pts) ctx.lineTo(p.x, Math.min(p.y, horizon + 2));
    ctx.lineTo(pts[pts.length - 1].x, horizon + 2);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
    if (env === 'beach') {
      // The sea, from the horizon to the shoreline 140 m away.
      const shore = project(cam, add(v3(cam.pos.x, 0, 0), scale(norm(v3(cam.fwd.x, 0, cam.fwd.z), v3(0, 0, 1)), 140)));
      const sy = shore ? shore.y : horizon + 30;
      const g = ctx.createLinearGradient(0, horizon, 0, sy);
      g.addColorStop(0, '#6fb0d4');
      g.addColorStop(1, '#2d7fae');
      ctx.fillStyle = g;
      ctx.fillRect(0, horizon, cam.w, Math.max(0, sy - horizon));
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(0, sy - 2, cam.w, 3);
    }
  }

  // ------------------------------------------------------------- obstacles

  private drawBox(ctx: CanvasRenderingContext2D, cam: Cam, o: BoxObstacle, f: FrameInput) {
    const { min: a, max: b } = o;
    const faces: { n: V3; c: V3[] }[] = [
      { n: v3(0, 0, -1), c: [v3(a.x, a.y, a.z), v3(b.x, a.y, a.z), v3(b.x, b.y, a.z), v3(a.x, b.y, a.z)] },
      { n: v3(0, 0, 1), c: [v3(b.x, a.y, b.z), v3(a.x, a.y, b.z), v3(a.x, b.y, b.z), v3(b.x, b.y, b.z)] },
      { n: v3(-1, 0, 0), c: [v3(a.x, a.y, b.z), v3(a.x, a.y, a.z), v3(a.x, b.y, a.z), v3(a.x, b.y, b.z)] },
      { n: v3(1, 0, 0), c: [v3(b.x, a.y, a.z), v3(b.x, a.y, b.z), v3(b.x, b.y, b.z), v3(b.x, b.y, a.z)] },
      { n: v3(0, 1, 0), c: [v3(a.x, b.y, a.z), v3(b.x, b.y, a.z), v3(b.x, b.y, b.z), v3(a.x, b.y, b.z)] },
    ];
    const base = o.kind === 'building' ? [214, 170, 132] : [150, 150, 160];
    const r = hash(o.id);
    const tint = 0.85 + r() * 0.3;
    for (const fc of faces) {
      const mid = scale(fc.c.reduce((s, p) => add(s, p), v3()), 0.25);
      if (dot(fc.n, sub(cam.pos, mid)) <= 0) continue;
      const q = fc.c.map((p) => project(cam, p));
      if (q.some((x) => !x)) continue;
      const lit = 0.55 + 0.45 * Math.max(0, dot(fc.n, SUN_DIR)) + (fc.n.y > 0 ? 0.1 : 0);
      ctx.fillStyle = `rgb(${base.map((c) => Math.min(255, Math.round(c * lit * tint))).join(',')})`;
      poly(ctx, q as Proj[]);
      ctx.fill();
      ctx.strokeStyle = 'rgba(60,40,30,0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
      if (fc.n.y === 0 && f.quality > 0 && o.kind === 'building') this.windows(ctx, cam, fc.c, fc.n, lit);
    }
    const near = f.sim.nearest === o && f.sim.clearance < 5;
    if (near) this.outline(ctx, cam, o, f.t);
  }

  private windows(ctx: CanvasRenderingContext2D, cam: Cam, c: V3[], n: V3, lit: number) {
    const along = sub(c[1], c[0]);
    const up = sub(c[3], c[0]);
    const W = len(along);
    const H = len(up);
    const cols = Math.floor(W / 3.2);
    const rows = Math.floor((H - 1.5) / 3.2);
    if (cols < 1 || rows < 1 || cols * rows > 160) return;
    const ua = scale(along, 1 / W);
    const uu = scale(up, 1 / H);
    const off = scale(n, 0.02);
    const warm = lit > 0.8;
    for (let i = 0; i < cols; i++)
      for (let j = 0; j < rows; j++) {
        const o0 = add(add(c[0], off), add(scale(ua, (i + 0.25) * (W / cols)), scale(uu, 1.6 + j * 3.2)));
        const q = [o0, madd(o0, ua, 1.4), madd(madd(o0, ua, 1.4), uu, 1.7), madd(o0, uu, 1.7)].map((p) => project(cam, p));
        if (q.some((x) => !x)) continue;
        ctx.fillStyle = (i * 7 + j * 3) % 5 === 0 ? 'rgba(255,214,140,0.9)' : warm ? 'rgba(120,150,180,0.75)' : 'rgba(70,90,120,0.8)';
        poly(ctx, q as Proj[]);
        ctx.fill();
      }
  }

  private drawTree(ctx: CanvasRenderingContext2D, cam: Cam, o: TreeObstacle, q: number) {
    const t = o.trunk;
    const b0 = project(cam, v3(t.x, 0, t.z));
    const b1 = project(cam, v3(t.x, t.h, t.z));
    if (b0 && b1) {
      ctx.fillStyle = '#5a3d24';
      const w0 = Math.max(1.5, t.r * 2 * b0.s);
      const w1 = Math.max(1, t.r * 1.2 * b1.s);
      ctx.beginPath();
      ctx.moveTo(b0.x - w0 / 2, b0.y);
      ctx.lineTo(b1.x - w1 / 2, b1.y);
      ctx.lineTo(b1.x + w1 / 2, b1.y);
      ctx.lineTo(b0.x + w0 / 2, b0.y);
      ctx.fill();
    }
    const c = project(cam, o.canopy.c);
    if (!c) return;
    const R = o.canopy.r * c.s;
    if (R < 0.8) return;
    const r = hash(o.id);
    const n = q === 0 ? 5 : q === 1 ? 8 : 12;
    // Shadowed base, then lit blobs toward the sun.
    const sunX = dot(SUN_DIR, cam.right);
    const sunY = -dot(SUN_DIR, cam.up);
    ctx.fillStyle = '#2f5418';
    blob(ctx, c.x, c.y + R * 0.08, R * 0.95);
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2;
      const d = Math.sqrt(r()) * R * 0.55;
      const bx = c.x + Math.cos(a) * d;
      const by = c.y + Math.sin(a) * d * 0.85;
      const toward = (Math.cos(a) * sunX + Math.sin(a) * sunY) * (d / R);
      const g = Math.round(84 + toward * 60 + r() * 20);
      ctx.fillStyle = `rgb(${Math.round(g * 0.62)},${Math.min(170, g + 18)},${Math.round(g * 0.32)})`;
      blob(ctx, bx, by, R * (0.32 + r() * 0.22));
    }
    // Golden-hour rim light.
    ctx.fillStyle = 'rgba(255,200,110,0.16)';
    blob(ctx, c.x + sunX * R * 0.35, c.y + sunY * R * 0.35, R * 0.6);
  }

  private outline(ctx: CanvasRenderingContext2D, cam: Cam, o: Obstacle, t: number) {
    ctx.save();
    ctx.strokeStyle = `rgba(255,${80 + Math.round(60 * Math.sin(t * 8))},60,0.95)`;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([8, 6]);
    if (o.kind === 'tree') {
      const c = project(cam, o.canopy.c);
      if (c) {
        ctx.beginPath();
        ctx.arc(c.x, c.y, o.canopy.r * c.s, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else {
      const { min: a, max: b } = o;
      const corners = [v3(a.x, a.y, a.z), v3(b.x, a.y, a.z), v3(b.x, a.y, b.z), v3(a.x, a.y, b.z), v3(a.x, b.y, a.z), v3(b.x, b.y, a.z), v3(b.x, b.y, b.z), v3(a.x, b.y, b.z)];
      const edges = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
      ctx.beginPath();
      for (const [i, j] of edges) {
        const s = projectSeg(cam, corners[i], corners[j]);
        if (!s) continue;
        ctx.moveTo(s[0].x, s[0].y);
        ctx.lineTo(s[1].x, s[1].y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  /** AR: show the approximate volumes near the kite (honest about what we detected). */
  private drawVolumes(ctx: CanvasRenderingContext2D, cam: Cam, f: FrameInput) {
    for (const o of f.obstacles) {
      if (f.sim.nearest === o && f.sim.clearance < 6) this.outline(ctx, cam, o, f.t);
    }
  }

  // ------------------------------------------------------------- rings

  private drawRing(ctx: CanvasRenderingContext2D, cam: Cam, r: Ring, i: number, next: boolean, f: FrameInput) {
    const n = norm(sub(r.c, f.sim.anchor));
    const a = norm(cross3(n, v3(0, 1, 0)), v3(1, 0, 0));
    const b = cross3(a, n);
    const pts: Proj[] = [];
    for (let k = 0; k <= 28; k++) {
      const th = (k / 28) * Math.PI * 2;
      const p = project(cam, add(r.c, add(scale(a, Math.cos(th) * r.r), scale(b, Math.sin(th) * r.r))));
      if (!p) return;
      pts.push(p);
    }
    const c = project(cam, r.c);
    ctx.save();
    ctx.globalAlpha = next ? 1 : 0.4;
    ctx.lineWidth = Math.max(2, (next ? 0.45 : 0.3) * (c?.s ?? 10));
    ctx.strokeStyle = next ? `rgba(255,${200 + Math.round(40 * Math.sin(f.t * 6))},60,0.95)` : 'rgba(255,255,255,0.7)';
    poly(ctx, pts);
    ctx.stroke();
    if (c && next) {
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${Math.max(12, Math.min(28, c.s * 1.2))}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), c.x, c.y);
    }
    ctx.restore();
  }

  // ------------------------------------------------------------- kite, line, tail

  private drawKiteAndLine(ctx: CanvasRenderingContext2D, cam: Cam, sim: KiteSim, look: Look, f: FrameInput, main: boolean) {
    const prof = sim.profile;
    // Ground shadow (3D only).
    if (!f.ar && f.quality > 0 && sim.p.y > 0.5) {
      const s = project(cam, v3(sim.p.x, 0.02, sim.p.z));
      if (s) {
        const r = spanOf(prof) * 0.5 * s.s;
        ctx.fillStyle = `rgba(20,30,10,${0.28 * Math.exp(-sim.p.y / 25)})`;
        ctx.beginPath();
        ctx.ellipse(s.x, s.y, Math.max(2, r), Math.max(1, r * 0.35), 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Occlusion in AR: hide the kite behind real trees/buildings only when confident.
    let alpha = 1;
    if (f.ar && main && f.mask) {
      const kp = project(cam, sim.p);
      if (kp && behindReal(cam, sim.p, kp, f.mask, f.obstacles)) alpha = 0.28;
    }
    this.drawLine(ctx, cam, sim, look, main);
    ctx.save();
    ctx.globalAlpha = alpha;
    if (main && look.trail) this.drawTrail(ctx, cam, sim, look.trail);
    this.drawTail(ctx, cam, sim, look);
    drawKiteShape(ctx, cam, sim, prof, look);
    ctx.restore();
    if (alpha < 1) {
      const kp = project(cam, sim.p);
      if (kp) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.8)';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(kp.x, kp.y, 16, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  private drawLine(ctx: CanvasRenderingContext2D, cam: Cam, sim: KiteSim, look: Look, main: boolean) {
    const pts = sim.line.pts;
    if (pts.length < 2) return;
    const ratio = sim.line.tension / sim.breakLoad;
    const col = ratio > 0.85 ? '#ff4d4d' : ratio > 0.65 ? '#ffb347' : look.line[0];
    ctx.lineCap = 'round';
    const n = pts.length - 1;
    const upto = sim.line.broken ? Math.floor(n * 0.45) : n;
    for (let i = 0; i < upto; i++) {
      const s = projectSeg(cam, pts[i].p, pts[i + 1].p);
      if (!s) continue;
      ctx.strokeStyle = look.line.length > 1 && !(ratio > 0.65) ? look.line[i % look.line.length] : col;
      ctx.lineWidth = Math.max(main ? 1.1 : 0.8, Math.min(3, 0.012 * (s[0].s + s[1].s)));
      ctx.beginPath();
      ctx.moveTo(s[0].x, s[0].y);
      ctx.lineTo(s[1].x, s[1].y);
      ctx.stroke();
    }
  }

  private drawTail(ctx: CanvasRenderingContext2D, cam: Cam, sim: KiteSim, look: Look) {
    if (!sim.tail.length) return;
    let prev = project(cam, madd(sim.p, sim.nose, -0.35));
    ctx.strokeStyle = look.kite[1] ?? '#fff';
    ctx.lineWidth = 2;
    for (let i = 0; i < sim.tail.length; i++) {
      const p = project(cam, sim.tail[i].p);
      if (p && prev) {
        ctx.lineWidth = Math.max(1, 0.06 * p.s);
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        if (i % 3 === 1) {
          // Little bows on the tail.
          const r = Math.max(1.5, 0.12 * p.s);
          ctx.fillStyle = i % 2 ? look.kite[0] : look.kite[2] ?? look.kite[1];
          ctx.beginPath();
          ctx.moveTo(p.x - r, p.y - r * 0.6);
          ctx.lineTo(p.x + r, p.y + r * 0.6);
          ctx.lineTo(p.x + r, p.y - r * 0.6);
          ctx.lineTo(p.x - r, p.y + r * 0.6);
          ctx.fill();
        }
      }
      prev = p;
    }
  }

  private drawTrail(ctx: CanvasRenderingContext2D, cam: Cam, sim: KiteSim, colors: string[]) {
    if (sim.airborne) this.trail.push({ ...sim.p });
    if (this.trail.length > 50) this.trail.shift();
    for (let i = 1; i < this.trail.length; i++) {
      const s = projectSeg(cam, this.trail[i - 1], this.trail[i]);
      if (!s) continue;
      ctx.strokeStyle = colors[i % colors.length];
      ctx.globalAlpha = (i / this.trail.length) * 0.7;
      ctx.lineWidth = Math.max(1, 0.15 * s[1].s);
      ctx.beginPath();
      ctx.moveTo(s[0].x, s[0].y);
      ctx.lineTo(s[1].x, s[1].y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------- player

  private drawPlayer(ctx: CanvasRenderingContext2D, cam: Cam, sim: KiteSim) {
    const feet = project(cam, v3(sim.anchor.x, 0, sim.anchor.z + 0.3));
    const head = project(cam, v3(sim.anchor.x, 1.65, sim.anchor.z + 0.3));
    if (!feet || !head) return;
    const s = feet.s;
    const x = feet.x;
    const H = feet.y - head.y;
    ctx.save();
    // Shadow.
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.beginPath();
    ctx.ellipse(x, feet.y, 0.45 * s, 0.12 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    // Legs.
    ctx.fillStyle = '#2b3a55';
    ctx.fillRect(x - 0.17 * s, feet.y - H * 0.47, 0.14 * s, H * 0.47);
    ctx.fillRect(x + 0.03 * s, feet.y - H * 0.47, 0.14 * s, H * 0.47);
    // Body (back view), a kurta-style shirt.
    ctx.fillStyle = '#e8743b';
    roundRect(ctx, x - 0.24 * s, feet.y - H * 0.84, 0.48 * s, H * 0.42, 0.08 * s);
    ctx.fill();
    // Arms up, holding the line and the reel.
    const hand = project(cam, sim.anchor);
    ctx.strokeStyle = '#c98b5e';
    ctx.lineWidth = Math.max(2, 0.09 * s);
    ctx.lineCap = 'round';
    if (hand) {
      ctx.beginPath();
      ctx.moveTo(x - 0.2 * s, feet.y - H * 0.78);
      ctx.lineTo(hand.x - 0.08 * s, hand.y + 0.05 * s);
      ctx.moveTo(x + 0.2 * s, feet.y - H * 0.78);
      ctx.lineTo(hand.x + 0.18 * s, hand.y + 0.25 * s);
      ctx.stroke();
      // Reel (charkhi) in the other hand.
      ctx.fillStyle = '#b5651d';
      ctx.beginPath();
      ctx.arc(hand.x + 0.2 * s, hand.y + 0.28 * s, 0.1 * s, 0, Math.PI * 2);
      ctx.fill();
    }
    // Head and hair.
    ctx.fillStyle = '#c98b5e';
    ctx.beginPath();
    ctx.arc(x, head.y + 0.12 * s, 0.13 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1e1a18';
    ctx.beginPath();
    ctx.arc(x, head.y + 0.09 * s, 0.13 * s, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ------------------------------------------------------------- wind streaks

  private drawWind(ctx: CanvasRenderingContext2D, f: FrameInput) {
    const want = f.quality === 0 ? 24 : f.quality === 1 ? 48 : 80;
    const k = f.sim.p;
    while (this.particles.length < want) this.particles.push(this.spawn(k));
    if (this.particles.length > want) this.particles.length = want;
    ctx.lineCap = 'round';
    for (const pt of this.particles) {
      pt.age += f.dt;
      const probe = f.wind.probe(pt.p, f.t);
      pt.p = madd(pt.p, probe.v, f.dt);
      if (pt.age > pt.life || pt.p.y < 0.3 || Math.abs(pt.p.x - k.x) > 45 || pt.p.z > k.z + 30 || pt.p.z < -8) {
        Object.assign(pt, this.spawn(k));
        continue;
      }
      const tail = madd(pt.p, probe.v, -0.22);
      const s = projectSeg(f.cam, tail, pt.p);
      if (!s) continue;
      const life = Math.sin((pt.age / pt.life) * Math.PI);
      const rough = Math.min(1, probe.shadow * 1.2 + probe.turb * 0.6);
      const gust = Math.max(0, probe.gust);
      ctx.strokeStyle = rough > 0.35 ? `rgba(255,170,90,${0.5 * life})` : `rgba(255,255,255,${(0.22 + gust * 0.35) * life})`;
      ctx.lineWidth = Math.max(0.8, Math.min(2.2, 0.03 * s[1].s));
      ctx.beginPath();
      ctx.moveTo(s[0].x, s[0].y);
      ctx.lineTo(s[1].x, s[1].y);
      ctx.stroke();
    }
  }

  private spawn(k: V3): Particle {
    const r = this.rng;
    return { p: v3(k.x + (r() - 0.5) * 70, 0.8 + r() * (k.y + 14), -6 + r() * (k.z + 20)), life: 1.5 + r() * 2.5, age: 0 };
  }
}

// ------------------------------------------------------------- kite shapes

type Pt = [number, number];
const SHAPES: Record<KiteProfile['shape'], { outline: Pt[]; h: number }> = {
  diamond: { outline: [[0, 1], [1, 0.25], [0, -1], [-1, 0.25]], h: 1.3 },
  fighter: { outline: [[0, 1], [1, 0.05], [0, -0.95], [-1, 0.05]], h: 1 },
  rokkaku: { outline: [[-0.62, 1], [0.62, 1], [1, 0.5], [0.62, -1], [-0.62, -1], [-1, 0.5]], h: 1.25 },
  delta: { outline: [[0, 1], [1, -0.72], [0.32, -0.6], [0, -0.82], [-0.32, -0.6], [-1, -0.72]], h: 0.62 },
  box: { outline: [[-0.55, 1], [0.55, 1], [0.55, -1], [-0.55, -1]], h: 1.6 },
  parafoil: { outline: [[-1, 0.3], [-0.6, 0.55], [0, 0.62], [0.6, 0.55], [1, 0.3], [0.95, -0.45], [-0.95, -0.45]], h: 0.75 },
  stunt: { outline: [[0, 0.9], [1, -0.5], [0.72, -0.62], [0, -0.22], [-0.72, -0.62], [-1, -0.5]], h: 0.5 },
};

function drawKiteShape(ctx: CanvasRenderingContext2D, cam: Cam, sim: KiteSim, prof: KiteProfile, look: Look) {
  const half = spanOf(prof) / 2;
  const sh = SHAPES[prof.shape];
  const infl = prof.shape === 'parafoil' ? 0.35 + 0.65 * sim.inflation : 1;
  const c = project(cam, sim.p);
  const ps = project(cam, madd(sim.p, sim.side, half));
  const pn = project(cam, madd(sim.p, sim.nose, half * sh.h * infl));
  if (!c || !ps || !pn) return;
  let ax = ps.x - c.x, ay = ps.y - c.y, bx = pn.x - c.x, by = pn.y - c.y;
  // Keep far kites visible: never smaller than ~10 px across.
  const size = Math.max(Math.hypot(ax, ay), Math.hypot(bx, by));
  const min = 10;
  if (size < min) {
    const k = min / Math.max(0.01, size);
    ax *= k; ay *= k; bx *= k; by *= k;
  }
  const m = (u: number, v: number): Pt => [c.x + ax * u + bx * v, c.y + ay * u + by * v];
  const shapePath = (pts: Pt[]) => {
    ctx.beginPath();
    pts.forEach(([u, v], i) => {
      const [x, y] = m(u, v);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.closePath();
  };
  const [main, accent, trim] = [look.kite[0], look.kite[1] ?? '#fff', look.kite[2] ?? look.kite[1] ?? '#222'];
  // Light: brighter when the sail faces the sun.
  const lit = 0.75 + 0.25 * Math.abs(dot(sim.normal, SUN_DIR));
  ctx.save();
  ctx.filter = 'none';
  shapePath(sh.outline);
  ctx.fillStyle = main;
  ctx.fill();
  // Decoration, clipped to the sail.
  ctx.save();
  shapePath(sh.outline);
  ctx.clip();
  ctx.fillStyle = accent;
  switch (prof.shape) {
    case 'diamond':
    case 'fighter': {
      // Classic patang halves and a centre disc.
      shapePath([[0, 1], [1, prof.shape === 'fighter' ? 0.05 : 0.25], [0, -1]]);
      ctx.fill();
      ctx.fillStyle = trim;
      const [x, y] = m(0, 0.1);
      ctx.beginPath();
      ctx.arc(x, y, Math.hypot(ax, ay) * 0.22, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'rokkaku': {
      const [x, y] = m(0, 0.05);
      ctx.beginPath();
      ctx.arc(x, y, Math.hypot(ax, ay) * 0.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'delta':
    case 'stunt':
      for (let i = -2; i <= 2; i += 2) {
        shapePath([[0, 0.9], [0.25 * i + 0.35, -0.7], [0.25 * i - 0.05, -0.7]]);
        ctx.fill();
      }
      break;
    case 'box':
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      shapePath([[-0.55, 0.32], [0.55, 0.32], [0.55, -0.32], [-0.55, -0.32]]);
      ctx.fill();
      ctx.fillStyle = accent;
      shapePath([[-0.55, 1], [0.55, 1], [0.55, 0.82], [-0.55, 0.82]]);
      ctx.fill();
      shapePath([[-0.55, -0.82], [0.55, -0.82], [0.55, -1], [-0.55, -1]]);
      ctx.fill();
      break;
    case 'parafoil':
      for (let i = -4; i <= 4; i += 2) {
        shapePath([[i * 0.2 - 0.1, 0.7], [i * 0.2 + 0.1, 0.7], [i * 0.2 + 0.1, -0.5], [i * 0.2 - 0.1, -0.5]]);
        ctx.fill();
      }
      break;
  }
  // Shade.
  ctx.fillStyle = `rgba(0,0,0,${(1 - lit) * 0.8})`;
  ctx.fillRect(0, 0, cam.w, cam.h);
  ctx.restore();
  // Spars.
  ctx.strokeStyle = 'rgba(40,25,10,0.75)';
  ctx.lineWidth = Math.max(0.8, Math.hypot(ax, ay) * 0.04);
  ctx.beginPath();
  const line = (a: Pt, b: Pt) => {
    const p = m(a[0], a[1]);
    const q = m(b[0], b[1]);
    ctx.moveTo(p[0], p[1]);
    ctx.lineTo(q[0], q[1]);
  };
  if (prof.shape === 'box') {
    line([-0.55, 1], [-0.55, -1]);
    line([0.55, 1], [0.55, -1]);
  } else if (prof.shape === 'parafoil') {
    for (const u of [-0.8, -0.3, 0.3, 0.8]) line([u, -0.45], [0, -1.6]); // bridle lines
  } else {
    line([0, sh.outline[0][1]], [0, prof.shape === 'delta' || prof.shape === 'stunt' ? -0.8 : -1]);
    const y = prof.shape === 'rokkaku' ? 0.5 : prof.shape === 'diamond' ? 0.25 : prof.shape === 'fighter' ? 0.05 : -0.4;
    // Bowed cross spar.
    const p0 = m(-1, y), p1 = m(1, y), pc = m(0, y + 0.18);
    ctx.moveTo(p0[0], p0[1]);
    ctx.quadraticCurveTo(pc[0], pc[1], p1[0], p1[1]);
  }
  ctx.stroke();
  shapePath(sh.outline);
  ctx.strokeStyle = 'rgba(30,20,10,0.55)';
  ctx.lineWidth = 1;
  ctx.stroke();
  if (prof.shape === 'fighter') {
    // Small tassel (phudna) at the bottom.
    const p = m(0, -0.95);
    ctx.fillStyle = trim;
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    const q1 = m(-0.15, -1.25), q2 = m(0.15, -1.25);
    ctx.lineTo(q1[0], q1[1]);
    ctx.lineTo(q2[0], q2[1]);
    ctx.fill();
  }
  ctx.restore();
}

// ------------------------------------------------------------- helpers

function poly(ctx: CanvasRenderingContext2D, q: { x: number; y: number }[]) {
  ctx.beginPath();
  q.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
}
function blob(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.5, r), 0, Math.PI * 2);
  ctx.fill();
}
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
const cross3 = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/**
 * AR occlusion test: the camera sees a tree/building where the kite is, AND the
 * approximate obstacle map has a volume on the line of sight (confidence ≥ 0.5).
 */
export function behindReal(cam: Cam, kite: V3, kp: Proj, mask: SceneResult, obstacles: Obstacle[]): boolean {
  const u = kp.x / cam.w;
  const v = kp.y / cam.h;
  if (u < 0 || u > 1 || v < 0 || v > 1) return false;
  const x = Math.min(mask.width - 1, Math.floor(u * mask.width));
  const y = Math.min(mask.height - 1, Math.floor(v * mask.height));
  const l = mask.labels[y * mask.width + x];
  if (l !== VEGETATION && l !== BUILDING) return false;
  for (const o of obstacles) {
    if (o.confidence < 0.5) continue;
    for (let i = 1; i < 10; i++) {
      const p = add(cam.pos, scale(sub(kite, cam.pos), i / 10));
      if (o.kind === 'tree' ? len(sub(p, o.canopy.c)) < o.canopy.r : p.x > o.min.x && p.x < o.max.x && p.y < o.max.y && p.z > o.min.z && p.z < o.max.z) return true;
    }
  }
  return false;
}
