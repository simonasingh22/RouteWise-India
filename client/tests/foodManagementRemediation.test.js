import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createManagementAsyncCoordinator } from '../src/utils/foodManagementController.js';
import { executeCatalogMutationAndRefresh } from '../src/utils/foodCatalogController.js';
import { executeTripFoodConfigSave } from '../src/utils/tripFoodConfigController.js';
import {
  ORDER_LOCK_PREFIX,
  RECONCILE_LOCK_KEY,
  evaluateOrderUncertaintyResolution,
  executeOrderOperation,
  executeReconciliationStep,
} from '../src/utils/foodOrderOperationsController.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const clientSrcRoot = path.resolve(__dirname, '../src');

const readSource = (relPath) => fs.readFileSync(path.join(clientSrcRoot, relPath), 'utf8');

const createDeferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const ORDER_1_ID = '65f900000000000000000101';
const ORDER_2_ID = '65f900000000000000000102';
const SCOPE_A = 'role:admin|op:all|trip:t1';
const SCOPE_B = 'role:admin|op:all|trip:t2';

describe('Phase 2B.7.7 — F1 Independent Read Channel Coordination', () => {
  it('1. two concurrent channels resolve first-then-second without invalidating each other', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const d1 = createDeferred();
    const d2 = createDeferred();

    const p1 = coord.runRead({ scopeKey: SCOPE_A, channel: 'selector', fetchFn: () => d1.promise });
    const p2 = coord.runRead({ scopeKey: SCOPE_A, channel: 'list', fetchFn: () => d2.promise });

    d1.resolve({ data: { items: ['sel'] } });
    const r1 = await p1;
    d2.resolve({ data: { items: ['list'] } });
    const r2 = await p2;

    assert.equal(r1.ok, true);
    assert.deepEqual(r1.data.items, ['sel']);
    assert.equal(r2.ok, true);
    assert.deepEqual(r2.data.items, ['list']);
  });

  it('2. two concurrent channels resolve second-then-first without invalidating each other', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const d1 = createDeferred();
    const d2 = createDeferred();

    const p1 = coord.runRead({ scopeKey: SCOPE_A, channel: 'selector', fetchFn: () => d1.promise });
    const p2 = coord.runRead({ scopeKey: SCOPE_A, channel: 'list', fetchFn: () => d2.promise });

    d2.resolve({ data: { items: ['list-first'] } });
    const r2 = await p2;
    d1.resolve({ data: { items: ['sel-second'] } });
    const r1 = await p1;

    assert.equal(r2.ok, true);
    assert.equal(r1.ok, true);
    assert.deepEqual(r1.data.items, ['sel-second']);
  });

  it('3. four concurrent channels (FoodOrdersOperationsPage mount pattern) all succeed in arbitrary resolution order', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const dPartners = createDeferred();
    const dTrips = createDeferred();
    const dOps = createDeferred();
    const dOrders = createDeferred();

    const pPartners = coord.runRead({ scopeKey: SCOPE_A, channel: 'partner-selector', fetchFn: () => dPartners.promise });
    const pTrips = coord.runRead({ scopeKey: SCOPE_A, channel: 'trip-selector', fetchFn: () => dTrips.promise });
    const pOps = coord.runRead({ scopeKey: SCOPE_A, channel: 'operator-selector', fetchFn: () => dOps.promise });
    const pOrders = coord.runRead({ scopeKey: SCOPE_A, channel: 'managed-orders-list', fetchFn: () => dOrders.promise });

    dOrders.resolve({ data: { orders: [1] } });
    dOps.resolve({ data: { operators: [2] } });
    dPartners.resolve({ data: { partners: [3] } });
    dTrips.resolve({ data: { trips: [4] } });

    const [rPartners, rTrips, rOps, rOrders] = await Promise.all([pPartners, pTrips, pOps, pOrders]);
    assert.equal(rPartners.ok, true);
    assert.equal(rTrips.ok, true);
    assert.equal(rOps.ok, true);
    assert.equal(rOrders.ok, true);
  });

  it('4. three concurrent channels (FoodStopsManager mount pattern) all succeed', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const dRoutes = createDeferred();
    const dTrips = createDeferred();
    const dStops = createDeferred();

    const pRoutes = coord.runRead({ scopeKey: SCOPE_A, channel: 'route-selector', fetchFn: () => dRoutes.promise });
    const pTrips = coord.runRead({ scopeKey: SCOPE_A, channel: 'operator-trip-selector', fetchFn: () => dTrips.promise });
    const pStops = coord.runRead({ scopeKey: SCOPE_A, channel: 'food-stops-list', fetchFn: () => dStops.promise });

    dStops.resolve({ data: { stops: ['s1'] } });
    dRoutes.resolve({ data: { routes: ['r1'] } });
    dTrips.resolve({ data: { trips: ['t1'] } });

    const [rRoutes, rTrips, rStops] = await Promise.all([pRoutes, pTrips, pStops]);
    assert.equal(rRoutes.ok, true);
    assert.equal(rTrips.ok, true);
    assert.equal(rStops.ok, true);
  });

  it('5. two concurrent channels (TripFoodConfigurationPage mount pattern) both succeed', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const dOps = createDeferred();
    const dTrips = createDeferred();

    const pOps = coord.runRead({ scopeKey: SCOPE_A, channel: 'operator-selector', fetchFn: () => dOps.promise });
    const pTrips = coord.runRead({ scopeKey: SCOPE_A, channel: 'trip-list', fetchFn: () => dTrips.promise });

    dTrips.resolve({ data: { trips: ['tripA'] } });
    dOps.resolve({ data: { operators: ['opA'] } });

    const [rOps, rTrips] = await Promise.all([pOps, pTrips]);
    assert.equal(rOps.ok, true);
    assert.equal(rTrips.ok, true);
  });

  it('6. same-channel newer read supersedes older slow read cleanly with supersededByNewerRead=true', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const slowOld = createDeferred();
    const fastNew = createDeferred();

    const pOld = coord.runRead({ scopeKey: SCOPE_A, channel: 'managed-orders-list', fetchFn: () => slowOld.promise });
    const pNew = coord.runRead({ scopeKey: SCOPE_A, channel: 'managed-orders-list', fetchFn: () => fastNew.promise });

    fastNew.resolve({ data: { page: 2 } });
    const rNew = await pNew;
    slowOld.resolve({ data: { page: 1 } });
    const rOld = await pOld;

    assert.equal(rNew.ok, true);
    assert.equal(rNew.data.page, 2);
    assert.equal(rOld.ok, false);
    assert.equal(rOld.kind, 'stale');
    assert.equal(rOld.supersededByNewerRead, true);
  });

  it('7. same-channel error on superseded read still reports supersededByNewerRead=true', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const slowOld = createDeferred();
    const fastNew = createDeferred();

    const pOld = coord.runRead({ scopeKey: SCOPE_A, channel: 'partner-menu', fetchFn: () => slowOld.promise });
    const pNew = coord.runRead({ scopeKey: SCOPE_A, channel: 'partner-menu', fetchFn: () => fastNew.promise });

    fastNew.resolve({ data: { items: ['new'] } });
    await pNew;
    slowOld.reject({ response: { data: { message: 'boom' } }, message: 'boom' });
    const rOld = await pOld;

    assert.equal(rOld.ok, false);
    assert.equal(rOld.kind, 'stale');
    assert.equal(rOld.supersededByNewerRead, true);
  });

  it('8. selector pagination on selector channel completes without cancelling primary list channel', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const listDef = createDeferred();
    const sel1 = createDeferred();
    const sel2 = createDeferred();

    const pList = coord.runRead({ scopeKey: SCOPE_A, channel: 'managed-orders-list', fetchFn: () => listDef.promise });
    const pSel1 = coord.runRead({ scopeKey: SCOPE_A, channel: 'partner-selector', fetchFn: () => sel1.promise });
    const pSel2 = coord.runRead({ scopeKey: SCOPE_A, channel: 'partner-selector', fetchFn: () => sel2.promise });

    sel2.resolve({ data: { page: 2 } });
    sel1.resolve({ data: { page: 1 } });
    listDef.resolve({ data: { orders: ['o1'] } });

    const [rList, rSel1, rSel2] = await Promise.all([pList, pSel1, pSel2]);
    assert.equal(rList.ok, true);
    assert.equal(rSel2.ok, true);
    assert.equal(rSel1.ok, false);
    assert.equal(rSel1.supersededByNewerRead, true);
  });

  it('9. filter change on primary list invalidates older list read without invalidating unaffected operator-selector', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const oldList = createDeferred();
    const opSel = createDeferred();
    const filteredList = createDeferred();

    const pOldList = coord.runRead({ scopeKey: SCOPE_A, channel: 'managed-orders-list', fetchFn: () => oldList.promise });
    const pOpSel = coord.runRead({ scopeKey: SCOPE_A, channel: 'operator-selector', fetchFn: () => opSel.promise });
    const pFilteredList = coord.runRead({ scopeKey: SCOPE_A, channel: 'managed-orders-list', fetchFn: () => filteredList.promise });

    filteredList.resolve({ data: { filter: 'accepted' } });
    opSel.resolve({ data: { operators: ['op1'] } });
    oldList.resolve({ data: { filter: 'all' } });

    const [rOld, rOp, rNew] = await Promise.all([pOldList, pOpSel, pFilteredList]);
    assert.equal(rOld.ok, false);
    assert.equal(rOld.supersededByNewerRead, true);
    assert.equal(rOp.ok, true);
    assert.equal(rNew.ok, true);
  });

  it('10. setScope invalidates all in-flight channels with supersededByNewerRead=false', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const d1 = createDeferred();
    const d2 = createDeferred();

    const p1 = coord.runRead({ scopeKey: SCOPE_A, channel: 'trip-list', fetchFn: () => d1.promise });
    const p2 = coord.runRead({ scopeKey: SCOPE_A, channel: 'operator-selector', fetchFn: () => d2.promise });

    coord.setScope(SCOPE_B);
    d1.resolve({ data: 1 });
    d2.resolve({ data: 2 });

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, false);
    assert.equal(r1.kind, 'stale');
    assert.equal(r1.supersededByNewerRead, false);
    assert.equal(r2.ok, false);
    assert.equal(r2.supersededByNewerRead, false);
  });

  it('11. deactivate invalidates in-flight reads and marks coordinator unmounted', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const d = createDeferred();
    const p = coord.runRead({ scopeKey: SCOPE_A, channel: 'food-stops-list', fetchFn: () => d.promise });

    coord.deactivate();
    d.resolve({ data: { stops: [] } });
    const res = await p;

    assert.equal(res.ok, false);
    assert.equal(res.supersededByNewerRead, false);
    assert.equal(coord.isCurrent(SCOPE_A), false);
  });

  it('12. StrictMode deactivate then activate invalidates pre-remount reads on the same scope', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const oldRead = createDeferred();
    const pOld = coord.runRead({ scopeKey: SCOPE_A, channel: 'food-partners-list', fetchFn: () => oldRead.promise });

    coord.deactivate();
    coord.activate(SCOPE_A);

    oldRead.resolve({ data: { partners: ['stale'] } });
    const rOld = await pOld;
    assert.equal(rOld.ok, false);
    assert.equal(rOld.supersededByNewerRead, false);

    const freshRead = await coord.runRead({
      scopeKey: SCOPE_A,
      channel: 'food-partners-list',
      fetchFn: async () => ({ data: { partners: ['fresh'] } }),
    });
    assert.equal(freshRead.ok, true);
    assert.deepEqual(freshRead.data.partners, ['fresh']);
  });

  it('13. switching Scope A -> Scope B -> Scope A never resurrects Scope A pre-switch read', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const preSwitchA = createDeferred();
    const pOldA = coord.runRead({ scopeKey: SCOPE_A, channel: 'managed-orders-list', fetchFn: () => preSwitchA.promise });

    coord.setScope(SCOPE_B);
    coord.setScope(SCOPE_A);

    preSwitchA.resolve({ data: { staleFromFirstVisit: true } });
    const rOld = await pOldA;
    assert.equal(rOld.ok, false);
    assert.equal(rOld.kind, 'stale');
  });

  it('14. runMutation bumps globalInvalidationEpoch invalidating older reads and reads started mid-mutation', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const olderRead = createDeferred();
    const mutDef = createDeferred();

    const pOlder = coord.runRead({ scopeKey: SCOPE_A, channel: 'managed-orders-list', fetchFn: () => olderRead.promise });
    const pMut = coord.runMutation({ lockKey: `${ORDER_LOCK_PREFIX}${ORDER_1_ID}`, scopeKey: SCOPE_A, mutateFn: () => mutDef.promise });

    const duringMutRead = createDeferred();
    const pDuring = coord.runRead({ scopeKey: SCOPE_A, channel: 'partner-selector', fetchFn: () => duringMutRead.promise });

    mutDef.resolve({ data: { order: { _id: ORDER_1_ID } } });
    const rMut = await pMut;
    assert.equal(rMut.ok, true);

    olderRead.resolve({ data: 'old' });
    duringMutRead.resolve({ data: 'during' });
    const [rOlder, rDuring] = await Promise.all([pOlder, pDuring]);
    assert.equal(rOlder.ok, false);
    assert.equal(rDuring.ok, false);
  });

  it('15. post-mutation refreshes (order, catalog, trip config) execute on explicit channels and succeed', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);

    const orderRes = await executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID, status: 'pending' },
      actionLabel: 'Accept',
      mutateFn: async () => ({ data: { order: { _id: ORDER_1_ID, status: 'accepted' } } }),
      refreshFn: async () => ({ data: { orders: [{ _id: ORDER_1_ID, status: 'accepted' }] } }),
    });
    assert.equal(orderRes.ok, true);
    assert.equal(orderRes.refreshed, true);

    const catalogRes = await executeCatalogMutationAndRefresh({
      coordinator: coord,
      scopeKey: SCOPE_A,
      lockKey: 'stop:update:s1',
      refreshChannel: 'food-stops-list',
      mutateFn: async () => ({ data: { foodStop: { _id: 's1' } } }),
      refreshFn: async () => ({ data: { foodStops: [{ _id: 's1' }] } }),
    });
    assert.equal(catalogRes.ok, true);
    assert.equal(catalogRes.refreshed, true);

    const TRIP_ID = '65f900000000000000000301';
    const OP_ID = '65f900000000000000000001';
    const tripRes = await executeTripFoodConfigSave({
      coordinator: coord,
      scopeKey: SCOPE_A,
      lockKey: `trip-food-config:${TRIP_ID}`,
      user: { _id: 'uAdmin', role: 'admin' },
      trip: { _id: TRIP_ID, operatorId: OP_ID, status: 'scheduled' },
      draftConfig: { foodPreorderEnabled: false, enabledFoodStopIds: [] },
      loadedStops: [],
      hasMoreStops: false,
      stopsLoaded: true,
      updateTripFoodConfigFn: async () => ({ data: { trip: { _id: TRIP_ID, operatorId: OP_ID, foodPreorderEnabled: false } } }),
      getTripByIdFn: async () => ({ data: { trip: { _id: TRIP_ID, operatorId: OP_ID, foodPreorderEnabled: false } } }),
    });
    assert.equal(tripRes.ok, true);
    assert.equal(tripRes.refreshed, true);
  });

  it('16. independent order mutations run concurrently, default channel backward compatibility holds, and UI callers assign explicit channels + settle loading safely', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const defDefault1 = createDeferred();
    const defDefault2 = createDeferred();

    // Backward-compatible default '__default__' channel behavior
    const pD1 = coord.runRead({ scopeKey: SCOPE_A, fetchFn: () => defDefault1.promise });
    const pD2 = coord.runRead({ scopeKey: SCOPE_A, fetchFn: () => defDefault2.promise });
    defDefault2.resolve({ data: 'second' });
    defDefault1.resolve({ data: 'first' });
    const [rD1, rD2] = await Promise.all([pD1, pD2]);
    assert.equal(rD1.ok, false);
    assert.equal(rD2.ok, true);

    // Concurrent order mutations on separate lockKeys
    const mutA = createDeferred();
    const mutB = createDeferred();
    const pA = coord.runMutation({ lockKey: `${ORDER_LOCK_PREFIX}${ORDER_1_ID}`, scopeKey: SCOPE_A, mutateFn: () => mutA.promise });
    const pB = coord.runMutation({ lockKey: `${ORDER_LOCK_PREFIX}${ORDER_2_ID}`, scopeKey: SCOPE_A, mutateFn: () => mutB.promise });
    mutA.resolve({ data: 'A' });
    mutB.resolve({ data: 'B' });
    const [rA, rB] = await Promise.all([pA, pB]);
    assert.equal(rA.ok, true);
    assert.equal(rB.ok, true);

    // Static check on every production UI caller
    const callers = [
      { file: 'components/admin/food/FoodStopsManager.jsx', channels: ["'route-selector'", "'operator-trip-selector'", "'food-stops-list'"] },
      { file: 'components/admin/food/FoodPartnersManager.jsx', channels: ["'food-stop-selector'", "'operator-selector'", "'food-partners-list'"] },
      { file: 'components/admin/food/FoodMenuManager.jsx', channels: ["'partner-menu'"] },
      { file: 'components/admin/food/TripFoodConfigEditor.jsx', channels: ["'trip-food-stops'", "'trip-detail'"] },
      { file: 'pages/admin/TripFoodConfigurationPage.jsx', channels: ["'operator-selector'", "'trip-list'"] },
      { file: 'pages/admin/FoodOrdersOperationsPage.jsx', channels: ["'partner-selector'", "'trip-selector'", "'operator-selector'", "'managed-orders-list'"] },
    ];
    for (const { file, channels } of callers) {
      const src = readSource(file);
      for (const ch of channels) {
        assert.ok(src.includes(ch), `${file} must specify channel ${ch}`);
      }
      assert.ok(
        src.includes('!res.supersededByNewerRead && coordinator.isCurrent('),
        `${file} must safely clear loading when !res.supersededByNewerRead && coordinator.isCurrent(...)`
      );
    }
  });
});

