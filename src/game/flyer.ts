/**
 * The kite flyer on the ground: a jointed, shaded character (not a stick figure)
 * whose whole body shows what the kite is doing. Arms and legs are solved with
 * two-bone IK so hands really hold the string and feet really step.
 *
 * Poses:
 * - idle: string hand reaching up towards the kite, charkhi (spool) at the waist
 * - pull (khench): hand-over-hand yanks, leaning back
 * - dheel (release): arm high and loose, the spool spinning out
 * - tug: a sharp jerk above the head
 * - strike (attack): lunging forward, string yanked back hard, brows down
 * - guard (a strike is coming): crouched, leaning away, free arm up in front
 * - evade (quick turn / dive): ducking low, string whipped out to the side
 * - hurt: a flinch when your string takes a hit
 * - running: a full stride with arm swing and body lean
 */

export interface FlyerLook {
  shirt: string;
  pants: string;
  skin: string;
  hair: string;
  /** Long hair in a swinging plait. */
  long: boolean;
  /** Head scarf colour (replaces the hair on top), if any. */
  scarf?: string;
  beard: boolean;
  /** Cap colour, if any. */
  cap?: string;
  /** Thread colour on the spool. */
  thread: string;
  crown?: boolean;
}

export interface FlyerPose {
  /** Run speed in world units/s (+ = right on screen). */
  run: number;
  /** Where the kite is on screen. */
  kx: number;
  ky: number;
  pull: boolean;
  slack: boolean;
  /** 0..1: a tug just happened. */
  tug: number;
  strike: boolean;
  guard: boolean;
  evade: boolean;
  /** 0..1: just took damage. */
  hurt: number;
  /** The kite is down. */
  down: boolean;
  t: number;
}

type P = { x: number; y: number };

const SKINS = ['#c68642', '#a0663f', '#d9a066', '#8d5524', '#e0ac69'];
const PANTS = ['#2c3e66', '#3b3b4f', '#4a3a2a', '#1f4f5a'];

/** A deterministic look from an avatar emoji and a name. */
export function lookFor(avatar: string, name: string, shirt: string, thread: string): FlyerLook {
  let h = 7;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const girl = /👧|👩|🧕|👱‍♀️|💁/.test(avatar);
  return {
    shirt,
    pants: PANTS[h % PANTS.length],
    skin: SKINS[(h >>> 3) % SKINS.length],
    hair: avatar.includes('🦰') ? '#a6461f' : '#1d140f',
    long: girl && !avatar.includes('🧕'),
    scarf: avatar.includes('🧕') ? '#7b2ff7' : undefined,
    beard: avatar.includes('🧔'),
    cap: !girl && !avatar.includes('🧔') && !avatar.includes('🤴') && (h >>> 5) % 2 === 0 ? thread : undefined,
    thread,
    crown: avatar.includes('🤴'),
  };
}

/** Two-bone IK: the elbow/knee for a limb from a to the target, bending towards side. */
function ik(a: P, target: P, l1: number, l2: number, side: number): { mid: P; end: P } {
  let dx = target.x - a.x;
  let dy = target.y - a.y;
  let d = Math.hypot(dx, dy) || 1e-6;
  const max = (l1 + l2) * 0.999;
  if (d > max) {
    dx *= max / d;
    dy *= max / d;
    d = max;
  }
  const end = { x: a.x + dx, y: a.y + dy };
  const cos = Math.max(-1, Math.min(1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d)));
  const ang = Math.atan2(dy, dx) + side * Math.acos(cos);
  return { mid: { x: a.x + Math.cos(ang) * l1, y: a.y + Math.sin(ang) * l1 }, end };
}

function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1, 7), 16);
  const f = (c: number) => Math.max(0, Math.min(255, Math.round(k < 0 ? c * (1 + k) : c + (255 - c) * k)));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

/** Light comes from the upper left (the sun side). */
const LIGHT = { x: -0.5, y: -0.86 };

/**
 * A rounded limb: a dark silhouette edge, the base colour, and a highlight
 * running along the lit side, so arms and legs read as cylinders, not lines.
 * dk darkens limbs further from us.
 */
