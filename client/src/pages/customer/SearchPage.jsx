import { useState, useEffect, useMemo } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import {
  Star,
  Bus,
  ArrowRight,
  SlidersHorizontal,
  X,
  Compass,
  Calendar,
  AlertCircle,
  Users,
} from 'lucide-react';
import Navbar from '../../components/layout/Navbar';
import Footer from '../../components/layout/Footer';
import SearchWidget from '../../components/booking/SearchWidget';
import RouteMap from '../../components/map/LazyRouteMap';
import api from '../../services/api';
import { formatLocalDateLabel, shiftLocalDate } from '../../utils/localDate';
import { getTripSearchData } from '../../utils/tripSearchResponse';
import {
  SEARCH_LOCATIONS_STORAGE_KEY,
  readStoredPhotonLocations,
} from '../../utils/mapGeometry';

const DEFAULT_BUS_TYPES = [
  'AC Sleeper',
  'Non-AC Sleeper',
  'AC Seater',
  'Non-AC Seater',
  'AC Sleeper / Seater Hybrid',
  'Volvo Multi-Axle',
];

const TIME_SLICES = [
  { id: 'early', label: 'Before 6 AM', range: '00:00 – 05:59' },
  { id: 'morning', label: '6 AM – 12 PM', range: '06:00 – 11:59' },
  { id: 'afternoon', label: '12 PM – 6 PM', range: '12:00 – 17:59' },
  { id: 'night', label: 'After 6 PM', range: '18:00 – 23:59' },
];

const MAX_FARE_CEILING = 5000;

const formatDuration = (minutes) => {
  if (!Number.isFinite(minutes) || minutes <= 0) return '—';
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
};

const getStartingFare = (fares = {}) => {
  const candidates = [fares.seater, fares.sleeper].filter((val) => Number.isFinite(val) && val > 0);
  return candidates.length > 0 ? Math.min(...candidates) : 0;
};

