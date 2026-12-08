import { getJourneyFoodPaymentKind, isActiveJourneyFoodOrder } from './journeyFoodHelpers.js';

const MAX_GUIDANCE_ITEMS = 6;
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const PICKUP_REMINDER_WINDOW_MS = 30 * 60 * 1000;

const guidanceItem = (id, priority, title, message, href = '') => ({
  id,
  priority,
  title,
  message,
  ...(href ? { href } : {}),
});

export const deriveJourneyGuidance = ({
  booking = null,
  trip = null,
  journeyStatus = null,
  ownershipVerified = false,
  nowMs = Date.now(),
  bookingFresh = true,
  tripFresh = true,
  foodOrders = [],
  foodFresh = false,
  checklist = null,
  timeline = null,
  pickupAssociations = [],
} = {}) => {
  const result = [];
  const bookingCancelled =
    booking?.bookingStatus === 'cancelled' || booking?.cancellation?.isCancelled;
  const tripCancelled = trip?.status === 'cancelled';
  const journeyCancelled =
    bookingCancelled || tripCancelled || journeyStatus?.key === 'booking_cancelled' ||
    journeyStatus?.key === 'trip_cancelled';

  if (journeyCancelled) {
    result.push(
      guidanceItem(
        'journey-cancelled',
        'critical',
        'Journey cancelled',
        'Review your booking and any recorded refund information. Cancellation alone does not confirm that a refund has been issued.',
        booking?._id ? `/booking/confirmation/${booking._id}` : ''
      )
    );
    return result;
  }

  if (
    journeyStatus?.key === 'booking_not_eligible' ||
    journeyStatus?.key === 'booking_failed' ||
    journeyStatus?.key === 'payment_pending' ||
    booking?.bookingStatus !== 'confirmed' ||
    booking?.paymentStatus !== 'paid'
  ) {
    result.push(
      guidanceItem(
        'journey-not-confirmed',
        'high',
        'Journey is not confirmed for active travel',
        'Review the booking and its current payment status. This companion does not retry payments.',
        booking?._id ? `/booking/confirmation/${booking._id}` : ''
      )
    );
    return result;
  }

  if (journeyStatus?.key === 'trip_completed') {
    result.push(
      guidanceItem(
        'journey-completed',
        'low',
        'Trip recorded as completed',
        'The trip schedule records completion. This does not independently confirm passenger arrival.'
      )
    );
    return result;
  }

  if (journeyStatus?.key === 'status_unavailable') {
    result.push(
      guidanceItem(
        'journey-status-unavailable',
        'high',
        'Journey schedule could not be verified',
        'Refresh the journey before relying on its schedule or operational status.'
      )
    );
    return result;
  }

  if (!bookingFresh || !tripFresh) {
    result.push(
      guidanceItem(
        'journey-data-stale',
        'high',
        'Journey information may be outdated',
        'Refresh the journey before relying on its schedule or status.'
      )
    );
  }

  const isActive = Boolean(journeyStatus?.isActiveJourney) && bookingFresh && tripFresh;
  const foodIsUsable =
    ownershipVerified &&
    foodFresh &&
    isActive &&
    Array.isArray(foodOrders);

  if (ownershipVerified && !foodFresh && isActive && foodOrders.length > 0) {
    result.push(
      guidanceItem(
        'food-data-stale',
        'medium',
        'Food order status may be outdated',
        'Refresh your food orders before relying on a pickup or payment reminder.'
      )
    );
  }

  if (foodIsUsable) {
    const activeOrders = foodOrders.filter(isActiveJourneyFoodOrder);
    const readyOrder = activeOrders.find((order) => order.status === 'ready_for_pickup');
    if (readyOrder) {
      result.push(
        guidanceItem(
          `food-ready-${readyOrder._id}`,
          'high',
          'Food order marked ready for pickup',
          'Review the latest order details and pickup instructions. This does not indicate that the bus has reached the stop.',
          `/food-orders/${readyOrder._id}`
        )
      );
    }

    for (const association of pickupAssociations) {
      if (!Number.isFinite(association?.estimatedPickupMs)) continue;
      const order = activeOrders.find(
        (candidate) => String(candidate._id) === String(association.orderId)
      );
      if (!order || order.status === 'ready_for_pickup') continue;
      const deltaMs = association.estimatedPickupMs - nowMs;
      if (deltaMs >= 0 && deltaMs <= PICKUP_REMINDER_WINDOW_MS) {
        result.push(
          guidanceItem(
            `food-pickup-approaching-${association.orderId}`,
            'medium',
            'Estimated food pickup time is approaching',
            'This estimate is based on the scheduled journey; it does not guarantee food readiness.',
            `/food-orders/${association.orderId}`
          )
        );
      } else if (deltaMs < 0) {
        result.push(
          guidanceItem(
            `food-pickup-elapsed-${association.orderId}`,
            'medium',
            'Estimated pickup time has passed',
            'Review the current order status and pickup instructions. The order has not been marked missed or picked up.',
            `/food-orders/${association.orderId}`
          )
        );
      }
    }

    const unpaidOrder = activeOrders.find(
      (order) => getJourneyFoodPaymentKind(order) === 'unpaid'
    );
    if (unpaidOrder) {
      const amount =
        typeof unpaidOrder.totalAmount === 'number' &&
        Number.isFinite(unpaidOrder.totalAmount)
          ? ` Authoritative order total: ₹${unpaidOrder.totalAmount}.`
          : '';
      result.push(
        guidanceItem(
          `food-payment-${unpaidOrder._id}`,
          'medium',
          'Food payment is due at pickup',
          `The order is recorded as unpaid at pickup.${amount}`,
          `/food-orders/${unpaidOrder._id}`
        )
      );
    }
  }

  if (isActive && journeyStatus?.countdownMs !== null && journeyStatus?.countdownMs <= TWO_HOURS_MS) {
    result.push(
      guidanceItem(
        'scheduled-departure-approaching',
        'medium',
        'Scheduled route departure is approaching',
        'This is the route-origin departure time. Check your own boarding point and ticket time; do not travel to the route origin unless that is your boarding stop.'
      )
    );
  }

  if (
    journeyStatus?.scheduledWindowElapsedNotice &&
    journeyStatus?.key !== 'trip_completed'
  ) {
    result.push(
      guidanceItem(
        'scheduled-arrival-elapsed',
        'low',
        'Scheduled journey window has elapsed',
        'The scheduled arrival time has passed; actual arrival or passenger completion is not independently verified.'
      )
    );
  }

  if (isActive && (!booking?.boardingPoint?.pointName || !booking?.droppingPoint?.pointName)) {
    result.push(
      guidanceItem(
        'journey-points-incomplete',
        'medium',
        'Review your ticket points',
        'Boarding or dropping details are unavailable here. Review your ticket for the verified passenger points.',
        booking?._id ? `/booking/confirmation/${booking._id}` : ''
      )
    );
  }

  if (
    isActive &&
    ownershipVerified &&
    checklist &&
    checklist.total > checklist.completed
  ) {
    result.push(
      guidanceItem(
        'preparation-checklist-incomplete',
        'low',
        'Preparation checklist has unfinished items',
        `Review the remaining checklist items if they apply to you (${checklist.completed} of ${checklist.total} complete).`
      )
    );
  }

  if (timeline?.segment?.status === 'invalid_order') {
    result.push(
      guidanceItem(
        'route-segment-unverified',
        'low',
        'Passenger route segment could not be verified',
        'Review the boarding and dropping details shown in your ticket.'
      )
    );
  }

  const ids = new Set();
  return result
    .filter((item) => {
      if (ids.has(item.id)) return false;
      ids.add(item.id);
      return true;
    })
    .sort((a, b) => {
      const order = { critical: 0, high: 1, medium: 2, low: 3 };
      return order[a.priority] - order[b.priority];
    })
    .slice(0, MAX_GUIDANCE_ITEMS);
};
