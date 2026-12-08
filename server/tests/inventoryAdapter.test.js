const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Trip = require('../modules/trips/Trip.model');
const Seat = require('../modules/seats/Seat.model');
const Booking = require('../modules/bookings/Booking.model');
const Payment = require('../modules/payments/Payment.model');
const AuditLog = require('../modules/auditLogs/AuditLog.model');
const { initiateBooking, confirmBooking } = require('../modules/bookings/bookings.controller');
const { lockSeats, releaseSeats } = require('../modules/seats/seats.controller');
const { defaultInventoryRegistry } = require('../services/inventory/InventoryRegistry');
const {
  PROVIDER_IDS,
  PROVIDER_ERROR_CODES,
  InventoryProviderError,
  BaseInventoryProvider,
  assertInventoryProvider,
} = require('../services/inventory/InventoryProvider');
const { LocalInventoryProvider } = require('../services/inventory/LocalInventoryProvider');
const { EtsInventoryProvider } = require('../services/inventory/EtsInventoryProvider');
const {
  InventoryRegistry,
  getInventoryProvider,
  listInventoryProviders,
  buildProviderScopedAttemptKey,
} = require('../services/inventory/InventoryRegistry');

const app = express();
app.use(express.json());
app.use('/api/trips', require('../modules/trips/trips.routes'));
app.use('/api/seats', require('../modules/seats/seats.routes'));
app.use(require('../middleware/errorHandler'));

