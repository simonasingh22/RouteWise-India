import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFoodManagementApi } from '../src/services/foodManagementApi.js';
import { createManagementAsyncCoordinator } from '../src/utils/foodManagementController.js';
import {
  canUserManageFoodPartner,
  normalizeManagementPagination,
  shouldShowOperatorOwnershipSelector,
  validateFoodPartnerPayload,
  validateFoodStopPayload,
  validateMenuItemPayload,
} from '../src/utils/foodManagementHelpers.js';
import {
  annotateRoutesForUser,
  buildCatalogScopeKey,
  executeCatalogMutationAndRefresh,
  filterMenuItemsLocally,
  formatOwnershipBadge,
  isUncertainMutationFailure,
  mergeUniqueById,
  resolvePostMutationPage,
} from '../src/utils/foodCatalogController.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_SRC_DIR = path.resolve(__dirname, '../src');

const ID_1 = '65f910000000000000000001';
const ID_2 = '65f910000000000000000002';
const ID_3 = '65f910000000000000000003';
const ID_4 = '65f910000000000000000004';
const ROUTE_A = '65f92000000000000000000a';
const ROUTE_B = '65f92000000000000000000b';
const STOP_1 = '65f930000000000000000011';
const PARTNER_1 = '65f940000000000000000021';
const ITEM_1 = '65f950000000000000000031';

const ADMIN_USER = { _id: 'uAdmin', role: 'admin' };
const OP_A_USER = {
  _id: 'uOpA',
  role: 'operator',
  operatorId: { _id: ID_1, name: 'GreenLine Travels' },
};
const OP_B_USER = { _id: 'uOpB', role: 'operator', operatorId: ID_2 };

const SAMPLE_ROUTES = [
  {
    _id: ROUTE_A,
    routeName: 'Delhi -> Jaipur',
    origin: 'Delhi',
    destination: 'Jaipur',
    isActive: true,
    stops: [
      { stopName: 'Delhi ISBT', order: 1 },
      { stopName: 'Neemrana Highway Plaza', order: 2 },
      { stopName: 'Jaipur Sindhi Camp', order: 3 },
    ],
  },
  {
    _id: ROUTE_B,
    routeName: 'Pune -> Mumbai',
    origin: 'Pune',
    destination: 'Mumbai',
    isActive: true,
    stops: [{ stopName: 'Lonavala Food Mall', order: 2 }],
  },
];

function createStubHttpClient(responses = []) {
  const calls = [];
  let idx = 0;

  const request = (method) => async (url, dataOrConfig, maybeConfig) => {
    calls.push({ method, url, dataOrConfig, maybeConfig });
    const next = responses[idx] ?? responses[responses.length - 1];
    idx += 1;
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next({ method, url, dataOrConfig, maybeConfig }) : next;
  };

  return {
    calls,
    client: {
      get: request('get'),
      post: request('post'),
      put: request('put'),
      patch: request('patch'),
      delete: request('delete'),
    },
  };
}

