import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  ArrowLeft,
  Utensils,
  AlertCircle,
  AlertTriangle,
  RefreshCw,
  Ticket,
  X,
} from 'lucide-react';
import Navbar from '../../components/layout/Navbar';
import Footer from '../../components/layout/Footer';
import FoodStopSelector from '../../components/food/FoodStopSelector';
import FoodPartnerCard from '../../components/food/FoodPartnerCard';
import FoodMenuBrowser from '../../components/food/FoodMenuBrowser';
import FoodCartSummary from '../../components/food/FoodCartSummary';
import BookingFoodOrdersList from '../../components/food/BookingFoodOrdersList';
import { useAuth } from '../../context/AuthContext';
import api from '../../services/api';
import { restoreDialogFocus, trapDialogFocusOnKeyDown } from '../../utils/foodCatalogController';
import {
  getPassengerFoodOptions,
  listMyFoodOrders,
  createFoodOrder,
} from '../../services/foodApi';
import {
  applySelectionChangeRequest,
  buildValidatedOrderDraft,
  cancelPendingSelectionChange,
  confirmPendingSelectionChange,
  createInitialFoodWorkspaceSelection,
  findSelectedStopAndPartner,
  getPartnerOrderability,
  reconcileWorkspaceWithOptions,
  removeWorkspaceCartItem,
  sanitizeSpecialInstructions,
  setWorkspaceCartItemQuantity,
  toIdString,
} from '../../utils/foodOrderHelpers';
import {
  buildFoodOrderIntentSignature,
  buildScopeKey,
  clearFoodSubmissionRecovery,
  executeFoodOrderSubmission,
  loadFoodSubmissionRecovery,
  persistFoodSubmissionRecovery,
  restoreWorkspaceFromFoodSubmissionRecovery,
  withFoodSubmissionLock,
} from '../../utils/foodSubmissionController';
import { formatLocalDateLabel } from '../../utils/localDate';

const ORDERS_PAGE_LIMIT = 10;
const CUTOFF_REEVAL_INTERVAL_MS = 15000;

export default function BookingFoodOrderPage() {
  const { bookingId } = useParams();
  const { user } = useAuth();
  const userId = toIdString(user?._id);
  const workspaceKey = buildScopeKey({ bookingId, userId });

  return (
    <BookingFoodWorkspace
      key={workspaceKey}
      bookingId={bookingId}
      userId={userId}
      workspaceKey={workspaceKey}
    />
  );
}

