const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

const User = require('../modules/users/User.model');
const Operator = require('../modules/operators/Operator.model');
const Booking = require('../modules/bookings/Booking.model');
const Trip = require('../modules/trips/Trip.model');
const AuditLog = require('../modules/auditLogs/AuditLog.model');
const FoodStop = require('../modules/food/FoodStop.model');
const FoodPartner = require('../modules/food/FoodPartner.model');
const FoodOrder = require('../modules/food/FoodOrder.model');

const prevJwtSecret = process.env.JWT_SECRET;
const testJwtSecret = 'phase2b4-food-lifecycle-tests-32-bytes';
process.env.JWT_SECRET = testJwtSecret;

const app = express();
app.use(express.json());
app.use('/api/food', require('../modules/food/food.routes'));
app.use(require('../middleware/errorHandler'));

const ids = {
  admin: '65f400000000000000000001',
  opUserA: '65f400000000000000000002',
  opUserB: '65f400000000000000000003',
  passengerA: '65f400000000000000000004',
  passengerB: '65f400000000000000000005',
  opCompanyA: '65f400000000000000000011',
  opCompanyB: '65f400000000000000000012',
  tripA: '65f400000000000000000021',
  bookingA: '65f400000000000000000031',
  stopA: '65f400000000000000000041',
  partnerPlatform: '65f400000000000000000051',
  partnerA: '65f400000000000000000052',
  partnerB: '65f400000000000000000053',
  orderA: '65f400000000000000000061',
  orderB: '65f400000000000000000062',
  orderPlatform: '65f400000000000000000063',
};

const queryVal = (val) => {
  const promise = Promise.resolve(val);
  promise.populate = () => promise;
  promise.select = () => promise;
  promise.sort = () => promise;
  promise.skip = () => promise;
  promise.limit = () => promise;
  return promise;
};

const makeLocalTripSchedule = (offsetMs) => {
  const target = new Date(Date.now() + offsetMs);
  const departureDate = new Date(
    Date.UTC(target.getFullYear(), target.getMonth(), target.getDate())
  );
  const hh = String(target.getHours()).padStart(2, '0');
  const mm = String(target.getMinutes()).padStart(2, '0');
  return { departureDate, departureTime: `${hh}:${mm}` };
};

