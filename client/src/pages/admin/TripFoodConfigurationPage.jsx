import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bus,
  CalendarCheck,
  ChevronLeft,
  ChevronRight,
  Filter,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import Navbar from '../../components/layout/Navbar';
import Footer from '../../components/layout/Footer';
import AdminFoodNav from '../../components/admin/food/AdminFoodNav';
import CatalogConfirmModal from '../../components/admin/food/CatalogConfirmModal';
import TripFoodConfigEditor from '../../components/admin/food/TripFoodConfigEditor';
import { useAuth } from '../../context/AuthContext';
import { listOperators, listTrips } from '../../services/foodManagementApi';
import { createManagementAsyncCoordinator } from '../../utils/foodManagementController';
import {
  normalizeManagementPagination,
  shouldShowOperatorOwnershipSelector,
} from '../../utils/foodManagementHelpers';
import { buildCatalogScopeKey, mergeUniqueById } from '../../utils/foodCatalogController';
import { toIdString } from '../../utils/foodOrderHelpers';
import { getTripConfigLifecycleInfo } from '../../utils/tripFoodConfigController';

const TRIPS_PAGE_LIMIT = 15;

const INITIAL_FILTERS = {
  sourceCityInput: '',
  destinationCityInput: '',
  sourceCity: '',
  destinationCity: '',
  departureDate: '',
  operatorId: '',
  sortBy: 'departure_asc',
  page: 1,
};

const formatDateShort = (val) => {
  if (!val) return '--';
  try {
    return new Date(val).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return String(val);
  }
};

export default function TripFoodConfigurationPage() {
  const { user } = useAuth();
  const scopeKey = buildCatalogScopeKey(user);

  return <TripFoodConfigWorkspace key={scopeKey} user={user} scopeKey={scopeKey} />;
}

