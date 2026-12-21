/** Play zones: approved public open spaces (parks) where kite challenges run. */

export interface Zone {
  id: string;
  name: string;
  lat: number;
  lng: number;
  /** Check-in radius in metres. */
  radius: number;
  reward: number;
  source: 'osm' | 'curated';
}

export interface City {
  id: string;
  name: string;
  lat: number;
  lng: number;
  zones: Zone[];
}

const z = (city: string, name: string, lat: number, lng: number, radius = 250): Zone => ({
  id: `${city}:${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
  name,
  lat,
  lng,
  radius,
  reward: 50,
  source: 'curated',
});

/** Starter cities so the map works even without GPS (BRD FR-018 / AC-09). */
export const CITIES: City[] = [
  { id: 'mumbai', name: 'Mumbai', lat: 19.0, lng: 72.83, zones: [z('mumbai', 'Shivaji Park', 19.0269, 72.8383, 300), z('mumbai', 'Oval Maidan', 18.9294, 72.8277), z('mumbai', 'Joggers Park, Bandra', 19.0626, 72.8226, 150)] },
  { id: 'delhi', name: 'Delhi', lat: 28.61, lng: 77.22, zones: [z('delhi', 'Lodhi Garden', 28.5931, 77.2197, 350), z('delhi', 'India Gate Lawns', 28.6129, 77.2295, 400), z('delhi', 'Sunder Nursery', 28.5933, 77.244, 300)] },
  { id: 'ahmedabad', name: 'Ahmedabad', lat: 23.02, lng: 72.57, zones: [z('ahmedabad', 'Law Garden', 23.0262, 72.5594, 200), z('ahmedabad', 'Kankaria Lakefront Park', 23.0063, 72.601, 400), z('ahmedabad', 'Parimal Garden', 23.0207, 72.5543, 200)] },
  { id: 'jaipur', name: 'Jaipur', lat: 26.91, lng: 75.79, zones: [z('jaipur', 'Central Park', 26.902, 75.807, 400), z('jaipur', 'Ram Niwas Garden', 26.912, 75.819, 250), z('jaipur', 'Jawahar Circle Garden', 26.841, 75.804, 250)] },
  { id: 'bengaluru', name: 'Bengaluru', lat: 12.97, lng: 77.59, zones: [z('bengaluru', 'Cubbon Park', 12.9763, 77.5929, 500), z('bengaluru', 'Lalbagh Botanical Garden', 12.9507, 77.5848, 500), z('bengaluru', 'JP Park', 13.036, 77.553, 300)] },
];

/** Great-circle distance in metres. */
export function distanceM(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371000;
  const toRad = Math.PI / 180;
  const dLat = (bLat - aLat) * toRad;
  const dLng = (bLng - aLng) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function formatDistance(m: number): string {
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

/**
 * A real check-in needs the player inside the zone. Poor GPS accuracy widens
 * the allowance only a little, and very poor fixes never count (BRD 8.2).
 */
export function canCheckIn(zone: Zone, lat: number, lng: number, accuracyM: number): boolean {
  if (accuracyM > 150) return false;
  return distanceM(zone.lat, zone.lng, lat, lng) <= zone.radius + Math.min(accuracyM, 60);
}

export function nearestCity(lat: number, lng: number): City {
  let best = CITIES[0];
  let bestD = Infinity;
  for (const c of CITIES) {
    const d = distanceM(lat, lng, c.lat, c.lng);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

interface OverpassElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

/** Turn an Overpass response into named park zones, nearest first. */
export function parseOverpass(json: { elements?: OverpassElement[] }, lat: number, lng: number, limit = 6): Zone[] {
  const seen = new Set<string>();
  const zones: Zone[] = [];
  for (const el of json.elements ?? []) {
    const c = el.center ?? (el.lat != null && el.lon != null ? { lat: el.lat, lon: el.lon } : null);
    const name = el.tags?.name;
    if (!c || !name || seen.has(name)) continue;
    // Skip private or access-restricted spaces.
    const access = el.tags?.access;
    if (access === 'private' || access === 'no') continue;
    seen.add(name);
    zones.push({ id: `osm:${el.type}/${el.id}`, name, lat: c.lat, lng: c.lon, radius: 150, reward: 50, source: 'osm' });
  }
  zones.sort((a, b) => distanceM(lat, lng, a.lat, a.lng) - distanceM(lat, lng, b.lat, b.lng));
  return zones.slice(0, limit);
}

/** Find named public parks near a point from OpenStreetMap (free Overpass API). */
export async function fetchNearbyParks(lat: number, lng: number, radiusM = 2500): Promise<Zone[]> {
  const key = `gy.parks.${lat.toFixed(2)},${lng.toFixed(2)}`;
  try {
    const cached = localStorage.getItem(key);
    if (cached) {
      const { at, zones } = JSON.parse(cached);
      if (Date.now() - at < 7 * 864e5) return zones;
    }
  } catch {
    /* ignore cache errors */
  }
  const q = `[out:json][timeout:20];(way["leisure"="park"]["name"](around:${radiusM},${lat},${lng});relation["leisure"="park"]["name"](around:${radiusM},${lat},${lng}););out center 40;`;
  const res = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    body: 'data=' + encodeURIComponent(q),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  if (!res.ok) throw new Error(`Overpass ${res.status}`);
  const zones = parseOverpass(await res.json(), lat, lng);
  try {
    localStorage.setItem(key, JSON.stringify({ at: Date.now(), zones }));
  } catch {
    /* ignore */
  }
  return zones;
}
