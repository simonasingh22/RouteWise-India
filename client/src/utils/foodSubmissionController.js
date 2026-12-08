import {
  MAX_FOOD_ORDER_LINES,
  MAX_ITEM_QUANTITY,
  buildCartIntentSignature,
  buildValidatedOrderDraft,
  classifyFoodOrderConflict,
  computeCartEstimate,
  getPassengerCancelEligibility,
  toIdString,
} from './foodOrderHelpers.js';

export const generateCryptographicIdempotencyKey = (cryptoObj = globalThis.crypto) => {
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error('Secure random key generation is unavailable in this browser.');
};

export const buildScopeKey = ({ bookingId, userId }) =>
  `${toIdString(bookingId) || 'none'}:${toIdString(userId) || 'anon'}`;

export const buildFoodOrderIntentSignature = ({ bookingId, workspaceState } = {}) =>
  buildCartIntentSignature({
    bookingId,
    foodStopId: workspaceState?.selectedStopId,
    partnerId: workspaceState?.selectedPartnerId,
    items: Array.isArray(workspaceState?.cartItems) ? workspaceState.cartItems : [],
    specialInstructions: workspaceState?.specialInstructions,
  });

const FOOD_SUBMISSION_RECOVERY_VERSION = 1;
const FOOD_SUBMISSION_RECOVERY_PREFIX = 'routewise:food-submission-recovery';
const FOOD_SUBMISSION_RECOVERY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const IDEMPOTENCY_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const resolveBrowserStorage = (storage) => {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
};

const getFoodSubmissionRecoveryStorageKey = ({ userId, bookingId }) =>
  `${FOOD_SUBMISSION_RECOVERY_PREFIX}:${encodeURIComponent(toIdString(userId))}:${encodeURIComponent(toIdString(bookingId))}`;

const isValidStoredId = (value) =>
  typeof value === 'string' && value.length > 0 && value.length <= 128;

const createUnrecoverableAttempt = ({ scopeKey, idempotencyKey = '', createdAtMs = null }) => ({
  scopeKey,
  signature: '',
  idempotencyKey,
  status: 'uncertain',
  lastErrorMessage: 'The exact original request is unavailable. Check existing food orders before starting another order.',
  lastConflictType: null,
  createdAtMs,
  estimatedTotalAtSubmit: 0,
  payloadSnapshot: null,
  recoveryBlocked: true,
});

