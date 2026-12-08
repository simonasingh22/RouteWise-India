import api from './api.js';

const toCleanId = (value) => (typeof value === 'string' ? value.trim() : '');

const isCancellationError = (error) =>
  Boolean(
    error?.code === 'ERR_CANCELED' ||
      error?.name === 'AbortError' ||
      error?.name === 'CanceledError'
  );

export const normalizeFoodApiError = (error, fallbackMessage = 'Food service request failed.') => {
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
  if (!body || body.success !== true) {
    const err = new Error(body?.message || fallbackMessage);
    err.status = response?.status ?? null;
    err.data = body?.data ?? null;
    err.response = response ?? null;
    err.isAborted = false;
    throw err;
  }
  return {
    message: body.message || '',
    data: body.data ?? {},
  };
};

export function createFoodApi(client = api) {
  const getPassengerFoodOptions = async (bookingId, { signal } = {}) => {
    const cleanBookingId = toCleanId(bookingId);
    if (!cleanBookingId) {
      const invalidErr = new Error('Booking identifier is required.');
      invalidErr.status = 400;
      invalidErr.isAborted = false;
      throw invalidErr;
    }

    try {
      const response = await client.get(
        `/food/bookings/${encodeURIComponent(cleanBookingId)}/options`,
        signal ? { signal } : undefined
      );
      return extractSuccessData(response, 'Failed to load food pre-order options.');
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to load food pre-order options.');
    }
  };

  const createFoodOrder = async (payload) => {
    try {
      const response = await client.post('/food/orders', payload);
      return extractSuccessData(response, 'Failed to place food pre-order.');
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to place food pre-order.');
    }
  };

  const listMyFoodOrders = async (params = {}, { signal } = {}) => {
    const queryParams = {};
    if (typeof params?.bookingId === 'string' && params.bookingId.trim()) {
      queryParams.bookingId = params.bookingId.trim();
    }
    if (typeof params?.status === 'string' && params.status.trim()) {
      queryParams.status = params.status.trim();
    }
    if (Number.isInteger(params?.page) && params.page >= 1) {
      queryParams.page = params.page;
    }
    if (Number.isInteger(params?.limit) && params.limit >= 1) {
      queryParams.limit = params.limit;
    }

    try {
      const config = { params: queryParams };
      if (signal) config.signal = signal;
      const response = await client.get('/food/orders/my-orders', config);
      return extractSuccessData(response, 'Failed to load food pre-orders.');
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to load food pre-orders.');
    }
  };

  const getMyFoodOrderById = async (orderId, { signal } = {}) => {
    const cleanOrderId = toCleanId(orderId);
    if (!cleanOrderId) {
      const invalidErr = new Error('Food order identifier is required.');
      invalidErr.status = 400;
      invalidErr.isAborted = false;
      throw invalidErr;
    }

    try {
      const response = await client.get(
        `/food/orders/${encodeURIComponent(cleanOrderId)}`,
        signal ? { signal } : undefined
      );
      return extractSuccessData(response, 'Failed to retrieve food order.');
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to retrieve food order.');
    }
  };

  const cancelMyFoodOrder = async (orderId, reason) => {
    const cleanOrderId = toCleanId(orderId);
    if (!cleanOrderId) {
      const invalidErr = new Error('Food order identifier is required.');
      invalidErr.status = 400;
      invalidErr.isAborted = false;
      throw invalidErr;
    }

    const body =
      typeof reason === 'string' && reason.trim() ? { reason: reason.trim() } : {};

    try {
      const response = await client.post(
        `/food/orders/${encodeURIComponent(cleanOrderId)}/cancel`,
        body
      );
      return extractSuccessData(response, 'Failed to cancel food order.');
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to cancel food order.');
    }
  };

  return {
    getPassengerFoodOptions,
    createFoodOrder,
    listMyFoodOrders,
    getMyFoodOrderById,
    cancelMyFoodOrder,
  };
}

const defaultFoodApi = createFoodApi(api);

export const {
  getPassengerFoodOptions,
  createFoodOrder,
  listMyFoodOrders,
  getMyFoodOrderById,
  cancelMyFoodOrder,
} = defaultFoodApi;

export default defaultFoodApi;
