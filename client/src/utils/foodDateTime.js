import {
  formatIndianDateTimeLabel,
  parseIndianCalendarDate,
} from './journeyCompanionHelpers.js';

export const formatFoodDateTimeLabel = (isoValue, fallback = '') => {
  if (typeof isoValue !== 'string' || !isoValue) return fallback;
  const timestampMs = Date.parse(isoValue);
  if (!Number.isFinite(timestampMs)) return fallback;
  return formatIndianDateTimeLabel(timestampMs).replace(/\b(am|pm)\b/gi, (meridiem) =>
    meridiem.toUpperCase()
  );
};

export const formatFoodTripDeparture = (departureDate, departureTime, fallback = '--') => {
  const parts = parseIndianCalendarDate(departureDate);
  const cleanTime = typeof departureTime === 'string' ? departureTime.trim() : '';

  if (!parts) {
    return cleanTime ? `${fallback} · ${cleanTime} IST` : fallback;
  }

  const noonUtc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12, 0, 0));
  const dateLabel = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(noonUtc);

  return cleanTime ? `${dateLabel} · ${cleanTime} IST` : dateLabel;
};