export const loadFoodSubmissionRecovery = ({
  userId,
  bookingId,
  storage,
  nowMs = Date.now(),
} = {}) => {
  const cleanUserId = toIdString(userId);
  const cleanBookingId = toIdString(bookingId);
  const scopeKey = buildScopeKey({ bookingId: cleanBookingId, userId: cleanUserId });
  if (!cleanUserId || !cleanBookingId) {
    return { kind: 'storage_error', message: 'A signed-in user and booking are required for recovery.' };
  }

  const browserStorage = resolveBrowserStorage(storage);
  if (!browserStorage || typeof browserStorage.getItem !== 'function') {
    return {
      kind: 'storage_error',
      message: 'Browser storage is unavailable. Check existing food orders before trying again.',
    };
  }

  const storageKey = getFoodSubmissionRecoveryStorageKey({
    userId: cleanUserId,
    bookingId: cleanBookingId,
  });
  let rawRecord;
  try {
    rawRecord = browserStorage.getItem(storageKey);
  } catch {
    return {
      kind: 'storage_error',
      message: 'Unable to read saved food-order recovery. Check existing food orders before trying again.',
    };
  }
  if (rawRecord === null) return { kind: 'none', scopeKey, storageKey };

  let record;
  try {
    record = JSON.parse(rawRecord);
  } catch {
    return {
      kind: 'blocked',
      scopeKey,
      storageKey,
      reason: 'malformed',
      attempt: createUnrecoverableAttempt({ scopeKey }),
    };
  }

  const validKey =
    typeof record?.idempotencyKey === 'string' &&
    IDEMPOTENCY_KEY_PATTERN.test(record.idempotencyKey);
  const createdAtMs = record?.createdAtMs;
  const validBaseRecord =
    record?.version === FOOD_SUBMISSION_RECOVERY_VERSION &&
    record.userId === cleanUserId &&
    record.bookingId === cleanBookingId &&
    validKey &&
    Number.isSafeInteger(createdAtMs) &&
    createdAtMs > 0;
  const blockedAttempt = createUnrecoverableAttempt({
    scopeKey,
    idempotencyKey: validKey ? record.idempotencyKey : '',
    createdAtMs: Number.isSafeInteger(createdAtMs) ? createdAtMs : null,
  });

  if (!validBaseRecord) {
    return { kind: 'blocked', scopeKey, storageKey, reason: 'invalid', attempt: blockedAttempt };
  }

  const ageMs = nowMs - createdAtMs;
  if (ageMs < 0 || ageMs > FOOD_SUBMISSION_RECOVERY_MAX_AGE_MS) {
    return { kind: 'blocked', scopeKey, storageKey, reason: 'stale', attempt: blockedAttempt };
  }

  if (
    record.replayable !== true ||
    !record.payload ||
    typeof record.payload !== 'object' ||
    Object.prototype.hasOwnProperty.call(record.payload, 'specialInstructions')
  ) {
    return { kind: 'blocked', scopeKey, storageKey, reason: 'payload_unavailable', attempt: blockedAttempt };
  }

  const { foodStopId, partnerId, items, paymentMethod, estimatedTotalAtSubmit } = record.payload;
  const validItems =
    Array.isArray(items) &&
    items.length > 0 &&
    items.length <= MAX_FOOD_ORDER_LINES &&
    items.every(
      (item) =>
        isValidStoredId(item?.menuItemId) &&
        Number.isInteger(item.quantity) &&
        item.quantity > 0 &&
        item.quantity <= MAX_ITEM_QUANTITY
    );
  if (
    !isValidStoredId(foodStopId) ||
    !isValidStoredId(partnerId) ||
    !validItems ||
    paymentMethod !== 'pay_at_pickup' ||
    !Number.isFinite(estimatedTotalAtSubmit) ||
    estimatedTotalAtSubmit < 0
  ) {
    return { kind: 'blocked', scopeKey, storageKey, reason: 'invalid_payload', attempt: blockedAttempt };
  }

  const payload = {
    bookingId: cleanBookingId,
    foodStopId,
    partnerId,
    items: items.map((item) => ({
      menuItemId: item.menuItemId,
      quantity: item.quantity,
    })),
    specialInstructions: '',
    paymentMethod,
  };
  const payloadSnapshot = createPayloadSnapshot(payload, record.idempotencyKey);
  const signature = buildCartIntentSignature({
    bookingId: cleanBookingId,
    foodStopId,
    partnerId,
    items: payload.items,
    specialInstructions: '',
  });

  return {
    kind: 'recoverable',
    scopeKey,
    storageKey,
    attempt: {
      scopeKey,
      signature,
      idempotencyKey: record.idempotencyKey,
      status: 'uncertain',
      lastErrorMessage: 'A previous food-order submission needs confirmation.',
      lastConflictType: null,
      createdAtMs,
      estimatedTotalAtSubmit,
      payloadSnapshot,
      recoveryBlocked: false,
    },
  };
};

