import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import defaultFoodManagementApi, {
  createFoodManagementApi,
} from '../src/services/foodManagementApi.js';

const createMockAxios = (handler) => {
  const calls = [];
  const client = {
    get: async (url, config) => {
      calls.push({ method: 'GET', url, config });
      return handler({ method: 'GET', url, config });
    },
    post: async (url, body, config) => {
      calls.push({ method: 'POST', url, body, config });
      return handler({ method: 'POST', url, body, config });
    },
    patch: async (url, body, config) => {
      calls.push({ method: 'PATCH', url, body, config });
      return handler({ method: 'PATCH', url, body, config });
    },
    delete: async (url, config) => {
      calls.push({ method: 'DELETE', url, config });
      return handler({ method: 'DELETE', url, config });
    },
  };
  return { client, calls };
};

describe('Phase 2B.7.2 Admin/Operator Food Management API Service', () => {
  it('exports all 22 management methods cleanly without triggering network activity', () => {
    const expectedMethods = [
      'listFoodStops',
      'createFoodStop',
      'updateFoodStop',
      'deactivateFoodStop',
      'listFoodPartners',
      'createFoodPartner',
      'updateFoodPartner',
      'deactivateFoodPartner',
      'listPartnerMenu',
      'createMenuItem',
      'updateMenuItem',
      'deactivateMenuItem',
      'listRoutes',
      'listOperators',
      'listTrips',
      'getTripById',
      'updateTripFoodConfig',
      'listManagedFoodOrders',
      'updateFoodOrderStatus',
      'confirmPickupPayment',
      'waivePickupPayment',
      'reconcileFoodOrders',
    ];
    for (const name of expectedMethods) {
      assert.equal(typeof defaultFoodManagementApi[name], 'function', `Missing ${name}`);
    }
  });

  it('calls exact stop, partner, menu, route, operator, and trip endpoints with boolean false and encoding', async () => {
    const controller = new AbortController();
    const { client, calls } = createMockAxios(async ({ method, url }) => {
      if (method === 'GET' && url === '/food/stops') {
        return {
          status: 200,
          data: { success: true, data: { foodStops: [], pagination: { total: 0, page: 1, limit: 20, pages: 0 } } },
        };
      }
      if (method === 'POST' && url === '/food/stops') {
        return { status: 201, data: { success: true, data: { foodStop: { _id: 's1' } } } };
      }
      if (method === 'PATCH' && url.startsWith('/food/stops/')) {
        return { status: 200, data: { success: true, data: { foodStop: { _id: 's1', isActive: false } } } };
      }
      if (method === 'DELETE' && url.startsWith('/food/stops/')) {
        return { status: 200, data: { success: true, data: { foodStop: { _id: 's1', isActive: false } } } };
      }
      if (method === 'GET' && url === '/food/partners') {
        return {
          status: 200,
          data: { success: true, data: { partners: [], pagination: { total: 0, page: 1, limit: 20, pages: 0 } } },
        };
      }
      if (method === 'POST' && url === '/food/partners') {
        return { status: 201, data: { success: true, data: { partner: { _id: 'p1', operatorId: null } } } };
      }
      if (method === 'PATCH' && url === '/food/partners/p1') {
        return { status: 200, data: { success: true, data: { partner: { _id: 'p1', isAcceptingOrders: false } } } };
      }
      if (method === 'DELETE' && url === '/food/partners/p1') {
        return { status: 200, data: { success: true, data: { partner: { _id: 'p1', isActive: false } } } };
      }
      if (method === 'GET' && url === '/food/partners/p1/menu') {
        return { status: 200, data: { success: true, data: { partnerId: 'p1', menuItems: [] } } };
      }
      if (method === 'POST' && url === '/food/partners/p1/menu') {
        return { status: 201, data: { success: true, data: { menuItem: { _id: 'm1', sortOrder: 0 } } } };
      }
      if (method === 'PATCH' && url === '/food/menu/m1') {
        return { status: 200, data: { success: true, data: { menuItem: { _id: 'm1', isAvailable: false } } } };
      }
      if (method === 'DELETE' && url === '/food/menu/m1') {
        return { status: 200, data: { success: true, data: { menuItem: { _id: 'm1', isActive: false } } } };
      }
      if (method === 'GET' && url === '/routes') {
        return { status: 200, data: { success: true, data: { routes: [{ _id: 'r1', stops: [] }] } } };
      }
      if (method === 'GET' && url === '/operators') {
        return { status: 200, data: { success: true, data: { operators: [{ _id: 'o1' }] } } };
      }
      if (method === 'GET' && url === '/trips') {
        return { status: 200, data: { success: true, data: { trips: [{ _id: 't1' }] } } };
      }
      if (method === 'GET' && url === '/trips/t1') {
        return { status: 200, data: { success: true, data: { trip: { _id: 't1', foodPreorderEnabled: false } } } };
      }
      if (method === 'PATCH' && url === '/trips/t1/food-preorder') {
        return { status: 200, data: { success: true, data: { trip: { _id: 't1', foodPreorderEnabled: true } } } };
      }
      throw new Error(`Unexpected call: ${method} ${url}`);
    });

    const apiSvc = createFoodManagementApi(client);

    await apiSvc.listFoodStops({ isActive: false, routeId: 'r1', search: 'Lonavala', page: 2, limit: 25 }, { signal: controller.signal });
    await apiSvc.createFoodStop({ routeId: 'r1', stopName: 'Mandya', stopOrder: 2, cutoffMinutesBeforeStop: 30 });
    await apiSvc.updateFoodStop('stop/encoded id', { isActive: false, undefinedIgnored: undefined });
    await apiSvc.deactivateFoodStop('s1');

    await apiSvc.listFoodPartners({ operatorId: null, isActive: false });
    await apiSvc.listFoodPartners({ operatorId: 'platform', foodStopId: 's1' });
    await apiSvc.createFoodPartner({ name: 'Cafe', foodStopId: 's1', operatorId: null, isAcceptingOrders: false });
    await apiSvc.updateFoodPartner('p1', { isAcceptingOrders: false });
    await apiSvc.deactivateFoodPartner('p1');

    await apiSvc.listPartnerMenu('p1', { isAvailable: false, isActive: true }, { signal: controller.signal });
    await apiSvc.createMenuItem('p1', { name: 'Tea', price: 25, sortOrder: 0, isVegetarian: false });
    await apiSvc.updateMenuItem('m1', { isAvailable: false });
    await apiSvc.deactivateMenuItem('m1');

    await apiSvc.listRoutes({ isActive: false, sourceCity: 'Pune' });
    await apiSvc.listOperators({ isActive: true, search: 'Express' });
    await apiSvc.listTrips({ departureDate: '2026-12-10', page: 1, limit: 50 });
    await apiSvc.getTripById('t1', { signal: controller.signal });
    await apiSvc.updateTripFoodConfig('t1', {
      foodPreorderEnabled: true,
      enabledFoodStopIds: ['s1'],
      unrelatedFieldMustBeStripped: 'bad',
    });

    assert.equal(calls[0].config.params.isActive, false);
    assert.equal(calls[0].config.signal, controller.signal);
    assert.equal(calls[2].url, '/food/stops/stop%2Fencoded%20id');
    assert.equal('undefinedIgnored' in calls[2].body, false);
    assert.equal(calls[4].config.params.operatorId, 'null');
    assert.equal(calls[4].config.params.isActive, false);
    assert.equal(calls[5].config.params.operatorId, 'platform');
    assert.equal(calls[6].body.operatorId, null);
    assert.equal(calls[6].body.isAcceptingOrders, false);
    assert.deepEqual(calls[9].config.params, { isAvailable: false, isActive: true });
    assert.equal(calls[10].body.sortOrder, 0);
    assert.equal(calls[10].body.isVegetarian, false);
    assert.equal(calls[13].config.params.isActive, false);
    assert.deepEqual(calls[17].body, {
      foodPreorderEnabled: true,
      enabledFoodStopIds: ['s1'],
    });
  });

  it('calls exact food order management, payment, waiver, and reconciliation endpoints without touching passenger endpoints', async () => {
    const controller = new AbortController();
    const { client, calls } = createMockAxios(async ({ method, url }) => {
      if (method === 'GET' && url === '/food/orders') {
        return {
          status: 200,
          data: {
            success: true,
            data: {
              orders: [{ _id: 'ord1', status: 'pending' }],
              pagination: { total: 1, page: 1, limit: 20, totalPages: 1 },
            },
          },
        };
      }
      if (method === 'PATCH' && url === '/food/orders/ord1/status') {
        return { status: 200, data: { success: true, data: { order: { _id: 'ord1', status: 'accepted' } } } };
      }
      if (method === 'POST' && url === '/food/orders/ord1/payment') {
        return {
          status: 200,
          data: { success: true, data: { order: { _id: 'ord1', paymentStatus: 'paid_at_pickup' }, alreadyPaid: true } },
        };
      }
      if (method === 'POST' && url === '/food/orders/ord1/payment/waive') {
        return {
          status: 200,
          data: { success: true, data: { order: { _id: 'ord1', paymentStatus: 'waived' }, alreadyWaived: false } },
        };
      }
      if (method === 'POST' && url === '/food/orders/reconcile') {
        return {
          status: 200,
          data: {
            success: true,
            data: {
              reconciliation: {
                processedCount: 2,
                continuationActions: ['restart_from_start'],
                retryFromStartRequired: true,
              },
            },
          },
        };
      }
      throw new Error(`Unexpected call: ${method} ${url}`);
    });

    const apiSvc = createFoodManagementApi(client);

    const listRes = await apiSvc.listManagedFoodOrders(
      { operatorId: 'platform', partnerId: 'p1', status: 'pending', tripId: 't1', date: '2026-12-08', page: 1, limit: 20 },
      { signal: controller.signal }
    );
    assert.equal(listRes.data.pagination.totalPages, 1);

    const statusRes = await apiSvc.updateFoodOrderStatus('ord1', { status: 'accepted', reason: ' Confirmed ' });
    assert.equal(statusRes.data.order.status, 'accepted');

    const payRes = await apiSvc.confirmPickupPayment('ord1');
    assert.equal(payRes.data.alreadyPaid, true);

    const waiveRes = await apiSvc.waivePickupPayment('ord1', '  Operator goodwill waiver ');
    assert.equal(waiveRes.data.order.paymentStatus, 'waived');

    const recRes = await apiSvc.reconcileFoodOrders({
      tripId: 't1',
      batchSize: 50,
      maxPages: 5,
      maxDurationMs: 4000,
      retryBeforeCursor: false,
    });
    assert.equal(recRes.data.reconciliation.retryFromStartRequired, true);

    assert.equal(calls[0].config.params.operatorId, 'platform');
    assert.equal(calls[0].config.signal, controller.signal);
    assert.deepEqual(calls[1].body, { status: 'accepted', reason: 'Confirmed' });
    assert.deepEqual(calls[2].body, {});
    assert.deepEqual(calls[3].body, { reason: 'Operator goodwill waiver' });
    assert.deepEqual(calls[4].body, {
      tripId: 't1',
      batchSize: 50,
      maxPages: 5,
      maxDurationMs: 4000,
      retryBeforeCursor: false,
    });
    assert.ok(!calls.some((c) => /\/food\/orders\/[^/]+$/.test(c.url) && c.method === 'GET'));
  });

  it('rejects missing identifiers, flags malformed 200 payloads, marks aborts, and propagates errors without retries', async () => {
    const emptyApi = createFoodManagementApi(createMockAxios(async () => ({})).client);
    await assert.rejects(() => emptyApi.updateFoodStop('', {}), (e) => e.status === 400);
    await assert.rejects(() => emptyApi.deactivateFoodStop('   '), (e) => e.status === 400);
    await assert.rejects(() => emptyApi.updateFoodPartner(null, {}), (e) => e.status === 400);
    await assert.rejects(() => emptyApi.listPartnerMenu(''), (e) => e.status === 400);
    await assert.rejects(() => emptyApi.updateMenuItem('', {}), (e) => e.status === 400);
    await assert.rejects(() => emptyApi.updateTripFoodConfig('', { foodPreorderEnabled: false }), (e) => e.status === 400);
    await assert.rejects(() => emptyApi.confirmPickupPayment(''), (e) => e.status === 400);
    await assert.rejects(() => emptyApi.waivePickupPayment('', 'reason'), (e) => e.status === 400);

    // Malformed success payload
    const malformedApi = createFoodManagementApi(
      createMockAxios(async () => ({ status: 200, data: { success: true, data: { unexpected: true } } })).client
    );
    await assert.rejects(() => malformedApi.listFoodStops(), /Unexpected server response format/);
    await assert.rejects(() => malformedApi.reconcileFoodOrders({}), /Unexpected server response format/);

    // Aborted GET
    const abortApi = createFoodManagementApi(
      createMockAxios(async () => {
        const err = new Error('canceled');
        err.code = 'ERR_CANCELED';
        throw err;
      }).client
    );
    await assert.rejects(
      () => abortApi.listManagedFoodOrders(),
      (err) => err.isAborted === true && err.code === 'ERR_CANCELED'
    );

    // Non-retried HTTP errors across POST/PATCH/DELETE
    for (const statusCode of [400, 401, 403, 404, 409, 429, 503]) {
      const { client, calls } = createMockAxios(async () => {
        const err = new Error('Failed');
        err.response = { status: statusCode, data: { success: false, message: `HTTP ${statusCode}` } };
        throw err;
      });
      const svc = createFoodManagementApi(client);

      await assert.rejects(
        () => svc.updateFoodOrderStatus('ord1', { status: 'accepted' }),
        (err) => err.status === statusCode && err.message === `HTTP ${statusCode}` && err.isAborted === false
      );
      await assert.rejects(
        () => svc.confirmPickupPayment('ord1'),
        (err) => err.status === statusCode
      );
      await assert.rejects(
        () => svc.deactivateMenuItem('m1'),
        (err) => err.status === statusCode
      );
      assert.equal(calls.length, 3, `Expected exact 1 attempt per mutation on HTTP ${statusCode}`);
    }
  });
});
