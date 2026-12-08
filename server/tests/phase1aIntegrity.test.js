const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const Booking = require('../modules/bookings/Booking.model');
const Trip = require('../modules/trips/Trip.model');
const Seat = require('../modules/seats/Seat.model');
const Payment = require('../modules/payments/Payment.model');
const Cancellation = require('../modules/cancellations/Cancellation.model');
const User = require('../modules/users/User.model');
const Bus = require('../modules/buses/Bus.model');
const AuditLog = require('../modules/auditLogs/AuditLog.model');

const {
  initiateBooking,
  confirmBooking,
  recoverFailedBookingRefund,
} = require('../modules/bookings/bookings.controller');
const { createOrder, verifyPayment } = require('../modules/payments/payments.controller');
const { cancelBooking } = require('../modules/cancellations/cancellations.controller');
const { getDashboardStats } = require('../modules/reports/reports.controller');
const { forgotPassword, logout } = require('../modules/auth/auth.controller');
const { protect } = require('../middleware/auth');
const {
  parseCalendarDateUTC,
  getUTCDayRange,
  combineDepartureDateTime,
} = require('../utils/dateTime');

const stub = (t, object, key, replacement) => {
  const original = object[key];
  object[key] = replacement;
  t.after(() => { object[key] = original; });
};

const preserveEnv = (t, key, value) => {
  const original = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  });
};

const queryResult = (value) => ({
  populate() { return this; },
  select() { return this; },
  sort() { return this; },
  limit() { return this; },
  then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
});

