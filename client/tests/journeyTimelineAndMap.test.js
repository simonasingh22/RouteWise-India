import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createManagementAsyncCoordinator } from '../src/utils/foodManagementController.js';
import {
  buildJourneyScopeKey,
  buildJourneyTimeline,
  composeJourneyRecord,
  createFocusRefreshGuard,
  deriveJourneyStatus,
  derivePassengerSegment,
  matchPointToRouteStops,
  normalizeRouteStops,
  parseIndianScheduledDateTime,
  selectVerifiedJourneyMapData,
} from '../src/utils/journeyCompanionHelpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const clientSrcRoot = path.resolve(__dirname, '../src');
const readSource = (relPath) => fs.readFileSync(path.join(clientSrcRoot, relPath), 'utf8');

const createDeferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const BOOKING_ID = '65f900000000000000000901';
const TRIP_ID = '65f900000000000000000902';
const ROUTE_ID = '65f900000000000000000903';
const USER_ID = '65f900000000000000000904';

const makeRoute = (stops = [], overrides = {}) => ({
  _id: ROUTE_ID,
  sourceCity: 'Bengaluru',
  sourceState: 'Karnataka',
  destinationCity: 'Mumbai',
  destinationState: 'Maharashtra',
  distanceKm: 980,
  estimatedDurationMinutes: 600,
  stops,
  ...overrides,
});

const makeTrip = (stops = [], overrides = {}) => ({
  _id: TRIP_ID,
  tripCode: 'TRIP-20261208-TL01',
  departureDate: '2026-12-08T00:00:00.000Z',
  departureTime: '22:00',
  arrivalDate: '2026-12-09T00:00:00.000Z',
  arrivalTime: '08:00',
  status: 'scheduled',
  routeId: makeRoute(stops),
  ...overrides,
});

const makeBooking = (overrides = {}) => ({
  _id: BOOKING_ID,
  pnr: 'BUS-20261208-TL999',
  userId: USER_ID,
  bookingStatus: 'confirmed',
  paymentStatus: 'paid',
  boardingPoint: { pointName: 'Majestic', landmark: 'Gate 1', time: '22:00' },
  droppingPoint: { pointName: 'Dadar', landmark: 'Circle', time: '08:00' },
  tripId: { _id: TRIP_ID },
  routeId: { _id: ROUTE_ID },
  ...overrides,
});

