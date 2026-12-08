import api from './api.js';

const toCleanId = (value) => (typeof value === 'string' ? value.trim() : '');

const toIdString = (value) => {
  if (!value) return '';
  if (typeof value === 'object' && value._id !== undefined) return String(value._id);
  return String(value);
};

const isCancellationError = (error) =>
  Boolean(
    error?.code === 'ERR_CANCELED' ||
      error?.name === 'AbortError' ||
      error?.name === 'CanceledError'
  );

export const normalizeJourneyApiError = (
  error,
  fallbackMessage = 'Journey service request failed.'
) => {
  if (isCancellationError(error)) {
    const cancelErr = new Error(error?.message || 'Request cancelled');
    cancelErr.name = 'AbortError';
    cancelErr.code = 'ERR_CANCELED';
    cancelErr.isAborted = true;
    cancelErr.cause = error;
    return cancelErr;
  }

  const status = error?.response?.status ?? error?.status ?? null;
  const serverData = error?.response?.data;
  const message =
    (typeof serverData?.message === 'string' && serverData.message.trim()) ||
    (typeof error?.message === 'string' && error.message.trim()) ||
    fallbackMessage;

  const normalized = new Error(message);
  normalized.status = status;
  normalized.data = serverData?.data ?? null;
  normalized.response = error?.response ?? null;
  normalized.isAborted = false;
  normalized.cause = error;
  return normalized;
};

const extractSuccessData = (response, fallbackMessage) => {
  const body = response?.data;
  if (!body || body.success !== true || !body.data || typeof body.data !== 'object') {
    const err = new Error(body?.message || fallbackMessage);
    err.status = response?.status ?? null;
    err.data = body?.data ?? null;
    err.response = response ?? null;
    err.isAborted = false;
    throw err;
  }
  return {
    message: body.message || '',
    data: body.data,
  };
};

export function createJourneyApi(client = api) {
  const getJourneyBookingById = async (bookingId, { signal } = {}) => {
    const cleanBookingId = toCleanId(bookingId);
    if (!cleanBookingId) {
      const invalidErr = new Error('Booking identifier is required.');
      invalidErr.status = 400;
      invalidErr.isAborted = false;
      throw invalidErr;
    }

    try {
      const response = await client.get(
        `/bookings/${encodeURIComponent(cleanBookingId)}`,
        signal ? { signal } : undefined
      );
      const extracted = extractSuccessData(response, 'Failed to load booking details.');
      const booking = extracted.data?.booking;
      if (!booking || typeof booking !== 'object' || Array.isArray(booking)) {
        const malformedErr = new Error('Booking details were missing from server response.');
        malformedErr.status = 502;
        malformedErr.isAborted = false;
        throw malformedErr;
      }

      if (toIdString(booking._id) !== cleanBookingId) {
        const mismatchErr = new Error(
          'Returned booking record did not match the requested booking identifier.'
        );
        mismatchErr.status = 502;
        mismatchErr.isAborted = false;
        throw mismatchErr;
      }

      return {
        message: extracted.message,
        data: { booking },
      };
    } catch (error) {
      throw normalizeJourneyApiError(error, 'Failed to load booking details.');
    }
  };

  const getJourneyTripById = async (tripId, { signal } = {}) => {
    const cleanTripId = toCleanId(tripId);
    if (!cleanTripId) {
      const invalidErr = new Error('Trip identifier is required.');
      invalidErr.status = 400;
      invalidErr.isAborted = false;
      throw invalidErr;
    }

    try {
      const response = await client.get(
        `/trips/${encodeURIComponent(cleanTripId)}`,
        signal ? { signal } : undefined
      );
      const extracted = extractSuccessData(response, 'Failed to load trip schedule details.');
      const trip = extracted.data?.trip;
      if (!trip || typeof trip !== 'object' || Array.isArray(trip)) {
        const malformedErr = new Error('Trip schedule details were missing from server response.');
        malformedErr.status = 502;
        malformedErr.isAborted = false;
        throw malformedErr;
      }

      if (toIdString(trip._id) !== cleanTripId) {
        const mismatchErr = new Error(
          'Returned trip record did not match the requested trip identifier.'
        );
        mismatchErr.status = 502;
        mismatchErr.isAborted = false;
        throw mismatchErr;
      }

      return {
        message: extracted.message,
        data: { trip },
      };
    } catch (error) {
      throw normalizeJourneyApiError(error, 'Failed to load trip schedule details.');
    }
  };

  return {
    getJourneyBookingById,
    getJourneyTripById,
  };
}

const defaultJourneyApi = createJourneyApi(api);

export const { getJourneyBookingById, getJourneyTripById } = defaultJourneyApi;

export default defaultJourneyApi;
