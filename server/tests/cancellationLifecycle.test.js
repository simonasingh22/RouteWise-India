const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Cancellation = require('../modules/cancellations/Cancellation.model');
const Booking = require('../modules/bookings/Booking.model');
const Payment = require('../modules/payments/Payment.model');
const Seat = require('../modules/seats/Seat.model');
const Trip = require('../modules/trips/Trip.model');
const FoodOrder = require('../modules/food/FoodOrder.model');
const AuditLog = require('../modules/auditLogs/AuditLog.model');
const { cancelBooking } = require('../modules/cancellations/cancellations.controller');

const stub = (t, object, key, replacement) => {
  const original = object[key];
  object[key] = replacement;
  t.after(() => { object[key] = original; });
};

const queryResult = (value) => ({
  populate() { return this; },
  select() { return this; },
  then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
});

const invoke = (booking) => new Promise((resolve) => {
  cancelBooking(
    { user: { _id: 'customer-1', role: 'customer' }, body: { bookingId: booking._id }, headers: {}, socket: {} },
    {
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ statusCode: this.statusCode, body }); },
    },
    (error) => resolve({ error })
  );
});

const createFixture = () => {
  const departure = new Date(Date.now() + 30 * 60 * 60 * 1000);
  const booking = {
    _id: 'booking-1',
    pnr: 'BUS-20300101-TEST0001',
    userId: 'customer-1',
    paymentId: 'payment-1',
    tripId: {
      _id: 'trip-1',
      departureDate: departure,
      departureTime: `${String(departure.getHours()).padStart(2, '0')}:${String(departure.getMinutes()).padStart(2, '0')}`,
      availableSeats: 8,
      totalSeats: 10,
      seatReleaseCancellationIds: [],
    },
    operatorId: { _id: 'operator-1', cancellationPolicy: { fullRefundHours: 24, partialRefundHours: 12, noRefundHours: 4, cancellationChargePercent: 10 } },
    passengers: [{ seatNumber: 'A1' }, { seatNumber: 'A2' }],
    totalAmount: 1000,
    bookingStatus: 'confirmed',
    paymentStatus: 'paid',
    cancellation: { isCancelled: false },
    saveCount: 0,
    async save() { this.saveCount += 1; },
  };
  const payment = {
    _id: 'payment-1',
    bookingId: booking._id,
    userId: booking.userId,
    amount: 1000,
    status: 'captured',
    refund: { status: 'none', amount: 0, refundId: null, cancellationId: null },
  };
  return { booking, payment };
};

const setup = (t, fixture, overrides = {}) => {
  let cancellation = overrides.cancellation || null;
  let createCount = 0;
  let seatReleaseCount = 0;
  let tripUpdateCount = 0;
  let refundUpdateCount = 0;
  let releasedSeatsCount = 0;

  stub(t, Booking, 'findById', () => queryResult(fixture.booking));
  stub(t, Booking, 'updateOne', async () => ({ modifiedCount: 1 }));
  stub(t, Cancellation, 'findOne', async () => cancellation);
  stub(t, Cancellation, 'create', async (data) => {
    createCount += 1;
    cancellation = {
      _id: 'cancellation-1',
      ...data,
      seatsReleasedCount: 0,
      seatCounterStatus: 'pending',
      processingStatus: 'pending',
      async save() {},
    };
    return cancellation;
  });
  stub(t, Payment, 'findOne', async () => fixture.payment);
  stub(t, Payment, 'findOneAndUpdate', async (_filter, update) => {
    refundUpdateCount += 1;
    if (overrides.refundFailureAt === refundUpdateCount) throw new Error('refund store unavailable');
    for (const [path, value] of Object.entries(update.$set)) {
      const parts = path.split('.');
      let node = fixture.payment;
      for (const part of parts.slice(0, -1)) node = node[part] ||= {};
      node[parts.at(-1)] = value;
    }
    return fixture.payment;
  });
  stub(t, Seat, 'updateMany', async () => {
    seatReleaseCount += 1;
    if (overrides.seatFailure) throw new Error('seat store unavailable');
    releasedSeatsCount = 2;
    if (overrides.seatAfterApplyFailures > 0) {
      overrides.seatAfterApplyFailures -= 1;
      throw new Error('seat update acknowledgement lost');
    }
    return { modifiedCount: 2 };
  });
  stub(t, Seat, 'countDocuments', async () => releasedSeatsCount);
  stub(t, Trip, 'updateOne', async (filter, update) => {
    tripUpdateCount += 1;
    if (overrides.tripFailures > 0) {
      overrides.tripFailures -= 1;
      throw new Error('trip store unavailable');
    }
    if (fixture.booking.tripId.seatReleaseCancellationIds.includes(String(update.$addToSet.seatReleaseCancellationIds))) {
      return { modifiedCount: 0 };
    }
    fixture.booking.tripId.availableSeats += update.$inc.availableSeats;
    fixture.booking.tripId.seatReleaseCancellationIds.push(String(update.$addToSet.seatReleaseCancellationIds));
    if (overrides.tripAfterApplyFailures > 0) {
      overrides.tripAfterApplyFailures -= 1;
      throw new Error('trip write acknowledgement lost');
    }
    return { modifiedCount: 1 };
  });
  stub(t, Trip, 'findOne', (filter) => queryResult(
    fixture.booking.tripId.seatReleaseCancellationIds.includes(String(filter.seatReleaseCancellationIds))
      ? { _id: fixture.booking.tripId._id }
      : null
  ));
  stub(t, FoodOrder, 'find', async () => []);
  stub(t, AuditLog, 'create', async () => ({}));

  return {
    get cancellation() { return cancellation; },
    get createCount() { return createCount; },
    get seatReleaseCount() { return seatReleaseCount; },
    get tripUpdateCount() { return tripUpdateCount; },
    get refundUpdateCount() { return refundUpdateCount; },
  };
};

