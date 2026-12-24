import { describe, expect, it } from 'vitest';
import { KiteSim, DT } from '../src/sim/kite';
import { WindField, defaultWind } from '../src/sim/windfield';
import { PROFILES, profileById } from '../src/sim/profiles';
import { aeroForce, coeffs } from '../src/sim/aero';
import { contactWith, type Obstacle } from '../src/sim/obstacles';
import { len, sub } from '../src/sim/vec';

const steady = (kmh: number, over = {}) => new WindField(defaultWind({ speedKmh: kmh, gust: 0, turbulence: 0, veerDeg: 0, ...over }));
const fly = (sim: KiteSim, s: number, input = { steer: 0, reel: 0 }) => {
  for (let i = 0; i < s / DT; i++) sim.step(input);
};
const patang = profileById('patang');

describe('aerodynamics (BRD §6.3)', () => {
  it('lift rises with angle of attack, then falls past the stall while drag keeps rising', () => {
    const deg = (d: number) => (d * Math.PI) / 180;
    const cl = (d: number) => coeffs(deg(d), patang).cl;
    const cd = (d: number) => coeffs(deg(d), patang).cd;
    expect(cl(10)).toBeLessThan(cl(30));
    expect(coeffs(deg(30), patang).stalled).toBe(false);
    expect(coeffs(deg(55), patang).stalled).toBe(true);
    expect(cl(55)).toBeLessThan(cl(patang.stallDeg));
    expect(cd(55)).toBeGreaterThan(cd(30));
    expect(cl(-20)).toBeLessThan(0);
  });

  it('AC-01: forces change smoothly as the wind speeds up', () => {
    const normal = { x: 0, y: Math.sin(0.4), z: Math.cos(0.4) };
    let last = 0;
    for (let v = 1; v <= 12; v += 0.25) {
      const a = aeroForce({ x: 0, y: 0, z: v }, normal, patang);
      const F = len(a.lift) + len(a.drag);
      expect(F).toBeGreaterThan(last);
      if (last > 0) expect(F / last).toBeLessThan(1.6);
      last = F;
    }
  });
});

