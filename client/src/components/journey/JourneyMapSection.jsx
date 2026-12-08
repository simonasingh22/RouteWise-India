import { useMemo } from 'react';
import { Compass, MapPin } from 'lucide-react';
import LazyRouteMap from '../map/LazyRouteMap';
import { readStoredPhotonLocations } from '../../utils/mapGeometry';
import { selectVerifiedJourneyMapData } from '../../utils/journeyCompanionHelpers';

export default function JourneyMapSection({ route }) {
  const storedPhoton = useMemo(
    () => readStoredPhotonLocations(route?.sourceCity, route?.destinationCity),
    [route?.sourceCity, route?.destinationCity]
  );

  const mapData = useMemo(
    () =>
      selectVerifiedJourneyMapData({
        route,
        storedPhotonLocations: storedPhoton,
      }),
    [route, storedPhoton]
  );

  const emptyFallback = (
    <div
      style={{
        padding: '1.25rem 1rem',
        borderRadius: 'var(--radius-md)',
        background: 'var(--color-bg-primary)',
        border: '1px solid var(--color-border)',
        fontSize: '0.85rem',
        color: 'var(--color-text-secondary)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600, color: 'var(--color-text-primary)', marginBottom: '0.35rem' }}>
        <Compass size={16} color="var(--color-accent-light)" aria-hidden="true" />
        <span>Geographic Coordinates Unavailable</span>
      </div>
      <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--color-text-secondary)' }}>
        Verified map coordinates are not stored for this route or its intermediate stops. Use the Scheduled Route Timeline and your boarding/dropping point details for travel reference.
      </p>
    </div>
  );

  return (
    <section
      aria-labelledby="journey-map-heading"
      className="card"
      style={{ background: 'var(--color-bg-secondary)' }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.85rem' }}>
        <h2
          id="journey-map-heading"
          style={{ fontSize: '1.1rem', fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}
        >
          <MapPin size={17} color="var(--color-accent-light)" aria-hidden="true" />
          Route Geographic Preview
        </h2>
        {mapData.isCityPreviewOnly && (
          <span className="badge badge-gray">City-Level Preview</span>
        )}
      </div>

      {mapData.hasAnyCoordinates ? (
        <LazyRouteMap
          origin={mapData.origin}
          destination={mapData.destination}
          stops={mapData.stops}
          emptyFallback={emptyFallback}
          note={mapData.disclaimerNote}
        />
      ) : (
        emptyFallback
      )}
    </section>
  );
}