export const persistFoodSubmissionRecovery = ({
  attempt,
  userId,
  bookingId,
  storage,
} = {}) => {
  const cleanUserId = toIdString(userId);
  const cleanBookingId = toIdString(bookingId);
  const browserStorage = resolveBrowserStorage(storage);
  if (
    !cleanUserId ||
    !cleanBookingId ||
    !browserStorage ||
    typeof browserStorage.setItem !== 'function' ||
    !attempt ||
    attempt.scopeKey !== buildScopeKey({ bookingId: cleanBookingId, userId: cleanUserId }) ||
    typeof attempt.idempotencyKey !== 'string' ||
    !IDEMPOTENCY_KEY_PATTERN.test(attempt.idempotencyKey)
  ) {
    return { ok: false, kind: 'storage_error' };
  }

  const createdAtMs = Number.isSafeInteger(attempt.createdAtMs) ? attempt.createdAtMs : Date.now();
  const payloadSnapshot = attempt.payloadSnapshot;
  const hasExactEmptyInstructions = payloadSnapshot?.specialInstructions === '';
  const items = payloadSnapshot?.items;
  const validItems =
    Array.isArray(items) &&
    items.length > 0 &&
    items.length <= MAX_FOOD_ORDER_LINES &&
    items.every(
      (item) =>
        isValidStoredId(item?.menuItemId) &&
        Number.isInteger(item.quantity) &&
        item.quantity > 0 &&
        item.quantity <= MAX_ITEM_QUANTITY
    );
  const canReplayExactly =
    hasExactEmptyInstructions &&
    payloadSnapshot.bookingId === cleanBookingId &&
    isValidStoredId(payloadSnapshot.foodStopId) &&
    isValidStoredId(payloadSnapshot.partnerId) &&
    validItems &&
    payloadSnapshot.paymentMethod === 'pay_at_pickup' &&
    payloadSnapshot.idempotencyKey === attempt.idempotencyKey &&
    Number.isFinite(attempt.estimatedTotalAtSubmit) &&
    attempt.estimatedTotalAtSubmit >= 0;
  const record = {
    version: FOOD_SUBMISSION_RECOVERY_VERSION,
    userId: cleanUserId,
    bookingId: cleanBookingId,
    idempotencyKey: attempt.idempotencyKey,
    createdAtMs,
    replayable: canReplayExactly,
  };

  if (canReplayExactly) {
    record.payload = {
      foodStopId: payloadSnapshot.foodStopId,
      partnerId: payloadSnapshot.partnerId,
      items: items.map(({ menuItemId, quantity }) => ({ menuItemId, quantity })),
      paymentMethod: payloadSnapshot.paymentMethod,
      estimatedTotalAtSubmit: attempt.estimatedTotalAtSubmit,
    };
  }

  try {
    browserStorage.setItem(
      getFoodSubmissionRecoveryStorageKey({
        userId: cleanUserId,
        bookingId: cleanBookingId,
      }),
      JSON.stringify(record)
    );
  } catch {
    return { ok: false, kind: 'storage_error' };
  }

  return { ok: true, replayable: canReplayExactly };
};

export const clearFoodSubmissionRecovery = ({ userId, bookingId, storage } = {}) => {
  const cleanUserId = toIdString(userId);
  const cleanBookingId = toIdString(bookingId);
  const browserStorage = resolveBrowserStorage(storage);
  if (!cleanUserId || !cleanBookingId || !browserStorage || typeof browserStorage.removeItem !== 'function') {
    return { ok: false, kind: 'storage_error' };
  }

  try {
    browserStorage.removeItem(
      getFoodSubmissionRecoveryStorageKey({
        userId: cleanUserId,
        bookingId: cleanBookingId,
      })
    );
  } catch {
    return { ok: false, kind: 'storage_error' };
  }
  return { ok: true };
};

export const restoreWorkspaceFromFoodSubmissionRecovery = (workspaceState, recovery) => {
  const snapshot = recovery?.kind === 'recoverable' ? recovery.attempt?.payloadSnapshot : null;
  if (!snapshot) return workspaceState;

  return {
    ...workspaceState,
    selectedStopId: snapshot.foodStopId,
    selectedPartnerId: snapshot.partnerId,
    cartItems: snapshot.items.map((item) => ({
      menuItemId: item.menuItemId,
      quantity: item.quantity,
      name: 'Saved menu item',
      unitPrice: 0,
      maxQuantityPerOrder: MAX_ITEM_QUANTITY,
      priceChangedFrom: null,
      maxQtyChangedFrom: null,
      invalidReason: 'Current menu availability has not been verified.',
    })),
    specialInstructions: '',
  };
};

