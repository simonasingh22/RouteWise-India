import {
  FOOD_MENU_CATEGORIES,
  FOOD_ORDER_STATUSES,
  TERMINAL_FOOD_ORDER_STATUSES,
  toIdString,
} from './foodOrderHelpers.js';

export const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;
export const TIME_24H_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
export const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;

export const STOP_CUTOFF_MIN = 5;
export const STOP_CUTOFF_MAX = 360;
export const STOP_CUTOFF_DEFAULT = 30;
export const STOP_LANDMARK_MAX_LENGTH = 200;
export const STOP_PICKUP_INSTRUCTIONS_MAX_LENGTH = 300;

export const PARTNER_NAME_MIN_LENGTH = 2;
export const PARTNER_NAME_MAX_LENGTH = 120;
export const PARTNER_PREP_LEAD_MIN = 5;
export const PARTNER_PREP_LEAD_MAX = 120;
export const PARTNER_PREP_LEAD_DEFAULT = 15;

export const MENU_NAME_MIN_LENGTH = 2;
export const MENU_NAME_MAX_LENGTH = 120;
export const MENU_DESCRIPTION_MAX_LENGTH = 300;
export const MENU_PRICE_MIN = 1;
export const MENU_PRICE_MAX = 10000;
export const MENU_MAX_QTY_MIN = 1;
export const MENU_MAX_QTY_MAX = 20;
export const MENU_MAX_QTY_DEFAULT = 5;

export const WAIVER_REASON_MIN_LENGTH = 3;
export const WAIVER_REASON_MAX_LENGTH = 200;
export const ORDER_STATUS_REASON_MAX_LENGTH = 200;

export const RECONCILE_BATCH_SIZE_DEFAULT = 50;
export const RECONCILE_BATCH_SIZE_MAX = 200;
export const RECONCILE_MAX_PAGES_DEFAULT = 10;
export const RECONCILE_MAX_PAGES_MAX = 20;
export const RECONCILE_MAX_DURATION_MS_MIN = 1;
export const RECONCILE_MAX_DURATION_MS_DEFAULT = 8000;
export const RECONCILE_MAX_DURATION_MS_MAX = 15000;

export const INELIGIBLE_TRIP_CONFIG_STATUSES = ['completed', 'cancelled'];

export const PARTNER_STATUS_TRANSITIONS = Object.freeze({
  pending: ['accepted', 'rejected'],
  accepted: ['preparing'],
  preparing: ['ready_for_pickup'],
  ready_for_pickup: ['picked_up'],
});

export const PLANNED_FOOD_MANAGEMENT_MODULES = Object.freeze([
  {
    id: 'orders',
    path: '/admin/food/orders',
    label: 'Food Orders',
    phase: 'Phase 2B.7.5',
    description:
      'Review passenger food orders, confirm or reject orders, advance preparation states, record pay-at-pickup settlement, and invoke bounded cancellation reconciliation.',
  },
  {
    id: 'catalog',
    path: '/admin/food/catalog',
    label: 'Food Catalog',
    phase: 'Phase 2B.7.3',
    description:
      'Manage route-grounded food pickup stops, platform or operator food partners, and partner menus with historical order protection.',
  },
  {
    id: 'trips',
    path: '/admin/food/trips',
    label: 'Trip Food Config',
    phase: 'Phase 2B.7.4',
    description:
      'Configure explicit per-trip food pre-ordering opt-in and select active route food stops for scheduled trips.',
  },
]);

export const isValidObjectId = (value) =>
  typeof value === 'string' && OBJECT_ID_REGEX.test(value.trim());

// ─── A. Pagination Normalization ────────────────────────────────────────────

export const normalizeManagementPagination = (rawPagination, { fallbackLimit = 20 } = {}) => {
  const safeFallbackLimit =
    Number.isInteger(fallbackLimit) && fallbackLimit >= 1 ? fallbackLimit : 20;

  if (!rawPagination || typeof rawPagination !== 'object') {
    return {
      total: 0,
      page: 1,
      limit: safeFallbackLimit,
      totalPages: 0,
      hasPrevPage: false,
      hasNextPage: false,
    };
  }

  const rawTotal = Number(rawPagination.total);
  const total = Number.isFinite(rawTotal) && rawTotal >= 0 ? Math.trunc(rawTotal) : 0;

  const rawLimit = Number(rawPagination.limit);
  const limit =
    Number.isInteger(rawLimit) && rawLimit >= 1 ? rawLimit : safeFallbackLimit;

  const rawPage = Number(rawPagination.page);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;

  const explicitTotalPages =
    rawPagination.totalPages !== undefined
      ? Number(rawPagination.totalPages)
      : rawPagination.pages !== undefined
        ? Number(rawPagination.pages)
        : null;

  let totalPages;
  if (total === 0) {
    totalPages = 0;
  } else if (
    explicitTotalPages !== null &&
    Number.isInteger(explicitTotalPages) &&
    explicitTotalPages >= 1
  ) {
    totalPages = explicitTotalPages;
  } else {
    totalPages = Math.ceil(total / limit);
  }

  return {
    total,
    page,
    limit,
    totalPages,
    hasPrevPage: total > 0 && page > 1,
    hasNextPage: total > 0 && page < totalPages,
  };
};

// ─── B. Role & Ownership Helpers ────────────────────────────────────────────