const invoke = (handler, req) => new Promise((resolve) => {
  const cookies = [];
  const res = {
    statusCode: 200,
    cookies,
    cookie(name, value, options) { cookies.push({ name, value, options }); return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { resolve({ statusCode: this.statusCode, body, cookies }); return this; },
  };
  handler({ headers: {}, socket: { remoteAddress: '127.0.0.1' }, ...req }, res, (error) => resolve({ error, cookies }));
});

describe('Phase 1A: Booking, payment, timezone, auth & reporting integrity', () => {
  it('initiates pending booking, creates linked order, and confirms idempotently', async (t) => {
    preserveEnv(t, 'NODE_ENV', 'test');
    const trip = {
      _id: 'trip-1',
      status: 'scheduled',
      operatorId: 'op-1',
      busId: 'bus-1',
      routeId: 'route-1',
      fares: { seater: 800 },
      totalSeats: 40,
      availableSeats: 40,
    };
    const seat = { _id: 'seat-1', tripId: 'trip-1', seatNumber: 'A1', status: 'available', fare: 800, deck: 'lower', seatType: 'seater' };
    let bookingDoc;
    let paymentDoc;

    stub(t, Booking, 'findOne', () => queryResult(null));
    stub(t, Trip, 'findById', async () => trip);
    stub(t, Seat, 'find', () => queryResult([seat]));
    stub(t, Seat, 'findOneAndUpdate', async (_filter, update) => ({ ...seat, ...update.$set }));
    stub(t, Booking, 'create', async (data) => {
      bookingDoc = { _id: 'booking-1', pnr: 'BUS-20261206-TEST0001', ...data, async save() {} };
      return bookingDoc;
    });
    stub(t, Booking, 'findById', () => queryResult(bookingDoc));
    stub(t, AuditLog, 'create', async () => ({}));

    const initResult = await invoke(initiateBooking, {
      user: { _id: 'customer-1', role: 'customer', name: 'Alice' },
      body: {
        tripId: 'trip-1',
        passengers: [{ seatNumber: 'A1', name: 'Alice', age: 27, gender: 'female' }],
        boardingPoint: { pointName: 'Majestic', time: '21:30' },
        droppingPoint: { pointName: 'Ameerpet', time: '06:30' },
        contactDetails: { email: 'alice@example.test', phone: '9876543210' },
        idempotencyKey: 'init-key-1',
      },
    });

    assert.equal(initResult.statusCode, 201);
    assert.equal(bookingDoc.bookingStatus, 'pending');
    assert.equal(bookingDoc.totalAmount, 840);

    stub(t, Payment, 'findOne', async (filter) => {
      if (filter.status === 'captured') return paymentDoc;
      return null;
    });
    stub(t, Payment, 'create', async (data) => {
      paymentDoc = { _id: 'payment-1', ...data, async save() {} };
      return paymentDoc;
    });

    const orderResult = await invoke(createOrder, {
      user: { _id: 'customer-1', role: 'customer' },
      body: { bookingId: 'booking-1', currency: 'INR', gateway: 'test_simulation', idempotencyKey: 'init-key-1' },
    });

    assert.equal(orderResult.statusCode, 201);
    assert.equal(paymentDoc.bookingId, 'booking-1');
    assert.equal(bookingDoc.paymentId, 'payment-1');

    // Simulate captured payment after verifyPayment
    paymentDoc.status = 'captured';
    paymentDoc.razorpayPaymentId = 'pay_sim_1';
    stub(t, Trip, 'findOneAndUpdate', async () => ({ ...trip, availableSeats: 39 }));

    const confirmResult = await invoke(confirmBooking, {
      user: { _id: 'customer-1', role: 'customer', name: 'Alice' },
      params: { id: 'booking-1' },
      body: { razorpayOrderId: paymentDoc.razorpayOrderId, razorpayPaymentId: 'pay_sim_1' },
    });

    assert.equal(confirmResult.statusCode, 200);
    assert.equal(bookingDoc.bookingStatus, 'confirmed');
    assert.equal(bookingDoc.paymentStatus, 'paid');

    const replayResult = await invoke(confirmBooking, {
      user: { _id: 'customer-1', role: 'customer', name: 'Alice' },
      params: { id: 'booking-1' },
      body: {},
    });
    assert.equal(replayResult.statusCode, 200);
    assert.equal(replayResult.body.message, 'Booking already confirmed (idempotent).');
  });

  it('keeps captured payment linked for reconciliation when confirmation loses seats and supports recovery', async (t) => {
    const payment = {
      _id: 'payment-2',
      userId: 'customer-1',
      bookingId: 'booking-2',
      amount: 840,
      currency: 'INR',
      gateway: 'test_simulation',
      status: 'captured',
      refund: { status: 'none', amount: 0 },
      async save() {},
    };
    const booking = {
      _id: 'booking-2',
      pnr: 'BUS-20261206-TEST0002',
      userId: 'customer-1',
      tripId: 'trip-1',
      totalSeats: 1,
      totalAmount: 840,
      passengers: [{ seatNumber: 'A1', name: 'Alice', age: 27, gender: 'female' }],
      bookingStatus: 'pending',
      paymentStatus: 'pending',
      paymentId: 'payment-2',
      reconciliation: { status: 'none' },
      async save() {},
    };

    stub(t, Booking, 'findById', () => queryResult(booking));
    stub(t, Payment, 'findOne', async () => payment);
    stub(t, Payment, 'findById', async () => payment);
    stub(t, Trip, 'findById', async () => ({ _id: 'trip-1', status: 'scheduled' }));
    stub(t, Seat, 'findOneAndUpdate', async () => null);
    stub(t, Seat, 'updateMany', async () => ({ modifiedCount: 0 }));
    stub(t, AuditLog, 'create', async () => ({}));

    const confirmResult = await invoke(confirmBooking, {
      user: { _id: 'customer-1', role: 'customer', name: 'Alice' },
      params: { id: 'booking-2' },
      body: {},
    });

    assert.equal(confirmResult.error.statusCode, 409);
    assert.equal(booking.bookingStatus, 'failed');
    assert.equal(booking.paymentStatus, 'paid');
    assert.equal(booking.paymentId, 'payment-2');
    assert.equal(payment.bookingId, 'booking-2');
    assert.equal(booking.reconciliation.status, 'refund_required');

    const recoverResult = await invoke(recoverFailedBookingRefund, {
      user: { _id: 'customer-1', role: 'customer', name: 'Alice' },
      params: { id: 'booking-2' },
    });

    assert.equal(recoverResult.statusCode, 200);
    assert.equal(booking.paymentStatus, 'refunded');
    assert.equal(booking.reconciliation.status, 'simulated_refunded');
    assert.equal(payment.status, 'refunded');
    assert.equal(payment.refund.status, 'processed');
  });

  it('disables payment simulation when NODE_ENV is unset', async (t) => {
    preserveEnv(t, 'NODE_ENV', undefined);
    const result = await invoke(createOrder, {
      user: { _id: 'customer-1', role: 'customer' },
      body: { amount: 500, currency: 'INR', gateway: 'test_simulation' },
    });
    assert.equal(result.error.statusCode, 403);
  });

  it('normalizes calendar dates to UTC midnight and blocks past-departure cancellations', async (t) => {
    const parsed = parseCalendarDateUTC('2026-12-07');
    assert.equal(parsed.toISOString(), '2026-12-07T00:00:00.000Z');
    const range = getUTCDayRange('2026-12-07');
    assert.equal(range.start.toISOString(), '2026-12-07T00:00:00.000Z');
    assert.equal(range.end.toISOString(), '2026-12-07T23:59:59.999Z');

    const combined = combineDepartureDateTime(parsed, '21:30');
    assert.equal(combined.getFullYear(), 2026);
    assert.equal(combined.getMonth(), 11);
    assert.equal(combined.getDate(), 7);
    assert.equal(combined.getHours(), 21);
    assert.equal(combined.getMinutes(), 30);

    const pastDate = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const pastBooking = {
      _id: 'booking-past',
      userId: 'customer-1',
      bookingStatus: 'confirmed',
      paymentStatus: 'paid',
      totalAmount: 500,
      passengers: [{ seatNumber: 'A1' }],
      tripId: {
        _id: 'trip-past',
        status: 'scheduled',
        departureDate: pastDate,
        departureTime: `${String(pastDate.getHours()).padStart(2, '0')}:${String(pastDate.getMinutes()).padStart(2, '0')}`,
      },
      operatorId: {},
    };
    stub(t, Booking, 'findById', () => queryResult(pastBooking));
    stub(t, Cancellation, 'findOne', async () => null);

    const cancelResult = await invoke(cancelBooking, {
      user: { _id: 'customer-1', role: 'customer' },
      body: { bookingId: 'booking-past' },
    });
    assert.equal(cancelResult.error.statusCode, 409);
  });

  it('does not leak resetToken when NODE_ENV is unset, clears cookie securely on logout, and rejects pre-password-change JWTs', async (t) => {
    preserveEnv(t, 'NODE_ENV', undefined);
    preserveEnv(t, 'JWT_SECRET', 'phase1a-test-secret-with-at-least-32-bytes');

    const userRecord = {
      _id: 'user-1',
      email: 'alice@example.test',
      isActive: true,
      async save() {},
    };
    stub(t, User, 'findOne', () => queryResult(userRecord));

    const forgotRes = await invoke(forgotPassword, { body: { email: 'alice@example.test' } });
    assert.equal(forgotRes.statusCode, 200);
    assert.equal('resetToken' in forgotRes.body.data, false);

    preserveEnv(t, 'NODE_ENV', 'production');
    stub(t, AuditLog, 'create', async () => ({}));
    const logoutRes = await invoke(logout, { user: { _id: 'user-1', name: 'Alice', role: 'customer' } });
    assert.equal(logoutRes.statusCode, 200);
    assert.equal(logoutRes.cookies[0].options.httpOnly, true);
    assert.equal(logoutRes.cookies[0].options.secure, true);
    assert.equal(logoutRes.cookies[0].options.sameSite, 'none');

    const issuedAtBeforeChange = Math.floor(Date.now() / 1000) - 60;
    const staleToken = jwt.sign({ id: 'user-1', iat: issuedAtBeforeChange }, process.env.JWT_SECRET);
    const pwdChangedUser = {
      _id: 'user-1',
      isActive: true,
      passwordChangedAt: new Date(),
      changedPasswordAfter(iat) {
        return Math.floor(this.passwordChangedAt.getTime() / 1000) > iat;
      },
    };
    stub(t, User, 'findById', async () => pwdChangedUser);

    const protectRes = await invoke(protect, {
      headers: { authorization: `Bearer ${staleToken}` },
      cookies: {},
    });
    assert.equal(protectRes.error.statusCode, 401);
  });

  it('computes non-negative netSettledReceipts when cancelled bookings have retained fees', async (t) => {
    const confirmedBooking = {
      _id: 'b-confirmed',
      tripId: 't-1',
      totalAmount: 1000,
      totalBaseFare: 952,
      gstAmount: 48,
      bookingStatus: 'confirmed',
      paymentStatus: 'paid',
      passengers: [{ seatNumber: 'A1' }],
    };
    const cancelledBooking = {
      _id: 'b-cancelled',
      tripId: 't-1',
      totalAmount: 1000,
      totalBaseFare: 952,
      gstAmount: 48,
      bookingStatus: 'cancelled',
      paymentStatus: 'partially_refunded',
      passengers: [{ seatNumber: 'A2' }],
    };
    const confirmedPayment = {
      _id: 'p-1',
      bookingId: 'b-confirmed',
      amount: 1000,
      status: 'captured',
      refund: { status: 'none', amount: 0 },
    };
    const cancelledPayment = {
      _id: 'p-2',
      bookingId: 'b-cancelled',
      amount: 1000,
      status: 'captured',
      refund: { status: 'processed', amount: 900 },
    };

    stub(t, Booking, 'find', (filter) => {
      if (filter?.bookingStatus === 'confirmed') return queryResult([confirmedBooking]);
      if (filter?._id) return queryResult([confirmedBooking]);
      return queryResult([confirmedBooking, cancelledBooking]);
    });
    stub(t, Payment, 'find', (filter) => {
      if (filter?.status === 'captured') return queryResult([confirmedPayment]);
      return queryResult([confirmedPayment, cancelledPayment]);
    });
    stub(t, Trip, 'find', () => queryResult([]));
    stub(t, Bus, 'countDocuments', async () => 1);

    const statsRes = await invoke(getDashboardStats, {
      user: { _id: 'admin-1', role: 'admin' },
    });

    assert.equal(statsRes.statusCode, 200);
    assert.equal(statsRes.body.data.stats.grossCustomerSales, 1000);
    assert.equal(statsRes.body.data.stats.processedRefunds, 900);
    assert.equal(statsRes.body.data.stats.netSettledReceipts, 1100);
  });

  it('rejects expired seat reservations and mismatched booking totals in createOrder', async (t) => {
    preserveEnv(t, 'NODE_ENV', 'test');

    stub(t, Booking, 'findById', async () => ({
      _id: 'booking-expired',
      userId: 'customer-1',
      bookingStatus: 'pending',
      totalAmount: 1050,
      lockExpiresAt: new Date(Date.now() - 60_000),
    }));

    const expiredRes = await invoke(createOrder, {
      user: { _id: 'customer-1', role: 'customer' },
      body: { bookingId: 'booking-expired', amount: 1050, gateway: 'test_simulation', idempotencyKey: 'k-exp' },
    });
    assert.equal(expiredRes.error.statusCode, 409);

    stub(t, Booking, 'findById', async () => ({
      _id: 'booking-active',
      userId: 'customer-1',
      bookingStatus: 'pending',
      totalAmount: 1050,
      lockExpiresAt: new Date(Date.now() + 300_000),
    }));

    const tamperedAmountRes = await invoke(createOrder, {
      user: { _id: 'customer-1', role: 'customer' },
      body: { bookingId: 'booking-active', amount: 100, gateway: 'test_simulation', idempotencyKey: 'k-tamper' },
    });
    assert.equal(tamperedAmountRes.error.statusCode, 400);
  });

  it('keeps Razorpay recovery honest (manual_refund_pending) and blocks re-confirming failed reconciled bookings', async (t) => {
    const failedRazorpayBooking = {
      _id: 'booking-rzp-fail',
      pnr: 'BUS-20261206-RZPFAIL1',
      userId: 'customer-1',
      paymentId: 'payment-rzp-1',
      bookingStatus: 'failed',
      paymentStatus: 'paid',
      totalAmount: 1050,
      reconciliation: { status: 'refund_required', reason: 'Seat conflict' },
      async save() {},
    };
    const rzpPayment = {
      _id: 'payment-rzp-1',
      userId: 'customer-1',
      bookingId: 'booking-rzp-fail',
      amount: 1050,
      gateway: 'razorpay',
      razorpayOrderId: 'order_rzp_1',
      razorpayPaymentId: 'pay_rzp_1',
      status: 'captured',
    };

    stub(t, Booking, 'findById', async () => failedRazorpayBooking);
    stub(t, Payment, 'findById', async () => rzpPayment);
    stub(t, Payment, 'findOne', async () => rzpPayment);
    stub(t, AuditLog, 'create', async () => ({}));

    const recRes = await invoke(recoverFailedBookingRefund, {
      user: { _id: 'customer-1', role: 'customer', name: 'Alice' },
      params: { id: 'booking-rzp-fail' },
    });

    assert.equal(recRes.statusCode, 200);
    assert.equal(failedRazorpayBooking.reconciliation.status, 'manual_refund_pending');
    assert.equal(rzpPayment.status, 'captured');
    assert.equal(failedRazorpayBooking.paymentStatus, 'paid');

    // Duplicate confirm after reconciliation starts must be rejected with 409 without mutating state
    const reconfirmRes = await invoke(confirmBooking, {
      user: { _id: 'customer-1', role: 'customer', name: 'Alice' },
      params: { id: 'booking-rzp-fail' },
      body: { razorpayOrderId: 'order_rzp_1', razorpayPaymentId: 'pay_rzp_1' },
    });
    assert.equal(reconfirmRes.error.statusCode, 409);
    assert.equal(failedRazorpayBooking.reconciliation.status, 'manual_refund_pending');
  });

  it('rejects verifyPayment when order belongs to another user or booking association mismatches', async (t) => {
    stub(t, Payment, 'findOne', async (filter) => {
      if (filter.userId !== 'owner-1') return null;
      return {
        _id: 'pay-owned',
        userId: 'owner-1',
        bookingId: 'booking-1',
        orderCreationStatus: 'ready',
        razorpayOrderId: 'order_123',
        gateway: 'test_simulation',
        status: 'created',
      };
    });

    const otherUserRes = await invoke(verifyPayment, {
      user: { _id: 'attacker-2', role: 'customer' },
      body: { razorpayOrderId: 'order_123', razorpayPaymentId: 'pay_123', isSimulation: true },
    });
    assert.equal(otherUserRes.error.statusCode, 404);

    stub(t, Booking, 'findById', () => queryResult({ _id: 'booking-other', userId: 'owner-1' }));
    const mismatchBookingRes = await invoke(verifyPayment, {
      user: { _id: 'owner-1', role: 'customer' },
      body: {
        razorpayOrderId: 'order_123',
        razorpayPaymentId: 'pay_123',
        bookingId: 'booking-other',
        isSimulation: true,
      },
    });
    assert.equal(mismatchBookingRes.error.statusCode, 404);
  });
});