export const withFoodSubmissionLock = async ({ scopeKey, run, lockManager } = {}) => {
  if (!scopeKey || typeof run !== 'function') {
    throw new Error('A food submission scope and operation are required.');
  }

  let manager = lockManager;
  if (manager === undefined) {
    try {
      manager = globalThis.navigator?.locks;
    } catch {
      manager = null;
    }
  }

  if (!manager || typeof manager.request !== 'function') {
    return { supported: false, acquired: true, result: await run() };
  }

  try {
    return await manager.request(
      `routewise:food-submission:${encodeURIComponent(scopeKey)}`,
      { mode: 'exclusive', ifAvailable: true },
      async (lock) => {
        if (!lock) return { supported: true, acquired: false };
        return { supported: true, acquired: true, result: await run() };
      }
    );
  } catch (error) {
    return { supported: true, acquired: false, error };
  }
};

const createPayloadSnapshot = (payload, idempotencyKey) => {
  const items = Object.freeze(
    payload.items.map((item) =>
      Object.freeze({
        menuItemId: item.menuItemId,
        quantity: item.quantity,
      })
    )
  );
  return Object.freeze({
    bookingId: payload.bookingId,
    foodStopId: payload.foodStopId,
    partnerId: payload.partnerId,
    items,
    specialInstructions: payload.specialInstructions,
    paymentMethod: payload.paymentMethod,
    idempotencyKey,
  });
};

const clonePayloadSnapshot = (snapshot) => ({
  bookingId: snapshot.bookingId,
  foodStopId: snapshot.foodStopId,
  partnerId: snapshot.partnerId,
  items: snapshot.items.map((item) => ({
    menuItemId: item.menuItemId,
    quantity: item.quantity,
  })),
  specialInstructions: snapshot.specialInstructions,
  paymentMethod: snapshot.paymentMethod,
  idempotencyKey: snapshot.idempotencyKey,
});

/**
 * Pure attempt-resolution helper used prior to dispatching `POST /api/food/orders`.
 * Guarantees:
 * - Same canonical signature reuses the exact previous idempotencyKey.
 * - Unresolved/uncertain attempt prevents silent key rotation unless user explicitly abandons it.
 * - Genuinely changed intended orders allocate a new key once safe.
 */
export const resolveSubmissionAttempt = ({
  existingAttempt = null,
  scopeKey,
  signature,
  estimatedTotal,
  payload = null,
  acknowledgeUncertainAbandon = false,
  generateKeyFn = generateCryptographicIdempotencyKey,
  nowMs = Date.now(),
}) => {
  if (existingAttempt && existingAttempt.scopeKey === scopeKey) {
    if (existingAttempt.signature === signature) {
      return {
        blockedByUncertain: false,
        attempt: existingAttempt,
      };
    }

    if (existingAttempt.status === 'uncertain' && !acknowledgeUncertainAbandon) {
      return {
        blockedByUncertain: true,
        existingAttempt,
      };
    }
  }

  const idempotencyKey = generateKeyFn();
  return {
    blockedByUncertain: false,
    attempt: {
      scopeKey,
      signature,
      idempotencyKey,
      status: 'ready',
      lastErrorMessage: '',
      lastConflictType: null,
      createdAtMs: nowMs,
      estimatedTotalAtSubmit: estimatedTotal,
      payloadSnapshot: payload
        ? createPayloadSnapshot(payload, idempotencyKey)
        : null,
    },
  };
};

/**
 * Coordinates safe food pre-order submission with:
 * - Synchronous ref lock (duplicate-click protection)
 * - Fresh cutoff and cart validation immediately before POST
 * - Immutable payload snapshot (omitting client totals)
 * - Stale booking/user scope protection
 * - Zero auto-retries on POST
 * - Honest handling of 201, 200 idempotentReplay, 409 conflicts, malformed responses, and uncertain network/5xx failures
 */
