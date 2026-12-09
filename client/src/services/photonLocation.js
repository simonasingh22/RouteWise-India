/**
 * Photon (OpenStreetMap) geographic place search and autocomplete helper.
 * Strictly for place discovery — never represents bus inventory, routing, or tracking.
 */

export const PHOTON_ENDPOINT = 'https://photon.komoot.io/api/';
export const INDIA_PHOTON_CENTER = { lat: 22.5937, lon: 78.9629, zoom: 5 };
export const MIN_PHOTON_QUERY_LENGTH = 2;

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 60;
const locationCache = new Map();

const RELEVANT_PLACE_TYPES = new Set([
  'city',
  'town',
  'village',
  'locality',
  'district',
  'county',
  'state',
  'municipality',
  'suburb',
  'hamlet',
]);

export const clearPhotonCache = () => {
  locationCache.clear();
};

export const buildPhotonUrl = (query, { limit = 10, lang = 'en' } = {}) => {
  const params = new URLSearchParams({
    q: query.trim(),
    limit: String(limit),
    lang,
    lat: String(INDIA_PHOTON_CENTER.lat),
    lon: String(INDIA_PHOTON_CENTER.lon),
    zoom: String(INDIA_PHOTON_CENTER.zoom),
  });
  return `${PHOTON_ENDPOINT}?${params.toString()}`;
};

export const normalizePhotonFeature = (feature) => {
  if (!feature || typeof feature !== 'object') return null;
  const props = feature.properties || {};
  const coords = feature.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;

  const lon = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const countryCode = typeof props.countrycode === 'string' ? props.countrycode.toUpperCase() : '';
  const country = typeof props.country === 'string' ? props.country.trim() : '';
  if (countryCode && countryCode !== 'IN') return null;
  if (!countryCode && country && country.toLowerCase() !== 'india') return null;

  const placeType = typeof props.type === 'string'
    ? props.type.toLowerCase()
    : (typeof props.osm_value === 'string' ? props.osm_value.toLowerCase() : '');

  const rawName = typeof props.name === 'string' ? props.name.trim() : '';
  const resolvedCity =
    (typeof props.city === 'string' && props.city.trim()) ||
    (RELEVANT_PLACE_TYPES.has(placeType) ? rawName : '') ||
    (typeof props.county === 'string' && props.county.trim()) ||
    rawName;
  const state = typeof props.state === 'string' ? props.state.trim() : '';
  const name = rawName || resolvedCity;
  if (!name) return null;

  const osmId = props.osm_id !== undefined && props.osm_id !== null
    ? `${props.osm_type || 'N'}:${props.osm_id}`
    : null;

  return {
    id: osmId || `${name}-${lat.toFixed(4)}-${lon.toFixed(4)}`,
    osmId,
    name,
    city: resolvedCity || name,
    state,
    country: country || 'India',
    countrycode: countryCode || 'IN',
    type: placeType || 'place',
    lat,
    lon,
    isPlacePriority: RELEVANT_PLACE_TYPES.has(placeType),
  };
};

export const normalizePhotonResults = (featureCollection, maxResults = 6) => {
  const features = Array.isArray(featureCollection?.features) ? featureCollection.features : [];
  const normalized = features
    .map(normalizePhotonFeature)
    .filter(Boolean)
    .sort((a, b) => Number(b.isPlacePriority) - Number(a.isPlacePriority));

  const seenKeys = new Set();
  const deduped = [];
  for (const item of normalized) {
    const key = `${item.name.toLowerCase()}|${item.state.toLowerCase()}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    deduped.push({
      id: item.id,
      osmId: item.osmId,
      name: item.name,
      city: item.city,
      state: item.state,
      country: item.country,
      countrycode: item.countrycode,
      type: item.type,
      lat: item.lat,
      lon: item.lon,
    });
    if (deduped.length >= maxResults) break;
  }
  return deduped;
};

export const searchIndianLocations = async (query, { signal, limit = 6 } = {}) => {
  const trimmed = typeof query === 'string' ? query.trim() : '';
  if (trimmed.length < MIN_PHOTON_QUERY_LENGTH) {
    return [];
  }

  const cacheKey = `${trimmed.toLowerCase()}:${limit}`;
  const cached = locationCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.results;
  }

  const controller = new AbortController();
  let timedOut = false;
  const abortTimer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 8000);
  const forwardAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(abortTimer);
      throw new DOMException('Aborted', 'AbortError');
    }
    signal.addEventListener('abort', forwardAbort, { once: true });
  }

  try {
    const response = await fetch(buildPhotonUrl(trimmed, { limit: Math.max(limit * 2, 10) }), {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (response.status === 429) {
      const error = new Error('Location autocomplete is temporarily rate-limited. You can enter a city manually or retry.');
      error.isRateLimited = true;
      throw error;
    }

    if (!response.ok) {
      throw new Error('Location suggestions are unavailable right now. You can enter a city manually.');
    }

    const payload = await response.json();
    const results = normalizePhotonResults(payload, limit);

    if (locationCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = locationCache.keys().next().value;
      if (oldestKey) locationCache.delete(oldestKey);
    }
    locationCache.set(cacheKey, {
      results,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });

    return results;
  } catch (error) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    if (timedOut) {
      const timeoutError = new Error('Location lookup timed out. You can enter a city manually or retry.');
      timeoutError.name = 'TimeoutError';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(abortTimer);
    if (signal) signal.removeEventListener('abort', forwardAbort);
  }
};
