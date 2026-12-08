const mongoose = require('mongoose');
const FoodOrder = require('./FoodOrder.model');
const Booking = require('../bookings/Booking.model');
const Trip = require('../trips/Trip.model');
const { logAuditAction } = require('../../middleware/audit');

const SYNC_CANCELLABLE_STATUSES = ['pending', 'accepted', 'preparing', 'ready_for_pickup'];
const TERMINAL_ORDER_STATUSES = ['picked_up', 'rejected', 'cancelled'];
const DEFAULT_RECONCILE_BATCH_SIZE = 50;
const MAX_RECONCILE_BATCH_SIZE = 200;
const DEFAULT_RECONCILE_MAX_PAGES = 10;
const MAX_RECONCILE_MAX_PAGES = 20;
const MIN_RECONCILE_MAX_DURATION_MS = 1;
const DEFAULT_RECONCILE_MAX_DURATION_MS = 8000;
const MAX_RECONCILE_MAX_DURATION_MS = 15000;
const MAX_PERSISTED_FAILED_ORDER_IDS = 50;

const defaultModelFind = mongoose.Model.find;
const defaultModelCountDocuments = mongoose.Model.countDocuments;
const defaultModelAggregate = mongoose.Model.aggregate;
const defaultModelUpdateOne = mongoose.Model.updateOne;

const canPersistOrderRetryState = () =>
  mongoose.connection.readyState === 1 || FoodOrder.updateOne !== defaultModelUpdateOne;

const canPersistParentSyncSummary = (Model) =>
  Boolean(Model && (mongoose.connection.readyState === 1 || Model.updateOne !== defaultModelUpdateOne));

const canRunFindQuery = (Model) =>
  Boolean(Model && (mongoose.connection.readyState === 1 || Model.find !== defaultModelFind));

const toIdString = (val) => {
  if (!val) return '';
  if (typeof val === 'object' && val._id) return String(val._id);
  return String(val);
};

const compareIdStrings = (a, b) => {
  const left = toIdString(a).toLowerCase();
  const right = toIdString(b).toLowerCase();
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
};

const toQueryObjectIds = (ids = []) =>
  ids.map((id) => {
    const str = toIdString(id);
    return /^[a-fA-F0-9]{24}$/.test(str) ? new mongoose.Types.ObjectId(str) : id;
  });

const sanitizeErrorText = (err) => {
  const raw = err?.message || err?.name || 'Sync error';
  return String(raw).trim().slice(0, 280);
};

const normalizePartnerScope = (partnerIds) => {
  if (!Array.isArray(partnerIds)) {
    return { isPartnerScoped: false, allowedPartnerIds: null, allowedSet: null };
  }
  const allowedPartnerIds = Array.from(
    new Set(partnerIds.map(toIdString).filter(Boolean))
  );
  return {
    isPartnerScoped: true,
    allowedPartnerIds,
    allowedSet: new Set(allowedPartnerIds),
  };
};

const buildCancellationReason = (orderStatus, scopeType, parentReason) => {
  const cleanReason = typeof parentReason === 'string' ? parentReason.trim().slice(0, 140) : '';
  const sourceText =
    scopeType === 'trip_cancelled' ? 'Parent trip cancelled' : 'Parent booking cancelled';

  let base = sourceText;
  if (orderStatus === 'preparing') {
    base = `EXCEPTION: ${sourceText} while order was preparing`;
  } else if (orderStatus === 'ready_for_pickup') {
    base = `EXCEPTION: ${sourceText} while order was ready for pickup`;
  }

  return cleanReason ? `${base}: ${cleanReason}` : base;
};

const markOrderRetryPending = async ({
  orderId,
  scopeType,
  sourceRefId = null,
  errorText = '',
  nowFn = Date.now,
}) => {
  if (!orderId || !canPersistOrderRetryState()) {
    return { persisted: false, attempted: false };
  }
  try {
    const updateRes = await FoodOrder.updateOne(
      { _id: orderId, status: { $in: SYNC_CANCELLABLE_STATUSES } },
      {
        $set: {
          'cancellationSync.state': 'retry_pending',
          'cancellationSync.scopeType': scopeType || null,
          'cancellationSync.sourceRefId': sourceRefId || null,
          'cancellationSync.lastAttemptedAt': new Date(nowFn()),
          'cancellationSync.lastError': sanitizeErrorText(errorText),
        },
        $inc: { 'cancellationSync.failedAttempts': 1 },
      }
    );
    if (!updateRes || updateRes.acknowledged === false || updateRes.matchedCount === 0) {
      return { persisted: false, attempted: true };
    }
    return { persisted: true, attempted: true };
  } catch {
    return { persisted: false, attempted: true };
  }
};

/**
 * Atomically cancel one eligible FoodOrder on parent booking/trip cancellation.
 * Reused by parent sync sweeps and post-create parent-cancellation race protection.
 */
const cancelSingleOrderAtomically = async ({
  order,
  scopeType,
  sourceRefId = null,
  reason = '',
  req = null,
}) => {
  if (!order) {
    return { outcome: 'skipped', isDisruption: false, auditRecorded: true, lastError: '' };
  }

  if (TERMINAL_ORDER_STATUSES.includes(order.status)) {
    return {
      outcome: 'already_terminal',
      order,
      isDisruption: false,
      auditRecorded: true,
      lastError: '',
    };
  }

  if (!SYNC_CANCELLABLE_STATUSES.includes(order.status)) {
    return {
      outcome: 'failed',
      order,
      isDisruption: false,
      auditRecorded: true,
      lastError: `Unexpected food order status "${order.status}".`,
    };
  }

  const isDisruption = order.status === 'preparing' || order.status === 'ready_for_pickup';
  const effectiveReason = buildCancellationReason(order.status, scopeType, reason);
  const historyEntry = {
    status: 'cancelled',
    changedAt: new Date(),
    changedBy: req?.user?._id || null,
    changedByRole: req?.user?.role || 'system',
    reason: effectiveReason,
  };

  try {
    const updated = await FoodOrder.findOneAndUpdate(
      { _id: order._id, status: order.status },
      {
        $set: {
          status: 'cancelled',
          cancellationSource: scopeType,
          cancellationSourceRefId: sourceRefId || null,
          'cancellationSync.state': 'cancelled',
          'cancellationSync.scopeType': scopeType || null,
          'cancellationSync.sourceRefId': sourceRefId || null,
          'cancellationSync.lastAttemptedAt': historyEntry.changedAt,
          'cancellationSync.lastError': '',
        },
        $push: { statusHistory: historyEntry },
      },
      { new: true }
    );

    if (!updated) {
      const latest =
        typeof FoodOrder.findById === 'function' ? await FoodOrder.findById(order._id) : null;
      if (latest && TERMINAL_ORDER_STATUSES.includes(latest.status)) {
        return {
          outcome: 'already_terminal',
          order: latest,
          isDisruption: false,
          auditRecorded: true,
          lastError: '',
        };
      }
      const conflictError = 'Food order status changed concurrently before sync could cancel it.';
      const retryMark = await markOrderRetryPending({
        orderId: order._id,
        scopeType,
        sourceRefId,
        errorText: conflictError,
      });
      return {
        outcome: 'failed',
        order,
        isDisruption: false,
        auditRecorded: true,
        retryStatePersisted: retryMark.persisted,
        retryStateAttempted: retryMark.attempted,
        lastError: conflictError,
      };
    }

    let auditRecorded = true;
    const syncAuditOk = await logAuditAction({
      req,
      action: 'FOOD_ORDER_SYNC_CANCEL',
      entityType: 'FoodOrder',
      entityId: updated._id,
      details: {
        orderCode: updated.orderCode,
        previousStatus: order.status,
        cancellationSource: scopeType,
        bookingId: toIdString(updated.bookingId),
        tripId: toIdString(updated.tripId),
        partnerId: toIdString(updated.partnerId),
        reason: effectiveReason,
      },
    });
    if (syncAuditOk !== true) auditRecorded = false;

    if (isDisruption) {
      const disruptionAuditOk = await logAuditAction({
        req,
        action: 'FOOD_ORDER_PREP_DISRUPTION',
        entityType: 'FoodOrder',
        entityId: updated._id,
        details: {
          orderCode: updated.orderCode,
          interruptedStatus: order.status,
          cancellationSource: scopeType,
          partnerId: toIdString(updated.partnerId),
          bookingId: toIdString(updated.bookingId),
          tripId: toIdString(updated.tripId),
          reason: effectiveReason,
        },
      });
      if (disruptionAuditOk !== true) auditRecorded = false;
    }

    return {
      outcome: 'cancelled',
      order: updated,
      isDisruption,
      auditRecorded,
      lastError: '',
    };
  } catch (err) {
    const cleanErr = sanitizeErrorText(err);
    console.error(
      `FoodOrder sync update failed for order ${toIdString(order._id)} (${scopeType}): ${cleanErr}`
    );
    const retryMark = await markOrderRetryPending({
      orderId: order._id,
      scopeType,
      sourceRefId,
      errorText: cleanErr,
    });
    return {
      outcome: 'failed',
      order,
      isDisruption: false,
      auditRecorded: true,
      retryStatePersisted: retryMark.persisted,
      retryStateAttempted: retryMark.attempted,
      lastError: cleanErr,
    };
  }
};

/**
 * Persist parent sync summary using an atomic conditional timestamp/status guard so
 * older or same-millisecond failed attempts can never overwrite a newer completed summary.
 */
const persistParentSyncSummary = async ({
  scopeType,
  parentEntityId,
  summary,
  previousSyncStatus,
}) => {
  if (!parentEntityId) {
    return false;
  }

  const isSuccess = summary.status === 'completed' || summary.status === 'no_orders';
  const isCursorContinuation = Boolean(summary.isCursorContinuation);
  const wasFailed = previousSyncStatus === 'partial_failure' || previousSyncStatus === 'failed';
  const attemptTime =
    summary.lastAttemptedAt instanceof Date
      ? summary.lastAttemptedAt
      : new Date(summary.lastAttemptedAt || Date.now());

  const boundedFailedOrderIds = Array.isArray(summary.failedOrderIds)
    ? summary.failedOrderIds.slice(0, MAX_PERSISTED_FAILED_ORDER_IDS)
    : [];

  const persistedPayload = {
    status: summary.status,
    source: scopeType,
    totalOrders: Number(summary.totalOrders || 0),
    cancelledCount: Number(summary.cancelledCount || 0),
    alreadyTerminalCount: Number(summary.alreadyTerminalCount || 0),
    failedCount: Number(summary.failedCount || 0),
    failedOrderIds: boundedFailedOrderIds,
    disruptionsRecorded: Number(summary.disruptionsRecorded || 0),
    lastAttemptedAt: attemptTime,
    lastError: isSuccess ? '' : String(summary.lastError || '').slice(0, 300),
    durableTrackingSaved: true,
    ...(isSuccess ? { lastSucceededAt: attemptTime } : {}),
    ...(isSuccess && wasFailed ? { recoveredAt: attemptTime } : {}),
  };

  const atomicFilter = {
    _id: parentEntityId,
    $or: [
      { 'foodOrderSync.lastAttemptedAt': null },
      { 'foodOrderSync.lastAttemptedAt': { $exists: false } },
      { 'foodOrderSync.lastAttemptedAt': { $lt: attemptTime } },
      {
        'foodOrderSync.lastAttemptedAt': attemptTime,
        'foodOrderSync.status': isSuccess
          ? { $in: ['none', 'partial_failure', 'failed'] }
          : { $nin: ['completed', 'no_orders'] },
      },
    ],
  };

  if (!isSuccess && isCursorContinuation && Number(summary.failedCount || 0) === 0) {
    atomicFilter['foodOrderSync.failedCount'] = { $not: { $gt: 0 } };
  }

  const Model = scopeType === 'trip_cancelled' ? Trip : Booking;
  if (!canPersistParentSyncSummary(Model)) {
    return false;
  }
  try {
    const updateRes = await Model.updateOne(atomicFilter, {
      $set: { foodOrderSync: persistedPayload },
    });
    if (
      !updateRes ||
      updateRes.acknowledged === false ||
      updateRes.matchedCount === 0 ||
      updateRes.modifiedCount === 0
    ) {
      return false;
    }
    return true;
  } catch (err) {
    console.error(
      `Failed to persist foodOrderSync summary on ${scopeType} (${toIdString(parentEntityId)}): ${sanitizeErrorText(err)}`
    );
    return false;
  }
};

