import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { Link } from 'react-router-dom';

const priorityMeta = {
  critical: { label: 'Important', Icon: AlertTriangle, color: '#fca5a5' },
  high: { label: 'High priority', Icon: AlertCircle, color: '#fca5a5' },
  medium: { label: 'Reminder', Icon: Info, color: 'var(--color-accent-gold-light)' },
  low: { label: 'Information', Icon: CheckCircle2, color: 'var(--color-accent-light)' },
};

export default function JourneyGuidance({ items = [] }) {
  return (
    <section
      aria-labelledby="journey-guidance-heading"
      className="card"
      style={{ background: 'var(--color-bg-secondary)' }}
    >
      <h2
        id="journey-guidance-heading"
        style={{ fontSize: '1.1rem', margin: '0 0 0.75rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}
      >
        <Info size={17} color="var(--color-accent-light)" aria-hidden="true" />
        Smart Journey Guidance
      </h2>
      {items.length === 0 ? (
        <p style={{ fontSize: '0.86rem', color: 'var(--color-text-secondary)', margin: 0 }}>
          No additional schedule-based guidance is available right now. This does not confirm live bus or stop conditions.
        </p>
      ) : (
        <ul style={{ listStyle: 'none', display: 'grid', gap: '0.65rem' }}>
          {items.map((item) => {
            const meta = priorityMeta[item.priority] || priorityMeta.low;
            const Icon = meta.Icon;
            return (
              <li
                key={item.id}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '0.65rem',
                  padding: '0.8rem 0.9rem',
                  border: '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--color-bg-primary)',
                }}
              >
                <Icon size={16} color={meta.color} aria-hidden="true" style={{ flexShrink: 0, marginTop: '0.1rem' }} />
                <div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
                    <strong style={{ fontSize: '0.87rem' }}>{item.title}</strong>
                    <span className="badge badge-gray">{meta.label}</span>
                  </div>
                  <p style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', margin: '0.25rem 0 0' }}>
                    {item.message}
                  </p>
                  {item.href && (
                    <Link
                      to={item.href}
                      aria-label={`Review details: ${item.title}`}
                      style={{
                        display: 'inline-block',
                        marginTop: '0.35rem',
                        color: 'var(--color-accent-light)',
                        textDecoration: 'underline',
                      }}
                    >
                      Review details
                    </Link>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