export const getUserOperatorCompanyId = (user) => {
  if (!user || user.role !== 'operator') return '';
  return toIdString(user.operatorId);
};

export const shouldShowOperatorOwnershipSelector = (user) => user?.role === 'admin';

export const getPartnerOwnershipInfo = (partner) => {
  if (!partner || typeof partner !== 'object' || !('operatorId' in partner)) {
    return { kind: 'unknown', operatorId: null, operatorName: '', isPlatformWide: false };
  }

  if (partner.operatorId === undefined) {
    return { kind: 'unknown', operatorId: null, operatorName: '', isPlatformWide: false };
  }

  if (partner.operatorId === null) {
    return {
      kind: 'platform',
      operatorId: null,
      operatorName: 'Platform-Wide (Admin Managed)',
      isPlatformWide: true,
    };
  }

  const opId = toIdString(partner.operatorId);
  if (!opId) {
    return { kind: 'unknown', operatorId: null, operatorName: '', isPlatformWide: false };
  }

  const opName =
    typeof partner.operatorId === 'object' && typeof partner.operatorId.name === 'string'
      ? partner.operatorId.name.trim()
      : '';

  return {
    kind: 'operator',
    operatorId: opId,
    operatorName: opName,
    isPlatformWide: false,
  };
};

export const canUserManageFoodPartner = (user, partner) => {
  if (!user || !user.role) {
    return { allowed: false, reason: 'Authentication required.' };
  }
  if (user.role === 'admin') {
    return { allowed: true, reason: '' };
  }
  if (user.role !== 'operator') {
    return { allowed: false, reason: 'Management access restricted to admins and operators.' };
  }

  const userCompanyId = getUserOperatorCompanyId(user);
  if (!userCompanyId) {
    return { allowed: false, reason: 'Operator company association is missing.' };
  }

  const ownership = getPartnerOwnershipInfo(partner);
  if (ownership.kind === 'platform') {
    return {
      allowed: false,
      reason: 'Platform-wide partners can only be modified by administrators.',
    };
  }
  if (ownership.kind !== 'operator') {
    return {
      allowed: false,
      reason: 'Partner ownership could not be verified.',
    };
  }
  if (ownership.operatorId !== userCompanyId) {
    return {
      allowed: false,
      reason: 'This food partner belongs to another operator company.',
    };
  }

  return { allowed: true, reason: '' };
};

export const canUserManageFoodOrder = (user, order) => {
  if (!user || !user.role) {
    return { allowed: false, reason: 'Authentication required.' };
  }
  if (user.role === 'admin') {
    return { allowed: true, reason: '' };
  }
  if (user.role !== 'operator') {
    return { allowed: false, reason: 'Order management is restricted to admins and operators.' };
  }

  const userCompanyId = getUserOperatorCompanyId(user);
  if (!userCompanyId) {
    return { allowed: false, reason: 'Operator company association is missing.' };
  }

  const partnerObj =
    order?.partnerId && typeof order.partnerId === 'object' ? order.partnerId : null;
  if (!partnerObj) {
    return {
      allowed: false,
      reason: 'Partner ownership details are unavailable on this food order.',
    };
  }

  return canUserManageFoodPartner(user, partnerObj);
};

// ─── C. Food Stop Validation ────────────────────────────────────────────────

export const matchStopOnRoute = (route, { stopName, stopOrder } = {}) => {
  if (!route || typeof route !== 'object') {
    return { matched: null, error: 'Route details are required.' };
  }
  if (route.isActive === false) {
    return { matched: null, error: 'Selected route is inactive.' };
  }

  const routeStops = Array.isArray(route.stops) ? route.stops : [];
  if (routeStops.length === 0) {
    return { matched: null, error: 'Selected route does not define any stops.' };
  }

  let parsedOrder;
  if (stopOrder !== undefined && stopOrder !== null && stopOrder !== '') {
    const numOrder = Number(stopOrder);
    if (!Number.isInteger(numOrder) || numOrder < 1) {
      return { matched: null, error: 'stopOrder must be a positive whole number.' };
    }
    parsedOrder = numOrder;
  }

  const normalizedName = typeof stopName === 'string' ? stopName.trim().toLowerCase() : '';
  if (!normalizedName && parsedOrder === undefined) {
    return { matched: null, error: 'Select a valid stop belonging to this route.' };
  }

  const matched = routeStops.find((stop) => {
    const orderMatches = parsedOrder !== undefined ? Number(stop.order) === parsedOrder : true;
    const nameMatches = normalizedName
      ? String(stop.stopName || '').trim().toLowerCase() === normalizedName
      : true;
    return orderMatches && nameMatches;
  });

  if (!matched) {
    return { matched: null, error: 'Selected stop does not exist on this route.' };
  }

  return { matched, error: '' };
};

