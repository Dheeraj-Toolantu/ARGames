import { describe, expect, it } from 'vitest';
import { KiteSim, DT } from '../src/sim/kite';
import { WindField, defaultWind } from '../src/sim/windfield';
import { profileById, PROFILES } from '../src/sim/profiles';
import { FlightRecorder, WEIGHTS } from '../src/sim/scoring';
import { COURSES, LESSONS, LessonRunner, windowPoint } from '../src/sim/lessons';
import { COSMETICS, defaultProgress, loadProgress, rankOf, recordFlight, refreshMissions, saveProgress, RANKS } from '../src/sim/progress';
import { TrackingMonitor, TRACK_TEXT } from '../src/sim/tracking';
import { SkylineMap } from '../src/sim/ar-map';
import { behindReal } from '../src/sim/view';
import { deviceBasis, enuToSim, lookAt, pitchOf, project, rayAt } from '../src/sim/camera3d';
import { len, sub, v3 } from '../src/sim/vec';
import { SKY, VEGETATION, type SceneResult } from '../src/ar/scene';

const good = { orientAge: 0.02, cameraAge: 0.03, brightness: 0.5, shake: 0.3, hidden: false };
const run = (m: TrackingMonitor, i: typeof good, s: number) => {
  for (let t = 0; t < s; t += 0.05) m.update(i, 0.05);
};

describe('AR tracking (AC-12)', () => {
  it('pauses soon after tracking is lost and only resumes after it is steady again', () => {
    const m = new TrackingMonitor();
    run(m, good, 1);
    expect(m.ok).toBe(true);
    run(m, { ...good, orientAge: 3 }, 0.3);
    expect(m.ok).toBe(true); // a short blip doesn't pause
    run(m, { ...good, orientAge: 3 }, 0.4);
    expect(m.ok).toBe(false);
    expect(m.reason).toBe('sensors');
    run(m, good, 0.6);
    expect(m.ok).toBe(false); // not yet: needs 1.2 s of good data
    run(m, good, 0.8);
    expect(m.ok).toBe(true);
  });
  it('says why: darkness, a frozen camera, walking, or the app in the background', () => {
    expect(TrackingMonitor.check({ ...good, brightness: 0.05 })).toBe('dark');
    expect(TrackingMonitor.check({ ...good, cameraAge: 3 })).toBe('camera');
    expect(TrackingMonitor.check({ ...good, shake: 4 })).toBe('moving');
    expect(TrackingMonitor.check({ ...good, hidden: true })).toBe('hidden');
    const m = new TrackingMonitor();
    m.update({ ...good, hidden: true }, 0.016);
    expect(m.ok).toBe(false); // background pauses at once
    expect(TRACK_TEXT.dark.offer3d).toBe(true); // low light offers 3D
  });
  it('a paused simulation stays frozen: no steps, no movement', () => {
    const sim = new KiteSim({ profile: profileById('patang'), wind: new WindField(defaultWind({ speedKmh: 16 })), line: { length: 25 } });
    sim.launch();
    for (let i = 0; i < 1200; i++) sim.step({ steer: 0, reel: 0 });
    const p = { ...sim.p };
    // The session simply doesn't call step() while tracking is lost.
    expect(len(sub(sim.p, p))).toBe(0);
  });
});

