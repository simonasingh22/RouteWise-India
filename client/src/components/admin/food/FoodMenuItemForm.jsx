import { useEffect, useRef, useState } from 'react';
import { X, AlertCircle, AlertTriangle, RefreshCw, Info } from 'lucide-react';
import {
  MENU_DESCRIPTION_MAX_LENGTH,
  MENU_MAX_QTY_DEFAULT,
  MENU_MAX_QTY_MAX,
  MENU_MAX_QTY_MIN,
  MENU_NAME_MAX_LENGTH,
  MENU_NAME_MIN_LENGTH,
  MENU_PRICE_MAX,
  MENU_PRICE_MIN,
  validateMenuItemPayload,
} from '../../../utils/foodManagementHelpers';
import { FOOD_MENU_CATEGORIES } from '../../../utils/foodOrderHelpers';
import {
  restoreDialogFocusOnClose,
  trapDialogFocusOnKeyDown,
} from '../../../utils/foodCatalogController';

const CATEGORY_LABELS = {
  snacks: 'Snacks',
  meals: 'Meals',
  beverages: 'Beverages',
  combos: 'Combos',
};

const getInitialValues = (editingItem) => {
  if (!editingItem) {
    return {
      name: '',
      description: '',
      category: 'meals',
      isVegetarian: true,
      price: '',
      maxQuantityPerOrder: String(MENU_MAX_QTY_DEFAULT),
      sortOrder: '0',
      isAvailable: true,
      isActive: true,
    };
  }
  return {
    name: typeof editingItem.name === 'string' ? editingItem.name : '',
    description: typeof editingItem.description === 'string' ? editingItem.description : '',
    category: FOOD_MENU_CATEGORIES.includes(editingItem.category) ? editingItem.category : 'meals',
    isVegetarian: typeof editingItem.isVegetarian === 'boolean' ? editingItem.isVegetarian : true,
    price:
      typeof editingItem.price === 'number' && Number.isFinite(editingItem.price)
        ? String(editingItem.price)
        : '',
    maxQuantityPerOrder:
      editingItem.maxQuantityPerOrder !== undefined && editingItem.maxQuantityPerOrder !== null
        ? String(editingItem.maxQuantityPerOrder)
        : String(MENU_MAX_QTY_DEFAULT),
    sortOrder:
      editingItem.sortOrder !== undefined && editingItem.sortOrder !== null
        ? String(editingItem.sortOrder)
        : '0',
    isAvailable: Boolean(editingItem.isActive !== false && editingItem.isAvailable),
    isActive: typeof editingItem.isActive === 'boolean' ? editingItem.isActive : true,
  };
};

