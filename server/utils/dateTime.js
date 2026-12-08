/**
 * Timezone-safe calendar date and departure/arrival datetime helpers.
 */

const CALENDAR_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

const formatLocalCalendarDate = (date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/**
 * Parse a YYYY-MM-DD string (or Date) into a canonical UTC-midnight Date.
 * Returns null if the input is not a valid calendar date.
 */
const parseCalendarDateUTC = (value) => {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  }
  if (typeof value !== 'string') return null;

  const trimmed = value.trim();
  const match = CALENDAR_DATE_REGEX.exec(trimmed);
  if (!match) {
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return null;
  }
  return utcDate;
};

/**
 * Return [startOfDayUTC, endOfDayUTC] for a YYYY-MM-DD calendar date string.
 */
const getUTCDayRange = (dateString) => {
  if (typeof dateString !== 'string' || !CALENDAR_DATE_REGEX.test(dateString.trim())) {
    return null;
  }
  const start = parseCalendarDateUTC(dateString.trim());
  if (!start) return null;
  const end = new Date(start.getTime());
  end.setUTCHours(23, 59, 59, 999);
  return { start, end };
};

/**
 * Combine a trip date and HH:mm time into a Date representing the scheduled moment.
 * Canonical UTC-midnight dates preserve their calendar day across server timezones.
 */
const combineDepartureDateTime = (departureDate, departureTime) => {
  const [hours = 0, minutes = 0] = (departureTime || '00:00').split(':').map(Number);

  if (typeof departureDate === 'string') {
    const match = CALENDAR_DATE_REGEX.exec(departureDate.trim());
    if (match) {
      return new Date(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        hours,
        minutes,
        0,
        0
      );
    }
  }

  const base = new Date(departureDate);
  if (Number.isNaN(base.getTime())) return base;

  const isUtcMidnight =
    base.getUTCHours() === 0 &&
    base.getUTCMinutes() === 0 &&
    base.getUTCSeconds() === 0 &&
    base.getUTCMilliseconds() === 0;

  if (isUtcMidnight) {
    return new Date(
      base.getUTCFullYear(),
      base.getUTCMonth(),
      base.getUTCDate(),
      hours,
      minutes,
      0,
      0
    );
  }

  const localCopy = new Date(base.getTime());
  localCopy.setHours(hours, minutes, 0, 0);
  return localCopy;
};

const isValidTimeString = (value) => typeof value === 'string' && TIME_HHMM_REGEX.test(value.trim());

module.exports = {
  CALENDAR_DATE_REGEX,
  TIME_HHMM_REGEX,
  formatLocalCalendarDate,
  parseCalendarDateUTC,
  getUTCDayRange,
  combineDepartureDateTime,
  isValidTimeString,
};
