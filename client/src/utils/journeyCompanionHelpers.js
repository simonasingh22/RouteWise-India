import {
  extractIntermediateStopsWithCoords,
  isValidCoordinatePair,
  normalizeMapPoint,
} from './mapGeometry.js';

const IST_TIME_ZONE = 'Asia/Kolkata';
const IST_OFFSET_MINUTES = 330; // UTC+05:30
const IST_OFFSET_MS = IST_OFFSET_MINUTES * 60 * 1000;

const CALENDAR_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_UTC_MIDNIGHT_REGEX = /^(\d{4})-(\d{2})-(\d{2})T00:00:00(?:\.000)?Z$/;
const CLOCK_HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const JOURNEY_STATUS_KEYS = Object.freeze([
  'status_unavailable',
  'booking_cancelled',
  'trip_cancelled',
  'booking_failed',
  'payment_pending',
  'booking_not_eligible',
  'trip_completed',
  'trip_in_transit',
  'boarding_approaching',
  'scheduled_departure_passed',
  'upcoming',
]);

export const ELIGIBLE_ACTIVE_TRIP_STATUSES = Object.freeze([
  'scheduled',
  'boarding',
  'in-transit',
]);

export const BOARDING_APPROACHING_WINDOW_MS = 2 * 60 * 60 * 1000;

export const toIdString = (value) => {
  if (!value) return '';
  if (typeof value === 'object' && value._id !== undefined) return String(value._id);
  return String(value);
};

export const buildJourneyScopeKey = ({
  bookingId,
  userId,
  role,
  operatorCompanyId,
} = {}) =>
  [
    `booking:${toIdString(bookingId) || 'none'}`,
    `user:${toIdString(userId) || 'anon'}`,
    `role:${typeof role === 'string' && role.trim() ? role.trim() : 'anon'}`,
    `op:${toIdString(operatorCompanyId) || 'none'}`,
  ].join('|');

export const isJourneyTripVerified = (state = {}) => {
  const bookingTripId = toIdString(state.booking?.tripId);
  const verifiedTripId = toIdString(state.trip?._id);
  return Boolean(
    state.tripVerified === true &&
      bookingTripId &&
      verifiedTripId === bookingTripId &&
      !state.loadingTrip &&
      !state.loadingBooking &&
      !state.refreshing &&
      !state.tripError &&
      !state.refreshWarning
  );
};

/**
 * Distinguish booking owner from authorized non-owner readers (Admin / owning Operator)
 * and fail closed on unverifiable ownership.
 */
export const classifyJourneyOwnership = (booking, user) => {
  const userId = toIdString(user?._id);
  const role = typeof user?.role === 'string' ? user.role.trim() : '';

  if (!booking || typeof booking !== 'object' || !userId) {
    return {
      kind: 'unknown',
      isOwner: false,
      isPrivilegedViewer: false,
      canAccessPassengerFood: false,
      canPersistChecklist: false,
      label: 'Ownership unverified',
    };
  }

  const bookingOwnerId = toIdString(booking.userId);
  if (bookingOwnerId && bookingOwnerId === userId) {
    return {
      kind: 'owner',
      isOwner: true,
      isPrivilegedViewer: false,
      canAccessPassengerFood: true,
      canPersistChecklist: true,
      label: 'Booking Owner',
    };
  }

  if (role === 'admin' || role === 'operator') {
    return {
      kind: 'authorized_non_owner',
      isOwner: false,
      isPrivilegedViewer: true,
      canAccessPassengerFood: false,
      canPersistChecklist: false,
      label: role === 'admin' ? 'Admin Read-Only View' : 'Operator Read-Only View',
    };
  }

  return {
    kind: 'unknown',
    isOwner: false,
    isPrivilegedViewer: false,
    canAccessPassengerFood: false,
    canPersistChecklist: false,
    label: 'Ownership unverified',
  };
};

/**
 * Strictly parse a calendar date (`YYYY-MM-DD`, UTC-midnight ISO string, or Date)
 * without permitting JavaScript date rollover.
 */
export const parseIndianCalendarDate = (value) => {
  if (!value) return null;

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const isUtcMidnight =
      value.getUTCHours() === 0 &&
      value.getUTCMinutes() === 0 &&
      value.getUTCSeconds() === 0 &&
      value.getUTCMilliseconds() === 0;
    if (isUtcMidnight) {
      return {
        year: value.getUTCFullYear(),
        month: value.getUTCMonth() + 1,
        day: value.getUTCDate(),
      };
    }
    const istDate = new Date(value.getTime() + IST_OFFSET_MS);
    return {
      year: istDate.getUTCFullYear(),
      month: istDate.getUTCMonth() + 1,
      day: istDate.getUTCDate(),
    };
  }

  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const match =
    CALENDAR_DATE_REGEX.exec(trimmed) || ISO_UTC_MIDNIGHT_REGEX.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
};

export const parseIndianClockTime = (value) => {
  if (typeof value !== 'string') return null;
  const match = CLOCK_HHMM_REGEX.exec(value.trim());
  if (!match) return null;
  return {
    hours: Number(match[1]),
    minutes: Number(match[2]),
  };
};

