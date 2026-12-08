import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRightLeft, Calendar, Search, Users } from 'lucide-react';
import api from '../../services/api';
import LocationAutocomplete from './LocationAutocomplete';

const SEARCH_LOCATIONS_STORAGE_KEY = 'bb_search_locations';

const getTodayDateString = () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const readStoredSearchLocations = () => {
  try {
    const raw = sessionStorage.getItem(SEARCH_LOCATIONS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
};

export default function SearchWidget({
  initialSource = '',
  initialDestination = '',
  initialDate = '',
  initialPassengers = 1,
  compact = false,
}) {
  const navigate = useNavigate();
  const [cities, setCities] = useState([]);
  const [suggestedRoutes, setSuggestedRoutes] = useState([]);
  const [sourceCity, setSourceCity] = useState(initialSource);
  const [destinationCity, setDestinationCity] = useState(initialDestination);
  const [departureDate, setDepartureDate] = useState(initialDate || getTodayDateString());
  const [passengers, setPassengers] = useState(() => {
    const parsed = Number.parseInt(initialPassengers, 10);
    return Number.isFinite(parsed) && parsed >= 1 && parsed <= 6 ? parsed : 1;
  });
  const [selectedSourceLocation, setSelectedSourceLocation] = useState(() => {
    const stored = readStoredSearchLocations();
    const loc = stored?.source;
    if (
      loc &&
      initialSource &&
      (loc.city || loc.name || '').trim().toLowerCase() === initialSource.trim().toLowerCase()
    ) {
      return loc;
    }
    return null;
  });
  const [selectedDestinationLocation, setSelectedDestinationLocation] = useState(() => {
    const stored = readStoredSearchLocations();
    const loc = stored?.destination;
    if (
      loc &&
      initialDestination &&
      (loc.city || loc.name || '').trim().toLowerCase() === initialDestination.trim().toLowerCase()
    ) {
      return loc;
    }
    return null;
  });
  const [error, setError] = useState('');
  const [citiesUnavailable, setCitiesUnavailable] = useState(false);

  useEffect(() => {
    let active = true;

    const loadReferenceData = async () => {
      try {
        const [citiesRes, routesRes] = await Promise.all([
          api.get('/routes/cities'),
          api.get('/routes?limit=3&isActive=true'),
        ]);
        if (!active) return;
        setCities(citiesRes.data?.cities || []);
        setSuggestedRoutes(routesRes.data?.routes || []);
        setCitiesUnavailable(false);
      } catch {
        if (!active) return;
        setCitiesUnavailable(true);
      }
    };

    loadReferenceData();
    return () => {
      active = false;
    };
  }, []);

  const handleSwap = () => {
    setSourceCity(destinationCity);
    setDestinationCity(sourceCity);
    setSelectedSourceLocation(selectedDestinationLocation);
    setSelectedDestinationLocation(selectedSourceLocation);
    setError('');
  };

  const handleSearch = (e) => {
    e.preventDefault();
    const trimmedSource = sourceCity.trim();
    const trimmedDestination = destinationCity.trim();

    if (!trimmedSource && !trimmedDestination) {
      setError('Please enter at least a departure city or destination.');
      return;
    }

    const isSameText =
      trimmedSource &&
      trimmedDestination &&
      trimmedSource.toLowerCase() === trimmedDestination.toLowerCase();
    const isSameOsmPlace =
      selectedSourceLocation?.osmId &&
      selectedDestinationLocation?.osmId &&
      selectedSourceLocation.osmId === selectedDestinationLocation.osmId;

    if (isSameText || isSameOsmPlace) {
      setError('Origin and destination cannot be the same location.');
      return;
    }

    try {
      sessionStorage.setItem(
        SEARCH_LOCATIONS_STORAGE_KEY,
        JSON.stringify({
          source: selectedSourceLocation || null,
          destination: selectedDestinationLocation || null,
        })
      );
    } catch {
      // Ignore storage quota / private mode failures
    }

    setError('');
    const query = new URLSearchParams();
    if (trimmedSource) query.set('sourceCity', trimmedSource);
    if (trimmedDestination) query.set('destinationCity', trimmedDestination);
    if (departureDate) query.set('departureDate', departureDate);
    if (passengers > 1) query.set('minSeats', String(passengers));

    navigate(`/search?${query.toString()}`);
  };

  const applyQuickRoute = (route) => {
    setSourceCity(route.sourceCity || '');
    setDestinationCity(route.destinationCity || '');
    setSelectedSourceLocation(null);
    setSelectedDestinationLocation(null);
    setError('');
  };

  return (
    <div
      className="card"
      style={{
        padding: compact ? 'var(--spacing-md)' : 'var(--spacing-xl)',
        background: 'rgba(19, 25, 38, 0.92)',
        backdropFilter: 'blur(16px)',
        border: '1px solid var(--color-border-light)',
        boxShadow: 'var(--shadow-lg)',
      }}
    >
      <form
        onSubmit={handleSearch}
        className={`search-widget-grid ${compact ? 'search-widget-grid--compact' : ''}`}
      >
        {/* From Location */}
        <LocationAutocomplete
          id={compact ? 'search-from-compact' : 'search-from-hero'}
          label="From"
          placeholder="Search Indian city or town"
          value={sourceCity}
          onChangeText={(text) => {
            setSourceCity(text);
            setSelectedSourceLocation(null);
            if (error) setError('');
          }}
          onSelectLocation={(loc) => {
            setSelectedSourceLocation(loc);
            if (error) setError('');
          }}
          localCities={cities}
          iconColor="var(--color-accent-light)"
        />

        {/* Swap Button */}
        <div className="search-widget-swap">
          <button
            type="button"
            onClick={handleSwap}
            title="Swap origin and destination"
            aria-label="Swap origin and destination"
            style={{
              width: '40px',
              height: '40px',
              borderRadius: 'var(--radius-full)',
              border: '1px solid var(--color-border-light)',
              background: 'var(--color-bg-secondary)',
              color: 'var(--color-text-secondary)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              transition: 'all 0.2s ease',
            }}
          >
            <ArrowRightLeft size={16} />
          </button>
        </div>

        {/* To Location */}
        <LocationAutocomplete
          id={compact ? 'search-to-compact' : 'search-to-hero'}
          label="To"
          placeholder="Destination city or town"
          value={destinationCity}
          onChangeText={(text) => {
            setDestinationCity(text);
            setSelectedDestinationLocation(null);
            if (error) setError('');
          }}
          onSelectLocation={(loc) => {
            setSelectedDestinationLocation(loc);
            if (error) setError('');
          }}
          localCities={cities}
          iconColor="var(--color-secondary)"
        />

        {/* Journey Date */}
        <div>
          <label
            htmlFor={compact ? 'search-date-compact' : 'search-date-hero'}
            style={{
              display: 'block',
              fontSize: '0.75rem',
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              color: 'var(--color-text-muted)',
              marginBottom: '6px',
            }}
          >
            Journey Date
          </label>
          <div style={{ position: 'relative' }}>
            <Calendar
              size={16}
              style={{
                position: 'absolute',
                left: '12px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--color-text-muted)',
                pointerEvents: 'none',
              }}
            />
            <input
              id={compact ? 'search-date-compact' : 'search-date-hero'}
              type="date"
              className="input"
              value={departureDate}
              min={getTodayDateString()}
              onChange={(e) => setDepartureDate(e.target.value)}
              style={{ paddingLeft: '36px' }}
            />
          </div>
        </div>

        {/* Passengers */}
        <div>
          <label
            htmlFor={compact ? 'search-passengers-compact' : 'search-passengers-hero'}
            style={{
              display: 'block',
              fontSize: '0.75rem',
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              color: 'var(--color-text-muted)',
              marginBottom: '6px',
            }}
          >
            Seats
          </label>
          <div style={{ position: 'relative' }}>
            <Users
              size={16}
              style={{
                position: 'absolute',
                left: '12px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--color-text-muted)',
                pointerEvents: 'none',
              }}
            />
            <select
              id={compact ? 'search-passengers-compact' : 'search-passengers-hero'}
              className="input"
              value={passengers}
              onChange={(e) => setPassengers(Number(e.target.value))}
              style={{ paddingLeft: '36px' }}
            >
              {[1, 2, 3, 4, 5, 6].map((count) => (
                <option key={count} value={count}>
                  {count} {count === 1 ? 'Seat' : 'Seats'}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Submit */}
        <button
          type="submit"
          className="btn btn-primary search-widget-submit"
          style={{
            height: '44px',
            padding: '0 22px',
            whiteSpace: 'nowrap',
            fontWeight: 600,
          }}
        >
          <Search size={17} />
          Search Buses
        </button>
      </form>

      {error && (
        <div
          role="alert"
          style={{
            marginTop: '12px',
            padding: '10px 14px',
            borderRadius: 'var(--radius-md)',
            background: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            color: '#fca5a5',
            fontSize: '0.85rem',
          }}
        >
          {error}
        </div>
      )}

      {!compact && (
        <div
          style={{
            marginTop: '14px',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '8px',
            fontSize: '0.8rem',
            color: 'var(--color-text-muted)',
          }}
        >
          {suggestedRoutes.length > 0 && (
            <>
              <span>Popular routes:</span>
              {suggestedRoutes.map((route) => (
                <button
                  key={route._id}
                  type="button"
                  onClick={() => applyQuickRoute(route)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 'var(--radius-full)',
                    border: '1px solid var(--color-border-light)',
                    background: 'var(--color-bg-secondary)',
                    color: 'var(--color-text-secondary)',
                    fontSize: '0.78rem',
                    cursor: 'pointer',
                  }}
                >
                  {route.sourceCity} → {route.destinationCity}
                </button>
              ))}
            </>
          )}

          {citiesUnavailable && (
            <span style={{ color: 'var(--color-text-muted)' }}>
              Place search powered by OpenStreetMap Photon; enter any Indian city to check scheduled routes.
            </span>
          )}
        </div>
      )}
    </div>
  );
}
