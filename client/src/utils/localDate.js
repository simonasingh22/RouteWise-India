const formatLocalDate = (date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const getLocalDateOffset = (offsetDays = 0, baseDate = new Date()) => {
  const date = new Date(baseDate);
  date.setDate(date.getDate() + offsetDays);
  return formatLocalDate(date);
};

export const shiftLocalDate = (dateString, offsetDays) => {
  const [year, month, day] = dateString.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() + offsetDays);
  return formatLocalDate(date);
};

export const formatLocalDateLabel = (dateString, locale = 'en-IN', options = {}) => {
  if (typeof dateString !== 'string') return '';
  const calendarPart = dateString.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(calendarPart)) return '';
  const [year, month, day] = calendarPart.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return '';
  return date.toLocaleDateString(locale, options);
};

export const combineLocalTripDateTime = (departureDate, departureTime = '00:00') => {
  if (!departureDate) return null;
  const datePart = typeof departureDate === 'string'
    ? departureDate.slice(0, 10)
    : formatLocalDate(new Date(departureDate));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
    const fallback = new Date(departureDate);
    return Number.isNaN(fallback.getTime()) ? null : fallback;
  }
  const [year, month, day] = datePart.split('-').map(Number);
  const [hours = 0, minutes = 0] = String(departureTime || '00:00').split(':').map(Number);
  return new Date(year, month - 1, day, hours, minutes, 0, 0);
};