export default function FoodMenuItemForm({
  open,
  mode = 'create',
  editingItem = null,
  partner = null,
  isSubmitting = false,
  serverError = '',
  uncertainOutcome = false,
  onRefreshMenu,
  triggerEl = null,
  onSubmit,
  onClose,
}) {
  const isEdit = mode === 'edit' && Boolean(editingItem);
  const [formValues, setFormValues] = useState(() => getInitialValues(editingItem));
  const [fieldErrors, setFieldErrors] = useState({});

  const dialogRef = useRef(null);
  const firstFieldRef = useRef(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) return undefined;
    firstFieldRef.current?.focus();

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (!isSubmitting) {
          event.preventDefault();
          onClose?.();
        }
        return;
      }
      trapDialogFocusOnKeyDown(event, dialogRef.current);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isSubmitting, onClose]);

  useEffect(() => {
    restoreDialogFocusOnClose({ open, wasOpenRef, triggerEl });
  }, [open, triggerEl]);

  if (!open) return null;

  const handleSubmit = (event) => {
    event.preventDefault();
    if (isSubmitting) return;

    const priceTrimmed = formValues.price.trim();
    const maxQtyTrimmed = formValues.maxQuantityPerOrder.trim();
    const sortTrimmed = formValues.sortOrder.trim();

    const candidate = {
      name: formValues.name,
      description: formValues.description,
      category: formValues.category,
      isVegetarian: formValues.isVegetarian,
      price: priceTrimmed === '' ? '' : Number(priceTrimmed),
      maxQuantityPerOrder: maxQtyTrimmed === '' ? '' : Number(maxQtyTrimmed),
      sortOrder: sortTrimmed === '' ? '' : Number(sortTrimmed),
      isAvailable: formValues.isActive ? formValues.isAvailable : false,
      ...(isEdit ? { isActive: formValues.isActive } : {}),
    };

    const result = validateMenuItemPayload(candidate, { isUpdate: isEdit });
    if (!result.isValid || !result.payload) {
      setFieldErrors(result.errors);
      return;
    }

    setFieldErrors({});
    onSubmit?.(result.payload);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="food-menu-item-form-title"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.78)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem',
        zIndex: 105,
        overflowY: 'auto',
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="card"
        style={{
          maxWidth: '580px',
          width: '100%',
          background: 'var(--color-bg-secondary)',
          margin: 'auto',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '1rem',
          }}
        >
          <h3 id="food-menu-item-form-title" style={{ fontSize: '1.2rem', fontWeight: 700, margin: 0 }}>
            {isEdit ? `Edit Menu Item: ${editingItem.name}` : 'Add Menu Item'}
          </h3>
          <button
            type="button"
            disabled={isSubmitting}
            aria-label="Close menu item form"
            onClick={() => onClose?.()}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--color-text-secondary)',
              cursor: isSubmitting ? 'not-allowed' : 'pointer',
            }}
          >
            <X size={18} />
          </button>
        </div>

        <div
          style={{
            padding: '0.7rem 0.9rem',
            borderRadius: '8px',
            background: 'var(--color-bg-primary)',
            border: '1px solid var(--color-border)',
            marginBottom: '0.9rem',
            fontSize: '0.81rem',
            color: 'var(--color-text-secondary)',
          }}
        >
          <div>
            <strong style={{ color: 'var(--color-text-primary)' }}>Partner:</strong>{' '}
            {partner?.name || 'Selected Partner'}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', marginTop: '0.25rem', color: 'var(--color-accent-gold)' }}>
            <Info size={13} aria-hidden="true" />
            <span>Price updates apply to future orders only; historical food order snapshots remain unchanged.</span>
          </div>
        </div>

        {serverError && (
          <div
            role="alert"
            style={{
              marginBottom: '1rem',
              padding: '0.75rem 0.9rem',
              borderRadius: '8px',
              background: uncertainOutcome
                ? 'rgba(201, 168, 76, 0.14)'
                : 'rgba(192, 57, 43, 0.15)',
              border: uncertainOutcome
                ? '1px solid rgba(201, 168, 76, 0.45)'
                : '1px solid rgba(231, 76, 60, 0.35)',
              color: uncertainOutcome ? 'var(--color-accent-gold-light)' : '#f87171',
              fontSize: '0.84rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 600 }}>
              {uncertainOutcome ? <AlertTriangle size={15} /> : <AlertCircle size={15} />}
              <span>{serverError}</span>
            </div>
            {uncertainOutcome && (
              <div style={{ marginTop: '0.6rem' }}>
                <p style={{ margin: '0 0 0.5rem', color: 'var(--color-text-secondary)', fontSize: '0.79rem' }}>
                  {isEdit
                    ? 'The menu item update could not be confirmed. Refresh the partner menu to check its latest state.'
                    : 'The menu item may already have been added. Refresh the partner menu before submitting again.'}
                </p>
                {onRefreshMenu && (
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => onRefreshMenu()}
                    className="btn btn-secondary btn-sm"
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                    Refresh Partner Menu
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate>
          <div style={{ marginBottom: '0.9rem' }}>
            <label htmlFor="menu-item-name" className="label">
              Item Name <span aria-hidden="true">*</span>
            </label>
            <input
              ref={firstFieldRef}
              id="menu-item-name"
              type="text"
              minLength={MENU_NAME_MIN_LENGTH}
              maxLength={MENU_NAME_MAX_LENGTH}
              className={`input ${fieldErrors.name ? 'error' : ''}`}
              disabled={isSubmitting}
              placeholder="e.g., Masala Dosa"
              value={formValues.name}
              onChange={(e) => {
                setFieldErrors((prev) => ({ ...prev, name: '' }));
                setFormValues((prev) => ({ ...prev, name: e.target.value }));
              }}
            />
            {fieldErrors.name && (
              <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                {fieldErrors.name}
              </p>
            )}
          </div>

          <div style={{ marginBottom: '0.9rem' }}>
            <label htmlFor="menu-item-description" className="label">
              Description (Optional)
            </label>
            <textarea
              id="menu-item-description"
              rows={2}
              maxLength={MENU_DESCRIPTION_MAX_LENGTH}
              className={`input ${fieldErrors.description ? 'error' : ''}`}
              disabled={isSubmitting}
              placeholder="e.g., Served hot with sambar and coconut chutney"
              value={formValues.description}
              onChange={(e) => {
                setFieldErrors((prev) => ({ ...prev, description: '' }));
                setFormValues((prev) => ({ ...prev, description: e.target.value }));
              }}
            />
            {fieldErrors.description && (
              <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                {fieldErrors.description}
              </p>
            )}
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: '0.75rem',
              marginBottom: '0.9rem',
            }}
          >
            <div>
              <label htmlFor="menu-item-category" className="label">
                Category <span aria-hidden="true">*</span>
              </label>
              <select
                id="menu-item-category"
                className={`input ${fieldErrors.category ? 'error' : ''}`}
                disabled={isSubmitting}
                value={formValues.category}
                onChange={(e) => {
                  setFieldErrors((prev) => ({ ...prev, category: '' }));
                  setFormValues((prev) => ({ ...prev, category: e.target.value }));
                }}
              >
                {FOOD_MENU_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat] || cat}
                  </option>
                ))}
              </select>
              {fieldErrors.category && (
                <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                  {fieldErrors.category}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="menu-item-price" className="label">
                Price (₹{MENU_PRICE_MIN}–₹{MENU_PRICE_MAX}) <span aria-hidden="true">*</span>
              </label>
              <input
                id="menu-item-price"
                type="number"
                step="0.01"
                min={MENU_PRICE_MIN}
                max={MENU_PRICE_MAX}
                className={`input ${fieldErrors.price ? 'error' : ''}`}
                disabled={isSubmitting}
                placeholder="e.g., 90"
                value={formValues.price}
                onChange={(e) => {
                  setFieldErrors((prev) => ({ ...prev, price: '' }));
                  setFormValues((prev) => ({ ...prev, price: e.target.value }));
                }}
              />
              {fieldErrors.price && (
                <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                  {fieldErrors.price}
                </p>
              )}
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: '0.75rem',
              marginBottom: '0.9rem',
            }}
          >
            <div>
              <label htmlFor="menu-item-max-qty" className="label">
                Max Qty Per Order ({MENU_MAX_QTY_MIN}–{MENU_MAX_QTY_MAX})
              </label>
              <input
                id="menu-item-max-qty"
                type="number"
                step={1}
                min={MENU_MAX_QTY_MIN}
                max={MENU_MAX_QTY_MAX}
                className={`input ${fieldErrors.maxQuantityPerOrder ? 'error' : ''}`}
                disabled={isSubmitting}
                value={formValues.maxQuantityPerOrder}
                onChange={(e) => {
                  setFieldErrors((prev) => ({ ...prev, maxQuantityPerOrder: '' }));
                  setFormValues((prev) => ({ ...prev, maxQuantityPerOrder: e.target.value }));
                }}
              />
              {fieldErrors.maxQuantityPerOrder && (
                <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                  {fieldErrors.maxQuantityPerOrder}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="menu-item-sort-order" className="label">
                Sort Order (&ge; 0)
              </label>
              <input
                id="menu-item-sort-order"
                type="number"
                step={1}
                min={0}
                className={`input ${fieldErrors.sortOrder ? 'error' : ''}`}
                disabled={isSubmitting}
                value={formValues.sortOrder}
                onChange={(e) => {
                  setFieldErrors((prev) => ({ ...prev, sortOrder: '' }));
                  setFormValues((prev) => ({ ...prev, sortOrder: e.target.value }));
                }}
              />
              {fieldErrors.sortOrder && (
                <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                  {fieldErrors.sortOrder}
                </p>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1.1rem' }}>
            <label
              htmlFor="menu-item-veg-checkbox"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.85rem', cursor: 'pointer' }}
            >
              <input
                id="menu-item-veg-checkbox"
                type="checkbox"
                disabled={isSubmitting}
                checked={formValues.isVegetarian}
                onChange={(e) =>
                  setFormValues((prev) => ({ ...prev, isVegetarian: e.target.checked }))
                }
              />
              <span>Vegetarian item</span>
            </label>

            {isEdit && (
              <label
                htmlFor="menu-item-active-checkbox"
                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.85rem', cursor: 'pointer' }}
              >
                <input
                  id="menu-item-active-checkbox"
                  type="checkbox"
                  disabled={isSubmitting}
                  checked={formValues.isActive}
                  onChange={(e) => {
                    const nextActive = e.target.checked;
                    setFieldErrors((prev) => ({ ...prev, isAvailable: '' }));
                    setFormValues((prev) => ({
                      ...prev,
                      isActive: nextActive,
                      isAvailable: nextActive ? prev.isAvailable : false,
                    }));
                  }}
                />
                <span>Item active in catalog</span>
              </label>
            )}

            <label
              htmlFor="menu-item-available-checkbox"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.5rem',
                fontSize: '0.85rem',
                color: !formValues.isActive ? 'var(--color-text-muted)' : 'var(--color-text-primary)',
                cursor: isSubmitting || !formValues.isActive ? 'not-allowed' : 'pointer',
              }}
            >
              <input
                id="menu-item-available-checkbox"
                type="checkbox"
                disabled={isSubmitting || !formValues.isActive}
                checked={formValues.isActive && formValues.isAvailable}
                onChange={(e) => {
                  setFieldErrors((prev) => ({ ...prev, isAvailable: '' }));
                  setFormValues((prev) => ({ ...prev, isAvailable: e.target.checked }));
                }}
              />
              <span>Available for passenger ordering</span>
            </label>
            {fieldErrors.isAvailable && (
              <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', margin: 0 }}>
                {fieldErrors.isAvailable}
              </p>
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => onClose?.()}
              className="btn btn-secondary btn-sm"
            >
              Cancel
            </button>
            <button type="submit" disabled={isSubmitting} className="btn btn-primary btn-sm">
              {isSubmitting ? 'Saving...' : isEdit ? 'Save Item Changes' : 'Add Menu Item'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