describe('Phase 2B.7.3 Admin/Operator Food Catalog Management', () => {
  describe('1. Food Stops: route-grounded selection, validation, and lifecycle', () => {
    it('grounds stop creation strictly on active route stops and enforces bounds', () => {
      const ok = validateFoodStopPayload(
        {
          routeId: ROUTE_A,
          stopName: 'Neemrana Highway Plaza',
          stopOrder: 2,
          landmark: 'Near Fuel Bay 2',
          cutoffMinutesBeforeStop: 45,
          pickupInstructions: 'Show booking PNR at counter.',
        },
        { route: SAMPLE_ROUTES[0], isUpdate: false }
      );
      assert.equal(ok.isValid, true);
      assert.equal(ok.payload.routeId, ROUTE_A);
      assert.equal(ok.payload.stopOrder, 2);
      assert.equal(ok.payload.cutoffMinutesBeforeStop, 45);

      const mismatchStop = validateFoodStopPayload(
        {
          routeId: ROUTE_A,
          stopName: 'Arbitrary Highway Dhaba',
          stopOrder: 2,
          cutoffMinutesBeforeStop: 30,
        },
        { route: SAMPLE_ROUTES[0], isUpdate: false }
      );
      assert.equal(mismatchStop.isValid, false);
      assert.ok(mismatchStop.errors.stop);

      const inactiveRouteStop = validateFoodStopPayload(
        {
          routeId: ROUTE_A,
          stopName: 'Neemrana Highway Plaza',
          stopOrder: 2,
          cutoffMinutesBeforeStop: 30,
        },
        { route: { ...SAMPLE_ROUTES[0], isActive: false }, isUpdate: false }
      );
      assert.equal(inactiveRouteStop.isValid, false);

      const badBounds = validateFoodStopPayload(
        {
          routeId: ROUTE_A,
          stopName: 'Neemrana Highway Plaza',
          stopOrder: 2,
          cutoffMinutesBeforeStop: 361,
          landmark: 'L'.repeat(201),
          pickupInstructions: 'P'.repeat(301),
        },
        { route: SAMPLE_ROUTES[0], isUpdate: false }
      );
      assert.equal(badBounds.isValid, false);
      assert.ok(badBounds.errors.cutoffMinutesBeforeStop);
      assert.ok(badBounds.errors.landmark);
      assert.ok(badBounds.errors.pickupInstructions);
    });

    it('annotates authorized routes for operators from company trips while keeping admin global', () => {
      const adminRoutes = annotateRoutesForUser(SAMPLE_ROUTES, ADMIN_USER, []);
      assert.equal(adminRoutes.every((r) => r.operatorAuthorized === true), true);

      const opRoutes = annotateRoutesForUser(SAMPLE_ROUTES, OP_A_USER, [{ routeId: ROUTE_B }]);
      assert.equal(opRoutes.find((r) => r._id === ROUTE_A)?.operatorAuthorized, false);
      assert.equal(opRoutes.find((r) => r._id === ROUTE_B)?.operatorAuthorized, true);
    });

    it('keeps routeId immutable on stop update and supports filter queries, deactivate, and reactivate', async () => {
      const { calls, client } = createStubHttpClient([
        {
          data: {
            success: true,
            data: { foodStops: [{ _id: STOP_1 }], pagination: { total: 1, page: 1, limit: 20, pages: 1 } },
          },
        },
        { data: { success: true, data: { foodStop: { _id: STOP_1, cutoffMinutesBeforeStop: 40 } } } },
        { data: { success: true, data: { foodStop: { _id: STOP_1, isActive: false } } } },
        { data: { success: true, data: { foodStop: { _id: STOP_1, isActive: true } } } },
      ]);
      const api = createFoodManagementApi(client);

      const listRes = await api.listFoodStops({
        routeId: ROUTE_A,
        search: 'Neemrana',
        isActive: 'all',
        page: 1,
        limit: 20,
      });
      assert.equal(listRes.data.foodStops.length, 1);
      assert.deepEqual(calls[0].dataOrConfig.params, {
        routeId: ROUTE_A,
        search: 'Neemrana',
        page: 1,
        limit: 20,
      });

      const editValid = validateFoodStopPayload(
        {
          routeId: ROUTE_A,
          stopName: 'Neemrana Highway Plaza',
          cutoffMinutesBeforeStop: 40,
        },
        { isUpdate: true }
      );
      assert.equal(editValid.isValid, true);
      assert.equal('routeId' in editValid.payload, false);

      await api.updateFoodStop(STOP_1, editValid.payload);
      assert.equal(calls[1].method, 'patch');

      await api.deactivateFoodStop(STOP_1);
      assert.equal(calls[2].method, 'delete');
      assert.equal(calls[2].url, `/food/stops/${STOP_1}`);

      await api.updateFoodStop(STOP_1, { isActive: true });
      assert.equal(calls[3].method, 'patch');
      assert.deepEqual(calls[3].dataOrConfig, { isActive: true });
    });
  });

  describe('2. Food Partners: hybrid ownership, validation, pause/resume & reactivation', () => {
    it('enforces hybrid Admin vs Operator ownership permissions and badges', () => {
      assert.equal(shouldShowOperatorOwnershipSelector(ADMIN_USER), true);
      assert.equal(shouldShowOperatorOwnershipSelector(OP_A_USER), false);

      const platformPartner = { _id: PARTNER_1, name: 'Highway Express', operatorId: null };
      const opAPartner = {
        _id: PARTNER_1,
        name: 'GreenLine Kitchen',
        operatorId: { _id: ID_1, name: 'GreenLine Travels' },
      };
      const opBPartner = { _id: PARTNER_1, name: 'RedBus Diner', operatorId: ID_2 };

      assert.equal(canUserManageFoodPartner(ADMIN_USER, platformPartner).allowed, true);
      assert.equal(canUserManageFoodPartner(OP_A_USER, platformPartner).allowed, false);
      assert.equal(canUserManageFoodPartner(OP_A_USER, opAPartner).allowed, true);
      assert.equal(canUserManageFoodPartner(OP_A_USER, opBPartner).allowed, false);
      assert.equal(canUserManageFoodPartner(OP_B_USER, opBPartner).allowed, true);

      assert.deepEqual(formatOwnershipBadge(platformPartner), {
        label: 'Platform-Wide',
        badgeClass: 'badge-gold',
      });
      assert.deepEqual(formatOwnershipBadge(opAPartner), {
        label: 'GreenLine Travels',
        badgeClass: 'badge-green',
      });
    });

    it('validates partner payload including overnight 24h hours and inactive acceptance invariant', () => {
      const adminPlatform = validateFoodPartnerPayload(
        {
          foodStopId: STOP_1,
          operatorId: '',
          name: 'Night Dhaba',
          contactPhone: '9876543210',
          operatingHours: { openTime: '21:00', closeTime: '04:00' },
          prepLeadMinutes: 25,
          isAcceptingOrders: true,
        },
        { isUpdate: false, user: ADMIN_USER }
      );
      assert.equal(adminPlatform.isValid, true);
      assert.equal(adminPlatform.payload.operatorId, null);

      const opCreate = validateFoodPartnerPayload(
        {
          foodStopId: STOP_1,
          operatorId: ID_2, // ignored for non-admin user; backend forces company ownership
          name: 'GreenLine Cafe',
          contactPhone: '9876543210',
          operatingHours: { openTime: '08:00', closeTime: '22:00' },
          prepLeadMinutes: 15,
          isAcceptingOrders: true,
        },
        { isUpdate: false, user: OP_A_USER }
      );
      assert.equal(opCreate.isValid, true);
      assert.equal('operatorId' in opCreate.payload, false);

      const inactiveEdit = validateFoodPartnerPayload(
        {
          name: 'Night Dhaba',
          isActive: false,
          isAcceptingOrders: true,
          prepLeadMinutes: 20,
        },
        { isUpdate: true, user: ADMIN_USER }
      );
      assert.equal(inactiveEdit.isValid, true);
      assert.equal(inactiveEdit.payload.isActive, false);
      assert.equal(inactiveEdit.payload.isAcceptingOrders, false);

      const invalidPartner = validateFoodPartnerPayload(
        {
          foodStopId: STOP_1,
          name: 'A',
          contactPhone: '1234567890',
          operatingHours: { openTime: '25:00', closeTime: '22:00' },
          prepLeadMinutes: 4,
        },
        { isUpdate: false, user: ADMIN_USER }
      );
      assert.equal(invalidPartner.isValid, false);
      assert.ok(invalidPartner.errors.name);
      assert.ok(invalidPartner.errors.contactPhone);
      assert.ok(invalidPartner.errors.operatingHours);
      assert.ok(invalidPartner.errors.prepLeadMinutes);
    });

    it('supports pause/resume orders, soft delete, and reactivation without N+1 menu fetches', async () => {
      const { calls, client } = createStubHttpClient([
        {
          data: {
            success: true,
            data: {
              partners: [{ _id: PARTNER_1, name: 'Cafe One', isActive: true, isAcceptingOrders: true }],
              pagination: { total: 1, page: 1, limit: 20, totalPages: 1 },
            },
          },
        },
        { data: { success: true, data: { partner: { _id: PARTNER_1, isAcceptingOrders: false } } } },
        { data: { success: true, data: { partner: { _id: PARTNER_1, isActive: false } } } },
        {
          data: {
            success: true,
            data: { partner: { _id: PARTNER_1, isActive: true, isAcceptingOrders: false } },
          },
        },
      ]);
      const api = createFoodManagementApi(client);

      const listed = await api.listFoodPartners({ isActive: 'all', page: 1, limit: 20 });
      assert.equal(listed.data.partners.length, 1);
      assert.equal(
        calls.some((c) => c.url.includes('/menu')),
        false,
        'Listing partners must NOT trigger N+1 menu fetches'
      );

      await api.updateFoodPartner(PARTNER_1, { isAcceptingOrders: false });
      assert.deepEqual(calls[1].dataOrConfig, { isAcceptingOrders: false });

      await api.deactivateFoodPartner(PARTNER_1);
      assert.equal(calls[2].method, 'delete');

      await api.updateFoodPartner(PARTNER_1, { isActive: true });
      assert.deepEqual(calls[3].dataOrConfig, { isActive: true });
    });
  });

  describe('3. Partner Menu Management: scoped read, local category filter, validation & mutations', () => {
    it('fetches unpaginated menu only on explicit partner selection and filters category locally', async () => {
      const rawItems = [
        { _id: ITEM_1, name: 'Veg Thali', category: 'meals', price: 180, isActive: true, isAvailable: true },
        { _id: ID_3, name: 'Masala Chai', category: 'beverages', price: 30, isActive: true, isAvailable: true },
        { _id: ID_4, name: 'Samosa', category: 'snacks', price: 40, isActive: false, isAvailable: false },
      ];
      const { calls, client } = createStubHttpClient([
        { data: { success: true, data: { menuItems: rawItems } } },
      ]);
      const api = createFoodManagementApi(client);

      const res = await api.listPartnerMenu(PARTNER_1, { isActive: true });
      assert.equal(res.data.menuItems.length, 3);
      assert.equal(calls[0].url, `/food/partners/${PARTNER_1}/menu`);
      assert.deepEqual(calls[0].dataOrConfig.params, { isActive: true });

      assert.equal(filterMenuItemsLocally(rawItems, 'all').length, 3);
      assert.deepEqual(
        filterMenuItemsLocally(rawItems, 'BEVERAGES').map((i) => i.name),
        ['Masala Chai']
      );
    });

    it('validates menu item bounds, price, sortOrder, and inactive availability consistency', () => {
      const valid = validateMenuItemPayload({
        name: 'Paneer Paratha Combo',
        description: 'Served hot with curd & pickle',
        category: 'meals',
        price: 160,
        isVegetarian: true,
        isAvailable: true,
        maxQuantityPerOrder: 5,
        sortOrder: 0,
      });
      assert.equal(valid.isValid, true);

      const contradictoryInactive = validateMenuItemPayload(
        {
          name: 'Old Combo',
          category: 'combos',
          price: 200,
          isActive: false,
          isAvailable: true,
        },
        { isUpdate: true }
      );
      assert.equal(contradictoryInactive.isValid, false);
      assert.ok(contradictoryInactive.errors.isAvailable);

      const forcedInactive = validateMenuItemPayload(
        {
          name: 'Old Combo',
          category: 'combos',
          price: 200,
          isActive: false,
        },
        { isUpdate: true }
      );
      assert.equal(forcedInactive.isValid, true);
      assert.equal(forcedInactive.payload.isActive, false);
      assert.equal(forcedInactive.payload.isAvailable, false);

      const invalid = validateMenuItemPayload({
        name: 'X',
        category: 'invalid_category',
        price: 0,
        maxQuantityPerOrder: 21,
        sortOrder: -2,
      });
      assert.equal(invalid.isValid, false);
      assert.ok(invalid.errors.name);
      assert.ok(invalid.errors.category);
      assert.ok(invalid.errors.price);
      assert.ok(invalid.errors.maxQuantityPerOrder);
      assert.ok(invalid.errors.sortOrder);
    });
  });

  describe('4. Request lifecycle: concurrency locks, scope isolation & uncertain outcomes', () => {
    it('prevents concurrent duplicate mutations and discards stale scope transitions cleanly', async () => {
      const coord = createManagementAsyncCoordinator();
      const scopeA = buildCatalogScopeKey(OP_A_USER);
      const scopeB = buildCatalogScopeKey(OP_B_USER);
      coord.setScope(scopeA);

      let releaseFirst;
      const firstPromise = executeCatalogMutationAndRefresh({
        coordinator: coord,
        lockKey: `stop:${STOP_1}`,
        scopeKey: scopeA,
        mutateFn: () =>
          new Promise((resolve) => {
            releaseFirst = () => resolve({ data: { _id: STOP_1 } });
          }),
        refreshFn: async () => ({ data: { foodStops: [{ _id: STOP_1 }], pagination: { total: 1 } } }),
      });

      const duplicateAttempt = await executeCatalogMutationAndRefresh({
        coordinator: coord,
        lockKey: `stop:${STOP_1}`,
        scopeKey: scopeA,
        mutateFn: async () => ({ data: {} }),
      });
      assert.equal(duplicateAttempt.kind, 'blocked_in_flight');
      assert.equal(duplicateAttempt.mutationCommitted, false);

      coord.setScope(scopeB);
      releaseFirst();
      const firstResult = await firstPromise;
      assert.equal(firstResult.kind, 'stale_scope');
    });

    it('separates uncertain 5xx/network errors, mutation failures, and mutation-ok + refresh-failed', async () => {
      const coord = createManagementAsyncCoordinator();
      const scope = buildCatalogScopeKey(ADMIN_USER);
      coord.setScope(scope);

      assert.equal(isUncertainMutationFailure({ status: 503, message: 'Service Unavailable' }), true);
      assert.equal(isUncertainMutationFailure({ status: null, message: 'Network Timeout' }), true);
      assert.equal(isUncertainMutationFailure({ status: 400, message: 'Validation failed' }), false);

      const uncertain = await executeCatalogMutationAndRefresh({
        coordinator: coord,
        lockKey: `partner:create`,
        scopeKey: scope,
        mutateFn: async () => {
          throw Object.assign(new Error('Bad Gateway'), { status: 502 });
        },
      });
      assert.equal(uncertain.ok, false);
      assert.equal(uncertain.kind, 'mutation_error');
      assert.equal(uncertain.mutationCommitted, false);
      assert.equal(uncertain.uncertainOutcome, true);

      const definite400 = await executeCatalogMutationAndRefresh({
        coordinator: coord,
        lockKey: `partner:create`,
        scopeKey: scope,
        mutateFn: async () => {
          throw Object.assign(new Error('Duplicate name'), { status: 400 });
        },
      });
      assert.equal(definite400.ok, false);
      assert.equal(definite400.uncertainOutcome, false);

      const commitRefreshFailed = await executeCatalogMutationAndRefresh({
        coordinator: coord,
        lockKey: `partner:edit:${PARTNER_1}`,
        scopeKey: scope,
        mutateFn: async () => ({ data: { _id: PARTNER_1 }, message: 'Updated' }),
        refreshFn: async () => {
          throw Object.assign(new Error('List unavailable'), { status: 500 });
        },
      });
      assert.equal(commitRefreshFailed.ok, true);
      assert.equal(commitRefreshFailed.kind, 'committed');
      assert.equal(commitRefreshFailed.mutationCommitted, true);
      assert.equal(commitRefreshFailed.refreshed, false);
      assert.match(commitRefreshFailed.refreshError, /List unavailable/i);
    });
  });

  describe('5. Pagination normalization, incremental merge, and static route wiring', () => {
    it('clamps current page safely after mutations and deduplicates incremental loads', () => {
      assert.equal(
        resolvePostMutationPage(3, normalizeManagementPagination({ total: 40, page: 3, limit: 20, totalPages: 2 })),
        2
      );
      assert.equal(
        resolvePostMutationPage(2, normalizeManagementPagination({ total: 0, page: 1, limit: 20, totalPages: 1 })),
        1
      );

      const merged = mergeUniqueById(
        [{ _id: ROUTE_A, routeName: 'A' }],
        [
          { _id: ROUTE_A, routeName: 'A duplicate' },
          { _id: ROUTE_B, routeName: 'B' },
        ]
      );
      assert.deepEqual(
        merged.map((r) => r._id),
        [ROUTE_A, ROUTE_B]
      );
    });

    it('registers /admin/food/catalog securely while keeping orders and trips disabled/upcoming', async () => {
      const appSrc = await fs.readFile(path.join(CLIENT_SRC_DIR, 'App.jsx'), 'utf8');
      const navSrc = await fs.readFile(
        path.join(CLIENT_SRC_DIR, 'components/admin/food/AdminFoodNav.jsx'),
        'utf8'
      );
      const landingSrc = await fs.readFile(
        path.join(CLIENT_SRC_DIR, 'pages/admin/FoodManagementLandingPage.jsx'),
        'utf8'
      );

      const catalogRouteIdx = appSrc.indexOf('path="/admin/food/catalog"');
      const wildcardRouteIdx = appSrc.indexOf('path="/admin/food/*"');
      assert.ok(catalogRouteIdx > -1, 'App.jsx must register /admin/food/catalog');
      assert.ok(wildcardRouteIdx > catalogRouteIdx, '/admin/food/catalog must precede /admin/food/*');
      assert.match(
        appSrc,
        /path="\/admin\/food\/catalog"[\s\S]*?<ProtectedRoute allowedRoles=\{\['admin', 'operator'\]\}>[\s\S]*?<FoodCatalogPage \/>/
      );

      assert.ok(navSrc.includes("'/admin/food/catalog'"));
      assert.match(landingSrc, /Open Food Catalog/);
    });

    it('gates FoodCatalogPage child mounts on coordinator activation and redirects operators to /admin', async () => {
      const catalogPageSrc = await fs.readFile(
        path.join(CLIENT_SRC_DIR, 'pages/admin/FoodCatalogPage.jsx'),
        'utf8'
      );
      const loginPageSrc = await fs.readFile(
        path.join(CLIENT_SRC_DIR, 'pages/LoginPage.jsx'),
        'utf8'
      );
      const appSrc = await fs.readFile(path.join(CLIENT_SRC_DIR, 'App.jsx'), 'utf8');

      assert.match(catalogPageSrc, /setActivatedEpoch\(epoch\)/);
      assert.match(catalogPageSrc, /activatedEpoch > 0 && activeSection === 'stops'/);
      assert.doesNotMatch(loginPageSrc, /navigate\('\/admin\/trips'\)/);
      assert.match(loginPageSrc, /res\.user\.role === 'operator'[\s\S]*?navigate\('\/admin'\)/);
      assert.match(
        appSrc,
        /path="\/admin"[\s\S]*?<ProtectedRoute allowedRoles=\{\['admin', 'operator'\]\}>/
      );

      const annotated = annotateRoutesForUser(
        [
          { _id: ROUTE_A, sourceCity: 'Bengaluru', destinationCity: 'Hyderabad' },
          { _id: ROUTE_B, sourceCity: 'Pune', destinationCity: 'Mumbai' },
        ],
        OP_A_USER,
        [{ _id: 'trip1', routeId: { _id: ROUTE_A } }]
      );
      assert.equal(annotated[0].operatorAuthorized, true);
      assert.equal(annotated[1].operatorAuthorized, false);
    });
  });
});