describe('kite flight (BRD §6, §18)', () => {
  it('flies in moderate wind and settles high in the wind window', () => {
    const sim = new KiteSim({ profile: patang, wind: steady(16), line: { length: 30 }, assist: 'expert' });
    sim.launch();
    fly(sim, 25);
    expect(sim.phase).toBe('flying');
    expect(sim.elevation).toBeGreaterThan(40);
    expect(sim.line.tension).toBeGreaterThan(0);
  });

  it('AC-01: a stronger wind gives a stronger, smoothly changing pull', () => {
    const tension = (kmh: number) => {
      const sim = new KiteSim({ profile: patang, wind: steady(kmh), line: { length: 30 }, assist: 'expert' });
      sim.launch();
      fly(sim, 20);
      let T = 0;
      for (let i = 0; i < 240; i++) {
        sim.step({ steer: 0, reel: 0 });
        T += sim.line.tension / 240;
      }
      return T;
    };
    const ts = [12, 16, 20, 24].map(tension);
    for (let i = 1; i < ts.length; i++) expect(ts[i]).toBeGreaterThan(ts[i - 1]);
  });

  it('AC-02: a gradually reversing wind moves the kite over time, with no teleport or heading snap', () => {
    const wind = steady(16);
    const sim = new KiteSim({ profile: patang, wind, line: { length: 30 }, assist: 'expert' });
    sim.launch();
    fly(sim, 15);
    let maxStep = 0;
    let maxTurn = 0;
    for (let i = 0; i < 20 / DT; i++) {
      wind.cfg.dirDeg = Math.min(180, (i * DT * 180) / 20);
      const p = { ...sim.p };
      const psi = sim.psi;
      sim.step({ steer: 0, reel: 0 });
      maxStep = Math.max(maxStep, len(sub(sim.p, p)));
      let d = Math.abs(sim.psi - psi);
      if (d > Math.PI) d = 2 * Math.PI - d;
      maxTurn = Math.max(maxTurn, d);
    }
    expect(maxStep).toBeLessThan(45 * DT * 1.01); // never faster than the speed limit
    expect(maxTurn).toBeLessThan(0.2);
  });

  it('AC-03: in calm air with no input the kite comes down under gravity', () => {
    const sim = new KiteSim({ profile: patang, wind: steady(16), line: { length: 30 }, assist: 'expert' });
    sim.launch();
    fly(sim, 20);
    const high = sim.altitude;
    sim.cfg.wind.cfg.speedKmh = 1;
    fly(sim, 20);
    expect(high).toBeGreaterThan(10);
    expect(['landed', 'crashed']).toContain(sim.phase);
    expect(sim.altitude).toBeLessThan(1);
  });

  it('AC-04: pulling in while the kite pulls away raises tension (within limits) and shortens the line', () => {
    const sim = new KiteSim({ profile: patang, wind: steady(16), line: { length: 30 }, assist: 'expert' });
    sim.launch();
    fly(sim, 20);
    const L0 = sim.line.length;
    let base = 0;
    for (let i = 0; i < 120; i++) {
      sim.step({ steer: 0, reel: 0 });
      base += sim.line.tension / 120;
    }
    let pulled = 0;
    for (let i = 0; i < 120; i++) {
      sim.step({ steer: 0, reel: -1 });
      pulled = Math.max(pulled, sim.line.tension);
    }
    expect(sim.line.length).toBeLessThan(L0 - 2);
    expect(pulled).toBeGreaterThan(base * 1.3);
    expect(pulled).toBeLessThan(sim.breakLoad);
    expect(sim.line.state()).toBe('reeling');
  });

  it('AC-05: letting line out makes it slack and curved, and it never pushes the kite', () => {
    const sim = new KiteSim({ profile: patang, wind: steady(16), line: { length: 30 }, assist: 'expert' });
    sim.launch();
    fly(sim, 20);
    let minT = Infinity;
    for (let i = 0; i < 240; i++) {
      sim.step({ steer: 0, reel: 1 });
      minT = Math.min(minT, sim.line.tension);
    }
    expect(minT).toBe(0);
    for (let i = 0; i < 30; i++) sim.step({ steer: 0, reel: 1 });
    expect(sim.line.tension).toBe(0);
    expect(sim.line.sag()).toBeGreaterThan(0.5);
    // Force is exactly zero while the kite is inside the paid-out length.
    const f = sim.line.force(sim.p, sim.v, 0.1, 50);
    expect(len(f)).toBe(0);
  });

  it('AC-06: overload breaks the line exactly once; the kite then flies free', () => {
    const sim = new KiteSim({ profile: patang, wind: steady(24), line: { length: 30 }, assist: 'expert', lineStrength: 0.15 });
    sim.launch();
    fly(sim, 12, { steer: 0, reel: -1 });
    const snaps = sim.events.filter((e) => e.type === 'snap');
    expect(snaps.length).toBe(1);
    expect(sim.line.broken).toBe(true);
    const p = { ...sim.p };
    fly(sim, 1);
    expect(sim.line.tension).toBe(0);
    if (sim.phase === 'free') expect(len(sub(sim.p, p))).toBeGreaterThan(0.1);
    expect(sim.events.filter((e) => e.type === 'snap').length).toBe(1);
  });

  it('AC-07: kite profiles change mass, area and how it flies', () => {
    const run = (id: string) => {
      const sim = new KiteSim({ profile: profileById(id), wind: steady(18), line: { length: 30 }, assist: 'expert' });
      sim.launch();
      fly(sim, 20);
      return { T: sim.line.tension, e: sim.elevation };
    };
    const a = run('patang');
    const b = run('box');
    const c = run('delta');
    expect(b.T).toBeGreaterThan(a.T * 1.5); // a big heavy box pulls much harder
    expect(new Set([a.e.toFixed(0), b.e.toFixed(0), c.e.toFixed(0)]).size).toBeGreaterThan(1);
    // Every profile is a different set of numbers, not a different controller.
    expect(new Set(PROFILES.map((p) => `${p.mass}:${p.area}:${p.clK}`)).size).toBe(PROFILES.length);
  });

  it('steering turns the kite across the wind window; it needs airflow to turn', () => {
    const sim = new KiteSim({ profile: profileById('stunt'), wind: steady(16), line: { length: 30 }, assist: 'expert' });
    sim.launch();
    fly(sim, 15);
    const x0 = sim.p.x;
    fly(sim, 1, { steer: 1, reel: 0 });
    expect(sim.psi).toBeGreaterThan(0.3);
    fly(sim, 1);
    expect(sim.p.x).toBeGreaterThan(x0 + 1);
    // Held on the ground in still air, steering does nothing.
    const still = new KiteSim({ profile: patang, wind: steady(0), assist: 'expert' });
    still.launch();
    fly(still, 3);
    const psi = still.psi;
    fly(still, 1, { steer: 1, reel: 0 });
    expect(Math.abs(still.psi - psi)).toBeLessThan(0.01);
  });

  it('is frame-rate independent: 30 fps and 144 fps give the same flight', () => {
    const run = (fps: number) => {
      const sim = new KiteSim({ profile: patang, wind: new WindField(defaultWind({ seed: 4 })), line: { length: 25 }, seed: 9 });
      sim.launch();
      for (let i = 0; i < fps * 10; i++) sim.advance(1 / fps, { steer: Math.sin(i / fps), reel: 0 });
      return sim;
    };
    const a = run(30);
    const b = run(144);
    expect(Math.abs(a.t - b.t)).toBeLessThan(DT * 1.5);
    expect(len(sub(a.p, b.p))).toBeLessThan(0.5);
  });

  it('beginner slip clutch prevents a snap that expert mode allows', () => {
    const go = (assist: 'beginner' | 'expert') => {
      const sim = new KiteSim({ profile: profileById('delta'), wind: steady(30), line: { length: 25 }, assist, lineStrength: 0.6 });
      sim.launch();
      fly(sim, 6, { steer: 0, reel: -1 });
      return sim.line.broken;
    };
    expect(go('beginner')).toBe(false);
    expect(go('expert')).toBe(true);
  });
});