export const validateFoodStopPayload = (input = {}, { route = null, isUpdate = false } = {}) => {
  const errors = {};
  const payload = {};

  if (!isUpdate) {
    const routeId = toIdString(input.routeId);
    if (!routeId) {
      errors.routeId = 'Route selection is required.';
    } else {
      payload.routeId = routeId;
    }
  }

  const hasStopFields =
    input.stopName !== undefined || input.stopOrder !== undefined;

  if (!isUpdate || hasStopFields) {
    if (route) {
      const { matched, error } = matchStopOnRoute(route, {
        stopName: input.stopName,
        stopOrder: input.stopOrder,
      });
      if (error || !matched) {
        errors.stop = error || 'Selected stop does not match route.';
      } else {
        payload.stopName = String(matched.stopName).trim();
        payload.stopOrder = Number(matched.order);
      }
    } else if (!isUpdate) {
      const cleanName = typeof input.stopName === 'string' ? input.stopName.trim() : '';
      const numOrder = Number(input.stopOrder);
      if (!cleanName && (!Number.isInteger(numOrder) || numOrder < 1)) {
        errors.stop = 'A valid route stop name or positive stop order is required.';
      } else {
        if (cleanName) payload.stopName = cleanName;
        if (Number.isInteger(numOrder) && numOrder >= 1) payload.stopOrder = numOrder;
      }
    }
  }

  if (input.landmark !== undefined) {
    if (typeof input.landmark !== 'string') {
      errors.landmark = 'Landmark must be text.';
    } else if (input.landmark.trim().length > STOP_LANDMARK_MAX_LENGTH) {
      errors.landmark = `Landmark cannot exceed ${STOP_LANDMARK_MAX_LENGTH} characters.`;
    } else {
      payload.landmark = input.landmark.trim();
    }
  }

  if (input.pickupInstructions !== undefined) {
    if (typeof input.pickupInstructions !== 'string') {
      errors.pickupInstructions = 'Pickup instructions must be text.';
    } else if (input.pickupInstructions.trim().length > STOP_PICKUP_INSTRUCTIONS_MAX_LENGTH) {
      errors.pickupInstructions = `Pickup instructions cannot exceed ${STOP_PICKUP_INSTRUCTIONS_MAX_LENGTH} characters.`;
    } else {
      payload.pickupInstructions = input.pickupInstructions.trim();
    }
  }

  const rawCutoff =
    input.cutoffMinutesBeforeStop !== undefined
      ? input.cutoffMinutesBeforeStop
      : isUpdate
        ? undefined
        : STOP_CUTOFF_DEFAULT;

  if (rawCutoff !== undefined) {
    const isEmptyString = typeof rawCutoff === 'string' && !rawCutoff.trim();
    const cutoffNum = Number(rawCutoff);
    if (
      rawCutoff === null ||
      isEmptyString ||
      typeof rawCutoff === 'boolean' ||
      !Number.isInteger(cutoffNum) ||
      cutoffNum < STOP_CUTOFF_MIN ||
      cutoffNum > STOP_CUTOFF_MAX
    ) {
      errors.cutoffMinutesBeforeStop = `Cutoff must be a whole integer between ${STOP_CUTOFF_MIN} and ${STOP_CUTOFF_MAX} minutes.`;
    } else {
      payload.cutoffMinutesBeforeStop = cutoffNum;
    }
  }

  if (input.isActive !== undefined) {
    if (typeof input.isActive !== 'boolean') {
      errors.isActive = 'isActive must be a boolean.';
    } else {
      payload.isActive = input.isActive;
    }
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
    payload: Object.keys(errors).length === 0 ? payload : null,
  };
};

// ─── D. Food Partner Validation ─────────────────────────────────────────────

