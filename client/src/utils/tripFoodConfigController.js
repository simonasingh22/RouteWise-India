import { toIdString } from './foodOrderHelpers.js';
import {
  getUserOperatorCompanyId,
  isValidObjectId,
  validateTripFoodConfigPayload,
} from './foodManagementHelpers.js';
import { isUncertainMutationFailure } from './foodCatalogController.js';

export const ALLOWED_TRIP_FOOD_CONFIG_STATUSES = Object.freeze([
  'scheduled',
  'boarding',
  'in-transit',
]);

export const RESTRICTED_TRIP_FOOD_CONFIG_STATUSES = Object.freeze([
  'completed',
  'cancelled',
]);

export const buildTripConfigScopeKey = (user, tripId = '', routeId = '') => {
  const uid = toIdString(user?._id) || 'anon';
  const role = user?.role || 'none';
  const opId = getUserOperatorCompanyId(user) || 'all';
  const cleanTrip = toIdString(tripId) || 'none';
  const cleanRoute = toIdString(routeId) || 'none';
  return `${uid}:${role}:${opId}:${cleanTrip}:${cleanRoute}`;
};

export const resolveTripOwnership = (user, trip) => {
  if (!user || !user.role) {
    return {
      allowed: false,
      ownerKind: 'unauthenticated',
      operatorId: '',
      operatorName: '',
      reason: 'Authentication required to configure trip food settings.',
    };
  }

  if (user.role !== 'admin' && user.role !== 'operator') {
    return {
      allowed: false,
      ownerKind: 'forbidden',
      operatorId: '',
      operatorName: '',
      reason: 'Trip food configuration is restricted to admins and operators.',
    };
  }

  if (!trip || typeof trip !== 'object') {
    return {
      allowed: false,
      ownerKind: 'missing_trip',
      operatorId: '',
      operatorName: '',
      reason: 'Trip details are unavailable.',
    };
  }

  const tripOperatorId = toIdString(trip.operatorId);
  const operatorName =
    trip.operatorId &&
    typeof trip.operatorId === 'object' &&
    typeof trip.operatorId.name === 'string'
      ? trip.operatorId.name.trim()
      : '';

  if (user.role === 'admin') {
    if (!tripOperatorId) {
      return {
        allowed: false,
        ownerKind: 'unknown',
        operatorId: '',
        operatorName: '',
        reason: 'Trip operator ownership metadata is missing or unrecognized; refresh before making changes.',
      };
    }
    return {
      allowed: true,
      ownerKind: 'operator',
      operatorId: tripOperatorId,
      operatorName,
      reason: '',
    };
  }

  // Operator role: must verify both own operator company and matching trip.operatorId
  const userCompanyId = getUserOperatorCompanyId(user);
  if (!userCompanyId) {
    return {
      allowed: false,
      ownerKind: 'unknown',
      operatorId: tripOperatorId,
      operatorName,
      reason: 'Your operator company association is missing.',
    };
  }

  if (!tripOperatorId) {
    return {
      allowed: false,
      ownerKind: 'unknown',
      operatorId: '',
      operatorName: '',
      reason: 'Trip operator ownership could not be verified.',
    };
  }

  if (tripOperatorId !== userCompanyId) {
    return {
      allowed: false,
      ownerKind: 'foreign',
      operatorId: tripOperatorId,
      operatorName,
      reason: 'This trip belongs to another operator company.',
    };
  }

  return {
    allowed: true,
    ownerKind: 'operator',
    operatorId: tripOperatorId,
    operatorName,
    reason: '',
  };
};

