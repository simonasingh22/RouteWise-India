import { Store, Phone, Clock, AlertCircle, CheckCircle2 } from 'lucide-react';
import { getPartnerOrderability, toIdString } from '../../utils/foodOrderHelpers';
import { formatLocalDateLabel } from '../../utils/localDate';

const formatCutoffLabel = (isoValue) => {
  if (!isoValue) return 'Unavailable';
  const d = new Date(isoValue);
  if (Number.isNaN(d.getTime())) return 'Unavailable';
  const datePart = formatLocalDateLabel(d.toISOString().slice(0, 10), 'en-IN', {
    day: 'numeric',
    month: 'short',
  });
  const timePart = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  return `${datePart} · ${timePart}`.trim();
};

export default function FoodPartnerCard({
  partner,
  isSelected = false,
  onSelect,
  nowMs,
}) {
  if (!partner) return null;

  const partnerId = toIdString(partner._id);
  const orderability = getPartnerOrderability(partner, nowMs);
  const itemCount = Array.isArray(partner.menuItems) ? partner.menuItems.length : 0;
  const openHours =
    partner.operatingHours?.openTime && partner.operatingHours?.closeTime
      ? `${partner.operatingHours.openTime} – ${partner.operatingHours.closeTime}`
      : 'Hours not specified';

  return (
    <button
      type="button"
      disabled={!orderability.selectable}
      aria-pressed={isSelected}
      onClick={(event) => onSelect?.(partnerId, event.currentTarget)}
      style={{
        width: '100%',
        textAlign: 'left',
        background: isSelected ? 'rgba(45, 106, 79, 0.22)' : 'var(--color-bg-secondary)',
        border: '1px solid',
        borderColor: isSelected
          ? 'var(--color-accent-light)'
          : orderability.selectable
            ? 'var(--color-border)'
            : 'rgba(192, 57, 43, 0.35)',
        borderRadius: '12px',
        padding: '0.95rem 1.1rem',
        color: 'var(--color-text-primary)',
        cursor: orderability.selectable ? 'pointer' : 'not-allowed',
        opacity: orderability.selectable ? 1 : 0.72,
        transition: 'border-color var(--transition-fast), background var(--transition-fast)',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.5rem',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', fontWeight: 700 }}>
          <Store size={15} color="var(--color-accent-light)" aria-hidden="true" />
          <span>{partner.name}</span>
          <span style={{ fontSize: '0.78rem', fontWeight: 500, color: 'var(--color-text-secondary)' }}>
            ({itemCount} {itemCount === 1 ? 'item' : 'items'})
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
          {isSelected && (
            <span className="badge badge-green">
              <CheckCircle2 size={12} aria-hidden="true" />
              Selected
            </span>
          )}
          <span className={orderability.selectable ? 'badge badge-green' : 'badge badge-red'}>
            {orderability.selectable ? 'Ordering Open' : 'Unavailable'}
          </span>
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0.85rem',
          marginTop: '0.55rem',
          fontSize: '0.8rem',
          color: 'var(--color-text-secondary)',
        }}
      >
        <span>Hours: {openHours}</span>
        {Number.isFinite(Number(partner.prepLeadMinutes)) && (
          <span>Prep lead: {partner.prepLeadMinutes} mins</span>
        )}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
          <Clock size={12} color="var(--color-accent-gold)" aria-hidden="true" />
          Cutoff: <strong style={{ color: 'var(--color-text-primary)' }}>{formatCutoffLabel(partner.cutoffAt)}</strong>
        </span>
        {partner.contactPhone && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
            <Phone size={12} aria-hidden="true" />
            {partner.contactPhone}
          </span>
        )}
      </div>

      {!orderability.selectable && (
        <p
          style={{
            margin: '0.45rem 0 0',
            fontSize: '0.78rem',
            color: '#f87171',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.3rem',
          }}
        >
          <AlertCircle size={13} aria-hidden="true" />
          <span>{orderability.reason}</span>
        </p>
      )}
    </button>
  );
}
