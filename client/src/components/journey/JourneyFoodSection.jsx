import { Link } from 'react-router-dom';
import { AlertTriangle, RefreshCw, ShoppingBag } from 'lucide-react';
import {
  getFoodOrderStatusMeta,
  getFoodPaymentStatusMeta,
} from '../../utils/foodOrderHelpers.js';
import { ELIGIBLE_ACTIVE_TRIP_STATUSES, toIdString } from '../../utils/journeyCompanionHelpers.js';
import {
  getJourneyPickupTimeLabel,
  isActiveJourneyFoodOrder,
} from '../../utils/journeyFoodHelpers.js';

const formatAmount = (value) =>
  typeof value === 'number' && Number.isFinite(value)
    ? `₹${value.toLocaleString('en-IN')}`
    : '';

const getStatusReason = (order) => {
  const latestHistory = Array.isArray(order?.statusHistory)
    ? order.statusHistory[order.statusHistory.length - 1]
    : null;
  return (
    (typeof order?.rejectionReason === 'string' && order.rejectionReason.trim()) ||
    (typeof order?.cancellationReason === 'string' && order.cancellationReason.trim()) ||
    (typeof latestHistory?.reason === 'string' && latestHistory.reason.trim()) ||
    ''
  );
};

export default function JourneyFoodSection({
  booking,
  trip,
  tripStale = false,
  journeyStatus,
  ownershipVerified = false,
  ordersState,
  associations = [],
  journeyRefreshing = false,
  onRefresh,
  onLoadMore,
}) {
  if (!ownershipVerified) return null;

  const orders = Array.isArray(ordersState?.orders) ? ordersState.orders : [];
  const hasContradictoryActiveOrders =
    journeyStatus?.isCancelled &&
    orders.some(isActiveJourneyFoodOrder);
  const pagination = ordersState?.pagination;
  const hasMore =
    Number(pagination?.page || 1) < Number(pagination?.totalPages || 1);
  const canExploreFood =
    !tripStale &&
    journeyStatus?.isActiveJourney === true &&
    booking?.bookingStatus === 'confirmed' &&
    booking?.paymentStatus === 'paid' &&
    ELIGIBLE_ACTIVE_TRIP_STATUSES.includes(trip?.status) &&
    trip?.foodPreorderEnabled === true;
  const foodAvailabilityUnknown =
    journeyStatus?.isActiveJourney === true &&
    trip?.foodPreorderEnabled === undefined;
  const pickupByOrderId = new Map(
    associations.map((association) => [association.orderId, association])
  );
  return (
    <section
      aria-labelledby="journey-food-heading"
      className="card"
      style={{ background: 'var(--color-bg-secondary)' }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.7rem',
          marginBottom: '0.8rem',
        }}
      >
        <h2
          id="journey-food-heading"
          style={{ fontSize: '1.1rem', margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}
        >
          <ShoppingBag size={17} color="var(--color-accent-light)" aria-hidden="true" />
          Food Orders &amp; Pickup
        </h2>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onRefresh}
          disabled={journeyRefreshing || ordersState?.loading || ordersState?.loadingMore}
        >
          <RefreshCw size={13} aria-hidden="true" />
          {ordersState?.loading ? 'Refreshing...' : 'Refresh Food Orders'}
        </button>
      </div>

      {canExploreFood ? (
        <p style={{ fontSize: '0.84rem', color: 'var(--color-text-secondary)', margin: '0 0 0.75rem' }}>
          Food pre-ordering is enabled for this trip. Partner, menu, pickup and order-window availability are checked in the food workspace.{' '}
          <Link to={`/bookings/${booking._id}/food`} style={{ color: 'var(--color-accent-light)', textDecoration: 'underline' }}>
            Explore food options
          </Link>
        </p>
      ) : foodAvailabilityUnknown ? (
        <p style={{ fontSize: '0.84rem', color: 'var(--color-text-secondary)', margin: '0 0 0.75rem' }}>
          Food pre-order availability is not confirmed for this trip.
        </p>
      ) : trip?.foodPreorderEnabled === false ? (
        <p style={{ fontSize: '0.84rem', color: 'var(--color-text-secondary)', margin: '0 0 0.75rem' }}>
          Food pre-ordering is disabled for this trip.
        </p>
      ) : null}

      {tripStale && (
        <p role="status" style={{ fontSize: '0.82rem', color: 'var(--color-accent-gold-light)', margin: '0 0 0.7rem' }}>
          Trip schedule details are being revalidated or could not be verified. Existing food orders remain available for reference; pickup estimates and new ordering are unavailable until verification succeeds.
        </p>
      )}

      {(ordersState?.stale || hasContradictoryActiveOrders) && orders.length > 0 && (
        <p role="status" style={{ fontSize: '0.82rem', color: 'var(--color-accent-gold-light)', margin: '0 0 0.7rem' }}>
          Food order information may be outdated. A ready-for-pickup status shown below is not newly verified.
        </p>
      )}
      {ordersState?.error && (
        <div
          role={orders.length ? 'status' : 'alert'}
          style={{ display: 'flex', gap: '0.45rem', color: '#fca5a5', fontSize: '0.82rem', marginBottom: '0.7rem' }}
        >
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{ordersState.error}</span>
        </div>
      )}
      {ordersState?.loading && orders.length === 0 ? (
        <div role="status" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', color: 'var(--color-text-secondary)', fontSize: '0.85rem' }}>
          <span className="spinner" aria-hidden="true" />
          Loading food orders for this booking...
        </div>
      ) : orders.length === 0 &&
        !ordersState?.error &&
        ordersState?.pagination?.total === 0 ? (
        <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.85rem', margin: 0 }}>
          No food orders are recorded for this booking.
        </p>
      ) : null}

      {orders.length > 0 && (
        <>
          {pagination && Number.isFinite(pagination.total) && (
            <p style={{ color: 'var(--color-text-muted)', fontSize: '0.76rem', margin: '0 0 0.65rem' }}>
              Showing {orders.length} of {pagination.total} food orders
              {hasMore ? ' · More orders are available' : ''}
            </p>
          )}
          <div style={{ display: 'grid', gap: '0.7rem' }}>
            {orders.map((order) => {
              const status = getFoodOrderStatusMeta(order.status, order.cancellationSource);
              const payment = getFoodPaymentStatusMeta(order);
              const paymentLabel =
                order.paymentStatus === 'unpaid' &&
                order.paymentMethod !== 'pay_at_pickup'
                  ? 'Unpaid · Method unavailable'
                  : payment.label;
              const association = pickupByOrderId.get(toIdString(order._id));
              const snapshot = order.pickupStopSnapshot || {};
              const stopName = snapshot.stopName || order.foodStopId?.stopName;
              const partnerName = order.partnerId?.name;
              const items = Array.isArray(order.items)
                ? order.items.filter(
                    (item) =>
                      typeof item?.itemName === 'string' &&
                      item.itemName.trim().length > 0 &&
                      Number.isInteger(item?.quantity) &&
                      item.quantity > 0
                  )
                : [];
              const statusReason = getStatusReason(order);
              const total = formatAmount(order.totalAmount);

              return (
                <article
                  key={toIdString(order._id)}
                  style={{ padding: '0.85rem 0.95rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-bg-primary)' }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '0.5rem' }}>
                    <div>
                      <strong style={{ color: 'var(--color-accent-light)', fontFamily: 'monospace' }}>
                        {order.orderCode || toIdString(order._id)}
                      </strong>
                      {(partnerName || stopName) && (
                        <div style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem', marginTop: '0.2rem' }}>
                          {[partnerName, stopName].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', alignItems: 'flex-start' }}>
                      <span className={`badge ${status.badgeClass}`}>{status.label}</span>
                      <span className={`badge ${payment.badgeClass}`}>{paymentLabel}</span>
                    </div>
                  </div>

                  {(snapshot.landmark || snapshot.pickupInstructions) && (
                    <div style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem', marginTop: '0.45rem' }}>
                      {snapshot.landmark && <div>Landmark: {snapshot.landmark}</div>}
                      {snapshot.pickupInstructions && <div>Pickup instructions: {snapshot.pickupInstructions}</div>}
                    </div>
                  )}
                  {items.length > 0 && (
                    <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem', margin: '0.45rem 0 0' }}>
                      Items: {items.map((item) => `${item.itemName} × ${item.quantity}`).join(', ')}
                    </p>
                  )}
                  <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem', margin: '0.35rem 0 0' }}>
                    {total ? <>Order total: <strong style={{ color: 'var(--color-text-primary)' }}>{total}</strong>. </> : null}
                    {order.paymentMethod === 'pay_at_pickup'
                      ? `Payment method: Pay at pickup. ${payment.description}`
                      : payment.status === 'unpaid'
                        ? 'Payment status is unpaid, but the payment method is unavailable. Verify the order details.'
                        : payment.description}
                  </p>
                  {isActiveJourneyFoodOrder(order) &&
                    association?.status === 'matched' &&
                    association.estimatedPickupMs !== null && (
                    <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem', margin: '0.35rem 0 0' }}>
                      {getJourneyPickupTimeLabel(association)} — Estimated pickup time based on the scheduled journey.
                    </p>
                  )}
                  {isActiveJourneyFoodOrder(order) &&
                    association?.status !== 'outside_segment' &&
                    (association?.status !== 'matched' ||
                      association.estimatedPickupMs === null) && (
                    <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem', margin: '0.35rem 0 0' }}>
                      Pickup time estimate unavailable.
                    </p>
                  )}
                  {association?.status === 'outside_segment' && (
                    <p role="status" style={{ color: 'var(--color-accent-gold-light)', fontSize: '0.8rem', margin: '0.4rem 0 0' }}>
                      The listed pickup stop is outside the verified passenger segment. Review the existing order details before relying on this pickup location.
                    </p>
                  )}
                  {association?.status === 'unverified_segment' && (
                    <p role="status" style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem', margin: '0.4rem 0 0' }}>
                      The passenger segment could not be verified, so this pickup has not been placed on the journey timeline. Review the existing order details.
                    </p>
                  )}
                  {statusReason && (
                    <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem', margin: '0.35rem 0 0' }}>
                      Order update: {statusReason}
                    </p>
                  )}
                  <Link
                    to={`/food-orders/${encodeURIComponent(toIdString(order._id))}`}
                    className="btn btn-secondary btn-sm"
                    style={{ display: 'inline-flex', marginTop: '0.55rem' }}
                  >
                    View Food Order
                  </Link>
                </article>
              );
            })}
          </div>
          {hasMore && (
            <div style={{ textAlign: 'center', marginTop: '0.75rem' }}>
              <button
                type="button"
                onClick={onLoadMore}
                disabled={ordersState?.loadingMore || ordersState?.loading}
                className="btn btn-secondary btn-sm"
              >
                {ordersState?.loadingMore ? 'Loading more orders...' : 'Load More Orders'}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
