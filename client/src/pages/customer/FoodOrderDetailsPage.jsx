import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useLocation, Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  ArrowLeft,
  Utensils,
  Store,
  MapPin,
  Clock,
  CreditCard,
  RefreshCw,
  AlertCircle,
  AlertTriangle,
  XCircle,
  X,
  Phone,
  Ticket,
} from 'lucide-react';
import Navbar from '../../components/layout/Navbar';
import Footer from '../../components/layout/Footer';
import FoodOrderStatusTimeline from '../../components/food/FoodOrderStatusTimeline';
import { useAuth } from '../../context/AuthContext';
import { getMyFoodOrderById, cancelMyFoodOrder } from '../../services/foodApi';
import {
  MAX_SPECIAL_INSTRUCTIONS_LENGTH,
  canPassengerCancelFoodOrder,
  getFoodOrderStatusMeta,
  getFoodPaymentStatusMeta,
  getOrderParentCancellationStatus,
  getPassengerCancelEligibility,
  toIdString,
} from '../../utils/foodOrderHelpers';
import { createManagementAsyncCoordinator } from '../../utils/foodManagementController';
import { executeFoodOrderCancellation } from '../../utils/foodSubmissionController';
import { restoreDialogFocus, trapDialogFocusOnKeyDown } from '../../utils/foodCatalogController';
import { formatLocalDateLabel } from '../../utils/localDate';

const CUTOFF_CLOCK_INTERVAL_MS = 15000;
const ORDER_READ_CHANNEL = 'passenger-food-order';
const CANCEL_LOCK_KEY = 'passenger-food-order-cancel';

