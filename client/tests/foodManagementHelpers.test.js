import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canUserManageFoodOrder,
  canUserManageFoodPartner,
  getManagedOrderLifecycleInfo,
  getManagedOrderPaymentInfo,
  getPartnerOwnershipInfo,
  getUserOperatorCompanyId,
  normalizeManagementPagination,
  resolveReconciliationContinuation,
  shouldShowOperatorOwnershipSelector,
  validateFoodPartnerPayload,
  validateFoodStopPayload,
  validateMenuItemPayload,
  validatePaymentWaiverReason,
  validateTripFoodConfigPayload,
} from '../src/utils/foodManagementHelpers.js';
import { createManagementAsyncCoordinator } from '../src/utils/foodManagementController.js';

const ID_1 = '65f900000000000000000001';
const ID_2 = '65f900000000000000000002';
const ID_3 = '65f900000000000000000003';
const ID_4 = '65f900000000000000000004';

const ADMIN_USER = { _id: 'uAdmin', role: 'admin' };
const OP_A_USER = { _id: 'uOpA', role: 'operator', operatorId: { _id: ID_1, name: 'GreenLine' } };
const OP_B_USER = { _id: 'uOpB', role: 'operator', operatorId: ID_2 };
const CUSTOMER_USER = { _id: 'uCust', role: 'customer' };

