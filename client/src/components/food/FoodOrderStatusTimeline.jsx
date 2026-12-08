import { CheckCircle2, Clock, XCircle, Circle } from 'lucide-react';
import { buildFoodOrderTimelineData, getFoodOrderStatusMeta } from '../../utils/foodOrderHelpers';
import { formatLocalDateLabel } from '../../utils/localDate';

const formatHistoryTimestamp = (isoValue) => {
  if (!isoValue) return '';
  const d = new Date(isoValue);
  if (Number.isNaN(d.getTime())) return '';
  const datePart = formatLocalDateLabel(d.toISOString().slice(0, 10), 'en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const timePart = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  return `${datePart} · ${timePart}`.trim();
};

export default function FoodOrderStatusTimeline({ order }) {
  if (!order) return null;

  const timeline = buildFoodOrderTimelineData(order);
  const currentMeta = getFoodOrderStatusMeta(order.status, order.cancellationSource);

  return (
    <div>
      {!timeline.isKnownStatus && (
        <div
          role="alert"
          style={{
            marginBottom: '1rem',
            padding: '0.75rem',
            borderRadius: '8px',
            background: 'rgba(201, 168, 76, 0.14)',
            border: '1px solid rgba(201, 168, 76, 0.35)',
            color: 'var(--color-accent-gold-light)',
            fontSize: '0.84rem',
          }}
        >
          {currentMeta.description}
        </div>
      )}

      {/* Main Step Progression */}
      <ol
        aria-label="Food order status progression"
        style={{
          listStyle: 'none',
          margin: 0,
          padding: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: '0.65rem',
        }}
      >
        {timeline.steps.map((step) => {
          const isCompleted = step.state === 'completed';
          const isCurrent = step.state === 'current';
          const isSkipped = step.state === 'skipped';

          return (
            <li
              key={step.status}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '0.5rem',
                padding: '0.65rem 0.85rem',
                borderRadius: '10px',
                background: isCurrent
                  ? 'rgba(45, 106, 79, 0.2)'
                  : 'var(--color-bg-secondary)',
                border: '1px solid',
                borderColor: isCurrent
                  ? 'var(--color-accent-light)'
                  : isCompleted
                    ? 'rgba(82, 183, 136, 0.3)'
                    : 'var(--color-border)',
                opacity: isSkipped ? 0.5 : 1,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
                {isCompleted ? (
                  <CheckCircle2 size={16} color="var(--color-accent-light)" aria-hidden="true" />
                ) : isCurrent ? (
                  <Clock size={16} color="var(--color-accent-gold)" aria-hidden="true" />
                ) : (
                  <Circle size={15} color="var(--color-text-muted)" aria-hidden="true" />
                )}
                <span
                  style={{
                    fontWeight: isCurrent || isCompleted ? 700 : 500,
                    fontSize: '0.86rem',
                    color: isSkipped ? 'var(--color-text-muted)' : 'var(--color-text-primary)',
                  }}
                >
                  {step.label}
                </span>
                {isCurrent && (
                  <span className="badge badge-gold" style={{ fontSize: '0.68rem', padding: '0.1rem 0.45rem' }}>
                    Current
                  </span>
                )}
              </div>

              {step.timestamp && (
                <span style={{ fontSize: '0.76rem', color: 'var(--color-text-secondary)' }}>
                  {formatHistoryTimestamp(step.timestamp)}
                </span>
              )}
            </li>
          );
        })}

        {timeline.terminalStep && (
          <li
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.5rem',
              padding: '0.75rem 0.85rem',
              borderRadius: '10px',
              background: 'rgba(192, 57, 43, 0.16)',
              border: '1px solid rgba(231, 76, 60, 0.45)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
              <XCircle size={16} color="#f87171" aria-hidden="true" />
              <span style={{ fontWeight: 700, fontSize: '0.88rem', color: '#f87171' }}>
                {timeline.terminalStep.label}
              </span>
              {timeline.terminalStep.cancellationSourceLabel && (
                <span style={{ fontSize: '0.78rem', color: 'var(--color-text-primary)' }}>
                  — {timeline.terminalStep.cancellationSourceLabel}
                </span>
              )}
            </div>
            {timeline.terminalStep.timestamp && (
              <span style={{ fontSize: '0.76rem', color: 'var(--color-text-secondary)' }}>
                {formatHistoryTimestamp(timeline.terminalStep.timestamp)}
              </span>
            )}
          </li>
        )}
      </ol>

      {/* Raw Status Transition History */}
      {timeline.historyEntries.length > 0 && (
        <div style={{ marginTop: '1.15rem' }}>
          <h4 style={{ fontSize: '0.82rem', textTransform: 'uppercase', color: 'var(--color-text-muted)', letterSpacing: '0.04em', marginBottom: '0.5rem' }}>
            Recorded Status Log
          </h4>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            {timeline.historyEntries.map((entry) => (
              <div
                key={entry.key}
                style={{
                  fontSize: '0.79rem',
                  color: 'var(--color-text-secondary)',
                  padding: '0.55rem 0.75rem',
                  borderRadius: '8px',
                  background: 'var(--color-bg-primary)',
                  border: '1px solid var(--color-border)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem' }}>
                  <strong style={{ color: 'var(--color-text-primary)' }}>
                    {getFoodOrderStatusMeta(entry.status).label}
                    {entry.changedByRole ? ` (${entry.changedByRole})` : ''}
                  </strong>
                  {entry.changedAt && (
                    <span style={{ color: 'var(--color-text-muted)' }}>
                      {formatHistoryTimestamp(entry.changedAt)}
                    </span>
                  )}
                </div>
                {entry.reason && (
                  <p style={{ margin: '0.2rem 0 0', fontSize: '0.77rem', color: 'var(--color-text-secondary)' }}>
                    {entry.reason}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
