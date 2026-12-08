/**
 * Pure geographic validation and bounds helpers for RouteMap.
 * Never fabricates coordinates when location or stop data omits lat/lon.
 */

export const INDIA_DEFAULT_CENTER = [22.5937, 78.9629];
export const INDIA_DEFAULT_ZOOM = 5;

const toFiniteCoord = (value) => {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
};

export const isValidCoordinatePair = (lat, lon) => {
  const numLat = toFiniteCoord(lat);
  const numLon = toFiniteCoord(lon);
  if (numLat === null || numLon === null) return false;
  return numLat >= -90 && numLat <= 90 && numLon >= -180 && numLon <= 180;
};

export const normalizeMapPoint = (point, role = 'point') => {
  if (!point || typeof point !== 'object') return null;

  let rawLat = point.lat ?? point.latitude;
  let rawLon = point.lon ?? point.lng ?? point.longitude;

  if (Array.isArray(point.coordinates) && point.coordinates.length >= 2) {
    // GeoJSON convention: [lon, lat]
    rawLon = rawLon ?? point.coordinates[0];
    rawLat = rawLat ?? point.coordinates[1];
  } else if (point.coordinates && typeof point.coordinates === 'object') {
    rawLat = rawLat ?? point.coordinates.lat ?? point.coordinates.latitude;
    rawLon = rawLon ?? point.coordinates.lon ?? point.coordinates.lng ?? point.coordinates.longitude;
  }

  if (!isValidCoordinatePair(rawLat, rawLon)) return null;

  const lat = Number(rawLat);
  const lon = Number(rawLon);
  const label =
    (typeof point.name === 'string' && point.name.trim()) ||
    (typeof point.stopName === 'string' && point.stopName.trim()) ||
    (typeof point.city === 'string' && point.city.trim()) ||
    'Location';

  const subtitleParts = [
    typeof point.city === 'string' && point.city.trim() && point.city.trim() !== label
      ? point.city.trim()
      : '',
    typeof point.state === 'string' ? point.state.trim() : '',
    typeof point.landmark === 'string' ? point.landmark.trim() : '',
  ].filter(Boolean);

  return {
    role,
    lat,
    lon,
    label,
    subtitle: subtitleParts.join(', '),
    order: Number.isFinite(Number(point.order)) ? Number(point.order) : null,
  };
};

export const extractIntermediateStopsWithCoords = (stops = []) => {
  if (!Array.isArray(stops) || stops.length === 0) {
    return { mappableStops: [], unmappedStopsCount: 0 };
  }

  const mappableStops = [];
  let unmappedStopsCount = 0;

  for (const stop of stops) {
    const normalized = normalizeMapPoint(stop, 'stop');
    if (normalized) {
      mappableStops.push(normalized);
    } else {
      unmappedStopsCount += 1;
    }
  }

  mappableStops.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return { mappableStops, unmappedStopsCount };
};

export const buildMapMarkers = ({ origin, destination, stops = [] } = {}) => {
  const markers = [];

  const normOrigin = normalizeMapPoint(origin, 'origin');
  if (normOrigin) {
    markers.push({ key: 'origin', ...normOrigin });
  }

  const { mappableStops } = extractIntermediateStopsWithCoords(stops);
  for (let i = 0; i < mappableStops.length; i += 1) {
    markers.push({ key: `stop-${mappableStops[i].order ?? i}`, ...mappableStops[i] });
  }

  const normDest = normalizeMapPoint(destination, 'destination');
  if (normDest) {
    markers.push({ key: 'destination', ...normDest });
  }

  const polylinePositions = markers.length >= 2
    ? markers.map((marker) => [marker.lat, marker.lon])
    : [];

  return { markers, polylinePositions };
};

export const computeBoundsAndCenter = (markers = []) => {
  if (!Array.isArray(markers) || markers.length === 0) {
    return {
      center: INDIA_DEFAULT_CENTER,
      zoom: INDIA_DEFAULT_ZOOM,
      bounds: null,
    };
  }

  if (markers.length === 1) {
    return {
      center: [markers[0].lat, markers[0].lon],
      zoom: 10,
      bounds: null,
    };
  }

  const lats = markers.map((m) => m.lat);
  const lons = markers.map((m) => m.lon);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);

  const hasDistinctCoords =
    Math.abs(maxLat - minLat) > 0.0001 || Math.abs(maxLon - minLon) > 0.0001;

  if (!hasDistinctCoords) {
    return {
      center: [markers[0].lat, markers[0].lon],
      zoom: 10,
      bounds: null,
    };
  }

  return {
    center: [(minLat + maxLat) / 2, (minLon + maxLon) / 2],
    zoom: 6,
    bounds: [
      [minLat, minLon],
      [maxLat, maxLon],
    ],
  };
};

export const SEARCH_LOCATIONS_STORAGE_KEY = 'bb_search_locations';

export const matchStoredLocationPair = (stored, sourceCity, destinationCity) => {
  if (!stored || typeof stored !== 'object') {
    return { source: null, destination: null };
  }

  const matchOne = (loc, targetCity) => {
    if (!loc || !targetCity || !isValidCoordinatePair(loc.lat, loc.lon)) return null;
    const label = (loc.city || loc.name || '').trim().toLowerCase();
    return label === targetCity.trim().toLowerCase()
      ? { ...loc, lat: Number(loc.lat), lon: Number(loc.lon) }
      : null;
  };

  return {
    source: matchOne(stored.source, sourceCity),
    destination: matchOne(stored.destination, destinationCity),
  };
};

export const readStoredPhotonLocations = (sourceCity, destinationCity) => {
  try {
    if (typeof sessionStorage === 'undefined') {
      return { source: null, destination: null };
    }
    const raw = sessionStorage.getItem(SEARCH_LOCATIONS_STORAGE_KEY);
    if (!raw) return { source: null, destination: null };
    return matchStoredLocationPair(JSON.parse(raw), sourceCity, destinationCity);
  } catch {
    return { source: null, destination: null };
  }
};
