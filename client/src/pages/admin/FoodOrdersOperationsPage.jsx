import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import {
  AlertTriangle,
  Filter,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import Navbar from '../../components/layout/Navbar';
import Footer from '../../components/layout/Footer';
import AdminFoodNav from '../../components/admin/food/AdminFoodNav';
import ManagedFoodOrdersList from '../../components/admin/food/ManagedFoodOrdersList';
import ManagedFoodOrderDetails from '../../components/admin/food/ManagedFoodOrderDetails';
import FoodReconciliationPanel from '../../components/admin/food/FoodReconciliationPanel';
import { useAuth } from '../../context/AuthContext';
import {
  confirmPickupPayment,
  listFoodPartners,
  listManagedFoodOrders,
  listOperators,
  listTrips,
  updateFoodOrderStatus,
  waivePickupPayment,
} from '../../services/foodManagementApi';
import { createManagementAsyncCoordinator } from '../../utils/foodManagementController';
import {
  normalizeManagementPagination,
  shouldShowOperatorOwnershipSelector,
} from '../../utils/foodManagementHelpers';
import { mergeUniqueById } from '../../utils/foodCatalogController';
import { FOOD_ORDER_STATUSES, toIdString } from '../../utils/foodOrderHelpers';
import {
  buildOrdersScopeKey,
  evaluateOrderUncertaintyResolution,
  executeOrderOperation,
  mergeAuthoritativeOrderUpdate,
} from '../../utils/foodOrderOperationsController';

const ORDERS_PAGE_LIMIT = 20;

const INITIAL_FILTERS = {
  status: '',
  partnerId: '',
  tripId: '',
  date: '',
  operatorId: 'all',
  page: 1,
};

export default function FoodOrdersOperationsPage() {
  const { user } = useAuth();
  const scopeKey = buildOrdersScopeKey(user);

  return <FoodOrdersWorkspace key={scopeKey} user={user} scopeKey={scopeKey} />;
}

function FoodOrdersWorkspace({ user, scopeKey }) {
  const showAdminOperatorFilter = shouldShowOperatorOwnershipSelector(user);
  const coordinator = useMemo(
    () => createManagementAsyncCoordinator(scopeKey),
    [scopeKey]
  );

  useEffect(() => {
    coordinator.activate(scopeKey);
    return () => coordinator.deactivate();
  }, [coordinator, scopeKey]);

  const [filters, setFilters] = useState(INITIAL_FILTERS);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [ordersState, setOrdersState] = useState({
    loading: true,
    items: [],
    pagination: normalizeManagementPagination(null, { fallbackLimit: ORDERS_PAGE_LIMIT }),
    error: '',
  });

  const [partnersState, setPartnersState] = useState({
    loading: true,
    items: [],
    pagination: normalizeManagementPagination(null, { fallbackLimit: 25 }),
  });

  const [tripsState, setTripsState] = useState({
    loading: true,
    items: [],
    pagination: normalizeManagementPagination(null, { fallbackLimit: 25 }),
  });

  const [operatorsState, setOperatorsState] = useState({
    loading: showAdminOperatorFilter,
    items: [],
    pagination: normalizeManagementPagination(null, { fallbackLimit: 25 }),
  });

  const [selectedOrder, setSelectedOrder] = useState(null);
  const [lockedOrderIds, setLockedOrderIds] = useState({});
  const [reconcileActive, setReconcileActive] = useState(false);
  const [uncertainByOrderId, setUncertainByOrderId] = useState({});
  const uncertainMapRef = useRef({});
  const [actionBanner, setActionBanner] = useState({ type: '', message: '' });
  const [refreshWarning, setRefreshWarning] = useState('');

  // Supporting selector fetchers (with independent channels & Admin-only operator isolation)
  const fetchPartnersPage = useCallback(
    async (pageNum, append = false, signal) => {
      const res = await coordinator.runRead({
        scopeKey,
        channel: 'partner-selector',
        signal,
        fetchFn: ({ signal: s }) =>
          listFoodPartners({ page: pageNum, limit: 25 }, { signal: s }),
      });
      if (!res.ok) {
        if (res.kind === 'error' || (!res.supersededByNewerRead && coordinator.isCurrent(scopeKey))) {
          setPartnersState((prev) => ({ ...prev, loading: false }));
        }
        return;
      }
      const incoming = Array.isArray(res.data?.partners) ? res.data.partners : [];
      const pag = normalizeManagementPagination(res.data?.pagination, { fallbackLimit: 25 });
      setPartnersState((prev) => ({
        loading: false,
        items: append ? mergeUniqueById(prev.items, incoming) : incoming,
        pagination: pag,
      }));
    },
    [coordinator, scopeKey]
  );

  const fetchTripsPage = useCallback(
    async (pageNum, append = false, signal) => {
      const res = await coordinator.runRead({
        scopeKey,
        channel: 'trip-selector',
        signal,
        fetchFn: ({ signal: s }) =>
          listTrips({ page: pageNum, limit: 25 }, { signal: s }),
      });
      if (!res.ok) {
        if (res.kind === 'error' || (!res.supersededByNewerRead && coordinator.isCurrent(scopeKey))) {
          setTripsState((prev) => ({ ...prev, loading: false }));
        }
        return;
      }
      const incoming = Array.isArray(res.data?.trips) ? res.data.trips : [];
      const pag = normalizeManagementPagination(res.data?.pagination, { fallbackLimit: 25 });
      setTripsState((prev) => ({
        loading: false,
        items: append ? mergeUniqueById(prev.items, incoming) : incoming,
        pagination: pag,
      }));
    },
    [coordinator, scopeKey]
  );

  const fetchOperatorsPage = useCallback(
    async (pageNum, append = false, signal) => {
      if (!showAdminOperatorFilter) return;
      const res = await coordinator.runRead({
        scopeKey,
        channel: 'operator-selector',
        signal,
        fetchFn: ({ signal: s }) =>
          listOperators({ isActive: true, page: pageNum, limit: 25 }, { signal: s }),
      });
      if (!res.ok) {
        if (res.kind === 'error' || (!res.supersededByNewerRead && coordinator.isCurrent(scopeKey))) {
          setOperatorsState((prev) => ({ ...prev, loading: false }));
        }
        return;
      }
      const incoming = Array.isArray(res.data?.operators) ? res.data.operators : [];
      const pag = normalizeManagementPagination(res.data?.pagination, { fallbackLimit: 25 });
      setOperatorsState((prev) => ({
        loading: false,
        items: append ? mergeUniqueById(prev.items, incoming) : incoming,
        pagination: pag,
      }));
    },
    [coordinator, scopeKey, showAdminOperatorFilter]
  );

  useEffect(() => {
    const controller = new AbortController();
    const loadSupporting = async () => {
      await Promise.all([
        fetchPartnersPage(1, false, controller.signal),
        fetchTripsPage(1, false, controller.signal),
        showAdminOperatorFilter ? fetchOperatorsPage(1, false, controller.signal) : Promise.resolve(),
      ]);
    };
    loadSupporting();
    return () => controller.abort();
  }, [fetchPartnersPage, fetchTripsPage, fetchOperatorsPage, showAdminOperatorFilter]);

  const buildOrdersQuery = useCallback(
    (overridePage) => {
      const q = {
        page: overridePage ?? filters.page,
        limit: ORDERS_PAGE_LIMIT,
      };
      if (filters.status) q.status = filters.status;
      if (filters.partnerId) q.partnerId = filters.partnerId;
      if (filters.tripId) q.tripId = filters.tripId;
      if (filters.date) q.date = filters.date;
      if (showAdminOperatorFilter && filters.operatorId !== 'all') {
        q.operatorId = filters.operatorId === 'platform' ? null : filters.operatorId;
      }
      return q;
    },
    [
      filters.page,
      filters.status,
      filters.partnerId,
      filters.tripId,
      filters.date,
      filters.operatorId,
      showAdminOperatorFilter,
    ]
  );

  const syncAfterOrdersLoaded = useCallback(
    (items) => {
      // Preserve selectedOrder if present on page via updated populated record; otherwise keep existing details safely
      setSelectedOrder((prevSelected) => {
        const selId = toIdString(prevSelected?._id);
        if (!selId) return prevSelected;
        const freshMatch = items.find((o) => toIdString(o?._id) === selId);
        return freshMatch || prevSelected;
      });

      // Pure evaluation of pending uncertain order resolution outside React state updater functions
      const entries = Object.entries(uncertainMapRef.current);
      if (entries.length === 0) return;

      const nextMap = {};
      let latestResolutionBanner = null;
      for (const [ordId, info] of entries) {
        if (!info?.blocked) continue;
        const resolution = evaluateOrderUncertaintyResolution({
          expectedStatus: info.expectedStatus || null,
          expectedPaymentStatus: info.expectedPaymentStatus || null,
          refreshedOrders: items,
          orderId: ordId,
          activeFilters: filters,
        });
        if (resolution.resolved) {
          latestResolutionBanner = {
            type: resolution.outcome === 'matched' ? 'info' : 'warning',
            message: resolution.message,
          };
        } else {
          nextMap[ordId] = {
            ...info,
            message: resolution.message,
          };
        }
      }
      uncertainMapRef.current = nextMap;
      setUncertainByOrderId(nextMap);
      if (latestResolutionBanner) {
        setActionBanner(latestResolutionBanner);
      }
    },
    [filters]
  );

  useEffect(() => {
    const controller = new AbortController();
    const loadOrders = async () => {
      const res = await coordinator.runRead({
        scopeKey,
        channel: 'managed-orders-list',
        signal: controller.signal,
        fetchFn: ({ signal }) => listManagedFoodOrders(buildOrdersQuery(), { signal }),
      });

      if (!res.ok) {
        if (res.kind === 'error') {
          setOrdersState((prev) => ({
            ...prev,
            loading: false,
            error: res.message || 'Unable to load food orders.',
          }));
        } else if (!res.supersededByNewerRead && coordinator.isCurrent(scopeKey)) {
          setOrdersState((prev) => ({ ...prev, loading: false }));
        }
        return;
      }

      const items = Array.isArray(res.data?.orders) ? res.data.orders : [];
      const pagination = normalizeManagementPagination(res.data?.pagination, {
        fallbackLimit: ORDERS_PAGE_LIMIT,
      });

      setOrdersState({
        loading: false,
        items,
        pagination,
        error: '',
      });
      syncAfterOrdersLoaded(items);
    };

    loadOrders();
    return () => controller.abort();
  }, [coordinator, scopeKey, buildOrdersQuery, reloadNonce, syncAfterOrdersLoaded]);

  // Preserve historical partner/trip IDs already referenced in loaded orders or filters
  const partnerOptions = useMemo(() => {
    const map = new Map();
    for (const p of partnersState.items) {
      const id = toIdString(p?._id);
      if (id && !map.has(id)) map.set(id, p.name || id);
    }
    for (const ord of ordersState.items) {
      const id = toIdString(ord?.partnerId);
      if (id && !map.has(id)) {
        const name = typeof ord.partnerId === 'object' ? ord.partnerId?.name : '';
        map.set(id, name || `Partner ${id.slice(-6)}`);
      }
    }
    return Array.from(map.entries());
  }, [partnersState.items, ordersState.items]);

  const tripOptions = useMemo(() => {
    const map = new Map();
    for (const t of tripsState.items) {
      const id = toIdString(t?._id);
      if (id && !map.has(id)) {
        const routeStr =
          t.routeId && typeof t.routeId === 'object'
            ? `${t.routeId.sourceCity || ''}->${t.routeId.destinationCity || ''}`
            : '';
        map.set(id, `${t.tripCode || id.slice(-6)} ${routeStr}`.trim());
      }
    }
    for (const ord of ordersState.items) {
      const id = toIdString(ord?.tripId);
      if (id && !map.has(id)) {
        map.set(id, `Historical Trip (${id.slice(-8)})`);
      }
    }
    return Array.from(map.entries());
  }, [tripsState.items, ordersState.items]);

  const applyFilterChange = (patch) => {
    setActionBanner({ type: '', message: '' });
    setRefreshWarning('');
    setOrdersState((prev) => ({ ...prev, loading: true, error: '' }));
    setFilters((prev) => ({ ...prev, ...patch, page: 1 }));
  };

  const handleResetFilters = () => {
    setActionBanner({ type: '', message: '' });
    setRefreshWarning('');
    setOrdersState((prev) => ({ ...prev, loading: true, error: '' }));
    setFilters(INITIAL_FILTERS);
  };

  const handleManualRefresh = () => {
    setRefreshWarning('');
    setOrdersState((prev) => ({ ...prev, loading: true, error: '' }));
    setReloadNonce((n) => n + 1);
  };

  const handlePageChange = (nextPage) => {
    setOrdersState((prev) => ({ ...prev, loading: true, error: '' }));
    setFilters((prev) => ({ ...prev, page: nextPage }));
  };

  const refreshAfterMutation = useCallback(
    ({ signal }) => listManagedFoodOrders(buildOrdersQuery(), { signal }),
    [buildOrdersQuery]
  );

  const handleOperationOutcome = (order, res, { expectedStatus = null, expectedPaymentStatus = null, successFallback }) => {
    const orderId = toIdString(order?._id);

    if (res.kind === 'stale_scope' || res.kind === 'blocked_in_flight') {
      return;
    }

    if (res.kind === 'blocked_conflict') {
      setActionBanner({ type: 'warning', message: res.message });
      toast.error(res.message);
      return;
    }

    if (!res.ok) {
      if (res.uncertainOutcome) {
        const entry = {
          blocked: true,
          expectedStatus,
          expectedPaymentStatus,
          message: `${res.message || 'Server response could not be confirmed.'} This action may already have been applied. Refresh the orders list to check authoritative status before retrying.`,
        };
        const nextMap = { ...uncertainMapRef.current, [orderId]: entry };
        uncertainMapRef.current = nextMap;
        setUncertainByOrderId(nextMap);
        toast.error('Outcome uncertain. Refresh order list to verify state.');
      } else {
        setActionBanner({ type: 'error', message: res.message });
        toast.error(res.message);
        if (res.status === 409) {
          handleManualRefresh();
        }
      }
      return;
    }

    // Success on server: merge authoritative scalar updates without dropping populated references
    const mergedOrder = mergeAuthoritativeOrderUpdate(order, res.order);
    setSelectedOrder(mergedOrder);
    if (uncertainMapRef.current[orderId]) {
      const nextMap = { ...uncertainMapRef.current };
      delete nextMap[orderId];
      uncertainMapRef.current = nextMap;
      setUncertainByOrderId(nextMap);
    }

    let msg = res.message || successFallback;
    if (res.data?.alreadyPaid) {
      msg = 'Payment at pickup had already been recorded for this order.';
    } else if (res.data?.alreadyWaived) {
      msg = 'Payment had already been waived for this order.';
    }

    if (res.refreshed && res.refreshData) {
      const freshItems = Array.isArray(res.refreshData.orders) ? res.refreshData.orders : [];
      const freshPag = normalizeManagementPagination(res.refreshData.pagination, {
        fallbackLimit: ORDERS_PAGE_LIMIT,
      });

      setOrdersState({
        loading: false,
        items: freshItems,
        pagination: freshPag,
        error: '',
      });

      const stillVisible = freshItems.some((o) => toIdString(o?._id) === orderId);
      if (filters.status && !stillVisible && expectedStatus && filters.status !== expectedStatus) {
        setActionBanner({
          type: 'info',
          message: `${msg} Order moved out of the active "${filters.status}" filter view.`,
        });
      } else {
        setActionBanner({ type: 'success', message: msg });
      }
      syncAfterOrdersLoaded(freshItems);
      toast.success(msg);
    } else {
      // Mutation succeeded on backend, but follow-up refresh GET failed: separate cleanly!
      setOrdersState((prev) => ({
        ...prev,
        items: prev.items.map((item) =>
          toIdString(item?._id) === orderId ? mergedOrder : item
        ),
      }));
      setRefreshWarning(
        res.refreshError ||
          `${msg} List refresh failed—displayed rows may be slightly stale until you click Refresh.`
      );
      toast.success(msg);
    }
  };

  const withOrderLockState = async (orderId, fn) => {
    setLockedOrderIds((prev) => ({ ...prev, [orderId]: true }));
    try {
      return await fn();
    } finally {
      setLockedOrderIds((prev) => {
        const next = { ...prev };
        delete next[orderId];
        return next;
      });
    }
  };

  const handleExecuteStatus = async (order, targetStatus, reason = '') => {
    const orderId = toIdString(order?._id);
    await withOrderLockState(orderId, async () => {
      const res = await executeOrderOperation({
        coordinator,
        scopeKey,
        order,
        actionLabel: `Transition to ${targetStatus}`,
        expectedCheck: (returned) => returned.status === targetStatus,
        mutateFn: () =>
          updateFoodOrderStatus(orderId, {
            status: targetStatus,
            ...(reason ? { reason } : {}),
          }),
        refreshFn: refreshAfterMutation,
      });
      handleOperationOutcome(order, res, {
        expectedStatus: targetStatus,
        successFallback: `Food order status updated to "${targetStatus}".`,
      });
    });
  };

  const handleExecutePayment = async (order) => {
    const orderId = toIdString(order?._id);
    await withOrderLockState(orderId, async () => {
      const res = await executeOrderOperation({
        coordinator,
        scopeKey,
        order,
        actionLabel: 'Confirm pickup payment',
        expectedCheck: (returned) => returned.paymentStatus === 'paid_at_pickup',
        mutateFn: () => confirmPickupPayment(orderId),
        refreshFn: refreshAfterMutation,
      });
      handleOperationOutcome(order, res, {
        expectedPaymentStatus: 'paid_at_pickup',
        successFallback: 'Pay-at-pickup payment confirmed.',
      });
    });
  };

  const handleExecuteWaiver = async (order, reason) => {
    const orderId = toIdString(order?._id);
    await withOrderLockState(orderId, async () => {
      const res = await executeOrderOperation({
        coordinator,
        scopeKey,
        order,
        actionLabel: 'Waive pickup payment',
        expectedCheck: (returned) => returned.paymentStatus === 'waived',
        mutateFn: () => waivePickupPayment(orderId, reason),
        refreshFn: refreshAfterMutation,
      });
      handleOperationOutcome(order, res, {
        expectedPaymentStatus: 'waived',
        successFallback: 'Food order payment waived.',
      });
    });
  };

  const selectedOrderId = toIdString(selectedOrder?._id);
  const ordersBusy = Object.keys(lockedOrderIds).length > 0;

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--color-bg-primary)',
      }}
    >
      <Navbar />

      <main className="container" style={{ padding: '2.5rem 1.5rem', flex: 1, maxWidth: '1320px' }}>
        <AdminFoodNav />

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '1rem',
            marginBottom: '1.5rem',
          }}
        >
          <div>
            <h1
              tabIndex={-1}
              data-dialog-focus-fallback="true"
              style={{ fontSize: '1.75rem', fontWeight: 700, marginBottom: '0.25rem' }}
            >
              Food Order Operations &amp; Pickup Settlement
            </h1>
            <p style={{ fontSize: '0.9rem', color: 'var(--color-text-secondary)', margin: 0 }}>
              Inspect pay-at-pickup pre-orders, advance partner fulfillment lifecycle, record cash payments or waivers, and reconcile cancelled parents.
            </p>
          </div>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleManualRefresh}
            disabled={ordersState.loading}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span>{ordersState.loading ? 'Refreshing...' : 'Refresh Orders'}</span>
          </button>
        </div>

        {/* Supported Backend Filter Controls */}
        <section
          aria-label="Food order filters"
          className="card"
          style={{
            background: 'var(--color-bg-secondary)',
            marginBottom: '1.5rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.85rem', fontSize: '0.86rem', fontWeight: 700 }}>
            <Filter size={15} aria-hidden="true" />
            <span>Filter Orders</span>
            <span style={{ fontWeight: 400, color: 'var(--color-text-muted)', fontSize: '0.78rem', marginLeft: '0.4rem' }}>
              (Manual refresh · historical order snapshots remain immutable)
            </span>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
              gap: '0.85rem',
              alignItems: 'end',
            }}
          >
            <div>
              <label htmlFor="ord-filter-status" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                Order Status
              </label>
              <select
                id="ord-filter-status"
                className="input"
                value={filters.status}
                onChange={(e) => applyFilterChange({ status: e.target.value })}
              >
                <option value="">All Statuses</option>
                {FOOD_ORDER_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>

            {showAdminOperatorFilter && (
              <div>
                <label htmlFor="ord-filter-operator" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                  Partner Ownership
                </label>
                <div style={{ display: 'flex', gap: '0.35rem' }}>
                  <select
                    id="ord-filter-operator"
                    className="input"
                    value={filters.operatorId}
                    onChange={(e) => applyFilterChange({ operatorId: e.target.value })}
                  >
                    <option value="all">All Ownerships</option>
                    <option value="platform">Platform-Wide Partners Only</option>
                    {operatorsState.items.map((op) => (
                      <option key={toIdString(op._id)} value={toIdString(op._id)}>
                        {op.name}
                      </option>
                    ))}
                  </select>
                  {operatorsState.pagination.hasNextPage && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={operatorsState.loading}
                      onClick={() => fetchOperatorsPage(operatorsState.pagination.page + 1, true)}
                      title="Load more operators"
                    >
                      +
                    </button>
                  )}
                </div>
              </div>
            )}

            <div>
              <label htmlFor="ord-filter-partner" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                Food Partner
              </label>
              <div style={{ display: 'flex', gap: '0.35rem' }}>
                <select
                  id="ord-filter-partner"
                  className="input"
                  value={filters.partnerId}
                  onChange={(e) => applyFilterChange({ partnerId: e.target.value })}
                >
                  <option value="">All Authorized Partners</option>
                  {partnerOptions.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
                {partnersState.pagination.hasNextPage && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={partnersState.loading}
                    onClick={() => fetchPartnersPage(partnersState.pagination.page + 1, true)}
                    title="Load more partners"
                  >
                    +
                  </button>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="ord-filter-trip" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                Bus Trip {showAdminOperatorFilter ? '(Scheduled/Boarding + Order Refs)' : '(All Company Trips)'}
              </label>
              <div style={{ display: 'flex', gap: '0.35rem' }}>
                <select
                  id="ord-filter-trip"
                  className="input"
                  value={filters.tripId}
                  onChange={(e) => applyFilterChange({ tripId: e.target.value })}
                >
                  <option value="">All Trips</option>
                  {tripOptions.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
                {tripsState.pagination.hasNextPage && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={tripsState.loading}
                    onClick={() => fetchTripsPage(tripsState.pagination.page + 1, true)}
                    title="Load more trips"
                  >
                    +
                  </button>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="ord-filter-date" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                Order Created Date (UTC)
              </label>
              <input
                id="ord-filter-date"
                type="date"
                className="input"
                value={filters.date}
                onChange={(e) => applyFilterChange({ date: e.target.value })}
              />
            </div>

            <div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleResetFilters}
                style={{ width: '100%' }}
              >
                <RotateCcw size={14} aria-hidden="true" />
                <span>Reset Filters</span>
              </button>
            </div>
          </div>
        </section>

        {/* Global Action Feedback & Stale-Refresh Banners */}
        {actionBanner.message && (
          <div
            role={actionBanner.type === 'error' ? 'alert' : 'status'}
            style={{
              marginBottom: '1.15rem',
              padding: '0.85rem 1rem',
              borderRadius: '10px',
              border: '1px solid',
              borderColor:
                actionBanner.type === 'error'
                  ? 'rgba(239, 68, 68, 0.35)'
                  : actionBanner.type === 'warning'
                    ? 'rgba(234, 179, 8, 0.35)'
                    : 'rgba(20, 184, 166, 0.35)',
              background:
                actionBanner.type === 'error'
                  ? 'rgba(239, 68, 68, 0.08)'
                  : actionBanner.type === 'warning'
                    ? 'rgba(234, 179, 8, 0.08)'
                    : 'rgba(20, 184, 166, 0.08)',
              color:
                actionBanner.type === 'error'
                  ? '#fca5a5'
                  : actionBanner.type === 'warning'
                    ? '#fde047'
                    : '#99f6e4',
              fontSize: '0.85rem',
            }}
          >
            {actionBanner.message}
          </div>
        )}

        {refreshWarning && (
          <div
            role="status"
            style={{
              marginBottom: '1.15rem',
              padding: '0.85rem 1rem',
              borderRadius: '10px',
              border: '1px solid rgba(234, 179, 8, 0.35)',
              background: 'rgba(234, 179, 8, 0.08)',
              color: '#fde047',
              fontSize: '0.84rem',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.75rem',
              flexWrap: 'wrap',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{refreshWarning}</span>
            </span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleManualRefresh}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Refresh Now</span>
            </button>
          </div>
        )}

        {/* Responsive Master-Detail Workspace */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))',
            gap: '1.5rem',
            alignItems: 'start',
          }}
        >
          <ManagedFoodOrdersList
            orders={ordersState.items}
            pagination={ordersState.pagination}
            loading={ordersState.loading}
            error={ordersState.error}
            selectedOrderId={selectedOrderId}
            onSelectOrder={setSelectedOrder}
            onRetry={handleManualRefresh}
            onPageChange={handlePageChange}
          />

          <ManagedFoodOrderDetails
            user={user}
            order={selectedOrder}
            isLocked={Boolean(lockedOrderIds[selectedOrderId])}
            reconcileActive={reconcileActive}
            uncertainInfo={uncertainByOrderId[selectedOrderId] || null}
            onExecuteStatus={handleExecuteStatus}
            onExecutePayment={handleExecutePayment}
            onExecuteWaiver={handleExecuteWaiver}
          />
        </div>

        {/* Bounded Cancellation Reconciliation Controls */}
        <FoodReconciliationPanel
          user={user}
          scopeKey={scopeKey}
          coordinator={coordinator}
          loadedOrders={ordersState.items}
          loadedTrips={tripsState.items}
          onRefreshOrders={refreshAfterMutation}
          ordersBusy={ordersBusy}
          onRunningChange={setReconcileActive}
        />
      </main>

      <Footer />
    </div>
  );
}
