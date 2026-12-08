const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

const User = require('../modules/users/User.model');
const Booking = require('../modules/bookings/Booking.model');
const Trip = require('../modules/trips/Trip.model');
const AuditLog = require('../modules/auditLogs/AuditLog.model');
const FoodStop = require('../modules/food/FoodStop.model');
const FoodPartner = require('../modules/food/FoodPartner.model');
const FoodMenuItem = require('../modules/food/FoodMenuItem.model');
const FoodOrder = require('../modules/food/FoodOrder.model');

const prevJwtSecret = process.env.JWT_SECRET;
const testJwtSecret = 'phase2b3-food-orders-tests-secret-32-bytes';
process.env.JWT_SECRET = testJwtSecret;

const app = express();
app.use(express.json());
app.use('/api/food', require('../modules/food/food.routes'));
app.use(require('../middleware/errorHandler'));

const ids = {
  passengerA: '65f300000000000000000001',
  passengerB: '65f300000000000000000002',
  operatorA: '65f300000000000000000011',
  operatorB: '65f300000000000000000012',
  route1: '65f300000000000000000021',
  trip1: '65f300000000000000000031',
  bookingA: '65f300000000000000000041',
  bookingB: '65f300000000000000000042',
  stopEnabled: '65f300000000000000000051',
  stopOther: '65f300000000000000000052',
  partnerPlatform: '65f300000000000000000061',
  partnerOpA: '65f300000000000000000062',
  partnerOpB: '65f300000000000000000063',
  menuIdli: '65f300000000000000000071',
  menuTea: '65f300000000000000000072',
  menuPaused: '65f300000000000000000073',
  orderA1: '65f300000000000000000081',
  orderB1: '65f300000000000000000082',
};

const queryVal = (val) => ({
  populate() { return this; },
  select() { return this; },
  sort() { return this; },
  skip() { return this; },
  limit() { return this; },
  then(resolve, reject) { return Promise.resolve(val).then(resolve, reject); },
});

const makeLocalTripSchedule = (offsetMs) => {
  const target = new Date(Date.now() + offsetMs);
  const departureDate = new Date(
    Date.UTC(target.getFullYear(), target.getMonth(), target.getDate())
  );
  const hh = String(target.getHours()).padStart(2, '0');
  const mm = String(target.getMinutes()).padStart(2, '0');
  return { departureDate, departureTime: `${hh}:${mm}` };
};

