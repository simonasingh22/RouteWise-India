import { toIdString } from './foodOrderHelpers.js';
import {
  getUserOperatorCompanyId,
  isValidObjectId,
  normalizeReconcileParameters,
  ORDER_STATUS_REASON_MAX_LENGTH,
  resolveReconciliationContinuation,
} from './foodManagementHelpers.js';
import { isUncertainMutationFailure } from './foodCatalogController.js';

export const ORDER_LOCK_PREFIX = 'food-order:';
export const RECONCILE_LOCK_KEY = 'food-orders-reconcile';

export const buildOrdersScopeKey = (user) => {
  const uid = toIdString(user?._id) || 'anon';
  const role = user?.role || 'none';
  const opId = getUserOperatorCompanyId(user) || 'all';
  return `${uid}:${role}:${opId}`;
};

export const validateOrderStatusReason = (rawReason) => {
  if (rawReason === undefined || rawReason === null) {
    return { isValid: true, reason: '', error: '' };
  }
  if (typeof rawReason !== 'string') {
    return { isValid: false, reason: '', error: 'Reason must be text.' };
  }
  const trimmed = rawReason.trim();
  if (trimmed.length > ORDER_STATUS_REASON_MAX_LENGTH) {
    return {
      isValid: false,
      reason: '',
      error: `Reason cannot exceed ${ORDER_STATUS_REASON_MAX_LENGTH} characters.`,
    };
  }
  return { isValid: true, reason: trimmed, error: '' };
};

const isPopulatedObject = (val) => Boolean(val && typeof val === 'object' && val._id);

/**
 * Merges an authoritative mutation response order (whose references like bookingId/tripId/partnerId
 * may be unpopulated ObjectId strings) onto an existing populated management order record without
 * discarding populated display context or historical snapshots.
 */
export const mergeAuthoritativeOrderUpdate = (existingOrder, mutatedOrder) => {
  if (!mutatedOrder || typeof mutatedOrder !== 'object') return existingOrder || null;
  if (!existingOrder || typeof existingOrder !== 'object') return mutatedOrder;

  const preserveRef = (prevRef, nextRef) => {
    if (isPopulatedObject(nextRef)) return nextRef;
    if (isPopulatedObject(prevRef) && toIdString(prevRef) === toIdString(nextRef)) {
      return prevRef;
    }
    return nextRef !== undefined ? nextRef : prevRef;
  };

  return {
    ...existingOrder,
    ...mutatedOrder,
    bookingId: preserveRef(existingOrder.bookingId, mutatedOrder.bookingId),
    tripId: preserveRef(existingOrder.tripId, mutatedOrder.tripId),
    foodStopId: preserveRef(existingOrder.foodStopId, mutatedOrder.foodStopId),
    partnerId: preserveRef(existingOrder.partnerId, mutatedOrder.partnerId),
    userId: preserveRef(existingOrder.userId, mutatedOrder.userId),
    pickupStopSnapshot:
      mutatedOrder.pickupStopSnapshot || existingOrder.pickupStopSnapshot,
    items:
      Array.isArray(mutatedOrder.items) && mutatedOrder.items.length > 0
        ? mutatedOrder.items
        : existingOrder.items,
  };
};

