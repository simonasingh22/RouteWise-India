import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import defaultFoodApi, { createFoodApi } from '../src/services/foodApi.js';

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
  };
  return { client, calls };
};

describe('Phase 2B.6.2 Passenger Food API Service', () => {
  it('exports ready-to-use default methods wired without immediate network activity', () => {
    assert.equal(typeof defaultFoodApi.getPassengerFoodOptions, 'function');
    assert.equal(typeof defaultFoodApi.createFoodOrder, 'function');
    assert.equal(typeof defaultFoodApi.listMyFoodOrders, 'function');
    assert.equal(typeof defaultFoodApi.getMyFoodOrderById, 'function');
    assert.equal(typeof defaultFoodApi.cancelMyFoodOrder, 'function');
  });

  it('calls exact endpoints, forwards AbortController signals and query params, and extracts response data', async () => {
    const controller = new AbortController();
    const { client, calls } = createMockAxios(async ({ method, url }) => {
      if (method === 'GET' && url.includes('/options')) {
        return { status: 200, data: { success: true, message: 'OK', data: { foodPreorderEnabled: true, stops: [] } } };
      }
      if (method === 'GET' && url === '/food/orders/my-orders') {
        return { status: 200, data: { success: true, message: 'Listed', data: { orders: [], pagination: { total: 0, page: 1, limit: 10, totalPages: 1 } } } };
      }
      if (method === 'GET' && url === '/food/orders/ord123') {
        return { status: 200, data: { success: true, message: 'Found', data: { order: { _id: 'ord123' } } } };
      }
      if (method === 'POST' && url === '/food/orders') {
        return { status: 201, data: { success: true, message: 'Created', data: { order: { _id: 'ordNew' }, idempotentReplay: false } } };
      }
      if (method === 'POST' && url === '/food/orders/ord123/cancel') {
        return { status: 200, data: { success: true, message: 'Cancelled', data: { order: { _id: 'ord123', status: 'cancelled' } } } };
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const foodApi = createFoodApi(client);

    const optRes = await foodApi.getPassengerFoodOptions('book1', { signal: controller.signal });
    assert.equal(optRes.data.foodPreorderEnabled, true);

    const listRes = await foodApi.listMyFoodOrders(
      { bookingId: 'book1', status: 'pending', page: 2, limit: 10, ignored: '' },
      { signal: controller.signal }
    );
    assert.equal(listRes.data.pagination.total, 0);

    const detailRes = await foodApi.getMyFoodOrderById('ord123', { signal: controller.signal });
    assert.equal(detailRes.data.order._id, 'ord123');

    const payload = {
      bookingId: 'book1',
      foodStopId: 'stop1',
      partnerId: 'part1',
      items: [{ menuItemId: 'm1', quantity: 2 }],
      paymentMethod: 'pay_at_pickup',
      idempotencyKey: 'idem-1',
    };
    const createRes = await foodApi.createFoodOrder(payload);
    assert.equal(createRes.data.order._id, 'ordNew');

    const cancelRes = await foodApi.cancelMyFoodOrder('ord123', '  Changed plans ');
    assert.equal(cancelRes.data.order.status, 'cancelled');

    await foodApi.cancelMyFoodOrder('ord123');

    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].url, '/food/bookings/book1/options');
    assert.equal(calls[0].config.signal, controller.signal);

    assert.equal(calls[1].method, 'GET');
    assert.equal(calls[1].url, '/food/orders/my-orders');
    assert.deepEqual(calls[1].config.params, {
      bookingId: 'book1',
      status: 'pending',
      page: 2,
      limit: 10,
    });
    assert.equal(calls[1].config.signal, controller.signal);

    assert.equal(calls[2].url, '/food/orders/ord123');
    assert.equal(calls[2].config.signal, controller.signal);

    assert.equal(calls[3].method, 'POST');
    assert.equal(calls[3].url, '/food/orders');
    assert.deepEqual(calls[3].body, payload);

    assert.equal(calls[4].url, '/food/orders/ord123/cancel');
    assert.deepEqual(calls[4].body, { reason: 'Changed plans' });

    assert.deepEqual(calls[5].body, {});
  });

  it('propagates 400, 401, 404, 409, 429, 5xx errors cleanly without auto-retrying POST requests', async () => {
    for (const statusCode of [400, 401, 404, 409, 429, 503]) {
      const { client, calls } = createMockAxios(async () => {
        const err = new Error('Request failed');
        err.response = {
          status: statusCode,
          data: { success: false, message: `Server status ${statusCode}` },
        };
        throw err;
      });
      const foodApi = createFoodApi(client);

      await assert.rejects(
        () => foodApi.createFoodOrder({ bookingId: 'b1' }),
        (err) => err.status === statusCode && err.message === `Server status ${statusCode}` && err.isAborted === false
      );
      assert.equal(calls.length, 1, `POST must never retry on ${statusCode}`);
    }
  });

  it('marks aborted GET requests with isAborted: true and rejects missing identifiers locally', async () => {
    const { client } = createMockAxios(async () => {
      const err = new Error('canceled');
      err.code = 'ERR_CANCELED';
      err.name = 'CanceledError';
      throw err;
    });
    const foodApi = createFoodApi(client);

    await assert.rejects(
      () => foodApi.getPassengerFoodOptions('b1'),
      (err) => err.isAborted === true && err.code === 'ERR_CANCELED'
    );

    await assert.rejects(
      () => foodApi.getPassengerFoodOptions('   '),
      (err) => err.status === 400
    );
    await assert.rejects(
      () => foodApi.getMyFoodOrderById(''),
      (err) => err.status === 400
    );
    await assert.rejects(
      () => foodApi.cancelMyFoodOrder(''),
      (err) => err.status === 400
    );
  });
});
