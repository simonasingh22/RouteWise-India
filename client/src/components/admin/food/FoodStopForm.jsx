import { useEffect, useRef, useState } from 'react';
import { X, AlertCircle, AlertTriangle, RefreshCw } from 'lucide-react';
import {
  STOP_CUTOFF_DEFAULT,
  STOP_CUTOFF_MAX,
  STOP_CUTOFF_MIN,
  STOP_LANDMARK_MAX_LENGTH,
  STOP_PICKUP_INSTRUCTIONS_MAX_LENGTH,
  validateFoodStopPayload,
} from '../../../utils/foodManagementHelpers';
import { toIdString } from '../../../utils/foodOrderHelpers';
import {
  restoreDialogFocusOnClose,
  trapDialogFocusOnKeyDown,
} from '../../../utils/foodCatalogController';

const getInitialFormValues = (editingStop) => {
  if (!editingStop) {
    return {
      routeId: '',
      selectedStopKey: '',
      landmark: '',
      pickupInstructions: '',
      cutoffMinutesBeforeStop: String(STOP_CUTOFF_DEFAULT),
      isActive: true,
    };
  }
  return {
    routeId: toIdString(editingStop.routeId),
    selectedStopKey: `${editingStop.stopOrder}:${editingStop.stopName}`,
    landmark: typeof editingStop.landmark === 'string' ? editingStop.landmark : '',
    pickupInstructions:
      typeof editingStop.pickupInstructions === 'string'
        ? editingStop.pickupInstructions
        : '',
    cutoffMinutesBeforeStop:
      editingStop.cutoffMinutesBeforeStop !== undefined &&
      editingStop.cutoffMinutesBeforeStop !== null
        ? String(editingStop.cutoffMinutesBeforeStop)
        : String(STOP_CUTOFF_DEFAULT),
    isActive: typeof editingStop.isActive === 'boolean' ? editingStop.isActive : true,
  };
};

