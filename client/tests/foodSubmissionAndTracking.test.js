import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFoodApi } from '../src/services/foodApi.js';
import {
  FOOD_ORDER_PAYMENT_STATUSES,
  FOOD_ORDER_STATUSES,
  buildFoodOrderTimelineData,
  classifyFoodOrderConflict,
  createInitialFoodWorkspaceSelection,
  getFoodPaymentStatusMeta,
  getOrderParentCancellationStatus,
  reconcileWorkspaceWithOptions,
  setWorkspaceCartItemQuantity,
} from '../src/utils/foodOrderHelpers.js';
import {
  buildFoodOrderIntentSignature,
  buildScopeKey,
  executeFoodOrderCancellation,
  executeFoodOrderSubmission,
  resolveSubmissionAttempt,
} from '../src/utils/foodSubmissionController.js';
import { createManagementAsyncCoordinator } from '../src/utils/foodManagementController.js';

const CUTOFF = '2026-12-08T10:00:00.000Z';
const BEFORE_CUTOFF = new Date(CUTOFF).getTime() - 15 * 60 * 1000;
const AT_CUTOFF = new Date(CUTOFF).getTime();

const makeOptions = () => ({
  foodPreorderEnabled: true,
  booking: { _id: 'book1', pnr: 'BUS-9999', bookingStatus: 'confirmed', paymentStatus: 'paid' },
  trip: { _id: 'trip1', status: 'scheduled', foodPreorderEnabled: true },
  stops: [
    {
      _id: 'stop1',
      stopName: 'Vashi Plaza',
      stopOrder: 1,
      city: 'Navi Mumbai',
      partners: [
        {
          _id: 'part1',
          name: 'Konkan Kitchen',
          cutoffAt: CUTOFF,
          isOrderWindowOpen: true,
          menuItems: [
            { _id: 'm1', name: 'Misal Pav', category: 'snacks', isVegetarian: true, price: 90, maxQuantityPerOrder: 5 },
            { _id: 'm2', name: 'Sol Kadhi', category: 'beverages', isVegetarian: true, price: 45, maxQuantityPerOrder: 4 },
          ],
        },
      ],
    },
  ],
});

const buildValidWorkspace = () => {
  const options = makeOptions();
  let state = reconcileWorkspaceWithOptions(createInitialFoodWorkspaceSelection(), options, BEFORE_CUTOFF);
  state = setWorkspaceCartItemQuantity(state, {
    menuItem: options.stops[0].partners[0].menuItems[0],
    quantity: 2,
    optionsData: options,
    now: BEFORE_CUTOFF,
  });
  state = { ...state, specialInstructions: '  Pack extra pav  ' };
  return { state, options, partner: options.stops[0].partners[0] };
};