export const validateFoodPartnerPayload = (
  input = {},
  { isUpdate = false, user = null } = {}
) => {
  const errors = {};
  const payload = {};

  if (!isUpdate || input.name !== undefined) {
    const cleanName = typeof input.name === 'string' ? input.name.trim() : '';
    if (cleanName.length < PARTNER_NAME_MIN_LENGTH || cleanName.length > PARTNER_NAME_MAX_LENGTH) {
      errors.name = `Partner name must be between ${PARTNER_NAME_MIN_LENGTH} and ${PARTNER_NAME_MAX_LENGTH} characters.`;
    } else {
      payload.name = cleanName;
    }
  }

  if (!isUpdate) {
    const stopId = toIdString(input.foodStopId);
    if (!stopId) {
      errors.foodStopId = 'Active food pickup stop is required.';
    } else {
      payload.foodStopId = stopId;
    }

    if (user?.role === 'admin' && input.operatorId !== undefined) {
      if (input.operatorId === null || input.operatorId === '' || input.operatorId === 'platform') {
        payload.operatorId = null;
      } else {
        const cleanOpId = toIdString(input.operatorId);
        if (!cleanOpId) {
          errors.operatorId = 'Invalid operator company selection.';
        } else {
          payload.operatorId = cleanOpId;
        }
      }
    }
  } else {
    if (input.foodStopId !== undefined) {
      errors.foodStopId = 'Reassigning a partner to another food stop is not supported.';
    }
    if (input.operatorId !== undefined) {
      errors.operatorId = 'Reassigning partner ownership is not supported.';
    }
  }

  if (input.contactPhone !== undefined) {
    if (input.contactPhone === null || (typeof input.contactPhone === 'string' && !input.contactPhone.trim())) {
      payload.contactPhone = null;
    } else if (
      typeof input.contactPhone !== 'string' ||
      !INDIAN_MOBILE_REGEX.test(input.contactPhone.trim())
    ) {
      errors.contactPhone = 'Enter a valid 10-digit Indian mobile number starting with 6-9.';
    } else {
      payload.contactPhone = input.contactPhone.trim();
    }
  }

  if (!isUpdate || input.operatingHours !== undefined) {
    const openTime =
      input.operatingHours?.openTime !== undefined
        ? String(input.operatingHours.openTime).trim()
        : isUpdate
          ? undefined
          : '06:00';
    const closeTime =
      input.operatingHours?.closeTime !== undefined
        ? String(input.operatingHours.closeTime).trim()
        : isUpdate
          ? undefined
          : '23:00';

    if (
      (openTime !== undefined && !TIME_24H_REGEX.test(openTime)) ||
      (closeTime !== undefined && !TIME_24H_REGEX.test(closeTime))
    ) {
      errors.operatingHours = 'Operating hours must use 24-hour HH:mm format.';
    } else if (openTime !== undefined || closeTime !== undefined) {
      payload.operatingHours = {
        ...(openTime !== undefined ? { openTime } : {}),
        ...(closeTime !== undefined ? { closeTime } : {}),
      };
    }
  }

  const rawPrep =
    input.prepLeadMinutes !== undefined
      ? input.prepLeadMinutes
      : isUpdate
        ? undefined
        : PARTNER_PREP_LEAD_DEFAULT;

  if (rawPrep !== undefined) {
    const emptyStr = typeof rawPrep === 'string' && !rawPrep.trim();
    const prepNum = Number(rawPrep);
    if (
      rawPrep === null ||
      emptyStr ||
      typeof rawPrep === 'boolean' ||
      !Number.isInteger(prepNum) ||
      prepNum < PARTNER_PREP_LEAD_MIN ||
      prepNum > PARTNER_PREP_LEAD_MAX
    ) {
      errors.prepLeadMinutes = `Preparation lead time must be a whole integer between ${PARTNER_PREP_LEAD_MIN} and ${PARTNER_PREP_LEAD_MAX} minutes.`;
    } else {
      payload.prepLeadMinutes = prepNum;
    }
  }

  if (input.isAcceptingOrders !== undefined) {
    if (typeof input.isAcceptingOrders !== 'boolean') {
      errors.isAcceptingOrders = 'isAcceptingOrders must be a boolean.';
    } else {
      payload.isAcceptingOrders = input.isAcceptingOrders;
    }
  } else if (!isUpdate) {
    payload.isAcceptingOrders = true;
  }

  if (input.isActive !== undefined) {
    if (typeof input.isActive !== 'boolean') {
      errors.isActive = 'isActive must be a boolean.';
    } else {
      payload.isActive = input.isActive;
      // Backend invariant: inactive partners cannot accept orders
      if (input.isActive === false) {
        payload.isAcceptingOrders = false;
      }
    }
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
    payload: Object.keys(errors).length === 0 ? payload : null,
  };
};

// ─── E. Menu Item Validation ────────────────────────────────────────────────

export const validateMenuItemPayload = (input = {}, { isUpdate = false } = {}) => {
  const errors = {};
  const payload = {};

  if (!isUpdate || input.name !== undefined) {
    const cleanName = typeof input.name === 'string' ? input.name.trim() : '';
    if (cleanName.length < MENU_NAME_MIN_LENGTH || cleanName.length > MENU_NAME_MAX_LENGTH) {
      errors.name = `Menu item name must be between ${MENU_NAME_MIN_LENGTH} and ${MENU_NAME_MAX_LENGTH} characters.`;
    } else {
      payload.name = cleanName;
    }
  }

  if (input.description !== undefined) {
    if (typeof input.description !== 'string') {
      errors.description = 'Description must be text.';
    } else if (input.description.trim().length > MENU_DESCRIPTION_MAX_LENGTH) {
      errors.description = `Description cannot exceed ${MENU_DESCRIPTION_MAX_LENGTH} characters.`;
    } else {
      payload.description = input.description.trim();
    }
  } else if (!isUpdate) {
    payload.description = '';
  }

  const rawCategory =
    input.category !== undefined ? input.category : isUpdate ? undefined : 'meals';
  if (rawCategory !== undefined) {
    if (typeof rawCategory !== 'string' || !FOOD_MENU_CATEGORIES.includes(rawCategory)) {
      errors.category = `Category must be one of: ${FOOD_MENU_CATEGORIES.join(', ')}.`;
    } else {
      payload.category = rawCategory;
    }
  }

  const rawVeg =
    input.isVegetarian !== undefined ? input.isVegetarian : isUpdate ? undefined : true;
  if (rawVeg !== undefined) {
    if (typeof rawVeg !== 'boolean') {
      errors.isVegetarian = 'isVegetarian must be a boolean.';
    } else {
      payload.isVegetarian = rawVeg;
    }
  }

  if (!isUpdate || input.price !== undefined) {
    const rawPrice = input.price;
    const isEmpty =
      rawPrice === null ||
      rawPrice === undefined ||
      (typeof rawPrice === 'string' && !rawPrice.trim());
    const priceNum = Number(rawPrice);
    if (
      isEmpty ||
      typeof rawPrice === 'boolean' ||
      !Number.isFinite(priceNum) ||
      priceNum < MENU_PRICE_MIN ||
      priceNum > MENU_PRICE_MAX
    ) {
      errors.price = `Price must be a valid number between ₹${MENU_PRICE_MIN} and ₹${MENU_PRICE_MAX}.`;
    } else {
      payload.price = Math.round(priceNum * 100) / 100;
    }
  }

  const rawMaxQty =
    input.maxQuantityPerOrder !== undefined
      ? input.maxQuantityPerOrder
      : isUpdate
        ? undefined
        : MENU_MAX_QTY_DEFAULT;
  if (rawMaxQty !== undefined) {
    const emptyStr = typeof rawMaxQty === 'string' && !rawMaxQty.trim();
    const maxQtyNum = Number(rawMaxQty);
    if (
      rawMaxQty === null ||
      emptyStr ||
      typeof rawMaxQty === 'boolean' ||
      !Number.isInteger(maxQtyNum) ||
      maxQtyNum < MENU_MAX_QTY_MIN ||
      maxQtyNum > MENU_MAX_QTY_MAX
    ) {
      errors.maxQuantityPerOrder = `Max quantity per order must be a whole integer between ${MENU_MAX_QTY_MIN} and ${MENU_MAX_QTY_MAX}.`;
    } else {
      payload.maxQuantityPerOrder = maxQtyNum;
    }
  }

  const rawSort = input.sortOrder !== undefined ? input.sortOrder : isUpdate ? undefined : 0;
  if (rawSort !== undefined) {
    const emptyStr = typeof rawSort === 'string' && !rawSort.trim();
    const sortNum = Number(rawSort);
    if (
      rawSort === null ||
      emptyStr ||
      typeof rawSort === 'boolean' ||
      !Number.isFinite(sortNum) ||
      sortNum < 0
    ) {
      errors.sortOrder = 'sortOrder must be a non-negative number.';
    } else {
      payload.sortOrder = sortNum;
    }
  }

  const rawAvailable =
    input.isAvailable !== undefined ? input.isAvailable : isUpdate ? undefined : true;
  if (rawAvailable !== undefined) {
    if (typeof rawAvailable !== 'boolean') {
      errors.isAvailable = 'isAvailable must be a boolean.';
    } else {
      payload.isAvailable = rawAvailable;
    }
  }

  if (input.isActive !== undefined) {
    if (typeof input.isActive !== 'boolean') {
      errors.isActive = 'isActive must be a boolean.';
    } else {
      payload.isActive = input.isActive;
      if (input.isActive === false) {
        if (input.isAvailable === true) {
          errors.isAvailable = 'Inactive menu items cannot be marked available.';
        } else {
          payload.isAvailable = false;
        }
      }
    }
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
    payload: Object.keys(errors).length === 0 ? payload : null,
  };
};

