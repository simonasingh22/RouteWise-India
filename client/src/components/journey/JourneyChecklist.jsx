import { useEffect, useMemo, useState } from 'react';
import { CheckSquare, RotateCcw } from 'lucide-react';
import {
  createJourneyChecklistStorageKey,
  getJourneyChecklistProgress,
  JOURNEY_CHECKLIST_ITEMS,
  loadJourneyChecklist,
  resetJourneyChecklist,
  saveJourneyChecklist,
} from '../../utils/journeyChecklist.js';

export default function JourneyChecklist({
  userId,
  bookingId,
  canPersistChecklist = false,
  editable = false,
  hasFoodOrders = false,
  onProgressChange,
}) {
  const storageKey = createJourneyChecklistStorageKey(userId, bookingId);
  const [initialState] = useState(() => {
    if (!canPersistChecklist || typeof window === 'undefined') {
      return loadJourneyChecklist(null, '');
    }
    try {
      return loadJourneyChecklist(window.localStorage, storageKey);
    } catch {
      return loadJourneyChecklist(null, '');
    }
  });
  const [items, setItems] = useState(initialState.items);
  const [storageAvailable, setStorageAvailable] = useState(initialState.storageAvailable);

  const visibleItems = useMemo(
    () => JOURNEY_CHECKLIST_ITEMS.filter((item) => !item.foodOnly || hasFoodOrders),
    [hasFoodOrders]
  );
  const progress = useMemo(
    () =>
      getJourneyChecklistProgress(
        items,
        visibleItems.map((item) => item.id)
      ),
    [items, visibleItems]
  );

  useEffect(() => {
    onProgressChange?.(progress);
  }, [progress, onProgressChange]);

  if (!canPersistChecklist || !storageKey) return null;

  const toggleItem = (id, completed) => {
    const nextItems = { ...items, [id]: completed };
    setItems(nextItems);
    try {
      setStorageAvailable(
        saveJourneyChecklist(window.localStorage, storageKey, nextItems)
      );
    } catch {
      setStorageAvailable(false);
    }
  };

  const handleReset = () => {
    let reset;
    try {
      reset = resetJourneyChecklist(
        typeof window === 'undefined' ? null : window.localStorage,
        storageKey
      );
    } catch {
      reset = resetJourneyChecklist(null, '');
    }
    setItems(reset.items);
    setStorageAvailable(reset.storageAvailable);
  };

  return (
    <section
      aria-labelledby="journey-checklist-heading"
      className="card"
      style={{ background: 'var(--color-bg-secondary)' }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          flexWrap: 'wrap',
          gap: '0.75rem',
          marginBottom: '0.85rem',
        }}
      >
        <div>
          <h2
            id="journey-checklist-heading"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              fontSize: '1.1rem',
              margin: 0,
            }}
          >
            <CheckSquare size={17} color="var(--color-accent-light)" aria-hidden="true" />
            Journey Preparation Checklist
          </h2>
          <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem', margin: '0.3rem 0 0' }}>
            Progress is stored only in this browser and is not synchronized across devices.
          </p>
        </div>
        {editable && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleReset}>
            <RotateCcw size={13} aria-hidden="true" />
            Reset Checklist
          </button>
        )}
      </div>

      <div
        role="progressbar"
        aria-label="Journey preparation checklist progress"
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.completed}
        style={{ marginBottom: '0.8rem' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: '0.3rem' }}>
          <span>{progress.completed} of {progress.total} complete</span>
          <span>{progress.percentage}%</span>
        </div>
        <div
          aria-hidden="true"
          style={{ height: '7px', borderRadius: 'var(--radius-full)', background: 'var(--color-surface)' }}
        >
          <div
            style={{
              height: '100%',
              width: `${progress.percentage}%`,
              borderRadius: 'var(--radius-full)',
              background: 'var(--color-accent-light)',
            }}
          />
        </div>
      </div>

      <ul style={{ listStyle: 'none', display: 'grid', gap: '0.65rem' }}>
        {visibleItems.map((item) => (
          <li key={item.id}>
            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '0.65rem',
                padding: '0.65rem 0.75rem',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-md)',
                color: 'var(--color-text-primary)',
                cursor: editable ? 'pointer' : 'default',
              }}
            >
              <input
                type="checkbox"
                checked={items[item.id] === true}
                disabled={!editable}
                onChange={(event) => toggleItem(item.id, event.target.checked)}
              />
              <span>{item.label}</span>
            </label>
          </li>
        ))}
      </ul>

      {!storageAvailable && (
        <p role="status" style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem', marginTop: '0.7rem' }}>
          Browser storage is unavailable. Checklist changes will remain only until this view is closed.
        </p>
      )}
      {!editable && (
        <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.8rem', marginTop: '0.7rem' }}>
          This historical checklist is read-only.
        </p>
      )}
    </section>
  );
}
