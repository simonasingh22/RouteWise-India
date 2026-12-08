import {
  AlertCircle,
  Bus,
  Calendar,
  MapPin,
  Receipt,
  Store,
  Ticket,
  Utensils,
} from 'lucide-react';
import { formatOwnershipBadge } from '../../../utils/foodCatalogController';
import { getFoodOrderStatusMeta, toIdString } from '../../../utils/foodOrderHelpers';
import FoodOrderStatusTimeline from '../../food/FoodOrderStatusTimeline';
import ManagedFoodOrderActions from './ManagedFoodOrderActions';

const formatINR = (amount) => {
  const num = Number(amount);
  return Number.isFinite(num) ? `₹${num.toLocaleString('en-IN')}` : '₹0';
};

const formatDateTime = (val) => {
  if (!val) return '';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const formatDateOnly = (val) => {
  if (!val) return '';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

export default function ManagedFoodOrderDetails({
  user,
  order,
  isLocked = false,
  reconcileActive = false,
  uncertainInfo = null,
  onExecuteStatus,
  onExecutePayment,
  onExecuteWaiver,
}) {
  if (!order) {
    return (
      <section
        aria-label="Food order details"
        className="card"
        style={{
          background: 'var(--color-bg-secondary)',
          textAlign: 'center',
          padding: '3rem 1.5rem',
        }}
      >
        <Utensils size={32} color="var(--color-accent-light)" style={{ marginBottom: '0.75rem' }} aria-hidden="true" />
        <h2 style={{ fontSize: '1.15rem', fontWeight: 700, marginBottom: '0.35rem' }}>
          Select a Food Order to Inspect
        </h2>
        <p style={{ fontSize: '0.86rem', color: 'var(--color-text-secondary)', margin: 0 }}>
          Click any order from the list to inspect historical item snapshots, pickup details, parent booking/trip status, payment records, and lifecycle actions.
        </p>
      </section>
    );
  }

  const orderId = toIdString(order._id);
  const bookingObj = order.bookingId && typeof order.bookingId === 'object' ? order.bookingId : null;
  const tripObj = order.tripId && typeof order.tripId === 'object' ? order.tripId : null;
  const partnerObj = order.partnerId && typeof order.partnerId === 'object' ? order.partnerId : null;
  const stopSnapshot = order.pickupStopSnapshot || {};
  const fallbackStopObj = order.foodStopId && typeof order.foodStopId === 'object' ? order.foodStopId : null;
  const statusMeta = getFoodOrderStatusMeta(order.status, order.cancellationSource);
  const ownershipBadge = partnerObj ? formatOwnershipBadge(partnerObj) : { label: 'Partner Unpopulated', badgeClass: 'badge-gray' };

  const parentCancelled = Boolean(
    bookingObj?.bookingStatus === 'cancelled' ||
      bookingObj?.cancellation?.isCancelled ||
      tripObj?.status === 'cancelled'
  );
  const isTerminal = ['picked_up', 'rejected', 'cancelled'].includes(order.status);

  return (
    <section
      aria-labelledby="managed-order-details-heading"
      className="card"
      style={{
        background: 'var(--color-bg-secondary)',
        display: 'flex',
        flexDirection: 'column',
        gap: '1.25rem',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: '0.85rem',
          paddingBottom: '1rem',
          borderBottom: '1px solid var(--color-border)',
        }}
      >
        <div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem', marginBottom: '0.35rem' }}>
            <h2 id="managed-order-details-heading" style={{ fontSize: '1.2rem', fontWeight: 700, margin: 0 }}>
              {order.orderCode || `Order ${orderId.slice(-8)}`}
            </h2>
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
              Payment: {order.paymentStatus || 'unknown'}
            </span>
          </div>

          <div style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
            {order.createdAt && (
              <span>Placed: {formatDateTime(order.createdAt)}</span>
            )}
            {order.cutoffAt && (
              <span>Cutoff: {formatDateTime(order.cutoffAt)}</span>
            )}
            <span>Method: {order.paymentMethod || 'pay_at_pickup'}</span>
          </div>
        </div>

        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
            Authoritative Total
          </div>
          <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--color-accent-light)' }}>
            {formatINR(order.totalAmount)}
          </div>
        </div>
      </div>

      {/* Stale Active Order Under Cancelled Parent Alert */}
      {parentCancelled && !isTerminal && (
        <div
          role="alert"
          style={{
            padding: '0.85rem 1rem',
            borderRadius: '10px',
            border: '1px solid rgba(239, 68, 68, 0.45)',
            background: 'rgba(239, 68, 68, 0.1)',
            color: '#fca5a5',
            fontSize: '0.84rem',
            display: 'flex',
            gap: '0.55rem',
            alignItems: 'flex-start',
          }}
        >
          <AlertCircle size={16} style={{ marginTop: '0.1rem', flexShrink: 0 }} aria-hidden="true" />
          <span>
            <strong>Stale Active Order Warning:</strong> This food order is still <code>{order.status}</code> while its parent booking or trip is cancelled. Kitchen progression, payment collection, and waivers are blocked. Use Cancellation Reconciliation below to sync it cleanly.
          </span>
        </div>
      )}

      {/* Operational Actions */}
      <div
        style={{
          padding: '1rem',
          borderRadius: '10px',
          background: 'var(--color-bg-primary)',
          border: '1px solid var(--color-border)',
        }}
      >
        <h3 style={{ fontSize: '0.88rem', fontWeight: 700, marginTop: 0, marginBottom: '0.65rem' }}>
          Order Lifecycle &amp; Settlement Actions
        </h3>
        <ManagedFoodOrderActions
          user={user}
          order={order}
          isLocked={isLocked}
          reconcileActive={reconcileActive}
          uncertainInfo={uncertainInfo}
          onExecuteStatus={onExecuteStatus}
          onExecutePayment={onExecutePayment}
          onExecuteWaiver={onExecuteWaiver}
        />
      </div>

      {/* Parent Booking, Trip, Partner & Pickup Context */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: '0.85rem',
        }}
      >
        <div style={{ padding: '0.85rem', borderRadius: '10px', background: 'var(--color-bg-primary)', border: '1px solid var(--color-border)', fontSize: '0.82rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 700, marginBottom: '0.4rem' }}>
            <Ticket size={14} aria-hidden="true" />
            <span>Parent Booking</span>
          </div>
          <div>
            PNR: <code>{bookingObj?.pnr || toIdString(order.bookingId) || 'Unavailable'}</code>
          </div>
          <div style={{ color: 'var(--color-text-secondary)', marginTop: '0.2rem' }}>
            Booking Status: <strong>{bookingObj?.bookingStatus || 'Unpopulated'}</strong>
          </div>
          {bookingObj?.cancellation?.isCancelled && (
            <div style={{ color: '#fca5a5', marginTop: '0.2rem' }}>
              Cancelled: {bookingObj.cancellation.cancellationReason || 'Booking cancelled'}
            </div>
          )}
        </div>

        <div style={{ padding: '0.85rem', borderRadius: '10px', background: 'var(--color-bg-primary)', border: '1px solid var(--color-border)', fontSize: '0.82rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 700, marginBottom: '0.4rem' }}>
            <Bus size={14} aria-hidden="true" />
            <span>Parent Bus Trip</span>
          </div>
          <div>
            Trip ID: <code>{toIdString(order.tripId) || 'Unavailable'}</code>
          </div>
          <div style={{ color: 'var(--color-text-secondary)', marginTop: '0.2rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
            <Calendar size={12} aria-hidden="true" />
            <span>
              {tripObj?.departureDate ? formatDateOnly(tripObj.departureDate) : 'Date unavailable'}
              {tripObj?.departureTime ? ` · ${tripObj.departureTime}` : ''}
            </span>
          </div>
          <div style={{ color: 'var(--color-text-secondary)', marginTop: '0.2rem' }}>
            Trip Status: <strong>{tripObj?.status || 'Unpopulated'}</strong>
          </div>
        </div>

        <div style={{ padding: '0.85rem', borderRadius: '10px', background: 'var(--color-bg-primary)', border: '1px solid var(--color-border)', fontSize: '0.82rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 700, marginBottom: '0.4rem' }}>
            <Store size={14} aria-hidden="true" />
            <span>Partner &amp; Stop Snapshot</span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.4rem' }}>
            <strong>{partnerObj?.name || toIdString(order.partnerId) || 'Partner'}</strong>
            <span className={`badge ${ownershipBadge.badgeClass}`} style={{ fontSize: '0.68rem' }}>
              {ownershipBadge.label}
            </span>
          </div>
          <div style={{ color: 'var(--color-text-secondary)', marginTop: '0.25rem', display: 'flex', alignItems: 'flex-start', gap: '0.3rem' }}>
            <MapPin size={12} style={{ marginTop: '0.2rem', flexShrink: 0 }} aria-hidden="true" />
            <span>
              {stopSnapshot.stopName || fallbackStopObj?.stopName || 'Stop'}
              {stopSnapshot.city || fallbackStopObj?.city
                ? `, ${stopSnapshot.city || fallbackStopObj?.city}`
                : ''}
            </span>
          </div>
          {stopSnapshot.landmark && (
            <div style={{ color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
              Landmark: {stopSnapshot.landmark}
            </div>
          )}
          {stopSnapshot.pickupInstructions && (
            <div style={{ color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
              Pickup: {stopSnapshot.pickupInstructions}
            </div>
          )}
        </div>
      </div>

      {/* Itemized Historical Order Snapshot */}
      <div>
        <h3 style={{ fontSize: '0.92rem', fontWeight: 700, marginBottom: '0.55rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <Receipt size={15} aria-hidden="true" />
          <span>Historical Item Snapshots ({Array.isArray(order.items) ? order.items.length : 0})</span>
        </h3>
        <div style={{ overflowX: 'auto', border: '1px solid var(--color-border)', borderRadius: '10px' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.83rem', textAlign: 'left' }}>
            <thead>
              <tr style={{ background: 'var(--color-bg-primary)', borderBottom: '1px solid var(--color-border)' }}>
                <th style={{ padding: '0.6rem 0.85rem' }}>Item</th>
                <th style={{ padding: '0.6rem 0.85rem' }}>Unit Price</th>
                <th style={{ padding: '0.6rem 0.85rem' }}>Qty</th>
                <th style={{ padding: '0.6rem 0.85rem', textAlign: 'right' }}>Line Total</th>
              </tr>
            </thead>
            <tbody>
              {(Array.isArray(order.items) ? order.items : []).map((item, idx) => (
                <tr key={`${toIdString(item.menuItemId) || idx}-${idx}`} style={{ borderBottom: '1px solid var(--color-border)' }}>
                  <td style={{ padding: '0.6rem 0.85rem', fontWeight: 600 }}>{item.itemName}</td>
                  <td style={{ padding: '0.6rem 0.85rem' }}>{formatINR(item.unitPrice)}</td>
                  <td style={{ padding: '0.6rem 0.85rem' }}>×{item.quantity}</td>
                  <td style={{ padding: '0.6rem 0.85rem', textAlign: 'right', fontWeight: 600 }}>
                    {formatINR(item.lineTotal)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {order.specialInstructions && (
          <div style={{ marginTop: '0.55rem', fontSize: '0.82rem', color: 'var(--color-text-secondary)' }}>
            <strong>Passenger Instructions:</strong> {order.specialInstructions}
          </div>
        )}
      </div>

      {/* Settlement Audit & Cancellation Metadata (strictly factual, no invented actor names) */}
      {(order.paidAt || order.waivedAt || order.cancellationSource || order.cancellationReason) && (
        <div
          style={{
            padding: '0.85rem 1rem',
            borderRadius: '10px',
            background: 'var(--color-bg-primary)',
            border: '1px solid var(--color-border)',
            fontSize: '0.82rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.35rem',
          }}
        >
          {order.paidAt && (
            <div>
              <strong>Paid at Pickup:</strong> {formatDateTime(order.paidAt)}
              {order.paidBy ? ` · Recorded by Actor ID: ${toIdString(order.paidBy)}` : ''}
            </div>
          )}
          {order.waivedAt && (
            <div>
              <strong>Payment Waived:</strong> {formatDateTime(order.waivedAt)}
              {order.waivedBy ? ` · Waived by Actor ID: ${toIdString(order.waivedBy)}` : ''}
              {order.waivedReason ? ` · Reason: "${order.waivedReason}"` : ''}
            </div>
          )}
          {order.cancellationSource && (
            <div>
              <strong>Cancellation Source:</strong> <code>{order.cancellationSource}</code>
              {order.cancellationReason ? ` — ${order.cancellationReason}` : ''}
            </div>
          )}
        </div>
      )}

      {/* Status History Timeline */}
      <div style={{ paddingTop: '0.25rem' }}>
        <FoodOrderStatusTimeline order={order} />
      </div>
    </section>
  );
}