describe('Phase 2C.3 Timeline Construction, Normalization & Matching (25 tests)', () => {
  const stdStops = [
    { stopName: 'Dadar', city: 'Mumbai', order: 3, durationOffsetMinutes: 600, distanceFromSourceKm: 980 },
    { stopName: 'Majestic', city: 'Bengaluru', order: 1, durationOffsetMinutes: 0, distanceFromSourceKm: 0 },
    { stopName: 'Pune Plaza', city: 'Pune', order: 2, durationOffsetMinutes: 420, distanceFromSourceKm: 830 },
  ];

  it('1. orders route stops by order without mutating input route array', () => {
    const original = [...stdStops];
    const norm = normalizeRouteStops(original);
    assert.equal(original[0].stopName, 'Dadar'); // unmutated
    assert.deepEqual(
      norm.stops.map((s) => s.stopName),
      ['Majestic', 'Pune Plaza', 'Dadar']
    );
    assert.equal(norm.orderingAmbiguous, false);
  });

  it('2. preserves duplicate stop names and flags hasDuplicateNames', () => {
    const norm = normalizeRouteStops([
      { stopName: 'Highway Stop', city: 'Tumkur', order: 1, landmark: 'North Gate' },
      { stopName: 'Highway Stop', city: 'Hubli', order: 2, landmark: 'South Gate' },
    ]);
    assert.equal(norm.hasDuplicateNames, true);
    assert.equal(norm.stops.length, 2);
  });

  it('3. detects duplicate stop orders and flags orderingAmbiguous', () => {
    const norm = normalizeRouteStops([
      { stopName: 'Stop A', order: 1 },
      { stopName: 'Stop B', order: 1 },
    ]);
    assert.equal(norm.hasDuplicateOrders, true);
    assert.equal(norm.orderingAmbiguous, true);
  });

  it('4. uniquely matches boarding point by exact normalized name', () => {
    const norm = normalizeRouteStops(stdStops);
    const match = matchPointToRouteStops({ pointName: '  majestic ' }, norm.stops);
    assert.equal(match.status, 'matched');
    assert.equal(match.matchedStop.order, 1);
  });

  it('5. uniquely matches dropping point by exact normalized name', () => {
    const norm = normalizeRouteStops(stdStops);
    const match = matchPointToRouteStops({ pointName: 'Dadar' }, norm.stops);
    assert.equal(match.status, 'matched');
    assert.equal(match.matchedStop.order, 3);
  });

  it('6. treats duplicate stop names without unique landmark as ambiguous (never guesses first)', () => {
    const norm = normalizeRouteStops([
      { stopName: 'Bypass', city: 'A', order: 1, landmark: 'East' },
      { stopName: 'Bypass', city: 'B', order: 2, landmark: 'West' },
    ]);
    const amb = matchPointToRouteStops({ pointName: 'Bypass', landmark: '' }, norm.stops);
    assert.equal(amb.status, 'ambiguous');
    assert.equal(amb.matchedStop, null);

    // Landmark disambiguates when unique
    const resolved = matchPointToRouteStops({ pointName: 'Bypass', landmark: 'West' }, norm.stops);
    assert.equal(resolved.status, 'matched');
    assert.equal(resolved.matchedStop.order, 2);
  });

  it('7. preserves unmatched dropping point in unmatchedPoints instead of inserting arbitrarily', () => {
    const trip = makeTrip(stdStops);
    const booking = makeBooking({
      droppingPoint: { pointName: 'Borivali Custom', landmark: 'Bridge', time: '09:15' },
    });
    const tl = buildJourneyTimeline({ booking, trip, route: trip.routeId });
    assert.equal(tl.droppingMatch.status, 'unmatched');
    assert.equal(tl.unmatchedPoints.length, 1);
    assert.equal(tl.unmatchedPoints[0].pointName, 'Borivali Custom');
  });

  it('8. identifies passenger boarding at an intermediate stop (partial route)', () => {
    const trip = makeTrip([
      { stopName: 'Majestic', order: 1, durationOffsetMinutes: 0 },
      { stopName: 'Tumkur', order: 2, durationOffsetMinutes: 90 },
      { stopName: 'Pune Plaza', order: 3, durationOffsetMinutes: 420 },
      { stopName: 'Dadar', order: 4, durationOffsetMinutes: 600 },
    ]);
    const booking = makeBooking({
      boardingPoint: { pointName: 'Tumkur', time: '23:30' },
      droppingPoint: { pointName: 'Dadar', time: '08:00' },
    });
    const tl = buildJourneyTimeline({ booking, trip, route: trip.routeId });
    assert.equal(tl.segment.status, 'verified');
    assert.equal(tl.segment.boardingOrder, 2);
    assert.equal(tl.segment.droppingOrder, 4);
    assert.equal(tl.segment.isPartialRoute, true);
  });

  it('9. identifies passenger dropping before route destination (partial route)', () => {
    const trip = makeTrip(stdStops);
    const booking = makeBooking({
      boardingPoint: { pointName: 'Majestic', time: '22:00' },
      droppingPoint: { pointName: 'Pune Plaza', time: '05:00' },
    });
    const tl = buildJourneyTimeline({ booking, trip, route: trip.routeId });
    assert.equal(tl.segment.status, 'verified');
    assert.equal(tl.segment.droppingOrder, 2);
    assert.equal(tl.segment.isPartialRoute, true);
  });

  it('10. rejects invalid passenger segment ordering when dropping order <= boarding order', () => {
    const norm = normalizeRouteStops(stdStops);
    const seg = derivePassengerSegment(
      matchPointToRouteStops({ pointName: 'Dadar' }, norm.stops),
      matchPointToRouteStops({ pointName: 'Majestic' }, norm.stops),
      norm
    );
    assert.equal(seg.status, 'invalid_order');
  });

  it('11. annotates matched route stops with boarding/dropping badges without duplicate stop entries', () => {
    const trip = makeTrip(stdStops);
    const tl = buildJourneyTimeline({ booking: makeBooking(), trip, route: trip.routeId });
    const stopEntries = tl.entries.filter((e) => e.type === 'route_stop');
    assert.equal(stopEntries.length, 3);
    assert.equal(stopEntries[0].isPassengerBoarding, true);
    assert.equal(stopEntries[2].isPassengerDropping, true);
    assert.equal(tl.unmatchedPoints.length, 0);
  });

  it('12. handles missing route stops gracefully while retaining departure/arrival anchors and unmatched snapshots', () => {
    const trip = makeTrip([]);
    const tl = buildJourneyTimeline({ booking: makeBooking(), trip, route: trip.routeId });
    assert.equal(tl.hasRouteStops, false);
    assert.equal(tl.entries.length, 2); // route_departure + route_arrival
    assert.equal(tl.unmatchedPoints.length, 2);
  });

  it('13. withholds estimates when durationOffsetMinutes is missing', () => {
    const trip = makeTrip([{ stopName: 'Pune Plaza', order: 2 }]);
    const tl = buildJourneyTimeline({ booking: makeBooking(), trip, route: trip.routeId });
    const stop = tl.entries.find((e) => e.stopName === 'Pune Plaza');
    assert.equal(stop.estimateStatus, 'unavailable');
    assert.equal(stop.estimatedMs, null);
  });

  it('14. never converts null or empty-string offsets to zero', () => {
    const trip = makeTrip([
      { stopName: 'Null Stop', order: 1, durationOffsetMinutes: null },
      { stopName: 'Empty Stop', order: 2, durationOffsetMinutes: '' },
    ]);
    const tl = buildJourneyTimeline({ booking: makeBooking(), trip, route: trip.routeId });
    const s1 = tl.entries.find((e) => e.stopName === 'Null Stop');
    const s2 = tl.entries.find((e) => e.stopName === 'Empty Stop');
    assert.equal(s1.estimateStatus, 'unavailable');
    assert.equal(s2.estimateStatus, 'unavailable');
  });

  it('15. withholds suspicious zero offset on intermediate stop (order > 1)', () => {
    const trip = makeTrip([
      { stopName: 'Majestic', order: 1, durationOffsetMinutes: 0 },
      { stopName: 'Pune Plaza', order: 2, durationOffsetMinutes: 0 },
    ]);
    const tl = buildJourneyTimeline({ booking: makeBooking(), trip, route: trip.routeId });
    const mid = tl.entries.find((e) => e.stopName === 'Pune Plaza');
    assert.equal(mid.estimateStatus, 'suspicious_zero');
    assert.equal(mid.estimatedMs, null);
  });

  it('16. rejects negative offsets', () => {
    const trip = makeTrip([{ stopName: 'Majestic', order: 1, durationOffsetMinutes: -30 }]);
    const tl = buildJourneyTimeline({ booking: makeBooking(), trip, route: trip.routeId });
    assert.equal(tl.entries.find((e) => e.type === 'route_stop').estimateStatus, 'negative');
  });

  it('17. rejects offsets exceeding scheduled trip duration', () => {
    const trip = makeTrip([{ stopName: 'Far Stop', order: 2, durationOffsetMinutes: 750 }]);
    const tl = buildJourneyTimeline({ booking: makeBooking(), trip, route: trip.routeId });
    assert.equal(tl.entries.find((e) => e.type === 'route_stop').estimateStatus, 'beyond_duration');
  });

  it('18. preserves route order and withholds estimate when offset conflicts with preceding stop order', () => {
    const trip = makeTrip([
      { stopName: 'Majestic', order: 1, durationOffsetMinutes: 0 },
      { stopName: 'Stop 2', order: 2, durationOffsetMinutes: 300 },
      { stopName: 'Stop 3', order: 3, durationOffsetMinutes: 200 },
    ]);
    const tl = buildJourneyTimeline({ booking: makeBooking(), trip, route: trip.routeId });
    const stops = tl.entries.filter((e) => e.type === 'route_stop');
    assert.deepEqual(stops.map((s) => s.stopName), ['Majestic', 'Stop 2', 'Stop 3']);
    assert.equal(stops[2].estimateStatus, 'order_conflict');
    assert.equal(stops[2].estimatedMs, null);
  });

  it('19. calculates overnight journey stop estimates across midnight accurately', () => {
    const trip = makeTrip(stdStops);
    const tl = buildJourneyTimeline({ booking: makeBooking(), trip, route: trip.routeId });
    const pune = tl.entries.find((e) => e.stopName === 'Pune Plaza');
    const expectedMs = parseIndianScheduledDateTime('2026-12-08', '22:00') + 420 * 60000;
    assert.equal(pune.estimatedMs, expectedMs);
    assert.match(pune.estimatedLabel, /9 Dec 2026/);
  });

  it('20. supports multi-day (> 24h) journeys with calendar dates', () => {
    const trip = makeTrip(
      [{ stopName: 'Day2 Stop', order: 2, durationOffsetMinutes: 1800 }],
      {
        departureDate: '2026-12-08T00:00:00.000Z',
        departureTime: '18:00',
        arrivalDate: '2026-12-10T00:00:00.000Z',
        arrivalTime: '09:00',
      }
    );
    const tl = buildJourneyTimeline({ booking: makeBooking(), trip, route: trip.routeId });
    const stop = tl.entries.find((e) => e.stopName === 'Day2 Stop');
    assert.match(stop.estimatedLabel, /10 Dec 2026/);
  });

  it('21. computes timeline timestamps in Asia/Kolkata independent of browser timezone', () => {
    const trip = makeTrip(stdStops);
    const tl = buildJourneyTimeline({ booking: makeBooking(), trip, route: trip.routeId });
    const dep = tl.entries.find((e) => e.type === 'route_departure');
    assert.equal(dep.scheduledMs, Date.UTC(2026, 11, 8, 16, 30, 0, 0));
  });

  it('22. keeps dateless boarding/dropping clock times literal when unmatched', () => {
    const trip = makeTrip([]);
    const tl = buildJourneyTimeline({
      booking: makeBooking({ boardingPoint: { pointName: 'Custom Stop', time: '00:45' } }),
      trip,
      route: trip.routeId,
    });
    assert.equal(tl.unmatchedPoints[0].timeNote, '00:45 IST (Scheduled clock time)');
  });

  it('23. flags clock-time discrepancy when booking clock time differs from matched route estimate', () => {
    const trip = makeTrip(stdStops);
    const booking = makeBooking({
      boardingPoint: { pointName: 'Pune Plaza', time: '05:30' }, // offset 420m from 22:00 is 05:00
    });
    const tl = buildJourneyTimeline({ booking, trip, route: trip.routeId });
    const pune = tl.entries.find((e) => e.stopName === 'Pune Plaza');
    assert.equal(pune.clockTimeDiscrepancy, true);
    assert.equal(pune.passengerClockTime, '05:30');
  });

  it('24. builds historical schedule on cancelled booking without suppressing timeline visibility', () => {
    const trip = makeTrip(stdStops);
    const booking = makeBooking({ bookingStatus: 'cancelled', cancellation: { isCancelled: true } });
    const status = deriveJourneyStatus({ booking, trip });
    const tl = buildJourneyTimeline({ booking, trip, route: trip.routeId, journeyStatus: status });
    assert.equal(status.isCancelled, true);
    assert.equal(tl.entries.length, 5);
  });

  it('25. preserves scheduled timeline on completed trip', () => {
    const trip = makeTrip(stdStops, { status: 'completed' });
    const status = deriveJourneyStatus({ booking: makeBooking(), trip });
    const tl = buildJourneyTimeline({ booking: makeBooking(), trip, route: trip.routeId, journeyStatus: status });
    assert.equal(status.key, 'trip_completed');
    assert.equal(tl.entries.length, 5);
  });
});