export default function SearchPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const sourceCity = searchParams.get('sourceCity') || '';
  const destinationCity = searchParams.get('destinationCity') || '';
  const departureDate = searchParams.get('departureDate') || '';
  const rawMinSeats = Number.parseInt(searchParams.get('minSeats') || '1', 10);
  const minSeats = Number.isFinite(rawMinSeats) && rawMinSeats >= 1 && rawMinSeats <= 6 ? rawMinSeats : 1;

  const searchKey = `${sourceCity}|${destinationCity}|${departureDate}|${minSeats}`;

  // Filter & Sort State
  const [selectedBusTypes, setSelectedBusTypes] = useState([]);
  const [selectedOperators, setSelectedOperators] = useState([]);
  const [selectedTimeSlices, setSelectedTimeSlices] = useState([]);
  const [maxPrice, setMaxPrice] = useState(MAX_FARE_CEILING);
  const [sortBy, setSortBy] = useState('departure_asc');
  const [pageState, setPageState] = useState({ key: searchKey, page: 1 });

  const currentPage = pageState.key === searchKey ? pageState.page : 1;

  // Data State
  const [trips, setTrips] = useState([]);
  const [pagination, setPagination] = useState({ total: 0, page: 1, limit: 12, pages: 0 });
  const [operatorsList, setOperatorsList] = useState([]);
  const [demoRoutes, setDemoRoutes] = useState([]);
  const [showMap, setShowMap] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retryCount, setRetryCount] = useState(0);

  const photonContext = useMemo(
    () => readStoredPhotonLocations(sourceCity, destinationCity),
    [sourceCity, destinationCity]
  );

  // Load reference operators & active demo routes once on mount
  useEffect(() => {
    let active = true;
    const loadReferenceLists = async () => {
      try {
        const [opsRes, routesRes] = await Promise.all([
          api.get('/operators', { params: { limit: 50 } }),
          api.get('/routes', { params: { limit: 6, isActive: true } }),
        ]);
        if (!active) return;
        setOperatorsList(opsRes.data?.operators || []);
        setDemoRoutes(routesRes.data?.routes || []);
      } catch {
        // Non-fatal; results can still render without sidebar reference preload
      }
    };
    loadReferenceLists();
    return () => {
      active = false;
    };
  }, []);

  // Fetch matching scheduled trips from backend with full filter/sort params
  useEffect(() => {
    let active = true;

    const fetchTrips = async () => {
      setLoading(true);
      setError('');
      try {
        const params = {
          page: currentPage,
          limit: 12,
          sortBy,
        };
        if (sourceCity) params.sourceCity = sourceCity;
        if (destinationCity) params.destinationCity = destinationCity;
        if (departureDate) params.departureDate = departureDate;
        if (minSeats > 1) params.minSeats = minSeats;
        if (selectedBusTypes.length > 0) params.busType = selectedBusTypes.join(',');
        if (selectedOperators.length > 0) params.operatorIds = selectedOperators.join(',');
        if (selectedTimeSlices.length > 0) params.timeSlice = selectedTimeSlices.join(',');
        if (maxPrice < MAX_FARE_CEILING) params.maxFare = maxPrice;

        const res = await api.get('/trips', { params });
        if (!active) return;
        const tripData = getTripSearchData(res);
        setTrips(tripData.trips);
        setPagination(tripData.pagination || { total: 0, page: currentPage, limit: 12, pages: 0 });
      } catch (err) {
        if (!active) return;
        setTrips([]);
        setPagination({ total: 0, page: currentPage, limit: 12, pages: 0 });
        setError(err.response?.data?.message || 'Unable to load bus schedules right now.');
      } finally {
        if (active) setLoading(false);
      }
    };

    fetchTrips();
    return () => {
      active = false;
    };
  }, [
    sourceCity,
    destinationCity,
    departureDate,
    minSeats,
    selectedBusTypes,
    selectedOperators,
    selectedTimeSlices,
    maxPrice,
    sortBy,
    currentPage,
    retryCount,
  ]);

  const availableBusTypes = useMemo(() => {
    const seen = new Set(DEFAULT_BUS_TYPES);
    for (const t of trips) {
      if (t.busId?.busType) seen.add(t.busId.busType);
    }
    return [...seen];
  }, [trips]);

  const availableOperators = useMemo(() => {
    const map = new Map();
    for (const op of operatorsList) {
      if (op?._id && op?.name) {
        map.set(op._id, op.name);
      }
    }
    for (const t of trips) {
      if (t.operatorId?._id && t.operatorId?.name) {
        map.set(t.operatorId._id, t.operatorId.name);
      }
    }
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  }, [operatorsList, trips]);

  const setPage = (nextPage) => {
    setPageState({ key: searchKey, page: nextPage });
  };

  const toggleSelection = (setter, value) => {
    setter((prev) =>
      prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value]
    );
    setPage(1);
  };

  const clearFilters = () => {
    setSelectedBusTypes([]);
    setSelectedOperators([]);
    setSelectedTimeSlices([]);
    setMaxPrice(MAX_FARE_CEILING);
    setSortBy('departure_asc');
    setPage(1);
  };

  const hasActiveFilters =
    selectedBusTypes.length > 0 ||
    selectedOperators.length > 0 ||
    selectedTimeSlices.length > 0 ||
    maxPrice < MAX_FARE_CEILING;

  const handleShiftDate = (days) => {
    if (!departureDate) return;
    const nextDate = shiftLocalDate(departureDate, days);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('departureDate', nextDate);
    setSearchParams(nextParams);
  };

  const applyDemoRoute = (route) => {
    try {
      sessionStorage.setItem(
        SEARCH_LOCATIONS_STORAGE_KEY,
        JSON.stringify({ source: null, destination: null })
      );
    } catch {
      // Ignore storage errors
    }
    const nextParams = new URLSearchParams();
    nextParams.set('sourceCity', route.sourceCity);
    nextParams.set('destinationCity', route.destinationCity);
    if (departureDate) nextParams.set('departureDate', departureDate);
    if (minSeats > 1) nextParams.set('minSeats', String(minSeats));
    setSearchParams(nextParams);
  };

  const formattedDateLabel = departureDate
    ? formatLocalDateLabel(departureDate, 'en-IN', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : 'All upcoming dates';

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--color-bg-primary)' }}>
      <Navbar />

      {/* Top Search Bar */}
      <section
        style={{
          padding: 'var(--spacing-lg) 0',
          borderBottom: '1px solid var(--color-border)',
          background: 'rgba(13, 17, 23, 0.7)',
        }}
      >
        <div className="container">
          <SearchWidget
            key={searchKey}
            initialSource={sourceCity}
            initialDestination={destinationCity}
            initialDate={departureDate}
            initialPassengers={minSeats}
            compact
          />
        </div>
      </section>

      <main className="container" style={{ flex: 1, padding: 'var(--spacing-xl) var(--spacing-md)' }}>
        {/* Summary & Photon Discovery Context */}
        <div
          style={{
            marginBottom: 'var(--spacing-lg)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
          }}
        >
          <div>
            <h1 style={{ fontSize: '1.5rem', fontWeight: 700, marginBottom: '4px' }}>
              {sourceCity || destinationCity
                ? `${sourceCity || 'Anywhere'} → ${destinationCity || 'Anywhere'}`
                : 'All Scheduled Buses'}
            </h1>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: '12px',
                fontSize: '0.88rem',
                color: 'var(--color-text-secondary)',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                <Calendar size={14} />
                {formattedDateLabel}
              </span>
              {minSeats > 1 && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                  <Users size={14} />
                  Min {minSeats} seats available
                </span>
              )}
              {!error && (
                <span>
                  {loading
                    ? 'Checking scheduled inventory…'
                    : `${pagination.total} ${pagination.total === 1 ? 'bus' : 'buses'} found`}
                </span>
              )}
            </div>
          </div>

          {departureDate && (
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleShiftDate(-1)}
                style={{ fontSize: '0.82rem', padding: '7px 12px' }}
              >
                Prev Day
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleShiftDate(1)}
                style={{ fontSize: '0.82rem', padding: '7px 12px' }}
              >
                Next Day
              </button>
            </div>
          )}
        </div>

        {(photonContext.source || photonContext.destination) ? (
          <section
            aria-label="OpenStreetMap place preview"
            className="card"
            style={{
              marginBottom: 'var(--spacing-lg)',
              padding: 'var(--spacing-md)',
              background: 'rgba(19, 25, 38, 0.85)',
              border: '1px solid rgba(56, 189, 248, 0.28)',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '0.84rem' }}>
                <Compass size={16} style={{ color: 'var(--color-accent-light)' }} />
                <span>
                  <strong>Place discovery (OpenStreetMap / Photon):</strong>{' '}
                  {photonContext.source
                    ? `${photonContext.source.name}${photonContext.source.state ? `, ${photonContext.source.state}` : ''} (${photonContext.source.lat.toFixed(2)}°, ${photonContext.source.lon.toFixed(2)}°)`
                    : sourceCity || 'Any origin (no coordinates)'}
                  {' → '}
                  {photonContext.destination
                    ? `${photonContext.destination.name}${photonContext.destination.state ? `, ${photonContext.destination.state}` : ''} (${photonContext.destination.lat.toFixed(2)}°, ${photonContext.destination.lon.toFixed(2)}°)`
                    : destinationCity || 'Any destination (no coordinates)'}
                </span>
              </div>

              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowMap((prev) => !prev)}
                style={{ fontSize: '0.78rem', padding: '5px 12px' }}
              >
                {showMap ? 'Hide Map' : 'Show Map'}
              </button>
            </div>

            {showMap && (
              <RouteMap
                origin={photonContext.source}
                destination={photonContext.destination}
                note="Map visibility is independent of scheduled bus inventory below."
              />
            )}
          </section>
        ) : (sourceCity || destinationCity) ? (
          <div
            style={{
              marginBottom: 'var(--spacing-lg)',
              padding: '9px 14px',
              borderRadius: 'var(--radius-md)',
              background: 'var(--color-bg-secondary)',
              border: '1px solid var(--color-border)',
              fontSize: '0.8rem',
              color: 'var(--color-text-muted)',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <Compass size={14} style={{ color: 'var(--color-text-muted)', flexShrink: 0 }} />
            <span>
              Map preview unavailable for manually typed locations — select cities from India Place Search suggestions to display OpenStreetMap markers.
            </span>
          </div>
        ) : null}

        <div className="search-grid">
          {/* Sidebar Filters */}
          <aside className="card" style={{ padding: 'var(--spacing-lg)' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 'var(--spacing-md)',
                paddingBottom: '12px',
                borderBottom: '1px solid var(--color-border)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 600 }}>
                <SlidersHorizontal size={16} style={{ color: 'var(--color-accent-light)' }} />
                Filters
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--color-accent-light)',
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                >
                  <X size={13} /> Clear
                </button>
              )}
            </div>

            {/* Max Fare */}
            <div style={{ marginBottom: 'var(--spacing-lg)' }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: '0.84rem',
                  fontWeight: 600,
                  marginBottom: '8px',
                }}
              >
                <span>Max Starting Fare</span>
                <span style={{ color: 'var(--color-accent-light)' }}>
                  {maxPrice >= MAX_FARE_CEILING ? 'Any' : `₹${maxPrice}`}
                </span>
              </div>
              <input
                type="range"
                min={300}
                max={MAX_FARE_CEILING}
                step={100}
                value={maxPrice}
                onChange={(e) => {
                  setMaxPrice(Number(e.target.value));
                  setPage(1);
                }}
                style={{ width: '100%', accentColor: 'var(--color-accent-light)' }}
              />
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: '0.72rem',
                  color: 'var(--color-text-muted)',
                  marginTop: '4px',
                }}
              >
                <span>₹300</span>
                <span>₹{MAX_FARE_CEILING}+</span>
              </div>
            </div>

            {/* Departure Time Slice */}
            <div style={{ marginBottom: 'var(--spacing-lg)' }}>
              <div style={{ fontSize: '0.84rem', fontWeight: 600, marginBottom: '10px' }}>
                Departure Time
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {TIME_SLICES.map((slice) => {
                  const checked = selectedTimeSlices.includes(slice.id);
                  return (
                    <label
                      key={slice.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        fontSize: '0.83rem',
                        color: checked ? 'var(--color-text-primary)' : 'var(--color-text-secondary)',
                        cursor: 'pointer',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelection(setSelectedTimeSlices, slice.id)}
                        />
                        {slice.label}
                      </span>
                      <span style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)' }}>
                        {slice.range}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Bus Type */}
            <div style={{ marginBottom: 'var(--spacing-lg)' }}>
              <div style={{ fontSize: '0.84rem', fontWeight: 600, marginBottom: '10px' }}>
                Bus Type
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {availableBusTypes.map((type) => (
                  <label
                    key={type}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      fontSize: '0.83rem',
                      color: selectedBusTypes.includes(type)
                        ? 'var(--color-text-primary)'
                        : 'var(--color-text-secondary)',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={selectedBusTypes.includes(type)}
                      onChange={() => toggleSelection(setSelectedBusTypes, type)}
                    />
                    {type}
                  </label>
                ))}
              </div>
            </div>

            {/* Operators */}
            {availableOperators.length > 0 && (
              <div>
                <div style={{ fontSize: '0.84rem', fontWeight: 600, marginBottom: '10px' }}>
                  Bus Operators
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {availableOperators.map((op) => (
                    <label
                      key={op.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        fontSize: '0.83rem',
                        color: selectedOperators.includes(op.id)
                          ? 'var(--color-text-primary)'
                          : 'var(--color-text-secondary)',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selectedOperators.includes(op.id)}
                        onChange={() => toggleSelection(setSelectedOperators, op.id)}
                      />
                      {op.name}
                    </label>
                  ))}
                </div>
              </div>
            )}
          </aside>

          {/* Results Column */}
          <div>
            {/* Sort Toolbar */}
            <div
              className="card"
              style={{
                padding: '12px 16px',
                marginBottom: 'var(--spacing-md)',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
              }}
            >
              <span style={{ fontSize: '0.84rem', color: 'var(--color-text-secondary)' }}>
                Sort results by
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {[
                  { id: 'departure_asc', label: 'Earliest Departure' },
                  { id: 'price_asc', label: 'Fare: Low to High' },
                  { id: 'price_desc', label: 'Fare: High to Low' },
                  { id: 'duration_asc', label: 'Shortest Duration' },
                  { id: 'rating', label: 'Top Rated' },
                ].map((opt) => {
                  const active = sortBy === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setSortBy(opt.id);
                        setPage(1);
                      }}
                      style={{
                        padding: '6px 12px',
                        borderRadius: 'var(--radius-full)',
                        border: active
                          ? '1px solid var(--color-accent-light)'
                          : '1px solid var(--color-border-light)',
                        background: active
                          ? 'rgba(56, 189, 248, 0.14)'
                          : 'var(--color-bg-secondary)',
                        color: active ? 'var(--color-accent-light)' : 'var(--color-text-secondary)',
                        fontSize: '0.8rem',
                        fontWeight: active ? 600 : 500,
                        cursor: 'pointer',
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="card"
                style={{
                  padding: 'var(--spacing-lg)',
                  marginBottom: 'var(--spacing-md)',
                  border: '1px solid rgba(239, 68, 68, 0.35)',
                  background: 'rgba(239, 68, 68, 0.08)',
                  color: '#fca5a5',
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '10px',
                }}
              >
                <AlertCircle size={18} />
                <span>{error}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setRetryCount((count) => count + 1)}
                  style={{ marginLeft: 'auto', flexShrink: 0 }}
                >
                  Retry
                </button>
              </div>
            )}

            {/* Loading Skeletons */}
            {loading && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-md)' }}>
                {[1, 2, 3].map((item) => (
                  <div
                    key={item}
                    className="card"
                    style={{
                      height: '132px',
                      background: 'var(--color-bg-secondary)',
                      animation: 'pulse 1.5s infinite ease-in-out',
                    }}
                  />
                ))}
              </div>
            )}

            {/* Empty State */}
            {!loading && !error && trips.length === 0 && (
              <div className="card" style={{ padding: 'var(--spacing-2xl)', textAlign: 'center' }}>
                <Bus size={40} style={{ color: 'var(--color-text-muted)', marginBottom: '12px' }} />
                <h2 style={{ fontSize: '1.15rem', fontWeight: 700, marginBottom: '8px' }}>
                  No Scheduled Buses Found
                </h2>
                <p
                  style={{
                    color: 'var(--color-text-secondary)',
                    maxWidth: '540px',
                    margin: '0 auto 16px',
                    fontSize: '0.9rem',
                  }}
                >
                  {photonContext.source || photonContext.destination
                    ? 'A place match from India location search does not imply scheduled bus inventory on that corridor or date. Try adjusting your date, clearing filters, or exploring active demo routes below.'
                    : 'No buses matched your selected route, date, seat requirement, or filters.'}
                </p>

                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'center',
                    gap: '10px',
                    marginBottom: demoRoutes.length > 0 ? '20px' : '0',
                  }}
                >
                  {hasActiveFilters && (
                    <button type="button" className="btn btn-secondary" onClick={clearFilters}>
                      Reset Filters
                    </button>
                  )}
                  {departureDate && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => handleShiftDate(1)}
                    >
                      Check Next Day
                    </button>
                  )}
                </div>

                {demoRoutes.length > 0 && (
                  <div
                    style={{
                      paddingTop: '16px',
                      borderTop: '1px solid var(--color-border)',
                    }}
                  >
                    <div
                      style={{
                        fontSize: '0.78rem',
                        color: 'var(--color-text-muted)',
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        marginBottom: '10px',
                      }}
                    >
                      Explore Active Scheduled Routes
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '8px' }}>
                      {demoRoutes.map((route) => (
                        <button
                          key={route._id}
                          type="button"
                          onClick={() => applyDemoRoute(route)}
                          style={{
                            padding: '6px 12px',
                            borderRadius: 'var(--radius-full)',
                            border: '1px solid var(--color-border-light)',
                            background: 'var(--color-bg-secondary)',
                            color: 'var(--color-text-primary)',
                            fontSize: '0.82rem',
                            cursor: 'pointer',
                          }}
                        >
                          {route.sourceCity} → {route.destinationCity}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Trip Result Cards */}
            {!loading && trips.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-md)' }}>
                {trips.map((trip) => {
                  const startingFare = getStartingFare(trip.fares);
                  const operatorRating = trip.operatorId?.rating;
                  const seatsLeft = trip.availableSeats ?? trip.busId?.totalSeats ?? 0;

                  return (
                    <article
                      key={trip._id}
                      className="card"
                      style={{
                        padding: 'var(--spacing-lg)',
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 'var(--spacing-md)',
                      }}
                    >
                      {/* Operator & Bus Info */}
                      <div style={{ minWidth: '210px', flex: '1 1 220px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                          <h3 style={{ fontSize: '1.05rem', fontWeight: 700, margin: 0 }}>
                            {trip.operatorId?.name || 'Operator'}
                          </h3>
                          {Number.isFinite(operatorRating) && operatorRating > 0 && (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '3px',
                                padding: '2px 7px',
                                borderRadius: 'var(--radius-sm)',
                                background: 'rgba(34, 197, 94, 0.14)',
                                color: '#86efac',
                                fontSize: '0.75rem',
                                fontWeight: 600,
                              }}
                            >
                              <Star size={11} fill="currentColor" />
                              {operatorRating.toFixed(1)}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.84rem', color: 'var(--color-text-secondary)' }}>
                          {trip.busId?.name || 'Intercity Coach'} • {trip.busId?.busType || 'Coach'}
                        </div>
                        {Array.isArray(trip.busId?.amenities) && trip.busId.amenities.length > 0 && (
                          <div
                            style={{
                              display: 'flex',
                              flexWrap: 'wrap',
                              gap: '6px',
                              marginTop: '8px',
                            }}
                          >
                            {trip.busId.amenities.slice(0, 4).map((amenity) => (
                              <span
                                key={amenity}
                                style={{
                                  fontSize: '0.72rem',
                                  padding: '2px 8px',
                                  borderRadius: 'var(--radius-full)',
                                  background: 'var(--color-bg-secondary)',
                                  border: '1px solid var(--color-border)',
                                  color: 'var(--color-text-muted)',
                                }}
                              >
                                {amenity}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Timing & Route */}
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '16px',
                          flex: '1 1 240px',
                          justifyContent: 'center',
                        }}
                      >
                        <div style={{ textAlign: 'left' }}>
                          <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>
                            {trip.departureTime}
                          </div>
                          <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                            {trip.routeId?.sourceCity || sourceCity}
                          </div>
                        </div>

                        <div style={{ textAlign: 'center', minWidth: '80px' }}>
                          <div style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', marginBottom: '2px' }}>
                            {formatDuration(trip.routeId?.estimatedDurationMinutes)}
                          </div>
                          <div
                            style={{
                              height: '1px',
                              background: 'var(--color-border-light)',
                              margin: '4px 0',
                            }}
                          />
                          <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                            {trip.routeId?.distanceKm ? `${trip.routeId.distanceKm} km` : 'Direct'}
                          </div>
                        </div>

                        <div style={{ textAlign: 'right' }}>
                          <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>
                            {trip.arrivalTime}
                          </div>
                          <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                            {trip.routeId?.destinationCity || destinationCity}
                          </div>
                        </div>
                      </div>

                      {/* Fare & CTA */}
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'flex-end',
                          gap: '6px',
                          minWidth: '150px',
                        }}
                      >
                        <div style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)' }}>
                          Starts at
                        </div>
                        <div style={{ fontSize: '1.3rem', fontWeight: 800, color: 'var(--color-text-primary)' }}>
                          ₹{startingFare}
                        </div>
                        <div
                          style={{
                            fontSize: '0.78rem',
                            color: seatsLeft <= 5 ? '#fbbf24' : 'var(--color-text-secondary)',
                          }}
                        >
                          {seatsLeft} {seatsLeft === 1 ? 'seat' : 'seats'} left
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() =>
                            navigate(
                              `/trips/${trip._id}/seats${minSeats > 1 ? `?passengers=${minSeats}` : ''}`
                            )
                          }
                          style={{ marginTop: '4px', padding: '8px 16px', fontSize: '0.85rem' }}
                        >
                          Select Seats
                          <ArrowRight size={15} />
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* Pagination */}
            {!loading && pagination.pages > 1 && (
              <div
                style={{
                  marginTop: 'var(--spacing-lg)',
                  display: 'flex',
                  justifyContent: 'center',
                  alignItems: 'center',
                  gap: '10px',
                }}
              >
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={currentPage <= 1}
                  onClick={() => setPage(currentPage - 1)}
                >
                  Previous
                </button>
                <span style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>
                  Page {currentPage} of {pagination.pages}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={currentPage >= pagination.pages}
                  onClick={() => setPage(currentPage + 1)}
                >
                  Next
                </button>
              </div>
            )}
          </div>
        </div>
      </main>

      <Footer />
    </div>
  );
}