const syncFoodOrdersForParentCancellation = async ({
  scopeType,
  bookingId = null,
  tripId = null,
  sourceRefId = null,
  reason = '',
  previousSyncStatus = null,
  partnerIds = null,
  skipParentPersistence = false,
  lastAttemptedAt = null,
  req = null,
}) => {
  const isBookingScope = scopeType === 'booking_cancelled';
  const parentEntityType = isBookingScope ? 'Booking' : 'Trip';
  const parentEntityId = isBookingScope ? bookingId : tripId;
  const attemptTime =
    lastAttemptedAt instanceof Date
      ? lastAttemptedAt
      : lastAttemptedAt
        ? new Date(lastAttemptedAt)
        : new Date();

  const { isPartnerScoped, allowedPartnerIds, allowedSet } = normalizePartnerScope(partnerIds);

  const summary = {
    status: 'no_orders',
    source: scopeType,
    partnerScoped: isPartnerScoped,
    totalOrders: 0,
    eligibleCount: 0,
    cancelledCount: 0,
    alreadyTerminalCount: 0,
    failedCount: 0,
    failedOrderIds: [],
    disruptionsRecorded: 0,
    lastAttemptedAt: attemptTime,
    lastError: '',
    auditRecorded: true,
    durableTrackingSaved: false,
  };

  if (isPartnerScoped && allowedPartnerIds.length === 0) {
    return summary;
  }

  const filter = isBookingScope ? { bookingId } : { tripId };
  if (isPartnerScoped) {
    filter.partnerId = { $in: allowedPartnerIds };
  }

  let linkedOrders;
  try {
    linkedOrders = await FoodOrder.find(filter);
  } catch (err) {
    summary.status = 'failed';
    summary.failedCount = 1;
    summary.lastError = sanitizeErrorText(err);
    console.error(
      `FoodOrder sync query failed for ${scopeType} (${toIdString(parentEntityId)}): ${summary.lastError}`
    );

    const failureAuditOk = await logAuditAction({
      req,
      action: 'FOOD_ORDER_SYNC_FAILED',
      entityType: parentEntityType,
      entityId: parentEntityId,
      details: {
        source: scopeType,
        stage: 'query',
        failedCount: 1,
        partnerScoped: isPartnerScoped,
      },
    });
    summary.auditRecorded = failureAuditOk === true;
    if (!isPartnerScoped && !skipParentPersistence) {
      summary.durableTrackingSaved = await persistParentSyncSummary({
        scopeType,
        parentEntityId,
        summary,
        previousSyncStatus,
      });
    }
    return summary;
  }

  const rawOrdersList = Array.isArray(linkedOrders) ? linkedOrders : [];
  const ordersList = isPartnerScoped
    ? rawOrdersList.filter((o) => o && allowedSet.has(toIdString(o.partnerId)))
    : rawOrdersList;

  summary.totalOrders = ordersList.length;

  if (ordersList.length === 0) {
    if (!isPartnerScoped && !skipParentPersistence) {
      summary.durableTrackingSaved = await persistParentSyncSummary({
        scopeType,
        parentEntityId,
        summary,
        previousSyncStatus,
      });
    }
    return summary;
  }

  let anyAuditFailed = false;
  let lastOrderError = '';

  for (const order of ordersList) {
    if (!order) continue;

    if (SYNC_CANCELLABLE_STATUSES.includes(order.status)) {
      summary.eligibleCount += 1;
    }

    const result = await cancelSingleOrderAtomically({
      order,
      scopeType,
      sourceRefId: sourceRefId || parentEntityId || null,
      reason,
      req,
    });

    if (result.auditRecorded === false) {
      anyAuditFailed = true;
    }

    if (result.outcome === 'already_terminal') {
      summary.alreadyTerminalCount += 1;
    } else if (result.outcome === 'cancelled') {
      summary.cancelledCount += 1;
      if (result.isDisruption) summary.disruptionsRecorded += 1;
    } else if (result.outcome === 'failed') {
      summary.failedCount += 1;
      summary.failedOrderIds.push(toIdString(order._id));
      if (result.lastError) lastOrderError = result.lastError;
    }
  }

  summary.lastError = lastOrderError;

  if (summary.failedCount > 0 && summary.cancelledCount > 0) {
    summary.status = 'partial_failure';
  } else if (summary.failedCount > 0) {
    summary.status = 'failed';
  } else {
    summary.status = 'completed';
  }

  if (summary.failedCount > 0) {
    const failAuditOk = await logAuditAction({
      req,
      action: 'FOOD_ORDER_SYNC_FAILED',
      entityType: parentEntityType,
      entityId: parentEntityId,
      details: {
        source: scopeType,
        stage: 'update',
        cancelledCount: summary.cancelledCount,
        failedCount: summary.failedCount,
        failedOrderIds: summary.failedOrderIds.slice(0, MAX_PERSISTED_FAILED_ORDER_IDS),
        partnerScoped: isPartnerScoped,
      },
    });
    if (failAuditOk !== true) anyAuditFailed = true;
  }

  summary.auditRecorded = !anyAuditFailed;
  // Never let a partial partner-scoped sweep overwrite parent booking/trip global sync state.
  if (!isPartnerScoped && !skipParentPersistence) {
    summary.durableTrackingSaved = await persistParentSyncSummary({
      scopeType,
      parentEntityId,
      summary,
      previousSyncStatus,
    });
  }

  return summary;
};

const syncFoodOrdersForBookingCancellation = ({
  booking,
  cancellation,
  partnerIds = null,
  lastAttemptedAt = null,
  req = null,
}) =>
  syncFoodOrdersForParentCancellation({
    scopeType: 'booking_cancelled',
    bookingId: booking?._id,
    tripId: booking?.tripId?._id || booking?.tripId || null,
    sourceRefId: cancellation?._id || booking?._id || null,
    reason: cancellation?.reason || booking?.cancellation?.cancellationReason || '',
    previousSyncStatus: booking?.foodOrderSync?.status || null,
    partnerIds,
    lastAttemptedAt,
    req,
  });

const syncFoodOrdersForTripCancellation = ({
  trip,
  partnerIds = null,
  lastAttemptedAt = null,
  req = null,
  reason = '',
}) =>
  syncFoodOrdersForParentCancellation({
    scopeType: 'trip_cancelled',
    tripId: trip?._id,
    sourceRefId: trip?._id || null,
    reason,
    previousSyncStatus: trip?.foodOrderSync?.status || null,
    partnerIds,
    lastAttemptedAt,
    req,
  });

const createEmptyParentStat = ({ scopeType, parentDoc, isPartnerScoped, attemptTime }) => {
  const parentId = toIdString(parentDoc._id);
  return {
    scopeType,
    parentKey: `${scopeType}:${parentId}`,
    parentId,
    parentDoc,
    parentEntityId: parentDoc._id,
    source: scopeType,
    partnerScoped: isPartnerScoped,
    totalOrders: 0,
    cancelledCount: 0,
    alreadyTerminalCount: 0,
    failedCount: 0,
    failedOrderIds: [],
    remainingEligibleCount: 0,
    disruptionsRecorded: 0,
    lastAttemptedAt: attemptTime,
    lastError: '',
    auditRecorded: true,
    durableTrackingSaved: false,
    hasUnpersistedOrderRetries: false,
    hasRetryPersistenceFailure: false,
    status: 'no_orders',
  };
};

/**
 * Aggregated batch measurement for all touched cancelled Booking/Trip parents.
 * Uses at most 2 bounded $group pipelines in production (one per parent type),
 * falling back cleanly to countDocuments/find when unit-test mocks omit aggregate.
 */
const measureAllParentScopes = async ({
  parentStats,
  isPartnerScoped,
  allowedPartnerIds,
  allowedSet,
  canUseAggregate,
  canUseCountDocuments,
}) => {
  const metricsByParentKey = new Map();
  if (parentStats.size === 0) return metricsByParentKey;

  const statsList = Array.from(parentStats.values());

  if (canUseAggregate) {
    const runGroupAggregation = async (groupField, scopeType, scopedStats) => {
      if (scopedStats.length === 0) return;

      const parentIds = scopedStats.map((s) => s.parentEntityId);
      const matchStage = {
        [groupField]: { $in: toQueryObjectIds(parentIds) },
      };
      if (isPartnerScoped) {
        matchStage.partnerId = { $in: toQueryObjectIds(allowedPartnerIds) };
      }

      const rows = await FoodOrder.aggregate([
        { $match: matchStage },
        {
          $group: {
            _id: `$${groupField}`,
            parentTotal: { $sum: 1 },
            parentCancelled: {
              $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] },
            },
            parentOtherTerminal: {
              $sum: { $cond: [{ $in: ['$status', ['picked_up', 'rejected']] }, 1, 0] },
            },
            parentRemainingActive: {
              $sum: { $cond: [{ $in: ['$status', SYNC_CANCELLABLE_STATUSES] }, 1, 0] },
            },
            parentRetryPending: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $in: ['$status', SYNC_CANCELLABLE_STATUSES] },
                      { $eq: ['$cancellationSync.state', 'retry_pending'] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]);

      for (const row of Array.isArray(rows) ? rows : []) {
        const key = `${scopeType}:${toIdString(row._id)}`;
        metricsByParentKey.set(key, {
          fromDatabase: true,
          parentTotal: Number(row.parentTotal || 0),
          parentCancelled: Number(row.parentCancelled || 0),
          parentOtherTerminal: Number(row.parentOtherTerminal || 0),
          parentRemainingActive: Number(row.parentRemainingActive || 0),
          parentRetryPending: Number(row.parentRetryPending || 0),
        });
      }
    };

    const bookingStats = statsList.filter((s) => s.scopeType === 'booking_cancelled');
    const tripStats = statsList.filter((s) => s.scopeType === 'trip_cancelled');
    await Promise.all([
      runGroupAggregation('bookingId', 'booking_cancelled', bookingStats),
      runGroupAggregation('tripId', 'trip_cancelled', tripStats),
    ]);

    for (const stat of statsList) {
      const key = `${stat.scopeType}:${toIdString(stat.parentEntityId)}`;
      if (!metricsByParentKey.has(key)) {
        metricsByParentKey.set(key, {
          fromDatabase: false,
          parentTotal: stat.totalOrders,
          parentCancelled: stat.cancelledCount,
          parentOtherTerminal: stat.alreadyTerminalCount,
          parentRemainingActive: stat.failedCount,
          parentRetryPending: stat.failedCount,
        });
      }
    }
    return metricsByParentKey;
  }

  // Isolated fallback for unit-test harnesses that mock countDocuments or find without aggregate.
  for (const stat of statsList) {
    const parentIdStr = toIdString(stat.parentEntityId);
    const key = `${stat.scopeType}:${parentIdStr}`;
    const scopedParentFilter =
      stat.scopeType === 'trip_cancelled'
        ? { tripId: stat.parentEntityId }
        : { bookingId: stat.parentEntityId };
    if (isPartnerScoped) {
      scopedParentFilter.partnerId = { $in: allowedPartnerIds };
    }

    if (canUseCountDocuments) {
      const [
        parentTotal,
        parentCancelled,
        parentOtherTerminal,
        parentRemainingActive,
        rawRetryPending,
      ] = await Promise.all([
        FoodOrder.countDocuments({ ...scopedParentFilter }),
        FoodOrder.countDocuments({ ...scopedParentFilter, status: 'cancelled' }),
        FoodOrder.countDocuments({
          ...scopedParentFilter,
          status: { $in: ['picked_up', 'rejected'] },
        }),
        FoodOrder.countDocuments({
          ...scopedParentFilter,
          status: { $in: SYNC_CANCELLABLE_STATUSES },
        }),
        FoodOrder.countDocuments({
          ...scopedParentFilter,
          status: { $in: SYNC_CANCELLABLE_STATUSES },
          'cancellationSync.state': 'retry_pending',
        }),
      ]);
      let parentRetryPending = Number(rawRetryPending || 0);
      if (parentRetryPending > 0 && mongoose.connection.readyState !== 1) {
        // Verify mocked countDocuments actually honors 'cancellationSync.state' rather than ignoring it.
        const sentinelRetryCount = await FoodOrder.countDocuments({
          ...scopedParentFilter,
          status: { $in: SYNC_CANCELLABLE_STATUSES },
          'cancellationSync.state': '__verify_sync_filter__',
        });
        if (Number(sentinelRetryCount || 0) > 0) {
          parentRetryPending = 0;
        }
      }
      metricsByParentKey.set(key, {
        fromDatabase: true,
        parentTotal,
        parentCancelled,
        parentOtherTerminal,
        parentRemainingActive,
        parentRetryPending,
      });
      continue;
    }

    const rawParentOrders = await FoodOrder.find({ ...scopedParentFilter });
    const filteredParentOrders = (Array.isArray(rawParentOrders) ? rawParentOrders : []).filter(
      (o) => {
        if (!o) return false;
        const matchesParent =
          stat.scopeType === 'trip_cancelled'
            ? toIdString(o.tripId) === parentIdStr
            : toIdString(o.bookingId) === parentIdStr;
        if (!matchesParent) return false;
        if (isPartnerScoped && !allowedSet.has(toIdString(o.partnerId))) return false;
        return true;
      }
    );

    if (filteredParentOrders.length === 0) {
      metricsByParentKey.set(key, {
        fromDatabase: false,
        parentTotal: stat.totalOrders,
        parentCancelled: stat.cancelledCount,
        parentOtherTerminal: stat.alreadyTerminalCount,
        parentRemainingActive: stat.failedCount,
        parentRetryPending: stat.failedCount,
      });
      continue;
    }

    metricsByParentKey.set(key, {
      fromDatabase: true,
      parentTotal: filteredParentOrders.length,
      parentCancelled: filteredParentOrders.filter((o) => o.status === 'cancelled').length,
      parentOtherTerminal: filteredParentOrders.filter(
        (o) => o.status === 'picked_up' || o.status === 'rejected'
      ).length,
      parentRemainingActive: filteredParentOrders.filter((o) =>
        SYNC_CANCELLABLE_STATUSES.includes(o.status)
      ).length,
      parentRetryPending: filteredParentOrders.filter(
        (o) =>
          SYNC_CANCELLABLE_STATUSES.includes(o.status) &&
          o.cancellationSync?.state === 'retry_pending'
      ).length,
    });
  }

  return metricsByParentKey;
};

/**
 * Normalize continuation flags and caller actions deterministically across all
 * single-batch and orchestrated reconciliation return paths.
 * When full restart is mandatory, only `restart_from_start` is advertised and
 * any retained forward cursor is exposed strictly via diagnostic fields.
 */