export default function FoodStopForm({
  open,
  mode = 'create',
  editingStop = null,
  routes = [],
  routesPagination = null,
  routesLoading = false,
  onLoadMoreRoutes,
  isOperator = false,
  isSubmitting = false,
  serverError = '',
  uncertainOutcome = false,
  onRefreshList,
  triggerEl = null,
  onSubmit,
  onClose,
}) {
  const isEdit = mode === 'edit' && Boolean(editingStop);
  const [formValues, setFormValues] = useState(() => getInitialFormValues(editingStop));
  const [fieldErrors, setFieldErrors] = useState({});

  const dialogRef = useRef(null);
  const firstFieldRef = useRef(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) return undefined;
    firstFieldRef.current?.focus();

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (!isSubmitting) {
          event.preventDefault();
          onClose?.();
        }
        return;
      }
      trapDialogFocusOnKeyDown(event, dialogRef.current);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isSubmitting, onClose]);

  useEffect(() => {
    restoreDialogFocusOnClose({ open, wasOpenRef, triggerEl });
  }, [open, triggerEl]);

  if (!open) return null;

  const selectedRoute =
    routes.find((r) => toIdString(r._id) === toIdString(formValues.routeId)) || null;
  const routeStops = Array.isArray(selectedRoute?.stops) ? selectedRoute.stops : [];

  const matchedRouteStop =
    routeStops.find(
      (s) => `${Number(s.order)}:${String(s.stopName || '').trim()}` === formValues.selectedStopKey
    ) || null;

  const handleStopSelection = (stopKey) => {
    const chosen = routeStops.find(
      (s) => `${Number(s.order)}:${String(s.stopName || '').trim()}` === stopKey
    );
    setFieldErrors((prev) => ({ ...prev, stop: '' }));
    setFormValues((prev) => ({
      ...prev,
      selectedStopKey: stopKey,
      landmark: !isEdit && !prev.landmark && chosen?.landmark ? chosen.landmark : prev.landmark,
    }));
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    if (isSubmitting) return;

    const cutoffTrimmed = formValues.cutoffMinutesBeforeStop.trim();
    const candidate = isEdit
      ? {
          landmark: formValues.landmark,
          pickupInstructions: formValues.pickupInstructions,
          cutoffMinutesBeforeStop: cutoffTrimmed === '' ? '' : Number(cutoffTrimmed),
          isActive: formValues.isActive,
        }
      : {
          routeId: formValues.routeId,
          stopName: matchedRouteStop?.stopName || '',
          stopOrder: matchedRouteStop ? Number(matchedRouteStop.order) : '',
          landmark: formValues.landmark,
          pickupInstructions: formValues.pickupInstructions,
          cutoffMinutesBeforeStop: cutoffTrimmed === '' ? '' : Number(cutoffTrimmed),
        };

    const result = validateFoodStopPayload(candidate, {
      route: isEdit ? null : selectedRoute,
      isUpdate: isEdit,
    });

    if (!result.isValid || !result.payload) {
      setFieldErrors(result.errors);
      return;
    }

    setFieldErrors({});
    onSubmit?.(result.payload);
  };

  const populatedRouteObj =
    editingStop?.routeId && typeof editingStop.routeId === 'object' ? editingStop.routeId : null;
  const editRouteLabel = populatedRouteObj
    ? `${populatedRouteObj.sourceCity} → ${populatedRouteObj.destinationCity}${
        populatedRouteObj.isActive === false ? ' (Inactive Route)' : ''
      }`
    : selectedRoute
      ? `${selectedRoute.sourceCity} → ${selectedRoute.destinationCity}`
      : formValues.routeId || 'Route reference unavailable';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="food-stop-form-title"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.78)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem',
        zIndex: 105,
        overflowY: 'auto',
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="card"
        style={{
          maxWidth: '560px',
          width: '100%',
          background: 'var(--color-bg-secondary)',
          margin: 'auto',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '1rem',
          }}
        >
          <h3 id="food-stop-form-title" style={{ fontSize: '1.2rem', fontWeight: 700, margin: 0 }}>
            {isEdit ? `Edit Food Stop: ${editingStop.stopName}` : 'Add Food Pickup Stop'}
          </h3>
          <button
            type="button"
            disabled={isSubmitting}
            aria-label="Close food stop form"
            onClick={() => onClose?.()}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--color-text-secondary)',
              cursor: isSubmitting ? 'not-allowed' : 'pointer',
            }}
          >
            <X size={18} />
          </button>
        </div>

        {serverError && (
          <div
            role="alert"
            style={{
              marginBottom: '1rem',
              padding: '0.75rem 0.9rem',
              borderRadius: '8px',
              background: uncertainOutcome
                ? 'rgba(201, 168, 76, 0.14)'
                : 'rgba(192, 57, 43, 0.15)',
              border: uncertainOutcome
                ? '1px solid rgba(201, 168, 76, 0.45)'
                : '1px solid rgba(231, 76, 60, 0.35)',
              color: uncertainOutcome ? 'var(--color-accent-gold-light)' : '#f87171',
              fontSize: '0.84rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 600 }}>
              {uncertainOutcome ? <AlertTriangle size={15} /> : <AlertCircle size={15} />}
              <span>{serverError}</span>
            </div>
            {uncertainOutcome && (
              <div style={{ marginTop: '0.6rem' }}>
                <p style={{ margin: '0 0 0.5rem', color: 'var(--color-text-secondary)', fontSize: '0.79rem' }}>
                  {isEdit
                    ? 'The update request lost connection or returned an uncertain error. Refresh the authoritative stops list to confirm its current state.'
                    : 'The food stop may already have been created on the server. Refresh the stops list before submitting again.'}
                </p>
                {onRefreshList && (
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => onRefreshList()}
                    className="btn btn-secondary btn-sm"
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                    Refresh Stops List
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate>
          {isEdit ? (
            <div
              style={{
                padding: '0.75rem 0.9rem',
                borderRadius: '8px',
                background: 'var(--color-bg-primary)',
                border: '1px solid var(--color-border)',
                marginBottom: '1rem',
                fontSize: '0.83rem',
                color: 'var(--color-text-secondary)',
              }}
            >
              <div>
                <strong style={{ color: 'var(--color-text-primary)' }}>Route:</strong> {editRouteLabel}
              </div>
              <div style={{ marginTop: '0.25rem' }}>
                <strong style={{ color: 'var(--color-text-primary)' }}>Route Stop:</strong> Stop{' '}
                {editingStop.stopOrder}: {editingStop.stopName} ({editingStop.city})
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
                Route and stop identity cannot be reassigned after creation.
              </div>
            </div>
          ) : (
            <>
              <div style={{ marginBottom: '0.9rem' }}>
                <label htmlFor="food-stop-route-select" className="label">
                  Route <span aria-hidden="true">*</span>
                </label>
                <select
                  ref={firstFieldRef}
                  id="food-stop-route-select"
                  className={`input ${fieldErrors.routeId ? 'error' : ''}`}
                  disabled={isSubmitting}
                  value={formValues.routeId}
                  onChange={(e) => {
                    setFieldErrors((prev) => ({ ...prev, routeId: '', stop: '' }));
                    setFormValues((prev) => ({
                      ...prev,
                      routeId: e.target.value,
                      selectedStopKey: '',
                    }));
                  }}
                >
                  <option value="">Select an active transit route...</option>
                  {routes.map((route) => {
                    const rId = toIdString(route._id);
                    const authTag =
                      isOperator && route.operatorAuthorized === false
                        ? ' (No company trip found)'
                        : '';
                    return (
                      <option key={rId} value={rId}>
                        {route.sourceCity} → {route.destinationCity} ({(route.stops || []).length} stops){authTag}
                      </option>
                    );
                  })}
                </select>
                {fieldErrors.routeId && (
                  <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                    {fieldErrors.routeId}
                  </p>
                )}
                {routesPagination?.hasNextPage && (
                  <div style={{ marginTop: '0.4rem' }}>
                    <button
                      type="button"
                      disabled={routesLoading || isSubmitting}
                      onClick={() => onLoadMoreRoutes?.()}
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: '0.75rem', padding: '0.25rem 0.65rem' }}
                    >
                      {routesLoading ? 'Loading routes...' : 'Load More Routes'}
                    </button>
                  </div>
                )}
              </div>

              <div style={{ marginBottom: '0.9rem' }}>
                <label htmlFor="food-stop-route-stop-select" className="label">
                  Existing Route Stop <span aria-hidden="true">*</span>
                </label>
                <select
                  id="food-stop-route-stop-select"
                  className={`input ${fieldErrors.stop ? 'error' : ''}`}
                  disabled={isSubmitting || !selectedRoute}
                  value={formValues.selectedStopKey}
                  onChange={(e) => handleStopSelection(e.target.value)}
                >
                  <option value="">
                    {selectedRoute
                      ? routeStops.length > 0
                        ? 'Select a verified stop along this route...'
                        : 'No stops defined on selected route'
                      : 'Select a route first'}
                  </option>
                  {routeStops.map((stop) => {
                    const key = `${Number(stop.order)}:${String(stop.stopName || '').trim()}`;
                    return (
                      <option key={key} value={key}>
                        Stop {stop.order}: {stop.stopName} ({stop.city})
                        {Number.isFinite(Number(stop.durationOffsetMinutes))
                          ? ` · +${stop.durationOffsetMinutes} mins`
                          : ''}
                      </option>
                    );
                  })}
                </select>
                {fieldErrors.stop && (
                  <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                    {fieldErrors.stop}
                  </p>
                )}
                {matchedRouteStop && (
                  <p style={{ fontSize: '0.76rem', color: 'var(--color-text-secondary)', marginTop: '0.3rem' }}>
                    Derived City: <strong style={{ color: 'var(--color-text-primary)' }}>{matchedRouteStop.city}</strong> · Route Offset:{' '}
                    <strong style={{ color: 'var(--color-text-primary)' }}>{matchedRouteStop.durationOffsetMinutes || 0} mins</strong>
                  </p>
                )}
              </div>
            </>
          )}

          <div style={{ marginBottom: '0.9rem' }}>
            <label htmlFor="food-stop-cutoff" className="label">
              Ordering Cutoff (Minutes Before Stop) <span aria-hidden="true">*</span>
            </label>
            <input
              ref={isEdit ? firstFieldRef : undefined}
              id="food-stop-cutoff"
              type="number"
              min={STOP_CUTOFF_MIN}
              max={STOP_CUTOFF_MAX}
              step={1}
              className={`input ${fieldErrors.cutoffMinutesBeforeStop ? 'error' : ''}`}
              disabled={isSubmitting}
              value={formValues.cutoffMinutesBeforeStop}
              onChange={(e) => {
                setFieldErrors((prev) => ({ ...prev, cutoffMinutesBeforeStop: '' }));
                setFormValues((prev) => ({ ...prev, cutoffMinutesBeforeStop: e.target.value }));
              }}
            />
            <div style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', marginTop: '0.2rem' }}>
              Whole integer between {STOP_CUTOFF_MIN} and {STOP_CUTOFF_MAX} minutes.
            </div>
            {fieldErrors.cutoffMinutesBeforeStop && (
              <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                {fieldErrors.cutoffMinutesBeforeStop}
              </p>
            )}
          </div>

          <div style={{ marginBottom: '0.9rem' }}>
            <label htmlFor="food-stop-landmark" className="label">
              Landmark (Optional)
            </label>
            <input
              id="food-stop-landmark"
              type="text"
              maxLength={STOP_LANDMARK_MAX_LENGTH}
              className={`input ${fieldErrors.landmark ? 'error' : ''}`}
              disabled={isSubmitting}
              placeholder="e.g., Outside Toll Plaza Gate 2"
              value={formValues.landmark}
              onChange={(e) => {
                setFieldErrors((prev) => ({ ...prev, landmark: '' }));
                setFormValues((prev) => ({ ...prev, landmark: e.target.value }));
              }}
            />
            {fieldErrors.landmark && (
              <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                {fieldErrors.landmark}
              </p>
            )}
          </div>

          <div style={{ marginBottom: '0.95rem' }}>
            <label htmlFor="food-stop-instructions" className="label">
              Pickup Instructions (Optional)
            </label>
            <textarea
              id="food-stop-instructions"
              rows={2}
              maxLength={STOP_PICKUP_INSTRUCTIONS_MAX_LENGTH}
              className={`input ${fieldErrors.pickupInstructions ? 'error' : ''}`}
              disabled={isSubmitting}
              placeholder="e.g., Collect from Platform B Food Court counter"
              value={formValues.pickupInstructions}
              onChange={(e) => {
                setFieldErrors((prev) => ({ ...prev, pickupInstructions: '' }));
                setFormValues((prev) => ({ ...prev, pickupInstructions: e.target.value }));
              }}
            />
            {fieldErrors.pickupInstructions && (
              <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                {fieldErrors.pickupInstructions}
              </p>
            )}
          </div>

          {isEdit && (
            <div style={{ marginBottom: '1.1rem' }}>
              <label
                htmlFor="food-stop-active-checkbox"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.86rem',
                  cursor: isSubmitting ? 'not-allowed' : 'pointer',
                }}
              >
                <input
                  id="food-stop-active-checkbox"
                  type="checkbox"
                  disabled={isSubmitting}
                  checked={formValues.isActive}
                  onChange={(e) =>
                    setFormValues((prev) => ({ ...prev, isActive: e.target.checked }))
                  }
                />
                <span>Active for new food partner &amp; trip assignments</span>
              </label>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => onClose?.()}
              className="btn btn-secondary btn-sm"
            >
              Cancel
            </button>
            <button type="submit" disabled={isSubmitting} className="btn btn-primary btn-sm">
              {isSubmitting ? 'Saving...' : isEdit ? 'Save Stop Changes' : 'Create Food Stop'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