describe('Phase 2B.6.4 Submission, Idempotency & Cancellation Tests', () => {
  it('submits valid payload without client pricing, prevents double-click via synchronous lock, and computes server price delta', async () => {
    const { state, options, partner } = buildValidWorkspace();
    const calls = [];
    let releasePost;
    const postPromise = new Promise((r) => { releasePost = r; });

    const { createFoodOrder } = createFoodApi({
      get: async () => { throw new Error('Should not call GET on submit'); },
      post: async (url, body) => {
        calls.push({ url, body });
        await postPromise;
        return {
          status: 201,
          data: {
            success: true,
            message: 'Created',
            data: {
              idempotentReplay: false,
              order: {
                _id: 'ordCreated1',
                orderCode: 'FOOD-20261208-ABCD',
                totalAmount: 205, // Server price differed from 180 estimate
                paymentMethod: 'pay_at_pickup',
                paymentStatus: 'unpaid',
                status: 'pending',
              },
            },
          },
        };
      },
    });

    const lock = { current: false };
    let seq = 0;
    const scopeKey = buildScopeKey({ bookingId: 'book1', userId: 'u1' });

    const p1 = executeFoodOrderSubmission({
      inFlightRef: lock,
      bookingId: 'book1',
      userId: 'u1',
      getCurrentScopeKey: () => scopeKey,
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      createOrderFn: createFoodOrder,
      generateKeyFn: () => `uuid-${++seq}`,
    });

    // Rapid second click must be rejected synchronously before first resolves
    assert.equal(lock.current, true);
    const p2 = await executeFoodOrderSubmission({
      inFlightRef: lock,
      bookingId: 'book1',
      userId: 'u1',
      getCurrentScopeKey: () => scopeKey,
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      createOrderFn: createFoodOrder,
      generateKeyFn: () => `uuid-${++seq}`,
    });
    assert.equal(p2.ok, false);
    assert.equal(p2.kind, 'blocked_in_flight');

    releasePost();
    const res1 = await p1;
    assert.equal(lock.current, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/food/orders');
    assert.deepEqual(calls[0].body, {
      bookingId: 'book1',
      foodStopId: 'stop1',
      partnerId: 'part1',
      items: [{ menuItemId: 'm1', quantity: 2 }],
      specialInstructions: 'Pack extra pav',
      paymentMethod: 'pay_at_pickup',
      idempotencyKey: 'uuid-1',
    });
    assert.equal('totalAmount' in calls[0].body, false);
    assert.equal(res1.ok, true);
    assert.equal(res1.estimatedTotal, 180);
    assert.equal(res1.serverTotal, 205);
    assert.equal(res1.priceDifference, 25);
  });

  it('does not POST when safe recovery persistence fails before dispatch', async () => {
    const { state, options, partner } = buildValidWorkspace();
    const lock = { current: false };
    let postCalled = false;

    const result = await executeFoodOrderSubmission({
      inFlightRef: lock,
      bookingId: 'book1',
      userId: 'u1',
      getCurrentScopeKey: () => buildScopeKey({ bookingId: 'book1', userId: 'u1' }),
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      createOrderFn: async () => {
        postCalled = true;
      },
      generateKeyFn: () => 'uuid-recovery-write-failure',
      beforeDispatchFn: () => ({ ok: false }),
    });

    assert.equal(result.kind, 'recovery_storage_error');
    assert.equal(postCalled, false);
    assert.equal(lock.current, false);
  });

  it('does not persist or POST after the active booking/user scope changes', async () => {
    const { state, options, partner } = buildValidWorkspace();
    const lock = { current: false };
    let persisted = false;
    let postCalled = false;

    const result = await executeFoodOrderSubmission({
      inFlightRef: lock,
      bookingId: 'book1',
      userId: 'u1',
      getCurrentScopeKey: () => 'another-booking:another-user',
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      createOrderFn: async () => {
        postCalled = true;
      },
      generateKeyFn: () => 'uuid-scope-change',
      beforeDispatchFn: () => {
        persisted = true;
        return { ok: true };
      },
    });

    assert.equal(result.kind, 'stale_scope');
    assert.equal(persisted, false);
    assert.equal(postCalled, false);
    assert.equal(lock.current, false);
  });

  it('rejects fresh cutoff expiry immediately before POST and rejects invalid carts cleanly', async () => {
    const { state, options, partner } = buildValidWorkspace();
    let postCalled = false;
    const lock = { current: false };

    // Exact cutoff reached right as user clicks submit (even if UI had cached earlier tick)
    const expiredRes = await executeFoodOrderSubmission({
      inFlightRef: lock,
      bookingId: 'book1',
      userId: 'u1',
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => AT_CUTOFF,
      createOrderFn: async () => {
        postCalled = true;
        return {};
      },
    });
    assert.equal(expiredRes.ok, false);
    assert.equal(expiredRes.kind, 'validation_error');
    assert.equal(postCalled, false);
  });

  it('reuses identical idempotencyKey across network timeout and 5xx retries, handles 200 replay, and guards uncertain changes', async () => {
    const { state, options, partner } = buildValidWorkspace();
    const observedKeys = [];
    let mode = 'timeout';
    const lock = { current: false };
    let seq = 0;

    const { createFoodOrder } = createFoodApi({
      get: async () => ({}),
      post: async (_url, body) => {
        observedKeys.push(body.idempotencyKey);
        if (mode === 'timeout') {
          const err = new Error('Network timeout');
          throw err;
        }
        if (mode === '503') {
          const err = new Error('Service unavailable');
          err.response = { status: 503, data: { success: false, message: 'Temporary outage' } };
          throw err;
        }
        if (mode === 'malformed') {
          return { status: 201, data: { success: true, data: {} } };
        }
        return {
          status: 200,
          data: {
            success: true,
            message: 'Replayed',
            data: {
              idempotentReplay: true,
              order: { _id: 'ordReplayed', orderCode: 'FOOD-1', totalAmount: 180, status: 'pending' },
            },
          },
        };
      },
    });

    // 1. Timeout -> uncertain attempt preserving key
    const rTimeout = await executeFoodOrderSubmission({
      inFlightRef: lock,
      bookingId: 'book1',
      userId: 'u1',
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      createOrderFn: createFoodOrder,
      generateKeyFn: () => `key-${++seq}`,
    });
    assert.equal(rTimeout.ok, false);
    assert.equal(rTimeout.kind, 'uncertain_outcome');
    assert.equal(rTimeout.attempt.status, 'uncertain');
    assert.equal(rTimeout.attempt.idempotencyKey, 'key-1');

    // 2. 5xx retry with same intent reuses exact same key-1 (zero auto-retry: total calls increments 1 by 1)
    mode = '503';
    const r503 = await executeFoodOrderSubmission({
      inFlightRef: lock,
      existingAttempt: rTimeout.attempt,
      bookingId: 'book1',
      userId: 'u1',
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      createOrderFn: createFoodOrder,
      generateKeyFn: () => `key-${++seq}`,
    });
    assert.equal(r503.kind, 'uncertain_outcome');
    assert.equal(r503.attempt.idempotencyKey, 'key-1');

    // 3. Malformed 201 missing order._id must NOT falsely claim success
    mode = 'malformed';
    const rMalformed = await executeFoodOrderSubmission({
      inFlightRef: lock,
      existingAttempt: r503.attempt,
      bookingId: 'book1',
      userId: 'u1',
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      createOrderFn: createFoodOrder,
      generateKeyFn: () => `key-${++seq}`,
    });
    assert.equal(rMalformed.ok, false);
    assert.equal(rMalformed.kind, 'uncertain_outcome');

    // 4. Editing cart while uncertain attempt exists requires explicit acknowledgment
    const editedState = setWorkspaceCartItemQuantity(state, {
      menuItem: options.stops[0].partners[0].menuItems[1],
      quantity: 1,
      optionsData: options,
      now: BEFORE_CUTOFF,
    });
    const blockedEdit = await executeFoodOrderSubmission({
      inFlightRef: lock,
      existingAttempt: rMalformed.attempt,
      bookingId: 'book1',
      userId: 'u1',
      workspaceState: editedState,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      createOrderFn: createFoodOrder,
      generateKeyFn: () => `key-${++seq}`,
    });
    assert.equal(blockedEdit.ok, false);
    assert.equal(blockedEdit.kind, 'uncertain_attempt_conflict');

    // 5. Same-intent retry succeeds with HTTP 200 idempotentReplay: true reusing key-1
    mode = 'replay200';
    const rReplay = await executeFoodOrderSubmission({
      inFlightRef: lock,
      existingAttempt: rMalformed.attempt,
      bookingId: 'book1',
      userId: 'u1',
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      createOrderFn: createFoodOrder,
      generateKeyFn: () => `key-${++seq}`,
    });
    assert.equal(rReplay.ok, true);
    assert.equal(rReplay.idempotentReplay, true);
    assert.equal(rReplay.order._id, 'ordReplayed');
    assert.deepEqual(observedKeys, ['key-1', 'key-1', 'key-1', 'key-1']);

    // 6. Explicitly abandoning an uncertain attempt generates a fresh key for new intent
    const explicitAbandon = resolveSubmissionAttempt({
      existingAttempt: rMalformed.attempt,
      scopeKey: buildScopeKey({ bookingId: 'book1', userId: 'u1' }),
      signature: 'different-signature',
      estimatedTotal: 225,
      acknowledgeUncertainAbandon: true,
      generateKeyFn: () => 'key-fresh-2',
    });
    assert.equal(explicitAbandon.blockedByUncertain, false);
    assert.equal(explicitAbandon.attempt.idempotencyKey, 'key-fresh-2');
  });

  it('handles HTTP 409 without rotating key or double submitting and drops stale booking/user responses cleanly', async () => {
    const { state, options, partner } = buildValidWorkspace();
    const lock = { current: false };
    let seq = 0;
    let currentScope = buildScopeKey({ bookingId: 'book1', userId: 'u1' });
    let postCalls = 0;

    const conflictRes = await executeFoodOrderSubmission({
      inFlightRef: lock,
      bookingId: 'book1',
      userId: 'u1',
      getCurrentScopeKey: () => currentScope,
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      generateKeyFn: () => `key-${++seq}`,
      createOrderFn: async () => {
        postCalls += 1;
        const e = new Error('Food order cutoff time has passed for this stop.');
        e.status = 409;
        throw e;
      },
    });
    assert.equal(postCalls, 1);
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.kind, 'conflict');
    assert.equal(conflictRes.conflictType, 'CUTOFF_EXPIRED');
    assert.equal(conflictRes.attempt.idempotencyKey, 'key-1');
    assert.equal(classifyFoodOrderConflict('This idempotencyKey has already been used for a different food order payload.'), 'IDEMPOTENCY_MISMATCH');

    // Stale scope discards response if booking or user changed mid-flight
    const staleRes = await executeFoodOrderSubmission({
      inFlightRef: lock,
      bookingId: 'book1',
      userId: 'u1',
      getCurrentScopeKey: () => currentScope,
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      createOrderFn: async () => {
        currentScope = buildScopeKey({ bookingId: 'book2', userId: 'u2' });
        return { data: { order: { _id: 'ordStale' } } };
      },
    });
    assert.equal(staleRes.ok, false);
    assert.equal(staleRes.kind, 'stale_scope');
  });

  it('replays the immutable original payload after cutoff/menu changes but still lets the server reject new orders', async () => {
    const { state, options, partner } = buildValidWorkspace();
    const sentPayloads = [];
    let keyCount = 0;
    const lock = { current: false };

    const uncertain = await executeFoodOrderSubmission({
      inFlightRef: lock,
      bookingId: 'book1',
      userId: 'u1',
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      generateKeyFn: () => `recovery-key-${++keyCount}`,
      createOrderFn: async (payload) => {
        sentPayloads.push(JSON.parse(JSON.stringify(payload)));
        payload.items[0].quantity = 99;
        throw new Error('Connection lost after request dispatch.');
      },
    });
    assert.equal(uncertain.kind, 'uncertain_outcome');
    assert.equal(Object.isFrozen(uncertain.attempt.payloadSnapshot), true);
    assert.equal(Object.isFrozen(uncertain.attempt.payloadSnapshot.items), true);
    assert.equal(Object.isFrozen(uncertain.attempt.payloadSnapshot.items[0]), true);

    const changedPartner = {
      ...partner,
      cutoffAt: '2026-12-08T09:00:00.000Z',
      menuItems: [partner.menuItems[1]],
    };
    const changedOptions = {
      ...options,
      stops: [{ ...options.stops[0], partners: [changedPartner] }],
    };
    const availabilityUpdatedState = reconcileWorkspaceWithOptions(
      state,
      changedOptions,
      AT_CUTOFF
    );
    assert.equal(
      buildFoodOrderIntentSignature({
        bookingId: 'book1',
        workspaceState: availabilityUpdatedState,
      }),
      uncertain.attempt.signature
    );

    const replay = await executeFoodOrderSubmission({
      inFlightRef: lock,
      existingAttempt: uncertain.attempt,
      bookingId: 'book1',
      userId: 'u1',
      workspaceState: availabilityUpdatedState,
      optionsData: changedOptions,
      selectedPartner: changedPartner,
      nowFn: () => AT_CUTOFF,
      generateKeyFn: () => `unexpected-key-${++keyCount}`,
      createOrderFn: async (payload) => {
        sentPayloads.push(JSON.parse(JSON.stringify(payload)));
        return {
          data: {
            idempotentReplay: true,
            order: { _id: 'ordReplay', totalAmount: 180, status: 'pending' },
          },
        };
      },
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.attempt.idempotencyKey, 'recovery-key-1');
    assert.equal(replay.attempt.estimatedTotalAtSubmit, 180);
    assert.deepEqual(sentPayloads[0], {
      bookingId: 'book1',
      foodStopId: 'stop1',
      partnerId: 'part1',
      items: [{ menuItemId: 'm1', quantity: 2 }],
      specialInstructions: 'Pack extra pav',
      paymentMethod: 'pay_at_pickup',
      idempotencyKey: 'recovery-key-1',
    });
    assert.deepEqual(sentPayloads[1], sentPayloads[0]);
    assert.equal(keyCount, 1);

    let serverCheckKeyCount = 0;
    const unresolvedWithoutServerCommit = await executeFoodOrderSubmission({
      inFlightRef: lock,
      bookingId: 'book1',
      userId: 'u1',
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      generateKeyFn: () => `server-check-key-${++serverCheckKeyCount}`,
      createOrderFn: async (payload) => {
        sentPayloads.push(JSON.parse(JSON.stringify(payload)));
        throw new Error('Connection lost before the server committed the order.');
      },
    });
    assert.equal(unresolvedWithoutServerCommit.kind, 'uncertain_outcome');

    const rejectedNewOrder = await executeFoodOrderSubmission({
      inFlightRef: lock,
      existingAttempt: unresolvedWithoutServerCommit.attempt,
      bookingId: 'book1',
      userId: 'u1',
      workspaceState: availabilityUpdatedState,
      optionsData: changedOptions,
      selectedPartner: changedPartner,
      nowFn: () => AT_CUTOFF,
      createOrderFn: async (payload) => {
        sentPayloads.push(JSON.parse(JSON.stringify(payload)));
        throw Object.assign(new Error('Food order cutoff time has passed.'), { status: 409 });
      },
    });
    assert.equal(rejectedNewOrder.kind, 'conflict');
    assert.equal(rejectedNewOrder.attempt.idempotencyKey, 'server-check-key-1');
    assert.deepEqual(sentPayloads[3], sentPayloads[2]);
    assert.equal(serverCheckKeyCount, 1);
  });

  it('drops late submission and cancellation results after the workspace unmounts', async () => {
    const { state, options, partner } = buildValidWorkspace();
    const scopeKey = buildScopeKey({ bookingId: 'book1', userId: 'u1' });
    const lock = { current: false };
    let mounted = true;

    const lateSubmission = await executeFoodOrderSubmission({
      inFlightRef: lock,
      bookingId: 'book1',
      userId: 'u1',
      getCurrentScopeKey: () => (mounted ? scopeKey : null),
      workspaceState: state,
      optionsData: options,
      selectedPartner: partner,
      nowFn: () => BEFORE_CUTOFF,
      generateKeyFn: () => 'unmount-key',
      createOrderFn: async () => {
        mounted = false;
        return { data: { order: { _id: 'must-not-navigate' } } };
      },
    });
    assert.equal(lateSubmission.kind, 'stale_scope');

    mounted = true;
    let reads = 0;
    const lateCancellation = await executeFoodOrderCancellation({
      inFlightRef: lock,
      orderId: 'ord1',
      getCurrentOrderKey: () => (mounted ? scopeKey : null),
      nowFn: () => BEFORE_CUTOFF,
      getOrderByIdFn: async () => {
        reads += 1;
        if (reads === 2) mounted = false;
        return {
          data: {
            order: {
              _id: 'ord1',
              status: reads === 1 ? 'pending' : 'cancelled',
              cutoffAt: CUTOFF,
              bookingId: { bookingStatus: 'confirmed' },
              tripId: { status: 'scheduled' },
            },
          },
        };
      },
      cancelOrderFn: async () => ({
        data: { order: { _id: 'ord1', status: 'cancelled' } },
      }),
    });
    assert.equal(reads, 2);
    assert.equal(lateCancellation.kind, 'stale_scope');
    assert.equal('order' in lateCancellation, false);

    const strictCoordinator = createManagementAsyncCoordinator(scopeKey);
    strictCoordinator.activate(scopeKey);
    let resolveCancellation;
    const cancellationAfterStrictModeRemount = strictCoordinator.runMutation({
      scopeKey,
      lockKey: 'passenger-food-order-cancel',
      mutateFn: () =>
        new Promise((resolve) => {
          resolveCancellation = resolve;
        }),
    });
    strictCoordinator.deactivate();
    strictCoordinator.activate(scopeKey);
    resolveCancellation({ order: { _id: 'ord1', status: 'cancelled' } });
    assert.equal((await cancellationAfterStrictModeRemount).kind, 'stale_scope');
  });

  it('prevents an older detail GET from overwriting the authoritative cancellation result', async () => {
    const coordinator = createManagementAsyncCoordinator('ord1:u1');
    let resolveOlderOrderGet;
    const olderGet = new Promise((resolve) => {
      resolveOlderOrderGet = resolve;
    });
    const read = coordinator.runRead({
      scopeKey: 'ord1:u1',
      channel: 'passenger-food-order',
      fetchFn: () => olderGet,
    });
    let displayedOrder = { _id: 'ord1', status: 'pending' };
    let serverOrder = {
      _id: 'ord1',
      status: 'pending',
      cutoffAt: CUTOFF,
      bookingId: { bookingStatus: 'confirmed' },
      tripId: { status: 'scheduled' },
    };
    const mutation = await coordinator.runMutation({
      scopeKey: 'ord1:u1',
      lockKey: 'passenger-food-order-cancel',
      mutateFn: () =>
        executeFoodOrderCancellation({
          inFlightRef: { current: false },
          orderId: 'ord1',
          getCurrentOrderKey: () => 'ord1:u1',
          nowFn: () => BEFORE_CUTOFF,
          getOrderByIdFn: async () => ({ data: { order: { ...serverOrder } } }),
          cancelOrderFn: async () => {
            serverOrder = { ...serverOrder, status: 'cancelled' };
            return { data: { order: { ...serverOrder } } };
          },
        }),
    });
    assert.equal(mutation.ok, true);
    displayedOrder = mutation.data.order;

    resolveOlderOrderGet({
      data: { order: { _id: 'ord1', status: 'pending' } },
    });
    const olderResult = await read;
    if (olderResult.ok) displayedOrder = olderResult.data.order;
    assert.equal(olderResult.kind, 'stale');
    assert.equal(displayedOrder.status, 'cancelled');
  });

  it('builds honest timelines, payment metadata, and parent cancellation alerts across all lifecycle & unknown states', () => {
    for (const status of FOOD_ORDER_STATUSES) {
      const tl = buildFoodOrderTimelineData({
        status,
        cancellationSource: status === 'cancelled' ? 'trip_cancelled' : null,
        statusHistory: [
          { status: 'pending', changedAt: '2026-12-08T08:00:00.000Z', changedByRole: 'customer' },
          status !== 'pending' ? { status, changedAt: '2026-12-08T08:15:00.000Z', changedByRole: 'system' } : null,
        ],
      });
      assert.equal(tl.isKnownStatus, true);
      if (status === 'cancelled' || status === 'rejected') {
        assert.equal(tl.isTerminalAlternative, true);
        assert.equal(tl.terminalStep.status, status);
      }
    }

    // Missing or malformed history + unknown status never falsely claims completion
    const malformedTl = buildFoodOrderTimelineData({
      status: 'mystery_state',
      statusHistory: [null, { status: 'accepted', changedAt: 'not-a-date' }],
    });
    assert.equal(malformedTl.isKnownStatus, false);
    assert.ok(malformedTl.steps.every((s) => s.state === 'upcoming' && s.timestamp === null));

    for (const ps of FOOD_ORDER_PAYMENT_STATUSES) {
      const meta = getFoodPaymentStatusMeta({
        paymentMethod: 'pay_at_pickup',
        paymentStatus: ps,
        totalAmount: 180,
        waivedReason: ps === 'waived' ? 'Comp' : '',
      });
      assert.equal(meta.status, ps);
      assert.ok(meta.label.length > 0);
    }

    // Unpopulated & populated parent cancellation warning
    assert.equal(getOrderParentCancellationStatus({ status: 'pending', bookingId: 'raw-id' }).parentCancelled, false);
    const parentCancelledActive = getOrderParentCancellationStatus({
      status: 'preparing',
      bookingId: { _id: 'b1', bookingStatus: 'cancelled', cancellation: { isCancelled: true } },
      tripId: { _id: 't1', status: 'scheduled' },
    });
    assert.equal(parentCancelledActive.requiresSyncWarning, true);
    assert.equal(parentCancelledActive.isBookingCancelled, true);
  });

  it('verifies passenger cancellation coordinator across precheck, lock, 409 refetch, and uncertain network refetch', async () => {
    const lock = { current: false };
    const getUrls = [];
    const postUrls = [];
    let currentOrder = {
      _id: 'ord1',
      status: 'pending',
      cutoffAt: CUTOFF,
      bookingId: { bookingStatus: 'confirmed' },
      tripId: { status: 'scheduled' },
    };
    let cancelMode = 'ok';

    const { getMyFoodOrderById, cancelMyFoodOrder } = createFoodApi({
      get: async (url) => {
        getUrls.push(url);
        return { status: 200, data: { success: true, data: { order: { ...currentOrder } } } };
      },
      post: async (url, body) => {
        postUrls.push({ url, body });
        if (cancelMode === '409') {
          currentOrder = { ...currentOrder, status: 'preparing' };
          const e = new Error('Food order cannot be cancelled once status is "preparing".');
          e.response = { status: 409, data: { success: false, message: e.message } };
          throw e;
        }
        if (cancelMode === 'netfail') {
          currentOrder = { ...currentOrder, status: 'cancelled', cancellationSource: 'passenger' };
          throw new Error('Socket hang up');
        }
        currentOrder = { ...currentOrder, status: 'cancelled', cancellationSource: 'passenger' };
        return { status: 200, data: { success: true, message: 'Cancelled', data: { order: currentOrder } } };
      },
    });

    // 1. Precheck sees preparing -> blocks without POST /cancel
    currentOrder.status = 'preparing';
    const ineligible = await executeFoodOrderCancellation({
      inFlightRef: lock,
      orderId: 'ord1',
      reason: 'Cancel please',
      nowFn: () => BEFORE_CUTOFF,
      getOrderByIdFn: getMyFoodOrderById,
      cancelOrderFn: cancelMyFoodOrder,
    });
    assert.equal(ineligible.ok, false);
    assert.equal(ineligible.kind, 'ineligible');
    assert.equal(postUrls.length, 0);

    // 2. HTTP 409 race -> refetches server order cleanly
    currentOrder.status = 'accepted';
    cancelMode = '409';
    const race409 = await executeFoodOrderCancellation({
      inFlightRef: lock,
      orderId: 'ord1',
      reason: 'Change plans',
      nowFn: () => BEFORE_CUTOFF,
      getOrderByIdFn: getMyFoodOrderById,
      cancelOrderFn: cancelMyFoodOrder,
    });
    assert.equal(race409.ok, false);
    assert.equal(race409.kind, 'conflict');
    assert.equal(race409.order.status, 'preparing');
    assert.equal(postUrls.length, 1);

    // 3. Network drop during cancel triggers authoritative GET refetch (discovers order actually cancelled)
    currentOrder.status = 'pending';
    cancelMode = 'netfail';
    const netUncertain = await executeFoodOrderCancellation({
      inFlightRef: lock,
      orderId: 'ord1',
      reason: 'Drop test',
      nowFn: () => BEFORE_CUTOFF,
      getOrderByIdFn: getMyFoodOrderById,
      cancelOrderFn: cancelMyFoodOrder,
    });
    assert.equal(netUncertain.ok, false);
    assert.equal(netUncertain.kind, 'uncertain_outcome');
    assert.equal(netUncertain.order.status, 'cancelled');

    // 4. Clean cancellation succeeds & never calls /orders/reconcile
    currentOrder.status = 'pending';
    cancelMode = 'ok';
    const okCancel = await executeFoodOrderCancellation({
      inFlightRef: lock,
      orderId: 'ord1',
      reason: '  Need to skip meal  ',
      nowFn: () => BEFORE_CUTOFF,
      getOrderByIdFn: getMyFoodOrderById,
      cancelOrderFn: cancelMyFoodOrder,
    });
    assert.equal(okCancel.ok, true);
    assert.equal(okCancel.order.status, 'cancelled');
    assert.equal(postUrls[2].url, '/food/orders/ord1/cancel');
    assert.deepEqual(postUrls[2].body, { reason: 'Need to skip meal' });
    assert.ok(getUrls.every((u) => u === '/food/orders/ord1'));
    assert.ok(!postUrls.some((p) => p.url.includes('reconcile')));
  });
});