describe('Phase 2B.7.7 — F2 Bidirectional Order <-> Reconciliation Mutual Exclusion', () => {
  it('1. active reconciliation blocks order status transition (accept/reject/preparing/ready)', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const recDef = createDeferred();
    let orderApiCalled = false;

    const recPromise = executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: () => recDef.promise,
    });

    const opRes = await executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID, status: 'pending' },
      actionLabel: 'Accept',
      mutateFn: async () => {
        orderApiCalled = true;
        return { data: { order: { _id: ORDER_1_ID, status: 'accepted' } } };
      },
    });

    assert.equal(opRes.ok, false);
    assert.equal(opRes.kind, 'blocked_conflict');
    assert.equal(orderApiCalled, false);

    recDef.resolve({ data: { reconciliation: { scanned: 0, updatedCount: 0 } } });
    await recPromise;
  });

  it('2. active reconciliation blocks pay-at-pickup confirmation', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const recDef = createDeferred();
    let paymentApiCalled = false;

    const recPromise = executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: () => recDef.promise,
    });

    const payRes = await executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID, status: 'ready_for_pickup', paymentStatus: 'pending' },
      actionLabel: 'Payment confirmation',
      mutateFn: async () => {
        paymentApiCalled = true;
        return { data: { order: { _id: ORDER_1_ID, paymentStatus: 'paid' } } };
      },
    });

    assert.equal(payRes.ok, false);
    assert.equal(payRes.kind, 'blocked_conflict');
    assert.equal(paymentApiCalled, false);

    recDef.resolve({ data: { reconciliation: {} } });
    await recPromise;
  });

  it('3. active reconciliation blocks payment waiver', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const recDef = createDeferred();
    let waiveApiCalled = false;

    const recPromise = executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: () => recDef.promise,
    });

    const waiveRes = await executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID, status: 'ready_for_pickup', paymentStatus: 'pending' },
      actionLabel: 'Payment waiver',
      mutateFn: async () => {
        waiveApiCalled = true;
        return { data: { order: { _id: ORDER_1_ID, paymentStatus: 'waived' } } };
      },
    });

    assert.equal(waiveRes.ok, false);
    assert.equal(waiveRes.kind, 'blocked_conflict');
    assert.equal(waiveApiCalled, false);

    recDef.resolve({ data: { reconciliation: {} } });
    await recPromise;
  });

  it('4. active reconciliation blocks pickup completion', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const recDef = createDeferred();

    const recPromise = executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: () => recDef.promise,
    });

    const pickupRes = await executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID, status: 'ready_for_pickup', paymentStatus: 'paid' },
      actionLabel: 'Complete pickup',
      mutateFn: async () => ({ data: { order: { _id: ORDER_1_ID, status: 'picked_up' } } }),
    });

    assert.equal(pickupRes.ok, false);
    assert.equal(pickupRes.kind, 'blocked_conflict');

    recDef.resolve({ data: { reconciliation: {} } });
    await recPromise;
  });

  it('5. active order mutation blocks initial reconciliation sweep', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const orderDef = createDeferred();
    let recApiCalled = false;

    const orderPromise = executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID, status: 'pending' },
      mutateFn: () => orderDef.promise,
    });

    const recRes = await executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: async () => {
        recApiCalled = true;
        return { data: { reconciliation: {} } };
      },
    });

    assert.equal(recRes.ok, false);
    assert.equal(recRes.kind, 'blocked_conflict');
    assert.equal(recApiCalled, false);

    orderDef.resolve({ data: { order: { _id: ORDER_1_ID, status: 'accepted' } } });
    await orderPromise;
  });

  it('6. same-tick order mutation followed synchronously by reconciliation blocks reconciliation before await', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const orderDef = createDeferred();
    let recCalled = false;

    const pOrder = executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID },
      mutateFn: () => orderDef.promise,
    });
    const pRec = executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: async () => {
        recCalled = true;
        return { data: { reconciliation: {} } };
      },
    });

    const rRec = await pRec;
    assert.equal(rRec.ok, false);
    assert.equal(rRec.kind, 'blocked_conflict');
    assert.equal(recCalled, false);

    orderDef.resolve({ data: { order: { _id: ORDER_1_ID } } });
    const rOrder = await pOrder;
    assert.equal(rOrder.ok, true);
  });

  it('7. active order mutation blocks reconciliation continuations (restart, retryBeforeCursor, continueAfterCursor)', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const orderDef = createDeferred();

    const pOrder = executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID },
      mutateFn: () => orderDef.promise,
    });

    for (const payload of [
      { limit: 50 },
      { limit: 50, retryBeforeCursor: ORDER_1_ID },
      { limit: 50, afterOrderId: ORDER_1_ID },
    ]) {
      const rCont = await executeReconciliationStep({
        coordinator: coord,
        scopeKey: SCOPE_A,
        requestPayload: payload,
        reconcileFn: async () => ({ data: { reconciliation: {} } }),
      });
      assert.equal(rCont.ok, false);
      assert.equal(rCont.kind, 'blocked_conflict');
    }

    orderDef.resolve({ data: { order: { _id: ORDER_1_ID } } });
    await pOrder;
  });

  it('8. same-tick reconciliation followed synchronously by order operation blocks order operation before await', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const recDef = createDeferred();
    let orderCalled = false;

    const pRec = executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: () => recDef.promise,
    });
    const pOrder = executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID },
      mutateFn: async () => {
        orderCalled = true;
        return { data: { order: { _id: ORDER_1_ID } } };
      },
    });

    const rOrder = await pOrder;
    assert.equal(rOrder.ok, false);
    assert.equal(rOrder.kind, 'blocked_conflict');
    assert.equal(orderCalled, false);

    recDef.resolve({ data: { reconciliation: {} } });
    const rRec = await pRec;
    assert.equal(rRec.ok, true);
  });

  it('9. duplicate concurrent reconciliation call is blocked with blocked_in_flight', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const recDef = createDeferred();

    const p1 = executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: () => recDef.promise,
    });
    const r2 = await executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: async () => ({ data: { reconciliation: {} } }),
    });

    assert.equal(r2.ok, false);
    assert.equal(r2.kind, 'blocked_in_flight');

    recDef.resolve({ data: { reconciliation: {} } });
    await p1;
  });

  it('10. concurrent payment confirm and payment waiver on the same order is blocked with blocked_in_flight', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const payDef = createDeferred();

    const pPay = executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID },
      mutateFn: () => payDef.promise,
    });
    const rWaive = await executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID },
      mutateFn: async () => ({ data: { order: { _id: ORDER_1_ID } } }),
    });

    assert.equal(rWaive.ok, false);
    assert.equal(rWaive.kind, 'blocked_in_flight');

    payDef.resolve({ data: { order: { _id: ORDER_1_ID, paymentStatus: 'paid' } } });
    await pPay;
  });

  it('11. independent orders execute concurrently when reconciliation is idle', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const d1 = createDeferred();
    const d2 = createDeferred();

    const p1 = executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID },
      mutateFn: () => d1.promise,
    });
    const p2 = executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_2_ID },
      mutateFn: () => d2.promise,
    });

    d2.resolve({ data: { order: { _id: ORDER_2_ID, status: 'accepted' } } });
    d1.resolve({ data: { order: { _id: ORDER_1_ID, status: 'accepted' } } });

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
  });

  it('12. reconciliation stays blocked while two order operations run until ALL finish, then succeeds', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const d1 = createDeferred();
    const d2 = createDeferred();

    const p1 = executeOrderOperation({ coordinator: coord, scopeKey: SCOPE_A, order: { _id: ORDER_1_ID }, mutateFn: () => d1.promise });
    const p2 = executeOrderOperation({ coordinator: coord, scopeKey: SCOPE_A, order: { _id: ORDER_2_ID }, mutateFn: () => d2.promise });

    d1.resolve({ data: { order: { _id: ORDER_1_ID } } });
    await p1;

    // d2 is still running -> reconciliation must remain blocked
    const blockedWhileD2 = await executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: async () => ({ data: { reconciliation: {} } }),
    });
    assert.equal(blockedWhileD2.kind, 'blocked_conflict');

    d2.resolve({ data: { order: { _id: ORDER_2_ID } } });
    await p2;

    const allowedAfterAll = await executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: async () => ({ data: { reconciliation: { scanned: 2 } } }),
    });
    assert.equal(allowedAfterAll.ok, true);
  });

  it('13. reconciliation lock releases on API failure and network error so subsequent order actions succeed', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);

    const failRes = await executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: async () => Promise.reject({ response: { status: 500, data: { message: 'Server error' } } }),
    });
    assert.equal(failRes.ok, false);
    assert.equal(coord.isLocked(RECONCILE_LOCK_KEY), false);

    const opRes = await executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID },
      mutateFn: async () => ({ data: { order: { _id: ORDER_1_ID, status: 'accepted' } } }),
    });
    assert.equal(opRes.ok, true);
  });

  it('14. order lock releases on error/unexpected state so subsequent reconciliation succeeds', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);

    const failOrder = await executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID },
      mutateFn: async () => ({ data: { order: { _id: 'wrong-id' } } }),
    });
    assert.equal(failOrder.ok, false);
    assert.equal(coord.hasLockedPrefix(ORDER_LOCK_PREFIX), false);

    const recRes = await executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: async () => ({ data: { reconciliation: { scanned: 1 } } }),
    });
    assert.equal(recRes.ok, true);
  });

  it('15. rejected conflicting reconciliation never releases an active order lock', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const orderDef = createDeferred();

    const pOrder = executeOrderOperation({ coordinator: coord, scopeKey: SCOPE_A, order: { _id: ORDER_1_ID }, mutateFn: () => orderDef.promise });
    const rBlocked = await executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: async () => ({ data: { reconciliation: {} } }),
    });
    assert.equal(rBlocked.kind, 'blocked_conflict');
    assert.equal(coord.isLocked(`${ORDER_LOCK_PREFIX}${ORDER_1_ID}`), true);

    orderDef.resolve({ data: { order: { _id: ORDER_1_ID } } });
    await pOrder;
    assert.equal(coord.isLocked(`${ORDER_LOCK_PREFIX}${ORDER_1_ID}`), false);
  });

  it('16. rejected conflicting order op never releases active reconciliation lock', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const recDef = createDeferred();

    const pRec = executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: () => recDef.promise,
    });
    const rBlocked = await executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID },
      mutateFn: async () => ({ data: { order: { _id: ORDER_1_ID } } }),
    });
    assert.equal(rBlocked.kind, 'blocked_conflict');
    assert.equal(coord.isLocked(RECONCILE_LOCK_KEY), true);

    recDef.resolve({ data: { reconciliation: {} } });
    await pRec;
    assert.equal(coord.isLocked(RECONCILE_LOCK_KEY), false);
  });

  it('17. token-owned lock: old generation finally block cannot release a newer generation lock after deactivate/activate', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const oldDef = createDeferred();

    const pOld = coord.runMutation({
      lockKey: RECONCILE_LOCK_KEY,
      scopeKey: SCOPE_A,
      mutateFn: () => oldDef.promise,
    });

    coord.deactivate();
    coord.activate(SCOPE_A);

    const newDef = createDeferred();
    const pNew = coord.runMutation({
      lockKey: RECONCILE_LOCK_KEY,
      scopeKey: SCOPE_A,
      mutateFn: () => newDef.promise,
    });

    assert.equal(coord.isLocked(RECONCILE_LOCK_KEY), true);
    oldDef.resolve({ data: { old: true } });
    await pOld;

    // Must STILL be locked by new generation's lockToken!
    assert.equal(coord.isLocked(RECONCILE_LOCK_KEY), true);

    newDef.resolve({ data: { new: true } });
    const rNew = await pNew;
    assert.equal(rNew.ok, true);
    assert.equal(coord.isLocked(RECONCILE_LOCK_KEY), false);
  });

  it('18. blocked operations never invoke mutateFn, reconcileFn, or refreshFn (zero API calls, zero auto retries)', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    const recDef = createDeferred();
    let recCalls = 0;
    let mutateCalls = 0;
    let refreshCalls = 0;

    const pRec = executeReconciliationStep({
      coordinator: coord,
      scopeKey: SCOPE_A,
      requestPayload: { limit: 50 },
      reconcileFn: () => {
        recCalls += 1;
        return recDef.promise;
      },
      refreshFn: async () => ({ data: { orders: [] } }),
    });

    const rBlocked = await executeOrderOperation({
      coordinator: coord,
      scopeKey: SCOPE_A,
      order: { _id: ORDER_1_ID },
      mutateFn: async () => {
        mutateCalls += 1;
        return { data: { order: { _id: ORDER_1_ID } } };
      },
      refreshFn: async () => {
        refreshCalls += 1;
        return { data: { orders: [] } };
      },
    });

    assert.equal(rBlocked.kind, 'blocked_conflict');
    assert.equal(recCalls, 1);
    assert.equal(mutateCalls, 0);
    assert.equal(refreshCalls, 0);

    recDef.resolve({ data: { reconciliation: {} } });
    await pRec;
    assert.equal(mutateCalls, 0);
  });

  it('19. synchronous lock state inspection reflects acquire and release immediately without async delay', async () => {
    const coord = createManagementAsyncCoordinator(SCOPE_A);
    assert.equal(coord.hasLockedPrefix(ORDER_LOCK_PREFIX), false);
    assert.equal(coord.isLocked(RECONCILE_LOCK_KEY), false);

    const def = createDeferred();
    const pOrder = coord.runMutation({ lockKey: `${ORDER_LOCK_PREFIX}${ORDER_1_ID}`, scopeKey: SCOPE_A, mutateFn: () => def.promise });
    assert.equal(coord.hasLockedPrefix(ORDER_LOCK_PREFIX), true);
    assert.equal(coord.isLocked(`${ORDER_LOCK_PREFIX}${ORDER_1_ID}`), true);

    def.resolve({ data: {} });
    await pOrder;
    assert.equal(coord.hasLockedPrefix(ORDER_LOCK_PREFIX), false);
    assert.equal(coord.isLocked(`${ORDER_LOCK_PREFIX}${ORDER_1_ID}`), false);
  });

  it('20. UI wiring verifies bidirectional controls across FoodOrdersOperationsPage, ManagedFoodOrderDetails, ManagedFoodOrderActions, and FoodReconciliationPanel', () => {
    const pageSrc = readSource('pages/admin/FoodOrdersOperationsPage.jsx');
    const detailsSrc = readSource('components/admin/food/ManagedFoodOrderDetails.jsx');
    const actionsSrc = readSource('components/admin/food/ManagedFoodOrderActions.jsx');
    const panelSrc = readSource('components/admin/food/FoodReconciliationPanel.jsx');

    assert.ok(pageSrc.includes('reconcileActive'), 'FoodOrdersOperationsPage tracks reconcileActive');
    assert.ok(pageSrc.includes('onRunningChange={setReconcileActive}'), 'FoodOrdersOperationsPage wires onRunningChange to FoodReconciliationPanel');
    assert.ok(pageSrc.includes('ordersBusy={ordersBusy}'), 'FoodOrdersOperationsPage passes ordersBusy to FoodReconciliationPanel');

    assert.ok(detailsSrc.includes('reconcileActive = false'), 'ManagedFoodOrderDetails accepts reconcileActive');
    assert.ok(actionsSrc.includes('reconcileActive = false'), 'ManagedFoodOrderActions accepts reconcileActive');
    assert.ok(actionsSrc.includes('const busy = isLocked || submitting || isUncertainBlocked || reconcileActive;'), 'ManagedFoodOrderActions includes reconcileActive in busy');

    assert.ok(panelSrc.includes('hasLockedPrefix(ORDER_LOCK_PREFIX)'), 'FoodReconciliationPanel checks synchronous coordinator order lock prefix');
    assert.ok(panelSrc.includes('disabled={running || ordersBusy}'), 'FoodReconciliationPanel disables sweep and continuation actions when ordersBusy or running');
  });
});

