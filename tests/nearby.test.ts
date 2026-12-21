import { describe, expect, it } from 'vitest';
import { Nearby, cellsFor, cleanMsg, cleanProfile, fuzz, mergeNearby, type NearbyMsg, type NearbyProfile, type NearbyTransport } from '../src/net/nearby';

/** In-memory stand-in for Supabase Realtime presence + broadcast. */
function memoryHub() {
  const channels = new Map<string, Map<string, { me: NearbyProfile; on: { presence: (l: NearbyProfile[]) => void; message: (m: NearbyMsg) => void } }>>();
  const sync = (ch: string) => {
    const m = channels.get(ch)!;
    const list = [...m.values()].map((x) => x.me);
    for (const x of m.values()) x.on.presence(list);
  };
  return (id: string): NearbyTransport => ({
    join(ch, me, on) {
      if (!channels.has(ch)) channels.set(ch, new Map());
      channels.get(ch)!.set(id, { me, on });
      sync(ch);
      return {
        update: (next) => {
          channels.get(ch)!.get(id)!.me = next;
          sync(ch);
        },
        send: (msg) => {
          for (const [other, x] of channels.get(ch)!) if (other !== id) x.on.message(msg);
        },
        leave: () => {
          channels.get(ch)!.delete(id);
          sync(ch);
        },
      };
    },
    close() {},
  });
}

const profile = (name: string) => () => ({ name, avatar: '🦁', rank: 3, kite: 'Rainbow Patang' });

describe('nearby players', () => {
  it('snaps shared positions to a ~220 m grid', () => {
    const f = fuzz(19.07603, 72.87765);
    expect(f).toEqual({ lat: 19.076, lng: 72.878 });
    // Two spots 60 m apart usually share the same snapped point.
    expect(fuzz(19.0761, 72.8771)).toEqual(fuzz(19.07651, 72.8771));
  });

  it('puts players within ~1 km into a shared cell', () => {
    for (let i = 0; i < 200; i++) {
      const lat = 18 + Math.random() * 3;
      const lng = 72 + Math.random() * 3;
      const a = cellsFor(lat, lng);
      expect(a).toHaveLength(4);
      expect(new Set(a).size).toBe(4);
      const ang = Math.random() * Math.PI * 2;
      const b = cellsFor(lat + Math.sin(ang) * 0.009, lng + Math.cos(ang) * 0.009);
      expect(a.some((c) => b.includes(c))).toBe(true);
    }
  });

  it('cleans what other phones send, and re-snaps precise positions', () => {
    expect(cleanProfile(null)).toBeNull();
    expect(cleanProfile({ id: 'x', lat: 200, lng: 0 })).toBeNull();
    const p = cleanProfile({ id: 'abc', name: '  A very long player name here  ', avatar: '🐯', rank: 500, kite: 1, lat: 19.07612345, lng: 72.87711111, at: 5 })!;
    expect(p.name).toHaveLength(16);
    expect(p.rank).toBe(99);
    expect(p.kite).toBe('Kite');
    expect(p.lat).toBe(19.076);
    expect(cleanMsg({ t: 'challenge', to: 'a', from: { id: 'b', lat: 1, lng: 1 }, code: 'bad code' })).toBeNull();
    expect(cleanMsg({ t: 'challenge', to: 'a', from: { id: 'b', lat: 1, lng: 1 }, code: 'ab3de' })?.t).toBe('challenge');
    expect(cleanMsg({ t: 'hack' })).toBeNull();
  });

  it('merges cells, drops self, stale and far players, and sorts by distance', () => {
    const now = 1_000_000;
    const base = { name: 'P', avatar: '🙂', rank: 1, kite: 'K', at: now };
    const near = { ...base, id: 'near', lat: 19.078, lng: 72.878 };
    const list = mergeNearby(
      [
        [near, { ...base, id: 'me', lat: 19.076, lng: 72.878 }, { ...base, id: 'old', lat: 19.076, lng: 72.878, at: now - 10 * 60_000 }],
        [{ ...near, at: now - 5 }, { ...base, id: 'far', lat: 19.2, lng: 72.878 }, { ...base, id: 'mid', lat: 19.086, lng: 72.878 }],
      ],
      'me',
      { lat: 19.076, lng: 72.878 },
      now,
    );
    expect(list.map((p) => p.id)).toEqual(['near', 'mid']);
    expect(list[0].distM).toBe(200);
  });

  it('two players near each other see each other and can exchange a challenge', () => {
    const hub = memoryHub();
    const a = new Nearby('aaa', hub('aaa'), profile('Asha'));
    const b = new Nearby('bbb', hub('bbb'), profile('Ravi'));
    const got: NearbyMsg[] = [];
    b.onMessage = (m) => got.push(m);
    a.setPosition({ lat: 19.0761, lng: 72.8777 });
    b.setPosition({ lat: 19.0802, lng: 72.8801 });
    expect(a.players.map((p) => p.name)).toEqual(['Ravi']);
    expect(b.players.map((p) => p.name)).toEqual(['Asha']);
    expect(b.players[0].lat).toBe(19.076); // only the snapped position is shared
    a.send({ t: 'challenge', to: 'bbb', from: { ...b.players[0], id: 'aaa' }, code: 'ABCDE' });
    expect(got.filter((m) => m.t === 'challenge')).toHaveLength(1); // sent on every shared cell, delivered once
    // Going quiet (e.g. driving) removes you for everyone.
    a.setPosition(null);
    expect(b.players).toHaveLength(0);
    a.stop();
    b.stop();
  });
});
