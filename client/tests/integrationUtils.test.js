import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getLocalDateOffset,
  shiftLocalDate,
  formatLocalDateLabel,
  combineLocalTripDateTime,
} from '../src/utils/localDate.js';
import { restoreAvailableSeats } from '../src/utils/checkoutIntent.js';
import { getTripSearchData } from '../src/utils/tripSearchResponse.js';

describe('frontend and API integration helpers', () => {
  it('formats and shifts travel dates using calendar dates', () => {
    assert.equal(getLocalDateOffset(1, new Date(2026, 0, 1, 12)), '2026-01-02');
    assert.equal(shiftLocalDate('2028-02-28', 1), '2028-02-29');
    assert.equal(shiftLocalDate('2028-03-01', -1), '2028-02-29');
    assert.match(formatLocalDateLabel('2026-01-01', 'en-IN', { day: 'numeric', month: 'short' }), /Jan/);
    assert.match(formatLocalDateLabel('2026-01-01T00:00:00.000Z', 'en-IN', { day: 'numeric', month: 'short' }), /Jan/);

    const combined = combineLocalTripDateTime('2026-12-07T00:00:00.000Z', '21:30');
    assert.equal(combined.getFullYear(), 2026);
    assert.equal(combined.getMonth(), 11);
    assert.equal(combined.getDate(), 7);
    assert.equal(combined.getHours(), 21);
    assert.equal(combined.getMinutes(), 30);
  });

  it('restores only currently available server seats and uses server fare data', () => {
    const currentSeats = [
      { seatNumber: 'A1', status: 'available', fare: 850 },
      { seatNumber: 'A2', status: 'locked', fare: 600 },
    ];
    const result = restoreAvailableSeats([
      { seatNumber: 'A1', fare: 1 },
      { seatNumber: 'A2', fare: 1 },
      { seatNumber: 'A1', fare: 1 },
      { seatNumber: 'missing', fare: 1 },
    ], currentSeats);

    assert.deepEqual(result.seats, [currentSeats[0]]);
    assert.equal(result.unavailableCount, 2);
    assert.equal(result.seats[0].fare, 850);
  });

  it('reads trip results from the nested API response envelope', () => {
    const trips = [{ _id: 'trip-1', fares: { seater: 1299 }, availableSeats: 10 }];
    const pagination = { total: 1, page: 1, limit: 12, pages: 1 };
    const result = getTripSearchData({
      data: { success: true, data: { trips, pagination } },
    });

    assert.deepEqual(result, { trips, pagination });
    assert.throws(
      () => getTripSearchData({ data: { success: true, trips } }),
      /data\.trips/
    );
  });
});

import { describe as describePhoton, it as itPhoton, afterEach as afterEachPhoton } from 'node:test';
import strictAssert from 'node:assert/strict';
import {
  MIN_PHOTON_QUERY_LENGTH,
  clearPhotonCache,
  buildPhotonUrl,
  normalizePhotonResults,
  searchIndianLocations,
} from '../src/services/photonLocation.js';