function limb(ctx: CanvasRenderingContext2D, a: P, b: P, w: number, hex: string, dk = 0) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = Math.hypot(dx, dy) || 1;
  let nx = -dy / l;
  let ny = dx / l;
  if (nx * LIGHT.x + ny * LIGHT.y < 0) {
    nx = -nx;
    ny = -ny;
  }
  const line = (o: number, width: number, col: string) => {
    ctx.strokeStyle = col;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(a.x + nx * o, a.y + ny * o);
    ctx.lineTo(b.x + nx * o, b.y + ny * o);
    ctx.stroke();
  };
  line(0, w, shade(hex, -0.42 + dk * 0.5));
  line(-w * 0.06, w * 0.8, shade(hex, dk));
  line(w * 0.2, w * 0.36, shade(hex, dk < 0 ? 0.08 : 0.22));
  line(w * 0.27, w * 0.14, shade(hex, dk < 0 ? 0.2 : 0.42));
}

/**
 * Draws a flyer standing at x on footY. S is the body unit (about 0.4 of the
 * height). Returns where the string leaves the hand.
 */
export function drawFlyer(ctx: CanvasRenderingContext2D, x: number, footY: number, S: number, look: FlyerLook, pose: FlyerPose): P {
  const t = pose.t;
  // Face the kite (or the way you run, when running hard).
  const runN = Math.max(-1, Math.min(1, pose.run / 0.5));
  const toKite = pose.kx - x;
  const face = Math.abs(runN) > 0.6 ? Math.sign(runN) : Math.abs(toKite) > S * 0.3 ? Math.sign(toKite) : 1;
  const speed = Math.abs(runN);
  const runDir = Math.sign(runN) || face;

  // Body attitude for the pose.
  let crouch = 0;
  let lean = 0; // + = forward (towards face)
  if (pose.pull) {
    crouch = 0.12;
    lean = -0.22;
  }
  if (pose.slack) lean = 0.08;
  if (pose.guard) {
    crouch = 0.3;
    lean = -0.28;
  }
  if (pose.strike) {
    crouch = 0.22;
    lean = 0.38;
  }
  if (pose.evade) {
    crouch = 0.55;
    lean = -0.35;
  }
  const flinch = pose.hurt > 0 ? Math.sin(t * 60) * pose.hurt * 0.08 : 0;
  // Leaning into the run.
  const tilt = face * (lean + flinch) + runDir * speed * 0.28 * (runDir === face ? 1 : 0.6);

  const ph = t * (8 + speed * 6);
  const bob = speed > 0.05 ? Math.abs(Math.sin(ph)) * 0.07 * S * speed : Math.sin(t * 2.2) * 0.012 * S;
  const thigh = 0.55 * S;
  const shin = 0.52 * S;
  const hip: P = { x, y: footY - (thigh + shin) * (0.97 - crouch * 0.32) - bob };

  // Feet: a stride while running, a braced stance otherwise.
  const feet: P[] = [];
  for (let i = 0; i < 2; i++) {
    if (speed > 0.08) {
      const p = ph + i * Math.PI;
      feet.push({ x: hip.x + Math.sin(p) * 0.42 * S * runDir * Math.min(1, speed * 1.4), y: footY - Math.max(0, -Math.cos(p)) * 0.24 * S * speed });
    } else {
      const spread = 0.2 + crouch * 0.25 + (pose.strike ? 0.12 : 0);
      feet.push({ x: hip.x + (i === 0 ? 1 : -1) * spread * S * face, y: footY });
    }
  }

  // Torso.
  const torso = 0.8 * S;
  const sh: P = { x: hip.x + Math.sin(tilt) * torso, y: hip.y - Math.cos(tilt) * torso };
  const neck: P = { x: sh.x + Math.sin(tilt) * 0.12 * S, y: sh.y - Math.cos(tilt) * 0.12 * S };
  // Head looks up at the kite.
  const lookAng = Math.atan2(pose.ky - neck.y, Math.abs(pose.kx - neck.x) + S) * 0.5;
  const head: P = { x: neck.x + Math.sin(tilt) * 0.22 * S + face * 0.03 * S, y: neck.y - 0.21 * S };

  // Hands.
  const up = 0.42 * S;
  const fore = 0.4 * S;
  let dkx = pose.kx - sh.x;
  let dky = pose.ky - sh.y;
  const dl = Math.hypot(dkx, dky) || 1;
  dkx /= dl;
  dky /= dl;
  let strHand: P;
  let spoolHand: P = { x: hip.x + face * 0.3 * S, y: hip.y - 0.3 * S };
  if (pose.down) strHand = { x: sh.x + face * 0.3 * S, y: sh.y + 0.45 * S };
  else if (pose.evade) {
    strHand = { x: sh.x - face * 0.6 * S, y: sh.y - 0.05 * S };
    spoolHand = { x: sh.x + face * 0.35 * S, y: sh.y + 0.25 * S };
  } else if (pose.strike) {
    // Attack: the string is yanked back to the hip in one hard pull.
    strHand = { x: hip.x - face * 0.25 * S, y: hip.y - 0.2 * S };
    spoolHand = { x: hip.x + face * 0.15 * S, y: hip.y - 0.35 * S };
  } else if (pose.tug > 0) {
    strHand = { x: sh.x + face * 0.12 * S, y: sh.y - 0.8 * S * pose.tug - 0.2 * S };
  } else if (pose.pull) {
    // Hand over hand: the string hand reaches up the line and draws it down.
    const q = (t * 4.5) % 1;
    const k = q < 0.6 ? q / 0.6 : 1 - (q - 0.6) / 0.4;
    strHand = { x: sh.x + dkx * 0.78 * S * (1 - k) + face * 0.12 * S * k, y: sh.y + dky * 0.78 * S * (1 - k) + 0.3 * S * k };
    spoolHand = { x: hip.x + face * (0.28 + 0.06 * Math.sin(t * 18)) * S, y: hip.y - 0.32 * S + 0.04 * S * Math.cos(t * 18) };
  } else if (pose.slack) {
    strHand = { x: sh.x + dkx * 0.8 * S, y: sh.y + dky * 0.8 * S };
    spoolHand = { x: hip.x + face * 0.42 * S, y: hip.y - 0.42 * S };
  } else {
    // Flying: arm up towards the kite, elbow soft, a little sway.
    const sway = Math.sin(t * 1.7) * 0.05 * S;
    strHand = { x: sh.x + dkx * 0.66 * S + sway, y: sh.y + dky * 0.66 * S };
  }
  if (pose.guard && !pose.evade) {
    // Protecting: free arm raised across the body.
    spoolHand = { x: sh.x + face * 0.38 * S, y: sh.y - 0.12 * S };
  }
  if (speed > 0.08 && !pose.pull && !pose.strike && !pose.evade) {
    spoolHand = { x: spoolHand.x - Math.sin(ph) * 0.18 * S * runDir, y: spoolHand.y };
  }

  const backSh: P = { x: sh.x - face * 0.06 * S, y: sh.y + 0.02 * S };
  const frontSh: P = { x: sh.x + face * 0.05 * S, y: sh.y };
  // Elbows bend down and out; knees bend forward.
  const armBack = ik(backSh, spoolHand, up, fore, face > 0 ? 1 : -1);
  const armFront = ik(frontSh, strHand, up, fore, face > 0 ? 1 : -1);
  const legs = feet.map((f) => ik(hip, f, thigh, shin, face > 0 ? -1 : 1));

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Ground shadow.
  // Soft contact shadow, cast a little away from the sun.
  const shw = S * (0.55 + speed * 0.15);
  const sg = ctx.createRadialGradient(hip.x + S * 0.12, footY + S * 0.03, 0, hip.x + S * 0.12, footY + S * 0.03, shw);
  sg.addColorStop(0, 'rgba(0,0,0,0.38)');
  sg.addColorStop(0.6, 'rgba(0,0,0,0.16)');
  sg.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sg;
  ctx.save();
  ctx.translate(hip.x + S * 0.12, footY + S * 0.03);
  ctx.scale(1, 0.2);
  ctx.translate(-(hip.x + S * 0.12), -(footY + S * 0.03));
  ctx.beginPath();
  ctx.arc(hip.x + S * 0.12, footY + S * 0.03, shw, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const skinD = shade(look.skin, -0.18);
  const shoe = (f: P, col: string) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.ellipse(f.x + face * 0.06 * S, f.y - 0.04 * S, 0.14 * S, 0.06 * S, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f4f4f4';
    ctx.fillRect(f.x - 0.06 * S, f.y - 0.015 * S, 0.24 * S * (face > 0 ? 1 : -1), 0.02 * S);
  };
  // Back leg and back arm (further from us, darker).
  const back = legs[1];
  limb(ctx, hip, back.mid, 0.2 * S, look.pants, -0.25);
  limb(ctx, back.mid, back.end, 0.17 * S, look.pants, -0.25);
  shoe(back.end, '#2a2a33');
  limb(ctx, backSh, armBack.mid, 0.13 * S, look.shirt, -0.3);
  limb(ctx, armBack.mid, armBack.end, 0.1 * S, look.skin, -0.18);
  // Charkhi (spool) in the back hand.
  const sp = armBack.end;
  const spin = pose.slack ? t * 22 : pose.pull ? -t * 14 : t * 0.5;
  ctx.fillStyle = '#c98b3b';
  ctx.beginPath();
  ctx.ellipse(sp.x, sp.y, 0.1 * S, 0.16 * S, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = look.thread;
  ctx.beginPath();
  ctx.ellipse(sp.x, sp.y, 0.075 * S, 0.12 * S, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(80,40,10,0.9)';
  ctx.lineWidth = Math.max(1, 0.02 * S);
  ctx.beginPath();
  for (let i = 0; i < 3; i++) {
    const a = spin + (i * Math.PI) / 3;
    ctx.moveTo(sp.x - Math.cos(a) * 0.1 * S, sp.y - Math.sin(a) * 0.16 * S);
    ctx.lineTo(sp.x + Math.cos(a) * 0.1 * S, sp.y + Math.sin(a) * 0.16 * S);
  }
  ctx.stroke();
  ctx.fillStyle = look.skin;
  ctx.beginPath();
  ctx.arc(sp.x, sp.y, 0.06 * S, 0, Math.PI * 2);
  ctx.fill();

  // Torso: a kurta with rounded shoulders, chest and a tapered waist, lit from the sky.
  const front = legs[0];
  limb(ctx, hip, front.mid, 0.21 * S, look.pants);
  limb(ctx, front.mid, front.end, 0.18 * S, look.pants);
  shoe(front.end, '#33334a');
  ctx.save();
  ctx.translate(hip.x, hip.y);
  ctx.rotate(tilt);
  ctx.scale(face, 1);
  const u = S;
  const body = new Path2D();
  body.moveTo(-0.16 * u, 0.12 * u);
  body.quadraticCurveTo(-0.13 * u, -0.1 * u, -0.15 * u, -0.3 * u);
  body.quadraticCurveTo(-0.18 * u, -0.6 * u, -0.12 * u, -0.78 * u);
  body.quadraticCurveTo(0, -0.88 * u, 0.12 * u, -0.79 * u);
  body.quadraticCurveTo(0.2 * u, -0.66 * u, 0.17 * u, -0.46 * u);
  body.quadraticCurveTo(0.12 * u, -0.25 * u, 0.14 * u, -0.06 * u);
  body.lineTo(0.17 * u, 0.12 * u);
  body.closePath();
  const bg = ctx.createLinearGradient(-0.18 * u, 0, 0.2 * u, 0);
  bg.addColorStop(0, shade(look.shirt, -0.28));
  bg.addColorStop(0.55, look.shirt);
  bg.addColorStop(1, shade(look.shirt, 0.18));
  ctx.fillStyle = bg;
  ctx.fill(body);
  // Roundness: light across the chest, shadow under the arms and at the waist.
  ctx.save();
  ctx.clip(body);
  const rg = ctx.createRadialGradient(0.02 * u, -0.6 * u, 0.02 * u, 0, -0.35 * u, 0.6 * u);
  rg.addColorStop(0, 'rgba(255,255,255,0.3)');
  rg.addColorStop(0.5, 'rgba(255,255,255,0.04)');
  rg.addColorStop(1, 'rgba(0,0,0,0.28)');
  ctx.fillStyle = rg;
  ctx.fillRect(-0.3 * u, -0.95 * u, 0.6 * u, 1.1 * u);
  // Rim light along the back edge.
  ctx.strokeStyle = 'rgba(255,245,220,0.45)';
  ctx.lineWidth = 0.05 * u;
  ctx.beginPath();
  ctx.moveTo(-0.17 * u, -0.7 * u);
  ctx.quadraticCurveTo(-0.19 * u, -0.4 * u, -0.15 * u, -0.1 * u);
  ctx.stroke();
  ctx.restore();
  ctx.strokeStyle = shade(look.shirt, -0.4);
  ctx.lineWidth = Math.max(1, 0.018 * u);
  ctx.stroke(body);
  // Folds, a collar and a hem trim.
  ctx.strokeStyle = 'rgba(0,0,0,0.16)';
  ctx.beginPath();
  ctx.moveTo(0.02 * u, -0.6 * u);
  ctx.quadraticCurveTo(0.06 * u, -0.3 * u, 0.02 * u, 0.05 * u);
  ctx.stroke();
  ctx.fillStyle = shade(look.shirt, 0.35);
  ctx.beginPath();
  ctx.moveTo(-0.02 * u, -0.84 * u);
  ctx.lineTo(0.09 * u, -0.8 * u);
  ctx.lineTo(0.05 * u, -0.66 * u);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.3)';
  ctx.fillRect(-0.16 * u, 0.07 * u, 0.33 * u, 0.035 * u);
  ctx.restore();

  // Neck and head.
  limb(ctx, sh, neck, 0.11 * S, look.skin, -0.18);
  ctx.save();
  ctx.translate(head.x, head.y);
  ctx.rotate(face > 0 ? lookAng : -lookAng);
  ctx.scale(face, 1);
  const hr = 0.23 * S;
  // Plait swinging behind.
  if (look.long) {
    const sw = Math.sin(t * (3 + speed * 6)) * 0.25 - runDir * face * speed * 0.6;
    ctx.strokeStyle = look.hair;
    ctx.lineWidth = 0.09 * S;
    ctx.beginPath();
    ctx.moveTo(-hr * 0.8, 0);
    ctx.quadraticCurveTo(-hr * 1.4, hr * 1.2, -hr * (1.1 + sw), hr * 2.3);
    ctx.stroke();
  }
  if (look.scarf) {
    // Scarf behind the head, falling to the shoulders.
    ctx.fillStyle = shade(look.scarf, -0.15);
    ctx.beginPath();
    ctx.ellipse(-hr * 0.12, hr * 0.02, hr * 1.12, hr * 1.18, 0, 0, Math.PI * 2);
    ctx.moveTo(-hr * 1.1, 0);
    ctx.lineTo(-hr * 0.9, hr * 1.5);
    ctx.lineTo(hr * 0.3, hr * 1.3);
    ctx.fill();
  }
  // Face.
  const hg = ctx.createRadialGradient(hr * 0.25, -hr * 0.42, hr * 0.05, 0, 0, hr * 1.05);
  hg.addColorStop(0, shade(look.skin, 0.3));
  hg.addColorStop(0.45, look.skin);
  hg.addColorStop(1, shade(look.skin, -0.38));
  ctx.fillStyle = hg;
  ctx.beginPath();
  ctx.ellipse(0, 0, hr * 0.92, hr, 0, 0, Math.PI * 2);
  ctx.fill();
  // Cheek shading under the jaw, for depth.
  ctx.fillStyle = 'rgba(60,20,0,0.14)';
  ctx.beginPath();
  ctx.ellipse(hr * 0.15, hr * 0.62, hr * 0.62, hr * 0.28, 0, 0, Math.PI * 2);
  ctx.fill();
  // Nose.
  ctx.beginPath();
  ctx.moveTo(hr * 0.85, -hr * 0.1);
  ctx.lineTo(hr * 1.06, hr * 0.12);
  ctx.lineTo(hr * 0.84, hr * 0.2);
  ctx.fill();
  // Hair / scarf / cap.
  if (look.scarf) {
    // Scarf band over the forehead, framing the face.
    ctx.fillStyle = look.scarf;
    ctx.beginPath();
    ctx.ellipse(-hr * 0.05, -hr * 0.08, hr * 1.04, hr * 1.06, 0, Math.PI * 0.98, Math.PI * 1.9);
    ctx.quadraticCurveTo(hr * 0.3, -hr * 0.45, -hr * 0.3, -hr * 0.2);
    ctx.lineTo(-hr * 0.55, hr * 0.9);
    ctx.lineTo(-hr * 1.08, hr * 0.4);
    ctx.fill();
  } else {
    ctx.fillStyle = look.hair;
    ctx.beginPath();
    ctx.ellipse(-hr * 0.08, -hr * 0.2, hr * 0.98, hr * 0.88, 0, Math.PI * 0.95, Math.PI * 2.05);
    ctx.lineTo(-hr * 0.3, hr * 0.2);
    ctx.lineTo(-hr * 0.95, hr * 0.25);
    ctx.fill();
    if (look.cap) {
      ctx.fillStyle = look.cap;
      ctx.beginPath();
      ctx.ellipse(-hr * 0.05, -hr * 0.45, hr * 0.95, hr * 0.62, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(hr * 0.3, -hr * 0.5, hr * 0.85, hr * 0.14);
    }
    if (look.crown) {
      ctx.fillStyle = '#ffcc1a';
      ctx.beginPath();
      ctx.moveTo(-hr * 0.6, -hr * 0.75);
      for (let i = 0; i <= 4; i++) ctx.lineTo(-hr * 0.6 + i * hr * 0.3, -hr * (i % 2 ? 1.05 : 1.45));
      ctx.lineTo(hr * 0.6, -hr * 0.75);
      ctx.fill();
    }
  }
  if (look.beard) {
    ctx.fillStyle = look.hair;
    ctx.beginPath();
    ctx.ellipse(hr * 0.35, hr * 0.55, hr * 0.55, hr * 0.42, 0, 0, Math.PI);
    ctx.fill();
  }
  // Ear.
  ctx.fillStyle = skinD;
  ctx.beginPath();
  ctx.ellipse(-hr * 0.05, hr * 0.05, hr * 0.13, hr * 0.18, 0, 0, Math.PI * 2);
  ctx.fill();
  // Eye and brow: brows drop when attacking or bracing.
  const fierce = pose.strike || pose.guard ? 1 : 0;
  ctx.fillStyle = '#fbfbf7';
  ctx.beginPath();
  ctx.ellipse(hr * 0.56, -hr * 0.1, hr * 0.15, hr * (fierce ? 0.07 : 0.1), 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#2a1a10';
  ctx.beginPath();
  ctx.arc(hr * 0.63, -hr * 0.1, hr * 0.075, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = look.hair;
  ctx.lineWidth = hr * 0.11;
  ctx.beginPath();
  ctx.moveTo(hr * 0.35, -hr * (0.38 - fierce * 0.02));
  ctx.lineTo(hr * 0.78, -hr * (0.36 - fierce * 0.14));
  ctx.stroke();
  // Mouth: gritted when attacking, open when hit or ducking, a smile otherwise.
  ctx.strokeStyle = '#5a2a1a';
  ctx.lineWidth = hr * 0.08;
  ctx.beginPath();
  if (pose.hurt > 0.3 || pose.evade) {
    ctx.fillStyle = '#5a2a1a';
    ctx.ellipse(hr * 0.62, hr * 0.42, hr * 0.1, hr * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (fierce) {
    ctx.moveTo(hr * 0.42, hr * 0.42);
    ctx.lineTo(hr * 0.78, hr * 0.4);
    ctx.stroke();
  } else {
    ctx.arc(hr * 0.58, hr * 0.28, hr * 0.18, 0.3, 1.4);
    ctx.stroke();
  }
  // Rim light round the back of the head.
  ctx.strokeStyle = 'rgba(255,240,210,0.5)';
  ctx.lineWidth = hr * 0.09;
  ctx.beginPath();
  ctx.ellipse(0, 0, hr * 0.96, hr * 1.03, 0, Math.PI * 0.75, Math.PI * 1.3);
  ctx.stroke();
  ctx.restore();

  // Front (string) arm.
  limb(ctx, frontSh, armFront.mid, 0.15 * S, look.shirt);
  const cuff = { x: frontSh.x + (armFront.mid.x - frontSh.x) * 0.8, y: frontSh.y + (armFront.mid.y - frontSh.y) * 0.8 };
  limb(ctx, cuff, armFront.mid, 0.155 * S, look.shirt, 0.3);
  limb(ctx, armFront.mid, armFront.end, 0.11 * S, look.skin);
  const fist = ctx.createRadialGradient(armFront.end.x - 0.025 * S, armFront.end.y - 0.03 * S, 0, armFront.end.x, armFront.end.y, 0.075 * S);
  fist.addColorStop(0, shade(look.skin, 0.25));
  fist.addColorStop(1, shade(look.skin, -0.3));
  ctx.fillStyle = fist;
  ctx.beginPath();
  ctx.arc(armFront.end.x, armFront.end.y, 0.075 * S, 0, Math.PI * 2);
  ctx.fill();
  // Motion streaks on an attack.
  if (pose.strike || pose.evade) {
    ctx.strokeStyle = pose.strike ? 'rgba(255,190,90,0.8)' : 'rgba(160,230,255,0.8)';
    ctx.lineWidth = Math.max(1, 0.03 * S);
    for (let i = 0; i < 3; i++) {
      const yy = sh.y + (i - 1) * 0.18 * S;
      ctx.beginPath();
      ctx.moveTo(sh.x - face * (0.45 + i * 0.08) * S, yy);
      ctx.lineTo(sh.x - face * (0.8 + i * 0.1) * S, yy);
      ctx.stroke();
    }
  }
  ctx.restore();
  return armFront.end;
}