function TripFoodConfigWorkspace({ user, scopeKey }) {
  const showOperatorFilter = shouldShowOperatorOwnershipSelector(user);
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

  const [tripsState, setTripsState] = useState({
    loading: true,
    items: [],
    pagination: normalizeManagementPagination(null, { fallbackLimit: TRIPS_PAGE_LIMIT }),
    error: '',
  });

  const [operatorsState, setOperatorsState] = useState({
    loading: showOperatorFilter,
    items: [],
    pagination: normalizeManagementPagination(null, { fallbackLimit: 25 }),
  });

  const [selectedTrip, setSelectedTrip] = useState(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [switchConfirm, setSwitchConfirm] = useState({
    open: false,
    pendingTrip: null,
    triggerEl: null,
  });

  const debounceRef = useRef(null);
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const fetchOperatorsPage = useCallback(
    async (pageNum, append = false, signal) => {
      if (!showOperatorFilter) return;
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
    [coordinator, scopeKey, showOperatorFilter]
  );

  useEffect(() => {
    if (!showOperatorFilter) return undefined;
    const controller = new AbortController();
    const loadOps = async () => {
      await fetchOperatorsPage(1, false, controller.signal);
    };
    loadOps();
    return () => controller.abort();
  }, [fetchOperatorsPage, showOperatorFilter]);

  const buildTripsQuery = useCallback(() => {
    const q = {
      page: filters.page,
      limit: TRIPS_PAGE_LIMIT,
      sortBy: filters.sortBy || 'departure_asc',
    };
    if (filters.sourceCity) q.sourceCity = filters.sourceCity;
    if (filters.destinationCity) q.destinationCity = filters.destinationCity;
    if (filters.departureDate) q.departureDate = filters.departureDate;
    if (showOperatorFilter && filters.operatorId) {
      q.operatorId = filters.operatorId;
    }
    return q;
  }, [
    filters.page,
    filters.sortBy,
    filters.sourceCity,
    filters.destinationCity,
    filters.departureDate,
    filters.operatorId,
    showOperatorFilter,
  ]);

  useEffect(() => {
    const controller = new AbortController();
    const loadTrips = async () => {
      const res = await coordinator.runRead({
        scopeKey,
        channel: 'trip-list',
        signal: controller.signal,
        fetchFn: ({ signal }) => listTrips(buildTripsQuery(), { signal }),
      });

      if (!res.ok) {
        if (res.kind === 'error') {
          setTripsState((prev) => ({
            ...prev,
            loading: false,
            error: res.message || 'Unable to load scheduled trips.',
          }));
        } else if (!res.supersededByNewerRead && coordinator.isCurrent(scopeKey)) {
          setTripsState((prev) => ({ ...prev, loading: false }));
        }
        return;
      }

      const items = Array.isArray(res.data?.trips) ? res.data.trips : [];
      const pagination = normalizeManagementPagination(res.data?.pagination, {
        fallbackLimit: TRIPS_PAGE_LIMIT,
      });

      setTripsState({
        loading: false,
        items,
        pagination,
        error: '',
      });
    };

    loadTrips();
    return () => controller.abort();
  }, [coordinator, scopeKey, buildTripsQuery, reloadNonce]);

  const handleCityFilterChange = (field, value) => {
    const clean = value.slice(0, 80);
    const inputKey = field === 'sourceCity' ? 'sourceCityInput' : 'destinationCityInput';
    setFilters((prev) => ({ ...prev, [inputKey]: clean }));

    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setTripsState((prev) => ({ ...prev, loading: true, error: '' }));
      setFilters((prev) => ({
        ...prev,
        [field]: clean.trim(),
        page: 1,
      }));
    }, 300);
  };

  const handleSelectFilterChange = (patch) => {
    setTripsState((prev) => ({ ...prev, loading: true, error: '' }));
    setFilters((prev) => ({ ...prev, ...patch, page: 1 }));
  };

  const handleResetFilters = () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setTripsState((prev) => ({ ...prev, loading: true, error: '' }));
    setFilters(INITIAL_FILTERS);
  };

  const handleManualRefresh = () => {
    setTripsState((prev) => ({ ...prev, loading: true, error: '' }));
    setReloadNonce((n) => n + 1);
  };

  const handlePageChange = (nextPage) => {
    setTripsState((prev) => ({ ...prev, loading: true, error: '' }));
    setFilters((prev) => ({ ...prev, page: nextPage }));
  };

  const handleSelectTrip = (trip, event) => {
    const nextId = toIdString(trip?._id);
    const currentId = toIdString(selectedTrip?._id);
    if (!nextId || nextId === currentId) return;

    if (editorDirty) {
      setSwitchConfirm({
        open: true,
        pendingTrip: trip,
        triggerEl: event?.currentTarget || null,
      });
      return;
    }

    setSelectedTrip(trip);
    setEditorDirty(false);
  };

  const handleConfirmTripSwitch = () => {
    const nextTrip = switchConfirm.pendingTrip;
    setSwitchConfirm({ open: false, pendingTrip: null, triggerEl: null });
    setEditorDirty(false);
    setSelectedTrip(nextTrip);
  };

  const handleTripUpdated = useCallback((freshTrip) => {
    const freshId = toIdString(freshTrip?._id);
    if (!freshId) return;

    setSelectedTrip((prev) => (toIdString(prev?._id) === freshId ? freshTrip : prev));
    setTripsState((prev) => ({
      ...prev,
      items: prev.items.map((item) =>
        toIdString(item?._id) === freshId
          ? {
              ...item,
              foodPreorderEnabled: freshTrip.foodPreorderEnabled,
              enabledFoodStopIds: freshTrip.enabledFoodStopIds,
              status: freshTrip.status || item.status,
            }
          : item
      ),
    }));
  }, []);

  const selectedTripId = toIdString(selectedTrip?._id);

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

      <main className="container" style={{ padding: '2.5rem 1.5rem', flex: 1, maxWidth: '1280px' }}>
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
              Trip Food Pre-Order Configuration
            </h1>
            <p style={{ fontSize: '0.9rem', color: 'var(--color-text-secondary)', margin: 0 }}>
              Explicitly enable or disable food pre-ordering on scheduled journeys and select active route food pickup stops.
            </p>
          </div>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleManualRefresh}
            disabled={tripsState.loading}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span>{tripsState.loading ? 'Loading...' : 'Refresh Trips'}</span>
          </button>
        </div>

        {/* Supported Backend Filter Controls */}
        <section
          aria-label="Trip list filters"
          className="card"
          style={{
            background: 'var(--color-bg-secondary)',
            marginBottom: '1.5rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.85rem', fontSize: '0.86rem', fontWeight: 700 }}>
            <Filter size={15} aria-hidden="true" />
            <span>Filter Trips</span>
            <span style={{ fontWeight: 400, color: 'var(--color-text-muted)', fontSize: '0.78rem', marginLeft: '0.4rem' }}>
              {showOperatorFilter
                ? '(Admin GET /trips shows scheduled & boarding trips)'
                : '(Operator scope: all company trips across statuses)'}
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
              <label htmlFor="trip-filter-source" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                Source City
              </label>
              <input
                id="trip-filter-source"
                type="text"
                className="input"
                placeholder="e.g. Delhi"
                value={filters.sourceCityInput}
                onChange={(e) => handleCityFilterChange('sourceCity', e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="trip-filter-dest" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                Destination City
              </label>
              <input
                id="trip-filter-dest"
                type="text"
                className="input"
                placeholder="e.g. Jaipur"
                value={filters.destinationCityInput}
                onChange={(e) => handleCityFilterChange('destinationCity', e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="trip-filter-date" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                Departure Date
              </label>
              <input
                id="trip-filter-date"
                type="date"
                className="input"
                value={filters.departureDate}
                onChange={(e) => handleSelectFilterChange({ departureDate: e.target.value })}
              />
            </div>

            {showOperatorFilter && (
              <div>
                <label htmlFor="trip-filter-operator" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                  Operator Company
                </label>
                <div style={{ display: 'flex', gap: '0.35rem' }}>
                  <select
                    id="trip-filter-operator"
                    className="input"
                    value={filters.operatorId}
                    onChange={(e) => handleSelectFilterChange({ operatorId: e.target.value })}
                  >
                    <option value="">All Operators</option>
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
                      onClick={() => fetchOperatorsPage(operatorsState.pagination.page + 1, true)}
                      disabled={operatorsState.loading}
                      title="Load more operators"
                    >
                      +
                    </button>
                  )}
                </div>
              </div>
            )}

            <div>
              <label htmlFor="trip-filter-sort" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                Sort Order
              </label>
              <select
                id="trip-filter-sort"
                className="input"
                value={filters.sortBy}
                onChange={(e) => handleSelectFilterChange({ sortBy: e.target.value })}
              >
                <option value="departure_asc">Departure (Earliest first)</option>
                <option value="departure_desc">Departure (Latest first)</option>
                <option value="price_asc">Fare (Low to high)</option>
                <option value="price_desc">Fare (High to low)</option>
              </select>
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

        {/* Responsive Master-Detail Workspace */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
            gap: '1.5rem',
            alignItems: 'start',
          }}
        >
          {/* Left Column: Server-Paginated Trip Selector */}
          <section aria-labelledby="trips-list-heading" className="card" style={{ background: 'var(--color-bg-secondary)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.9rem' }}>
              <h2 id="trips-list-heading" style={{ fontSize: '1.1rem', fontWeight: 700, margin: 0 }}>
                Trips ({tripsState.pagination.total})
              </h2>
              {tripsState.pagination.totalPages > 0 && (
                <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                  Page {tripsState.pagination.page} of {tripsState.pagination.totalPages}
                </span>
              )}
            </div>

            {tripsState.error && (
              <div
                role="alert"
                style={{
                  padding: '0.8rem',
                  borderRadius: '8px',
                  border: '1px solid rgba(239, 68, 68, 0.35)',
                  background: 'rgba(239, 68, 68, 0.08)',
                  color: '#fca5a5',
                  fontSize: '0.84rem',
                  marginBottom: '0.85rem',
                  display: 'flex',
                  gap: '0.5rem',
                  alignItems: 'center',
                }}
              >
                <AlertCircle size={15} aria-hidden="true" />
                <span>{tripsState.error}</span>
              </div>
            )}

            {tripsState.loading ? (
              <div role="status" style={{ padding: '2rem 0', textAlign: 'center', color: 'var(--color-text-secondary)', fontSize: '0.86rem' }}>
                Loading trips...
              </div>
            ) : tripsState.items.length === 0 ? (
              <div
                style={{
                  padding: '2rem 1rem',
                  textAlign: 'center',
                  color: 'var(--color-text-muted)',
                  border: '1px dashed var(--color-border-light)',
                  borderRadius: '10px',
                  fontSize: '0.85rem',
                }}
              >
                No trips match your current filters.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                {tripsState.items.map((trip) => {
                  const id = toIdString(trip?._id);
                  const isSelected = id === selectedTripId;
                  const lifecycle = getTripConfigLifecycleInfo(trip);
                  const stopCount = Array.isArray(trip?.enabledFoodStopIds)
                    ? trip.enabledFoodStopIds.length
                    : 0;
                  const routeObj =
                    trip?.routeId && typeof trip.routeId === 'object' ? trip.routeId : null;
                  const busObj =
                    trip?.busId && typeof trip.busId === 'object' ? trip.busId : null;
                  const opObj =
                    trip?.operatorId && typeof trip.operatorId === 'object' ? trip.operatorId : null;

                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={(e) => handleSelectTrip(trip, e)}
                      aria-pressed={isSelected}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        padding: '0.85rem 0.95rem',
                        borderRadius: '10px',
                        border: '1px solid',
                        borderColor: isSelected ? 'var(--color-accent-light)' : 'var(--color-border)',
                        background: isSelected ? 'rgba(20, 184, 166, 0.08)' : 'var(--color-bg-primary)',
                        color: 'var(--color-text-primary)',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.4rem',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: '0.94rem' }}>
                          {routeObj
                            ? `${routeObj.sourceCity || 'Origin'} -> ${routeObj.destinationCity || 'Destination'}`
                            : `Trip ${trip.tripCode || id.slice(-6)}`}
                        </strong>
                        <span className={`badge ${lifecycle.badgeClass}`} style={{ textTransform: 'capitalize' }}>
                          {lifecycle.status}
                        </span>
                      </div>

                      <div style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)', display: 'flex', flexWrap: 'wrap', gap: '0.65rem' }}>
                        <span>{formatDateShort(trip.departureDate)} · {trip.departureTime || '--:--'}</span>
                        {busObj && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                            <Bus size={12} aria-hidden="true" />
                            {busObj.name || busObj.busNumber || 'Bus'}
                          </span>
                        )}
                        {opObj?.name && <span>{opObj.name}</span>}
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginTop: '0.15rem' }}>
                        <span className={trip.foodPreorderEnabled ? 'badge badge-emerald' : 'badge badge-gray'}>
                          {trip.foodPreorderEnabled
                            ? `Food Enabled · ${stopCount} stop${stopCount === 1 ? '' : 's'}`
                            : 'Food Disabled'}
                        </span>
                        <code style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                          {trip.tripCode || id.slice(-8)}
                        </code>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Pagination Controls */}
            {tripsState.pagination.totalPages > 1 && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginTop: '1rem',
                  paddingTop: '0.85rem',
                  borderTop: '1px solid var(--color-border)',
                }}
              >
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={!tripsState.pagination.hasPrevPage || tripsState.loading}
                  onClick={() => handlePageChange(tripsState.pagination.page - 1)}
                >
                  <ChevronLeft size={14} aria-hidden="true" />
                  <span>Previous</span>
                </button>
                <span style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>
                  Page {tripsState.pagination.page} / {tripsState.pagination.totalPages}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={!tripsState.pagination.hasNextPage || tripsState.loading}
                  onClick={() => handlePageChange(tripsState.pagination.page + 1)}
                >
                  <span>Next</span>
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              </div>
            )}
          </section>

          {/* Right Column: Configuration Editor */}
          <div>
            {selectedTripId ? (
              <TripFoodConfigEditor
                key={`${scopeKey}:${selectedTripId}`}
                user={user}
                initialTrip={selectedTrip}
                onTripUpdated={handleTripUpdated}
                onDirtyChange={setEditorDirty}
              />
            ) : (
              <div
                className="card"
                style={{
                  background: 'var(--color-bg-secondary)',
                  textAlign: 'center',
                  padding: '3rem 1.5rem',
                }}
              >
                <CalendarCheck
                  size={34}
                  color="var(--color-accent-light)"
                  style={{ marginBottom: '0.75rem' }}
                  aria-hidden="true"
                />
                <h2 style={{ fontSize: '1.15rem', fontWeight: 700, marginBottom: '0.4rem' }}>
                  Select a Trip to Configure Food Pre-Ordering
                </h2>
                <p style={{ fontSize: '0.86rem', color: 'var(--color-text-secondary)', margin: 0 }}>
                  Choose any trip from the list to inspect its authoritative `foodPreorderEnabled` flag and configure active route-matched pickup stops.
                </p>
              </div>
            )}
          </div>
        </div>
      </main>

      <Footer />

      <CatalogConfirmModal
        open={switchConfirm.open}
        title="Discard Unsaved Food Configuration Changes?"
        description="You have unsaved food pre-order changes on the currently selected trip."
        warningNote="Switching to another trip will discard your unsaved edits. Existing saved server settings on the current trip remain untouched."
        confirmLabel="Discard & Switch Trip"
        cancelLabel="Keep Editing"
        confirmVariant="btn-danger"
        triggerEl={switchConfirm.triggerEl}
        onConfirm={handleConfirmTripSwitch}
        onCancel={() => setSwitchConfirm({ open: false, pendingTrip: null, triggerEl: null })}
      />
    </div>
  );
}