describe('Phase 2B.7.2 Admin/Operator Food Management Helpers & Coordinator', () => {
  it('normalizes both pagination.pages and pagination.totalPages without fabricating pages', () => {
    const stopsPage = normalizeManagementPagination({ total: 45, page: 2, limit: 20, pages: 3 });
    assert.deepEqual(stopsPage, {
      total: 45,
      page: 2,
      limit: 20,
      totalPages: 3,
      hasPrevPage: true,
      hasNextPage: true,
    });

    const ordersEmpty = normalizeManagementPagination({ total: 0, page: 1, limit: 20, totalPages: 1 });
    assert.equal(ordersEmpty.totalPages, 0);
    assert.equal(ordersEmpty.hasNextPage, false);
    assert.equal(ordersEmpty.hasPrevPage, false);

    const missing = normalizeManagementPagination(null, { fallbackLimit: 10 });
    assert.deepEqual(missing, {
      total: 0,
      page: 1,
      limit: 10,
      totalPages: 0,
      hasPrevPage: false,
      hasNextPage: false,
    });
  });

  it('enforces hybrid partner and order ownership safely across admin, operator, platform, foreign, and unknown states', () => {
    assert.equal(shouldShowOperatorOwnershipSelector(ADMIN_USER), true);
    assert.equal(shouldShowOperatorOwnershipSelector(OP_A_USER), false);
    assert.equal(getUserOperatorCompanyId(OP_A_USER), ID_1);
    assert.equal(getUserOperatorCompanyId(OP_B_USER), ID_2);

    const platformPartner = { _id: 'pPlat', operatorId: null };
    const ownPartnerPop = { _id: 'pA', operatorId: { _id: ID_1, name: 'GreenLine' } };
    const ownPartnerId = { _id: 'pA2', operatorId: ID_1 };
    const foreignPartner = { _id: 'pB', operatorId: ID_2 };
    const missingOwnerPartner = { _id: 'pMissing' }; // operatorId undefined must NOT mean platform!

    assert.equal(getPartnerOwnershipInfo(platformPartner).kind, 'platform');
    assert.equal(getPartnerOwnershipInfo(missingOwnerPartner).kind, 'unknown');
    assert.equal(getPartnerOwnershipInfo(missingOwnerPartner).isPlatformWide, false);

    assert.equal(canUserManageFoodPartner(ADMIN_USER, platformPartner).allowed, true);
    assert.equal(canUserManageFoodPartner(ADMIN_USER, foreignPartner).allowed, true);

    assert.equal(canUserManageFoodPartner(OP_A_USER, ownPartnerPop).allowed, true);
    assert.equal(canUserManageFoodPartner(OP_A_USER, ownPartnerId).allowed, true);
    assert.equal(canUserManageFoodPartner(OP_A_USER, foreignPartner).allowed, false);
    assert.equal(canUserManageFoodPartner(OP_A_USER, platformPartner).allowed, false);
    assert.equal(canUserManageFoodPartner(OP_A_USER, missingOwnerPartner).allowed, false);
    assert.equal(canUserManageFoodPartner(CUSTOMER_USER, ownPartnerPop).allowed, false);

    // Order ownership validates through partnerId ownership
    assert.equal(canUserManageFoodOrder(OP_A_USER, { partnerId: ownPartnerPop }).allowed, true);
    assert.equal(canUserManageFoodOrder(OP_A_USER, { partnerId: platformPartner }).allowed, false);
    assert.equal(canUserManageFoodOrder(OP_A_USER, { partnerId: ID_3 }).allowed, false);
    assert.equal(canUserManageFoodOrder(ADMIN_USER, { partnerId: platformPartner }).allowed, true);
  });

  it('validates FoodStop against route stops and exact cutoff/string constraints', () => {
    const route = {
      _id: ID_1,
      isActive: true,
      stops: [
        { stopName: 'Lonavala Exit', city: 'Lonavala', order: 2 },
        { stopName: 'Pune Bypass', city: 'Pune', order: 3 },
      ],
    };

    const valid = validateFoodStopPayload(
      {
        routeId: ID_1,
        stopName: 'lonavala exit',
        stopOrder: 2,
        cutoffMinutesBeforeStop: 30,
        landmark: 'Toll plaza',
        pickupInstructions: 'Counter 1',
      },
      { route }
    );
    assert.equal(valid.isValid, true);
    assert.equal(valid.payload.stopName, 'Lonavala Exit');
    assert.equal(valid.payload.stopOrder, 2);

    assert.equal(
      validateFoodStopPayload({ routeId: ID_1, stopName: 'Fake Dhaba', stopOrder: 2 }, { route }).isValid,
      false
    );
    assert.equal(
      validateFoodStopPayload({ routeId: ID_1, stopName: 'Lonavala Exit', stopOrder: 2, cutoffMinutesBeforeStop: 4 }, { route }).isValid,
      false
    );
    assert.equal(
      validateFoodStopPayload({ routeId: ID_1, stopName: 'Lonavala Exit', stopOrder: 2, cutoffMinutesBeforeStop: 361 }, { route }).isValid,
      false
    );
    assert.equal(
      validateFoodStopPayload({ routeId: ID_1, stopName: 'Lonavala Exit', stopOrder: 2, cutoffMinutesBeforeStop: 5 }, { route }).isValid,
      true
    );
    assert.equal(
      validateFoodStopPayload({ routeId: ID_1, stopName: 'Lonavala Exit', stopOrder: 2, cutoffMinutesBeforeStop: 360 }, { route }).isValid,
      true
    );

    const patchStop = validateFoodStopPayload({ isActive: false }, { isUpdate: true });
    assert.equal(patchStop.isValid, true);
    assert.equal(patchStop.payload.isActive, false);
  });

  it('validates FoodPartner constraints including overnight hours, mobile regex, prepLead boundaries, and edit restrictions', () => {
    const adminPlatform = validateFoodPartnerPayload(
      {
        name: 'Night Highway Bistro',
        foodStopId: ID_1,
        operatorId: null,
        contactPhone: '9876543210',
        operatingHours: { openTime: '22:00', closeTime: '05:30' },
        prepLeadMinutes: 5,
        isAcceptingOrders: false,
      },
      { user: ADMIN_USER }
    );
    assert.equal(adminPlatform.isValid, true);
    assert.equal(adminPlatform.payload.operatorId, null);
    assert.equal(adminPlatform.payload.isAcceptingOrders, false);

    // Operator cannot set platform or foreign operatorId
    const opCreate = validateFoodPartnerPayload(
      {
        name: 'Company Kitchen',
        foodStopId: ID_1,
        operatorId: ID_2,
        prepLeadMinutes: 120,
      },
      { user: OP_A_USER }
    );
    assert.equal(opCreate.isValid, true);
    assert.equal('operatorId' in opCreate.payload, false);

    // Invalid name, phone, HH:mm, prepLeadMinutes
    assert.equal(validateFoodPartnerPayload({ name: 'A', foodStopId: ID_1 }).isValid, false);
    assert.equal(validateFoodPartnerPayload({ name: 'Cafe', foodStopId: ID_1, contactPhone: '12345' }).isValid, false);
    assert.equal(
      validateFoodPartnerPayload({ name: 'Cafe', foodStopId: ID_1, operatingHours: { openTime: '25:00', closeTime: '23:00' } }).isValid,
      false
    );
    assert.equal(validateFoodPartnerPayload({ name: 'Cafe', foodStopId: ID_1, prepLeadMinutes: 121 }).isValid, false);

    // Deactivating partner forces isAcceptingOrders: false and forbids reassigning stop/ownership
    const deactivateEdit = validateFoodPartnerPayload({ isActive: false, isAcceptingOrders: true }, { isUpdate: true });
    assert.equal(deactivateEdit.isValid, true);
    assert.equal(deactivateEdit.payload.isAcceptingOrders, false);

    assert.equal(validateFoodPartnerPayload({ foodStopId: ID_2 }, { isUpdate: true }).isValid, false);
  });

  it('validates MenuItem categories, price bounds, maxQuantity boundaries, numeric edge cases, and inactive availability', () => {
    const ok = validateMenuItemPayload({
      name: 'Masala Dosa',
      description: 'Crispy dosa with chutney',
      category: 'meals',
      isVegetarian: true,
      price: 120.555,
      maxQuantityPerOrder: 20,
      sortOrder: 0,
      isAvailable: true,
    });
    assert.equal(ok.isValid, true);
    assert.equal(ok.payload.price, 120.56);
    assert.equal(ok.payload.sortOrder, 0);

    for (const badPrice of ['', null, undefined, 0, 0.99, -5, 10000.01, Number.NaN, Infinity]) {
      assert.equal(validateMenuItemPayload({ name: 'Item', price: badPrice }).isValid, false, `Should reject price ${badPrice}`);
    }
    for (const badQty of [0, 1.5, 21, 'abc']) {
      assert.equal(validateMenuItemPayload({ name: 'Item', price: 50, maxQuantityPerOrder: badQty }).isValid, false);
    }
    assert.equal(validateMenuItemPayload({ name: 'Item', price: 50, category: 'desserts' }).isValid, false);
    assert.equal(
      validateMenuItemPayload({ isActive: false, isAvailable: true }, { isUpdate: true }).isValid,
      false
    );
    const deactivateMenu = validateMenuItemPayload({ isActive: false }, { isUpdate: true });
    assert.equal(deactivateMenu.isValid, true);
    assert.equal(deactivateMenu.payload.isAvailable, false);
  });

  it('validates Trip food opt-in configuration, duplicate stop rejection, and trip status bounds', () => {
    const trip = { _id: ID_1, routeId: ID_2, status: 'scheduled' };
    const routeStops = [
      { _id: ID_3, routeId: ID_2, isActive: true },
      { _id: ID_4, routeId: ID_2, isActive: false },
    ];

    const enableOk = validateTripFoodConfigPayload(
      { foodPreorderEnabled: true, enabledFoodStopIds: [ID_3] },
      { trip, routeStops }
    );
    assert.equal(enableOk.isValid, true);
    assert.deepEqual(enableOk.payload.enabledFoodStopIds, [ID_3]);

    const disableOk = validateTripFoodConfigPayload(
      { foodPreorderEnabled: false, enabledFoodStopIds: [ID_3] },
      { trip, routeStops }
    );
    assert.equal(disableOk.isValid, true);
    assert.deepEqual(disableOk.payload, { foodPreorderEnabled: false, enabledFoodStopIds: [] });

    // Duplicates, empty when enabled, inactive stop, and completed/cancelled trip rejected
    assert.equal(
      validateTripFoodConfigPayload({ foodPreorderEnabled: true, enabledFoodStopIds: [ID_3, ID_3] }, { trip, routeStops }).isValid,
      false
    );
    assert.equal(
      validateTripFoodConfigPayload({ foodPreorderEnabled: true, enabledFoodStopIds: [] }, { trip, routeStops }).isValid,
      false
    );
    assert.equal(
      validateTripFoodConfigPayload({ foodPreorderEnabled: true, enabledFoodStopIds: [ID_4] }, { trip, routeStops }).isValid,
      false
    );
    assert.equal(
      validateTripFoodConfigPayload(
        { foodPreorderEnabled: true, enabledFoodStopIds: [ID_3] },
        { trip: { ...trip, status: 'cancelled' }, routeStops }
      ).isValid,
      false
    );
  });

  it('evaluates food order lifecycle transitions, payment prerequisites, parent states, and waiver validation', () => {
    const baseOrder = {
      _id: 'ord1',
      status: 'pending',
      paymentMethod: 'pay_at_pickup',
      paymentStatus: 'unpaid',
      partnerId: { _id: ID_3, operatorId: ID_1 },
      bookingId: { bookingStatus: 'confirmed', cancellation: { isCancelled: false } },
      tripId: { status: 'scheduled' },
    };

    assert.deepEqual(
      getManagedOrderLifecycleInfo(baseOrder, { user: OP_A_USER }).permittedTargets,
      ['accepted', 'rejected']
    );
    assert.deepEqual(
      getManagedOrderLifecycleInfo({ ...baseOrder, status: 'accepted' }, { user: OP_A_USER }).permittedTargets,
      ['preparing']
    );
    assert.deepEqual(
      getManagedOrderLifecycleInfo({ ...baseOrder, status: 'preparing' }, { user: OP_A_USER }).permittedTargets,
      ['ready_for_pickup']
    );

    // ready_for_pickup with unpaid payment blocks picked_up, allows payment/waiver
    const readyUnpaid = { ...baseOrder, status: 'ready_for_pickup', paymentStatus: 'unpaid' };
    const readyLifecycle = getManagedOrderLifecycleInfo(readyUnpaid, { user: OP_A_USER });
    assert.deepEqual(readyLifecycle.permittedTargets, []);
    assert.match(readyLifecycle.blockedTargets.picked_up, /payment/i);
    assert.equal(getManagedOrderPaymentInfo(readyUnpaid, { user: OP_A_USER }).canConfirmPayment, true);
    assert.equal(getManagedOrderPaymentInfo(readyUnpaid, { user: OP_A_USER }).canWaivePayment, true);

    // Paid or waived allows picked_up, blocks further waiver/confirm
    const readyPaid = { ...readyUnpaid, paymentStatus: 'paid_at_pickup' };
    assert.deepEqual(
      getManagedOrderLifecycleInfo(readyPaid, { user: OP_A_USER }).permittedTargets,
      ['picked_up']
    );
    assert.equal(getManagedOrderPaymentInfo(readyPaid, { user: OP_A_USER }).canWaivePayment, false);
    assert.equal(getManagedOrderPaymentInfo(readyPaid, { user: OP_A_USER }).alreadyPaid, true);

    const readyWaived = { ...readyUnpaid, paymentStatus: 'waived' };
    assert.deepEqual(
      getManagedOrderLifecycleInfo(readyWaived, { user: OP_A_USER }).permittedTargets,
      ['picked_up']
    );
    assert.equal(getManagedOrderPaymentInfo(readyWaived, { user: OP_A_USER }).canConfirmPayment, false);

    // Terminal, unknown, cancelled parent, and missing parent verification fail safely
    for (const term of ['picked_up', 'rejected', 'cancelled', 'mystery_state']) {
      assert.deepEqual(
        getManagedOrderLifecycleInfo({ ...baseOrder, status: term }, { user: ADMIN_USER }).permittedTargets,
        []
      );
    }
    assert.deepEqual(
      getManagedOrderLifecycleInfo(
        { ...baseOrder, tripId: { status: 'cancelled' } },
        { user: ADMIN_USER }
      ).permittedTargets,
      []
    );
    assert.deepEqual(
      getManagedOrderLifecycleInfo(
        { ...baseOrder, bookingId: 'raw-id-only' },
        { user: ADMIN_USER }
      ).permittedTargets,
      []
    );

    assert.equal(validatePaymentWaiverReason('ab').isValid, false);
    assert.equal(validatePaymentWaiverReason('x'.repeat(201)).isValid, false);
    assert.equal(validatePaymentWaiverReason('  Approved comp ').reason, 'Approved comp');
    assert.equal(validatePaymentWaiverReason('  Approved comp ').isValid, true);
  });

  it('resolves reconciliation continuations strictly, preferring restart_from_start and rejecting diagnostic cursors', () => {
    const scope = { tripId: ID_1 };

    // Mandatory restart takes precedence even if continue_forward or nextCursor is present
    const conflictingRestart = resolveReconciliationContinuation(
      {
        incomplete: true,
        retryFromStartRequired: true,
        hasMoreToScan: true,
        nextCursor: ID_2,
        diagnosticNextCursor: ID_3,
        continuationActions: ['restart_from_start', 'continue_forward'],
      },
      { currentScope: scope, batchSize: 50, maxPages: 10, maxDurationMs: 8000 }
    );
    assert.equal(conflictingRestart.valid, true);
    assert.equal(conflictingRestart.action, 'restart_from_start');
    assert.deepEqual(conflictingRestart.requestPayload, {
      tripId: ID_1,
      afterOrderId: null,
      retryBeforeCursor: false,
      batchSize: 50,
      maxPages: 10,
      maxDurationMs: 8000,
    });

    // Valid retry_before_cursor uses retryBeforeCursorCursor
    const retryPre = resolveReconciliationContinuation(
      {
        incomplete: true,
        retryFromStartRequired: false,
        retryBeforeCursor: true,
        retryBeforeCursorCursor: ID_3,
        continuationActions: ['retry_before_cursor', 'continue_forward'],
      },
      { currentScope: scope }
    );
    assert.equal(retryPre.valid, true);
    assert.equal(retryPre.action, 'retry_before_cursor');
    assert.equal(retryPre.requestPayload.afterOrderId, ID_3);
    assert.equal(retryPre.requestPayload.retryBeforeCursor, true);

    // Valid forward continuation uses actionable nextCursor (NOT diagnosticNextCursor)
    const forward = resolveReconciliationContinuation(
      {
        incomplete: true,
        retryFromStartRequired: false,
        hasMoreToScan: true,
        nextCursor: ID_2,
        diagnosticNextCursor: ID_4,
        continuationActions: ['continue_forward'],
      },
      { currentScope: scope }
    );
    assert.equal(forward.valid, true);
    assert.equal(forward.action, 'continue_forward');
    assert.equal(forward.requestPayload.afterOrderId, ID_2);
    assert.equal(forward.requestPayload.retryBeforeCursor, false);

    // Reject missing actionable cursor even when diagnosticNextCursor exists
    const diagOnly = resolveReconciliationContinuation({
      incomplete: true,
      hasMoreToScan: true,
      nextCursor: null,
      diagnosticNextCursor: ID_4,
      continuationActions: ['continue_forward'],
    });
    assert.equal(diagOnly.valid, false);
    assert.equal(diagOnly.action, 'invalid');

    // Never infer completion when unresolved indicators exist with empty actions
    const falseComplete = resolveReconciliationContinuation({
      incomplete: false,
      failedCount: 2,
      continuationActions: [],
    });
    assert.equal(falseComplete.valid, false);

    // Genuine completion
    const done = resolveReconciliationContinuation({
      incomplete: false,
      continuationRequired: false,
      hasMoreToScan: false,
      retryBeforeCursor: false,
      failedCount: 0,
      eligibleRemainingCount: 0,
      budgetExhausted: false,
      continuationActions: [],
    });
    assert.equal(done.valid, true);
    assert.equal(done.isComplete, true);
    assert.equal(done.requestPayload, null);
  });

  it('coordinates locks, monotonic epochs, StrictMode reactivate, and stale-scope protection safely', async () => {
    const coord = createManagementAsyncCoordinator('admin:u1');

    // StrictMode setup -> cleanup -> re-setup keeps mounted active
    coord.activate('admin:u1');
    coord.deactivate();
    coord.activate('admin:u1');
    assert.equal(coord.getState().mounted, true);

    // Duplicate lock on same key blocked, different entity lock permitted, releases on error
    let releaseMut;
    const gate = new Promise((r) => { releaseMut = r; });

    const mut1Promise = coord.runMutation({
      lockKey: 'order:ord1:status',
      scopeKey: 'admin:u1',
      mutateFn: async () => {
        await gate;
        return { data: { order: { _id: 'ord1', status: 'accepted' } } };
      },
    });

    assert.equal(coord.isLocked('order:ord1:status'), true);
    const blocked = await coord.runMutation({
      lockKey: 'order:ord1:status',
      scopeKey: 'admin:u1',
      mutateFn: async () => ({}),
    });
    assert.equal(blocked.kind, 'blocked_in_flight');

    // Independent entity lock works concurrently
    const failIndependent = await coord.runMutation({
      lockKey: 'order:ord2:status',
      scopeKey: 'admin:u1',
      mutateFn: async () => { throw new Error('Conflict 409'); },
    });
    assert.equal(failIndependent.kind, 'error');
    assert.equal(coord.isLocked('order:ord2:status'), false);

    releaseMut();
    const mut1Res = await mut1Promise;
    assert.equal(mut1Res.ok, true);
    assert.equal(mut1Res.kind, 'committed');
    assert.equal(coord.isLocked('order:ord1:status'), false);

    // Older GET cannot overwrite newer mutation epoch
    let releaseOlderGet;
    const oldGetGate = new Promise((r) => { releaseOlderGet = r; });
    const olderGetPromise = coord.runRead({
      scopeKey: 'admin:u1',
      fetchFn: async () => {
        await oldGetGate;
        return { data: { orders: [{ status: 'pending' }] } };
      },
    });

    await coord.runMutation({
      lockKey: 'order:ord1:payment',
      scopeKey: 'admin:u1',
      mutateFn: async () => ({ data: { order: { _id: 'ord1', paymentStatus: 'paid_at_pickup' } } }),
    });

    releaseOlderGet();
    const olderGetRes = await olderGetPromise;
    assert.equal(olderGetRes.ok, false);
    assert.equal(olderGetRes.kind, 'stale');

    // Unmount or scope change invalidates in-flight response
    let releaseScopeMut;
    const scopeGate = new Promise((r) => { releaseScopeMut = r; });
    const scopedPromise = coord.runMutation({
      lockKey: 'stop:s1',
      scopeKey: 'admin:u1',
      mutateFn: async () => {
        await scopeGate;
        return { data: { foodStop: { _id: 's1' } } };
      },
    });
    coord.setScope('operator:u2');
    releaseScopeMut();
    const scopedRes = await scopedPromise;
    assert.equal(scopedRes.ok, false);
    assert.equal(scopedRes.kind, 'stale_scope');
  });
});