describe('Phase 2B.4 Food Order Lifecycle & Partner Operations APIs', () => {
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

  const stubAuth = (t, auditSink = [], { stubParents = true } = {}) => {
    const usersById = {
      [ids.admin]: { _id: ids.admin, name: 'Admin User', role: 'admin', isActive: true },
      [ids.opUserA]: {
        _id: ids.opUserA,
        name: 'Operator A',
        role: 'operator',
        operatorId: ids.opCompanyA,
        isActive: true,
      },
      [ids.opUserB]: {
        _id: ids.opUserB,
        name: 'Operator B',
        role: 'operator',
        operatorId: ids.opCompanyB,
        isActive: true,
      },
      [ids.passengerA]: { _id: ids.passengerA, name: 'Passenger A', role: 'customer', isActive: true },
      [ids.passengerB]: { _id: ids.passengerB, name: 'Passenger B', role: 'customer', isActive: true },
    };

    mocks.push(
      t.mock.method(User, 'findById', async (id) => usersById[String(id)] || null),
      t.mock.method(Operator, 'findOne', (filter) =>
        queryVal(
          filter?._id === ids.opCompanyA || filter?._id === ids.opCompanyB
            ? { _id: filter._id, isActive: true }
            : null
        )
      ),
      t.mock.method(AuditLog, 'create', async (entry) => {
        auditSink.push(entry);
        return entry;
      })
    );
    if (stubParents) {
      mocks.push(
        t.mock.method(Booking, 'findById', async () => ({
          _id: ids.bookingA,
          bookingStatus: 'confirmed',
          cancellation: { isCancelled: false },
        })),
        t.mock.method(Trip, 'findById', async () => ({
          _id: ids.tripA,
          status: 'scheduled',
        }))
      );
    }
  };

  const fixtures = () => {
    const partnersById = {
      [ids.partnerA]: { _id: ids.partnerA, name: 'Op A Kitchen', operatorId: ids.opCompanyA, prepLeadMinutes: 30 },
      [ids.partnerB]: { _id: ids.partnerB, name: 'Op B Kitchen', operatorId: ids.opCompanyB, prepLeadMinutes: 30 },
      [ids.partnerPlatform]: { _id: ids.partnerPlatform, name: 'Platform Kitchen', operatorId: null, prepLeadMinutes: 45 },
    };
    const ordersById = {
      [ids.orderA]: {
        _id: ids.orderA,
        orderCode: 'FOOD-20261206-OPA001',
        bookingId: ids.bookingA,
        userId: ids.passengerA,
        tripId: ids.tripA,
        operatorId: ids.opCompanyA,
        foodStopId: ids.stopA,
        partnerId: ids.partnerA,
        pickupStopSnapshot: { stopName: 'Vellore Plaza', city: 'Vellore', landmark: 'Gate 2', pickupInstructions: 'Bay 1' },
        items: [{ menuItemId: '65f400000000000000000091', itemName: 'Idli', unitPrice: 100, quantity: 2, lineTotal: 200 }],
        totalAmount: 200,
        status: 'pending',
        paymentMethod: 'pay_at_pickup',
        paymentStatus: 'unpaid',
        statusHistory: [{ status: 'pending', changedBy: ids.passengerA, changedByRole: 'customer', reason: 'Placed' }],
      },
      [ids.orderB]: {
        _id: ids.orderB,
        orderCode: 'FOOD-20261206-OPB001',
        bookingId: ids.bookingA,
        userId: ids.passengerA,
        tripId: ids.tripA,
        operatorId: ids.opCompanyB,
        foodStopId: ids.stopA,
        partnerId: ids.partnerB,
        totalAmount: 150,
        status: 'pending',
        paymentMethod: 'pay_at_pickup',
        paymentStatus: 'unpaid',
        statusHistory: [],
      },
      [ids.orderPlatform]: {
        _id: ids.orderPlatform,
        orderCode: 'FOOD-20261206-PLAT01',
        bookingId: ids.bookingA,
        userId: ids.passengerA,
        tripId: ids.tripA,
        operatorId: ids.opCompanyA, // Trip run by Op A, but partner is platform-wide (operatorId: null)
        foodStopId: ids.stopA,
        partnerId: ids.partnerPlatform,
        totalAmount: 300,
        status: 'pending',
        paymentMethod: 'pay_at_pickup',
        paymentStatus: 'unpaid',
        statusHistory: [],
      },
    };
    return { partnersById, ordersById };
  };

  it('1. Admin lists all orders with validated filters (status, partnerId, tripId, date) and rejects invalid filters', async (t) => {
    stubAuth(t);
    const { ordersById } = fixtures();
    let capturedQuery = null;

    mocks.push(
      t.mock.method(FoodOrder, 'find', (q) => {
        capturedQuery = q;
        return queryVal([ordersById[ids.orderA], ordersById[ids.orderPlatform]]);
      }),
      t.mock.method(FoodOrder, 'countDocuments', async () => 2)
    );

    const res = await fetch(
      `${baseUrl}/api/food/orders?status=pending&partnerId=${ids.partnerA}&tripId=${ids.tripA}&date=2026-12-06&page=1&limit=10`,
      { headers: { Authorization: `Bearer ${tokenFor(ids.admin)}` } }
    );
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.data.orders.length, 2);
    assert.equal(body.data.pagination.total, 2);
    assert.equal(capturedQuery.status, 'pending');
    assert.equal(capturedQuery.partnerId, ids.partnerA);
    assert.equal(capturedQuery.tripId, ids.tripA);
    assert.ok(capturedQuery.createdAt.$gte instanceof Date);
    assert.ok(capturedQuery.createdAt.$lte instanceof Date);

    const badDateRes = await fetch(`${baseUrl}/api/food/orders?date=not-a-date`, {
      headers: { Authorization: `Bearer ${tokenFor(ids.admin)}` },
    });
    assert.equal(badDateRes.status, 400);
  });

  it('2. Operator lists only orders for partners owned by their company and ignores forged operatorId filters', async (t) => {
    stubAuth(t);
    const { partnersById, ordersById } = fixtures();
    let capturedQuery = null;

    mocks.push(
      t.mock.method(FoodPartner, 'find', (filter) => {
        assert.equal(String(filter.operatorId), ids.opCompanyA);
        return queryVal([partnersById[ids.partnerA]]);
      }),
      t.mock.method(FoodOrder, 'find', (q) => {
        capturedQuery = q;
        return queryVal([ordersById[ids.orderA]]);
      }),
      t.mock.method(FoodOrder, 'countDocuments', async () => 1)
    );

    const res = await fetch(
      `${baseUrl}/api/food/orders?operatorId=${ids.opCompanyB}`,
      { headers: { Authorization: `Bearer ${tokenFor(ids.opUserA)}` } }
    );
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.data.orders.length, 1);
    assert.deepEqual(capturedQuery.partnerId.$in, [ids.partnerA]);

    const foreignPartnerRes = await fetch(
      `${baseUrl}/api/food/orders?partnerId=${ids.partnerB}`,
      { headers: { Authorization: `Bearer ${tokenFor(ids.opUserA)}` } }
    );
    assert.equal(foreignPartnerRes.status, 404);
  });

  it('3. Operator cannot update status or record payment for another company or platform-wide partner orders (404); admin can', async (t) => {
    stubAuth(t);
    const { partnersById, ordersById } = fixtures();

    mocks.push(
      t.mock.method(FoodOrder, 'findById', async (id) => ordersById[String(id)] || null),
      t.mock.method(FoodPartner, 'findById', async (id) => partnersById[String(id)] || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => ({
        ...ordersById[String(filter._id)],
        status: update.$set.status,
      }))
    );

    // Operator A blocked from Operator B's order
    const crossCompanyRes = await fetch(`${baseUrl}/api/food/orders/${ids.orderB}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ status: 'accepted' }),
    });
    assert.equal(crossCompanyRes.status, 404);

    // Operator A blocked from platform-wide partner order EVEN when order.operatorId (trip) is Operator A
    const platformByOpRes = await fetch(`${baseUrl}/api/food/orders/${ids.orderPlatform}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ status: 'accepted' }),
    });
    assert.equal(platformByOpRes.status, 404);

    // Operator A blocked from platform-wide payment recording
    ordersById[ids.orderPlatform].status = 'ready_for_pickup';
    const platformPayByOpRes = await fetch(`${baseUrl}/api/food/orders/${ids.orderPlatform}/payment`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
    });
    assert.equal(platformPayByOpRes.status, 404);

    // Admin manages platform-wide partner order successfully
    ordersById[ids.orderPlatform].status = 'pending';
    const adminPlatformRes = await fetch(`${baseUrl}/api/food/orders/${ids.orderPlatform}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({ status: 'accepted', reason: 'Admin accepted platform order' }),
    });
    const adminBody = await adminPlatformRes.json();
    assert.equal(adminPlatformRes.status, 200);
    assert.equal(adminBody.data.order.status, 'accepted');
  });

  it('4. Executes every allowed transition cleanly and records statusHistory + AuditLog', async (t) => {
    const audits = [];
    stubAuth(t, audits);
    const { partnersById, ordersById } = fixtures();
    const orderState = ordersById[ids.orderA];

    mocks.push(
      t.mock.method(FoodOrder, 'findById', async () => orderState),
      t.mock.method(FoodPartner, 'findById', async () => partnersById[ids.partnerA]),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        assert.equal(filter.status, orderState.status);
        orderState.status = update.$set.status;
        orderState.statusHistory.push(update.$push.statusHistory);
        return orderState;
      })
    );

    const sequence = [
      { to: 'accepted', reason: 'Confirmed by kitchen' },
      { to: 'preparing', reason: 'Cooking started' },
      { to: 'ready_for_pickup', reason: 'Packed at counter 1' },
      { to: 'picked_up', reason: 'Handed to passenger' },
    ];

    for (const step of sequence) {
      if (step.to === 'picked_up') {
        orderState.paymentStatus = 'paid_at_pickup';
      }
      const res = await fetch(`${baseUrl}/api/food/orders/${ids.orderA}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
        body: JSON.stringify({ status: step.to, reason: step.reason }),
      });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.data.order.status, step.to);
    }

    assert.equal(orderState.statusHistory.length, 5);
    assert.equal(orderState.statusHistory[4].changedByRole, 'operator');
    assert.equal(orderState.statusHistory[4].reason, 'Handed to passenger');
    assert.equal(audits.length, 4);
    assert.ok(audits.every((a) => a.action === 'FOOD_ORDER_STATUS_UPDATE'));

    // Also verify pending -> rejected on a fresh order
    const rejectOrder = { ...ordersById[ids.orderA], status: 'pending', statusHistory: [] };
    orderState.status = 'pending';
    const rejectRes = await fetch(`${baseUrl}/api/food/orders/${ids.orderA}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ status: 'rejected', reason: 'Kitchen closed early' }),
    });
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectOrder.status, 'pending');
  });

  it('5. Rejects all invalid transitions (409) and protects terminal states (rejected, cancelled, picked_up)', async (t) => {
    const audits = [];
    stubAuth(t, audits);
    const { partnersById, ordersById } = fixtures();
    const order = ordersById[ids.orderA];

    mocks.push(
      t.mock.method(FoodOrder, 'findById', async () => order),
      t.mock.method(FoodPartner, 'findById', async () => partnersById[ids.partnerA])
    );

    const invalidPairs = [
      ['pending', 'preparing'],
      ['pending', 'ready_for_pickup'],
      ['pending', 'picked_up'],
      ['pending', 'cancelled'],
      ['accepted', 'accepted'],
      ['accepted', 'rejected'],
      ['accepted', 'ready_for_pickup'],
      ['accepted', 'picked_up'],
      ['preparing', 'accepted'],
      ['preparing', 'rejected'],
      ['preparing', 'picked_up'],
      ['ready_for_pickup', 'preparing'],
      ['ready_for_pickup', 'rejected'],
      ['rejected', 'accepted'],
      ['cancelled', 'accepted'],
      ['picked_up', 'ready_for_pickup'],
    ];

    for (const [from, to] of invalidPairs) {
      order.status = from;
      const res = await fetch(`${baseUrl}/api/food/orders/${ids.orderA}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
        body: JSON.stringify({ status: to }),
      });
      assert.equal(res.status, 409, `Expected 409 for ${from} -> ${to}`);
    }
    assert.equal(audits.length, 0);
  });

  it('6. Passenger cancellation succeeds before cutoff for pending and accepted orders and records statusHistory + AuditLog', async (t) => {
    const audits = [];
    stubAuth(t, audits, { stubParents: false });
    const { partnersById, ordersById } = fixtures();
    const { departureDate, departureTime } = makeLocalTripSchedule(90 * 60 * 1000);
    const order = ordersById[ids.orderA];

    for (const initialStatus of ['pending', 'accepted']) {
      order.status = initialStatus;
      order.statusHistory = [];

      mocks.push(
        t.mock.method(FoodOrder, 'findById', async () => order),
        t.mock.method(Booking, 'findById', async () => ({ _id: ids.bookingA, userId: ids.passengerA })),
        t.mock.method(Trip, 'findById', async () => ({ _id: ids.tripA, departureDate, departureTime })),
        t.mock.method(FoodStop, 'findById', async () => ({
          _id: ids.stopA,
          estimatedDurationOffsetMinutes: 30,
          cutoffMinutesBeforeStop: 20,
        })),
        t.mock.method(FoodPartner, 'findById', async () => partnersById[ids.partnerA]),
        t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
          assert.equal(filter.status, initialStatus);
          order.status = update.$set.status;
          order.statusHistory.push(update.$push.statusHistory);
          return order;
        })
      );

      const res = await fetch(`${baseUrl}/api/food/orders/${ids.orderA}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
        body: JSON.stringify({ reason: 'Changed my mind' }),
      });
      const body = await res.json();

      assert.equal(res.status, 200);
      assert.equal(body.data.order.status, 'cancelled');
      assert.equal(body.data.order.statusHistory[0].changedByRole, 'customer');
      assert.equal(body.data.order.statusHistory[0].reason, 'Changed my mind');
    }

    assert.equal(audits.length, 2);
    assert.ok(audits.every((a) => a.action === 'FOOD_ORDER_CANCEL'));
  });

  it('7. Passenger cancellation rejects after cutoff, during preparing/ready/terminal states, and for unauthorized users', async (t) => {
    const audits = [];
    stubAuth(t, audits, { stubParents: false });
    const { partnersById, ordersById } = fixtures();
    const order = ordersById[ids.orderA];

    // Case A: Unauthorized passenger (different userId)
    mocks.push(t.mock.method(FoodOrder, 'findById', async () => order));
    const foreignRes = await fetch(`${baseUrl}/api/food/orders/${ids.orderA}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenFor(ids.passengerB)}` },
    });
    assert.equal(foreignRes.status, 404);

    // Case B: Disallowed statuses (preparing, ready_for_pickup, picked_up, rejected, cancelled)
    mocks.push(
      t.mock.method(Booking, 'findById', async () => ({ _id: ids.bookingA, userId: ids.passengerA }))
    );
    for (const blockedStatus of ['preparing', 'ready_for_pickup', 'picked_up', 'rejected', 'cancelled']) {
      order.status = blockedStatus;
      const res = await fetch(`${baseUrl}/api/food/orders/${ids.orderA}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
      });
      assert.equal(res.status, 409, `Expected 409 cancelling ${blockedStatus} order`);
    }

    // Case C: Pending order after effective cutoff (departure +10m, offset +20m => arrival +30m, prepLead 45m => cutoff passed 15m ago)
    order.status = 'pending';
    const { departureDate, departureTime } = makeLocalTripSchedule(10 * 60 * 1000);
    mocks.push(
      t.mock.method(Trip, 'findById', async () => ({ _id: ids.tripA, departureDate, departureTime })),
      t.mock.method(FoodStop, 'findById', async () => ({
        _id: ids.stopA,
        estimatedDurationOffsetMinutes: 20,
        cutoffMinutesBeforeStop: 20,
      })),
      t.mock.method(FoodPartner, 'findById', async () => partnersById[ids.partnerPlatform])
    );
    const pastCutoffRes = await fetch(`${baseUrl}/api/food/orders/${ids.orderA}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
    });
    assert.equal(pastCutoffRes.status, 409);
    assert.equal(audits.length, 0);
  });

  it('8. Payment-at-pickup enforces RBAC, valid ready_for_pickup state, blocks post-pickup unpaid payment, and handles duplicate payment idempotently', async (t) => {
    const audits = [];
    stubAuth(t, audits);
    const { partnersById, ordersById } = fixtures();
    const order = ordersById[ids.orderA];

    mocks.push(
      t.mock.method(FoodOrder, 'findById', async () => order),
      t.mock.method(FoodPartner, 'findById', async () => partnersById[ids.partnerA])
    );

    // Passenger forbidden (403)
    const passengerRes = await fetch(`${baseUrl}/api/food/orders/${ids.orderA}/payment`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenFor(ids.passengerA)}` },
    });
    assert.equal(passengerRes.status, 403);

    // Non-ready states and picked_up+unpaid blocked (409)
    for (const badStatus of ['pending', 'accepted', 'preparing', 'picked_up', 'cancelled', 'rejected']) {
      order.status = badStatus;
      order.paymentStatus = 'unpaid';
      const badRes = await fetch(`${baseUrl}/api/food/orders/${ids.orderA}/payment`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      });
      assert.equal(badRes.status, 409, `Expected 409 recording payment in ${badStatus}`);
    }

    // Valid ready_for_pickup -> paid_at_pickup
    order.status = 'ready_for_pickup';
    order.paymentStatus = 'unpaid';
    let updateCalls = 0;
    mocks.push(
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        updateCalls += 1;
        assert.equal(filter.status, 'ready_for_pickup');
        assert.equal(filter.paymentStatus, 'unpaid');
        assert.equal(update.$set.paymentStatus, 'paid_at_pickup');
        order.paymentStatus = 'paid_at_pickup';
        return order;
      })
    );

    const payRes = await fetch(`${baseUrl}/api/food/orders/${ids.orderA}/payment`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
    });
    const payBody = await payRes.json();

    assert.equal(payRes.status, 200);
    assert.equal(payBody.data.alreadyPaid, false);
    assert.equal(payBody.data.order.paymentStatus, 'paid_at_pickup');
    assert.equal(payBody.data.order.paymentMethod, 'pay_at_pickup');
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, 'FOOD_ORDER_PAYMENT_RECORD');

    // Duplicate call returns idempotent 200 without second update or audit entry
    const dupPayRes = await fetch(`${baseUrl}/api/food/orders/${ids.orderA}/payment`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
    });
    const dupPayBody = await dupPayRes.json();

    assert.equal(dupPayRes.status, 200);
    assert.equal(dupPayBody.data.alreadyPaid, true);
    assert.equal(updateCalls, 1);
    assert.equal(audits.length, 1);
  });

  it('9. Concurrent transition conflict returns 409 cleanly when atomic conditional update fails', async (t) => {
    const audits = [];
    stubAuth(t, audits);
    const { partnersById, ordersById } = fixtures();
    const order = ordersById[ids.orderA];
    order.status = 'pending';

    mocks.push(
      t.mock.method(FoodOrder, 'findById', async () => order),
      t.mock.method(FoodPartner, 'findById', async () => partnersById[ids.partnerA]),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async () => null)
    );

    const res = await fetch(`${baseUrl}/api/food/orders/${ids.orderA}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ status: 'accepted' }),
    });

    assert.equal(res.status, 409);
    assert.equal(audits.length, 0);
  });
});
