/** Tiny synthesised sound effects (no audio files to download). */
let ctx: AudioContext | null = null;
let enabled = true;
let musicOn = false;
let musicTimer: number | null = null;

export function setSound(on: boolean) {
  enabled = on;
}

function ac(): AudioContext | null {
  if (!enabled && !musicOn) return null;
  if (!ctx) {
    const C = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!C) return null;
    ctx = new C();
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

function tone(freq: number, dur: number, type: OscillatorType = 'sine', vol = 0.15, slide = 0, delay = 0) {
  const a = ac();
  if (!a) return;
  const t0 = a.currentTime + delay;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t0 + dur);
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(a.destination);
  o.start(t0);
  o.stop(t0 + dur + 0.02);
}

export const sfx = {
  coin: () => enabled && (tone(988, 0.08, 'square', 0.07), tone(1319, 0.14, 'square', 0.07, 0, 0.06)),
  star: () => enabled && [784, 988, 1175, 1568].forEach((f, i) => tone(f, 0.12, 'triangle', 0.09, 0, i * 0.05)),
  jump: () => enabled && tone(420, 0.16, 'sine', 0.08, 380),
  power: () => enabled && tone(300, 0.3, 'sawtooth', 0.06, 900),
  crash: () => enabled && tone(220, 0.35, 'sawtooth', 0.08, -160),
  saw: () => enabled && tone(1800 + Math.random() * 400, 0.03, 'square', 0.025),
  cut: () => enabled && (tone(1200, 0.08, 'square', 0.1, -900), tone(160, 0.4, 'triangle', 0.12, -80, 0.05)),
  win: () => enabled && [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.25, 'triangle', 0.1, 0, i * 0.12)),
  lose: () => enabled && [392, 330, 262].forEach((f, i) => tone(f, 0.3, 'triangle', 0.1, 0, i * 0.16)),
  click: () => enabled && tone(660, 0.05, 'triangle', 0.06),
  /** A wild kite appeared: a whistle swoop and a wind-chime run; rarer kites get a longer, sparklier run. */
  spawn: (rarity: number) => {
    if (!enabled) return;
    tone(520, 0.22, 'sine', 0.08, 700);
    const run = [1047, 1319, 1568, 2093, 2637, 3136];
    const n = 3 + Math.min(3, rarity);
    for (let i = 0; i < n; i++) tone(run[i], 0.35, 'triangle', 0.07, 0, 0.18 + i * 0.07);
    if (rarity >= 3) [784, 988, 1175].forEach((f, i) => tone(f, 0.6, 'sine', 0.05, 0, 0.7 + i * 0.04));
  },
  /** A kite you could see was caught by someone else. */
  gone: () => enabled && (tone(880, 0.12, 'triangle', 0.06), tone(587, 0.3, 'triangle', 0.06, -120, 0.1)),
};

/** Vibration patterns. */
export const RUMBLE = {
  /** A wild kite appeared nearby: flutter, flutter, long. Rarer = more flutters. */
  spawn: (rarity: number) => [...Array.from({ length: 2 + Math.min(3, rarity) }, () => [70, 50]).flat(), 260],
};

/** Gentle pentatonic loop for background music. */
export function setMusic(on: boolean) {
  musicOn = on;
  if (musicTimer) {
    clearInterval(musicTimer);
    musicTimer = null;
  }
  if (!on) return;
  const notes = [392, 440, 523, 587, 659, 784];
  let i = 0;
  musicTimer = window.setInterval(() => {
    if (!musicOn || document.hidden) return;
    const f = notes[(i * 7 + (i >> 2)) % notes.length];
    tone(f, 0.5, 'sine', 0.035);
    if (i % 4 === 0) tone(f / 2, 0.9, 'triangle', 0.03);
    i++;
  }, 380);
}

export function buzz(pattern: number | number[], allowed: boolean) {
  if (allowed && 'vibrate' in navigator) navigator.vibrate(pattern);
}