// ─── F. Trip Food Pre-Order Configuration Validation ────────────────────────

export const validateTripFoodConfigPayload = (
  input = {},
  { trip = null, routeStops = null } = {}
) => {
  const errors = {};

  if (trip && INELIGIBLE_TRIP_CONFIG_STATUSES.includes(trip.status)) {
    errors.tripStatus = `Cannot configure food pre-ordering on ${trip.status} trips.`;
  }

  if (typeof input.foodPreorderEnabled !== 'boolean') {
    errors.foodPreorderEnabled = 'foodPreorderEnabled must be explicitly true or false.';
  }

  if (input.foodPreorderEnabled === false) {
    if (input.enabledFoodStopIds !== undefined && !Array.isArray(input.enabledFoodStopIds)) {
      errors.enabledFoodStopIds = 'enabledFoodStopIds must be an array.';
    }
    return {
      isValid: Object.keys(errors).length === 0,
      errors,
      payload: Object.keys(errors).length === 0 ? { foodPreorderEnabled: false, enabledFoodStopIds: [] } : null,
    };
  }

  const rawIds = input.enabledFoodStopIds;
  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    errors.enabledFoodStopIds = 'Select at least one active food stop to enable food pre-ordering.';
    return { isValid: false, errors, payload: null };
  }

  const cleanedIds = [];
  const seen = new Set();
  for (const raw of rawIds) {
    const id = toIdString(raw);
    if (!id) {
      errors.enabledFoodStopIds = 'Each enabled food stop entry must be a valid identifier.';
      return { isValid: false, errors, payload: null };
    }
    if (seen.has(id)) {
      errors.enabledFoodStopIds = 'Duplicate food stop identifiers are not allowed.';
      return { isValid: false, errors, payload: null };
    }
    seen.add(id);
    cleanedIds.push(id);
  }

  if (Array.isArray(routeStops)) {
    const tripRouteId = trip ? toIdString(trip.routeId) : '';
    const activeRouteStopsById = new Map(
      routeStops
        .filter((s) => s && s.isActive === true)
        .map((s) => [toIdString(s._id), s])
    );

    for (const stopId of cleanedIds) {
      const matched = activeRouteStopsById.get(stopId);
      if (!matched) {
        errors.enabledFoodStopIds = 'All selected food stops must be active.';
        break;
      }
      if (tripRouteId && toIdString(matched.routeId) !== tripRouteId) {
        errors.enabledFoodStopIds = 'All selected food stops must belong to this trip route.';
        break;
      }
    }
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
    payload:
      Object.keys(errors).length === 0
        ? { foodPreorderEnabled: true, enabledFoodStopIds: cleanedIds }
        : null,
  };
};

// ─── G. Managed Food Order Lifecycle Helpers ────────────────────────────────