describe('Cancellation and refund lifecycle', { concurrency: false }, () => {
  it('links a partial refund to the cancellation and keeps captured payment value distinct', async (t) => {
    const fixture = createFixture();
    const state = setup(t, fixture);

    const result = await invoke(fixture.booking);

    assert.equal(result.statusCode, 200, result.error?.stack);
    assert.equal(state.createCount, 1);
    assert.equal(state.cancellation.paymentId, fixture.payment._id);
    assert.equal(state.cancellation.refundAmount, 900);
    assert.equal(state.cancellation.refundStatus, 'processed');
    assert.equal(state.cancellation.processingStatus, 'completed');
    assert.equal(fixture.payment.refund.cancellationId, state.cancellation._id);
    assert.equal(fixture.payment.refund.amount, 900);
    assert.equal(fixture.payment.refund.status, 'processed');
    assert.equal(fixture.payment.status, 'captured');
    assert.equal(fixture.booking.bookingStatus, 'cancelled');
    assert.equal(fixture.booking.paymentStatus, 'partially_refunded');
  });

  it('resumes a pending cancellation after a seat counter failure without repeating the refund or seat release', async (t) => {
    const fixture = createFixture();
    const state = setup(t, fixture, { tripFailures: 1 });

    const first = await invoke(fixture.booking);
    assert.ok(first.error);
    assert.equal(fixture.payment.refund.status, 'processed');
    assert.equal(state.cancellation.processingStatus, 'pending');
    assert.equal(state.cancellation.seatsReleasedCount, 2);

    const retry = await invoke(fixture.booking);

    assert.equal(retry.statusCode, 200, retry.error?.stack);
    assert.equal(state.createCount, 1);
    assert.equal(state.refundUpdateCount, 2);
    assert.equal(state.seatReleaseCount, 1);
    assert.equal(state.tripUpdateCount, 2);
    assert.equal(state.cancellation.processingStatus, 'completed');
    assert.equal(fixture.booking.bookingStatus, 'cancelled');
  });

  it('does not increment trip availability twice if the counter write succeeded but its acknowledgement was lost', async (t) => {
    const fixture = createFixture();
    const state = setup(t, fixture, { tripAfterApplyFailures: 1 });

    const first = await invoke(fixture.booking);
    assert.ok(first.error);
    assert.equal(fixture.booking.tripId.availableSeats, 10);

    const retry = await invoke(fixture.booking);

    assert.equal(retry.statusCode, 200, retry.error?.stack);
    assert.equal(fixture.booking.tripId.availableSeats, 10);
    assert.equal(fixture.booking.tripId.seatReleaseCancellationIds.length, 1);
    assert.equal(state.cancellation.processingStatus, 'completed');
  });

  it('recovers the released seat count when the seat update acknowledgement was lost', async (t) => {
    const fixture = createFixture();
    const state = setup(t, fixture, { seatAfterApplyFailures: 1 });

    const first = await invoke(fixture.booking);
    assert.ok(first.error);
    assert.equal(state.cancellation.seatsReleasedCount, 0);

    const retry = await invoke(fixture.booking);

    assert.equal(retry.statusCode, 200, retry.error?.stack);
    assert.equal(state.seatReleaseCount, 2);
    assert.equal(state.cancellation.seatsReleasedCount, 2);
    assert.equal(fixture.booking.tripId.availableSeats, 10);
    assert.equal(state.cancellation.processingStatus, 'completed');
  });

  it('resumes a payment refund left pending after a failed status update', async (t) => {
    const fixture = createFixture();
    const state = setup(t, fixture, { refundFailureAt: 2 });

    const first = await invoke(fixture.booking);
    assert.ok(first.error);
    assert.equal(fixture.payment.refund.status, 'pending');
    assert.equal(state.seatReleaseCount, 0);

    const retry = await invoke(fixture.booking);

    assert.equal(retry.statusCode, 200, retry.error?.stack);
    assert.equal(state.createCount, 1);
    assert.equal(state.refundUpdateCount, 3);
    assert.equal(fixture.payment.refund.status, 'processed');
    assert.equal(fixture.payment.refund.cancellationId, state.cancellation._id);
    assert.equal(state.seatReleaseCount, 1);
    assert.equal(state.cancellation.processingStatus, 'completed');
  });

  it('retries a previously failed refund only when its cancellation reference matches', async (t) => {
    const fixture = createFixture();
    const cancellation = {
      _id: 'cancellation-1',
      bookingId: fixture.booking._id,
      paymentId: fixture.payment._id,
      seatsCancelled: ['A1', 'A2'],
      totalBookingAmount: 1000,
      refundAmount: 900,
      cancellationCharge: 100,
      refundPercentage: 90,
      refundTransactionId: 'REF-stable-retry',
      refundStatus: 'failed',
      processingStatus: 'pending',
      seatsReleasedCount: 0,
      seatCounterStatus: 'pending',
      reason: 'Change of travel plans',
      policyDetails: { ruleApplied: 'test policy', hoursBeforeDeparture: 30 },
      async save() {},
    };
    fixture.payment.refund = {
      status: 'failed',
      refundId: cancellation.refundTransactionId,
      cancellationId: cancellation._id,
      amount: 900,
      processedAt: null,
    };
    const state = setup(t, fixture, { cancellation });

    const result = await invoke(fixture.booking);

    assert.equal(result.statusCode, 200, result.error?.stack);
    assert.equal(state.createCount, 0);
    assert.equal(state.refundUpdateCount, 2);
    assert.equal(fixture.payment.refund.status, 'processed');
    assert.equal(fixture.payment.refund.refundId, cancellation.refundTransactionId);
    assert.equal(cancellation.processingStatus, 'completed');
  });

  it('returns an idempotent result for a completed cancellation without repeating side effects', async (t) => {
    const fixture = createFixture();
    fixture.booking.bookingStatus = 'cancelled';
    const cancellation = {
      _id: 'cancellation-1',
      bookingId: fixture.booking._id,
      processingStatus: 'completed',
      refundStatus: 'processed',
    };
    const state = setup(t, fixture, { cancellation });

    const result = await invoke(fixture.booking);

    assert.equal(result.statusCode, 200);
    assert.equal(result.body.data.duplicate, true);
    assert.equal(state.createCount, 0);
    assert.equal(state.seatReleaseCount, 0);
    assert.equal(state.refundUpdateCount, 0);
  });

  it('does not start cancellation when the payment is not linked to the booking', async (t) => {
    const fixture = createFixture();
    fixture.payment.bookingId = 'another-booking';
    setup(t, fixture);

    const result = await invoke(fixture.booking);

    assert.equal(result.error.statusCode, 409);
    assert.equal(fixture.booking.bookingStatus, 'confirmed');
  });

  it('preserves non-refundable cancellation when no payment record exists', async (t) => {
    const fixture = createFixture();
    const departure = new Date(Date.now() + 2 * 60 * 60 * 1000);
    fixture.booking.tripId.departureDate = departure;
    fixture.booking.tripId.departureTime = `${String(departure.getHours()).padStart(2, '0')}:${String(departure.getMinutes()).padStart(2, '0')}`;
    fixture.payment = null;
    const state = setup(t, fixture);

    const result = await invoke(fixture.booking);

    assert.equal(result.statusCode, 200, result.error?.stack);
    assert.equal(state.cancellation.refundAmount, 0);
    assert.equal(state.cancellation.paymentId, null);
    assert.equal(state.cancellation.refundTransactionId, null);
    assert.equal(fixture.booking.bookingStatus, 'cancelled');
  });
});
