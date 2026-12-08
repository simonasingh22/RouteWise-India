const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

const User = require('../modules/users/User.model');
const Operator = require('../modules/operators/Operator.model');
const Route = require('../modules/routes/Route.model');
const Trip = require('../modules/trips/Trip.model');
const Bus = require('../modules/buses/Bus.model');
const AuditLog = require('../modules/auditLogs/AuditLog.model');
const FoodStop = require('../modules/food/FoodStop.model');
const FoodPartner = require('../modules/food/FoodPartner.model');
const FoodMenuItem = require('../modules/food/FoodMenuItem.model');
const FoodOrder = require('../modules/food/FoodOrder.model');

const prevJwtSecret = process.env.JWT_SECRET;
const testJwtSecret = 'phase2b2-food-management-tests-32-bytes';
process.env.JWT_SECRET = testJwtSecret;

const app = express();
app.use(express.json());
app.use('/api/food', require('../modules/food/food.routes'));
app.use('/api/trips', require('../modules/trips/trips.routes'));
app.use(require('../middleware/errorHandler'));

const ids = {
  admin: '65f200000000000000000001',
  opUserA: '65f200000000000000000002',
  opUserB: '65f200000000000000000003',
  customer: '65f200000000000000000004',
  opCompanyA: '65f200000000000000000011',
  opCompanyB: '65f200000000000000000012',
  route1: '65f200000000000000000021',
  stop1: '65f200000000000000000031',
  partnerPlatform: '65f200000000000000000041',
  partnerA: '65f200000000000000000042',
  partnerB: '65f200000000000000000043',
  menuA: '65f200000000000000000051',
  menuB: '65f200000000000000000052',
  tripA: '65f200000000000000000061',
  busA: '65f200000000000000000071',
};

const queryVal = (val) => ({
  populate() { return this; },
  select() { return this; },
  sort() { return this; },
  skip() { return this; },
  limit() { return this; },
  then(resolve, reject) { return Promise.resolve(val).then(resolve, reject); },
});

