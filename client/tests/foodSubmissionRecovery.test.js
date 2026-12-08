import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildScopeKey,
  executeFoodOrderSubmission,
  loadFoodSubmissionRecovery,
  persistFoodSubmissionRecovery,
  resolveSubmissionAttempt,
  restoreWorkspaceFromFoodSubmissionRecovery,
  withFoodSubmissionLock,
} from '../src/utils/foodSubmissionController.js';
import { createInitialFoodWorkspaceSelection } from '../src/utils/foodOrderHelpers.js';

const USER_ID = 'user-123';
const BOOKING_ID = 'booking-456';
const NOW = 1796724000000;
const IDEMPOTENCY_KEY = '123e4567-e89b-42d3-a456-426614174000';
const RECOVERY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

class MemoryStorage {
  values = new Map();
  failures = new Set();

  getItem(key) {
    if (this.failures.has('get')) throw new Error('Storage read denied');
    return this.values.has(key) ? this.values.get(key) : null;
  }

  setItem(key, value) {
    if (this.failures.has('set')) throw new Error('Storage write denied');
    this.values.set(key, value);
  }

  removeItem(key) {
    if (this.failures.has('remove')) throw new Error('Storage remove denied');
    this.values.delete(key);
  }
}

const createAttempt = (specialInstructions = '') => {
  const scopeKey = buildScopeKey({ bookingId: BOOKING_ID, userId: USER_ID });
  return resolveSubmissionAttempt({
    scopeKey,
    signature: 'in-memory-only-signature',
    estimatedTotal: 180,
    payload: {
      bookingId: BOOKING_ID,
      foodStopId: 'stop-1',
      partnerId: 'partner-1',
      items: [{ menuItemId: 'menu-1', quantity: 2 }],
      specialInstructions,
      paymentMethod: 'pay_at_pickup',
    },
    generateKeyFn: () => IDEMPOTENCY_KEY,
    nowMs: NOW,
  }).attempt;
};

const savedKey = (storage) => Array.from(storage.values.keys())[0];

