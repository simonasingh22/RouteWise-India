import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import {
  Store,
  Plus,
  RefreshCw,
  Edit2,
  PowerOff,
  RotateCcw,
  UtensilsCrossed,
  AlertCircle,
  Search,
  PauseCircle,
  PlayCircle,
} from 'lucide-react';
import {
  createFoodPartner,
  deactivateFoodPartner,
  listFoodPartners,
  listFoodStops,
  listOperators,
  updateFoodPartner,
} from '../../../services/foodManagementApi';
import {
  canUserManageFoodPartner,
  normalizeManagementPagination,
  shouldShowOperatorOwnershipSelector,
} from '../../../utils/foodManagementHelpers';
import {
  executeCatalogMutationAndRefresh,
  formatOwnershipBadge,
  mergeUniqueById,
  resolvePostMutationPage,
} from '../../../utils/foodCatalogController';
import { toIdString } from '../../../utils/foodOrderHelpers';
import FoodPartnerForm from './FoodPartnerForm';
import CatalogConfirmModal from './CatalogConfirmModal';

const PAGE_LIMIT = 10;

export default function FoodPartnersManager({
  user,
  scopeKey,
  coordinator,
  catalogRefreshSignal = 0,
  selectedMenuPartnerId = '',
  onSelectPartnerForMenu,
  onCatalogUpdated,
}) {
  const showAdminOwnership = shouldShowOperatorOwnershipSelector(user);

  const [filters, setFilters] = useState({
    searchInput: '',
    debouncedSearch: '',
    foodStopId: '',
    isActive: 'all',
    operatorFilter: 'all', // 'all' | 'platform' | <operatorId>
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

  const [stopsState, setStopsState] = useState({
    loading: true,
    items: [],
    pagination: normalizeManagementPagination(null, { fallbackLimit: 25 }),
    page: 1,
  });

  const [operatorsState, setOperatorsState] = useState({
    loading: showAdminOwnership,
    items: [],
    pagination: normalizeManagementPagination(null, { fallbackLimit: 25 }),
    page: 1,
  });

  const [formModal, setFormModal] = useState({
    open: false,
    mode: 'create',
    editingPartner: null,
    submitting: false,
    error: '',
    uncertain: false,
    triggerEl: null,
  });

  const [confirmDialog, setConfirmDialog] = useState({
    open: false,
    partner: null,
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

  // Load supporting active FoodStops incrementally (and Operators ONLY for Admin)
  const fetchStopsPage = useCallback(
    async (pageNum, append = false, signal) => {
      const res = await coordinator.runRead({
        scopeKey,
        channel: 'food-stop-selector',
        signal,
        fetchFn: ({ signal: s }) =>
          listFoodStops({ isActive: true, page: pageNum, limit: 25 }, { signal: s }),
      });
      if (!res.ok) {
        if (res.kind === 'error' || (!res.supersededByNewerRead && coordinator.isCurrent(scopeKey))) {
          setStopsState((prev) => ({ ...prev, loading: false }));
        }
        return;
      }
      const incoming = Array.isArray(res.data?.foodStops) ? res.data.foodStops : [];
      const pag = normalizeManagementPagination(res.data?.pagination, { fallbackLimit: 25 });
      setStopsState((prev) => ({
        loading: false,
        items: append ? mergeUniqueById(prev.items, incoming) : incoming,
        pagination: pag,
        page: pageNum,
      }));
    },
    [coordinator, scopeKey]
  );

  const fetchOperatorsPage = useCallback(
    async (pageNum, append = false, signal) => {
      if (!showAdminOwnership) return;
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
        page: pageNum,
      }));
    },
    [coordinator, scopeKey, showAdminOwnership]
  );

  useEffect(() => {
    const controller = new AbortController();
    const loadSupportData = async () => {
      await fetchStopsPage(1, false, controller.signal);
      if (showAdminOwnership) {
        await fetchOperatorsPage(1, false, controller.signal);
      }
    };
    loadSupportData();
    return () => controller.abort();
  }, [fetchStopsPage, fetchOperatorsPage, showAdminOwnership, catalogRefreshSignal]);

  const buildPartnersQuery = useCallback(
    (overridePage) => {
      const q = {
        page: overridePage ?? filters.page,
        limit: PAGE_LIMIT,
      };
      if (filters.debouncedSearch) q.search = filters.debouncedSearch;
      if (filters.foodStopId) q.foodStopId = filters.foodStopId;
      if (filters.isActive === 'true') q.isActive = true;
      else if (filters.isActive === 'false') q.isActive = false;

      if (showAdminOwnership && filters.operatorFilter !== 'all') {
        q.operatorId = filters.operatorFilter;
      }
      return q;
    },
    [
      filters.page,
      filters.debouncedSearch,
      filters.foodStopId,
      filters.isActive,
      filters.operatorFilter,
      showAdminOwnership,
    ]
  );

  useEffect(() => {
    const controller = new AbortController();
    const loadPartners = async () => {
      const res = await coordinator.runRead({
        scopeKey,
        channel: 'food-partners-list',
        signal: controller.signal,
        fetchFn: ({ signal }) => listFoodPartners(buildPartnersQuery(), { signal }),
      });

      if (!res.ok) {
        if (res.kind === 'error') {
          setListState((prev) => ({
            ...prev,
            loading: false,
            error: res.message || 'Unable to load food partners.',
          }));
        } else if (!res.supersededByNewerRead && coordinator.isCurrent(scopeKey)) {
          setListState((prev) => ({ ...prev, loading: false }));
        }
        return;
      }

      const items = Array.isArray(res.data?.partners) ? res.data.partners : [];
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

    loadPartners();
    return () => controller.abort();
  }, [coordinator, scopeKey, buildPartnersQuery, reloadNonce]);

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

  const applyRefreshedList = (refreshData) => {
    if (!refreshData) return;
    const items = Array.isArray(refreshData.partners) ? refreshData.partners : [];
    const pagination = normalizeManagementPagination(refreshData.pagination, {
      fallbackLimit: PAGE_LIMIT,
    });
    const clamped = resolvePostMutationPage(filters.page, pagination);
    if (clamped !== filters.page) {
      setFilters((prev) => ({ ...prev, page: clamped }));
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
    const isEdit = formModal.mode === 'edit' && formModal.editingPartner;
    const partnerId = isEdit ? toIdString(formModal.editingPartner._id) : '';
    const lockKey = isEdit ? `partner:update:${partnerId}` : `partner:create:${scopeKey}`;

    setFormModal((prev) => ({ ...prev, submitting: true, error: '', uncertain: false }));

    const result = await executeCatalogMutationAndRefresh({
      coordinator,
      lockKey,
      scopeKey,
      refreshChannel: 'food-partners-list',
      mutateFn: () => (isEdit ? updateFoodPartner(partnerId, payload) : createFoodPartner(payload)),
      refreshFn: ({ signal }) =>
        listFoodPartners(buildPartnersQuery(isEdit ? filters.page : 1), { signal }),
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

    toast.success(isEdit ? 'Food partner updated.' : 'Food partner created.');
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

  const handleToggleAcceptingOrders = async (partner) => {
    const canManage = canUserManageFoodPartner(user, partner);
    if (!canManage.allowed) {
      toast.error(canManage.reason);
      return;
    }
    if (!partner.isActive) {
      toast.error('Inactive partners cannot accept orders.');
      return;
    }

    const partnerId = toIdString(partner._id);
    const nextAccepting = !partner.isAcceptingOrders;

    const result = await executeCatalogMutationAndRefresh({
      coordinator,
      lockKey: `partner:accepting:${partnerId}`,
      scopeKey,
      refreshChannel: 'food-partners-list',
      mutateFn: () => updateFoodPartner(partnerId, { isAcceptingOrders: nextAccepting }),
      refreshFn: ({ signal }) => listFoodPartners(buildPartnersQuery(), { signal }),
    });

    if (result.kind === 'blocked_in_flight' || result.kind === 'stale_scope') return;

    if (!result.ok) {
      toast.error(result.message || 'Unable to update accepting-orders status.');
      if (result.uncertainOutcome) {
        setReloadNonce((n) => n + 1);
      }
      return;
    }

    toast.success(
      nextAccepting
        ? `"${partner.name}" is now accepting orders.`
        : `"${partner.name}" paused new pre-orders.`
    );
    if (result.refreshed) {
      applyRefreshedList(result.refreshData);
    } else if (result.refreshError) {
      setListState((prev) => ({ ...prev, refreshWarning: result.refreshError }));
    }
    onCatalogUpdated?.();
  };

  const handleReactivatePartner = async (partner) => {
    const canManage = canUserManageFoodPartner(user, partner);
    if (!canManage.allowed) {
      toast.error(canManage.reason);
      return;
    }
    const partnerId = toIdString(partner._id);

    // Backend sets isActive: true without silently enabling isAcceptingOrders
    const result = await executeCatalogMutationAndRefresh({
      coordinator,
      lockKey: `partner:reactivate:${partnerId}`,
      scopeKey,
      refreshChannel: 'food-partners-list',
      mutateFn: () => updateFoodPartner(partnerId, { isActive: true }),
      refreshFn: ({ signal }) => listFoodPartners(buildPartnersQuery(), { signal }),
    });

    if (result.kind === 'blocked_in_flight' || result.kind === 'stale_scope') return;

    if (!result.ok) {
      toast.error(result.message || 'Unable to reactivate partner.');
      if (result.uncertainOutcome) {
        setReloadNonce((n) => n + 1);
      }
      return;
    }

    toast.success(`"${partner.name}" reactivated (accepting orders remains paused until enabled).`);
    if (result.refreshed) {
      applyRefreshedList(result.refreshData);
    } else if (result.refreshError) {
      setListState((prev) => ({ ...prev, refreshWarning: result.refreshError }));
    }
    onCatalogUpdated?.();
  };

  const handleDeactivateConfirm = async () => {
    const partner = confirmDialog.partner;
    if (!partner) return;
    const partnerId = toIdString(partner._id);

    setConfirmDialog((prev) => ({ ...prev, submitting: true, error: '' }));

    const result = await executeCatalogMutationAndRefresh({
      coordinator,
      lockKey: `partner:deactivate:${partnerId}`,
      scopeKey,
      refreshChannel: 'food-partners-list',
      mutateFn: () => deactivateFoodPartner(partnerId),
      refreshFn: ({ signal }) => listFoodPartners(buildPartnersQuery(), { signal }),
    });

    if (result.kind === 'blocked_in_flight' || result.kind === 'stale_scope') return;

    if (!result.ok) {
      setConfirmDialog((prev) => ({
        ...prev,
        submitting: false,
        error: result.uncertainOutcome
          ? `${result.message} Refresh the partners list to verify current state.`
          : result.message,
      }));
      if (result.uncertainOutcome) {
        setReloadNonce((n) => n + 1);
      }
      return;
    }

    toast.success('Food partner deactivated.');
    if (result.refreshed) {
      applyRefreshedList(result.refreshData);
    } else if (result.refreshError) {
      setListState((prev) => ({ ...prev, refreshWarning: result.refreshError }));
    }
    onCatalogUpdated?.();
    setConfirmDialog((prev) => ({ ...prev, open: false, submitting: false, error: '' }));
  };

  return (
    <section aria-labelledby="food-partners-section-heading" className="card" style={{ background: 'var(--color-bg-secondary)' }}>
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
            <Store size={18} color="var(--color-accent-light)" aria-hidden="true" />
            <h2 id="food-partners-section-heading" style={{ fontSize: '1.25rem', fontWeight: 700, margin: 0 }}>
              Food Partners ({listState.pagination.total})
            </h2>
          </div>
          <p style={{ fontSize: '0.83rem', color: 'var(--color-text-secondary)', margin: '0.2rem 0 0' }}>
            {showAdminOwnership
              ? 'Manage platform-wide and operator-company food partners across active stops.'
              : 'Manage food partners owned by your operator company. Platform-wide partners are admin-only.'}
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
            onClick={(e) =>
              setFormModal({
                open: true,
                mode: 'create',
                editingPartner: null,
                submitting: false,
                error: '',
                uncertain: false,
                triggerEl: e.currentTarget,
              })
            }
            className="btn btn-primary btn-sm"
          >
            <Plus size={15} aria-hidden="true" />
            Add Food Partner
          </button>
        </div>
      </div>

      {/* Filters */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: '0.75rem',
          marginBottom: '1.1rem',
        }}
      >
        <div>
          <label htmlFor="partners-search-input" className="label" style={{ fontSize: '0.72rem' }}>
            Search Partner Name
          </label>
          <input
            id="partners-search-input"
            type="text"
            className="input"
            placeholder="e.g., Highway Kitchen..."
            value={filters.searchInput}
            onChange={(e) => handleSearchChange(e.target.value)}
          />
        </div>

        <div>
          <label htmlFor="partners-stop-filter" className="label" style={{ fontSize: '0.72rem' }}>
            Filter by Food Stop
          </label>
          <select
            id="partners-stop-filter"
            className="input"
            value={filters.foodStopId}
            onChange={(e) => handleFilterChange({ foodStopId: e.target.value })}
          >
            <option value="">All Food Stops</option>
            {stopsState.items.map((stop) => (
              <option key={toIdString(stop._id)} value={toIdString(stop._id)}>
                {stop.stopName} ({stop.city})
              </option>
            ))}
          </select>
        </div>

        {showAdminOwnership && (
          <div>
            <label htmlFor="partners-ownership-filter" className="label" style={{ fontSize: '0.72rem' }}>
              Ownership Scope
            </label>
            <select
              id="partners-ownership-filter"
              className="input"
              value={filters.operatorFilter}
              onChange={(e) => handleFilterChange({ operatorFilter: e.target.value })}
            >
              <option value="all">All Ownerships</option>
              <option value="platform">Platform-Wide Only</option>
              {operatorsState.items.map((op) => (
                <option key={toIdString(op._id)} value={toIdString(op._id)}>
                  Operator: {op.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div>
          <label htmlFor="partners-status-filter" className="label" style={{ fontSize: '0.72rem' }}>
            Active Status
          </label>
          <select
            id="partners-status-filter"
            className="input"
            value={filters.isActive}
            onChange={(e) => handleFilterChange({ isActive: e.target.value })}
          >
            <option value="all">All Partners</option>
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
          Loading food partners...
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
            No food partners matched your current filters.
          </p>
        </div>
      ) : (
        <>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem', textAlign: 'left' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-secondary)' }}>
                  <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>Partner &amp; Phone</th>
                  <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>Food Stop</th>
                  <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>Ownership</th>
                  <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>Hours &amp; Prep</th>
                  <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>State</th>
                  <th scope="col" style={{ padding: '0.7rem 0.5rem', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {listState.items.map((partner) => {
                  const partnerId = toIdString(partner._id);
                  const ownershipBadge = formatOwnershipBadge(partner);
                  const managePermission = canUserManageFoodPartner(user, partner);
                  const stopObj =
                    partner.foodStopId && typeof partner.foodStopId === 'object'
                      ? partner.foodStopId
                      : null;
                  const isMenuSelected = selectedMenuPartnerId === partnerId;

                  return (
                    <tr key={partnerId} style={{ borderBottom: '1px solid var(--color-border)' }}>
                      <td style={{ padding: '0.75rem 0.5rem' }}>
                        <strong style={{ color: 'var(--color-text-primary)' }}>{partner.name}</strong>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                          {partner.contactPhone || 'No contact phone'}
                        </div>
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem', color: 'var(--color-text-secondary)' }}>
                        {stopObj ? `${stopObj.stopName} (${stopObj.city})` : toIdString(partner.foodStopId)}
                        {stopObj?.isActive === false && (
                          <span className="badge badge-red" style={{ marginLeft: '0.4rem', fontSize: '0.65rem' }}>
                            Stop Inactive
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem' }}>
                        <span className={`badge ${ownershipBadge.badgeClass}`}>
                          {ownershipBadge.label}
                        </span>
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem', color: 'var(--color-text-secondary)' }}>
                        <div>
                          {partner.operatingHours?.openTime || '06:00'} – {partner.operatingHours?.closeTime || '23:00'}
                        </div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                          Prep lead: {partner.prepLeadMinutes} mins
                        </div>
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', alignItems: 'flex-start' }}>
                          <span className={`badge ${partner.isActive ? 'badge-green' : 'badge-red'}`}>
                            {partner.isActive ? 'Active' : 'Inactive'}
                          </span>
                          <span className={`badge ${partner.isAcceptingOrders && partner.isActive ? 'badge-gold' : 'badge-gray'}`}>
                            {partner.isActive
                              ? partner.isAcceptingOrders
                                ? 'Accepting Orders'
                                : 'Paused'
                              : 'Orders Disabled'}
                          </span>
                        </div>
                      </td>
                      <td style={{ padding: '0.75rem 0.5rem', textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: '0.4rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                          {managePermission.allowed ? (
                            <>
                              <button
                                type="button"
                                onClick={() => onSelectPartnerForMenu?.(partner)}
                                className={`btn btn-sm ${isMenuSelected ? 'btn-primary' : 'btn-secondary'}`}
                                style={{ padding: '0.3rem 0.65rem', fontSize: '0.76rem' }}
                              >
                                <UtensilsCrossed size={13} aria-hidden="true" />
                                Manage Menu
                              </button>

                              {partner.isActive && (
                                <button
                                  type="button"
                                  onClick={() => handleToggleAcceptingOrders(partner)}
                                  className="btn btn-secondary btn-sm"
                                  style={{ padding: '0.3rem 0.65rem', fontSize: '0.76rem' }}
                                >
                                  {partner.isAcceptingOrders ? (
                                    <>
                                      <PauseCircle size={13} aria-hidden="true" />
                                      Pause Orders
                                    </>
                                  ) : (
                                    <>
                                      <PlayCircle size={13} aria-hidden="true" />
                                      Resume Orders
                                    </>
                                  )}
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={(e) =>
                                  setFormModal({
                                    open: true,
                                    mode: 'edit',
                                    editingPartner: partner,
                                    submitting: false,
                                    error: '',
                                    uncertain: false,
                                    triggerEl: e.currentTarget,
                                  })
                                }
                                className="btn btn-secondary btn-sm"
                                style={{ padding: '0.3rem 0.65rem', fontSize: '0.76rem' }}
                              >
                                <Edit2 size={13} aria-hidden="true" />
                                Edit
                              </button>

                              {partner.isActive ? (
                                <button
                                  type="button"
                                  onClick={(e) =>
                                    setConfirmDialog({
                                      open: true,
                                      partner,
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
                                  onClick={() => handleReactivatePartner(partner)}
                                  className="btn btn-secondary btn-sm"
                                  style={{ padding: '0.3rem 0.65rem', fontSize: '0.76rem' }}
                                >
                                  <RotateCcw size={13} aria-hidden="true" />
                                  Reactivate
                                </button>
                              )}
                            </>
                          ) : (
                            <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                              {managePermission.reason}
                            </span>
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

      <FoodPartnerForm
        key={`${formModal.mode}:${toIdString(formModal.editingPartner?._id) || 'new'}:${formModal.open}`}
        open={formModal.open}
        mode={formModal.mode}
        editingPartner={formModal.editingPartner}
        user={user}
        activeStops={stopsState.items}
        stopsPagination={stopsState.pagination}
        stopsLoading={stopsState.loading}
        onLoadMoreStops={() => {
          if (!stopsState.loading && stopsState.pagination.hasNextPage) {
            setStopsState((prev) => ({ ...prev, loading: true }));
            fetchStopsPage(stopsState.page + 1, true);
          }
        }}
        operators={operatorsState.items}
        operatorsPagination={operatorsState.pagination}
        operatorsLoading={operatorsState.loading}
        onLoadMoreOperators={() => {
          if (showAdminOwnership && !operatorsState.loading && operatorsState.pagination.hasNextPage) {
            setOperatorsState((prev) => ({ ...prev, loading: true }));
            fetchOperatorsPage(operatorsState.page + 1, true);
          }
        }}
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
        title="Deactivate Food Partner?"
        description={
          confirmDialog.partner
            ? `Deactivating "${confirmDialog.partner.name}" stops accepting new pre-orders for future passenger bookings.`
            : ''
        }
        warningNote="Partners referenced by existing food orders cannot be deactivated via DELETE. Menu items are not automatically deleted."
        confirmLabel="Deactivate Partner"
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
