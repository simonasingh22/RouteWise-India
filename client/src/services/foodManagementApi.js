import api from './api.js';
import { normalizeFoodApiError } from './foodApi.js';

const toCleanId = (value) => (typeof value === 'string' ? value.trim() : '');

const requireCleanId = (value, label = 'Identifier') => {
  const clean = toCleanId(value);
  if (!clean) {
    const err = new Error(`${label} is required.`);
    err.status = 400;
    err.isAborted = false;
    throw err;
  }
  return clean;
};

const requireObjectPayload = (payload, label = 'Request payload') => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    const err = new Error(`${label} must be an object.`);
    err.status = 400;
    err.isAborted = false;
    throw err;
  }
  return payload;
};

const stripUndefinedKeys = (obj) => {
  const out = {};
  for (const [key, val] of Object.entries(obj)) {
    if (val !== undefined) {
      out[key] = val;
    }
  }
  return out;
};

const buildQueryParams = (params = {}, rules = {}) => {
  const query = {};
  if (!params || typeof params !== 'object') return query;

  for (const [key, kind] of Object.entries(rules)) {
    const val = params[key];
    if (val === undefined || val === null) continue;

    if (kind === 'boolean') {
      if (typeof val === 'boolean') {
        query[key] = val;
      } else if (val === 'true' || val === 'false') {
        query[key] = val === 'true';
      }
      continue;
    }

    if (kind === 'positiveInt') {
      if (Number.isInteger(val) && val >= 1) {
        query[key] = val;
      }
      continue;
    }

    if (kind === 'string') {
      if (typeof val === 'string' && val.trim()) {
        query[key] = val.trim();
      }
    }
  }
  return query;
};

const extractManagementSuccess = (response, fallbackMessage, validateData) => {
  const body = response?.data;
  if (!body || body.success !== true || !body.data || typeof body.data !== 'object') {
    const err = new Error(body?.message || fallbackMessage);
    err.status = response?.status ?? null;
    err.data = body?.data ?? null;
    err.response = response ?? null;
    err.isAborted = false;
    throw err;
  }

  if (typeof validateData === 'function' && !validateData(body.data)) {
    const err = new Error(`${fallbackMessage} Unexpected server response format.`);
    err.status = response?.status ?? null;
    err.data = body.data;
    err.response = response ?? null;
    err.isAborted = false;
    throw err;
  }

  return {
    message: typeof body.message === 'string' ? body.message : '',
    data: body.data,
  };
};

const buildGetConfig = (params, signal) => {
  const hasParams = params && Object.keys(params).length > 0;
  if (!hasParams && !signal) return undefined;
  const config = {};
  if (hasParams) config.params = params;
  if (signal) config.signal = signal;
  return config;
};

