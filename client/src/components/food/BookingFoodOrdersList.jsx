import { Link } from 'react-router-dom';
import { ShoppingBag, RefreshCw, ArrowRight } from 'lucide-react';
import { getFoodOrderStatusMeta, getFoodPaymentStatusMeta } from '../../utils/foodOrderHelpers';
import { formatLocalDateLabel } from '../../utils/localDate';

const formatOrderCreatedLabel = (isoValue) => {
  if (!isoValue) return '';
  const d = new Date(isoValue);
  if (Number.isNaN(d.getTime())) return '';
  const datePart = formatLocalDateLabel(d.toISOString().slice(0, 10), 'en-IN', {
    day: 'numeric',
    month: 'short',
  });
  const timePart = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  return `${datePart} · ${timePart}`.trim();
};

export default function BookingFoodOrdersList({
  id,
  ordersState,
  onRetry,
  onLoadMore,
}) {
  const hasMoreOrders =
    Number(ordersState.pagination?.page || 1) < Number(ordersState.pagination?.totalPages || 1);

  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby="booking-food-orders-heading"
      className="card"
    >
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
          <ShoppingBag size={18} color="var(--color-accent-light)" aria-hidden="true" />
          <h2 id="booking-food-orders-heading" style={{ fontSize: '1.2rem', fontWeight: 700, margin: 0 }}>
            Existing Food Orders ({ordersState.pagination?.total ?? ordersState.orders.length})
          </h2>
        </div>

        {!ordersState.loading && (
          <button type="button" onClick={onRetry} className="btn btn-secondary btn-sm">
            <RefreshCw size={14} aria-hidden="true" />
            Refresh Orders
          </button>
        )}
      </div>

      {ordersState.loading ? (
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
          <span>Loading your food orders for this booking...</span>
        </div>
      ) : ordersState.error && ordersState.orders.length === 0 ? (
        <div
          role="alert"
          style={{
            padding: '1rem',
            borderRadius: '10px',
            background: 'rgba(192, 57, 43, 0.14)',
            border: '1px solid rgba(231, 76, 60, 0.3)',
            color: '#f87171',
            fontSize: '0.875rem',
          }}
        >
          <p style={{ color: '#f87171', margin: '0 0 0.75rem' }}>{ordersState.error}</p>
          <button type="button" onClick={onRetry} className="btn btn-secondary btn-sm">
            <RefreshCw size={14} aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : ordersState.orders.length === 0 ? (
        <p style={{ fontSize: '0.9rem', color: 'var(--color-text-secondary)', margin: 0 }}>
          No food pre-orders have been placed for this booking yet.
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {ordersState.orders.map((order) => {
            const statusMeta = getFoodOrderStatusMeta(order.status, order.cancellationSource);
            const paymentMeta = getFoodPaymentStatusMeta(order);
            const stopName =
              order.pickupStopSnapshot?.stopName || order.foodStopId?.stopName || 'Pickup stop';
            const partnerName = order.partnerId?.name || 'Food partner';
            const placedAt = formatOrderCreatedLabel(order.createdAt);

            return (
              <div
                key={order._id}
                style={{
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-border)',
                  borderRadius: '12px',
                  padding: '1rem 1.15rem',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.5rem',
                    marginBottom: '0.45rem',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
                    <strong style={{ fontFamily: 'monospace', color: 'var(--color-accent-light)' }}>
                      {order.orderCode || String(order._id)}
                    </strong>
                    <span style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>
                      {partnerName} · {stopName}
                    </span>
                    {placedAt && (
                      <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                        ({placedAt})
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <span className={`badge ${statusMeta.badgeClass}`}>{statusMeta.label}</span>
                    <span className={`badge ${paymentMeta.badgeClass}`}>{paymentMeta.label}</span>
                  </div>
                </div>

                <p style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', margin: '0 0 0.55rem' }}>
                  {statusMeta.description}
                </p>

                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.75rem',
                    fontSize: '0.82rem',
                    color: 'var(--color-text-secondary)',
                  }}
                >
                  <span>
                    Items:{' '}
                    {(order.items || [])
                      .map((line) => `${line.itemName} × ${line.quantity}`)
                      .join(', ')}
                  </span>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                    <span>
                      Total:{' '}
                      <strong style={{ color: 'var(--color-text-primary)' }}>
                        ₹{order.totalAmount}
                      </strong>
                    </span>
                    <Link
                      to={`/food-orders/${order._id}`}
                      className="btn btn-secondary btn-sm"
                      style={{ padding: '0.35rem 0.75rem', fontSize: '0.78rem' }}
                    >
                      View Details
                      <ArrowRight size={13} aria-hidden="true" />
                    </Link>
                  </div>
                </div>
              </div>
            );
          })}

          {ordersState.error && (
            <p role="alert" style={{ fontSize: '0.82rem', color: '#f87171', margin: 0 }}>
              {ordersState.error}
            </p>
          )}

          {hasMoreOrders && (
            <div style={{ paddingTop: '0.4rem', textAlign: 'center' }}>
              <button
                type="button"
                disabled={ordersState.loadingMore}
                onClick={onLoadMore}
                className="btn btn-secondary btn-sm"
              >
                {ordersState.loadingMore ? 'Loading more...' : 'Load More Orders'}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