describe('Phase 2B.7.7 — F3 & F4 Remediation Checks', () => {
  it('F3: FoodManagementLandingPage unavailable-subroute notice uses accurate 404 wording without upcoming phase labels and preserves all /admin/food/* links', () => {
    const landingSrc = readSource('pages/admin/FoodManagementLandingPage.jsx');
    const helpersSrc = readSource('utils/foodManagementHelpers.js');
    const subrouteSectionStart = landingSrc.indexOf('{unavailableSubroute ? (');
    const subrouteSectionEnd = landingSrc.indexOf(') : null}', subrouteSectionStart);
    const subrouteBanner = landingSrc.slice(subrouteSectionStart, subrouteSectionEnd);

    assert.ok(
      subrouteBanner.includes('Food Management Page Not Found'),
      'FoodManagementLandingPage should show accurate unavailable-subroute heading'
    );
    assert.ok(
      subrouteBanner.includes('does not exist. Choose an available management module below.'),
      'FoodManagementLandingPage should show accurate non-existent subroute notice'
    );
    assert.equal(subrouteBanner.includes('upcoming'), false);
    assert.equal(subrouteBanner.includes('2B.7.3'), false);
    assert.equal(subrouteBanner.includes('2B.7.4'), false);
    assert.equal(subrouteBanner.includes('2B.7.5'), false);

    assert.ok(subrouteBanner.includes('to="/admin/food"'));
    assert.ok(subrouteBanner.includes('to="/admin"'));
    for (const subroute of ['/admin/food/orders', '/admin/food/catalog', '/admin/food/trips']) {
      assert.ok(helpersSrc.includes(subroute), `Preserves module route ${subroute}`);
    }
  });

  it('F4: evaluateOrderUncertaintyResolution avoids causal wording when refreshed order matches intended state and keeps missing orders unresolved', () => {
    const matchRes = evaluateOrderUncertaintyResolution({
      expectedStatus: 'accepted',
      refreshedOrders: [{ _id: ORDER_1_ID, status: 'accepted', paymentStatus: 'pending' }],
      orderId: ORDER_1_ID,
    });
    assert.equal(matchRes.resolved, true);
    assert.equal(matchRes.outcome, 'matched');
    assert.equal(
      matchRes.message,
      'The refreshed order matches the intended state. The outcome of the earlier interrupted request cannot be independently confirmed.'
    );

    const missingRes = evaluateOrderUncertaintyResolution({
      expectedStatus: 'accepted',
      refreshedOrders: [{ _id: ORDER_2_ID, status: 'accepted', paymentStatus: 'pending' }],
      orderId: ORDER_1_ID,
    });
    assert.equal(missingRes.resolved, false);
    assert.equal(missingRes.outcome, 'not_in_view');
  });

  it('F4: FoodOrdersOperationsPage evaluates uncertainty resolution in pure helper outside setUncertainByOrderId updater', () => {
    const pageSrc = readSource('pages/admin/FoodOrdersOperationsPage.jsx');
    assert.ok(pageSrc.includes('const syncAfterOrdersLoaded ='), 'FoodOrdersOperationsPage uses syncAfterOrdersLoaded outside updater');
    const updaterStart = pageSrc.indexOf('setUncertainByOrderId((prev) =>');
    if (updaterStart !== -1) {
      const updaterSlice = pageSrc.slice(updaterStart, updaterStart + 500);
      assert.equal(updaterSlice.includes('setActionBanner('), false, 'Must not call setActionBanner inside state updater');
    }
  });
});
