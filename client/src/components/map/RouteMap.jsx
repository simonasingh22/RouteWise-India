import { Component, useEffect, useMemo, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import markerIconUrl from 'leaflet/dist/images/marker-icon.png';
import markerIcon2xUrl from 'leaflet/dist/images/marker-icon-2x.png';
import markerShadowUrl from 'leaflet/dist/images/marker-shadow.png';
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Polyline,
  CircleMarker,
  useMap,
} from 'react-leaflet';
import { AlertCircle, Compass, Loader2 } from 'lucide-react';
import { buildMapMarkers, computeBoundsAndCenter } from '../../utils/mapGeometry';

const leafletMarkerIcon = L.icon({
  iconUrl: markerIconUrl,
  iconRetinaUrl: markerIcon2xUrl,
  shadowUrl: markerShadowUrl,
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

if (L.Icon?.Default) {
  L.Icon.Default.mergeOptions({
    iconUrl: markerIconUrl,
    iconRetinaUrl: markerIcon2xUrl,
    shadowUrl: markerShadowUrl,
  });
}

const ROLE_COLORS = {
  origin: '#22c55e',
  stop: '#f59e0b',
  destination: '#38bdf8',
};

const ROLE_LABELS = {
  origin: 'Origin',
  stop: 'Intermediate Stop',
  destination: 'Destination',
};

class MapErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          style={{
            padding: '1rem',
            borderRadius: 'var(--radius-md)',
            border: '1px solid rgba(239, 68, 68, 0.3)',
            background: 'rgba(239, 68, 68, 0.08)',
            color: '#fca5a5',
            fontSize: '0.85rem',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <AlertCircle size={16} />
          <span>Interactive map could not be rendered in this browser view.</span>
        </div>
      );
    }
    return this.props.children;
  }
}

function MapViewportController({ markers }) {
  const map = useMap();
  const viewport = useMemo(() => computeBoundsAndCenter(markers), [markers]);

  useEffect(() => {
    if (viewport.bounds) {
      map.fitBounds(viewport.bounds, { padding: [38, 38], maxZoom: 11 });
    } else {
      map.setView(viewport.center, viewport.zoom);
    }
  }, [map, viewport]);

  useEffect(() => {
    const container = map.getContainer();
    if (!container) return undefined;

    const refreshSize = () => {
      map.invalidateSize({ animate: false });
    };

    let resizeObserver;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        refreshSize();
      });
      resizeObserver.observe(container);
    }

    window.addEventListener('resize', refreshSize);
    const frameId = requestAnimationFrame(refreshSize);

    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener('resize', refreshSize);
      if (resizeObserver) resizeObserver.disconnect();
    };
  }, [map]);

  return null;
}

export default function RouteMap({
  origin = null,
  destination = null,
  stops = [],
  emptyFallback = null,
  note = '',
}) {
  const { markers, polylinePositions } = useMemo(
    () => buildMapMarkers({ origin, destination, stops }),
    [origin, destination, stops]
  );

  const initialViewport = useMemo(() => computeBoundsAndCenter(markers), [markers]);
  const [tileStatus, setTileStatus] = useState('loading'); // 'loading' | 'ready' | 'error'

  if (markers.length === 0) {
    return emptyFallback;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <MapErrorBoundary>
        <div className="route-map-shell">
          {tileStatus === 'loading' && (
            <div
              role="status"
              style={{
                position: 'absolute',
                top: '10px',
                right: '10px',
                zIndex: 10,
                padding: '5px 10px',
                borderRadius: 'var(--radius-full)',
                background: 'rgba(13, 17, 23, 0.85)',
                border: '1px solid var(--color-border-light)',
                color: 'var(--color-text-secondary)',
                fontSize: '0.75rem',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                pointerEvents: 'none',
              }}
            >
              <Loader2 size={13} className="spin" color="var(--color-accent-light)" />
              <span>Loading OpenStreetMap tiles…</span>
            </div>
          )}

          {tileStatus === 'error' && (
            <div
              role="alert"
              style={{
                position: 'absolute',
                bottom: '10px',
                left: '10px',
                right: '10px',
                zIndex: 10,
                padding: '8px 12px',
                borderRadius: 'var(--radius-md)',
                background: 'rgba(13, 17, 23, 0.92)',
                border: '1px solid rgba(239, 68, 68, 0.45)',
                color: '#fca5a5',
                fontSize: '0.78rem',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <AlertCircle size={15} />
              <span>
                OpenStreetMap tiles could not be loaded right now. Coordinates remain valid for plotted markers.
              </span>
            </div>
          )}

          <MapContainer
            center={initialViewport.center}
            zoom={initialViewport.zoom}
            scrollWheelZoom={false}
          >
            <TileLayer
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              eventHandlers={{
                load: () => setTileStatus('ready'),
                tileload: () => setTileStatus('ready'),
                tileerror: () => {
                  setTileStatus((prev) => (prev === 'ready' ? 'ready' : 'error'));
                },
              }}
            />

            <MapViewportController markers={markers} />

            {polylinePositions.length >= 2 && (
              <Polyline
                positions={polylinePositions}
                pathOptions={{
                  color: '#38bdf8',
                  weight: 3,
                  opacity: 0.85,
                  dashArray: '8 8',
                }}
              />
            )}

            {markers.map((marker) => (
              <CircleMarker
                key={`${marker.key}-halo`}
                center={[marker.lat, marker.lon]}
                radius={8}
                pathOptions={{
                  color: ROLE_COLORS[marker.role] || '#38bdf8',
                  fillColor: ROLE_COLORS[marker.role] || '#38bdf8',
                  fillOpacity: 0.35,
                  weight: 2,
                }}
              />
            ))}

            {markers.map((marker) => (
              <Marker
                key={marker.key}
                position={[marker.lat, marker.lon]}
                icon={leafletMarkerIcon}
              >
                <Popup>
                  <div style={{ minWidth: '150px', fontSize: '0.82rem', lineHeight: 1.4 }}>
                    <div
                      style={{
                        fontSize: '0.7rem',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        color: '#0369a1',
                        marginBottom: '2px',
                      }}
                    >
                      {ROLE_LABELS[marker.role] || 'Location'}
                    </div>
                    <div style={{ fontWeight: 700, color: '#0f172a' }}>{marker.label}</div>
                    {marker.subtitle && (
                      <div style={{ color: '#475569', fontSize: '0.76rem' }}>{marker.subtitle}</div>
                    )}
                    <div style={{ color: '#64748b', fontSize: '0.72rem', marginTop: '4px' }}>
                      {marker.lat.toFixed(4)}°, {marker.lon.toFixed(4)}°
                    </div>
                  </div>
                </Popup>
              </Marker>
            ))}
          </MapContainer>
        </div>
      </MapErrorBoundary>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          fontSize: '0.76rem',
          color: 'var(--color-text-muted)',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <Compass size={13} style={{ color: 'var(--color-accent-light)' }} />
          {polylinePositions.length >= 2
            ? 'Dashed line shows a straight-line geographic overview only — not actual road routing, distance, or live bus GPS.'
            : 'Marker shows the selected geographic place only — not a live bus location or guaranteed bus terminal.'}
        </span>
        {note && <span>{note}</span>}
      </div>
    </div>
  );
}