export const evaluateOrderUncertaintyResolution = ({
  expectedStatus = null,
  expectedPaymentStatus = null,
  refreshedOrders = [],
  orderId,
  activeFilters = {},
}) => {
  const targetId = toIdString(orderId);
  const found = (Array.isArray(refreshedOrders) ? refreshedOrders : []).find(
    (ord) => toIdString(ord?._id) === targetId
  );

  if (!found) {
    const filterActive = Boolean(
      activeFilters?.status ||
        activeFilters?.partnerId ||
        activeFilters?.tripId ||
        activeFilters?.date ||
        (activeFilters?.operatorId && activeFilters.operatorId !== 'all')
    );
    return {
      resolved: false,
      outcome: 'not_in_view',
      order: null,
      message: filterActive
        ? 'This order is not on the current filtered page after refresh. If the update succeeded, a status or scope transition may have moved it out of the active filter—clear filters or check the target status before acting again.'
        : 'This order was not found on the current page after refresh. Paginate or filter by status/date to verify its latest state before repeating any action.',
    };
  }

  const statusMatches = expectedStatus ? found.status === expectedStatus : true;
  const paymentMatches = expectedPaymentStatus
    ? found.paymentStatus === expectedPaymentStatus
    : true;

  if (statusMatches && paymentMatches) {
    return {
      resolved: true,
      outcome: 'matched',
      order: found,
      message:
        'The refreshed order matches the intended state. The outcome of the earlier interrupted request cannot be independently confirmed.',
    };
  }

  return {
    resolved: true,
    outcome: 'mismatch',
    order: found,
    message: `Verified from server: Order is currently "${found.status || 'unknown'}" (payment "${found.paymentStatus || 'unknown'}"), which differs from the attempted change.`,
  };
};

export const executeOrderOperation = async ({
  coordinator,
  scopeKey,
  order,
  actionLabel = 'Operation',
  validatePrecheck,
  expectedCheck,
  mutateFn,
  refreshFn,
}) => {
  if (!coordinator || typeof coordinator.runMutation !== 'function') {
    throw new Error('Management coordinator is required.');
  }

  const orderId = toIdString(order?._id);
  const lockKey = orderId ? `${ORDER_LOCK_PREFIX}${orderId}` : `${ORDER_LOCK_PREFIX}unknown`;

  if (!coordinator.isCurrent(scopeKey)) {
    return {
      ok: false,
      kind: 'stale_scope',
      mutationCommitted: false,
      uncertainOutcome: false,
      refreshed: false,
    };
  }

  if (typeof validatePrecheck === 'function') {
    const check = validatePrecheck();
    if (!check?.valid) {
      return {
        ok: false,
        kind: 'validation_error',
        mutationCommitted: false,
        uncertainOutcome: false,
        refreshed: false,
        message: check?.error || `${actionLabel} prerequisites are not met.`,
      };
    }
  }

  if (!orderId) {
    return {
      ok: false,
      kind: 'validation_error',
      mutationCommitted: false,
      uncertainOutcome: false,
      refreshed: false,
      message: 'Food order identifier is required.',
    };
  }

  const mutRes = await coordinator.runMutation({
    lockKey,
    scopeKey,
    conflictsWith: [RECONCILE_LOCK_KEY],
    mutateFn,
  });

  if (
    mutRes.kind === 'blocked_in_flight' ||
    mutRes.kind === 'blocked_conflict' ||
    mutRes.kind === 'stale_scope'
  ) {
    return {
      ok: false,
      kind: mutRes.kind,
      mutationCommitted: false,
      uncertainOutcome: false,
      refreshed: false,
      ...(mutRes.kind === 'blocked_conflict'
        ? {
            message:
              'Cannot perform order actions while cancellation reconciliation is running in this workspace.',
          }
        : {}),
    };
  }

  if (!mutRes.ok) {
    return {
      ok: false,
      kind: 'mutation_error',
      mutationCommitted: false,
      uncertainOutcome: isUncertainMutationFailure(mutRes),
      refreshed: false,
      status: mutRes.status ?? null,
      message: mutRes.message || `${actionLabel} failed.`,
    };
  }

  const returnedOrder = mutRes.data?.order;
  const returnedId = toIdString(returnedOrder?._id);
  const identityValid = Boolean(returnedOrder && returnedId === orderId);
  const expectedStateValid =
    typeof expectedCheck === 'function' ? expectedCheck(returnedOrder, mutRes.data) : true;

  if (!identityValid || !expectedStateValid) {
    return {
      ok: false,
      kind: 'mutation_error',
      mutationCommitted: false,
      uncertainOutcome: true,
      refreshed: false,
      status: mutRes.status ?? 200,
      message: !identityValid
        ? 'Server response returned an unexpected or mismatched food order identifier. Refresh the list before retrying.'
        : 'Server response returned an unexpected food order state. Refresh the list to verify current status.',
    };
  }

  let refreshed = false;
  let refreshData = null;
  let refreshError = '';

  if (typeof refreshFn === 'function') {
    const readRes = await coordinator.runRead({
      scopeKey,
      channel: 'managed-orders-list',
      fetchFn: refreshFn,
    });
    if (readRes.kind === 'stale' && !coordinator.isCurrent(scopeKey)) {
      return {
        ok: true,
        kind: 'stale_scope',
        mutationCommitted: true,
        uncertainOutcome: false,
        refreshed: false,
        order: returnedOrder,
        data: mutRes.data,
        message: mutRes.message,
      };
    }
    if (readRes.ok) {
      refreshed = true;
      refreshData = readRes.data;
    } else if (readRes.kind === 'error') {
      refreshError =
        readRes.message ||
        `${actionLabel} succeeded on server, but failed to refresh order list.`;
    }
  }

  return {
    ok: true,
    kind: 'committed',
    mutationCommitted: true,
    uncertainOutcome: false,
    refreshed,
    refreshData,
    refreshError,
    order: returnedOrder,
    data: mutRes.data,
    message: mutRes.message || `${actionLabel} completed.`,
  };
};

