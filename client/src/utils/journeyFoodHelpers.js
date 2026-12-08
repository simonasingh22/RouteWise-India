import { getFoodPaymentStatusMeta } from './foodOrderHelpers.js';
import { toIdString } from './journeyCompanionHelpers.js';

export const JOURNEY_FOOD_ORDERS_CHANNEL = 'journey-food-orders';
export const JOURNEY_FOOD_ORDERS_PAGE_SIZE = 10;

const normalizeText = (value) =>
  typeof value === 'string' ? value.trim().toLocaleLowerCase('en') : '';

export const normalizeJourneyFoodOrderPage = (
  data,
  { bookingId, userId } = {}
) => {
  const expectedBookingId = toIdString(bookingId);
  const expectedUserId = toIdString(userId);
  const orders = data?.orders;
  const pagination = data?.pagination;

  if (
    !expectedBookingId ||
    !expectedUserId ||
    !Array.isArray(orders) ||
    !pagination ||
    !Number.isInteger(pagination.page) ||
    !Number.isInteger(pagination.totalPages) ||
    !Number.isInteger(pagination.total)
  ) {
    throw new Error('Food order response was incomplete or could not be verified.');
  }

  const normalizedOrders = [];
  for (const order of orders) {
    const orderId = toIdString(order?._id);
    const orderBookingId = toIdString(order?.bookingId);
    const orderUserId = toIdString(order?.userId);
    if (!orderId || orderBookingId !== expectedBookingId) {
      throw new Error('A food order did not match the currently verified booking.');
    }
    if (orderUserId && orderUserId !== expectedUserId) {
      throw new Error('A food order did not match the signed-in booking owner.');
    }
    normalizedOrders.push(order);
  }

  return {
    orders: deduplicateJourneyFoodOrders([], normalizedOrders),
    pagination: {
      total: Math.max(0, pagination.total),
      page: Math.max(1, pagination.page),
      limit: Math.max(1, Number(pagination.limit) || JOURNEY_FOOD_ORDERS_PAGE_SIZE),
      totalPages: Math.max(1, pagination.totalPages),
    },
  };
};

export const deduplicateJourneyFoodOrders = (current = [], incoming = []) => {
  const byId = new Map();
  for (const order of [...current, ...incoming]) {
    const id = toIdString(order?._id);
    if (id) byId.set(id, order);
  }
  return Array.from(byId.values());
};

export const applyJourneyFoodOrderPage = (
  currentOrders = [],
  incomingOrders = [],
  { append = false } = {}
) =>
  append
    ? deduplicateJourneyFoodOrders(currentOrders, incomingOrders)
    : deduplicateJourneyFoodOrders([], incomingOrders);

export const isActiveJourneyFoodOrder = (order) =>
  ['pending', 'accepted', 'preparing', 'ready_for_pickup'].includes(order?.status);

export const getJourneyFoodOrdersForVerifiedTimeline = ({
  orders = [],
  isOwner = false,
  tripVerified = false,
  journeyActive = false,
  foodStale = true,
} = {}) =>
  isOwner && tripVerified && journeyActive && !foodStale && Array.isArray(orders)
    ? orders
    : [];

export const getJourneyFoodPaymentKind = (order) => {
  const meta = getFoodPaymentStatusMeta(order);
  if (meta.status === 'unpaid') {
    return order?.paymentMethod === 'pay_at_pickup' ? 'unpaid' : 'unknown';
  }
  if (meta.status === 'paid_at_pickup') return 'paid_at_pickup';
  if (meta.status === 'waived') return 'waived';
  if (meta.status === 'not_applicable') return 'not_applicable';
  return 'unknown';
};

const getPickupStopName = (order) =>
  normalizeText(order?.pickupStopSnapshot?.stopName) ||
  normalizeText(order?.foodStopId?.stopName);

const getPickupStopCity = (order) =>
  normalizeText(order?.pickupStopSnapshot?.city) ||
  normalizeText(order?.foodStopId?.city);

