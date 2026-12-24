import maplibregl, { type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { LatLng, Place, WildKite } from './spawns';
import { gameMapStyle } from '../map/mapstyle';
import { drawFlyer, lookFor, type FlyerLook } from '../game/flyer';

/** Metres between two points (flat-earth, fine at map scale). */
function metres(a: LatLng, b: LatLng) {
  const k = 111320;
  return Math.hypot((b.lat - a.lat) * k, (b.lng - a.lng) * k * Math.cos((a.lat * Math.PI) / 180));
}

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
  /** The walking flyer drawn on the player marker. */
  private walker: HTMLCanvasElement;
  private look: FlyerLook;
  private face = 1;
  private walkUntil = 0;
  private raf = 0;
  private route: LatLng | null = null;
  onWildClick: (w: WildKite) => void = () => {};
  onPlaceClick: (p: Place) => void = () => {};
  onFollowChange: (f: boolean) => void = () => {};
  /** The map was turned (the guide arrow follows it). */
  onRotate: () => void = () => {};

  constructor(container: HTMLElement, start: LatLng, avatar: string, rangeM: number, private kiteIcon: (speciesId: string) => string, name = 'You', kiteColor = '#ff3b3b') {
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
      this.drawRoute();
    });
    this.map.on('rotate', () => this.onRotate());
    // Dragging the map stops auto-follow until the player recentres.
    this.map.on('dragstart', () => this.setFollow(false));

    // You on the map: the same boy or girl as in the battles, who walks when you move.
    const el = document.createElement('div');
    el.className = 'sm-player';
    this.walker = document.createElement('canvas');
    this.walker.className = 'sm-walker';
    this.walker.width = 160;
    this.walker.height = 200;
    el.append(this.walker);
    const tag = document.createElement('div');
    tag.className = 'sm-me';
    tag.textContent = avatar;
    el.append(tag);
    this.look = lookFor(avatar, name, '#2463eb', kiteColor);
    this.player = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([start.lng, start.lat]).addTo(this.map);
    const loop = () => {
      this.drawWalker();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  /** True while the flyer is walking (just moved). */
  get walking() {
    return performance.now() < this.walkUntil;
  }

  private lastDraw = 0;
  private drawWalker() {
    const now = performance.now();
    const moving = this.walking;
    // Smooth walking at ~30 fps, a gentle idle at ~8 fps (saves battery).
    if (now - this.lastDraw < (moving ? 33 : 120)) return;
    this.lastDraw = now;
    const c = this.walker;
    const g = c.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, c.width, c.height);
    g.save();
    g.scale(2, 2);
    const x = 40;
    const foot = 94;
    const t = now / 1000;
    // Shadow.
    g.fillStyle = 'rgba(0,0,0,0.3)';
    g.beginPath();
    g.ellipse(x, foot, 16, 4.5, 0, 0, Math.PI * 2);
    g.fill();
    // A little kite flying above, on its string.
    const kx = x + this.face * 26 + Math.sin(t * 1.3) * 3;
    const ky = 12 + Math.sin(t * 1.9) * 2.5;
    const hand = drawFlyer(g, x, foot, 15, this.look, {
      run: moving ? 0.42 * this.face : 0,
      kx,
      ky,
      pull: false,
      slack: false,
      tug: 0,
      strike: false,
      guard: false,
      evade: false,
      hurt: 0,
      down: false,
      t,
    });
    g.strokeStyle = 'rgba(255,255,255,0.9)';
    g.lineWidth = 0.8;
    g.beginPath();
    g.moveTo(hand.x, hand.y);
    g.quadraticCurveTo((hand.x + kx) / 2 + 4, (hand.y + ky) / 2 + 6, kx, ky + 6);
    g.stroke();
    g.translate(kx, ky);
    g.rotate(Math.sin(t * 2.3) * 0.15);
    const col = this.look.thread;
    g.fillStyle = col;
    g.beginPath();
    g.moveTo(0, -7);
    g.lineTo(6, 0);
    g.lineTo(0, 8);
    g.lineTo(-6, 0);
    g.closePath();
    g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.8)';
    g.lineWidth = 0.7;
    g.stroke();
    g.strokeStyle = '#ffd400';
    g.beginPath();
    g.moveTo(0, 8);
    g.quadraticCurveTo(-4, 13, 1, 18 + Math.sin(t * 6) * 1.5);
    g.stroke();
    g.restore();
  }

  /** A dotted path from you to the kite you're travelling to (null clears it). */
  setRoute(to: LatLng | null) {
    this.route = to;
    this.drawRoute();
  }

  private drawRoute() {
    if (!this.map.isStyleLoaded()) return;
    const to = this.route;
    const data: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: to
        ? [
            { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[this.lastPos.lng, this.lastPos.lat], [to.lng, to.lat]] } },
            { type: 'Feature', properties: { end: 1 }, geometry: { type: 'Point', coordinates: [to.lng, to.lat] } },
          ]
        : [],
    };
    const src = this.map.getSource('route') as maplibregl.GeoJSONSource | undefined;
    if (src) {
      src.setData(data);
      return;
    }
    this.map.addSource('route', { type: 'geojson', data });
    this.map.addLayer({ id: 'route-casing', type: 'line', source: 'route', filter: ['==', '$type', 'LineString'], layout: { 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 8, 'line-opacity': 0.75 } });
    this.map.addLayer({ id: 'route-line', type: 'line', source: 'route', filter: ['==', '$type', 'LineString'], layout: { 'line-cap': 'round' }, paint: { 'line-color': '#ff7a00', 'line-width': 4, 'line-dasharray': [0.1, 1.8] } });
    this.map.addLayer({ id: 'route-end', type: 'circle', source: 'route', filter: ['==', '$type', 'Point'], paint: { 'circle-radius': 18, 'circle-color': '#ff7a00', 'circle-opacity': 0.18, 'circle-stroke-color': '#ff7a00', 'circle-stroke-width': 2 } });
  }

  /** Show the route and you together on screen. */
  fitRoute(to: LatLng) {
    const b = new maplibregl.LngLatBounds([this.lastPos.lng, this.lastPos.lat], [this.lastPos.lng, this.lastPos.lat]).extend([to.lng, to.lat]);
    this.setFollow(false);
    this.map.fitBounds(b, { padding: { top: 140, bottom: 200, left: 60, right: 60 }, maxZoom: 17.5, duration: 700, pitch: 45 });
  }

  /** Bearing from you to a point, relative to the map's own rotation (degrees). */
  screenBearing(to: LatLng) {
    const a = this.lastPos;
    const dx = (to.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180);
    const dy = to.lat - a.lat;
    return (Math.atan2(dx, dy) * 180) / Math.PI - this.map.getBearing();
  }

  setFollow(f: boolean) {
    if (this.follow === f) return;
    this.follow = f;
    this.onFollowChange(f);
    if (f) this.map.easeTo({ center: [this.lastPos.lng, this.lastPos.lat], zoom: Math.max(16, this.map.getZoom()), duration: 600 });
  }

  setPlayer(p: LatLng) {
    const moved = metres(this.lastPos, p);
    if (moved > 0.3) {
      // Walk for a moment, facing the way you went on screen.
      const a = this.map.project([this.lastPos.lng, this.lastPos.lat]);
      const b = this.map.project([p.lng, p.lat]);
      if (Math.abs(b.x - a.x) > 0.5) this.face = b.x > a.x ? 1 : -1;
      this.walkUntil = performance.now() + (moved > 40 ? 0 : 700);
    }
    this.lastPos = p;
    this.drawRoute();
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
    cancelAnimationFrame(this.raf);
    this.map.remove();
  }
}