export const getTripConfigLifecycleInfo = (trip) => {
  if (!trip || typeof trip !== 'object') {
    return {
      status: 'unknown',
      isKnownStatus: false,
      canView: false,
      canConfigure: false,
      canEnable: false,
      canUpdateStops: false,
      canDisable: false,
      badgeClass: 'badge-gray',
      reason: 'Select a trip to inspect food pre-order configuration.',
    };
  }

  const rawStatus = typeof trip.status === 'string' ? trip.status.trim() : '';

  if (ALLOWED_TRIP_FOOD_CONFIG_STATUSES.includes(rawStatus)) {
    const badgeClass =
      rawStatus === 'scheduled'
        ? 'badge-green'
        : rawStatus === 'boarding'
          ? 'badge-gold'
          : 'badge-emerald';
    return {
      status: rawStatus,
      isKnownStatus: true,
      canView: true,
      canConfigure: true,
      canEnable: true,
      canUpdateStops: true,
      canDisable: true,
      badgeClass,
      reason: '',
    };
  }

  if (RESTRICTED_TRIP_FOOD_CONFIG_STATUSES.includes(rawStatus)) {
    return {
      status: rawStatus,
      isKnownStatus: true,
      canView: true,
      canConfigure: false,
      canEnable: false,
      canUpdateStops: false,
      canDisable: false,
      badgeClass: rawStatus === 'cancelled' ? 'badge-red' : 'badge-gray',
      reason:
        rawStatus === 'cancelled'
          ? 'This trip is cancelled. Food pre-order configuration is locked in read-only mode.'
          : 'This trip is completed. Food pre-order configuration is locked in read-only mode.',
    };
  }

  return {
    status: rawStatus || 'unknown',
    isKnownStatus: false,
    canView: true,
    canConfigure: false,
    canEnable: false,
    canUpdateStops: false,
    canDisable: false,
    badgeClass: 'badge-red',
    reason: 'Trip status is unrecognized; refresh authoritative trip data before modifying.',
  };
};

