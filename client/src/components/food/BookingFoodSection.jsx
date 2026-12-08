import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Utensils, Clock, AlertCircle, RefreshCw, ArrowRight, ShoppingBag } from 'lucide-react';
import { getPassengerFoodOptions, listMyFoodOrders } from '../../services/foodApi';
import { getBookingFoodEligibility, isPartnerWindowOpen } from '../../utils/foodOrderHelpers';
import { formatLocalDateLabel } from '../../utils/localDate';

const formatTimeLabel = (isoValue) => {
  if (!isoValue) return '';
  const d = new Date(isoValue);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
};

const summarizeOptionsAvailability = (optionsData) => {
  if (!optionsData || optionsData.foodPreorderEnabled === false) {
    return {
      orderable: false,
      reason: 'Food pre-ordering is not enabled for this trip.',
      openStopCount: 0,
      openPartnerCount: 0,
      earliestOpenCutoff: null,
    };
  }

  const stops = Array.isArray(optionsData.stops) ? optionsData.stops : [];
  if (stops.length === 0) {
    return {
      orderable: false,
      reason: 'No active food pickup stops are currently configured for this trip.',
      openStopCount: 0,
      openPartnerCount: 0,
      earliestOpenCutoff: null,
    };
  }

  const now = Date.now();
  const allPartners = stops.flatMap((stop) => (Array.isArray(stop.partners) ? stop.partners : []));
  if (allPartners.length === 0) {
    return {
      orderable: false,
      reason: 'No food partners are currently accepting orders at the enabled stops.',
      openStopCount: 0,
      openPartnerCount: 0,
      earliestOpenCutoff: null,
    };
  }

  const partnersWithMenu = allPartners.filter(
    (partner) => Array.isArray(partner.menuItems) && partner.menuItems.length > 0
  );
  if (partnersWithMenu.length === 0) {
    return {
      orderable: false,
      reason: 'Food partners on this route do not have any available menu items right now.',
      openStopCount: 0,
      openPartnerCount: 0,
      earliestOpenCutoff: null,
    };
  }

  let openStopCount = 0;
  let openPartnerCount = 0;
  let earliestOpenCutoff = null;

  for (const stop of stops) {
    const openPartnersAtStop = (Array.isArray(stop.partners) ? stop.partners : []).filter(
      (partner) =>
        Array.isArray(partner.menuItems) &&
        partner.menuItems.length > 0 &&
        isPartnerWindowOpen(partner, now)
    );
    if (openPartnersAtStop.length > 0) {
      openStopCount += 1;
      openPartnerCount += openPartnersAtStop.length;
      for (const p of openPartnersAtStop) {
        const cutoffMs = new Date(p.cutoffAt).getTime();
        if (Number.isFinite(cutoffMs) && (earliestOpenCutoff === null || cutoffMs < earliestOpenCutoff)) {
          earliestOpenCutoff = cutoffMs;
        }
      }
    }
  }

  if (openPartnerCount === 0) {
    return {
      orderable: false,
      reason: 'All food pre-ordering cutoffs for this trip have already passed.',
      openStopCount: 0,
      openPartnerCount: 0,
      earliestOpenCutoff: null,
    };
  }

  return {
    orderable: true,
    reason: '',
    openStopCount,
    openPartnerCount,
    earliestOpenCutoff,
  };
};