describe('wind field (BRD §6.5–6.6)', () => {
  it('gusts are smooth, bounded and repeatable for the same seed', () => {
    const a = new WindField(defaultWind({ seed: 3, gust: 0.8 }));
    const b = new WindField(defaultWind({ seed: 3, gust: 0.8 }));
    const p = { x: 0, y: 20, z: 20 };
    let prev = a.probe(p, 0).kmh;
    for (let t = 0; t < 60; t += 0.05) {
      const s = a.probe(p, t).kmh;
      expect(s).toBe(b.probe(p, t).kmh);
      expect(Math.abs(s - prev)).toBeLessThan(3);
      expect(s).toBeLessThan(15 * 2.2);
      prev = s;
    }
  });
  it('wind gets stronger with height', () => {
    const w = steady(15);
    expect(w.probe({ x: 0, y: 30, z: 20 }, 0).kmh).toBeGreaterThan(w.probe({ x: 0, y: 3, z: 20 }, 0).kmh);
  });
  it('scripted gusts and lulls happen when scheduled', () => {
    const w = steady(15, { events: [{ at: 10, dur: 4, speedMul: 0.3 }] });
    const p = { x: 0, y: 10, z: 20 };
    expect(w.probe(p, 12).kmh).toBeLessThan(w.probe(p, 5).kmh * 0.5);
    expect(w.probe(p, 12).gust).toBeLessThan(0);
  });
  it('the air behind a building is slower and rougher', () => {
    const w = steady(18);
    w.obstacles = [{ kind: 'building', id: 'b', min: { x: -10, y: 0, z: 20 }, max: { x: 10, y: 15, z: 30 }, confidence: 1 }];
    const open = w.probe({ x: 40, y: 8, z: 45 }, 0);
    const lee = w.probe({ x: 0, y: 8, z: 45 }, 0);
    expect(lee.kmh).toBeLessThan(open.kmh * 0.7);
    expect(lee.shadow).toBeGreaterThan(0.2);
    expect(lee.turb).toBeGreaterThan(open.turb);
  });
});

