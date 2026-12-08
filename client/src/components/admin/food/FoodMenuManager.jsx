import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import {
  UtensilsCrossed,
  Plus,
  RefreshCw,
  Edit2,
  PowerOff,
  RotateCcw,
  AlertCircle,
  PauseCircle,
  PlayCircle,
  Store,
} from 'lucide-react';
import {
  createMenuItem,
  deactivateMenuItem,
  listPartnerMenu,
  updateMenuItem,
} from '../../../services/foodManagementApi';
import { canUserManageFoodPartner } from '../../../utils/foodManagementHelpers';
import { FOOD_MENU_CATEGORIES, toIdString } from '../../../utils/foodOrderHelpers';
import {
  executeCatalogMutationAndRefresh,
  filterMenuItemsLocally,
  formatOwnershipBadge,
} from '../../../utils/foodCatalogController';
import FoodMenuItemForm from './FoodMenuItemForm';
import CatalogConfirmModal from './CatalogConfirmModal';

export default function FoodMenuManager({
  user,
  scopeKey,
  coordinator,
  selectedPartner = null,
  onClearSelectedPartner,
}) {
  const partnerId = toIdString(selectedPartner?._id);
  const partnerPermission = selectedPartner
    ? canUserManageFoodPartner(user, selectedPartner)
    : { allowed: false, reason: 'Select an authorized partner from Food Partners first.' };

  const [filters, setFilters] = useState({
    isAvailable: 'all',
    isActive: 'all',
    category: 'all',
  });

  const [menuState, setMenuState] = useState({
    loading: Boolean(partnerId && partnerPermission.allowed),
    items: [],
    error: '',
    refreshWarning: '',
  });
  const [reloadNonce, setReloadNonce] = useState(0);

  const [formModal, setFormModal] = useState({
    open: false,
    mode: 'create',
    editingItem: null,
    submitting: false,
    error: '',
    uncertain: false,
    triggerEl: null,
  });

  const [confirmDialog, setConfirmDialog] = useState({
    open: false,
    item: null,
    submitting: false,
    error: '',
    triggerEl: null,
  });

  const buildMenuQuery = useCallback(() => {
    const q = {};
    if (filters.isAvailable === 'true') q.isAvailable = true;
    else if (filters.isAvailable === 'false') q.isAvailable = false;

    if (filters.isActive === 'true') q.isActive = true;
    else if (filters.isActive === 'false') q.isActive = false;
    return q;
  }, [filters.isAvailable, filters.isActive]);

  useEffect(() => {
    if (!partnerId || !partnerPermission.allowed) return undefined;

    const controller = new AbortController();
    const loadMenu = async () => {
      const res = await coordinator.runRead({
        scopeKey,
        channel: 'partner-menu',
        signal: controller.signal,
        fetchFn: ({ signal }) => listPartnerMenu(partnerId, buildMenuQuery(), { signal }),
      });

      if (!res.ok) {
        if (res.kind === 'error') {
          setMenuState((prev) => ({
            ...prev,
            loading: false,
            error: res.message || 'Unable to load partner menu.',
          }));
        } else if (!res.supersededByNewerRead && coordinator.isCurrent(scopeKey)) {
          setMenuState((prev) => ({ ...prev, loading: false }));
        }
        return;
      }

      const items = Array.isArray(res.data?.menuItems) ? res.data.menuItems : [];
      setMenuState({
        loading: false,
        items,
        error: '',
        refreshWarning: '',
      });
    };

    loadMenu();
    return () => controller.abort();
  }, [coordinator, scopeKey, partnerId, partnerPermission.allowed, buildMenuQuery, reloadNonce]);

  const handleServerFilterChange = (patch) => {
    setMenuState((prev) => ({ ...prev, loading: true, error: '', refreshWarning: '' }));
    setFilters((prev) => ({ ...prev, ...patch }));
  };

  const handleManualRefresh = () => {
    setMenuState((prev) => ({ ...prev, loading: true, error: '', refreshWarning: '' }));
    setReloadNonce((n) => n + 1);
  };

  const applyRefreshedMenu = (refreshData) => {
    if (!refreshData) return;
    setMenuState({
      loading: false,
      items: Array.isArray(refreshData.menuItems) ? refreshData.menuItems : [],
      error: '',
      refreshWarning: '',
    });
  };

  const handleFormSubmit = async (payload) => {
    const isEdit = formModal.mode === 'edit' && formModal.editingItem;
    const itemId = isEdit ? toIdString(formModal.editingItem._id) : '';
    const lockKey = isEdit
      ? `menu:update:${itemId}`
      : `menu:create:${partnerId}:${scopeKey}`;

    setFormModal((prev) => ({ ...prev, submitting: true, error: '', uncertain: false }));

    const result = await executeCatalogMutationAndRefresh({
      coordinator,
      lockKey,
      scopeKey,
      refreshChannel: 'partner-menu',
      mutateFn: () =>
        isEdit ? updateMenuItem(itemId, payload) : createMenuItem(partnerId, payload),
      refreshFn: ({ signal }) => listPartnerMenu(partnerId, buildMenuQuery(), { signal }),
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

    toast.success(isEdit ? 'Menu item updated.' : 'Menu item added.');
    if (result.refreshed) {
      applyRefreshedMenu(result.refreshData);
    } else if (result.refreshError) {
      setMenuState((prev) => ({ ...prev, refreshWarning: result.refreshError }));
    }
    setFormModal((prev) => ({
      ...prev,
      open: false,
      submitting: false,
      error: '',
      uncertain: false,
    }));
  };

  const handleToggleAvailability = async (item) => {
    if (!partnerPermission.allowed) {
      toast.error(partnerPermission.reason);
      return;
    }
    if (item.isActive === false) {
      toast.error('Inactive menu items cannot be marked available.');
      return;
    }

    const itemId = toIdString(item._id);
    const nextAvail = !item.isAvailable;

    const result = await executeCatalogMutationAndRefresh({
      coordinator,
      lockKey: `menu:avail:${itemId}`,
      scopeKey,
      refreshChannel: 'partner-menu',
      mutateFn: () => updateMenuItem(itemId, { isAvailable: nextAvail }),
      refreshFn: ({ signal }) => listPartnerMenu(partnerId, buildMenuQuery(), { signal }),
    });

    if (result.kind === 'blocked_in_flight' || result.kind === 'stale_scope') return;

    if (!result.ok) {
      toast.error(result.message || 'Unable to update item availability.');
      if (result.uncertainOutcome) {
        setReloadNonce((n) => n + 1);
      }
      return;
    }

    toast.success(
      nextAvail ? `"${item.name}" marked available.` : `"${item.name}" marked out of stock.`
    );
    if (result.refreshed) {
      applyRefreshedMenu(result.refreshData);
    } else if (result.refreshError) {
      setMenuState((prev) => ({ ...prev, refreshWarning: result.refreshError }));
    }
  };

  const handleReactivateItem = async (item) => {
    const itemId = toIdString(item._id);
    const result = await executeCatalogMutationAndRefresh({
      coordinator,
      lockKey: `menu:reactivate:${itemId}`,
      scopeKey,
      refreshChannel: 'partner-menu',
      mutateFn: () => updateMenuItem(itemId, { isActive: true }),
      refreshFn: ({ signal }) => listPartnerMenu(partnerId, buildMenuQuery(), { signal }),
    });

    if (result.kind === 'blocked_in_flight' || result.kind === 'stale_scope') return;

    if (!result.ok) {
      toast.error(result.message || 'Unable to reactivate menu item.');
      if (result.uncertainOutcome) {
        setReloadNonce((n) => n + 1);
      }
      return;
    }

    toast.success(`"${item.name}" reactivated (availability stays paused until enabled).`);
    if (result.refreshed) {
      applyRefreshedMenu(result.refreshData);
    } else if (result.refreshError) {
      setMenuState((prev) => ({ ...prev, refreshWarning: result.refreshError }));
    }
  };

  const handleDeactivateConfirm = async () => {
    const item = confirmDialog.item;
    if (!item) return;
    const itemId = toIdString(item._id);

    setConfirmDialog((prev) => ({ ...prev, submitting: true, error: '' }));

    const result = await executeCatalogMutationAndRefresh({
      coordinator,
      lockKey: `menu:deactivate:${itemId}`,
      scopeKey,
      refreshChannel: 'partner-menu',
      mutateFn: () => deactivateMenuItem(itemId),
      refreshFn: ({ signal }) => listPartnerMenu(partnerId, buildMenuQuery(), { signal }),
    });

    if (result.kind === 'blocked_in_flight' || result.kind === 'stale_scope') return;

    if (!result.ok) {
      setConfirmDialog((prev) => ({
        ...prev,
        submitting: false,
        error: result.uncertainOutcome
          ? `${result.message} Refresh the partner menu to verify current state.`
          : result.message,
      }));
      if (result.uncertainOutcome) {
        setReloadNonce((n) => n + 1);
      }
      return;
    }

    toast.success('Menu item deactivated.');
    if (result.refreshed) {
      applyRefreshedMenu(result.refreshData);
    } else if (result.refreshError) {
      setMenuState((prev) => ({ ...prev, refreshWarning: result.refreshError }));
    }
    setConfirmDialog((prev) => ({ ...prev, open: false, submitting: false, error: '' }));
  };

  if (!selectedPartner) {
    return (
      <section aria-labelledby="food-menu-empty-heading" className="card" style={{ background: 'var(--color-bg-secondary)' }}>
        <div style={{ textAlign: 'center', padding: '2rem 1rem' }}>
          <Store size={28} color="var(--color-accent-light)" aria-hidden="true" style={{ margin: '0 auto 0.75rem' }} />
          <h2 id="food-menu-empty-heading" style={{ fontSize: '1.2rem', fontWeight: 700, marginBottom: '0.4rem' }}>
            Select a Food Partner to Manage Menu
          </h2>
          <p style={{ fontSize: '0.88rem', color: 'var(--color-text-secondary)', maxWidth: '520px', margin: '0 auto' }}>
            Choose <strong>Manage Menu</strong> on any authorized partner in the Food Partners tab to inspect, add, update, or deactivate menu items without bulk menu fetching.
          </p>
        </div>
      </section>
    );
  }

  if (!partnerPermission.allowed) {
    return (
      <section aria-labelledby="food-menu-unauthorized-heading" className="card" style={{ background: 'var(--color-bg-secondary)' }}>
        <div role="alert" style={{ color: '#f87171', fontSize: '0.9rem' }}>
          <h2 id="food-menu-unauthorized-heading" style={{ fontSize: '1.15rem', marginBottom: '0.4rem' }}>
            Partner Menu Access Restricted
          </h2>
          <p style={{ color: 'var(--color-text-secondary)', marginBottom: '0.75rem' }}>
            {partnerPermission.reason}
          </p>
          {onClearSelectedPartner && (
            <button type="button" onClick={onClearSelectedPartner} className="btn btn-secondary btn-sm">
              Return to Authorized Partners
            </button>
          )}
        </div>
      </section>
    );
  }

  const visibleItems = filterMenuItemsLocally(menuState.items, filters.category);
  const ownershipBadge = formatOwnershipBadge(selectedPartner);

  return (
    <section aria-labelledby="food-menu-section-heading" className="card" style={{ background: 'var(--color-bg-secondary)' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.85rem',
          marginBottom: '1.1rem',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <UtensilsCrossed size={18} color="var(--color-accent-light)" aria-hidden="true" />
            <h2 id="food-menu-section-heading" style={{ fontSize: '1.25rem', fontWeight: 700, margin: 0 }}>
              Menu: {selectedPartner.name} ({visibleItems.length})
            </h2>
            <span className={`badge ${ownershipBadge.badgeClass}`}>{ownershipBadge.label}</span>
            {!selectedPartner.isActive && <span className="badge badge-red">Partner Inactive</span>}
          </div>
          <p style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', margin: '0.25rem 0 0' }}>
            Unpaginated partner catalog. Price updates apply strictly to future passenger orders; past order snapshots stay untouched.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem' }}>
          {onClearSelectedPartner && (
            <button type="button" onClick={onClearSelectedPartner} className="btn btn-secondary btn-sm">
              Change Partner
            </button>
          )}
          <button
            type="button"
            disabled={menuState.loading}
            onClick={handleManualRefresh}
            className="btn btn-secondary btn-sm"
          >
            <RefreshCw size={14} className={menuState.loading ? 'spin' : ''} aria-hidden="true" />
            Refresh Menu
          </button>
          <button
            type="button"
            disabled={!selectedPartner.isActive}
            title={
              selectedPartner.isActive
                ? 'Add a new item to this partner menu'
                : 'Reactivate this partner before adding menu items'
            }
            onClick={(e) =>
              setFormModal({
                open: true,
                mode: 'create',
                editingItem: null,
                submitting: false,
                error: '',
                uncertain: false,
                triggerEl: e.currentTarget,
              })
            }
            className="btn btn-primary btn-sm"
          >
            <Plus size={15} aria-hidden="true" />
            Add Menu Item
          </button>
        </div>
      </div>

      {/* Filters */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
          gap: '0.75rem',
          marginBottom: '1.1rem',
        }}
      >
        <div>
          <label htmlFor="menu-category-filter" className="label" style={{ fontSize: '0.72rem' }}>
            Category (Local Filter)
          </label>
          <select
            id="menu-category-filter"
            className="input"
            value={filters.category}
            onChange={(e) => setFilters((prev) => ({ ...prev, category: e.target.value }))}
          >
            <option value="all">All Categories</option>
            {FOOD_MENU_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat.charAt(0).toUpperCase() + cat.slice(1)}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="menu-availability-filter" className="label" style={{ fontSize: '0.72rem' }}>
            Availability (Server Filter)
          </label>
          <select
            id="menu-availability-filter"
            className="input"
            value={filters.isAvailable}
            onChange={(e) => handleServerFilterChange({ isAvailable: e.target.value })}
          >
            <option value="all">All Availability</option>
            <option value="true">Available Only</option>
            <option value="false">Unavailable Only</option>
          </select>
        </div>

        <div>
          <label htmlFor="menu-active-filter" className="label" style={{ fontSize: '0.72rem' }}>
            Active State (Server Filter)
          </label>
          <select
            id="menu-active-filter"
            className="input"
            value={filters.isActive}
            onChange={(e) => handleServerFilterChange({ isActive: e.target.value })}
          >
            <option value="all">All States</option>
            <option value="true">Active Only</option>
            <option value="false">Inactive Only</option>
          </select>
        </div>
      </div>

      {menuState.refreshWarning && (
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
          <span>{menuState.refreshWarning}</span>
          <button type="button" onClick={handleManualRefresh} className="btn btn-secondary btn-sm">
            Retry Refresh
          </button>
        </div>
      )}

      {menuState.loading ? (
        <div role="status" style={{ padding: '2rem 0', textAlign: 'center', color: 'var(--color-text-secondary)' }}>
          <span className="spinner" aria-hidden="true" style={{ marginRight: '0.5rem' }} />
          Loading partner menu items...
        </div>
      ) : menuState.error ? (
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
            <span>{menuState.error}</span>
          </div>
          <button type="button" onClick={handleManualRefresh} className="btn btn-secondary btn-sm">
            <RefreshCw size={14} aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : visibleItems.length === 0 ? (
        <div
          style={{
            padding: '2rem 1rem',
            borderRadius: '10px',
            background: 'var(--color-bg-primary)',
            border: '1px solid var(--color-border)',
            textAlign: 'center',
            color: 'var(--color-text-secondary)',
          }}
        >
          <p style={{ margin: '0 0 0.75rem', fontSize: '0.9rem' }}>
            No menu items matched your filters for {selectedPartner.name}.
          </p>
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem', textAlign: 'left' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-secondary)' }}>
                <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>Item</th>
                <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>Category &amp; Diet</th>
                <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>Price</th>
                <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>Max Qty / Sort</th>
                <th scope="col" style={{ padding: '0.7rem 0.5rem' }}>State</th>
                <th scope="col" style={{ padding: '0.7rem 0.5rem', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((item) => {
                const itemId = toIdString(item._id);
                const isActive = item.isActive !== false;
                const isAvailable = Boolean(isActive && item.isAvailable);

                return (
                  <tr key={itemId} style={{ borderBottom: '1px solid var(--color-border)' }}>
                    <td style={{ padding: '0.75rem 0.5rem', maxWidth: '240px' }}>
                      <strong style={{ color: 'var(--color-text-primary)' }}>{item.name}</strong>
                      {item.description && (
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                          {item.description}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '0.75rem 0.5rem' }}>
                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                        <span className="badge badge-gray" style={{ textTransform: 'capitalize' }}>
                          {item.category}
                        </span>
                        <span className={`badge ${item.isVegetarian ? 'badge-green' : 'badge-red'}`}>
                          {item.isVegetarian ? 'Veg' : 'Non-Veg'}
                        </span>
                      </div>
                    </td>
                    <td style={{ padding: '0.75rem 0.5rem', fontWeight: 700, color: 'var(--color-accent-light)' }}>
                      ₹{item.price}
                    </td>
                    <td style={{ padding: '0.75rem 0.5rem', color: 'var(--color-text-secondary)' }}>
                      <div>Max {item.maxQuantityPerOrder}</div>
                      <div style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)' }}>
                        Sort #{item.sortOrder ?? 0}
                      </div>
                    </td>
                    <td style={{ padding: '0.75rem 0.5rem' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', alignItems: 'flex-start' }}>
                        <span className={`badge ${isActive ? 'badge-green' : 'badge-red'}`}>
                          {isActive ? 'Active' : 'Inactive'}
                        </span>
                        <span className={`badge ${isAvailable ? 'badge-gold' : 'badge-gray'}`}>
                          {isActive ? (isAvailable ? 'Available' : 'Out of Stock') : 'Unavailable'}
                        </span>
                      </div>
                    </td>
                    <td style={{ padding: '0.75rem 0.5rem', textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: '0.4rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {isActive && (
                          <button
                            type="button"
                            onClick={() => handleToggleAvailability(item)}
                            className="btn btn-secondary btn-sm"
                            style={{ padding: '0.3rem 0.65rem', fontSize: '0.76rem' }}
                          >
                            {isAvailable ? (
                              <>
                                <PauseCircle size={13} aria-hidden="true" />
                                Mark Unavailable
                              </>
                            ) : (
                              <>
                                <PlayCircle size={13} aria-hidden="true" />
                                Mark Available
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
                              editingItem: item,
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
                        {isActive ? (
                          <button
                            type="button"
                            onClick={(e) =>
                              setConfirmDialog({
                                open: true,
                                item,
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
                            onClick={() => handleReactivateItem(item)}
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
      )}

      <FoodMenuItemForm
        key={`${formModal.mode}:${toIdString(formModal.editingItem?._id) || 'new'}:${formModal.open}`}
        open={formModal.open}
        mode={formModal.mode}
        editingItem={formModal.editingItem}
        partner={selectedPartner}
        isSubmitting={formModal.submitting}
        serverError={formModal.error}
        uncertainOutcome={formModal.uncertain}
        onRefreshMenu={() => {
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
        title="Deactivate Menu Item?"
        description={
          confirmDialog.item
            ? `Deactivating "${confirmDialog.item.name}" marks it inactive and unavailable for future food orders.`
            : ''
        }
        warningNote="Menu items referenced by existing passenger food orders cannot be deactivated via DELETE; edit the item to mark it unavailable instead."
        confirmLabel="Deactivate Item"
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