export default function BookingFoodSection({ booking }) {
  const bookingId = booking?._id ? String(booking._id) : '';
  const bookingStatus = booking?.bookingStatus || '';
  const paymentStatus = booking?.paymentStatus || '';
  const bookingCancelled = Boolean(booking?.cancellation?.isCancelled);
  const tripStatus =
    booking?.tripId && typeof booking.tripId === 'object' ? booking.tripId.status || '' : '';

  const eligibility = getBookingFoodEligibility(booking);
  const canCheckOptions = Boolean(bookingId && eligibility.canCheckOptions);

  const [retryToken, setRetryToken] = useState(0);
  const [state, setState] = useState({
    loading: Boolean(bookingId),
    optionsData: null,
    optionsError: '',
    optionsStatus: null,
    ordersCount: null,
    ordersError: '',
  });

  useEffect(() => {
    if (!bookingId) return undefined;

    const controller = new AbortController();
    let active = true;

    const loadFoodSummary = async () => {
      const optionsPromise = canCheckOptions
        ? getPassengerFoodOptions(bookingId, { signal: controller.signal })
        : Promise.resolve(null);
      const ordersPromise = listMyFoodOrders(
        { bookingId, page: 1, limit: 1 },
        { signal: controller.signal }
      );

      const [optionsResult, ordersResult] = await Promise.allSettled([
        optionsPromise,
        ordersPromise,
      ]);

      if (!active || controller.signal.aborted) return;

      let optionsData = null;
      let optionsError = '';
      let optionsStatus = null;

      if (optionsResult.status === 'fulfilled') {
        optionsData = optionsResult.value?.data || null;
      } else if (!optionsResult.reason?.isAborted) {
        optionsStatus = optionsResult.reason?.status ?? null;
        optionsError =
          optionsResult.reason?.message || 'Unable to check food pre-ordering availability.';
      }

      let ordersCount = null;
      let ordersError = '';
      if (ordersResult.status === 'fulfilled') {
        const paginationTotal = ordersResult.value?.data?.pagination?.total;
        ordersCount =
          typeof paginationTotal === 'number'
            ? paginationTotal
            : Array.isArray(ordersResult.value?.data?.orders)
              ? ordersResult.value.data.orders.length
              : 0;
      } else if (!ordersResult.reason?.isAborted) {
        ordersError = ordersResult.reason?.message || 'Unable to verify existing food orders.';
      }

      setState({
        loading: false,
        optionsData,
        optionsError,
        optionsStatus,
        ordersCount,
        ordersError,
      });
    };

    loadFoodSummary();

    return () => {
      active = false;
      controller.abort();
    };
  }, [bookingId, canCheckOptions, bookingStatus, paymentStatus, bookingCancelled, tripStatus, retryToken]);

  if (!bookingId) return null;

  const handleRetry = () => {
    setState((prev) => ({
      ...prev,
      loading: true,
      optionsError: '',
      ordersError: '',
    }));
    setRetryToken((prev) => prev + 1);
  };

  const availability = canCheckOptions
    ? summarizeOptionsAvailability(state.optionsData)
    : {
        orderable: false,
        reason: eligibility.message,
        openStopCount: 0,
        openPartnerCount: 0,
        earliestOpenCutoff: null,
      };

  const showOptionsFailure = Boolean(canCheckOptions && !state.loading && state.optionsError);
  const showRetryButton = Boolean(
    (showOptionsFailure && state.optionsStatus !== 404 && state.optionsStatus !== 409) ||
      (!state.loading && state.ordersError)
  );

  const earliestCutoffFormatted = availability.earliestOpenCutoff
    ? `${formatLocalDateLabel(
        new Date(availability.earliestOpenCutoff).toISOString().slice(0, 10),
        'en-IN',
        { day: 'numeric', month: 'short' }
      )} ${formatTimeLabel(availability.earliestOpenCutoff)}`.trim()
    : '';

  return (
    <section
      aria-labelledby="booking-food-section-heading"
      className="card no-print"
      style={{
        marginBottom: '2rem',
        background: 'var(--color-bg-secondary)',
        borderRadius: '16px',
        padding: '1.5rem 2rem',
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
        <div style={{ flex: '1 1 320px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
            <Utensils size={18} color="var(--color-accent-light)" aria-hidden="true" />
            <h3
              id="booking-food-section-heading"
              style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0 }}
            >
              En-Route Food Pre-Order
            </h3>
            <span className="badge badge-gray">Pay at Pickup Only</span>
          </div>

          {state.loading ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.6rem',
                color: 'var(--color-text-secondary)',
                fontSize: '0.875rem',
                paddingTop: '0.25rem',
              }}
            >
              <span className="spinner" aria-hidden="true" />
              <span>Checking food pre-order availability for this trip...</span>
            </div>
          ) : showOptionsFailure ? (
            <div
              role="alert"
              style={{
                marginTop: '0.35rem',
                padding: '0.75rem 0.9rem',
                borderRadius: '8px',
                background: 'rgba(192, 57, 43, 0.14)',
                border: '1px solid rgba(231, 76, 60, 0.3)',
                color: '#f87171',
                fontSize: '0.85rem',
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
              }}
            >
              <AlertCircle size={16} aria-hidden="true" />
              <span>{state.optionsError}</span>
            </div>
          ) : availability.orderable ? (
            <div style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
              <p style={{ margin: '0 0 0.4rem', color: 'var(--color-text-primary)' }}>
                Available at <strong>{availability.openStopCount}</strong> pickup{' '}
                {availability.openStopCount === 1 ? 'stop' : 'stops'} (
                <strong>{availability.openPartnerCount}</strong> accepting food{' '}
                {availability.openPartnerCount === 1 ? 'partner' : 'partners'}).
              </p>
              {earliestCutoffFormatted && (
                <p
                  style={{
                    margin: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    fontSize: '0.8rem',
                    color: 'var(--color-accent-gold)',
                  }}
                >
                  <Clock size={14} aria-hidden="true" />
                  <span>Earliest ordering cutoff: {earliestCutoffFormatted}</span>
                </p>
              )}
            </div>
          ) : (
            <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', margin: 0 }}>
              {availability.reason}
            </p>
          )}

          {!state.loading && typeof state.ordersCount === 'number' && state.ordersCount > 0 && (
            <p
              style={{
                margin: '0.5rem 0 0',
                fontSize: '0.82rem',
                color: 'var(--color-accent-light)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
              }}
            >
              <ShoppingBag size={14} aria-hidden="true" />
              <span>
                {state.ordersCount} food {state.ordersCount === 1 ? 'pre-order' : 'pre-orders'} linked to this booking.
              </span>
            </p>
          )}

          {!state.loading && state.ordersError && !showOptionsFailure && (
            <p role="alert" style={{ margin: '0.45rem 0 0', fontSize: '0.8rem', color: '#f87171' }}>
              {state.ordersError}
            </p>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', alignItems: 'center' }}>
          {showRetryButton && (
            <button
              type="button"
              onClick={handleRetry}
              className="btn btn-secondary btn-sm"
            >
              <RefreshCw size={14} aria-hidden="true" />
              Retry
            </button>
          )}

          {!state.loading && availability.orderable && (
            <Link to={`/bookings/${bookingId}/food`} className="btn btn-primary btn-sm">
              Order Food
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          )}

          <Link to={`/bookings/${bookingId}/food`} className="btn btn-secondary btn-sm">
            {typeof state.ordersCount === 'number' && state.ordersCount > 0
              ? `View Food Orders (${state.ordersCount})`
              : 'View Food Orders'}
          </Link>
        </div>
      </div>
    </section>
  );
}
