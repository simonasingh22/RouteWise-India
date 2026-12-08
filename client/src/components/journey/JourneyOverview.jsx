import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Bus,
  Calendar,
  CheckCircle2,
  Clock,
  Info,
  MapPin,
  RefreshCw,
  Shield,
  Ticket,
} from 'lucide-react';
import {
  formatBoardingDroppingPointSummary,
  formatIndianDateLabel,
  formatIndianDateTimeLabel,
  getSafeRefundPresentation,
} from '../../utils/journeyCompanionHelpers';

const formatCurrencyINR = (amount) => {
  const num = Number(amount);
  return Number.isFinite(num) ? `₹${num.toLocaleString('en-IN')}` : 'Unavailable';
};

const renderStatusIcon = (statusKey) => {
  if (statusKey === 'booking_cancelled' || statusKey === 'trip_cancelled' || statusKey === 'booking_failed') {
    return <AlertTriangle size={13} aria-hidden="true" />;
  }
  if (statusKey === 'trip_completed' || statusKey === 'upcoming' || statusKey === 'trip_in_transit') {
    return <CheckCircle2 size={13} aria-hidden="true" />;
  }
  if (statusKey === 'boarding_approaching' || statusKey === 'scheduled_departure_passed' || statusKey === 'payment_pending') {
    return <Clock size={13} aria-hidden="true" />;
  }
  return <AlertCircle size={13} aria-hidden="true" />;
};

