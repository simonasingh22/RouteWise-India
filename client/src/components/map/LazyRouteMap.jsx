import { lazy, Suspense, useMemo } from 'react';
import { Loader2 } from 'lucide-react';
import { buildMapMarkers } from '../../utils/mapGeometry';

const RouteMap = lazy(() => import('./RouteMap'));

function MapChunkFallback() {
  return (
    <div
      className="route-map-shell"
      role="status"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '8px',
        color: 'var(--color-text-secondary)',
        fontSize: '0.85rem',
      }}
    >
      <Loader2 size={16} className="spin" color="var(--color-accent-light)" />
      <span>Loading interactive map…</span>
    </div>
  );
}

export default function LazyRouteMap({
  origin = null,
  destination = null,
  stops = [],
  emptyFallback = null,
  note = '',
}) {
  const { markers } = useMemo(
    () => buildMapMarkers({ origin, destination, stops }),
    [origin, destination, stops]
  );

  if (markers.length === 0) {
    return emptyFallback;
  }

  return (
    <Suspense fallback={<MapChunkFallback />}>
      <RouteMap
        origin={origin}
        destination={destination}
        stops={stops}
        emptyFallback={emptyFallback}
        note={note}
      />
    </Suspense>
  );
}
