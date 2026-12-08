import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFoodApi } from '../src/services/foodApi.js';
import { createManagementAsyncCoordinator } from '../src/utils/foodManagementController.js';
import {
  applyJourneyFoodOrderPage,
  associateJourneyFoodOrdersWithTimeline,
  getJourneyFoodOrdersForVerifiedTimeline,
  getJourneyFoodPaymentKind,
  normalizeJourneyFoodOrderPage,
} from '../src/utils/journeyFoodHelpers.js';
import {
  buildJourneyTimeline,
  classifyJourneyOwnership,
  deriveJourneyStatus,
} from '../src/utils/journeyCompanionHelpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readSource = (relativePath) =>
  fs.readFileSync(path.resolve(__dirname, '../src', relativePath), 'utf8');

const BOOKING_ID = '65f900000000000000000901';
const TRIP_ID = '65f900000000000000000902';
const ROUTE_ID = '65f900000000000000000903';
const USER_ID = '65f900000000000000000904';
const OTHER_USER_ID = '65f900000000000000000905';

const createOrder = (overrides = {}) => ({
  _id: 'food-order-1',
  bookingId: { _id: BOOKING_ID },
  userId: USER_ID,
  tripId: { _id: TRIP_ID },
  status: 'accepted',
  paymentMethod: 'pay_at_pickup',
  paymentStatus: 'unpaid',
  totalAmount: 125,
  pickupStopSnapshot: {
    stopName: 'Pune Plaza',
    city: 'Pune',
    landmark: 'North Gate',
  },
  foodStopId: {
    stopName: 'Pune Plaza',
    city: 'Pune',
    stopOrder: 2,
  },
  ...overrides,
});

const createRoute = (stops = null) => ({
  _id: ROUTE_ID,
  sourceCity: 'Bengaluru',
  destinationCity: 'Mumbai',
  stops: stops || [
    { stopName: 'Majestic', city: 'Bengaluru', order: 1, durationOffsetMinutes: 0 },
    { stopName: 'Pune Plaza', city: 'Pune', order: 2, durationOffsetMinutes: 180 },
    { stopName: 'Dadar', city: 'Mumbai', order: 3, durationOffsetMinutes: 600 },
  ],
});

const createBooking = (overrides = {}) => ({
  _id: BOOKING_ID,
  userId: USER_ID,
  bookingStatus: 'confirmed',
  paymentStatus: 'paid',
  routeId: { _id: ROUTE_ID },
  tripId: { _id: TRIP_ID },
  boardingPoint: { pointName: 'Majestic' },
  droppingPoint: { pointName: 'Dadar' },
  ...overrides,
});

const createTrip = (route = createRoute(), overrides = {}) => ({
  _id: TRIP_ID,
  routeId: route,
  status: 'scheduled',
  departureDate: '2026-12-08T00:00:00.000Z',
  departureTime: '22:00',
  arrivalDate: '2026-12-09T00:00:00.000Z',
  arrivalTime: '08:00',
  ...overrides,
});

const createTimeline = ({ route = createRoute(), booking = createBooking(), trip } = {}) => {
  const activeTrip = trip || createTrip(route);
  const status = deriveJourneyStatus({
    booking,
    trip: activeTrip,
    nowMs: Date.parse('2026-12-08T10:00:00.000Z'),
  });
  return buildJourneyTimeline({ booking, trip: activeTrip, route, journeyStatus: status });
};