function BookingFoodWorkspace({ bookingId, userId, workspaceKey }) {
  const navigate = useNavigate();
  const [initialRecovery] = useState(() =>
    loadFoodSubmissionRecovery({ userId, bookingId })
  );

  const [optionsReloadNonce, setOptionsReloadNonce] = useState(0);
  const [ordersReloadNonce, setOrdersReloadNonce] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [optionsState, setOptionsState] = useState({
    loading: true,
    refreshing: false,
    data: null,
    fallbackBooking: null,
    error: '',
    status: null,
  });

  const [ordersState, setOrdersState] = useState({
    loading: true,
    loadingMore: false,
    orders: [],
    pagination: { total: 0, page: 1, limit: ORDERS_PAGE_LIMIT, totalPages: 1 },
    error: '',
  });

  const [workspaceState, setWorkspaceState] = useState(() =>
    restoreWorkspaceFromFoodSubmissionRecovery(
      createInitialFoodWorkspaceSelection(),
      initialRecovery
    )
  );

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submissionError, setSubmissionError] = useState('');
  const [submissionAttempt, setSubmissionAttempt] = useState(
    () => initialRecovery.attempt || null
  );
  const [uncertainAbandonDialogOpen, setUncertainAbandonDialogOpen] = useState(false);
  const [submissionRecoveryStorageError, setSubmissionRecoveryStorageError] = useState(
    () => (initialRecovery.kind === 'storage_error' ? initialRecovery.message : '')
  );
  const [recoveryHistoryChecked, setRecoveryHistoryChecked] = useState(false);

  const submitInFlightRef = useRef(false);
  const latestScopeRef = useRef(workspaceKey);
  const workspaceActiveRef = useRef(false);
  const recoveryHistoryCheckNonceRef = useRef(null);
  const workspaceHeadingRef = useRef(null);
  const switchDialogRef = useRef(null);
  const abandonDialogRef = useRef(null);
  const uncertainDialogTriggerRef = useRef(null);

  useEffect(() => {
    latestScopeRef.current = workspaceKey;
    workspaceActiveRef.current = true;
    return () => {
      workspaceActiveRef.current = false;
    };
  }, [workspaceKey]);

  const switchDialogTriggerRef = useRef(null);
  const cancelSwitchBtnRef = useRef(null);
  const cancelAbandonBtnRef = useRef(null);

  // Lightweight time-based & focus-based cutoff re-evaluation (no aggressive polling)
  useEffect(() => {
    const syncClock = () => setNowMs(Date.now());
    const intervalId = setInterval(syncClock, CUTOFF_REEVAL_INTERVAL_MS);
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        syncClock();
      }
    };

    window.addEventListener('focus', syncClock);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }

    return () => {
      clearInterval(intervalId);
      window.removeEventListener('focus', syncClock);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, []);

  // Load food options independently
  useEffect(() => {
    if (!bookingId) return undefined;

    const controller = new AbortController();
    let active = true;

    const fetchOptions = async () => {
      try {
        const result = await getPassengerFoodOptions(bookingId, { signal: controller.signal });
        if (!active || controller.signal.aborted || latestScopeRef.current !== workspaceKey) return;

        const currentTime = Date.now();
        setNowMs(currentTime);
        setOptionsState({
          loading: false,
          refreshing: false,
          data: result.data,
          fallbackBooking: null,
          error: '',
          status: 200,
        });
        setWorkspaceState((prev) =>
          reconcileWorkspaceWithOptions(prev, result.data, currentTime)
        );
      } catch (err) {
        if (!active || controller.signal.aborted || err?.isAborted || latestScopeRef.current !== workspaceKey) {
          return;
        }

        let fallbackBooking = null;
        if (err?.status === 409) {
          try {
            const bookingRes = await api.get(`/bookings/${encodeURIComponent(bookingId)}`, {
              signal: controller.signal,
            });
            if (bookingRes.data?.success && bookingRes.data?.data?.booking) {
              fallbackBooking = bookingRes.data.data.booking;
            }
          } catch {
            // Keep null if booking fallback cannot be fetched
          }
        }

        if (!active || controller.signal.aborted || latestScopeRef.current !== workspaceKey) return;
        setOptionsState({
          loading: false,
          refreshing: false,
          data: null,
          fallbackBooking,
          error: err.message || 'Unable to load food pre-ordering options.',
          status: err.status ?? null,
        });
        if (err?.status === 409) {
          setWorkspaceState((prev) =>
            reconcileWorkspaceWithOptions(prev, { foodPreorderEnabled: false, stops: [] }, Date.now())
          );
        }
      }
    };

    fetchOptions();

    return () => {
      active = false;
      controller.abort();
    };
  }, [bookingId, workspaceKey, optionsReloadNonce]);

  // Load historical orders independently
  useEffect(() => {
    if (!bookingId) return undefined;

    const controller = new AbortController();
    let active = true;

    const fetchInitialOrders = async () => {
      try {
        const result = await listMyFoodOrders(
          { bookingId, page: 1, limit: ORDERS_PAGE_LIMIT },
          { signal: controller.signal }
        );
        if (!active || controller.signal.aborted || latestScopeRef.current !== workspaceKey) return;
        setOrdersState({
          loading: false,
          loadingMore: false,
          orders: Array.isArray(result.data?.orders) ? result.data.orders : [],
          pagination: result.data?.pagination || {
            total: 0,
            page: 1,
            limit: ORDERS_PAGE_LIMIT,
            totalPages: 1,
          },
          error: '',
        });
        if (recoveryHistoryCheckNonceRef.current === ordersReloadNonce) {
          recoveryHistoryCheckNonceRef.current = null;
          setRecoveryHistoryChecked(true);
        }
      } catch (err) {
        if (!active || controller.signal.aborted || err?.isAborted || latestScopeRef.current !== workspaceKey) {
          return;
        }
        setOrdersState((prev) => ({
          ...prev,
          loading: false,
          loadingMore: false,
          error: err.message || 'Unable to load your existing food pre-orders.',
        }));
        if (recoveryHistoryCheckNonceRef.current === ordersReloadNonce) {
          recoveryHistoryCheckNonceRef.current = null;
        }
      }
    };

    fetchInitialOrders();

    return () => {
      active = false;
      controller.abort();
    };
  }, [bookingId, workspaceKey, ordersReloadNonce]);

  // Cart-switch modal Escape & focus management
  const hasPendingSwitch = Boolean(workspaceState.pendingSelectionChange);
  useEffect(() => {
    if (!hasPendingSwitch) return undefined;

    cancelSwitchBtnRef.current?.focus();
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setWorkspaceState((prev) => cancelPendingSelectionChange(prev));
        restoreDialogFocus(switchDialogTriggerRef.current, workspaceHeadingRef.current);
        return;
      }
      trapDialogFocusOnKeyDown(event, switchDialogRef.current);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasPendingSwitch]);

  // Uncertain attempt abandonment modal Escape & focus management
  useEffect(() => {
    if (!uncertainAbandonDialogOpen) return undefined;

    cancelAbandonBtnRef.current?.focus();
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !isSubmitting) {
        event.preventDefault();
        setUncertainAbandonDialogOpen(false);
        restoreDialogFocus(uncertainDialogTriggerRef.current, workspaceHeadingRef.current);
        return;
      }
      trapDialogFocusOnKeyDown(event, abandonDialogRef.current);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [uncertainAbandonDialogOpen, isSubmitting]);

  const handleRefreshOptions = () => {
    if (isSubmitting) return;
    setNowMs(Date.now());
    setOptionsState((prev) => ({
      ...prev,
      loading: !prev.data,
      refreshing: Boolean(prev.data),
      error: '',
    }));
    setOptionsReloadNonce((n) => n + 1);
  };

  const handleRetryOrders = () => {
    setOrdersState((prev) => ({
      ...prev,
      loading: true,
      loadingMore: false,
      error: '',
    }));
    setOrdersReloadNonce((n) => n + 1);
  };

  const handleCheckOrdersBeforeAbandon = () => {
    setRecoveryHistoryChecked(false);
    recoveryHistoryCheckNonceRef.current = ordersReloadNonce + 1;
    setUncertainAbandonDialogOpen(false);
    handleRetryOrders();
    const ordersSection = document.getElementById('existing-food-orders');
    ordersSection?.scrollIntoView?.({
      behavior: 'smooth',
      block: 'start',
    });
    ordersSection?.focus?.();
  };

  const handleLoadMoreOrders = useCallback(async () => {
    const nextPage = Number(ordersState.pagination?.page || 1) + 1;
    setOrdersState((prev) => ({ ...prev, loadingMore: true, error: '' }));
    try {
      const result = await listMyFoodOrders({
        bookingId,
        page: nextPage,
        limit: ORDERS_PAGE_LIMIT,
      });
      if (latestScopeRef.current !== workspaceKey) return;
      const nextOrders = Array.isArray(result.data?.orders) ? result.data.orders : [];
      setOrdersState((prev) => {
        const seen = new Set(prev.orders.map((o) => String(o._id)));
        const merged = [...prev.orders];
        for (const o of nextOrders) {
          if (!seen.has(String(o._id))) {
            seen.add(String(o._id));
            merged.push(o);
          }
        }
        return {
          loading: false,
          loadingMore: false,
          orders: merged,
          pagination: result.data?.pagination || {
            ...prev.pagination,
            page: nextPage,
          },
          error: '',
        };
      });
    } catch (err) {
      if (latestScopeRef.current !== workspaceKey) return;
      setOrdersState((prev) => ({
        ...prev,
        loadingMore: false,
        error: err?.message || 'Failed to load additional food orders.',
      }));
    }
  }, [bookingId, workspaceKey, ordersState.pagination?.page]);

  const handleSelectStop = (stopId, triggerEl) => {
    if (isSubmitting) return;
    switchDialogTriggerRef.current = triggerEl || null;
    const checkTime = Date.now();
    setNowMs(checkTime);
    setSubmissionError('');
    setWorkspaceState((prev) =>
      applySelectionChangeRequest(prev, {
        type: 'stop',
        targetId: stopId,
        optionsData: optionsState.data,
        now: checkTime,
      })
    );
  };

  const handleSelectPartner = (partnerId, triggerEl) => {
    if (isSubmitting) return;
    switchDialogTriggerRef.current = triggerEl || null;
    const checkTime = Date.now();
    setNowMs(checkTime);
    setSubmissionError('');
    setWorkspaceState((prev) =>
      applySelectionChangeRequest(prev, {
        type: 'partner',
        targetId: partnerId,
        optionsData: optionsState.data,
        now: checkTime,
      })
    );
  };

  const handleConfirmSwitch = () => {
    setWorkspaceState((prev) => confirmPendingSelectionChange(prev));
    setSubmissionError('');
    restoreDialogFocus(switchDialogTriggerRef.current, workspaceHeadingRef.current);
  };

  const handleCancelSwitch = () => {
    setWorkspaceState((prev) => cancelPendingSelectionChange(prev));
    restoreDialogFocus(switchDialogTriggerRef.current, workspaceHeadingRef.current);
  };

  const handleOpenUncertainDialog = (event) => {
    uncertainDialogTriggerRef.current = event?.currentTarget || null;
    setUncertainAbandonDialogOpen(true);
  };

  const handleCloseUncertainDialog = () => {
    setUncertainAbandonDialogOpen(false);
    restoreDialogFocus(uncertainDialogTriggerRef.current, workspaceHeadingRef.current);
  };

  const handleSetItemQuantity = (menuItem, quantity) => {
    if (isSubmitting) return;
    const checkTime = Date.now();
    setNowMs(checkTime);
    setSubmissionError('');
    setWorkspaceState((prev) =>
      setWorkspaceCartItemQuantity(prev, {
        menuItem,
        quantity,
        optionsData: optionsState.data,
        now: checkTime,
      })
    );
  };

  const handleIncrementCartItem = (menuItemId) => {
    if (isSubmitting) return;
    const line = workspaceState.cartItems.find(
      (item) => toIdString(item.menuItemId) === toIdString(menuItemId)
    );
    if (!line) return;
    handleSetItemQuantity({ _id: menuItemId }, Number(line.quantity || 0) + 1);
  };

  const handleDecrementCartItem = (menuItemId) => {
    if (isSubmitting) return;
    const line = workspaceState.cartItems.find(
      (item) => toIdString(item.menuItemId) === toIdString(menuItemId)
    );
    if (!line) return;
    handleSetItemQuantity({ _id: menuItemId }, Number(line.quantity || 0) - 1);
  };

  const handleRemoveCartItem = (menuItemId) => {
    if (isSubmitting) return;
    setSubmissionError('');
    setWorkspaceState((prev) => removeWorkspaceCartItem(prev, menuItemId));
  };

  const handleClearCart = () => {
    if (isSubmitting) return;
    setSubmissionError('');
    setWorkspaceState((prev) => ({
      ...prev,
      cartItems: [],
      errorNotice: '',
      reconciliationNotices: [],
    }));
  };

  const { selectedStop, selectedPartner } = findSelectedStopAndPartner(
    optionsState.data,
    workspaceState
  );
  const submissionRecoveryBlocked = Boolean(submissionAttempt?.recoveryBlocked);
  const submissionRecoveryNotice =
    submissionRecoveryStorageError ||
    (submissionRecoveryBlocked
      ? recoveryHistoryChecked
        ? 'The original request could not be restored. Review the refreshed order history before choosing to start a new order.'
        : 'An earlier request could not be restored exactly. Review order history before deciding whether to start a new order.'
      : '');

  const handleSubmitOrder = async (acknowledgeUncertainAbandon = false) => {
    if (submitInFlightRef.current) return;

    setSubmissionError('');
    setIsSubmitting(true);

    let lockResult;
    try {
      lockResult = await withFoodSubmissionLock({
        scopeKey: workspaceKey,
        run: async () => {
          const latestRecovery = loadFoodSubmissionRecovery({ userId, bookingId });
          if (latestRecovery.kind === 'storage_error') {
            return {
              ok: false,
              kind: 'recovery_storage_error',
              message: latestRecovery.message,
            };
          }

          const existingAttempt =
            latestRecovery.kind === 'recoverable' || latestRecovery.kind === 'blocked'
              ? latestRecovery.attempt
              : submissionAttempt?.status === 'uncertain' &&
                  submissionAttempt.scopeKey === workspaceKey
                ? submissionAttempt
                : null;

          const result = await executeFoodOrderSubmission({
            inFlightRef: submitInFlightRef,
            existingAttempt,
            bookingId,
            userId,
            getCurrentScopeKey: () =>
              workspaceActiveRef.current ? latestScopeRef.current : null,
            workspaceState,
            optionsData: optionsState.data,
            selectedPartner,
            acknowledgeUncertainAbandon,
            nowFn: () => Date.now(),
            createOrderFn: createFoodOrder,
            beforeDispatchFn: (attempt) =>
              persistFoodSubmissionRecovery({ attempt, userId, bookingId }),
          });

          const definitiveOutcome =
            result.ok ||
            result.kind === 'rejected' ||
            result.kind === 'unauthorized' ||
            (result.kind === 'conflict' && result.attempt?.status !== 'uncertain');
          if (definitiveOutcome) {
            return {
              ...result,
              recoveryCleanupFailed: !clearFoodSubmissionRecovery({ userId, bookingId }).ok,
            };
          }
          return result;
        },
      });
    } catch (error) {
      if (!workspaceActiveRef.current || latestScopeRef.current !== workspaceKey) return;
      setIsSubmitting(false);
      setSubmissionError(
        error?.message || 'Unable to coordinate this food-order submission. Check existing food orders before retrying.'
      );
      return;
    }

    if (!workspaceActiveRef.current || latestScopeRef.current !== workspaceKey) return;

    if (!lockResult.acquired) {
      setIsSubmitting(false);
      setSubmissionError(
        lockResult.error
          ? 'Cross-tab submission coordination failed. Check existing food orders before retrying.'
          : 'Another tab is submitting an order for this booking. Check existing food orders before retrying.'
      );
      setOrdersReloadNonce((n) => n + 1);
      return;
    }

    const res = lockResult.result;
    if (res.kind === 'stale_scope') {
      return;
    }

    setIsSubmitting(false);

    if (res.kind === 'blocked_in_flight') return;

    if (res.kind === 'recovery_storage_error') {
      setSubmissionRecoveryStorageError(res.message);
      setSubmissionError(res.message);
      return;
    }

    if (res.kind === 'validation_error') {
      setSubmissionError(res.errors?.[0] || 'Cart validation failed.');
      return;
    }

    if (res.kind === 'uncertain_attempt_conflict') {
      if (res.existingAttempt) {
        setSubmissionAttempt(res.existingAttempt);
        if (
          res.existingAttempt.payloadSnapshot &&
          workspaceState.cartItems.length === 0
        ) {
          setWorkspaceState((prev) =>
            restoreWorkspaceFromFoodSubmissionRecovery(prev, {
              kind: 'recoverable',
              attempt: res.existingAttempt,
            })
          );
        }
      }
      setUncertainAbandonDialogOpen(true);
      return;
    }

    if (res.attempt) {
      setSubmissionAttempt(res.attempt);
    }

    if (res.ok && res.order?._id) {
      toast.success(
        res.recoveryCleanupFailed
          ? 'Food order recorded. Check existing food orders before retrying; the browser could not clear the recovery marker.'
          : res.idempotentReplay
          ? 'Food pre-order already recorded for this submission.'
          : 'Food pre-order placed (pay at pickup)!'
      );
      setWorkspaceState((prev) => ({
        ...prev,
        cartItems: [],
        specialInstructions: '',
        reconciliationNotices: [],
        errorNotice: '',
      }));
      setOrdersReloadNonce((n) => n + 1);
      navigate(`/food-orders/${res.order._id}`, {
        state: {
          estimatedTotal: res.estimatedTotal,
          serverTotal: res.serverTotal,
          priceDifference: res.priceDifference,
          justCreated: true,
          idempotentReplay: res.idempotentReplay,
        },
      });
      return;
    }

    if (res.kind === 'conflict' || res.kind === 'rejected' || res.kind === 'uncertain_outcome') {
      setSubmissionError(res.message);
      setOptionsReloadNonce((n) => n + 1);
      setOrdersReloadNonce((n) => n + 1);
      return;
    }

    if (res.kind === 'unauthorized') {
      setSubmissionError(res.message || 'Please sign in again to place your food order.');
    }
  };

  const firstOrderBooking = ordersState.orders[0]?.bookingId;
  const firstOrderTrip = ordersState.orders[0]?.tripId;
  const bookingInfo =
    optionsState.data?.booking || optionsState.fallbackBooking || firstOrderBooking || null;
  const tripInfo =
    optionsState.data?.trip || optionsState.fallbackBooking?.tripId || firstOrderTrip || null;

  const formattedDeparture = tripInfo?.departureDate
    ? `${formatLocalDateLabel(String(tripInfo.departureDate).slice(0, 10), 'en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })}${tripInfo.departureTime ? ` · ${tripInfo.departureTime}` : ''}`
    : '';

  const stops = Array.isArray(optionsState.data?.stops) ? optionsState.data.stops : [];
  const selectedPartnerWindowOpen = Boolean(
    selectedPartner &&
      !workspaceState.partnerUnavailable &&
      getPartnerOrderability(selectedPartner, nowMs).selectable
  );

  const validationDraft = buildValidatedOrderDraft(workspaceState, {
    bookingId,
    optionsData: optionsState.data,
    now: nowMs,
  });
  const submissionIntentSignature = buildFoodOrderIntentSignature({
    bookingId,
    workspaceState,
  });

  const showInteractiveBuilder = Boolean(
    !optionsState.loading &&
      !optionsState.error &&
      optionsState.data?.foodPreorderEnabled === true &&
      stops.length > 0
  );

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

      <main className="container" style={{ padding: '2.5rem 1.5rem', flex: 1, maxWidth: '1140px' }}>
        {/* Back Navigation */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '0.75rem',
            marginBottom: '1.5rem',
          }}
        >
          <Link to={`/booking/confirmation/${bookingId}`} className="btn btn-secondary btn-sm">
            <ArrowLeft size={14} aria-hidden="true" />
            Back to Ticket Details
          </Link>
          <Link to="/my-bookings" className="btn btn-secondary btn-sm">
            <Ticket size={14} aria-hidden="true" />
            My Bookings
          </Link>
        </div>

        {/* Booking Context Header */}
        <div
          className="card"
          style={{
            marginBottom: '1.75rem',
            background: 'var(--color-bg-secondary)',
            padding: '1.5rem',
          }}
        >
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
              <span
                style={{
                  fontSize: '0.72rem',
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  color: 'var(--color-text-muted)',
                }}
              >
                En-Route Food Pre-Order Workspace
              </span>
              <h1 ref={workspaceHeadingRef} tabIndex={-1} style={{ fontSize: '1.65rem', fontWeight: 700, marginTop: '0.2rem' }}>
                {bookingInfo?.pnr ? `Booking PNR ${bookingInfo.pnr}` : 'Booking Food Pre-Orders'}
              </h1>
              {formattedDeparture && (
                <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', marginTop: '0.3rem' }}>
                  Departure: {formattedDeparture}
                </p>
              )}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
              {bookingInfo?.bookingStatus && (
                <span
                  className={
                    bookingInfo.bookingStatus === 'confirmed' ? 'badge badge-green' : 'badge badge-red'
                  }
                >
                  Bus Booking: {bookingInfo.bookingStatus}
                </span>
              )}
              {tripInfo?.status && (
                <span className="badge badge-gray">Trip: {tripInfo.status}</span>
              )}
              <span className="badge badge-gold">Pay at Pickup</span>
            </div>
          </div>

          <p
            style={{
              marginTop: '0.85rem',
              paddingTop: '0.85rem',
              borderTop: '1px solid var(--color-border)',
              fontSize: '0.825rem',
              color: 'var(--color-text-secondary)',
            }}
          >
            Food pre-orders use <strong>pay at pickup</strong> at your designated route stop counter. No online payment is collected on the platform for food orders.
          </p>
        </div>

        {/* Options Status Header & Refresh */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.75rem',
            marginBottom: '1rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Utensils size={18} color="var(--color-accent-light)" aria-hidden="true" />
            <h2 style={{ fontSize: '1.25rem', fontWeight: 700, margin: 0 }}>
              Select Stop, Partner & Menu
            </h2>
          </div>

          {!optionsState.loading && (
            <button
              type="button"
              disabled={optionsState.refreshing || isSubmitting}
              onClick={handleRefreshOptions}
              className="btn btn-secondary btn-sm"
            >
              <RefreshCw
                size={14}
                className={optionsState.refreshing ? 'spin' : ''}
                aria-hidden="true"
              />
              {optionsState.refreshing ? 'Refreshing...' : 'Refresh Food Options'}
            </button>
          )}
        </div>

        {optionsState.loading ? (
          <div className="card" style={{ marginBottom: '1.75rem' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.75rem',
                padding: '1.25rem 0',
                color: 'var(--color-text-secondary)',
              }}
            >
              <span className="spinner" aria-hidden="true" />
              <span>Loading enabled food stops, partners, and available menus...</span>
            </div>
          </div>
        ) : optionsState.error ? (
          <div
            role="alert"
            className="card"
            style={{
              marginBottom: '1.75rem',
              background: 'rgba(192, 57, 43, 0.14)',
              borderColor: 'rgba(231, 76, 60, 0.35)',
              color: '#f87171',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <AlertCircle size={16} aria-hidden="true" />
              <span>{optionsState.error}</span>
            </div>
            {optionsState.status !== 404 && optionsState.status !== 409 && (
              <button
                type="button"
                onClick={handleRefreshOptions}
                className="btn btn-secondary btn-sm"
                style={{ marginTop: '0.75rem' }}
              >
                <RefreshCw size={14} aria-hidden="true" />
                Retry Loading Options
              </button>
            )}
          </div>
        ) : !optionsState.data?.foodPreorderEnabled ? (
          <div className="card" style={{ marginBottom: '1.75rem' }}>
            <p style={{ fontSize: '0.9rem', color: 'var(--color-text-secondary)', margin: 0 }}>
              Food pre-ordering is not enabled for this bus trip. Any previous food orders remain listed below.
            </p>
          </div>
        ) : stops.length === 0 ? (
          <div className="card" style={{ marginBottom: '1.75rem' }}>
            <p style={{ fontSize: '0.9rem', color: 'var(--color-text-secondary)', margin: 0 }}>
              No active food pickup stops are currently configured for this trip.
            </p>
          </div>
        ) : showInteractiveBuilder ? (
          <div className="food-workspace-grid" style={{ marginBottom: '2rem' }}>
            {/* Left column: Stop, Partner, Menu */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', minWidth: 0 }}>
              <section aria-labelledby="step-stop-heading" className="card">
                <h3 id="step-stop-heading" style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '0.85rem' }}>
                  1. Choose Pickup Stop
                </h3>
                <FoodStopSelector
                  stops={stops}
                  selectedStopId={workspaceState.selectedStopId}
                  onSelectStop={handleSelectStop}
                  nowMs={nowMs}
                />
              </section>

              <section aria-labelledby="step-partner-heading" className="card">
                <h3 id="step-partner-heading" style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '0.85rem' }}>
                  2. Choose Food Partner {selectedStop ? `at ${selectedStop.stopName}` : ''}
                </h3>
                {!selectedStop ? (
                  <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', margin: 0 }}>
                    Select an eligible pickup stop above to view food partners.
                  </p>
                ) : (selectedStop.partners || []).length === 0 ? (
                  <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', margin: 0 }}>
                    No active food partners at this stop.
                  </p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                    {selectedStop.partners.map((partner) => (
                      <FoodPartnerCard
                        key={toIdString(partner._id)}
                        partner={partner}
                        isSelected={
                          toIdString(partner._id) === toIdString(workspaceState.selectedPartnerId)
                        }
                        onSelect={handleSelectPartner}
                        nowMs={nowMs}
                      />
                    ))}
                  </div>
                )}
              </section>

              <section aria-labelledby="step-menu-heading" className="card">
                <h3 id="step-menu-heading" style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '0.85rem' }}>
                  3. Browse Menu {selectedPartner ? `— ${selectedPartner.name}` : ''}
                </h3>
                <FoodMenuBrowser
                  partner={selectedPartner}
                  selectedCategory={workspaceState.selectedCategory}
                  vegetarianOnly={workspaceState.vegetarianOnly}
                  onCategoryChange={(cat) =>
                    setWorkspaceState((prev) => ({ ...prev, selectedCategory: cat }))
                  }
                  onVegetarianOnlyChange={(vegOnly) =>
                    setWorkspaceState((prev) => ({ ...prev, vegetarianOnly: vegOnly }))
                  }
                  cartItems={workspaceState.cartItems}
                  windowOpen={selectedPartnerWindowOpen && !isSubmitting}
                  onSetItemQuantity={handleSetItemQuantity}
                />
              </section>
            </div>

            {/* Right column: Cart Summary & Submission */}
            <div style={{ minWidth: 0 }}>
              <FoodCartSummary
                selectedStop={selectedStop}
                selectedPartner={selectedPartner}
                cartItems={workspaceState.cartItems}
                specialInstructions={workspaceState.specialInstructions}
                onInstructionsChange={(value) => {
                  if (isSubmitting) return;
                  setSubmissionError('');
                  setWorkspaceState((prev) => ({
                    ...prev,
                    specialInstructions: sanitizeSpecialInstructions(value),
                  }));
                }}
                onIncrementItem={handleIncrementCartItem}
                onDecrementItem={handleDecrementCartItem}
                onRemoveItem={handleRemoveCartItem}
                onClearCart={handleClearCart}
                windowOpen={selectedPartnerWindowOpen}
                validationDraft={validationDraft}
                reconciliationNotices={workspaceState.reconciliationNotices}
                errorNotice={workspaceState.errorNotice}
                isSubmitting={isSubmitting}
                submissionAttempt={submissionAttempt}
                submissionIntentSignature={submissionIntentSignature}
                submissionRecoveryNotice={submissionRecoveryNotice}
                submissionBlocked={Boolean(submissionRecoveryStorageError)}
                submissionError={submissionError}
                onReviewChangedIntent={handleOpenUncertainDialog}
                onConfirmOrder={() => handleSubmitOrder(false)}
              />
            </div>
          </div>
        ) : null}

        {/* Existing Food Orders History (always accessible regardless of /options 409) */}
        <BookingFoodOrdersList
          id="existing-food-orders"
          ordersState={ordersState}
          onRetry={handleRetryOrders}
          onLoadMore={handleLoadMoreOrders}
        />

        {/* Confirmation Dialog: Changing Stop / Partner with Non-Empty Cart */}
        {workspaceState.pendingSelectionChange && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="cart-switch-dialog-title"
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
              ref={switchDialogRef}
              tabIndex={-1}
              className="card"
              style={{
                maxWidth: '460px',
                width: '100%',
                background: 'var(--color-bg-secondary)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <AlertTriangle size={18} color="var(--color-accent-gold)" aria-hidden="true" />
                  <h2 id="cart-switch-dialog-title" style={{ fontSize: '1.1rem', fontWeight: 700, margin: 0 }}>
                    Replace Current Food Cart?
                  </h2>
                </div>
                <button
                  type="button"
                  aria-label="Close confirmation dialog"
                  onClick={handleCancelSwitch}
                  style={{ background: 'none', border: 'none', color: 'var(--color-text-secondary)', cursor: 'pointer' }}
                >
                  <X size={18} />
                </button>
              </div>

              <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', marginBottom: '1.25rem' }}>
                Each food pre-order applies to a single pickup stop and a single food partner. Switching to{' '}
                <strong style={{ color: 'var(--color-text-primary)' }}>
                  {workspaceState.pendingSelectionChange.targetLabel}
                </strong>{' '}
                will clear the {workspaceState.cartItems.length}{' '}
                {workspaceState.cartItems.length === 1 ? 'item' : 'items'} currently in your draft cart.
              </p>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
                <button
                  ref={cancelSwitchBtnRef}
                  type="button"
                  onClick={handleCancelSwitch}
                  className="btn btn-secondary btn-sm"
                >
                  Keep Current Cart
                </button>
                <button
                  type="button"
                  onClick={handleConfirmSwitch}
                  className="btn btn-danger btn-sm"
                >
                  Clear Cart & Switch
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Confirmation Dialog: Abandon Unresolved Submission Attempt Before Submitting Different Cart */}
        {uncertainAbandonDialogOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="uncertain-abandon-dialog-title"
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(0, 0, 0, 0.75)',
              backdropFilter: 'blur(6px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '1rem',
              zIndex: 105,
            }}
          >
            <div
              ref={abandonDialogRef}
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
                  <h2 id="uncertain-abandon-dialog-title" style={{ fontSize: '1.1rem', fontWeight: 700, margin: 0 }}>
                    Previous Order Attempt Unresolved
                  </h2>
                </div>
                <button
                  type="button"
                  disabled={isSubmitting}
                  aria-label="Close unresolved submission warning"
                  onClick={handleCloseUncertainDialog}
                  style={{ background: 'none', border: 'none', color: 'var(--color-text-secondary)', cursor: 'pointer' }}
                >
                  <X size={18} />
                </button>
              </div>

              <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', marginBottom: '1rem' }}>
                {submissionAttempt?.recoveryBlocked
                  ? 'The exact original request is not available in this browser, so it cannot be replayed safely. Check the refreshed Existing Food Orders list before choosing to start a new order.'
                  : 'Your earlier food order submission timed out or lost connection, so an order may already have been created on the server. Because your cart changed, submitting now will start a brand-new order attempt with a new idempotency key.'}
              </p>
              <p style={{ fontSize: '0.82rem', color: 'var(--color-accent-gold)', marginBottom: '1.25rem' }}>
                Please check Existing Food Orders below before proceeding if you do not want a second order.
              </p>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', flexWrap: 'wrap' }}>
                <button
                  ref={cancelAbandonBtnRef}
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleCheckOrdersBeforeAbandon}
                  className="btn btn-secondary btn-sm"
                >
                  Check Existing Orders First
                </button>
                <button
                  type="button"
                  disabled={
                    isSubmitting ||
                    Boolean(submissionAttempt?.recoveryBlocked && !recoveryHistoryChecked)
                  }
                  onClick={() => {
                    handleCloseUncertainDialog();
                    handleSubmitOrder(true);
                  }}
                  className="btn btn-danger btn-sm"
                >
                  {submissionAttempt?.recoveryBlocked
                    ? 'I checked—start a new order'
                    : 'Abandon & Place New Order'}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      <Footer />
    </div>
  );
}