export default function JourneyOverview({
  booking,
  trip,
  route,
  bus,
  operator,
  journeyStatus,
  ownership,
  refreshing = false,
  refreshWarning = '',
  tripWarning = '',
  verifiedAtMs = null,
  onRefresh,
  onRetryTrip,
}) {
  if (!booking) return null;

  const boarding = formatBoardingDroppingPointSummary(booking.boardingPoint);
  const dropping = formatBoardingDroppingPointSummary(booking.droppingPoint);
  const refundInfo = getSafeRefundPresentation(booking);

  const sourceCity = route?.sourceCity || 'Origin unavailable';
  const destinationCity = route?.destinationCity || 'Destination unavailable';

  const depDateLabel = formatIndianDateLabel(trip?.departureDate);
  const arrDateLabel = formatIndianDateLabel(trip?.arrivalDate);
  const depClock = typeof trip?.departureTime === 'string' ? trip.departureTime.trim() : '';
  const arrClock = typeof trip?.arrivalTime === 'string' ? trip.arrivalTime.trim() : '';

  const seatNumbers = Array.isArray(booking.passengers)
    ? booking.passengers.map((p) => p?.seatNumber).filter(Boolean).join(', ')
    : '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* Refresh / Verification Banners */}
      {refreshWarning && (
        <div
          role="alert"
          style={{
            padding: '0.85rem 1rem',
            borderRadius: 'var(--radius-md)',
            background: 'rgba(201, 168, 76, 0.14)',
            border: '1px solid rgba(201, 168, 76, 0.4)',
            color: 'var(--color-accent-gold-light)',
            fontSize: '0.86rem',
            display: 'flex',
            alignItems: 'flex-start',
            gap: '0.6rem',
          }}
        >
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '0.15rem' }} aria-hidden="true" />
          <span>{refreshWarning}</span>
        </div>
      )}

      {tripWarning && (
        <div
          role="status"
          style={{
            padding: '0.85rem 1rem',
            borderRadius: 'var(--radius-md)',
            background: 'rgba(41, 128, 185, 0.12)',
            border: '1px solid rgba(41, 128, 185, 0.35)',
            color: '#93c5fd',
            fontSize: '0.85rem',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.75rem',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
            <Info size={16} style={{ flexShrink: 0 }} aria-hidden="true" />
            <span>{tripWarning}</span>
          </span>
          {typeof onRetryTrip === 'function' && (
            <button type="button" onClick={onRetryTrip} className="btn btn-secondary btn-sm">
              <RefreshCw size={13} aria-hidden="true" />
              Retry Schedule Fetch
            </button>
          )}
        </div>
      )}

      {/* Header & Top Navigation Actions */}
      <section
        aria-labelledby="journey-overview-heading"
        className="card"
        style={{ background: 'var(--color-bg-secondary)' }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '1rem',
            marginBottom: '1rem',
          }}
        >
          <div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem', marginBottom: '0.4rem' }}>
              <span className={`badge ${journeyStatus.badgeClass}`}>
                {renderStatusIcon(journeyStatus.key)}
                {journeyStatus.label}
              </span>
              {ownership?.isPrivilegedViewer && (
                <span className="badge badge-gray">
                  <Shield size={12} aria-hidden="true" />
                  {ownership.label}
                </span>
              )}
            </div>

            <h1 id="journey-overview-heading" style={{ fontSize: '1.65rem', fontWeight: 700, margin: 0 }}>
              {sourceCity} → {destinationCity}
            </h1>
            <p style={{ fontSize: '0.88rem', color: 'var(--color-text-secondary)', marginTop: '0.35rem', marginBottom: 0 }}>
              {journeyStatus.description}
            </p>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem' }}>
            <Link to="/my-bookings" className="btn btn-secondary btn-sm">
              <ArrowLeft size={14} aria-hidden="true" />
              My Bookings
            </Link>
            <Link to={`/booking/confirmation/${booking._id}`} className="btn btn-secondary btn-sm">
              <Ticket size={14} aria-hidden="true" />
              View Ticket
            </Link>
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="btn btn-primary btn-sm"
            >
              <RefreshCw size={14} className={refreshing ? 'spin' : ''} aria-hidden="true" />
              <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* Schedule-Based Countdown (only on active upcoming / boarding states) */}
        {journeyStatus.countdownLabel && (
          <div
            style={{
              padding: '0.85rem 1rem',
              borderRadius: 'var(--radius-md)',
              background: 'rgba(45, 106, 79, 0.16)',
              border: '1px solid rgba(82, 183, 136, 0.35)',
              marginBottom: '1rem',
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.5rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
              <Clock size={16} color="var(--color-accent-light)" aria-hidden="true" />
              <span style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--color-text-primary)' }}>
                Time until scheduled route departure: {journeyStatus.countdownLabel}
              </span>
            </div>
            <span style={{ fontSize: '0.76rem', color: 'var(--color-text-secondary)' }}>
              Schedule-based origin departure (IST); verify your own boarding stop time below.
            </span>
          </div>
        )}

        {journeyStatus.scheduledWindowElapsedNotice && (
          <div
            role="status"
            style={{
              padding: '0.8rem 1rem',
              borderRadius: 'var(--radius-md)',
              background: 'rgba(201, 168, 76, 0.14)',
              border: '1px solid rgba(201, 168, 76, 0.38)',
              color: 'var(--color-accent-gold-light)',
              fontSize: '0.84rem',
              marginBottom: '1rem',
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.55rem',
            }}
          >
            <Info size={15} style={{ flexShrink: 0, marginTop: '0.15rem' }} aria-hidden="true" />
            <span>{journeyStatus.scheduledWindowElapsedNotice}</span>
          </div>
        )}

        {/* Primary Summary Grid */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
            gap: '0.9rem',
            padding: '1rem',
            borderRadius: 'var(--radius-md)',
            background: 'var(--color-bg-primary)',
            border: '1px solid var(--color-border)',
          }}
        >
          <div>
            <span style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
              PNR Reference
            </span>
            <div style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: '1.05rem', color: 'var(--color-accent-light)' }}>
              {booking.pnr || 'Unavailable'}
            </div>
          </div>

          <div>
            <span style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
              Bus &amp; Operator
            </span>
            <div style={{ fontWeight: 600, fontSize: '0.92rem' }}>
              {operator?.name || 'Operator unavailable'}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)' }}>
              {[bus?.name, bus?.busType, bus?.busNumber].filter(Boolean).join(' · ') || 'Bus details unavailable'}
            </div>
          </div>

          <div>
            <span style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
              Reserved Seats
            </span>
            <div style={{ fontWeight: 600, fontSize: '0.92rem' }}>
              {seatNumbers || 'Unavailable'}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)' }}>
              {Number.isFinite(Number(booking.totalSeats))
                ? `${booking.totalSeats} ${booking.totalSeats === 1 ? 'Passenger' : 'Passengers'}`
                : 'Seat count unavailable'}
            </div>
          </div>

          <div>
            <span style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
              Booking Payment Status
            </span>
            <div style={{ fontWeight: 600, fontSize: '0.92rem', textTransform: 'uppercase' }}>
              {booking.paymentStatus || 'Unknown'}
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)' }}>
              Booking status: {booking.bookingStatus || 'unknown'}
            </div>
          </div>
        </div>
      </section>

      {/* Scheduled Timings */}
      <section
        aria-labelledby="journey-schedule-heading"
        className="card"
        style={{ background: 'var(--color-bg-secondary)' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.85rem' }}>
          <h2 id="journey-schedule-heading" style={{ fontSize: '1.1rem', fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Calendar size={17} color="var(--color-accent-light)" aria-hidden="true" />
            Scheduled Route Timings (IST)
          </h2>
          {journeyStatus.duration?.valid && (
            <span className="badge badge-gray">
              Scheduled duration: {journeyStatus.duration.formatted}
            </span>
          )}
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
            gap: '1rem',
          }}
        >
          <div
            style={{
              padding: '0.9rem 1rem',
              borderRadius: 'var(--radius-md)',
              background: 'var(--color-bg-primary)',
              border: '1px solid var(--color-border)',
            }}
          >
            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
              Scheduled Departure ({sourceCity})
            </div>
            <div style={{ fontWeight: 700, fontSize: '1rem', marginTop: '0.2rem' }}>
              {depDateLabel || 'Date unavailable'} {depClock ? `· ${depClock} IST` : ''}
            </div>
            {trip?.tripCode && (
              <div style={{ fontSize: '0.76rem', color: 'var(--color-text-secondary)', marginTop: '0.25rem' }}>
                Trip Code: {trip.tripCode}
              </div>
            )}
          </div>

          <div
            style={{
              padding: '0.9rem 1rem',
              borderRadius: 'var(--radius-md)',
              background: 'var(--color-bg-primary)',
              border: '1px solid var(--color-border)',
            }}
          >
            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
              Scheduled Arrival ({destinationCity})
            </div>
            <div style={{ fontWeight: 700, fontSize: '1rem', marginTop: '0.2rem' }}>
              {arrDateLabel || 'Date unavailable'} {arrClock ? `· ${arrClock} IST` : ''}
            </div>
            <div style={{ fontSize: '0.76rem', color: 'var(--color-text-secondary)', marginTop: '0.25rem' }}>
              Schedule-based estimate only; live GPS arrival is not tracked.
            </div>
          </div>
        </div>
      </section>

      {/* Boarding & Dropping Point Snapshots */}
      <section
        aria-labelledby="journey-points-heading"
        className="card"
        style={{ background: 'var(--color-bg-secondary)' }}
      >
        <h2 id="journey-points-heading" style={{ fontSize: '1.1rem', fontWeight: 700, margin: '0 0 0.85rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <MapPin size={17} color="var(--color-accent-light)" aria-hidden="true" />
          Your Boarding &amp; Dropping Points
        </h2>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
            gap: '1rem',
          }}
        >
          <div
            style={{
              padding: '0.95rem 1rem',
              borderRadius: 'var(--radius-md)',
              background: 'var(--color-bg-primary)',
              border: '1px solid var(--color-border)',
            }}
          >
            <div style={{ fontSize: '0.75rem', color: 'var(--color-accent-light)', textTransform: 'uppercase', fontWeight: 600 }}>
              Boarding Point
            </div>
            <div style={{ fontWeight: 700, fontSize: '0.98rem', marginTop: '0.2rem' }}>
              {boarding.pointName}
            </div>
            {boarding.landmark && (
              <div style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', marginTop: '0.2rem' }}>
                Landmark: {boarding.landmark}
              </div>
            )}
            <div style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', marginTop: '0.25rem' }}>
              {boarding.timeNote}
            </div>
          </div>

          <div
            style={{
              padding: '0.95rem 1rem',
              borderRadius: 'var(--radius-md)',
              background: 'var(--color-bg-primary)',
              border: '1px solid var(--color-border)',
            }}
          >
            <div style={{ fontSize: '0.75rem', color: 'var(--color-accent-gold)', textTransform: 'uppercase', fontWeight: 600 }}>
              Dropping Point
            </div>
            <div style={{ fontWeight: 700, fontSize: '0.98rem', marginTop: '0.2rem' }}>
              {dropping.pointName}
            </div>
            {dropping.landmark && (
              <div style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', marginTop: '0.2rem' }}>
                Landmark: {dropping.landmark}
              </div>
            )}
            <div style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', marginTop: '0.25rem' }}>
              {dropping.timeNote}
            </div>
          </div>
        </div>
      </section>

      {/* Cancellation, Refund & Reconciliation Awareness */}
      {(refundInfo.isCancelled || refundInfo.reconciliationLabel) && (
        <section
          aria-labelledby="journey-cancellation-heading"
          className="card"
          style={{
            background: 'rgba(192, 57, 43, 0.1)',
            borderColor: 'rgba(231, 76, 60, 0.35)',
          }}
        >
          <h2
            id="journey-cancellation-heading"
            style={{ fontSize: '1.05rem', fontWeight: 700, margin: '0 0 0.75rem', color: '#fca5a5', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
          >
            <AlertTriangle size={17} aria-hidden="true" />
            Cancellation &amp; Refund Summary
          </h2>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
              gap: '0.85rem',
              fontSize: '0.86rem',
            }}
          >
            <div>
              <span style={{ color: 'var(--color-text-muted)', fontSize: '0.74rem' }}>Refund Status</span>
              <div style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>{refundInfo.refundLabel}</div>
            </div>
            <div>
              <span style={{ color: 'var(--color-text-muted)', fontSize: '0.74rem' }}>Refund Amount</span>
              <div style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>
                {formatCurrencyINR(refundInfo.refundAmount)}
              </div>
            </div>
            <div>
              <span style={{ color: 'var(--color-text-muted)', fontSize: '0.74rem' }}>Cancellation Fee</span>
              <div style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>
                {formatCurrencyINR(refundInfo.cancellationCharge)}
              </div>
            </div>
            {refundInfo.reconciliationLabel && (
              <div>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '0.74rem' }}>Reconciliation</span>
                <div style={{ fontWeight: 600, color: 'var(--color-accent-gold-light)' }}>
                  {refundInfo.reconciliationLabel}
                </div>
              </div>
            )}
          </div>

          {refundInfo.reason && (
            <p style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', marginTop: '0.75rem', marginBottom: 0 }}>
              Reason: {refundInfo.reason}
            </p>
          )}
        </section>
      )}

      {/* Last Verified Timestamp Footer */}
      {verifiedAtMs && (
        <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <Bus size={13} aria-hidden="true" />
          <span>Last verified from server: {formatIndianDateTimeLabel(verifiedAtMs)}</span>
        </div>
      )}
    </div>
  );
}