const evaluateOrderParentState = (order) => {
  const bookingObj =
    order?.bookingId && typeof order.bookingId === 'object' ? order.bookingId : null;
  const tripObj = order?.tripId && typeof order.tripId === 'object' ? order.tripId : null;

  const hasBookingStatus = Boolean(
    bookingObj && (typeof bookingObj.bookingStatus === 'string' || typeof bookingObj.cancellation?.isCancelled === 'boolean')
  );
  const hasTripStatus = Boolean(tripObj && typeof tripObj.status === 'string');

  const isBookingCancelled = Boolean(
    bookingObj?.cancellation?.isCancelled || bookingObj?.bookingStatus === 'cancelled'
  );
  const isTripCancelled = Boolean(tripObj?.status === 'cancelled');

  return {
    parentStatusKnown: hasBookingStatus && hasTripStatus,
    parentCancelled: isBookingCancelled || isTripCancelled,
    isBookingCancelled,
    isTripCancelled,
  };
};

export const getManagedOrderLifecycleInfo = (order, { user = null } = {}) => {
  if (!order || typeof order !== 'object') {
    return {
      status: 'unknown',
      isKnownStatus: false,
      isTerminal: false,
      permittedTargets: [],
      blockedTargets: {},
      parentStatusKnown: false,
      parentCancelled: false,
      ownershipAllowed: false,
      reason: 'Food order details are unavailable.',
    };
  }

  const status = typeof order.status === 'string' ? order.status.trim() : '';
  const isKnownStatus = FOOD_ORDER_STATUSES.includes(status);
  const isTerminal = TERMINAL_FOOD_ORDER_STATUSES.includes(status);
  const parent = evaluateOrderParentState(order);
  const ownership = user ? canUserManageFoodOrder(user, order) : { allowed: true, reason: '' };

  if (!isKnownStatus) {
    return {
      status: status || 'unknown',
      isKnownStatus: false,
      isTerminal: false,
      permittedTargets: [],
      blockedTargets: {},
      ...parent,
      ownershipAllowed: ownership.allowed,
      reason: 'Order status is unrecognized; refresh before taking action.',
    };
  }

  if (isTerminal) {
    return {
      status,
      isKnownStatus: true,
      isTerminal: true,
      permittedTargets: [],
      blockedTargets: {},
      ...parent,
      ownershipAllowed: ownership.allowed,
      reason: `Order is already in terminal state "${status}".`,
    };
  }

  const candidateTargets = PARTNER_STATUS_TRANSITIONS[status] || [];
  const permittedTargets = [];
  const blockedTargets = {};

  for (const target of candidateTargets) {
    if (!ownership.allowed) {
      blockedTargets[target] = ownership.reason;
      continue;
    }
    if (parent.parentCancelled) {
      blockedTargets[target] = parent.isTripCancelled
        ? 'Parent bus trip has been cancelled.'
        : 'Parent bus booking has been cancelled.';
      continue;
    }
    if (!parent.parentStatusKnown) {
      blockedTargets[target] =
        'Associated booking/trip status could not be verified on this order record.';
      continue;
    }
    if (target === 'picked_up' && !['paid_at_pickup', 'waived'].includes(order.paymentStatus)) {
      blockedTargets[target] =
        'Record pickup payment or authorize a payment waiver before marking picked_up.';
      continue;
    }
    permittedTargets.push(target);
  }

  return {
    status,
    isKnownStatus: true,
    isTerminal: false,
    permittedTargets,
    blockedTargets,
    ...parent,
    ownershipAllowed: ownership.allowed,
    reason: !ownership.allowed
      ? ownership.reason
      : parent.parentCancelled
        ? 'Parent booking or trip is cancelled; order cannot advance.'
        : !parent.parentStatusKnown
          ? 'Associated booking/trip status could not be verified.'
          : '',
  };
};

// ─── H. Pickup Payment & Waiver Helpers ─────────────────────────────────────

export const validatePaymentWaiverReason = (rawReason) => {
  if (typeof rawReason !== 'string') {
    return {
      isValid: false,
      reason: '',
      error: `A waiver reason of at least ${WAIVER_REASON_MIN_LENGTH} characters is required.`,
    };
  }
  const trimmed = rawReason.trim();
  if (trimmed.length < WAIVER_REASON_MIN_LENGTH) {
    return {
      isValid: false,
      reason: '',
      error: `Waiver reason must be at least ${WAIVER_REASON_MIN_LENGTH} characters.`,
    };
  }
  if (trimmed.length > WAIVER_REASON_MAX_LENGTH) {
    return {
      isValid: false,
      reason: '',
      error: `Waiver reason cannot exceed ${WAIVER_REASON_MAX_LENGTH} characters.`,
    };
  }
  return { isValid: true, reason: trimmed, error: '' };
};

