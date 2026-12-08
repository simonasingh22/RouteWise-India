import { MapPin, Clock, AlertCircle, CheckCircle2 } from 'lucide-react';
import { getStopOrderability, toIdString } from '../../utils/foodOrderHelpers';
import { formatLocalDateLabel } from '../../utils/localDate';

const formatStopTimestamp = (isoValue) => {
  if (!isoValue) return 'Time unavailable';
  const d = new Date(isoValue);
  if (Number.isNaN(d.getTime())) return 'Time unavailable';
  const datePart = formatLocalDateLabel(d.toISOString().slice(0, 10), 'en-IN', {
    day: 'numeric',
    month: 'short',
  });
  const timePart = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  return `${datePart} · ${timePart}`.trim();
};

export default function FoodStopSelector({
  stops = [],
  selectedStopId = '',
  onSelectStop,
  nowMs,
}) {
  if (!Array.isArray(stops) || stops.length === 0) {
    return (
      <p style={{ fontSize: '0.9rem', color: 'var(--color-text-secondary)' }}>
        No active food pickup stops are available for this trip.
      </p>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
      {stops.map((stop) => {
        const stopId = toIdString(stop._id);
        const isSelected = toIdString(selectedStopId) === stopId;
        const orderability = getStopOrderability(stop, nowMs);

        return (
          <button
            key={stopId}
            type="button"
            disabled={!orderability.selectable}
            aria-pressed={isSelected}
            onClick={(event) => onSelectStop?.(stopId, event.currentTarget)}
            style={{
              width: '100%',
              textAlign: 'left',
              background: isSelected
                ? 'rgba(45, 106, 79, 0.22)'
                : 'var(--color-bg-secondary)',
              border: '1px solid',
              borderColor: isSelected
                ? 'var(--color-accent-light)'
                : orderability.selectable
                  ? 'var(--color-border)'
                  : 'rgba(192, 57, 43, 0.35)',
              borderRadius: '12px',
              padding: '1rem 1.15rem',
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
                alignItems: 'flex-start',
                gap: '0.6rem',
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', fontWeight: 700, fontSize: '0.95rem' }}>
                  <MapPin size={15} color="var(--color-accent-light)" aria-hidden="true" />
                  <span>
                    Stop {stop.stopOrder}: {stop.stopName}
                  </span>
                  {stop.city && (
                    <span style={{ color: 'var(--color-text-secondary)', fontWeight: 500 }}>
                      ({stop.city})
                    </span>
                  )}
                </div>

                {stop.landmark && (
                  <p style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', margin: '0.25rem 0 0' }}>
                    Landmark: {stop.landmark}
                  </p>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                {isSelected && (
                  <span className="badge badge-green">
                    <CheckCircle2 size={12} aria-hidden="true" />
                    Selected
                  </span>
                )}
                <span className={orderability.selectable ? 'badge badge-gray' : 'badge badge-red'}>
                  {orderability.selectable
                    ? `${orderability.openPartners} open ${orderability.openPartners === 1 ? 'partner' : 'partners'}`
                    : 'Unavailable'}
                </span>
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '0.75rem',
                marginTop: '0.6rem',
                fontSize: '0.8rem',
                color: 'var(--color-text-secondary)',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                <Clock size={13} color="var(--color-accent-gold)" aria-hidden="true" />
                Scheduled Est. Arrival: <strong style={{ color: 'var(--color-text-primary)' }}>{formatStopTimestamp(stop.estimatedArrivalAt)}</strong>
              </span>
              <span>
                Total partners: {orderability.totalPartners}
              </span>
            </div>

            <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', margin: '0.3rem 0 0' }}>
              {stop.arrivalEstimateNote ||
                'Schedule-based estimate only (not live GPS tracking); actual arrival may vary with road conditions.'}
            </p>

            {stop.pickupInstructions && (
              <p style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)', margin: '0.35rem 0 0' }}>
                Pickup: {stop.pickupInstructions}
              </p>
            )}

            {!orderability.selectable && orderability.reason && (
              <p
                style={{
                  fontSize: '0.78rem',
                  color: '#f87171',
                  margin: '0.4rem 0 0',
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
      })}
    </div>
  );
}