describe('Phase 2C.3 Map Integration & Coordinate Selection (12 tests)', () => {
  it('1. accepts valid stored coordinates on route stops', () => {
    const route = makeRoute([
      { stopName: 'Pune Plaza', order: 1, lat: 18.5204, lon: 73.8567 },
    ]);
    const mapData = selectVerifiedJourneyMapData({ route });
    assert.equal(mapData.hasAnyCoordinates, true);
    assert.equal(mapData.stops.length, 1);
    assert.equal(mapData.isCityPreviewOnly, false);
  });

  it('2. rejects invalid latitude/longitude pairs', () => {
    const route = makeRoute([
      { stopName: 'Bad Stop', order: 1, lat: 999, lon: 73.8 },
    ]);
    const mapData = selectVerifiedJourneyMapData({ route });
    assert.equal(mapData.hasAnyCoordinates, false);
    assert.equal(mapData.stops.length, 0);
  });

  it('3. handles missing coordinates with honest unmapped state', () => {
    const route = makeRoute([{ stopName: 'Pune Plaza', order: 1 }]);
    const mapData = selectVerifiedJourneyMapData({ route });
    assert.equal(mapData.hasAnyCoordinates, false);
    assert.equal(mapData.unmappedStopsCount, 1);
  });

  it('4. accepts matching stored Photon origin/destination city coordinates', () => {
    const route = makeRoute([]);
    const mapData = selectVerifiedJourneyMapData({
      route,
      storedPhotonLocations: {
        source: { city: 'Bengaluru', state: 'Karnataka', lat: 12.9716, lon: 77.5946 },
        destination: { city: 'Mumbai', state: 'Maharashtra', lat: 19.076, lon: 72.8777 },
      },
    });
    assert.equal(mapData.hasAnyCoordinates, true);
    assert.equal(mapData.isCityPreviewOnly, true);
    assert.match(mapData.origin.name, /City center preview/);
  });

  it('5. rejects unrelated cached Photon search locations', () => {
    const route = makeRoute([]);
    const mapData = selectVerifiedJourneyMapData({
      route,
      storedPhotonLocations: {
        source: { city: 'Delhi', state: 'Delhi', lat: 28.6139, lon: 77.209 },
        destination: { city: 'Jaipur', state: 'Rajasthan', lat: 26.9124, lon: 75.7873 },
      },
    });
    assert.equal(mapData.hasAnyCoordinates, false);
  });

  it('6. rejects Photon locations with contradictory state identity', () => {
    const route = makeRoute([]);
    const mapData = selectVerifiedJourneyMapData({
      route,
      storedPhotonLocations: {
        source: { city: 'Bengaluru', state: 'Tamil Nadu', lat: 12.9716, lon: 77.5946 },
        destination: null,
      },
    });
    assert.equal(mapData.origin, null);
    assert.equal(mapData.hasAnyCoordinates, false);
  });

  it('7. labels origin/destination-only preview explicitly as straight-line city preview', () => {
    const mapData = selectVerifiedJourneyMapData({
      route: makeRoute([{ stopName: 'Mid', order: 1 }]),
      storedPhotonLocations: {
        source: { city: 'Bengaluru', state: 'Karnataka', lat: 12.97, lon: 77.59 },
        destination: { city: 'Mumbai', state: 'Maharashtra', lat: 19.07, lon: 72.87 },
      },
    });
    assert.match(mapData.disclaimerNote, /City-level straight-line preview/i);
  });

  it('8. preserves unmapped intermediate stops count when origin/destination preview exists', () => {
    const mapData = selectVerifiedJourneyMapData({
      route: makeRoute([{ stopName: 'Mid 1', order: 1 }, { stopName: 'Mid 2', order: 2 }]),
      storedPhotonLocations: {
        source: { city: 'Bengaluru', lat: 12.97, lon: 77.59 },
        destination: null,
      },
    });
    assert.equal(mapData.unmappedStopsCount, 2);
    assert.equal(mapData.stops.length, 0);
  });

  it('9. never fabricates intermediate markers when coords are missing', () => {
    const mapData = selectVerifiedJourneyMapData({ route: makeRoute([{ stopName: 'Mid', order: 1 }]) });
    assert.equal(mapData.stops.length, 0);
    assert.equal(mapData.origin, null);
    assert.equal(mapData.destination, null);
  });

  it('10. JourneyMapSection provides an explanatory fallback when coordinates are absent', () => {
    const src = readSource('components/journey/JourneyMapSection.jsx');
    assert.ok(src.includes('Geographic Coordinates Unavailable'));
  });

  it('11. JourneyMapSection does not trigger automatic Photon geocoding calls on load', () => {
    const src = readSource('components/journey/JourneyMapSection.jsx');
    assert.equal(src.includes('searchIndianLocations'), false);
    assert.equal(src.includes('photonLocation'), false);
  });

  it('12. JourneyMapSection reuses existing LazyRouteMap directly', () => {
    const src = readSource('components/journey/JourneyMapSection.jsx');
    assert.ok(src.includes("import LazyRouteMap from '../map/LazyRouteMap'"));
  });
});