describe('obstacles (BRD §11, AC-08, AC-09)', () => {
  const building: Obstacle = { kind: 'building', id: 'block', min: { x: 10, y: 0, z: 0 }, max: { x: 40, y: 45, z: 40 }, confidence: 1 };
  it('AC-08: flying into a building is detected and the kite never ends up inside it', () => {
    const sim = new KiteSim({ profile: patang, wind: steady(16), line: { length: 30 }, assist: 'expert', obstacles: [building] });
    sim.launch();
    fly(sim, 12);
    let worst = 0;
    for (let i = 0; i < 10 / DT; i++) {
      sim.step({ steer: 0.8, reel: 0 });
      const c = contactWith(sim.p, 0.0, building);
      if (c) worst = Math.max(worst, c.depth);
    }
    expect(sim.events.some((e) => e.type === 'collision')).toBe(true);
    expect(worst).toBeLessThan(0.05);
  });

  it('AC-09: brushing a tree canopy disturbs the kite or tangles it; tugs free it', () => {
    const tree: Obstacle = { kind: 'tree', id: 'oak', trunk: { x: 13, z: 19, r: 0.8, h: 18 }, canopy: { c: { x: 13, y: 22, z: 19 }, r: 4 }, confidence: 1 };
    const sim = new KiteSim({ profile: patang, wind: steady(16), line: { length: 30 }, assist: 'expert', obstacles: [tree] });
    sim.launch();
    fly(sim, 12);
    expect(sim.events.some((e) => e.type === 'canopy')).toBe(false); // launched clear of it
    for (let i = 0; i < 6 / DT && sim.phase === 'flying'; i++) sim.step({ steer: 0.8, reel: 0 });
    expect(sim.events.some((e) => e.type === 'canopy')).toBe(true);
    if (sim.phase === 'entangled') {
      // Pull firm, then let go slack, a few times.
      for (let k = 0; k < 8 && sim.phase === 'entangled'; k++) {
        for (let i = 0; i < 90 && sim.phase === 'entangled'; i++) sim.step({ steer: 0, reel: sim.line.tension / sim.breakLoad > 0.35 ? 0 : -1 });
        for (let i = 0; i < 90 && sim.phase === 'entangled'; i++) sim.step({ steer: 0, reel: 1 });
      }
      expect(sim.events.some((e) => e.type === 'freed') || sim.line.broken).toBe(true);
    }
  });

  it('AC-09: a kite that ploughs into the branches gets stuck; pull-then-slack tugs free it', () => {
    const tree: Obstacle = { kind: 'tree', id: 'oak', trunk: { x: 13, z: 19, r: 0.8, h: 18 }, canopy: { c: { x: 13, y: 22, z: 19 }, r: 4 }, confidence: 1 };
    const sim = new KiteSim({ profile: patang, wind: steady(16), line: { length: 30 }, assist: 'expert', obstacles: [tree], seed: 2 });
    sim.launch();
    fly(sim, 10);
    // Throw it hard into the canopy from the side.
    sim.p = { x: 8.6, y: 22, z: 19 };
    sim.v = { x: 9, y: 0, z: 0 };
    for (let i = 0; i < 120 && sim.phase === 'flying'; i++) sim.step({ steer: 0, reel: 0 });
    expect(sim.phase).toBe('entangled');
    expect(sim.events.some((e) => e.type === 'entangled')).toBe(true);
    // Just holding still doesn't free it.
    fly(sim, 3);
    expect(sim.phase).toBe('entangled');
    let tugs = 0;
    while (sim.phase === 'entangled' && tugs < 10) {
      tugs++;
      for (let i = 0; i < 240 && sim.line.tension / sim.breakLoad < 0.35 && !sim.line.broken; i++) sim.step({ steer: 0, reel: -1 });
      for (let i = 0; i < 120 && sim.phase === 'entangled'; i++) sim.step({ steer: 0, reel: 1 });
    }
    expect(sim.line.broken).toBe(false);
    expect(sim.phase).toBe('flying');
    expect(tugs).toBeGreaterThanOrEqual(3);
    expect(sim.events.some((e) => e.type === 'freed')).toBe(true);
  });
});
