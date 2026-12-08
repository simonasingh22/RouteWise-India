const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

const User = require('../modules/users/User.model');
const Operator = require('../modules/operators/Operator.model');
const Bus = require('../modules/buses/Bus.model');
const Booking = require('../modules/bookings/Booking.model');
const Cancellation = require('../modules/cancellations/Cancellation.model');
const Payment = require('../modules/payments/Payment.model');
const Seat = require('../modules/seats/Seat.model');
const Trip = require('../modules/trips/Trip.model');
const AuditLog = require('../modules/auditLogs/AuditLog.model');
const FoodStop = require('../modules/food/FoodStop.model');
const FoodPartner = require('../modules/food/FoodPartner.model');
const FoodMenuItem = require('../modules/food/FoodMenuItem.model');
const FoodOrder = require('../modules/food/FoodOrder.model');

const { cancelBooking } = require('../modules/cancellations/cancellations.controller');
const {
  cancelSingleOrderAtomically,
  persistParentSyncSummary,
  syncFoodOrdersForBookingCancellation,
  reconcileActiveFoodOrdersForCancelledParents,
  orchestrateCancelledParentReconciliation,
} = require('../modules/food/foodOrderSync.service');

const prevJwtSecret = process.env.JWT_SECRET;
const testJwtSecret = 'phase2b5-food-sync-hardening-tests-32b';
process.env.JWT_SECRET = testJwtSecret;

const app = express();
app.use(express.json());
app.use('/api/food', require('../modules/food/food.routes'));
app.use('/api/trips', require('../modules/trips/trips.routes'));
app.use(require('../middleware/errorHandler'));