export const executeFoodOrderSubmission = async ({
  inFlightRef,
  existingAttempt = null,
  bookingId,
  userId,
  getCurrentScopeKey,
  workspaceState,
  optionsData,
  selectedPartner,
  acknowledgeUncertainAbandon = false,
  nowFn = () => Date.now(),
  createOrderFn,
  generateKeyFn = generateCryptographicIdempotencyKey,
  beforeDispatchFn,
}) => {
  if (!inFlightRef || typeof inFlightRef !== 'object') {
    throw new Error('Submission lock reference is required.');
  }

  if (inFlightRef.current) {
    return { ok: false, kind: 'blocked_in_flight' };
  }

  const scopeKey = buildScopeKey({ bookingId, userId });
  const freshNowMs = nowFn();
  const intentSignature = buildFoodOrderIntentSignature({ bookingId, workspaceState });
  const matchingUncertainAttempt = Boolean(
    existingAttempt?.status === 'uncertain' &&
      existingAttempt.scopeKey === scopeKey &&
      existingAttempt.signature === intentSignature
  );
  const hasRecoverableSnapshot = Boolean(
    existingAttempt?.payloadSnapshot &&
      existingAttempt.payloadSnapshot.idempotencyKey === existingAttempt.idempotencyKey &&
      Array.isArray(existingAttempt.payloadSnapshot.items)
  );

  if (matchingUncertainAttempt && !hasRecoverableSnapshot) {
    return {
      ok: false,
      kind: 'uncertain_attempt_conflict',
      existingAttempt,
    };
  }

  let validation = null;
  let estimate;
  let attemptResolution;

  if (matchingUncertainAttempt && hasRecoverableSnapshot) {
    estimate = { estimatedTotal: existingAttempt.estimatedTotalAtSubmit };
    attemptResolution = resolveSubmissionAttempt({
      existingAttempt,
      scopeKey,
      signature: intentSignature,
      estimatedTotal: existingAttempt.estimatedTotalAtSubmit,
      acknowledgeUncertainAbandon,
      generateKeyFn,
      nowMs: freshNowMs,
    });
  } else {
    validation = buildValidatedOrderDraft(workspaceState, {
      bookingId,
      optionsData,
      now: freshNowMs,
    });

    if (!validation.isValid || !validation.payload || !validation.signature) {
      return {
        ok: false,
        kind: 'validation_error',
        errors: validation.errors,
      };
    }

    const menuById = new Map(
      (Array.isArray(selectedPartner?.menuItems) ? selectedPartner.menuItems : []).map((item) => [
        toIdString(item._id),
        item,
      ])
    );
    estimate = computeCartEstimate(workspaceState.cartItems, menuById);

    attemptResolution = resolveSubmissionAttempt({
      existingAttempt,
      scopeKey,
      signature: validation.signature,
      estimatedTotal: estimate.estimatedTotal,
      payload: validation.payload,
      acknowledgeUncertainAbandon,
      generateKeyFn,
      nowMs: freshNowMs,
    });
  }

  if (attemptResolution.blockedByUncertain) {
    return {
      ok: false,
      kind: 'uncertain_attempt_conflict',
      existingAttempt: attemptResolution.existingAttempt,
    };
  }

  const payloadSnapshot =
    attemptResolution.attempt.payloadSnapshot ||
    createPayloadSnapshot(validation.payload, attemptResolution.attempt.idempotencyKey);
  const activeAttempt = {
    ...attemptResolution.attempt,
    payloadSnapshot,
    status: 'in_flight',
    lastErrorMessage: '',
    lastConflictType: null,
  };

  const postPayload = clonePayloadSnapshot(payloadSnapshot);

  if (typeof getCurrentScopeKey === 'function' && getCurrentScopeKey() !== scopeKey) {
    return { ok: false, kind: 'stale_scope' };
  }

  if (typeof beforeDispatchFn === 'function') {
    let persistenceResult;
    try {
      persistenceResult = beforeDispatchFn(activeAttempt);
    } catch {
      persistenceResult = { ok: false };
    }
    if (persistenceResult?.ok === false) {
      return {
        ok: false,
        kind: 'recovery_storage_error',
        message: 'Unable to save safe food-order recovery in this browser. Check existing food orders before trying again.',
      };
    }
  }

  inFlightRef.current = true;
  try {
    const response = await createOrderFn(postPayload);

    if (typeof getCurrentScopeKey === 'function' && getCurrentScopeKey() !== scopeKey) {
      return { ok: false, kind: 'stale_scope' };
    }

    const order = response?.data?.order;
    const orderId = toIdString(order?._id);
    if (!order || !orderId) {
      const uncertainAttempt = {
        ...activeAttempt,
        status: 'uncertain',
        lastErrorMessage:
          'Server returned an incomplete order confirmation. Check your food-order history before retrying.',
      };
      return {
        ok: false,
        kind: 'uncertain_outcome',
        attempt: uncertainAttempt,
        message: uncertainAttempt.lastErrorMessage,
      };
    }

    const serverTotal =
      typeof order.totalAmount === 'number' && Number.isFinite(order.totalAmount)
        ? order.totalAmount
        : estimate.estimatedTotal;

    const resolvedAttempt = {
      ...activeAttempt,
      status: 'resolved',
      lastErrorMessage: '',
      lastConflictType: null,
    };

    return {
      ok: true,
      kind: 'submitted',
      order,
      idempotentReplay: Boolean(response?.data?.idempotentReplay),
      estimatedTotal: estimate.estimatedTotal,
      serverTotal,
      priceDifference: Math.round((serverTotal - estimate.estimatedTotal) * 100) / 100,
      attempt: resolvedAttempt,
    };
  } catch (err) {
    if (typeof getCurrentScopeKey === 'function' && getCurrentScopeKey() !== scopeKey) {
      return { ok: false, kind: 'stale_scope' };
    }

    const status = err?.status ?? err?.response?.status ?? null;
    const message = err?.message || 'Unable to place your food order.';

    if (status === 409) {
      const conflictType = classifyFoodOrderConflict(message);
      const conflictAttempt = {
        ...activeAttempt,
        status: conflictType === 'IDEMPOTENCY_MISMATCH' ? 'uncertain' : 'conflict',
        lastErrorMessage: message,
        lastConflictType: conflictType,
      };
      return {
        ok: false,
        kind: 'conflict',
        status: 409,
        conflictType,
        message,
        attempt: conflictAttempt,
      };
    }

    if (status === 400 || status === 404) {
      return {
        ok: false,
        kind: 'rejected',
        status,
        message,
        attempt: {
          ...activeAttempt,
          status: 'conflict',
          lastErrorMessage: message,
          lastConflictType: status === 404 ? 'NOT_FOUND' : 'VALIDATION_REJECTED',
        },
      };
    }

    if (status === 401) {
      return {
        ok: false,
        kind: 'unauthorized',
        status: 401,
        message,
        attempt: {
          ...activeAttempt,
          status: 'ready',
          lastErrorMessage: message,
        },
      };
    }

    // Network errors, timeouts, cancellations, 429, or 5xx leave server outcome uncertain:
    // retain signature + idempotencyKey cleanly without dropping the cart.
    const uncertainAttempt = {
      ...activeAttempt,
      status: 'uncertain',
      lastErrorMessage: message,
      lastConflictType: null,
    };
    return {
      ok: false,
      kind: 'uncertain_outcome',
      status,
      message:
        'Your order submission outcome could not be confirmed due to a connection or server error. Check existing food orders or retry this identical order safely.',
      attempt: uncertainAttempt,
    };
  } finally {
    inFlightRef.current = false;
  }
};

