import type maplibregl from 'maplibre-gl';

/**
 * Game look for the OpenStreetMap vector tiles: lush greens, bright water,
 * warm roads, soft pastel 3D buildings, and a sky with horizon haze when the
 * map is tilted. Layers are matched by their OpenMapTiles source layer, so
 * this works with the OpenFreeMap style even if its layer ids change; any
 * property a layer does not support is skipped.
 */
const PAL = {
  land: '#bfe3a8',
  residential: '#cfe9bd',
  park: '#8fd47e',
  wood: '#74c26a',
  sand: '#f1e2b0',
  water: '#4fc3f7',
  waterLine: '#2ea8e6',
  road: '#fff8e1',
  roadMajor: '#ffe7a3',
  casing: '#d5be86',
  building: '#e9ddf7',
  building3d: '#d8c6f2',
};

function set(map: maplibregl.Map, id: string, prop: string, value: unknown) {
  try {
    map.setPaintProperty(id, prop, value);
  } catch {
    /* property not supported by this layer */
  }
}

export function gameMapStyle(map: maplibregl.Map, opts: { sky?: boolean } = {}) {
  const style = map.getStyle();
  if (!style?.layers) return;
  for (const l of style.layers) {
    const src = (l as { 'source-layer'?: string })['source-layer'] ?? '';
    const id = l.id;
    if (l.type === 'background') set(map, id, 'background-color', PAL.land);
    else if (l.type === 'raster') {
      // Fallback raster tiles: a little brighter and more saturated.
      set(map, id, 'raster-saturation', 0.25);
      set(map, id, 'raster-contrast', 0.08);
      set(map, id, 'raster-brightness-min', 0.06);
    } else if (src === 'water' && l.type === 'fill') {
      set(map, id, 'fill-color', PAL.water);
      set(map, id, 'fill-outline-color', PAL.waterLine);
    } else if (src === 'waterway' && l.type === 'line') set(map, id, 'line-color', PAL.waterLine);
    else if ((src === 'park' || /park|grass|pitch|garden/.test(id)) && l.type === 'fill') set(map, id, 'fill-color', PAL.park);
    else if (src === 'landcover' && l.type === 'fill') set(map, id, 'fill-color', /wood|forest/.test(id) ? PAL.wood : /sand|beach/.test(id) ? PAL.sand : PAL.park);
    else if (src === 'landuse' && l.type === 'fill') set(map, id, 'fill-color', /residential|suburb|neighbourhood/.test(id) ? PAL.residential : PAL.land);
    else if (src === 'transportation' && l.type === 'line' && !/rail|ferry|aerialway|path|track|pier/.test(id))
      set(map, id, 'line-color', /casing|outline/.test(id) ? PAL.casing : /motorway|trunk|primary|secondary/.test(id) ? PAL.roadMajor : PAL.road);
    else if (src === 'building' && l.type === 'fill') set(map, id, 'fill-color', PAL.building);
    else if (src === 'building' && l.type === 'fill-extrusion') {
      set(map, id, 'fill-extrusion-color', PAL.building3d);
      set(map, id, 'fill-extrusion-opacity', 0.9);
    }
  }
  if (opts.sky) {
    try {
      (map as unknown as { setSky: (s: Record<string, unknown>) => void }).setSky({
        'sky-color': '#3d8df5',
        'horizon-color': '#cfe9ff',
        'fog-color': '#e6f4ff',
        'sky-horizon-blend': 0.6,
        'horizon-fog-blend': 0.6,
        'fog-ground-blend': 0.35,
        'atmosphere-blend': 0.6,
      });
    } catch {
      /* older renderer */
    }
  }
}
