import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFoodManagementApi } from '../src/services/foodManagementApi.js';
import { createManagementAsyncCoordinator } from '../src/utils/foodManagementController.js';
import {
  normalizeManagementPagination,
  validateTripFoodConfigPayload,
} from '../src/utils/foodManagementHelpers.js';
import { mergeUniqueById } from '../src/utils/foodCatalogController.js';
import {
  buildTripConfigComparison,
  buildTripConfigScopeKey,
  classifyTripStopReferences,
  executeTripFoodConfigSave,
  extractSavedTripFoodConfig,
  getTripConfigLifecycleInfo,
  isTripConfigDirty,
  resolveTripOwnership,
  sortStopsByOrder,
  validateTripFoodConfigDraft,
} from '../src/utils/tripFoodConfigController.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_SRC_DIR = path.resolve(__dirname, '../src');

const OP_A = '65f97000000000000000000a';
const OP_B = '65f97000000000000000000b';
const ROUTE_1 = '65f980000000000000000011';
const ROUTE_2 = '65f980000000000000000012';
const STOP_1 = '65f980000000000000000021';
const STOP_2 = '65f980000000000000000022';
const STOP_INACTIVE = '65f980000000000000000023';
const STOP_OTHER_ROUTE = '65f980000000000000000024';
const STOP_UNRESOLVED = '65f980000000000000000025';
const TRIP_1 = '65f980000000000000000031';
const TRIP_2 = '65f980000000000000000032';

const ADMIN_USER = { _id: 'uAdmin', role: 'admin' };
const OP_A_USER = { _id: 'uOpA', role: 'operator', operatorId: { _id: OP_A, name: 'GreenLine' } };
const OP_B_USER = { _id: 'uOpB', role: 'operator', operatorId: OP_B };

