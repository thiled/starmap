export interface RouteResult {
  duration: number; // in seconds
  distance: number; // in meters
  geometry?: any;
}

// Mapbox / OSRM routing API - Using public Demo OSRM instance for this MVP
// In a real prod environment, use a paid Mapbox/Google Maps API account
const OSRM_URL = 'https://router.project-osrm.org/route/v1/driving';
const OSRM_TABLE_URL = 'https://router.project-osrm.org/table/v1/driving';

export async function fetchDurationsMatrix(
  startLng: number,
  startLat: number,
  destinations: { lng: number; lat: number }[],
): Promise<number[]> {
  // Build a string of coordinates: start;dest1;dest2...
  const coordsStr =
    `${startLng},${startLat};` +
    destinations.map((d) => `${d.lng},${d.lat}`).join(';');
  const url = `${OSRM_TABLE_URL}/${coordsStr}?sources=0`; // Evaluate durations from the start point (index 0) to all others

  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Matrix table fetch failed');
    const data = await response.json();
    if (data.code !== 'Ok' || !data.durations || data.durations.length === 0) {
      throw new Error('Matrix duration data missing');
    }
    // durations is a 2D array: [ [toSelf, toDest1, toDest2... ] ]
    // We slice from index 1 to ignore the self-routing time.
    return data.durations[0].slice(1);
  } catch (e) {
    console.error('Matrix error:', e);
    // fallback or fail gracefully
    return destinations.map(() => Infinity);
  }
}

export async function fetchRoute(
  startLng: number,
  startLat: number,
  endLng: number,
  endLat: number,
): Promise<RouteResult> {
  const url = `${OSRM_URL}/${startLng},${startLat};${endLng},${endLat}?overview=full&geometries=geojson`;

  try {
    const response = await fetch(url);
    if (!response.ok)
      throw new Error(`Routing failed with status: ${response.status}`);

    const data = await response.json();

    if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) {
      throw new Error('No route found');
    }

    // OSRM snaps the start and end coordinates to the nearest road network.
    // data.waypoints[1].distance gives the distance in meters from the requested destination to the snapped road.
    const destinationSnapDistance = data.waypoints?.[1]?.distance || 0;
    if (destinationSnapDistance > 5000) {
      // It's more than 5km from a road
      throw new Error(
        `离公路太远 (${(destinationSnapDistance / 1000).toFixed(1)}km 内无行驶道路)`,
      );
    }

    const route = data.routes[0];
    return {
      duration: route.duration,
      distance: route.distance,
      geometry: route.geometry,
    };
  } catch (error: any) {
    console.error('Routing error:', error.message);
    throw error;
  }
}

// Reverse Geocoding via Nominatim
export async function reverseGeocode(
  lat: number,
  lng: number,
): Promise<string> {
  const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=14&addressdetails=1`;
  try {
    const response = await fetch(url, {
      headers: {
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'User-Agent': 'starmap-app',
      },
    });
    if (!response.ok) return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;

    const data = await response.json();
    return data.display_name || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  } catch (err) {
    return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  }
}

// Forward Geocoding via Nominatim
export async function forwardGeocode(
  query: string,
): Promise<{ lat: number; lng: number } | null> {
  const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=1`;
  try {
    const response = await fetch(url, {
      headers: {
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'User-Agent': 'starmap-app',
      },
    });
    if (!response.ok) return null;

    const data = await response.json();
    if (data && data.length > 0) {
      return { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) };
    }
    return null;
  } catch (err) {
    console.error('Forward geocode error:', err);
    return null;
  }
}

// Format duration from seconds to readable string
export function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);

  if (hours > 0) {
    return `${hours}小时 ${minutes}分钟`;
  }
  return `${minutes}分钟`;
}

// Format distance from meters to readable string
export function formatDistance(meters: number): string {
  if (meters > 1000) {
    return `${(meters / 1000).toFixed(1)} km`;
  }
  return `${Math.round(meters)} m`;
}
