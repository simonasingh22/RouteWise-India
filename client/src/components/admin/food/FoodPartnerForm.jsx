import { useEffect, useRef, useState } from 'react';
import { X, AlertCircle, AlertTriangle, RefreshCw } from 'lucide-react';
import {
  PARTNER_NAME_MAX_LENGTH,
  PARTNER_NAME_MIN_LENGTH,
  PARTNER_PREP_LEAD_DEFAULT,
  PARTNER_PREP_LEAD_MAX,
  PARTNER_PREP_LEAD_MIN,
  getPartnerOwnershipInfo,
  shouldShowOperatorOwnershipSelector,
  validateFoodPartnerPayload,
} from '../../../utils/foodManagementHelpers';
import { toIdString } from '../../../utils/foodOrderHelpers';
import {
  restoreDialogFocusOnClose,
  trapDialogFocusOnKeyDown,
} from '../../../utils/foodCatalogController';

const getInitialValues = (editingPartner) => {
  if (!editingPartner) {
    return {
      name: '',
      foodStopId: '',
      operatorSelection: 'platform',
      contactPhone: '',
      openTime: '06:00',
      closeTime: '23:00',
      prepLeadMinutes: String(PARTNER_PREP_LEAD_DEFAULT),
      isAcceptingOrders: true,
      isActive: true,
    };
  }

  const ownership = getPartnerOwnershipInfo(editingPartner);
  return {
    name: typeof editingPartner.name === 'string' ? editingPartner.name : '',
    foodStopId: toIdString(editingPartner.foodStopId),
    operatorSelection:
      ownership.kind === 'platform'
        ? 'platform'
        : ownership.operatorId || '',
    contactPhone:
      typeof editingPartner.contactPhone === 'string' ? editingPartner.contactPhone : '',
    openTime: editingPartner.operatingHours?.openTime || '06:00',
    closeTime: editingPartner.operatingHours?.closeTime || '23:00',
    prepLeadMinutes:
      editingPartner.prepLeadMinutes !== undefined && editingPartner.prepLeadMinutes !== null
        ? String(editingPartner.prepLeadMinutes)
        : String(PARTNER_PREP_LEAD_DEFAULT),
    isAcceptingOrders: Boolean(editingPartner.isAcceptingOrders),
    isActive: typeof editingPartner.isActive === 'boolean' ? editingPartner.isActive : true,
  };
};