export const getManagedOrderPaymentInfo = (order, { user = null } = {}) => {
  if (!order || typeof order !== 'object') {
    return {
      canConfirmPayment: false,
      canWaivePayment: false,
      alreadyPaid: false,
      alreadyWaived: false,
      confirmBlockedReason: 'Food order details are unavailable.',
      waiveBlockedReason: 'Food order details are unavailable.',
    };
  }

  const ownership = user ? canUserManageFoodOrder(user, order) : { allowed: true, reason: '' };
  const parent = evaluateOrderParentState(order);

  const alreadyPaid = order.paymentStatus === 'paid_at_pickup';
  const alreadyWaived = order.paymentStatus === 'waived';

  if (!ownership.allowed) {
    return {
      canConfirmPayment: false,
      canWaivePayment: false,
      alreadyPaid,
      alreadyWaived,
      confirmBlockedReason: ownership.reason,
      waiveBlockedReason: ownership.reason,
    };
  }

  if (parent.parentCancelled) {
    const msg = parent.isTripCancelled
      ? 'Cannot settle or waive payment because the parent bus trip is cancelled.'
      : 'Cannot settle or waive payment because the parent bus booking is cancelled.';
    return {
      canConfirmPayment: false,
      canWaivePayment: false,
      alreadyPaid,
      alreadyWaived,
      confirmBlockedReason: msg,
      waiveBlockedReason: msg,
    };
  }

  if (!parent.parentStatusKnown) {
    const msg = 'Associated booking/trip status could not be verified before settlement.';
    return {
      canConfirmPayment: false,
      canWaivePayment: false,
      alreadyPaid,
      alreadyWaived,
      confirmBlockedReason: msg,
      waiveBlockedReason: msg,
    };
  }

  if (alreadyPaid) {
    return {
      canConfirmPayment: false,
      canWaivePayment: false,
      alreadyPaid: true,
      alreadyWaived: false,
      confirmBlockedReason: 'Payment at pickup has already been recorded.',
      waiveBlockedReason: 'Payment has already been collected and cannot be waived.',
    };
  }

  if (alreadyWaived) {
    return {
      canConfirmPayment: false,
      canWaivePayment: false,
      alreadyPaid: false,
      alreadyWaived: true,
      confirmBlockedReason: 'Payment has already been waived for this order.',
      waiveBlockedReason: 'Payment has already been waived.',
    };
  }

  if (order.paymentMethod !== 'pay_at_pickup') {
    const msg = 'Only pay_at_pickup orders support pickup payment actions.';
    return {
      canConfirmPayment: false,
      canWaivePayment: false,
      alreadyPaid: false,
      alreadyWaived: false,
      confirmBlockedReason: msg,
      waiveBlockedReason: msg,
    };
  }

  if (order.status !== 'ready_for_pickup') {
    const msg =
      order.status === 'picked_up'
        ? 'Cannot record or waive payment after order has been marked picked_up.'
        : 'Pickup payment can only be recorded or waived once the order is ready_for_pickup.';
    return {
      canConfirmPayment: false,
      canWaivePayment: false,
      alreadyPaid: false,
      alreadyWaived: false,
      confirmBlockedReason: msg,
      waiveBlockedReason: msg,
    };
  }

  if (order.paymentStatus !== 'unpaid') {
    const msg = `Payment status "${order.paymentStatus || 'unknown'}" cannot be settled or waived.`;
    return {
      canConfirmPayment: false,
      canWaivePayment: false,
      alreadyPaid: false,
      alreadyWaived: false,
      confirmBlockedReason: msg,
      waiveBlockedReason: msg,
    };
  }

  return {
    canConfirmPayment: true,
    canWaivePayment: true,
    alreadyPaid: false,
    alreadyWaived: false,
    confirmBlockedReason: '',
    waiveBlockedReason: '',
  };
};

// ─── I. Reconciliation Continuation Resolver ────────────────────────────────

const sanitizeReconcileScope = (scope = {}) => {
  const clean = {};
  if (scope?.bookingId !== undefined && scope.bookingId !== null && scope.bookingId !== '') {
    const id = toIdString(scope.bookingId);
    if (!isValidObjectId(id)) {
      return { valid: false, error: 'Scope bookingId must be a valid ObjectId.' };
    }
    clean.bookingId = id;
  }
  if (scope?.tripId !== undefined && scope.tripId !== null && scope.tripId !== '') {
    const id = toIdString(scope.tripId);
    if (!isValidObjectId(id)) {
      return { valid: false, error: 'Scope tripId must be a valid ObjectId.' };
    }
    clean.tripId = id;
  }
  return { valid: true, scope: clean };
};

export const normalizeReconcileParameters = ({
  batchSize = RECONCILE_BATCH_SIZE_DEFAULT,
  maxPages = RECONCILE_MAX_PAGES_DEFAULT,
  maxDurationMs = RECONCILE_MAX_DURATION_MS_DEFAULT,
} = {}) => {
  const numBatch = Number(batchSize);
  const numPages = Number(maxPages);
  const numDuration = Number(maxDurationMs);

  if (!Number.isInteger(numBatch) || numBatch < 1 || numBatch > RECONCILE_BATCH_SIZE_MAX) {
    return {
      valid: false,
      error: `batchSize must be a whole integer between 1 and ${RECONCILE_BATCH_SIZE_MAX}.`,
    };
  }
  if (!Number.isInteger(numPages) || numPages < 1 || numPages > RECONCILE_MAX_PAGES_MAX) {
    return {
      valid: false,
      error: `maxPages must be a whole integer between 1 and ${RECONCILE_MAX_PAGES_MAX}.`,
    };
  }
  if (
    !Number.isInteger(numDuration) ||
    numDuration < RECONCILE_MAX_DURATION_MS_MIN ||
    numDuration > RECONCILE_MAX_DURATION_MS_MAX
  ) {
    return {
      valid: false,
      error: `maxDurationMs must be a whole integer between ${RECONCILE_MAX_DURATION_MS_MIN} and ${RECONCILE_MAX_DURATION_MS_MAX}.`,
    };
  }

  return {
    valid: true,
    params: {
      batchSize: numBatch,
      maxPages: numPages,
      maxDurationMs: numDuration,
    },
  };
};