const ids = {
  admin: '65f500000000000000000001',
  opUserA: '65f500000000000000000002',
  opUserB: '65f500000000000000000003',
  customerA: '65f500000000000000000004',
  opCompanyA: '65f500000000000000000011',
  opCompanyB: '65f500000000000000000012',
  busA: '65f500000000000000000021',
  tripA: '65f500000000000000000031',
  tripB: '65f500000000000000000032',
  bookingA: '65f500000000000000000041',
  paymentA: '65f500000000000000000051',
  partnerA: '65f500000000000000000061',
  partnerPlatform: '65f500000000000000000062',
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

const invokeController = (handler, req) =>
  new Promise((resolve) => {
    handler(
      { headers: {}, socket: {}, ...req },
      {
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(body) {
          resolve({ statusCode: this.statusCode, body });
        },
      },
      (error) => resolve({ error })
    );
  });

const makeOrder = (suffix, overrides = {}) => ({
  _id: `65f5000000000000000001${String(suffix).padStart(2, '0')}`,
  orderCode: `FOOD-20261206-SYNC${String(suffix).padStart(2, '0')}`,
  bookingId: ids.bookingA,
  userId: ids.customerA,
  tripId: ids.tripA,
  operatorId: ids.opCompanyA,
  foodStopId: '65f500000000000000000071',
  partnerId: ids.partnerA,
  status: 'pending',
  paymentMethod: 'pay_at_pickup',
  paymentStatus: 'unpaid',
  paidAt: null,
  paidBy: null,
  waivedAt: null,
  waivedBy: null,
  waivedReason: '',
  cancellationSource: null,
  cancellationSourceRefId: null,
  totalAmount: 180,
  statusHistory: [
    {
      status: overrides.status || 'pending',
      changedAt: new Date(),
      changedBy: ids.customerA,
      changedByRole: 'customer',
      reason: 'Initial state',
    },
  ],
  ...overrides,
});

describe('Phase 2B.5 Bus Cancellation Sync & Food Workflow Hardening', () => {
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

  const stubUsersAndAudit = (t, auditSink = []) => {
    const usersById = {
      [ids.admin]: { _id: ids.admin, name: 'Admin', role: 'admin', isActive: true },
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
      [ids.customerA]: { _id: ids.customerA, name: 'Customer A', role: 'customer', isActive: true },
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
  };

  const setupBookingCancellationHarness = (t, orders, { failOrderIds = new Set(), queryShouldFail = false } = {}) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const departure = new Date(Date.now() + 30 * 60 * 60 * 1000);
    const trip = {
      _id: ids.tripA,
      departureDate: departure,
      departureTime: `${String(departure.getHours()).padStart(2, '0')}:${String(departure.getMinutes()).padStart(2, '0')}`,
      availableSeats: 8,
      totalSeats: 10,
      seatReleaseCancellationIds: [],
      status: 'scheduled',
    };
    const booking = {
      _id: ids.bookingA,
      pnr: 'RW26SYNC01',
      userId: ids.customerA,
      paymentId: ids.paymentA,
      tripId: trip,
      operatorId: {
        _id: ids.opCompanyA,
        cancellationPolicy: { fullRefundHours: 24, partialRefundHours: 12, noRefundHours: 4, cancellationChargePercent: 10 },
      },
      passengers: [{ seatNumber: 'A1' }],
      totalAmount: 1000,
      bookingStatus: 'confirmed',
      paymentStatus: 'paid',
      cancellation: { isCancelled: false },
      async save() {},
    };
    const payment = {
      _id: ids.paymentA,
      bookingId: ids.bookingA,
      userId: ids.customerA,
      amount: 1000,
      status: 'captured',
      refund: { status: 'none', amount: 0, refundId: null, cancellationId: null },
    };
    let cancellation = null;
    const ordersById = new Map(orders.map((o) => [String(o._id), o]));

    mocks.push(
      t.mock.method(Booking, 'findById', () => queryVal(booking)),
      t.mock.method(Booking, 'updateOne', async (_filter, update) => {
        if (update?.$set?.foodOrderSync) {
          booking.foodOrderSync = update.$set.foodOrderSync;
        }
        return { modifiedCount: 1 };
      }),
      t.mock.method(Cancellation, 'findOne', async () => cancellation),
      t.mock.method(Cancellation, 'create', async (doc) => {
        cancellation = { _id: '65f500000000000000000099', ...doc, async save() {} };
        return cancellation;
      }),
      t.mock.method(Payment, 'findOne', async () => payment),
      t.mock.method(Payment, 'findOneAndUpdate', async (_f, u) => {
        for (const [k, v] of Object.entries(u.$set)) {
          const parts = k.split('.');
          let target = payment;
          for (const p of parts.slice(0, -1)) target = target[p] ||= {};
          target[parts.at(-1)] = v;
        }
        return payment;
      }),
      t.mock.method(Seat, 'updateMany', async () => ({ modifiedCount: 1 })),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        trip.availableSeats += u.$inc.availableSeats;
        trip.seatReleaseCancellationIds.push(String(u.$addToSet.seatReleaseCancellationIds));
        return { modifiedCount: 1 };
      }),
      t.mock.method(FoodOrder, 'find', async (filter) => {
        assert.equal(String(filter.bookingId), ids.bookingA);
        if (queryShouldFail) throw new Error('FoodOrder store read error');
        return orders;
      }),
      t.mock.method(FoodOrder, 'findById', async (id) => ordersById.get(String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = ordersById.get(String(filter._id));
        if (!ord) return null;
        if (failOrderIds.has(String(ord._id))) {
          throw new Error('FoodOrder transient write failure');
        }
        if (filter.status && ord.status !== filter.status) return null;
        Object.assign(ord, update.$set);
        if (update.$push?.statusHistory) {
          ord.statusHistory.push(update.$push.statusHistory);
        }
        return ord;
      })
    );

    return { booking, payment, audits, getCancellation: () => cancellation };
  };

  it('1. Booking cancellation cancels pending/accepted/preparing/ready orders, preserves terminals, logs disruptions, and retries idempotently', async (t) => {
    const orders = [
      makeOrder(1, { status: 'pending' }),
      makeOrder(2, { status: 'accepted' }),
      makeOrder(3, { status: 'preparing' }),
      makeOrder(4, { status: 'ready_for_pickup' }),
      makeOrder(5, { status: 'picked_up', paymentStatus: 'paid_at_pickup' }),
      makeOrder(6, { status: 'rejected' }),
      makeOrder(7, { status: 'cancelled' }),
    ];

    const harness = setupBookingCancellationHarness(t, orders);

    const res1 = await invokeController(cancelBooking, {
      user: { _id: ids.customerA, role: 'customer' },
      body: { bookingId: ids.bookingA, reason: 'Plans changed' },
    });

    assert.equal(res1.statusCode, 200, res1.error?.stack);
    assert.equal(harness.booking.bookingStatus, 'cancelled');
    assert.equal(harness.booking.paymentStatus, 'partially_refunded');
    assert.equal(res1.body.data.foodOrderSync.status, 'completed');
    assert.equal(res1.body.data.foodOrderSync.cancelledCount, 4);
    assert.equal(res1.body.data.foodOrderSync.alreadyTerminalCount, 3);
    assert.equal(res1.body.data.foodOrderSync.disruptionsRecorded, 2);

    for (const idx of [0, 1, 2, 3]) {
      assert.equal(orders[idx].status, 'cancelled');
      assert.equal(orders[idx].cancellationSource, 'booking_cancelled');
      assert.equal(orders[idx].statusHistory.length, 2);
    }
    assert.match(orders[2].statusHistory[1].reason, /preparing/i);
    assert.match(orders[3].statusHistory[1].reason, /ready for pickup/i);

    // Terminal orders unchanged
    assert.equal(orders[4].status, 'picked_up');
    assert.equal(orders[5].status, 'rejected');
    assert.equal(orders[6].status, 'cancelled');
    assert.equal(orders[4].statusHistory.length, 1);
    assert.equal(orders[5].statusHistory.length, 1);
    assert.equal(orders[6].statusHistory.length, 1);

    const syncAuditsAfterFirst = harness.audits.filter((a) => a.action === 'FOOD_ORDER_SYNC_CANCEL');
    const disruptionAudits = harness.audits.filter((a) => a.action === 'FOOD_ORDER_PREP_DISRUPTION');
    assert.equal(syncAuditsAfterFirst.length, 4);
    assert.equal(disruptionAudits.length, 2);

    // Idempotent retry must NOT duplicate statusHistory or AuditLog records
    const res2 = await invokeController(cancelBooking, {
      user: { _id: ids.customerA, role: 'customer' },
      body: { bookingId: ids.bookingA, reason: 'Plans changed' },
    });

    assert.equal(res2.statusCode, 200);
    assert.equal(res2.body.data.duplicate, true);
    assert.equal(res2.body.data.foodOrderSync.cancelledCount, 0);
    assert.equal(res2.body.data.foodOrderSync.alreadyTerminalCount, 7);
    assert.equal(orders[0].statusHistory.length, 2);
    assert.equal(harness.audits.filter((a) => a.action === 'FOOD_ORDER_SYNC_CANCEL').length, 4);
    assert.equal(harness.audits.filter((a) => a.action === 'FOOD_ORDER_PREP_DISRUPTION').length, 2);
  });

  it('2. Partial food synchronization failure is observable via sync summary & audit log without corrupting bus booking cancellation, and retry recovers cleanly', async (t) => {
    const orders = [
      makeOrder(1, { status: 'pending' }),
      makeOrder(2, { status: 'preparing' }),
    ];
    const failOrderIds = new Set([String(orders[1]._id)]);
    const harness = setupBookingCancellationHarness(t, orders, { failOrderIds });

    const res1 = await invokeController(cancelBooking, {
      user: { _id: ids.customerA, role: 'customer' },
      body: { bookingId: ids.bookingA, reason: 'Emergency' },
    });

    assert.equal(res1.statusCode, 200, res1.error?.stack);
    assert.equal(harness.booking.bookingStatus, 'cancelled');
    assert.equal(harness.payment.refund.status, 'processed');
    assert.equal(res1.body.data.foodOrderSync.status, 'partial_failure');
    assert.equal(res1.body.data.foodOrderSync.cancelledCount, 1);
    assert.equal(res1.body.data.foodOrderSync.failedCount, 1);
    assert.deepEqual(res1.body.data.foodOrderSync.failedOrderIds, [String(orders[1]._id)]);
    assert.equal(harness.audits.filter((a) => a.action === 'FOOD_ORDER_SYNC_FAILED').length, 1);
    assert.equal(orders[0].status, 'cancelled');
    assert.equal(orders[1].status, 'preparing');

    // Recover failed order on cancellation retry
    failOrderIds.clear();
    const res2 = await invokeController(cancelBooking, {
      user: { _id: ids.customerA, role: 'customer' },
      body: { bookingId: ids.bookingA, reason: 'Emergency' },
    });

    assert.equal(res2.statusCode, 200);
    assert.equal(res2.body.data.duplicate, true);
    assert.equal(res2.body.data.foodOrderSync.status, 'completed');
    assert.equal(res2.body.data.foodOrderSync.cancelledCount, 1);
    assert.equal(res2.body.data.foodOrderSync.alreadyTerminalCount, 1);
    assert.equal(orders[1].status, 'cancelled');
    assert.equal(orders[1].cancellationSource, 'booking_cancelled');
  });

  it('3. Trip cancellation (DELETE & PATCH status=cancelled) synchronizes eligible trip food orders only, leaves non-cancel updates and unrelated trips untouched, and retries idempotently', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const tripA = {
      _id: ids.tripA,
      operatorId: ids.opCompanyA,
      busId: ids.busA,
      status: 'scheduled',
      async save() {},
    };
    const tripOrders = [
      makeOrder(10, { tripId: ids.tripA, status: 'accepted' }),
      makeOrder(11, { tripId: ids.tripA, status: 'preparing' }),
      makeOrder(12, { tripId: ids.tripA, status: 'picked_up', paymentStatus: 'paid_at_pickup' }),
    ];
    const unrelatedOrder = makeOrder(13, { tripId: ids.tripB, status: 'pending' });
    const ordersById = new Map([...tripOrders, unrelatedOrder].map((o) => [String(o._id), o]));

    mocks.push(
      t.mock.method(Trip, 'findById', async (id) => (String(id) === ids.tripA ? tripA : null)),
      t.mock.method(Trip, 'updateOne', async (_filter, update) => {
        if (update?.$set?.foodOrderSync) {
          tripA.foodOrderSync = update.$set.foodOrderSync;
        }
        return { modifiedCount: 1 };
      }),
      t.mock.method(Bus, 'findById', () => queryVal({ _id: ids.busA, operatorId: ids.opCompanyA })),
      t.mock.method(Booking, 'countDocuments', async () => 0),
      t.mock.method(Seat, 'updateMany', async () => ({ modifiedCount: 0 })),
      t.mock.method(FoodOrder, 'find', async (filter) => {
        if (String(filter.tripId) === ids.tripA) return tripOrders;
        return [];
      }),
      t.mock.method(FoodOrder, 'findById', async (id) => ordersById.get(String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = ordersById.get(String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        Object.assign(ord, update.$set);
        ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      })
    );

    // Non-cancellation status change (scheduled -> boarding) MUST NOT cancel food orders
    const boardingRes = await fetch(`${baseUrl}/api/trips/${ids.tripA}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ status: 'boarding' }),
    });
    assert.equal(boardingRes.status, 200);
    assert.equal(tripOrders[0].status, 'accepted');
    assert.equal(tripOrders[1].status, 'preparing');

    // Cancel trip via DELETE /api/trips/:id
    const cancelRes = await fetch(`${baseUrl}/api/trips/${ids.tripA}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ reason: 'Vehicle breakdown' }),
    });
    const cancelBody = await cancelRes.json();

    assert.equal(cancelRes.status, 200);
    assert.equal(cancelBody.data.foodOrderSync.status, 'completed');
    assert.equal(cancelBody.data.foodOrderSync.source, 'trip_cancelled');
    assert.equal(cancelBody.data.foodOrderSync.cancelledCount, 2);
    assert.equal(cancelBody.data.foodOrderSync.alreadyTerminalCount, 1);
    assert.equal(tripOrders[0].status, 'cancelled');
    assert.equal(tripOrders[0].cancellationSource, 'trip_cancelled');
    assert.equal(tripOrders[1].status, 'cancelled');
    assert.equal(tripOrders[1].cancellationSource, 'trip_cancelled');
    assert.match(tripOrders[1].statusHistory[1].reason, /Parent trip cancelled while order was preparing/i);
    assert.equal(tripOrders[2].status, 'picked_up');
    assert.equal(unrelatedOrder.status, 'pending');

    // Retry via PATCH /status=cancelled is idempotent (no duplicate audits or history)
    const statusCancelRes = await fetch(`${baseUrl}/api/trips/${ids.tripA}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ status: 'cancelled', reason: 'Retry check' }),
    });
    const statusCancelBody = await statusCancelRes.json();

    assert.equal(statusCancelRes.status, 200);
    assert.equal(statusCancelBody.data.duplicate, true);
    assert.equal(statusCancelBody.data.foodOrderSync.cancelledCount, 0);
    assert.equal(statusCancelBody.data.foodOrderSync.alreadyTerminalCount, 3);
    assert.equal(statusCancelBody.data.foodOrderSync.durableTrackingSaved, true);
    assert.equal(tripA.foodOrderSync.status, 'completed');
    assert.equal(tripOrders[0].statusHistory.length, 2);
    assert.equal(audits.filter((a) => a.action === 'FOOD_ORDER_SYNC_CANCEL').length, 2);
    assert.equal(audits.filter((a) => a.action === 'TRIP_CANCEL').length, 1);
  });

  it('4. Blocks pickup of unpaid orders (409), persists paidAt/paidBy idempotently, authorizes waivers with reason, and allows pickup for paid or waived orders', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const partnerA = { _id: ids.partnerA, name: 'Op A Kitchen', operatorId: ids.opCompanyA };
    const partnerPlatform = { _id: ids.partnerPlatform, name: 'Platform Kitchen', operatorId: null };
    const orderUnpaid = makeOrder(21, { status: 'ready_for_pickup', paymentStatus: 'unpaid', partnerId: ids.partnerA });
    const orderWaivable = makeOrder(22, { status: 'ready_for_pickup', paymentStatus: 'unpaid', partnerId: ids.partnerA });
    const ordersById = new Map([
      [String(orderUnpaid._id), orderUnpaid],
      [String(orderWaivable._id), orderWaivable],
    ]);

    mocks.push(
      t.mock.method(Booking, 'findById', async () => ({
        _id: ids.bookingA,
        bookingStatus: 'confirmed',
        cancellation: { isCancelled: false },
      })),
      t.mock.method(Trip, 'findById', async () => ({ _id: ids.tripA, status: 'scheduled' })),
      t.mock.method(FoodOrder, 'findById', async (id) => ordersById.get(String(id)) || null),
      t.mock.method(FoodPartner, 'findById', async (id) =>
        String(id) === ids.partnerPlatform ? partnerPlatform : partnerA
      ),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = ordersById.get(String(filter._id));
        if (!ord) return null;
        if (filter.status && ord.status !== filter.status) return null;
        if (filter.paymentStatus?.$in && !filter.paymentStatus.$in.includes(ord.paymentStatus)) return null;
        if (typeof filter.paymentStatus === 'string' && ord.paymentStatus !== filter.paymentStatus) return null;
        Object.assign(ord, update.$set);
        if (update.$push?.statusHistory) ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      })
    );

    // 1. Unpaid ready_for_pickup -> picked_up MUST fail (409)
    const unpaidPickupRes = await fetch(`${baseUrl}/api/food/orders/${orderUnpaid._id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ status: 'picked_up' }),
    });
    assert.equal(unpaidPickupRes.status, 409);
    assert.equal(orderUnpaid.status, 'ready_for_pickup');

    // 2. Record payment persists paidAt and paidBy, remains idempotent on repeat
    const payRes = await fetch(`${baseUrl}/api/food/orders/${orderUnpaid._id}/payment`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
    });
    const payBody = await payRes.json();
    assert.equal(payRes.status, 200);
    assert.equal(payBody.data.order.paymentStatus, 'paid_at_pickup');
    assert.ok(payBody.data.order.paidAt);
    assert.equal(String(payBody.data.order.paidBy), ids.opUserA);

    const payDupRes = await fetch(`${baseUrl}/api/food/orders/${orderUnpaid._id}/payment`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
    });
    const payDupBody = await payDupRes.json();
    assert.equal(payDupRes.status, 200);
    assert.equal(payDupBody.data.alreadyPaid, true);
    assert.equal(audits.filter((a) => a.action === 'FOOD_ORDER_PAYMENT_RECORD').length, 1);

    // 3. Paid order can now be picked up (200)
    const paidPickupRes = await fetch(`${baseUrl}/api/food/orders/${orderUnpaid._id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ status: 'picked_up' }),
    });
    assert.equal(paidPickupRes.status, 200);
    assert.equal(orderUnpaid.status, 'picked_up');

    // 4. Waiver authorization & reason checks: customer forbidden (403), cross-operator blocked (404), blank reason (400)
    const custWaiveRes = await fetch(`${baseUrl}/api/food/orders/${orderWaivable._id}/payment/waive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.customerA)}` },
      body: JSON.stringify({ reason: 'Passenger wants free food' }),
    });
    assert.equal(custWaiveRes.status, 403);

    const foreignOpWaiveRes = await fetch(`${baseUrl}/api/food/orders/${orderWaivable._id}/payment/waive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserB)}` },
      body: JSON.stringify({ reason: 'Unauthorized company' }),
    });
    assert.equal(foreignOpWaiveRes.status, 404);

    const noReasonWaiveRes = await fetch(`${baseUrl}/api/food/orders/${orderWaivable._id}/payment/waive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ reason: '  ' }),
    });
    assert.equal(noReasonWaiveRes.status, 400);

    // 5. Authorized waiver succeeds, stores actor/timestamp/reason, and permits pickup
    const waiveRes = await fetch(`${baseUrl}/api/food/orders/${orderWaivable._id}/payment/waive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ reason: 'Complimentary delay compensation' }),
    });
    const waiveBody = await waiveRes.json();
    assert.equal(waiveRes.status, 200);
    assert.equal(waiveBody.data.order.paymentStatus, 'waived');
    assert.ok(waiveBody.data.order.waivedAt);
    assert.equal(String(waiveBody.data.order.waivedBy), ids.opUserA);
    assert.equal(waiveBody.data.order.waivedReason, 'Complimentary delay compensation');
    assert.equal(audits.filter((a) => a.action === 'FOOD_ORDER_PAYMENT_WAIVE').length, 1);

    const waivedPickupRes = await fetch(`${baseUrl}/api/food/orders/${orderWaivable._id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ status: 'picked_up' }),
    });
    assert.equal(waivedPickupRes.status, 200);
    assert.equal(orderWaivable.status, 'picked_up');
  });

  it('5. Partner cannot advance, collect payment, or waive payment when parent Booking or Trip is cancelled (409), and stale active orders are reconciled without altering terminal history', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const partnerA = { _id: ids.partnerA, name: 'Op A Kitchen', operatorId: ids.opCompanyA };
    const stalePending = makeOrder(31, { status: 'pending', partnerId: ids.partnerA });
    const staleReady = makeOrder(32, { status: 'ready_for_pickup', paymentStatus: 'unpaid', partnerId: ids.partnerA });
    const pickedUpOrder = makeOrder(33, { status: 'picked_up', paymentStatus: 'paid_at_pickup', partnerId: ids.partnerA });
    const activeQueryOrders = [stalePending, pickedUpOrder];
    const ordersById = new Map([stalePending, staleReady, pickedUpOrder].map((o) => [String(o._id), o]));

    let currentBooking = {
      _id: ids.bookingA,
      bookingStatus: 'cancelled',
      cancellation: { isCancelled: true, cancellationReason: 'Booking cancelled' },
    };
    let currentTrip = { _id: ids.tripA, status: 'scheduled' };

    mocks.push(
      t.mock.method(Booking, 'findById', async () => currentBooking),
      t.mock.method(Booking, 'updateOne', async () => ({ modifiedCount: 1 })),
      t.mock.method(Trip, 'findById', async () => currentTrip),
      t.mock.method(Trip, 'updateOne', async () => ({ modifiedCount: 1 })),
      t.mock.method(FoodPartner, 'findById', async () => partnerA),
      t.mock.method(FoodOrder, 'find', async () => activeQueryOrders),
      t.mock.method(FoodOrder, 'findById', async (id) => ordersById.get(String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = ordersById.get(String(filter._id));
        if (!ord || (filter.status && ord.status !== filter.status)) return null;
        Object.assign(ord, update.$set);
        if (update.$push?.statusHistory) ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      })
    );

    // Booking cancelled: partner cannot advance stalePending (409) and stale order gets reconciled
    const advanceBookingCancelledRes = await fetch(`${baseUrl}/api/food/orders/${stalePending._id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ status: 'accepted' }),
    });
    assert.equal(advanceBookingCancelledRes.status, 409);
    assert.equal(stalePending.status, 'cancelled');
    assert.equal(stalePending.cancellationSource, 'booking_cancelled');

    // Reset parents for Trip cancelled check and register active staleReady orders
    currentBooking = { _id: ids.bookingA, bookingStatus: 'confirmed', cancellation: { isCancelled: false } };
    currentTrip = { _id: ids.tripA, status: 'cancelled' };
    activeQueryOrders.push(staleReady);

    // Terminal order stays protected (409) without adding history entries
    const terminalHistoryLen = pickedUpOrder.statusHistory.length;
    const terminalRes = await fetch(`${baseUrl}/api/food/orders/${pickedUpOrder._id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ status: 'ready_for_pickup' }),
    });
    assert.equal(terminalRes.status, 409);
    assert.equal(pickedUpOrder.statusHistory.length, terminalHistoryLen);

    // Trip cancelled: partner cannot collect payment or waive payment on staleReady (409)
    const payRes = await fetch(`${baseUrl}/api/food/orders/${staleReady._id}/payment`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
    });
    assert.equal(payRes.status, 409);
    assert.equal(staleReady.status, 'cancelled');
    assert.equal(staleReady.cancellationSource, 'trip_cancelled');

    const staleReady2 = makeOrder(34, { status: 'ready_for_pickup', paymentStatus: 'unpaid', partnerId: ids.partnerA });
    ordersById.set(String(staleReady2._id), staleReady2);
    activeQueryOrders.push(staleReady2);
    const waiveRes = await fetch(`${baseUrl}/api/food/orders/${staleReady2._id}/payment/waive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ reason: 'Goodwill waiver' }),
    });
    assert.equal(waiveRes.status, 409);
    assert.equal(staleReady2.status, 'cancelled');
  });

  it('6. Closes both creation/cancellation race orderings (post-create recheck cancels late insert and blocks active 201 return)', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const futureTarget = new Date(Date.now() + 3 * 60 * 60 * 1000);
    const departureDate = new Date(
      Date.UTC(futureTarget.getFullYear(), futureTarget.getMonth(), futureTarget.getDate())
    );
    const departureTime = `${String(futureTarget.getHours()).padStart(2, '0')}:${String(
      futureTarget.getMinutes()
    ).padStart(2, '0')}`;

    const stopId = '65f500000000000000000071';
    const routeId = '65f500000000000000000081';
    const menuId = '65f500000000000000000091';

    let bookingReads = 0;
    let persistedOrder = null;

    mocks.push(
      t.mock.method(FoodOrder, 'findOne', async () => null),
      t.mock.method(Booking, 'findById', async () => {
        bookingReads += 1;
        // First read (pre-check): active booking; Second read (post-create recheck): parent was cancelled mid-flight!
        return {
          _id: ids.bookingA,
          userId: ids.customerA,
          tripId: ids.tripA,
          operatorId: ids.opCompanyA,
          bookingStatus: bookingReads === 1 ? 'confirmed' : 'cancelled',
          paymentStatus: 'paid',
          cancellation:
            bookingReads === 1
              ? { isCancelled: false }
              : { isCancelled: true, cancellationReason: 'Concurrent bus cancel' },
        };
      }),
      t.mock.method(Trip, 'findById', async () => ({
        _id: ids.tripA,
        routeId,
        operatorId: ids.opCompanyA,
        departureDate,
        departureTime,
        status: 'scheduled',
        foodPreorderEnabled: true,
        enabledFoodStopIds: [stopId],
      })),
      t.mock.method(FoodStop, 'findById', async () => ({
        _id: stopId,
        routeId,
        stopName: 'Stop 1',
        city: 'Vellore',
        cutoffMinutesBeforeStop: 15,
        estimatedDurationOffsetMinutes: 60,
        isActive: true,
      })),
      t.mock.method(FoodPartner, 'findById', async () => ({
        _id: ids.partnerA,
        foodStopId: stopId,
        operatorId: ids.opCompanyA,
        prepLeadMinutes: 15,
        isAcceptingOrders: true,
        isActive: true,
      })),
      t.mock.method(FoodMenuItem, 'find', () =>
        queryVal([{ _id: menuId, partnerId: ids.partnerA, name: 'Dosa', price: 90, isActive: true, isAvailable: true, maxQuantityPerOrder: 5 }])
      ),
      t.mock.method(FoodOrder, 'create', async (doc) => {
        persistedOrder = { _id: '65f500000000000000000199', orderCode: 'FOOD-RACE-INSERT', ...doc };
        return persistedOrder;
      }),
      t.mock.method(FoodOrder, 'findById', async (id) =>
        persistedOrder && String(id) === String(persistedOrder._id) ? persistedOrder : null
      ),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        if (!persistedOrder || String(filter._id) !== String(persistedOrder._id)) return null;
        if (filter.status && persistedOrder.status !== filter.status) return null;
        Object.assign(persistedOrder, update.$set);
        persistedOrder.statusHistory.push(update.$push.statusHistory);
        return persistedOrder;
      })
    );

    // Race Ordering 2: parent booking cancelled between pre-check and FoodOrder.create completion
    const res = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.customerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: stopId,
        partnerId: ids.partnerA,
        items: [{ menuItemId: menuId, quantity: 1 }],
        idempotencyKey: 'race-create-vs-cancel-1',
      }),
    });

    assert.equal(res.status, 409);
    assert.ok(persistedOrder);
    assert.equal(persistedOrder.status, 'cancelled');
    assert.equal(persistedOrder.cancellationSource, 'booking_cancelled');
    assert.equal(persistedOrder.statusHistory.length, 2);
    assert.equal(audits.filter((a) => a.action === 'FOOD_ORDER_CREATE').length, 0);
    assert.equal(audits.filter((a) => a.action === 'FOOD_ORDER_SYNC_CANCEL').length, 1);
  });

  it('7. Handles AuditLog and durable-summary write failures honestly without breaking cancellation, and reconciles via /orders/reconcile without relying on AuditLog', async (t) => {
    const orders = [makeOrder(41, { status: 'accepted', partnerId: ids.partnerA })];
    const failOrderIds = new Set([String(orders[0]._id)]);
    const harness = setupBookingCancellationHarness(t, orders, { failOrderIds });

    // Simulate BOTH AuditLog failing AND Booking.updateOne (durable summary) failing during outage
    mocks.push(
      t.mock.method(AuditLog, 'create', async () => {
        throw new Error('AuditLog store down');
      }),
      t.mock.method(Booking, 'updateOne', async () => {
        throw new Error('Booking updateOne down');
      })
    );

    const resOutage = await invokeController(cancelBooking, {
      user: { _id: ids.customerA, role: 'customer' },
      body: { bookingId: ids.bookingA, reason: 'Outage test' },
    });

    // Original bus cancellation STILL succeeds, but foodOrderSync honestly reports failed audit + durableTrackingSaved: false
    assert.equal(resOutage.statusCode, 200);
    assert.equal(harness.booking.bookingStatus, 'cancelled');
    assert.equal(resOutage.body.data.foodOrderSync.status, 'failed');
    assert.equal(resOutage.body.data.foodOrderSync.auditRecorded, false);
    assert.equal(resOutage.body.data.foodOrderSync.durableTrackingSaved, false);
    assert.equal(orders[0].status, 'accepted');

    // Now DB recovers — clear failures & re-stub normal AuditLog/Booking.updateOne
    // Crucially: zero FOOD_ORDER_SYNC_FAILED AuditLog and zero booking.foodOrderSync exist in DB!
    failOrderIds.clear();
    const recoveryAudits = [];
    let persistedSyncOnBooking = null;
    mocks.push(
      t.mock.method(AuditLog, 'create', async (entry) => {
        recoveryAudits.push(entry);
        return entry;
      }),
      t.mock.method(Booking, 'updateOne', async (_f, u) => {
        persistedSyncOnBooking = u.$set.foodOrderSync;
        return { modifiedCount: 1 };
      }),
      t.mock.method(Booking, 'find', async () => [
        { _id: ids.bookingA, bookingStatus: 'cancelled', cancellation: { isCancelled: true } },
      ]),
      t.mock.method(Trip, 'find', async () => []),
      t.mock.method(FoodOrder, 'find', async () => orders),
      t.mock.method(FoodPartner, 'find', () => queryVal([{ _id: ids.partnerA, operatorId: ids.opCompanyA }]))
    );

    // Operator A reconciles their own orphaned order safely (scoped — does NOT overwrite parent global sync)
    const reconcileRes = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({}),
    });
    const reconcileBody = await reconcileRes.json();

    assert.equal(reconcileRes.status, 200);
    assert.equal(reconcileBody.data.reconciliation.partnerScoped, true);
    assert.equal(reconcileBody.data.reconciliation.cancelledCount, 1);
    assert.equal(orders[0].status, 'cancelled');
    assert.equal(persistedSyncOnBooking, null);
    assert.equal(recoveryAudits.filter((a) => a.action === 'FOOD_ORDER_SYNC_CANCEL').length, 1);

    // Admin global sync retry persists parent durable summary cleanly
    const adminRetry = await invokeController(cancelBooking, {
      user: { _id: ids.admin, role: 'admin' },
      body: { bookingId: ids.bookingA, reason: 'Admin global reconciliation' },
    });
    assert.equal(adminRetry.statusCode, 200);
    assert.equal(persistedSyncOnBooking.status, 'completed');
    assert.equal(persistedSyncOnBooking.durableTrackingSaved, true);
  });

  it('8. Concurrent sync attempts do not duplicate statusHistory or cancellation audit records', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const sharedOrder = makeOrder(51, { status: 'accepted' });
    const terminalOrder = makeOrder(52, { status: 'picked_up', paymentStatus: 'paid_at_pickup' });

    mocks.push(
      t.mock.method(FoodOrder, 'find', async () => [sharedOrder, terminalOrder]),
      t.mock.method(FoodOrder, 'findById', async (id) =>
        String(id) === String(sharedOrder._id) ? sharedOrder : terminalOrder
      ),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        // Atomic check: only first racer matches status === 'accepted'
        if (String(filter._id) !== String(sharedOrder._id) || sharedOrder.status !== filter.status) {
          return null;
        }
        Object.assign(sharedOrder, update.$set);
        sharedOrder.statusHistory.push(update.$push.statusHistory);
        return sharedOrder;
      }),
      t.mock.method(Booking, 'updateOne', async () => ({ modifiedCount: 1 }))
    );

    const booking = { _id: ids.bookingA, tripId: ids.tripA, cancellation: { cancellationReason: 'Double click' } };
    const [r1, r2] = await Promise.all([
      syncFoodOrdersForBookingCancellation({ booking, cancellation: null, req: { user: { _id: ids.customerA, role: 'customer' } } }),
      syncFoodOrdersForBookingCancellation({ booking, cancellation: null, req: { user: { _id: ids.customerA, role: 'customer' } } }),
    ]);

    assert.equal(sharedOrder.status, 'cancelled');
    assert.equal(sharedOrder.statusHistory.length, 2);
    assert.equal(terminalOrder.status, 'picked_up');
    assert.equal(terminalOrder.statusHistory.length, 1);
    assert.equal(r1.cancelledCount + r2.cancelledCount, 1);
    assert.equal(r1.failedCount, 0);
    assert.equal(r2.failedCount, 0);
    assert.equal(audits.filter((a) => a.action === 'FOOD_ORDER_SYNC_CANCEL').length, 1);
  });

  it('9. Enforces strict operator tenant isolation on /orders/reconcile and opportunistic listing without touching platform or foreign orders', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const partnerB = '65f500000000000000000063';
    const orderOpA = makeOrder(61, { status: 'accepted', partnerId: ids.partnerA, bookingId: ids.bookingA, tripId: ids.tripA });
    const orderOpB = makeOrder(62, { status: 'accepted', partnerId: partnerB, bookingId: ids.bookingA, tripId: ids.tripA });
    const orderPlat = makeOrder(63, { status: 'preparing', partnerId: ids.partnerPlatform, bookingId: ids.bookingA, tripId: ids.tripA });
    const allOrders = [orderOpA, orderOpB, orderPlat];
    const ordersById = new Map(allOrders.map((o) => [String(o._id), o]));

    const bookingOpB = '65f500000000000000000042';
    const tripOpB = '65f500000000000000000032';

    const filterInMemory = (filter = {}) =>
      allOrders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter.partnerId?.$in) {
          const allowed = new Set(filter.partnerId.$in.map(String));
          if (!allowed.has(String(o.partnerId))) return false;
        }
        return true;
      });

    mocks.push(
      t.mock.method(FoodPartner, 'find', (filter) => {
        if (String(filter?.operatorId) === ids.opCompanyA) {
          return queryVal([{ _id: ids.partnerA, operatorId: ids.opCompanyA }]);
        }
        return queryVal([]);
      }),
      t.mock.method(Booking, 'find', async () => [
        { _id: ids.bookingA, bookingStatus: 'cancelled', cancellation: { isCancelled: true } },
      ]),
      t.mock.method(Booking, 'findById', (id) =>
        queryVal(
          String(id) === bookingOpB
            ? { _id: bookingOpB, userId: ids.customerA, tripId: tripOpB, busId: ids.busA, operatorId: ids.opCompanyB }
            : null
        )
      ),
      t.mock.method(Trip, 'find', async () => []),
      t.mock.method(Trip, 'findById', (id) =>
        queryVal(
          String(id) === tripOpB
            ? { _id: tripOpB, operatorId: ids.opCompanyB, busId: '65f500000000000000000022' }
            : null
        )
      ),
      t.mock.method(Bus, 'findById', () => queryVal({ _id: '65f500000000000000000022', operatorId: ids.opCompanyB })),
      t.mock.method(FoodOrder, 'find', (filter) =>
        queryVal(
          filterInMemory(filter).map((o) => ({
            ...o,
            bookingId: { _id: ids.bookingA, bookingStatus: 'cancelled', cancellation: { isCancelled: true } },
            tripId: { _id: ids.tripA, status: 'cancelled' },
          }))
        )
      ),
      t.mock.method(FoodOrder, 'countDocuments', async (filter) => filterInMemory(filter).length),
      t.mock.method(FoodOrder, 'findById', async (id) => ordersById.get(String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = ordersById.get(String(filter._id));
        if (!ord || (filter.status && ord.status !== filter.status)) return null;
        Object.assign(ord, update.$set);
        ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      }),
      t.mock.method(Booking, 'updateOne', async () => ({ modifiedCount: 1 }))
    );

    // 1. Customer cannot invoke /reconcile (403)
    const custRes = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.customerA)}` },
      body: JSON.stringify({}),
    });
    assert.equal(custRes.status, 403);

    // 2. Operator A cannot reconcile Operator B's booking or trip (404)
    const opForeignBooking = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ bookingId: bookingOpB }),
    });
    assert.equal(opForeignBooking.status, 404);

    const opForeignTrip = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ tripId: tripOpB }),
    });
    assert.equal(opForeignTrip.status, 404);

    // 3. Operator A opportunistic GET /orders only reconciles orderOpA, leaving orderOpB & orderPlat untouched!
    const listRes = await fetch(`${baseUrl}/api/food/orders`, {
      headers: { Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
    });
    assert.equal(listRes.status, 200);
    assert.equal(orderOpA.status, 'cancelled');
    assert.equal(orderOpB.status, 'accepted');
    assert.equal(orderPlat.status, 'preparing');

    // Reset orderOpA to active and invoke Operator A POST /reconcile with forged client fields
    orderOpA.status = 'accepted';
    const opReconcileRes = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({
        operatorId: ids.opCompanyB,
        partnerIds: [partnerB, ids.partnerPlatform],
      }),
    });
    const opReconcileBody = await opReconcileRes.json();
    assert.equal(opReconcileRes.status, 200);
    assert.equal(opReconcileBody.data.reconciliation.partnerScoped, true);
    assert.equal(opReconcileBody.data.reconciliation.cancelledCount, 1);
    assert.equal(orderOpA.status, 'cancelled');
    assert.equal(orderOpB.status, 'accepted');
    assert.equal(orderPlat.status, 'preparing');

    // 4. Admin global reconcile cancels remaining foreign & platform orders cleanly
    const adminReconcileRes = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({}),
    });
    const adminReconcileBody = await adminReconcileRes.json();
    assert.equal(adminReconcileRes.status, 200);
    assert.equal(adminReconcileBody.data.reconciliation.partnerScoped, false);
    assert.equal(adminReconcileBody.data.reconciliation.cancelledCount, 2);
    assert.equal(orderOpB.status, 'cancelled');
    assert.equal(orderPlat.status, 'cancelled');
  });

  it('10. Verifies creation/cancellation race Ordering 1, Trip-cancel Ordering 2, and concurrent sync vs post-create recheck without duplicate history', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const futureTarget = new Date(Date.now() + 3 * 60 * 60 * 1000);
    const departureDate = new Date(
      Date.UTC(futureTarget.getFullYear(), futureTarget.getMonth(), futureTarget.getDate())
    );
    const departureTime = `${String(futureTarget.getHours()).padStart(2, '0')}:${String(
      futureTarget.getMinutes()
    ).padStart(2, '0')}`;

    const stopId = '65f500000000000000000071';
    const routeId = '65f500000000000000000081';
    const menuId = '65f500000000000000000091';

    let createdOrders = [];
    let tripReads = 0;
    let bookingState = {
      _id: ids.bookingA,
      userId: ids.customerA,
      tripId: ids.tripA,
      operatorId: ids.opCompanyA,
      bookingStatus: 'confirmed',
      paymentStatus: 'paid',
      cancellation: { isCancelled: false },
    };
    let tripStatusMode = 'always_active'; // 'always_active' | 'cancel_after_create'

    mocks.push(
      t.mock.method(FoodOrder, 'findOne', async () => null),
      t.mock.method(Booking, 'findById', () => queryVal(bookingState)),
      t.mock.method(Booking, 'updateOne', async () => ({ modifiedCount: 1 })),
      t.mock.method(Trip, 'findById', async () => {
        tripReads += 1;
        const isCancelled = tripStatusMode === 'cancel_after_create' && tripReads >= 2;
        return {
          _id: ids.tripA,
          routeId,
          operatorId: ids.opCompanyA,
          departureDate,
          departureTime,
          status: isCancelled ? 'cancelled' : 'scheduled',
          foodPreorderEnabled: true,
          enabledFoodStopIds: [stopId],
        };
      }),
      t.mock.method(FoodStop, 'findById', async () => ({
        _id: stopId,
        routeId,
        stopName: 'Stop 1',
        city: 'Vellore',
        cutoffMinutesBeforeStop: 15,
        estimatedDurationOffsetMinutes: 60,
        isActive: true,
      })),
      t.mock.method(FoodPartner, 'findById', async () => ({
        _id: ids.partnerA,
        foodStopId: stopId,
        operatorId: ids.opCompanyA,
        prepLeadMinutes: 15,
        isAcceptingOrders: true,
        isActive: true,
      })),
      t.mock.method(FoodMenuItem, 'find', () =>
        queryVal([{ _id: menuId, partnerId: ids.partnerA, name: 'Dosa', price: 90, isActive: true, isAvailable: true, maxQuantityPerOrder: 5 }])
      ),
      t.mock.method(FoodOrder, 'create', async (doc) => {
        const saved = { _id: `65f50000000000000000020${createdOrders.length + 1}`, orderCode: `FOOD-RACE-${createdOrders.length + 1}`, ...doc };
        createdOrders.push(saved);
        return saved;
      }),
      t.mock.method(FoodOrder, 'find', async () => createdOrders),
      t.mock.method(FoodOrder, 'findById', async (id) => createdOrders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = createdOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || (filter.status && ord.status !== filter.status)) return null;
        Object.assign(ord, update.$set);
        ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      })
    );

    // Ordering 1: FoodOrder created first (201), then parent booking cancellation cancels it cleanly
    const createOkRes = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.customerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: stopId,
        partnerId: ids.partnerA,
        items: [{ menuItemId: menuId, quantity: 1 }],
        idempotencyKey: 'race-ordering-1',
      }),
    });
    assert.equal(createOkRes.status, 201);
    assert.equal(createdOrders[0].status, 'pending');

    bookingState.bookingStatus = 'cancelled';
    bookingState.cancellation = { isCancelled: true, cancellationReason: 'Cancelled after create' };
    const syncAfterCreate = await syncFoodOrdersForBookingCancellation({ booking: bookingState, cancellation: null });
    assert.equal(syncAfterCreate.cancelledCount, 1);
    assert.equal(createdOrders[0].status, 'cancelled');
    assert.equal(createdOrders[0].cancellationSource, 'booking_cancelled');

    // Ordering 2 with Trip cancellation during in-flight creation -> returns 409, cancels new order as trip_cancelled
    bookingState.bookingStatus = 'confirmed';
    bookingState.cancellation = { isCancelled: false };
    tripReads = 0;
    tripStatusMode = 'cancel_after_create';

    const tripCancelRaceRes = await fetch(`${baseUrl}/api/food/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.customerA)}` },
      body: JSON.stringify({
        bookingId: ids.bookingA,
        foodStopId: stopId,
        partnerId: ids.partnerA,
        items: [{ menuItemId: menuId, quantity: 1 }],
        idempotencyKey: 'race-trip-ordering-2',
      }),
    });
    assert.equal(tripCancelRaceRes.status, 409);
    assert.equal(createdOrders[1].status, 'cancelled');
    assert.equal(createdOrders[1].cancellationSource, 'trip_cancelled');
    assert.equal(createdOrders[1].statusHistory.length, 2);
    // Only the Ordering 1 valid order logged FOOD_ORDER_CREATE; Ordering 2 did NOT log FOOD_ORDER_CREATE
    assert.equal(audits.filter((a) => a.action === 'FOOD_ORDER_CREATE').length, 1);
    assert.equal(audits.filter((a) => a.action === 'FOOD_ORDER_SYNC_CANCEL').length, 2);

    // Concurrent sync + post-create recheck racing on the same newly inserted order -> 1 statusHistory push, 1 cancel audit
    const concurrentRaceOrder = makeOrder(209, { status: 'pending' });
    createdOrders.push(concurrentRaceOrder);
    const [recheckRes, syncRes] = await Promise.all([
      cancelSingleOrderAtomically({
        order: concurrentRaceOrder,
        scopeType: 'booking_cancelled',
        sourceRefId: ids.bookingA,
        reason: 'Post-create recheck',
      }),
      syncFoodOrdersForBookingCancellation({ booking: bookingState, cancellation: null }),
    ]);
    assert.equal(concurrentRaceOrder.status, 'cancelled');
    assert.equal(concurrentRaceOrder.statusHistory.length, 2);
    assert.equal(
      (recheckRes.outcome === 'cancelled' ? 1 : 0) + syncRes.cancelledCount,
      1
    );
    assert.equal(audits.filter((a) => a.action === 'FOOD_ORDER_SYNC_CANCEL').length, 3);
  });

  it('11. Prevents older failed summary overwrites atomically, allows genuine newer failures/recoveries, and bounds failedOrderIds', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const orders65 = Array.from({ length: 65 }, (_, i) =>
      makeOrder(100 + i, { _id: `65f5000000000000000009${String(i).padStart(2, '0')}`, status: 'accepted' })
    );

    const bookingDoc = { _id: ids.bookingA, foodOrderSync: { status: 'none', lastAttemptedAt: null } };
    let failWrites = true;

    const evalCondition = (filter) => {
      if (!filter.$or) return true;
      const storedAt = bookingDoc.foodOrderSync?.lastAttemptedAt
        ? new Date(bookingDoc.foodOrderSync.lastAttemptedAt).getTime()
        : null;
      const storedStatus = bookingDoc.foodOrderSync?.status || 'none';
      return filter.$or.some((clause) => {
        if ('foodOrderSync.lastAttemptedAt' in clause) {
          const cond = clause['foodOrderSync.lastAttemptedAt'];
          if (cond === null) return storedAt === null;
          if (cond && cond.$exists === false) return storedAt === undefined || storedAt === null;
          if (cond && cond.$lt) {
            if (storedAt === null || !(storedAt < new Date(cond.$lt).getTime())) return false;
          } else if (cond instanceof Date) {
            if (storedAt !== cond.getTime()) return false;
          }
          if ('foodOrderSync.status' in clause) {
            const stCond = clause['foodOrderSync.status'];
            if (stCond.$in && !stCond.$in.includes(storedStatus)) return false;
            if (stCond.$nin && stCond.$nin.includes(storedStatus)) return false;
          }
          return true;
        }
        return false;
      });
    };

    mocks.push(
      t.mock.method(FoodOrder, 'find', async () => orders65),
      t.mock.method(FoodOrder, 'findById', async (id) => orders65.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        if (failWrites) throw new Error('Simulated transient order write failure');
        const ord = orders65.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        Object.assign(ord, update.$set);
        ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      }),
      t.mock.method(Booking, 'updateOne', async (filter, update) => {
        if (!evalCondition(filter)) {
          return { matchedCount: 0, modifiedCount: 0 };
        }
        bookingDoc.foodOrderSync = update.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    const t1Older = new Date(Date.now() - 10_000);
    const t2Completed = new Date(Date.now() - 5_000);
    const t3LaterFailure = new Date(Date.now() - 1_000);
    const t4Recovered = new Date();

    // Step 1: Newer completed sync runs at t2Completed (e.g. failure cleared first)
    failWrites = false;
    const completedFirst = await syncFoodOrdersForBookingCancellation({
      booking: bookingDoc,
      cancellation: null,
      lastAttemptedAt: t2Completed,
    });
    assert.equal(completedFirst.status, 'completed');
    assert.equal(completedFirst.durableTrackingSaved, true);
    assert.equal(bookingDoc.foodOrderSync.status, 'completed');

    // Step 2: Stalled older failed sync from t1Older (< t2Completed) tries to overwrite -> MUST be rejected cleanly
    for (const o of orders65) o.status = 'accepted';
    failWrites = true;
    const olderFailed = await syncFoodOrdersForBookingCancellation({
      booking: bookingDoc,
      cancellation: null,
      lastAttemptedAt: t1Older,
    });
    assert.equal(olderFailed.status, 'failed');
    assert.equal(olderFailed.failedCount, 65);
    assert.equal(olderFailed.durableTrackingSaved, false);
    assert.equal(bookingDoc.foodOrderSync.status, 'completed');

    // Step 2b: Same-millisecond failed tie at t2Completed (=== t2Completed) MUST also NOT downgrade completed
    const sameMsTieFailed = await syncFoodOrdersForBookingCancellation({
      booking: bookingDoc,
      cancellation: null,
      lastAttemptedAt: t2Completed,
    });
    assert.equal(sameMsTieFailed.durableTrackingSaved, false);
    assert.equal(bookingDoc.foodOrderSync.status, 'completed');

    // Step 3: Genuine later failure at t3LaterFailure (> t2Completed) updates summary & bounds failedOrderIds to 50 while recording failedCount = 65
    const laterFailed = await syncFoodOrdersForBookingCancellation({
      booking: bookingDoc,
      cancellation: null,
      lastAttemptedAt: t3LaterFailure,
    });
    assert.equal(laterFailed.status, 'failed');
    assert.equal(laterFailed.failedCount, 65);
    assert.equal(laterFailed.durableTrackingSaved, true);
    assert.equal(bookingDoc.foodOrderSync.status, 'failed');
    assert.equal(bookingDoc.foodOrderSync.failedCount, 65);
    assert.equal(bookingDoc.foodOrderSync.failedOrderIds.length, 50);

    // Step 4: Later recovery at t4Recovered (> t3LaterFailure) clears stale error/failedOrderIds and sets recoveredAt
    failWrites = false;
    const recoveredSync = await syncFoodOrdersForBookingCancellation({
      booking: bookingDoc,
      cancellation: null,
      lastAttemptedAt: t4Recovered,
    });
    assert.equal(recoveredSync.status, 'completed');
    assert.equal(bookingDoc.foodOrderSync.status, 'completed');
    assert.equal(bookingDoc.foodOrderSync.failedCount, 0);
    assert.deepEqual(bookingDoc.foodOrderSync.failedOrderIds, []);
    assert.equal(bookingDoc.foodOrderSync.lastError, '');
    assert.ok(bookingDoc.foodOrderSync.recoveredAt);
  });

  it('12. Processes recovery in bounded batches, avoids premature completed status, and drains remaining batches across invocations', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const orders5 = [1, 2, 3, 4, 5].map((n) =>
      makeOrder(70 + n, {
        _id: `65f50000000000000000080${n}`,
        tripId: ids.tripA,
        status: 'pending',
      })
    );
    const tripDoc = { _id: ids.tripA, status: 'cancelled', foodOrderSync: { status: 'none', lastAttemptedAt: null } };

    const matchingActive = (filter = {}) =>
      orders5.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        return true;
      });

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter) => {
        const list = matchingActive(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter) => matchingActive(filter).length),
      t.mock.method(Booking, 'find', async () => []),
      t.mock.method(Trip, 'find', async () => [tripDoc]),
      t.mock.method(FoodOrder, 'findById', async (id) => orders5.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = orders5.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        Object.assign(ord, update.$set);
        ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        tripDoc.foodOrderSync = u.$set.foodOrderSync;
        return { modifiedCount: 1 };
      })
    );

    // Batch 1 (limit 2): processes 2 of 5, leaves 3 remaining, does NOT mark tripDoc completed!
    const b1 = await reconcileActiveFoodOrdersForCancelledParents({ batchSize: 2 });
    assert.equal(b1.batchSize, 2);
    assert.equal(b1.processedCount, 2);
    assert.equal(b1.cancelledCount, 2);
    assert.equal(b1.hasMoreToScan, true);
    assert.equal(b1.hasMore, true);
    assert.equal(b1.incomplete, true);
    assert.equal(b1.eligibleRemainingCount, 3);
    assert.equal(b1.remainingCount, 3);
    assert.equal(tripDoc.foodOrderSync.status, 'partial_failure');
    assert.equal(tripDoc.foodOrderSync.totalOrders, 5);
    assert.equal(tripDoc.foodOrderSync.cancelledCount, 2);

    // Batch 2 (limit 2): processes next 2, preserves cumulative parent-wide counts (4/5), leaves 1 remaining
    const b2 = await reconcileActiveFoodOrdersForCancelledParents({ batchSize: 2, afterOrderId: b1.nextCursor });
    assert.equal(b2.processedCount, 2);
    assert.equal(b2.cancelledCount, 2);
    assert.equal(b2.hasMoreToScan, true);
    assert.equal(b2.eligibleRemainingCount, 1);
    assert.equal(b2.remainingCount, 1);
    assert.equal(tripDoc.foodOrderSync.status, 'partial_failure');
    assert.equal(tripDoc.foodOrderSync.totalOrders, 5);
    assert.equal(tripDoc.foodOrderSync.cancelledCount, 4);

    // Batch 3 (limit 2): processes final 1, completes cleanly with cumulative 5/5 & recoveredAt
    const b3 = await reconcileActiveFoodOrdersForCancelledParents({ batchSize: 2, afterOrderId: b2.nextCursor });
    assert.equal(b3.processedCount, 1);
    assert.equal(b3.cancelledCount, 1);
    assert.equal(b3.hasMoreToScan, false);
    assert.equal(b3.hasMore, false);
    assert.equal(b3.incomplete, false);
    assert.equal(b3.eligibleRemainingCount, 0);
    assert.equal(b3.remainingCount, 0);
    assert.equal(tripDoc.foodOrderSync.status, 'completed');
    assert.equal(tripDoc.foodOrderSync.totalOrders, 5);
    assert.equal(tripDoc.foodOrderSync.cancelledCount, 5);
    assert.ok(tripDoc.foodOrderSync.recoveredAt);
    assert.ok(orders5.every((o) => o.status === 'cancelled'));
  });

  it('13. Distinguishes scan continuation from eligible remaining work when active-trip orders appear before and after cancelled-trip orders', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const tripActive = '65f500000000000000000039';
    const bookingActive = '65f500000000000000000049';
    const tripCancelled = { _id: ids.tripA, status: 'cancelled', foodOrderSync: { status: 'none', lastAttemptedAt: null } };

    // Order sequence: [active1, active2] -> [cancelled1] -> [active3, active4] -> [cancelled2]
    const mixedOrders = [
      makeOrder(81, { _id: '65f500000000000000000811', bookingId: bookingActive, tripId: tripActive, status: 'pending' }),
      makeOrder(82, { _id: '65f500000000000000000812', bookingId: bookingActive, tripId: tripActive, status: 'accepted' }),
      makeOrder(83, { _id: '65f500000000000000000813', tripId: ids.tripA, status: 'pending' }),
      makeOrder(84, { _id: '65f500000000000000000814', bookingId: bookingActive, tripId: tripActive, status: 'preparing' }),
      makeOrder(85, { _id: '65f500000000000000000815', bookingId: bookingActive, tripId: tripActive, status: 'ready_for_pickup' }),
      makeOrder(86, { _id: '65f500000000000000000816', tripId: ids.tripA, status: 'accepted' }),
    ];

    const matchMixed = (filter = {}) =>
      mixedOrders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        return true;
      });

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter) => {
        const list = matchMixed(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter) => matchMixed(filter).length),
      t.mock.method(Booking, 'find', async () => []),
      t.mock.method(Trip, 'find', async (filter) => {
        const wanted = new Set((filter._id?.$in || []).map(String));
        return wanted.has(String(ids.tripA)) ? [tripCancelled] : [];
      }),
      t.mock.method(FoodOrder, 'findById', async (id) => mixedOrders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = mixedOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        Object.assign(ord, update.$set);
        ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        tripCancelled.foodOrderSync = u.$set.foodOrderSync;
        return { modifiedCount: 1 };
      })
    );

    // Batch 1 (size 2): hits [active1, active2], skips both, exposes scan continuation (hasMoreToScan: true)
    const b1 = await reconcileActiveFoodOrdersForCancelledParents({ batchSize: 2 });
    assert.equal(b1.processedCount, 2);
    assert.equal(b1.skippedCount, 2);
    assert.equal(b1.cancelledCount, 0);
    assert.equal(b1.hasMoreToScan, true);
    assert.equal(b1.scanRemainingCount, 4);
    assert.equal(b1.eligibleRemainingCount, 0);

    // Batch 2 (size 2): sees [cancelled1, active3], cancels cancelled1, counts ONLY cancelled2 as eligibleRemainingCount (1, NOT active4!)
    const b2 = await reconcileActiveFoodOrdersForCancelledParents({ batchSize: 2, afterOrderId: b1.nextCursor });
    assert.equal(b2.cancelledCount, 1);
    assert.equal(b2.skippedCount, 1);
    assert.equal(b2.hasMoreToScan, true);
    assert.equal(b2.scanRemainingCount, 2);
    assert.equal(b2.eligibleRemainingCount, 1);
    assert.equal(tripCancelled.foodOrderSync.status, 'partial_failure');
    assert.equal(tripCancelled.foodOrderSync.totalOrders, 2);
    assert.equal(tripCancelled.foodOrderSync.cancelledCount, 1);

    // Batch 3 (size 2): cancels cancelled2, active1..4 all remain untouched!
    const b3 = await reconcileActiveFoodOrdersForCancelledParents({ batchSize: 2, afterOrderId: b2.nextCursor });
    assert.equal(b3.cancelledCount, 1);
    assert.equal(b3.skippedCount, 1);
    assert.equal(b3.hasMoreToScan, false);
    assert.equal(b3.eligibleRemainingCount, 0);
    assert.equal(b3.scanRemainingCount, 0);
    assert.equal(tripCancelled.foodOrderSync.status, 'completed');
    assert.equal(tripCancelled.foodOrderSync.totalOrders, 2);
    assert.equal(tripCancelled.foodOrderSync.cancelledCount, 2);
    assert.equal(mixedOrders[0].status, 'pending');
    assert.equal(mixedOrders[3].status, 'preparing');
    assert.equal(mixedOrders[4].status, 'ready_for_pickup');
  });

  it('14. Completes one parent immediately in Batch 1 without being tainted by another multi-batch parent, and retries transient failures without cursor loss', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const bookingDoneBatch1 = {
      _id: ids.bookingA,
      bookingStatus: 'cancelled',
      cancellation: { isCancelled: true, cancellationReason: 'Single order booking' },
      foodOrderSync: { status: 'none', lastAttemptedAt: null },
    };
    const tripSpanning = {
      _id: '65f500000000000000000038',
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null },
    };

    const orders = [
      // Batch 1 (size 2): B1's only order + TripSpanning's first order (transiently fails!)
      makeOrder(91, { _id: '65f500000000000000000901', bookingId: ids.bookingA, tripId: '65f500000000000000000099', status: 'pending' }),
      makeOrder(92, { _id: '65f500000000000000000902', bookingId: '65f500000000000000000098', tripId: tripSpanning._id, status: 'pending' }),
      // Batch 2 (size 2): TripSpanning's second & third orders
      makeOrder(93, { _id: '65f500000000000000000903', bookingId: '65f500000000000000000098', tripId: tripSpanning._id, status: 'accepted' }),
      makeOrder(94, { _id: '65f500000000000000000904', bookingId: '65f500000000000000000098', tripId: tripSpanning._id, status: 'preparing' }),
    ];

    let failOrder92 = true;

    const matchMulti = (filter = {}) =>
      orders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        return true;
      });

    const evalParentUpdate = (doc, filter) => {
      if (!filter.$or) return true;
      const storedAt = doc.foodOrderSync?.lastAttemptedAt ? new Date(doc.foodOrderSync.lastAttemptedAt).getTime() : null;
      const storedStatus = doc.foodOrderSync?.status || 'none';
      return filter.$or.some((clause) => {
        const cond = clause['foodOrderSync.lastAttemptedAt'];
        if (cond === null) return storedAt === null;
        if (cond && cond.$exists === false) return storedAt === null || storedAt === undefined;
        if (cond && cond.$lt) {
          if (storedAt === null || !(storedAt < new Date(cond.$lt).getTime())) return false;
        } else if (cond instanceof Date) {
          if (storedAt !== cond.getTime()) return false;
        }
        if ('foodOrderSync.status' in clause) {
          const st = clause['foodOrderSync.status'];
          if (st.$in && !st.$in.includes(storedStatus)) return false;
          if (st.$nin && st.$nin.includes(storedStatus)) return false;
        }
        return true;
      });
    };

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter) => {
        const list = matchMulti(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter) => matchMulti(filter).length),
      t.mock.method(Booking, 'find', async (filter) => {
        const wanted = new Set((filter._id?.$in || []).map(String));
        return wanted.has(String(bookingDoneBatch1._id)) ? [bookingDoneBatch1] : [];
      }),
      t.mock.method(Trip, 'find', async (filter) => {
        const wanted = new Set((filter._id?.$in || []).map(String));
        return wanted.has(String(tripSpanning._id)) ? [tripSpanning] : [];
      }),
      t.mock.method(FoodOrder, 'findById', async (id) => orders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = orders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        if (failOrder92 && String(ord._id) === String(orders[1]._id)) {
          throw new Error('Transient failure on order 92');
        }
        Object.assign(ord, update.$set);
        ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      }),
      t.mock.method(Booking, 'updateOne', async (filter, update) => {
        if (!evalParentUpdate(bookingDoneBatch1, filter)) return { matchedCount: 0, modifiedCount: 0 };
        bookingDoneBatch1.foodOrderSync = update.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      }),
      t.mock.method(Trip, 'updateOne', async (filter, update) => {
        if (!evalParentUpdate(tripSpanning, filter)) return { matchedCount: 0, modifiedCount: 0 };
        tripSpanning.foodOrderSync = update.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // Batch 1: bookingDoneBatch1 finishes cleanly ('completed' immediately!) despite tripSpanning remaining & failing!
    const b1 = await reconcileActiveFoodOrdersForCancelledParents({ batchSize: 2 });
    assert.equal(b1.cancelledCount, 1);
    assert.equal(b1.failedCount, 1);
    assert.equal(b1.retryFromStartRequired, true);
    assert.equal(bookingDoneBatch1.foodOrderSync.status, 'completed');
    assert.equal(bookingDoneBatch1.foodOrderSync.totalOrders, 1);
    assert.equal(bookingDoneBatch1.foodOrderSync.cancelledCount, 1);
    assert.equal(tripSpanning.foodOrderSync.status, 'failed');

    // Batch 2 (with afterOrderId: b1.nextCursor): cancels orders 93 & 94, yet tripSpanning STILL stays partial_failure because failed order 92 remains pending!
    const b2 = await reconcileActiveFoodOrdersForCancelledParents({ batchSize: 2, afterOrderId: b1.nextCursor });
    assert.equal(b2.cancelledCount, 2);
    assert.equal(b2.hasMoreToScan, false);
    assert.equal(b2.eligibleRemainingCount, 1);
    assert.equal(tripSpanning.foodOrderSync.status, 'partial_failure');
    assert.equal(tripSpanning.foodOrderSync.totalOrders, 3);
    assert.equal(tripSpanning.foodOrderSync.cancelledCount, 2);

    // Clear failure & run fresh reset sweep (afterOrderId: null): picks up skipped failed order 92 and completes cleanly!
    failOrder92 = false;
    const bReset = await reconcileActiveFoodOrdersForCancelledParents({ batchSize: 2 });
    assert.equal(bReset.cancelledCount, 1);
    assert.equal(bReset.eligibleRemainingCount, 0);
    assert.equal(tripSpanning.foodOrderSync.status, 'completed');
    assert.equal(tripSpanning.foodOrderSync.totalOrders, 3);
    assert.equal(tripSpanning.foodOrderSync.cancelledCount, 3);
    assert.ok(tripSpanning.foodOrderSync.recoveredAt);
    assert.equal(orders[0].status, 'cancelled');
    assert.equal(orders[1].status, 'cancelled');
    assert.equal(orders[2].status, 'cancelled');
    assert.equal(orders[3].status, 'cancelled');
  });

  it('15. Concurrent bounded reconciliation batches cannot downgrade a newer completed parent summary with stale batch data', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const tripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null },
    };
    const batchOrders = [1, 2, 3, 4].map((n) =>
      makeOrder(100 + n, { _id: `65f50000000000000000095${n}`, tripId: ids.tripA, status: 'pending' })
    );

    const matchBatch = (filter = {}) =>
      batchOrders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        return true;
      });

    let stallFirstTripUpdate = true;
    let releaseFirstTripUpdate;
    const firstUpdateStalled = new Promise((resolve) => {
      releaseFirstTripUpdate = resolve;
    });

    const evalAtomicGuard = (filter) => {
      const storedAt = tripDoc.foodOrderSync?.lastAttemptedAt
        ? new Date(tripDoc.foodOrderSync.lastAttemptedAt).getTime()
        : null;
      const storedStatus = tripDoc.foodOrderSync?.status || 'none';
      return filter.$or.some((clause) => {
        const cond = clause['foodOrderSync.lastAttemptedAt'];
        if (cond === null) return storedAt === null;
        if (cond && cond.$exists === false) return storedAt === null || storedAt === undefined;
        if (cond && cond.$lt) {
          if (storedAt === null || !(storedAt < new Date(cond.$lt).getTime())) return false;
        } else if (cond instanceof Date) {
          if (storedAt !== cond.getTime()) return false;
        }
        if ('foodOrderSync.status' in clause) {
          const st = clause['foodOrderSync.status'];
          if (st.$in && !st.$in.includes(storedStatus)) return false;
          if (st.$nin && st.$nin.includes(storedStatus)) return false;
        }
        return true;
      });
    };

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter) => {
        const list = matchBatch(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter) => matchBatch(filter).length),
      t.mock.method(Booking, 'find', async () => []),
      t.mock.method(Trip, 'find', async () => [tripDoc]),
      t.mock.method(FoodOrder, 'findById', async (id) => batchOrders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = batchOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        Object.assign(ord, update.$set);
        ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (filter, update) => {
        if (stallFirstTripUpdate) {
          stallFirstTripUpdate = false;
          await firstUpdateStalled;
        }
        if (!evalAtomicGuard(filter)) return { matchedCount: 0, modifiedCount: 0 };
        tripDoc.foodOrderSync = update.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // Launch Batch 1 (first 2 orders), which cancels 2 orders and stalls right before Trip.updateOne
    const pBatch1 = reconcileActiveFoodOrdersForCancelledParents({ batchSize: 2 });
    await new Promise((r) => setTimeout(r, 15));

    // Launch Batch 2 strictly later (> lastAttemptedAt of Batch 1), cancelling final 2 orders -> finishes first as 'completed'
    const resBatch2 = await reconcileActiveFoodOrdersForCancelledParents({
      batchSize: 2,
      afterOrderId: batchOrders[1]._id,
    });
    assert.equal(resBatch2.results[0].status, 'completed');
    assert.equal(tripDoc.foodOrderSync.status, 'completed');
    assert.equal(tripDoc.foodOrderSync.totalOrders, 4);
    assert.equal(tripDoc.foodOrderSync.cancelledCount, 4);

    // Unblock stalled Batch 1: atomic guard MUST reject its older partial_failure write!
    releaseFirstTripUpdate();
    const resBatch1 = await pBatch1;
    assert.equal(resBatch1.results[0].durableTrackingSaved, false);
    assert.equal(tripDoc.foodOrderSync.status, 'completed');
    assert.equal(tripDoc.foodOrderSync.totalOrders, 4);
    assert.equal(tripDoc.foodOrderSync.cancelledCount, 4);
  });

  it('16. HTTP /orders/reconcile orchestrates multi-page cursor draining across active-parent prefixes and stops cleanly at finite maxPages budget', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const activeTripId = '65f500000000000000000039';
    const cancelledTripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null },
    };

    // Sequence: 4 active-trip orders ahead of 5 cancelled-trip orders (requires >1 page to reach cancelled!)
    const orders = [
      makeOrder(1, { _id: '65f500000000000000001001', tripId: activeTripId, bookingId: '65f500000000000000000099', status: 'pending' }),
      makeOrder(2, { _id: '65f500000000000000001002', tripId: activeTripId, bookingId: '65f500000000000000000099', status: 'accepted' }),
      makeOrder(3, { _id: '65f500000000000000001003', tripId: activeTripId, bookingId: '65f500000000000000000099', status: 'preparing' }),
      makeOrder(4, { _id: '65f500000000000000001004', tripId: activeTripId, bookingId: '65f500000000000000000099', status: 'ready_for_pickup' }),
      makeOrder(5, { _id: '65f500000000000000001005', tripId: ids.tripA, status: 'pending' }),
      makeOrder(6, { _id: '65f500000000000000001006', tripId: ids.tripA, status: 'accepted' }),
      makeOrder(7, { _id: '65f500000000000000001007', tripId: ids.tripA, status: 'preparing' }),
      makeOrder(8, { _id: '65f500000000000000001008', tripId: ids.tripA, status: 'ready_for_pickup' }),
      makeOrder(9, { _id: '65f500000000000000001009', tripId: ids.tripA, status: 'pending' }),
    ];

    const matchOrders = (filter = {}) =>
      orders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        return true;
      });

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter) => {
        const list = matchOrders(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter) => matchOrders(filter).length),
      t.mock.method(Booking, 'find', async () => []),
      t.mock.method(Trip, 'find', async (filter) => {
        if (filter['foodOrderSync.status']) {
          return ['failed', 'partial_failure'].includes(cancelledTripDoc.foodOrderSync.status)
            ? [cancelledTripDoc]
            : [];
        }
        const wanted = new Set((filter._id?.$in || []).map(String));
        return wanted.has(String(ids.tripA)) ? [cancelledTripDoc] : [];
      }),
      t.mock.method(FoodOrder, 'findById', async (id) => orders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = orders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        Object.assign(ord, update.$set);
        ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        cancelledTripDoc.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // 1. Validation checks on maxPages / batchSize / retryBeforeCursor
    const badBudget = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({ maxPages: 21, batchSize: 2 }),
    });
    assert.equal(badBudget.status, 400);

    const badBatch = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({ batchSize: 201 }),
    });
    assert.equal(badBatch.status, 400);

    // 2. Hit finite budget (batchSize: 2, maxPages: 2 -> scans only 4 active-trip items; must still expose valid cursor!)
    const pageBudgetRes = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({ batchSize: 2, maxPages: 2 }),
    });
    const pageBudgetBody = await pageBudgetRes.json();
    assert.equal(pageBudgetRes.status, 200);
    const r1 = pageBudgetBody.data.reconciliation;
    assert.equal(r1.pagesExecuted, 2);
    assert.equal(r1.pageBudget, 2);
    assert.equal(r1.budgetExhausted, true);
    assert.equal(r1.hasMoreToScan, true);
    assert.equal(r1.eligibleRemainingCount, 0);
    assert.equal(r1.continuationRequired, true);
    assert.equal(r1.continuationOwner, 'caller');
    assert.equal(r1.nextCursor, '65f500000000000000001004');
    assert.equal(r1.cancelledCount, 0);

    // 3. Resume with returned nextCursor and maxPages: 5 -> drains all remaining cancelled-trip pages!
    const drainRes = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({ batchSize: 2, maxPages: 5, afterOrderId: r1.nextCursor }),
    });
    const drainBody = await drainRes.json();
    assert.equal(drainRes.status, 200);
    const r2 = drainBody.data.reconciliation;
    assert.equal(r2.pagesExecuted, 3);
    assert.equal(r2.budgetExhausted, false);
    assert.equal(r2.hasMoreToScan, false);
    assert.equal(r2.nextCursor, null);
    assert.equal(r2.cancelledCount, 5);
    assert.equal(r2.eligibleRemainingCount, 0);
    assert.equal(r2.continuationRequired, false);
    assert.equal(r2.continuationOwner, 'none');
    assert.equal(cancelledTripDoc.foodOrderSync.status, 'completed');
    assert.equal(cancelledTripDoc.foodOrderSync.cancelledCount, 5);
    assert.ok(orders.slice(0, 4).every((o) => o.status !== 'cancelled'));
    assert.ok(orders.slice(4).every((o) => o.status === 'cancelled'));
  });

  it('17. Cursor cannot repeat or move backwards and orchestrator enforces finite progress against unsorted/stalled cursor results', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const tripDoc = { _id: ids.tripA, status: 'cancelled', foodOrderSync: { status: 'none' } };
    // Intentionally supply descending/unsorted array from FoodOrder.find mock
    const orders = [
      makeOrder(3, { _id: '65f500000000000000001103', tripId: ids.tripA, status: 'pending' }),
      makeOrder(1, { _id: '65f500000000000000001101', tripId: ids.tripA, status: 'pending' }),
      makeOrder(2, { _id: '65f500000000000000001102', tripId: ids.tripA, status: 'pending' }),
    ];

    mocks.push(
      t.mock.method(FoodOrder, 'find', () => queryVal(orders.filter((o) => o.status === 'pending'))),
      t.mock.method(FoodOrder, 'countDocuments', async () => orders.filter((o) => o.status === 'pending').length),
      t.mock.method(Booking, 'find', async () => []),
      t.mock.method(Trip, 'find', async () => [tripDoc]),
      t.mock.method(FoodOrder, 'findById', async (id) => orders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = orders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        Object.assign(ord, update.$set);
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        tripDoc.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    const res = await orchestrateCancelledParentReconciliation({ batchSize: 2, maxPages: 5 });
    assert.equal(res.cursorValidationFailed, false);
    assert.equal(res.pagesExecuted, 2);
    assert.equal(res.cancelledCount, 3);
    assert.ok(orders.every((o) => o.status === 'cancelled'));

    // Also verify passing an afterOrderId >= max available _id returns 0 processed without infinite loop or backward move
    orders.forEach((o) => {
      o.status = 'pending';
    });
    const staleCursorRes = await orchestrateCancelledParentReconciliation({
      batchSize: 2,
      maxPages: 5,
      afterOrderId: '65f500000000000000001103',
    });
    assert.equal(staleCursorRes.pagesExecuted, 1);
    assert.equal(staleCursorRes.processedCount, 0);
    assert.equal(staleCursorRes.hasMoreToScan, false);
  });

  it('18. Preserves page-1 failures across page-2 success and cross-request cursor continuation, then clears durable failure state on server-scoped retry', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const tripDoc = { _id: ids.tripA, status: 'cancelled', foodOrderSync: { status: 'none', lastAttemptedAt: null } };
    const bookingB2 = {
      _id: '65f500000000000000000048',
      bookingStatus: 'cancelled',
      cancellation: { isCancelled: true, cancellationReason: 'B2 cancelled' },
      foodOrderSync: { status: 'none', lastAttemptedAt: null },
    };

    const orders = [
      // Page 1: Trip A order 1 fails transiently, order 2 succeeds
      makeOrder(1, { _id: '65f500000000000000001201', bookingId: '65f500000000000000000099', tripId: ids.tripA, status: 'pending' }),
      makeOrder(2, { _id: '65f500000000000000001202', bookingId: '65f500000000000000000099', tripId: ids.tripA, status: 'accepted' }),
      // Page 2: ONLY Booking B2 orders appear (Trip A absent from Page 2!)
      makeOrder(3, { _id: '65f500000000000000001203', bookingId: bookingB2._id, tripId: '65f500000000000000000098', status: 'pending' }),
      makeOrder(4, { _id: '65f500000000000000001204', bookingId: bookingB2._id, tripId: '65f500000000000000000098', status: 'accepted' }),
    ];

    let failFirstOrder = true;

    const filterOrders = (filter = {}) =>
      orders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$in && !filter._id.$in.map(String).includes(String(o._id))) return false;
        if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        return true;
      });

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter) => {
        const list = filterOrders(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter) => filterOrders(filter).length),
      t.mock.method(Booking, 'find', (filter) => {
        if (filter['foodOrderSync.status']) {
          return queryVal(
            ['failed', 'partial_failure'].includes(bookingB2.foodOrderSync.status) ? [bookingB2] : []
          );
        }
        const wanted = new Set((filter._id?.$in || []).map(String));
        return queryVal(wanted.has(String(bookingB2._id)) ? [bookingB2] : []);
      }),
      t.mock.method(Trip, 'find', (filter) => {
        if (filter['foodOrderSync.status']) {
          return queryVal(
            ['failed', 'partial_failure'].includes(tripDoc.foodOrderSync.status) ? [tripDoc] : []
          );
        }
        const wanted = new Set((filter._id?.$in || []).map(String));
        return queryVal(wanted.has(String(tripDoc._id)) ? [tripDoc] : []);
      }),
      t.mock.method(FoodOrder, 'findById', async (id) => orders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = orders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        if (failFirstOrder && String(ord._id) === '65f500000000000000001201') {
          throw new Error('DB blip on order 1201');
        }
        Object.assign(ord, update.$set);
        ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      }),
      t.mock.method(Booking, 'updateOne', async (_f, u) => {
        bookingB2.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      }),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        tripDoc.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // 1. Page 1 fails on 1201 and cancels 1202 (maxPages: 1)
    const req1Res = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({ batchSize: 2, maxPages: 1 }),
    });
    const req1 = (await req1Res.json()).data.reconciliation;
    assert.equal(req1.failedCount, 1);
    assert.equal(req1.retryFromStartRequired, true);
    assert.equal(req1.hasMoreToScan, true);
    assert.equal(tripDoc.foodOrderSync.status, 'partial_failure');
    assert.deepEqual(tripDoc.foodOrderSync.failedOrderIds, ['65f500000000000000001201']);

    // 2. Request 2 continues from nextCursor (sees ONLY Booking B2, which succeeds!) -> Page 1 Trip A failure MUST stay visible!
    const req2Res = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({ batchSize: 2, maxPages: 1, afterOrderId: req1.nextCursor }),
    });
    const req2 = (await req2Res.json()).data.reconciliation;
    assert.equal(req2.cancelledCount, 2);
    assert.equal(bookingB2.foodOrderSync.status, 'completed');
    assert.equal(req2.retryFromStartRequired, true);
    assert.equal(req2.hasUnresolvedFailuresBeforeCursor, true);
    assert.equal(req2.continuationRequired, true);
    assert.deepEqual(req2.failedOrderIds, ['65f500000000000000001201']);
    assert.deepEqual(tripDoc.foodOrderSync.failedOrderIds, ['65f500000000000000001201']);

    // 3. Single multi-page sweep from start while failure persists keeps failure visible on final response after page 2!
    orders[2].status = 'pending';
    orders[3].status = 'accepted';
    const sweepStillFailingRes = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({ batchSize: 2, maxPages: 5 }),
    });
    const sweepStillFailing = (await sweepStillFailingRes.json()).data.reconciliation;
    assert.equal(sweepStillFailing.pagesExecuted, 2);
    assert.equal(sweepStillFailing.hadFailureInSweep, true);
    assert.equal(sweepStillFailing.retryFromStartRequired, true);
    assert.deepEqual(sweepStillFailing.failedOrderIds, ['65f500000000000000001201']);

    // 4. Clear failure and invoke targeted retryBeforeCursor (with forged untrusted failedOrderIds/operatorId ignored!)
    failFirstOrder = false;
    const retryRes = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({
        retryBeforeCursor: true,
        afterOrderId: req1.nextCursor,
        batchSize: 2,
        failedOrderIds: ['65f500000000000000009999'],
        operatorId: ids.opCompanyB,
      }),
    });
    const retryBody = (await retryRes.json()).data.reconciliation;
    assert.equal(retryRes.status, 200);
    assert.equal(retryBody.retriedBeforeCursorCount, 1);
    assert.equal(retryBody.cancelledCount, 1);
    assert.equal(retryBody.retryFromStartRequired, false);
    assert.equal(retryBody.continuationRequired, false);
    assert.equal(tripDoc.foodOrderSync.status, 'completed');
    assert.equal(tripDoc.foodOrderSync.failedCount, 0);
    assert.deepEqual(tripDoc.foodOrderSync.failedOrderIds, []);
    assert.equal(tripDoc.foodOrderSync.lastError, '');
    assert.ok(tripDoc.foodOrderSync.recoveredAt);
    assert.equal(orders[0].status, 'cancelled');
  });

  it('19. Preserves operator tenant isolation across every orchestrated page including 0-partner empty scope', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const partnerB = '65f500000000000000000063';
    const tripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'failed', failedCount: 1, failedOrderIds: ['65f500000000000000001301'] },
    };

    const orders = [
      makeOrder(1, { _id: '65f500000000000000001301', partnerId: partnerB, tripId: ids.tripA, status: 'pending' }),
      makeOrder(2, { _id: '65f500000000000000001302', partnerId: ids.partnerA, tripId: ids.tripA, status: 'pending' }),
      makeOrder(3, { _id: '65f500000000000000001303', partnerId: ids.partnerPlatform, tripId: ids.tripA, status: 'accepted' }),
      makeOrder(4, { _id: '65f500000000000000001304', partnerId: ids.partnerA, tripId: ids.tripA, status: 'preparing' }),
      makeOrder(5, { _id: '65f500000000000000001305', partnerId: ids.partnerA, tripId: ids.tripA, status: 'ready_for_pickup' }),
    ];

    let opAScopedPartners = [];
    let tripUpdateCalls = 0;

    const filterOp = (filter = {}) =>
      orders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$in && !filter._id.$in.map(String).includes(String(o._id))) return false;
        if (filter.partnerId?.$in) {
          const allowed = new Set(filter.partnerId.$in.map(String));
          if (!allowed.has(String(o.partnerId))) return false;
        }
        return true;
      });

    mocks.push(
      t.mock.method(FoodPartner, 'find', () => queryVal(opAScopedPartners)),
      t.mock.method(FoodOrder, 'find', (filter) => {
        const list = filterOp(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter) => filterOp(filter).length),
      t.mock.method(Booking, 'find', () => queryVal([])),
      t.mock.method(Trip, 'find', () => queryVal([tripDoc])),
      t.mock.method(FoodOrder, 'findById', async (id) => orders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = orders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        Object.assign(ord, update.$set);
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async () => {
        tripUpdateCalls += 1;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // 1. Empty partner scope -> returns safely without touching any orders or leaking foreign failure 1301
    const emptyOpRes = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ batchSize: 2, maxPages: 5 }),
    });
    const emptyOpBody = (await emptyOpRes.json()).data.reconciliation;
    assert.equal(emptyOpRes.status, 200);
    assert.equal(emptyOpBody.partnerScoped, true);
    assert.equal(emptyOpBody.processedCount, 0);
    assert.equal(emptyOpBody.pagesExecuted, 0);
    assert.equal(emptyOpBody.retryFromStartRequired, false);

    // 2. Operator A with [partnerA] drains 2 pages cleanly, never cancels foreign/platform, never writes global Trip summary
    opAScopedPartners = [{ _id: ids.partnerA, operatorId: ids.opCompanyA }];
    const multiPageOpRes = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({
        batchSize: 2,
        maxPages: 5,
        retryBeforeCursor: true,
        afterOrderId: '65f500000000000000001301',
      }),
    });
    const multiPageOp = (await multiPageOpRes.json()).data.reconciliation;
    assert.equal(multiPageOpRes.status, 200);
    assert.equal(multiPageOp.partnerScoped, true);
    assert.equal(multiPageOp.pagesExecuted, 2);
    assert.equal(multiPageOp.cancelledCount, 3);
    assert.deepEqual(multiPageOp.failedOrderIds, []);
    assert.equal(tripUpdateCalls, 0);
    assert.equal(orders[0].status, 'pending'); // foreign partner B untouched
    assert.equal(orders[2].status, 'accepted'); // platform partner untouched
    assert.equal(orders[1].status, 'cancelled');
    assert.equal(orders[3].status, 'cancelled');
    assert.equal(orders[4].status, 'cancelled');
  });

  it('20. Partner listing targets stale page parents even behind >50 unrelated active orders, and passenger read avoids global sweeps', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const activeTripId = '65f500000000000000000039';
    const cancelledBookingDoc = {
      _id: ids.bookingA,
      userId: ids.customerA,
      bookingStatus: 'cancelled',
      cancellation: { isCancelled: true, cancellationReason: 'Listing test' },
      foodOrderSync: { status: 'none' },
    };

    // 60 older active orders on an active trip + 1 newest stale order on a cancelled booking
    const olderActiveOrders = Array.from({ length: 60 }, (_, idx) =>
      makeOrder(idx, {
        _id: `65f5000000000000000020${String(idx).padStart(2, '0')}`,
        bookingId: `65f5000000000000000030${String(idx).padStart(2, '0')}`,
        tripId: activeTripId,
        partnerId: ids.partnerA,
        status: 'pending',
        createdAt: new Date(Date.now() - (70 - idx) * 60_000),
      })
    );
    const newestStaleOrder = makeOrder(99, {
      _id: '65f500000000000000002099',
      bookingId: ids.bookingA,
      tripId: '65f500000000000000000037',
      partnerId: ids.partnerA,
      status: 'accepted',
      createdAt: new Date(),
    });
    const allOrders = [...olderActiveOrders, newestStaleOrder];
    const observedFindFilters = [];

    mocks.push(
      t.mock.method(FoodPartner, 'find', () => queryVal([{ _id: ids.partnerA, operatorId: ids.opCompanyA }])),
      t.mock.method(Booking, 'find', (filter) => {
        const wanted = new Set((filter._id?.$in || []).map(String));
        return queryVal(wanted.has(String(ids.bookingA)) ? [cancelledBookingDoc] : []);
      }),
      t.mock.method(Trip, 'find', () => queryVal([])),
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        observedFindFilters.push(filter);
        const filtered = allOrders
          .filter((o) => {
            if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
            if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
            if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
            if (filter.partnerId?.$in) {
              const allowed = new Set(filter.partnerId.$in.map(String));
              if (!allowed.has(String(o.partnerId))) return false;
            }
            return true;
          })
          .map((o) => ({
            ...o,
            bookingId:
              String(o.bookingId) === String(ids.bookingA)
                ? cancelledBookingDoc
                : { _id: o.bookingId, bookingStatus: 'confirmed', cancellation: { isCancelled: false } },
            tripId: { _id: o.tripId, status: 'scheduled' },
            partnerId: { _id: o.partnerId, name: 'Partner A', operatorId: ids.opCompanyA },
          }));

        let sortDesc = false;
        let lim = filtered.length;
        const p = Promise.resolve().then(() => {
          const ordered = sortDesc ? [...filtered].reverse() : filtered;
          return ordered.slice(0, lim);
        });
        p.populate = () => p;
        p.sort = (s) => {
          sortDesc = s?.createdAt === -1;
          return p;
        };
        p.skip = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => {
        return allOrders.filter((o) => {
          if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
          if (filter.status && o.status !== filter.status) return false;
          if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
          return true;
        }).length;
      }),
      t.mock.method(FoodOrder, 'findById', (id) => {
        const found = allOrders.find((o) => String(o._id) === String(id)) || null;
        if (!found) return queryVal(null);
        return queryVal({
          ...found,
          bookingId: cancelledBookingDoc,
          tripId: { _id: found.tripId, status: 'scheduled' },
          partnerId: { _id: found.partnerId, name: 'Partner A' },
        });
      }),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        Object.assign(ord, update.$set);
        return ord;
      })
    );

    // 1. Partner listing page 1 (newest-first, limit 5) shows newestStaleOrder cleanly cancelled even behind 60 unrelated active orders!
    const listRes = await fetch(`${baseUrl}/api/food/orders?limit=5`, {
      headers: { Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
    });
    const listBody = await listRes.json();
    assert.equal(listRes.status, 200);
    assert.equal(listBody.data.orders[0].status, 'cancelled');
    assert.equal(newestStaleOrder.status, 'cancelled');
    assert.ok(olderActiveOrders.every((o) => o.status === 'pending'));

    // Ensure reconcile find call targeted bookingA rather than performing an untargeted scan
    const reconcileFindsDuringListing = observedFindFilters.filter((f) => Boolean(f.status?.$in));
    assert.ok(reconcileFindsDuringListing.length >= 1);
    assert.ok(
      reconcileFindsDuringListing.every((f) => String(f.bookingId) === String(ids.bookingA))
    );

    // 2. Passenger read GET /api/food/orders/:orderId targets single booking+trip+partner, never global sweep!
    newestStaleOrder.status = 'pending';
    observedFindFilters.length = 0;
    const passengerGet = await fetch(`${baseUrl}/api/food/orders/${newestStaleOrder._id}`, {
      headers: { Authorization: `Bearer ${tokenFor(ids.customerA)}` },
    });
    const passengerBody = await passengerGet.json();
    assert.equal(passengerGet.status, 200);
    assert.equal(passengerBody.data.order.status, 'cancelled');
    assert.ok(
      observedFindFilters.every(
        (f) =>
          String(f.bookingId) === String(ids.bookingA) &&
          String(f.tripId) === String(newestStaleOrder.tripId)
      )
    );
  });

  it('21. Uses bounded FoodOrder.aggregate pipelines with DB partner scope without Math.max inflation', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const bookingCancelled = {
      _id: ids.bookingA,
      bookingStatus: 'cancelled',
      cancellation: { isCancelled: true },
      foodOrderSync: { status: 'none' },
    };
    const tripCancelled = {
      _id: ids.tripB,
      status: 'cancelled',
      foodOrderSync: { status: 'none' },
    };

    const batchCandidates = [
      makeOrder(1, { _id: '65f500000000000000003001', bookingId: ids.bookingA, tripId: ids.tripA, partnerId: ids.partnerA, status: 'pending' }),
      makeOrder(2, { _id: '65f500000000000000003002', bookingId: '65f500000000000000000097', tripId: ids.tripB, partnerId: ids.partnerA, status: 'preparing' }),
    ];

    const aggregateCalls = [];
    let countDocsCalled = 0;

    mocks.push(
      t.mock.method(FoodOrder, 'find', () => queryVal(batchCandidates)),
      t.mock.method(Booking, 'find', async () => [bookingCancelled]),
      t.mock.method(Trip, 'find', async () => [tripCancelled]),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = batchCandidates.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        Object.assign(ord, update.$set);
        return ord;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async () => {
        countDocsCalled += 1;
        return 0;
      }),
      t.mock.method(FoodOrder, 'aggregate', async (pipeline) => {
        aggregateCalls.push(pipeline);
        const match = pipeline[0].$match;
        if (match.bookingId) {
          return [
            {
              _id: ids.bookingA,
              parentTotal: 4,
              parentCancelled: 2,
              parentOtherTerminal: 1,
              parentRemainingActive: 1,
            },
          ];
        }
        return [
          {
            _id: ids.tripB,
            parentTotal: 3,
            parentCancelled: 2,
            parentOtherTerminal: 1,
            parentRemainingActive: 0,
          },
        ];
      })
    );

    const res = await reconcileActiveFoodOrdersForCancelledParents({
      partnerIds: [ids.partnerA],
      batchSize: 50,
    });

    assert.equal(countDocsCalled, 0);
    assert.equal(aggregateCalls.length, 2);
    assert.ok(aggregateCalls[0][0].$match.partnerId.$in.map(String).includes(ids.partnerA));
    assert.ok(aggregateCalls[1][0].$match.partnerId.$in.map(String).includes(ids.partnerA));
    assert.equal(res.reconciledParents, 2);

    const bookingStat = res.results.find((r) => r.source === 'booking_cancelled');
    const tripStat = res.results.find((r) => r.source === 'trip_cancelled');
    assert.equal(bookingStat.totalOrders, 4);
    assert.equal(bookingStat.cancelledCount, 2);
    assert.equal(bookingStat.alreadyTerminalCount, 1);
    assert.equal(bookingStat.remainingEligibleCount, 1);
    assert.equal(tripStat.status, 'completed');
    assert.equal(tripStat.totalOrders, 3);
  });

  it('22. Atomic conditional guard prevents concurrent continuation batch (failedCount: 0) from erasing unresolved failure state, and caps batch reads <= 200 & failedOrderIds <= 50', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const tripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null, failedCount: 0, failedOrderIds: [] },
    };

    const failBatchOrders = Array.from({ length: 65 }, (_, i) =>
      makeOrder(10 + i, {
        _id: `65f5000000000000000040${String(i).padStart(2, '0')}`,
        tripId: ids.tripA,
        status: 'pending',
      })
    );
    const tailOrder = makeOrder(99, {
      _id: '65f500000000000000004099',
      tripId: ids.tripA,
      status: 'accepted',
    });
    const allOrders = [...failBatchOrders, tailOrder];
    const observedFindLimits = [];

    let stallTailUpdate = true;
    let releaseTailUpdate;
    const tailStalled = new Promise((resolve) => {
      releaseTailUpdate = resolve;
    });

    const evalGuardWithFailedCount = (filter) => {
      if (filter['foodOrderSync.failedCount']?.$not?.$gt === 0) {
        if (Number(tripDoc.foodOrderSync?.failedCount || 0) > 0) return false;
      }
      const storedAt = tripDoc.foodOrderSync?.lastAttemptedAt
        ? new Date(tripDoc.foodOrderSync.lastAttemptedAt).getTime()
        : null;
      const storedStatus = tripDoc.foodOrderSync?.status || 'none';
      return filter.$or.some((clause) => {
        const cond = clause['foodOrderSync.lastAttemptedAt'];
        if (cond === null) return storedAt === null;
        if (cond && cond.$exists === false) return storedAt === null || storedAt === undefined;
        if (cond && cond.$lt) {
          if (storedAt === null || !(storedAt < new Date(cond.$lt).getTime())) return false;
        } else if (cond instanceof Date) {
          if (storedAt !== cond.getTime()) return false;
        }
        if ('foodOrderSync.status' in clause) {
          const st = clause['foodOrderSync.status'];
          if (st.$in && !st.$in.includes(storedStatus)) return false;
          if (st.$nin && st.$nin.includes(storedStatus)) return false;
        }
        return true;
      });
    };

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = allOrders.filter((o) => {
          if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
          if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
          return true;
        });
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          observedFindLimits.push(n);
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) =>
        allOrders.filter((o) => {
          if (typeof filter.status === 'string' && o.status !== filter.status) return false;
          if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
          if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
          return true;
        }).length
      ),
      t.mock.method(Booking, 'find', async () => []),
      t.mock.method(Trip, 'find', async () => [{ ...tripDoc, foodOrderSync: { ...tripDoc.foodOrderSync } }]),
      t.mock.method(FoodOrder, 'findById', async (id) => allOrders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        if (String(ord._id) !== String(tailOrder._id)) {
          throw new Error('Transient failure in batch 1');
        }
        Object.assign(ord, update.$set);
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (filter, update) => {
        if (filter['foodOrderSync.failedCount']) {
          if (stallTailUpdate) {
            stallTailUpdate = false;
            await tailStalled;
          }
        }
        if (!evalGuardWithFailedCount(filter)) return { matchedCount: 0, modifiedCount: 0 };
        tripDoc.foodOrderSync = update.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // 1. Launch continuation batch (afterOrderId: 4064 -> processes tailOrder 4099 cleanly, attempts partial_failure with failedCount: 0), stalled before Trip.updateOne
    const pTailBatch = reconcileActiveFoodOrdersForCancelledParents({
      batchSize: 999,
      afterOrderId: failBatchOrders[64]._id,
    });
    await new Promise((r) => setTimeout(r, 15));

    // 2. Launch earlier batch failing all 65 orders -> persists failedCount: 65, failedOrderIds bounded to 50, & check batchSize clamped <= 200
    const resFailBatch = await orchestrateCancelledParentReconciliation({
      batchSize: 999,
      maxPages: 1,
    });
    assert.equal(resFailBatch.batchSize, 200);
    assert.equal(resFailBatch.pageBudget, 1);
    assert.ok(observedFindLimits.every((n) => n <= 201));
    assert.equal(resFailBatch.failedCount, 65);
    assert.equal(resFailBatch.failedOrderIds.length, 50);
    assert.equal(resFailBatch.results[0].failedOrderIds.length, 50);
    assert.equal(tripDoc.foodOrderSync.failedCount, 65);
    assert.equal(tripDoc.foodOrderSync.failedOrderIds.length, 50);

    // 3. Unblock stalled tail batch: atomic failedCount guard rejects partial_failure overwrite -> unresolved failure state stays intact!
    releaseTailUpdate();
    const resTail = await pTailBatch;
    assert.equal(resTail.results[0].durableTrackingSaved, false);
    assert.equal(tripDoc.foodOrderSync.failedCount, 65);
    assert.equal(tripDoc.foodOrderSync.failedOrderIds.length, 50);
  });

  it('23. 65-order (>50) durable retry_pending discovers and recovers all 65 pre-cursor failures across batches, retains state on re-failure, and blocks premature completion', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const tripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null, failedCount: 0, failedOrderIds: [] },
    };

    const fail65 = Array.from({ length: 65 }, (_, i) =>
      makeOrder(i + 1, {
        _id: `65f5000000000000000050${String(i).padStart(2, '0')}`,
        tripId: ids.tripA,
        status: 'pending',
        cancellationSync: { state: 'none', failedAttempts: 0, lastError: '' },
      })
    );
    const tail66 = makeOrder(66, {
      _id: '65f500000000000000005065',
      tripId: ids.tripA,
      status: 'accepted',
      cancellationSync: { state: 'none', failedAttempts: 0, lastError: '' },
    });
    const allOrders = [...fail65, tail66];
    let failIds = new Set(fail65.map((o) => String(o._id)));

    const applyFilter = (filter = {}) =>
      allOrders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter['cancellationSync.state'] && o.cancellationSync?.state !== filter['cancellationSync.state']) {
          return false;
        }
        if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$lte && !(String(o._id) <= String(filter._id.$lte))) return false;
        if (filter._id?.$in && !filter._id.$in.map(String).includes(String(o._id))) return false;
        return true;
      });

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = applyFilter(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'aggregate', async (pipeline) => {
        const match = pipeline[0]?.$match || {};
        const wantedTripIds = new Set((match.tripId?.$in || []).map(String));
        if (!wantedTripIds.has(String(ids.tripA))) return [];
        const groupOrders = allOrders.filter((o) => wantedTripIds.has(String(o.tripId)));
        return [
          {
            _id: ids.tripA,
            parentTotal: groupOrders.length,
            parentCancelled: groupOrders.filter((o) => o.status === 'cancelled').length,
            parentOtherTerminal: groupOrders.filter((o) => o.status === 'picked_up' || o.status === 'rejected').length,
            parentRemainingActive: groupOrders.filter((o) => ['pending', 'accepted', 'preparing', 'ready_for_pickup'].includes(o.status)).length,
            parentRetryPending: groupOrders.filter((o) => ['pending', 'accepted', 'preparing', 'ready_for_pickup'].includes(o.status) && o.cancellationSync?.state === 'retry_pending').length,
          },
        ];
      }),
      t.mock.method(Booking, 'find', () => queryVal([])),
      t.mock.method(Trip, 'find', () => queryVal([tripDoc])),
      t.mock.method(FoodOrder, 'findById', async (id) => allOrders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'updateOne', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || !['pending', 'accepted', 'preparing', 'ready_for_pickup'].includes(ord.status)) {
          return { matchedCount: 0, modifiedCount: 0 };
        }
        ord.cancellationSync = {
          state: update.$set['cancellationSync.state'],
          scopeType: update.$set['cancellationSync.scopeType'],
          sourceRefId: update.$set['cancellationSync.sourceRefId'],
          lastAttemptedAt: update.$set['cancellationSync.lastAttemptedAt'],
          lastError: update.$set['cancellationSync.lastError'],
          failedAttempts: (ord.cancellationSync?.failedAttempts || 0) + (update.$inc?.['cancellationSync.failedAttempts'] || 0),
        };
        return { matchedCount: 1, modifiedCount: 1 };
      }),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        if (failIds.has(String(ord._id))) {
          throw new Error(`Simulated failure on ${ord._id}`);
        }
        ord.status = update.$set.status;
        ord.cancellationSource = update.$set.cancellationSource;
        ord.cancellationSourceRefId = update.$set.cancellationSourceRefId;
        ord.cancellationSync = {
          ...(ord.cancellationSync || {}),
          state: update.$set['cancellationSync.state'],
          scopeType: update.$set['cancellationSync.scopeType'],
          sourceRefId: update.$set['cancellationSync.sourceRefId'],
          lastAttemptedAt: update.$set['cancellationSync.lastAttemptedAt'],
          lastError: update.$set['cancellationSync.lastError'],
        };
        ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        tripDoc.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // 1. First pass (batchSize: 65, maxPages: 1): fails all 65 -> stores durable retry_pending on ALL 65 orders, caps summary list at 50
    const pass1Res = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({ batchSize: 65, maxPages: 1 }),
    });
    const pass1 = (await pass1Res.json()).data.reconciliation;
    assert.equal(pass1.failedCount, 65);
    assert.equal(pass1.failedOrderIds.length, 50);
    assert.equal(pass1.retryBeforeCursor, true);
    assert.equal(pass1.retryFromStartRequired, true);
    assert.equal(tripDoc.foodOrderSync.failedCount, 65);
    assert.equal(tripDoc.foodOrderSync.failedOrderIds.length, 50);
    assert.ok(fail65.every((o) => o.cancellationSync.state === 'retry_pending' && o.cancellationSync.failedAttempts === 1));

    // 2. Partial outage resolves (only fail65[0] still fails): retryBeforeCursor cancels 64 (including 51..65 > 50 cap!), retains 00 as retry_pending!
    failIds = new Set([String(fail65[0]._id)]);
    const retryPartial = await orchestrateCancelledParentReconciliation({
      batchSize: 30,
      maxPages: 5,
      retryBeforeCursor: true,
      afterOrderId: fail65[64]._id,
    });
    assert.equal(retryPartial.retriedBeforeCursorCount, 65);
    assert.equal(retryPartial.cancelledCount, 65); // 64 retried pre-cursor + tail66!
    assert.equal(retryPartial.failedCount, 1);
    assert.equal(retryPartial.retryBeforeCursor, true);
    assert.equal(retryPartial.retryFromStartRequired, true);
    assert.equal(retryPartial.continuationRequired, true);
    assert.equal(tripDoc.foodOrderSync.status, 'partial_failure');
    assert.equal(tripDoc.foodOrderSync.failedCount, 1);
    assert.deepEqual(tripDoc.foodOrderSync.failedOrderIds, [fail65[0]._id]);
    assert.equal(fail65[0].cancellationSync.state, 'retry_pending');
    assert.equal(fail65[0].cancellationSync.failedAttempts, 2);
    assert.ok(fail65.slice(1).every((o) => o.status === 'cancelled' && o.cancellationSync.state === 'cancelled'));

    // 3. Final retry recovers order 00 and marks parent completed cleanly
    failIds.clear();
    const retryFinalRes = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({
        retryBeforeCursor: true,
        afterOrderId: fail65[64]._id,
        batchSize: 30,
      }),
    });
    const retryFinal = (await retryFinalRes.json()).data.reconciliation;
    assert.equal(retryFinal.cancelledCount, 1);
    assert.equal(retryFinal.retryBeforeCursor, false);
    assert.equal(retryFinal.retryFromStartRequired, false);
    assert.equal(retryFinal.continuationRequired, false);
    assert.deepEqual(retryFinal.continuationActions, []);
    assert.equal(tripDoc.foodOrderSync.status, 'completed');
    assert.equal(tripDoc.foodOrderSync.failedCount, 0);
    assert.deepEqual(tripDoc.foodOrderSync.failedOrderIds, []);
    assert.ok(tripDoc.foodOrderSync.recoveredAt);
    assert.equal(fail65[0].cancellationSync.state, 'cancelled');
  });

  it('24. Operator-scoped failures persist across maxPages: 1 HTTP requests & process restart without leaking across tenants or touching global summaries', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const partnerB = '65f500000000000000000063';
    const tripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null, failedCount: 0, failedOrderIds: [] },
    };

    const opA1 = makeOrder(1, { _id: '65f500000000000000005101', partnerId: ids.partnerA, tripId: ids.tripA, status: 'pending', cancellationSync: { state: 'none', failedAttempts: 0 } });
    const opA2 = makeOrder(2, { _id: '65f500000000000000005102', partnerId: ids.partnerA, tripId: ids.tripA, status: 'accepted', cancellationSync: { state: 'none', failedAttempts: 0 } });
    const opB1 = makeOrder(3, { _id: '65f500000000000000005103', partnerId: partnerB, tripId: ids.tripA, status: 'pending', cancellationSync: { state: 'retry_pending', failedAttempts: 1, lastError: 'OpB failure' } });
    const plat1 = makeOrder(4, { _id: '65f500000000000000005104', partnerId: ids.partnerPlatform, tripId: ids.tripA, status: 'preparing', cancellationSync: { state: 'retry_pending', failedAttempts: 1, lastError: 'Platform failure' } });
    const opA3 = makeOrder(5, { _id: '65f500000000000000005105', partnerId: ids.partnerA, tripId: ids.tripA, status: 'preparing', cancellationSync: { state: 'none', failedAttempts: 0 } });
    const allOrders = [opA1, opA2, opB1, plat1, opA3];

    let failOpA1 = true;
    let tripSummaryWrites = 0;

    const filterOp = (filter = {}) =>
      allOrders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter['cancellationSync.state'] && o.cancellationSync?.state !== filter['cancellationSync.state']) {
          return false;
        }
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$lte && !(String(o._id) <= String(filter._id.$lte))) return false;
        if (filter.partnerId?.$in) {
          const allowed = new Set(filter.partnerId.$in.map(String));
          if (!allowed.has(String(o.partnerId))) return false;
        }
        return true;
      });

    mocks.push(
      t.mock.method(FoodPartner, 'find', (filter) => {
        if (String(filter?.operatorId) === ids.opCompanyA) {
          return queryVal([{ _id: ids.partnerA, operatorId: ids.opCompanyA }]);
        }
        if (String(filter?.operatorId) === ids.opCompanyB) {
          return queryVal([{ _id: partnerB, operatorId: ids.opCompanyB }]);
        }
        return queryVal([]);
      }),
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = filterOp(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => filterOp(filter).length),
      t.mock.method(Booking, 'find', () => queryVal([])),
      t.mock.method(Trip, 'find', () => queryVal([tripDoc])),
      t.mock.method(FoodOrder, 'findById', async (id) => allOrders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'updateOne', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord) return { matchedCount: 0, modifiedCount: 0 };
        ord.cancellationSync = {
          state: update.$set['cancellationSync.state'],
          scopeType: update.$set['cancellationSync.scopeType'],
          sourceRefId: update.$set['cancellationSync.sourceRefId'],
          lastAttemptedAt: update.$set['cancellationSync.lastAttemptedAt'],
          lastError: update.$set['cancellationSync.lastError'],
          failedAttempts: (ord.cancellationSync?.failedAttempts || 0) + 1,
        };
        return { matchedCount: 1, modifiedCount: 1 };
      }),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        if (failOpA1 && String(ord._id) === String(opA1._id)) {
          throw new Error('Operator A transient error');
        }
        ord.status = update.$set.status;
        ord.cancellationSource = update.$set.cancellationSource;
        ord.cancellationSync = {
          ...(ord.cancellationSync || {}),
          state: update.$set['cancellationSync.state'],
        };
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async () => {
        tripSummaryWrites += 1;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // 1. Operator A Request 1 (maxPages: 1, batchSize: 2): fails opA1 (persisting opA1.cancellationSync = 'retry_pending'), cancels opA2
    const opReq1 = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ batchSize: 2, maxPages: 1 }),
    });
    const r1 = (await opReq1.json()).data.reconciliation;
    assert.equal(opReq1.status, 200);
    assert.equal(r1.partnerScoped, true);
    assert.equal(r1.hasMoreToScan, true);
    assert.equal(r1.retryBeforeCursor, true);
    assert.equal(opA1.cancellationSync.state, 'retry_pending');
    assert.equal(tripSummaryWrites, 0);
    assert.equal(tripDoc.foodOrderSync.status, 'none');

    // 2. Simulated process restart: fresh stateless Request 2 with nextCursor sees opA1 durable failure via DB (NO opB1/plat1!)
    const opReq2 = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({
        batchSize: 2,
        maxPages: 1,
        afterOrderId: r1.nextCursor,
        partnerIds: [partnerB, ids.partnerPlatform],
        operatorId: ids.opCompanyB,
      }),
    });
    const r2 = (await opReq2.json()).data.reconciliation;
    assert.equal(r2.cancelledCount, 1); // opA3
    assert.equal(r2.retryBeforeCursor, true);
    assert.equal(r2.retryFromStartRequired, true);
    assert.equal(r2.continuationRequired, true);
    assert.deepEqual(r2.failedOrderIds, [opA1._id]);
    assert.ok(r2.continuationActions.includes('retry_before_cursor'));
    assert.equal(opB1.status, 'pending');
    assert.equal(plat1.status, 'preparing');

    // 3. Operator B retryBeforeCursor cannot see or recover opA1 or plat1, and recovers only opB1
    const opBRetry = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserB)}` },
      body: JSON.stringify({ retryBeforeCursor: true, afterOrderId: plat1._id, failedOrderIds: [opA1._id, plat1._id] }),
    });
    const rOpB = (await opBRetry.json()).data.reconciliation;
    assert.equal(rOpB.retriedBeforeCursorCount, 1);
    assert.equal(opB1.status, 'cancelled');
    assert.equal(opA1.status, 'pending');
    assert.equal(plat1.status, 'preparing');

    // 4. Operator A retryBeforeCursor recovers opA1 cleanly without mutating global Trip summary
    failOpA1 = false;
    const opARetry = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
      body: JSON.stringify({ retryBeforeCursor: true, afterOrderId: r2.retryBeforeCursorCursor }),
    });
    const rOpA = (await opARetry.json()).data.reconciliation;
    assert.equal(rOpA.cancelledCount, 1);
    assert.equal(rOpA.continuationRequired, false);
    assert.equal(opA1.status, 'cancelled');
    assert.equal(opA1.cancellationSync.state, 'cancelled');
    assert.equal(plat1.status, 'preparing');
    assert.equal(tripSummaryWrites, 0);
  });

  it('25. Wall-clock maxDurationMs stops deterministically in both main loop and pre-cursor retry loop, and resumes without skipping orders or duplicating audits', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const tripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null, failedCount: 0, failedOrderIds: [] },
    };

    const orders = Array.from({ length: 6 }, (_, i) =>
      makeOrder(i + 1, {
        _id: `65f50000000000000000520${i + 1}`,
        tripId: ids.tripA,
        status: 'pending',
        cancellationSync: { state: 'none', failedAttempts: 0 },
      })
    );

    let virtualNow = 1000;
    let stepMsPerUpdate = 60;
    const nowFn = () => virtualNow;

    const filterFn = (filter = {}) =>
      orders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter['cancellationSync.state'] && o.cancellationSync?.state !== filter['cancellationSync.state']) {
          return false;
        }
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$lte && !(String(o._id) <= String(filter._id.$lte))) return false;
        return true;
      });

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = filterFn(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => filterFn(filter).length),
      t.mock.method(Booking, 'find', () => queryVal([])),
      t.mock.method(Trip, 'find', () => queryVal([tripDoc])),
      t.mock.method(FoodOrder, 'findById', async (id) => orders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = orders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        virtualNow += stepMsPerUpdate;
        ord.status = update.$set.status;
        ord.cancellationSource = update.$set.cancellationSource;
        ord.cancellationSync = { state: update.$set['cancellationSync.state'] };
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        tripDoc.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // 1. Validate HTTP rejection of invalid/unbounded maxDurationMs
    const invalidDur = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({ maxDurationMs: 20000 }),
    });
    assert.equal(invalidDur.status, 400);

    // 2. Main loop expires deterministically mid-batch after 2 orders (60ms * 2 >= 100ms)
    const timedOutMain = await orchestrateCancelledParentReconciliation({
      batchSize: 6,
      maxPages: 5,
      maxDurationMs: 100,
      nowFn,
    });
    assert.equal(timedOutMain.timeBudgetExhausted, true);
    assert.equal(timedOutMain.budgetExhausted, true);
    assert.equal(timedOutMain.processedCount, 2);
    assert.equal(timedOutMain.cancelledCount, 2);
    assert.equal(timedOutMain.hasMoreToScan, true);
    assert.equal(timedOutMain.nextCursor, orders[1]._id); // must stop cleanly at order #2, NOT order #6!
    assert.equal(timedOutMain.continuationRequired, true);
    assert.ok(timedOutMain.continuationActions.includes('continue_forward'));
    assert.notEqual(tripDoc.foodOrderSync.status, 'completed');

    // 3. Resume with fresh budget -> processes remaining 4 without skipping or duplicating audits
    stepMsPerUpdate = 1;
    const resumedMain = await orchestrateCancelledParentReconciliation({
      batchSize: 6,
      maxPages: 5,
      maxDurationMs: 8000,
      afterOrderId: timedOutMain.nextCursor,
      nowFn,
    });
    assert.equal(resumedMain.timeBudgetExhausted, false);
    assert.equal(resumedMain.cancelledCount, 4);
    assert.equal(resumedMain.continuationRequired, false);
    assert.ok(orders.every((o) => o.status === 'cancelled'));
    assert.equal(audits.filter((a) => a.action === 'FOOD_ORDER_SYNC_CANCEL').length, 6);

    // 4. Wall-clock timeout during pre-cursor retry loop (4 retry_pending items, stops after 2)
    audits.length = 0;
    orders.forEach((o, i) => {
      o.status = 'pending';
      o.cancellationSync = { state: i < 4 ? 'retry_pending' : 'none', failedAttempts: i < 4 ? 1 : 0 };
    });
    tripDoc.foodOrderSync = { status: 'failed', failedCount: 4, failedOrderIds: orders.slice(0, 4).map((o) => o._id), lastAttemptedAt: null };
    stepMsPerUpdate = 60;

    const timedOutRetry = await orchestrateCancelledParentReconciliation({
      batchSize: 10,
      maxPages: 5,
      maxDurationMs: 100,
      retryBeforeCursor: true,
      afterOrderId: orders[3]._id,
      nowFn,
    });
    assert.equal(timedOutRetry.timeBudgetExhausted, true);
    assert.equal(timedOutRetry.budgetExhausted, true);
    assert.equal(timedOutRetry.retriedBeforeCursorCount, 2);
    assert.equal(timedOutRetry.retryBeforeCursor, true);
    assert.equal(timedOutRetry.continuationRequired, true);

    stepMsPerUpdate = 1;
    const completedRetry = await orchestrateCancelledParentReconciliation({
      batchSize: 10,
      maxPages: 5,
      maxDurationMs: 8000,
      retryBeforeCursor: true,
      afterOrderId: orders[3]._id,
      nowFn,
    });
    assert.equal(completedRetry.retriedBeforeCursorCount, 2);
    assert.equal(completedRetry.cancelledCount, 4); // remaining 2 retry_pending + 2 after cursor
    assert.equal(completedRetry.continuationRequired, false);
    assert.equal(tripDoc.foodOrderSync.status, 'completed');
    assert.equal(audits.filter((a) => a.action === 'FOOD_ORDER_SYNC_CANCEL').length, 6);
  });

  it('26. Listing enforces aggregate parent request budget across >5 cancelled parents and exposes unswept active orders honestly', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    // 7 distinct cancelled bookings visible on page 1 -> aggregate budget (5 pages) stops after 5 parents
    const bookingsById = new Map();
    const orders = Array.from({ length: 7 }, (_, i) => {
      const bId = `65f50000000000000000610${i}`;
      const bDoc = {
        _id: bId,
        bookingStatus: 'cancelled',
        cancellation: { isCancelled: true, cancellationReason: `Listing reason ${i}` },
        foodOrderSync: { status: 'none' },
      };
      bookingsById.set(bId, bDoc);
      return makeOrder(i + 1, {
        _id: `65f50000000000000000600${i}`,
        bookingId: bId,
        tripId: `65f50000000000000000620${i}`,
        partnerId: ids.partnerA,
        status: 'pending',
        createdAt: new Date(Date.now() - i * 1000),
      });
    });

    let findOneAndUpdateCalls = 0;

    mocks.push(
      t.mock.method(FoodPartner, 'find', () => queryVal([{ _id: ids.partnerA, operatorId: ids.opCompanyA }])),
      t.mock.method(Booking, 'find', (filter = {}) => {
        const wanted = new Set((filter._id?.$in || []).map(String));
        return queryVal(Array.from(bookingsById.values()).filter((b) => wanted.has(String(b._id))));
      }),
      t.mock.method(Trip, 'find', () => queryVal([])),
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = orders
          .filter((o) => {
            if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
            if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
            if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
            if (filter['cancellationSync.state'] && o.cancellationSync?.state !== filter['cancellationSync.state']) {
              return false;
            }
            return true;
          })
          .map((o) => ({
            ...o,
            bookingId: bookingsById.get(String(o.bookingId)),
            tripId: { _id: o.tripId, status: 'scheduled' },
            partnerId: { _id: o.partnerId, name: 'Partner A', operatorId: ids.opCompanyA },
          }));
        const p = Promise.resolve().then(() => list);
        p.populate = () => p;
        p.sort = () => p;
        p.skip = () => p;
        p.limit = () => p;
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) =>
        orders.filter((o) => {
          if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
          if (typeof filter.status === 'string' && o.status !== filter.status) return false;
          if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
          return true;
        }).length
      ),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        findOneAndUpdateCalls += 1;
        const ord = orders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        ord.status = update.$set.status;
        ord.cancellationSource = update.$set.cancellationSource;
        return ord;
      })
    );

    const listRes = await fetch(`${baseUrl}/api/food/orders?limit=10`, {
      headers: { Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
    });
    const body = await listRes.json();
    assert.equal(listRes.status, 200);
    // Aggregate 5-page cap cancels first 5 parents only; remaining 2 stay honestly visible as 'pending'
    assert.equal(findOneAndUpdateCalls, 5);
    assert.equal(body.data.orders.filter((o) => o.status === 'cancelled').length, 5);
    assert.equal(body.data.orders.filter((o) => o.status === 'pending').length, 2);
  });

  it('27. Orchestrator rejects repeating or backward non-advancing cursors cleanly without infinite loops', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    let batchInvocations = 0;
    const stalledBatchFn = async ({ afterOrderId }) => {
      batchInvocations += 1;
      return {
        batchSize: 2,
        processedCount: 2,
        scannedOrders: 2,
        eligibleCount: 2,
        cancelledCount: 2,
        skippedCount: 0,
        failedCount: 0,
        eligibleRemainingCount: 2,
        remainingCount: 2,
        scanRemainingCount: 2,
        hasMoreToScan: true,
        hasMore: true,
        // Intentionally return a backwards/stalled cursor matching or below afterOrderId!
        nextCursor: afterOrderId ? '65f500000000000000000001' : '65f500000000000000000010',
        retryFromStartRequired: false,
        failedOrderIds: [],
        timeBudgetExhausted: false,
        evaluatedZeroInBatch: false,
        incomplete: true,
        partnerScoped: false,
        reconciledParents: 0,
        results: [],
      };
    };

    const res = await orchestrateCancelledParentReconciliation({
      batchSize: 2,
      maxPages: 10,
      reconcileBatchFn: stalledBatchFn,
    });

    assert.equal(res.cursorValidationFailed, true);
    assert.equal(res.pagesExecuted, 2);
    assert.equal(batchInvocations, 2);
    assert.equal(res.hasMoreToScan, false);
    assert.equal(res.retryFromStartRequired, true);
    assert.equal(res.continuationRequired, true);
    assert.ok(res.continuationActions.includes('restart_from_start'));
  });

  it('28. Immediate entry timeout before Page 1 emits internally consistent continuation contract for null vs non-null cursor and recovers cleanly', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const tripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null, failedCount: 0, failedOrderIds: [] },
    };
    const orders = [0, 1, 2].map((i) =>
      makeOrder(i + 1, {
        _id: `65f50000000000000000700${i}`,
        tripId: ids.tripA,
        status: 'pending',
        cancellationSync: { state: 'none', failedAttempts: 0 },
      })
    );

    const applyFilter = (filter = {}) =>
      orders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter['cancellationSync.state'] && o.cancellationSync?.state !== filter['cancellationSync.state']) {
          return false;
        }
        if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$lte && !(String(o._id) <= String(filter._id.$lte))) return false;
        return true;
      });

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = applyFilter(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => applyFilter(filter).length),
      t.mock.method(Booking, 'find', () => queryVal([])),
      t.mock.method(Trip, 'find', () => queryVal([tripDoc])),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = orders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        ord.status = update.$set.status;
        ord.cancellationSource = update.$set.cancellationSource;
        ord.cancellationSync = { state: update.$set['cancellationSync.state'] };
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        tripDoc.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // 1. Orchestrator expires immediately on entry with afterOrderId: null
    let callCountNull = 0;
    const expiredAtEntryNull = () => {
      callCountNull += 1;
      return callCountNull === 1 ? 1000 : 1200; // startedAtMs=1000, deadlineMs=1100, check=1200 >= 1100
    };
    const entryTimeoutNull = await orchestrateCancelledParentReconciliation({
      batchSize: 2,
      maxPages: 5,
      maxDurationMs: 100,
      afterOrderId: null,
      nowFn: expiredAtEntryNull,
    });
    assert.equal(entryTimeoutNull.pagesExecuted, 0);
    assert.equal(entryTimeoutNull.processedCount, 0);
    assert.equal(entryTimeoutNull.hasMoreToScan, false);
    assert.equal(entryTimeoutNull.hasMore, false);
    assert.equal(entryTimeoutNull.nextCursor, null);
    assert.equal(entryTimeoutNull.budgetExhausted, true);
    assert.equal(entryTimeoutNull.timeBudgetExhausted, true);
    assert.equal(entryTimeoutNull.continuationRequired, true);
    assert.equal(entryTimeoutNull.retryFromStartRequired, true);
    assert.equal(entryTimeoutNull.retryBeforeCursor, false);
    assert.equal(entryTimeoutNull.retryBeforeCursorCursor, null);
    assert.equal(entryTimeoutNull.orderRetryPersistenceFailed, false);
    assert.equal(entryTimeoutNull.incomplete, true);
    assert.equal(entryTimeoutNull.continuationOwner, 'caller');
    assert.deepEqual(entryTimeoutNull.continuationActions, ['restart_from_start']);

    // Direct batch helper entry timeout with null cursor matches the same contract
    const directNullTimeout = await reconcileActiveFoodOrdersForCancelledParents({
      batchSize: 2,
      afterOrderId: null,
      deadlineMs: 500,
      nowFn: () => 600,
    });
    assert.equal(directNullTimeout.hasMoreToScan, false);
    assert.equal(directNullTimeout.hasMore, false);
    assert.equal(directNullTimeout.nextCursor, null);
    assert.equal(directNullTimeout.retryFromStartRequired, true);
    assert.equal(directNullTimeout.timeBudgetExhausted, true);
    assert.equal(directNullTimeout.incomplete, true);

    // 2. Entry timeout WITH non-null incoming cursor preserves cursor and resume capability
    let callCountCursor = 0;
    const expiredAtEntryCursor = () => {
      callCountCursor += 1;
      return callCountCursor === 1 ? 1000 : 1200;
    };
    const entryTimeoutCursor = await orchestrateCancelledParentReconciliation({
      batchSize: 2,
      maxPages: 5,
      maxDurationMs: 100,
      afterOrderId: orders[0]._id,
      nowFn: expiredAtEntryCursor,
    });
    assert.equal(entryTimeoutCursor.pagesExecuted, 0);
    assert.equal(entryTimeoutCursor.hasMoreToScan, true);
    assert.equal(entryTimeoutCursor.hasMore, true);
    assert.equal(entryTimeoutCursor.nextCursor, orders[0]._id);
    assert.equal(entryTimeoutCursor.budgetExhausted, true);
    assert.equal(entryTimeoutCursor.timeBudgetExhausted, true);
    assert.equal(entryTimeoutCursor.continuationRequired, true);
    assert.equal(entryTimeoutCursor.retryFromStartRequired, false);
    assert.deepEqual(entryTimeoutCursor.continuationActions, ['continue_forward']);

    // 3. Following 'restart_from_start' (afterOrderId: null) cancels all 3 orders from order #1
    let tick = 1000;
    const restarted = await orchestrateCancelledParentReconciliation({
      batchSize: 2,
      maxPages: 5,
      maxDurationMs: 8000,
      afterOrderId: null,
      nowFn: () => ++tick,
    });
    assert.equal(restarted.cancelledCount, 3);
    assert.equal(restarted.continuationRequired, false);
    assert.deepEqual(restarted.continuationActions, []);
    assert.ok(orders.every((o) => o.status === 'cancelled'));
    assert.equal(tripDoc.foodOrderSync.status, 'completed');
  });

  it('29. EOF failure from null cursor avoids null retry_before_cursor, restarts from start cleanly across >50 orders, and keeps valid watermark when cursor provided', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const tripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null, failedCount: 0, failedOrderIds: [] },
    };

    const fail65 = Array.from({ length: 65 }, (_, i) =>
      makeOrder(i + 1, {
        _id: `65f5000000000000000071${String(i).padStart(2, '0')}`,
        tripId: ids.tripA,
        status: 'pending',
        cancellationSync: { state: 'none', failedAttempts: 0, lastError: '' },
      })
    );
    const tail = makeOrder(66, {
      _id: '65f500000000000000007165',
      tripId: ids.tripA,
      status: 'accepted',
      cancellationSync: { state: 'none', failedAttempts: 0, lastError: '' },
    });
    const allOrders = [...fail65, tail];
    let failIds = new Set(fail65.map((o) => String(o._id)));

    const applyFilter = (filter = {}) =>
      allOrders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter['cancellationSync.state'] && o.cancellationSync?.state !== filter['cancellationSync.state']) {
          return false;
        }
        if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$lte && !(String(o._id) <= String(filter._id.$lte))) return false;
        return true;
      });

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = applyFilter(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => applyFilter(filter).length),
      t.mock.method(Booking, 'find', () => queryVal([])),
      t.mock.method(Trip, 'find', () => queryVal([tripDoc])),
      t.mock.method(FoodOrder, 'findById', async (id) => allOrders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'updateOne', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || !['pending', 'accepted', 'preparing', 'ready_for_pickup'].includes(ord.status)) {
          return { matchedCount: 0, modifiedCount: 0 };
        }
        ord.cancellationSync = {
          state: update.$set['cancellationSync.state'],
          scopeType: update.$set['cancellationSync.scopeType'],
          sourceRefId: update.$set['cancellationSync.sourceRefId'],
          lastAttemptedAt: update.$set['cancellationSync.lastAttemptedAt'],
          lastError: update.$set['cancellationSync.lastError'],
          failedAttempts: (ord.cancellationSync?.failedAttempts || 0) + (update.$inc?.['cancellationSync.failedAttempts'] || 0),
        };
        return { matchedCount: 1, modifiedCount: 1 };
      }),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        if (failIds.has(String(ord._id))) {
          throw new Error(`EOF transient failure on ${ord._id}`);
        }
        ord.status = update.$set.status;
        ord.cancellationSource = update.$set.cancellationSource;
        ord.cancellationSync = { ...(ord.cancellationSync || {}), state: update.$set['cancellationSync.state'] };
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        tripDoc.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // 1. Single final page from afterOrderId: null (batchSize 100 >= 66) -> watermark is null, must direct restart_from_start
    const eofNullSweep = await orchestrateCancelledParentReconciliation({
      batchSize: 100,
      maxPages: 5,
      afterOrderId: null,
    });
    assert.equal(eofNullSweep.pagesExecuted, 1);
    assert.equal(eofNullSweep.hasMoreToScan, false);
    assert.equal(eofNullSweep.nextCursor, null);
    assert.equal(eofNullSweep.failedCount, 65);
    assert.equal(eofNullSweep.retryBeforeCursor, false);
    assert.equal(eofNullSweep.retryBeforeCursorCursor, null);
    assert.equal(eofNullSweep.retryFromStartRequired, true);
    assert.equal(eofNullSweep.continuationRequired, true);
    assert.equal(eofNullSweep.incomplete, true);
    assert.deepEqual(eofNullSweep.continuationActions, ['restart_from_start']);
    assert.ok(fail65.every((o) => o.cancellationSync?.state === 'retry_pending'));
    assert.equal(tail.status, 'cancelled');

    // 2. Restart from start (afterOrderId: null) discovers & recovers ALL 65 durable retry_pending orders
    failIds.clear();
    const restartRes = await orchestrateCancelledParentReconciliation({
      batchSize: 20,
      maxPages: 10,
      afterOrderId: null,
    });
    assert.equal(restartRes.cancelledCount, 65);
    assert.equal(restartRes.continuationRequired, false);
    assert.deepEqual(restartRes.continuationActions, []);
    assert.ok(allOrders.every((o) => o.status === 'cancelled'));
    assert.equal(tripDoc.foodOrderSync.status, 'completed');

    // 3. Re-arm failure on final tail order and invoke from valid non-null incoming cursor -> preserves watermark
    tail.status = 'accepted';
    tail.cancellationSync = { state: 'none', failedAttempts: 0 };
    failIds = new Set([String(tail._id)]);
    const eofWithCursor = await orchestrateCancelledParentReconciliation({
      batchSize: 10,
      maxPages: 5,
      afterOrderId: fail65[64]._id,
    });
    assert.equal(eofWithCursor.hasMoreToScan, false);
    assert.equal(eofWithCursor.nextCursor, null);
    assert.equal(eofWithCursor.failedCount, 1);
    assert.equal(eofWithCursor.retryBeforeCursor, true);
    assert.equal(eofWithCursor.retryBeforeCursorCursor, fail65[64]._id);
    assert.equal(eofWithCursor.continuationRequired, true);
    assert.deepEqual(eofWithCursor.continuationActions, ['retry_before_cursor']);
  });

  it('30. Order retry persistence failures and truncated Source B summaries force restart_from_start while keeping tenant isolation', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const partnerB = '65f500000000000000000063';
    const tripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null, failedCount: 0, failedOrderIds: [] },
    };

    const fail65 = Array.from({ length: 65 }, (_, i) =>
      makeOrder(i + 1, {
        _id: `65f5000000000000000072${String(i).padStart(2, '0')}`,
        partnerId: ids.partnerA,
        tripId: ids.tripA,
        status: 'pending',
        cancellationSync: { state: 'none', failedAttempts: 0 },
      })
    );
    const tailOpA = makeOrder(66, {
      _id: '65f500000000000000007265',
      partnerId: ids.partnerA,
      tripId: ids.tripA,
      status: 'accepted',
      cancellationSync: { state: 'none', failedAttempts: 0 },
    });
    const opBOrder = makeOrder(67, {
      _id: '65f500000000000000007266',
      partnerId: partnerB,
      tripId: ids.tripA,
      status: 'pending',
      cancellationSync: { state: 'retry_pending', failedAttempts: 1 },
    });
    const platOrder = makeOrder(68, {
      _id: '65f500000000000000007267',
      partnerId: ids.partnerPlatform,
      tripId: ids.tripA,
      status: 'preparing',
      cancellationSync: { state: 'retry_pending', failedAttempts: 1 },
    });
    const allOrders = [...fail65, tailOpA, opBOrder, platOrder];

    let failOrderUpdateOne = true;
    let failFirstOrder = true;

    const filterOp = (filter = {}) =>
      allOrders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter['cancellationSync.state'] && o.cancellationSync?.state !== filter['cancellationSync.state']) {
          return false;
        }
        if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$lte && !(String(o._id) <= String(filter._id.$lte))) return false;
        if (filter._id?.$in && !filter._id.$in.map(String).includes(String(o._id))) return false;
        if (filter.partnerId?.$in) {
          const allowed = new Set(filter.partnerId.$in.map(String));
          if (!allowed.has(String(o.partnerId))) return false;
        }
        return true;
      });

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = filterOp(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => filterOp(filter).length),
      t.mock.method(Booking, 'find', () => queryVal([])),
      t.mock.method(Trip, 'find', () => queryVal([tripDoc])),
      t.mock.method(FoodOrder, 'findById', async (id) => allOrders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'updateOne', async () => {
        if (failOrderUpdateOne) {
          throw new Error('FoodOrder retry persistence down');
        }
        return { matchedCount: 1, modifiedCount: 1 };
      }),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        if (failFirstOrder && String(ord._id) === String(fail65[0]._id)) {
          throw new Error('Transient cancellation write failure');
        }
        ord.status = update.$set.status;
        ord.cancellationSource = update.$set.cancellationSource;
        ord.cancellationSync = { ...(ord.cancellationSync || {}), state: update.$set['cancellationSync.state'] };
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        tripDoc.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // 1. Operator-scoped sweep encounters cancellation failure AND FoodOrder.updateOne persistence failure
    const persistFailRes = await orchestrateCancelledParentReconciliation({
      partnerIds: [ids.partnerA],
      batchSize: 100,
      maxPages: 5,
      afterOrderId: null,
    });
    assert.equal(persistFailRes.failedCount, 1);
    assert.equal(persistFailRes.orderRetryPersistenceFailed, true);
    assert.equal(persistFailRes.retryBeforeCursor, false);
    assert.equal(persistFailRes.retryBeforeCursorCursor, null);
    assert.equal(persistFailRes.retryFromStartRequired, true);
    assert.equal(persistFailRes.continuationRequired, true);
    assert.ok(persistFailRes.continuationActions.includes('restart_from_start'));
    assert.ok(!persistFailRes.continuationActions.includes('retry_before_cursor'));
    // Tenant isolation preserved
    assert.equal(opBOrder.status, 'pending');
    assert.equal(platOrder.status, 'preparing');

    // 2. Source B summary truncation case: parent records failedCount: 65 with only 50 failedOrderIds while Source A has 0 retry_pending
    failOrderUpdateOne = false;
    failFirstOrder = false;
    for (const o of fail65) {
      o.status = 'pending';
      o.cancellationSync = { state: 'none', failedAttempts: 0 };
    }
    tripDoc.foodOrderSync = {
      status: 'failed',
      failedCount: 65,
      failedOrderIds: fail65.slice(0, 50).map((o) => o._id),
      lastAttemptedAt: new Date(),
    };
    const truncatedRes = await orchestrateCancelledParentReconciliation({
      batchSize: 100,
      maxPages: 5,
      afterOrderId: fail65[64]._id,
      retryBeforeCursor: true,
    });
    assert.equal(truncatedRes.orderRetryPersistenceFailed, true);
    assert.equal(truncatedRes.retryBeforeCursor, false);
    assert.equal(truncatedRes.retryBeforeCursorCursor, null);
    assert.equal(truncatedRes.retryFromStartRequired, true);
    assert.equal(truncatedRes.continuationRequired, true);
    assert.ok(truncatedRes.continuationActions.includes('restart_from_start'));
    assert.ok(!truncatedRes.continuationActions.includes('retry_before_cursor'));

    // 3. Restarting from start clears all 65 + tail + foreign orders in global admin sweep
    const globalRestart = await orchestrateCancelledParentReconciliation({
      batchSize: 25,
      maxPages: 10,
      afterOrderId: null,
    });
    assert.equal(globalRestart.orderRetryPersistenceFailed, false);
    assert.equal(globalRestart.continuationRequired, false);
    assert.ok(allOrders.every((o) => o.status === 'cancelled'));
    assert.equal(tripDoc.foodOrderSync.status, 'completed');
  });

  it('31. Pre-cursor retry consuming maxPages preserves forward nextCursor, distinguishes phase completion, and discovers post-cursor orders on follow-up request', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const trip1 = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'failed', lastAttemptedAt: null, failedCount: 2, failedOrderIds: [] },
    };
    const trip2 = {
      _id: ids.tripB,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null, failedCount: 0, failedOrderIds: [] },
    };

    const o1 = makeOrder(1, {
      _id: '65f500000000000000007301',
      tripId: ids.tripA,
      status: 'pending',
      cancellationSync: { state: 'retry_pending', failedAttempts: 1 },
    });
    const o2 = makeOrder(2, {
      _id: '65f500000000000000007302',
      tripId: ids.tripA,
      status: 'accepted',
      cancellationSync: { state: 'retry_pending', failedAttempts: 1 },
    });
    const o3 = makeOrder(3, {
      _id: '65f500000000000000007303',
      tripId: ids.tripB,
      status: 'pending',
      cancellationSync: { state: 'none', failedAttempts: 0 },
    });
    const o4 = makeOrder(4, {
      _id: '65f500000000000000007304',
      tripId: ids.tripB,
      status: 'preparing',
      cancellationSync: { state: 'none', failedAttempts: 0 },
    });
    trip1.foodOrderSync.failedOrderIds = [o1._id, o2._id];
    const allOrders = [o1, o2, o3, o4];

    const filterFn = (filter = {}) =>
      allOrders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter['cancellationSync.state'] && o.cancellationSync?.state !== filter['cancellationSync.state']) {
          return false;
        }
        if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$lte && !(String(o._id) <= String(filter._id.$lte))) return false;
        if (filter._id?.$in && !filter._id.$in.map(String).includes(String(o._id))) return false;
        return true;
      });

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = filterFn(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => filterFn(filter).length),
      t.mock.method(Booking, 'find', () => queryVal([])),
      t.mock.method(Trip, 'find', (filter = {}) => {
        const wanted = filter._id?.$in ? new Set(filter._id.$in.map(String)) : null;
        return queryVal([trip1, trip2].filter((tr) => !wanted || wanted.has(String(tr._id))));
      }),
      t.mock.method(FoodOrder, 'findById', async (id) => allOrders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        ord.status = update.$set.status;
        ord.cancellationSource = update.$set.cancellationSource;
        ord.cancellationSync = { state: update.$set['cancellationSync.state'] };
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (filter, u) => {
        const target = [trip1, trip2].find((tr) => String(tr._id) === String(filter._id));
        if (!target) return { matchedCount: 0, modifiedCount: 0 };
        target.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // 1. Pre-cursor retry consumes maxPages: 1 via HTTP endpoint
    const req1Res = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({
        afterOrderId: o2._id,
        retryBeforeCursor: true,
        batchSize: 10,
        maxPages: 1,
      }),
    });
    const r1 = (await req1Res.json()).data.reconciliation;
    assert.equal(req1Res.status, 200);
    assert.equal(r1.pagesExecuted, 1);
    assert.equal(r1.retryPagesExecuted, 1);
    assert.equal(r1.forwardPagesExecuted, 0);
    assert.equal(r1.retryPhaseCompleted, true);
    assert.equal(r1.forwardPhaseCompleted, false);
    assert.equal(r1.hasMoreToScan, true);
    assert.equal(r1.hasMore, true);
    assert.equal(r1.nextCursor, o2._id);
    assert.equal(r1.pageBudgetExhausted, true);
    assert.equal(r1.budgetExhausted, true);
    assert.equal(r1.continuationRequired, true);
    assert.equal(r1.incomplete, true);
    assert.deepEqual(r1.continuationActions, ['continue_forward']);
    assert.equal(o1.status, 'cancelled');
    assert.equal(o2.status, 'cancelled');
    assert.equal(o3.status, 'pending');
    assert.equal(o4.status, 'preparing');
    assert.equal(trip1.foodOrderSync.status, 'completed');
    assert.equal(trip2.foodOrderSync.status, 'none');

    // 2. Follow continuation nextCursor to discover and cancel Trip 2 active orders
    const req2Res = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({
        afterOrderId: r1.nextCursor,
        batchSize: 10,
        maxPages: 5,
      }),
    });
    const r2 = (await req2Res.json()).data.reconciliation;
    assert.equal(req2Res.status, 200);
    assert.equal(r2.forwardPagesExecuted, 1);
    assert.equal(r2.cancelledCount, 2);
    assert.equal(r2.hasMoreToScan, false);
    assert.equal(r2.nextCursor, null);
    assert.equal(r2.retryPhaseCompleted, true);
    assert.equal(r2.forwardPhaseCompleted, true);
    assert.equal(r2.continuationRequired, false);
    assert.equal(r2.incomplete, false);
    assert.deepEqual(r2.continuationActions, []);
    assert.equal(trip2.foodOrderSync.status, 'completed');
    assert.ok(allOrders.every((o) => o.status === 'cancelled'));
  });

  it('32. Truncated Source B summary discovered on retry loop iteration 2+ forces restart_from_start and recovers IDs 51..65 for global & operator scopes', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const partnerB = '65f500000000000000000063';
    const buildFixture = () => {
      const t1 = {
        _id: ids.tripA,
        status: 'cancelled',
        foodOrderSync: { status: 'failed', lastAttemptedAt: new Date(), failedCount: 5, failedOrderIds: [] },
      };
      const t1Orders = Array.from({ length: 5 }, (_, i) =>
        makeOrder(i + 1, {
          _id: `65f50000000000000000740${i}`,
          tripId: ids.tripA,
          partnerId: ids.partnerA,
          status: 'pending',
          cancellationSync: { state: 'retry_pending', failedAttempts: 1 },
        })
      );
      t1.foodOrderSync.failedOrderIds = t1Orders.map((o) => o._id);

      const t2First50 = Array.from({ length: 50 }, (_, i) =>
        makeOrder(i + 10, {
          _id: `65f5000000000000000075${String(i).padStart(2, '0')}`,
          tripId: ids.tripB,
          partnerId: i % 2 === 0 ? ids.partnerA : partnerB,
          status: 'cancelled',
          cancellationSync: { state: 'cancelled', failedAttempts: 0 },
        })
      );
      const t2Last15 = Array.from({ length: 15 }, (_, i) =>
        makeOrder(i + 60, {
          _id: `65f5000000000000000075${String(50 + i).padStart(2, '0')}`,
          tripId: ids.tripB,
          partnerId: i < 8 ? ids.partnerA : i < 12 ? partnerB : ids.partnerPlatform,
          status: 'pending',
          cancellationSync: { state: 'none', failedAttempts: 0 },
        })
      );
      const t2 = {
        _id: ids.tripB,
        status: 'cancelled',
        foodOrderSync: {
          status: 'failed',
          lastAttemptedAt: new Date(),
          failedCount: 65,
          failedOrderIds: t2First50.map((o) => o._id),
        },
      };
      return { t1, t2, t1Orders, t2Last15, allOrders: [...t1Orders, ...t2First50, ...t2Last15] };
    };

    let state = buildFixture();
    let tripUpdates = 0;

    const filterFn = (filter = {}) =>
      state.allOrders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter['cancellationSync.state'] && o.cancellationSync?.state !== filter['cancellationSync.state']) {
          return false;
        }
        if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$lte && !(String(o._id) <= String(filter._id.$lte))) return false;
        if (filter._id?.$in && !filter._id.$in.map(String).includes(String(o._id))) return false;
        if (filter.partnerId?.$in) {
          const allowed = new Set(filter.partnerId.$in.map(String));
          if (!allowed.has(String(o.partnerId))) return false;
        }
        return true;
      });

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = filterFn(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => filterFn(filter).length),
      t.mock.method(Booking, 'find', () => queryVal([])),
      t.mock.method(Trip, 'find', (filter = {}) => {
        const wanted = filter._id?.$in ? new Set(filter._id.$in.map(String)) : null;
        return queryVal([state.t1, state.t2].filter((tr) => !wanted || wanted.has(String(tr._id))));
      }),
      t.mock.method(FoodOrder, 'findById', async (id) => state.allOrders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = state.allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        ord.status = update.$set.status;
        ord.cancellationSource = update.$set.cancellationSource;
        ord.cancellationSync = { state: update.$set['cancellationSync.state'] };
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (filter, u) => {
        tripUpdates += 1;
        const target = [state.t1, state.t2].find((tr) => String(tr._id) === String(filter._id));
        if (!target) return { matchedCount: 0, modifiedCount: 0 };
        target.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // 1. Global sweep: Iteration 1 fills batchSize (5) from T1 Source A; Iteration 2 detects T2 truncation (65 vs 50)
    const cursorEnd = state.t2Last15[14]._id;
    const globalTrunc = await orchestrateCancelledParentReconciliation({
      afterOrderId: cursorEnd,
      retryBeforeCursor: true,
      batchSize: 5,
      maxPages: 5,
    });
    assert.equal(globalTrunc.cancelledCount, 5);
    assert.equal(globalTrunc.orderRetryPersistenceFailed, true);
    assert.equal(globalTrunc.retryFromStartRequired, true);
    assert.equal(globalTrunc.retryBeforeCursor, false);
    assert.equal(globalTrunc.retryPhaseCompleted, false);
    assert.equal(globalTrunc.continuationRequired, true);
    assert.equal(globalTrunc.incomplete, true);
    assert.ok(globalTrunc.continuationActions.includes('restart_from_start'));
    assert.ok(state.t2Last15.every((o) => o.status === 'pending'));

    // 2. Follow restart_from_start -> recovers all 15 unindexed orders (51..65)
    const globalRestart = await orchestrateCancelledParentReconciliation({
      afterOrderId: null,
      batchSize: 10,
      maxPages: 5,
    });
    assert.equal(globalRestart.cancelledCount, 15);
    assert.equal(globalRestart.orderRetryPersistenceFailed, false);
    assert.equal(globalRestart.continuationRequired, false);
    assert.equal(state.t2.foodOrderSync.status, 'completed');
    assert.ok(state.allOrders.every((o) => o.status === 'cancelled'));

    // 3. Operator-scoped variant: keeps foreign partnerB & platform orders isolated across both requests
    state = buildFixture();
    tripUpdates = 0;
    const opTrunc = await orchestrateCancelledParentReconciliation({
      partnerIds: [ids.partnerA],
      afterOrderId: cursorEnd,
      retryBeforeCursor: true,
      batchSize: 5,
      maxPages: 5,
    });
    assert.equal(opTrunc.partnerScoped, true);
    assert.equal(opTrunc.orderRetryPersistenceFailed, true);
    assert.equal(opTrunc.retryFromStartRequired, true);
    assert.deepEqual(opTrunc.failedOrderIds, []); // zero foreign IDs leaked
    assert.ok(opTrunc.continuationActions.includes('restart_from_start'));
    assert.equal(tripUpdates, 0);

    const opRestart = await orchestrateCancelledParentReconciliation({
      partnerIds: [ids.partnerA],
      afterOrderId: null,
      batchSize: 10,
      maxPages: 5,
    });
    assert.equal(opRestart.cancelledCount, 8); // only Operator A's 8 pending orders on T2
    assert.equal(tripUpdates, 0);
    assert.ok(state.t2Last15.slice(0, 8).every((o) => o.status === 'cancelled'));
    assert.ok(state.t2Last15.slice(8).every((o) => o.status === 'pending'));
  });

  it('33. Empty forward batch timing out before pre-cursor retry discovery never reports completion and recovers on restart', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const tripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'failed', lastAttemptedAt: null, failedCount: 1, failedOrderIds: [] },
    };
    const o1 = makeOrder(1, {
      _id: '65f500000000000000007601',
      tripId: ids.tripA,
      status: 'pending',
      cancellationSync: { state: 'retry_pending', failedAttempts: 1 },
    });
    const incomingCursor = '65f500000000000000007650';
    tripDoc.foodOrderSync.failedOrderIds = [o1._id];

    let virtualNow = 500;
    let expireAfterForwardFind = true;

    const filterFn = (filter = {}) => {
      const list = [o1].filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter['cancellationSync.state'] && o.cancellationSync?.state !== filter['cancellationSync.state']) {
          return false;
        }
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$lte && !(String(o._id) <= String(filter._id.$lte))) return false;
        return true;
      });
      if (expireAfterForwardFind && filter._id?.$gt) {
        virtualNow = 1200; // exceed deadlineMs=1000 right as empty forward batch returns
      }
      return list;
    };

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = filterFn(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => filterFn(filter).length),
      t.mock.method(Booking, 'find', () => queryVal([])),
      t.mock.method(Trip, 'find', () => queryVal([tripDoc])),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        if (String(o1._id) !== String(filter._id) || o1.status !== filter.status) return null;
        o1.status = update.$set.status;
        o1.cancellationSync = { state: update.$set['cancellationSync.state'] };
        return o1;
      }),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        tripDoc.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    const directTimeout = await reconcileActiveFoodOrdersForCancelledParents({
      afterOrderId: incomingCursor,
      batchSize: 10,
      deadlineMs: 1000,
      nowFn: () => virtualNow,
    });
    assert.equal(directTimeout.timeBudgetExhausted, true);
    assert.equal(directTimeout.incomplete, true);
    assert.equal(directTimeout.retryFromStartRequired, true);
    assert.equal(directTimeout.hasMoreToScan, false);
    assert.equal(directTimeout.hasMore, false);
    assert.equal(directTimeout.nextCursor, null);
    assert.equal(directTimeout.retryBeforeCursor, false);

    // Subsequent restart request from start with fresh clock recovers o1 cleanly
    expireAfterForwardFind = false;
    virtualNow = 500;
    const restartRes = await orchestrateCancelledParentReconciliation({
      afterOrderId: null,
      batchSize: 10,
      maxPages: 5,
      maxDurationMs: 5000,
      nowFn: () => ++virtualNow,
    });
    assert.equal(restartRes.cancelledCount, 1);
    assert.equal(restartRes.continuationRequired, false);
    assert.equal(restartRes.forwardPhaseCompleted, true);
    assert.equal(o1.status, 'cancelled');
    assert.equal(tripDoc.foodOrderSync.status, 'completed');
  });

  it('34. Global sweep with <=50 failures requires restart_from_start when both order-level retry persistence and parent summary are unavailable, and recovers when persistence returns', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const tripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null, failedCount: 0, failedOrderIds: [] },
    };
    const o1 = makeOrder(1, {
      _id: '65f500000000000000007701',
      tripId: ids.tripA,
      status: 'pending',
      cancellationSync: { state: 'none', failedAttempts: 0 },
    });
    const o2 = makeOrder(2, {
      _id: '65f500000000000000007702',
      tripId: ids.tripA,
      status: 'accepted',
      cancellationSync: { state: 'none', failedAttempts: 0 },
    });
    const allOrders = [o1, o2];
    let failFirst = true;
    let parentWriteAvailable = false;

    const filterFn = (filter = {}) =>
      allOrders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        return true;
      });

    // Leave FoodOrder.updateOne UNMOCKED (readyState === 0 -> persistence not attempted: { attempted: false, persisted: false })
    // while Trip.updateOne rejects (parent summary unavailable -> durableTrackingSaved: false)
    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = filterFn(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => filterFn(filter).length),
      t.mock.method(Booking, 'find', () => queryVal([])),
      t.mock.method(Trip, 'find', () => queryVal([tripDoc])),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        if (failFirst && String(ord._id) === String(o1._id)) {
          throw new Error('Order write timeout during DB disconnect');
        }
        ord.status = update.$set.status;
        ord.cancellationSource = update.$set.cancellationSource;
        ord.cancellationSync = { state: update.$set['cancellationSync.state'] };
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        if (!parentWriteAvailable) {
          throw new Error('Parent summary write unavailable during DB disconnect');
        }
        tripDoc.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // 1. Mid-sweep (batchSize: 1): only 1 failure (<= 50), neither Source A nor Source B persisted -> must enforce restart_from_start ONLY!
    const midSweep = await orchestrateCancelledParentReconciliation({
      batchSize: 1,
      maxPages: 1,
      afterOrderId: null,
    });
    assert.equal(midSweep.failedCount, 1);
    assert.equal(midSweep.orderRetryPersistenceFailed, true);
    assert.equal(midSweep.retryFromStartRequired, true);
    assert.equal(midSweep.retryBeforeCursor, false);
    assert.equal(midSweep.retryBeforeCursorCursor, null);
    assert.equal(midSweep.hasMoreToScan, false);
    assert.equal(midSweep.hasMore, false);
    assert.equal(midSweep.nextCursor, null);
    assert.equal(midSweep.diagnosticHasMoreToScan, true);
    assert.equal(midSweep.diagnosticNextCursor, o1._id);
    assert.equal(midSweep.incomplete, true);
    assert.equal(midSweep.continuationRequired, true);
    assert.equal(midSweep.results[0].durableTrackingSaved, false);
    assert.deepEqual(midSweep.continuationActions, ['restart_from_start']);
    assert.equal(tripDoc.foodOrderSync.status, 'none');

    // 2. Database persistence recovers -> caller follows restart_from_start and cancels both orders cleanly
    failFirst = false;
    parentWriteAvailable = true;
    const recovered = await orchestrateCancelledParentReconciliation({
      batchSize: 10,
      maxPages: 5,
      afterOrderId: null,
    });
    assert.equal(recovered.cancelledCount, 2);
    assert.equal(recovered.orderRetryPersistenceFailed, false);
    assert.equal(recovered.continuationRequired, false);
    assert.equal(recovered.incomplete, false);
    assert.deepEqual(recovered.continuationActions, []);
    assert.equal(tripDoc.foodOrderSync.status, 'completed');
    assert.ok(allOrders.every((o) => o.status === 'cancelled'));
  });

  it('35. Partial durable coverage matrix (65/65, 51/65, 51/100, 100/200, 0/65 with terminal IDs, and unrelated retry_pending) rejects bounded sample falsification and preserves failedCount', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const runPartialCoverageCase = async ({
      label,
      totalFailures,
      trackedCount,
      storedIdsCancelled = false,
      batchSize = 100,
    }) => {
      const tripDoc = {
        _id: ids.tripA,
        status: 'cancelled',
        foodOrderSync: { status: 'failed', lastAttemptedAt: new Date(), failedCount: totalFailures, failedOrderIds: [] },
      };
      const orders = Array.from({ length: totalFailures }, (_, i) => {
        const isTracked = storedIdsCancelled ? false : i < trackedCount;
        const isTerminalStored = storedIdsCancelled && i < 50;
        return makeOrder(i + 1, {
          _id: `65f5000000000000000080${String(i).padStart(3, '0')}`,
          tripId: ids.tripA,
          status: isTerminalStored ? 'cancelled' : 'pending',
          cancellationSync: {
            state: isTerminalStored ? 'cancelled' : isTracked ? 'retry_pending' : 'none',
            failedAttempts: 1,
          },
        });
      });
      tripDoc.foodOrderSync.failedOrderIds = orders.slice(0, 50).map((o) => o._id);

      // Unrelated retry_pending orders on another cancelled trip & past cursor on same trip
      const unrelatedAfterCursor = makeOrder(901, {
        _id: '65f500000000000000008998',
        tripId: ids.tripA,
        status: 'pending',
        cancellationSync: { state: 'retry_pending', failedAttempts: 1 },
      });
      const unrelatedTripOrder = makeOrder(902, {
        _id: '65f500000000000000008999',
        tripId: ids.tripB,
        status: 'pending',
        cancellationSync: { state: 'retry_pending', failedAttempts: 1 },
      });
      const tripBDoc = {
        _id: ids.tripB,
        status: 'cancelled',
        foodOrderSync: { status: 'failed', lastAttemptedAt: new Date(), failedCount: 1, failedOrderIds: [unrelatedTripOrder._id] },
      };
      const allOrders = [...orders, unrelatedAfterCursor, unrelatedTripOrder];
      const boundaryCursor = orders[orders.length - 1]._id;

      const filterFn = (filter = {}) =>
        allOrders.filter((o) => {
          if (typeof filter.status === 'string' && o.status !== filter.status) return false;
          if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
          if (filter['cancellationSync.state'] && o.cancellationSync?.state !== filter['cancellationSync.state']) {
            return false;
          }
          if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
          if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
          if (filter._id?.$lte && !(String(o._id) <= String(filter._id.$lte))) return false;
          if (filter._id?.$in && !filter._id.$in.map(String).includes(String(o._id))) return false;
          return true;
        });

      const localMocks = [
        t.mock.method(FoodOrder, 'find', (filter = {}) => {
          const list = filterFn(filter);
          let lim = list.length;
          const p = Promise.resolve().then(() => list.slice(0, lim));
          p.sort = () => p;
          p.limit = (n) => {
            lim = n;
            return p;
          };
          return p;
        }),
        t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => filterFn(filter).length),
        t.mock.method(Booking, 'find', () => queryVal([])),
        t.mock.method(Trip, 'find', (filter = {}) => {
          const wanted = filter._id?.$in ? new Set(filter._id.$in.map(String)) : null;
          return queryVal([tripDoc, tripBDoc].filter((tr) => !wanted || wanted.has(String(tr._id))));
        }),
        t.mock.method(FoodOrder, 'findById', async (id) => allOrders.find((o) => String(o._id) === String(id)) || null),
        t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
          const ord = allOrders.find((o) => String(o._id) === String(filter._id));
          if (!ord || ord.status !== filter.status) return null;
          ord.status = update.$set.status;
          ord.cancellationSource = update.$set.cancellationSource;
          ord.cancellationSync = { state: update.$set['cancellationSync.state'] };
          return ord;
        }),
        t.mock.method(Trip, 'updateOne', async (filter, u) => {
          const target = [tripDoc, tripBDoc].find((tr) => String(tr._id) === String(filter._id));
          if (!target) return { matchedCount: 0, modifiedCount: 0 };
          target.foodOrderSync = u.$set.foodOrderSync;
          return { matchedCount: 1, modifiedCount: 1 };
        }),
      ];

      try {
        // 1. Inspection without executing retryBeforeCursor
        const probe = await reconcileActiveFoodOrdersForCancelledParents({
          tripId: ids.tripA,
          afterOrderId: boundaryCursor,
          batchSize: 50,
        });
        if (trackedCount === totalFailures && !storedIdsCancelled) {
          assert.equal(probe.orderRetryPersistenceFailed, false, `${label}: full coverage must not flag truncation`);
          assert.equal(probe.retryBeforeCursor, true, `${label}: full coverage allows retry_before_cursor`);
        } else {
          assert.equal(probe.orderRetryPersistenceFailed, true, `${label}: partial coverage must flag persistence failure`);
          assert.equal(probe.retryBeforeCursor, false, `${label}: partial coverage disables retry_before_cursor`);
          assert.deepEqual(probe.continuationActions, ['restart_from_start'], `${label}: must require restart_from_start`);
        }

        // 2. Caller attempts retryBeforeCursor across partial batches
        const r1 = await orchestrateCancelledParentReconciliation({
          tripId: ids.tripA,
          afterOrderId: boundaryCursor,
          retryBeforeCursor: true,
          batchSize,
          maxPages: 1,
        });

        if (trackedCount === totalFailures && !storedIdsCancelled) {
          assert.equal(r1.orderRetryPersistenceFailed, false, `${label}: full retry succeeds cleanly`);
          assert.equal(r1.retryBeforeCursor, false);
          assert.equal(r1.retryFromStartRequired, false);
          assert.equal(r1.retryPhaseCompleted, true);
          assert.equal(r1.forwardPhaseCompleted, false);
          assert.deepEqual(r1.continuationActions, ['continue_forward']);
          assert.equal(tripDoc.foodOrderSync.status, 'completed');

          const r1Done = await orchestrateCancelledParentReconciliation({
            tripId: ids.tripA,
            afterOrderId: r1.nextCursor,
            batchSize,
            maxPages: 1,
          });
          assert.equal(r1Done.orderRetryPersistenceFailed, false);
          assert.equal(r1Done.continuationRequired, false);
          assert.equal(r1Done.forwardPhaseCompleted, true);
          assert.deepEqual(r1Done.continuationActions, []);
          assert.equal(tripDoc.foodOrderSync.status, 'completed');
        } else {
          assert.equal(r1.orderRetryPersistenceFailed, true, `${label}: batch 1 must keep truncation signal`);
          assert.equal(r1.retryFromStartRequired, true, `${label}: retryFromStartRequired must be true`);
          assert.equal(r1.retryBeforeCursor, false);
          assert.equal(r1.retryBeforeCursorCursor, null);
          assert.equal(r1.retryPhaseCompleted, false, `${label}: cannot claim retry phase completed`);
          assert.deepEqual(r1.continuationActions, ['restart_from_start']);
          const expectedUntracked = storedIdsCancelled ? totalFailures - 50 : totalFailures - trackedCount;
          assert.ok(tripDoc.foodOrderSync.failedCount >= expectedUntracked, `${label}: failedCount must not drop below untracked failures`);

          // Separate request even if forcing retryBeforeCursor again still refuses false completion
          if (trackedCount > batchSize) {
            const r2 = await orchestrateCancelledParentReconciliation({
              tripId: ids.tripA,
              afterOrderId: boundaryCursor,
              retryBeforeCursor: true,
              batchSize,
              maxPages: 1,
            });
            assert.equal(r2.orderRetryPersistenceFailed, true, `${label}: batch 2 still preserves truncation`);
            assert.equal(r2.retryFromStartRequired, true);
            assert.deepEqual(r2.continuationActions, ['restart_from_start']);
            assert.equal(tripDoc.foodOrderSync.failedCount, expectedUntracked);
          }

          // Following restart_from_start recovers every remaining eligible order cleanly
          let finalRes;
          let cursor = null;
          for (let i = 0; i < 6; i += 1) {
            finalRes = await orchestrateCancelledParentReconciliation({
              tripId: ids.tripA,
              afterOrderId: cursor,
              batchSize: 60,
              maxPages: 5,
            });
            if (!finalRes.continuationRequired) break;
            cursor = finalRes.nextCursor;
          }
          assert.equal(finalRes.continuationRequired, false, `${label}: restart must finish cleanly`);
          assert.equal(finalRes.orderRetryPersistenceFailed, false);
          assert.equal(tripDoc.foodOrderSync.status, 'completed');
          assert.ok(orders.every((o) => o.status === 'cancelled'), `${label}: all orders recovered`);
          assert.equal(unrelatedAfterCursor.status, 'cancelled');
        }
        assert.equal(unrelatedTripOrder.status, 'pending'); // tripB untouched by tripId-scoped run
      } finally {
        for (const m of localMocks) m.mock.restore();
      }
    };

    await runPartialCoverageCase({ label: '65/65 full', totalFailures: 65, trackedCount: 65, batchSize: 100 });
    await runPartialCoverageCase({ label: '51/65 partial', totalFailures: 65, trackedCount: 51, batchSize: 100 });
    await runPartialCoverageCase({ label: '51/100 partial', totalFailures: 100, trackedCount: 51, batchSize: 100 });
    await runPartialCoverageCase({ label: '100/200 partial', totalFailures: 200, trackedCount: 100, batchSize: 60 });
    await runPartialCoverageCase({ label: '0/65 stored terminal', totalFailures: 65, trackedCount: 0, storedIdsCancelled: true, batchSize: 100 });
  });

  it('36. HTTP mandatory restart precedence: distinct cancelled trips T0 (O1 unpersisted fail) and T1 (O2 > O1) never advertise continue_forward and recover via restart_from_start', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const t0 = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null, failedCount: 0, failedOrderIds: [] },
    };
    const t1 = {
      _id: ids.tripB,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null, failedCount: 0, failedOrderIds: [] },
    };
    const o1 = makeOrder(1, {
      _id: '65f500000000000000008101',
      tripId: ids.tripA,
      status: 'pending',
      cancellationSync: { state: 'none', failedAttempts: 0 },
    });
    const o2 = makeOrder(2, {
      _id: '65f500000000000000008102',
      tripId: ids.tripB,
      status: 'pending',
      cancellationSync: { state: 'none', failedAttempts: 0 },
    });
    const allOrders = [o1, o2];
    let failO1 = true;
    let summaryPersistenceAvailable = false;

    const filterFn = (filter = {}) =>
      allOrders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$lte && !(String(o._id) <= String(filter._id.$lte))) return false;
        return true;
      });

    // Order retry persistence fails explicitly (updateOne throws) AND parent summary write rejects
    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = filterFn(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => filterFn(filter).length),
      t.mock.method(Booking, 'find', () => queryVal([])),
      t.mock.method(Trip, 'find', (filter = {}) => {
        const wanted = filter._id?.$in ? new Set(filter._id.$in.map(String)) : null;
        return queryVal([t0, t1].filter((tr) => !wanted || wanted.has(String(tr._id))));
      }),
      t.mock.method(FoodOrder, 'updateOne', async () => {
        if (!summaryPersistenceAvailable) throw new Error('Order retry persistence down');
        return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
      }),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        if (failO1 && String(ord._id) === String(o1._id)) {
          throw new Error('Transient cancellation error on O1');
        }
        ord.status = update.$set.status;
        ord.cancellationSource = update.$set.cancellationSource;
        ord.cancellationSync = { state: update.$set['cancellationSync.state'] };
        return ord;
      }),
      t.mock.method(Trip, 'updateOne', async (filter, u) => {
        if (!summaryPersistenceAvailable) throw new Error('Parent summary write down');
        const target = [t0, t1].find((tr) => String(tr._id) === String(filter._id));
        if (!target) return { matchedCount: 0, modifiedCount: 0 };
        target.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    // Request 1: batchSize 1, maxPages 1 -> fails O1 with no durable persistence
    const req1Res = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({ batchSize: 1, maxPages: 1 }),
    });
    const r1 = (await req1Res.json()).data.reconciliation;
    assert.equal(req1Res.status, 200);
    assert.equal(r1.retryFromStartRequired, true);
    assert.equal(r1.continuationRequired, true);
    assert.equal(r1.incomplete, true);
    assert.equal(r1.retryBeforeCursor, false);
    assert.equal(r1.retryBeforeCursorCursor, null);
    assert.equal(r1.hasMoreToScan, false);
    assert.equal(r1.hasMore, false);
    assert.equal(r1.nextCursor, null);
    assert.equal(r1.diagnosticHasMoreToScan, true);
    assert.equal(r1.diagnosticNextCursor, o1._id);
    assert.deepEqual(r1.continuationActions, ['restart_from_start']);

    // Request 2: follow advertised action (afterOrderId: null) -> recovers O1 & O2 cleanly
    failO1 = false;
    summaryPersistenceAvailable = true;
    const req2Res = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.admin)}` },
      body: JSON.stringify({ afterOrderId: null, batchSize: 10, maxPages: 5 }),
    });
    const r2 = (await req2Res.json()).data.reconciliation;
    assert.equal(req2Res.status, 200);
    assert.equal(r2.cancelledCount, 2);
    assert.equal(r2.continuationRequired, false);
    assert.equal(r2.incomplete, false);
    assert.deepEqual(r2.continuationActions, []);
    assert.equal(o1.status, 'cancelled');
    assert.equal(o2.status, 'cancelled');
    assert.equal(t0.foodOrderSync.status, 'completed');
    assert.equal(t1.foodOrderSync.status, 'completed');
  });

  it('37. Overlapping Booking and Trip cancellation failures converge both summaries cleanly without double counting or duplicate audits', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const o1 = makeOrder(1, {
      _id: '65f500000000000000008201',
      bookingId: ids.bookingA,
      tripId: ids.tripA,
      status: 'pending',
      cancellationSync: { state: 'none', failedAttempts: 0 },
    });
    const o2 = makeOrder(2, {
      _id: '65f500000000000000008202',
      bookingId: ids.bookingA,
      tripId: ids.tripA,
      status: 'preparing',
      cancellationSync: { state: 'none', failedAttempts: 0 },
    });
    const bookingDoc = {
      _id: ids.bookingA,
      bookingStatus: 'cancelled',
      cancellation: { isCancelled: true, cancellationReason: 'Overlap cancel' },
      foodOrderSync: { status: 'failed', lastAttemptedAt: new Date(), failedCount: 2, failedOrderIds: [o1._id, o2._id] },
    };
    const tripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'failed', lastAttemptedAt: new Date(), failedCount: 2, failedOrderIds: [o1._id, o2._id] },
    };
    const allOrders = [o1, o2];

    const filterFn = (filter = {}) =>
      allOrders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter['cancellationSync.state'] && o.cancellationSync?.state !== filter['cancellationSync.state']) {
          return false;
        }
        if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$lte && !(String(o._id) <= String(filter._id.$lte))) return false;
        if (filter._id?.$in && !filter._id.$in.map(String).includes(String(o._id))) return false;
        return true;
      });

    mocks.push(
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = filterFn(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => filterFn(filter).length),
      t.mock.method(Booking, 'find', () => queryVal([bookingDoc])),
      t.mock.method(Trip, 'find', () => queryVal([tripDoc])),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        ord.status = update.$set.status;
        ord.cancellationSource = update.$set.cancellationSource;
        ord.cancellationSync = { state: update.$set['cancellationSync.state'] };
        ord.statusHistory.push(update.$push.statusHistory);
        return ord;
      }),
      t.mock.method(Booking, 'updateOne', async (_f, u) => {
        bookingDoc.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      }),
      t.mock.method(Trip, 'updateOne', async (_f, u) => {
        tripDoc.foodOrderSync = u.$set.foodOrderSync;
        return { matchedCount: 1, modifiedCount: 1 };
      })
    );

    const res = await orchestrateCancelledParentReconciliation({
      afterOrderId: o2._id,
      retryBeforeCursor: true,
      batchSize: 10,
      maxPages: 5,
    });
    assert.equal(res.cancelledCount, 2); // never double counted as 4
    assert.equal(res.eligibleRemainingCount, 0);
    assert.equal(res.retryBeforeCursor, false);
    assert.equal(res.retryFromStartRequired, false);
    assert.equal(res.continuationRequired, false);
    assert.deepEqual(res.continuationActions, []);
    assert.equal(o1.status, 'cancelled');
    assert.equal(o2.status, 'cancelled');
    assert.equal(o1.cancellationSource, 'booking_cancelled');
    assert.equal(o1.statusHistory.length, 2); // initial pending + 1 cancellation (no duplicate history)
    assert.equal(o2.statusHistory.length, 2);
    assert.equal(audits.filter((a) => a.action === 'FOOD_ORDER_SYNC_CANCEL').length, 2);
    assert.equal(bookingDoc.foodOrderSync.status, 'completed');
    assert.equal(bookingDoc.foodOrderSync.failedCount, 0);
    assert.equal(tripDoc.foodOrderSync.status, 'completed');
    assert.equal(tripDoc.foodOrderSync.failedCount, 0);
  });

  it('38. Cross-tenant Source B truncation and 55 failed foreign Bookings never trigger unnecessary operator restarts or tail starvation', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const partnerB = '65f500000000000000000063';
    const opBFailed55Bookings = Array.from({ length: 55 }, (_, i) => ({
      _id: `65f5000000000000000083${String(i).padStart(2, '0')}`,
      bookingStatus: 'cancelled',
      cancellation: { isCancelled: true },
      foodOrderSync: { status: 'failed', failedCount: 2, failedOrderIds: [`65f5000000000000000084${String(i).padStart(2, '0')}`] },
    }));
    const opBTruncatedTrip = {
      _id: ids.tripB,
      status: 'cancelled',
      foodOrderSync: { status: 'failed', failedCount: 65, failedOrderIds: [`65f500000000000000008500`] },
    };
    const cancelledOpATrip = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'none', failedCount: 0, failedOrderIds: [] },
    };
    const scheduledOpATrip = {
      _id: '65f500000000000000000038',
      status: 'scheduled',
      foodOrderSync: { status: 'none', failedCount: 0, failedOrderIds: [] },
    };

    const opAHeadPersistent = makeOrder(1, {
      _id: '65f500000000000000008600',
      tripId: ids.tripA,
      partnerId: ids.partnerA,
      status: 'pending',
      cancellationSync: { state: 'none', failedAttempts: 0 },
    });
    const opAScheduledActive = makeOrder(2, {
      _id: '65f500000000000000008601',
      tripId: scheduledOpATrip._id,
      partnerId: ids.partnerA,
      status: 'pending',
      cancellationSync: { state: 'none', failedAttempts: 0 },
    });
    const opARecoverableTail = Array.from({ length: 4 }, (_, i) =>
      makeOrder(i + 3, {
        _id: `65f50000000000000000860${i + 2}`,
        tripId: ids.tripA,
        partnerId: ids.partnerA,
        status: 'accepted',
        cancellationSync: { state: 'none', failedAttempts: 0 },
      })
    );
    const allOrders = [opAHeadPersistent, opAScheduledActive, ...opARecoverableTail];
    let opBReadsOrMutations = 0;

    const filterFn = (filter = {}) =>
      allOrders.filter((o) => {
        if (typeof filter.status === 'string' && o.status !== filter.status) return false;
        if (filter.status?.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter['cancellationSync.state'] && o.cancellationSync?.state !== filter['cancellationSync.state']) {
          return false;
        }
        if (filter.bookingId && String(o.bookingId) !== String(filter.bookingId)) return false;
        if (filter.tripId && String(o.tripId) !== String(filter.tripId)) return false;
        if (filter._id?.$gt && !(String(o._id) > String(filter._id.$gt))) return false;
        if (filter._id?.$lte && !(String(o._id) <= String(filter._id.$lte))) return false;
        if (filter._id?.$in && !filter._id.$in.map(String).includes(String(o._id))) return false;
        if (filter.partnerId?.$in) {
          const allowed = new Set(filter.partnerId.$in.map(String));
          if (!allowed.has(String(o.partnerId))) return false;
          if (allowed.has(partnerB)) opBReadsOrMutations += 1;
        }
        return true;
      });

    mocks.push(
      t.mock.method(FoodPartner, 'find', () => queryVal([{ _id: ids.partnerA, operatorId: ids.opCompanyA }])),
      t.mock.method(FoodOrder, 'find', (filter = {}) => {
        const list = filterFn(filter);
        let lim = list.length;
        const p = Promise.resolve().then(() => list.slice(0, lim));
        p.sort = () => p;
        p.limit = (n) => {
          lim = n;
          return p;
        };
        return p;
      }),
      t.mock.method(FoodOrder, 'countDocuments', async (filter = {}) => filterFn(filter).length),
      t.mock.method(Booking, 'find', (filter = {}) => {
        if (filter._id?.$in) return queryVal([]);
        return queryVal(opBFailed55Bookings.slice(0, 50));
      }),
      t.mock.method(Trip, 'find', (filter = {}) => {
        const allTrips = [cancelledOpATrip, scheduledOpATrip, opBTruncatedTrip];
        if (filter._id?.$in) {
          const wanted = new Set(filter._id.$in.map(String));
          return queryVal(
            allTrips.filter(
              (tr) => wanted.has(String(tr._id)) && (!filter.status || tr.status === filter.status)
            )
          );
        }
        return queryVal(allTrips.filter((tr) => !filter.status || tr.status === filter.status));
      }),
      t.mock.method(FoodOrder, 'findById', async (id) => allOrders.find((o) => String(o._id) === String(id)) || null),
      t.mock.method(FoodOrder, 'updateOne', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || !['pending', 'accepted', 'preparing', 'ready_for_pickup'].includes(ord.status)) {
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        }
        ord.cancellationSync = {
          state: update.$set['cancellationSync.state'],
          scopeType: update.$set['cancellationSync.scopeType'],
          sourceRefId: update.$set['cancellationSync.sourceRefId'],
          lastAttemptedAt: update.$set['cancellationSync.lastAttemptedAt'],
          lastError: update.$set['cancellationSync.lastError'],
          failedAttempts: (ord.cancellationSync?.failedAttempts || 0) + 1,
        };
        return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
      }),
      t.mock.method(FoodOrder, 'findOneAndUpdate', async (filter, update) => {
        const ord = allOrders.find((o) => String(o._id) === String(filter._id));
        if (!ord || ord.status !== filter.status) return null;
        if (String(ord._id) === String(opAHeadPersistent._id)) {
          throw new Error('Persistent outage on opA head order');
        }
        ord.status = update.$set.status;
        ord.cancellationSource = update.$set.cancellationSource;
        ord.cancellationSync = { state: update.$set['cancellationSync.state'] };
        return ord;
      })
    );

    // Operator A pages with batchSize: 2, maxPages: 1 despite OpB having 55 failed Bookings + truncated Trip
    let cursor = null;
    for (let step = 0; step < 3; step += 1) {
      const httpRes = await fetch(`${baseUrl}/api/food/orders/reconcile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(ids.opUserA)}` },
        body: JSON.stringify({ batchSize: 2, maxPages: 1, afterOrderId: cursor }),
      });
      const rec = (await httpRes.json()).data.reconciliation;
      assert.equal(httpRes.status, 200);
      assert.equal(rec.orderRetryPersistenceFailed, false);
      assert.ok(!rec.failedOrderIds.some((id) => id.startsWith('65f5000000000000000084') || id.startsWith('65f5000000000000000085')));
      if (step < 2) {
        assert.equal(rec.hasMoreToScan, true);
        cursor = rec.nextCursor;
      }
    }
    assert.equal(opBReadsOrMutations, 0);
    assert.equal(opAScheduledActive.status, 'pending'); // non-cancelled scheduled trip untouched
    assert.ok(opARecoverableTail.every((o) => o.status === 'cancelled')); // tail orders recovered without starvation
  });

  it('39. Persistence & concurrency edge cases: acknowledged:false, matchedCount:0, concurrent pickup, and conditional summary rejection', async (t) => {
    const audits = [];
    stubUsersAndAudit(t, audits);

    const tripDoc = {
      _id: ids.tripA,
      status: 'cancelled',
      foodOrderSync: { status: 'none', lastAttemptedAt: null, failedCount: 0, failedOrderIds: [] },
    };
    const oAckFalse = makeOrder(1, { _id: '65f500000000000000008701', tripId: ids.tripA, status: 'pending' });
    const oConcurrentPickup = makeOrder(2, { _id: '65f500000000000000008702', tripId: ids.tripA, status: 'ready_for_pickup' });
    const oMatchedZero = makeOrder(3, { _id: '65f500000000000000008703', tripId: ids.tripA, status: 'accepted' });

    // 1. Test acknowledged: false from markOrderRetryPending
    mocks.push(
      t.mock.method(FoodOrder, 'findOneAndUpdate', async () => {
        throw new Error('Write failure triggering markOrderRetryPending');
      }),
      t.mock.method(FoodOrder, 'updateOne', async () => ({ acknowledged: false }))
    );
    const ackRes = await cancelSingleOrderAtomically({
      order: oAckFalse,
      scopeType: 'trip_cancelled',
      sourceRefId: ids.tripA,
    });
    assert.equal(ackRes.outcome, 'failed');
    assert.equal(ackRes.retryStateAttempted, true);
    assert.equal(ackRes.retryStatePersisted, false);

    // 2. Test matchedCount === 0 on concurrent status change before markOrderRetryPending
    mocks.push(
      t.mock.method(FoodOrder, 'findOneAndUpdate', async () => null),
      t.mock.method(FoodOrder, 'findById', async (id) =>
        String(id) === String(oConcurrentPickup._id)
          ? { ...oConcurrentPickup, status: 'picked_up' }
          : { ...oMatchedZero, status: 'preparing' }
      ),
      t.mock.method(FoodOrder, 'updateOne', async () => ({ acknowledged: true, matchedCount: 0, modifiedCount: 0 }))
    );
    const pickedUpOutcome = await cancelSingleOrderAtomically({
      order: oConcurrentPickup,
      scopeType: 'trip_cancelled',
      sourceRefId: ids.tripA,
    });
    assert.equal(pickedUpOutcome.outcome, 'already_terminal');

    const conflictMatchedZero = await cancelSingleOrderAtomically({
      order: oMatchedZero,
      scopeType: 'trip_cancelled',
      sourceRefId: ids.tripA,
    });
    assert.equal(conflictMatchedZero.outcome, 'failed');
    assert.equal(conflictMatchedZero.retryStateAttempted, true);
    assert.equal(conflictMatchedZero.retryStatePersisted, false);

    // 3. Conditional parent summary rejection (modifiedCount: 0) marks durableTrackingSaved: false
    mocks.push(
      t.mock.method(Trip, 'updateOne', async () => ({ acknowledged: true, matchedCount: 0, modifiedCount: 0 }))
    );
    const saved = await persistParentSyncSummary({
      scopeType: 'trip_cancelled',
      parentEntityId: tripDoc._id,
      summary: { status: 'failed', failedCount: 1, failedOrderIds: [oMatchedZero._id] },
      previousSyncStatus: 'none',
    });
    assert.equal(saved, false);
  });
});