const formatDateTime = (isoValue) => {
  if (!isoValue) return '';
  const d = new Date(isoValue);
  if (Number.isNaN(d.getTime())) return '';
  const datePart = formatLocalDateLabel(d.toISOString().slice(0, 10), 'en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const timePart = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  return `${datePart} · ${timePart}`.trim();
};

export default function FoodOrderDetailsPage() {
  const { orderId } = useParams();
  const { user } = useAuth();
  const workspaceKey = `${orderId || 'none'}:${toIdString(user?._id) || 'anon'}`;
  return <FoodOrderDetailsWorkspace key={workspaceKey} orderId={orderId} workspaceKey={workspaceKey} />;
}

function FoodOrderDetailsWorkspace({ orderId, workspaceKey }) {
  const [coordinator] = useState(() => createManagementAsyncCoordinator(workspaceKey));
  const location = useLocation();
  const navEstimateDiff =
    typeof location.state?.priceDifference === 'number' &&
    location.state.priceDifference !== 0
      ? location.state.priceDifference
      : 0;
  const navEstimatedTotal =
    typeof location.state?.estimatedTotal === 'number' ? location.state.estimatedTotal : null;

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [reloadNonce, setReloadNonce] = useState(0);
  const [state, setState] = useState({
    loading: true,
    refreshing: false,
    order: null,
    error: '',
    status: null,
    staleWarning: '',
    lastRefreshedAt: null,
  });

  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [isCancelling, setIsCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');

  const latestScopeRef = useRef(workspaceKey);
  const workspaceActiveRef = useRef(false);
  const refreshControllerRef = useRef(null);
  const refreshInFlightRef = useRef(false);
  const cancelDialogRef = useRef(null);
  const cancelDialogWasOpenRef = useRef(false);
  const pageHeadingRef = useRef(null);

  useEffect(() => {
    latestScopeRef.current = workspaceKey;
    workspaceActiveRef.current = true;
    coordinator.activate(workspaceKey);
    return () => {
      workspaceActiveRef.current = false;
      refreshControllerRef.current?.abort();
      coordinator.deactivate();
    };
  }, [coordinator, workspaceKey]);
  const cancelInFlightRef = useRef(false);
  const cancelTriggerRef = useRef(null);
  const keepOrderBtnRef = useRef(null);

  // Initial load via AbortController
  useEffect(() => {
    if (!orderId) return undefined;

    const controller = new AbortController();
    let active = true;

    const loadOrder = async () => {
      const res = await coordinator.runRead({
        scopeKey: workspaceKey,
        channel: ORDER_READ_CHANNEL,
        signal: controller.signal,
        fetchFn: ({ signal }) => getMyFoodOrderById(orderId, { signal }),
      });
      if (
        !active ||
        controller.signal.aborted ||
        !coordinator.isCurrent(workspaceKey) ||
        (!res.ok && res.kind !== 'error')
      ) return;
      const currentTime = Date.now();
      if (res.ok) {
        setNowMs(currentTime);
        setState({
          loading: false,
          refreshing: false,
          order: res.data?.order || null,
          error: res.data?.order ? '' : 'Food order details were missing from server response.',
          status: 200,
          staleWarning: '',
          lastRefreshedAt: currentTime,
        });
      } else {
        setState((prev) => ({
          loading: false,
          refreshing: false,
          order: prev.order,
          error: prev.order ? '' : res.message || 'Failed to load food order details.',
          status: res.status ?? null,
          staleWarning: prev.order
            ? res.message || 'Unable to refresh status; showing last known order details.'
            : '',
          lastRefreshedAt: prev.lastRefreshedAt,
        }));
      }
    };

    loadOrder();

    return () => {
      active = false;
      controller.abort();
    };
  }, [coordinator, orderId, workspaceKey, reloadNonce]);

  const handleRefreshStatus = useCallback(async () => {
    if (
      !orderId ||
      !workspaceActiveRef.current ||
      !coordinator.isCurrent(workspaceKey) ||
      refreshInFlightRef.current ||
      cancelInFlightRef.current
    ) return;
    refreshInFlightRef.current = true;
    const controller = new AbortController();
    refreshControllerRef.current = controller;
    setNowMs(Date.now());
    setState((prev) => ({ ...prev, refreshing: true, staleWarning: '' }));

    try {
      const res = await coordinator.runRead({
        scopeKey: workspaceKey,
        channel: ORDER_READ_CHANNEL,
        signal: controller.signal,
        fetchFn: ({ signal }) => getMyFoodOrderById(orderId, { signal }),
      });
      if (!coordinator.isCurrent(workspaceKey) || (!res.ok && res.kind !== 'error')) return;
      if (res.ok) {
        const currentTime = Date.now();
        setNowMs(currentTime);
        setState({
          loading: false,
          refreshing: false,
          order: res.data?.order || null,
          error: '',
          status: 200,
          staleWarning: '',
          lastRefreshedAt: currentTime,
        });
      } else {
        setState((prev) => ({
          ...prev,
          loading: false,
          refreshing: false,
          error: prev.order ? '' : res.message || 'Failed to retrieve food order.',
          status: res.status ?? prev.status,
          staleWarning: prev.order
            ? `Refresh failed (${res.message || 'network error'}). Displayed details may be outdated.`
            : '',
        }));
      }
    } finally {
      refreshInFlightRef.current = false;
      if (refreshControllerRef.current === controller) {
        refreshControllerRef.current = null;
      }
    }
  }, [coordinator, orderId, workspaceKey]);

  // Lightweight cutoff re-evaluation + focus refresh (cleaned up on unmount)
  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const intervalId = setInterval(tick, CUTOFF_CLOCK_INTERVAL_MS);
    const onFocusRefresh = () => {
      tick();
      if (!state.loading && state.order) {
        handleRefreshStatus();
      }
    };
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        onFocusRefresh();
      }
    };

    window.addEventListener('focus', onFocusRefresh);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }

    return () => {
      clearInterval(intervalId);
      window.removeEventListener('focus', onFocusRefresh);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [state.loading, state.order, handleRefreshStatus]);

  // Accessible Escape & focus handling on cancellation modal
  useEffect(() => {
    if (!cancelModalOpen) {
      if (cancelDialogWasOpenRef.current) {
        cancelDialogWasOpenRef.current = false;
        restoreDialogFocus(cancelTriggerRef.current, pageHeadingRef.current);
      }
      return undefined;
    }

    cancelDialogWasOpenRef.current = true;
    keepOrderBtnRef.current?.focus();

    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !isCancelling) {
        event.preventDefault();
        setCancelModalOpen(false);
        return;
      }
      trapDialogFocusOnKeyDown(event, cancelDialogRef.current);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cancelModalOpen, isCancelling]);

  const handleOpenCancelModal = (event) => {
    cancelTriggerRef.current = event.currentTarget;
    setCancelReason('');
    setCancelError('');
    setCancelModalOpen(true);
  };

  const handleCloseCancelModal = () => {
    if (isCancelling) return;
    setCancelModalOpen(false);
  };

  const handleConfirmCancelOrder = async () => {
    if (!state.order?._id || !workspaceActiveRef.current || !coordinator.isCurrent(workspaceKey)) return;
    setIsCancelling(true);
    setCancelError('');

    const operation = await coordinator.runMutation({
      lockKey: CANCEL_LOCK_KEY,
      scopeKey: workspaceKey,
      mutateFn: () =>
        executeFoodOrderCancellation({
          inFlightRef: cancelInFlightRef,
          orderId: state.order._id,
          reason: cancelReason,
          getCurrentOrderKey: () =>
            workspaceActiveRef.current && coordinator.isCurrent(workspaceKey)
              ? latestScopeRef.current
              : null,
          nowFn: () => Date.now(),
          getOrderByIdFn: getMyFoodOrderById,
          cancelOrderFn: cancelMyFoodOrder,
        }),
    });

    if (!workspaceActiveRef.current || !coordinator.isCurrent(workspaceKey)) return;
    if (operation.kind === 'blocked_in_flight') return;
    setIsCancelling(false);
    setState((prev) => ({ ...prev, refreshing: false }));
    if (!operation.ok) {
      setCancelError(operation.message || 'Unable to cancel this food order.');
      return;
    }
    const res = operation.data;
    if (!res || res.kind === 'stale_scope') return;

    const currentTime = Date.now();
    setNowMs(currentTime);

    if (res.order) {
      setState((prev) => ({
        ...prev,
        order: res.order,
        staleWarning: '',
        lastRefreshedAt: currentTime,
      }));
    }

    if (res.ok) {
      toast.success(res.message || 'Food order cancelled successfully.');
      setCancelModalOpen(false);
      return;
    }

    setCancelError(res.message || 'Unable to cancel this food order.');
  };

  const order = state.order;
  const bookingIdStr = toIdString(order?.bookingId);
  const bookingObj =
    order?.bookingId && typeof order.bookingId === 'object' ? order.bookingId : null;
  const tripObj = order?.tripId && typeof order.tripId === 'object' ? order.tripId : null;
  const stopObj = order?.foodStopId && typeof order.foodStopId === 'object' ? order.foodStopId : null;
  const partnerObj =
    order?.partnerId && typeof order.partnerId === 'object' ? order.partnerId : null;

  const statusMeta = getFoodOrderStatusMeta(order?.status, order?.cancellationSource);
  const paymentMeta = getFoodPaymentStatusMeta(order);
  const parentCancelInfo = getOrderParentCancellationStatus(order);
  const canCancel = Boolean(order && canPassengerCancelFoodOrder(order, nowMs));
  const cancelEligibility = order ? getPassengerCancelEligibility(order, nowMs) : null;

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

      <main className="container" style={{ padding: '2.5rem 1.5rem', flex: 1, maxWidth: '940px' }}>
        {/* Back navigation */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1.5rem' }}>
          {bookingIdStr && (
            <>
              <Link to={`/bookings/${bookingIdStr}/food`} className="btn btn-secondary btn-sm">
                <ArrowLeft size={14} aria-hidden="true" />
                Back to Booking Food Orders
              </Link>
              <Link to={`/booking/confirmation/${bookingIdStr}`} className="btn btn-secondary btn-sm">
                <Ticket size={14} aria-hidden="true" />
                View Bus Ticket
              </Link>
            </>
          )}
          <Link to="/my-bookings" className="btn btn-secondary btn-sm">
            My Bookings
          </Link>
        </div>

        {state.loading ? (
          <div className="card" style={{ textAlign: 'center', padding: '3rem 1.5rem' }}>
            <span className="spinner" aria-hidden="true" style={{ marginBottom: '0.75rem' }} />
            <p style={{ color: 'var(--color-text-secondary)', margin: 0 }}>
              Loading food order details...
            </p>
          </div>
        ) : state.error || !order ? (
          <div role="alert" className="card" style={{ textAlign: 'center', padding: '2.5rem 1.5rem' }}>
            <AlertCircle size={32} color="#f87171" aria-hidden="true" style={{ margin: '0 auto 0.75rem' }} />
            <h1 style={{ fontSize: '1.35rem', marginBottom: '0.5rem' }}>
              {state.status === 404 ? 'Food Order Not Found' : 'Unable to Load Food Order'}
            </h1>
            <p style={{ color: 'var(--color-text-secondary)', marginBottom: '1.25rem' }}>
              {state.error || 'Food order details could not be loaded.'}
            </p>
            {state.status !== 404 && (
              <button
                type="button"
                onClick={() => {
                  setState((prev) => ({ ...prev, loading: true, error: '' }));
                  setReloadNonce((n) => n + 1);
                }}
                className="btn btn-primary btn-sm"
              >
                <RefreshCw size={14} aria-hidden="true" />
                Retry
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Stale refresh warning */}
            {state.staleWarning && (
              <div
                role="alert"
                style={{
                  marginBottom: '1.25rem',
                  padding: '0.85rem 1rem',
                  borderRadius: '10px',
                  background: 'rgba(201, 168, 76, 0.14)',
                  border: '1px solid rgba(201, 168, 76, 0.4)',
                  color: 'var(--color-accent-gold-light)',
                  fontSize: '0.85rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                }}
              >
                <AlertTriangle size={16} aria-hidden="true" />
                <span>{state.staleWarning}</span>
              </div>
            )}

            {/* Parent Bus Cancellation Alert */}
            {parentCancelInfo.requiresSyncWarning && (
              <div
                role="alert"
                style={{
                  marginBottom: '1.25rem',
                  padding: '0.95rem 1.1rem',
                  borderRadius: '12px',
                  background: 'rgba(192, 57, 43, 0.16)',
                  border: '1px solid rgba(231, 76, 60, 0.45)',
                  color: '#f87171',
                  fontSize: '0.875rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 700, marginBottom: '0.25rem' }}>
                  <AlertCircle size={16} aria-hidden="true" />
                  <span>Parent Bus Reservation Cancelled</span>
                </div>
                <p style={{ margin: '0 0 0.65rem', color: 'var(--color-text-primary)' }}>
                  {parentCancelInfo.message} Passenger food cancellation is disabled while the food order status synchronizes. Click Refresh Status to retrieve the synchronized state.
                </p>
                <button
                  type="button"
                  disabled={state.refreshing || isCancelling}
                  onClick={handleRefreshStatus}
                  className="btn btn-secondary btn-sm"
                >
                  <RefreshCw size={14} className={state.refreshing ? 'spin' : ''} aria-hidden="true" />
                  Refresh Status
                </button>
              </div>
            )}

            {/* Server Price Difference Alert */}
            {navEstimateDiff !== 0 && navEstimatedTotal !== null && (
              <div
                role="status"
                aria-live="polite"
                style={{
                  marginBottom: '1.25rem',
                  padding: '0.85rem 1rem',
                  borderRadius: '10px',
                  background: 'rgba(41, 128, 185, 0.14)',
                  border: '1px solid rgba(41, 128, 185, 0.4)',
                  color: 'var(--color-text-primary)',
                  fontSize: '0.85rem',
                }}
              >
                Menu pricing updated on the server at order creation: estimated subtotal was ₹{navEstimatedTotal}; authoritative server total is <strong>₹{order.totalAmount}</strong>.
              </div>
            )}

            {/* Order Overview Header Card */}
            <div className="card" style={{ marginBottom: '1.5rem', background: 'var(--color-bg-secondary)' }}>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: '1rem',
                }}
              >
                <div>
                  <span style={{ fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--color-text-muted)' }}>
                    Food Pre-Order Reference
                  </span>
                  <h1 ref={pageHeadingRef} tabIndex={-1} style={{ fontSize: '1.65rem', fontWeight: 700, marginTop: '0.2rem', fontFamily: 'monospace', color: 'var(--color-accent-light)' }}>
                    {order.orderCode || String(order._id)}
                  </h1>
                  {bookingObj?.pnr && (
                    <p style={{ fontSize: '0.86rem', color: 'var(--color-text-secondary)', marginTop: '0.25rem' }}>
                      Linked Bus PNR: <strong style={{ color: 'var(--color-text-primary)' }}>{bookingObj.pnr}</strong>
                    </p>
                  )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.5rem' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', justifyContent: 'flex-end' }}>
                    <span className={`badge ${statusMeta.badgeClass}`}>Food Order: {statusMeta.label}</span>
                    {bookingObj?.bookingStatus && (
                      <span className={bookingObj.bookingStatus === 'confirmed' ? 'badge badge-green' : 'badge badge-red'}>
                        Bus Booking: {bookingObj.bookingStatus}
                      </span>
                    )}
                    {tripObj?.status && (
                      <span className="badge badge-gray">Trip: {tripObj.status}</span>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      disabled={state.refreshing || isCancelling}
                      onClick={handleRefreshStatus}
                      className="btn btn-secondary btn-sm"
                    >
                      <RefreshCw size={14} className={state.refreshing ? 'spin' : ''} aria-hidden="true" />
                      {state.refreshing ? 'Refreshing...' : 'Refresh Status'}
                    </button>

                    {canCancel && !parentCancelInfo.requiresSyncWarning && (
                      <button
                        type="button"
                        disabled={isCancelling}
                        onClick={handleOpenCancelModal}
                        className="btn btn-danger btn-sm"
                      >
                        <XCircle size={14} aria-hidden="true" />
                        Cancel Food Order
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div
                aria-live="polite"
                style={{
                  marginTop: '0.9rem',
                  paddingTop: '0.85rem',
                  borderTop: '1px solid var(--color-border)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  fontSize: '0.82rem',
                  color: 'var(--color-text-secondary)',
                }}
              >
                <span>{statusMeta.description}</span>
                {state.lastRefreshedAt && (
                  <span style={{ color: 'var(--color-text-muted)' }}>
                    Last refreshed: {formatDateTime(state.lastRefreshedAt)}
                  </span>
                )}
              </div>
            </div>

            {/* Pickup & Partner + Payment Grid */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
                gap: '1.25rem',
                marginBottom: '1.5rem',
              }}
            >
              {/* Pickup & Partner Card */}
              <section aria-labelledby="pickup-partner-heading" className="card">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.85rem' }}>
                  <MapPin size={17} color="var(--color-accent-light)" aria-hidden="true" />
                  <h2 id="pickup-partner-heading" style={{ fontSize: '1.08rem', fontWeight: 700, margin: 0 }}>
                    Pickup Stop & Partner
                  </h2>
                </div>

                <div style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                  <div>
                    <strong style={{ color: 'var(--color-text-primary)' }}>
                      {stopObj?.stopOrder ? `Stop ${stopObj.stopOrder}: ` : ''}
                      {order.pickupStopSnapshot?.stopName || stopObj?.stopName || 'Pickup stop unavailable'}
                    </strong>
                    {(order.pickupStopSnapshot?.city || stopObj?.city) && (
                      <span> ({order.pickupStopSnapshot?.city || stopObj?.city})</span>
                    )}
                  </div>

                  {(order.pickupStopSnapshot?.landmark || stopObj?.landmark) && (
                    <div>Landmark: {order.pickupStopSnapshot?.landmark || stopObj?.landmark}</div>
                  )}

                  {(order.pickupStopSnapshot?.pickupInstructions || stopObj?.pickupInstructions) && (
                    <div>
                      Pickup Instructions:{' '}
                      <span style={{ color: 'var(--color-text-primary)' }}>
                        {order.pickupStopSnapshot?.pickupInstructions || stopObj?.pickupInstructions}
                      </span>
                    </div>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginTop: '0.25rem' }}>
                    <Store size={14} color="var(--color-accent-light)" aria-hidden="true" />
                    <strong style={{ color: 'var(--color-text-primary)' }}>
                      {partnerObj?.name || 'Partner details unavailable'}
                    </strong>
                  </div>

                  {partnerObj?.operatingHours?.openTime && partnerObj?.operatingHours?.closeTime && (
                    <div>
                      Hours: {partnerObj.operatingHours.openTime} – {partnerObj.operatingHours.closeTime}
                    </div>
                  )}

                  {partnerObj?.contactPhone && (
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                      <Phone size={13} aria-hidden="true" />
                      <span>{partnerObj.contactPhone}</span>
                    </div>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', marginTop: '0.25rem' }}>
                    <Clock size={13} color="var(--color-accent-gold)" aria-hidden="true" />
                    <span>Ordering / Cancel Cutoff: {formatDateTime(order.cutoffAt) || 'Unavailable'}</span>
                  </div>

                  {order.createdAt && (
                    <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                      Placed on: {formatDateTime(order.createdAt)}
                    </div>
                  )}
                </div>
              </section>

              {/* Pay at Pickup Presentation Card */}
              <section aria-labelledby="food-payment-heading" className="card">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.85rem' }}>
                  <CreditCard size={17} color="var(--color-accent-gold)" aria-hidden="true" />
                  <h2 id="food-payment-heading" style={{ fontSize: '1.08rem', fontWeight: 700, margin: 0 }}>
                    Payment Details
                  </h2>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                  <span className="badge badge-gray">Method: Pay at Pickup</span>
                  <span className={`badge ${paymentMeta.badgeClass}`}>{paymentMeta.label}</span>
                </div>

                <p style={{ fontSize: '0.84rem', color: 'var(--color-text-secondary)', marginBottom: '0.65rem' }}>
                  {paymentMeta.description}
                </p>

                {paymentMeta.paidAt && (
                  <p style={{ fontSize: '0.79rem', color: 'var(--color-accent-light)', margin: '0 0 0.35rem' }}>
                    Paid at pickup on: {formatDateTime(paymentMeta.paidAt)}
                  </p>
                )}

                {paymentMeta.status === 'waived' && paymentMeta.waivedAt && (
                  <p style={{ fontSize: '0.79rem', color: 'var(--color-accent-gold)', margin: '0 0 0.35rem' }}>
                    Waived on: {formatDateTime(paymentMeta.waivedAt)}
                    {paymentMeta.waivedReason ? ` — ${paymentMeta.waivedReason}` : ''}
                  </p>
                )}

                <div
                  style={{
                    marginTop: '0.75rem',
                    padding: '0.75rem',
                    borderRadius: '8px',
                    background: 'var(--color-bg-primary)',
                    border: '1px solid var(--color-border)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <span style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>
                    Authoritative Order Total
                  </span>
                  <strong style={{ fontSize: '1.15rem', color: 'var(--color-accent-light)' }}>
                    ₹{order.totalAmount}
                  </strong>
                </div>

                {!canCancel && cancelEligibility && order.status !== 'picked_up' && order.status !== 'cancelled' && order.status !== 'rejected' && (
                  <p style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginTop: '0.7rem', marginBottom: 0 }}>
                    Cancellation unavailable: {cancelEligibility.message}
                  </p>
                )}
              </section>
            </div>

            {/* Ordered Items Snapshot */}
            <section aria-labelledby="ordered-items-heading" className="card" style={{ marginBottom: '1.5rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.85rem' }}>
                <Utensils size={17} color="var(--color-accent-light)" aria-hidden="true" />
                <h2 id="ordered-items-heading" style={{ fontSize: '1.08rem', fontWeight: 700, margin: 0 }}>
                  Ordered Items
                </h2>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                {(order.items || []).map((line, idx) => (
                  <div
                    key={`${toIdString(line.menuItemId)}-${idx}`}
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '0.5rem',
                      padding: '0.65rem 0.9rem',
                      borderRadius: '8px',
                      background: 'var(--color-bg-secondary)',
                      border: '1px solid var(--color-border)',
                      fontSize: '0.86rem',
                    }}
                  >
                    <div>
                      <strong>{line.itemName}</strong>
                      <span style={{ color: 'var(--color-text-secondary)', marginLeft: '0.5rem' }}>
                        ₹{line.unitPrice} × {line.quantity}
                      </span>
                    </div>
                    <strong style={{ color: 'var(--color-text-primary)' }}>₹{line.lineTotal}</strong>
                  </div>
                ))}
              </div>

              {order.specialInstructions && (
                <div
                  style={{
                    marginTop: '0.85rem',
                    padding: '0.7rem 0.85rem',
                    borderRadius: '8px',
                    background: 'var(--color-bg-secondary)',
                    border: '1px solid var(--color-border)',
                    fontSize: '0.83rem',
                    color: 'var(--color-text-secondary)',
                  }}
                >
                  <strong style={{ color: 'var(--color-text-primary)' }}>Special Instructions:</strong>{' '}
                  {order.specialInstructions}
                </div>
              )}
            </section>

            {/* Order Status Timeline */}
            <section aria-labelledby="order-timeline-heading" className="card">
              <h2 id="order-timeline-heading" style={{ fontSize: '1.08rem', fontWeight: 700, marginBottom: '0.9rem' }}>
                Order Status Timeline
              </h2>
              <FoodOrderStatusTimeline order={order} />
            </section>

            {/* Passenger Food Order Cancellation Modal */}
            {cancelModalOpen && (
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="cancel-food-order-title"
                style={{
                  position: 'fixed',
                  inset: 0,
                  background: 'rgba(0, 0, 0, 0.75)',
                  backdropFilter: 'blur(6px)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '1rem',
                  zIndex: 100,
                }}
              >
                <div
                  ref={cancelDialogRef}
                  tabIndex={-1}
                  className="card"
                  style={{
                    maxWidth: '480px',
                    width: '100%',
                    background: 'var(--color-bg-secondary)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <AlertTriangle size={18} color="#f87171" aria-hidden="true" />
                      <h2 id="cancel-food-order-title" style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0 }}>
                        Cancel Food Pre-Order?
                      </h2>
                    </div>
                    <button
                      type="button"
                      disabled={isCancelling}
                      aria-label="Close food order cancellation dialog"
                      onClick={handleCloseCancelModal}
                      style={{ background: 'none', border: 'none', color: 'var(--color-text-secondary)', cursor: 'pointer' }}
                    >
                      <X size={18} />
                    </button>
                  </div>

                  <p style={{ fontSize: '0.86rem', color: 'var(--color-text-secondary)', marginBottom: '1rem' }}>
                    Cancelling food pre-order{' '}
                    <strong style={{ color: 'var(--color-accent-light)' }}>
                      {order.orderCode || String(order._id)}
                    </strong>{' '}
                    only cancels this food order (pay-at-pickup). Your bus ticket remains active and unchanged.
                  </p>

                  {cancelError && (
                    <div
                      role="alert"
                      style={{
                        marginBottom: '0.9rem',
                        padding: '0.7rem 0.85rem',
                        borderRadius: '8px',
                        background: 'rgba(192, 57, 43, 0.14)',
                        border: '1px solid rgba(231, 76, 60, 0.35)',
                        color: '#f87171',
                        fontSize: '0.82rem',
                      }}
                    >
                      {cancelError}
                    </div>
                  )}

                  <div style={{ marginBottom: '1.15rem' }}>
                    <label htmlFor="food-cancel-reason" className="label" style={{ fontSize: '0.74rem' }}>
                      Reason for Cancellation (Optional)
                    </label>
                    <textarea
                      id="food-cancel-reason"
                      className="input"
                      rows={2}
                      disabled={isCancelling}
                      maxLength={MAX_SPECIAL_INSTRUCTIONS_LENGTH}
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value.slice(0, MAX_SPECIAL_INSTRUCTIONS_LENGTH))}
                      placeholder="e.g., Change of meal plan"
                      style={{ fontSize: '0.84rem' }}
                    />
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
                    <button
                      ref={keepOrderBtnRef}
                      type="button"
                      disabled={isCancelling}
                      onClick={handleCloseCancelModal}
                      className="btn btn-secondary btn-sm"
                    >
                      Keep Order
                    </button>
                    <button
                      type="button"
                      disabled={isCancelling}
                      onClick={handleConfirmCancelOrder}
                      className="btn btn-danger btn-sm"
                    >
                      {isCancelling ? 'Cancelling...' : 'Cancel Food Order'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </main>

      <Footer />
    </div>
  );
}
