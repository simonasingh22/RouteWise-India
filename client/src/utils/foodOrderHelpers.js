export const ELIGIBLE_TRIP_STATUSES = ['scheduled', 'boarding', 'in-transit'];
export const FOOD_ORDER_STATUSES = [
  'pending',
  'accepted',
  'preparing',
  'ready_for_pickup',
  'picked_up',
  'rejected',
  'cancelled',
];
export const FOOD_MENU_CATEGORIES = ['snacks', 'meals', 'beverages', 'combos'];
export const PASSENGER_CANCELLABLE_STATUSES = ['pending', 'accepted'];
export const TERMINAL_FOOD_ORDER_STATUSES = ['picked_up', 'rejected', 'cancelled'];
export const MAX_FOOD_ORDER_LINES = 20;
export const MAX_ITEM_QUANTITY = 20;
export const MAX_SPECIAL_INSTRUCTIONS_LENGTH = 200;

export const toIdString = (value) => {
  if (!value) return '';
  if (typeof value === 'object' && value._id !== undefined) return String(value._id);
  return String(value);
};

const toValidTimestampMs = (value) => {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
};

const roundCurrency = (amount) => Math.round(amount * 100) / 100;

/**
 * Evaluate client-side advisory food pre-ordering eligibility from a booking object.
 * Does NOT treat an omitted `trip.foodPreorderEnabled` field as disabled because
 * `GET /api/bookings/:id` omits it from projection; the food options endpoint is authoritative.
 */
export const getBookingFoodEligibility = (booking) => {
  if (!booking || typeof booking !== 'object') {
    return {
      canCheckOptions: false,
      eligibleForOrdering: false,
      reasonCode: 'MISSING_BOOKING',
      message: 'Booking details are unavailable.',
      advisoryEnabled: null,
    };
  }

  if (booking.cancellation?.isCancelled || booking.bookingStatus === 'cancelled') {
    return {
      canCheckOptions: false,
      eligibleForOrdering: false,
      reasonCode: 'BOOKING_CANCELLED',
      message: 'Food pre-ordering is not available for cancelled bookings.',
      advisoryEnabled: false,
    };
  }

  if (booking.bookingStatus !== 'confirmed') {
    return {
      canCheckOptions: false,
      eligibleForOrdering: false,
      reasonCode: 'BOOKING_NOT_CONFIRMED',
      message: 'Food pre-ordering is only available for confirmed bookings.',
      advisoryEnabled: false,
    };
  }

  if (booking.paymentStatus !== 'paid') {
    return {
      canCheckOptions: false,
      eligibleForOrdering: false,
      reasonCode: 'BOOKING_UNPAID',
      message: 'Food pre-ordering is only available after booking payment is completed.',
      advisoryEnabled: false,
    };
  }

  const trip = booking.tripId && typeof booking.tripId === 'object' ? booking.tripId : null;
  if (trip?.status === 'cancelled') {
    return {
      canCheckOptions: false,
      eligibleForOrdering: false,
      reasonCode: 'TRIP_CANCELLED',
      message: 'Food pre-ordering is unavailable because the bus trip was cancelled.',
      advisoryEnabled: false,
    };
  }

  if (trip?.status === 'completed') {
    return {
      canCheckOptions: false,
      eligibleForOrdering: false,
      reasonCode: 'TRIP_COMPLETED',
      message: 'Food pre-ordering is unavailable because this trip has already completed.',
      advisoryEnabled: false,
    };
  }

  if (trip?.status && !ELIGIBLE_TRIP_STATUSES.includes(trip.status)) {
    return {
      canCheckOptions: false,
      eligibleForOrdering: false,
      reasonCode: 'TRIP_INELIGIBLE',
      message: `Food pre-ordering is unavailable because the trip is ${trip.status}.`,
      advisoryEnabled: false,
    };
  }

  const advisoryEnabled =
    typeof trip?.foodPreorderEnabled === 'boolean' ? trip.foodPreorderEnabled : null;

  return {
    canCheckOptions: true,
    eligibleForOrdering: advisoryEnabled !== false,
    reasonCode: 'ELIGIBLE_TO_CHECK',
    message: '',
    advisoryEnabled,
  };
};

/**
 * Determine whether a food partner's ordering window is currently open.
 * Exact cutoff boundary (`now >= cutoffAt`) returns false, matching backend `<`.
 * Fails safely (`false`) on missing or invalid timestamps.
 */
export const isPartnerWindowOpen = (partner, now = Date.now()) => {
  if (!partner || typeof partner !== 'object') return false;
  if (partner.isOrderWindowOpen === false) return false;

  const nowMs = toValidTimestampMs(now);
  const cutoffMs = toValidTimestampMs(partner.cutoffAt);
  if (nowMs === null || cutoffMs === null) return false;

  return nowMs < cutoffMs;
};

/**
 * Evaluate advisory passenger cancellation eligibility.
 * Backend checks remain authoritative.
 */