const deferred = () => {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

describe('Phase 2C.4 passenger food order integration helpers', () => {
  it('allows passenger food access only for a verified booking owner', () => {
    const booking = createBooking();
    assert.equal(
      classifyJourneyOwnership(booking, { _id: USER_ID, role: 'customer' }).canAccessPassengerFood,
      true
    );
    assert.equal(
      classifyJourneyOwnership(booking, { _id: OTHER_USER_ID, role: 'admin' }).canAccessPassengerFood,
      false
    );
    assert.equal(
      classifyJourneyOwnership({ ...booking, userId: undefined }, { _id: USER_ID, role: 'customer' })
        .canAccessPassengerFood,
      false
    );
  });

  it('uses the existing passenger list endpoint with booking scope, pagination, and AbortSignal', async () => {
    const calls = [];
    const signal = new AbortController().signal;
    const foodApi = createFoodApi({
      get: async (url, config) => {
        calls.push({ url, config });
        return {
          status: 200,
          data: {
            success: true,
            data: {
              orders: [],
              pagination: { total: 0, page: 1, limit: 10, totalPages: 1 },
            },
          },
        };
      },
    });

    await foodApi.listMyFoodOrders(
      { bookingId: BOOKING_ID, page: 1, limit: 10 },
      { signal }
    );

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/food/orders/my-orders');
    assert.deepEqual(calls[0].config.params, {
      bookingId: BOOKING_ID,
      page: 1,
      limit: 10,
    });
    assert.equal(calls[0].config.signal, signal);
  });

  it('rejects foreign booking and user records but accepts the backend-filtered owner response', () => {
    const pagination = { total: 2, page: 1, limit: 10, totalPages: 1 };
    const ownerOrders = [createOrder(), createOrder({ _id: 'food-order-2' })];
    assert.equal(
      normalizeJourneyFoodOrderPage(
        { orders: ownerOrders, pagination },
        { bookingId: BOOKING_ID, userId: USER_ID }
      ).orders.length,
      2
    );

    assert.throws(
      () =>
        normalizeJourneyFoodOrderPage(
          {
            orders: [createOrder({ bookingId: 'another-booking' })],
            pagination,
          },
          { bookingId: BOOKING_ID, userId: USER_ID }
        ),
      /currently verified booking/
    );
    assert.throws(
      () =>
        normalizeJourneyFoodOrderPage(
          { orders: [createOrder({ userId: OTHER_USER_ID })], pagination },
          { bookingId: BOOKING_ID, userId: USER_ID }
        ),
      /signed-in booking owner/
    );
  });

  it('deduplicates incremental pages and replaces obsolete pages on refresh', () => {
    const oldOrder = createOrder({ _id: 'old-order' });
    const refreshed = createOrder({ _id: 'new-order' });
    const pageOne = [createOrder({ _id: 'shared' }), oldOrder];
    const pageTwo = [createOrder({ _id: 'shared', status: 'ready_for_pickup' })];

    const appended = applyJourneyFoodOrderPage(pageOne, pageTwo, { append: true });
    assert.equal(appended.length, 2);
    assert.equal(appended[0].status, 'ready_for_pickup');

    const replaced = applyJourneyFoodOrderPage([...pageOne, ...pageTwo], [refreshed]);
    assert.deepEqual(replaced.map((order) => order._id), ['new-order']);
  });

  it('keeps booking, trip, and food reads independent while rejecting obsolete same-channel responses', async () => {
    const coordinator = createManagementAsyncCoordinator('scope-a');
    const booking = deferred();
    const foodOld = deferred();
    const foodNew = deferred();

    const bookingRead = coordinator.runRead({
      scopeKey: 'scope-a',
      channel: 'journey-booking',
      fetchFn: () => booking.promise,
    });
    const oldFoodRead = coordinator.runRead({
      scopeKey: 'scope-a',
      channel: 'journey-food-orders',
      fetchFn: () => foodOld.promise,
    });
    const newFoodRead = coordinator.runRead({
      scopeKey: 'scope-a',
      channel: 'journey-food-orders',
      fetchFn: () => foodNew.promise,
    });

    foodOld.resolve({ data: { orders: ['old'] } });
    foodNew.resolve({ data: { orders: ['new'] } });
    booking.resolve({ data: { booking: 'current' } });

    assert.equal((await oldFoodRead).kind, 'stale');
    assert.deepEqual((await newFoodRead).data.orders, ['new']);
    assert.deepEqual((await bookingRead).data.booking, 'current');
  });

  it('invalidates pending reads when the workspace scope changes', async () => {
    const coordinator = createManagementAsyncCoordinator('scope-a');
    const pending = deferred();
    const read = coordinator.runRead({
      scopeKey: 'scope-a',
      channel: 'journey-food-orders',
      fetchFn: () => pending.promise,
    });
    coordinator.setScope('scope-b');
    pending.resolve({ data: { orders: [] } });
    assert.equal((await read).kind, 'stale');
  });

  it('matches an order only to one verified stop within the passenger segment and derives scheduled estimates', () => {
    const timeline = createTimeline();
    const order = createOrder();
    const matched = associateJourneyFoodOrdersWithTimeline({
      orders: [order],
      timeline,
      bookingTripId: TRIP_ID,
    });
    assert.equal(matched.associations[0].status, 'matched');
    assert.equal(matched.associations[0].estimatedPickupMs, Date.parse('2026-12-08T19:30:00.000Z'));
    assert.equal(matched.markers.length, 1);
    assert.equal('coordinates' in matched.markers[0], false);
  });

  it('withholds timeline associations until current trip data is verified and the journey is active', () => {
    const order = createOrder();
    const staleOrders = getJourneyFoodOrdersForVerifiedTimeline({
      orders: [order],
      isOwner: true,
      tripVerified: false,
      journeyActive: true,
      foodStale: false,
    });
    assert.deepEqual(staleOrders, []);
    assert.deepEqual(
      associateJourneyFoodOrdersWithTimeline({
        orders: staleOrders,
        timeline: createTimeline(),
        bookingTripId: TRIP_ID,
      }).markers,
      []
    );

    const verifiedOrders = getJourneyFoodOrdersForVerifiedTimeline({
      orders: [order],
      isOwner: true,
      tripVerified: true,
      journeyActive: true,
      foodStale: false,
    });
    assert.deepEqual(verifiedOrders, [order]);
    assert.equal(
      associateJourneyFoodOrdersWithTimeline({
        orders: verifiedOrders,
        timeline: createTimeline(),
        bookingTripId: TRIP_ID,
      }).associations[0].status,
      'matched'
    );
  });

  it('supports overnight and multi-day scheduled pickup estimates', () => {
    const overnight = associateJourneyFoodOrdersWithTimeline({
      orders: [createOrder()],
      timeline: createTimeline(),
      bookingTripId: TRIP_ID,
    }).associations[0];
    assert.equal(new Date(overnight.estimatedPickupMs).toISOString(), '2026-12-08T19:30:00.000Z');

    const longRoute = createRoute([
      { stopName: 'Majestic', city: 'Bengaluru', order: 1, durationOffsetMinutes: 0 },
      { stopName: 'Pune Plaza', city: 'Pune', order: 2, durationOffsetMinutes: 1800 },
      { stopName: 'Dadar', city: 'Mumbai', order: 3, durationOffsetMinutes: 2400 },
    ]);
    const longTrip = createTrip(longRoute, {
      arrivalDate: '2026-12-10T00:00:00.000Z',
      arrivalTime: '14:00',
    });
    const multiDay = associateJourneyFoodOrdersWithTimeline({
      orders: [createOrder()],
      timeline: createTimeline({ route: longRoute, trip: longTrip }),
      bookingTripId: TRIP_ID,
    }).associations[0];
    assert.equal(new Date(multiDay.estimatedPickupMs).toISOString(), '2026-12-09T22:30:00.000Z');
  });

  it('withholds estimates for missing, ambiguous, foreign-trip, out-of-segment, and invalid-offset stops', () => {
    const noPickup = associateJourneyFoodOrdersWithTimeline({
      orders: [
        createOrder({
          pickupStopSnapshot: {},
          foodStopId: {},
        }),
      ],
      timeline: createTimeline(),
      bookingTripId: TRIP_ID,
    });
    assert.equal(noPickup.associations[0].estimatedPickupMs, null);

    const foreignTrip = associateJourneyFoodOrdersWithTimeline({
      orders: [createOrder({ tripId: 'another-trip' })],
      timeline: createTimeline(),
      bookingTripId: TRIP_ID,
    });
    assert.equal(foreignTrip.associations[0].status, 'unmatched');

    const outsideSegment = associateJourneyFoodOrdersWithTimeline({
      orders: [createOrder({
        pickupStopSnapshot: { stopName: 'Majestic', city: 'Bengaluru' },
        foodStopId: { stopName: 'Majestic', city: 'Bengaluru', stopOrder: 1 },
      })],
      timeline: createTimeline({
        booking: createBooking({
          boardingPoint: { pointName: 'Pune Plaza' },
          droppingPoint: { pointName: 'Dadar' },
        }),
      }),
      bookingTripId: TRIP_ID,
    });
    assert.equal(outsideSegment.associations[0].status, 'outside_segment');
    assert.equal(outsideSegment.markers.length, 0);

    const ambiguousRoute = createRoute([
      { stopName: 'Majestic', city: 'Bengaluru', order: 1, durationOffsetMinutes: 0 },
      { stopName: 'Pune Plaza', city: 'Pune', order: 2, durationOffsetMinutes: 180 },
      { stopName: 'Pune Plaza', city: 'Pune', order: 3, durationOffsetMinutes: 240 },
      { stopName: 'Dadar', city: 'Mumbai', order: 4, durationOffsetMinutes: 600 },
    ]);
    const ambiguous = associateJourneyFoodOrdersWithTimeline({
      orders: [createOrder({ foodStopId: { stopName: 'Pune Plaza', city: 'Pune' } })],
      timeline: createTimeline({ route: ambiguousRoute }),
      bookingTripId: TRIP_ID,
    });
    assert.equal(ambiguous.associations[0].status, 'unmatched');

    const invalidOffsetRoute = createRoute([
      { stopName: 'Majestic', city: 'Bengaluru', order: 1, durationOffsetMinutes: 0 },
      { stopName: 'Pune Plaza', city: 'Pune', order: 2, durationOffsetMinutes: -3 },
      { stopName: 'Dadar', city: 'Mumbai', order: 3, durationOffsetMinutes: 600 },
    ]);
    const invalidOffset = associateJourneyFoodOrdersWithTimeline({
      orders: [createOrder()],
      timeline: createTimeline({ route: invalidOffsetRoute }),
      bookingTripId: TRIP_ID,
    });
    assert.equal(invalidOffset.associations[0].estimatedPickupMs, null);
  });

  it('annotates one existing stop for multiple active orders and excludes cancelled orders', () => {
    const orders = [
      createOrder({ _id: 'active-1' }),
      createOrder({ _id: 'active-2' }),
      createOrder({ _id: 'cancelled', status: 'cancelled' }),
      createOrder({ _id: 'rejected', status: 'rejected' }),
    ];
    const result = associateJourneyFoodOrdersWithTimeline({
      orders,
      timeline: createTimeline(),
      bookingTripId: TRIP_ID,
    });
    assert.equal(result.markers.length, 2);

    const timelineWithMarkers = buildJourneyTimeline({
      booking: createBooking(),
      trip: createTrip(),
      route: createRoute(),
      foodStopMarkers: result.markers,
    });
    const routeStops = timelineWithMarkers.entries.filter((entry) => entry.type === 'route_stop');
    assert.equal(routeStops.length, 3);
    assert.equal(routeStops.find((entry) => entry.order === 2).foodMarkers.length, 2);
  });

  it('distinguishes pickup payment, waiver, paid, and unavailable payment data', () => {
    assert.equal(getJourneyFoodPaymentKind(createOrder()), 'unpaid');
    assert.equal(getJourneyFoodPaymentKind(createOrder({ paymentStatus: 'waived' })), 'waived');
    assert.equal(getJourneyFoodPaymentKind(createOrder({ paymentStatus: 'paid_at_pickup' })), 'paid_at_pickup');
    assert.equal(getJourneyFoodPaymentKind(createOrder({ paymentStatus: 'unpaid', paymentMethod: undefined })), 'unknown');
  });

  it('does not use passenger detail, mutation, or management endpoints and retains independent journey UI', () => {
    const page = readSource('pages/customer/JourneyCompanionPage.jsx');
    const foodUi = readSource('components/journey/JourneyFoodSection.jsx');
    const helper = readSource('utils/journeyFoodHelpers.js');
    const app = readSource('App.jsx');

    assert.match(page, /listMyFoodOrders/);
    assert.match(page, /channel: JOURNEY_FOOD_ORDERS_CHANNEL/);
    assert.match(page, /if \(accessRevoked\) clearFoodOrders\(\)/);
    assert.match(page, /foodOrders: \{[\s\S]*loading: false,[\s\S]*error:/);
    assert.match(page, /orders: applyJourneyFoodOrderPage/);
    assert.match(page, /JourneyFoodSection/);
    assert.match(page, /ownership\.isOwner/);
    assert.match(page, /JourneyTimeline/);
    assert.match(page, /JourneyMapSection/);
    assert.match(page, /COUNTDOWN_TICK_MS = 30000/);
    assert.doesNotMatch(page, /setInterval\([^)]*loadFoodOrders/);
    assert.doesNotMatch(foodUi, /cancelMyFoodOrder|createFoodOrder|getMyFoodOrderById/);
    assert.doesNotMatch(page, /getMyFoodOrderById|createFoodOrder|cancelMyFoodOrder/);
    assert.doesNotMatch(page, /foodManagementApi|admin\/food/);
    assert.match(foodUi, /order\.totalAmount/);
    assert.doesNotMatch(foodUi, /unitPrice\s*\*|lineTotal\s*\+/);
    assert.doesNotMatch(helper, /cutoffAt|foodStopCoordinates/);
    assert.match(app, /\/food-orders\/:orderId/);
    assert.doesNotMatch(app, /journey.*Navbar|Navbar.*journey/i);
  });
});