/**
 * Coordinates safe passenger food order cancellation:
 * - Synchronous ref guard
 * - Fresh authoritative GET prior to POST /cancel
 * - Revalidates status, parent booking/trip, and fresh cutoff before cancelling
 * - Refetches authoritative order state cleanly on success, 409 conflict, or uncertain network failure
 */
export const executeFoodOrderCancellation = async ({
  inFlightRef,
  orderId,
  reason = '',
  getCurrentOrderKey,
  nowFn = () => Date.now(),
  getOrderByIdFn,
  cancelOrderFn,
}) => {
  if (!inFlightRef || typeof inFlightRef !== 'object') {
    throw new Error('Cancellation lock reference is required.');
  }

  if (inFlightRef.current) {
    return { ok: false, kind: 'blocked_in_flight' };
  }

  const cleanOrderId = toIdString(orderId);
  if (!cleanOrderId) {
    return { ok: false, kind: 'validation_error', message: 'Food order identifier is required.' };
  }

  const expectedKey = typeof getCurrentOrderKey === 'function' ? getCurrentOrderKey() : cleanOrderId;
  inFlightRef.current = true;

  try {
    // 1. Fresh authoritative check before firing cancel POST
    const precheckRes = await getOrderByIdFn(cleanOrderId);
    if (typeof getCurrentOrderKey === 'function' && getCurrentOrderKey() !== expectedKey) {
      return { ok: false, kind: 'stale_scope' };
    }

    const latestOrder = precheckRes?.data?.order;
    if (!latestOrder) {
      return {
        ok: false,
        kind: 'uncertain_outcome',
        message: 'Unable to retrieve the latest order state before cancellation.',
      };
    }

    const elig = getPassengerCancelEligibility(latestOrder, nowFn());
    if (!elig.allowed) {
      return {
        ok: false,
        kind: 'ineligible',
        order: latestOrder,
        reasonCode: elig.reasonCode,
        message: elig.message,
      };
    }

    // 2. Submit cancellation POST
    const cleanReason = typeof reason === 'string' ? reason.trim().slice(0, 200) : '';
    const cancelRes = await cancelOrderFn(cleanOrderId, cleanReason);

    if (typeof getCurrentOrderKey === 'function' && getCurrentOrderKey() !== expectedKey) {
      return { ok: false, kind: 'stale_scope' };
    }

    let authoritativeOrder = cancelRes?.data?.order || latestOrder;
    try {
      const refreshedRes = await getOrderByIdFn(cleanOrderId);
      if (typeof getCurrentOrderKey === 'function' && getCurrentOrderKey() !== expectedKey) {
        return { ok: false, kind: 'stale_scope' };
      }
      if (refreshedRes?.data?.order) {
        authoritativeOrder = refreshedRes.data.order;
      }
    } catch {
      // Retain cancel response order if secondary refresh transiently fails
    }

    return {
      ok: true,
      kind: 'cancelled',
      order: authoritativeOrder,
      message: cancelRes?.message || 'Food order cancelled successfully.',
    };
  } catch (err) {
    if (typeof getCurrentOrderKey === 'function' && getCurrentOrderKey() !== expectedKey) {
      return { ok: false, kind: 'stale_scope' };
    }

    const status = err?.status ?? err?.response?.status ?? null;
    const message = err?.message || 'Unable to cancel food order.';

    // Refetch authoritative state on 409 or uncertain network/5xx errors
    let refreshedOrder = null;
    try {
      const retryGet = await getOrderByIdFn(cleanOrderId);
      refreshedOrder = retryGet?.data?.order || null;
    } catch {
      refreshedOrder = null;
    }
    if (typeof getCurrentOrderKey === 'function' && getCurrentOrderKey() !== expectedKey) {
      return { ok: false, kind: 'stale_scope' };
    }

    if (status === 409) {
      return {
        ok: false,
        kind: 'conflict',
        status: 409,
        message,
        order: refreshedOrder,
      };
    }

    return {
      ok: false,
      kind: 'uncertain_outcome',
      status,
      message: refreshedOrder
        ? `${message} Refetched the latest order status from the server.`
        : `${message} Cancellation status could not be confirmed; refresh before retrying.`,
      order: refreshedOrder,
    };
  } finally {
    inFlightRef.current = false;
  }
};