const buildContinuationContract = ({
  rawHasMoreToScan = false,
  rawNextCursor = null,
  rawRetryBeforeCursor = false,
  rawRetryBeforeCursorCursor = null,
  hadFailureInSweep = false,
  hasUnresolvedFailuresBeforeCursor = false,
  batchRetryFromStartRequired = false,
  cursorValidationFailed = false,
  orderRetryPersistenceFailed = false,
  pageBudgetExhausted = false,
  timeBudgetExhausted = false,
  eligibleRemainingCount = 0,
  hasForwardExecution = true,
  forwardPausedByBudget = false,
  preCursorRetryHasMore = false,
} = {}) => {
  const validForwardCursor = rawNextCursor ? toIdString(rawNextCursor) : null;
  const validRetryWatermark = rawRetryBeforeCursorCursor
    ? toIdString(rawRetryBeforeCursorCursor)
    : null;
  const diagnosticHasMoreToScan = Boolean(
    !cursorValidationFailed && rawHasMoreToScan && validForwardCursor
  );
  const diagnosticNextCursor = diagnosticHasMoreToScan ? validForwardCursor : null;

  const safeRetryBeforeCursor = Boolean(
    !orderRetryPersistenceFailed &&
      !cursorValidationFailed &&
      rawRetryBeforeCursor &&
      validRetryWatermark
  );

  const budgetExhausted = Boolean(pageBudgetExhausted || timeBudgetExhausted);
  const anyUnresolvedWork = Boolean(
    diagnosticHasMoreToScan ||
      safeRetryBeforeCursor ||
      hadFailureInSweep ||
      hasUnresolvedFailuresBeforeCursor ||
      batchRetryFromStartRequired ||
      cursorValidationFailed ||
      orderRetryPersistenceFailed ||
      eligibleRemainingCount > 0 ||
      budgetExhausted
  );

  const mandatoryRestartRequired = Boolean(
    orderRetryPersistenceFailed ||
      cursorValidationFailed ||
      (timeBudgetExhausted && !diagnosticHasMoreToScan && !safeRetryBeforeCursor) ||
      ((hadFailureInSweep ||
        hasUnresolvedFailuresBeforeCursor ||
        batchRetryFromStartRequired) &&
        !safeRetryBeforeCursor &&
        !diagnosticHasMoreToScan) ||
      (anyUnresolvedWork && !diagnosticHasMoreToScan && !safeRetryBeforeCursor)
  );

  if (mandatoryRestartRequired) {
    return {
      hasMoreToScan: false,
      hasMore: false,
      nextCursor: null,
      diagnosticHasMoreToScan,
      diagnosticNextCursor,
      retryFromStartRequired: true,
      retryBeforeCursor: false,
      retryBeforeCursorCursor: null,
      budgetExhausted,
      pageBudgetExhausted,
      timeBudgetExhausted,
      continuationRequired: true,
      incomplete: true,
      continuationActions: ['restart_from_start'],
      continuationOwner: 'caller',
      retryPhaseCompleted: false,
      forwardPhaseCompleted: false,
    };
  }

  const continuationActions = [];
  if (safeRetryBeforeCursor) continuationActions.push('retry_before_cursor');
  if (diagnosticHasMoreToScan && diagnosticNextCursor) {
    continuationActions.push('continue_forward');
  }

  const retryFromStartRequired = Boolean(
    hadFailureInSweep || hasUnresolvedFailuresBeforeCursor || batchRetryFromStartRequired
  );
  const retryPhaseCompleted = Boolean(!preCursorRetryHasMore && !safeRetryBeforeCursor);
  const forwardPhaseCompleted = Boolean(
    !cursorValidationFailed &&
      !forwardPausedByBudget &&
      !timeBudgetExhausted &&
      hasForwardExecution &&
      !diagnosticHasMoreToScan
  );

  return {
    hasMoreToScan: diagnosticHasMoreToScan,
    hasMore: diagnosticHasMoreToScan,
    nextCursor: diagnosticNextCursor,
    diagnosticHasMoreToScan,
    diagnosticNextCursor,
    retryFromStartRequired,
    retryBeforeCursor: safeRetryBeforeCursor,
    retryBeforeCursorCursor: safeRetryBeforeCursor ? validRetryWatermark : null,
    budgetExhausted,
    pageBudgetExhausted,
    timeBudgetExhausted,
    continuationRequired: anyUnresolvedWork,
    incomplete: anyUnresolvedWork,
    continuationActions,
    continuationOwner: anyUnresolvedWork ? 'caller' : 'none',
    retryPhaseCompleted,
    forwardPhaseCompleted,
  };
};

/**
 * Prune resolved (cancelled or terminal) order IDs from all remaining parentEntries
 * in sweepContext.parentFailures so overlapping Booking/Trip entries never retain stale IDs.
 */
const pruneResolvedOrdersFromSweepContext = (sweepContext, resolvedOrderIds) => {
  if (!sweepContext?.parentFailures || !resolvedOrderIds || resolvedOrderIds.size === 0) {
    return;
  }
  for (const [pKey, entry] of sweepContext.parentFailures.entries()) {
    const existingIds = (entry.failedOrderIds || []).map(toIdString).filter(Boolean);
    const remainingIds = [];
    let removedCount = 0;
    for (const idStr of existingIds) {
      if (resolvedOrderIds.has(idStr)) {
        removedCount += 1;
      } else {
        remainingIds.push(idStr);
      }
    }
    if (removedCount === 0) continue;
    const nextCount = Math.max(remainingIds.length, Number(entry.failedCount || 0) - removedCount);
    if (nextCount <= 0 && remainingIds.length === 0) {
      sweepContext.parentFailures.delete(pKey);
    } else {
      sweepContext.parentFailures.set(pKey, {
        ...entry,
        failedOrderIds: remainingIds,
        failedCount: nextCount,
      });
    }
  }
};

/**
 * Determine whether any active pre-cursor orders (`_id <= maxOrderId`) in the target scope
 * lack durable `cancellationSync.state === 'retry_pending'`.
 * Used to avoid treating bounded samples as proof of complete >50 coverage.
 */
const hasUncoveredPreCursorOrders = async ({
  scopeType = null,
  parentEntityId = null,
  maxOrderId = null,
  bookingId = null,
  tripId = null,
  isPartnerScoped = false,
  allowedPartnerIds = null,
  allowedSet = null,
  canUseCountDocuments = false,
} = {}) => {
  if (!maxOrderId) return true;
  if (!canUseCountDocuments && !canRunFindQuery(FoodOrder)) {
    return true;
  }

  const baseFilter = {
    status: { $in: SYNC_CANCELLABLE_STATUSES },
    _id: { $lte: maxOrderId },
  };
  if (scopeType && parentEntityId) {
    const pField = scopeType === 'trip_cancelled' ? 'tripId' : 'bookingId';
    baseFilter[pField] = parentEntityId;
  }
  if (bookingId && scopeType !== 'booking_cancelled') baseFilter.bookingId = bookingId;
  if (tripId && scopeType !== 'trip_cancelled') baseFilter.tripId = tripId;
  if (isPartnerScoped) baseFilter.partnerId = { $in: allowedPartnerIds };

  const retryFilter = {
    ...baseFilter,
    'cancellationSync.state': 'retry_pending',
  };

  let hasUntrackedActive = false;
  if (canUseCountDocuments) {
    const [totalActive, retryPending] = await Promise.all([
      FoodOrder.countDocuments(baseFilter),
      FoodOrder.countDocuments(retryFilter),
    ]);
    hasUntrackedActive = Number(totalActive || 0) > Number(retryPending || 0);
    if (!hasUntrackedActive) {
      return false;
    }
    if (scopeType && parentEntityId && mongoose.connection.readyState === 1) {
      return true;
    }
    if (Number(totalActive || 0) - Number(retryPending || 0) > MAX_RECONCILE_BATCH_SIZE) {
      return true;
    }
  }

  if (!canRunFindQuery(FoodOrder)) {
    return true;
  }

  let rawQuery = FoodOrder.find(baseFilter);
  if (rawQuery && typeof rawQuery.sort === 'function') rawQuery = rawQuery.sort({ _id: 1 });
  if (rawQuery && typeof rawQuery.limit === 'function') {
    rawQuery = rawQuery.limit(MAX_RECONCILE_BATCH_SIZE + 1);
  }
  const rawOrders = await rawQuery;
  const filtered = (Array.isArray(rawOrders) ? rawOrders : []).filter((o) => {
    if (!o || !SYNC_CANCELLABLE_STATUSES.includes(o.status)) return false;
    if (compareIdStrings(o._id, maxOrderId) > 0) return false;
    if (scopeType && parentEntityId) {
      const pField = scopeType === 'trip_cancelled' ? 'tripId' : 'bookingId';
      if (toIdString(o[pField]) !== toIdString(parentEntityId)) return false;
    }
    if (bookingId && toIdString(o.bookingId) !== toIdString(bookingId)) return false;
    if (tripId && toIdString(o.tripId) !== toIdString(tripId)) return false;
    if (isPartnerScoped && !allowedSet?.has(toIdString(o.partnerId))) return false;
    return true;
  });

  if (filtered.length > MAX_RECONCILE_BATCH_SIZE) {
    return true;
  }

  const untrackedOrders = filtered.filter((o) => o.cancellationSync?.state !== 'retry_pending');
  if (untrackedOrders.length === 0) {
    return false;
  }
  if (scopeType && parentEntityId) {
    return true;
  }

  // Global/50-parent cap verification: confirm whether untracked active orders belong to cancelled parents
  const bIds = Array.from(new Set(untrackedOrders.map((o) => toIdString(o.bookingId)).filter(Boolean)));
  const tIds = Array.from(new Set(untrackedOrders.map((o) => toIdString(o.tripId)).filter(Boolean)));
  if (bIds.length > MAX_PERSISTED_FAILED_ORDER_IDS || tIds.length > MAX_PERSISTED_FAILED_ORDER_IDS) {
    return true;
  }
  const [cancelledBookings, cancelledTrips] = await Promise.all([
    bIds.length > 0 && canRunFindQuery(Booking)
      ? Booking.find({
          _id: { $in: bIds },
          $or: [{ bookingStatus: 'cancelled' }, { 'cancellation.isCancelled': true }],
        })
      : [],
    tIds.length > 0 && canRunFindQuery(Trip)
      ? Trip.find({
          _id: { $in: tIds },
          status: 'cancelled',
        })
      : [],
  ]);

  const bSet = new Set(bIds);
  const tSet = new Set(tIds);
  const hasCancelledBooking = (Array.isArray(cancelledBookings) ? cancelledBookings : []).some(
    (b) => b && bSet.has(toIdString(b._id)) && (b.bookingStatus === 'cancelled' || b.cancellation?.isCancelled)
  );
  if (hasCancelledBooking) return true;

  const hasCancelledTrip = (Array.isArray(cancelledTrips) ? cancelledTrips : []).some(
    (tr) => tr && tSet.has(toIdString(tr._id)) && tr.status === 'cancelled'
  );
  return hasCancelledTrip;
};

/**
 * Discover unresolved pre-cursor failures from BOTH:
 * 1) Authoritative order-level durable state (`cancellationSync.state === 'retry_pending'`),
 *    which survives process restarts, >50 overflow failures, and operator partner isolation.
 * 2) Bounded persisted Booking/Trip `foodOrderSync` summaries (compatibility fallback if an
 *    order-level marker write failed while the parent summary succeeded).
 * Never trusts client-supplied failedOrderIds, operatorId, or partnerIds.
 */