export default function FoodPartnerForm({
  open,
  mode = 'create',
  editingPartner = null,
  user,
  activeStops = [],
  stopsPagination = null,
  stopsLoading = false,
  onLoadMoreStops,
  operators = [],
  operatorsPagination = null,
  operatorsLoading = false,
  onLoadMoreOperators,
  isSubmitting = false,
  serverError = '',
  uncertainOutcome = false,
  onRefreshList,
  triggerEl = null,
  onSubmit,
  onClose,
}) {
  const isEdit = mode === 'edit' && Boolean(editingPartner);
  const showOperatorSelector = shouldShowOperatorOwnershipSelector(user);
  const [formValues, setFormValues] = useState(() => getInitialValues(editingPartner));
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

  const handleSubmit = (event) => {
    event.preventDefault();
    if (isSubmitting) return;

    const prepTrimmed = formValues.prepLeadMinutes.trim();
    const candidate = isEdit
      ? {
          name: formValues.name,
          contactPhone: formValues.contactPhone,
          operatingHours: {
            openTime: formValues.openTime,
            closeTime: formValues.closeTime,
          },
          prepLeadMinutes: prepTrimmed === '' ? '' : Number(prepTrimmed),
          isActive: formValues.isActive,
          isAcceptingOrders: formValues.isActive ? formValues.isAcceptingOrders : false,
        }
      : {
          name: formValues.name,
          foodStopId: formValues.foodStopId,
          ...(showOperatorSelector
            ? {
                operatorId:
                  formValues.operatorSelection === 'platform'
                    ? null
                    : formValues.operatorSelection,
              }
            : {}),
          contactPhone: formValues.contactPhone,
          operatingHours: {
            openTime: formValues.openTime,
            closeTime: formValues.closeTime,
          },
          prepLeadMinutes: prepTrimmed === '' ? '' : Number(prepTrimmed),
          isAcceptingOrders: formValues.isAcceptingOrders,
        };

    const result = validateFoodPartnerPayload(candidate, { isUpdate: isEdit, user });
    if (!result.isValid || !result.payload) {
      setFieldErrors(result.errors);
      return;
    }

    setFieldErrors({});
    onSubmit?.(result.payload);
  };

  const stopObj =
    editingPartner?.foodStopId && typeof editingPartner.foodStopId === 'object'
      ? editingPartner.foodStopId
      : null;
  const ownershipInfo = isEdit ? getPartnerOwnershipInfo(editingPartner) : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="food-partner-form-title"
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
          maxWidth: '580px',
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
          <h3 id="food-partner-form-title" style={{ fontSize: '1.2rem', fontWeight: 700, margin: 0 }}>
            {isEdit ? `Edit Food Partner: ${editingPartner.name}` : 'Register Food Partner'}
          </h3>
          <button
            type="button"
            disabled={isSubmitting}
            aria-label="Close food partner form"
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
                    ? 'The partner update outcome could not be confirmed. Refresh the authoritative partners list before retrying.'
                    : 'The food partner may already have been registered on the server. Refresh the partners list before submitting again.'}
                </p>
                {onRefreshList && (
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => onRefreshList()}
                    className="btn btn-secondary btn-sm"
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                    Refresh Partners List
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate>
          <div style={{ marginBottom: '0.9rem' }}>
            <label htmlFor="food-partner-name" className="label">
              Partner Name <span aria-hidden="true">*</span>
            </label>
            <input
              ref={firstFieldRef}
              id="food-partner-name"
              type="text"
              minLength={PARTNER_NAME_MIN_LENGTH}
              maxLength={PARTNER_NAME_MAX_LENGTH}
              className={`input ${fieldErrors.name ? 'error' : ''}`}
              disabled={isSubmitting}
              placeholder="e.g., Highway Express Kitchen"
              value={formValues.name}
              onChange={(e) => {
                setFieldErrors((prev) => ({ ...prev, name: '' }));
                setFormValues((prev) => ({ ...prev, name: e.target.value }));
              }}
            />
            {fieldErrors.name && (
              <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                {fieldErrors.name}
              </p>
            )}
          </div>

          {isEdit ? (
            <div
              style={{
                padding: '0.75rem 0.9rem',
                borderRadius: '8px',
                background: 'var(--color-bg-primary)',
                border: '1px solid var(--color-border)',
                marginBottom: '0.95rem',
                fontSize: '0.83rem',
                color: 'var(--color-text-secondary)',
              }}
            >
              <div>
                <strong style={{ color: 'var(--color-text-primary)' }}>Food Stop:</strong>{' '}
                {stopObj
                  ? `${stopObj.stopName} (${stopObj.city})${stopObj.isActive === false ? ' [Inactive]' : ''}`
                  : formValues.foodStopId || 'Stop reference unavailable'}
              </div>
              <div style={{ marginTop: '0.25rem' }}>
                <strong style={{ color: 'var(--color-text-primary)' }}>Ownership:</strong>{' '}
                {ownershipInfo?.kind === 'platform'
                  ? 'Platform-Wide (Admin Managed)'
                  : ownershipInfo?.kind === 'operator'
                    ? ownershipInfo.operatorName || ownershipInfo.operatorId
                    : 'Ownership unverified'}
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
                Food stop association and company ownership are immutable after creation.
              </div>
            </div>
          ) : (
            <>
              <div style={{ marginBottom: '0.9rem' }}>
                <label htmlFor="food-partner-stop-select" className="label">
                  Active Food Pickup Stop <span aria-hidden="true">*</span>
                </label>
                <select
                  id="food-partner-stop-select"
                  className={`input ${fieldErrors.foodStopId ? 'error' : ''}`}
                  disabled={isSubmitting}
                  value={formValues.foodStopId}
                  onChange={(e) => {
                    setFieldErrors((prev) => ({ ...prev, foodStopId: '' }));
                    setFormValues((prev) => ({ ...prev, foodStopId: e.target.value }));
                  }}
                >
                  <option value="">Select an active pickup stop...</option>
                  {activeStops.map((stop) => {
                    const sId = toIdString(stop._id);
                    const rObj = stop.routeId && typeof stop.routeId === 'object' ? stop.routeId : null;
                    const rLabel = rObj ? `${rObj.sourceCity} → ${rObj.destinationCity}` : '';
                    return (
                      <option key={sId} value={sId}>
                        {stop.stopName} ({stop.city}){rLabel ? ` · ${rLabel}` : ''}
                      </option>
                    );
                  })}
                </select>
                {fieldErrors.foodStopId && (
                  <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                    {fieldErrors.foodStopId}
                  </p>
                )}
                {stopsPagination?.hasNextPage && (
                  <div style={{ marginTop: '0.4rem' }}>
                    <button
                      type="button"
                      disabled={stopsLoading || isSubmitting}
                      onClick={() => onLoadMoreStops?.()}
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: '0.75rem', padding: '0.25rem 0.65rem' }}
                    >
                      {stopsLoading ? 'Loading stops...' : 'Load More Active Stops'}
                    </button>
                  </div>
                )}
              </div>

              {showOperatorSelector && (
                <div style={{ marginBottom: '0.9rem' }}>
                  <label htmlFor="food-partner-ownership-select" className="label">
                    Partner Ownership (Admin)
                  </label>
                  <select
                    id="food-partner-ownership-select"
                    className={`input ${fieldErrors.operatorId ? 'error' : ''}`}
                    disabled={isSubmitting}
                    value={formValues.operatorSelection}
                    onChange={(e) => {
                      setFieldErrors((prev) => ({ ...prev, operatorId: '' }));
                      setFormValues((prev) => ({ ...prev, operatorSelection: e.target.value }));
                    }}
                  >
                    <option value="platform">Platform-Wide (Admin Managed)</option>
                    {operators.map((op) => (
                      <option key={toIdString(op._id)} value={toIdString(op._id)}>
                        Operator: {op.name}
                      </option>
                    ))}
                  </select>
                  {fieldErrors.operatorId && (
                    <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                      {fieldErrors.operatorId}
                    </p>
                  )}
                  {operatorsPagination?.hasNextPage && (
                    <div style={{ marginTop: '0.4rem' }}>
                      <button
                        type="button"
                        disabled={operatorsLoading || isSubmitting}
                        onClick={() => onLoadMoreOperators?.()}
                        className="btn btn-secondary btn-sm"
                        style={{ fontSize: '0.75rem', padding: '0.25rem 0.65rem' }}
                      >
                        {operatorsLoading ? 'Loading operators...' : 'Load More Operators'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
              gap: '0.75rem',
              marginBottom: '0.9rem',
            }}
          >
            <div>
              <label htmlFor="food-partner-phone" className="label">
                Contact Mobile (Optional)
              </label>
              <input
                id="food-partner-phone"
                type="tel"
                maxLength={10}
                className={`input ${fieldErrors.contactPhone ? 'error' : ''}`}
                disabled={isSubmitting}
                placeholder="10-digit Indian mobile"
                value={formValues.contactPhone}
                onChange={(e) => {
                  setFieldErrors((prev) => ({ ...prev, contactPhone: '' }));
                  setFormValues((prev) => ({ ...prev, contactPhone: e.target.value }));
                }}
              />
              {fieldErrors.contactPhone && (
                <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                  {fieldErrors.contactPhone}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="food-partner-prep-lead" className="label">
                Prep Lead (Minutes) <span aria-hidden="true">*</span>
              </label>
              <input
                id="food-partner-prep-lead"
                type="number"
                min={PARTNER_PREP_LEAD_MIN}
                max={PARTNER_PREP_LEAD_MAX}
                step={1}
                className={`input ${fieldErrors.prepLeadMinutes ? 'error' : ''}`}
                disabled={isSubmitting}
                value={formValues.prepLeadMinutes}
                onChange={(e) => {
                  setFieldErrors((prev) => ({ ...prev, prepLeadMinutes: '' }));
                  setFormValues((prev) => ({ ...prev, prepLeadMinutes: e.target.value }));
                }}
              />
              {fieldErrors.prepLeadMinutes && (
                <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '0.25rem' }}>
                  {fieldErrors.prepLeadMinutes}
                </p>
              )}
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: '0.75rem',
              marginBottom: '0.9rem',
            }}
          >
            <div>
              <label htmlFor="food-partner-open-time" className="label">
                Open Time (24h HH:mm)
              </label>
              <input
                id="food-partner-open-time"
                type="text"
                maxLength={5}
                className={`input ${fieldErrors.operatingHours ? 'error' : ''}`}
                disabled={isSubmitting}
                placeholder="06:00"
                value={formValues.openTime}
                onChange={(e) => {
                  setFieldErrors((prev) => ({ ...prev, operatingHours: '' }));
                  setFormValues((prev) => ({ ...prev, openTime: e.target.value }));
                }}
              />
            </div>

            <div>
              <label htmlFor="food-partner-close-time" className="label">
                Close Time (24h HH:mm)
              </label>
              <input
                id="food-partner-close-time"
                type="text"
                maxLength={5}
                className={`input ${fieldErrors.operatingHours ? 'error' : ''}`}
                disabled={isSubmitting}
                placeholder="23:00"
                value={formValues.closeTime}
                onChange={(e) => {
                  setFieldErrors((prev) => ({ ...prev, operatingHours: '' }));
                  setFormValues((prev) => ({ ...prev, closeTime: e.target.value }));
                }}
              />
            </div>
          </div>
          {fieldErrors.operatingHours && (
            <p role="alert" style={{ color: '#f87171', fontSize: '0.77rem', marginTop: '-0.55rem', marginBottom: '0.85rem' }}>
              {fieldErrors.operatingHours}
            </p>
          )}
          <p style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', margin: '-0.45rem 0 0.85rem' }}>
            Overnight 24-hour spans (e.g., 22:00 to 04:00) are supported.
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', marginBottom: '1.1rem' }}>
            {isEdit && (
              <label
                htmlFor="food-partner-active-checkbox"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  fontSize: '0.85rem',
                  cursor: isSubmitting ? 'not-allowed' : 'pointer',
                }}
              >
                <input
                  id="food-partner-active-checkbox"
                  type="checkbox"
                  disabled={isSubmitting}
                  checked={formValues.isActive}
                  onChange={(e) => {
                    const nextActive = e.target.checked;
                    setFormValues((prev) => ({
                      ...prev,
                      isActive: nextActive,
                      // Inactive partner cannot accept orders; reactivating does NOT auto-enable accepting orders
                      isAcceptingOrders: nextActive ? prev.isAcceptingOrders : false,
                    }));
                  }}
                />
                <span>Partner active in catalog</span>
              </label>
            )}

            <label
              htmlFor="food-partner-accepting-checkbox"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.5rem',
                fontSize: '0.85rem',
                color: !formValues.isActive ? 'var(--color-text-muted)' : 'var(--color-text-primary)',
                cursor: isSubmitting || !formValues.isActive ? 'not-allowed' : 'pointer',
              }}
            >
              <input
                id="food-partner-accepting-checkbox"
                type="checkbox"
                disabled={isSubmitting || !formValues.isActive}
                checked={formValues.isActive && formValues.isAcceptingOrders}
                onChange={(e) =>
                  setFormValues((prev) => ({ ...prev, isAcceptingOrders: e.target.checked }))
                }
              />
              <span>Currently accepting passenger pre-orders</span>
            </label>
          </div>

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
              {isSubmitting ? 'Saving...' : isEdit ? 'Save Partner Changes' : 'Create Partner'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