describe('Phase 2C.3 Countdowns & Status Transitions (10 tests)', () => {
  const depMs = parseIndianScheduledDateTime('2026-12-08', '22:00');
  const arrMs = parseIndianScheduledDateTime('2026-12-09', '08:00');

  it('1. upcoming scheduled departure (> 2h) computes deterministic countdown', () => {
    const st = deriveJourneyStatus({ booking: makeBooking(), trip: makeTrip(), nowMs: depMs - 5 * 3600000 });
    assert.equal(st.key, 'upcoming');
    assert.equal(st.countdownLabel, '5h 0m');
  });

  it('2. boarding approaching exact 2h boundary triggers boarding_approaching', () => {
    const st = deriveJourneyStatus({ booking: makeBooking(), trip: makeTrip(), nowMs: depMs - 2 * 3600000 });
    assert.equal(st.key, 'boarding_approaching');
    assert.equal(st.countdownLabel, '2h 0m');
  });

  it('3. exact departure boundary transitions from countdown to scheduled_departure_passed with zero negative countdown', () => {
    const st = deriveJourneyStatus({ booking: makeBooking(), trip: makeTrip(), nowMs: depMs });
    assert.equal(st.key, 'scheduled_departure_passed');
    assert.equal(st.countdownMs, null);
    assert.equal(st.countdownLabel, '');
  });

  it('4. scheduled departure passed never claims physical departure', () => {
    const st = deriveJourneyStatus({ booking: makeBooking(), trip: makeTrip(), nowMs: depMs + 30 * 60000 });
    assert.equal(st.key, 'scheduled_departure_passed');
    assert.match(st.description, /not tracked/i);
  });

  it('5. scheduled arrival passed without backend completion surfaces elapsed notice instead of completed', () => {
    const st = deriveJourneyStatus({ booking: makeBooking(), trip: makeTrip({ status: 'scheduled' }), nowMs: arrMs + 1000 });
    assert.equal(st.key, 'scheduled_departure_passed');
    assert.equal(st.scheduledArrivalPassed, true);
    assert.match(st.scheduledWindowElapsedNotice, /not independently verified/i);
  });

  it('6. backend in-transit status displays Trip Marked In Transit', () => {
    const st = deriveJourneyStatus({ booking: makeBooking(), trip: makeTrip([], { status: 'in-transit' }), nowMs: depMs + 60000 });
    assert.equal(st.key, 'trip_in_transit');
    assert.equal(st.label, 'Trip Marked In Transit');
  });

  it('7. cancellation takes precedence over active trip and countdowns', () => {
    const st = deriveJourneyStatus({
      booking: makeBooking({ bookingStatus: 'cancelled', cancellation: { isCancelled: true } }),
      trip: makeTrip({ status: 'boarding' }),
      nowMs: depMs - 600000,
    });
    assert.equal(st.key, 'booking_cancelled');
    assert.equal(st.countdownLabel, '');
  });

  it('8. invalid schedule yields status_unavailable', () => {
    const st = deriveJourneyStatus({
      booking: makeBooking(),
      trip: makeTrip([], { departureDate: '2026-02-30' }),
      nowMs: depMs,
    });
    assert.equal(st.key, 'status_unavailable');
  });

  it('9. overview distinguishes route origin departure countdown from passenger boarding stop', () => {
    const src = readSource('components/journey/JourneyOverview.jsx');
    assert.ok(src.includes('Time until scheduled route departure:'));
    assert.ok(src.includes('verify your own boarding stop time below'));
  });

  it('10. countdown recomputes cleanly from Date.now() delta after background tab throttling', () => {
    const t1 = deriveJourneyStatus({ booking: makeBooking(), trip: makeTrip(), nowMs: depMs - 3 * 3600000 });
    const t2 = deriveJourneyStatus({ booking: makeBooking(), trip: makeTrip(), nowMs: depMs - 90 * 60000 });
    assert.equal(t1.countdownLabel, '3h 0m');
    assert.equal(t2.countdownLabel, '1h 30m');
  });
});

