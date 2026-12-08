import { Plus, Minus, Leaf, UtensilsCrossed } from 'lucide-react';
import {
  FOOD_MENU_CATEGORIES,
  MAX_FOOD_ORDER_LINES,
  canAddMenuLine,
  filterPartnerMenuItems,
  getEffectiveMaxQuantity,
  isValidMenuItemPrice,
  toIdString,
} from '../../utils/foodOrderHelpers';

const CATEGORY_LABELS = {
  all: 'All Categories',
  snacks: 'Snacks',
  meals: 'Meals',
  beverages: 'Beverages',
  combos: 'Combos',
};

const formatCategoryLabel = (cat) => {
  if (!cat || typeof cat !== 'string') return 'Other';
  const clean = cat.trim().toLowerCase();
  return CATEGORY_LABELS[clean] || clean.charAt(0).toUpperCase() + clean.slice(1);
};

export default function FoodMenuBrowser({
  partner,
  selectedCategory = 'all',
  vegetarianOnly = false,
  onCategoryChange,
  onVegetarianOnlyChange,
  cartItems = [],
  windowOpen = false,
  onSetItemQuantity,
}) {
  if (!partner) {
    return (
      <p style={{ fontSize: '0.9rem', color: 'var(--color-text-secondary)' }}>
        Select an eligible stop and open food partner above to browse the menu.
      </p>
    );
  }

  const rawItems = Array.isArray(partner.menuItems) ? partner.menuItems : [];
  if (rawItems.length === 0) {
    return (
      <p style={{ fontSize: '0.9rem', color: 'var(--color-text-secondary)' }}>
        {partner.name} has no available menu items right now.
      </p>
    );
  }

  // Collect standard categories plus any unknown category keys returned by backend
  const extraCategories = Array.from(
    new Set(
      rawItems
        .map((item) =>
          typeof item?.category === 'string' ? item.category.trim().toLowerCase() : ''
        )
        .filter((cat) => cat && !FOOD_MENU_CATEGORIES.includes(cat))
    )
  );
  const categoryOptions = ['all', ...FOOD_MENU_CATEGORIES, ...extraCategories];

  const filteredItems = filterPartnerMenuItems(rawItems, {
    category: selectedCategory,
    vegetarianOnly,
  });

  const qtyByItemId = new Map(
    (Array.isArray(cartItems) ? cartItems : []).map((line) => [
      toIdString(line.menuItemId),
      Number(line.quantity || 0),
    ])
  );

  const distinctCount = (Array.isArray(cartItems) ? cartItems : []).filter(
    (line) => Number(line.quantity) > 0
  ).length;
  const lineCapReached = distinctCount >= MAX_FOOD_ORDER_LINES;

  return (
    <div>
      {/* Filter Controls */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.75rem',
          marginBottom: '1rem',
        }}
      >
        <div
          role="group"
          aria-label="Filter menu by category"
          style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}
        >
          {categoryOptions.map((catKey) => {
            const active = selectedCategory === catKey;
            return (
              <button
                key={catKey}
                type="button"
                aria-pressed={active}
                onClick={() => onCategoryChange?.(catKey)}
                className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
                style={{ padding: '0.35rem 0.75rem', fontSize: '0.78rem' }}
              >
                {formatCategoryLabel(catKey)}
              </button>
            );
          })}
        </div>

        <label
          htmlFor="food-veg-only-filter"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.45rem',
            fontSize: '0.82rem',
            color: 'var(--color-text-primary)',
            cursor: 'pointer',
          }}
        >
          <input
            id="food-veg-only-filter"
            type="checkbox"
            checked={vegetarianOnly}
            onChange={(event) => onVegetarianOnlyChange?.(event.target.checked)}
          />
          <Leaf size={14} color="var(--color-accent-light)" aria-hidden="true" />
          <span>Vegetarian only</span>
        </label>
      </div>

      {!windowOpen && (
        <div
          role="alert"
          style={{
            marginBottom: '1rem',
            padding: '0.75rem 0.9rem',
            borderRadius: '8px',
            background: 'rgba(192, 57, 43, 0.14)',
            border: '1px solid rgba(231, 76, 60, 0.35)',
            color: '#f87171',
            fontSize: '0.83rem',
          }}
        >
          Ordering window for {partner.name} has closed. Menu controls are locked.
        </div>
      )}

      {lineCapReached && windowOpen && (
        <p style={{ fontSize: '0.8rem', color: 'var(--color-accent-gold)', marginBottom: '0.75rem' }}>
          Cart limit reached: maximum {MAX_FOOD_ORDER_LINES} distinct items per order. You can adjust quantities of items already in your cart.
        </p>
      )}

      {filteredItems.length === 0 ? (
        <div
          style={{
            padding: '1.5rem 1rem',
            borderRadius: '10px',
            background: 'var(--color-bg-secondary)',
            border: '1px solid var(--color-border)',
            textAlign: 'center',
          }}
        >
          <UtensilsCrossed size={24} color="var(--color-text-muted)" aria-hidden="true" style={{ margin: '0 auto 0.5rem' }} />
          <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', marginBottom: '0.75rem' }}>
            No menu items match your selected category or vegetarian filter.
          </p>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              onCategoryChange?.('all');
              onVegetarianOnlyChange?.(false);
            }}
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {filteredItems.map((item) => {
            const itemId = toIdString(item._id);
            const currentQty = qtyByItemId.get(itemId) || 0;
            const maxAllowed = getEffectiveMaxQuantity(item.maxQuantityPerOrder);
            const validPrice =
              typeof item.price === 'number' && isValidMenuItemPrice(item.price);
            const canAddLine = canAddMenuLine(cartItems, itemId);
            const canIncrease =
              windowOpen && validPrice && currentQty < maxAllowed && canAddLine;

            return (
              <div
                key={itemId}
                style={{
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid',
                  borderColor: currentQty > 0 ? 'var(--color-accent-secondary)' : 'var(--color-border)',
                  borderRadius: '10px',
                  padding: '0.9rem 1rem',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '0.75rem',
                }}
              >
                <div style={{ flex: '1 1 240px', minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>{item.name}</span>
                    {typeof item.isVegetarian === 'boolean' && (
                      <span
                        className={item.isVegetarian ? 'badge badge-green' : 'badge badge-red'}
                        style={{ fontSize: '0.68rem', padding: '0.1rem 0.45rem' }}
                      >
                        {item.isVegetarian ? 'Veg' : 'Non-Veg'}
                      </span>
                    )}
                    {item.category && (
                      <span className="badge badge-gray" style={{ fontSize: '0.68rem', padding: '0.1rem 0.45rem' }}>
                        {formatCategoryLabel(item.category)}
                      </span>
                    )}
                  </div>

                  {item.description && (
                    <p style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', margin: '0.25rem 0 0' }}>
                      {item.description}
                    </p>
                  )}

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginTop: '0.35rem', fontSize: '0.8rem' }}>
                    <strong style={{ color: 'var(--color-accent-light)' }}>
                      {validPrice ? `₹${item.price}` : 'Price unavailable'}
                    </strong>
                    <span style={{ color: 'var(--color-text-muted)' }}>
                      Max {maxAllowed} per order
                    </span>
                  </div>
                </div>

                {/* Quantity controls */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  {currentQty === 0 ? (
                    <button
                      type="button"
                      disabled={!canIncrease}
                      aria-label={`Add ${item.name} to cart`}
                      onClick={() => onSetItemQuantity?.(item, 1)}
                      className="btn btn-primary btn-sm"
                    >
                      <Plus size={14} aria-hidden="true" />
                      Add
                    </button>
                  ) : (
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                      <button
                        type="button"
                        disabled={!windowOpen}
                        aria-label={`Decrease quantity of ${item.name}`}
                        onClick={() => onSetItemQuantity?.(item, currentQty - 1)}
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '0.35rem 0.55rem' }}
                      >
                        <Minus size={14} aria-hidden="true" />
                      </button>
                      <span
                        aria-label={`${item.name} quantity ${currentQty}`}
                        style={{
                          minWidth: '24px',
                          textAlign: 'center',
                          fontWeight: 700,
                          fontSize: '0.88rem',
                        }}
                      >
                        {currentQty}
                      </span>
                      <button
                        type="button"
                        disabled={!canIncrease}
                        aria-label={`Increase quantity of ${item.name}`}
                        onClick={() => onSetItemQuantity?.(item, currentQty + 1)}
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '0.35rem 0.55rem' }}
                      >
                        <Plus size={14} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