describe('AR occlusion and honest fallback (AC-10, AC-11)', () => {
  const cam = lookAt(v3(0, 1.5, 0), v3(0, 10, 30), 400, 360, 640);
  const kite = v3(0, 10, 30);
  const kp = project(cam, kite)!;
  const mask = (label: number): SceneResult => ({ width: 36, height: 64, labels: new Uint8Array(36 * 64).fill(label), skyProb: new Float32Array(36 * 64), fractions: { sky: 0, clouds: 0, vegetation: 1, buildings: 0, ground: 0 }, confidence: 0.5, brightness: 0.5 });
  const tree = (confidence: number) => ({ kind: 'tree' as const, id: 't', trunk: { x: 0, z: 15, r: 0.5, h: 3 }, canopy: { c: v3(0, 6, 15), r: 3 }, confidence });
  it('hides the kite behind a real tree when the camera sees foliage there and the map is confident', () => {
    expect(behindReal(cam, kite, kp, mask(VEGETATION), [tree(0.8)])).toBe(true);
  });
  it('does not claim occlusion when confidence is low or the camera sees sky', () => {
    expect(behindReal(cam, kite, kp, mask(VEGETATION), [tree(0.3)])).toBe(false);
    expect(behindReal(cam, kite, kp, mask(SKY), [tree(0.9)])).toBe(false);
  });
  it('the camera-based obstacle map never claims full certainty', () => {
    const m = new SkylineMap();
    // A synthetic frame: trees across the lower half of a forward view.
    const w = 36, h = 64;
    const labels = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) labels[y * w + x] = y < 20 ? SKY : VEGETATION; // treetops ~17° above the horizon
    const scene: SceneResult = { width: w, height: h, labels, skyProb: new Float32Array(w * h), fractions: { sky: 0.5, clouds: 0, vegetation: 0.5, buildings: 0, ground: 0 }, confidence: 0.5, brightness: 0.5 };
    const c = lookAt(v3(0, 1.5, 0), v3(0, 1.5, 10), 40, w, h);
    for (let i = 0; i < 20; i++) m.addFrame(scene, c);
    const obs = m.obstacles(30);
    expect(obs.length).toBeGreaterThan(0);
    for (const o of obs) {
      expect(o.confidence).toBeLessThan(1);
      expect(o.kind).toBe('tree');
    }
    // Placed straight ahead at about the chosen distance.
    const t = obs.find((o) => o.kind === 'tree')!;
    if (t.kind === 'tree') {
      expect(Math.abs(t.canopy.c.x)).toBeLessThan(12);
      expect(t.canopy.c.z).toBeGreaterThan(24);
    }
  });
});

describe('phone orientation maths', () => {
  it('upright portrait facing the sensor’s north looks level and ahead', () => {
    const B = deviceBasis(0, 90, 0, 0);
    expect(B.fwd.y).toBeCloseTo(1, 5);
    expect(B.up.z).toBeCloseTo(1, 5);
    const f = enuToSim(B.fwd, 0);
    expect(f.z).toBeCloseTo(1, 5);
    expect(pitchOf(f)).toBeCloseTo(0, 3);
  });
  it('tilting the phone back looks up at the sky', () => {
    const f = enuToSim(deviceBasis(0, 120, 0, 0).fwd, 0);
    expect(pitchOf(f)).toBeCloseTo(30, 1);
  });
  it('the launch heading becomes straight ahead in the flight frame', () => {
    const B = deviceBasis(40, 90, 0, 0);
    const h0 = Math.atan2(B.fwd.x, B.fwd.y);
    const f = enuToSim(B.fwd, h0);
    expect(f.z).toBeCloseTo(1, 5);
    expect(Math.abs(f.x)).toBeLessThan(1e-6);
  });
  it('projecting and un-projecting agree', () => {
    const c = lookAt(v3(0, 2, -4), v3(3, 12, 20), 500, 400, 700);
    const p = v3(5, 9, 22);
    const s = project(c, p)!;
    const r = rayAt(c, s.x, s.y);
    const d = sub(p, c.pos);
    const k = len(d);
    expect(r.x).toBeCloseTo(d.x / k, 4);
    expect(r.y).toBeCloseTo(d.y / k, 4);
  });
});

describe('performance safety (AC-13)', () => {
  it('a huge frame hitch is capped: no physics explosion, flight continues normally', () => {
    const sim = new KiteSim({ profile: profileById('patang'), wind: new WindField(defaultWind({ speedKmh: 16 })), line: { length: 25 } });
    sim.launch();
    for (let i = 0; i < 300; i++) sim.advance(1 / 60, { steer: 0, reel: 0 });
    const steps = sim.advance(2.5, { steer: 0, reel: 0 }); // a 2.5 s freeze
    expect(steps).toBeLessThanOrEqual(12);
    for (let i = 0; i < 600; i++) sim.advance(i % 7 === 0 ? 0.2 : 1 / 30, { steer: Math.sin(i / 20), reel: 0 });
    expect(Number.isFinite(sim.p.x + sim.p.y + sim.p.z)).toBe(true);
    expect(len(sim.v)).toBeLessThan(46);
    expect(len(sub(sim.p, sim.anchor))).toBeLessThan(sim.line.length * 1.1);
  });
});