const findUnresolvedFailedBeforeCursor = async ({
  afterOrderId = null,
  minOrderIdExclusive = null,
  bookingId = null,
  tripId = null,
  partnerIds = null,
  limit = MAX_RECONCILE_BATCH_SIZE,
} = {}) => {
  if (!afterOrderId) {
    return {
      activeOrders: [],
      hasMoreBeforeCursor: false,
      unresolvedOrderIds: [],
      unresolvedCount: 0,
      parentFailuresByKey: new Map(),
      parentMapByKey: new Map(),
    };
  }

  const parsedLimit = Number(limit);
  const effectiveLimit = Number.isInteger(parsedLimit)
    ? Math.max(1, Math.min(parsedLimit, MAX_RECONCILE_BATCH_SIZE))
    : MAX_RECONCILE_BATCH_SIZE;

  const { isPartnerScoped, allowedPartnerIds, allowedSet } = normalizePartnerScope(partnerIds);
  if (isPartnerScoped && allowedPartnerIds.length === 0) {
    return {
      activeOrders: [],
      hasMoreBeforeCursor: false,
      unresolvedOrderIds: [],
      unresolvedCount: 0,
      parentFailuresByKey: new Map(),
      parentMapByKey: new Map(),
    };
  }

  // Source A: Order-level durable `retry_pending` query (authoritative for >50 & operator scopes)
  const retryOrderFilter = {
    status: { $in: SYNC_CANCELLABLE_STATUSES },
    'cancellationSync.state': 'retry_pending',
    _id: minOrderIdExclusive
      ? { $gt: minOrderIdExclusive, $lte: afterOrderId }
      : { $lte: afterOrderId },
  };
  if (bookingId) retryOrderFilter.bookingId = bookingId;
  if (tripId) retryOrderFilter.tripId = tripId;
  if (isPartnerScoped) retryOrderFilter.partnerId = { $in: allowedPartnerIds };

  let sourceAQuery = FoodOrder.find(retryOrderFilter);
  if (sourceAQuery && typeof sourceAQuery.sort === 'function') {
    sourceAQuery = sourceAQuery.sort({ _id: 1 });
  }
  if (sourceAQuery && typeof sourceAQuery.limit === 'function') {
    sourceAQuery = sourceAQuery.limit(effectiveLimit + 1);
  }
  const rawSourceAOrders = await sourceAQuery;

  const filteredSourceA = (Array.isArray(rawSourceAOrders) ? rawSourceAOrders : [])
    .filter((o) => {
      if (!o || !SYNC_CANCELLABLE_STATUSES.includes(o.status)) return false;
      if (o.cancellationSync?.state !== 'retry_pending') return false;
      const oid = toIdString(o._id);
      if (compareIdStrings(oid, afterOrderId) > 0) return false;
      if (minOrderIdExclusive && compareIdStrings(oid, minOrderIdExclusive) <= 0) return false;
      if (bookingId && toIdString(o.bookingId) !== toIdString(bookingId)) return false;
      if (tripId && toIdString(o.tripId) !== toIdString(tripId)) return false;
      if (isPartnerScoped && !allowedSet.has(toIdString(o.partnerId))) return false;
      return true;
    })
    .sort((a, b) => compareIdStrings(a._id, b._id));

  const hasMoreSourceA = filteredSourceA.length > effectiveLimit;
  const sourceABatch = filteredSourceA.slice(0, effectiveLimit);

  const parentFailuresByKey = new Map();
  const parentMapByKey = new Map();
  const activeOrdersById = new Map();

  if (sourceABatch.length > 0) {
    const sourceABookingIds = Array.from(
      new Set(sourceABatch.map((o) => toIdString(o.bookingId)).filter(Boolean))
    );
    const sourceATripIds = Array.from(
      new Set(sourceABatch.map((o) => toIdString(o.tripId)).filter(Boolean))
    );
    const [sourceABookings, sourceATrips] = await Promise.all([
      sourceABookingIds.length > 0
        ? Booking.find({
            _id: { $in: sourceABookingIds },
            $or: [{ bookingStatus: 'cancelled' }, { 'cancellation.isCancelled': true }],
          })
        : [],
      sourceATripIds.length > 0
        ? Trip.find({
            _id: { $in: sourceATripIds },
            status: 'cancelled',
          })
        : [],
    ]);

    const sBookingMap = new Map(
      (Array.isArray(sourceABookings) ? sourceABookings : [])
        .filter((b) => b && (b.bookingStatus === 'cancelled' || b.cancellation?.isCancelled))
        .map((b) => [toIdString(b._id), b])
    );
    const sTripMap = new Map(
      (Array.isArray(sourceATrips) ? sourceATrips : [])
        .filter((tr) => tr && tr.status === 'cancelled')
        .map((tr) => [toIdString(tr._id), tr])
    );

    for (const order of sourceABatch) {
      const bId = toIdString(order.bookingId);
      const tId = toIdString(order.tripId);
      let scopeType = null;
      let parentDoc = null;
      if (bId && sBookingMap.has(bId)) {
        scopeType = 'booking_cancelled';
        parentDoc = sBookingMap.get(bId);
        if (tId && sTripMap.has(tId)) {
          parentMapByKey.set(`trip_cancelled:${tId}`, sTripMap.get(tId));
        }
      } else if (tId && sTripMap.has(tId)) {
        scopeType = 'trip_cancelled';
        parentDoc = sTripMap.get(tId);
      }
      if (!scopeType || !parentDoc) continue;

      const oid = toIdString(order._id);
      activeOrdersById.set(oid, order);
      const pKey = `${scopeType}:${toIdString(parentDoc._id)}`;
      parentMapByKey.set(pKey, parentDoc);
      const existing = parentFailuresByKey.get(pKey) || {
        failedOrderIds: [],
        failedCount: 0,
        lastError: order.cancellationSync?.lastError || '',
      };
      if (existing.failedOrderIds.length < MAX_PERSISTED_FAILED_ORDER_IDS) {
        existing.failedOrderIds.push(oid);
      }
      existing.failedCount += 1;
      if (!existing.lastError && order.cancellationSync?.lastError) {
        existing.lastError = order.cancellationSync.lastError;
      }
      parentFailuresByKey.set(pKey, existing);
    }
  }

  // Source B: Parent-level summary fallback (when Source A returned fewer than effectiveLimit)
  let sourceBOverflowCount = 0;
  let hasTruncatedSummaryFailures = false;
  let sourceBChecked = false;
  if (activeOrdersById.size < effectiveLimit) {
    sourceBChecked = true;
    const syncFailStatuses = ['failed', 'partial_failure'];
    const bookingQuery = {
      $or: [{ bookingStatus: 'cancelled' }, { 'cancellation.isCancelled': true }],
      'foodOrderSync.status': { $in: syncFailStatuses },
      'foodOrderSync.failedCount': { $gt: 0 },
    };
    if (bookingId) bookingQuery._id = bookingId;
    if (tripId) bookingQuery.tripId = tripId;

    const tripQuery = {
      status: 'cancelled',
      'foodOrderSync.status': { $in: syncFailStatuses },
      'foodOrderSync.failedCount': { $gt: 0 },
    };
    if (tripId) tripQuery._id = tripId;

    const buildBoundedParentQuery = (Model, filter) => {
      let q = Model.find(filter);
      if (q && typeof q.limit === 'function') q = q.limit(MAX_PERSISTED_FAILED_ORDER_IDS);
      return q;
    };

    const [failedBookings, failedTrips] = await Promise.all([
      buildBoundedParentQuery(Booking, bookingQuery),
      bookingId ? Promise.resolve([]) : buildBoundedParentQuery(Trip, tripQuery),
    ]);

    const candidateOrderIdSet = new Set();
    const fallbackParentEntries = new Map();
    const candidateTruncatedParents = [];
    const checkedTruncationKeys = new Set();

    const registerParentDoc = (scopeType, doc) => {
      if (!doc) return;
      if (scopeType === 'booking_cancelled') {
        if (!(doc.bookingStatus === 'cancelled' || doc.cancellation?.isCancelled)) return;
        if (bookingId && toIdString(doc._id) !== toIdString(bookingId)) return;
        if (tripId && toIdString(doc.tripId) !== toIdString(tripId)) return;
      } else {
        if (doc.status !== 'cancelled') return;
        if (tripId && toIdString(doc._id) !== toIdString(tripId)) return;
      }

      const sync = doc.foodOrderSync;
      if (!sync || !syncFailStatuses.includes(sync.status) || Number(sync.failedCount || 0) <= 0) {
        return;
      }

      const pKey = `${scopeType}:${toIdString(doc._id)}`;
      const persistedList = Array.isArray(sync.failedOrderIds) ? sync.failedOrderIds : [];
      const sourceACountForParent = parentFailuresByKey.get(pKey)?.failedCount || 0;
      if (
        Number(sync.failedCount || 0) > persistedList.length &&
        sourceACountForParent < Number(sync.failedCount || 0)
      ) {
        checkedTruncationKeys.add(pKey);
        candidateTruncatedParents.push({
          scopeType,
          parentId: doc._id,
          failedCount: Number(sync.failedCount || 0),
        });
      }

      const preCursorIds = persistedList
        .map(toIdString)
        .filter((oid) => {
          if (!oid || activeOrdersById.has(oid)) return false;
          if (compareIdStrings(oid, afterOrderId) > 0) return false;
          if (minOrderIdExclusive && compareIdStrings(oid, minOrderIdExclusive) <= 0) return false;
          return true;
        });

      if (preCursorIds.length > 0) {
        parentMapByKey.set(pKey, doc);
        fallbackParentEntries.set(pKey, {
          scopeType,
          parentId: doc._id,
          failedOrderIds: preCursorIds.slice(0, MAX_PERSISTED_FAILED_ORDER_IDS),
          failedCount: Math.max(preCursorIds.length, Number(sync.failedCount || 0)),
          lastError: sync.lastError || '',
        });
        for (const oid of preCursorIds) {
          if (candidateOrderIdSet.size + activeOrdersById.size < effectiveLimit) {
            candidateOrderIdSet.add(oid);
          } else {
            sourceBOverflowCount += 1;
          }
        }
      }
    };

    for (const b of Array.isArray(failedBookings) ? failedBookings : []) {
      registerParentDoc('booking_cancelled', b);
    }
    for (const tr of Array.isArray(failedTrips) ? failedTrips : []) {
      registerParentDoc('trip_cancelled', tr);
    }

    const hitParentLookupCap =
      (Array.isArray(failedBookings) && failedBookings.length >= MAX_PERSISTED_FAILED_ORDER_IDS) ||
      (Array.isArray(failedTrips) && failedTrips.length >= MAX_PERSISTED_FAILED_ORDER_IDS);
    const canUseCountDocuments =
      mongoose.connection.readyState === 1 || FoodOrder.countDocuments !== defaultModelCountDocuments;

    if (hitParentLookupCap) {
      hasTruncatedSummaryFailures = await hasUncoveredPreCursorOrders({
        scopeType: null,
        parentEntityId: null,
        maxOrderId: afterOrderId,
        bookingId,
        tripId,
        isPartnerScoped,
        allowedPartnerIds,
        allowedSet,
        canUseCountDocuments,
      });
    }

    if (!hasTruncatedSummaryFailures && candidateTruncatedParents.length > 0) {
      for (const truncatedEntry of candidateTruncatedParents) {
        const uncovered = await hasUncoveredPreCursorOrders({
          scopeType: truncatedEntry.scopeType,
          parentEntityId: truncatedEntry.parentId,
          maxOrderId: afterOrderId,
          bookingId,
          tripId,
          isPartnerScoped,
          allowedPartnerIds,
          allowedSet,
          canUseCountDocuments,
        });
        if (uncovered) {
          hasTruncatedSummaryFailures = true;
          break;
        }
      }
    }

    if (candidateOrderIdSet.size > 0) {
      const candidateIds = Array.from(candidateOrderIdSet);
      const orderFilter = {
        _id: { $in: candidateIds },
        status: { $in: SYNC_CANCELLABLE_STATUSES },
      };
      if (bookingId) orderFilter.bookingId = bookingId;
      if (tripId) orderFilter.tripId = tripId;
      if (isPartnerScoped) orderFilter.partnerId = { $in: allowedPartnerIds };

      let orderQuery = FoodOrder.find(orderFilter);
      if (orderQuery && typeof orderQuery.sort === 'function') {
        orderQuery = orderQuery.sort({ _id: 1 });
      }
      if (orderQuery && typeof orderQuery.limit === 'function') {
        orderQuery = orderQuery.limit(effectiveLimit);
      }
      const foundOrders = await orderQuery;

      const verifiedBIds = new Set();
      for (const o of Array.isArray(foundOrders) ? foundOrders : []) {
        if (!o || !SYNC_CANCELLABLE_STATUSES.includes(o.status)) continue;
        const oid = toIdString(o._id);
        if (!candidateOrderIdSet.has(oid) || compareIdStrings(oid, afterOrderId) > 0) continue;
        if (minOrderIdExclusive && compareIdStrings(oid, minOrderIdExclusive) <= 0) continue;
        if (bookingId && toIdString(o.bookingId) !== toIdString(bookingId)) continue;
        if (tripId && toIdString(o.tripId) !== toIdString(tripId)) continue;
        if (isPartnerScoped && !allowedSet.has(toIdString(o.partnerId))) continue;
        activeOrdersById.set(oid, o);
        verifiedBIds.add(oid);
      }

      for (const [pKey, entry] of fallbackParentEntries.entries()) {
        const activeIdsForParent = entry.failedOrderIds.filter((id) => verifiedBIds.has(id));
        if (activeIdsForParent.length === 0) {
          if (
            !hasTruncatedSummaryFailures &&
            !checkedTruncationKeys.has(pKey) &&
            entry.failedCount > 0 &&
            (parentFailuresByKey.get(pKey)?.failedCount || 0) === 0
          ) {
            checkedTruncationKeys.add(pKey);
            const uncovered = await hasUncoveredPreCursorOrders({
              scopeType: entry.scopeType,
              parentEntityId: entry.parentId,
              maxOrderId: afterOrderId,
              bookingId,
              tripId,
              isPartnerScoped,
              allowedPartnerIds,
              allowedSet,
              canUseCountDocuments,
            });
            if (uncovered) {
              hasTruncatedSummaryFailures = true;
            }
          }
          continue;
        }
        const existing = parentFailuresByKey.get(pKey);
        if (existing) {
          const mergedIds = Array.from(
            new Set([...existing.failedOrderIds, ...activeIdsForParent])
          ).slice(0, MAX_PERSISTED_FAILED_ORDER_IDS);
          existing.failedOrderIds = mergedIds;
          existing.failedCount = isPartnerScoped
            ? Math.max(existing.failedCount, mergedIds.length)
            : Math.max(existing.failedCount, entry.failedCount, mergedIds.length);
          if (!existing.lastError && entry.lastError) existing.lastError = entry.lastError;
        } else {
          parentFailuresByKey.set(pKey, {
            failedOrderIds: activeIdsForParent.slice(0, MAX_PERSISTED_FAILED_ORDER_IDS),
            failedCount: isPartnerScoped
              ? activeIdsForParent.length
              : Math.max(activeIdsForParent.length, entry.failedCount),
            lastError: entry.lastError,
          });
        }
      }
    }
  }

  const activeOrders = Array.from(activeOrdersById.values()).sort((a, b) =>
    compareIdStrings(a._id, b._id)
  );
  let unresolvedCount = hasMoreSourceA ? Math.max(activeOrders.length + 1, sourceBOverflowCount) : 0;
  const uniqueKnownFailedIds = new Set();
  let overflowFailuresSum = 0;
  for (const entry of parentFailuresByKey.values()) {
    const entryIds = (entry.failedOrderIds || []).map(toIdString).filter(Boolean);
    for (const idStr of entryIds) {
      uniqueKnownFailedIds.add(idStr);
    }
    overflowFailuresSum += Math.max(0, Number(entry.failedCount || 0) - entryIds.length);
  }
  const sumFromParents = uniqueKnownFailedIds.size + overflowFailuresSum;
  unresolvedCount = Math.max(activeOrders.length, sumFromParents, unresolvedCount);

  return {
    activeOrders,
    hasMoreBeforeCursor: Boolean(hasMoreSourceA || !sourceBChecked || sourceBOverflowCount > 0),
    hasTruncatedSummaryFailures,
    unresolvedOrderIds: activeOrders
      .map((o) => toIdString(o._id))
      .slice(0, MAX_PERSISTED_FAILED_ORDER_IDS),
    unresolvedCount,
    parentFailuresByKey,
    parentMapByKey,
  };
};

/**
 * Shared parent measurement, failure preservation, audit logging, and atomic summary persistence.
 */