export const resolveReconciliationContinuation = (
  reconciliation,
  {
    currentScope = {},
    batchSize = RECONCILE_BATCH_SIZE_DEFAULT,
    maxPages = RECONCILE_MAX_PAGES_DEFAULT,
    maxDurationMs = RECONCILE_MAX_DURATION_MS_DEFAULT,
  } = {}
) => {
  if (!reconciliation || typeof reconciliation !== 'object') {
    return {
      valid: false,
      action: 'invalid',
      isComplete: false,
      requiresCallerAction: false,
      requestPayload: null,
      error: 'Reconciliation response is missing or malformed.',
    };
  }

  const scopeCheck = sanitizeReconcileScope(currentScope);
  if (!scopeCheck.valid) {
    return {
      valid: false,
      action: 'invalid',
      isComplete: false,
      requiresCallerAction: false,
      requestPayload: null,
      error: scopeCheck.error,
    };
  }

  const paramCheck = normalizeReconcileParameters({ batchSize, maxPages, maxDurationMs });
  if (!paramCheck.valid) {
    return {
      valid: false,
      action: 'invalid',
      isComplete: false,
      requiresCallerAction: false,
      requestPayload: null,
      error: paramCheck.error,
    };
  }

  const actions = Array.isArray(reconciliation.continuationActions)
    ? reconciliation.continuationActions
    : null;
  if (!actions) {
    return {
      valid: false,
      action: 'invalid',
      isComplete: false,
      requiresCallerAction: false,
      requestPayload: null,
      error: 'Reconciliation continuationActions array is missing.',
    };
  }

  const basePayload = {
    ...scopeCheck.scope,
    ...paramCheck.params,
  };

  // 1. Mandatory restart ALWAYS takes strict precedence & clears all cursors
  if (
    reconciliation.retryFromStartRequired === true ||
    actions.includes('restart_from_start')
  ) {
    return {
      valid: true,
      action: 'restart_from_start',
      isComplete: false,
      requiresCallerAction: true,
      requestPayload: {
        ...basePayload,
        afterOrderId: null,
        retryBeforeCursor: false,
      },
      error: '',
    };
  }

  // 2. Retry pre-cursor failures using authoritative retryBeforeCursorCursor only
  if (actions.includes('retry_before_cursor')) {
    const retryCursor = toIdString(reconciliation.retryBeforeCursorCursor);
    if (!reconciliation.retryBeforeCursor || !isValidObjectId(retryCursor)) {
      return {
        valid: false,
        action: 'invalid',
        isComplete: false,
        requiresCallerAction: false,
        requestPayload: null,
        error: 'Retry-before-cursor requested without a valid actionable retry watermark.',
      };
    }

    return {
      valid: true,
      action: 'retry_before_cursor',
      isComplete: false,
      requiresCallerAction: true,
      requestPayload: {
        ...basePayload,
        afterOrderId: retryCursor,
        retryBeforeCursor: true,
      },
      error: '',
    };
  }

  // 3. Forward scan using strictly actionable `nextCursor` (never `diagnosticNextCursor`)
  if (actions.includes('continue_forward')) {
    const nextCursor = toIdString(reconciliation.nextCursor);
    if (!reconciliation.hasMoreToScan || !isValidObjectId(nextCursor)) {
      return {
        valid: false,
        action: 'invalid',
        isComplete: false,
        requiresCallerAction: false,
        requestPayload: null,
        error: 'Forward continuation requested without a valid actionable nextCursor.',
      };
    }

    return {
      valid: true,
      action: 'continue_forward',
      isComplete: false,
      requiresCallerAction: true,
      requestPayload: {
        ...basePayload,
        afterOrderId: nextCursor,
        retryBeforeCursor: false,
      },
      error: '',
    };
  }

  // 4. Only treat as complete when zero unresolved indicators remain
  const remainingCount = Number(
    reconciliation.eligibleRemainingCount ?? reconciliation.remainingCount ?? 0
  );
  const failedCount = Number(reconciliation.failedCount || 0);
  const unresolvedWorkDetected = Boolean(
    reconciliation.incomplete ||
      reconciliation.continuationRequired ||
      reconciliation.hasMoreToScan ||
      reconciliation.retryBeforeCursor ||
      reconciliation.hadFailureInSweep ||
      reconciliation.hasUnresolvedFailuresBeforeCursor ||
      reconciliation.orderRetryPersistenceFailed ||
      reconciliation.cursorValidationFailed ||
      reconciliation.budgetExhausted ||
      failedCount > 0 ||
      remainingCount > 0
  );

  if (unresolvedWorkDetected || actions.length > 0) {
    return {
      valid: false,
      action: 'invalid',
      isComplete: false,
      requiresCallerAction: false,
      requestPayload: null,
      error:
        'Reconciliation reported incomplete work or unsupported actions without a valid continuation step.',
    };
  }

  return {
    valid: true,
    action: 'complete',
    isComplete: true,
    requiresCallerAction: false,
    requestPayload: null,
    error: '',
  };
};