export const buildInitialReconcileRequest = ({
  isAdmin = false,
  bookingId = '',
  tripId = '',
  batchSize = 50,
  maxPages = 10,
  maxDurationMs = 8000,
} = {}) => {
  const cleanBookingId = typeof bookingId === 'string' ? bookingId.trim() : '';
  const cleanTripId = typeof tripId === 'string' ? tripId.trim() : '';

  if (cleanBookingId && !isValidObjectId(cleanBookingId)) {
    return { valid: false, error: 'bookingId must be a valid 24-character ObjectId.' };
  }
  if (cleanTripId && !isValidObjectId(cleanTripId)) {
    return { valid: false, error: 'tripId must be a valid 24-character ObjectId.' };
  }

  const budgetCheck = normalizeReconcileParameters({
    batchSize,
    maxPages,
    maxDurationMs,
  });
  if (!budgetCheck.valid) {
    return { valid: false, error: budgetCheck.error };
  }

  const payload = {
    ...budgetCheck.params,
  };
  if (cleanBookingId) payload.bookingId = cleanBookingId;
  if (cleanTripId) payload.tripId = cleanTripId;

  const isGlobal = Boolean(isAdmin && !cleanBookingId && !cleanTripId);
  const scopeKind = isAdmin
    ? isGlobal
      ? 'admin_global'
      : 'admin_scoped'
    : cleanBookingId || cleanTripId
      ? 'operator_scoped'
      : 'operator_company';

  return {
    valid: true,
    requiresGlobalConfirmation: isGlobal,
    scopeKind,
    scope: {
      ...(cleanBookingId ? { bookingId: cleanBookingId } : {}),
      ...(cleanTripId ? { tripId: cleanTripId } : {}),
    },
    budget: budgetCheck.params,
    payload,
  };
};

export const buildReconciliationDisplaySummary = (reconciliation, context = {}) => {
  const resolution = resolveReconciliationContinuation(reconciliation, context);
  if (!reconciliation || typeof reconciliation !== 'object') {
    return {
      resolution,
      hasData: false,
    };
  }

  const processedCount = Number(reconciliation.processedCount || 0);
  const scannedOrders = Number(reconciliation.scannedOrders ?? processedCount);
  const eligibleCount = Number(reconciliation.eligibleCount || 0);
  const cancelledCount = Number(reconciliation.cancelledCount || 0);
  const failedCount = Number(reconciliation.failedCount || 0);
  const skippedCount = Number(reconciliation.skippedCount || 0);
  const eligibleRemainingCount = Number(
    reconciliation.eligibleRemainingCount ?? reconciliation.remainingCount ?? 0
  );
  const scanRemainingCount = Number(reconciliation.scanRemainingCount || 0);

  return {
    resolution,
    hasData: true,
    processedCount,
    scannedOrders,
    eligibleCount,
    cancelledCount,
    failedCount,
    skippedCount,
    eligibleRemainingCount,
    scanRemainingCount,
    partnerScoped: Boolean(reconciliation.partnerScoped),
    reconciledParents: Number(reconciliation.reconciledParents || 0),
    pagesExecuted: Number(reconciliation.pagesExecuted || 0),
    durationMs: Number(reconciliation.durationMs || 0),
    budgetExhausted: Boolean(reconciliation.budgetExhausted),
    incomplete: Boolean(reconciliation.incomplete),
    continuationRequired: Boolean(reconciliation.continuationRequired),
    retryFromStartRequired: Boolean(reconciliation.retryFromStartRequired),
    retryBeforeCursor: Boolean(reconciliation.retryBeforeCursor),
    hasMoreToScan: Boolean(reconciliation.hasMoreToScan),
    failedOrderIds: Array.isArray(reconciliation.failedOrderIds)
      ? reconciliation.failedOrderIds
      : [],
    results: Array.isArray(reconciliation.results) ? reconciliation.results : [],
  };
};

