import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createJourneyApi } from '../src/services/journeyApi.js';
import { createManagementAsyncCoordinator } from '../src/utils/foodManagementController.js';
import { deriveJourneyGuidance } from '../src/utils/journeyGuidance.js';
import {
  buildJourneyScopeKey,
  classifyJourneyOwnership,
  composeJourneyRecord,
  computeScheduledDurationMinutes,
  deriveJourneyStatus,
  formatBoardingDroppingPointSummary,
  formatCountdownDuration,
  getSafeRefundPresentation,
  isJourneyTripVerified,
  parseIndianCalendarDate,
  parseIndianClockTime,
  parseIndianScheduledDateTime,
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

const BOOKING_ID = '65f900000000000000000501';
const TRIP_ID = '65f900000000000000000601';
const ROUTE_ID = '65f900000000000000000701';
const USER_ID = '65f900000000000000000801';
const OTHER_USER_ID = '65f900000000000000000802';

const makeBooking = (overrides = {}) => ({
  _id: BOOKING_ID,
  pnr: 'BUS-20261208-ABCD1234',
  userId: USER_ID,
  bookingStatus: 'confirmed',
  paymentStatus: 'paid',
  totalSeats: 2,
  passengers: [
    { seatNumber: 'L1', name: 'Asha Rao', age: 29, gender: 'female', fare: 850 },
    { seatNumber: 'L2', name: 'Vikram Rao', age: 31, gender: 'male', fare: 850 },
  ],
  boardingPoint: { pointName: 'Majestic Terminal', landmark: 'Gate 3', time: '22:00' },
  droppingPoint: { pointName: 'Dadar East', landmark: 'TT Circle', time: '06:30' },
  tripId: {
    _id: TRIP_ID,
    tripCode: 'TRIP-20261208-AB12',
    departureDate: '2026-12-08T00:00:00.000Z',
    departureTime: '22:00',
    arrivalDate: '2026-12-09T00:00:00.000Z',
    arrivalTime: '06:30',
    status: 'scheduled',
  },
  routeId: {
    _id: ROUTE_ID,
    sourceCity: 'Bengaluru',
    destinationCity: 'Mumbai',
  },
  busId: { name: 'Volvo 9600', busType: 'Volvo Multi-Axle', busNumber: 'KA01AB1234' },
  operatorId: { name: 'GreenLine Travels' },
  ...overrides,
});

const makeTrip = (overrides = {}) => ({
  _id: TRIP_ID,
  tripCode: 'TRIP-20261208-AB12',
  departureDate: '2026-12-08T00:00:00.000Z',
  departureTime: '22:00',
  arrivalDate: '2026-12-09T00:00:00.000Z',
  arrivalTime: '06:30',
  status: 'scheduled',
  foodPreorderEnabled: true,
  routeId: {
    _id: ROUTE_ID,
    sourceCity: 'Bengaluru',
    destinationCity: 'Mumbai',
    stops: [
      { stopName: 'Majestic Terminal', city: 'Bengaluru', order: 1, durationOffsetMinutes: 0 },
      { stopName: 'Pune Expressway Plaza', city: 'Pune', order: 2, durationOffsetMinutes: 360 },
      { stopName: 'Dadar East', city: 'Mumbai', order: 3, durationOffsetMinutes: 510 },
    ],
  },
  ...overrides,
});

describe('Phase 2C.2 Journey API Integration', () => {
  it('calls exact booking and trip endpoints with URL encoding and AbortSignal, and extracts data', async () => {
    const calls = [];
    const controller = new AbortController();
    const apiMock = {
      get: async (url, config) => {
        calls.push({ url, config });
        if (url.startsWith('/bookings/')) {
          return { data: { success: true, message: 'ok', data: { booking: makeBooking() } } };
        }
        return { data: { success: true, message: 'ok', data: { trip: makeTrip() } } };
      },
    };
    const journeyApi = createJourneyApi(apiMock);

    const bRes = await journeyApi.getJourneyBookingById(BOOKING_ID, { signal: controller.signal });
    const tRes = await journeyApi.getJourneyTripById(TRIP_ID, { signal: controller.signal });

    assert.equal(calls[0].url, `/bookings/${BOOKING_ID}`);
    assert.equal(calls[0].config.signal, controller.signal);
    assert.equal(bRes.data.booking._id, BOOKING_ID);

    assert.equal(calls[1].url, `/trips/${TRIP_ID}`);
    assert.equal(calls[1].config.signal, controller.signal);
    assert.equal(tRes.data.trip._id, TRIP_ID);
  });

  it('rejects empty identifiers locally without network calls and rejects malformed/mismatched responses', async () => {
    let networkCalls = 0;
    const journeyApi = createJourneyApi({
      get: async (url) => {
        networkCalls += 1;
        if (url.includes('malformed')) {
          return { data: { success: true, data: {} } };
        }
        if (url.includes('mismatch-booking')) {
          return { data: { success: true, data: { booking: makeBooking({ _id: 'other-id' }) } } };
        }
        return { data: { success: true, data: { trip: makeTrip({ _id: 'other-trip' }) } } };
      },
    });

    await assert.rejects(() => journeyApi.getJourneyBookingById('   '), (err) => err.status === 400);
    await assert.rejects(() => journeyApi.getJourneyTripById(''), (err) => err.status === 400);
    assert.equal(networkCalls, 0);

    await assert.rejects(() => journeyApi.getJourneyBookingById('malformed'), (err) => err.status === 502);
    await assert.rejects(() => journeyApi.getJourneyBookingById('mismatch-booking'), /did not match/i);
    await assert.rejects(() => journeyApi.getJourneyTripById('mismatch-trip'), /did not match/i);
  });

  it('marks aborted requests cleanly and does not auto-retry failed requests', async () => {
    let attempts = 0;
    const journeyApi = createJourneyApi({
      get: async () => {
        attempts += 1;
        if (attempts === 1) {
          const err = new Error('canceled');
          err.code = 'ERR_CANCELED';
          throw err;
        }
        const serverErr = new Error('Server failure');
        serverErr.response = { status: 500, data: { message: 'Temporary server error' } };
        throw serverErr;
      },
    });

    await assert.rejects(() => journeyApi.getJourneyBookingById(BOOKING_ID), (err) => err.isAborted === true);
    await assert.rejects(() => journeyApi.getJourneyBookingById(BOOKING_ID), (err) => err.status === 500);
    assert.equal(attempts, 2);
  });
});

describe('Phase 2C.2 Ownership, Eligibility & Status Precedence', () => {
  it('distinguishes booking owner, authorized non-owner (admin/operator), and unknown ownership safely', () => {
    const booking = makeBooking();

    const ownerResult = classifyJourneyOwnership(booking, { _id: USER_ID, role: 'customer' });
    assert.equal(ownerResult.kind, 'owner');
    assert.equal(ownerResult.canAccessPassengerFood, true);
    assert.equal(ownerResult.canPersistChecklist, true);

    const adminResult = classifyJourneyOwnership(booking, { _id: OTHER_USER_ID, role: 'admin' });
    assert.equal(adminResult.kind, 'authorized_non_owner');
    assert.equal(adminResult.canAccessPassengerFood, false);
    assert.equal(adminResult.canPersistChecklist, false);

    const opResult = classifyJourneyOwnership(booking, { _id: OTHER_USER_ID, role: 'operator' });
    assert.equal(opResult.kind, 'authorized_non_owner');
    assert.equal(opResult.canAccessPassengerFood, false);

    const unknownResult = classifyJourneyOwnership(makeBooking({ userId: undefined }), {
      _id: USER_ID,
      role: 'customer',
    });
    assert.equal(unknownResult.kind, 'unknown');
    assert.equal(unknownResult.canAccessPassengerFood, false);
    assert.equal(unknownResult.canPersistChecklist, false);
  });

  it('derives every booking/trip status accurately and enforces strict cancellation/payment precedence', () => {
    const depMs = parseIndianScheduledDateTime('2026-12-08', '22:00');
    const arrMs = parseIndianScheduledDateTime('2026-12-09', '06:30');

    // Upcoming (> 2h before departure)
    const upcoming = deriveJourneyStatus({
      booking: makeBooking(),
      trip: makeTrip(),
      nowMs: depMs - 4 * 60 * 60 * 1000,
    });
    assert.equal(upcoming.key, 'upcoming');
    assert.equal(upcoming.isActiveJourney, true);
    assert.equal(upcoming.isRouteDepartureCountdown, true);

    // Boarding approaching (<= 2h before departure)
    const approaching = deriveJourneyStatus({
      booking: makeBooking(),
      trip: makeTrip(),
      nowMs: depMs - 45 * 60 * 1000,
    });
    assert.equal(approaching.key, 'boarding_approaching');
    assert.equal(approaching.countdownLabel, '45m');

    // Scheduled departure passed (even after scheduled arrival time, never assumes departure or completion)
    const afterArrival = deriveJourneyStatus({
      booking: makeBooking(),
      trip: makeTrip({ status: 'scheduled' }),
      nowMs: arrMs + 60 * 60 * 1000,
    });
    assert.equal(afterArrival.key, 'scheduled_departure_passed');
    assert.notEqual(afterArrival.key, 'trip_completed');
    assert.match(afterArrival.description, /not tracked/i);

    // Trip marked in transit
    const inTransit = deriveJourneyStatus({
      booking: makeBooking(),
      trip: makeTrip({ status: 'in-transit' }),
      nowMs: depMs + 60 * 60 * 1000,
    });
    assert.equal(inTransit.key, 'trip_in_transit');

    // Trip completed
    const completed = deriveJourneyStatus({
      booking: makeBooking(),
      trip: makeTrip({ status: 'completed' }),
      nowMs: arrMs + 60 * 60 * 1000,
    });
    assert.equal(completed.key, 'trip_completed');
    assert.equal(completed.isActiveJourney, false);
    assert.equal(completed.isHistorical, true);

    // Unknown trip status never becomes upcoming
    assert.equal(
      deriveJourneyStatus({ booking: makeBooking(), trip: makeTrip({ status: 'mystery' }), nowMs: depMs - 500000 }).key,
      'status_unavailable'
    );

    // Pending / Failed / Refunded / Unknown payment states override trip schedule
    assert.equal(
      deriveJourneyStatus({
        booking: makeBooking({ bookingStatus: 'pending', paymentStatus: 'pending' }),
        trip: makeTrip({ status: 'in-transit' }),
        nowMs: depMs,
      }).key,
      'payment_pending'
    );
    assert.equal(
      deriveJourneyStatus({
        booking: makeBooking({ bookingStatus: 'failed', paymentStatus: 'failed' }),
        trip: makeTrip({ status: 'in-transit' }),
        nowMs: depMs,
      }).key,
      'booking_failed'
    );
    assert.equal(
      deriveJourneyStatus({
        booking: makeBooking({ paymentStatus: 'refunded' }),
        trip: makeTrip({ status: 'scheduled' }),
        nowMs: depMs - 500000,
      }).key,
      'booking_not_eligible'
    );
    assert.equal(
      deriveJourneyStatus({
        booking: makeBooking({ paymentStatus: 'partially_refunded' }),
        trip: makeTrip({ status: 'scheduled' }),
        nowMs: depMs - 500000,
      }).key,
      'booking_not_eligible'
    );
    assert.equal(
      deriveJourneyStatus({
        booking: makeBooking({ paymentStatus: 'unknown_pay' }),
        trip: makeTrip({ status: 'scheduled' }),
        nowMs: depMs - 500000,
      }).key,
      'booking_not_eligible'
    );

    // Cancellation precedence over active trip
    const cancelledBooking = deriveJourneyStatus({
      booking: makeBooking({
        bookingStatus: 'cancelled',
        cancellation: { isCancelled: true, refundStatus: 'pending', refundAmount: 800, cancellationCharge: 100 },
      }),
      trip: makeTrip({ status: 'in-transit' }),
      nowMs: depMs,
    });
    assert.equal(cancelledBooking.key, 'booking_cancelled');
    assert.equal(cancelledBooking.isActiveJourney, false);

    // Trip cancelled while booking confirmed -> conflict surfaced + suppressed
    const cancelledTrip = deriveJourneyStatus({
      booking: makeBooking(),
      trip: makeTrip({ status: 'cancelled' }),
      nowMs: depMs - 500000,
    });
    assert.equal(cancelledTrip.key, 'trip_cancelled');
    assert.equal(cancelledTrip.hasConflict, true);
    assert.equal(cancelledTrip.isActiveJourney, false);
  });

  it('presents refund and reconciliation statuses honestly without claiming completed refunds on cancellation alone', () => {
    const pendingRefund = getSafeRefundPresentation(
      makeBooking({
        bookingStatus: 'cancelled',
        cancellation: { isCancelled: true, refundStatus: 'pending', refundAmount: 1000, cancellationCharge: 100 },
      })
    );
    assert.equal(pendingRefund.isCancelled, true);
    assert.match(pendingRefund.refundLabel, /pending/i);

    const processedRefund = getSafeRefundPresentation(
      makeBooking({
        bookingStatus: 'cancelled',
        cancellation: { isCancelled: true, refundStatus: 'processed', refundAmount: 1000, cancellationCharge: 100 },
      })
    );
    assert.match(processedRefund.refundLabel, /Simulated refund recorded/i);
  });
});

describe('Phase 2C.6 Trip refresh verification', () => {
  const nowMs = parseIndianScheduledDateTime('2026-12-08', '18:00');

  it('treats an overlapping refresh as unverified and ignores stale supplemental active or cancelled status', () => {
    const activeBooking = makeBooking();
    const pendingState = {
      booking: activeBooking,
      trip: makeTrip({ status: 'scheduled' }),
      tripVerified: true,
      loadingTrip: true,
    };
    assert.equal(isJourneyTripVerified(pendingState), false);

    const pendingStatus = deriveJourneyStatus({
      booking: activeBooking,
      trip: makeTrip({ status: 'in-transit' }),
      tripVerified: isJourneyTripVerified(pendingState),
      nowMs,
    });
    assert.equal(pendingStatus.key, 'status_unavailable');
    assert.equal(pendingStatus.isActiveJourney, false);
    const pendingGuidance = deriveJourneyGuidance({
      booking: activeBooking,
      trip: makeTrip({ status: 'in-transit' }),
      journeyStatus: pendingStatus,
      ownershipVerified: true,
      bookingFresh: true,
      tripFresh: isJourneyTripVerified(pendingState),
      foodOrders: [{ _id: 'ready-order', status: 'ready_for_pickup' }],
      foodFresh: true,
      pickupAssociations: [
        { orderId: 'ready-order', estimatedPickupMs: nowMs + 60_000 },
      ],
    });
    assert.deepEqual(pendingGuidance.map((item) => item.id), ['journey-status-unavailable']);

    const staleCancellation = deriveJourneyStatus({
      booking: activeBooking,
      trip: makeTrip({ status: 'cancelled' }),
      tripVerified: false,
      nowMs,
    });
    assert.equal(staleCancellation.key, 'status_unavailable');

    const currentCancellation = deriveJourneyStatus({
      booking: makeBooking({
        tripId: { ...makeBooking().tripId, status: 'cancelled' },
      }),
      trip: makeTrip({ status: 'scheduled' }),
      tripVerified: false,
      nowMs,
    });
    assert.equal(currentCancellation.key, 'trip_cancelled');
    assert.equal(currentCancellation.isActiveJourney, false);

    const currentCompletion = deriveJourneyStatus({
      booking: makeBooking({
        tripId: { ...makeBooking().tripId, status: 'completed' },
      }),
      trip: makeTrip({ status: 'scheduled' }),
      tripVerified: false,
      nowMs,
    });
    assert.equal(currentCompletion.key, 'trip_completed');
  });

  it('keeps failed refreshes inactive and restores eligibility only after current trip verification', () => {
    const booking = makeBooking();
    const failedState = {
      booking,
      trip: makeTrip({ status: 'scheduled' }),
      tripVerified: false,
      tripError: 'Schedule request failed.',
    };
    assert.equal(isJourneyTripVerified(failedState), false);
    assert.equal(
      deriveJourneyStatus({
        booking,
        trip: makeTrip({ status: 'scheduled' }),
        tripVerified: isJourneyTripVerified(failedState),
        nowMs,
      }).key,
      'status_unavailable'
    );

    const recoveredState = {
      booking,
      trip: makeTrip({ status: 'scheduled' }),
      tripVerified: true,
    };
    assert.equal(isJourneyTripVerified(recoveredState), true);
    const recoveredStatus = deriveJourneyStatus({
      booking,
      trip: makeTrip({ status: 'scheduled' }),
      tripVerified: isJourneyTripVerified(recoveredState),
      nowMs,
    });
    assert.equal(recoveredStatus.key, 'upcoming');
    assert.equal(recoveredStatus.isActiveJourney, true);

    assert.equal(isJourneyTripVerified({ ...recoveredState, refreshWarning: 'Booking refresh failed.' }), false);
    assert.equal(isJourneyTripVerified({ ...recoveredState, loadingBooking: true }), false);
    assert.equal(
      isJourneyTripVerified({
        ...recoveredState,
        booking: makeBooking({ tripId: null }),
      }),
      false
    );
  });

  it('rejects a superseded trip response and accepts only the current channel response', async () => {
    const coordinator = createManagementAsyncCoordinator('journey-scope');
    const oldRequest = createDeferred();
    const currentRequest = createDeferred();
    const oldRead = coordinator.runRead({
      channel: 'journey-trip-route',
      fetchFn: () => oldRequest.promise,
    });
    const currentRead = coordinator.runRead({
      channel: 'journey-trip-route',
      fetchFn: () => currentRequest.promise,
    });

    oldRequest.resolve({ trip: makeTrip({ status: 'cancelled' }) });
    const staleResult = await oldRead;
    assert.equal(staleResult.ok, false);
    assert.equal(staleResult.kind, 'stale');

    currentRequest.resolve({ trip: makeTrip({ status: 'scheduled' }) });
    const currentResult = await currentRead;
    assert.equal(currentResult.ok, true);
    assert.equal(currentResult.data.trip.status, 'scheduled');
    assert.equal(
      deriveJourneyStatus({
        booking: makeBooking(),
        trip: currentResult.data.trip,
        tripVerified: true,
        nowMs,
      }).key,
      'upcoming'
    );
  });
});

describe('Phase 2C.2 India Schedule & Timezone Handling (Asia/Kolkata)', () => {
  it('parses IST dates and HH:mm independent of browser timezone and preserves UTC-midnight ISO dates', () => {
    const utcMidnightEpoch = parseIndianScheduledDateTime('2026-12-08T00:00:00.000Z', '22:00');
    const plainDateEpoch = parseIndianScheduledDateTime('2026-12-08', '22:00');
    // 2026-12-08 22:00 IST == 2026-12-08 16:30:00.000Z
    assert.equal(utcMidnightEpoch, Date.UTC(2026, 11, 8, 16, 30, 0, 0));
    assert.equal(plainDateEpoch, utcMidnightEpoch);
  });

  it('supports overnight and multi-day durations while rejecting invalid dates, times, and negative durations', () => {
    const dep = parseIndianScheduledDateTime('2026-12-08', '22:00');
    const overnightArr = parseIndianScheduledDateTime('2026-12-09', '06:30');
    const multiDayArr = parseIndianScheduledDateTime('2026-12-10', '09:15');

    const overnightDur = computeScheduledDurationMinutes(dep, overnightArr);
    assert.equal(overnightDur.valid, true);
    assert.equal(overnightDur.minutes, 510);
    assert.equal(overnightDur.formatted, '8h 30m');

    const multiDayDur = computeScheduledDurationMinutes(dep, multiDayArr);
    assert.equal(multiDayDur.valid, true);
    assert.equal(multiDayDur.minutes, 2115);
    assert.equal(multiDayDur.formatted, '35h 15m');

    assert.equal(parseIndianCalendarDate('2026-02-30'), null);
    assert.equal(parseIndianCalendarDate('2026-13-01'), null);
    assert.equal(parseIndianClockTime('24:00'), null);
    assert.equal(parseIndianClockTime('12:60'), null);

    const negDur = computeScheduledDurationMinutes(overnightArr, dep);
    assert.equal(negDur.valid, false);
    assert.equal(formatCountdownDuration(2 * 86400000 + 3 * 3600000 + 5 * 60000), '2d 3h 5m');
  });

  it('keeps dateless boarding/dropping clock times literal without guessing calendar dates', () => {
    const boarding = formatBoardingDroppingPointSummary({
      pointName: 'Vashi Plaza',
      landmark: 'Highway',
      time: '00:45',
    });
    assert.equal(boarding.clockTime, '00:45');
    assert.equal(boarding.timeNote, '00:45 IST (Scheduled clock time)');
  });
});

describe('Phase 2C.2 Request Lifecycle, Composition & Static Wiring', () => {
  it('handles out-of-order independent channels, same-channel stale replacement, and loading settlement', async () => {
    const scopeKey = buildJourneyScopeKey({ bookingId: BOOKING_ID, userId: USER_ID, role: 'customer' });
    const coord = createManagementAsyncCoordinator(scopeKey);
    const dBooking = createDeferred();
    const dTrip = createDeferred();
    const dBookingNew = createDeferred();

    const pBookingOld = coord.runRead({ scopeKey, channel: 'journey-booking', fetchFn: () => dBooking.promise });
    const pTrip = coord.runRead({ scopeKey, channel: 'journey-trip-route', fetchFn: () => dTrip.promise });
    const pBookingNew = coord.runRead({ scopeKey, channel: 'journey-booking', fetchFn: () => dBookingNew.promise });

    dTrip.resolve({ data: { trip: makeTrip() } });
    dBookingNew.resolve({ data: { booking: makeBooking() } });
    dBooking.resolve({ data: { booking: makeBooking({ pnr: 'OLD' }) } });

    const [rOld, rTrip, rNew] = await Promise.all([pBookingOld, pTrip, pBookingNew]);
    assert.equal(rOld.ok, false);
    assert.equal(rOld.supersededByNewerRead, true);
    assert.equal(rTrip.ok, true);
    assert.equal(rNew.ok, true);
  });

  it('protects against scope changes, unmount, StrictMode remount, and mismatched trip/route records', async () => {
    const scope1 = buildJourneyScopeKey({ bookingId: BOOKING_ID, userId: USER_ID, role: 'customer' });
    const scope2 = buildJourneyScopeKey({ bookingId: BOOKING_ID, userId: OTHER_USER_ID, role: 'admin' });
    const coord = createManagementAsyncCoordinator(scope1);

    const dOld = createDeferred();
    const pOld = coord.runRead({ scopeKey: scope1, channel: 'journey-booking', fetchFn: () => dOld.promise });

    coord.deactivate();
    coord.activate(scope1);
    dOld.resolve({ data: { booking: makeBooking() } });
    const rAfterStrictMode = await pOld;
    assert.equal(rAfterStrictMode.ok, false);
    assert.equal(rAfterStrictMode.supersededByNewerRead, false);

    const dScope = createDeferred();
    const pScope = coord.runRead({ scopeKey: scope1, channel: 'journey-trip-route', fetchFn: () => dScope.promise });
    coord.setScope(scope2);
    dScope.resolve({ data: { trip: makeTrip() } });
    const rScopeChanged = await pScope;
    assert.equal(rScopeChanged.ok, false);

    // Mismatched tripId or routeId is never merged
    const mismatchedTrip = composeJourneyRecord({
      booking: makeBooking(),
      trip: makeTrip({ _id: '65f900000000000000009999' }),
      expectedBookingId: BOOKING_ID,
    });
    assert.equal(mismatchedTrip.tripMismatch, true);
    assert.equal(mismatchedTrip.trip._id, TRIP_ID);

    const mismatchedRoute = composeJourneyRecord({
      booking: makeBooking(),
      trip: makeTrip({ routeId: { _id: '65f900000000000000008888', stops: [] } }),
      expectedBookingId: BOOKING_ID,
    });
    assert.equal(mismatchedRoute.routeMismatch, true);

    // Trip-detail failure (trip = null) preserves usable booking overview
    const bookingOnly = composeJourneyRecord({
      booking: makeBooking(),
      trip: null,
      expectedBookingId: BOOKING_ID,
    });
    assert.equal(bookingOnly.valid, true);
    assert.equal(bookingOnly.booking.pnr, 'BUS-20261208-ABCD1234');
  });

  it('verifies protected route, MyBookings & Confirmation entry points, no Navbar bloat, and no privileged/mutation calls', () => {
    const appSrc = readSource('App.jsx');
    const myBookingsSrc = readSource('pages/customer/MyBookingsPage.jsx');
    const confirmSrc = readSource('pages/customer/BookingConfirmationPage.jsx');
    const navbarSrc = readSource('components/layout/Navbar.jsx');
    const journeyApiSrc = readSource('services/journeyApi.js');
    const journeyPageSrc = readSource('pages/customer/JourneyCompanionPage.jsx');
    const journeyOverviewSrc = readSource('components/journey/JourneyOverview.jsx');

    const journeyRouteIdx = appSrc.indexOf('path="/bookings/:bookingId/journey"');
    const catchAllIdx = appSrc.indexOf('path="*"');
    assert.ok(journeyRouteIdx !== -1, 'App.jsx registers /bookings/:bookingId/journey');
    assert.ok(journeyRouteIdx < catchAllIdx, 'Journey route is placed before catch-all *');

    assert.ok(myBookingsSrc.includes('/bookings/${booking._id}/journey'), 'MyBookings links to Journey Companion');
    assert.ok(confirmSrc.includes('/bookings/${booking._id}/journey'), 'BookingConfirmation links to Journey Companion');
    const noPrintIdx = confirmSrc.indexOf('className="no-print"');
    assert.ok(
      noPrintIdx !== -1 && confirmSrc.indexOf('/bookings/${booking._id}/journey') > noPrintIdx,
      'Journey Companion button sits inside .no-print outside #printable-ticket'
    );
    assert.equal(navbarSrc.includes('/journey'), false, 'Navbar does not add extra top-level journey link');

    for (const src of [journeyApiSrc, journeyPageSrc, journeyOverviewSrc]) {
      assert.equal(src.includes('/food/orders/reconcile'), false);
      assert.equal(src.includes('/food/stops'), false);
      assert.equal(src.includes('/bookings/pnr/'), false);
      assert.equal(src.includes('localStorage'), false);
      assert.equal(src.includes('.post('), false);
      assert.equal(src.includes('.patch('), false);
      assert.equal(src.includes('.delete('), false);
    }
  });
});