export const getPassengerCancelEligibility = (order, now = Date.now()) => {
  if (!order || typeof order !== 'object') {
    return {
      allowed: false,
      reasonCode: 'MISSING_ORDER',
      message: 'Food order details are unavailable.',
    };
  }

  if (order.status === 'cancelled') {
    return {
      allowed: false,
      reasonCode: 'ALREADY_CANCELLED',
      message: 'Food order is already cancelled.',
    };
  }

  if (TERMINAL_FOOD_ORDER_STATUSES.includes(order.status)) {
    return {
      allowed: false,
      reasonCode: 'TERMINAL_STATUS',
      message: `Cannot cancel an order in terminal state "${order.status}".`,
    };
  }

  const booking = order.bookingId && typeof order.bookingId === 'object' ? order.bookingId : null;
  if (booking?.cancellation?.isCancelled || booking?.bookingStatus === 'cancelled') {
    return {
      allowed: false,
      reasonCode: 'PARENT_BOOKING_CANCELLED',
      message: 'The parent bus booking has been cancelled.',
    };
  }

  const trip = order.tripId && typeof order.tripId === 'object' ? order.tripId : null;
  if (trip?.status === 'cancelled') {
    return {
      allowed: false,
      reasonCode: 'PARENT_TRIP_CANCELLED',
      message: 'The parent bus trip has been cancelled.',
    };
  }

  if (!PASSENGER_CANCELLABLE_STATUSES.includes(order.status)) {
    return {
      allowed: false,
      reasonCode: 'STATUS_NOT_CANCELLABLE',
      message: `Orders in "${order.status}" state can no longer be cancelled by passengers.`,
    };
  }

  const nowMs = toValidTimestampMs(now);
  const cutoffMs = toValidTimestampMs(order.cutoffAt);
  if (nowMs === null || cutoffMs === null) {
    return {
      allowed: false,
      reasonCode: 'INVALID_CUTOFF',
      message: 'Unable to verify cancellation cutoff timing for this order.',
    };
  }

  if (nowMs >= cutoffMs) {
    return {
      allowed: false,
      reasonCode: 'CUTOFF_EXPIRED',
      message: 'Cancellation cutoff time has passed for this pickup stop.',
    };
  }

  return {
    allowed: true,
    reasonCode: 'ELIGIBLE',
    message: 'Eligible for passenger cancellation before cutoff.',
  };
};

export const canPassengerCancelFoodOrder = (order, now = Date.now()) =>
  getPassengerCancelEligibility(order, now).allowed;

const CANCELLATION_SOURCE_LABELS = Object.freeze({
  passenger: 'Cancelled by passenger',
  partner: 'Cancelled by food partner',
  booking_cancelled: 'Auto-cancelled due to bus booking cancellation',
  trip_cancelled: 'Auto-cancelled due to bus trip cancellation',
});

const STATUS_META_MAP = Object.freeze({
  pending: {
    status: 'pending',
    label: 'Pending Confirmation',
    badgeClass: 'badge-gold',
    isTerminal: false,
    description: 'Order submitted; awaiting food partner acceptance.',
  },
  accepted: {
    status: 'accepted',
    label: 'Accepted',
    badgeClass: 'badge-green',
    isTerminal: false,
    description: 'Food partner accepted your order for scheduled stop pickup.',
  },
  preparing: {
    status: 'preparing',
    label: 'Preparing',
    badgeClass: 'badge-gold',
    isTerminal: false,
    description: 'Order is currently being prepared and can no longer be cancelled online.',
  },
  ready_for_pickup: {
    status: 'ready_for_pickup',
    label: 'Ready for Pickup',
    badgeClass: 'badge-green',
    isTerminal: false,
    description: 'Order is ready at the pickup stop counter (pay at pickup).',
  },
  picked_up: {
    status: 'picked_up',
    label: 'Picked Up',
    badgeClass: 'badge-green',
    isTerminal: true,
    description: 'Order picked up at the designated stop.',
  },
  rejected: {
    status: 'rejected',
    label: 'Rejected',
    badgeClass: 'badge-red',
    isTerminal: true,
    description: 'Food partner rejected this order.',
  },
  cancelled: {
    status: 'cancelled',
    label: 'Cancelled',
    badgeClass: 'badge-red',
    isTerminal: true,
    description: 'This food pre-order has been cancelled.',
  },
});

export const getFoodOrderStatusMeta = (status, cancellationSource = null) => {
  const normalizedStatus = typeof status === 'string' ? status.trim() : '';
  const base = STATUS_META_MAP[normalizedStatus];

  if (!base) {
    return {
      status: normalizedStatus || 'unknown',
      label: 'Status Unavailable',
      badgeClass: 'badge-gray',
      isTerminal: false,
      cancellationSourceLabel: null,
      description: 'Order status could not be recognized. Refresh to check the latest state.',
    };
  }

  const cancellationSourceLabel =
    normalizedStatus === 'cancelled' && typeof cancellationSource === 'string'
      ? CANCELLATION_SOURCE_LABELS[cancellationSource] || null
      : null;

  return {
    ...base,
    cancellationSourceLabel,
    description: cancellationSourceLabel || base.description,
  };
};

/**
 * Compute canonical request signature matching backend `buildFoodOrderSignature`.
 */
export const buildCartIntentSignature = ({
  bookingId,
  foodStopId,
  partnerId,
  items = [],
  specialInstructions = '',
} = {}) => {
  const normalizedLines = (Array.isArray(items) ? items : [])
    .map((line) => `${toIdString(line?.menuItemId)}:${Number(line?.quantity)}`)
    .sort();

  return JSON.stringify({
    bookingId: toIdString(bookingId),
    foodStopId: toIdString(foodStopId),
    partnerId: toIdString(partnerId),
    items: normalizedLines,
    specialInstructions:
      typeof specialInstructions === 'string' ? specialInstructions.trim() : '',
  });
};

/**
 * Validate per-item price consistency against backend schema (`min: 1`, `max: 10000`, finite).
 */
export const isValidMenuItemPrice = (price) =>
  typeof price === 'number' && Number.isFinite(price) && price >= 1 && price <= 10000;

/**
 * Normalize effective max quantity per line consistent with backend `[1..20]`.
 */
export const getEffectiveMaxQuantity = (maxQuantityPerOrder = MAX_ITEM_QUANTITY) => {
  const parsedMax = Number(maxQuantityPerOrder);
  return Number.isInteger(parsedMax) && parsedMax >= 1
    ? Math.min(parsedMax, MAX_ITEM_QUANTITY)
    : MAX_ITEM_QUANTITY;
};