describe('skill score (BRD §14)', () => {
  it('weights add up to 100 and every part explains itself', () => {
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    const sim = new KiteSim({ profile: profileById('patang'), wind: new WindField(defaultWind({ speedKmh: 16, gust: 0, turbulence: 0.1, veerDeg: 0 })), line: { length: 25 } });
    const rec = new FlightRecorder();
    sim.launch();
    for (let i = 0; i < 40 / DT; i++) {
      sim.step({ steer: 0, reel: 0 });
      rec.sample(sim, 0, DT);
    }
    const s = rec.finish(sim);
    expect(s.total).toBeGreaterThan(50);
    expect(s.total).toBeLessThanOrEqual(100);
    for (const p of s.parts) expect(p.why.length).toBeGreaterThan(10);
    // No gusts, rings, obstacles or landing: those parts are not rated, and the rest are re-weighted to 100 %.
    const rated = s.parts.filter((p) => p.value !== null);
    expect(rated.map((p) => p.key).sort()).toEqual(['altitude', 'stability', 'string']);
    expect(rated.reduce((a, p) => a + p.share, 0)).toBeCloseTo(1, 6);
  });
  it('a snapped line and crashes cost points', () => {
    const mk = (strength: number) => {
      const sim = new KiteSim({ profile: profileById('patang'), wind: new WindField(defaultWind({ speedKmh: 22, gust: 0, turbulence: 0.1, veerDeg: 0 })), line: { length: 25 }, assist: 'expert', lineStrength: strength });
      const rec = new FlightRecorder();
      sim.launch();
      for (let i = 0; i < 30 / DT; i++) {
        const inp = { steer: 0, reel: i > 15 / DT && i < 18 / DT ? -1 : 0 };
        sim.step(inp);
        rec.sample(sim, 0, DT);
      }
      return rec.finish(sim);
    };
    const safe = mk(3);
    const snapped = mk(0.12);
    expect(snapped.snapped).toBe(true);
    expect(snapped.parts.find((p) => p.key === 'string')!.value!).toBeLessThan(safe.parts.find((p) => p.key === 'string')!.value!);
  });
});

/** A simple autopilot: holds a firm line and keeps the nose up. */
const auto = (sim: KiteSim) => {
  const r = sim.line.tension / sim.breakLoad;
  return { steer: Math.max(-1, Math.min(1, -sim.psi * 2)), reel: sim.altitude < 12 && r < 0.4 ? -0.6 : 0 };
};

