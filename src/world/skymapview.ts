import maplibregl, { type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { LatLng, Place, WildKite } from './spawns';
import { gameMapStyle } from '../map/mapstyle';

/**
 * The Sky Map: a tilted, player-following MapLibre map (free OpenStreetMap
 * data via OpenFreeMap tiles; falls back to OSM raster tiles).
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

function circle(p: LatLng, radiusM: number, steps = 48): [number, number][] {
  const pts: [number, number][] = [];
  const dLat = radiusM / 111320;
  const dLng = radiusM / (111320 * Math.cos((p.lat * Math.PI) / 180));
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push([p.lng + Math.cos(a) * dLng, p.lat + Math.sin(a) * dLat]);
  }
  return pts;
}

export class SkyMapView {
  private map: maplibregl.Map;
  private player: maplibregl.Marker;
  private wild = new Map<string, maplibregl.Marker>();
  private places = new Map<string, { m: maplibregl.Marker; state: string }>();
  private others = new Map<string, { m: maplibregl.Marker; key: string }>();
  private follow = true;
  private fellBack = false;
  private rangeM: number;
  private lastPos: LatLng;
  onWildClick: (w: WildKite) => void = () => {};
  onPlaceClick: (p: Place) => void = () => {};
  onFollowChange: (f: boolean) => void = () => {};

  constructor(container: HTMLElement, start: LatLng, avatar: string, rangeM: number, private kiteIcon: (speciesId: string) => string) {
    this.rangeM = rangeM;
    this.lastPos = start;
    this.map = new maplibregl.Map({
      container,
      style: VECTOR_STYLE,
      center: [start.lng, start.lat],
      zoom: 17,
      pitch: 55,
      maxPitch: 72,
      attributionControl: { compact: true },
    });
    this.map.on('error', (e) => {
      const msg = String((e as { error?: Error }).error?.message ?? '');
      if (!this.fellBack && !this.map.isStyleLoaded() && /style|fetch|Failed|NetworkError/i.test(msg)) {
        this.fellBack = true;
        this.map.setStyle(RASTER_STYLE);
      }
    });
    this.map.on('style.load', () => {
      gameMapStyle(this.map, { sky: true });
      this.drawRange();
    });
    // Dragging the map stops auto-follow until the player recentres.
    this.map.on('dragstart', () => this.setFollow(false));

    const el = document.createElement('div');
    el.className = 'sm-player';
    el.innerHTML = `<div class="sm-avatar">${avatar}</div><div class="sm-shadow"></div>`;
    this.player = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([start.lng, start.lat]).addTo(this.map);
  }

  setFollow(f: boolean) {
    if (this.follow === f) return;
    this.follow = f;
    this.onFollowChange(f);
    if (f) this.map.easeTo({ center: [this.lastPos.lng, this.lastPos.lat], zoom: Math.max(16, this.map.getZoom()), duration: 600 });
  }

  setPlayer(p: LatLng) {
    this.lastPos = p;
    this.player.setLngLat([p.lng, p.lat]);
    if (this.follow) this.map.easeTo({ center: [p.lng, p.lat], duration: 400 });
    this.drawRange();
  }

  private drawRange() {
    if (!this.map.isStyleLoaded()) return;
    const data: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [circle(this.lastPos, this.rangeM)] } }],
    };
    const src = this.map.getSource('range') as maplibregl.GeoJSONSource | undefined;
    if (src) {
      src.setData(data);
      return;
    }
    this.map.addSource('range', { type: 'geojson', data });
    this.map.addLayer({ id: 'range-fill', type: 'fill', source: 'range', paint: { 'fill-color': '#7b2ff7', 'fill-opacity': 0.08 } });
    this.map.addLayer({ id: 'range-line', type: 'line', source: 'range', paint: { 'line-color': '#7b2ff7', 'line-width': 2, 'line-opacity': 0.6, 'line-dasharray': [2, 2] } });
  }

  setWild(list: WildKite[]) {
    const keep = new Set(list.map((w) => w.id));
    for (const [id, m] of this.wild) {
      if (!keep.has(id)) {
        m.remove();
        this.wild.delete(id);
      }
    }
    for (const w of list) {
      if (this.wild.has(w.id)) continue;
      const el = document.createElement('button');
      el.className = `sm-wild r-${w.species.rarity}`;
      el.setAttribute('aria-label', `Wild ${w.species.name}`);
      el.dataset.wild = w.id;
      el.innerHTML = `<img src="${this.kiteIcon(w.species.id)}" alt="" />`;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        this.onWildClick(w);
      });
      this.wild.set(w.id, new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([w.lng, w.lat]).addTo(this.map));
    }
  }

  setPlaces(list: Place[], stateOf: (p: Place) => string) {
    const keep = new Set(list.map((p) => p.id));
    for (const [id, v] of this.places) {
      if (!keep.has(id)) {
        v.m.remove();
        this.places.delete(id);
      }
    }
    for (const p of list) {
      const state = stateOf(p);
      const cur = this.places.get(p.id);
      if (cur && cur.state === state) continue;
      cur?.m.remove();
      const el = document.createElement('button');
      el.className = `sm-place ${p.kind} ${state}`;
      el.dataset.place = p.id;
      el.setAttribute('aria-label', p.name);
      el.innerHTML = p.kind === 'arena' ? '<span>🏟️</span>' : '<span>🎐</span>';
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        this.onPlaceClick(p);
      });
      const m = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(this.map);
      this.places.set(p.id, { m, state });
    }
  }

  /** Other players nearby (positions are already rough). */
  setPlayers(list: { id: string; name: string; avatar: string; lat: number; lng: number }[], onClick: (id: string) => void) {
    const keep = new Set(list.map((p) => p.id));
    for (const [id, v] of this.others) {
      if (!keep.has(id)) {
        v.m.remove();
        this.others.delete(id);
      }
    }
    for (const p of list) {
      const key = `${p.lat},${p.lng},${p.name},${p.avatar}`;
      const cur = this.others.get(p.id);
      if (cur?.key === key) continue;
      cur?.m.remove();
      const el = document.createElement('button');
      el.className = 'sm-other';
      el.dataset.other = p.id;
      el.setAttribute('aria-label', `Player ${p.name}`);
      const av = document.createElement('span');
      av.textContent = p.avatar;
      const nm = document.createElement('b');
      nm.textContent = p.name;
      el.append(av, nm);
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick(p.id);
      });
      const m = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(this.map);
      this.others.set(p.id, { m, key });
    }
  }

  destroy() {
    this.map.remove();
  }
}
