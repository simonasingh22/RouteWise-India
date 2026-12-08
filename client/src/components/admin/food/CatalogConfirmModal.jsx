import { useEffect, useRef } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import {
  restoreDialogFocusOnClose,
  trapDialogFocusOnKeyDown,
} from '../../../utils/foodCatalogController';

export default function CatalogConfirmModal({
  open,
  title,
  description,
  warningNote = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  confirmVariant = 'btn-danger',
  isSubmitting = false,
  errorMessage = '',
  triggerEl = null,
  onConfirm,
  onCancel,
}) {
  const dialogRef = useRef(null);
  const cancelBtnRef = useRef(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) return undefined;

    cancelBtnRef.current?.focus();

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (!isSubmitting) {
          event.preventDefault();
          onCancel?.();
        }
        return;
      }
      trapDialogFocusOnKeyDown(event, dialogRef.current);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, isSubmitting, onCancel]);

  useEffect(() => {
    restoreDialogFocusOnClose({ open, wasOpenRef, triggerEl });
  }, [open, triggerEl]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="catalog-confirm-dialog-title"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.78)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem',
        zIndex: 110,
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="card"
        style={{
          maxWidth: '480px',
          width: '100%',
          background: 'var(--color-bg-secondary)',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.75rem',
            marginBottom: '0.85rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <AlertTriangle size={19} color="#f87171" aria-hidden="true" />
            <h3
              id="catalog-confirm-dialog-title"
              style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0 }}
            >
              {title}
            </h3>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            aria-label="Close confirmation dialog"
            onClick={() => onCancel?.()}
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

        <p style={{ fontSize: '0.88rem', color: 'var(--color-text-secondary)', marginBottom: '0.75rem' }}>
          {description}
        </p>

        {warningNote && (
          <p style={{ fontSize: '0.81rem', color: 'var(--color-accent-gold)', marginBottom: '0.9rem' }}>
            {warningNote}
          </p>
        )}

        {errorMessage && (
          <div
            role="alert"
            style={{
              marginBottom: '0.95rem',
              padding: '0.7rem 0.85rem',
              borderRadius: '8px',
              background: 'rgba(192, 57, 43, 0.16)',
              border: '1px solid rgba(231, 76, 60, 0.4)',
              color: '#f87171',
              fontSize: '0.82rem',
            }}
          >
            {errorMessage}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', flexWrap: 'wrap' }}>
          <button
            ref={cancelBtnRef}
            type="button"
            disabled={isSubmitting}
            onClick={() => onCancel?.()}
            className="btn btn-secondary btn-sm"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => onConfirm?.()}
            className={`btn btn-sm ${confirmVariant}`}
          >
            {isSubmitting ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