export function createFoodManagementApi(client = api) {
  // ─── A. Food Stops ──────────────────────────────────────────────
  const listFoodStops = async (params = {}, { signal } = {}) => {
    const query = buildQueryParams(params, {
      page: 'positiveInt',
      limit: 'positiveInt',
      isActive: 'boolean',
      routeId: 'string',
      search: 'string',
    });
    try {
      const response = await client.get('/food/stops', buildGetConfig(query, signal));
      return extractManagementSuccess(
        response,
        'Failed to load food stops.',
        (d) => Array.isArray(d.foodStops)
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to load food stops.');
    }
  };

  const createFoodStop = async (payload) => {
    const body = stripUndefinedKeys(requireObjectPayload(payload, 'Food stop payload'));
    try {
      const response = await client.post('/food/stops', body);
      return extractManagementSuccess(
        response,
        'Failed to create food stop.',
        (d) => Boolean(d.foodStop && typeof d.foodStop === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to create food stop.');
    }
  };

  const updateFoodStop = async (stopId, payload) => {
    const cleanId = requireCleanId(stopId, 'Food stop identifier');
    const body = stripUndefinedKeys(requireObjectPayload(payload, 'Food stop update payload'));
    try {
      const response = await client.patch(`/food/stops/${encodeURIComponent(cleanId)}`, body);
      return extractManagementSuccess(
        response,
        'Failed to update food stop.',
        (d) => Boolean(d.foodStop && typeof d.foodStop === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to update food stop.');
    }
  };

  const deactivateFoodStop = async (stopId) => {
    const cleanId = requireCleanId(stopId, 'Food stop identifier');
    try {
      const response = await client.delete(`/food/stops/${encodeURIComponent(cleanId)}`);
      return extractManagementSuccess(
        response,
        'Failed to deactivate food stop.',
        (d) => Boolean(d.foodStop && typeof d.foodStop === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to deactivate food stop.');
    }
  };

  // ─── B. Food Partners ───────────────────────────────────────────
  const listFoodPartners = async (params = {}, { signal } = {}) => {
    const query = buildQueryParams(params, {
      page: 'positiveInt',
      limit: 'positiveInt',
      operatorId: 'string',
      foodStopId: 'string',
      isActive: 'boolean',
      search: 'string',
    });
    // Explicitly support null passed for platform-wide operatorId filter
    if (params?.operatorId === null) {
      query.operatorId = 'null';
    }
    try {
      const response = await client.get('/food/partners', buildGetConfig(query, signal));
      return extractManagementSuccess(
        response,
        'Failed to load food partners.',
        (d) => Array.isArray(d.partners)
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to load food partners.');
    }
  };

  const createFoodPartner = async (payload) => {
    const body = stripUndefinedKeys(requireObjectPayload(payload, 'Food partner payload'));
    try {
      const response = await client.post('/food/partners', body);
      return extractManagementSuccess(
        response,
        'Failed to create food partner.',
        (d) => Boolean(d.partner && typeof d.partner === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to create food partner.');
    }
  };

  const updateFoodPartner = async (partnerId, payload) => {
    const cleanId = requireCleanId(partnerId, 'Food partner identifier');
    const body = stripUndefinedKeys(requireObjectPayload(payload, 'Food partner update payload'));
    try {
      const response = await client.patch(`/food/partners/${encodeURIComponent(cleanId)}`, body);
      return extractManagementSuccess(
        response,
        'Failed to update food partner.',
        (d) => Boolean(d.partner && typeof d.partner === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to update food partner.');
    }
  };

  const deactivateFoodPartner = async (partnerId) => {
    const cleanId = requireCleanId(partnerId, 'Food partner identifier');
    try {
      const response = await client.delete(`/food/partners/${encodeURIComponent(cleanId)}`);
      return extractManagementSuccess(
        response,
        'Failed to deactivate food partner.',
        (d) => Boolean(d.partner && typeof d.partner === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to deactivate food partner.');
    }
  };

  // ─── C. Partner Menu Management ─────────────────────────────────
  const listPartnerMenu = async (partnerId, params = {}, { signal } = {}) => {
    const cleanPartnerId = requireCleanId(partnerId, 'Food partner identifier');
    const query = buildQueryParams(params, {
      isAvailable: 'boolean',
      isActive: 'boolean',
    });
    try {
      const response = await client.get(
        `/food/partners/${encodeURIComponent(cleanPartnerId)}/menu`,
        buildGetConfig(query, signal)
      );
      return extractManagementSuccess(
        response,
        'Failed to load partner menu.',
        (d) => Array.isArray(d.menuItems)
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to load partner menu.');
    }
  };

  const createMenuItem = async (partnerId, payload) => {
    const cleanPartnerId = requireCleanId(partnerId, 'Food partner identifier');
    const body = stripUndefinedKeys(requireObjectPayload(payload, 'Menu item payload'));
    try {
      const response = await client.post(
        `/food/partners/${encodeURIComponent(cleanPartnerId)}/menu`,
        body
      );
      return extractManagementSuccess(
        response,
        'Failed to create menu item.',
        (d) => Boolean(d.menuItem && typeof d.menuItem === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to create menu item.');
    }
  };

  const updateMenuItem = async (itemId, payload) => {
    const cleanItemId = requireCleanId(itemId, 'Menu item identifier');
    const body = stripUndefinedKeys(requireObjectPayload(payload, 'Menu item update payload'));
    try {
      const response = await client.patch(`/food/menu/${encodeURIComponent(cleanItemId)}`, body);
      return extractManagementSuccess(
        response,
        'Failed to update menu item.',
        (d) => Boolean(d.menuItem && typeof d.menuItem === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to update menu item.');
    }
  };

  const deactivateMenuItem = async (itemId) => {
    const cleanItemId = requireCleanId(itemId, 'Menu item identifier');
    try {
      const response = await client.delete(`/food/menu/${encodeURIComponent(cleanItemId)}`);
      return extractManagementSuccess(
        response,
        'Failed to deactivate menu item.',
        (d) => Boolean(d.menuItem && typeof d.menuItem === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to deactivate menu item.');
    }
  };

  // ─── D. Supporting Management Data Reads ────────────────────────
  const listRoutes = async (params = {}, { signal } = {}) => {
    const query = buildQueryParams(params, {
      page: 'positiveInt',
      limit: 'positiveInt',
      isActive: 'boolean',
      sourceCity: 'string',
      destinationCity: 'string',
      search: 'string',
    });
    try {
      const response = await client.get('/routes', buildGetConfig(query, signal));
      return extractManagementSuccess(
        response,
        'Failed to load routes.',
        (d) => Array.isArray(d.routes)
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to load routes.');
    }
  };

  const listOperators = async (params = {}, { signal } = {}) => {
    const query = buildQueryParams(params, {
      page: 'positiveInt',
      limit: 'positiveInt',
      isActive: 'boolean',
      search: 'string',
    });
    try {
      const response = await client.get('/operators', buildGetConfig(query, signal));
      return extractManagementSuccess(
        response,
        'Failed to load operators.',
        (d) => Array.isArray(d.operators)
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to load operators.');
    }
  };

  const listTrips = async (params = {}, { signal } = {}) => {
    const query = buildQueryParams(params, {
      page: 'positiveInt',
      limit: 'positiveInt',
      sourceCity: 'string',
      destinationCity: 'string',
      departureDate: 'string',
      operatorId: 'string',
      sortBy: 'string',
    });
    try {
      const response = await client.get('/trips', buildGetConfig(query, signal));
      return extractManagementSuccess(
        response,
        'Failed to load trips.',
        (d) => Array.isArray(d.trips)
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to load trips.');
    }
  };

  const getTripById = async (tripId, { signal } = {}) => {
    const cleanTripId = requireCleanId(tripId, 'Trip identifier');
    try {
      const response = await client.get(
        `/trips/${encodeURIComponent(cleanTripId)}`,
        signal ? { signal } : undefined
      );
      return extractManagementSuccess(
        response,
        'Failed to retrieve trip details.',
        (d) => Boolean(d.trip && typeof d.trip === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to retrieve trip details.');
    }
  };

  // ─── E. Trip Food Pre-Order Configuration ───────────────────────
  const updateTripFoodConfig = async (tripId, payload) => {
    const cleanTripId = requireCleanId(tripId, 'Trip identifier');
    const raw = requireObjectPayload(payload, 'Trip food configuration payload');
    const body = stripUndefinedKeys({
      foodPreorderEnabled: raw.foodPreorderEnabled,
      enabledFoodStopIds: raw.enabledFoodStopIds,
    });
    try {
      const response = await client.patch(
        `/trips/${encodeURIComponent(cleanTripId)}/food-preorder`,
        body
      );
      return extractManagementSuccess(
        response,
        'Failed to update trip food pre-order configuration.',
        (d) => Boolean(d.trip && typeof d.trip === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to update trip food pre-order configuration.');
    }
  };

  // ─── F. Food Order Operations ───────────────────────────────────
  const listManagedFoodOrders = async (params = {}, { signal } = {}) => {
    const query = buildQueryParams(params, {
      page: 'positiveInt',
      limit: 'positiveInt',
      operatorId: 'string',
      partnerId: 'string',
      status: 'string',
      tripId: 'string',
      date: 'string',
    });
    if (params?.operatorId === null) {
      query.operatorId = 'null';
    }
    try {
      const response = await client.get('/food/orders', buildGetConfig(query, signal));
      return extractManagementSuccess(
        response,
        'Failed to load food orders.',
        (d) => Array.isArray(d.orders)
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to load food orders.');
    }
  };

  const updateFoodOrderStatus = async (orderId, payload) => {
    const cleanOrderId = requireCleanId(orderId, 'Food order identifier');
    const raw = requireObjectPayload(payload, 'Status update payload');
    const body = stripUndefinedKeys({
      status: typeof raw.status === 'string' ? raw.status.trim() : raw.status,
      reason: typeof raw.reason === 'string' ? raw.reason.trim() : raw.reason,
    });
    try {
      const response = await client.patch(
        `/food/orders/${encodeURIComponent(cleanOrderId)}/status`,
        body
      );
      return extractManagementSuccess(
        response,
        'Failed to update food order status.',
        (d) => Boolean(d.order && typeof d.order === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to update food order status.');
    }
  };

  const confirmPickupPayment = async (orderId) => {
    const cleanOrderId = requireCleanId(orderId, 'Food order identifier');
    try {
      const response = await client.post(
        `/food/orders/${encodeURIComponent(cleanOrderId)}/payment`,
        {}
      );
      return extractManagementSuccess(
        response,
        'Failed to confirm pay-at-pickup payment.',
        (d) => Boolean(d.order && typeof d.order === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to confirm pay-at-pickup payment.');
    }
  };

  const waivePickupPayment = async (orderId, reason) => {
    const cleanOrderId = requireCleanId(orderId, 'Food order identifier');
    const body =
      typeof reason === 'string'
        ? { reason: reason.trim() }
        : { reason };
    try {
      const response = await client.post(
        `/food/orders/${encodeURIComponent(cleanOrderId)}/payment/waive`,
        body
      );
      return extractManagementSuccess(
        response,
        'Failed to waive food order payment.',
        (d) => Boolean(d.order && typeof d.order === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to waive food order payment.');
    }
  };

  const reconcileFoodOrders = async (payload = {}) => {
    const raw = requireObjectPayload(payload ?? {}, 'Reconciliation payload');
    const body = stripUndefinedKeys({
      bookingId: raw.bookingId,
      tripId: raw.tripId,
      batchSize: raw.batchSize,
      afterOrderId: raw.afterOrderId,
      maxPages: raw.maxPages,
      maxDurationMs: raw.maxDurationMs,
      retryBeforeCursor: raw.retryBeforeCursor,
    });
    try {
      const response = await client.post('/food/orders/reconcile', body);
      return extractManagementSuccess(
        response,
        'Failed to reconcile cancelled-parent food orders.',
        (d) => Boolean(d.reconciliation && typeof d.reconciliation === 'object')
      );
    } catch (error) {
      throw normalizeFoodApiError(error, 'Failed to reconcile cancelled-parent food orders.');
    }
  };

  return {
    listFoodStops,
    createFoodStop,
    updateFoodStop,
    deactivateFoodStop,
    listFoodPartners,
    createFoodPartner,
    updateFoodPartner,
    deactivateFoodPartner,
    listPartnerMenu,
    createMenuItem,
    updateMenuItem,
    deactivateMenuItem,
    listRoutes,
    listOperators,
    listTrips,
    getTripById,
    updateTripFoodConfig,
    listManagedFoodOrders,
    updateFoodOrderStatus,
    confirmPickupPayment,
    waivePickupPayment,
    reconcileFoodOrders,
  };
}

const defaultFoodManagementApi = createFoodManagementApi(api);

export const {
  listFoodStops,
  createFoodStop,
  updateFoodStop,
  deactivateFoodStop,
  listFoodPartners,
  createFoodPartner,
  updateFoodPartner,
  deactivateFoodPartner,
  listPartnerMenu,
  createMenuItem,
  updateMenuItem,
  deactivateMenuItem,
  listRoutes,
  listOperators,
  listTrips,
  getTripById,
  updateTripFoodConfig,
  listManagedFoodOrders,
  updateFoodOrderStatus,
  confirmPickupPayment,
  waivePickupPayment,
  reconcileFoodOrders,
} = defaultFoodManagementApi;

export default defaultFoodManagementApi;