/**
 * Clamp item quantity to valid integer `[0, min(20, maxQuantityPerOrder)]`.
 * Zero represents removal from cart; non-finite/negative values return 0.
 */
export const clampLineQuantity = (rawQuantity, maxQuantityPerOrder = MAX_ITEM_QUANTITY) => {
  if (typeof rawQuantity !== 'number' || !Number.isFinite(rawQuantity)) {
    return 0;
  }
  const intQty = Math.trunc(rawQuantity);
  if (intQty <= 0) return 0;

  return Math.min(intQty, getEffectiveMaxQuantity(maxQuantityPerOrder));
};

export const canAddMenuLine = (currentItems = [], menuItemId) => {
  const targetId = toIdString(menuItemId);
  if (!targetId) return false;

  const activeIds = new Set();
  for (const line of Array.isArray(currentItems) ? currentItems : []) {
    const id = toIdString(line?.menuItemId);
    const qty = Number(line?.quantity);
    if (id && Number.isInteger(qty) && qty > 0) {
      activeIds.add(id);
    }
  }

  if (activeIds.has(targetId)) return true;
  return activeIds.size < MAX_FOOD_ORDER_LINES;
};

/**
 * Advisory client-side cart subtotal helper. Server pricing remains authoritative.
 */
export const computeCartEstimate = (items = [], menuItemsById = new Map()) => {
  const lookup =
    menuItemsById instanceof Map
      ? menuItemsById
      : new Map(
          Object.entries(menuItemsById && typeof menuItemsById === 'object' ? menuItemsById : {})
        );

  let total = 0;
  let itemCount = 0;
  let lineCount = 0;
  let hasInvalidLines = false;

  for (const line of Array.isArray(items) ? items : []) {
    const id = toIdString(line?.menuItemId);
    const rawQty = line?.quantity;
    if (!id || typeof rawQty !== 'number' || !Number.isInteger(rawQty) || rawQty <= 0) {
      hasInvalidLines = true;
      continue;
    }

    const menuItem = lookup.get(id);
    const price = menuItem ? Number(menuItem.price) : Number(line?.unitPrice);
    const priceIsNumber =
      (menuItem && typeof menuItem.price === 'number') ||
      (!menuItem && typeof line?.unitPrice === 'number');

    if (!priceIsNumber || !isValidMenuItemPrice(price)) {
      hasInvalidLines = true;
      continue;
    }

    if (line?.invalidReason) {
      hasInvalidLines = true;
      continue;
    }

    const effectiveMax = menuItem
      ? menuItem.maxQuantityPerOrder
      : line?.maxQuantityPerOrder;
    const safeQty = clampLineQuantity(rawQty, effectiveMax);
    if (safeQty !== rawQty) {
      hasInvalidLines = true;
      continue;
    }

    const lineTotal = roundCurrency(price * safeQty);
    total = roundCurrency(total + lineTotal);
    itemCount += safeQty;
    lineCount += 1;
  }

  return {
    lineCount,
    itemCount,
    estimatedTotal: total,
    hasInvalidLines,
    isEstimateOnly: true,
  };
};

// ──────────────────────────────────────────────────────────────────────────────
// Phase 2B.6.3 Selection, Filtering, Cart State, and Refresh Reconciliation
// ──────────────────────────────────────────────────────────────────────────────

export const getPartnerOrderability = (partner, now = Date.now()) => {
  if (!partner || typeof partner !== 'object') {
    return {
      selectable: false,
      reasonCode: 'MISSING_PARTNER',
      reason: 'Partner information is unavailable.',
    };
  }

  const menuItems = Array.isArray(partner.menuItems) ? partner.menuItems : [];
  const validCutoffMs = toValidTimestampMs(partner.cutoffAt);
  if (validCutoffMs === null) {
    return {
      selectable: false,
      reasonCode: 'INVALID_CUTOFF',
      reason: 'Ordering cutoff timing could not be verified.',
    };
  }

  if (!isPartnerWindowOpen(partner, now)) {
    return {
      selectable: false,
      reasonCode: 'WINDOW_CLOSED',
      reason: 'Ordering window has closed for this partner.',
    };
  }

  if (menuItems.length === 0) {
    return {
      selectable: false,
      reasonCode: 'NO_MENU_ITEMS',
      reason: 'No available menu items right now.',
    };
  }

  return {
    selectable: true,
    reasonCode: 'SELECTABLE',
    reason: 'Open for pre-ordering.',
  };
};

export const getStopOrderability = (stop, now = Date.now()) => {
  if (!stop || typeof stop !== 'object') {
    return {
      selectable: false,
      totalPartners: 0,
      openPartners: 0,
      reason: 'Stop details are unavailable.',
    };
  }

  const partners = Array.isArray(stop.partners) ? stop.partners : [];
  if (partners.length === 0) {
    return {
      selectable: false,
      totalPartners: 0,
      openPartners: 0,
      reason: 'No active food partners at this stop.',
    };
  }

  let openPartners = 0;
  for (const partner of partners) {
    if (getPartnerOrderability(partner, now).selectable) {
      openPartners += 1;
    }
  }

  if (openPartners === 0) {
    return {
      selectable: false,
      totalPartners: partners.length,
      openPartners: 0,
      reason: 'No open ordering windows or available menus at this stop.',
    };
  }

  return {
    selectable: true,
    totalPartners: partners.length,
    openPartners,
    reason: '',
  };
};