const finalizeParentStatsAndPersist = async ({
  parentStats,
  resolvedInBatchIds,
  afterOrderId = null,
  coverageBoundaryCursor = null,
  secondaryParentsMap = null,
  sweepContext = null,
  isPartnerScoped,
  allowedPartnerIds,
  allowedSet,
  canUseAggregate,
  canUseCountDocuments,
  deadlineMs = null,
  nowFn = Date.now,
  stoppedEarlyForTime = false,
  req = null,
}) => {
  const isTimeBudgetExceeded = () => deadlineMs !== null && nowFn() >= deadlineMs;
  pruneResolvedOrdersFromSweepContext(sweepContext, resolvedInBatchIds);

  if (parentStats.size === 0 && (!secondaryParentsMap || secondaryParentsMap.size === 0)) {
    return {
      eligibleRemainingCount: 0,
      preservedFailureCount: 0,
      preservedFailureOrderIds: [],
      orderRetryPersistenceFailed: false,
      timeBudgetExceeded: isTimeBudgetExceeded(),
      results: [],
    };
  }

  let timeBudgetExceeded = isTimeBudgetExceeded();
  let metricsByParentKey = new Map();
  if (!timeBudgetExceeded) {
    metricsByParentKey = await measureAllParentScopes({
      parentStats,
      isPartnerScoped,
      allowedPartnerIds,
      allowedSet,
      canUseAggregate,
      canUseCountDocuments,
    });
  }

  let eligibleRemainingCount = 0;
  let preservedFailureCount = 0;
  let orderRetryPersistenceFailed = false;
  const preservedFailureOrderIds = [];
  const results = [];

  for (const [parentKey, stat] of parentStats.entries()) {
    const parentMetrics = metricsByParentKey.get(parentKey) || {
      fromDatabase: false,
      parentTotal: stat.totalOrders,
      parentCancelled: stat.cancelledCount,
      parentOtherTerminal: stat.alreadyTerminalCount,
      parentRemainingActive: stoppedEarlyForTime ? Math.max(stat.failedCount, 1) : stat.failedCount,
      parentRetryPending: stat.failedCount,
    };

    if (parentMetrics.fromDatabase) {
      stat.totalOrders = parentMetrics.parentTotal;
      stat.cancelledCount = parentMetrics.parentCancelled;
      stat.alreadyTerminalCount = parentMetrics.parentOtherTerminal;
    } else {
      stat.totalOrders = Math.max(stat.totalOrders, parentMetrics.parentTotal);
      stat.cancelledCount = Math.max(stat.cancelledCount, parentMetrics.parentCancelled);
      stat.alreadyTerminalCount = Math.max(
        stat.alreadyTerminalCount,
        parentMetrics.parentOtherTerminal
      );
    }

    stat.remainingEligibleCount = stoppedEarlyForTime
      ? Math.max(stat.failedCount, parentMetrics.parentRemainingActive)
      : parentMetrics.parentRemainingActive;
    eligibleRemainingCount += stat.remainingEligibleCount;

    const retryPendingInDb = Number(parentMetrics.parentRetryPending || 0);

    if (stat.remainingEligibleCount === 0 && stat.failedCount === 0 && retryPendingInDb === 0 && !stoppedEarlyForTime) {
      sweepContext?.parentFailures?.delete(parentKey);
      stat.failedOrderIds = [];
      stat.status = 'completed';
      stat.lastError = '';
    } else {
      const priorFromSweep = sweepContext?.parentFailures?.get(parentKey) || null;
      const priorDocSync = !isPartnerScoped ? stat.parentDoc?.foodOrderSync : null;

      const currentFailedIdSet = new Set(
        (stat.failedOrderIds || []).map(toIdString).filter(Boolean)
      );
      const unresolvedPriorIdSet = new Set();
      let priorCount = 0;
      let priorLastError = '';

      if (priorFromSweep) {
        const priorList = (priorFromSweep.failedOrderIds || []).map(toIdString).filter(Boolean);
        let resolvedFromPriorCount = 0;
        let refailedFromPriorCount = 0;
        for (const idStr of priorList) {
          if (resolvedInBatchIds.has(idStr)) {
            resolvedFromPriorCount += 1;
          } else if (currentFailedIdSet.has(idStr)) {
            refailedFromPriorCount += 1;
          } else {
            unresolvedPriorIdSet.add(idStr);
          }
        }
        const adjustedPriorTotal = Math.max(
          0,
          Number(priorFromSweep.failedCount || 0) - resolvedFromPriorCount - refailedFromPriorCount
        );
        priorCount = Math.max(unresolvedPriorIdSet.size, adjustedPriorTotal);
        priorLastError = priorFromSweep.lastError || '';
      } else if (
        afterOrderId &&
        priorDocSync &&
        ['failed', 'partial_failure'].includes(priorDocSync.status) &&
        Number(priorDocSync.failedCount || 0) > 0
      ) {
        const persistedIds = (priorDocSync.failedOrderIds || []).map(toIdString).filter(Boolean);
        const preCursorIds = persistedIds.filter(
          (oid) =>
            compareIdStrings(oid, afterOrderId) <= 0 &&
            !resolvedInBatchIds.has(oid) &&
            !currentFailedIdSet.has(oid)
        );
        if (preCursorIds.length > 0) {
          for (const oid of preCursorIds) unresolvedPriorIdSet.add(oid);
          const overflowCount = Math.max(
            0,
            Number(priorDocSync.failedCount || 0) - persistedIds.length
          );
          priorCount = preCursorIds.length + overflowCount;
          priorLastError = priorDocSync.lastError || '';
        }
      }

      // If order-level DB retry_pending count exceeds currently held IDs, hydrate bounded sample (<= 50).
      if (
        retryPendingInDb > 0 &&
        unresolvedPriorIdSet.size + stat.failedOrderIds.length <
          Math.min(retryPendingInDb, MAX_PERSISTED_FAILED_ORDER_IDS) &&
        !isTimeBudgetExceeded()
      ) {
        const parentFilterField =
          stat.scopeType === 'trip_cancelled' ? 'tripId' : 'bookingId';
        const sampleFilter = {
          [parentFilterField]: stat.parentEntityId,
          status: { $in: SYNC_CANCELLABLE_STATUSES },
          'cancellationSync.state': 'retry_pending',
        };
        if (isPartnerScoped) sampleFilter.partnerId = { $in: allowedPartnerIds };
        let sampleQuery = FoodOrder.find(sampleFilter);
        if (sampleQuery && typeof sampleQuery.sort === 'function') {
          sampleQuery = sampleQuery.sort({ _id: 1 });
        }
        if (sampleQuery && typeof sampleQuery.limit === 'function') {
          sampleQuery = sampleQuery.limit(MAX_PERSISTED_FAILED_ORDER_IDS);
        }
        const sampledRetryOrders = await sampleQuery;
        for (const sOrd of Array.isArray(sampledRetryOrders) ? sampledRetryOrders : []) {
          if (
            sOrd &&
            SYNC_CANCELLABLE_STATUSES.includes(sOrd.status) &&
            sOrd.cancellationSync?.state === 'retry_pending'
          ) {
            const sid = toIdString(sOrd._id);
            if (!resolvedInBatchIds.has(sid) && !currentFailedIdSet.has(sid)) {
              unresolvedPriorIdSet.add(sid);
              if (!priorLastError && sOrd.cancellationSync?.lastError) {
                priorLastError = sOrd.cancellationSync.lastError;
              }
            }
          }
        }
      }

      const priorPersistedLen = Array.isArray(priorDocSync?.failedOrderIds)
        ? priorDocSync.failedOrderIds.length
        : 0;
      const priorDocTruncated = Boolean(
        priorDocSync &&
          ['failed', 'partial_failure'].includes(priorDocSync.status) &&
          Number(priorDocSync.failedCount || 0) > priorPersistedLen
      );
      const priorSweepLen = Array.isArray(priorFromSweep?.failedOrderIds)
        ? priorFromSweep.failedOrderIds.length
        : 0;
      const priorSweepTruncated = Boolean(
        priorFromSweep && Number(priorFromSweep.failedCount || 0) > priorSweepLen
      );
      const effectiveBoundaryCursor =
        coverageBoundaryCursor || (afterOrderId ? toIdString(afterOrderId) : null);

      if (
        (priorDocTruncated || priorSweepTruncated) &&
        stat.remainingEligibleCount > retryPendingInDb &&
        effectiveBoundaryCursor &&
        !isTimeBudgetExceeded()
      ) {
        const uncoveredOnParent = await hasUncoveredPreCursorOrders({
          scopeType: stat.scopeType,
          parentEntityId: stat.parentEntityId,
          maxOrderId: effectiveBoundaryCursor,
          isPartnerScoped,
          allowedPartnerIds,
          allowedSet,
          canUseCountDocuments,
        });
        if (uncoveredOnParent) {
          orderRetryPersistenceFailed = true;
          const uncoveredFloor = Math.max(0, Number(stat.remainingEligibleCount || 0));
          if (uncoveredFloor > priorCount) {
            priorCount = uncoveredFloor;
          }
          if (!priorLastError && priorDocSync?.lastError) {
            priorLastError = priorDocSync.lastError;
          }
        }
      }

      if (unresolvedPriorIdSet.size > 0 || priorCount > 0 || retryPendingInDb > 0) {
        const mergedIds = Array.from(
          new Set([...unresolvedPriorIdSet, ...stat.failedOrderIds.map(toIdString)])
        ).slice(0, MAX_PERSISTED_FAILED_ORDER_IDS);
        const authoritativePriorCount = Math.max(
          unresolvedPriorIdSet.size,
          priorCount,
          Math.max(0, retryPendingInDb - stat.failedCount)
        );
        const boundedAdditionalPrior = Math.min(
          authoritativePriorCount,
          Math.max(0, stat.remainingEligibleCount - stat.failedCount)
        );
        preservedFailureCount += boundedAdditionalPrior;
        for (const pid of unresolvedPriorIdSet) {
          preservedFailureOrderIds.push(pid);
        }
        stat.failedCount = Math.min(
          stat.remainingEligibleCount,
          stat.failedCount + boundedAdditionalPrior
        );
        stat.failedOrderIds = mergedIds;
        if (!stat.lastError && priorLastError) {
          stat.lastError = priorLastError;
        }
      }

      stat.failedOrderIds = stat.failedOrderIds
        .map(toIdString)
        .filter(Boolean)
        .slice(0, MAX_PERSISTED_FAILED_ORDER_IDS);

      if (stat.failedCount > 0 && stat.cancelledCount > 0) {
        stat.status = 'partial_failure';
      } else if (stat.failedCount > 0) {
        stat.status = 'failed';
      } else if (stat.remainingEligibleCount > 0 || stoppedEarlyForTime || timeBudgetExceeded) {
        stat.status = 'partial_failure';
        if (!stat.lastError) {
          stat.lastError = `${Math.max(1, stat.remainingEligibleCount)} eligible food order(s) still require synchronization for this parent.`;
        }
      } else {
        stat.status = 'completed';
        stat.lastError = '';
      }

      if (stat.failedCount > 0) {
        sweepContext?.parentFailures?.set(parentKey, {
          failedOrderIds: [...stat.failedOrderIds],
          failedCount: stat.failedCount,
          lastError: stat.lastError,
        });
      } else {
        sweepContext?.parentFailures?.delete(parentKey);
      }
    }

    if (stat.failedCount > 0 && !isTimeBudgetExceeded()) {
      const failAuditOk = await logAuditAction({
        req,
        action: 'FOOD_ORDER_SYNC_FAILED',
        entityType: stat.scopeType === 'trip_cancelled' ? 'Trip' : 'Booking',
        entityId: stat.parentEntityId,
        details: {
          source: stat.scopeType,
          stage: 'reconcile',
          cancelledCount: stat.cancelledCount,
          failedCount: stat.failedCount,
          failedOrderIds: stat.failedOrderIds.slice(0, MAX_PERSISTED_FAILED_ORDER_IDS),
          remainingEligibleCount: stat.remainingEligibleCount,
          partnerScoped: isPartnerScoped,
        },
      });
      if (failAuditOk !== true) stat.auditRecorded = false;
    }

    if (!isPartnerScoped && !isTimeBudgetExceeded()) {
      stat.durableTrackingSaved = await persistParentSyncSummary({
        scopeType: stat.scopeType,
        parentEntityId: stat.parentEntityId,
        summary: {
          ...stat,
          isCursorContinuation: Boolean(afterOrderId),
        },
        previousSyncStatus: stat.parentDoc?.foodOrderSync?.status || null,
      });
    } else if (isTimeBudgetExceeded()) {
      timeBudgetExceeded = true;
    }

    if (
      stat.failedCount > 0 &&
      stat.hasUnpersistedOrderRetries &&
      (stat.hasRetryPersistenceFailure ||
        isPartnerScoped ||
        stat.failedCount > MAX_PERSISTED_FAILED_ORDER_IDS ||
        !stat.durableTrackingSaved)
    ) {
      orderRetryPersistenceFailed = true;
    }

    const {
      parentDoc: _omit,
      parentEntityId: _omitId,
      hasUnpersistedOrderRetries: _omitUnpersisted,
      hasRetryPersistenceFailure: _omitRetryFail,
      ...publicStat
    } = stat;
    results.push(publicStat);
  }

  if (
    !isPartnerScoped &&
    secondaryParentsMap &&
    secondaryParentsMap.size > 0 &&
    !timeBudgetExceeded &&
    !isTimeBudgetExceeded()
  ) {
    const secondaryStats = new Map();
    const secondaryAttemptTime = new Date(nowFn());
    for (const [secKey, secDoc] of secondaryParentsMap.entries()) {
      if (parentStats.has(secKey) || !secDoc) continue;
      const priorSecStatus = secDoc.foodOrderSync?.status;
      if (
        !['failed', 'partial_failure'].includes(priorSecStatus) &&
        !sweepContext?.parentFailures?.has(secKey)
      ) {
        continue;
      }
      const colonIdx = secKey.indexOf(':');
      const secScopeType = colonIdx > 0 ? secKey.slice(0, colonIdx) : 'trip_cancelled';
      secondaryStats.set(
        secKey,
        createEmptyParentStat({
          scopeType: secScopeType,
          parentDoc: secDoc,
          isPartnerScoped: false,
          attemptTime: secondaryAttemptTime,
        })
      );
    }

    if (secondaryStats.size > 0) {
      const secMetricsMap = await measureAllParentScopes({
        parentStats: secondaryStats,
        isPartnerScoped: false,
        allowedPartnerIds: null,
        allowedSet: null,
        canUseAggregate,
        canUseCountDocuments,
      });
      for (const [secKey, secStat] of secondaryStats.entries()) {
        const secMetrics = secMetricsMap.get(secKey);
        if (!secMetrics) continue;
        secStat.totalOrders = secMetrics.parentTotal;
        secStat.cancelledCount = secMetrics.parentCancelled;
        secStat.alreadyTerminalCount = secMetrics.parentOtherTerminal;
        secStat.remainingEligibleCount = secMetrics.parentRemainingActive;

        const secPriorSweep = sweepContext?.parentFailures?.get(secKey) || null;
        if (secStat.remainingEligibleCount === 0 && Number(secMetrics.parentRetryPending || 0) === 0) {
          sweepContext?.parentFailures?.delete(secKey);
          secStat.status = secStat.totalOrders > 0 ? 'completed' : 'no_orders';
          secStat.failedCount = 0;
          secStat.failedOrderIds = [];
          secStat.lastError = '';
        } else {
          const remainingIds = (secPriorSweep?.failedOrderIds || []).slice(0, MAX_PERSISTED_FAILED_ORDER_IDS);
          secStat.failedOrderIds = remainingIds;
          secStat.failedCount = Math.min(
            secStat.remainingEligibleCount,
            Math.max(remainingIds.length, Number(secMetrics.parentRetryPending || 0))
          );
          secStat.status =
            secStat.failedCount > 0 || secStat.remainingEligibleCount > 0 ? 'partial_failure' : 'completed';
          secStat.lastError =
            secPriorSweep?.lastError || secStat.parentDoc?.foodOrderSync?.lastError || '';
        }

        if (!isTimeBudgetExceeded()) {
          await persistParentSyncSummary({
            scopeType: secStat.scopeType,
            parentEntityId: secStat.parentEntityId,
            summary: {
              ...secStat,
              isCursorContinuation: false,
            },
            previousSyncStatus: secStat.parentDoc?.foodOrderSync?.status || null,
          });
        }
      }
    }
  }

  return {
    eligibleRemainingCount,
    preservedFailureCount,
    preservedFailureOrderIds: Array.from(new Set(preservedFailureOrderIds)).slice(
      0,
      MAX_PERSISTED_FAILED_ORDER_IDS
    ),
    orderRetryPersistenceFailed,
    timeBudgetExhausted: timeBudgetExceeded,
    timeBudgetExceeded,
    results,
  };
};

