import { describe, expect, it } from 'vitest';
import { CODE_LENGTH, isValidCode, makeCode, normaliseCode } from '../src/net/room';
import { isNetMsg } from '../src/net/protocol';
import { duelTick, newFighter } from '../src/game/duel';

describe('friend battle rooms', () => {
  it('makes valid, unambiguous room codes', () => {
    for (let i = 0; i < 200; i++) {
      const c = makeCode();
      expect(c).toHaveLength(CODE_LENGTH);
      expect(isValidCode(c)).toBe(true);
      expect(c).not.toMatch(/[01OIL]/);
    }
  });
  it('normalises typed codes', () => {
    expect(normaliseCode(' ab-cd e ')).toBe('ABCDE');
    expect(normaliseCode('k7smprxyz')).toBe('K7SMP');
    expect(isValidCode(normaliseCode('abc'))).toBe(false);
  });
  it('rejects junk messages', () => {
    expect(isNetMsg({ t: 'cut' })).toBe(true);
    expect(isNetMsg(null)).toBe(false);
    expect(isNetMsg('cut')).toBe(false);
    expect(isNetMsg({ x: 1 })).toBe(false);
  });
  it('host duel state maps onto the guest symmetrically', () => {
    // Host = a, guest = b. The guest's CUT arrives as bCut on the host.
    const a = newFighter(0.5);
    const b = newFighter(0.5);
    b.opening = 1; // the guest dodged a strike
    const r = duelTick(a, b, { crossing: true, aSpeed: 0.2, bSpeed: 0.2, aCut: false, bCut: true }, 1 / 60);
    expect(r.bCutLanded).toBe(true);
    expect(a.hp).toBeLessThan(b.hp);
  });
});