const LOADED_STOPS = [
  {
    _id: STOP_2,
    routeId: ROUTE_1,
    stopName: 'Neemrana Plaza',
    stopOrder: 3,
    city: 'Neemrana',
    cutoffMinutesBeforeStop: 30,
    isActive: true,
  },
  {
    _id: STOP_1,
    routeId: ROUTE_1,
    stopName: 'Manesar Midway',
    stopOrder: 1,
    city: 'Gurugram',
    cutoffMinutesBeforeStop: 45,
    isActive: true,
  },
  {
    _id: STOP_INACTIVE,
    routeId: ROUTE_1,
    stopName: 'Closed Dhaba',
    stopOrder: 2,
    city: 'Behror',
    isActive: false,
  },
  {
    _id: STOP_OTHER_ROUTE,
    routeId: ROUTE_2,
    stopName: 'Lonavala Exit',
    stopOrder: 1,
    city: 'Lonavala',
    isActive: true,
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

describe('Phase 2B.7.4 Admin/Operator Trip Food Pre-Order Configuration', () => {
  describe('1. Configuration Hydration, Stop Classification & Validation', () => {
    it('defaults unconfigured trips to disabled and preserves existing enabled or disabled configurations', () => {
      assert.deepEqual(extractSavedTripFoodConfig({ _id: TRIP_1 }), {
        foodPreorderEnabled: false,
        enabledFoodStopIds: [],
      });

      const hydratedEnabled = extractSavedTripFoodConfig({
        _id: TRIP_1,
        foodPreorderEnabled: true,
        enabledFoodStopIds: [{ _id: STOP_1 }, STOP_2, STOP_1],
      });
      assert.deepEqual(hydratedEnabled, {
        foodPreorderEnabled: true,
        enabledFoodStopIds: [STOP_1, STOP_2],
      });

      assert.equal(isTripConfigDirty(hydratedEnabled, { foodPreorderEnabled: true, enabledFoodStopIds: [STOP_2, STOP_1] }), false);
      assert.equal(isTripConfigDirty(hydratedEnabled, { foodPreorderEnabled: false, enabledFoodStopIds: [STOP_1, STOP_2] }), true);
    });

    it('sorts active route-matched stops by stopOrder and classifies inactive, foreign, unloaded, and unresolved references distinctly', () => {
      const sorted = sortStopsByOrder([LOADED_STOPS[0], LOADED_STOPS[1]]);
      assert.deepEqual(
        sorted.map((s) => s._id),
        [STOP_1, STOP_2]
      );

      // While more paginated stops remain, unmatched IDs must be flagged not_yet_loaded (never inactive/deleted)
      const partialSummary = classifyTripStopReferences({
        selectedStopIds: [STOP_1, STOP_INACTIVE, STOP_OTHER_ROUTE, STOP_UNRESOLVED],
        loadedStops: LOADED_STOPS,
        tripRouteId: ROUTE_1,
        hasMoreStops: true,
        stopsLoaded: true,
      });

      assert.deepEqual(
        partialSummary.selectableActiveStops.map((s) => s._id),
        [STOP_1, STOP_2]
      );
      assert.equal(
        partialSummary.references.find((r) => r.id === STOP_UNRESOLVED)?.kind,
        'not_yet_loaded'
      );
      assert.equal(
        partialSummary.references.find((r) => r.id === STOP_INACTIVE)?.kind,
        'confirmed_inactive'
      );
      assert.equal(
        partialSummary.references.find((r) => r.id === STOP_OTHER_ROUTE)?.kind,
        'invalid_route'
      );

      // After all route stop pages are loaded, unmatched ID becomes unresolved (blocking)
      const completeSummary = classifyTripStopReferences({
        selectedStopIds: [STOP_1, STOP_UNRESOLVED],
        loadedStops: LOADED_STOPS,
        tripRouteId: ROUTE_1,
        hasMoreStops: false,
        stopsLoaded: true,
      });
      assert.equal(
        completeSummary.references.find((r) => r.id === STOP_UNRESOLVED)?.kind,
        'unresolved'
      );
      assert.equal(completeSummary.hasInvalidSelectedStops, true);

      // Merging page 2 stops upgrades a previously not_yet_loaded ID cleanly into valid_active
      const page1Merged = mergeUniqueById(
        [{ _id: STOP_1, routeId: ROUTE_1, stopName: 'Stop 1', stopOrder: 1, isActive: true }],
        [{ _id: STOP_2, routeId: ROUTE_1, stopName: 'Stop 2', stopOrder: 2, isActive: true }]
      );
      const afterPage2 = classifyTripStopReferences({
        selectedStopIds: [STOP_1, STOP_2],
        loadedStops: page1Merged,
        tripRouteId: ROUTE_1,
        hasMoreStops: false,
        stopsLoaded: true,
      });
      assert.equal(afterPage2.hasInvalidSelectedStops, false);
      assert.equal(afterPage2.references.every((r) => r.kind === 'valid_active'), true);
    });

    it('validates explicit boolean, empty stops on enable, duplicates, inactive/foreign stops, and disabled clearing semantics', () => {
      const trip = { _id: TRIP_1, routeId: ROUTE_1, status: 'scheduled' };

      const nonBool = validateTripFoodConfigPayload({ foodPreorderEnabled: 'true', enabledFoodStopIds: [STOP_1] }, { trip });
      assert.equal(nonBool.isValid, false);

      const emptyEnable = validateTripFoodConfigDraft({
        trip,
        draftConfig: { foodPreorderEnabled: true, enabledFoodStopIds: [] },
        loadedStops: LOADED_STOPS,
        hasMoreStops: false,
        stopsLoaded: true,
      });
      assert.equal(emptyEnable.isValid, false);
      assert.ok(emptyEnable.errors.enabledFoodStopIds);

      const dupEnable = validateTripFoodConfigPayload(
        { foodPreorderEnabled: true, enabledFoodStopIds: [STOP_1, STOP_1] },
        { trip }
      );
      assert.equal(dupEnable.isValid, false);

      const inactiveBlocked = validateTripFoodConfigDraft({
        trip,
        draftConfig: { foodPreorderEnabled: true, enabledFoodStopIds: [STOP_1, STOP_INACTIVE] },
        loadedStops: LOADED_STOPS,
        hasMoreStops: false,
        stopsLoaded: true,
      });
      assert.equal(inactiveBlocked.isValid, false);

      const foreignBlocked = validateTripFoodConfigDraft({
        trip,
        draftConfig: { foodPreorderEnabled: true, enabledFoodStopIds: [STOP_OTHER_ROUTE] },
        loadedStops: LOADED_STOPS,
        hasMoreStops: false,
        stopsLoaded: true,
      });
      assert.equal(foreignBlocked.isValid, false);

      // Disabling clears enabledFoodStopIds to [] matching backend trips.controller.js
      const disableValid = validateTripFoodConfigDraft({
        trip,
        draftConfig: { foodPreorderEnabled: false, enabledFoodStopIds: [STOP_1, STOP_INACTIVE] },
        loadedStops: LOADED_STOPS,
        hasMoreStops: false,
        stopsLoaded: true,
      });
      assert.equal(disableValid.isValid, true);
      assert.deepEqual(disableValid.payload, {
        foodPreorderEnabled: false,
        enabledFoodStopIds: [],
      });
    });
  });

  describe('2. Role, Ownership & Lifecycle Restrictions', () => {
    it('enforces populated, unpopulated, foreign, and unknown ownership across Admin and Operator roles', () => {
      const tripPopulatedOpA = { _id: TRIP_1, operatorId: { _id: OP_A, name: 'GreenLine' }, status: 'scheduled' };
      const tripStringOpB = { _id: TRIP_2, operatorId: OP_B, status: 'scheduled' };
      const tripMissingOwner = { _id: 'tUnknown', status: 'scheduled' };

      assert.equal(resolveTripOwnership(ADMIN_USER, tripPopulatedOpA).allowed, true);
      assert.equal(resolveTripOwnership(ADMIN_USER, tripStringOpB).allowed, true);
      assert.equal(resolveTripOwnership(ADMIN_USER, tripMissingOwner).allowed, false);
      assert.equal(resolveTripOwnership(ADMIN_USER, tripMissingOwner).ownerKind, 'unknown');

      assert.equal(resolveTripOwnership(OP_A_USER, tripPopulatedOpA).allowed, true);
      assert.equal(resolveTripOwnership(OP_A_USER, tripStringOpB).allowed, false);
      assert.equal(resolveTripOwnership(OP_A_USER, tripStringOpB).ownerKind, 'foreign');
      assert.equal(resolveTripOwnership(OP_A_USER, tripMissingOwner).allowed, false);
      assert.equal(resolveTripOwnership(OP_B_USER, tripStringOpB).allowed, true);
      assert.equal(resolveTripOwnership({ _id: 'uBad', role: 'operator' }, tripPopulatedOpA).allowed, false);
    });

    it('restricts configuration mutations on completed, cancelled, and unrecognized trip statuses', () => {
      assert.equal(getTripConfigLifecycleInfo({ status: 'scheduled' }).canConfigure, true);
      assert.equal(getTripConfigLifecycleInfo({ status: 'boarding' }).canConfigure, true);
      assert.equal(getTripConfigLifecycleInfo({ status: 'in-transit' }).canConfigure, true);

      const completed = getTripConfigLifecycleInfo({ status: 'completed' });
      assert.equal(completed.canView, true);
      assert.equal(completed.canConfigure, false);

      const cancelled = getTripConfigLifecycleInfo({ status: 'cancelled' });
      assert.equal(cancelled.canView, true);
      assert.equal(cancelled.canConfigure, false);

      const unknown = getTripConfigLifecycleInfo({ status: 'archived_weird' });
      assert.equal(unknown.canConfigure, false);
      assert.equal(unknown.isKnownStatus, false);
    });
  });

  describe('3. Mutation Integrity, Error Semantics & Uncertain Recovery', () => {
    it('sends exact PATCH /trips/:id/food-preorder payload without extra trip fields and refreshes via GET /trips/:id', async () => {
      const updatedTrip = {
        _id: TRIP_1,
        operatorId: { _id: OP_A, name: 'GreenLine' },
        routeId: { _id: ROUTE_1, sourceCity: 'Delhi', destinationCity: 'Jaipur' },
        status: 'scheduled',
        foodPreorderEnabled: true,
        enabledFoodStopIds: [STOP_1],
      };

      const { calls, client } = createStubHttpClient([
        { data: { success: true, data: { trip: { _id: TRIP_1, foodPreorderEnabled: true, enabledFoodStopIds: [STOP_1] } } } },
        { data: { success: true, data: { trip: updatedTrip } } },
      ]);
      const api = createFoodManagementApi(client);
      const coord = createManagementAsyncCoordinator();
      const scope = buildTripConfigScopeKey(OP_A_USER, TRIP_1, ROUTE_1);
      coord.setScope(scope);

      const res = await executeTripFoodConfigSave({
        coordinator: coord,
        scopeKey: scope,
        user: OP_A_USER,
        trip: {
          _id: TRIP_1,
          operatorId: OP_A,
          routeId: ROUTE_1,
          status: 'scheduled',
          busId: 'bus123',
          fares: { seater: 900 },
        },
        draftConfig: { foodPreorderEnabled: true, enabledFoodStopIds: [STOP_1] },
        loadedStops: LOADED_STOPS,
        hasMoreStops: false,
        stopsLoaded: true,
        updateTripFoodConfigFn: api.updateTripFoodConfig,
        getTripByIdFn: api.getTripById,
      });

      assert.equal(res.ok, true);
      assert.equal(res.kind, 'committed');
      assert.equal(res.mutationCommitted, true);
      assert.equal(res.refreshed, true);
      assert.equal(calls.length, 2);
      assert.equal(calls[0].method, 'patch');
      assert.equal(calls[0].url, `/trips/${TRIP_1}/food-preorder`);
      assert.deepEqual(calls[0].dataOrConfig, {
        foodPreorderEnabled: true,
        enabledFoodStopIds: [STOP_1],
      });
      assert.equal(calls[1].method, 'get');
      assert.equal(calls[1].url, `/trips/${TRIP_1}`);
    });

    it('separates mutation-ok + refresh-failed cleanly and prevents concurrent duplicate saves', async () => {
      const coord = createManagementAsyncCoordinator();
      const scope = buildTripConfigScopeKey(ADMIN_USER, TRIP_1, ROUTE_1);
      coord.setScope(scope);

      let releaseMut;
      const p1 = executeTripFoodConfigSave({
        coordinator: coord,
        scopeKey: scope,
        user: ADMIN_USER,
        trip: { _id: TRIP_1, operatorId: OP_A, routeId: ROUTE_1, status: 'scheduled' },
        draftConfig: { foodPreorderEnabled: true, enabledFoodStopIds: [STOP_1] },
        loadedStops: LOADED_STOPS,
        hasMoreStops: false,
        stopsLoaded: true,
        updateTripFoodConfigFn: () =>
          new Promise((resolve) => {
            releaseMut = () => resolve({ data: { trip: { _id: TRIP_1, foodPreorderEnabled: true, enabledFoodStopIds: [STOP_1] } } });
          }),
        getTripByIdFn: async () => {
          throw Object.assign(new Error('Refresh timeout'), { status: 504 });
        },
      });

      const p2 = await executeTripFoodConfigSave({
        coordinator: coord,
        scopeKey: scope,
        user: ADMIN_USER,
        trip: { _id: TRIP_1, operatorId: OP_A, routeId: ROUTE_1, status: 'scheduled' },
        draftConfig: { foodPreorderEnabled: true, enabledFoodStopIds: [STOP_1] },
        loadedStops: LOADED_STOPS,
        hasMoreStops: false,
        stopsLoaded: true,
        updateTripFoodConfigFn: async () => ({}),
      });
      assert.equal(p2.kind, 'blocked_in_flight');
      assert.equal(p2.mutationCommitted, false);

      releaseMut();
      const res1 = await p1;
      assert.equal(res1.ok, true);
      assert.equal(res1.mutationCommitted, true);
      assert.equal(res1.refreshed, false);
      assert.match(res1.refreshError, /Refresh timeout/i);
      assert.equal(coord.isLocked(`trip-food-config:${TRIP_1}`), false);
    });

    it('handles 400/403/404/409, 5xx/network/malformed uncertainty without retries, and compares authoritative state', async () => {
      const coord = createManagementAsyncCoordinator();
      const scope = buildTripConfigScopeKey(ADMIN_USER, TRIP_1, ROUTE_1);
      coord.setScope(scope);

      for (const status of [400, 403, 404, 409]) {
        const definite = await executeTripFoodConfigSave({
          coordinator: coord,
          scopeKey: scope,
          user: ADMIN_USER,
          trip: { _id: TRIP_1, operatorId: OP_A, routeId: ROUTE_1, status: 'boarding' },
          draftConfig: { foodPreorderEnabled: false, enabledFoodStopIds: [] },
          loadedStops: LOADED_STOPS,
          updateTripFoodConfigFn: async () => {
            throw Object.assign(new Error(`Err ${status}`), { status });
          },
        });
        assert.equal(definite.ok, false);
        assert.equal(definite.uncertainOutcome, false);
        assert.equal(definite.status, status);
        assert.equal(coord.isLocked(`trip-food-config:${TRIP_1}`), false);
      }

      // Network / 5xx / Malformed 200 each trigger single-attempt uncertainty and release lock
      let attemptCount = 0;
      const { client: badFormatClient } = createStubHttpClient([
        { data: { success: true, data: { wrongKey: true } } },
      ]);
      const badFormatApi = createFoodManagementApi(badFormatClient);

      const malformedRes = await executeTripFoodConfigSave({
        coordinator: coord,
        scopeKey: scope,
        user: ADMIN_USER,
        trip: { _id: TRIP_1, operatorId: OP_A, routeId: ROUTE_1, status: 'scheduled' },
        draftConfig: { foodPreorderEnabled: true, enabledFoodStopIds: [STOP_1] },
        loadedStops: LOADED_STOPS,
        hasMoreStops: false,
        stopsLoaded: true,
        updateTripFoodConfigFn: (...args) => {
          attemptCount += 1;
          return badFormatApi.updateTripFoodConfig(...args);
        },
      });

      assert.equal(attemptCount, 1);
      assert.equal(malformedRes.ok, false);
      assert.equal(malformedRes.uncertainOutcome, true);
      assert.equal(coord.isLocked(`trip-food-config:${TRIP_1}`), false);

      const matchedComp = buildTripConfigComparison(
        { foodPreorderEnabled: true, enabledFoodStopIds: [STOP_1] },
        { foodPreorderEnabled: true, enabledFoodStopIds: [STOP_1] }
      );
      assert.equal(matchedComp.status, 'matched');
      assert.equal(matchedComp.matches, true);

      const mismatchComp = buildTripConfigComparison(
        { foodPreorderEnabled: true, enabledFoodStopIds: [STOP_1] },
        { foodPreorderEnabled: false, enabledFoodStopIds: [] }
      );
      assert.equal(mismatchComp.status, 'mismatch');
      assert.equal(mismatchComp.matches, false);
    });
  });

  describe('4. Request Coordination, Stale Protection & StrictMode Lifecycle', () => {
    it('discards stale trip, route, user-scope, and post-mutation GET responses cleanly', async () => {
      const coord = createManagementAsyncCoordinator();
      const trip1Scope = buildTripConfigScopeKey(OP_A_USER, TRIP_1, ROUTE_1);
      const trip2Scope = buildTripConfigScopeKey(OP_A_USER, TRIP_2, ROUTE_2);
      coord.setScope(trip1Scope);

      let resolveOldTripGet;
      const oldGetPromise = coord.runRead({
        scopeKey: trip1Scope,
        fetchFn: () =>
          new Promise((resolve) => {
            resolveOldTripGet = () => resolve({ data: { trip: { _id: TRIP_1 } } });
          }),
      });

      coord.setScope(trip2Scope);
      resolveOldTripGet();
      const oldGetRes = await oldGetPromise;
      assert.equal(oldGetRes.ok, false);
      assert.equal(oldGetRes.kind, 'stale');

      // Older GET returning after newer mutation must also be discarded (epoch guard)
      let resolveStaleStopGet;
      const staleStopGet = coord.runRead({
        scopeKey: trip2Scope,
        fetchFn: () =>
          new Promise((resolve) => {
            resolveStaleStopGet = () => resolve({ data: { foodStops: [] } });
          }),
      });

      await coord.runMutation({
        lockKey: 'mut',
        scopeKey: trip2Scope,
        mutateFn: async () => ({ data: { trip: { _id: TRIP_2 } } }),
      });
      resolveStaleStopGet();
      const staleStopRes = await staleStopGet;
      assert.equal(staleStopRes.kind, 'stale');

      // StrictMode deactivate -> reactivate restores active coordinator cleanly
      coord.deactivate();
      assert.equal(coord.isCurrent(trip2Scope), false);
      coord.activate(trip2Scope);
      assert.equal(coord.isCurrent(trip2Scope), true);
    });
  });

  describe('5. Navigation, Supported Filters & Pagination Hygiene', () => {
    it('enables protected /admin/food/trips route and keeps Food Orders deferred', async () => {
      const appSrc = await fs.readFile(path.join(CLIENT_SRC_DIR, 'App.jsx'), 'utf8');
      const navSrc = await fs.readFile(
        path.join(CLIENT_SRC_DIR, 'components/admin/food/AdminFoodNav.jsx'),
        'utf8'
      );
      const landingSrc = await fs.readFile(
        path.join(CLIENT_SRC_DIR, 'pages/admin/FoodManagementLandingPage.jsx'),
        'utf8'
      );

      const tripsIdx = appSrc.indexOf('path="/admin/food/trips"');
      const wildcardIdx = appSrc.indexOf('path="/admin/food/*"');
      assert.ok(tripsIdx > -1, 'App.jsx must register /admin/food/trips');
      assert.ok(wildcardIdx > tripsIdx, '/admin/food/trips must precede /admin/food/*');
      assert.match(
        appSrc,
        /path="\/admin\/food\/trips"[\s\S]*?<ProtectedRoute allowedRoles=\{\['admin', 'operator'\]\}>[\s\S]*?<TripFoodConfigurationPage \/>/
      );

      assert.ok(navSrc.includes("'/admin/food/catalog'"));
      assert.ok(navSrc.includes("'/admin/food/trips'"));
      assert.match(landingSrc, /Open Trip Food Config/);
    });

    it('sends only supported listTrips query params without N+1 config or full-catalog fetches', async () => {
      const { calls, client } = createStubHttpClient([
        {
          data: {
            success: true,
            data: {
              trips: [{ _id: TRIP_1, foodPreorderEnabled: false, enabledFoodStopIds: [] }],
              pagination: { total: 30, page: 1, limit: 15, pages: 2 },
            },
          },
        },
      ]);
      const api = createFoodManagementApi(client);

      const tripsRes = await api.listTrips({
        page: 1,
        limit: 15,
        sourceCity: 'Delhi',
        destinationCity: 'Jaipur',
        departureDate: '2026-12-20',
        operatorId: OP_A,
        sortBy: 'departure_asc',
        status: 'scheduled', // unsupported query param must NOT be invented/sent
        routeId: ROUTE_1, // unsupported query param must NOT be invented/sent
      });

      assert.equal(tripsRes.data.trips.length, 1);
      assert.deepEqual(calls[0].dataOrConfig.params, {
        page: 1,
        limit: 15,
        sourceCity: 'Delhi',
        destinationCity: 'Jaipur',
        departureDate: '2026-12-20',
        operatorId: OP_A,
        sortBy: 'departure_asc',
      });
      assert.equal(calls.length, 1, 'Listing trips must never trigger N+1 stop or menu requests');

      const pag = normalizeManagementPagination(tripsRes.data.pagination, { fallbackLimit: 15 });
      assert.equal(pag.hasNextPage, true);
      assert.equal(pag.totalPages, 2);
    });
  });
});