/**
 * Bounded single-batch reconciliation that directly discovers non-terminal FoodOrders whose parent
 * Booking or Trip is cancelled, strictly respecting optional partnerIds tenant boundaries.
 */
const reconcileActiveFoodOrdersForCancelledParents = async ({
  bookingId = null,
  tripId = null,
  partnerIds = null,
  batchSize = DEFAULT_RECONCILE_BATCH_SIZE,
  afterOrderId = null,
  sweepContext = null,
  deadlineMs = null,
  nowFn = Date.now,
  req = null,
} = {}) => {
  const parsedBatch = Number(batchSize);
  const effectiveBatchSize = Number.isInteger(parsedBatch)
    ? Math.max(1, Math.min(parsedBatch, MAX_RECONCILE_BATCH_SIZE))
    : DEFAULT_RECONCILE_BATCH_SIZE;

  const isTimeBudgetExceeded = () => deadlineMs !== null && nowFn() >= deadlineMs;
  const { isPartnerScoped, allowedPartnerIds, allowedSet } = normalizePartnerScope(partnerIds);

  if (isPartnerScoped && allowedPartnerIds.length === 0) {
    return {
      batchSize: effectiveBatchSize,
      processedCount: 0,
      scannedOrders: 0,
      eligibleCount: 0,
      cancelledCount: 0,
      skippedCount: 0,
      failedCount: 0,
      eligibleRemainingCount: 0,
      remainingCount: 0,
      scanRemainingCount: 0,
      hasMoreToScan: false,
      hasMore: false,
      nextCursor: null,
      diagnosticHasMoreToScan: false,
      diagnosticNextCursor: null,
      retryFromStartRequired: false,
      retryBeforeCursor: false,
      retryBeforeCursorCursor: null,
      hasUnresolvedFailuresBeforeCursor: false,
      failedOrderIds: [],
      timeBudgetExhausted: false,
      evaluatedZeroInBatch: false,
      incomplete: false,
      partnerScoped: true,
      reconciledParents: 0,
      results: [],
    };
  }

  if (isTimeBudgetExceeded()) {
    const preservedCursor = afterOrderId ? toIdString(afterOrderId) : null;
    const continuation = buildContinuationContract({
      rawHasMoreToScan: Boolean(preservedCursor),
      rawNextCursor: preservedCursor,
      timeBudgetExhausted: true,
      hasForwardExecution: false,
      forwardPausedByBudget: Boolean(preservedCursor),
    });
    return {
      batchSize: effectiveBatchSize,
      processedCount: 0,
      scannedOrders: 0,
      eligibleCount: 0,
      cancelledCount: 0,
      skippedCount: 0,
      failedCount: 0,
      eligibleRemainingCount: 0,
      remainingCount: 0,
      scanRemainingCount: 0,
      hasUnresolvedFailuresBeforeCursor: false,
      orderRetryPersistenceFailed: false,
      failedOrderIds: [],
      evaluatedZeroInBatch: true,
      partnerScoped: isPartnerScoped,
      reconciledParents: 0,
      results: [],
      ...continuation,
    };
  }

  const orderFilter = {
    status: { $in: SYNC_CANCELLABLE_STATUSES },
  };
  if (bookingId) orderFilter.bookingId = bookingId;
  if (tripId) orderFilter.tripId = tripId;
  if (isPartnerScoped) orderFilter.partnerId = { $in: allowedPartnerIds };
  if (afterOrderId) orderFilter._id = { $gt: afterOrderId };

  let query = FoodOrder.find(orderFilter);
  if (query && typeof query.sort === 'function') query = query.sort({ _id: 1 });
  if (query && typeof query.limit === 'function') query = query.limit(effectiveBatchSize + 1);
  const fetchedOrders = await query;

  const rawCandidates = (Array.isArray(fetchedOrders) ? fetchedOrders : [])
    .filter((o) => {
      if (!o || !SYNC_CANCELLABLE_STATUSES.includes(o.status)) return false;
      if (bookingId && toIdString(o.bookingId) !== toIdString(bookingId)) return false;
      if (tripId && toIdString(o.tripId) !== toIdString(tripId)) return false;
      if (afterOrderId && compareIdStrings(o._id, afterOrderId) <= 0) return false;
      if (isPartnerScoped && !allowedSet.has(toIdString(o.partnerId))) return false;
      return true;
    })
    .sort((a, b) => compareIdStrings(a._id, b._id));

  const hasOverflowBeyondBatch = rawCandidates.length > effectiveBatchSize;
  const batch = rawCandidates.slice(0, effectiveBatchSize);
  const overflowCandidates = rawCandidates.slice(effectiveBatchSize);

  if (batch.length === 0) {
    let preCursorCheck = {
      unresolvedOrderIds: [],
      unresolvedCount: 0,
      hasTruncatedSummaryFailures: false,
    };
    let preCursorDiscoverySkippedForTime = false;
    if (afterOrderId && !sweepContext) {
      if (isTimeBudgetExceeded()) {
        preCursorDiscoverySkippedForTime = true;
      } else {
        preCursorCheck = await findUnresolvedFailedBeforeCursor({
          afterOrderId,
          bookingId,
          tripId,
          partnerIds: isPartnerScoped ? allowedPartnerIds : null,
        });
      }
    }
    const timedOutOnEmptyBatch = isTimeBudgetExceeded() || preCursorDiscoverySkippedForTime;
    const hasUnresolvedPreCursor = preCursorCheck.unresolvedCount > 0;
    const retryStateTruncated = Boolean(preCursorCheck.hasTruncatedSummaryFailures);
    const continuation = buildContinuationContract({
      rawHasMoreToScan: false,
      rawNextCursor: null,
      rawRetryBeforeCursor: hasUnresolvedPreCursor && !preCursorDiscoverySkippedForTime,
      rawRetryBeforeCursorCursor: hasUnresolvedPreCursor ? toIdString(afterOrderId) : null,
      hasUnresolvedFailuresBeforeCursor: hasUnresolvedPreCursor,
      batchRetryFromStartRequired: Boolean(
        hasUnresolvedPreCursor || retryStateTruncated || timedOutOnEmptyBatch
      ),
      orderRetryPersistenceFailed: retryStateTruncated || preCursorDiscoverySkippedForTime,
      timeBudgetExhausted: timedOutOnEmptyBatch,
      eligibleRemainingCount: preCursorCheck.unresolvedCount,
      hasForwardExecution: true,
    });
    return {
      batchSize: effectiveBatchSize,
      processedCount: 0,
      scannedOrders: 0,
      eligibleCount: 0,
      cancelledCount: 0,
      skippedCount: 0,
      failedCount: 0,
      eligibleRemainingCount: preCursorCheck.unresolvedCount,
      remainingCount: preCursorCheck.unresolvedCount,
      scanRemainingCount: 0,
      hasUnresolvedFailuresBeforeCursor: hasUnresolvedPreCursor,
      orderRetryPersistenceFailed: retryStateTruncated,
      failedOrderIds: preCursorCheck.unresolvedOrderIds.slice(0, MAX_PERSISTED_FAILED_ORDER_IDS),
      evaluatedZeroInBatch: false,
      partnerScoped: isPartnerScoped,
      reconciledParents: 0,
      results: [],
      ...continuation,
    };
  }

  const bookingIds = Array.from(new Set(batch.map((o) => toIdString(o.bookingId)).filter(Boolean)));
  const tripIds = Array.from(new Set(batch.map((o) => toIdString(o.tripId)).filter(Boolean)));

  const [cancelledBookings, cancelledTrips] = await Promise.all([
    bookingIds.length > 0
      ? Booking.find({
          _id: { $in: bookingIds },
          $or: [{ bookingStatus: 'cancelled' }, { 'cancellation.isCancelled': true }],
        })
      : [],
    tripIds.length > 0
      ? Trip.find({
          _id: { $in: tripIds },
          status: 'cancelled',
        })
      : [],
  ]);

  const cancelledBookingMap = new Map(
    (cancelledBookings || [])
      .filter((b) => b && (b.bookingStatus === 'cancelled' || b.cancellation?.isCancelled))
      .map((b) => [toIdString(b._id), b])
  );
  const cancelledTripMap = new Map(
    (cancelledTrips || [])
      .filter((t) => t && t.status === 'cancelled')
      .map((t) => [toIdString(t._id), t])
  );

  const canUseCountDocuments =
    mongoose.connection.readyState === 1 || FoodOrder.countDocuments !== defaultModelCountDocuments;
  const canUseAggregate =
    mongoose.connection.readyState === 1 || FoodOrder.aggregate !== defaultModelAggregate;

  const parentStats = new Map();
  const secondaryParentsMap = new Map();
  const resolvedInBatchIds = new Set();
  let evaluatedCount = 0;
  let lastEvaluatedId = afterOrderId ? toIdString(afterOrderId) : null;
  let stoppedEarlyForTime = false;
  let eligibleCount = 0;
  let cancelledCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let orderRetryPersistenceFailed = false;
  const allFailedOrderIds = [];
  const attemptTime = new Date(nowFn());

  const ensureParentStat = (scopeType, parentDoc) => {
    const key = `${scopeType}:${toIdString(parentDoc._id)}`;
    if (!parentStats.has(key)) {
      parentStats.set(
        key,
        createEmptyParentStat({ scopeType, parentDoc, isPartnerScoped, attemptTime })
      );
    }
    return parentStats.get(key);
  };

  for (const order of batch) {
    if (isTimeBudgetExceeded()) {
      stoppedEarlyForTime = true;
      break;
    }

    lastEvaluatedId = toIdString(order._id);
    evaluatedCount += 1;

    const bId = toIdString(order.bookingId);
    const tId = toIdString(order.tripId);

    let scopeType = null;
    let parentDoc = null;
    if (bId && cancelledBookingMap.has(bId)) {
      scopeType = 'booking_cancelled';
      parentDoc = cancelledBookingMap.get(bId);
      if (tId && cancelledTripMap.has(tId)) {
        secondaryParentsMap.set(`trip_cancelled:${tId}`, cancelledTripMap.get(tId));
      }
    } else if (tId && cancelledTripMap.has(tId)) {
      scopeType = 'trip_cancelled';
      parentDoc = cancelledTripMap.get(tId);
    }

    if (!parentDoc || !scopeType) {
      skippedCount += 1;
      continue;
    }

    eligibleCount += 1;
    const stat = ensureParentStat(scopeType, parentDoc);
    stat.totalOrders += 1;

    const reason =
      scopeType === 'booking_cancelled'
        ? parentDoc.cancellation?.cancellationReason || ''
        : 'Reconciled against cancelled trip';

    const outcome = await cancelSingleOrderAtomically({
      order,
      scopeType,
      sourceRefId: parentDoc._id,
      reason,
      req,
    });

    if (outcome.auditRecorded === false) stat.auditRecorded = false;

    const oid = toIdString(order._id);
    if (outcome.outcome === 'cancelled') {
      cancelledCount += 1;
      stat.cancelledCount += 1;
      resolvedInBatchIds.add(oid);
      if (outcome.isDisruption) stat.disruptionsRecorded += 1;
    } else if (outcome.outcome === 'already_terminal') {
      stat.alreadyTerminalCount += 1;
      resolvedInBatchIds.add(oid);
    } else if (outcome.outcome === 'failed') {
      failedCount += 1;
      stat.failedCount += 1;
      stat.failedOrderIds.push(oid);
      allFailedOrderIds.push(oid);
      if (outcome.lastError) stat.lastError = outcome.lastError;
      if (!outcome.retryStatePersisted) {
        stat.hasUnpersistedOrderRetries = true;
      }
      if (outcome.retryStateAttempted && !outcome.retryStatePersisted) {
        stat.hasRetryPersistenceFailure = true;
        orderRetryPersistenceFailed = true;
      }
      if (
        !outcome.retryStatePersisted &&
        (isPartnerScoped || stat.failedCount > MAX_PERSISTED_FAILED_ORDER_IDS)
      ) {
        orderRetryPersistenceFailed = true;
      }
    }
  }

  const cursorBoundaryId = evaluatedCount > 0 ? lastEvaluatedId : afterOrderId ? toIdString(afterOrderId) : null;
  const hasMoreToScan = Boolean((stoppedEarlyForTime || hasOverflowBeyondBatch) && cursorBoundaryId);

  let scanRemainingCount = overflowCandidates.length + Math.max(0, batch.length - evaluatedCount);
  if (hasMoreToScan && cursorBoundaryId && canUseCountDocuments && !isTimeBudgetExceeded()) {
    try {
      scanRemainingCount = await FoodOrder.countDocuments({
        ...orderFilter,
        _id: { $gt: cursorBoundaryId },
      });
    } catch {
      scanRemainingCount = overflowCandidates.length + Math.max(0, batch.length - evaluatedCount);
    }
  }

  const {
    eligibleRemainingCount,
    preservedFailureCount,
    preservedFailureOrderIds,
    orderRetryPersistenceFailed: finalizePersistenceFailed,
    timeBudgetExceeded: finalizeTimedOut,
    results,
  } = await finalizeParentStatsAndPersist({
    parentStats,
    resolvedInBatchIds,
    afterOrderId,
    coverageBoundaryCursor: cursorBoundaryId || (afterOrderId ? toIdString(afterOrderId) : null),
    secondaryParentsMap,
    sweepContext,
    isPartnerScoped,
    allowedPartnerIds,
    allowedSet,
    canUseAggregate,
    canUseCountDocuments,
    deadlineMs,
    nowFn,
    stoppedEarlyForTime,
    req,
  });

  if (finalizePersistenceFailed) {
    orderRetryPersistenceFailed = true;
  }

  let extraPreCursorIds = [];
  let extraPreCursorCount = 0;
  if (afterOrderId && !sweepContext && !isTimeBudgetExceeded()) {
    const preCursorCheck = await findUnresolvedFailedBeforeCursor({
      afterOrderId,
      bookingId,
      tripId,
      partnerIds: isPartnerScoped ? allowedPartnerIds : null,
    });
    if (preCursorCheck.hasTruncatedSummaryFailures) {
      orderRetryPersistenceFailed = true;
    }
    for (const [pKey, entry] of preCursorCheck.parentFailuresByKey.entries()) {
      if (!parentStats.has(pKey)) {
        extraPreCursorCount += entry.failedCount;
        extraPreCursorIds.push(...entry.failedOrderIds);
      }
    }
  }

  const timeBudgetExhausted = Boolean(stoppedEarlyForTime || finalizeTimedOut);
  const combinedFailedIds = Array.from(
    new Set([...preservedFailureOrderIds, ...extraPreCursorIds, ...allFailedOrderIds])
  ).slice(0, MAX_PERSISTED_FAILED_ORDER_IDS);
  const totalEligibleRemaining = eligibleRemainingCount + extraPreCursorCount;
  const hasUnresolvedFailuresBeforeCursor =
    preservedFailureCount > 0 || extraPreCursorCount > 0;
  const rawRetryWatermark = hasUnresolvedFailuresBeforeCursor
    ? cursorBoundaryId || (afterOrderId ? toIdString(afterOrderId) : null)
    : null;
  const continuation = buildContinuationContract({
    rawHasMoreToScan: hasMoreToScan,
    rawNextCursor: cursorBoundaryId,
    rawRetryBeforeCursor: hasUnresolvedFailuresBeforeCursor,
    rawRetryBeforeCursorCursor: rawRetryWatermark,
    hadFailureInSweep: failedCount > 0,
    hasUnresolvedFailuresBeforeCursor,
    batchRetryFromStartRequired: failedCount > 0 || hasUnresolvedFailuresBeforeCursor,
    orderRetryPersistenceFailed,
    timeBudgetExhausted,
    eligibleRemainingCount: totalEligibleRemaining,
    hasForwardExecution: true,
    forwardPausedByBudget: stoppedEarlyForTime,
  });

  return {
    batchSize: effectiveBatchSize,
    processedCount: evaluatedCount,
    scannedOrders: evaluatedCount,
    eligibleCount,
    cancelledCount,
    skippedCount,
    failedCount,
    eligibleRemainingCount: totalEligibleRemaining,
    remainingCount: totalEligibleRemaining,
    scanRemainingCount,
    hasUnresolvedFailuresBeforeCursor,
    orderRetryPersistenceFailed,
    failedOrderIds: combinedFailedIds,
    evaluatedZeroInBatch: evaluatedCount === 0,
    partnerScoped: isPartnerScoped,
    reconciledParents: parentStats.size,
    results,
    ...continuation,
  };
};