describePhoton('photonLocation service', () => {
  const originalFetch = globalThis.fetch;

  afterEachPhoton(() => {
    clearPhotonCache();
    globalThis.fetch = originalFetch;
  });

  itPhoton('builds Photon API URL with India geographic bias parameters', () => {
    const url = new URL(buildPhotonUrl('  Bengaluru ', { limit: 8 }));
    strictAssert.equal(url.origin + url.pathname, 'https://photon.komoot.io/api/');
    strictAssert.equal(url.searchParams.get('q'), 'Bengaluru');
    strictAssert.equal(url.searchParams.get('limit'), '8');
    strictAssert.equal(url.searchParams.get('lat'), '22.5937');
    strictAssert.equal(url.searchParams.get('lon'), '78.9629');
    strictAssert.equal(url.searchParams.get('zoom'), '5');
  });

  itPhoton('filters to India results, prioritizes place types, normalizes fields, and deduplicates', () => {
    const normalized = normalizePhotonResults({
      features: [
        {
          geometry: { coordinates: [-73.98, 40.75] },
          properties: { osm_id: 1, osm_type: 'N', name: 'Bengaluru Cafe', countrycode: 'US', country: 'United States', type: 'house' },
        },
        {
          geometry: { coordinates: [77.5946, 12.9716] },
          properties: { osm_id: 100, osm_type: 'W', name: 'Bengaluru Palace', city: 'Bengaluru', state: 'Karnataka', countrycode: 'IN', type: 'attraction' },
        },
        {
          geometry: { coordinates: [77.5946, 12.9716] },
          properties: { osm_id: 200, osm_type: 'N', name: 'Bengaluru', state: 'Karnataka', countrycode: 'IN', country: 'India', type: 'city' },
        },
        {
          geometry: { coordinates: [77.5946, 12.9716] },
          properties: { osm_id: 201, osm_type: 'R', name: 'Bengaluru', state: 'Karnataka', countrycode: 'IN', country: 'India', type: 'city' },
        },
      ],
    });

    strictAssert.equal(normalized.length, 2);
    strictAssert.equal(normalized[0].name, 'Bengaluru');
    strictAssert.equal(normalized[0].city, 'Bengaluru');
    strictAssert.equal(normalized[0].state, 'Karnataka');
    strictAssert.equal(normalized[0].countrycode, 'IN');
    strictAssert.equal(normalized[0].osmId, 'N:200');
    strictAssert.equal(normalized[0].lat, 12.9716);
    strictAssert.equal(normalized[0].lon, 77.5946);
    strictAssert.equal(normalized[1].name, 'Bengaluru Palace');
  });

  itPhoton('enforces MIN_PHOTON_QUERY_LENGTH, caches repeated queries, and surfaces 429 rate limits cleanly', async () => {
    strictAssert.equal(MIN_PHOTON_QUERY_LENGTH, 2);

    let fetchCount = 0;
    globalThis.fetch = async () => {
      fetchCount += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          features: [
            {
              geometry: { coordinates: [73.8567, 18.5204] },
              properties: { osm_id: 500, osm_type: 'N', name: 'Pune', state: 'Maharashtra', countrycode: 'IN', country: 'India', type: 'city' },
            },
          ],
        }),
      };
    };

    const shortResult = await searchIndianLocations('P');
    strictAssert.deepEqual(shortResult, []);
    strictAssert.equal(fetchCount, 0);

    const first = await searchIndianLocations('Pune');
    const second = await searchIndianLocations('pune');
    strictAssert.equal(first.length, 1);
    strictAssert.equal(second.length, 1);
    strictAssert.equal(fetchCount, 1);

    clearPhotonCache();
    globalThis.fetch = async () => ({ ok: false, status: 429 });
    await strictAssert.rejects(
      () => searchIndianLocations('Jaipur'),
      (err) => err.isRateLimited === true && /rate-limited/i.test(err.message)
    );
  });

  itPhoton('surfaces the service timeout as a recoverable manual-entry error', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    globalThis.fetch = (_url, { signal }) => new Promise((_, reject) => {
      signal.addEventListener(
        'abort',
        () => reject(new DOMException('Aborted', 'AbortError')),
        { once: true }
      );
    });

    const rejected = strictAssert.rejects(
      () => searchIndianLocations('Bengaluru'),
      (error) => error.name === 'TimeoutError' && /manually|retry/i.test(error.message)
    );
    t.mock.timers.tick(8000);
    await rejected;
  });

  itPhoton('preserves caller cancellation as an abort rather than a timeout', async () => {
    globalThis.fetch = (_url, { signal }) => new Promise((_, reject) => {
      signal.addEventListener(
        'abort',
        () => reject(new DOMException('Aborted', 'AbortError')),
        { once: true }
      );
    });
    const request = new AbortController();
    const result = searchIndianLocations('Bengaluru', { signal: request.signal });
    request.abort();

    await strictAssert.rejects(result, (error) => error.name === 'AbortError');
  });
});

import { describe as describeMap, it as itMap } from 'node:test';
import mapAssert from 'node:assert/strict';
import {
  INDIA_DEFAULT_CENTER,
  INDIA_DEFAULT_ZOOM,
  isValidCoordinatePair,
  extractIntermediateStopsWithCoords,
  buildMapMarkers,
  computeBoundsAndCenter,
  matchStoredLocationPair,
} from '../src/utils/mapGeometry.js';

