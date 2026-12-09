import {
  AlertCircle,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Eye,
  MapPin,
  RefreshCw,
} from 'lucide-react';
import { formatOwnershipBadge } from '../../../utils/foodCatalogController';
import { formatFoodTripDeparture } from '../../../utils/foodDateTime';
import { getFoodOrderStatusMeta, toIdString } from '../../../utils/foodOrderHelpers';

const formatINR = (amount) => {
  const num = Number(amount);
  return Number.isFinite(num) ? `₹${num.toLocaleString('en-IN')}` : '₹0';
};

const formatDateTimeShort = (val) => {
  if (!val) return '--';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export default function ManagedFoodOrdersList({
  orders = [],
  pagination,
  loading = false,
  error = '',
  selectedOrderId = '',
  onSelectOrder,
  onRetry,
  onPageChange,
}) {
  return (
    <section aria-labelledby="managed-orders-list-heading" className="card" style={{ background: 'var(--color-bg-secondary)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.9rem' }}>
        <h2 id="managed-orders-list-heading" style={{ fontSize: '1.1rem', fontWeight: 700, margin: 0 }}>
          Food Orders ({pagination?.total ?? orders.length})
        </h2>
        {pagination?.totalPages > 0 && (
          <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
            Page {pagination.page} of {pagination.totalPages}
          </span>
        )}
      </div>

      {error && (
        <div
          role="alert"
          style={{
            padding: '0.85rem',
            borderRadius: '8px',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            background: 'rgba(239, 68, 68, 0.08)',
            color: '#fca5a5',
            fontSize: '0.84rem',
            marginBottom: '0.85rem',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.75rem',
            flexWrap: 'wrap',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
            <AlertCircle size={15} aria-hidden="true" />
            <span>{error}</span>
          </span>
          {onRetry && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry} disabled={loading}>
              <RefreshCw size={13} aria-hidden="true" />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div role="status" style={{ padding: '2.25rem 0', textAlign: 'center', color: 'var(--color-text-secondary)', fontSize: '0.86rem' }}>
          Loading food orders...
        </div>
      ) : orders.length === 0 ? (
        <div
          style={{
            padding: '2.25rem 1rem',
            textAlign: 'center',
            color: 'var(--color-text-muted)',
            border: '1px dashed var(--color-border-light)',
            borderRadius: '10px',
            fontSize: '0.85rem',
          }}
        >
          No food orders match your current filters.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          {orders.map((order) => {
            const id = toIdString(order?._id);
            const isSelected = id === selectedOrderId;
            const statusMeta = getFoodOrderStatusMeta(order.status, order.cancellationSource);
            const bookingObj = order.bookingId && typeof order.bookingId === 'object' ? order.bookingId : null;
            const tripObj = order.tripId && typeof order.tripId === 'object' ? order.tripId : null;
            const partnerObj = order.partnerId && typeof order.partnerId === 'object' ? order.partnerId : null;
            const ownershipBadge = partnerObj ? formatOwnershipBadge(partnerObj) : null;
            const stopName = order.pickupStopSnapshot?.stopName || order.foodStopId?.stopName || 'Stop';
            const totalUnits = Array.isArray(order.items)
              ? order.items.reduce((sum, i) => sum + Number(i?.quantity || 0), 0)
              : 0;

            return (
              <div
                key={id}
                style={{
                  padding: '0.9rem 1rem',
                  borderRadius: '10px',
                  border: '1px solid',
                  borderColor: isSelected ? 'var(--color-accent-light)' : 'var(--color-border)',
                  background: isSelected ? 'rgba(20, 184, 166, 0.08)' : 'var(--color-bg-primary)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.45rem',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: '0.93rem' }}>
                      {order.orderCode || `Order ${id.slice(-8)}`}
                    </strong>
                    <span className={`badge ${statusMeta.badgeClass || 'badge-gray'}`}>
                      {statusMeta.label || order.status}
                    </span>
                    <span
                      className={`badge ${
                        order.paymentStatus === 'paid_at_pickup'
                          ? 'badge-emerald'
                          : order.paymentStatus === 'waived'
                            ? 'badge-gold'
                            : 'badge-gray'
                      }`}
                    >
                      {order.paymentStatus || 'unpaid'}
                    </span>
                    {order.cancellationSource && (
                      <span className="badge badge-red">{order.cancellationSource}</span>
                    )}
                  </div>

                  <strong style={{ fontSize: '0.96rem', color: 'var(--color-accent-light)' }}>
                    {formatINR(order.totalAmount)}
                  </strong>
                </div>

                <div style={{ fontSize: '0.79rem', color: 'var(--color-text-secondary)', display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
                  <span>PNR: <code>{bookingObj?.pnr || toIdString(order.bookingId) || '--'}</code></span>
                  <span>
                    Partner: <strong style={{ color: 'var(--color-text-primary)' }}>{partnerObj?.name || 'Partner'}</strong>
                  </span>
                  {ownershipBadge && (
                    <span className={`badge ${ownershipBadge.badgeClass}`} style={{ fontSize: '0.67rem' }}>
                      {ownershipBadge.label}
                    </span>
                  )}
                </div>

                <div style={{ fontSize: '0.77rem', color: 'var(--color-text-muted)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.7rem', alignItems: 'center' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                      <MapPin size={12} aria-hidden="true" />
                      {stopName}
                    </span>
                    <span>
                      {totalUnits} item{totalUnits === 1 ? '' : 's'}
                    </span>
                    {(tripObj?.departureDate || tripObj?.departureTime) && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                        <Calendar size={12} aria-hidden="true" />
                        {formatFoodTripDeparture(tripObj.departureDate, tripObj.departureTime)}
                      </span>
                    )}
                    {order.createdAt && <span>Placed {formatDateTimeShort(order.createdAt)}</span>}
                  </div>

                  <button
                    type="button"
                    className={`btn btn-sm ${isSelected ? 'btn-primary' : 'btn-secondary'}`}
                    aria-pressed={isSelected}
                    onClick={() => onSelectOrder?.(order)}
                  >
                    <Eye size={13} aria-hidden="true" />
                    <span>{isSelected ? 'Inspecting' : 'Inspect'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {pagination?.totalPages > 1 && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: '1rem',
            paddingTop: '0.85rem',
            borderTop: '1px solid var(--color-border)',
          }}
        >
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!pagination.hasPrevPage || loading}
            onClick={() => onPageChange?.(pagination.page - 1)}
          >
            <ChevronLeft size={14} aria-hidden="true" />
            <span>Previous</span>
          </button>
          <span style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>
            Page {pagination.page} / {pagination.totalPages}
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!pagination.hasNextPage || loading}
            onClick={() => onPageChange?.(pagination.page + 1)}
          >
            <span>Next</span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </section>
  );
}