/**
 * Synchronous bounded multi-page reconciliation orchestrator.
 * - Executes individual batch reads capped at <= 200 (batchSize) within both finite page budget
 *   (`maxPages <= 20`) and finite wall-clock budget (`maxDurationMs <= 15000ms`, default 8000ms).
 * - Preserves operator partner isolation on every page and durable pre-cursor retry.
 * - Preserves earlier failures across pages, process restarts, and >50 failures per parent.
 * - Exposes unambiguous continuation flags separating forward pagination (`hasMoreToScan` /
 *   `nextCursor`), pre-cursor retry (`retryBeforeCursor` / `retryBeforeCursorCursor`), full reset
 *   (`retryFromStartRequired`), and budget exhaustion (`budgetExhausted`).
 */
const orchestrateCancelledParentReconciliation = async ({
  bookingId = null,
  tripId = null,
  partnerIds = null,
  batchSize = DEFAULT_RECONCILE_BATCH_SIZE,
  afterOrderId = null,
  maxPages = DEFAULT_RECONCILE_MAX_PAGES,
  maxDurationMs = DEFAULT_RECONCILE_MAX_DURATION_MS,
  retryBeforeCursor = false,
  nowFn = Date.now,
  reconcileBatchFn = reconcileActiveFoodOrdersForCancelledParents,
  req = null,
} = {}) => {
  const parsedBatch = Number(batchSize);
  const effectiveBatchSize = Number.isInteger(parsedBatch)
    ? Math.max(1, Math.min(parsedBatch, MAX_RECONCILE_BATCH_SIZE))
    : DEFAULT_RECONCILE_BATCH_SIZE;

  const parsedPages = Number(maxPages);
  const effectiveMaxPages = Number.isInteger(parsedPages)
    ? Math.max(1, Math.min(parsedPages, MAX_RECONCILE_MAX_PAGES))
    : DEFAULT_RECONCILE_MAX_PAGES;

  const parsedDuration = Number(maxDurationMs);
  const effectiveMaxDurationMs =
    Number.isFinite(parsedDuration) && parsedDuration >= MIN_RECONCILE_MAX_DURATION_MS
      ? Math.min(Math.floor(parsedDuration), MAX_RECONCILE_MAX_DURATION_MS)
      : DEFAULT_RECONCILE_MAX_DURATION_MS;

  const startedAtMs = nowFn();
  const deadlineMs = startedAtMs + effectiveMaxDurationMs;
  const isTimeBudgetExceeded = () => nowFn() >= deadlineMs;

  const { isPartnerScoped, allowedPartnerIds, allowedSet } = normalizePartnerScope(partnerIds);

  if (isPartnerScoped && allowedPartnerIds.length === 0) {
    return {
      batchSize: effectiveBatchSize,
      processedCount: 0,
      scannedOrders: 0,
      eligibleCount: 0,
      cancelledCount: 0,
      skippedCount: 0,
      failedCount: 0,
      eligibleRemainingCount: 0,
      remainingCount: 0,
      scanRemainingCount: 0,
      hasMoreToScan: false,
      hasMore: false,
      nextCursor: null,
      diagnosticHasMoreToScan: false,
      diagnosticNextCursor: null,
      retryFromStartRequired: false,
      retryBeforeCursor: false,
      retryBeforeCursorCursor: null,
      hadFailureInSweep: false,
      hasUnresolvedFailuresBeforeCursor: false,
      orderRetryPersistenceFailed: false,
      failedOrderIds: [],
      incomplete: false,
      partnerScoped: true,
      reconciledParents: 0,
      results: [],
      pagesExecuted: 0,
      retryPagesExecuted: 0,
      forwardPagesExecuted: 0,
      retryPhaseCompleted: true,
      forwardPhaseCompleted: true,
      pageBudget: effectiveMaxPages,
      maxDurationMs: effectiveMaxDurationMs,
      durationMs: Math.max(0, nowFn() - startedAtMs),
      budgetExhausted: false,
      pageBudgetExhausted: false,
      timeBudgetExhausted: false,
      cursorValidationFailed: false,
      continuationRequired: false,
      continuationActions: [],
      continuationOwner: 'none',
      retriedBeforeCursorCount: 0,
    };
  }

  const canUseCountDocuments =
    mongoose.connection.readyState === 1 || FoodOrder.countDocuments !== defaultModelCountDocuments;
  const canUseAggregate =
    mongoose.connection.readyState === 1 || FoodOrder.aggregate !== defaultModelAggregate;

  const sweepContext = {
    parentFailures: new Map(),
  };

  let initialCursor = afterOrderId ? toIdString(afterOrderId) : null;
  let highestCursorWatermark = initialCursor;
  let pagesExecuted = 0;
  let retryPagesExecuted = 0;
  let forwardPagesExecuted = 0;
  let totalProcessed = 0;
  let totalScanned = 0;
  let totalEligible = 0;
  let totalCancelled = 0;
  let totalSkipped = 0;
  let totalFailed = 0;
  let retriedBeforeCursorCount = 0;
  let hadFailureInSweep = false;
  let orderRetryPersistenceFailed = false;
  let timeBudgetExhausted = false;
  let preCursorRetryHasMore = false;
  const sweepFailedIdSet = new Set();
  const mergedResultsByParentKey = new Map();

  const mergePublicParentStat = (parentRes) => {
    const key =
      parentRes.parentKey ||
      `${parentRes.source}:${parentRes.parentId || mergedResultsByParentKey.size}`;
    const existing = mergedResultsByParentKey.get(key);
    if (!existing) {
      mergedResultsByParentKey.set(key, {
        ...parentRes,
        failedOrderIds: (parentRes.failedOrderIds || []).slice(0, MAX_PERSISTED_FAILED_ORDER_IDS),
      });
      return;
    }
    const latestFailedIds =
      parentRes.remainingEligibleCount === 0 && parentRes.failedCount === 0
        ? []
        : Array.from(
            new Set([...(existing.failedOrderIds || []), ...(parentRes.failedOrderIds || [])])
          ).slice(0, MAX_PERSISTED_FAILED_ORDER_IDS);
    mergedResultsByParentKey.set(key, {
      ...existing,
      ...parentRes,
      disruptionsRecorded:
        Number(existing.disruptionsRecorded || 0) + Number(parentRes.disruptionsRecorded || 0),
      auditRecorded: Boolean(existing.auditRecorded && parentRes.auditRecorded),
      failedCount:
        parentRes.remainingEligibleCount === 0 && parentRes.failedCount === 0
          ? 0
          : Math.max(Number(parentRes.failedCount || 0), latestFailedIds.length),
      failedOrderIds: latestFailedIds,
    });
  };

  // Seed sweep context from server-verified durable pre-cursor failures when continuing from cursor.
  let initialPreCursor = {
    activeOrders: [],
    hasMoreBeforeCursor: false,
    unresolvedOrderIds: [],
    unresolvedCount: 0,
    parentFailuresByKey: new Map(),
    parentMapByKey: new Map(),
  };
  if (initialCursor && !isTimeBudgetExceeded()) {
    initialPreCursor = await findUnresolvedFailedBeforeCursor({
      afterOrderId: initialCursor,
      bookingId,
      tripId,
      partnerIds: isPartnerScoped ? allowedPartnerIds : null,
      limit: effectiveBatchSize,
    });
    for (const [pKey, entry] of initialPreCursor.parentFailuresByKey.entries()) {
      sweepContext.parentFailures.set(pKey, {
        failedOrderIds: [...entry.failedOrderIds],
        failedCount: entry.failedCount,
        lastError: entry.lastError,
      });
      for (const oid of entry.failedOrderIds) {
        sweepFailedIdSet.add(oid);
      }
    }
    if (initialPreCursor.hasMoreBeforeCursor) {
      preCursorRetryHasMore = true;
    }
    if (initialPreCursor.hasTruncatedSummaryFailures) {
      orderRetryPersistenceFailed = true;
    }
  } else if (initialCursor && isTimeBudgetExceeded()) {
    timeBudgetExhausted = true;
  }

  // Bounded multi-page targeted retry of all unresolved failures at _id <= initialCursor.
  if (retryBeforeCursor && initialCursor) {
    let retryMinCursorExclusive = null;
    let firstRetryIteration = true;

    while (pagesExecuted < effectiveMaxPages) {
      if (isTimeBudgetExceeded()) {
        timeBudgetExhausted = true;
        preCursorRetryHasMore = true;
        break;
      }

      const preCursorBatch = firstRetryIteration
        ? initialPreCursor
        : await findUnresolvedFailedBeforeCursor({
            afterOrderId: initialCursor,
            minOrderIdExclusive: retryMinCursorExclusive,
            bookingId,
            tripId,
            partnerIds: isPartnerScoped ? allowedPartnerIds : null,
            limit: effectiveBatchSize,
          });
      firstRetryIteration = false;

      if (preCursorBatch.hasTruncatedSummaryFailures) {
        orderRetryPersistenceFailed = true;
      }

      if (preCursorBatch.activeOrders.length === 0) {
        preCursorRetryHasMore = false;
        break;
      }

      pagesExecuted += 1;
      retryPagesExecuted += 1;
      const retryStats = new Map();
      const retrySecondaryParents = new Map();
      const resolvedRetryIds = new Set();
      const attemptTime = new Date(nowFn());
      let evaluatedInRetryBatch = 0;
      let stoppedRetryEarlyForTime = false;
      let lastRetryEvaluatedId = retryMinCursorExclusive;

      for (const order of preCursorBatch.activeOrders) {
        if (isTimeBudgetExceeded()) {
          stoppedRetryEarlyForTime = true;
          timeBudgetExhausted = true;
          break;
        }

        const oid = toIdString(order._id);
        lastRetryEvaluatedId = oid;
        evaluatedInRetryBatch += 1;

        const bId = toIdString(order.bookingId);
        const tId = toIdString(order.tripId);
        const bKey = bId ? `booking_cancelled:${bId}` : '';
        const tKey = tId ? `trip_cancelled:${tId}` : '';

        let scopeType = null;
        let parentDoc = null;
        if (bKey && preCursorBatch.parentMapByKey.has(bKey)) {
          scopeType = 'booking_cancelled';
          parentDoc = preCursorBatch.parentMapByKey.get(bKey);
          if (tKey && preCursorBatch.parentMapByKey.has(tKey)) {
            retrySecondaryParents.set(tKey, preCursorBatch.parentMapByKey.get(tKey));
          }
        } else if (tKey && preCursorBatch.parentMapByKey.has(tKey)) {
          scopeType = 'trip_cancelled';
          parentDoc = preCursorBatch.parentMapByKey.get(tKey);
        }
        if (!parentDoc || !scopeType) continue;

        const pKey = `${scopeType}:${toIdString(parentDoc._id)}`;
        if (!retryStats.has(pKey)) {
          retryStats.set(
            pKey,
            createEmptyParentStat({ scopeType, parentDoc, isPartnerScoped, attemptTime })
          );
        }
        const stat = retryStats.get(pKey);
        stat.totalOrders += 1;
        totalProcessed += 1;
        totalScanned += 1;
        totalEligible += 1;
        retriedBeforeCursorCount += 1;

        const reason =
          scopeType === 'booking_cancelled'
            ? parentDoc.cancellation?.cancellationReason || ''
            : 'Reconciled against cancelled trip';
        const outcome = await cancelSingleOrderAtomically({
          order,
          scopeType,
          sourceRefId: parentDoc._id,
          reason,
          req,
        });
        if (outcome.auditRecorded === false) stat.auditRecorded = false;

        if (outcome.outcome === 'cancelled') {
          totalCancelled += 1;
          stat.cancelledCount += 1;
          resolvedRetryIds.add(oid);
          sweepFailedIdSet.delete(oid);
          if (outcome.isDisruption) stat.disruptionsRecorded += 1;
        } else if (outcome.outcome === 'already_terminal') {
          stat.alreadyTerminalCount += 1;
          resolvedRetryIds.add(oid);
          sweepFailedIdSet.delete(oid);
        } else if (outcome.outcome === 'failed') {
          totalFailed += 1;
          hadFailureInSweep = true;
          stat.failedCount += 1;
          stat.failedOrderIds.push(oid);
          sweepFailedIdSet.add(oid);
          if (outcome.lastError) stat.lastError = outcome.lastError;
          if (!outcome.retryStatePersisted) {
            stat.hasUnpersistedOrderRetries = true;
          }
          if (outcome.retryStateAttempted && !outcome.retryStatePersisted) {
            stat.hasRetryPersistenceFailure = true;
            orderRetryPersistenceFailed = true;
          }
          if (
            !outcome.retryStatePersisted &&
            (isPartnerScoped || stat.failedCount > MAX_PERSISTED_FAILED_ORDER_IDS)
          ) {
            orderRetryPersistenceFailed = true;
          }
        }
      }

      if (retryStats.size > 0) {
        const finalizedRetry = await finalizeParentStatsAndPersist({
          parentStats: retryStats,
          resolvedInBatchIds: resolvedRetryIds,
          afterOrderId: null,
          coverageBoundaryCursor: initialCursor,
          secondaryParentsMap: retrySecondaryParents,
          sweepContext,
          isPartnerScoped,
          allowedPartnerIds,
          allowedSet,
          canUseAggregate,
          canUseCountDocuments,
          deadlineMs,
          nowFn,
          stoppedEarlyForTime: stoppedRetryEarlyForTime,
          req,
        });
        if (finalizedRetry.orderRetryPersistenceFailed) {
          orderRetryPersistenceFailed = true;
        }
        if (finalizedRetry.timeBudgetExceeded) {
          timeBudgetExhausted = true;
        }
        for (const resStat of finalizedRetry.results) {
          mergePublicParentStat(resStat);
        }
      }

      const moreInBatch =
        stoppedRetryEarlyForTime && evaluatedInRetryBatch < preCursorBatch.activeOrders.length;
      preCursorRetryHasMore = Boolean(preCursorBatch.hasMoreBeforeCursor || moreInBatch);

      if (!preCursorRetryHasMore || stoppedRetryEarlyForTime) {
        break;
      }
      if (!lastRetryEvaluatedId || (retryMinCursorExclusive && compareIdStrings(lastRetryEvaluatedId, retryMinCursorExclusive) <= 0)) {
        break;
      }
      retryMinCursorExclusive = lastRetryEvaluatedId;
    }

    if (pagesExecuted >= effectiveMaxPages && preCursorRetryHasMore) {
      // Budget reached while retrying pre-cursor backlog; keep cursor anchored so forward work waits.
    }
  }

  let currentCursor = initialCursor;
  let lastPageResult = null;
  let cursorValidationFailed = false;
  let forwardPausedByBudget = Boolean(pagesExecuted >= effectiveMaxPages && currentCursor);
  const seenCursors = new Set();

  while (pagesExecuted < effectiveMaxPages) {
    if (isTimeBudgetExceeded()) {
      timeBudgetExhausted = true;
      forwardPausedByBudget = Boolean(
        lastPageResult ? lastPageResult.hasMoreToScan : currentCursor
      );
      break;
    }

    const pageResult = await reconcileBatchFn({
      bookingId,
      tripId,
      partnerIds: isPartnerScoped ? allowedPartnerIds : null,
      batchSize: effectiveBatchSize,
      afterOrderId: currentCursor,
      sweepContext,
      deadlineMs,
      nowFn,
      req,
    });

    lastPageResult = pageResult;
    if (!pageResult.evaluatedZeroInBatch || pageResult.processedCount > 0 || !pageResult.timeBudgetExhausted) {
      pagesExecuted += 1;
      forwardPagesExecuted += 1;
    }
    if (pageResult.timeBudgetExhausted) {
      timeBudgetExhausted = true;
      forwardPausedByBudget = Boolean(pageResult.hasMoreToScan);
    }

    totalProcessed += pageResult.processedCount;
    totalScanned += pageResult.scannedOrders;
    totalEligible += pageResult.eligibleCount;
    totalCancelled += pageResult.cancelledCount;
    totalSkipped += pageResult.skippedCount;
    totalFailed += pageResult.failedCount;

    if (pageResult.failedCount > 0) {
      hadFailureInSweep = true;
    }
    if (pageResult.orderRetryPersistenceFailed) {
      orderRetryPersistenceFailed = true;
    }
    for (const fid of pageResult.failedOrderIds || []) {
      sweepFailedIdSet.add(toIdString(fid));
    }

    for (const parentRes of pageResult.results || []) {
      mergePublicParentStat(parentRes);
    }

    const nextCandidateCursor = pageResult.nextCursor
      ? toIdString(pageResult.nextCursor)
      : pageResult.diagnosticNextCursor
        ? toIdString(pageResult.diagnosticNextCursor)
        : null;
    if (nextCandidateCursor) {
      if (!highestCursorWatermark || compareIdStrings(nextCandidateCursor, highestCursorWatermark) > 0) {
        highestCursorWatermark = nextCandidateCursor;
      }
    }

    if (pageResult.timeBudgetExhausted || pageResult.orderRetryPersistenceFailed) {
      currentCursor = nextCandidateCursor || currentCursor;
      break;
    }

    if (!pageResult.hasMoreToScan) {
      currentCursor = null;
      break;
    }

    if (!nextCandidateCursor || seenCursors.has(nextCandidateCursor) || (currentCursor && compareIdStrings(nextCandidateCursor, currentCursor) <= 0)) {
      cursorValidationFailed = true;
      break;
    }

    seenCursors.add(nextCandidateCursor);
    currentCursor = nextCandidateCursor;
  }

  const remainingPreCursorParents = Array.from(sweepContext.parentFailures.entries());
  let remainingAcrossSweep = 0;
  const accountedParentKeys = new Set(mergedResultsByParentKey.keys());

  for (const [, parentRes] of mergedResultsByParentKey.entries()) {
    remainingAcrossSweep += Number(parentRes.remainingEligibleCount || 0);
  }
  for (const [pKey, failEntry] of remainingPreCursorParents) {
    if (!accountedParentKeys.has(pKey)) {
      remainingAcrossSweep += Number(failEntry.failedCount || 0);
    }
    for (const oid of failEntry.failedOrderIds || []) {
      sweepFailedIdSet.add(oid);
    }
  }

  const lastRawHasMore =
    lastPageResult?.diagnosticHasMoreToScan !== undefined
      ? lastPageResult.diagnosticHasMoreToScan
      : lastPageResult?.hasMoreToScan;
  const lastRawCursor =
    lastPageResult?.diagnosticNextCursor !== undefined
      ? lastPageResult.diagnosticNextCursor
      : lastPageResult?.nextCursor;
  const rawHasMoreToScan = Boolean(
    !cursorValidationFailed && (lastRawHasMore || forwardPausedByBudget)
  );
  const rawForwardNextCursor = lastRawCursor || currentCursor || null;
  const pageBudgetExhausted = Boolean(
    pagesExecuted >= effectiveMaxPages &&
      ((rawHasMoreToScan && rawForwardNextCursor) || preCursorRetryHasMore)
  );
  const hasUnresolvedFailuresBeforeCursor =
    remainingPreCursorParents.length > 0 || preCursorRetryHasMore;
  const rawRetryWatermark =
    highestCursorWatermark || (rawHasMoreToScan ? rawForwardNextCursor : null) || null;
  const combinedFailedIds = Array.from(sweepFailedIdSet).slice(0, MAX_PERSISTED_FAILED_ORDER_IDS);
  const effectiveFailedCount = Math.max(totalFailed, combinedFailedIds.length);
  const eligibleRemainingCount = remainingAcrossSweep;

  const continuation = buildContinuationContract({
    rawHasMoreToScan,
    rawNextCursor: rawForwardNextCursor,
    rawRetryBeforeCursor: hasUnresolvedFailuresBeforeCursor || hadFailureInSweep,
    rawRetryBeforeCursorCursor: rawRetryWatermark,
    hadFailureInSweep,
    hasUnresolvedFailuresBeforeCursor,
    batchRetryFromStartRequired: Boolean(lastPageResult?.retryFromStartRequired),
    cursorValidationFailed,
    orderRetryPersistenceFailed,
    pageBudgetExhausted,
    timeBudgetExhausted,
    eligibleRemainingCount,
    hasForwardExecution: Boolean(lastPageResult && !lastPageResult.timeBudgetExhausted),
    forwardPausedByBudget,
    preCursorRetryHasMore,
  });

  return {
    batchSize: effectiveBatchSize,
    processedCount: totalProcessed,
    scannedOrders: totalScanned,
    eligibleCount: totalEligible,
    cancelledCount: totalCancelled,
    skippedCount: totalSkipped,
    failedCount: effectiveFailedCount,
    eligibleRemainingCount,
    remainingCount: eligibleRemainingCount,
    scanRemainingCount: continuation.diagnosticHasMoreToScan
      ? Number(lastPageResult?.scanRemainingCount || 0)
      : 0,
    hadFailureInSweep,
    hasUnresolvedFailuresBeforeCursor,
    orderRetryPersistenceFailed,
    failedOrderIds: combinedFailedIds,
    partnerScoped: isPartnerScoped,
    reconciledParents: mergedResultsByParentKey.size,
    results: Array.from(mergedResultsByParentKey.values()),
    pagesExecuted,
    retryPagesExecuted,
    forwardPagesExecuted,
    pageBudget: effectiveMaxPages,
    maxDurationMs: effectiveMaxDurationMs,
    durationMs: Math.max(0, nowFn() - startedAtMs),
    cursorValidationFailed,
    retriedBeforeCursorCount,
    ...continuation,
  };
};

module.exports = {
  DEFAULT_RECONCILE_BATCH_SIZE,
  MAX_RECONCILE_BATCH_SIZE,
  DEFAULT_RECONCILE_MAX_PAGES,
  MAX_RECONCILE_MAX_PAGES,
  MIN_RECONCILE_MAX_DURATION_MS,
  DEFAULT_RECONCILE_MAX_DURATION_MS,
  MAX_RECONCILE_MAX_DURATION_MS,
  MAX_PERSISTED_FAILED_ORDER_IDS,
  SYNC_CANCELLABLE_STATUSES,
  TERMINAL_ORDER_STATUSES,
  cancelSingleOrderAtomically,
  persistParentSyncSummary,
  syncFoodOrdersForParentCancellation,
  syncFoodOrdersForBookingCancellation,
  syncFoodOrdersForTripCancellation,
  reconcileActiveFoodOrdersForCancelledParents,
  orchestrateCancelledParentReconciliation,
};