export const filterPartnerMenuItems = (
  menuItems = [],
  { category = 'all', vegetarianOnly = false } = {}
) => {
  const normalizedCategory =
    typeof category === 'string' && category.trim() ? category.trim().toLowerCase() : 'all';

  return (Array.isArray(menuItems) ? menuItems : []).filter((item) => {
    if (!item || typeof item !== 'object') return false;

    if (vegetarianOnly && item.isVegetarian !== true) {
      return false;
    }

    if (normalizedCategory !== 'all') {
      const itemCat = typeof item.category === 'string' ? item.category.trim().toLowerCase() : '';
      if (itemCat !== normalizedCategory) return false;
    }

    return true;
  });
};

export const createInitialFoodWorkspaceSelection = () => ({
  selectedStopId: '',
  selectedPartnerId: '',
  selectedCategory: 'all',
  vegetarianOnly: false,
  cartItems: [],
  specialInstructions: '',
  pendingSelectionChange: null,
  reconciliationNotices: [],
  errorNotice: '',
  stopUnavailable: false,
  partnerUnavailable: false,
});

export const findSelectedStopAndPartner = (optionsData, state) => {
  const stops = Array.isArray(optionsData?.stops) ? optionsData.stops : [];
  const selectedStop =
    stops.find((s) => toIdString(s._id) === toIdString(state?.selectedStopId)) || null;
  const partners = Array.isArray(selectedStop?.partners) ? selectedStop.partners : [];
  const selectedPartner =
    partners.find((p) => toIdString(p._id) === toIdString(state?.selectedPartnerId)) || null;
  return { selectedStop, selectedPartner };
};

/**
 * Handle stop/partner selection while enforcing single-stop & single-partner integrity.
 * Never silently discards a non-empty cart; emits `pendingSelectionChange` for confirmation.
 */
export const applySelectionChangeRequest = (
  state,
  { type, targetId, optionsData, now = Date.now() }
) => {
  const cleanId = toIdString(targetId);
  if (!cleanId) return state;

  const stops = Array.isArray(optionsData?.stops) ? optionsData.stops : [];

  if (type === 'stop') {
    const targetStop = stops.find((s) => toIdString(s._id) === cleanId);
    if (!targetStop) return state;

    if (toIdString(state.selectedStopId) === cleanId) {
      return state;
    }

    if (!getStopOrderability(targetStop, now).selectable) {
      return {
        ...state,
        errorNotice: getStopOrderability(targetStop, now).reason,
      };
    }

    const firstOpenPartner =
      (Array.isArray(targetStop.partners) ? targetStop.partners : []).find(
        (p) => getPartnerOrderability(p, now).selectable
      ) || null;
    const nextPartnerId = firstOpenPartner ? toIdString(firstOpenPartner._id) : '';

    if (state.cartItems.length > 0) {
      return {
        ...state,
        errorNotice: '',
        pendingSelectionChange: {
          type: 'stop',
          targetId: cleanId,
          targetLabel: targetStop.stopName || 'selected stop',
          nextPartnerId,
        },
      };
    }

    return {
      ...state,
      selectedStopId: cleanId,
      selectedPartnerId: nextPartnerId,
      selectedCategory: 'all',
      vegetarianOnly: false,
      pendingSelectionChange: null,
      reconciliationNotices: [],
      errorNotice: '',
      stopUnavailable: false,
      partnerUnavailable: false,
    };
  }

  if (type === 'partner') {
    const { selectedStop } = findSelectedStopAndPartner(optionsData, state);
    if (!selectedStop) {
      return {
        ...state,
        errorNotice: 'Please select an eligible food pickup stop first.',
      };
    }

    const targetPartner = (Array.isArray(selectedStop.partners) ? selectedStop.partners : []).find(
      (p) => toIdString(p._id) === cleanId
    );
    if (!targetPartner) return state;

    const partnerCheck = getPartnerOrderability(targetPartner, now);
    if (!partnerCheck.selectable) {
      return {
        ...state,
        errorNotice: `${targetPartner.name || 'Selected partner'}: ${partnerCheck.reason}`,
      };
    }

    if (toIdString(state.selectedPartnerId) === cleanId) {
      return state;
    }

    if (state.cartItems.length > 0) {
      return {
        ...state,
        errorNotice: '',
        pendingSelectionChange: {
          type: 'partner',
          targetId: cleanId,
          targetLabel: targetPartner.name || 'selected partner',
          nextPartnerId: cleanId,
        },
      };
    }

    return {
      ...state,
      selectedPartnerId: cleanId,
      selectedCategory: 'all',
      vegetarianOnly: false,
      pendingSelectionChange: null,
      reconciliationNotices: [],
      errorNotice: '',
      partnerUnavailable: false,
    };
  }

  return state;
};

export const confirmPendingSelectionChange = (state) => {
  const pending = state?.pendingSelectionChange;
  if (!pending) return state;

  if (pending.type === 'stop') {
    return {
      ...state,
      selectedStopId: toIdString(pending.targetId),
      selectedPartnerId: toIdString(pending.nextPartnerId),
      selectedCategory: 'all',
      vegetarianOnly: false,
      cartItems: [],
      specialInstructions: '',
      pendingSelectionChange: null,
      reconciliationNotices: [],
      errorNotice: '',
      stopUnavailable: false,
      partnerUnavailable: false,
    };
  }

  if (pending.type === 'partner') {
    return {
      ...state,
      selectedPartnerId: toIdString(pending.targetId),
      selectedCategory: 'all',
      vegetarianOnly: false,
      cartItems: [],
      specialInstructions: '',
      pendingSelectionChange: null,
      reconciliationNotices: [],
      errorNotice: '',
      partnerUnavailable: false,
    };
  }

  return { ...state, pendingSelectionChange: null };
};

export const cancelPendingSelectionChange = (state) => {
  if (!state?.pendingSelectionChange) return state;
  return {
    ...state,
    pendingSelectionChange: null,
  };
};