describeMap('mapGeometry utilities', () => {
  itMap('validates coordinates strictly without fabricating defaults', () => {
    mapAssert.equal(isValidCoordinatePair(12.9716, 77.5946), true);
    mapAssert.equal(isValidCoordinatePair('28.6139', '77.2090'), true);
    mapAssert.equal(isValidCoordinatePair(null, 77.5946), false);
    mapAssert.equal(isValidCoordinatePair('', 77.5946), false);
    mapAssert.equal(isValidCoordinatePair(false, 77.5946), false);
    mapAssert.equal(isValidCoordinatePair(95, 77.5946), false);
    mapAssert.equal(isValidCoordinatePair(12.97, 200), false);
  });

  itMap('excludes unmapped DB stops while mapping stops that have genuine coordinates', () => {
    const { mappableStops, unmappedStopsCount } = extractIntermediateStopsWithCoords([
      { stopName: 'Mandya Bypass', city: 'Mandya', order: 1 },
      { stopName: 'Channapatna', city: 'Channapatna', order: 2, lat: 12.6518, lon: 77.2067 },
    ]);

    mapAssert.equal(mappableStops.length, 1);
    mapAssert.equal(mappableStops[0].label, 'Channapatna');
    mapAssert.equal(unmappedStopsCount, 1);

    const { markers, polylinePositions } = buildMapMarkers({
      origin: { name: 'Bengaluru', state: 'Karnataka', lat: 12.9716, lon: 77.5946 },
      destination: { name: 'Mysuru', state: 'Karnataka', lat: 12.2958, lon: 76.6394 },
      stops: [
        { stopName: 'Mandya Bypass', city: 'Mandya', order: 1 },
        { stopName: 'Channapatna', city: 'Channapatna', order: 2, lat: 12.6518, lon: 77.2067 },
      ],
    });

    mapAssert.deepEqual(
      markers.map((m) => m.role),
      ['origin', 'stop', 'destination']
    );
    mapAssert.equal(polylinePositions.length, 3);
  });

  itMap('computes bounds for multiple markers and falls back cleanly for single or zero markers', () => {
    const emptyViewport = computeBoundsAndCenter([]);
    mapAssert.deepEqual(emptyViewport.center, INDIA_DEFAULT_CENTER);
    mapAssert.equal(emptyViewport.zoom, INDIA_DEFAULT_ZOOM);
    mapAssert.equal(emptyViewport.bounds, null);

    const singleViewport = computeBoundsAndCenter([
      { lat: 12.9716, lon: 77.5946 },
    ]);
    mapAssert.deepEqual(singleViewport.center, [12.9716, 77.5946]);
    mapAssert.equal(singleViewport.zoom, 10);
    mapAssert.equal(singleViewport.bounds, null);

    const multiViewport = computeBoundsAndCenter([
      { lat: 12.9716, lon: 77.5946 },
      { lat: 12.2958, lon: 76.6394 },
    ]);
    mapAssert.deepEqual(multiViewport.bounds, [
      [12.2958, 76.6394],
      [12.9716, 77.5946],
    ]);
  });

  itMap('matches stored Photon coordinates only when city labels and coordinates are valid', () => {
    const stored = {
      source: { name: 'Bengaluru', city: 'Bengaluru', lat: 12.9716, lon: 77.5946 },
      destination: { name: 'Jaipur', city: 'Jaipur', lat: null, lon: 75.7873 },
    };

    const matched = matchStoredLocationPair(stored, 'bengaluru', 'Jaipur');
    mapAssert.equal(matched.source.label, undefined);
    mapAssert.equal(matched.source.name, 'Bengaluru');
    mapAssert.equal(matched.source.lat, 12.9716);
    mapAssert.equal(matched.destination, null);
  });
});

import { describe as describeEdge, it as itEdge } from 'node:test';
import edgeAssert from 'node:assert/strict';
import {
  normalizePhotonResults as normPhotonEdge,
  searchIndianLocations as searchEdge,
} from '../src/services/photonLocation.js';
import {
  normalizeMapPoint as normMapPoint,
  computeBoundsAndCenter as computeBoundsEdge,
} from '../src/utils/mapGeometry.js';

describeEdge('Phase 1D Search & Map Edge Regressions', () => {
  itEdge('normalizes Photon entries with missing city/state and handles pre-aborted AbortSignal', async () => {
    const res = normPhotonEdge({
      features: [
        {
          geometry: { coordinates: [76.2673, 9.9312] },
          properties: { osm_id: 901, osm_type: 'N', name: 'Kochi', countrycode: 'IN', type: 'city' },
        },
      ],
    });
    edgeAssert.equal(res.length, 1);
    edgeAssert.equal(res[0].city, 'Kochi');
    edgeAssert.equal(res[0].state, '');

    const ac = new AbortController();
    ac.abort();
    await edgeAssert.rejects(
      () => searchEdge('Kochi', { signal: ac.signal }),
      (err) => err?.name === 'AbortError'
    );
  });

  itEdge('normalizes GeoJSON [lon, lat] points and collapses identical marker coords cleanly', () => {
    const point = normMapPoint({ name: 'Central Terminal', coordinates: [77.5946, 12.9716] }, 'stop');
    edgeAssert.equal(point.lat, 12.9716);
    edgeAssert.equal(point.lon, 77.5946);

    const sameCoordsViewport = computeBoundsEdge([
      { lat: 12.9716, lon: 77.5946 },
      { lat: 12.9716, lon: 77.5946 },
    ]);
    edgeAssert.equal(sameCoordsViewport.bounds, null);
    edgeAssert.equal(sameCoordsViewport.zoom, 10);
  });
});
