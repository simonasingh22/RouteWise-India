import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Play,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { reconcileFoodOrders } from '../../../services/foodManagementApi';
import {
  RECONCILE_BATCH_SIZE_DEFAULT,
  RECONCILE_BATCH_SIZE_MAX,
  RECONCILE_MAX_DURATION_MS_DEFAULT,
  RECONCILE_MAX_DURATION_MS_MAX,
  RECONCILE_MAX_PAGES_DEFAULT,
  RECONCILE_MAX_PAGES_MAX,
} from '../../../utils/foodManagementHelpers';
import { toIdString } from '../../../utils/foodOrderHelpers';
import {
  ORDER_LOCK_PREFIX,
  RECONCILE_LOCK_KEY,
  buildInitialReconcileRequest,
  executeReconciliationStep,
} from '../../../utils/foodOrderOperationsController';
import CatalogConfirmModal from './CatalogConfirmModal';

export default function FoodReconciliationPanel({
  user,
  scopeKey,
  coordinator,
  loadedOrders = [],
  loadedTrips = [],
  onRefreshOrders,
  ordersBusy = false,
  onRunningChange,
}) {
  const isAdmin = user?.role === 'admin';
  const [expanded, setExpanded] = useState(false);

  const [formInputs, setFormInputs] = useState({
    bookingId: '',
    tripId: '',
    batchSize: String(RECONCILE_BATCH_SIZE_DEFAULT),
    maxPages: String(RECONCILE_MAX_PAGES_DEFAULT),
    maxDurationMs: String(RECONCILE_MAX_DURATION_MS_DEFAULT),
  });

  const [formError, setFormError] = useState('');
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState('');
  const [partialUncertainMsg, setPartialUncertainMsg] = useState('');
  const [refreshError, setRefreshError] = useState('');

  const [activeResult, setActiveResult] = useState(null);
  // Snapshot of the exact scope & budget that started activeResult so scope edits invalidate cursors
  const [snapshot, setSnapshot] = useState(null);

  const [globalConfirmModal, setGlobalConfirmModal] = useState({
    open: false,
    pendingPlan: null,
    triggerEl: null,
  });

  const knownBookingOptions = useMemo(() => {
    const map = new Map();
    for (const ord of loadedOrders) {
      const bId = toIdString(ord?.bookingId);
      if (!bId || map.has(bId)) continue;
      const pnr = typeof ord.bookingId === 'object' && ord.bookingId?.pnr ? ord.bookingId.pnr : bId.slice(-8);
      map.set(bId, `${pnr} (${bId})`);
    }
    return Array.from(map.entries());
  }, [loadedOrders]);

  const knownTripOptions = useMemo(() => {
    const map = new Map();
    for (const tr of loadedTrips) {
      const tId = toIdString(tr?._id);
      if (!tId || map.has(tId)) continue;
      map.set(tId, tr.tripCode ? `${tr.tripCode} (${tId.slice(-6)})` : tId);
    }
    for (const ord of loadedOrders) {
      const tId = toIdString(ord?.tripId);
      if (!tId || map.has(tId)) continue;
      map.set(tId, `From Order (${tId})`);
    }
    return Array.from(map.entries());
  }, [loadedOrders, loadedTrips]);

  const currentScopeToken = `${scopeKey}|b:${formInputs.bookingId.trim()}|t:${formInputs.tripId.trim()}`;
  const isSnapshotValid = Boolean(snapshot && snapshot.token === currentScopeToken);

  const updateInput = (field, value) => {
    setFormError('');
    setRunError('');
    setPartialUncertainMsg('');
    setFormInputs((prev) => ({ ...prev, [field]: value }));
  };

  const runStep = async ({ payload, scopeObj, budgetObj, tokenSnapshot }) => {
    setRunning(true);
    onRunningChange?.(true);
    setRunError('');
    setPartialUncertainMsg('');
    setRefreshError('');

    const res = await executeReconciliationStep({
      coordinator,
      scopeKey,
      snapshotScopeKey: tokenSnapshot === currentScopeToken ? scopeKey : 'changed',
      lockKey: RECONCILE_LOCK_KEY,
      requestPayload: payload,
      currentScope: scopeObj,
      budget: budgetObj,
      reconcileFn: reconcileFoodOrders,
      refreshFn: onRefreshOrders,
    });

    if (res.kind === 'stale_scope') {
      if (coordinator.isCurrent(scopeKey)) {
        setRunning(false);
        onRunningChange?.(false);
        setActiveResult(null);
        setSnapshot(null);
      }
      return;
    }

    setRunning(false);
    onRunningChange?.(false);

    if (res.kind === 'blocked_in_flight') {
      return;
    }

    if (res.kind === 'blocked_conflict') {
      setRunError(res.message);
      toast.error(res.message);
      return;
    }

    if (!res.ok) {
      if (res.partialWorkUncertain) {
        setPartialUncertainMsg(
          `${res.message || 'Connection interrupted during reconciliation.'} Partial cancellation work may already have been committed on the server. Do not guess a cursor—refresh orders and run a fresh scoped sweep if unresolved orders remain.`
        );
        setActiveResult(null);
        toast.error('Reconciliation interrupted; outcome uncertain.');
      } else {
        setRunError(res.message || 'Food order reconciliation failed.');
        toast.error(res.message || 'Reconciliation failed.');
      }
      return;
    }

    setSnapshot({ token: tokenSnapshot, scope: scopeObj, budget: budgetObj });
    setActiveResult(res.summary);

    if (res.refreshError) {
      setRefreshError(res.refreshError);
    }

    if (res.summary?.resolution?.isComplete) {
      toast.success('Food order reconciliation sweep complete.');
    } else if (res.summary?.resolution?.requiresCallerAction) {
      toast('Reconciliation batch processed — continuation step required.', { icon: '⚠️' });
    }
  };

  const handleStartSweep = (event) => {
    if (
      running ||
      ordersBusy ||
      coordinator.isLocked(RECONCILE_LOCK_KEY) ||
      coordinator.hasLockedPrefix(ORDER_LOCK_PREFIX)
    ) {
      return;
    }

    const plan = buildInitialReconcileRequest({
      isAdmin,
      bookingId: formInputs.bookingId,
      tripId: formInputs.tripId,
      batchSize: formInputs.batchSize,
      maxPages: formInputs.maxPages,
      maxDurationMs: formInputs.maxDurationMs,
    });

    if (!plan.valid) {
      setFormError(plan.error);
      return;
    }

    setFormError('');
    if (plan.requiresGlobalConfirmation) {
      setGlobalConfirmModal({
        open: true,
        pendingPlan: plan,
        triggerEl: event.currentTarget,
      });
      return;
    }

    runStep({
      payload: plan.payload,
      scopeObj: plan.scope,
      budgetObj: plan.budget,
      tokenSnapshot: currentScopeToken,
    });
  };

  const handleConfirmGlobalSweep = () => {
    const plan = globalConfirmModal.pendingPlan;
    setGlobalConfirmModal({ open: false, pendingPlan: null, triggerEl: null });
    if (
      !plan ||
      running ||
      ordersBusy ||
      coordinator.isLocked(RECONCILE_LOCK_KEY) ||
      coordinator.hasLockedPrefix(ORDER_LOCK_PREFIX)
    ) {
      return;
    }
    runStep({
      payload: plan.payload,
      scopeObj: plan.scope,
      budgetObj: plan.budget,
      tokenSnapshot: currentScopeToken,
    });
  };

  const handleContinuation = (resolution) => {
    if (
      !resolution?.valid ||
      !resolution.requestPayload ||
      !isSnapshotValid ||
      running ||
      ordersBusy ||
      coordinator.isLocked(RECONCILE_LOCK_KEY) ||
      coordinator.hasLockedPrefix(ORDER_LOCK_PREFIX)
    ) {
      return;
    }
    runStep({
      payload: resolution.requestPayload,
      scopeObj: snapshot.scope,
      budgetObj: snapshot.budget,
      tokenSnapshot: snapshot.token,
    });
  };

  const resolution = activeResult?.resolution;

  return (
    <section
      aria-labelledby="food-reconcile-heading"
      className="card"
      style={{
        background: 'var(--color-bg-secondary)',
        marginTop: '1.5rem',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
        <div>
          <h2 id="food-reconcile-heading" style={{ fontSize: '1.12rem', fontWeight: 700, margin: 0 }}>
            {isAdmin
              ? 'Advanced: Cancelled-Parent Food Order Reconciliation'
              : 'Advanced: Reconcile My Company Food Orders'}
          </h2>
          <p style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', margin: '0.2rem 0 0' }}>
            {isAdmin
              ? 'Bounded sweep to synchronize active food orders left behind by cancelled bookings or trips (global or scoped).'
              : 'Bounded sweep restricted strictly to your operator company food partners and authorized bookings/trips.'}
          </p>
        </div>

        <button
          type="button"
          className="btn btn-secondary btn-sm"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
          <span>{expanded ? 'Hide Reconciliation Controls' : 'Open Reconciliation Controls'}</span>
        </button>
      </div>

      {expanded && (
        <div style={{ marginTop: '1.25rem', paddingTop: '1.15rem', borderTop: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
          {/* Scope & Parameter Inputs */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: '0.85rem',
            }}
          >
            <div>
              <label htmlFor="rec-booking-id" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                Optional Booking ID Scope
              </label>
              <input
                id="rec-booking-id"
                type="text"
                list="rec-booking-options"
                className="input"
                placeholder={isAdmin ? 'Leave blank for global/trip scope' : 'Leave blank for all company partners'}
                value={formInputs.bookingId}
                onChange={(e) => updateInput('bookingId', e.target.value)}
                disabled={running}
              />
              <datalist id="rec-booking-options">
                {knownBookingOptions.map(([id, label]) => (
                  <option key={id} value={id}>{label}</option>
                ))}
              </datalist>
            </div>

            <div>
              <label htmlFor="rec-trip-id" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                Optional Trip ID Scope
              </label>
              <input
                id="rec-trip-id"
                type="text"
                list="rec-trip-options"
                className="input"
                placeholder="24-char Trip ObjectId"
                value={formInputs.tripId}
                onChange={(e) => updateInput('tripId', e.target.value)}
                disabled={running}
              />
              <datalist id="rec-trip-options">
                {knownTripOptions.map(([id, label]) => (
                  <option key={id} value={id}>{label}</option>
                ))}
              </datalist>
            </div>

            <div>
              <label htmlFor="rec-batch-size" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                Batch Size (1–{RECONCILE_BATCH_SIZE_MAX})
              </label>
              <input
                id="rec-batch-size"
                type="number"
                min={1}
                max={RECONCILE_BATCH_SIZE_MAX}
                className="input"
                value={formInputs.batchSize}
                onChange={(e) => updateInput('batchSize', e.target.value)}
                disabled={running}
              />
            </div>

            <div>
              <label htmlFor="rec-max-pages" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                Max Pages (1–{RECONCILE_MAX_PAGES_MAX})
              </label>
              <input
                id="rec-max-pages"
                type="number"
                min={1}
                max={RECONCILE_MAX_PAGES_MAX}
                className="input"
                value={formInputs.maxPages}
                onChange={(e) => updateInput('maxPages', e.target.value)}
                disabled={running}
              />
            </div>

            <div>
              <label htmlFor="rec-max-duration" style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem', color: 'var(--color-text-secondary)' }}>
                Server Budget (1–{RECONCILE_MAX_DURATION_MS_MAX} ms)
              </label>
              <input
                id="rec-max-duration"
                type="number"
                min={1}
                max={RECONCILE_MAX_DURATION_MS_MAX}
                className="input"
                value={formInputs.maxDurationMs}
                onChange={(e) => updateInput('maxDurationMs', e.target.value)}
                disabled={running}
              />
            </div>
          </div>

          <p style={{ margin: 0, fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
            Server budget is a cooperative per-request sweep duration limit (not a guaranteed network or database timeout). Continuation requests require explicit user trigger—never auto-looped.
          </p>

          {formError && (
            <div role="alert" style={{ color: '#fca5a5', fontSize: '0.84rem' }}>
              {formError}
            </div>
          )}

          {runError && (
            <div
              role="alert"
              style={{
                padding: '0.8rem 1rem',
                borderRadius: '8px',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                background: 'rgba(239, 68, 68, 0.08)',
                color: '#fca5a5',
                fontSize: '0.84rem',
              }}
            >
              {runError}
            </div>
          )}

          {partialUncertainMsg && (
            <div
              role="alert"
              style={{
                padding: '0.85rem 1rem',
                borderRadius: '8px',
                border: '1px solid rgba(234, 179, 8, 0.45)',
                background: 'rgba(234, 179, 8, 0.1)',
                color: '#fde047',
                fontSize: '0.84rem',
                display: 'flex',
                gap: '0.5rem',
              }}
            >
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '0.1rem' }} aria-hidden="true" />
              <span>{partialUncertainMsg}</span>
            </div>
          )}

          {refreshError && (
            <div
              role="status"
              style={{
                padding: '0.8rem 1rem',
                borderRadius: '8px',
                border: '1px solid rgba(234, 179, 8, 0.35)',
                background: 'rgba(234, 179, 8, 0.08)',
                color: '#fde047',
                fontSize: '0.83rem',
              }}
            >
              {refreshError}
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={running || ordersBusy}
              onClick={handleStartSweep}
            >
              <Play size={14} aria-hidden="true" />
              <span>
                {running
                  ? 'Running Sweep...'
                  : isAdmin
                    ? !formInputs.bookingId.trim() && !formInputs.tripId.trim()
                      ? 'Run Platform-Wide Reconciliation Sweep'
                      : 'Run Scoped Reconciliation Sweep'
                    : 'Reconcile My Company Food Orders'}
              </span>
            </button>

            {ordersBusy && (
              <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                Waiting for active order action before reconciling...
              </span>
            )}
          </div>

          {/* Separated Reconciliation Telemetry & Strict Continuation Contract */}
          {activeResult?.hasData && (
            <div
              style={{
                padding: '1rem',
                borderRadius: '10px',
                background: 'var(--color-bg-primary)',
                border: '1px solid var(--color-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.9rem',
              }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', justifyContent: 'space-between' }}>
                <strong style={{ fontSize: '0.92rem' }}>Last Sweep Results</strong>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                  <span className="badge badge-gray">
                    {activeResult.partnerScoped ? 'Operator Company Scoped' : 'Platform Scoped'}
                  </span>
                  {activeResult.budgetExhausted && <span className="badge badge-gold">Budget Exhausted</span>}
                  {activeResult.incomplete ? (
                    <span className="badge badge-gold">Incomplete</span>
                  ) : resolution?.isComplete ? (
                    <span className="badge badge-emerald">Complete</span>
                  ) : (
                    <span className="badge badge-red">Unresolved</span>
                  )}
                </div>
              </div>

              {/* Metrics Grid — kept strictly distinct, never summed together */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))',
                  gap: '0.65rem',
                  fontSize: '0.8rem',
                }}
              >
                <div style={{ padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}>
                  <div style={{ color: 'var(--color-text-muted)' }}>Orders Scanned</div>
                  <strong>{activeResult.scannedOrders}</strong>
                </div>
                <div style={{ padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}>
                  <div style={{ color: 'var(--color-text-muted)' }}>Eligible Found</div>
                  <strong>{activeResult.eligibleCount}</strong>
                </div>
                <div style={{ padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}>
                  <div style={{ color: 'var(--color-text-muted)' }}>Cancelled</div>
                  <strong style={{ color: 'var(--color-accent-light)' }}>{activeResult.cancelledCount}</strong>
                </div>
                <div style={{ padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}>
                  <div style={{ color: 'var(--color-text-muted)' }}>Failed Attempts</div>
                  <strong style={{ color: activeResult.failedCount > 0 ? '#fca5a5' : undefined }}>
                    {activeResult.failedCount}
                  </strong>
                </div>
                <div style={{ padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}>
                  <div style={{ color: 'var(--color-text-muted)' }}>Eligible Remaining</div>
                  <strong>{activeResult.eligibleRemainingCount}</strong>
                </div>
                <div style={{ padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}>
                  <div style={{ color: 'var(--color-text-muted)' }}>Scan Remaining</div>
                  <strong>{activeResult.scanRemainingCount}</strong>
                </div>
                <div style={{ padding: '0.6rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}>
                  <div style={{ color: 'var(--color-text-muted)' }}>Pages / Time</div>
                  <strong>{activeResult.pagesExecuted}p · {activeResult.durationMs}ms</strong>
                </div>
              </div>

              {/* Per-Parent Outcomes if returned */}
              {activeResult.results.length > 0 && (
                <div style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)' }}>
                  <strong>Per-Parent Summary ({activeResult.results.length}):</strong>{' '}
                  {activeResult.results.slice(0, 6).map((r, i) => (
                    <span key={`${r.scopeType}-${r.parentId || i}`} style={{ marginRight: '0.75rem' }}>
                      <code>{r.scopeType}</code> ({r.cancelledCount || 0} cancelled, {r.failedCount || 0} failed)
                    </span>
                  ))}
                </div>
              )}

              {/* Strict Continuation Action Handling */}
              {!isSnapshotValid ? (
                <div role="status" style={{ fontSize: '0.82rem', color: '#fde047' }}>
                  Scope inputs changed since this sweep. Previous continuation tokens are invalidated—start a fresh sweep above.
                </div>
              ) : resolution?.action === 'restart_from_start' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                  <div role="alert" style={{ fontSize: '0.82rem', color: '#fde047', display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
                    <AlertTriangle size={15} aria-hidden="true" />
                    <span>
                      Mandatory restart required before continuing forward. Previous cursors have been cleared safely.
                    </span>
                  </div>
                  <div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={running || ordersBusy}
                      onClick={() => handleContinuation(resolution)}
                    >
                      <RotateCcw size={14} aria-hidden="true" />
                      <span>Restart Sweep from Beginning</span>
                    </button>
                  </div>
                </div>
              ) : resolution?.action === 'retry_before_cursor' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                  <div role="status" style={{ fontSize: '0.82rem', color: '#fde047' }}>
                    Pre-cursor failures remain before cursor <code>{resolution.requestPayload.afterOrderId}</code>.
                  </div>
                  <div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={running || ordersBusy}
                      onClick={() => handleContinuation(resolution)}
                    >
                      <RefreshCw size={14} aria-hidden="true" />
                      <span>Retry Pre-Cursor Failures</span>
                    </button>
                  </div>
                </div>
              ) : resolution?.action === 'continue_forward' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                  <div role="status" style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)' }}>
                    More orders remain to scan after cursor <code>{resolution.requestPayload.afterOrderId}</code>.
                  </div>
                  <div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={running || ordersBusy}
                      onClick={() => handleContinuation(resolution)}
                    >
                      <Play size={14} aria-hidden="true" />
                      <span>Continue Forward Scan</span>
                    </button>
                  </div>
                </div>
              ) : resolution?.action === 'complete' ? (
                <div role="status" style={{ fontSize: '0.83rem', color: '#99f6e4', display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>Sweep complete with zero remaining unresolved work reported.</span>
                </div>
              ) : (
                <div role="alert" style={{ fontSize: '0.83rem', color: '#fca5a5', display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
                  <AlertCircle size={15} aria-hidden="true" />
                  <span>{resolution?.error || 'Reconciliation returned an incomplete or unrecognized continuation contract.'}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Admin Global Sweep Confirmation Modal */}
      <CatalogConfirmModal
        open={globalConfirmModal.open}
        title="Confirm Platform-Wide Reconciliation Sweep?"
        description="You did not specify a Booking ID or Trip ID filter. This will perform a platform-wide reconciliation scan across all operators and partners."
        warningNote="Platform-wide sweeps scan active orders across cancelled parents within the bounded budget (pages/time). Confirm if you intend global platform scope rather than a specific trip or booking."
        confirmLabel="Confirm Global Sweep"
        confirmVariant="btn-danger"
        isSubmitting={running || ordersBusy}
        triggerEl={globalConfirmModal.triggerEl}
        onConfirm={handleConfirmGlobalSweep}
        onCancel={() => setGlobalConfirmModal({ open: false, pendingPlan: null, triggerEl: null })}
      />
    </section>
  );
}
