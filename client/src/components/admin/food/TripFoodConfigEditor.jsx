import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import {
  AlertCircle,
  AlertTriangle,
  Bus,
  Calendar,
  CheckCircle2,
  Clock,
  Info,
  MapPin,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import {
  getTripById,
  listFoodStops,
  updateTripFoodConfig,
} from '../../../services/foodManagementApi';
import { createManagementAsyncCoordinator } from '../../../utils/foodManagementController';
import { normalizeManagementPagination } from '../../../utils/foodManagementHelpers';
import { mergeUniqueById } from '../../../utils/foodCatalogController';
import { toIdString } from '../../../utils/foodOrderHelpers';
import {
  buildTripConfigComparison,
  buildTripConfigScopeKey,
  extractSavedTripFoodConfig,
  getTripConfigLifecycleInfo,
  isTripConfigDirty,
  resolveTripOwnership,
  validateTripFoodConfigDraft,
  executeTripFoodConfigSave,
} from '../../../utils/tripFoodConfigController';
import CatalogConfirmModal from './CatalogConfirmModal';

const STOPS_PAGE_LIMIT = 20;

const formatTripDate = (dateVal) => {
  if (!dateVal) return 'Date unavailable';
  try {
    return new Date(dateVal).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return String(dateVal);
  }
};

export default function TripFoodConfigEditor({
  user,
  initialTrip,
  onTripUpdated,
  onDirtyChange,
}) {
  const tripId = toIdString(initialTrip?._id);
  const initialRouteId = toIdString(initialTrip?.routeId);

  const [authoritativeTrip, setAuthoritativeTrip] = useState(initialTrip || null);
  const resolvedRouteId = toIdString(authoritativeTrip?.routeId) || initialRouteId;
  const scopeKey = buildTripConfigScopeKey(user, tripId, resolvedRouteId);

  const coordinator = useMemo(
    () => createManagementAsyncCoordinator(scopeKey),
    // Recreated only when trip/user changes (via parent key); route updates use setScope below
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tripId, toIdString(user?._id), user?.role]
  );

  useEffect(() => {
    coordinator.activate(scopeKey);
    return () => {
      coordinator.deactivate();
    };
  }, [coordinator, scopeKey]);

  useEffect(() => {
    coordinator.setScope(scopeKey);
  }, [coordinator, scopeKey]);

  const initialSaved = useMemo(() => extractSavedTripFoodConfig(initialTrip), [initialTrip]);

  const [tripLoading, setTripLoading] = useState(true);
  const [tripLoadError, setTripLoadError] = useState('');
  const [refreshWarning, setRefreshWarning] = useState('');

  const [savedConfig, setSavedConfig] = useState(initialSaved);
  const [draftConfig, setDraftConfig] = useState(initialSaved);

  const [stopsState, setStopsState] = useState({
    loading: Boolean(resolvedRouteId),
    loaded: false,
    items: [],
    pagination: normalizeManagementPagination(null, { fallbackLimit: STOPS_PAGE_LIMIT }),
    error: '',
  });

  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');

  const [uncertainState, setUncertainState] = useState({
    needsVerification: false,
    intendedPayload: null,
    message: '',
    comparisonMessage: '',
  });

  const [disableModal, setDisableModal] = useState({
    open: false,
    triggerEl: null,
  });

  const isDirtyRef = useRef(false);
  const applyDraftUpdate = useCallback(
    (nextDraftOrFn, nextSavedOverride = null) => {
      setDraftConfig((prev) => {
        const next = typeof nextDraftOrFn === 'function' ? nextDraftOrFn(prev) : nextDraftOrFn;
        const dirty = isTripConfigDirty(nextSavedOverride || savedConfig, next);
        isDirtyRef.current = dirty;
        onDirtyChange?.(dirty);
        return next;
      });
    },
    [onDirtyChange, savedConfig]
  );

  const loadRouteStopsPage = useCallback(
    async ({ routeId, page = 1, append = false, signal } = {}) => {
      if (!routeId) {
        setStopsState({
          loading: false,
          loaded: true,
          items: [],
          pagination: normalizeManagementPagination(null, { fallbackLimit: STOPS_PAGE_LIMIT }),
          error: 'Trip route identifier is unavailable.',
        });
        return;
      }

      if (append) {
        setStopsState((prev) => ({ ...prev, loading: true, error: '' }));
      }

      const targetScope = buildTripConfigScopeKey(user, tripId, routeId);
      const res = await coordinator.runRead({
        scopeKey: targetScope,
        channel: 'trip-food-stops',
        signal,
        fetchFn: ({ signal: s }) =>
          listFoodStops({ routeId, page, limit: STOPS_PAGE_LIMIT }, { signal: s }),
      });

      if (!res.ok) {
        if (res.kind === 'error') {
          setStopsState((prev) => ({
            ...prev,
            loading: false,
            error: res.message || 'Unable to load route food stops.',
          }));
        } else if (!res.supersededByNewerRead && coordinator.isCurrent(targetScope)) {
          setStopsState((prev) => ({ ...prev, loading: false }));
        }
        return;
      }

      const incoming = Array.isArray(res.data?.foodStops) ? res.data.foodStops : [];
      const pagination = normalizeManagementPagination(res.data?.pagination, {
        fallbackLimit: STOPS_PAGE_LIMIT,
      });

      setStopsState((prev) => ({
        loading: false,
        loaded: true,
        items: append ? mergeUniqueById(prev.items, incoming) : incoming,
        pagination,
        error: '',
      }));
    },
    [coordinator, tripId, user]
  );

  const loadAuthoritativeTrip = useCallback(
    async ({ preserveUnsavedIfDirty = false, verifyUncertainIntended = null, signal } = {}) => {
      if (!tripId) return;
      setTripLoadError('');
      setRefreshWarning('');

      const reqScope = buildTripConfigScopeKey(user, tripId, resolvedRouteId);
      const res = await coordinator.runRead({
        scopeKey: reqScope,
        channel: 'trip-detail',
        signal,
        fetchFn: ({ signal: s }) => getTripById(tripId, { signal: s }),
      });

      if (!res.ok) {
        if (res.kind === 'error') {
          setTripLoading(false);
          setTripLoadError(res.message || 'Unable to load authoritative trip configuration.');
        } else if (!res.supersededByNewerRead && coordinator.isCurrent(reqScope)) {
          setTripLoading(false);
        }
        return;
      }

      const freshTrip = res.data?.trip;
      if (!freshTrip) {
        setTripLoading(false);
        setTripLoadError('Trip record not found in server response.');
        return;
      }

      const freshRouteId = toIdString(freshTrip.routeId);
      const freshScope = buildTripConfigScopeKey(user, tripId, freshRouteId);
      coordinator.setScope(freshScope);

      const freshSaved = extractSavedTripFoodConfig(freshTrip);
      setAuthoritativeTrip(freshTrip);
      setSavedConfig(freshSaved);
      setTripLoading(false);
      onTripUpdated?.(freshTrip);

      if (verifyUncertainIntended) {
        const comparison = buildTripConfigComparison(verifyUncertainIntended, freshTrip);
        if (comparison.status === 'matched') {
          setDraftConfig(freshSaved);
          isDirtyRef.current = false;
          onDirtyChange?.(false);
          setUncertainState({
            needsVerification: false,
            intendedPayload: null,
            message: '',
            comparisonMessage:
              'Verified from server: Your intended food configuration is already saved.',
          });
          setSaveNotice('Server state verified and synchronized.');
        } else {
          setUncertainState({
            needsVerification: false,
            intendedPayload: null,
            message: '',
            comparisonMessage:
              'Verified from server: Saved configuration differs from your last attempt. Review below before saving again.',
          });
        }
      } else if (!preserveUnsavedIfDirty || !isDirtyRef.current) {
        setDraftConfig(freshSaved);
        isDirtyRef.current = false;
        onDirtyChange?.(false);
      }

      await loadRouteStopsPage({
        routeId: freshRouteId,
        page: 1,
        append: false,
        signal,
      });
    },
    [
      coordinator,
      loadRouteStopsPage,
      onDirtyChange,
      onTripUpdated,
      resolvedRouteId,
      tripId,
      user,
    ]
  );

  useEffect(() => {
    const controller = new AbortController();
    const init = async () => {
      await loadAuthoritativeTrip({ signal: controller.signal });
    };
    init();
    return () => controller.abort();
    // Intentionally triggers once per mounted trip workspace key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tripId]);

  const ownership = resolveTripOwnership(user, authoritativeTrip);
  const lifecycle = getTripConfigLifecycleInfo(authoritativeTrip);
  const isEditable =
    !tripLoading &&
    ownership.allowed &&
    lifecycle.canConfigure &&
    !isSaving;

  const validation = validateTripFoodConfigDraft({
    trip: authoritativeTrip,
    draftConfig,
    loadedStops: stopsState.items,
    hasMoreStops: stopsState.pagination.hasNextPage,
    stopsLoaded: stopsState.loaded,
  });

  const {
    selectableActiveStops,
    blockingReferences,
    notYetLoadedReferences,
  } = validation.refSummary;

  const dirty = isTripConfigDirty(savedConfig, draftConfig);
  const mutationLocked = coordinator.isLocked(`trip-food-config:${tripId}`);

  const handleToggleEnabled = (enabledVal) => {
    if (!isEditable || uncertainState.needsVerification) return;
    setSaveError('');
    setSaveNotice('');
    setUncertainState((prev) => ({ ...prev, comparisonMessage: '' }));
    applyDraftUpdate((prev) => ({
      ...prev,
      foodPreorderEnabled: enabledVal,
    }));
  };

  const handleToggleStopId = (stopId) => {
    if (!isEditable || uncertainState.needsVerification || !draftConfig.foodPreorderEnabled) {
      return;
    }
    setSaveError('');
    setSaveNotice('');
    setUncertainState((prev) => ({ ...prev, comparisonMessage: '' }));
    applyDraftUpdate((prev) => {
      const exists = prev.enabledFoodStopIds.includes(stopId);
      const nextIds = exists
        ? prev.enabledFoodStopIds.filter((id) => id !== stopId)
        : [...prev.enabledFoodStopIds, stopId];
      return {
        ...prev,
        enabledFoodStopIds: nextIds,
      };
    });
  };

  const handleRemoveStopReference = (stopId) => {
    if (!isEditable || uncertainState.needsVerification) return;
    setSaveError('');
    setSaveNotice('');
    applyDraftUpdate((prev) => ({
      ...prev,
      enabledFoodStopIds: prev.enabledFoodStopIds.filter((id) => id !== stopId),
    }));
  };

  const handleDiscardChanges = () => {
    if (isSaving) return;
    setSaveError('');
    setSaveNotice('');
    setUncertainState({
      needsVerification: false,
      intendedPayload: null,
      message: '',
      comparisonMessage: '',
    });
    setDraftConfig(savedConfig);
    isDirtyRef.current = false;
    onDirtyChange?.(false);
  };

  const handleRefreshAll = async () => {
    if (isSaving) return;
    setSaveError('');
    setSaveNotice('');
    setTripLoading(true);
    await loadAuthoritativeTrip({
      preserveUnsavedIfDirty: !uncertainState.needsVerification,
      verifyUncertainIntended: uncertainState.needsVerification
        ? uncertainState.intendedPayload
        : null,
    });
  };

  const performSave = async () => {
    if (
      !isEditable ||
      !dirty ||
      !validation.isValid ||
      uncertainState.needsVerification ||
      mutationLocked
    ) {
      return;
    }

    setDisableModal({ open: false, triggerEl: null });
    setIsSaving(true);
    setSaveError('');
    setSaveNotice('');
    setRefreshWarning('');

    const res = await executeTripFoodConfigSave({
      coordinator,
      scopeKey,
      lockKey: `trip-food-config:${tripId}`,
      user,
      trip: authoritativeTrip,
      draftConfig,
      loadedStops: stopsState.items,
      hasMoreStops: stopsState.pagination.hasNextPage,
      stopsLoaded: stopsState.loaded,
      updateTripFoodConfigFn: updateTripFoodConfig,
      getTripByIdFn: getTripById,
    });

    if (res.kind === 'stale_scope') {
      return;
    }

    setIsSaving(false);

    if (res.kind === 'blocked_in_flight') {
      return;
    }

    if (!res.ok) {
      if (res.uncertainOutcome) {
        setUncertainState({
          needsVerification: true,
          intendedPayload: res.intendedPayload || validation.payload,
          message:
            res.message ||
            'Update outcome is uncertain due to a server or network interruption. This change may already have been saved.',
          comparisonMessage: '',
        });
        toast.error('Save outcome uncertain. Refresh authoritative trip state to verify.');
      } else {
        setSaveError(res.message || 'Failed to update trip food pre-order configuration.');
        toast.error(res.message || 'Failed to update configuration.');
        if (res.status === 409) {
          await loadAuthoritativeTrip({ preserveUnsavedIfDirty: true });
        }
      }
      return;
    }

    // Mutation committed cleanly on backend
    const committedTrip = res.refreshedTrip || res.data?.trip;
    const committedConfig = extractSavedTripFoodConfig(committedTrip || res.intendedPayload);
    setSavedConfig(committedConfig);
    setDraftConfig(committedConfig);
    isDirtyRef.current = false;
    onDirtyChange?.(false);

    if (res.refreshedTrip) {
      setAuthoritativeTrip(res.refreshedTrip);
      onTripUpdated?.(res.refreshedTrip);
      setSaveNotice('Trip food pre-order configuration saved and verified.');
      toast.success('Trip food configuration saved.');
    } else {
      // Merge unpopulated PATCH result carefully without dropping populated route/bus/operator labels
      setAuthoritativeTrip((prev) => ({
        ...(prev || {}),
        foodPreorderEnabled: committedConfig.foodPreorderEnabled,
        enabledFoodStopIds: committedConfig.enabledFoodStopIds,
      }));
      onTripUpdated?.({
        ...(authoritativeTrip || {}),
        foodPreorderEnabled: committedConfig.foodPreorderEnabled,
        enabledFoodStopIds: committedConfig.enabledFoodStopIds,
      });
      setRefreshWarning(
        res.refreshError ||
          'Configuration was saved, but the follow-up trip refresh failed. Click Refresh Trip to reload latest server details.'
      );
      toast.success('Configuration saved (trip refresh incomplete).');
    }
  };

  const handleSaveClick = (event) => {
    if (
      !isEditable ||
      !dirty ||
      !validation.isValid ||
      uncertainState.needsVerification
    ) {
      return;
    }
    if (savedConfig.foodPreorderEnabled === true && draftConfig.foodPreorderEnabled === false) {
      setDisableModal({ open: true, triggerEl: event.currentTarget });
      return;
    }
    performSave();
  };

  if (!authoritativeTrip) {
    return null;
  }

  const routeObj =
    authoritativeTrip.routeId && typeof authoritativeTrip.routeId === 'object'
      ? authoritativeTrip.routeId
      : null;
  const busObj =
    authoritativeTrip.busId && typeof authoritativeTrip.busId === 'object'
      ? authoritativeTrip.busId
      : null;
  const operatorObj =
    authoritativeTrip.operatorId && typeof authoritativeTrip.operatorId === 'object'
      ? authoritativeTrip.operatorId
      : null;

  const selectedSet = new Set(draftConfig.enabledFoodStopIds);

  return (
    <section
      aria-labelledby="trip-food-editor-heading"
      className="card"
      style={{
        background: 'var(--color-bg-secondary)',
        display: 'flex',
        flexDirection: 'column',
        gap: '1.25rem',
      }}
    >
      {/* Header & Refresh */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: '0.85rem',
          paddingBottom: '1rem',
          borderBottom: '1px solid var(--color-border)',
        }}
      >
        <div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem', marginBottom: '0.35rem' }}>
            <h2 id="trip-food-editor-heading" style={{ fontSize: '1.2rem', fontWeight: 700, margin: 0 }}>
              {routeObj
                ? `${routeObj.sourceCity || 'Origin'} -> ${routeObj.destinationCity || 'Destination'}`
                : 'Selected Trip Food Configuration'}
            </h2>
            <span className={`badge ${lifecycle.badgeClass}`} style={{ textTransform: 'capitalize' }}>
              {lifecycle.status}
            </span>
            {dirty && (
              <span className="badge badge-gold">Unsaved Changes</span>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '0.85rem',
              fontSize: '0.82rem',
              color: 'var(--color-text-secondary)',
            }}
          >
            <span>
              Trip ID: <code>{authoritativeTrip.tripCode || tripId}</code>
            </span>
            {busObj && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                <Bus size={13} aria-hidden="true" />
                {busObj.name || 'Bus'} {busObj.busNumber ? `(${busObj.busNumber})` : ''}
              </span>
            )}
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
              <Calendar size={13} aria-hidden="true" />
              {formatTripDate(authoritativeTrip.departureDate)} · {authoritativeTrip.departureTime || '--:--'}
            </span>
            <span>
              Operator:{' '}
              <strong style={{ color: 'var(--color-text-primary)' }}>
                {operatorObj?.name || ownership.operatorId || 'Unknown'}
              </strong>
            </span>
          </div>
        </div>

        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={handleRefreshAll}
          disabled={tripLoading || isSaving}
        >
          <RefreshCw size={14} aria-hidden="true" />
          <span>{tripLoading ? 'Refreshing...' : 'Refresh Trip'}</span>
        </button>
      </div>

      {/* Authoritative Load State / Warnings */}
      {tripLoading && (
        <div role="status" style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>
          Loading authoritative trip configuration and route food stops...
        </div>
      )}

      {tripLoadError && (
        <div
          role="alert"
          style={{
            padding: '0.85rem 1rem',
            borderRadius: '10px',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            background: 'rgba(239, 68, 68, 0.08)',
            color: '#fca5a5',
            fontSize: '0.85rem',
            display: 'flex',
            gap: '0.6rem',
            alignItems: 'center',
          }}
        >
          <AlertCircle size={16} aria-hidden="true" />
          <span>{tripLoadError}</span>
        </div>
      )}

      {refreshWarning && (
        <div
          role="status"
          style={{
            padding: '0.85rem 1rem',
            borderRadius: '10px',
            border: '1px solid rgba(234, 179, 8, 0.35)',
            background: 'rgba(234, 179, 8, 0.08)',
            color: '#fde047',
            fontSize: '0.84rem',
          }}
        >
          {refreshWarning}
        </div>
      )}

      {/* Uncertain Mutation Recovery Banner */}
      {uncertainState.needsVerification && (
        <div
          role="alert"
          style={{
            padding: '1rem',
            borderRadius: '10px',
            border: '1px solid rgba(234, 179, 8, 0.45)',
            background: 'rgba(234, 179, 8, 0.1)',
            color: '#fef08a',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.65rem',
            fontSize: '0.85rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 700 }}>
            <AlertTriangle size={16} aria-hidden="true" />
            <span>Configuration Outcome Uncertain — Verification Required</span>
          </div>
          <p style={{ margin: 0, color: '#fef9c3' }}>{uncertainState.message}</p>
          <div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={handleRefreshAll}
              disabled={tripLoading}
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Refresh &amp; Compare Server State</span>
            </button>
          </div>
        </div>
      )}

      {uncertainState.comparisonMessage && !uncertainState.needsVerification && (
        <div
          role="status"
          style={{
            padding: '0.8rem 1rem',
            borderRadius: '10px',
            border: '1px solid rgba(20, 184, 166, 0.35)',
            background: 'rgba(20, 184, 166, 0.08)',
            color: '#99f6e4',
            fontSize: '0.84rem',
          }}
        >
          {uncertainState.comparisonMessage}
        </div>
      )}

      {/* Authorization / Lifecycle Lock Explanations */}
      {!ownership.allowed && (
        <div
          role="alert"
          style={{
            padding: '0.9rem 1rem',
            borderRadius: '10px',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            background: 'rgba(239, 68, 68, 0.08)',
            color: '#fca5a5',
            fontSize: '0.85rem',
            display: 'flex',
            gap: '0.55rem',
            alignItems: 'center',
          }}
        >
          <ShieldAlert size={16} aria-hidden="true" />
          <span>{ownership.reason}</span>
        </div>
      )}

      {ownership.allowed && !lifecycle.canConfigure && (
        <div
          role="status"
          style={{
            padding: '0.9rem 1rem',
            borderRadius: '10px',
            border: '1px solid rgba(234, 179, 8, 0.35)',
            background: 'rgba(234, 179, 8, 0.08)',
            color: '#fde047',
            fontSize: '0.85rem',
            display: 'flex',
            gap: '0.55rem',
            alignItems: 'center',
          }}
        >
          <AlertTriangle size={16} aria-hidden="true" />
          <span>{lifecycle.reason}</span>
        </div>
      )}

      {/* Authoritative Current Saved Summary */}
      <div
        style={{
          padding: '0.85rem 1rem',
          borderRadius: '10px',
          background: 'var(--color-bg-primary)',
          border: '1px solid var(--color-border)',
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.75rem',
          fontSize: '0.84rem',
        }}
      >
        <div>
          <span style={{ color: 'var(--color-text-secondary)' }}>Authoritative Saved State: </span>
          <strong style={{ color: savedConfig.foodPreorderEnabled ? 'var(--color-accent-light)' : 'var(--color-text-primary)' }}>
            {savedConfig.foodPreorderEnabled ? 'Enabled' : 'Disabled'}
          </strong>
          {savedConfig.foodPreorderEnabled && (
            <span style={{ color: 'var(--color-text-secondary)' }}>
              {' '}· {savedConfig.enabledFoodStopIds.length} configured food stop
              {savedConfig.enabledFoodStopIds.length === 1 ? '' : 's'}
            </span>
          )}
        </div>
        <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
          Pay-at-pickup only · Disabling clears stop IDs on this trip without cancelling existing orders
        </span>
      </div>

      {/* Explicit Enable/Disable Radio Group */}
      <fieldset
        disabled={!isEditable || uncertainState.needsVerification}
        style={{
          border: '1px solid var(--color-border)',
          borderRadius: '10px',
          padding: '1rem',
          margin: 0,
        }}
      >
        <legend style={{ fontSize: '0.88rem', fontWeight: 700, padding: '0 0.4rem' }}>
          Trip Food Pre-Order Status
        </legend>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.25rem', marginTop: '0.35rem' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', cursor: isEditable ? 'pointer' : 'not-allowed', fontSize: '0.9rem' }}>
            <input
              type="radio"
              name={`trip-food-enabled-${tripId}`}
              checked={draftConfig.foodPreorderEnabled === false}
              onChange={() => handleToggleEnabled(false)}
            />
            <span>Disabled (default)</span>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', cursor: isEditable ? 'pointer' : 'not-allowed', fontSize: '0.9rem' }}>
            <input
              type="radio"
              name={`trip-food-enabled-${tripId}`}
              checked={draftConfig.foodPreorderEnabled === true}
              onChange={() => handleToggleEnabled(true)}
            />
            <span>Enabled for selected active stops on this route</span>
          </label>
        </div>

        {savedConfig.foodPreorderEnabled === true && draftConfig.foodPreorderEnabled === false && (
          <p style={{ marginTop: '0.65rem', marginBottom: 0, fontSize: '0.8rem', color: '#fde047' }}>
            Saving with Food Pre-Order Disabled clears `enabledFoodStopIds` on this trip (`[]`) and blocks new passenger food orders. Existing placed food orders remain active unless cancelled separately.
          </p>
        )}
      </fieldset>

      {/* Problematic / Non-Active / Unloaded / Unresolved Stop References */}
      {(blockingReferences.length > 0 || notYetLoadedReferences.length > 0) && (
        <div
          role="region"
          aria-label="Existing configured stop warnings"
          style={{
            padding: '0.9rem 1rem',
            borderRadius: '10px',
            border: '1px solid rgba(234, 179, 8, 0.35)',
            background: 'rgba(234, 179, 8, 0.06)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.55rem',
          }}
        >
          <div style={{ fontSize: '0.86rem', fontWeight: 700, color: '#fde047' }}>
            Configured Food Stop Notices ({blockingReferences.length + notYetLoadedReferences.length})
          </div>
          {[...blockingReferences, ...notYetLoadedReferences].map((ref) => (
            <div
              key={ref.id}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.6rem',
                padding: '0.55rem 0.75rem',
                borderRadius: '8px',
                background: 'var(--color-bg-primary)',
                border: '1px solid var(--color-border)',
                fontSize: '0.82rem',
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <strong>{ref.label}</strong>
                  <span className={ref.kind === 'not_yet_loaded' ? 'badge badge-gold' : 'badge badge-red'}>
                    {ref.kind === 'confirmed_inactive'
                      ? 'Inactive Stop'
                      : ref.kind === 'invalid_route'
                        ? 'Wrong Route'
                        : ref.kind === 'not_yet_loaded'
                          ? 'Not Yet Loaded'
                          : 'Unresolved Reference'}
                  </span>
                </div>
                <div style={{ color: 'var(--color-text-secondary)', marginTop: '0.2rem' }}>
                  {ref.message}
                </div>
              </div>

              {isEditable && !uncertainState.needsVerification && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleRemoveStopReference(ref.id)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>Remove</span>
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Route-Specific Active Food Stops Selection */}
      <fieldset
        disabled={!isEditable || !draftConfig.foodPreorderEnabled || uncertainState.needsVerification}
        style={{
          border: '1px solid var(--color-border)',
          borderRadius: '10px',
          padding: '1rem',
          margin: 0,
        }}
      >
        <legend style={{ fontSize: '0.88rem', fontWeight: 700, padding: '0 0.4rem' }}>
          Eligible Active Route Food Stops ({draftConfig.enabledFoodStopIds.length} selected)
        </legend>

        <p style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', marginTop: '0.2rem', marginBottom: '0.85rem' }}>
          <Info size={13} style={{ verticalAlign: 'text-bottom', marginRight: '0.3rem' }} aria-hidden="true" />
          Only active food stops mapped to this trip route are eligible. Enabling a stop permits passenger selection at that stop only if at least one active partner is accepting orders with available menu items.
        </p>

        {stopsState.error && (
          <div role="alert" style={{ color: '#fca5a5', fontSize: '0.84rem', marginBottom: '0.75rem' }}>
            {stopsState.error}
          </div>
        )}

        {stopsState.loading && stopsState.items.length === 0 ? (
          <div role="status" style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>
            Loading route food stops...
          </div>
        ) : selectableActiveStops.length === 0 ? (
          <div
            style={{
              padding: '1rem',
              borderRadius: '8px',
              background: 'var(--color-bg-primary)',
              border: '1px dashed var(--color-border-light)',
              fontSize: '0.84rem',
              color: 'var(--color-text-secondary)',
            }}
          >
            No active food stops found on this route. Create or activate stops in Food Catalog Management before enabling food pre-order here.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            {selectableActiveStops.map((stop) => {
              const id = toIdString(stop._id);
              const checked = selectedSet.has(id);
              return (
                <label
                  key={id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '0.75rem',
                    padding: '0.8rem 0.95rem',
                    borderRadius: '10px',
                    border: '1px solid',
                    borderColor: checked ? 'var(--color-accent-light)' : 'var(--color-border)',
                    background: checked ? 'rgba(20, 184, 166, 0.06)' : 'var(--color-bg-primary)',
                    cursor:
                      isEditable && draftConfig.foodPreorderEnabled && !uncertainState.needsVerification
                        ? 'pointer'
                        : 'not-allowed',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => handleToggleStopId(id)}
                    style={{ marginTop: '0.2rem' }}
                  />
                  <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.45rem' }}>
                      <strong style={{ fontSize: '0.92rem' }}>{stop.stopName}</strong>
                      <span className="badge badge-gold">Stop #{stop.stopOrder}</span>
                      <span className="badge badge-green">Active</span>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '0.85rem',
                        fontSize: '0.79rem',
                        color: 'var(--color-text-secondary)',
                        marginTop: '0.3rem',
                      }}
                    >
                      {stop.city && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                          <MapPin size={12} aria-hidden="true" />
                          {stop.city}
                        </span>
                      )}
                      <span>Cutoff: {stop.cutoffMinutesBeforeStop} min before stop</span>
                      {Number(stop.estimatedDurationOffsetMinutes) > 0 && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                          <Clock size={12} aria-hidden="true" />
                          Schedule-based offset: +{stop.estimatedDurationOffsetMinutes} min
                        </span>
                      )}
                    </div>

                    {(stop.landmark || stop.pickupInstructions) && (
                      <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
                        {stop.landmark && <span>Landmark: {stop.landmark}. </span>}
                        {stop.pickupInstructions && <span>Pickup: {stop.pickupInstructions}</span>}
                      </div>
                    )}
                  </div>
                </label>
              );
            })}
          </div>
        )}

        {stopsState.pagination.hasNextPage && (
          <div style={{ marginTop: '0.85rem' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={stopsState.loading}
              onClick={() =>
                loadRouteStopsPage({
                  routeId: resolvedRouteId,
                  page: stopsState.pagination.page + 1,
                  append: true,
                })
              }
            >
              {stopsState.loading
                ? 'Loading More Stops...'
                : `Load More Route Stops (Loaded ${stopsState.items.length} of ${stopsState.pagination.total})`}
            </button>
          </div>
        )}
      </fieldset>

      {/* Inline Validation / Save Messages */}
      {(validation.errors.enabledFoodStopIds ||
        validation.errors.tripStatus ||
        saveError) && (
        <div
          role="alert"
          style={{
            padding: '0.8rem 1rem',
            borderRadius: '10px',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            background: 'rgba(239, 68, 68, 0.08)',
            color: '#fca5a5',
            fontSize: '0.84rem',
          }}
        >
          {saveError ||
            validation.errors.tripStatus ||
            validation.errors.enabledFoodStopIds}
        </div>
      )}

      {saveNotice && (
        <div
          role="status"
          style={{
            padding: '0.8rem 1rem',
            borderRadius: '10px',
            border: '1px solid rgba(20, 184, 166, 0.35)',
            background: 'rgba(20, 184, 166, 0.08)',
            color: '#99f6e4',
            fontSize: '0.84rem',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          <CheckCircle2 size={15} aria-hidden="true" />
          <span>{saveNotice}</span>
        </div>
      )}

      {/* Action Buttons */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.75rem',
          paddingTop: '0.75rem',
          borderTop: '1px solid var(--color-border)',
        }}
      >
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={handleDiscardChanges}
          disabled={!dirty || isSaving}
        >
          <RotateCcw size={14} aria-hidden="true" />
          <span>Discard Changes</span>
        </button>

        <button
          type="button"
          className="btn btn-primary"
          onClick={handleSaveClick}
          disabled={
            !isEditable ||
            !dirty ||
            !validation.isValid ||
            uncertainState.needsVerification ||
            mutationLocked
          }
        >
          <Save size={15} aria-hidden="true" />
          <span>{isSaving ? 'Saving Configuration...' : 'Save Configuration'}</span>
        </button>
      </div>

      {/* Confirmation Dialog when disabling an already-enabled trip */}
      <CatalogConfirmModal
        open={disableModal.open}
        title="Disable Food Pre-Order on This Trip?"
        description="You are disabling food pre-ordering for this scheduled journey."
        warningNote="Disabling clears the saved enabled food stop IDs (`[]`) on this trip and blocks new food orders. Existing passenger food orders already placed on this trip are NOT automatically cancelled or refunded."
        confirmLabel="Confirm Disable"
        confirmVariant="btn-danger"
        isSubmitting={isSaving}
        triggerEl={disableModal.triggerEl}
        onConfirm={performSave}
        onCancel={() => setDisableModal({ open: false, triggerEl: null })}
      />
    </section>
  );
}