/**
 * Add or update a cart line item strictly scoped to the selected stop/partner and menuConstraints.
 * Zero quantity removes the item. Rejects invalid pricing, closed cutoff, unknown items, or >20 lines.
 */
export const setWorkspaceCartItemQuantity = (
  state,
  { menuItem, quantity, optionsData, now = Date.now() }
) => {
  const itemId = toIdString(menuItem?._id || menuItem?.menuItemId);
  if (!itemId) return state;

  if (typeof quantity !== 'number' || !Number.isFinite(quantity)) {
    return {
      ...state,
      errorNotice: 'Item quantity must be a valid whole number.',
    };
  }

  if (quantity <= 0) {
    return {
      ...state,
      cartItems: state.cartItems.filter((line) => toIdString(line.menuItemId) !== itemId),
      errorNotice: '',
    };
  }

  if (!Number.isInteger(quantity)) {
    return {
      ...state,
      errorNotice: 'Item quantity must be a whole integer.',
    };
  }

  const { selectedStop, selectedPartner } = findSelectedStopAndPartner(optionsData, state);
  if (!selectedStop || !selectedPartner) {
    return {
      ...state,
      errorNotice: 'Select an eligible pickup stop and open food partner before adding items.',
    };
  }

  const partnerOrderability = getPartnerOrderability(selectedPartner, now);
  if (!partnerOrderability.selectable) {
    return {
      ...state,
      errorNotice: partnerOrderability.reason,
    };
  }

  const authoritativeItem = (selectedPartner.menuItems || []).find(
    (m) => toIdString(m._id) === itemId
  );
  if (!authoritativeItem) {
    return {
      ...state,
      errorNotice: 'Selected item does not belong to the currently selected food partner.',
    };
  }

  const price = Number(authoritativeItem.price);
  if (typeof authoritativeItem.price !== 'number' || !isValidMenuItemPrice(price)) {
    return {
      ...state,
      errorNotice: `Item "${authoritativeItem.name}" has an invalid price and cannot be added.`,
    };
  }

  const existingIndex = state.cartItems.findIndex(
    (line) => toIdString(line.menuItemId) === itemId
  );
  if (existingIndex === -1 && !canAddMenuLine(state.cartItems, itemId)) {
    return {
      ...state,
      errorNotice: `A food order cannot contain more than ${MAX_FOOD_ORDER_LINES} distinct menu items.`,
    };
  }

  const maxAllowed = getEffectiveMaxQuantity(authoritativeItem.maxQuantityPerOrder);
  const clampedQty = clampLineQuantity(quantity, maxAllowed);
  const nextLine = {
    menuItemId: itemId,
    name: authoritativeItem.name,
    unitPrice: roundCurrency(price),
    quantity: clampedQty,
    maxQuantityPerOrder: maxAllowed,
    category: authoritativeItem.category || '',
    isVegetarian:
      typeof authoritativeItem.isVegetarian === 'boolean'
        ? authoritativeItem.isVegetarian
        : null,
    invalidReason: null,
    priceChangedFrom: null,
    maxQtyChangedFrom: null,
  };

  const nextCart =
    existingIndex >= 0
      ? state.cartItems.map((line, idx) => (idx === existingIndex ? nextLine : line))
      : [...state.cartItems, nextLine];

  return {
    ...state,
    cartItems: nextCart,
    errorNotice:
      clampedQty < quantity
        ? `Maximum ${maxAllowed} allowed per order for "${authoritativeItem.name}".`
        : '',
  };
};

export const removeWorkspaceCartItem = (state, menuItemId) => {
  const cleanId = toIdString(menuItemId);
  if (!cleanId) return state;
  return {
    ...state,
    cartItems: state.cartItems.filter((line) => toIdString(line.menuItemId) !== cleanId),
    errorNotice: '',
  };
};

export const sanitizeSpecialInstructions = (raw) => {
  if (typeof raw !== 'string') return '';
  return raw.slice(0, MAX_SPECIAL_INSTRUCTIONS_LENGTH);
};

/**
 * Reconcile selected stop, partner, and cart items against refreshed backend options.
 * Never silently deletes cart items or alters quantities without surfacing clear change notices.
 */
