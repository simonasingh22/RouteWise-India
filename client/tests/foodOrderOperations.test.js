import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFoodManagementApi } from '../src/services/foodManagementApi.js';
import { createManagementAsyncCoordinator } from '../src/utils/foodManagementController.js';
import {
  canUserManageFoodOrder,
  getManagedOrderLifecycleInfo,
  getManagedOrderPaymentInfo,
  normalizeManagementPagination,
  resolveReconciliationContinuation,
  validatePaymentWaiverReason,
} from '../src/utils/foodManagementHelpers.js';
import {
  buildInitialReconcileRequest,
  buildOrdersScopeKey,
  buildReconciliationDisplaySummary,
  evaluateOrderUncertaintyResolution,
  executeOrderOperation,
  executeReconciliationStep,
  mergeAuthoritativeOrderUpdate,
  validateOrderStatusReason,
} from '../src/utils/foodOrderOperationsController.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_SRC_DIR = path.resolve(__dirname, '../src');

const OP_A = '65f9a000000000000000000a';
const OP_B = '65f9a000000000000000000b';
const PARTNER_A = '65f9b000000000000000001a';
const PARTNER_B = '65f9b000000000000000001b';
const PARTNER_PLATFORM = '65f9b000000000000000001f';
const BOOKING_1 = '65f9c0000000000000000021';
const TRIP_1 = '65f9d0000000000000000031';
const STOP_1 = '65f9e0000000000000000041';
const ORDER_1 = '65f9f0000000000000000051';
const ORDER_2 = '65f9f0000000000000000052';
const CURSOR_1 = '65f9f0000000000000000091';
const CURSOR_DIAG = '65f9f0000000000000000099';

const ADMIN_USER = { _id: 'uAdmin', role: 'admin' };
const OP_A_USER = { _id: 'uOpA', role: 'operator', operatorId: { _id: OP_A, name: 'GreenLine' } };
const OP_B_USER = { _id: 'uOpB', role: 'operator', operatorId: OP_B };

const makeOrder = (overrides = {}) => ({
  _id: ORDER_1,
  orderCode: 'FOOD-20261208-AB12',
  bookingId: {
    _id: BOOKING_1,
    pnr: 'BUS-20261208-XYZ1',
    bookingStatus: 'confirmed',
    paymentStatus: 'paid',
    cancellation: { isCancelled: false },
  },
  tripId: {
    _id: TRIP_1,
    departureDate: '2026-12-20T00:00:00.000Z',
    departureTime: '08:00',
    status: 'scheduled',
  },
  foodStopId: { _id: STOP_1, stopName: 'Neemrana Plaza', city: 'Neemrana', stopOrder: 2 },
  partnerId: { _id: PARTNER_A, name: 'GreenLine Cafe', operatorId: OP_A },
  pickupStopSnapshot: { stopName: 'Neemrana Plaza', city: 'Neemrana', landmark: 'Bay 1' },
  items: [{ menuItemId: 'm1', itemName: 'Veg Thali', unitPrice: 180, quantity: 2, lineTotal: 360 }],
  totalAmount: 360,
  status: 'pending',
  paymentMethod: 'pay_at_pickup',
  paymentStatus: 'unpaid',
  statusHistory: [],
  ...overrides,
});

function createStubHttpClient(responses = []) {
  const calls = [];
  let idx = 0;

  const request = (method) => async (url, dataOrConfig, maybeConfig) => {
    calls.push({ method, url, dataOrConfig, maybeConfig });
    const next = responses[idx] ?? responses[responses.length - 1];
    idx += 1;
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next({ method, url, dataOrConfig, maybeConfig }) : next;
  };

  return {
    calls,
    client: {
      get: request('get'),
      post: request('post'),
      put: request('put'),
      patch: request('patch'),
      delete: request('delete'),
    },
  };
}

