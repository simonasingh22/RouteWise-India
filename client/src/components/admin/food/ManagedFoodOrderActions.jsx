import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  Check,
  CheckCircle2,
  ChefHat,
  PackageCheck,
  ShieldAlert,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import {
  ORDER_STATUS_REASON_MAX_LENGTH,
  WAIVER_REASON_MAX_LENGTH,
  WAIVER_REASON_MIN_LENGTH,
  getManagedOrderLifecycleInfo,
  getManagedOrderPaymentInfo,
  validatePaymentWaiverReason,
} from '../../../utils/foodManagementHelpers';
import {
  restoreDialogFocusOnClose,
  trapDialogFocusOnKeyDown,
} from '../../../utils/foodCatalogController';
import { validateOrderStatusReason } from '../../../utils/foodOrderOperationsController';
import { toIdString } from '../../../utils/foodOrderHelpers';
import CatalogConfirmModal from './CatalogConfirmModal';

const formatINR = (amount) => {
  const num = Number(amount);
  return Number.isFinite(num) ? `₹${num.toLocaleString('en-IN')}` : '₹0';
};

function OrderInputDialog({
  open,
  title,
  description,
  warningNote = '',
  confirmLabel,
  confirmVariant = 'btn-primary',
  initialReason = '',
  reasonLabel,
  reasonRequired = false,
  minLength = 0,
  maxLength = 200,
  placeholder = '',
  isSubmitting = false,
  errorMessage = '',
  triggerEl = null,
  onConfirm,
  onCancel,
}) {
  const [reason, setReason] = useState(initialReason);
  const [localError, setLocalError] = useState('');
  const dialogRef = useRef(null);
  const cancelBtnRef = useRef(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) return undefined;
    cancelBtnRef.current?.focus();

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (!isSubmitting) {
          event.preventDefault();
          onCancel?.();
        }
        return;
      }
      trapDialogFocusOnKeyDown(event, dialogRef.current);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isSubmitting, onCancel]);

  useEffect(() => {
    restoreDialogFocusOnClose({ open, wasOpenRef, triggerEl });
  }, [open, triggerEl]);

  if (!open) return null;

  const trimmedLen = reason.trim().length;

  const handleSubmit = (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    if (reasonRequired) {
      const check = validatePaymentWaiverReason(reason);
      if (!check.isValid) {
        setLocalError(check.error);
        return;
      }
      setLocalError('');
      onConfirm?.(check.reason);
      return;
    }

    const optCheck = validateOrderStatusReason(reason);
    if (!optCheck.isValid) {
      setLocalError(optCheck.error);
      return;
    }
    setLocalError('');
    onConfirm?.(optCheck.reason);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="order-input-dialog-title"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.78)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem',
        zIndex: 1100,
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="card"
        style={{
          width: '100%',
          maxWidth: '500px',
          background: 'var(--color-bg-secondary)',
          border: '1px solid var(--color-border-light)',
          padding: '1.5rem',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem' }}>
          <h3 id="order-input-dialog-title" style={{ margin: 0, fontSize: '1.12rem', fontWeight: 700 }}>
            {title}
          </h3>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onCancel}
            disabled={isSubmitting}
            aria-label="Close dialog"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <p style={{ fontSize: '0.88rem', color: 'var(--color-text-secondary)', marginBottom: '0.75rem' }}>
          {description}
        </p>

        {warningNote && (
          <div
            style={{
              padding: '0.7rem 0.85rem',
              borderRadius: '8px',
              background: 'rgba(234, 179, 8, 0.08)',
              border: '1px solid rgba(234, 179, 8, 0.35)',
              color: '#fde047',
              fontSize: '0.8rem',
              marginBottom: '0.9rem',
            }}
          >
            {warningNote}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div style={{ marginBottom: '1rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
              <label htmlFor="order-dialog-reason" style={{ fontSize: '0.82rem', fontWeight: 600 }}>
                {reasonLabel} {reasonRequired ? '*' : '(Optional)'}
              </label>
              <span style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)' }}>
                {trimmedLen} / {maxLength} chars {minLength > 0 ? `(min ${minLength})` : ''}
              </span>
            </div>
            <textarea
              id="order-dialog-reason"
              rows={3}
              className="input"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (localError) setLocalError('');
              }}
              placeholder={placeholder}
              disabled={isSubmitting}
            />
          </div>

          {(localError || errorMessage) && (
            <div
              role="alert"
              style={{
                padding: '0.65rem 0.8rem',
                borderRadius: '8px',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                background: 'rgba(239, 68, 68, 0.08)',
                color: '#fca5a5',
                fontSize: '0.82rem',
                marginBottom: '0.9rem',
              }}
            >
              {localError || errorMessage}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.65rem' }}>
            <button
              ref={cancelBtnRef}
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onCancel}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={`btn btn-sm ${confirmVariant}`}
              disabled={isSubmitting || (reasonRequired && trimmedLen < minLength)}
            >
              {isSubmitting ? 'Processing...' : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function ManagedFoodOrderActions({
  user,
  order,
  isLocked = false,
  reconcileActive = false,
  uncertainInfo = null,
  onExecuteStatus,
  onExecutePayment,
  onExecuteWaiver,
}) {
  const [modalState, setModalState] = useState({
    type: null, // 'accept' | 'reject' | 'preparing' | 'ready' | 'picked_up' | 'pay' | 'waive'
    triggerEl: null,
  });
  const [submitting, setSubmitting] = useState(false);

  if (!order) return null;

  const orderId = toIdString(order._id);
  const lifecycle = getManagedOrderLifecycleInfo(order, { user });
  const payment = getManagedOrderPaymentInfo(order, { user });
  const isUncertainBlocked = Boolean(uncertainInfo?.blocked);
  const busy = isLocked || submitting || isUncertainBlocked || reconcileActive;

  const permitted = new Set(lifecycle.permittedTargets);
  const blocked = lifecycle.blockedTargets || {};

  const closeModal = () => {
    if (submitting) return;
    setModalState({ type: null, triggerEl: null });
  };

  const runAction = async (fn) => {
    if (reconcileActive) return;
    setSubmitting(true);
    try {
      await fn();
      setModalState({ type: null, triggerEl: null });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
      {reconcileActive && (
        <div
          role="status"
          style={{
            padding: '0.65rem 0.85rem',
            borderRadius: '0.55rem',
            backgroundColor: 'rgba(59, 130, 246, 0.12)',
            border: '1px solid rgba(59, 130, 246, 0.35)',
            color: '#bfdbfe',
            fontSize: '0.83rem',
            display: 'flex',
            gap: '0.5rem',
            alignItems: 'flex-start',
          }}
        >
          <AlertCircle size={16} style={{ flexShrink: 0, marginTop: '0.15rem' }} aria-hidden="true" />
          <div>
            Order actions are temporarily paused while cancellation reconciliation is running in this workspace.
          </div>
        </div>
      )}

      {/* Uncertain Guard Banner */}
      {isUncertainBlocked && (
        <div
          role="alert"
          style={{
            padding: '0.75rem 0.9rem',
            borderRadius: '8px',
            border: '1px solid rgba(234, 179, 8, 0.4)',
            background: 'rgba(234, 179, 8, 0.09)',
            color: '#fde047',
            fontSize: '0.82rem',
            display: 'flex',
            gap: '0.5rem',
            alignItems: 'flex-start',
          }}
        >
          <AlertTriangle size={15} style={{ marginTop: '0.1rem', flexShrink: 0 }} aria-hidden="true" />
          <span>
            {uncertainInfo.message ||
              'Last action outcome on this order is uncertain. Refresh the orders list to check authoritative server state before taking another action.'}
          </span>
        </div>
      )}

      {/* Parent Cancellation / Authorization / Terminal Explanations */}
      {!lifecycle.ownershipAllowed && (
        <div
          role="status"
          style={{
            padding: '0.75rem 0.9rem',
            borderRadius: '8px',
            border: '1px solid rgba(239, 68, 68, 0.3)',
            background: 'rgba(239, 68, 68, 0.08)',
            color: '#fca5a5',
            fontSize: '0.82rem',
            display: 'flex',
            gap: '0.5rem',
            alignItems: 'center',
          }}
        >
          <ShieldAlert size={15} aria-hidden="true" />
          <span>{lifecycle.reason}</span>
        </div>
      )}

      {lifecycle.ownershipAllowed && lifecycle.parentCancelled && (
        <div
          role="alert"
          style={{
            padding: '0.75rem 0.9rem',
            borderRadius: '8px',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            background: 'rgba(239, 68, 68, 0.08)',
            color: '#fca5a5',
            fontSize: '0.82rem',
            display: 'flex',
            gap: '0.5rem',
            alignItems: 'flex-start',
          }}
        >
          <AlertCircle size={15} style={{ marginTop: '0.1rem', flexShrink: 0 }} aria-hidden="true" />
          <span>
            {lifecycle.reason}{' '}
            {!lifecycle.isTerminal &&
              'This order is still active under a cancelled parent—use Cancellation Reconciliation to synchronize it safely.'}
          </span>
        </div>
      )}

      {lifecycle.ownershipAllowed && !lifecycle.parentCancelled && !lifecycle.parentStatusKnown && !lifecycle.isTerminal && (
        <div
          role="status"
          style={{
            padding: '0.75rem 0.9rem',
            borderRadius: '8px',
            border: '1px solid rgba(234, 179, 8, 0.3)',
            background: 'rgba(234, 179, 8, 0.08)',
            color: '#fde047',
            fontSize: '0.82rem',
          }}
        >
          {lifecycle.reason}
        </div>
      )}

      {/* Lifecycle Transition Action Buttons */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', alignItems: 'center' }}>
        {order.status === 'pending' && (
          <>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || !permitted.has('accepted')}
              title={blocked.accepted || 'Accept this food order'}
              onClick={(e) => setModalState({ type: 'accept', triggerEl: e.currentTarget })}
            >
              <Check size={14} aria-hidden="true" />
              <span>Accept Order</span>
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busy || !permitted.has('rejected')}
              title={blocked.rejected || 'Reject this food order'}
              onClick={(e) => setModalState({ type: 'reject', triggerEl: e.currentTarget })}
            >
              <XCircle size={14} aria-hidden="true" />
              <span>Reject Order</span>
            </button>
          </>
        )}

        {order.status === 'accepted' && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || !permitted.has('preparing')}
            title={blocked.preparing || 'Mark order as preparing'}
            onClick={(e) => setModalState({ type: 'preparing', triggerEl: e.currentTarget })}
          >
            <ChefHat size={14} aria-hidden="true" />
            <span>Start Preparing</span>
          </button>
        )}

        {order.status === 'preparing' && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || !permitted.has('ready_for_pickup')}
            title={blocked.ready_for_pickup || 'Mark order ready for stop pickup'}
            onClick={(e) => setModalState({ type: 'ready', triggerEl: e.currentTarget })}
          >
            <Sparkles size={14} aria-hidden="true" />
            <span>Mark Ready for Pickup</span>
          </button>
        )}

        {order.status === 'ready_for_pickup' && (
          <>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy || !payment.canConfirmPayment}
              title={payment.confirmBlockedReason || 'Record pay-at-pickup cash/counter payment received'}
              onClick={(e) => setModalState({ type: 'pay', triggerEl: e.currentTarget })}
            >
              <Banknote size={14} aria-hidden="true" />
              <span>Record Pickup Payment</span>
            </button>

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy || !payment.canWaivePayment}
              title={payment.waiveBlockedReason || 'Waive pickup payment with mandatory reason'}
              onClick={(e) => setModalState({ type: 'waive', triggerEl: e.currentTarget })}
            >
              <span>Waive Payment</span>
            </button>

            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || !permitted.has('picked_up')}
              title={blocked.picked_up || 'Complete physical pickup after payment or waiver'}
              onClick={(e) => setModalState({ type: 'picked_up', triggerEl: e.currentTarget })}
            >
              <PackageCheck size={14} aria-hidden="true" />
              <span>Complete Pickup</span>
            </button>
          </>
        )}

        {lifecycle.isTerminal && (
          <span style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
            <CheckCircle2 size={14} aria-hidden="true" />
            {lifecycle.reason}
          </span>
        )}
      </div>

      {/* Explicit Blocked-Reason Note for ready_for_pickup unpaid vs settled */}
      {order.status === 'ready_for_pickup' && blocked.picked_up && (
        <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--color-text-secondary)' }}>
          Pickup Completion Blocked: {blocked.picked_up}
        </p>
      )}

      {/* Confirmation Dialogs */}
      <CatalogConfirmModal
        open={modalState.type === 'accept'}
        title={`Accept Order ${order.orderCode || orderId.slice(-6)}?`}
        description="Confirm kitchen acceptance of this passenger pay-at-pickup food order."
        confirmLabel="Accept Order"
        confirmVariant="btn-primary"
        isSubmitting={submitting || reconcileActive}
        triggerEl={modalState.triggerEl}
        onConfirm={() => runAction(() => onExecuteStatus(order, 'accepted', ''))}
        onCancel={closeModal}
      />

      <OrderInputDialog
        key={`reject-${orderId}-${modalState.type === 'reject'}`}
        open={modalState.type === 'reject'}
        title={`Reject Order ${order.orderCode || orderId.slice(-6)}?`}
        description="Rejecting moves this order to terminal state 'rejected'."
        warningNote="Rejected orders cannot be re-opened or transitioned again."
        confirmLabel="Confirm Rejection"
        confirmVariant="btn-danger"
        reasonLabel="Rejection Reason"
        reasonRequired={false}
        maxLength={ORDER_STATUS_REASON_MAX_LENGTH}
        placeholder="e.g. Requested item out of stock for this stop..."
        isSubmitting={submitting || reconcileActive}
        triggerEl={modalState.triggerEl}
        onConfirm={(reason) => runAction(() => onExecuteStatus(order, 'rejected', reason))}
        onCancel={closeModal}
      />

      <CatalogConfirmModal
        open={modalState.type === 'preparing'}
        title={`Start Preparing ${order.orderCode || orderId.slice(-6)}?`}
        description="Transition order from Accepted to Preparing."
        confirmLabel="Start Preparing"
        confirmVariant="btn-primary"
        isSubmitting={submitting || reconcileActive}
        triggerEl={modalState.triggerEl}
        onConfirm={() => runAction(() => onExecuteStatus(order, 'preparing', ''))}
        onCancel={closeModal}
      />

      <CatalogConfirmModal
        open={modalState.type === 'ready'}
        title={`Mark ${order.orderCode || orderId.slice(-6)} Ready for Pickup?`}
        description="Notify that the order is packed and awaiting passenger settlement and pickup at the stop counter."
        confirmLabel="Mark Ready for Pickup"
        confirmVariant="btn-primary"
        isSubmitting={submitting || reconcileActive}
        triggerEl={modalState.triggerEl}
        onConfirm={() => runAction(() => onExecuteStatus(order, 'ready_for_pickup', ''))}
        onCancel={closeModal}
      />

      <CatalogConfirmModal
        open={modalState.type === 'pay'}
        title={`Confirm Pay-at-Pickup Received (${formatINR(order.totalAmount)})?`}
        description={`Order ${order.orderCode || orderId} · Payment Method: Pay at Pickup (${formatINR(order.totalAmount)}).`}
        warningNote="Confirm only after payment has physically been received at the counter. Recording payment does NOT automatically complete pickup—you must explicitly complete pickup afterward."
        confirmLabel="Payment Received — Confirm"
        confirmVariant="btn-primary"
        isSubmitting={submitting || reconcileActive}
        triggerEl={modalState.triggerEl}
        onConfirm={() => runAction(() => onExecutePayment(order))}
        onCancel={closeModal}
      />

      <OrderInputDialog
        key={`waive-${orderId}-${modalState.type === 'waive'}`}
        open={modalState.type === 'waive'}
        title={`Waive Pickup Payment (${formatINR(order.totalAmount)})?`}
        description={`Order ${order.orderCode || orderId} · Total Amount: ${formatINR(order.totalAmount)}.`}
        warningNote="Payment waiver marks paymentStatus as 'waived' so pickup can be completed without collecting cash. A waiver is NOT a refund and cannot be undone or performed after payment is collected."
        confirmLabel="Confirm Payment Waiver"
        confirmVariant="btn-danger"
        reasonLabel="Mandatory Waiver Reason"
        reasonRequired={true}
        minLength={WAIVER_REASON_MIN_LENGTH}
        maxLength={WAIVER_REASON_MAX_LENGTH}
        placeholder="Enter clear reason (e.g. Complimentary operator gesture / kitchen delay compensation)..."
        isSubmitting={submitting || reconcileActive}
        triggerEl={modalState.triggerEl}
        onConfirm={(reason) => runAction(() => onExecuteWaiver(order, reason))}
        onCancel={closeModal}
      />

      <CatalogConfirmModal
        open={modalState.type === 'picked_up'}
        title={`Complete Pickup for ${order.orderCode || orderId.slice(-6)}?`}
        description="Confirm that the passenger has collected the food order. This moves the order to terminal status 'picked_up'."
        warningNote={`Current payment status: ${order.paymentStatus}. Terminal state 'picked_up' cannot be reversed.`}
        confirmLabel="Complete Pickup"
        confirmVariant="btn-primary"
        isSubmitting={submitting || reconcileActive}
        triggerEl={modalState.triggerEl}
        onConfirm={() => runAction(() => onExecuteStatus(order, 'picked_up', ''))}
        onCancel={closeModal}
      />
    </div>
  );
}