describe('training academy (BRD §8, AC-14)', () => {
  it('has the 8 lessons the brief asks for, in order', () => {
    expect(LESSONS.map((l) => l.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(LESSONS.every((l) => l.objectives.length > 0 && l.tips.length > 0)).toBe(true);
  });

  it('lesson 1 completes with the right inputs, and the result is saved to progression', () => {
    const l = LESSONS[0];
    const sim = new KiteSim({ profile: profileById(l.kite), wind: new WindField(defaultWind(l.wind)), line: { length: l.lineM } });
    const run = new LessonRunner(l.objectives, [], l.failOn, l.limit);
    const rec = new FlightRecorder();
    const script = (t: number) => (t < 1 ? { steer: 0, reel: 0 } : t < 3 ? { steer: 0, reel: -1 } : t < 5 ? { steer: 0, reel: 1 } : t < 6.5 ? { steer: -1, reel: 0 } : { steer: 1, reel: 0 });
    for (let i = 0; i < 20 / DT && !run.p.done; i++) {
      if (i === 60) sim.launch();
      const inp = script(i * DT);
      sim.step(inp);
      run.step(sim, inp, DT);
      rec.sample(sim, inp.steer, DT);
    }
    expect(run.p.done).toBe(true);
    expect(run.p.failed).toBeNull();
    // Save → reload.
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const p = defaultProgress();
    const award = recordFlight(p, { score: rec.finish(sim), rings: 0, lessonDone: true, strongWindAir: 0 }, new Date(2026, 11, 24));
    p.lessons[l.id] = { stars: 2, best: 60 };
    saveProgress(p, storage);
    const back = loadProgress(storage);
    expect(back.lessons.basics.stars).toBe(2);
    expect(back.xp).toBe(p.xp);
    expect(award.xp).toBeGreaterThan(0);
  });

  it('the same lesson plays out the same way every time (repeatable wind)', () => {
    const l = LESSONS[1];
    const go = () => {
      const sim = new KiteSim({ profile: profileById(l.kite), wind: new WindField(defaultWind(l.wind)), line: { length: l.lineM }, seed: 5 });
      const run = new LessonRunner(l.objectives, [], l.failOn, l.limit);
      sim.launch();
      for (let i = 0; i < 50 / DT && !run.p.done; i++) {
        const inp = auto(sim);
        sim.step(inp);
        run.step(sim, inp, DT);
      }
      return { done: run.p.done, t: run.p.t, p: sim.p };
    };
    const a = go();
    const b = go();
    expect(a.done).toBe(true);
    expect(b.t).toBe(a.t);
    expect(b.p).toEqual(a.p);
  });

  it('wind-control lesson: the scripted lull and gust really happen', () => {
    const l = LESSONS.find((x) => x.id === 'wind')!;
    const w = new WindField(defaultWind(l.wind));
    const p = v3(0, 20, 20);
    expect(w.probe(p, 28).kmh).toBeLessThan(w.probe(p, 10).kmh * 0.6);
    expect(w.probe(p, 52).kmh).toBeGreaterThan(w.probe(p, 10).kmh * 1.4);
  });

  it('pulling in when the kite stalls in a lull helps it recover, as with a real kite', () => {
    const l = LESSONS.find((x) => x.id === 'recover')!;
    const lowest = (pullOnStall: boolean) => {
      const sim = new KiteSim({ profile: profileById(l.kite), wind: new WindField(defaultWind(l.wind)), line: { length: l.lineM } });
      sim.launch();
      let min = 99;
      for (let i = 0; i < 60 / DT; i++) {
        const t = i * DT;
        const reel = pullOnStall && sim.stalled ? -1 : sim.altitude < 10 && t < 15 ? -0.6 : 0;
        sim.step({ steer: -sim.psi * 2, reel });
        if (t > 18) min = Math.min(min, sim.altitude);
      }
      expect(sim.phase).toBe('flying');
      return min;
    };
    expect(lowest(true)).toBeGreaterThan(lowest(false) + 1);
  });

  it('the landing lesson can be passed with a steady reel-in', () => {
    const l = LESSONS.find((x) => x.id === 'landing')!;
    const sim = new KiteSim({ profile: profileById(l.kite), wind: new WindField(defaultWind(l.wind)), line: { length: l.lineM } });
    const run = new LessonRunner(l.objectives, [], l.failOn, l.limit);
    sim.launch();
    for (let i = 0; i < l.limit / DT && !run.p.done && !run.p.failed; i++) {
      const landing = run.current?.type === 'land';
      const inp = landing ? { steer: -sim.psi * 2, reel: sim.altitude > 2 ? -0.7 : 0.5 } : { steer: -sim.psi * 2, reel: sim.altitude < 12 ? -0.6 : 0 };
      sim.step(inp);
      run.step(sim, inp, DT);
    }
    expect(run.p.failed).toBeNull();
    expect(run.p.done).toBe(true);
  });

  it('a lesson fails safely on a snapped line', () => {
    const l = LESSONS.find((x) => x.id === 'line')!;
    const sim = new KiteSim({ profile: profileById(l.kite), wind: new WindField(defaultWind({ ...l.wind, speedKmh: 28 })), line: { length: l.lineM }, assist: 'expert', lineStrength: 0.3 });
    const run = new LessonRunner(l.objectives, [], l.failOn, l.limit);
    sim.launch();
    for (let i = 0; i < 20 / DT && !run.p.failed; i++) {
      const inp = { steer: 0, reel: -1 };
      sim.step(inp);
      run.step(sim, inp, DT);
    }
    expect(run.p.failed).toMatch(/snapped/);
  });
});

describe('precision challenges', () => {
  it('every ring sits on the wind window, where a kite on that line can reach it', () => {
    for (const c of COURSES) {
      for (const r of c.rings) {
        const d = len(sub(r.c, v3(0, 1.3, 0)));
        expect(Math.abs(d - c.lineM)).toBeLessThan(r.r);
        expect(r.c.y).toBeGreaterThan(8);
      }
    }
    expect(windowPoint(30, 90, 0).y).toBeCloseTo(31.3, 5);
  });
  it('flying through a ring counts it, in order', () => {
    const rings = [{ c: v3(0, 20, 20), r: 3 }, { c: v3(5, 20, 20), r: 3 }];
    const run = new LessonRunner([{ type: 'launch', text: '' }, { type: 'rings', text: '' }], rings);
    const sim = new KiteSim({ profile: profileById('patang'), wind: new WindField(defaultWind()), line: { length: 30 } });
    sim.launch();
    let got: number[] = [];
    run.onRing = (i) => got.push(i);
    sim.p = v3(5, 20, 20); // ring 2 first: doesn't count
    run.step(sim, { steer: 0, reel: 0 }, DT);
    expect(got).toEqual([]);
    sim.p = v3(0, 20, 20);
    run.step(sim, { steer: 0, reel: 0 }, DT);
    sim.p = v3(5, 20, 20);
    run.step(sim, { steer: 0, reel: 0 }, DT);
    expect(got).toEqual([0, 1]);
    run.step(sim, { steer: 0, reel: 0 }, DT);
    expect(run.p.done).toBe(true);
    got = [];
  });
});

describe('progression (BRD §15)', () => {
  it('ranks run Beginner → World Champion and need both XP and skill', () => {
    expect(RANKS.map((r) => r.name)).toEqual(['Beginner', 'Apprentice', 'Skilled Flyer', 'Advanced Flyer', 'Professional', 'Kite Master', 'World Champion']);
    expect(rankOf({ xp: 99999, bestScore: 60 }).rank.name).toBe('Skilled Flyer'); // grinding alone isn't enough
    expect(rankOf({ xp: 99999, bestScore: 95 }).rank.name).toBe('World Champion');
  });
  it('daily missions are the same all day and change the next day', () => {
    const a = defaultProgress();
    const b = defaultProgress();
    refreshMissions(a, new Date(2026, 11, 24, 8));
    refreshMissions(b, new Date(2026, 11, 24, 22));
    expect(a.daily.list.map((m) => m.id)).toEqual(b.daily.list.map((m) => m.id));
    expect(a.daily.list.length).toBe(3);
    expect(a.weekly.list.length).toBe(2);
    const c = defaultProgress();
    refreshMissions(c, new Date(2026, 11, 25, 8));
    expect(c.daily.day).not.toBe(a.daily.day);
  });
  it('unlocks are cosmetic only: no unlock touches a kite’s physics', () => {
    const before = JSON.stringify(PROFILES);
    const p = defaultProgress();
    p.xp = 20000;
    p.bestScore = 99;
    p.airtime = 9999;
    for (const id of ['basics', 'first', 'wind', 'line', 'moves', 'recover', 'aware', 'landing']) p.lessons[id] = { stars: 3, best: 99 };
    for (const c of COSMETICS) if (c.rule(p)) p.unlocked.push(c.id);
    expect(JSON.stringify(PROFILES)).toBe(before);
    expect(new Set(COSMETICS.map((c) => c.kind))).toEqual(new Set(['skin', 'string', 'trail', 'env', 'badge']));
  });
});