export const reconcileWorkspaceWithOptions = (state, newOptionsData, now = Date.now()) => {
  if (!state || !newOptionsData) return state;

  const stops = Array.isArray(newOptionsData.stops) ? newOptionsData.stops : [];
  const notices = [];

  if (!newOptionsData.foodPreorderEnabled) {
    if (state.cartItems.length > 0) {
      notices.push('Food pre-ordering is no longer enabled for this trip.');
    }
    return {
      ...state,
      selectedStopId: state.cartItems.length > 0 ? state.selectedStopId : '',
      selectedPartnerId: state.cartItems.length > 0 ? state.selectedPartnerId : '',
      stopUnavailable: state.cartItems.length > 0,
      partnerUnavailable: state.cartItems.length > 0,
      pendingSelectionChange: null,
      cartItems: state.cartItems.map((line) => ({
        ...line,
        invalidReason: 'Food pre-ordering is no longer enabled for this trip.',
      })),
      reconciliationNotices: notices,
    };
  }

  let nextStopId = state.selectedStopId;
  let nextPartnerId = state.selectedPartnerId;
  let stopUnavailable = false;
  let partnerUnavailable = false;

  // Auto-select first open stop if nothing is selected yet and cart is empty
  if (!nextStopId && state.cartItems.length === 0) {
    const firstStop = stops.find((s) => getStopOrderability(s, now).selectable) || stops[0] || null;
    if (firstStop) {
      nextStopId = toIdString(firstStop._id);
      const firstPartner =
        (firstStop.partners || []).find((p) => getPartnerOrderability(p, now).selectable) || null;
      nextPartnerId = firstPartner ? toIdString(firstPartner._id) : '';
    }
    return {
      ...state,
      selectedStopId: nextStopId,
      selectedPartnerId: nextPartnerId,
      stopUnavailable: false,
      partnerUnavailable: false,
      reconciliationNotices: [],
    };
  }

  const matchedStop = stops.find((s) => toIdString(s._id) === toIdString(nextStopId)) || null;
  if (!matchedStop) {
    if (state.cartItems.length > 0) {
      stopUnavailable = true;
      partnerUnavailable = true;
      notices.push(
        'Selected pickup stop is no longer active on this trip. Remove items or choose another stop.'
      );
      return {
        ...state,
        selectedStopId: nextStopId,
        selectedPartnerId: nextPartnerId,
        stopUnavailable,
        partnerUnavailable,
        cartItems: state.cartItems.map((line) => ({
          ...line,
          invalidReason: 'Selected pickup stop is no longer available.',
        })),
        reconciliationNotices: notices,
      };
    }

    const fallbackStop = stops.find((s) => getStopOrderability(s, now).selectable) || stops[0] || null;
    const fallbackPartner = fallbackStop
      ? (fallbackStop.partners || []).find((p) => getPartnerOrderability(p, now).selectable) || null
      : null;
    return {
      ...state,
      selectedStopId: fallbackStop ? toIdString(fallbackStop._id) : '',
      selectedPartnerId: fallbackPartner ? toIdString(fallbackPartner._id) : '',
      stopUnavailable: false,
      partnerUnavailable: false,
      reconciliationNotices: nextStopId
        ? ['Previously selected stop was removed. Updated stop selection.']
        : [],
    };
  }

  const partners = Array.isArray(matchedStop.partners) ? matchedStop.partners : [];
  const matchedPartner =
    partners.find((p) => toIdString(p._id) === toIdString(nextPartnerId)) || null;

  if (!matchedPartner) {
    if (state.cartItems.length > 0) {
      partnerUnavailable = true;
      notices.push(
        'Selected food partner is no longer accepting orders. Clear cart to pick another partner.'
      );
      return {
        ...state,
        stopUnavailable: false,
        partnerUnavailable: true,
        cartItems: state.cartItems.map((line) => ({
          ...line,
          invalidReason: 'Selected food partner is no longer available.',
        })),
        reconciliationNotices: notices,
      };
    }

    const fallbackPartner =
      partners.find((p) => getPartnerOrderability(p, now).selectable) || null;
    return {
      ...state,
      selectedStopId: toIdString(matchedStop._id),
      selectedPartnerId: fallbackPartner ? toIdString(fallbackPartner._id) : '',
      stopUnavailable: false,
      partnerUnavailable: false,
      reconciliationNotices: nextPartnerId
        ? ['Previously selected food partner became unavailable.']
        : [],
    };
  }

  // Partner exists — check if ordering window closed
  if (!isPartnerWindowOpen(matchedPartner, now) && state.cartItems.length > 0) {
    notices.push(
      `Ordering window for ${matchedPartner.name} has closed. Your cart is preserved for review only.`
    );
  }

  // Revalidate every cart line item against refreshed menu
  const menuById = new Map(
    (Array.isArray(matchedPartner.menuItems) ? matchedPartner.menuItems : []).map((item) => [
      toIdString(item._id),
      item,
    ])
  );

  const reconciledItems = state.cartItems.map((line) => {
    const id = toIdString(line.menuItemId);
    const freshItem = menuById.get(id);
    if (!freshItem) {
      notices.push(`"${line.name}" is no longer available and must be removed.`);
      return {
        ...line,
        invalidReason: 'Item is no longer available from this partner.',
      };
    }

    const freshPrice = Number(freshItem.price);
    if (typeof freshItem.price !== 'number' || !isValidMenuItemPrice(freshPrice)) {
      notices.push(`"${freshItem.name}" price is temporarily unavailable and must be removed.`);
      return {
        ...line,
        invalidReason: 'Item price is currently invalid.',
      };
    }

    const roundedFreshPrice = roundCurrency(freshPrice);
    let priceChangedFrom = line.priceChangedFrom ?? null;
    if (roundedFreshPrice !== roundCurrency(Number(line.unitPrice))) {
      priceChangedFrom = line.unitPrice;
      notices.push(
        `Price for "${freshItem.name}" updated from ₹${line.unitPrice} to ₹${roundedFreshPrice}.`
      );
    }

    const freshMaxQty = getEffectiveMaxQuantity(freshItem.maxQuantityPerOrder);
    let maxQtyChangedFrom = line.maxQtyChangedFrom ?? null;
    let invalidReason = null;
    if (line.quantity > freshMaxQty) {
      maxQtyChangedFrom = line.maxQuantityPerOrder;
      invalidReason = `Maximum allowed quantity dropped to ${freshMaxQty}. Please reduce quantity or remove item.`;
      notices.push(
        `Limit for "${freshItem.name}" dropped to ${freshMaxQty} (you have ${line.quantity}).`
      );
    }

    return {
      ...line,
      name: freshItem.name,
      unitPrice: roundedFreshPrice,
      maxQuantityPerOrder: freshMaxQty,
      category: freshItem.category || line.category,
      isVegetarian:
        typeof freshItem.isVegetarian === 'boolean' ? freshItem.isVegetarian : line.isVegetarian,
      priceChangedFrom,
      maxQtyChangedFrom,
      invalidReason,
    };
  });

  return {
    ...state,
    selectedStopId: toIdString(matchedStop._id),
    selectedPartnerId: toIdString(matchedPartner._id),
    stopUnavailable: false,
    partnerUnavailable: false,
    cartItems: reconciledItems,
    reconciliationNotices: Array.from(new Set(notices)),
  };
};