describe('Phase 3B food submission recovery persistence', () => {
  it('restores an exact instruction-free payload scoped to its user and booking without storing free text', () => {
    const storage = new MemoryStorage();
    const attempt = createAttempt();
    const saved = persistFoodSubmissionRecovery({
      attempt,
      userId: USER_ID,
      bookingId: BOOKING_ID,
      storage,
    });

    assert.deepEqual(saved, { ok: true, replayable: true });
    const raw = storage.getItem(savedKey(storage));
    assert.equal(raw.includes('specialInstructions'), false);
    assert.equal(raw.includes('JWT'), false);

    const recovery = loadFoodSubmissionRecovery({
      userId: USER_ID,
      bookingId: BOOKING_ID,
      storage,
      nowMs: NOW + 1000,
    });
    assert.equal(recovery.kind, 'recoverable');
    assert.equal(recovery.attempt.idempotencyKey, IDEMPOTENCY_KEY);
    assert.equal(recovery.attempt.signature.includes('specialInstructions'), true);
    assert.deepEqual(recovery.attempt.payloadSnapshot, {
      bookingId: BOOKING_ID,
      foodStopId: 'stop-1',
      partnerId: 'partner-1',
      items: [{ menuItemId: 'menu-1', quantity: 2 }],
      specialInstructions: '',
      paymentMethod: 'pay_at_pickup',
      idempotencyKey: IDEMPOTENCY_KEY,
    });
    assert.equal(Object.isFrozen(recovery.attempt.payloadSnapshot), true);

    const restored = restoreWorkspaceFromFoodSubmissionRecovery(
      createInitialFoodWorkspaceSelection(),
      recovery
    );
    assert.equal(restored.selectedStopId, 'stop-1');
    assert.equal(restored.selectedPartnerId, 'partner-1');
    assert.deepEqual(
      restored.cartItems.map(({ menuItemId, quantity }) => ({ menuItemId, quantity })),
      [{ menuItemId: 'menu-1', quantity: 2 }]
    );
    assert.equal(restored.specialInstructions, '');
  });

  it('stores no free-text instructions and blocks replay when exact payload restoration is unsafe', () => {
    const storage = new MemoryStorage();
    const attempt = createAttempt('Please leave the parcel with my colleague.');
    const saved = persistFoodSubmissionRecovery({
      attempt,
      userId: USER_ID,
      bookingId: BOOKING_ID,
      storage,
    });

    assert.deepEqual(saved, { ok: true, replayable: false });
    const raw = storage.getItem(savedKey(storage));
    assert.equal(raw.includes('Please leave the parcel'), false);
    assert.equal(raw.includes('specialInstructions'), false);

    const recovery = loadFoodSubmissionRecovery({
      userId: USER_ID,
      bookingId: BOOKING_ID,
      storage,
      nowMs: NOW,
    });
    assert.equal(recovery.kind, 'blocked');
    assert.equal(recovery.attempt.status, 'uncertain');
    assert.equal(recovery.attempt.recoveryBlocked, true);
    assert.equal(recovery.attempt.idempotencyKey, IDEMPOTENCY_KEY);
    assert.equal(recovery.attempt.payloadSnapshot, null);
  });

  it('replays the persisted immutable payload after reload even when current options are unavailable', async () => {
    const storage = new MemoryStorage();
    const originalAttempt = createAttempt();
    persistFoodSubmissionRecovery({
      attempt: originalAttempt,
      userId: USER_ID,
      bookingId: BOOKING_ID,
      storage,
    });
    const recovery = loadFoodSubmissionRecovery({
      userId: USER_ID,
      bookingId: BOOKING_ID,
      storage,
      nowMs: NOW + 1000,
    });
    const workspaceState = restoreWorkspaceFromFoodSubmissionRecovery(
      createInitialFoodWorkspaceSelection(),
      recovery
    );
    const sentPayloads = [];
    const inFlightRef = { current: false };

    const result = await executeFoodOrderSubmission({
      inFlightRef,
      existingAttempt: recovery.attempt,
      bookingId: BOOKING_ID,
      userId: USER_ID,
      getCurrentScopeKey: () => buildScopeKey({ bookingId: BOOKING_ID, userId: USER_ID }),
      workspaceState,
      optionsData: { foodPreorderEnabled: false, stops: [] },
      selectedPartner: null,
      nowFn: () => NOW + 1000,
      generateKeyFn: () => {
        throw new Error('Recovery must not rotate the idempotency key.');
      },
      createOrderFn: async (payload) => {
        sentPayloads.push(payload);
        throw Object.assign(new Error('Food order cutoff time has passed.'), { status: 409 });
      },
    });

    assert.equal(result.kind, 'conflict');
    assert.deepEqual(sentPayloads, [
      {
        bookingId: BOOKING_ID,
        foodStopId: 'stop-1',
        partnerId: 'partner-1',
        items: [{ menuItemId: 'menu-1', quantity: 2 }],
        specialInstructions: '',
        paymentMethod: 'pay_at_pickup',
        idempotencyKey: IDEMPOTENCY_KEY,
      },
    ]);
  });

  it('isolates user and booking scopes and rejects mismatched, malformed, invalid, and stale records', () => {
    const storage = new MemoryStorage();
    persistFoodSubmissionRecovery({
      attempt: createAttempt(),
      userId: USER_ID,
      bookingId: BOOKING_ID,
      storage,
    });

    assert.equal(
      loadFoodSubmissionRecovery({
        userId: 'another-user',
        bookingId: BOOKING_ID,
        storage,
        nowMs: NOW,
      }).kind,
      'none'
    );
    assert.equal(
      loadFoodSubmissionRecovery({
        userId: USER_ID,
        bookingId: 'another-booking',
        storage,
        nowMs: NOW,
      }).kind,
      'none'
    );

    const key = savedKey(storage);
    const wrongScope = JSON.parse(storage.getItem(key));
    wrongScope.userId = 'another-user';
    storage.setItem(key, JSON.stringify(wrongScope));
    assert.equal(
      loadFoodSubmissionRecovery({
        userId: USER_ID,
        bookingId: BOOKING_ID,
        storage,
        nowMs: NOW,
      }).reason,
      'invalid'
    );

    storage.setItem(key, '{malformed');
    assert.equal(
      loadFoodSubmissionRecovery({
        userId: USER_ID,
        bookingId: BOOKING_ID,
        storage,
        nowMs: NOW,
      }).reason,
      'malformed'
    );

    persistFoodSubmissionRecovery({
      attempt: createAttempt(),
      userId: USER_ID,
      bookingId: BOOKING_ID,
      storage,
    });
    const stale = loadFoodSubmissionRecovery({
      userId: USER_ID,
      bookingId: BOOKING_ID,
      storage,
      nowMs: NOW + RECOVERY_MAX_AGE_MS + 1,
    });
    assert.equal(stale.kind, 'blocked');
    assert.equal(stale.reason, 'stale');
    assert.equal(stale.attempt.payloadSnapshot, null);
  });

  it('surfaces browser storage read and write failures without producing recoverable payloads', () => {
    const storage = new MemoryStorage();
    storage.failures.add('get');
    assert.equal(
      loadFoodSubmissionRecovery({
        userId: USER_ID,
        bookingId: BOOKING_ID,
        storage,
      }).kind,
      'storage_error'
    );

    storage.failures.delete('get');
    storage.failures.add('set');
    assert.equal(
      persistFoodSubmissionRecovery({
        attempt: createAttempt(),
        userId: USER_ID,
        bookingId: BOOKING_ID,
        storage,
      }).kind,
      'storage_error'
    );
  });

  it('uses a non-queued same-booking browser lock and reports when another tab owns it', async () => {
    const activeLocks = new Set();
    const lockManager = {
      async request(name, options, callback) {
        assert.equal(options.ifAvailable, true);
        if (activeLocks.has(name)) return callback(null);
        activeLocks.add(name);
        try {
          return await callback({ name });
        } finally {
          activeLocks.delete(name);
        }
      },
    };
    let releaseFirst;
    let ran = 0;
    const first = withFoodSubmissionLock({
      scopeKey: buildScopeKey({ userId: USER_ID, bookingId: BOOKING_ID }),
      lockManager,
      run: () =>
        new Promise((resolve) => {
          ran += 1;
          releaseFirst = resolve;
        }),
    });
    const second = await withFoodSubmissionLock({
      scopeKey: buildScopeKey({ userId: USER_ID, bookingId: BOOKING_ID }),
      lockManager,
      run: async () => {
        ran += 1;
      },
    });

    assert.deepEqual(second, { supported: true, acquired: false });
    assert.equal(ran, 1);
    releaseFirst('finished');
    assert.deepEqual(await first, {
      supported: true,
      acquired: true,
      result: 'finished',
    });
  });

  it('reports unsupported cross-tab locks without claiming coordination', async () => {
    const result = await withFoodSubmissionLock({
      scopeKey: buildScopeKey({ userId: USER_ID, bookingId: BOOKING_ID }),
      lockManager: {},
      run: async () => 'ran',
    });
    assert.deepEqual(result, { supported: false, acquired: true, result: 'ran' });
  });
});