describe('Phase 2B.7.5 Admin/Operator Food Order Operations, Pickup Settlement & Reconciliation', () => {
  describe('1. Order Listing, Filters, Ownership & Snapshot Preservation', () => {
    it('calls exact GET /food/orders endpoint with supported filters only and preserves populated refs on patch merge', async () => {
      const populatedOrder = makeOrder();
      const { calls, client } = createStubHttpClient([
        {
          data: {
            success: true,
            data: {
              orders: [populatedOrder],
              pagination: { total: 42, page: 1, limit: 20, totalPages: 3 },
            },
          },
        },
      ]);
      const api = createFoodManagementApi(client);

      const res = await api.listManagedFoodOrders({
        page: 1,
        limit: 20,
        status: 'pending',
        partnerId: PARTNER_A,
        tripId: TRIP_1,
        date: '2026-12-20',
        operatorId: null,
        search: 'ignored_unsupported_param',
      });

      assert.equal(res.data.orders.length, 1);
      assert.equal(calls[0].method, 'get');
      assert.equal(calls[0].url, '/food/orders');
      assert.deepEqual(calls[0].dataOrConfig.params, {
        page: 1,
        limit: 20,
        status: 'pending',
        partnerId: PARTNER_A,
        tripId: TRIP_1,
        date: '2026-12-20',
        operatorId: 'null',
      });
      assert.equal(calls.length, 1, 'Listing must never trigger N+1 order/partner/trip requests');

      const pag = normalizeManagementPagination(res.data.pagination, { fallbackLimit: 20 });
      assert.equal(pag.totalPages, 3);
      assert.equal(pag.hasNextPage, true);

      // Merging unpopulated PATCH order must retain populated display fields & item snapshots
      const unpopulatedPatchReturn = {
        _id: ORDER_1,
        bookingId: BOOKING_1,
        tripId: TRIP_1,
        partnerId: PARTNER_A,
        foodStopId: STOP_1,
        status: 'accepted',
        paymentStatus: 'unpaid',
      };
      const merged = mergeAuthoritativeOrderUpdate(populatedOrder, unpopulatedPatchReturn);
      assert.equal(merged.status, 'accepted');
      assert.equal(merged.bookingId.pnr, 'BUS-20261208-XYZ1');
      assert.equal(merged.partnerId.name, 'GreenLine Cafe');
      assert.equal(merged.items[0].unitPrice, 180);
    });

    it('enforces partner-based ownership cleanly (Admin global vs Operator own company; rejects platform, foreign & unknown)', () => {
      const ownOrder = makeOrder({ partnerId: { _id: PARTNER_A, name: 'Cafe A', operatorId: OP_A } });
      const foreignOrder = makeOrder({ partnerId: { _id: PARTNER_B, name: 'Cafe B', operatorId: OP_B } });
      const platformOrder = makeOrder({ partnerId: { _id: PARTNER_PLATFORM, name: 'Admin Cafe', operatorId: null } });
      const unpopulatedPartner = makeOrder({ partnerId: PARTNER_A });
      const missingPartnerOwner = makeOrder({ partnerId: { _id: PARTNER_A, name: 'Corrupt' } });

      assert.equal(canUserManageFoodOrder(ADMIN_USER, ownOrder).allowed, true);
      assert.equal(canUserManageFoodOrder(ADMIN_USER, platformOrder).allowed, true);
      assert.equal(canUserManageFoodOrder(ADMIN_USER, foreignOrder).allowed, true);

      assert.equal(canUserManageFoodOrder(OP_A_USER, ownOrder).allowed, true);
      assert.equal(canUserManageFoodOrder(OP_A_USER, foreignOrder).allowed, false);
      assert.equal(canUserManageFoodOrder(OP_A_USER, platformOrder).allowed, false);
      assert.equal(canUserManageFoodOrder(OP_A_USER, unpopulatedPartner).allowed, false);
      assert.equal(canUserManageFoodOrder(OP_A_USER, missingPartnerOwner).allowed, false);
      assert.equal(canUserManageFoodOrder(OP_B_USER, ownOrder).allowed, false);
    });
  });

  describe('2. Lifecycle Transitions, Parent Restrictions & Status Reason Validation', () => {
    it('allows only sequential partner transitions, blocks terminal/unknown states, and enforces parent booking/trip checks', () => {
      assert.deepEqual(
        getManagedOrderLifecycleInfo(makeOrder({ status: 'pending' }), { user: OP_A_USER }).permittedTargets,
        ['accepted', 'rejected']
      );
      assert.deepEqual(
        getManagedOrderLifecycleInfo(makeOrder({ status: 'accepted' }), { user: OP_A_USER }).permittedTargets,
        ['preparing']
      );
      assert.deepEqual(
        getManagedOrderLifecycleInfo(makeOrder({ status: 'preparing' }), { user: OP_A_USER }).permittedTargets,
        ['ready_for_pickup']
      );
      assert.deepEqual(
        getManagedOrderLifecycleInfo(makeOrder({ status: 'ready_for_pickup', paymentStatus: 'paid_at_pickup' }), { user: OP_A_USER }).permittedTargets,
        ['picked_up']
      );

      for (const terminal of ['picked_up', 'rejected', 'cancelled']) {
        const info = getManagedOrderLifecycleInfo(makeOrder({ status: terminal }), { user: ADMIN_USER });
        assert.equal(info.isTerminal, true);
        assert.deepEqual(info.permittedTargets, []);
      }

      const unknown = getManagedOrderLifecycleInfo(makeOrder({ status: 'weird_state' }), { user: ADMIN_USER });
      assert.equal(unknown.isKnownStatus, false);
      assert.deepEqual(unknown.permittedTargets, []);

      // Parent cancelled booking/trip or unpopulated parent refs fail closed
      const cancelledTripOrder = makeOrder({
        status: 'accepted',
        tripId: { _id: TRIP_1, status: 'cancelled' },
      });
      assert.deepEqual(getManagedOrderLifecycleInfo(cancelledTripOrder, { user: ADMIN_USER }).permittedTargets, []);

      const missingParentOrder = makeOrder({ status: 'accepted', bookingId: BOOKING_1 });
      assert.equal(getManagedOrderLifecycleInfo(missingParentOrder, { user: ADMIN_USER }).parentStatusKnown, false);
      assert.deepEqual(getManagedOrderLifecycleInfo(missingParentOrder, { user: ADMIN_USER }).permittedTargets, []);

      assert.equal(validateOrderStatusReason('Out of paneer').isValid, true);
      assert.equal(validateOrderStatusReason('R'.repeat(201)).isValid, false);
    });

    it('sends exact PATCH status payload, verifies identity, and detects filter-exit cleanly without claiming deletion', async () => {
      const { calls, client } = createStubHttpClient([
        {
          data: {
            success: true,
            data: { order: { _id: ORDER_1, status: 'accepted', paymentStatus: 'unpaid' } },
          },
        },
        {
          data: {
            success: true,
            data: { orders: [], pagination: { total: 0, page: 1, limit: 20, totalPages: 0 } },
          },
        },
      ]);
      const api = createFoodManagementApi(client);
      const coord = createManagementAsyncCoordinator();
      const scope = buildOrdersScopeKey(OP_A_USER);
      coord.setScope(scope);

      const order = makeOrder({ status: 'pending' });
      const res = await executeOrderOperation({
        coordinator: coord,
        scopeKey: scope,
        order,
        actionLabel: 'Accept',
        expectedCheck: (o) => o.status === 'accepted',
        mutateFn: () => api.updateFoodOrderStatus(ORDER_1, { status: 'accepted', reason: 'Confirmed' }),
        refreshFn: () => api.listManagedFoodOrders({ status: 'pending' }),
      });

      assert.equal(res.ok, true);
      assert.equal(res.kind, 'committed');
      assert.equal(calls[0].method, 'patch');
      assert.equal(calls[0].url, `/food/orders/${ORDER_1}/status`);
      assert.deepEqual(calls[0].dataOrConfig, { status: 'accepted', reason: 'Confirmed' });

      const resolution = evaluateOrderUncertaintyResolution({
        expectedStatus: 'accepted',
        refreshedOrders: [],
        orderId: ORDER_1,
        activeFilters: { status: 'pending' },
      });
      assert.equal(resolution.resolved, false);
      assert.equal(resolution.outcome, 'not_in_view');
      assert.match(resolution.message, /active filter/i);
    });
  });

  describe('3. Pay-at-Pickup Confirmation, Payment Waiver & Pickup Eligibility', () => {
    it('enforces payment/waiver prerequisites, waiver reason bounds, idempotent responses, and unpaid pickup blocking', async () => {
      const notReady = makeOrder({ status: 'preparing', paymentStatus: 'unpaid' });
      assert.equal(getManagedOrderPaymentInfo(notReady, { user: ADMIN_USER }).canConfirmPayment, false);
      assert.equal(getManagedOrderPaymentInfo(notReady, { user: ADMIN_USER }).canWaivePayment, false);

      const readyUnpaid = makeOrder({ status: 'ready_for_pickup', paymentStatus: 'unpaid' });
      assert.equal(getManagedOrderPaymentInfo(readyUnpaid, { user: ADMIN_USER }).canConfirmPayment, true);
      assert.equal(getManagedOrderPaymentInfo(readyUnpaid, { user: ADMIN_USER }).canWaivePayment, true);
      assert.deepEqual(getManagedOrderLifecycleInfo(readyUnpaid, { user: ADMIN_USER }).permittedTargets, []);

      const readyPaid = makeOrder({ status: 'ready_for_pickup', paymentStatus: 'paid_at_pickup' });
      assert.equal(getManagedOrderPaymentInfo(readyPaid, { user: ADMIN_USER }).canConfirmPayment, false);
      assert.equal(getManagedOrderPaymentInfo(readyPaid, { user: ADMIN_USER }).canWaivePayment, false);
      assert.deepEqual(getManagedOrderLifecycleInfo(readyPaid, { user: ADMIN_USER }).permittedTargets, ['picked_up']);

      const readyWaived = makeOrder({ status: 'ready_for_pickup', paymentStatus: 'waived' });
      assert.deepEqual(getManagedOrderLifecycleInfo(readyWaived, { user: ADMIN_USER }).permittedTargets, ['picked_up']);

      assert.equal(validatePaymentWaiverReason('ab').isValid, false);
      assert.equal(validatePaymentWaiverReason('abc').isValid, true);
      assert.equal(validatePaymentWaiverReason('W'.repeat(201)).isValid, false);

      const { calls, client } = createStubHttpClient([
        {
          data: {
            success: true,
            data: { order: { _id: ORDER_1, status: 'ready_for_pickup', paymentStatus: 'paid_at_pickup' }, alreadyPaid: true },
          },
        },
        {
          data: {
            success: true,
            data: { order: { _id: ORDER_2, status: 'ready_for_pickup', paymentStatus: 'waived', waivedReason: 'Delayed food' }, alreadyWaived: true },
          },
        },
      ]);
      const api = createFoodManagementApi(client);

      const paidRes = await api.confirmPickupPayment(ORDER_1);
      assert.equal(calls[0].method, 'post');
      assert.equal(calls[0].url, `/food/orders/${ORDER_1}/payment`);
      assert.equal(paidRes.data.alreadyPaid, true);
      assert.notEqual(paidRes.data.order.status, 'picked_up', 'Confirming payment must NOT auto-complete pickup');

      const waiveRes = await api.waivePickupPayment(ORDER_2, '  Delayed food  ');
      assert.equal(calls[1].method, 'post');
      assert.equal(calls[1].url, `/food/orders/${ORDER_2}/payment/waive`);
      assert.deepEqual(calls[1].dataOrConfig, { reason: 'Delayed food' });
      assert.equal(waiveRes.data.alreadyWaived, true);
    });
  });

  describe('4. Per-Order Concurrency Lock, Stale-Response Protection & Uncertainty', () => {
    it('shares one lock across payment, waiver & lifecycle for an order while allowing independent orders', async () => {
      const coord = createManagementAsyncCoordinator();
      const scope = buildOrdersScopeKey(ADMIN_USER);
      coord.setScope(scope);

      const order1 = makeOrder({ _id: ORDER_1, status: 'ready_for_pickup', paymentStatus: 'unpaid' });
      const order2 = makeOrder({ _id: ORDER_2, status: 'pending', paymentStatus: 'unpaid' });

      let finishPay;
      const payPromise = executeOrderOperation({
        coordinator: coord,
        scopeKey: scope,
        order: order1,
        mutateFn: () =>
          new Promise((resolve) => {
            finishPay = () =>
              resolve({ data: { order: { _id: ORDER_1, status: 'ready_for_pickup', paymentStatus: 'paid_at_pickup' } } });
          }),
      });

      // Conflicting waive & pickup on same order1 MUST be blocked synchronously
      const concurrentWaive = await executeOrderOperation({
        coordinator: coord,
        scopeKey: scope,
        order: order1,
        mutateFn: async () => ({ data: { order: { _id: ORDER_1 } } }),
      });
      const concurrentPickup = await executeOrderOperation({
        coordinator: coord,
        scopeKey: scope,
        order: order1,
        mutateFn: async () => ({ data: { order: { _id: ORDER_1, status: 'picked_up' } } }),
      });
      assert.equal(concurrentWaive.kind, 'blocked_in_flight');
      assert.equal(concurrentPickup.kind, 'blocked_in_flight');

      // Independent order2 CAN proceed concurrently without contention
      const independentAccept = await executeOrderOperation({
        coordinator: coord,
        scopeKey: scope,
        order: order2,
        expectedCheck: (o) => o.status === 'accepted',
        mutateFn: async () => ({ data: { order: { _id: ORDER_2, status: 'accepted' } } }),
      });
      assert.equal(independentAccept.ok, true);

      finishPay();
      const payRes = await payPromise;
      assert.equal(payRes.ok, true);
      assert.equal(coord.isLocked(`food-order:${ORDER_1}`), false);
    });

    it('handles uncertain network/malformed/mismatched-ID mutations, refresh-failure separation, and stale GET/unmount', async () => {
      const coord = createManagementAsyncCoordinator();
      const scope = buildOrdersScopeKey(ADMIN_USER);
      coord.setScope(scope);
      const order = makeOrder({ status: 'pending' });

      let attempts = 0;
      const netErr = await executeOrderOperation({
        coordinator: coord,
        scopeKey: scope,
        order,
        mutateFn: async () => {
          attempts += 1;
          throw Object.assign(new Error('Network Timeout'), { status: null });
        },
      });
      assert.equal(attempts, 1, 'Never auto-retry mutations');
      assert.equal(netErr.uncertainOutcome, true);
      assert.equal(coord.isLocked(`food-order:${ORDER_1}`), false);

      // Mismatched returned order identity must be treated as uncertain
      const wrongIdRes = await executeOrderOperation({
        coordinator: coord,
        scopeKey: scope,
        order,
        mutateFn: async () => ({ data: { order: { _id: ORDER_2, status: 'accepted' } } }),
      });
      assert.equal(wrongIdRes.ok, false);
      assert.equal(wrongIdRes.uncertainOutcome, true);

      // Mutation succeeds, refresh fails -> separated cleanly
      const partialRefreshFail = await executeOrderOperation({
        coordinator: coord,
        scopeKey: scope,
        order,
        expectedCheck: (o) => o.status === 'accepted',
        mutateFn: async () => ({ data: { order: { _id: ORDER_1, status: 'accepted' } } }),
        refreshFn: async () => {
          throw Object.assign(new Error('Gateway Timeout'), { status: 504 });
        },
      });
      assert.equal(partialRefreshFail.ok, true);
      assert.equal(partialRefreshFail.mutationCommitted, true);
      assert.equal(partialRefreshFail.refreshed, false);
      assert.match(partialRefreshFail.refreshError, /Gateway Timeout/i);

      // Older GET returning after mutation must be discarded as stale, and unmount deactivates scope
      let resolveOldGet;
      const staleGet = coord.runRead({
        scopeKey: scope,
        fetchFn: () =>
          new Promise((resolve) => {
            resolveOldGet = () => resolve({ data: { orders: [] } });
          }),
      });
      await coord.runMutation({
        lockKey: 'bump',
        scopeKey: scope,
        mutateFn: async () => ({ data: {} }),
      });
      resolveOldGet();
      assert.equal((await staleGet).kind, 'stale');

      coord.deactivate();
      assert.equal(coord.isCurrent(scope), false);
      coord.activate(scope);
      assert.equal(coord.isCurrent(scope), true);
    });
  });

  describe('5. Cancellation Reconciliation Request Validation, Continuations & Concurrency', () => {
    it('enforces Admin global confirmation vs Operator company scope, budget bounds, and strict continuation precedence', () => {
      const adminGlobal = buildInitialReconcileRequest({ isAdmin: true });
      assert.equal(adminGlobal.valid, true);
      assert.equal(adminGlobal.requiresGlobalConfirmation, true);
      assert.equal(adminGlobal.scopeKind, 'admin_global');
      assert.deepEqual(adminGlobal.payload, {
        batchSize: 50,
        maxPages: 10,
        maxDurationMs: 8000,
      });

      const opCompany = buildInitialReconcileRequest({ isAdmin: false });
      assert.equal(opCompany.valid, true);
      assert.equal(opCompany.requiresGlobalConfirmation, false);
      assert.equal(opCompany.scopeKind, 'operator_company');

      assert.equal(buildInitialReconcileRequest({ isAdmin: true, batchSize: 201 }).valid, false);
      assert.equal(buildInitialReconcileRequest({ isAdmin: true, maxPages: 21 }).valid, false);
      assert.equal(buildInitialReconcileRequest({ isAdmin: true, maxDurationMs: 15001 }).valid, false);
      assert.equal(buildInitialReconcileRequest({ isAdmin: true, bookingId: 'bad-id' }).valid, false);

      // Mandatory restart ALWAYS overrides contradictory forward signals and clears cursors
      const restartSummary = buildReconciliationDisplaySummary(
        {
          processedCount: 10,
          scannedOrders: 10,
          eligibleCount: 4,
          cancelledCount: 2,
          failedCount: 2,
          eligibleRemainingCount: 2,
          scanRemainingCount: 15,
          retryFromStartRequired: true,
          diagnosticNextCursor: CURSOR_DIAG,
          nextCursor: CURSOR_DIAG,
          continuationActions: ['restart_from_start', 'continue_forward'],
          incomplete: true,
          continuationRequired: true,
        },
        { currentScope: { tripId: TRIP_1 }, batchSize: 50, maxPages: 10, maxDurationMs: 8000 }
      );
      assert.equal(restartSummary.resolution.valid, true);
      assert.equal(restartSummary.resolution.action, 'restart_from_start');
      assert.deepEqual(restartSummary.resolution.requestPayload, {
        tripId: TRIP_1,
        batchSize: 50,
        maxPages: 10,
        maxDurationMs: 8000,
        afterOrderId: null,
        retryBeforeCursor: false,
      });

      // Retry before cursor strictly uses retryBeforeCursorCursor (never diagnosticNextCursor)
      const retryRes = resolveReconciliationContinuation(
        {
          retryFromStartRequired: false,
          retryBeforeCursor: true,
          retryBeforeCursorCursor: CURSOR_1,
          diagnosticNextCursor: CURSOR_DIAG,
          continuationActions: ['retry_before_cursor', 'continue_forward'],
        },
        { currentScope: { bookingId: BOOKING_1 } }
      );
      assert.equal(retryRes.valid, true);
      assert.equal(retryRes.action, 'retry_before_cursor');
      assert.equal(retryRes.requestPayload.afterOrderId, CURSOR_1);
      assert.equal(retryRes.requestPayload.retryBeforeCursor, true);

      // Forward continuation
      const forwardRes = resolveReconciliationContinuation({
        hasMoreToScan: true,
        nextCursor: CURSOR_1,
        continuationActions: ['continue_forward'],
      });
      assert.equal(forwardRes.valid, true);
      assert.equal(forwardRes.action, 'continue_forward');
      assert.equal(forwardRes.requestPayload.afterOrderId, CURSOR_1);
      assert.equal(forwardRes.requestPayload.retryBeforeCursor, false);

      // Reject incomplete/missing cursor/unknown action/diagnostic-only states (no false completion on HTTP 200)
      assert.equal(
        resolveReconciliationContinuation({
          incomplete: true,
          nextCursor: null,
          continuationActions: [],
        }).valid,
        false
      );
      assert.equal(
        resolveReconciliationContinuation({
          hasMoreToScan: true,
          nextCursor: null,
          diagnosticNextCursor: CURSOR_DIAG,
          continuationActions: ['continue_forward'],
        }).valid,
        false
      );
      assert.equal(
        resolveReconciliationContinuation({
          continuationActions: ['hacked_action'],
        }).valid,
        false
      );
    });

    it('enforces single reconciliation lock, scope-change invalidation, interrupted uncertainty & refresh separation', async () => {
      const coord = createManagementAsyncCoordinator();
      const scope = buildOrdersScopeKey(OP_A_USER);
      coord.setScope(scope);

      // Changing snapshot scope invalidates continuation
      const scopeChangedRes = await executeReconciliationStep({
        coordinator: coord,
        scopeKey: scope,
        snapshotScopeKey: 'changed-scope',
        requestPayload: { batchSize: 50 },
        reconcileFn: async () => ({}),
      });
      assert.equal(scopeChangedRes.kind, 'stale_scope');

      // Interrupted reconciliation indicates partial work uncertainty cleanly
      const interrupted = await executeReconciliationStep({
        coordinator: coord,
        scopeKey: scope,
        snapshotScopeKey: scope,
        requestPayload: { batchSize: 50 },
        reconcileFn: async () => {
          throw Object.assign(new Error('Socket hang up'), { status: null });
        },
      });
      assert.equal(interrupted.ok, false);
      assert.equal(interrupted.partialWorkUncertain, true);
      assert.equal(coord.isLocked('food-orders-reconcile'), false);

      // Concurrent lock prevents duplicate sweeps
      let finishSweep;
      const sweepPromise = executeReconciliationStep({
        coordinator: coord,
        scopeKey: scope,
        snapshotScopeKey: scope,
        requestPayload: { batchSize: 50 },
        reconcileFn: () =>
          new Promise((resolve) => {
            finishSweep = () =>
              resolve({
                data: {
                  reconciliation: {
                    processedCount: 2,
                    cancelledCount: 2,
                    failedCount: 0,
                    continuationActions: [],
                    incomplete: false,
                  },
                },
              });
          }),
        refreshFn: async () => {
          throw Object.assign(new Error('Order refresh failed'), { status: 500 });
        },
      });

      const secondSweep = await executeReconciliationStep({
        coordinator: coord,
        scopeKey: scope,
        snapshotScopeKey: scope,
        requestPayload: { batchSize: 50 },
        reconcileFn: async () => ({}),
      });
      assert.equal(secondSweep.kind, 'blocked_in_flight');

      finishSweep();
      const sweepOutcome = await sweepPromise;
      assert.equal(sweepOutcome.ok, true);
      assert.equal(sweepOutcome.refreshed, false);
      assert.match(sweepOutcome.refreshError, /Order refresh failed/i);
      assert.equal(coord.isLocked('food-orders-reconcile'), false);
    });
  });

  describe('6. Protected Route Activation & Passenger Detail Boundary', () => {
    it('registers /admin/food/orders cleanly, activates all 3 modules, and never misuses passenger order detail endpoints', async () => {
      const appSrc = await fs.readFile(path.join(CLIENT_SRC_DIR, 'App.jsx'), 'utf8');
      const navSrc = await fs.readFile(
        path.join(CLIENT_SRC_DIR, 'components/admin/food/AdminFoodNav.jsx'),
        'utf8'
      );
      const landingSrc = await fs.readFile(
        path.join(CLIENT_SRC_DIR, 'pages/admin/FoodManagementLandingPage.jsx'),
        'utf8'
      );
      const ordersPageSrc = await fs.readFile(
        path.join(CLIENT_SRC_DIR, 'pages/admin/FoodOrdersOperationsPage.jsx'),
        'utf8'
      );

      const ordersIdx = appSrc.indexOf('path="/admin/food/orders"');
      const wildcardIdx = appSrc.indexOf('path="/admin/food/*"');
      assert.ok(ordersIdx > -1, 'App.jsx must register /admin/food/orders');
      assert.ok(wildcardIdx > ordersIdx, '/admin/food/orders must precede /admin/food/*');
      assert.match(
        appSrc,
        /path="\/admin\/food\/orders"[\s\S]*?<ProtectedRoute allowedRoles=\{\['admin', 'operator'\]\}>[\s\S]*?<FoodOrdersOperationsPage \/>/
      );

      assert.ok(navSrc.includes("'/admin/food/catalog'"));
      assert.ok(navSrc.includes("'/admin/food/trips'"));
      assert.ok(navSrc.includes("'/admin/food/orders'"));
      assert.match(landingSrc, /Open Food Orders/);
      assert.match(landingSrc, /Open Food Catalog/);
      assert.match(landingSrc, /Open Trip Food Config/);

      // Ensure management UI never imports or calls passenger foodApi detail GET endpoints
      assert.equal(ordersPageSrc.includes('getMyFoodOrder'), false);
      assert.equal(ordersPageSrc.includes('foodApi'), false);
    });
  });
});