/**
 * Derive validated Phase 2B.6.4-compatible order submission payload without generating idempotency keys.
 */
export const buildValidatedOrderDraft = (
  state,
  { bookingId, optionsData, now = Date.now() } = {}
) => {
  const errors = [];
  const cleanBookingId = toIdString(bookingId);
  if (!cleanBookingId) errors.push('Booking identifier is missing.');

  if (!optionsData || optionsData.foodPreorderEnabled !== true) {
    errors.push('Food pre-ordering is not currently enabled for this booking.');
  }

  const { selectedStop, selectedPartner } = findSelectedStopAndPartner(optionsData, state);
  if (!selectedStop || state?.stopUnavailable) {
    errors.push('Please select an active food pickup stop.');
  }
  if (!selectedPartner || state?.partnerUnavailable) {
    errors.push('Please select an active food partner.');
  } else {
    const windowCheck = getPartnerOrderability(selectedPartner, now);
    if (!windowCheck.selectable) {
      errors.push(windowCheck.reason);
    }
  }

  const cartItems = Array.isArray(state?.cartItems) ? state.cartItems : [];
  if (cartItems.length === 0) {
    errors.push('Add at least one food item to your cart.');
  } else if (cartItems.length > MAX_FOOD_ORDER_LINES) {
    errors.push(`Cart cannot exceed ${MAX_FOOD_ORDER_LINES} distinct menu items.`);
  }

  const menuById = new Map(
    (Array.isArray(selectedPartner?.menuItems) ? selectedPartner.menuItems : []).map((item) => [
      toIdString(item._id),
      item,
    ])
  );

  const seenMenuIds = new Set();
  const payloadItems = [];

  for (const line of cartItems) {
    const id = toIdString(line?.menuItemId);
    if (!id || seenMenuIds.has(id)) {
      errors.push('Duplicate or invalid menu item detected in cart.');
      continue;
    }
    seenMenuIds.add(id);

    if (line.invalidReason) {
      errors.push(`${line.name || 'Item'}: ${line.invalidReason}`);
      continue;
    }

    const menuDoc = menuById.get(id);
    if (!menuDoc || !isValidMenuItemPrice(Number(menuDoc.price))) {
      errors.push(`${line.name || 'Item'} is unavailable or has invalid pricing.`);
      continue;
    }

    const maxAllowed = getEffectiveMaxQuantity(menuDoc.maxQuantityPerOrder);
    if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > maxAllowed) {
      errors.push(`Quantity for "${menuDoc.name}" must be between 1 and ${maxAllowed}.`);
      continue;
    }

    payloadItems.push({ menuItemId: id, quantity: line.quantity });
  }

  const cleanInstructions =
    typeof state?.specialInstructions === 'string' ? state.specialInstructions.trim() : '';
  if (cleanInstructions.length > MAX_SPECIAL_INSTRUCTIONS_LENGTH) {
    errors.push(`Special instructions cannot exceed ${MAX_SPECIAL_INSTRUCTIONS_LENGTH} characters.`);
  }

  const isValid = errors.length === 0 && payloadItems.length > 0;
  const payload = isValid
    ? {
        bookingId: cleanBookingId,
        foodStopId: toIdString(selectedStop._id),
        partnerId: toIdString(selectedPartner._id),
        items: payloadItems,
        specialInstructions: cleanInstructions,
        paymentMethod: 'pay_at_pickup',
      }
    : null;

  return {
    isValid,
    errors: Array.from(new Set(errors)),
    payload,
    signature: payload ? buildCartIntentSignature(payload) : null,
  };
};

// ──────────────────────────────────────────────────────────────────────────────
// Phase 2B.6.4 Tracking, Payment Presentation & Conflict Helpers
// ──────────────────────────────────────────────────────────────────────────────

export const FOOD_ORDER_PAYMENT_STATUSES = [
  'unpaid',
  'paid_at_pickup',
  'waived',
  'not_applicable',
];

export const POSITIVE_FOOD_ORDER_STEPS = [
  'pending',
  'accepted',
  'preparing',
  'ready_for_pickup',
  'picked_up',
];

export const getFoodPaymentStatusMeta = (order) => {
  const method = order?.paymentMethod || 'pay_at_pickup';
  const rawStatus = typeof order?.paymentStatus === 'string' ? order.paymentStatus.trim() : '';
  const totalAmount =
    typeof order?.totalAmount === 'number' && Number.isFinite(order.totalAmount)
      ? order.totalAmount
      : null;

  const waivedReason =
    typeof order?.waivedReason === 'string' && order.waivedReason.trim()
      ? order.waivedReason.trim()
      : '';

  if (rawStatus === 'paid_at_pickup') {
    return {
      method,
      status: rawStatus,
      label: 'Paid at Pickup',
      badgeClass: 'badge-green',
      description: 'Pay-at-pickup settlement recorded by the food partner.',
      paidAt: order?.paidAt || null,
      waivedAt: null,
      waivedReason: '',
    };
  }

  if (rawStatus === 'waived') {
    return {
      method,
      status: rawStatus,
      label: 'Payment Waived',
      badgeClass: 'badge-gold',
      description: waivedReason
        ? `Payment waived (${waivedReason}).`
        : 'Pickup payment waived by food partner or administrator.',
      paidAt: null,
      waivedAt: order?.waivedAt || null,
      waivedReason,
    };
  }

  if (rawStatus === 'not_applicable') {
    return {
      method,
      status: rawStatus,
      label: 'Payment Not Applicable',
      badgeClass: 'badge-gray',
      description: 'No pickup payment applies for this cancelled or rejected order.',
      paidAt: null,
      waivedAt: null,
      waivedReason: '',
    };
  }

  if (rawStatus === 'unpaid') {
    return {
      method,
      status: rawStatus,
      label: 'Unpaid (Pay at Pickup)',
      badgeClass: 'badge-gold',
      description:
        totalAmount !== null
          ? `Settle ₹${totalAmount} at the stop pickup counter. Food payment is separate from your bus ticket.`
          : 'Pay directly at the stop pickup counter. Food payment is separate from your bus ticket.',
      paidAt: null,
      waivedAt: null,
      waivedReason: '',
    };
  }

  return {
    method,
    status: rawStatus || 'unknown',
    label: 'Payment Status Unavailable',
    badgeClass: 'badge-gray',
    description: 'Payment status could not be confirmed. Refresh order details to verify.',
    paidAt: null,
    waivedAt: null,
    waivedReason: '',
  };
};

