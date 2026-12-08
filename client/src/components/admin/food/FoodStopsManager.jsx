import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import {
  MapPin,
  Plus,
  RefreshCw,
  Edit2,
  PowerOff,
  RotateCcw,
  AlertCircle,
  Search,
} from 'lucide-react';
import {
  createFoodStop,
  deactivateFoodStop,
  listFoodStops,
  listRoutes,
  listTrips,
  updateFoodStop,
} from '../../../services/foodManagementApi';
import { normalizeManagementPagination } from '../../../utils/foodManagementHelpers';
import {
  annotateRoutesForUser,
  executeCatalogMutationAndRefresh,
  mergeUniqueById,
  resolvePostMutationPage,
} from '../../../utils/foodCatalogController';
import { toIdString } from '../../../utils/foodOrderHelpers';
import FoodStopForm from './FoodStopForm';
import CatalogConfirmModal from './CatalogConfirmModal';

const PAGE_LIMIT = 10;

export default function FoodStopsManager({ user, scopeKey, coordinator, onCatalogUpdated }) {
  const isOperator = user?.role === 'operator';

  const [filters, setFilters] = useState({
    searchInput: '',
    debouncedSearch: '',
    routeId: '',
    isActive: 'all',
    page: 1,
  });

  const [listState, setListState] = useState({
    loading: true,
    items: [],
    pagination: normalizeManagementPagination(null, { fallbackLimit: PAGE_LIMIT }),
    error: '',
    refreshWarning: '',
  });
  const [reloadNonce, setReloadNonce] = useState(0);

  const [routesState, setRoutesState] = useState({
    loading: true,
    items: [],
    pagination: normalizeManagementPagination(null, { fallbackLimit: 20 }),
    page: 1,
    error: '',
    operatorTrips: [],
  });

  const [formModal, setFormModal] = useState({
    open: false,
    mode: 'create',
    editingStop: null,
    submitting: false,
    error: '',
    uncertain: false,
    triggerEl: null,
  });

  const [confirmDialog, setConfirmDialog] = useState({
    open: false,
    stop: null,
    submitting: false,
    error: '',
    triggerEl: null,
  });

  const debounceRef = useRef(null);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  // Load supporting routes (plus company trips for operators) incrementally
  const fetchRoutesPage = useCallback(
    async (pageNum, append = false, signal) => {
      const res = await coordinator.runRead({
        scopeKey,
        channel: 'route-selector',
        signal,
        fetchFn: ({ signal: s }) =>
          listRoutes({ isActive: true, page: pageNum, limit: 20 }, { signal: s }),
      });
      if (!res.ok) {
        if (res.kind === 'error') {
          setRoutesState((prev) => ({ ...prev, loading: false, error: res.message }));
        } else if (!res.supersededByNewerRead && coordinator.isCurrent(scopeKey)) {
          setRoutesState((prev) => ({ ...prev, loading: false }));
        }
        return;
      }

      let opTrips = [];
      if (!append && isOperator) {
        const tripRes = await coordinator.runRead({
          scopeKey,
          channel: 'operator-trip-selector',
          signal,
          fetchFn: ({ signal: s }) => listTrips({ page: 1, limit: 100 }, { signal: s }),
        });
        if (tripRes.ok) {
          opTrips = Array.isArray(tripRes.data?.trips) ? tripRes.data.trips : [];
        }
      }

      const incomingRoutes = Array.isArray(res.data?.routes) ? res.data.routes : [];
      const pag = normalizeManagementPagination(res.data?.pagination, { fallbackLimit: 20 });

      setRoutesState((prev) => {
        const effectiveTrips = !append && isOperator ? opTrips : prev.operatorTrips;
        const merged = append ? mergeUniqueById(prev.items, incomingRoutes) : incomingRoutes;
        return {
          loading: false,
          items: annotateRoutesForUser(merged, user, effectiveTrips),
          pagination: pag,
          page: pageNum,
          error: '',
          operatorTrips: effectiveTrips,
        };
      });
    },
    [coordinator, scopeKey, isOperator, user]
  );

  useEffect(() => {
    const controller = new AbortController();
    const loadInitialRoutes = async () => {
      await fetchRoutesPage(1, false, controller.signal);
    };
    loadInitialRoutes();
    return () => controller.abort();
  }, [fetchRoutesPage]);

  const buildStopsQuery = useCallback(
    (overridePage) => ({
      page: overridePage ?? filters.page,
      limit: PAGE_LIMIT,
      ...(filters.debouncedSearch ? { search: filters.debouncedSearch } : {}),
      ...(filters.routeId ? { routeId: filters.routeId } : {}),
      ...(filters.isActive === 'true'
        ? { isActive: true }
        : filters.isActive === 'false'
          ? { isActive: false }
          : {}),
    }),
    [filters.page, filters.debouncedSearch, filters.routeId, filters.isActive]
  );

  useEffect(() => {
    const controller = new AbortController();
    const loadStops = async () => {
      const res = await coordinator.runRead({
        scopeKey,
        channel: 'food-stops-list',
        signal: controller.signal,
        fetchFn: ({ signal }) => listFoodStops(buildStopsQuery(), { signal }),
      });

      if (!res.ok) {
        if (res.kind === 'error') {
          setListState((prev) => ({
            ...prev,
            loading: false,
            error: res.message || 'Unable to load food stops.',
          }));
        } else if (!res.supersededByNewerRead && coordinator.isCurrent(scopeKey)) {
          setListState((prev) => ({ ...prev, loading: false }));
        }
        return;
      }

      const items = Array.isArray(res.data?.foodStops) ? res.data.foodStops : [];
      const pagination = normalizeManagementPagination(res.data?.pagination, {
        fallbackLimit: PAGE_LIMIT,
      });

      setListState({
        loading: false,
        items,
        pagination,
        error: '',
        refreshWarning: '',
      });
    };

    loadStops();
    return () => controller.abort();
  }, [coordinator, scopeKey, buildStopsQuery, reloadNonce]);

  const handleSearchChange = (value) => {
    const trimmed = value.slice(0, 100);
    setFilters((prev) => ({ ...prev, searchInput: trimmed }));
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setListState((prev) => ({ ...prev, loading: true, error: '', refreshWarning: '' }));
      setFilters((prev) => ({
        ...prev,
        debouncedSearch: trimmed.trim(),
        page: 1,
      }));
    }, 300);
  };

  const handleFilterChange = (patch) => {
    setListState((prev) => ({ ...prev, loading: true, error: '', refreshWarning: '' }));
    setFilters((prev) => ({ ...prev, ...patch, page: 1 }));
  };

  const handlePageChange = (nextPage) => {
    setListState((prev) => ({ ...prev, loading: true, error: '', refreshWarning: '' }));
    setFilters((prev) => ({ ...prev, page: nextPage }));
  };

  const handleManualRefresh = () => {
    setListState((prev) => ({ ...prev, loading: true, error: '', refreshWarning: '' }));
    setReloadNonce((n) => n + 1);
  };

  const handleLoadMoreRoutes = () => {
    if (routesState.loading || !routesState.pagination.hasNextPage) return;
    setRoutesState((prev) => ({ ...prev, loading: true }));
    fetchRoutesPage(routesState.page + 1, true);
  };

  const openCreateModal = (triggerEl) => {
    setFormModal({
      open: true,
      mode: 'create',
      editingStop: null,
      submitting: false,
      error: '',
      uncertain: false,
      triggerEl,
    });
  };

  const openEditModal = (stop, triggerEl) => {
    setFormModal({
      open: true,
      mode: 'edit',
      editingStop: stop,
      submitting: false,
      error: '',
      uncertain: false,
      triggerEl,
    });
  };

  const applyRefreshedList = (refreshData) => {
    if (!refreshData) return;
    const items = Array.isArray(refreshData.foodStops) ? refreshData.foodStops : [];
    const pagination = normalizeManagementPagination(refreshData.pagination, {
      fallbackLimit: PAGE_LIMIT,
    });
    const clampedPage = resolvePostMutationPage(filters.page, pagination);
    if (clampedPage !== filters.page) {
      setFilters((prev) => ({ ...prev, page: clampedPage }));
    }
    setListState({
      loading: false,
      items,
      pagination,
      error: '',
      refreshWarning: '',
    });
  };

  const handleFormSubmit = async (payload) => {
    const isEdit = formModal.mode === 'edit' && formModal.editingStop;
    const stopId = isEdit ? toIdString(formModal.editingStop._id) : '';
    const lockKey = isEdit ? `stop:update:${stopId}` : `stop:create:${scopeKey}`;

    setFormModal((prev) => ({ ...prev, submitting: true, error: '', uncertain: false }));

    const result = await executeCatalogMutationAndRefresh({
      coordinator,
      lockKey,
      scopeKey,
      refreshChannel: 'food-stops-list',
      mutateFn: () => (isEdit ? updateFoodStop(stopId, payload) : createFoodStop(payload)),
      refreshFn: ({ signal }) => listFoodStops(buildStopsQuery(isEdit ? filters.page : 1), { signal }),
    });

    if (result.kind === 'blocked_in_flight' || result.kind === 'stale_scope') return;

    if (!result.ok) {
      setFormModal((prev) => ({
        ...prev,
        submitting: false,
        error: result.message,
        uncertain: result.uncertainOutcome,
      }));
      return;
    }

    toast.success(isEdit ? 'Food stop updated.' : 'Food stop created.');
    if (!isEdit && filters.page !== 1) {
      setFilters((prev) => ({ ...prev, page: 1 }));
    }
    if (result.refreshed) {
      applyRefreshedList(result.refreshData);
    } else if (result.refreshError) {
      setListState((prev) => ({ ...prev, refreshWarning: result.refreshError }));
    }
    onCatalogUpdated?.();
    setFormModal((prev) => ({
      ...prev,
      open: false,
      submitting: false,
      error: '',
      uncertain: false,
    }));
  };

  const handleDeactivateConfirm = async () => {
    const stop = confirmDialog.stop;
    if (!stop) return;
    const stopId = toIdString(stop._id);

    setConfirmDialog((prev) => ({ ...prev, submitting: true, error: '' }));

    const result = await executeCatalogMutationAndRefresh({
      coordinator,
      lockKey: `stop:deactivate:${stopId}`,
      scopeKey,
      refreshChannel: 'food-stops-list',
      mutateFn: () => deactivateFoodStop(stopId),
      refreshFn: ({ signal }) => listFoodStops(buildStopsQuery(), { signal }),
    });

    if (result.kind === 'blocked_in_flight' || result.kind === 'stale_scope') return;

    if (!result.ok) {
      setConfirmDialog((prev) => ({
        ...prev,
        submitting: false,
        error: result.uncertainOutcome
          ? `${result.message} Refresh the list below to confirm whether the stop was deactivated.`
          : result.message,
      }));
      if (result.uncertainOutcome) {
        setReloadNonce((n) => n + 1);
      }
      return;
    }

    toast.success('Food stop deactivated.');
    if (result.refreshed) {
      applyRefreshedList(result.refreshData);
    } else if (result.refreshError) {
      setListState((prev) => ({ ...prev, refreshWarning: result.refreshError }));
    }
    onCatalogUpdated?.();
    setConfirmDialog((prev) => ({ ...prev, open: false, submitting: false, error: '' }));
  };

  const handleReactivateStop = async (stop) => {
    const stopId = toIdString(stop._id);
    const result = await executeCatalogMutationAndRefresh({
      coordinator,
      lockKey: `stop:reactivate:${stopId}`,
      scopeKey,
      refreshChannel: 'food-stops-list',
      mutateFn: () => updateFoodStop(stopId, { isActive: true }),
      refreshFn: ({ signal }) => listFoodStops(buildStopsQuery(), { signal }),
    });

    if (result.kind === 'blocked_in_flight' || result.kind === 'stale_scope') return;

    if (!result.ok) {
      toast.error(result.message || 'Failed to reactivate food stop.');
      if (result.uncertainOutcome) {
        setReloadNonce((n) => n + 1);
      }
      return;
    }

    toast.success(`"${stop.stopName}" reactivated.`);
    if (result.refreshed) {
      applyRefreshedList(result.refreshData);
    } else if (result.refreshError) {
      setListState((prev) => ({ ...prev, refreshWarning: result.refreshError }));
    }
    onCatalogUpdated?.();
  };

  return (
    <section aria-labelledby="food-stops-section-heading" className="card" style={{ background: 'var(--color-bg-secondary)' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.85rem',
          marginBottom: '1.15rem',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <MapPin size={18} color="var(--color-accent-light)" aria-hidden="true" />
            <h2 id="food-stops-section-heading" style={{ fontSize: '1.25rem', fontWeight: 700, margin: 0 }}>
              Food Pickup Stops ({listState.pagination.total})
            </h2>
          </div>
          <p style={{ fontSize: '0.83rem', color: 'var(--color-text-secondary)', margin: '0.2rem 0 0' }}>
            {isOperator
              ? 'Manage food pickup stops along routes served by your company trips.'
              : 'Configure route-verified food pickup stops and ordering cutoff windows.'}
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem' }}>
          <button
            type="button"
            disabled={listState.loading}
            onClick={handleManualRefresh}
            className="btn btn-secondary btn-sm"
          >
            <RefreshCw size={14} className={listState.loading ? 'spin' : ''} aria-hidden="true" />
            Refresh
          </button>
          <button
            type="button"
            onClick={(e) => openCreateModal(e.currentTarget)}
            className="btn btn-primary btn-sm"
          >
            <Plus size={15} aria-hidden="true" />
            Add Food Stop
          </button>
        </div>
      </div>

      {/* Filters */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: '0.75rem',
          marginBottom: '1.1rem',
        }}
      >
        <div>
          <label htmlFor="stops-search-input" className="label" style={{ fontSize: '0.72rem' }}>
            Search Stop or City
          </label>
          <div style={{ position: 'relative' }}>
            <input
              id="stops-search-input"
              type="text"
              className="input"
              placeholder="e.g., Lonavala..."
              value={filters.searchInput}
              onChange={(e) => handleSearchChange(e.target.value)}
            />
          </div>
        </div>

        <div>
          <label htmlFor="stops-route-filter" className="label" style={{ fontSize: '0.72rem' }}>
            Filter by Route
          </label>
          <select
            id="stops-route-filter"
            className="input"
            value={filters.routeId}
            onChange={(e) => handleFilterChange({ routeId: e.target.value })}
          >
            <option value="">All Authorized Routes</option>
            {routesState.items.map((route) => (
              <option key={toIdString(route._id)} value={toIdString(route._id)}>
                {route.sourceCity} → {route.destinationCity}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="stops-status-filter" className="label" style={{ fontSize: '0.72rem' }}>
            Status
          </label>
          <select
            id="stops-status-filter"
            className="input"
            value={filters.isActive}
            onChange={(e) => handleFilterChange({ isActive: e.target.value })}
          >
            <option value="all">All Statuses</option>
            <option value="true">Active Only</option>
            <option value="false">Inactive Only</option>
          </select>
        </div>
      </div>

      {listState.refreshWarning && (
        <div
          role="alert"
          style={{
            marginBottom: '1rem',
            padding: '0.75rem 0.9rem',
            borderRadius: '8px',
            background: 'rgba(201, 168, 76, 0.14)',
            border: '1px solid rgba(201, 168, 76, 0.4)',
            color: 'var(--color-accent-gold-light)',
            fontSize: '0.83rem',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.75rem',
            flexWrap: 'wrap',
          }}
        >
          <span>{listState.refreshWarning}</span>
          <button type="button" onClick={handleManualRefresh} className="btn btn-secondary btn-sm">
            Retry Refresh
          </button>
        </div>
      )}

      {listState.loading ? (
        <div role="status" style={{ padding: '2rem 0', textAlign: 'center', color: 'var(--color-text-secondary)' }}>
          <span className="spinner" aria-hidden="true" style={{ marginRight: '0.5rem' }} />
          Loading food stops...
        </div>
      ) : listState.error ? (
        <div
          role="alert"
          style={{
            padding: '1rem',
            borderRadius: '10px',
            background: 'rgba(192, 57, 43, 0.15)',
            border: '1px solid rgba(231, 76, 60, 0.35)',
            color: '#f87171',
            fontSize: '0.86rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.6rem' }}>
            <AlertCircle size={16} aria-hidden="true" />
            <span>{listState.error}</span>
          </div>
          <button type="button" onClick={handleManualRefresh} className="btn btn-secondary btn-sm">
            <RefreshCw size={14} aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : listState.items.length === 0 ? (
        <div
          style={{
            padding: '2.25rem 1rem',
            borderRadius: '10px',
            background: 'var(--color-bg-primary)',
            border: '1px solid var(--color-border)',
            textAlign: 'center',
            color: 'var(--color-text-secondary)',
          }}
        >
          <Search size={24} color="var(--color-text-muted)" aria-hidden="true" style={{ margin: '0 auto 0.5rem' }} />
          <p style={{ margin: '0 0 0.75rem', fontSize: '0.9rem' }}>
            No food pickup stops matched your current filters.
          </p>
          <button type="button" onClick={(e) => openCreateModal(e.currentTarget)} className="btn btn-primary btn-sm">
            <Plus size={14} aria-hidden="true" />
            Create First Food Stop
          </button>
        </div>
      ) : (
        <>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem', textAlign: 'left' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-secondary)' }}>
                  <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>Stop &amp; Order</th>
                  <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>Route</th>
                  <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>City / Landmark</th>
                  <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>Pickup Note</th>
                  <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>Cutoff</th>
                  <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>Status</th>
                  <th scope="col" style={{ padding: '0.7rem 0.5rem', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {listState.items.map((stop) => {
                  const stopId = toIdString(stop._id);
                  const routeObj =
                    stop.routeId && typeof stop.routeId === 'object' ? stop.routeId : null;
                  const routeLabel = routeObj
                    ? `${routeObj.sourceCity} → ${routeObj.destinationCity}`
                    : toIdString(stop.routeId);

                  return (
                    <tr key={stopId} style={{ borderBottom: '1px solid var(--color-border)' }}>
                      <td style={{ padding: '0.75rem 0.5rem' }}>
                        <strong style={{ color: 'var(--color-text-primary)' }}>{stop.stopName}</strong>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                          Stop #{stop.stopOrder}
                        </div>
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem', color: 'var(--color-text-secondary)' }}>
                        {routeLabel}
                        {routeObj?.isActive === false && (
                          <span className="badge badge-red" style={{ marginLeft: '0.4rem', fontSize: '0.65rem' }}>
                            Route Inactive
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem' }}>
                        <div>{stop.city}</div>
                        {stop.landmark && (
                          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                            {stop.landmark}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem', color: 'var(--color-text-secondary)', maxWidth: '220px' }}>
                        {stop.pickupInstructions || '—'}
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem', fontWeight: 600 }}>
                        {stop.cutoffMinutesBeforeStop} mins
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem' }}>
                        <span className={`badge ${stop.isActive ? 'badge-green' : 'badge-red'}`}>
                          {stop.isActive ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem', textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: '0.4rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            onClick={(e) => openEditModal(stop, e.currentTarget)}
                            className="btn btn-secondary btn-sm"
                            style={{ padding: '0.3rem 0.65rem', fontSize: '0.76rem' }}
                          >
                            <Edit2 size={13} aria-hidden="true" />
                            Edit
                          </button>
                          {stop.isActive ? (
                            <button
                              type="button"
                              onClick={(e) =>
                                setConfirmDialog({
                                  open: true,
                                  stop,
                                  submitting: false,
                                  error: '',
                                  triggerEl: e.currentTarget,
                                })
                              }
                              className="btn btn-danger btn-sm"
                              style={{ padding: '0.3rem 0.65rem', fontSize: '0.76rem' }}
                            >
                              <PowerOff size={13} aria-hidden="true" />
                              Deactivate
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleReactivateStop(stop)}
                              className="btn btn-secondary btn-sm"
                              style={{ padding: '0.3rem 0.65rem', fontSize: '0.76rem' }}
                            >
                              <RotateCcw size={13} aria-hidden="true" />
                              Reactivate
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {listState.pagination.totalPages > 1 && (
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '0.75rem',
                marginTop: '1rem',
                paddingTop: '0.9rem',
                borderTop: '1px solid var(--color-border)',
                fontSize: '0.82rem',
              }}
            >
              <span style={{ color: 'var(--color-text-secondary)' }}>
                Page {listState.pagination.page} of {listState.pagination.totalPages}
              </span>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button
                  type="button"
                  disabled={!listState.pagination.hasPrevPage}
                  onClick={() => handlePageChange(listState.pagination.page - 1)}
                  className="btn btn-secondary btn-sm"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!listState.pagination.hasNextPage}
                  onClick={() => handlePageChange(listState.pagination.page + 1)}
                  className="btn btn-secondary btn-sm"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <FoodStopForm
        key={`${formModal.mode}:${toIdString(formModal.editingStop?._id) || 'new'}:${formModal.open}`}
        open={formModal.open}
        mode={formModal.mode}
        editingStop={formModal.editingStop}
        routes={routesState.items}
        routesPagination={routesState.pagination}
        routesLoading={routesState.loading}
        onLoadMoreRoutes={handleLoadMoreRoutes}
        isOperator={isOperator}
        isSubmitting={formModal.submitting}
        serverError={formModal.error}
        uncertainOutcome={formModal.uncertain}
        onRefreshList={() => {
          setFormModal((prev) => ({ ...prev, open: false }));
          handleManualRefresh();
        }}
        triggerEl={formModal.triggerEl}
        onSubmit={handleFormSubmit}
        onClose={() => {
          if (!formModal.submitting) {
            setFormModal((prev) => ({ ...prev, open: false }));
          }
        }}
      />

      <CatalogConfirmModal
        open={confirmDialog.open}
        title="Deactivate Food Pickup Stop?"
        description={
          confirmDialog.stop
            ? `Deactivating "${confirmDialog.stop.stopName}" (${confirmDialog.stop.city}) prevents future food pre-orders and trip assignments at this stop.`
            : ''
        }
        warningNote="Note: Stops referenced by existing food orders or active food partners cannot be deactivated via DELETE."
        confirmLabel="Deactivate Stop"
        isSubmitting={confirmDialog.submitting}
        errorMessage={confirmDialog.error}
        triggerEl={confirmDialog.triggerEl}
        onConfirm={handleDeactivateConfirm}
        onCancel={() => {
          if (!confirmDialog.submitting) {
            setConfirmDialog((prev) => ({ ...prev, open: false }));
          }
        }}
      />
    </section>
  );
}