export const extractSavedTripFoodConfig = (trip) => {
  const enabled = trip?.foodPreorderEnabled === true;
  const rawList = Array.isArray(trip?.enabledFoodStopIds) ? trip.enabledFoodStopIds : [];
  const seen = new Set();
  const stopIds = [];
  for (const item of rawList) {
    const id = toIdString(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    stopIds.push(id);
  }
  return {
    foodPreorderEnabled: enabled,
    enabledFoodStopIds: stopIds,
  };
};

export const sortStopsByOrder = (stops = []) => {
  const list = Array.isArray(stops) ? [...stops] : [];
  return list.sort((a, b) => {
    const orderA = Number.isFinite(Number(a?.stopOrder)) ? Number(a.stopOrder) : Number.MAX_SAFE_INTEGER;
    const orderB = Number.isFinite(Number(b?.stopOrder)) ? Number(b.stopOrder) : Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    return String(a?.stopName || '').localeCompare(String(b?.stopName || ''));
  });
};

/**
 * Classifies every stop in `loadedStops` and every referenced ID in `selectedStopIds`
 * so the UI never confuses a "not yet loaded" paginated stop with an "inactive" or "deleted" stop,
 * and never silently drops saved stop references.
 */
export const classifyTripStopReferences = ({
  selectedStopIds = [],
  loadedStops = [],
  tripRouteId = '',
  hasMoreStops = false,
  stopsLoaded = false,
} = {}) => {
  const cleanTripRouteId = toIdString(tripRouteId);
  const byId = new Map();
  const selectableActiveStops = [];
  const inactiveRouteStops = [];

  for (const stop of sortStopsByOrder(loadedStops)) {
    const id = toIdString(stop?._id);
    if (!id) continue;
    byId.set(id, stop);

    const stopRouteId = toIdString(stop.routeId);
    const matchesRoute = !cleanTripRouteId || stopRouteId === cleanTripRouteId;
    if (matchesRoute && stop.isActive === true) {
      selectableActiveStops.push(stop);
    } else if (matchesRoute && stop.isActive === false) {
      inactiveRouteStops.push(stop);
    }
  }

  const references = [];
  const seen = new Set();

  for (const rawId of Array.isArray(selectedStopIds) ? selectedStopIds : []) {
    const id = toIdString(rawId);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    if (!isValidObjectId(id)) {
      references.push({
        id,
        kind: 'unresolved',
        stop: null,
        label: id,
        message: 'Invalid stop identifier format; remove before saving.',
      });
      continue;
    }

    const matched = byId.get(id);
    if (matched) {
      const stopRouteId = toIdString(matched.routeId);
      if (cleanTripRouteId && stopRouteId !== cleanTripRouteId) {
        references.push({
          id,
          kind: 'invalid_route',
          stop: matched,
          label: matched.stopName || id,
          message: 'This stop belongs to a different route and cannot be enabled on this trip.',
        });
      } else if (matched.isActive !== true) {
        references.push({
          id,
          kind: 'confirmed_inactive',
          stop: matched,
          label: matched.stopName || id,
          message: 'This food stop is inactive. Remove or replace it before enabling food pre-ordering.',
        });
      } else {
        references.push({
          id,
          kind: 'valid_active',
          stop: matched,
          label: matched.stopName || id,
          message: '',
        });
      }
      continue;
    }

    if (!stopsLoaded || hasMoreStops) {
      references.push({
        id,
        kind: 'not_yet_loaded',
        stop: null,
        label: `Stop ${id.slice(-6)}`,
        message: 'Stop details have not been loaded yet. Load remaining stops to verify route/active eligibility.',
      });
    } else {
      references.push({
        id,
        kind: 'unresolved',
        stop: null,
        label: `Stop ${id.slice(-6)}`,
        message: 'Unresolved food stop reference (not found on this trip route). Remove before enabling.',
      });
    }
  }

  const blockingReferences = references.filter(
    (ref) =>
      ref.kind === 'confirmed_inactive' ||
      ref.kind === 'invalid_route' ||
      ref.kind === 'unresolved'
  );
  const notYetLoadedReferences = references.filter((ref) => ref.kind === 'not_yet_loaded');

  return {
    selectableActiveStops,
    inactiveRouteStops,
    references,
    blockingReferences,
    notYetLoadedReferences,
    hasInvalidSelectedStops: blockingReferences.length > 0,
  };
};

export const isTripConfigDirty = (savedConfig, draftConfig) => {
  const savedEnabled = Boolean(savedConfig?.foodPreorderEnabled);
  const draftEnabled = Boolean(draftConfig?.foodPreorderEnabled);
  if (savedEnabled !== draftEnabled) return true;

  const savedSet = new Set(
    (Array.isArray(savedConfig?.enabledFoodStopIds) ? savedConfig.enabledFoodStopIds : [])
      .map(toIdString)
      .filter(Boolean)
  );
  const draftSet = new Set(
    (Array.isArray(draftConfig?.enabledFoodStopIds) ? draftConfig.enabledFoodStopIds : [])
      .map(toIdString)
      .filter(Boolean)
  );

  if (savedSet.size !== draftSet.size) return true;
  for (const id of savedSet) {
    if (!draftSet.has(id)) return true;
  }
  return false;
};

export const validateTripFoodConfigDraft = ({
  trip,
  draftConfig,
  loadedStops = [],
  hasMoreStops = false,
  stopsLoaded = false,
}) => {
  const base = validateTripFoodConfigPayload(draftConfig, { trip, routeStops: null });
  const errors = { ...base.errors };

  const tripRouteId = toIdString(trip?.routeId);
  const refSummary = classifyTripStopReferences({
    selectedStopIds: draftConfig?.enabledFoodStopIds || [],
    loadedStops,
    tripRouteId,
    hasMoreStops,
    stopsLoaded,
  });

  if (draftConfig?.foodPreorderEnabled === true && refSummary.blockingReferences.length > 0) {
    const firstIssue = refSummary.blockingReferences[0];
    errors.enabledFoodStopIds = `${firstIssue.label}: ${firstIssue.message}`;
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
    payload: Object.keys(errors).length === 0 ? base.payload : null,
    refSummary,
  };
};

export const buildTripConfigComparison = (intendedPayload, refreshedTrip) => {
  if (!intendedPayload || !refreshedTrip) {
    return { status: 'unavailable', matches: false };
  }
  const actual = extractSavedTripFoodConfig(refreshedTrip);
  const dirty = isTripConfigDirty(actual, intendedPayload);
  return {
    status: dirty ? 'mismatch' : 'matched',
    matches: !dirty,
    intended: intendedPayload,
    actual,
  };
};

export const executeTripFoodConfigSave = async ({
  coordinator,
  scopeKey,
  lockKey,
  user,
  trip,
  draftConfig,
  loadedStops = [],
  hasMoreStops = false,
  stopsLoaded = false,
  updateTripFoodConfigFn,
  getTripByIdFn,
}) => {
  if (!coordinator || typeof coordinator.runMutation !== 'function') {
    throw new Error('Management coordinator is required.');
  }
  if (!coordinator.isCurrent(scopeKey)) {
    return {
      ok: false,
      kind: 'stale_scope',
      mutationCommitted: false,
      uncertainOutcome: false,
      refreshed: false,
    };
  }

  const ownership = resolveTripOwnership(user, trip);
  if (!ownership.allowed) {
    return {
      ok: false,
      kind: 'validation_error',
      mutationCommitted: false,
      uncertainOutcome: false,
      refreshed: false,
      message: ownership.reason,
    };
  }

  const lifecycle = getTripConfigLifecycleInfo(trip);
  if (!lifecycle.canConfigure) {
    return {
      ok: false,
      kind: 'validation_error',
      mutationCommitted: false,
      uncertainOutcome: false,
      refreshed: false,
      message: lifecycle.reason,
    };
  }

  const tripId = toIdString(trip?._id);
  if (!tripId) {
    return {
      ok: false,
      kind: 'validation_error',
      mutationCommitted: false,
      uncertainOutcome: false,
      refreshed: false,
      message: 'Valid trip identifier is required.',
    };
  }

  const validation = validateTripFoodConfigDraft({
    trip,
    draftConfig,
    loadedStops,
    hasMoreStops,
    stopsLoaded,
  });

  if (!validation.isValid || !validation.payload) {
    const firstMsg =
      Object.values(validation.errors).find(Boolean) ||
      'Invalid trip food configuration payload.';
    return {
      ok: false,
      kind: 'validation_error',
      mutationCommitted: false,
      uncertainOutcome: false,
      refreshed: false,
      errors: validation.errors,
      message: firstMsg,
    };
  }

  const outgoingPayload = validation.payload;

  const mutRes = await coordinator.runMutation({
    lockKey: lockKey || `trip-food-config:${tripId}`,
    scopeKey,
    mutateFn: () => updateTripFoodConfigFn(tripId, outgoingPayload),
  });

  if (mutRes.kind === 'blocked_in_flight' || mutRes.kind === 'stale_scope') {
    return {
      ok: false,
      kind: mutRes.kind,
      mutationCommitted: false,
      uncertainOutcome: false,
      refreshed: false,
      intendedPayload: outgoingPayload,
    };
  }

  if (!mutRes.ok) {
    const uncertainOutcome = isUncertainMutationFailure(mutRes);
    return {
      ok: false,
      kind: 'mutation_error',
      mutationCommitted: false,
      uncertainOutcome,
      refreshed: false,
      status: mutRes.status ?? null,
      message: mutRes.message || 'Failed to update trip food pre-order configuration.',
      intendedPayload: outgoingPayload,
    };
  }

  let refreshed = false;
  let refreshedTrip = null;
  let refreshError = '';

  if (typeof getTripByIdFn === 'function') {
    const readRes = await coordinator.runRead({
      scopeKey,
      channel: 'trip-detail',
      fetchFn: ({ signal }) => getTripByIdFn(tripId, { signal }),
    });
    if (readRes.kind === 'stale' && !coordinator.isCurrent(scopeKey)) {
      return {
        ok: true,
        kind: 'stale_scope',
        mutationCommitted: true,
        uncertainOutcome: false,
        refreshed: false,
        intendedPayload: outgoingPayload,
        data: mutRes.data,
        message: mutRes.message,
      };
    }
    if (readRes.ok && readRes.data?.trip) {
      refreshed = true;
      refreshedTrip = readRes.data.trip;
    } else if (readRes.kind === 'error') {
      refreshError =
        readRes.message ||
        'Configuration updated, but failed to refresh authoritative trip details.';
    }
  }

  return {
    ok: true,
    kind: 'committed',
    mutationCommitted: true,
    uncertainOutcome: false,
    refreshed,
    refreshedTrip,
    refreshError,
    intendedPayload: outgoingPayload,
    data: mutRes.data,
    message: mutRes.message || 'Trip food pre-order configuration updated.',
  };
};
