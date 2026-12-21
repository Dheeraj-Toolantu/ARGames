import { describe, expect, it } from 'vitest';
import { gameMapStyle } from '../src/map/mapstyle';

describe('game map style', () => {
  it('recolours layers by their OpenMapTiles source layer and survives unsupported ones', () => {
    const layers = [
      { id: 'background', type: 'background' },
      { id: 'water', type: 'fill', 'source-layer': 'water' },
      { id: 'park', type: 'fill', 'source-layer': 'park' },
      { id: 'road_primary', type: 'line', 'source-layer': 'transportation' },
      { id: 'road_minor_casing', type: 'line', 'source-layer': 'transportation' },
      { id: 'rail', type: 'line', 'source-layer': 'transportation' },
      { id: 'building-3d', type: 'fill-extrusion', 'source-layer': 'building' },
      { id: 'place_label', type: 'symbol', 'source-layer': 'place' },
    ];
    const calls: string[] = [];
    let sky = false;
    const map = {
      getStyle: () => ({ layers }),
      setPaintProperty: (id: string, prop: string, v: unknown) => {
        if (prop === 'fill-outline-color') throw new Error('unsupported');
        calls.push(`${id}.${prop}=${v}`);
      },
      setSky: () => (sky = true),
    };
    gameMapStyle(map as never, { sky: true });
    expect(calls).toContain('background.background-color=#bfe3a8');
    expect(calls).toContain('water.fill-color=#4fc3f7');
    expect(calls).toContain('park.fill-color=#8fd47e');
    expect(calls).toContain('road_primary.line-color=#ffe7a3');
    expect(calls).toContain('road_minor_casing.line-color=#d5be86');
    expect(calls.some((c) => c.startsWith('rail.'))).toBe(false);
    expect(calls.some((c) => c.startsWith('place_label.'))).toBe(false);
    expect(calls).toContain('building-3d.fill-extrusion-color=#d8c6f2');
    expect(sky).toBe(true);
  });
});