describe('Phase 2B.2 Food Domain Models & Management APIs', () => {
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

  const usersById = {
    [ids.admin]: { _id: ids.admin, name: 'Admin', role: 'admin', isActive: true },
    [ids.opUserA]: { _id: ids.opUserA, name: 'Op A', role: 'operator', operatorId: ids.opCompanyA, isActive: true },
    [ids.opUserB]: { _id: ids.opUserB, name: 'Op B', role: 'operator', operatorId: ids.opCompanyB, isActive: true },
    [ids.customer]: { _id: ids.customer, name: 'Customer', role: 'customer', isActive: true },
  };

  const stubAuth = (t) => {
    mocks.push(
      t.mock.method(User, 'findById', async (id) => usersById[String(id)] || null),
      t.mock.method(Operator, 'findOne', (filter) =>
        queryVal(
          filter?._id === ids.opCompanyA || filter?._id === ids.opCompanyB
            ? { _id: filter._id, isActive: true }
            : null
        )
      ),
      t.mock.method(AuditLog, 'create', async () => ({}))
    );
  };

  const apiCall = async (userId, path, { method = 'GET', body } = {}) => {
    const token = jwt.sign({ id: userId }, testJwtSecret, { expiresIn: '1h' });
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: await res.json() };
  };

  it('defaults Trip foodPreorderEnabled to false and enforces pay_at_pickup on FoodOrder schema', () => {
    const trip = new Trip({
      busId: ids.busA,
      operatorId: ids.opCompanyA,
      routeId: ids.route1,
      departureDate: new Date('2026-12-25T00:00:00.000Z'),
      departureTime: '08:00',
      arrivalDate: new Date('2026-12-25T00:00:00.000Z'),
      arrivalTime: '14:00',
      fares: { seater: 500, sleeper: 0 },
      totalSeats: 40,
      availableSeats: 40,
    });
    assert.equal(trip.foodPreorderEnabled, false);
    assert.deepEqual(trip.enabledFoodStopIds, []);

    const order = new FoodOrder({
      bookingId: '65f200000000000000000091',
      userId: ids.customer,
      tripId: ids.tripA,
      operatorId: ids.opCompanyA,
      foodStopId: ids.stop1,
      partnerId: ids.partnerA,
      pickupStopSnapshot: { stopName: 'Mandya Highway Plaza', city: 'Mandya' },
      items: [{ menuItemId: ids.menuA, itemName: 'Masala Dosa', unitPrice: 90, quantity: 2, lineTotal: 180 }],
      totalAmount: 180,
      cutoffAt: new Date('2026-12-25T09:00:00.000Z'),
    });
    assert.equal(order.paymentMethod, 'pay_at_pickup');
    assert.equal(order.paymentStatus, 'unpaid');
    assert.equal(order.status, 'pending');
    assert.equal('razorpayOrderId' in order.toObject(), false);
  });

  it('rejects customer access and supports Admin global platform partner management', async (t) => {
    stubAuth(t);

    const customerRes = await apiCall(ids.customer, '/api/food/partners');
    assert.equal(customerRes.status, 403);

    mocks.push(
      t.mock.method(FoodStop, 'findById', async () => ({
        _id: ids.stop1,
        routeId: ids.route1,
        stopName: 'Mandya Plaza',
        isActive: true,
      })),
      t.mock.method(FoodPartner, 'create', async (doc) => ({ _id: ids.partnerPlatform, ...doc }))
    );

    const createGlobal = await apiCall(ids.admin, '/api/food/partners', {
      method: 'POST',
      body: { name: 'Highway Express Kitchen', foodStopId: ids.stop1 },
    });
    assert.equal(createGlobal.status, 201);
    assert.equal(createGlobal.json.data.partner.operatorId, null);
  });

  it('allows operators to manage own partners while blocking access to other companies and platform partners', async (t) => {
    stubAuth(t);

    let partnerListFilter;
    mocks.push(
      t.mock.method(Trip, 'exists', async (filter) =>
        String(filter.operatorId) === ids.opCompanyA && String(filter.routeId) === ids.route1
          ? { _id: ids.tripA }
          : null
      ),
      t.mock.method(FoodStop, 'findById', async () => ({
        _id: ids.stop1,
        routeId: ids.route1,
        isActive: true,
      })),
      t.mock.method(FoodPartner, 'create', async (doc) => ({ _id: ids.partnerA, ...doc })),
      t.mock.method(FoodPartner, 'find', (filter) => {
        partnerListFilter = filter;
        return queryVal([{ _id: ids.partnerA, operatorId: ids.opCompanyA, name: 'Op A Cafe' }]);
      }),
      t.mock.method(FoodPartner, 'countDocuments', async () => 1),
      t.mock.method(FoodPartner, 'findById', async (id) => {
        if (String(id) === ids.partnerB) return { _id: ids.partnerB, operatorId: ids.opCompanyB, name: 'Op B Cafe' };
        if (String(id) === ids.partnerPlatform) return { _id: ids.partnerPlatform, operatorId: null, name: 'Admin Cafe' };
        return { _id: ids.partnerA, operatorId: ids.opCompanyA, name: 'Op A Cafe', async save() {} };
      })
    );

    // Operator A creates partner: forged operatorId is ignored and bound to opCompanyA
    const created = await apiCall(ids.opUserA, '/api/food/partners', {
      method: 'POST',
      body: {
        name: 'Op A Cafe',
        foodStopId: ids.stop1,
        operatorId: ids.opCompanyB,
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.data.partner.operatorId, ids.opCompanyA);

    // Operator A list ignores forged query operatorId
    const listed = await apiCall(ids.opUserA, `/api/food/partners?operatorId=${ids.opCompanyB}`);
    assert.equal(listed.status, 200);
    assert.equal(String(partnerListFilter.operatorId), ids.opCompanyA);

    // Operator A cannot edit Operator B partner or platform Admin partner
    const crossUpdate = await apiCall(ids.opUserA, `/api/food/partners/${ids.partnerB}`, {
      method: 'PATCH',
      body: { name: 'Hijacked' },
    });
    assert.equal(crossUpdate.status, 404);

    const platformUpdate = await apiCall(ids.opUserA, `/api/food/partners/${ids.partnerPlatform}`, {
      method: 'PATCH',
      body: { isActive: false },
    });
    assert.equal(platformUpdate.status, 404);
  });

  it('enforces menu ownership through parent partner and validates prices/quantities server-side', async (t) => {
    stubAuth(t);

    mocks.push(
      t.mock.method(FoodPartner, 'findById', async (id) => {
        if (String(id) === ids.partnerB) return { _id: ids.partnerB, operatorId: ids.opCompanyB, isActive: true };
        return { _id: ids.partnerA, operatorId: ids.opCompanyA, isActive: true };
      }),
      t.mock.method(FoodMenuItem, 'findById', async (id) => {
        if (String(id) === ids.menuB) return { _id: ids.menuB, partnerId: ids.partnerB };
        return { _id: ids.menuA, partnerId: ids.partnerA, async save() {} };
      }),
      t.mock.method(FoodMenuItem, 'create', async (doc) => ({ _id: ids.menuA, ...doc }))
    );

    // Operator A cannot add or edit menu items on Operator B partner
    const forbiddenAdd = await apiCall(ids.opUserA, `/api/food/partners/${ids.partnerB}/menu`, {
      method: 'POST',
      body: { name: 'Tea', price: 20 },
    });
    assert.equal(forbiddenAdd.status, 404);

    const forbiddenPatch = await apiCall(ids.opUserA, `/api/food/menu/${ids.menuB}`, {
      method: 'PATCH',
      body: { price: 10 },
    });
    assert.equal(forbiddenPatch.status, 404);

    // Invalid prices & quantities rejected with 400
    for (const badPrice of [0, -50, 25000, 'free']) {
      const res = await apiCall(ids.opUserA, `/api/food/partners/${ids.partnerA}/menu`, {
        method: 'POST',
        body: { name: 'Idli', price: badPrice },
      });
      assert.equal(res.status, 400, `Expected 400 for price ${badPrice}`);
    }

    for (const badQty of [0, 1.5, 25]) {
      const res = await apiCall(ids.opUserA, `/api/food/partners/${ids.partnerA}/menu`, {
        method: 'POST',
        body: { name: 'Idli', price: 60, maxQuantityPerOrder: badQty },
      });
      assert.equal(res.status, 400, `Expected 400 for maxQuantityPerOrder ${badQty}`);
    }

    const validCreate = await apiCall(ids.opUserA, `/api/food/partners/${ids.partnerA}/menu`, {
      method: 'POST',
      body: { name: 'Veg Thali', price: 160, category: 'meals', maxQuantityPerOrder: 4 },
    });
    assert.equal(validCreate.status, 201);
    assert.equal(validCreate.json.data.menuItem.price, 160);
  });

  it('rejects invalid route stops when creating FoodStop and protects historical records from deletion', async (t) => {
    stubAuth(t);

    mocks.push(
      t.mock.method(Route, 'findById', async () => ({
        _id: ids.route1,
        isActive: true,
        stops: [{ stopName: 'Mandya Plaza', city: 'Mandya', order: 2, durationOffsetMinutes: 120 }],
      })),
      t.mock.method(FoodStop, 'findOne', async () => null),
      t.mock.method(FoodStop, 'findById', async () => ({ _id: ids.stop1, routeId: ids.route1, isActive: true, async save() {} })),
      t.mock.method(FoodPartner, 'findById', async () => ({ _id: ids.partnerPlatform, operatorId: null, isActive: true, async save() {} })),
      t.mock.method(FoodMenuItem, 'findById', async () => ({ _id: ids.menuA, partnerId: ids.partnerPlatform, isActive: true, async save() {} })),
      t.mock.method(FoodOrder, 'exists', async () => ({ _id: '65f200000000000000000099' }))
    );

    const badStop = await apiCall(ids.admin, '/api/food/stops', {
      method: 'POST',
      body: { routeId: ids.route1, stopName: 'Nonexistent Highway Dhaba', stopOrder: 9 },
    });
    assert.equal(badStop.status, 400);

    // Historical FoodOrder blocks DELETE on stop, partner, and menu item with 409
    assert.equal((await apiCall(ids.admin, `/api/food/stops/${ids.stop1}`, { method: 'DELETE' })).status, 409);
    assert.equal((await apiCall(ids.admin, `/api/food/partners/${ids.partnerPlatform}`, { method: 'DELETE' })).status, 409);
    assert.equal((await apiCall(ids.admin, `/api/food/menu/${ids.menuA}`, { method: 'DELETE' })).status, 409);
  });

  it('configures per-trip foodPreorderEnabled opt-in strictly for validated route stops', async (t) => {
    stubAuth(t);

    const tripDoc = {
      _id: ids.tripA,
      busId: ids.busA,
      operatorId: ids.opCompanyA,
      routeId: ids.route1,
      status: 'scheduled',
      foodPreorderEnabled: false,
      enabledFoodStopIds: [],
      async save() {},
    };

    mocks.push(
      t.mock.method(Trip, 'findById', async () => tripDoc),
      t.mock.method(Bus, 'findById', () => queryVal({ _id: ids.busA, operatorId: ids.opCompanyA })),
      t.mock.method(FoodStop, 'find', () => queryVal([{ _id: ids.stop1 }]))
    );

    // Enabling without stops rejected
    const missingStops = await apiCall(ids.opUserA, `/api/trips/${ids.tripA}/food-preorder`, {
      method: 'PATCH',
      body: { foodPreorderEnabled: true, enabledFoodStopIds: [] },
    });
    assert.equal(missingStops.status, 400);

    // Valid enable updates trip opt-in
    const enabled = await apiCall(ids.opUserA, `/api/trips/${ids.tripA}/food-preorder`, {
      method: 'PATCH',
      body: { foodPreorderEnabled: true, enabledFoodStopIds: [ids.stop1] },
    });
    assert.equal(enabled.status, 200);
    assert.equal(tripDoc.foodPreorderEnabled, true);
    assert.deepEqual(tripDoc.enabledFoodStopIds.map(String), [ids.stop1]);

    // Operator B denied access to Operator A trip
    const crossCompanyTrip = await apiCall(ids.opUserB, `/api/trips/${ids.tripA}/food-preorder`, {
      method: 'PATCH',
      body: { foodPreorderEnabled: false },
    });
    assert.equal(crossCompanyTrip.status, 404);
  });
});
