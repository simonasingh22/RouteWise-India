import { useState, useEffect, useRef, useId } from 'react';
import { MapPin, Loader2, RefreshCw } from 'lucide-react';
import {
  MIN_PHOTON_QUERY_LENGTH,
  searchIndianLocations,
} from '../../services/photonLocation';

export default function LocationAutocomplete({
  id,
  label,
  placeholder,
  value,
  onChangeText,
  onSelectLocation,
  localCities = [],
  iconColor = 'var(--color-accent-light)',
}) {
  const generatedId = useId();
  const inputId = id || `location-input-${generatedId}`;
  const listboxId = `${inputId}-listbox`;

  const containerRef = useRef(null);
  const debounceRef = useRef(null);
  const abortRef = useRef(null);

  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [retryCounter, setRetryCounter] = useState(0);
  const [searchState, setSearchState] = useState({
    key: '',
    status: 'idle',
    suggestions: [],
    error: '',
  });

  const trimmedValue = (value || '').trim();
  const canQueryPhoton = isOpen && trimmedValue.length >= MIN_PHOTON_QUERY_LENGTH;
  const queryKey = `${trimmedValue}:${retryCounter}`;
  const hasFreshResult = canQueryPhoton && searchState.key === queryKey;

  const loading = canQueryPhoton && !hasFreshResult;
  const suggestions = hasFreshResult ? searchState.suggestions : [];
  const error = hasFreshResult ? searchState.error : '';
  const hasSearched = hasFreshResult && searchState.status === 'done';

  const matchingLocalCities = localCities
    .filter((city) => !trimmedValue || city.toLowerCase().includes(trimmedValue.toLowerCase()))
    .slice(0, 5);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleOutsideClick = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setIsOpen(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  // Debounced Photon autocomplete with AbortController cancellation
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (abortRef.current) abortRef.current.abort();

    if (!canQueryPhoton) {
      return undefined;
    }

    debounceRef.current = setTimeout(async () => {
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const results = await searchIndianLocations(trimmedValue, {
          signal: controller.signal,
          limit: 6,
        });
        if (controller.signal.aborted) return;
        setSearchState({
          key: queryKey,
          status: 'done',
          suggestions: results,
          error: '',
        });
        setActiveIndex(results.length > 0 ? 0 : -1);
      } catch (err) {
        if (err?.name === 'AbortError') return;
        setSearchState({
          key: queryKey,
          status: 'error',
          suggestions: [],
          error: err?.message || 'Location autocomplete is unavailable. You can still type a city manually.',
        });
      }
    }, 380);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (abortRef.current) abortRef.current.abort();
    };
  }, [canQueryPhoton, trimmedValue, queryKey]);

  const selectableItems = trimmedValue.length >= MIN_PHOTON_QUERY_LENGTH
    ? suggestions
    : matchingLocalCities.map((cityName) => ({
      id: `local-${cityName}`,
      name: cityName,
      city: cityName,
      state: '',
      country: 'India',
      type: 'demo-route',
      isLocalRouteCity: true,
    }));

  const handleSelectItem = (item) => {
    const displayCity = item.city || item.name;
    onChangeText(displayCity);
    if (onSelectLocation) {
      onSelectLocation(item.isLocalRouteCity ? null : item);
    }
    setIsOpen(false);
    setActiveIndex(-1);
  };

  const handleKeyDown = (event) => {
    if (!isOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      setIsOpen(true);
      return;
    }
    if (!isOpen) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (selectableItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % selectableItems.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (selectableItems.length > 0) {
        setActiveIndex((prev) => (prev <= 0 ? selectableItems.length - 1 : prev - 1));
      }
    } else if (event.key === 'Enter' && activeIndex >= 0 && selectableItems[activeIndex]) {
      event.preventDefault();
      handleSelectItem(selectableItems[activeIndex]);
    } else if (event.key === 'Escape') {
      setIsOpen(false);
      setActiveIndex(-1);
    }
  };

  const showDropdown = isOpen && (
    trimmedValue.length >= MIN_PHOTON_QUERY_LENGTH || matchingLocalCities.length > 0
  );

  return (
    <div ref={containerRef} style={{ position: 'relative' }}>
      <label
        htmlFor={inputId}
        style={{
          display: 'block',
          fontSize: '0.75rem',
          fontWeight: 600,
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
          color: 'var(--color-text-secondary)',
          marginBottom: '0.25rem',
        }}
      >
        {label}
      </label>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.5rem',
          background: 'var(--color-bg-primary)',
          border: '1px solid var(--color-border)',
          borderRadius: '10px',
          padding: '0.65rem 0.85rem',
        }}
      >
        <MapPin size={18} color={iconColor} />
        <input
          id={inputId}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showDropdown}
          aria-controls={listboxId}
          aria-activedescendant={
            activeIndex >= 0 && selectableItems[activeIndex]
              ? `${listboxId}-option-${activeIndex}`
              : undefined
          }
          autoComplete="off"
          value={value}
          onFocus={() => setIsOpen(true)}
          onChange={(e) => {
            onChangeText(e.target.value);
            if (onSelectLocation) onSelectLocation(null);
            setIsOpen(true);
            setActiveIndex(-1);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          style={{
            width: '100%',
            background: 'transparent',
            border: 'none',
            color: 'var(--color-text-primary)',
            fontSize: '0.95rem',
            fontWeight: 500,
            outline: 'none',
          }}
        />
        {loading && <Loader2 size={15} className="spin" color="var(--color-accent-light)" />}
      </div>

      {showDropdown && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={`${label} suggestions`}
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            left: 0,
            right: 0,
            zIndex: 70,
            background: 'var(--color-bg-card)',
            border: '1px solid var(--color-border-light)',
            borderRadius: '12px',
            boxShadow: 'var(--shadow-lg)',
            maxHeight: '280px',
            overflowY: 'auto',
            padding: '0.35rem',
          }}
        >
          {trimmedValue.length < MIN_PHOTON_QUERY_LENGTH && matchingLocalCities.length > 0 && (
            <>
              <div
                style={{
                  fontSize: '0.7rem',
                  fontWeight: 600,
                  textTransform: 'uppercase',
                  letterSpacing: '0.04em',
                  color: 'var(--color-text-muted)',
                  padding: '0.35rem 0.6rem',
                }}
              >
                Active Demo Route Cities
              </div>
              {selectableItems.map((item, index) => (
                <button
                  key={item.id}
                  id={`${listboxId}-option-${index}`}
                  role="option"
                  aria-selected={activeIndex === index}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleSelectItem(item)}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '0.55rem 0.65rem',
                    borderRadius: '8px',
                    border: 'none',
                    background: activeIndex === index ? 'var(--color-bg-hover)' : 'transparent',
                    color: 'var(--color-text-primary)',
                    cursor: 'pointer',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: '0.875rem',
                  }}
                >
                  <span>{item.name}</span>
                  <span style={{ fontSize: '0.7rem', color: 'var(--color-accent-light)' }}>Bus Route</span>
                </button>
              ))}
            </>
          )}

          {trimmedValue.length >= MIN_PHOTON_QUERY_LENGTH && (
            <>
              {loading && (
                <div role="status" style={{ padding: '0.65rem 0.75rem', fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>
                  Searching Indian places via Photon…
                </div>
              )}

              {!loading && error && (
                <div style={{ padding: '0.65rem 0.75rem', fontSize: '0.8rem' }}>
                  <p role="alert" style={{ color: '#f87171', marginBottom: '0.5rem' }}>{error}</p>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setRetryCounter((count) => count + 1)}
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.75rem', padding: '0.25rem 0.6rem' }}
                  >
                    <RefreshCw size={12} /> Retry Lookup
                  </button>
                </div>
              )}

              {!loading && !error && hasSearched && suggestions.length === 0 && (
                <div style={{ padding: '0.65rem 0.75rem', fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>
                  No matching Indian places found. You can still enter &ldquo;{trimmedValue}&rdquo; manually.
                </div>
              )}

              {!loading && !error && suggestions.length > 0 && (
                <>
                  <div
                    style={{
                      fontSize: '0.7rem',
                      fontWeight: 600,
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                      color: 'var(--color-text-muted)',
                      padding: '0.35rem 0.6rem',
                    }}
                  >
                    India Places (OpenStreetMap / Photon)
                  </div>
                  {suggestions.map((item, index) => (
                    <button
                      key={item.id}
                      id={`${listboxId}-option-${index}`}
                      role="option"
                      aria-selected={activeIndex === index}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleSelectItem(item)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        padding: '0.55rem 0.65rem',
                        borderRadius: '8px',
                        border: 'none',
                        background: activeIndex === index ? 'var(--color-bg-hover)' : 'transparent',
                        color: 'var(--color-text-primary)',
                        cursor: 'pointer',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '0.5rem',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '0.875rem', fontWeight: 600 }}>{item.name}</div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
                          {[item.city !== item.name ? item.city : '', item.state, item.country]
                            .filter(Boolean)
                            .join(', ')}
                        </div>
                      </div>
                      <span
                        style={{
                          fontSize: '0.68rem',
                          textTransform: 'capitalize',
                          color: 'var(--color-text-muted)',
                          border: '1px solid var(--color-border)',
                          borderRadius: '9999px',
                          padding: '0.1rem 0.45rem',
                        }}
                      >
                        {item.type}
                      </span>
                    </button>
                  ))}
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
