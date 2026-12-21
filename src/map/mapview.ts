import maplibregl, { type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Zone } from './zones';
import { gameMapStyle } from './mapstyle';

/**
 * Free map stack: MapLibre GL JS (open source renderer) + OpenStreetMap data.
 * Vector tiles come from OpenFreeMap (no API key). If that fails we fall back
 * to the standard OSM raster tiles. Attribution is always shown (BRD 8.2).
 */
const VECTOR_STYLE = 'https://tiles.openfreemap.org/styles/liberty';

const RASTER_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      maxzoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors',
    },
  },
  layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
};

function circle(lat: number, lng: number, radiusM: number, steps = 48): [number, number][] {
  const pts: [number, number][] = [];
  const dLat = radiusM / 111320;
  const dLng = radiusM / (111320 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push([lng + Math.cos(a) * dLng, lat + Math.sin(a) * dLat]);
  }
  return pts;
}

export interface MapHandle {
  setZones(zones: Zone[], done: Set<string>): void;
  setPlayer(lat: number, lng: number, accuracy: number): void;
  flyTo(lat: number, lng: number, zoom?: number): void;
  fitZones(zones: Zone[], extra?: { lat: number; lng: number }): void;
  onZoneClick(cb: (z: Zone) => void): void;
  destroy(): void;
}

export function createMap(container: HTMLElement, center: { lat: number; lng: number }, zoom = 12): MapHandle {
  let fellBack = false;
  const map = new maplibregl.Map({
    container,
    style: VECTOR_STYLE,
    center: [center.lng, center.lat],
    zoom,
    attributionControl: { compact: true },
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.on('error', (e) => {
    const msg = String((e as { error?: Error }).error?.message ?? '');
    if (!fellBack && !map.isStyleLoaded() && /style|fetch|Failed|NetworkError/i.test(msg)) {
      fellBack = true;
      map.setStyle(RASTER_STYLE);
    }
  });

  let markers: maplibregl.Marker[] = [];
  let playerMarker: maplibregl.Marker | null = null;
  let zoneCb: (z: Zone) => void = () => {};
  let pending: (() => void)[] = [];
  const whenReady = (fn: () => void) => (map.isStyleLoaded() ? fn() : pending.push(fn));
  map.on('style.load', () => {
    gameMapStyle(map);
    const p = pending;
    pending = [];
    p.forEach((f) => f());
    if (lastZones) handle.setZones(lastZones.zones, lastZones.done);
    if (lastPlayer) handle.setPlayer(lastPlayer.lat, lastPlayer.lng, lastPlayer.acc);
  });
  let lastZones: { zones: Zone[]; done: Set<string> } | null = null;
  let lastPlayer: { lat: number; lng: number; acc: number } | null = null;

  function setGeo(id: string, data: GeoJSON.FeatureCollection, paint: maplibregl.FillLayerSpecification['paint'], line?: string) {
    const src = map.getSource(id) as maplibregl.GeoJSONSource | undefined;
    if (src) {
      src.setData(data);
      return;
    }
    map.addSource(id, { type: 'geojson', data });
    map.addLayer({ id: id + '-fill', type: 'fill', source: id, paint });
    if (line) map.addLayer({ id: id + '-line', type: 'line', source: id, paint: { 'line-color': line, 'line-width': 2 } });
  }

  const handle: MapHandle = {
    setZones(zones, done) {
      lastZones = { zones, done };
      markers.forEach((m) => m.remove());
      markers = zones.map((zn) => {
        const el = document.createElement('button');
        el.className = 'zone-pin' + (done.has(zn.id) ? ' done' : '');
        el.title = zn.name;
        el.innerHTML = `<span>${done.has(zn.id) ? '✓' : '🪁'}</span>`;
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          zoneCb(zn);
        });
        return new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([zn.lng, zn.lat]).addTo(map);
      });
      whenReady(() =>
        setGeo(
          'zones',
          {
            type: 'FeatureCollection',
            features: zones.map((zn) => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [circle(zn.lat, zn.lng, zn.radius)] } })),
          },
          { 'fill-color': '#7b2ff7', 'fill-opacity': 0.18 },
          '#7b2ff7',
        ),
      );
    },
    setPlayer(lat, lng, acc) {
      lastPlayer = { lat, lng, acc };
      if (!playerMarker) {
        const el = document.createElement('div');
        el.className = 'player-dot';
        playerMarker = new maplibregl.Marker({ element: el }).setLngLat([lng, lat]).addTo(map);
      } else playerMarker.setLngLat([lng, lat]);
      whenReady(() =>
        setGeo(
          'accuracy',
          { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [circle(lat, lng, Math.max(10, acc))] } }] },
          { 'fill-color': '#2f80ff', 'fill-opacity': 0.15 },
          '#2f80ff',
        ),
      );
    },
    flyTo(lat, lng, z = 13) {
      map.flyTo({ center: [lng, lat], zoom: z, speed: 1.6 });
    },
    fitZones(zones, extra) {
      const pts = zones.map((zn) => [zn.lng, zn.lat] as [number, number]);
      if (extra) pts.push([extra.lng, extra.lat]);
      if (!pts.length) return;
      const b = new maplibregl.LngLatBounds(pts[0], pts[0]);
      pts.forEach((p) => b.extend(p));
      map.fitBounds(b, { padding: 50, maxZoom: 15, duration: 800 });
    },
    onZoneClick(cb) {
      zoneCb = cb;
    },
    destroy() {
      map.remove();
    },
  };
  return handle;
}