const getPickupStopLandmark = (order) =>
  normalizeText(order?.pickupStopSnapshot?.landmark) ||
  normalizeText(order?.foodStopId?.landmark);

const makeUnavailableMatch = (order, reason) => ({
  orderId: toIdString(order?._id),
  status: 'unmatched',
  reason,
  entry: null,
  estimatedPickupMs: null,
  estimatedPickupLabel: '',
});

export const associateJourneyFoodOrdersWithTimeline = ({
  orders = [],
  timeline = null,
  bookingTripId = '',
} = {}) => {
  const entries = Array.isArray(timeline?.entries)
    ? timeline.entries.filter((entry) => entry?.type === 'route_stop')
    : [];
  const associations = [];
  const markers = [];

  for (const order of Array.isArray(orders) ? orders : []) {
    const orderId = toIdString(order?._id);
    if (!orderId || !isActiveJourneyFoodOrder(order)) continue;

    if (!bookingTripId || toIdString(order?.tripId) !== toIdString(bookingTripId)) {
      associations.push(makeUnavailableMatch(order, 'The order trip does not match this journey.'));
      continue;
    }
    if (!timeline || timeline.orderingAmbiguous) {
      associations.push(makeUnavailableMatch(order, 'The route stop order cannot be verified.'));
      continue;
    }

    const stopName = getPickupStopName(order);
    const stopCity = getPickupStopCity(order);
    const stopLandmark = getPickupStopLandmark(order);
    if (!stopName) {
      associations.push(makeUnavailableMatch(order, 'The order does not include a pickup stop name.'));
      continue;
    }

    let candidates = entries.filter(
      (entry) => normalizeText(entry.stopName) === stopName
    );
    const stopOrder = Number(order?.foodStopId?.stopOrder);
    if (Number.isInteger(stopOrder) && stopOrder > 0) {
      candidates = candidates.filter((entry) => entry.order === stopOrder);
    }
    if (stopCity) {
      candidates = candidates.filter((entry) => normalizeText(entry.city) === stopCity);
    }
    if (stopLandmark) {
      candidates = candidates.filter(
        (entry) =>
          !normalizeText(entry.landmark) ||
          normalizeText(entry.landmark) === stopLandmark
      );
    }

    if (candidates.length !== 1) {
      associations.push(
        makeUnavailableMatch(
          order,
          candidates.length > 1
            ? 'The pickup stop matches more than one route stop.'
            : 'The pickup stop could not be matched to a route stop.'
        )
      );
      continue;
    }

    const entry = candidates[0];
    if (timeline.segment?.status !== 'verified') {
      associations.push({
        ...makeUnavailableMatch(
          order,
          'The passenger boarding-to-dropping segment could not be verified.'
        ),
        status: 'unverified_segment',
        entry,
      });
      continue;
    }
    if (!entry.inPassengerSegment) {
      associations.push({
        ...makeUnavailableMatch(
          order,
          'The pickup stop is outside the verified passenger boarding-to-dropping segment.'
        ),
        status: 'outside_segment',
        entry,
      });
      continue;
    }

    const hasReliableEstimate =
      entry.estimateStatus === 'estimated' &&
      Number.isFinite(entry.estimatedMs);
    const association = {
      orderId,
      status: 'matched',
      reason: '',
      entry,
      estimatedPickupMs: hasReliableEstimate ? entry.estimatedMs : null,
      estimatedPickupLabel: hasReliableEstimate ? entry.estimatedLabel || '' : '',
    };
    associations.push(association);
    markers.push({
      orderId,
      stopName: entry.stopName,
      stopOrder: entry.order,
      status: order.status,
      orderCode: order.orderCode || '',
    });
  }

  return { associations, markers };
};

export const getJourneyPickupTimeLabel = (association) =>
  Number.isFinite(association?.estimatedPickupMs)
    ? association.estimatedPickupLabel ||
      new Date(association.estimatedPickupMs).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : 'Pickup time estimate unavailable.';