/**
 * Interpret scheduled date + HH:mm explicitly as Asia/Kolkata (IST, UTC+05:30),
 * independent of the user's browser timezone.
 */
export const parseIndianScheduledDateTime = (calendarDate, clockTime) => {
  const dateParts = parseIndianCalendarDate(calendarDate);
  const timeParts = parseIndianClockTime(clockTime);
  if (!dateParts || !timeParts) return null;

  const utcWallMs = Date.UTC(
    dateParts.year,
    dateParts.month - 1,
    dateParts.day,
    timeParts.hours,
    timeParts.minutes,
    0,
    0
  );
  return utcWallMs - IST_OFFSET_MS;
};

export const formatIndianDateLabel = (calendarDate) => {
  const parts = parseIndianCalendarDate(calendarDate);
  if (!parts) return '';
  const noonUtc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12, 0, 0));
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TIME_ZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(noonUtc);
};

export const formatIndianDateTimeLabel = (timestampMs) => {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) return '';
  const formatted = new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TIME_ZONE,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(timestampMs));
  return `${formatted.replace(/\b(am|pm)\b/gi, (meridiem) => meridiem.toUpperCase())} IST`;
};

export const computeScheduledDurationMinutes = (departureMs, arrivalMs) => {
  if (
    typeof departureMs !== 'number' ||
    !Number.isFinite(departureMs) ||
    typeof arrivalMs !== 'number' ||
    !Number.isFinite(arrivalMs)
  ) {
    return { valid: false, minutes: null, formatted: '', invalidReason: 'Missing timestamps' };
  }
  const diffMinutes = Math.round((arrivalMs - departureMs) / 60000);
  if (diffMinutes <= 0) {
    return {
      valid: false,
      minutes: null,
      formatted: '',
      invalidReason: 'Arrival must be after departure',
    };
  }
  const hours = Math.floor(diffMinutes / 60);
  const mins = diffMinutes % 60;
  const formatted = hours > 0 ? `${hours}h ${mins > 0 ? `${mins}m` : ''}`.trim() : `${mins}m`;
  return { valid: true, minutes: diffMinutes, formatted, invalidReason: '' };
};