export const classifyFoodOrderConflict = (message = '') => {
  const lower = typeof message === 'string' ? message.toLowerCase() : '';
  if (lower.includes('idempotencykey')) {
    return 'IDEMPOTENCY_MISMATCH';
  }
  if (lower.includes('cutoff time has passed') || lower.includes('cutoff')) {
    return 'CUTOFF_EXPIRED';
  }
  if (lower.includes('not enabled for this trip')) {
    return 'FOOD_PREORDER_DISABLED';
  }
  if (
    lower.includes('parent booking or trip was cancelled concurrently') ||
    lower.includes('cancelled bookings') ||
    lower.includes('because the trip is')
  ) {
    return 'PARENT_CANCELLED_OR_INELIGIBLE';
  }
  if (
    lower.includes('currently unavailable') ||
    lower.includes('no longer active') ||
    lower.includes('not accepting orders') ||
    lower.includes('does not operate') ||
    lower.includes('not enabled for this trip')
  ) {
    return 'OPTIONS_STALE';
  }
  return 'CONFLICT_OTHER';
};

export const getOrderParentCancellationStatus = (order) => {
  const bookingObj =
    order?.bookingId && typeof order.bookingId === 'object' ? order.bookingId : null;
  const tripObj = order?.tripId && typeof order.tripId === 'object' ? order.tripId : null;

  const isBookingCancelled = Boolean(
    bookingObj?.cancellation?.isCancelled || bookingObj?.bookingStatus === 'cancelled'
  );
  const isTripCancelled = Boolean(tripObj?.status === 'cancelled');
  const parentCancelled = isBookingCancelled || isTripCancelled;
  const isFoodOrderStillActive = ['pending', 'accepted', 'preparing', 'ready_for_pickup'].includes(
    order?.status
  );

  let message = '';
  if (isBookingCancelled && isTripCancelled) {
    message = 'Both the parent bus booking and bus trip have been cancelled.';
  } else if (isBookingCancelled) {
    message = 'The parent bus booking has been cancelled.';
  } else if (isTripCancelled) {
    message = 'The parent bus trip has been cancelled.';
  }

  return {
    parentCancelled,
    isBookingCancelled,
    isTripCancelled,
    requiresSyncWarning: Boolean(parentCancelled && isFoodOrderStillActive),
    message,
  };
};

export const buildFoodOrderTimelineData = (order) => {
  const status = typeof order?.status === 'string' ? order.status.trim() : '';
  const isKnownStatus = FOOD_ORDER_STATUSES.includes(status);
  const isTerminalAlternative = status === 'rejected' || status === 'cancelled';

  const rawHistory = Array.isArray(order?.statusHistory) ? order.statusHistory : [];
  const validHistory = rawHistory
    .filter((entry) => entry && typeof entry === 'object' && typeof entry.status === 'string')
    .map((entry, index) => {
      const parsedMs = toValidTimestampMs(entry.changedAt);
      return {
        key: `${entry.status}-${index}`,
        status: entry.status.trim(),
        changedAt: parsedMs !== null ? new Date(parsedMs).toISOString() : null,
        changedByRole: typeof entry.changedByRole === 'string' ? entry.changedByRole : '',
        reason: typeof entry.reason === 'string' ? entry.reason.trim() : '',
      };
    });

  const earliestTimestampByStatus = new Map();
  for (const h of validHistory) {
    if (!earliestTimestampByStatus.has(h.status) && h.changedAt) {
      earliestTimestampByStatus.set(h.status, h.changedAt);
    }
  }

  const currentPositiveIdx = POSITIVE_FOOD_ORDER_STEPS.indexOf(status);

  const steps = POSITIVE_FOOD_ORDER_STEPS.map((stepStatus, idx) => {
    const meta = getFoodOrderStatusMeta(stepStatus);
    const recordedTimestamp = earliestTimestampByStatus.get(stepStatus) || null;
    const isCurrent = status === stepStatus;
    let state = 'upcoming';

    if (!isKnownStatus) {
      state = recordedTimestamp ? 'completed' : 'upcoming';
    } else if (isTerminalAlternative) {
      state = recordedTimestamp ? 'completed' : 'skipped';
    } else if (isCurrent) {
      state = stepStatus === 'picked_up' ? 'completed' : 'current';
    } else if (currentPositiveIdx > idx) {
      state = 'completed';
    }

    return {
      status: stepStatus,
      label: meta.label,
      state,
      timestamp: recordedTimestamp,
    };
  });

  const terminalStep = isTerminalAlternative
    ? {
        status,
        ...getFoodOrderStatusMeta(status, order?.cancellationSource),
        timestamp: earliestTimestampByStatus.get(status) || null,
      }
    : null;

  return {
    isKnownStatus,
    isTerminalAlternative,
    steps,
    terminalStep,
    historyEntries: validHistory,
  };
};