describe('Phase 2C.3 Focus/Visibility Refresh & Request Lifecycle (12 tests)', () => {
  it('1. enforces minimum cooldown between automatic focus/visibility refreshes', () => {
    const guard = createFocusRefreshGuard({ minCooldownMs: 30000 });
    assert.equal(guard.canTriggerAutoRefresh({ nowMs: 1000, isVisible: true, isEligibleActive: true }), true);
    assert.equal(guard.begin(1000), true);
    guard.end();

    assert.equal(guard.canTriggerAutoRefresh({ nowMs: 15000, isVisible: true, isEligibleActive: true }), false);
    assert.equal(guard.canTriggerAutoRefresh({ nowMs: 31000, isVisible: true, isEligibleActive: true }), true);
  });

  it('2. blocks duplicate focus and visibility events firing in the same tick', () => {
    const guard = createFocusRefreshGuard({ minCooldownMs: 30000 });
    assert.equal(guard.begin(5000), true);
    assert.equal(guard.canTriggerAutoRefresh({ nowMs: 5000, isVisible: true, isEligibleActive: true }), false);
    assert.equal(guard.begin(5000), false);
    guard.end();
  });

  it('3. prevents overlapping refresh cycles while one is in flight', () => {
    const guard = createFocusRefreshGuard({ minCooldownMs: 0 });
    assert.equal(guard.begin(1000), true);
    assert.equal(guard.isInFlight(), true);
    assert.equal(guard.canTriggerAutoRefresh({ nowMs: 2000, isVisible: true, isEligibleActive: true }), false);
    guard.end();
    assert.equal(guard.isInFlight(), false);
  });

  it('4. manual refresh shares synchronous lock guard with automatic focus refresh', () => {
    const guard = createFocusRefreshGuard({ minCooldownMs: 30000 });
    assert.equal(guard.begin(10000), true); // e.g. manual refresh in flight
    assert.equal(guard.canTriggerAutoRefresh({ nowMs: 10001, isVisible: true, isEligibleActive: true }), false);
    guard.end();
  });

  it('5. unmount invalidates focus guard and coordinator channels', async () => {
    const scopeKey = buildJourneyScopeKey({ bookingId: BOOKING_ID, userId: USER_ID });
    const coord = createManagementAsyncCoordinator(scopeKey);
    const guard = createFocusRefreshGuard({ minCooldownMs: 30000 });
    const d = createDeferred();

    const p = coord.runRead({ scopeKey, channel: 'journey-booking', fetchFn: () => d.promise });
    coord.deactivate();
    guard.setMounted(false);

    d.resolve({ data: { booking: makeBooking() } });
    const res = await p;
    assert.equal(res.ok, false);
    assert.equal(guard.canTriggerAutoRefresh({ nowMs: 99999, isVisible: true, isEligibleActive: true }), false);
  });

  it('6. StrictMode deactivate then reactivate discards pre-remount reads', async () => {
    const scopeKey = buildJourneyScopeKey({ bookingId: BOOKING_ID, userId: USER_ID });
    const coord = createManagementAsyncCoordinator(scopeKey);
    const dOld = createDeferred();

    const pOld = coord.runRead({ scopeKey, channel: 'journey-trip-route', fetchFn: () => dOld.promise });
    coord.deactivate();
    coord.activate(scopeKey);
    dOld.resolve({ data: { trip: makeTrip() } });

    const rOld = await pOld;
    assert.equal(rOld.ok, false);
    assert.equal(rOld.supersededByNewerRead, false);
  });

  it('7. rejects old trip record if booking associated tripId changes on refresh', () => {
    const refreshedBooking = makeBooking({ tripId: { _id: '65f900000000000000009999' } });
    const oldTrip = makeTrip();
    const composed = composeJourneyRecord({ booking: refreshedBooking, trip: oldTrip, expectedBookingId: BOOKING_ID });
    assert.equal(composed.tripMismatch, true);
    assert.equal(composed.trip._id, '65f900000000000000009999');
  });

  it('8. older active trip response cannot overwrite newer cancelled booking status', () => {
    const cancelledBooking = makeBooking({ bookingStatus: 'cancelled', cancellation: { isCancelled: true } });
    const olderActiveTrip = makeTrip([], { status: 'scheduled' });
    const st = deriveJourneyStatus({ booking: cancelledBooking, trip: olderActiveTrip });
    assert.equal(st.key, 'booking_cancelled');
    assert.equal(st.isActiveJourney, false);
  });

  it('9. transient refresh failure preserves prior booking and surfaces stale-data warning in page code', () => {
    const pageSrc = readSource('pages/customer/JourneyCompanionPage.jsx');
    assert.ok(pageSrc.includes('Showing previously loaded details, which may be outdated.'));
  });

  it('10. access revocation (400/403/404) clears previously loaded private booking/trip data', () => {
    const pageSrc = readSource('pages/customer/JourneyCompanionPage.jsx');
    assert.ok(pageSrc.includes('const accessRevoked = errStatus === 400 || errStatus === 403 || errStatus === 404;'));
    assert.ok(pageSrc.includes('booking: accessRevoked ? null : prev.booking'));
    assert.ok(pageSrc.includes('trip: accessRevoked ? null : prev.trip'));
  });

  it('11. independent booking and trip channels resolve without invalidating one another', async () => {
    const scopeKey = buildJourneyScopeKey({ bookingId: BOOKING_ID, userId: USER_ID });
    const coord = createManagementAsyncCoordinator(scopeKey);
    const d1 = createDeferred();
    const d2 = createDeferred();

    const p1 = coord.runRead({ scopeKey, channel: 'journey-booking', fetchFn: () => d1.promise });
    const p2 = coord.runRead({ scopeKey, channel: 'journey-trip-route', fetchFn: () => d2.promise });

    d2.resolve({ data: { trip: makeTrip() } });
    d1.resolve({ data: { booking: makeBooking() } });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
  });

  it('12. interval tick in JourneyCompanionPage only updates local clock without calling API polling', () => {
    const pageSrc = readSource('pages/customer/JourneyCompanionPage.jsx');
    const intervalIdx = pageSrc.indexOf('setInterval(() => {');
    assert.ok(intervalIdx !== -1);
    const intervalBlock = pageSrc.slice(intervalIdx, intervalIdx + 120);
    assert.ok(intervalBlock.includes('setNowMs(Date.now())'));
    assert.equal(intervalBlock.includes('loadJourney'), false);
    assert.equal(intervalBlock.includes('getJourney'), false);
  });
});
