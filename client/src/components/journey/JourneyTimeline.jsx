import { AlertCircle, AlertTriangle, Clock, Compass, Info, MapPin } from 'lucide-react';

export default function JourneyTimeline({
  timeline,
  journeyStatus,
  loadingTrip = false,
  tripError = '',
  tripVerified = true,
}) {
  if (!timeline) return null;

  const {
    entries,
    unmatchedPoints,
    segment,
    hasRouteStops,
    orderingAmbiguous,
    hasScheduleAnchors,
  } = timeline;

  return (
    <section
      aria-labelledby="journey-timeline-heading"
      className="card"
      style={{ background: 'var(--color-bg-secondary)' }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.65rem',
          marginBottom: '1rem',
        }}
      >
        <div>
          <h2
            id="journey-timeline-heading"
            style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}
          >
            <Compass size={18} color="var(--color-accent-light)" aria-hidden="true" />
            Scheduled Route Timeline (IST)
          </h2>
          <p style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', margin: '0.25rem 0 0' }}>
            {journeyStatus?.isCancelled
              ? 'Historical scheduled stops shown for reference only (journey is cancelled).'
              : journeyStatus?.key === 'trip_completed'
                ? 'Scheduled route sequence for this completed trip. Actual passenger arrival is not tracked.'
                : 'Scheduled anchors and route-offset estimates only — live bus GPS or stop-arrival tracking is not available.'}
          </p>
        </div>

        {segment?.status === 'verified' && (
          <span className="badge badge-emerald">
            Your Segment: Stop {segment.boardingOrder} → Stop {segment.droppingOrder} ({segment.stopCountInSegment} stops)
          </span>
        )}
      </div>

      {loadingTrip && !hasRouteStops && (
        <div
          role="status"
          style={{
            padding: '0.85rem 1rem',
            marginBottom: '1rem',
            borderRadius: 'var(--radius-md)',
            background: 'var(--color-bg-primary)',
            border: '1px solid var(--color-border)',
            fontSize: '0.84rem',
            color: 'var(--color-text-secondary)',
            display: 'flex',
            alignItems: 'center',
            gap: '0.6rem',
          }}
        >
          <span className="spinner" aria-hidden="true" />
          <span>Loading intermediate route stops...</span>
        </div>
      )}

      {tripError && !hasRouteStops && (
        <div
          role="status"
          style={{
            padding: '0.85rem 1rem',
            marginBottom: '1rem',
            borderRadius: 'var(--radius-md)',
            background: 'rgba(41, 128, 185, 0.1)',
            border: '1px solid rgba(41, 128, 185, 0.35)',
            color: '#93c5fd',
            fontSize: '0.83rem',
            display: 'flex',
            alignItems: 'flex-start',
            gap: '0.55rem',
          }}
        >
          <Info size={15} style={{ flexShrink: 0, marginTop: '0.15rem' }} aria-hidden="true" />
          <span>
            Intermediate route stops could not be loaded. Showing scheduled departure/arrival anchors and your boarding/dropping snapshots.
          </span>
        </div>
      )}

      {!tripVerified && hasRouteStops && (
        <div
          role="status"
          style={{
            padding: '0.75rem 0.9rem',
            marginBottom: '1rem',
            borderRadius: 'var(--radius-md)',
            background: 'rgba(201, 168, 76, 0.12)',
            border: '1px solid rgba(201, 168, 76, 0.35)',
            color: 'var(--color-accent-gold-light)',
            fontSize: '0.82rem',
          }}
        >
          {loadingTrip
            ? 'Trip schedule is being refreshed.'
            : tripError || 'Trip schedule has not been verified for the current refresh.'}{' '}
          Previously loaded stops and schedule estimates are shown as unverified reference; food pickup associations are withheld.
        </div>
      )}

      {orderingAmbiguous && (
        <div
          role="status"
          style={{
            padding: '0.75rem 0.9rem',
            marginBottom: '1rem',
            borderRadius: 'var(--radius-md)',
            background: 'rgba(201, 168, 76, 0.12)',
            border: '1px solid rgba(201, 168, 76, 0.35)',
            color: 'var(--color-accent-gold-light)',
            fontSize: '0.82rem',
            display: 'flex',
            alignItems: 'flex-start',
            gap: '0.5rem',
          }}
        >
          <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '0.15rem' }} aria-hidden="true" />
          <span>
            Route stop numbering contains missing or duplicate order values; passenger segment boundaries cannot be verified.
          </span>
        </div>
      )}

      {segment?.status === 'invalid_order' && (
        <div
          role="status"
          style={{
            padding: '0.75rem 0.9rem',
            marginBottom: '1rem',
            borderRadius: 'var(--radius-md)',
            background: 'rgba(201, 168, 76, 0.12)',
            border: '1px solid rgba(201, 168, 76, 0.35)',
            color: 'var(--color-accent-gold-light)',
            fontSize: '0.82rem',
            display: 'flex',
            alignItems: 'flex-start',
            gap: '0.5rem',
          }}
        >
          <AlertCircle size={15} style={{ flexShrink: 0, marginTop: '0.15rem' }} aria-hidden="true" />
          <span>{segment.reason}</span>
        </div>
      )}

      {!hasScheduleAnchors && (
        <div
          role="status"
          style={{
            padding: '0.75rem 0.9rem',
            marginBottom: '1rem',
            borderRadius: 'var(--radius-md)',
            background: 'rgba(201, 168, 76, 0.12)',
            border: '1px solid rgba(201, 168, 76, 0.35)',
            color: 'var(--color-accent-gold-light)',
            fontSize: '0.82rem',
          }}
        >
          Scheduled departure timestamps are invalid or missing; stop arrival estimates cannot be computed.
        </div>
      )}

      {entries.length > 0 ? (
        <ol
          aria-label="Scheduled journey timeline"
          style={{
            listStyle: 'none',
            margin: 0,
            padding: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: '0.7rem',
          }}
        >
          {entries.map((entry) => {
            const isAnchor = entry.type === 'route_departure' || entry.type === 'route_arrival';
            const isHighlighted = entry.isPassengerBoarding || entry.isPassengerDropping;

            return (
              <li
                key={entry.key}
                style={{
                  padding: '0.85rem 1rem',
                  borderRadius: 'var(--radius-md)',
                  background: isHighlighted
                    ? 'rgba(45, 106, 79, 0.16)'
                    : 'var(--color-bg-primary)',
                  border: '1px solid',
                  borderColor: entry.isPassengerBoarding
                    ? 'rgba(82, 183, 136, 0.55)'
                    : entry.isPassengerDropping
                      ? 'rgba(201, 168, 76, 0.5)'
                      : entry.inPassengerSegment
                        ? 'rgba(82, 183, 136, 0.25)'
                        : 'var(--color-border)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: '0.5rem',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.45rem' }}>
                      <span style={{ fontWeight: 700, fontSize: '0.94rem', color: 'var(--color-text-primary)' }}>
                        {!isAnchor && entry.order !== null ? `${entry.order}. ` : ''}
                        {entry.stopName}
                      </span>

                      {entry.isPassengerBoarding && (
                        <span className="badge badge-green">Your Boarding Stop</span>
                      )}
                      {entry.isPassengerDropping && (
                        <span className="badge badge-gold">Your Dropping Stop</span>
                      )}
                      {isAnchor && (
                        <span className="badge badge-gray">
                          {entry.type === 'route_departure' ? 'Scheduled Origin' : 'Scheduled Destination'}
                        </span>
                      )}
                      {entry.foodMarkers?.map((marker) => (
                        <span
                          key={marker.orderId}
                          className="badge badge-gold"
                          aria-label={`Food pickup stop${marker.orderCode ? ` for order ${marker.orderCode}` : ''}`}
                        >
                          Food Pickup
                          {marker.orderCode ? ` · ${marker.orderCode}` : ''}
                        </span>
                      ))}
                    </div>

                    <div style={{ fontSize: '0.79rem', color: 'var(--color-text-secondary)', marginTop: '0.2rem' }}>
                      {[
                        entry.city,
                        entry.landmark ? `Landmark: ${entry.landmark}` : '',
                        entry.distanceFromSourceKm !== null && entry.distanceFromSourceKm !== undefined
                          ? `${entry.distanceFromSourceKm} km from origin`
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    {isAnchor ? (
                      <div style={{ fontWeight: 700, fontSize: '0.86rem', color: 'var(--color-accent-light)' }}>
                        {entry.scheduledLabel}
                      </div>
                    ) : entry.estimateStatus === 'estimated' ? (
                      <div style={{ fontWeight: 600, fontSize: '0.85rem', color: 'var(--color-text-primary)' }}>
                        Est. {entry.estimatedLabel}
                      </div>
                    ) : (
                      <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                        Estimate unavailable
                      </div>
                    )}
                    <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                      {entry.estimateNote}
                    </div>
                  </div>
                </div>

                {/* Authoritative Passenger Clock Time vs Route Estimate */}
                {isHighlighted && entry.passengerTimeNote && (
                  <div
                    style={{
                      marginTop: '0.55rem',
                      paddingTop: '0.5rem',
                      borderTop: '1px dashed var(--color-border)',
                      fontSize: '0.79rem',
                      color: 'var(--color-text-secondary)',
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: '0.45rem',
                    }}
                  >
                    <Clock size={13} aria-hidden="true" />
                    <span>
                      Booking scheduled clock time: <strong style={{ color: 'var(--color-text-primary)' }}>{entry.passengerTimeNote}</strong>
                    </span>
                    {entry.clockTimeDiscrepancy && (
                      <span style={{ color: 'var(--color-accent-gold-light)' }}>
                        (Differs from route-offset estimate; rely on your booking point time.)
                      </span>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        <p style={{ fontSize: '0.88rem', color: 'var(--color-text-secondary)', margin: 0 }}>
          No route stop sequence is available for this journey.
        </p>
      )}

      {!hasRouteStops && !loadingTrip && !tripError && (
        <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', marginTop: '0.75rem', marginBottom: 0 }}>
          No intermediate stops were listed on this route record.
        </p>
      )}

      {/* Unmatched or Ambiguous Boarding/Dropping Points Preserved Separately */}
      {unmatchedPoints.length > 0 && (
        <div
          style={{
            marginTop: '1rem',
            padding: '0.9rem 1rem',
            borderRadius: 'var(--radius-md)',
            background: 'var(--color-bg-primary)',
            border: '1px solid rgba(201, 168, 76, 0.35)',
          }}
        >
          <h3
            style={{
              fontSize: '0.9rem',
              fontWeight: 700,
              margin: '0 0 0.55rem',
              color: 'var(--color-accent-gold-light)',
              display: 'flex',
              alignItems: 'center',
              gap: '0.45rem',
            }}
          >
            <MapPin size={15} aria-hidden="true" />
            Passenger Points Not Positioned in Route Sequence
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
            {unmatchedPoints.map((pt) => (
              <div key={pt.key} style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)' }}>
                <strong style={{ color: 'var(--color-text-primary)' }}>
                  {pt.type === 'passenger_boarding' ? 'Boarding Point' : 'Dropping Point'}:
                </strong>{' '}
                {pt.pointName} · {pt.timeNote}
                {pt.landmark ? ` · Landmark: ${pt.landmark}` : ''}
                <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                  {pt.matchStatus === 'ambiguous' ? 'Ambiguous route match: ' : ''}
                  {pt.reason}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
