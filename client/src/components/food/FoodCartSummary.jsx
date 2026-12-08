import { Plus, Minus, Trash2, ShoppingBag, AlertTriangle, Info, CheckCircle2 } from 'lucide-react';
import {
  MAX_SPECIAL_INSTRUCTIONS_LENGTH,
  computeCartEstimate,
  toIdString,
} from '../../utils/foodOrderHelpers';

export default function FoodCartSummary({
  selectedStop = null,
  selectedPartner = null,
  cartItems = [],
  specialInstructions = '',
  onInstructionsChange,
  onIncrementItem,
  onDecrementItem,
  onRemoveItem,
  onClearCart,
  windowOpen = false,
  validationDraft,
  reconciliationNotices = [],
  errorNotice = '',
  isSubmitting = false,
  submissionAttempt = null,
  submissionIntentSignature = '',
  submissionRecoveryNotice = '',
  submissionBlocked = false,
  submissionError = '',
  onReviewChangedIntent,
  onConfirmOrder,
}) {
  const menuById = new Map(
    (Array.isArray(selectedPartner?.menuItems) ? selectedPartner.menuItems : []).map((item) => [
      toIdString(item._id),
      item,
    ])
  );
  const estimate = computeCartEstimate(cartItems, menuById);

  const isUncertain = submissionAttempt?.status === 'uncertain';
  const sameIntentAsUncertain =
    Boolean(
      isUncertain &&
        submissionAttempt?.payloadSnapshot &&
        submissionAttempt?.signature === submissionIntentSignature
    );

  const canClickConfirm = Boolean(
    !isSubmitting &&
      !submissionBlocked &&
      (sameIntentAsUncertain || validationDraft?.isValid || isUncertain)
  );

  return (
    <aside
      aria-labelledby="food-cart-heading"
      className="card food-cart-aside"
      style={{
        background: 'var(--color-bg-secondary)',
        padding: '1.35rem',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.5rem',
          marginBottom: '0.85rem',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
          <ShoppingBag size={18} color="var(--color-accent-light)" aria-hidden="true" />
          <h2 id="food-cart-heading" style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0 }}>
            Food Order Summary
          </h2>
        </div>

        <span className={isUncertain ? 'badge badge-red' : 'badge badge-gold'}>
          {isSubmitting
            ? 'Submitting...'
            : isUncertain
              ? 'Outcome Unresolved'
              : 'Pay at Pickup'}
        </span>
      </div>

      {/* Reconciled changes / submission warnings */}
      {reconciliationNotices.length > 0 && (
        <div
          role="alert"
          style={{
            marginBottom: '0.85rem',
            padding: '0.75rem',
            borderRadius: '8px',
            background: 'rgba(201, 168, 76, 0.14)',
            border: '1px solid rgba(201, 168, 76, 0.35)',
            fontSize: '0.79rem',
            color: 'var(--color-accent-gold-light)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontWeight: 700, marginBottom: '0.25rem' }}>
            <AlertTriangle size={14} aria-hidden="true" />
            <span>Menu Updates Detected</span>
          </div>
          <ul style={{ margin: '0 0 0 1rem', padding: 0 }}>
            {reconciliationNotices.map((msg) => (
              <li key={msg}>{msg}</li>
            ))}
          </ul>
        </div>
      )}

      {(submissionError || errorNotice) && (
        <div
          role="alert"
          style={{
            marginBottom: '0.85rem',
            padding: '0.75rem 0.85rem',
            borderRadius: '8px',
            background: 'rgba(192, 57, 43, 0.14)',
            border: '1px solid rgba(231, 76, 60, 0.35)',
            color: '#f87171',
            fontSize: '0.8rem',
          }}
        >
          {submissionError || errorNotice}
        </div>
      )}

      {submissionRecoveryNotice && (
        <div
          role="alert"
          style={{
            marginBottom: '0.85rem',
            padding: '0.75rem',
            borderRadius: '8px',
            background: 'rgba(201, 168, 76, 0.12)',
            border: '1px solid rgba(201, 168, 76, 0.35)',
            fontSize: '0.78rem',
            color: 'var(--color-text-secondary)',
          }}
        >
          {submissionRecoveryNotice}{' '}
          <a href="#existing-food-orders" style={{ color: 'var(--color-accent-light)', fontWeight: 700 }}>
            Review existing food orders
          </a>
          .
        </div>
      )}

      {isUncertain && (
        <div
          role="status"
          aria-live="polite"
          style={{
            marginBottom: '0.85rem',
            padding: '0.75rem',
            borderRadius: '8px',
            background: 'rgba(201, 168, 76, 0.12)',
            border: '1px solid rgba(201, 168, 76, 0.35)',
            fontSize: '0.78rem',
            color: 'var(--color-text-secondary)',
          }}
        >
          <strong style={{ color: 'var(--color-accent-gold)', display: 'block', marginBottom: '0.2rem' }}>
            Pending Order Check
          </strong>
          {submissionAttempt?.recoveryBlocked
            ? 'The exact original request is unavailable. Do not retry blindly; check Existing Food Orders before choosing whether to start a new order.'
            : sameIntentAsUncertain
            ? 'Retrying sends the original order payload and idempotency key. The server will replay a prior success or apply its current eligibility checks.'
            : 'You have modified the cart while a previous submission attempt has an unresolved server outcome. Refresh or check Existing Food Orders below before placing a new order.'}
        </div>
      )}

      {/* Selected Stop & Partner Context */}
      <div
        style={{
          padding: '0.75rem',
          borderRadius: '8px',
          background: 'var(--color-bg-primary)',
          border: '1px solid var(--color-border)',
          marginBottom: '0.9rem',
          fontSize: '0.8rem',
          color: 'var(--color-text-secondary)',
        }}
      >
        <div>
          <span style={{ color: 'var(--color-text-muted)' }}>Pickup Stop: </span>
          <strong style={{ color: 'var(--color-text-primary)' }}>
            {selectedStop ? `${selectedStop.stopName}${selectedStop.city ? ` (${selectedStop.city})` : ''}` : 'Not selected'}
          </strong>
        </div>
        <div style={{ marginTop: '0.2rem' }}>
          <span style={{ color: 'var(--color-text-muted)' }}>Food Partner: </span>
          <strong style={{ color: 'var(--color-text-primary)' }}>
            {selectedPartner?.name || 'Not selected'}
          </strong>
        </div>
        {selectedStop?.pickupInstructions && (
          <div style={{ marginTop: '0.35rem', fontSize: '0.76rem' }}>
            Pickup Note: {selectedStop.pickupInstructions}
          </div>
        )}
      </div>

      {/* Cart Items */}
      <div aria-live="polite">
        {cartItems.length === 0 ? (
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', marginBottom: '0.9rem' }}>
            Your draft food cart is empty. Add items from the selected partner menu.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', marginBottom: '0.9rem' }}>
            {cartItems.map((line) => {
              const itemId = toIdString(line.menuItemId);
              const lineTotal = Math.round(Number(line.unitPrice || 0) * Number(line.quantity || 0) * 100) / 100;
              const isInvalid = Boolean(line.invalidReason);
              const canIncrement =
                windowOpen &&
                !isSubmitting &&
                !isInvalid &&
                Number(line.quantity) < Number(line.maxQuantityPerOrder || 20);

              return (
                <div
                  key={itemId}
                  style={{
                    padding: '0.65rem 0.75rem',
                    borderRadius: '8px',
                    background: 'var(--color-bg-primary)',
                    border: '1px solid',
                    borderColor: isInvalid ? 'rgba(231, 76, 60, 0.45)' : 'var(--color-border)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                    <div style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                      {line.name}
                      <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', fontWeight: 400 }}>
                        ₹{line.unitPrice} each
                        {line.priceChangedFrom !== null && line.priceChangedFrom !== undefined && (
                          <span style={{ color: 'var(--color-accent-gold)', marginLeft: '0.35rem' }}>
                            (was ₹{line.priceChangedFrom})
                          </span>
                        )}
                      </div>
                    </div>

                    <strong style={{ fontSize: '0.84rem', color: 'var(--color-accent-light)' }}>
                      ₹{lineTotal}
                    </strong>
                  </div>

                  {isInvalid && (
                    <p style={{ fontSize: '0.75rem', color: '#f87171', margin: '0.3rem 0 0' }}>
                      {line.invalidReason}
                    </p>
                  )}

                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginTop: '0.45rem',
                    }}
                  >
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                      <button
                        type="button"
                        disabled={!windowOpen || isSubmitting}
                        aria-label={`Decrease cart quantity of ${line.name}`}
                        onClick={() => onDecrementItem?.(itemId)}
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '0.2rem 0.45rem' }}
                      >
                        <Minus size={12} aria-hidden="true" />
                      </button>
                      <span style={{ minWidth: '20px', textAlign: 'center', fontSize: '0.82rem', fontWeight: 700 }}>
                        {line.quantity}
                      </span>
                      <button
                        type="button"
                        disabled={!canIncrement}
                        aria-label={`Increase cart quantity of ${line.name}`}
                        onClick={() => onIncrementItem?.(itemId)}
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '0.2rem 0.45rem' }}
                      >
                        <Plus size={12} aria-hidden="true" />
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={isSubmitting}
                      aria-label={`Remove ${line.name} from cart`}
                      onClick={() => onRemoveItem?.(itemId)}
                      className="btn btn-secondary btn-sm"
                      style={{
                        padding: '0.2rem 0.5rem',
                        fontSize: '0.73rem',
                        color: '#f87171',
                        borderColor: 'rgba(239, 68, 68, 0.3)',
                      }}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                      Remove
                    </button>
                  </div>
                </div>
              );
            })}

            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => onClearCart?.()}
              className="btn btn-secondary btn-sm"
              style={{ alignSelf: 'flex-start', fontSize: '0.75rem' }}
            >
              Clear Draft Cart
            </button>
          </div>
        )}
      </div>

      {/* Special Instructions */}
      <div style={{ marginBottom: '0.9rem' }}>
        <label htmlFor="food-special-instructions" className="label" style={{ fontSize: '0.72rem' }}>
          Special Instructions (Optional)
        </label>
        <textarea
          id="food-special-instructions"
          className="input"
          rows={2}
          maxLength={MAX_SPECIAL_INSTRUCTIONS_LENGTH}
          value={specialInstructions}
          disabled={isSubmitting || (!windowOpen && cartItems.length === 0)}
          onChange={(event) => onInstructionsChange?.(event.target.value)}
          placeholder="e.g., Less spicy, pack cutlery"
          style={{ resize: 'vertical', fontSize: '0.82rem' }}
        />
        <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', textAlign: 'right', marginTop: '0.2rem' }}>
          {specialInstructions.length}/{MAX_SPECIAL_INSTRUCTIONS_LENGTH}
        </div>
      </div>

      {/* Pricing Summary */}
      <div
        style={{
          padding: '0.8rem',
          borderRadius: '8px',
          background: 'var(--color-bg-primary)',
          border: '1px solid var(--color-border)',
          marginBottom: '0.9rem',
          fontSize: '0.82rem',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.35rem', color: 'var(--color-text-secondary)' }}>
          <span>Items ({estimate.itemCount}) Estimated Subtotal</span>
          <span>₹{estimate.estimatedTotal}</span>
        </div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            fontWeight: 700,
            fontSize: '0.98rem',
            color: 'var(--color-accent-light)',
            borderTop: '1px dashed var(--color-border)',
            paddingTop: '0.45rem',
          }}
        >
          <span>Estimated Total (Pay at Pickup)</span>
          <span>₹{estimate.estimatedTotal}</span>
        </div>
      </div>

      {/* Pay at Pickup Notice */}
      <div
        style={{
          padding: '0.75rem',
          borderRadius: '8px',
          background: 'rgba(41, 128, 185, 0.12)',
          border: '1px solid rgba(41, 128, 185, 0.35)',
          fontSize: '0.76rem',
          color: 'var(--color-text-secondary)',
          marginBottom: '0.85rem',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontWeight: 600, color: 'var(--color-text-primary)', marginBottom: '0.25rem' }}>
          <Info size={13} aria-hidden="true" />
          <span>Pay at Stop Counter Only</span>
        </div>
        <p style={{ margin: 0, lineHeight: 1.45 }}>
          Food payment is separate from your bus ticket and collected <strong>at pickup</strong>. Totals shown are estimates until confirmed by the server. Navigating away or refreshing clears unsaved cart drafts.
        </p>
      </div>

      {!sameIntentAsUncertain && !validationDraft?.isValid && cartItems.length > 0 && (
        <div role="alert" style={{ fontSize: '0.77rem', color: '#f87171', marginBottom: '0.75rem' }}>
          {validationDraft.errors?.[0]}
        </div>
      )}

      <button
        type="button"
        disabled={!canClickConfirm}
        onClick={(event) => {
          if (isUncertain && !sameIntentAsUncertain) {
            onReviewChangedIntent?.(event);
            return;
          }
          onConfirmOrder?.();
        }}
        className="btn btn-primary"
        style={{ width: '100%', padding: '0.75rem 1rem' }}
      >
        {isSubmitting ? (
          <>
            <span className="spinner" style={{ width: '16px', height: '16px' }} aria-hidden="true" />
            <span>Placing Food Pre-Order...</span>
          </>
        ) : sameIntentAsUncertain ? (
          <>
            <CheckCircle2 size={16} aria-hidden="true" />
            <span>Retry Identical Food Pre-Order</span>
          </>
        ) : isUncertain ? (
          <>
            <AlertTriangle size={16} aria-hidden="true" />
            <span>Review Changed Food Order</span>
          </>
        ) : (
          <>
            <CheckCircle2 size={16} aria-hidden="true" />
            <span>Confirm Food Pre-Order</span>
          </>
        )}
      </button>
    </aside>
  );
}