export const executeReconciliationStep = async ({
  coordinator,
  scopeKey,
  snapshotScopeKey,
  lockKey = RECONCILE_LOCK_KEY,
  requestPayload,
  currentScope = {},
  budget = {},
  reconcileFn,
  refreshFn,
}) => {
  if (!coordinator || typeof coordinator.runMutation !== 'function') {
    throw new Error('Management coordinator is required.');
  }

  if (snapshotScopeKey && snapshotScopeKey !== scopeKey) {
    return {
      ok: false,
      kind: 'stale_scope',
      partialWorkUncertain: false,
      refreshed: false,
      message: 'Workspace scope changed; start a fresh reconciliation sweep.',
    };
  }

  if (!coordinator.isCurrent(scopeKey)) {
    return {
      ok: false,
      kind: 'stale_scope',
      partialWorkUncertain: false,
      refreshed: false,
    };
  }

  const mutRes = await coordinator.runMutation({
    lockKey,
    scopeKey,
    conflictsWith: [`${ORDER_LOCK_PREFIX}*`],
    mutateFn: () => reconcileFn(requestPayload),
  });

  if (
    mutRes.kind === 'blocked_in_flight' ||
    mutRes.kind === 'blocked_conflict' ||
    mutRes.kind === 'stale_scope'
  ) {
    return {
      ok: false,
      kind: mutRes.kind,
      partialWorkUncertain: false,
      refreshed: false,
      ...(mutRes.kind === 'blocked_conflict'
        ? {
            message:
              'Wait for active food order actions to finish before running cancellation reconciliation.',
          }
        : {}),
    };
  }

  if (!mutRes.ok) {
    return {
      ok: false,
      kind: 'mutation_error',
      partialWorkUncertain: isUncertainMutationFailure(mutRes),
      refreshed: false,
      status: mutRes.status ?? null,
      message: mutRes.message || 'Food order reconciliation failed.',
    };
  }

  const summary = buildReconciliationDisplaySummary(mutRes.data?.reconciliation, {
    currentScope,
    ...budget,
  });

  let refreshed = false;
  let refreshData = null;
  let refreshError = '';

  if (typeof refreshFn === 'function') {
    const readRes = await coordinator.runRead({
      scopeKey,
      channel: 'managed-orders-list',
      fetchFn: refreshFn,
    });
    if (readRes.kind === 'stale' && !coordinator.isCurrent(scopeKey)) {
      return {
        ok: true,
        kind: 'stale_scope',
        partialWorkUncertain: false,
        refreshed: false,
        summary,
        data: mutRes.data,
        message: mutRes.message,
      };
    }
    if (readRes.ok) {
      refreshed = true;
      refreshData = readRes.data;
    } else if (readRes.kind === 'error') {
      refreshError =
        readRes.message ||
        'Reconciliation executed, but refreshing the orders list failed.';
    }
  }

  return {
    ok: true,
    kind: 'committed',
    partialWorkUncertain: false,
    refreshed,
    refreshData,
    refreshError,
    summary,
    data: mutRes.data,
    message: mutRes.message,
  };
};