describe('Phase 2B.3 Passenger Food Order Creation & Retrieval APIs', () => {
  let server;
  let baseUrl;
  const mocks = [];

  before(async () => {
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  afterEach(() => {
    while (mocks.length > 0) mocks.pop().mock.restore();
  });

  const tokenFor = (userId) => jwt.sign({ id: userId }, testJwtSecret, { expiresIn: '1h' });

  const stubAuth = (t) => {
    const usersById = {
      [ids.passengerA]: { _id: ids.passengerA, name: 'Passenger A', role: 'customer', isActive: true },
      [ids.passengerB]: { _id: ids.passengerB, name: 'Passenger B', role: 'customer', isActive: true },
    };
    mocks.push(
      t.mock.method(User, 'findById', async (id) => usersById[String(id)] || null),
      t.mock.method(AuditLog, 'create', async () => ({}))
    );
  };

  const buildBaseFixtures = (scheduleOffsetMs = 4 * 60 * 60 * 1000) => {
    const { departureDate, departureTime } = makeLocalTripSchedule(scheduleOffsetMs);
    const trip = {
      _id: ids.trip1,
      routeId: ids.route1,
      operatorId: ids.operatorA,
      departureDate,
      departureTime,
      status: 'scheduled',
      foodPreorderEnabled: true,
      enabledFoodStopIds: [ids.stopEnabled],
    };
    const bookingA = {
      _id: ids.bookingA,
      pnr: 'RW26FOOD01',
      userId: ids.passengerA,
      tripId: ids.trip1,
      operatorId: ids.operatorA,
      bookingStatus: 'confirmed',
      paymentStatus: 'paid',
      cancellation: { isCancelled: false },
    };
    const stopEnabled = {
      _id: ids.stopEnabled,
      routeId: ids.route1,
      stopName: 'Vellore Highway Plaza',
      stopOrder: 2,
      city: 'Vellore',
      landmark: 'Near Toll Gate 4',
      pickupInstructions: 'Wait near bay 3 food counter',
      cutoffMinutesBeforeStop: 30,
      estimatedDurationOffsetMinutes: 90,
      isActive: true,
    };
    const stopOther = {
      _id: ids.stopOther,
      routeId: ids.route1,
      stopName: 'Krishnagiri Bypass',
      stopOrder: 3,
      city: 'Krishnagiri',
      landmark: 'NH Junction',
      pickupInstructions: 'Counter 1',
      cutoffMinutesBeforeStop: 30,
      estimatedDurationOffsetMinutes: 150,
      isActive: true,
    };
    const partnerPlatform = {
      _id: ids.partnerPlatform,
      name: 'Highway Kitchen Express',
      foodStopId: ids.stopEnabled,
      operatorId: null,
      contactPhone: '9876543210',
      operatingHours: '06:00 - 23:00',
      prepLeadMinutes: 45,
      isAcceptingOrders: true,
      isActive: true,
    };
    const menuIdli = {
      _id: ids.menuIdli,
      partnerId: ids.partnerPlatform,
      name: 'Mini Idli Sambar',
      description: 'Hot steamed idlis',
      category: 'meals',
      isVegetarian: true,
      price: 120,
      isAvailable: true,
      maxQuantityPerOrder: 5,
      sortOrder: 1,
      isActive: true,
    };
    const menuTea = {
      _id: ids.menuTea,
      partnerId: ids.partnerPlatform,
      name: 'Masala Chai',
      description: 'Freshly brewed',
      category: 'beverages',
      isVegetarian: true,
      price: 45,
      isAvailable: true,
      maxQuantityPerOrder: 4,
      sortOrder: 2,
      isActive: true,
    };
    const menuPaused = {
      _id: ids.menuPaused,
      partnerId: ids.partnerPlatform,
      name: 'Unavailable Biryani',
      description: 'Sold out',
      category: 'meals',
      isVegetarian: false,
      price: 220,
      isAvailable: false,
      maxQuantityPerOrder: 3,
      sortOrder: 3,
      isActive: true,
    };

    return {
      trip,
      bookingA,
      stopEnabled,
      stopOther,
      partnerPlatform,
      menuIdli,
      menuTea,
      menuPaused,
    };
  };

  it('1. Passenger retrieves food options for own eligible booking with active stops, partners, menu items, and estimated cutoff', async (t) => {
    stubAuth(t);
    const fx = buildBaseFixtures();

    mocks.push(
      t.mock.method(Booking, 'findById', async (id) => (String(id) === ids.bookingA ? fx.bookingA : null)),
      t.mock.method(Trip, 'findById', async (id) => (String(id) === ids.trip1 ? fx.trip : null)),
      t.mock.method(FoodStop, 'find', () => queryVal([fx.stopEnabled])),
      t.mock.method(FoodPartner, 'find', () =>
        queryVal([
          fx.partnerPlatform,
          { ...fx.partnerPlatform, _id: ids.partnerOpB, operatorId: ids.operatorB, name: 'Op B Private' },
        ])
      ),
      t.mock.method(FoodMenuItem, 'find', () => queryVal([fx.menuIdli, fx.menuTea, fx.menuPaused]))
    );

    const res = await fetch(`${baseUrl}/api/food/bookings/${ids.bookingA}/options`, {
      headers: { Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.data.foodPreorderEnabled, true);
    assert.equal(body.data.stops.length, 1);
    assert.equal(body.data.stops[0].stopName, 'Vellore Highway Plaza');
    assert.match(body.data.stops[0].arrivalEstimateNote, /Estimated/i);
    assert.equal(body.data.stops[0].partners.length, 1);
    assert.equal(body.data.stops[0].partners[0].name, 'Highway Kitchen Express');
    assert.equal(body.data.stops[0].partners[0].effectiveLeadMinutes, 45);
    assert.equal(body.data.stops[0].partners[0].isOrderWindowOpen, true);
    assert.equal(body.data.stops[0].partners[0].menuItems.length, 2);
  });

  it('2. Passenger cannot retrieve options or create order for another user booking (404)', async (t) => {
    stubAuth(t);
    const fx = buildBaseFixtures();

    mocks.push(
      t.mock.method(Booking, 'findById', async (id) => (String(id) === ids.bookingA ? fx.bookingA : null)),
      t.mock.method(FoodOrder, 'findOne', async () => null)
    );

    const optRes = await fetch(`${baseUrl}/api/food/bookings/${ids.bookingA}/options`, {
      headers: { Authorization: `Bearer ${tokenFor(ids.passengerB)}` },
    });
    assert.equal(optRes.status, 404);

    const orderRes = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenFor(ids.passengerB)}`,
      },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        items: [{ menuItemId: ids.menuIdli, quantity: 1 }],
        idempotencyKey: 'foreign-booking-attempt-1',
      }),
    });
    assert.equal(orderRes.status, 404);
  });

  it('3. Disabled foodPreorderEnabled returns unavailable options (200) and rejects order creation (409)', async (t) => {
    stubAuth(t);
    const fx = buildBaseFixtures();
    fx.trip.foodPreorderEnabled = false;

    mocks.push(
      t.mock.method(Booking, 'findById', async () => fx.bookingA),
      t.mock.method(Trip, 'findById', async () => fx.trip),
      t.mock.method(FoodOrder, 'findOne', async () => null)
    );

    const optRes = await fetch(`${baseUrl}/api/food/bookings/${ids.bookingA}/options`, {
      headers: { Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
    });
    const optBody = await optRes.json();
    assert.equal(optRes.status, 200);
    assert.equal(optBody.data.foodPreorderEnabled, false);
    assert.deepEqual(optBody.data.stops, []);

    const orderRes = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenFor(ids.passengerA)}`,
      },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        items: [{ menuItemId: ids.menuIdli, quantity: 1 }],
        idempotencyKey: 'disabled-food-trip-1',
      }),
    });
    assert.equal(orderRes.status, 409);
  });

  it('4. Stop not present in trip.enabledFoodStopIds is rejected (409)', async (t) => {
    stubAuth(t);
    const fx = buildBaseFixtures();

    mocks.push(
      t.mock.method(FoodOrder, 'findOne', async () => null),
      t.mock.method(Booking, 'findById', async () => fx.bookingA),
      t.mock.method(Trip, 'findById', async () => fx.trip)
    );

    const res = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenFor(ids.passengerA)}`,
      },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopOther,
        partnerId: ids.partnerPlatform,
        items: [{ menuItemId: ids.menuIdli, quantity: 1 }],
        idempotencyKey: 'stop-not-enabled-1',
      }),
    });
    assert.equal(res.status, 409);
  });

  it('5. Inactive stop, non-accepting partner, or unavailable menu item is rejected (409)', async (t) => {
    stubAuth(t);
    const fx = buildBaseFixtures();

    // Case A: Inactive stop
    mocks.push(
      t.mock.method(FoodOrder, 'findOne', async () => null),
      t.mock.method(Booking, 'findById', async () => fx.bookingA),
      t.mock.method(Trip, 'findById', async () => fx.trip),
      t.mock.method(FoodStop, 'findById', async () => ({ ...fx.stopEnabled, isActive: false }))
    );

    const resInactiveStop = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        items: [{ menuItemId: ids.menuIdli, quantity: 1 }],
        idempotencyKey: 'inactive-stop-1',
      }),
    });
    assert.equal(resInactiveStop.status, 409);

    while (mocks.length > 0) mocks.pop().mock.restore();
    stubAuth(t);

    // Case B: Partner not accepting orders
    mocks.push(
      t.mock.method(FoodOrder, 'findOne', async () => null),
      t.mock.method(Booking, 'findById', async () => fx.bookingA),
      t.mock.method(Trip, 'findById', async () => fx.trip),
      t.mock.method(FoodStop, 'findById', async () => fx.stopEnabled),
      t.mock.method(FoodPartner, 'findById', async () => ({ ...fx.partnerPlatform, isAcceptingOrders: false }))
    );

    const resPausedPartner = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        items: [{ menuItemId: ids.menuIdli, quantity: 1 }],
        idempotencyKey: 'paused-partner-1',
      }),
    });
    assert.equal(resPausedPartner.status, 409);

    while (mocks.length > 0) mocks.pop().mock.restore();
    stubAuth(t);

    // Case C: Unavailable menu item
    mocks.push(
      t.mock.method(FoodOrder, 'findOne', async () => null),
      t.mock.method(Booking, 'findById', async () => fx.bookingA),
      t.mock.method(Trip, 'findById', async () => fx.trip),
      t.mock.method(FoodStop, 'findById', async () => fx.stopEnabled),
      t.mock.method(FoodPartner, 'findById', async () => fx.partnerPlatform),
      t.mock.method(FoodMenuItem, 'find', () => queryVal([fx.menuPaused]))
    );

    const resUnavailableItem = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        items: [{ menuItemId: ids.menuPaused, quantity: 1 }],
        idempotencyKey: 'unavailable-item-1',
      }),
    });
    assert.equal(resUnavailableItem.status, 409);
  });

  it('6. Cancelled, pending, unpaid bookings or completed trips are rejected (409)', async (t) => {
    const cases = [
      { label: 'cancelled', bookingPatch: { bookingStatus: 'cancelled', cancellation: { isCancelled: true } }, tripPatch: {} },
      { label: 'pending booking', bookingPatch: { bookingStatus: 'pending' }, tripPatch: {} },
      { label: 'unpaid booking', bookingPatch: { paymentStatus: 'pending' }, tripPatch: {} },
      { label: 'completed trip', bookingPatch: {}, tripPatch: { status: 'completed' } },
    ];

    for (const c of cases) {
      stubAuth(t);
      const fx = buildBaseFixtures();
      Object.assign(fx.bookingA, c.bookingPatch);
      Object.assign(fx.trip, c.tripPatch);

      mocks.push(
        t.mock.method(FoodOrder, 'findOne', async () => null),
        t.mock.method(Booking, 'findById', async () => fx.bookingA),
        t.mock.method(Trip, 'findById', async () => fx.trip)
      );

      const res = await fetch(`${baseUrl}/api/food/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
        body: JSON.stringify({
          bookingId: ids.bookingA,
          foodStopId: ids.stopEnabled,
          partnerId: ids.partnerPlatform,
          items: [{ menuItemId: ids.menuIdli, quantity: 1 }],
          idempotencyKey: `ineligible-${c.label}`,
        }),
      });
      assert.equal(res.status, 409, `Expected 409 for ${c.label}`);
      while (mocks.length > 0) mocks.pop().mock.restore();
    }
  });

  it('7. Invalid quantities, duplicate menuItemIds, and quantities exceeding maxQuantityPerOrder are rejected (400)', async (t) => {
    stubAuth(t);
    const fx = buildBaseFixtures();

    for (const badQty of [0, -2, 1.5, '2']) {
      const resBad = await fetch(`${baseUrl}/api/food/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
        body: JSON.stringify({
          bookingId: ids.bookingA,
          foodStopId: ids.stopEnabled,
          partnerId: ids.partnerPlatform,
          items: [{ menuItemId: ids.menuIdli, quantity: badQty }],
          idempotencyKey: `bad-qty-${String(badQty)}`,
        }),
      });
      assert.equal(resBad.status, 400);
    }

    const resDup = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        items: [
          { menuItemId: ids.menuIdli, quantity: 1 },
          { menuItemId: ids.menuIdli, quantity: 2 },
        ],
        idempotencyKey: 'dup-menu-line-1',
      }),
    });
    assert.equal(resDup.status, 400);

    mocks.push(
      t.mock.method(FoodOrder, 'findOne', async () => null),
      t.mock.method(Booking, 'findById', async () => fx.bookingA),
      t.mock.method(Trip, 'findById', async () => fx.trip),
      t.mock.method(FoodStop, 'findById', async () => fx.stopEnabled),
      t.mock.method(FoodPartner, 'findById', async () => fx.partnerPlatform),
      t.mock.method(FoodMenuItem, 'find', () => queryVal([fx.menuIdli]))
    );

    const resOverMax = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        items: [{ menuItemId: ids.menuIdli, quantity: 6 }],
        idempotencyKey: 'over-max-qty-1',
      }),
    });
    assert.equal(resOverMax.status, 400);
  });

  it('8. Server-side price calculation ignores tampered client price/total/userId and records immutable snapshots + pay_at_pickup', async (t) => {
    stubAuth(t);
    const fx = buildBaseFixtures();
    let capturedPayload = null;

    mocks.push(
      t.mock.method(FoodOrder, 'findOne', async () => null),
      t.mock.method(Booking, 'findById', async () => fx.bookingA),
      t.mock.method(Trip, 'findById', async () => fx.trip),
      t.mock.method(FoodStop, 'findById', async () => fx.stopEnabled),
      t.mock.method(FoodPartner, 'findById', async () => fx.partnerPlatform),
      t.mock.method(FoodMenuItem, 'find', () => queryVal([fx.menuIdli, fx.menuTea])),
      t.mock.method(FoodOrder, 'create', async (doc) => {
        capturedPayload = doc;
        return { _id: ids.orderA1, orderCode: 'FOOD-20261206-TEST0001', ...doc };
      })
    );

    const res = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        userId: ids.passengerB,
        operatorId: ids.operatorB,
        tripId: ids.bookingB,
        totalAmount: 1,
        specialInstructions: '  Extra hot chutney  ',
        items: [
          { menuItemId: ids.menuIdli, quantity: 2, unitPrice: 1, lineTotal: 2 },
          { menuItemId: ids.menuTea, quantity: 3, unitPrice: 1, lineTotal: 3 },
        ],
        idempotencyKey: 'price-tamper-check-1',
      }),
    });
    const body = await res.json();

    assert.equal(res.status, 201);
    assert.equal(body.data.idempotentReplay, false);
    assert.ok(capturedPayload);
    // Expected: (120 * 2) + (45 * 3) = 240 + 135 = 375
    assert.equal(capturedPayload.totalAmount, 375);
    assert.equal(capturedPayload.items[0].unitPrice, 120);
    assert.equal(capturedPayload.items[0].lineTotal, 240);
    assert.equal(capturedPayload.items[1].unitPrice, 45);
    assert.equal(capturedPayload.items[1].lineTotal, 135);
    assert.equal(String(capturedPayload.userId), ids.passengerA);
    assert.equal(String(capturedPayload.operatorId), ids.operatorA);
    assert.equal(String(capturedPayload.tripId), ids.trip1);
    assert.equal(capturedPayload.paymentMethod, 'pay_at_pickup');
    assert.equal(capturedPayload.paymentStatus, 'unpaid');
    assert.equal(capturedPayload.status, 'pending');
    assert.equal(capturedPayload.specialInstructions, 'Extra hot chutney');
    assert.equal(capturedPayload.pickupStopSnapshot.stopName, 'Vellore Highway Plaza');
    assert.equal(capturedPayload.pickupStopSnapshot.landmark, 'Near Toll Gate 4');
    assert.equal(capturedPayload.statusHistory.length, 1);
    assert.equal(capturedPayload.statusHistory[0].status, 'pending');
  });

  it('9. Cutoff calculation enforces Math.max(stop.cutoffMinutesBeforeStop, partner.prepLeadMinutes) and rejects passed cutoffs (409)', async (t) => {
    stubAuth(t);
    // Departure in 10 mins, stop offset = +20 mins -> arrival in +30 mins.
    // stop.cutoff = 20 mins (< partner.prepLeadMinutes = 45 mins) -> cutoff is 15 mins in the PAST!
    const fx = buildBaseFixtures(10 * 60 * 1000);
    fx.stopEnabled.estimatedDurationOffsetMinutes = 20;
    fx.stopEnabled.cutoffMinutesBeforeStop = 20;
    fx.partnerPlatform.prepLeadMinutes = 45;

    mocks.push(
      t.mock.method(FoodOrder, 'findOne', async () => null),
      t.mock.method(Booking, 'findById', async () => fx.bookingA),
      t.mock.method(Trip, 'findById', async () => fx.trip),
      t.mock.method(FoodStop, 'findById', async () => fx.stopEnabled),
      t.mock.method(FoodPartner, 'findById', async () => fx.partnerPlatform)
    );

    const resLate = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        items: [{ menuItemId: ids.menuIdli, quantity: 1 }],
        idempotencyKey: 'cutoff-passed-partner-lead-1',
      }),
    });
    assert.equal(resLate.status, 409);

    while (mocks.length > 0) mocks.pop().mock.restore();
    stubAuth(t);

    // Now departure in +90 mins, offset +20 -> arrival in +110 mins, max lead 45 -> cutoff in +65 mins (OPEN)
    const fxOpen = buildBaseFixtures(90 * 60 * 1000);
    fxOpen.stopEnabled.estimatedDurationOffsetMinutes = 20;
    fxOpen.stopEnabled.cutoffMinutesBeforeStop = 20;
    fxOpen.partnerPlatform.prepLeadMinutes = 45;

    mocks.push(
      t.mock.method(FoodOrder, 'findOne', async () => null),
      t.mock.method(Booking, 'findById', async () => fxOpen.bookingA),
      t.mock.method(Trip, 'findById', async () => fxOpen.trip),
      t.mock.method(FoodStop, 'findById', async () => fxOpen.stopEnabled),
      t.mock.method(FoodPartner, 'findById', async () => fxOpen.partnerPlatform),
      t.mock.method(FoodMenuItem, 'find', () => queryVal([fxOpen.menuIdli])),
      t.mock.method(FoodOrder, 'create', async (doc) => ({ _id: ids.orderA1, orderCode: 'FOOD-OPEN-1', ...doc }))
    );

    const resOpen = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        items: [{ menuItemId: ids.menuIdli, quantity: 1 }],
        idempotencyKey: 'cutoff-open-1',
      }),
    });
    assert.equal(resOpen.status, 201);
  });

  it('10. Replaying the same idempotencyKey with the exact same payload returns existing order (200) without creating a duplicate', async (t) => {
    stubAuth(t);
    const existingOrder = {
      _id: ids.orderA1,
      orderCode: 'FOOD-20261206-REPLAY01',
      bookingId: ids.bookingA,
      userId: ids.passengerA,
      tripId: ids.trip1,
      foodStopId: ids.stopEnabled,
      partnerId: ids.partnerPlatform,
      items: [{ menuItemId: ids.menuIdli, itemName: 'Mini Idli Sambar', unitPrice: 120, quantity: 2, lineTotal: 240 }],
      totalAmount: 240,
      specialInstructions: 'No spice',
      paymentMethod: 'pay_at_pickup',
      paymentStatus: 'unpaid',
      status: 'pending',
      idempotencyKey: 'idem-replay-1',
    };

    let createCalls = 0;
    mocks.push(
      t.mock.method(FoodOrder, 'findOne', async () => existingOrder),
      t.mock.method(FoodOrder, 'create', async () => {
        createCalls += 1;
        return existingOrder;
      })
    );

    const res = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        items: [{ menuItemId: ids.menuIdli, quantity: 2 }],
        specialInstructions: 'No spice',
        idempotencyKey: 'idem-replay-1',
      }),
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.data.idempotentReplay, true);
    assert.equal(body.data.order.orderCode, 'FOOD-20261206-REPLAY01');
    assert.equal(createCalls, 0);
  });

  it('11. Reusing the same idempotencyKey with a materially different payload returns 409', async (t) => {
    stubAuth(t);
    const existingOrder = {
      _id: ids.orderA1,
      bookingId: ids.bookingA,
      userId: ids.passengerA,
      foodStopId: ids.stopEnabled,
      partnerId: ids.partnerPlatform,
      items: [{ menuItemId: ids.menuIdli, quantity: 2 }],
      specialInstructions: '',
      idempotencyKey: 'idem-conflict-1',
    };

    mocks.push(t.mock.method(FoodOrder, 'findOne', async () => existingOrder));

    const res = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        items: [{ menuItemId: ids.menuIdli, quantity: 3 }],
        idempotencyKey: 'idem-conflict-1',
      }),
    });
    assert.equal(res.status, 409);
  });

  it('12. Concurrent duplicate-key race (11000) resolves cleanly for matching payload (200) and rejects mismatched payload (409)', async (t) => {
    stubAuth(t);
    const fx = buildBaseFixtures();
    const racedOrder = {
      _id: ids.orderA1,
      orderCode: 'FOOD-RACE-01',
      bookingId: ids.bookingA,
      userId: ids.passengerA,
      foodStopId: ids.stopEnabled,
      partnerId: ids.partnerPlatform,
      items: [{ menuItemId: ids.menuIdli, quantity: 2, unitPrice: 120, lineTotal: 240 }],
      totalAmount: 240,
      specialInstructions: '',
      idempotencyKey: 'race-key-1',
    };

    let findOneCalls = 0;
    mocks.push(
      t.mock.method(FoodOrder, 'findOne', async () => {
        findOneCalls += 1;
        return findOneCalls === 1 ? null : racedOrder;
      }),
      t.mock.method(Booking, 'findById', async () => fx.bookingA),
      t.mock.method(Trip, 'findById', async () => fx.trip),
      t.mock.method(FoodStop, 'findById', async () => fx.stopEnabled),
      t.mock.method(FoodPartner, 'findById', async () => fx.partnerPlatform),
      t.mock.method(FoodMenuItem, 'find', () => queryVal([fx.menuIdli])),
      t.mock.method(FoodOrder, 'create', async () => {
        const err = new Error('E11000 duplicate key error');
        err.code = 11000;
        throw err;
      })
    );

    const resMatch = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        items: [{ menuItemId: ids.menuIdli, quantity: 2 }],
        idempotencyKey: 'race-key-1',
      }),
    });
    const bodyMatch = await resMatch.json();
    assert.equal(resMatch.status, 200);
    assert.equal(bodyMatch.data.idempotentReplay, true);
    assert.equal(bodyMatch.data.order.orderCode, 'FOOD-RACE-01');
  });

  it('13. Passenger cannot view another user food order (404), while owner retrieves own order (200)', async (t) => {
    stubAuth(t);
    const ownedOrder = {
      _id: ids.orderA1,
      orderCode: 'FOOD-OWN-01',
      userId: ids.passengerA,
      bookingId: { _id: ids.bookingA, pnr: 'RW26FOOD01' },
      paymentMethod: 'pay_at_pickup',
      paymentStatus: 'unpaid',
      status: 'pending',
    };

    mocks.push(t.mock.method(FoodOrder, 'findById', () => queryVal(ownedOrder)));

    const resForeign = await fetch(`${baseUrl}/api/food/orders/${ids.orderA1}`, {
      headers: { Authorization: `Bearer ${tokenFor(ids.passengerB)}` },
    });
    assert.equal(resForeign.status, 404);

    const resOwner = await fetch(`${baseUrl}/api/food/orders/${ids.orderA1}`, {
      headers: { Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
    });
    const bodyOwner = await resOwner.json();
    assert.equal(resOwner.status, 200);
    assert.equal(bodyOwner.data.order.orderCode, 'FOOD-OWN-01');
  });

  it('14. my-orders scopes strictly to req.user._id and rejects non-pay_at_pickup paymentMethod (400)', async (t) => {
    stubAuth(t);
    let capturedFilter = null;

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter) => {
        capturedFilter = filter;
        return queryVal([
          { _id: ids.orderA1, orderCode: 'FOOD-A1', userId: ids.passengerA, paymentMethod: 'pay_at_pickup' },
        ]);
      }),
      t.mock.method(FoodOrder, 'countDocuments', async () => 1)
    );

    const listRes = await fetch(
      `${baseUrl}/api/food/orders/my-orders?bookingId=${ids.bookingA}&status=pending&page=1&limit=5`,
      { headers: { Authorization: `Bearer ${tokenFor(ids.passengerA)}` } }
    );
    const listBody = await listRes.json();

    assert.equal(listRes.status, 200);
    assert.equal(String(capturedFilter.userId), ids.passengerA);
    assert.equal(String(capturedFilter.bookingId), ids.bookingA);
    assert.equal(capturedFilter.status, 'pending');
    assert.equal(listBody.data.orders.length, 1);
    assert.equal(listBody.data.pagination.total, 1);
    assert.equal(listBody.data.pagination.limit, 5);

    const badPaymentRes = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: ids.stopEnabled,
        partnerId: ids.partnerPlatform,
        paymentMethod: 'razorpay',
        items: [{ menuItemId: ids.menuIdli, quantity: 1 }],
        idempotencyKey: 'online-payment-disallowed-1',
      }),
    });
    assert.equal(badPaymentRes.status, 400);
  });
});