export const formatCountdownDuration = (remainingMs) => {
  if (typeof remainingMs !== 'number' || !Number.isFinite(remainingMs) || remainingMs <= 0) {
    return '';
  }
  const totalMinutes = Math.floor(remainingMs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) {
    return `${days}d ${hours}h ${minutes}m`;
  }
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${Math.max(1, minutes)}m`;
};

/**
 * Compose booking + optional supplemental trip details while enforcing identity consistency
 * and never letting mismatched or stale trip details override booking authority.
 */
export const composeJourneyRecord = ({ booking, trip = null, expectedBookingId = '' } = {}) => {
  if (!booking || typeof booking !== 'object') {
    return {
      valid: false,
      booking: null,
      trip: null,
      route: null,
      bus: null,
      operator: null,
      tripMismatch: false,
      routeMismatch: false,
    };
  }

  const bookingId = toIdString(booking._id);
  if (expectedBookingId && bookingId !== toIdString(expectedBookingId)) {
    return {
      valid: false,
      booking: null,
      trip: null,
      route: null,
      bus: null,
      operator: null,
      tripMismatch: true,
      routeMismatch: false,
    };
  }

  const embeddedTrip =
    booking.tripId && typeof booking.tripId === 'object' ? booking.tripId : null;
  const expectedTripId = toIdString(booking.tripId);
  const bookingRouteId = toIdString(booking.routeId);

  let acceptedSupplementalTrip = null;
  let tripMismatch = false;
  let routeMismatch = false;

  if (trip && typeof trip === 'object') {
    const candidateTripId = toIdString(trip._id);
    const candidateRouteId = toIdString(trip.routeId);

    if (!expectedTripId || candidateTripId !== expectedTripId) {
      tripMismatch = true;
    } else if (bookingRouteId && candidateRouteId && bookingRouteId !== candidateRouteId) {
      routeMismatch = true;
    } else {
      acceptedSupplementalTrip = trip;
    }
  }

  const effectiveTrip = acceptedSupplementalTrip
    ? { ...(embeddedTrip || {}), ...acceptedSupplementalTrip }
    : embeddedTrip;

  const embeddedRoute =
    booking.routeId && typeof booking.routeId === 'object' ? booking.routeId : null;
  const supplementalRoute =
    acceptedSupplementalTrip?.routeId && typeof acceptedSupplementalTrip.routeId === 'object'
      ? acceptedSupplementalTrip.routeId
      : null;

  const effectiveRoute = supplementalRoute
    ? { ...(embeddedRoute || {}), ...supplementalRoute }
    : embeddedRoute;

  const effectiveBus =
    (booking.busId && typeof booking.busId === 'object' && booking.busId) ||
    (acceptedSupplementalTrip?.busId &&
      typeof acceptedSupplementalTrip.busId === 'object' &&
      acceptedSupplementalTrip.busId) ||
    null;

  const effectiveOperator =
    (booking.operatorId && typeof booking.operatorId === 'object' && booking.operatorId) ||
    (acceptedSupplementalTrip?.operatorId &&
      typeof acceptedSupplementalTrip.operatorId === 'object' &&
      acceptedSupplementalTrip.operatorId) ||
    null;

  return {
    valid: true,
    booking,
    trip: effectiveTrip,
    route: effectiveRoute,
    bus: effectiveBus,
    operator: effectiveOperator,
    tripMismatch,
    routeMismatch,
  };
};

/**
 * Pure deterministic journey status derivation with strict precedence.
 * Never infers physical departure or arrival from elapsed scheduled time.
 */
export const deriveJourneyStatus = ({
  booking,
  trip = null,
  tripVerified = true,
  nowMs = Date.now(),
} = {}) => {
  if (!booking || typeof booking !== 'object') {
    return {
      key: 'status_unavailable',
      label: 'Status Unavailable',
      badgeClass: 'badge-gray',
      description: 'Booking details are unavailable.',
      isActiveJourney: false,
      isHistorical: false,
      isCancelled: false,
      isIneligible: true,
      hasConflict: false,
      departureMs: null,
      arrivalMs: null,
      duration: { valid: false, minutes: null, formatted: '' },
      countdownMs: null,
      countdownLabel: '',
      isRouteDepartureCountdown: false,
    };
  }

  const bookingStatus = typeof booking.bookingStatus === 'string' ? booking.bookingStatus.trim() : '';
  const paymentStatus = typeof booking.paymentStatus === 'string' ? booking.paymentStatus.trim() : '';
  const embeddedTrip =
    booking.tripId && typeof booking.tripId === 'object' ? booking.tripId : null;
  const tripObj = tripVerified
    ? trip && typeof trip === 'object'
      ? trip
      : embeddedTrip
    : embeddedTrip;
  const tripStatus = typeof tripObj?.status === 'string' ? tripObj.status.trim() : '';

  const departureMs = parseIndianScheduledDateTime(tripObj?.departureDate, tripObj?.departureTime);
  const arrivalMs = parseIndianScheduledDateTime(tripObj?.arrivalDate, tripObj?.arrivalTime);
  const duration = computeScheduledDurationMinutes(departureMs, arrivalMs);

  const isBookingCancelled = Boolean(
    booking.cancellation?.isCancelled || bookingStatus === 'cancelled'
  );
  const isTripCancelled = tripStatus === 'cancelled';
  const hasConflict = Boolean(
    !isBookingCancelled && isTripCancelled && bookingStatus === 'confirmed'
  );

  const baseMeta = {
    departureMs,
    arrivalMs,
    duration,
    countdownMs: null,
    countdownLabel: '',
    isRouteDepartureCountdown: false,
    hasConflict,
  };

  if (isBookingCancelled) {
    return {
      ...baseMeta,
      key: 'booking_cancelled',
      label: 'Booking Cancelled',
      badgeClass: 'badge-red',
      description:
        'This bus reservation has been cancelled. Active journey actions are disabled.',
      isActiveJourney: false,
      isHistorical: true,
      isCancelled: true,
      isIneligible: true,
    };
  }

  if (isTripCancelled) {
    return {
      ...baseMeta,
      key: 'trip_cancelled',
      label: 'Trip Cancelled',
      badgeClass: 'badge-red',
      description:
        'The scheduled bus trip was cancelled. Active journey guidance is suppressed.',
      isActiveJourney: false,
      isHistorical: true,
      isCancelled: true,
      isIneligible: true,
    };
  }

  if (bookingStatus === 'failed' || paymentStatus === 'failed') {
    return {
      ...baseMeta,
      key: 'booking_failed',
      label: 'Booking Failed',
      badgeClass: 'badge-red',
      description:
        'This booking was not confirmed. Active journey access is unavailable.',
      isActiveJourney: false,
      isHistorical: true,
      isCancelled: false,
      isIneligible: true,
    };
  }

  if (bookingStatus === 'pending' || paymentStatus === 'pending') {
    return {
      ...baseMeta,
      key: 'payment_pending',
      label: 'Payment Pending',
      badgeClass: 'badge-gold',
      description:
        'Payment and confirmation are still pending for this reservation.',
      isActiveJourney: false,
      isHistorical: false,
      isCancelled: false,
      isIneligible: true,
    };
  }

  if (bookingStatus !== 'confirmed' || paymentStatus !== 'paid') {
    return {
      ...baseMeta,
      key: 'booking_not_eligible',
      label: 'Not Eligible for Active Journey',
      badgeClass: 'badge-gray',
      description:
        'Only confirmed and paid bookings have an active journey schedule.',
      isActiveJourney: false,
      isHistorical: true,
      isCancelled: false,
      isIneligible: true,
    };
  }

  if (tripStatus === 'completed') {
    return {
      ...baseMeta,
      key: 'trip_completed',
      label: 'Trip Completed',
      badgeClass: 'badge-emerald',
      description:
        'This trip is marked completed in the schedule.',
      isActiveJourney: false,
      isHistorical: true,
      isCancelled: false,
      isIneligible: false,
    };
  }

  const isRecognizedActiveTrip = ELIGIBLE_ACTIVE_TRIP_STATUSES.includes(tripStatus);
  const scheduleValid =
    departureMs !== null && (arrivalMs === null || duration.valid);

  if (!tripObj || !tripVerified || !isRecognizedActiveTrip || !scheduleValid) {
    return {
      ...baseMeta,
      key: 'status_unavailable',
      label: 'Status Unavailable',
      badgeClass: 'badge-gray',
      description:
        'Trip schedule or operational status could not be verified. Refresh to check again.',
      isActiveJourney: false,
      isHistorical: false,
      isCancelled: false,
      isIneligible: true,
      scheduledArrivalPassed: false,
      scheduledWindowElapsedNotice: '',
    };
  }

  const scheduledArrivalPassed = Boolean(arrivalMs !== null && nowMs >= arrivalMs);
  const scheduledWindowElapsedNotice = scheduledArrivalPassed
    ? `Scheduled arrival time has elapsed, while the trip status remains "${tripStatus}". Operational completion and passenger arrival are not independently verified.`
    : '';

  if (tripStatus === 'in-transit') {
    return {
      ...baseMeta,
      key: 'trip_in_transit',
      label: 'Trip Marked In Transit',
      badgeClass: 'badge-green',
      description:
        'The trip status is marked in transit. Live GPS bus position is not tracked.',
      isActiveJourney: true,
      isHistorical: false,
      isCancelled: false,
      isIneligible: false,
      scheduledArrivalPassed,
      scheduledWindowElapsedNotice,
    };
  }

  if (nowMs >= departureMs) {
    return {
      ...baseMeta,
      key: 'scheduled_departure_passed',
      label: 'Scheduled Departure Passed',
      badgeClass: 'badge-gold',
      description:
        'The scheduled origin departure time has passed. Live bus departure and arrival are not tracked.',
      isActiveJourney: true,
      isHistorical: false,
      isCancelled: false,
      isIneligible: false,
      scheduledArrivalPassed,
      scheduledWindowElapsedNotice,
    };
  }

  const remainingMs = Math.max(0, departureMs - nowMs);
  const countdownLabel = formatCountdownDuration(remainingMs);
  const isRouteDepartureCountdown = true;

  if (tripStatus === 'boarding' || remainingMs <= BOARDING_APPROACHING_WINDOW_MS) {
    return {
      ...baseMeta,
      key: 'boarding_approaching',
      label: tripStatus === 'boarding' ? 'Boarding Open' : 'Boarding Window Approaching',
      badgeClass: 'badge-gold',
      description:
        'Scheduled origin departure is approaching. Review your boarding point time carefully.',
      isActiveJourney: true,
      isHistorical: false,
      isCancelled: false,
      isIneligible: false,
      countdownMs: remainingMs,
      countdownLabel,
      isRouteDepartureCountdown,
      scheduledArrivalPassed,
      scheduledWindowElapsedNotice,
    };
  }

  return {
    ...baseMeta,
    key: 'upcoming',
    label: 'Upcoming Journey',
    badgeClass: 'badge-green',
    description: 'Your confirmed bus reservation is scheduled.',
    isActiveJourney: true,
    isHistorical: false,
    isCancelled: false,
    isIneligible: false,
    countdownMs: remainingMs,
    countdownLabel,
    isRouteDepartureCountdown,
    scheduledArrivalPassed,
    scheduledWindowElapsedNotice,
  };
};

export const formatBoardingDroppingPointSummary = (point) => {
  if (!point || typeof point !== 'object') {
    return {
      pointName: 'Point unavailable',
      landmark: '',
      clockTime: '',
      timeNote: 'Scheduled clock time unavailable',
    };
  }

  const pointName =
    typeof point.pointName === 'string' && point.pointName.trim()
      ? point.pointName.trim()
      : 'Point unavailable';
  const landmark = typeof point.landmark === 'string' ? point.landmark.trim() : '';
  const parsedTime = parseIndianClockTime(point.time);
  const clockTime = parsedTime ? point.time.trim() : '';

  return {
    pointName,
    landmark,
    clockTime,
    timeNote: clockTime
      ? `${clockTime} IST (Scheduled clock time)`
      : 'Scheduled clock time unavailable',
  };
};

export const getSafeRefundPresentation = (booking) => {
  const cancellation = booking?.cancellation;
  const reconciliation = booking?.reconciliation;

  const isCancelled = Boolean(
    cancellation?.isCancelled || booking?.bookingStatus === 'cancelled'
  );
  const reason =
    typeof cancellation?.cancellationReason === 'string'
      ? cancellation.cancellationReason.trim()
      : '';
  const refundStatus =
    typeof cancellation?.refundStatus === 'string' ? cancellation.refundStatus.trim() : 'none';
  const refundAmount = Number(cancellation?.refundAmount);
  const cancellationCharge = Number(cancellation?.cancellationCharge);
  const reconStatus =
    typeof reconciliation?.status === 'string' ? reconciliation.status.trim() : 'none';

  let refundLabel = 'No refund applicable';
  if (refundStatus === 'processed') {
    refundLabel = 'Simulated refund recorded';
  } else if (refundStatus === 'pending') {
    refundLabel = 'Refund pending processing';
  } else if (refundStatus === 'failed') {
    refundLabel = 'Refund processing failed';
  }

  let reconciliationLabel = '';
  if (reconStatus === 'manual_refund_pending') {
    reconciliationLabel = 'Manual refund review pending';
  } else if (reconStatus === 'refund_required') {
    reconciliationLabel = 'Refund reconciliation required';
  } else if (reconStatus === 'simulated_refunded') {
    reconciliationLabel = 'Simulated reconciliation refund recorded';
  } else if (reconStatus === 'resolved') {
    reconciliationLabel = 'Reconciliation resolved';
  }

  return {
    isCancelled,
    reason,
    cancelledAt: cancellation?.cancelledAt || null,
    refundStatus,
    refundLabel,
    refundAmount: Number.isFinite(refundAmount) && refundAmount >= 0 ? refundAmount : 0,
    cancellationCharge:
      Number.isFinite(cancellationCharge) && cancellationCharge >= 0 ? cancellationCharge : 0,
    reconciliationStatus: reconStatus,
    reconciliationLabel,
  };
};

const normalizeLabel = (value) =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

const toFiniteNonNegativeOffset = (value) => {
  if (
    value === null ||
    value === undefined ||
    value === '' ||
    typeof value === 'boolean'
  ) {
    return null;
  }
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
};

const getIndianClockHHMM = (timestampMs) => {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) return '';
  const istMs = timestampMs + IST_OFFSET_MS;
  const d = new Date(istMs);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

/**
 * Normalize route.stops without mutating input. Preserves duplicate names/orders
 * and flags ordering ambiguity explicitly.
 */
export const normalizeRouteStops = (stops = []) => {
  if (!Array.isArray(stops) || stops.length === 0) {
    return {
      stops: [],
      hasMissingOrder: false,
      hasDuplicateOrders: false,
      hasDuplicateNames: false,
      orderingAmbiguous: false,
    };
  }

  let hasMissingOrder = false;
  const seenOrders = new Map();
  const seenNames = new Map();

  const normalized = stops
    .filter((stop) => stop && typeof stop === 'object')
    .map((stop, originalIndex) => {
      const rawOrder = stop.order;
      const numOrder =
        rawOrder !== null &&
        rawOrder !== undefined &&
        rawOrder !== '' &&
        typeof rawOrder !== 'boolean'
          ? Number(rawOrder)
          : NaN;
      const validOrder =
        Number.isInteger(numOrder) && numOrder >= 1 ? numOrder : null;
      if (validOrder === null) {
        hasMissingOrder = true;
      } else {
        seenOrders.set(validOrder, (seenOrders.get(validOrder) || 0) + 1);
      }

      const stopName =
        typeof stop.stopName === 'string' ? stop.stopName.trim() : '';
      const normName = normalizeLabel(stopName);
      if (normName) {
        seenNames.set(normName, (seenNames.get(normName) || 0) + 1);
      }

      const rawDistance = stop.distanceFromSourceKm;
      const distanceNum =
        rawDistance !== null &&
        rawDistance !== undefined &&
        rawDistance !== '' &&
        typeof rawDistance !== 'boolean'
          ? Number(rawDistance)
          : NaN;
      const distanceFromSourceKm =
        Number.isFinite(distanceNum) && distanceNum >= 0 ? distanceNum : null;

      return {
        originalIndex,
        rawStop: stop,
        stopName: stopName || 'Unnamed Stop',
        normalizedName: normName,
        city: typeof stop.city === 'string' ? stop.city.trim() : '',
        landmark: typeof stop.landmark === 'string' ? stop.landmark.trim() : '',
        normalizedLandmark: normalizeLabel(stop.landmark),
        stopType: typeof stop.stopType === 'string' ? stop.stopType.trim() : 'both',
        order: validOrder,
        distanceFromSourceKm,
        rawOffset: toFiniteNonNegativeOffset(stop.durationOffsetMinutes),
      };
    });

  const sorted = [...normalized].sort((a, b) => {
    if (a.order !== null && b.order !== null) {
      if (a.order !== b.order) return a.order - b.order;
      return a.originalIndex - b.originalIndex;
    }
    if (a.order !== null) return -1;
    if (b.order !== null) return 1;
    return a.originalIndex - b.originalIndex;
  });

  const hasDuplicateOrders = Array.from(seenOrders.values()).some((c) => c > 1);
  const hasDuplicateNames = Array.from(seenNames.values()).some((c) => c > 1);

  return {
    stops: sorted,
    hasMissingOrder,
    hasDuplicateOrders,
    hasDuplicateNames,
    orderingAmbiguous: hasMissingOrder || hasDuplicateOrders,
  };
};

/**
 * Conservatively match a booking boarding or dropping point snapshot against normalized route stops.
 * Never guesses on ambiguous multiple matches unless landmark uniquely disambiguates.
 */
export const matchPointToRouteStops = (point, normalizedStops = []) => {
  if (!point || typeof point !== 'object' || !Array.isArray(normalizedStops)) {
    return {
      status: 'unavailable',
      matchedStop: null,
      candidateCount: 0,
      reason: 'Point details are unavailable.',
    };
  }

  const targetName = normalizeLabel(point.pointName);
  if (!targetName || normalizedStops.length === 0) {
    return {
      status: normalizedStops.length === 0 ? 'unavailable' : 'unmatched',
      matchedStop: null,
      candidateCount: 0,
      reason:
        normalizedStops.length === 0
          ? 'Route stop list is unavailable for matching.'
          : 'Point name is missing.',
    };
  }

  const exactNameMatches = normalizedStops.filter(
    (s) => s.normalizedName === targetName
  );

  if (exactNameMatches.length === 0) {
    return {
      status: 'unmatched',
      matchedStop: null,
      candidateCount: 0,
      reason: 'Booking point did not match any stop name on this route.',
    };
  }

  if (exactNameMatches.length === 1) {
    return {
      status: 'matched',
      matchedStop: exactNameMatches[0],
      candidateCount: 1,
      reason: '',
    };
  }

  const targetLandmark = normalizeLabel(point.landmark);
  if (targetLandmark) {
    const landmarkMatches = exactNameMatches.filter(
      (s) => s.normalizedLandmark && s.normalizedLandmark === targetLandmark
    );
    if (landmarkMatches.length === 1) {
      return {
        status: 'matched',
        matchedStop: landmarkMatches[0],
        candidateCount: 1,
        reason: '',
      };
    }
  }

  return {
    status: 'ambiguous',
    matchedStop: null,
    candidateCount: exactNameMatches.length,
    reason: `Multiple route stops share the name "${point.pointName}".`,
  };
};

export const derivePassengerSegment = (boardingMatch, droppingMatch, stopsMeta) => {
  if (
    boardingMatch?.status !== 'matched' ||
    droppingMatch?.status !== 'matched' ||
    stopsMeta?.orderingAmbiguous
  ) {
    return {
      status: 'unavailable',
      boardingOrder: null,
      droppingOrder: null,
      stopCountInSegment: null,
      isPartialRoute: false,
      reason: stopsMeta?.orderingAmbiguous
        ? 'Route stop ordering is ambiguous; segment cannot be verified.'
        : 'Boarding and dropping points could not both be uniquely matched to route stops.',
    };
  }

  const bStop = boardingMatch.matchedStop;
  const dStop = droppingMatch.matchedStop;
  if (bStop.order === null || dStop.order === null || dStop.order <= bStop.order) {
    return {
      status: 'invalid_order',
      boardingOrder: bStop.order,
      droppingOrder: dStop.order,
      stopCountInSegment: null,
      isPartialRoute: false,
      reason: 'Dropping stop does not follow boarding stop in route order.',
    };
  }

  const allStops = Array.isArray(stopsMeta?.stops) ? stopsMeta.stops : [];
  const orders = allStops.map((s) => s.order).filter((o) => o !== null);
  const minOrder = orders.length > 0 ? Math.min(...orders) : bStop.order;
  const maxOrder = orders.length > 0 ? Math.max(...orders) : dStop.order;
  const segmentStops = allStops.filter(
    (s) => s.order !== null && s.order >= bStop.order && s.order <= dStop.order
  );

  return {
    status: 'verified',
    boardingOrder: bStop.order,
    droppingOrder: dStop.order,
    boardingStop: bStop,
    droppingStop: dStop,
    stopCountInSegment: segmentStops.length,
    isPartialRoute: bStop.order > minOrder || dStop.order < maxOrder,
    reason: '',
  };
};

/**
 * Pure deterministic timeline builder integrating scheduled anchors, normalized route stops,
 * boarding/dropping match badges, and future optional food stop markers.
 */
export const buildJourneyTimeline = ({
  booking,
  trip = null,
  route = null,
  journeyStatus = null,
  foodStopMarkers = [],
} = {}) => {
  const statusInfo = journeyStatus || deriveJourneyStatus({ booking, trip });
  const departureMs = statusInfo.departureMs;
  const arrivalMs = statusInfo.arrivalMs;
  const totalDurationMinutes = statusInfo.duration?.valid
    ? statusInfo.duration.minutes
    : null;

  const stopsMeta = normalizeRouteStops(route?.stops || []);
  const boardingMatch = matchPointToRouteStops(
    booking?.boardingPoint,
    stopsMeta.stops
  );
  const droppingMatch = matchPointToRouteStops(
    booking?.droppingPoint,
    stopsMeta.stops
  );
  const segment = derivePassengerSegment(boardingMatch, droppingMatch, stopsMeta);

  const boardingMatchedIndex = boardingMatch.matchedStop
    ? boardingMatch.matchedStop.originalIndex
    : null;
  const droppingMatchedIndex = droppingMatch.matchedStop
    ? droppingMatch.matchedStop.originalIndex
    : null;

  const foodMarkersByStopOrder = new Map();
  for (const marker of Array.isArray(foodStopMarkers) ? foodStopMarkers : []) {
    const stopOrder = Number(marker?.stopOrder);
    const markerName = normalizeLabel(marker?.stopName);
    if (Number.isInteger(stopOrder) && stopOrder > 0 && markerName) {
      if (!foodMarkersByStopOrder.has(stopOrder)) {
        foodMarkersByStopOrder.set(stopOrder, []);
      }
      foodMarkersByStopOrder.get(stopOrder).push(marker);
    }
  }

  let maxPrevValidOffset = null;
  const routeStopEntries = stopsMeta.stops.map((stop, idx) => {
    const isPassengerBoarding =
      boardingMatchedIndex !== null && stop.originalIndex === boardingMatchedIndex;
    const isPassengerDropping =
      droppingMatchedIndex !== null && stop.originalIndex === droppingMatchedIndex;

    let offsetMinutes = null;
    let estimatedMs = null;
    let estimatedLabel = '';
    let estimateStatus = 'unavailable'; // 'estimated' | 'negative' | 'beyond_duration' | 'suspicious_zero' | 'order_conflict' | 'unavailable'
    let estimateNote = 'Estimated stop arrival is unavailable.';

    if (departureMs !== null && stop.rawOffset !== null) {
      const raw = stop.rawOffset;
      if (raw < 0) {
        estimateStatus = 'negative';
        estimateNote = 'Invalid negative stop offset withheld.';
      } else if (totalDurationMinutes !== null && raw > totalDurationMinutes) {
        estimateStatus = 'beyond_duration';
        estimateNote = 'Stop offset exceeds scheduled trip duration and was withheld.';
      } else if (raw === 0 && ((stop.order !== null && stop.order > 1) || idx > 0)) {
        estimateStatus = 'suspicious_zero';
        estimateNote = 'Intermediate stop carries a zero offset; estimated arrival withheld.';
      } else if (maxPrevValidOffset !== null && raw < maxPrevValidOffset) {
        estimateStatus = 'order_conflict';
        estimateNote = 'Stop offset conflicts with preceding route order; estimated arrival withheld.';
      } else {
        maxPrevValidOffset = raw;
        offsetMinutes = raw;
        estimatedMs = departureMs + raw * 60000;
        estimatedLabel = formatIndianDateTimeLabel(estimatedMs);
        estimateStatus = 'estimated';
        estimateNote = 'Estimated from scheduled departure and route offset.';
      }
    }

    const matchedPassengerPoint = isPassengerBoarding
      ? formatBoardingDroppingPointSummary(booking?.boardingPoint)
      : isPassengerDropping
        ? formatBoardingDroppingPointSummary(booking?.droppingPoint)
        : null;

    let clockTimeDiscrepancy = false;
    if (
      matchedPassengerPoint?.clockTime &&
      estimatedMs !== null
    ) {
      const estClock = getIndianClockHHMM(estimatedMs);
      if (estClock && estClock !== matchedPassengerPoint.clockTime) {
        clockTimeDiscrepancy = true;
      }
    }

    const inPassengerSegment =
      segment.status === 'verified' &&
      stop.order !== null &&
      stop.order >= segment.boardingOrder &&
      stop.order <= segment.droppingOrder;

    return {
      key: `route-stop-${stop.order ?? 'na'}-${stop.originalIndex}`,
      type: 'route_stop',
      order: stop.order,
      stopName: stop.stopName,
      city: stop.city,
      landmark: stop.landmark,
      stopType: stop.stopType,
      distanceFromSourceKm: stop.distanceFromSourceKm,
      offsetMinutes,
      estimatedMs,
      estimatedLabel,
      estimateStatus,
      estimateNote,
      isPassengerBoarding,
      isPassengerDropping,
      passengerClockTime: matchedPassengerPoint?.clockTime || '',
      passengerTimeNote: matchedPassengerPoint?.timeNote || '',
      clockTimeDiscrepancy,
      inPassengerSegment,
      foodMarkers:
        foodMarkersByStopOrder.get(stop.order)?.filter(
          (marker) => normalizeLabel(marker.stopName) === stop.normalizedName
        ) || [],
    };
  });

  const entries = [];
  const hasScheduleAnchors = Boolean(departureMs !== null);

  if (trip || route) {
    entries.push({
      key: 'route-departure',
      type: 'route_departure',
      stopName: route?.sourceCity ? `${route.sourceCity} (Route Departure)` : 'Scheduled Departure',
      city: route?.sourceCity || '',
      landmark: '',
      scheduledMs: departureMs,
      scheduledLabel: departureMs !== null ? formatIndianDateTimeLabel(departureMs) : 'Unavailable',
      estimateNote: 'Scheduled origin departure (IST).',
      isPassengerBoarding: false,
      isPassengerDropping: false,
      inPassengerSegment: segment.status === 'verified' && segment.boardingOrder === 1,
    });
  }

  entries.push(...routeStopEntries);

  if (trip || route) {
    entries.push({
      key: 'route-arrival',
      type: 'route_arrival',
      stopName: route?.destinationCity ? `${route.destinationCity} (Route Arrival)` : 'Scheduled Arrival',
      city: route?.destinationCity || '',
      landmark: '',
      scheduledMs: arrivalMs,
      scheduledLabel:
        arrivalMs !== null && (departureMs === null || statusInfo.duration?.valid)
          ? formatIndianDateTimeLabel(arrivalMs)
          : 'Unavailable',
      estimateNote: 'Scheduled destination arrival (IST).',
      isPassengerBoarding: false,
      isPassengerDropping: false,
      inPassengerSegment: false,
    });
  }

  const unmatchedPoints = [];
  if (boardingMatch.status !== 'matched' && booking?.boardingPoint) {
    unmatchedPoints.push({
      key: 'unmatched-boarding',
      type: 'passenger_boarding',
      matchStatus: boardingMatch.status,
      reason: boardingMatch.reason,
      ...formatBoardingDroppingPointSummary(booking.boardingPoint),
    });
  }
  if (droppingMatch.status !== 'matched' && booking?.droppingPoint) {
    unmatchedPoints.push({
      key: 'unmatched-dropping',
      type: 'passenger_dropping',
      matchStatus: droppingMatch.status,
      reason: droppingMatch.reason,
      ...formatBoardingDroppingPointSummary(booking.droppingPoint),
    });
  }

  return {
    entries,
    unmatchedPoints,
    boardingMatch,
    droppingMatch,
    segment,
    hasRouteStops: stopsMeta.stops.length > 0,
    orderingAmbiguous: stopsMeta.orderingAmbiguous,
    hasDuplicateStopNames: stopsMeta.hasDuplicateNames,
    hasScheduleAnchors,
  };
};

/**
 * Select only genuinely verified coordinates for JourneyMapSection.
 * Rejects invalid lat/lon, unrelated cached locations, and contradictory city/state metadata.
 */
export const selectVerifiedJourneyMapData = ({
  route = null,
  storedPhotonLocations = null,
} = {}) => {
  const { mappableStops, unmappedStopsCount } = extractIntermediateStopsWithCoords(
    Array.isArray(route?.stops) ? route.stops : []
  );

  const rawOrigin = route?.originCoords || route?.sourceCoordinates || null;
  const rawDest = route?.destinationCoords || route?.destinationCoordinates || null;

  let origin = rawOrigin ? normalizeMapPoint({ ...rawOrigin, name: route?.sourceCity || 'Origin' }, 'origin') : null;
  let destination = rawDest ? normalizeMapPoint({ ...rawDest, name: route?.destinationCity || 'Destination' }, 'destination') : null;

  const verifyPhotonMatch = (candidate, expectedCity, expectedState, role) => {
    if (!candidate || !expectedCity) return null;
    if (!isValidCoordinatePair(candidate.lat, candidate.lon)) return null;

    const candCity = normalizeLabel(candidate.city || candidate.name);
    if (!candCity || candCity !== normalizeLabel(expectedCity)) return null;

    const candState = normalizeLabel(candidate.state);
    const expState = normalizeLabel(expectedState);
    if (candState && expState && candState !== expState) return null;

    return {
      role,
      lat: Number(candidate.lat),
      lon: Number(candidate.lon),
      name: `${expectedCity} (City center preview)`,
      city: expectedCity,
      state: expectedState || candidate.state || '',
    };
  };

  let usedPhotonOrigin = false;
  let usedPhotonDestination = false;

  if (!origin && storedPhotonLocations?.source) {
    origin = verifyPhotonMatch(
      storedPhotonLocations.source,
      route?.sourceCity,
      route?.sourceState,
      'origin'
    );
    usedPhotonOrigin = Boolean(origin);
  }

  if (!destination && storedPhotonLocations?.destination) {
    destination = verifyPhotonMatch(
      storedPhotonLocations.destination,
      route?.destinationCity,
      route?.destinationState,
      'destination'
    );
    usedPhotonDestination = Boolean(destination);
  }

  const hasAnyCoordinates = Boolean(origin || destination || mappableStops.length > 0);
  const isCityPreviewOnly =
    hasAnyCoordinates &&
    mappableStops.length === 0 &&
    (usedPhotonOrigin || usedPhotonDestination);

  return {
    origin,
    destination,
    stops: mappableStops,
    unmappedStopsCount,
    hasAnyCoordinates,
    isCityPreviewOnly,
    disclaimerNote: isCityPreviewOnly
      ? 'City-level straight-line preview only (intermediate stop coordinates are not stored; not road routing or live bus GPS).'
      : mappableStops.length > 0 && unmappedStopsCount > 0
        ? `${unmappedStopsCount} stop(s) do not have stored coordinates and appear in the text timeline.`
        : '',
  };
};

/**
 * Pure synchronous focus/visibility refresh guard enforcing cooldown and non-overlap.
 */
export const createFocusRefreshGuard = ({ minCooldownMs = 30000 } = {}) => {
  let mounted = true;
  let inFlight = false;
  let lastAttemptMs = null;

  return {
    setMounted: (value) => {
      mounted = Boolean(value);
      if (!mounted) inFlight = false;
    },
    isInFlight: () => inFlight,
    canTriggerAutoRefresh: ({
      nowMs = Date.now(),
      isVisible = true,
      isEligibleActive = false,
    } = {}) => {
      if (!mounted || !isVisible || !isEligibleActive || inFlight) return false;
      if (lastAttemptMs !== null && nowMs - lastAttemptMs < minCooldownMs) {
        return false;
      }
      return true;
    },
    begin: (nowMs = Date.now()) => {
      if (!mounted || inFlight) return false;
      inFlight = true;
      lastAttemptMs = nowMs;
      return true;
    },
    end: () => {
      inFlight = false;
    },
  };
};