describe('Phase 2A Bus Inventory Adapter Architecture', () => {
  let server;
  let baseUrl;
  const activeMocks = [];

  before(async () => {
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  afterEach(() => {
    while (activeMocks.length > 0) {
      activeMocks.pop().mock.restore();
    }
  });

  it('defaults to LocalInventoryProvider and exposes non-fake provider capabilities', () => {
    const defaultProvider = getInventoryProvider();
    assert.equal(defaultProvider.getProviderId(), PROVIDER_IDS.LOCAL);
    assert.equal(getInventoryProvider('').getProviderId(), PROVIDER_IDS.LOCAL);
    assert.equal(getInventoryProvider(null).getProviderId(), PROVIDER_IDS.LOCAL);

    const summaries = listInventoryProviders();
    const localSummary = summaries.find((p) => p.providerId === 'local');
    const etsSummary = summaries.find((p) => p.providerId === 'ets');
    assert.equal(localSummary.capabilities.configured, true);
    assert.equal(localSummary.capabilities.searchTrips, true);
    assert.equal(etsSummary.capabilities.configured, false);
    assert.equal(etsSummary.capabilities.searchTrips, false);

    assert.throws(
      () => getInventoryProvider('unknown-provider'),
      (err) => err instanceof InventoryProviderError && err.statusCode === 400
    );
  });

  it('validates provider contract on registration and fails closed on BaseInventoryProvider', async () => {
    assert.throws(
      () => assertInventoryProvider({ getProviderId: () => 'broken' }),
      (err) => err instanceof InventoryProviderError && err.code === PROVIDER_ERROR_CODES.UNAVAILABLE
    );

    const base = new BaseInventoryProvider('custom-incomplete');
    const registry = new InventoryRegistry([base]);
    assert.equal(registry.get('custom-incomplete'), base);

    await assert.rejects(
      () => base.searchTrips(),
      (err) => err instanceof InventoryProviderError && err.code === PROVIDER_ERROR_CODES.UNSUPPORTED && err.statusCode === 501
    );
  });

  it('keeps EtsInventoryProvider strictly unconfigured, fail-closed, and safe on timeouts/errors', async () => {
    const ets = new EtsInventoryProvider({ timeoutMs: 25 });
    assert.equal(ets.isConfigured({}), false);

    await assert.rejects(
      () => ets.searchTrips(),
      (err) => err.code === PROVIDER_ERROR_CODES.NOT_CONFIGURED && err.statusCode === 503
    );
    await assert.rejects(
      () => ets.lockSeats(),
      (err) => err.code === PROVIDER_ERROR_CODES.NOT_CONFIGURED && err.statusCode === 503
    );

    await assert.rejects(
      () =>
        ets.executeSafeRequest(
          ({ signal }) =>
            new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => {
                const abortErr = new Error('aborted');
                abortErr.name = 'AbortError';
                reject(abortErr);
              });
            })
        ),
      (err) => err.code === PROVIDER_ERROR_CODES.TIMEOUT && err.statusCode === 504
    );

    await assert.rejects(
      () => ets.executeSafeRequest(async () => { throw new Error('network down'); }),
      (err) => err.code === PROVIDER_ERROR_CODES.UNAVAILABLE && err.statusCode === 503
    );

    const tripRes = await fetch(`${baseUrl}/api/trips?provider=ets`);
    assert.equal(tripRes.status, 503);
    const seatRes = await fetch(`${baseUrl}/api/seats/trip/65f123456789abcdef123471?provider=ets`);
    assert.equal(seatRes.status, 503);
  });

  it('preserves LocalInventoryProvider trip details, public seat layout, and atomic reserve rollback', async (t) => {
    const local = new LocalInventoryProvider();

    await assert.rejects(
      () => local.getTripDetails('not-an-object-id'),
      (err) => err.statusCode === 400
    );

    activeMocks.push(
      t.mock.method(Trip, 'findById', () => ({
        populate() { return this; },
        then(resolve) {
          return Promise.resolve({ _id: '65f123456789abcdef123471', status: 'scheduled' }).then(resolve);
        },
      })),
      t.mock.method(Seat, 'updateMany', async () => ({ modifiedCount: 1 })),
      t.mock.method(Seat, 'find', () => ({
        sort: async () => [
          {
            _id: 's1',
            tripId: 't1',
            busId: 'b1',
            seatNumber: 'A1',
            deck: 'lower',
            seatType: 'seater',
            row: 1,
            column: 1,
            fare: 650,
            status: 'available',
            isLadiesOnly: false,
            lockedBy: 'secret-user',
            lockToken: 'secret-token',
          },
        ],
      }))
    );

    const layout = await local.getSeatLayout('65f123456789abcdef123471');
    assert.equal(layout.total, 1);
    assert.equal(layout.counts.available, 1);
    assert.equal('lockToken' in layout.seats[0], false);
    assert.equal('lockedBy' in layout.seats[0], false);

    // Verify rollback of claimed seats when Trip availability update fails
    let rollbackFilter;
    activeMocks.push(
      t.mock.method(Seat, 'findOneAndUpdate', async () => ({ seatNumber: 'A1', status: 'booked' })),
      t.mock.method(Trip, 'findOneAndUpdate', async () => null),
      t.mock.method(Seat, 'updateMany', async (filter) => {
        rollbackFilter = filter;
        return { modifiedCount: 1 };
      })
    );

    await assert.rejects(
      () =>
        local.reserveBookedSeats({
          tripId: '65f123456789abcdef123471',
          passengers: [{ seatNumber: 'A1', name: 'Test User', age: 25, gender: 'other' }],
          totalSeats: 1,
          userId: 'u1',
          bookingId: 'b1',
          pnr: 'BUS-TEST',
        }),
      (err) => err.statusCode === 409
    );
    assert.equal(rollbackFilter.bookingId, 'b1');
    assert.deepEqual(rollbackFilter.seatNumber.$in, ['A1']);
  });

  it('scopes multi-provider attempt keys across userId, providerId, tripId, and idempotencyKey', () => {
    const k1 = buildProviderScopedAttemptKey({
      userId: 'u1',
      providerId: 'local',
      tripId: 't1',
      idempotencyKey: 'retry-1',
    });
    const k1Replay = buildProviderScopedAttemptKey({
      userId: 'u1',
      providerId: 'local',
      tripId: 't1',
      idempotencyKey: 'retry-1',
    });
    const kEts = buildProviderScopedAttemptKey({
      userId: 'u1',
      providerId: 'ets',
      tripId: 't1',
      idempotencyKey: 'retry-1',
    });
    const kOtherUser = buildProviderScopedAttemptKey({
      userId: 'u2',
      providerId: 'local',
      tripId: 't1',
      idempotencyKey: 'retry-1',
    });

    assert.equal(k1, k1Replay);
    assert.notEqual(k1, kEts);
    assert.notEqual(k1, kOtherUser);
  });

  it('rejects invalid trip ObjectId in getSeatLayout before touching Trip queries', async (t) => {
    const local = new LocalInventoryProvider();
    let queried = false;
    activeMocks.push(t.mock.method(Trip, 'findById', async () => { queried = true; return null; }));

    await assert.rejects(
      () => local.getSeatLayout('not-a-valid-object-id'),
      (err) => err.statusCode === 400 && /Invalid trip identifier/i.test(err.message)
    );
    assert.equal(queried, false);
  });

  it('rejects mismatched provider on confirmBooking while preserving payment linkage and allowing omitted-provider confirmation', async (t) => {
    const invokeConfirm = (req) => new Promise((resolve) => {
      confirmBooking(
        req,
        { status(code) { this.statusCode = code; return this; }, json(body) { resolve({ statusCode: this.statusCode, body }); } },
        (error) => resolve({ error })
      );
    });

    const bookingDoc = {
      _id: 'b-confirm-1',
      pnr: 'BUS-TEST-C1',
      userId: 'cust-1',
      tripId: 'trip-1',
      totalSeats: 1,
      totalAmount: 525,
      bookingStatus: 'pending',
      paymentStatus: 'pending',
      paymentId: null,
      passengers: [{ seatNumber: 'A1', name: 'Alice', age: 25, gender: 'female' }],
      async save() {},
    };
    const paymentDoc = {
      _id: 'pay-confirm-1',
      userId: 'cust-1',
      bookingId: null,
      amount: 525,
      currency: 'INR',
      status: 'captured',
      razorpayOrderId: 'order-c1',
      razorpayPaymentId: 'pay-c1',
      async save() {},
    };
    const populatedQuery = (val) => ({
      populate() { return this; },
      then(resolve, reject) { return Promise.resolve(val).then(resolve, reject); },
    });

    activeMocks.push(
      t.mock.method(Booking, 'findById', (id) => {
        if (id === 'b-confirm-1') return populatedQuery(bookingDoc);
        return populatedQuery(null);
      }),
      t.mock.method(Payment, 'findOne', async () => paymentDoc),
      t.mock.method(Trip, 'findById', async () => ({ _id: 'trip-1', status: 'scheduled', availableSeats: 10 })),
      t.mock.method(Seat, 'findOneAndUpdate', async () => ({ seatNumber: 'A1', status: 'booked' })),
      t.mock.method(Trip, 'findOneAndUpdate', async () => ({ _id: 'trip-1', availableSeats: 9 })),
      t.mock.method(AuditLog, 'create', async () => ({}))
    );

    const mismatched = await invokeConfirm({
      user: { _id: 'cust-1', role: 'customer', name: 'Alice' },
      params: { id: 'b-confirm-1' },
      body: { razorpayOrderId: 'order-c1', razorpayPaymentId: 'pay-c1', provider: 'ets' },
    });
    assert.equal(mismatched.error.statusCode, 400);
    assert.equal(paymentDoc.bookingId, 'b-confirm-1');
    assert.equal(bookingDoc.paymentId, 'pay-confirm-1');
    assert.equal(bookingDoc.bookingStatus, 'pending');

    const confirmed = await invokeConfirm({
      user: { _id: 'cust-1', role: 'customer', name: 'Alice' },
      params: { id: 'b-confirm-1' },
      body: { razorpayOrderId: 'order-c1', razorpayPaymentId: 'pay-c1' },
    });
    assert.equal(confirmed.statusCode, 200);
    assert.equal(bookingDoc.bookingStatus, 'confirmed');
    assert.equal(bookingDoc.paymentStatus, 'paid');
  });

  it('reconciles captured payment safely if authoritative provider resolution throws during confirmBooking', async (t) => {
    const invokeConfirm = (req) => new Promise((resolve) => {
      confirmBooking(
        req,
        { status(code) { this.statusCode = code; return this; }, json(body) { resolve({ statusCode: this.statusCode, body }); } },
        (error) => resolve({ error })
      );
    });

    const bookingDoc = {
      _id: 'b-rec-1',
      pnr: 'BUS-TEST-REC1',
      userId: 'cust-1',
      tripId: 'trip-1',
      totalSeats: 1,
      totalAmount: 525,
      bookingStatus: 'pending',
      paymentStatus: 'pending',
      paymentId: null,
      passengers: [{ seatNumber: 'A1', name: 'Alice', age: 25, gender: 'female' }],
      async save() {},
    };
    const paymentDoc = {
      _id: 'pay-rec-1',
      userId: 'cust-1',
      bookingId: 'b-rec-1',
      amount: 525,
      currency: 'INR',
      status: 'captured',
      async save() {},
    };
    bookingDoc.paymentId = paymentDoc._id;

    activeMocks.push(
      t.mock.method(Booking, 'findById', async () => bookingDoc),
      t.mock.method(Payment, 'findOne', async () => paymentDoc),
      t.mock.method(AuditLog, 'create', async () => ({})),
      t.mock.method(defaultInventoryRegistry, 'get', () => {
        throw new InventoryProviderError('Provider unavailable during commit.', PROVIDER_ERROR_CODES.UNAVAILABLE);
      })
    );

    const res = await invokeConfirm({
      user: { _id: 'cust-1', role: 'customer', name: 'Alice' },
      params: { id: 'b-rec-1' },
      body: {},
    });

    assert.equal(res.error.statusCode, 503);
    assert.equal(bookingDoc.bookingStatus, 'failed');
    assert.equal(bookingDoc.paymentStatus, 'paid');
    assert.equal(bookingDoc.reconciliation.status, 'refund_required');
    assert.equal(paymentDoc.status, 'captured');
  });

  it('handles initiateBooking idempotent pending & confirmed retries regardless of irrelevant provider parameter and skips duplicate Trip.findById', async (t) => {
    const invokeInit = (req) => new Promise((resolve) => {
      initiateBooking(
        req,
        { status(code) { this.statusCode = code; return this; }, json(body) { resolve({ statusCode: this.statusCode, body }); } },
        (error) => resolve({ error })
      );
    });

    const populatedQuery = (val) => ({
      populate() { return this; },
      then(resolve, reject) { return Promise.resolve(val).then(resolve, reject); },
    });

    // 1. Confirmed booking retry ignores unexpected provider
    const confirmedExisting = { _id: 'b-conf-1', bookingStatus: 'confirmed', pnr: 'BUS-CONF-1' };
    let seatLockTouched = false;
    activeMocks.push(
      t.mock.method(Booking, 'findOne', () => populatedQuery(confirmedExisting)),
      t.mock.method(Booking, 'findById', () => populatedQuery(confirmedExisting)),
      t.mock.method(Seat, 'findOneAndUpdate', async () => { seatLockTouched = true; return null; })
    );

    const confRetry = await invokeInit({
      user: { _id: 'cust-1', role: 'customer', name: 'Alice' },
      body: {
        tripId: 'trip-1',
        passengers: [{ seatNumber: 'A1', name: 'Alice', age: 25, gender: 'female' }],
        boardingPoint: { pointName: 'Origin', time: '08:00' },
        droppingPoint: { pointName: 'Dest', time: '10:00' },
        contactDetails: { email: 'a@example.com', phone: '9876543210' },
        idempotencyKey: 'idem-confirmed',
        provider: 'ets',
      },
    });
    assert.equal(confRetry.statusCode, 200);
    assert.equal(confRetry.body.data.booking.pnr, 'BUS-CONF-1');
    assert.equal(seatLockTouched, false);

    // 2. Pending booking retry with unexpected provider renews local lock cleanly
    while (activeMocks.length > 0) activeMocks.pop().mock.restore();
    const pendingExisting = {
      _id: 'b-pend-1',
      tripId: 'trip-1',
      bookingStatus: 'pending',
      passengers: [{ seatNumber: 'A1' }],
      lockExpiresAt: null,
      async save() {},
    };
    let createdCount = 0;
    activeMocks.push(
      t.mock.method(Booking, 'findOne', () => populatedQuery(pendingExisting)),
      t.mock.method(Booking, 'create', async () => { createdCount += 1; return {}; }),
      t.mock.method(Booking, 'findById', () => populatedQuery(pendingExisting)),
      t.mock.method(Trip, 'findById', async () => ({ _id: 'trip-1', status: 'scheduled' })),
      t.mock.method(Seat, 'findOneAndUpdate', async () => ({ seatNumber: 'A1', status: 'locked' }))
    );

    const pendRetry = await invokeInit({
      user: { _id: 'cust-1', role: 'customer', name: 'Alice' },
      body: {
        tripId: 'trip-1',
        passengers: [{ seatNumber: 'A1', name: 'Alice', age: 25, gender: 'female' }],
        boardingPoint: { pointName: 'Origin', time: '08:00' },
        droppingPoint: { pointName: 'Dest', time: '10:00' },
        contactDetails: { email: 'a@example.com', phone: '9876543210' },
        idempotencyKey: 'idem-pending',
        provider: 'ets',
      },
    });
    assert.equal(pendRetry.statusCode, 200);
    assert.equal(createdCount, 0);
    assert.ok(pendingExisting.lockExpiresAt instanceof Date);

    // 3. New initiation calls Trip.findById only once (no duplicate Trip lookup)
    while (activeMocks.length > 0) activeMocks.pop().mock.restore();
    let tripFindCount = 0;
    const newBooking = { _id: 'b-new-1', pnr: 'BUS-NEW-1' };
    activeMocks.push(
      t.mock.method(Booking, 'findOne', () => populatedQuery(null)),
      t.mock.method(Trip, 'findById', async () => {
        tripFindCount += 1;
        return {
          _id: 'trip-1',
          status: 'scheduled',
          operatorId: 'op-1',
          busId: 'bus-1',
          routeId: 'route-1',
          fares: { seater: 500 },
        };
      }),
      t.mock.method(Seat, 'find', () => ({ then: (r) => Promise.resolve([{ seatNumber: 'A1', fare: 500, deck: 'lower', seatType: 'seater' }]).then(r) })),
      t.mock.method(Seat, 'findOneAndUpdate', async () => ({ seatNumber: 'A1', status: 'locked' })),
      t.mock.method(Booking, 'create', async () => newBooking),
      t.mock.method(Booking, 'findById', () => populatedQuery(newBooking)),
      t.mock.method(AuditLog, 'create', async () => ({}))
    );

    const initNew = await invokeInit({
      user: { _id: 'cust-1', role: 'customer', name: 'Alice' },
      body: {
        tripId: 'trip-1',
        passengers: [{ seatNumber: 'A1', name: 'Alice', age: 25, gender: 'female' }],
        boardingPoint: { pointName: 'Origin', time: '08:00' },
        droppingPoint: { pointName: 'Dest', time: '10:00' },
        contactDetails: { email: 'a@example.com', phone: '9876543210' },
        idempotencyKey: 'idem-new',
      },
    });
    assert.equal(initNew.statusCode, 201);
    assert.equal(tripFindCount, 1);

    // 4. Local lockSeats & releaseSeats endpoint controllers continue functioning normally
    while (activeMocks.length > 0) activeMocks.pop().mock.restore();
    activeMocks.push(
      t.mock.method(Trip, 'findById', async () => ({ _id: 'trip-1', status: 'scheduled' })),
      t.mock.method(Trip, 'findOne', () => ({ select: async () => ({ _id: 'trip-1' }) })),
      t.mock.method(Seat, 'findOneAndUpdate', async () => ({ seatNumber: 'A1', status: 'locked' })),
      t.mock.method(Seat, 'updateMany', async () => ({ modifiedCount: 1 })),
      t.mock.method(AuditLog, 'create', async () => ({}))
    );
    const lockOutcome = await new Promise((resolve) => {
      lockSeats(
        { body: { tripId: 'trip-1', seatNumbers: ['A1'] }, user: { _id: 'cust-1', role: 'customer' } },
        { status(c) { this.statusCode = c; return this; }, json(b) { resolve({ statusCode: this.statusCode, body: b }); } },
        (err) => resolve({ error: err })
      );
    });
    assert.equal(lockOutcome.statusCode, 200);
    assert.deepEqual(lockOutcome.body.data.lockedSeats, ['A1']);

    const releaseOutcome = await new Promise((resolve) => {
      releaseSeats(
        { body: { tripId: 'trip-1', seatNumbers: ['A1'] }, user: { _id: 'cust-1', role: 'customer' } },
        { status(c) { this.statusCode = c; return this; }, json(b) { resolve({ statusCode: this.statusCode, body: b }); } },
        (err) => resolve({ error: err })
      );
    });
    assert.equal(releaseOutcome.statusCode, 200);
    assert.equal(releaseOutcome.body.data.releasedCount, 1);
  });
});
