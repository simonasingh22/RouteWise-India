import { Link, useLocation } from 'react-router-dom';
import { LayoutDashboard, Utensils, ShoppingBag, CalendarCheck, Store, Lock } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { PLANNED_FOOD_MANAGEMENT_MODULES } from '../../../utils/foodManagementHelpers';

const MODULE_ICONS = {
  orders: ShoppingBag,
  catalog: Store,
  trips: CalendarCheck,
};

export default function AdminFoodNav({
  enabledPaths = ['/admin/food/catalog', '/admin/food/trips', '/admin/food/orders'],
}) {
  const { user, isAdmin } = useAuth();
  const location = useLocation();
  const enabledSet = new Set(enabledPaths);
  const adminUser = isAdmin();
  const portalLabel = adminUser ? 'Admin Portal' : 'Operator Portal';
  const companyName =
    !adminUser && typeof user?.operatorId === 'object' && user?.operatorId?.name
      ? user.operatorId.name
      : '';

  const isOverviewActive = location.pathname === '/admin';
  const isFoodHubActive = location.pathname === '/admin/food';

  return (
    <div
      style={{
        background: 'var(--color-bg-secondary)',
        border: '1px solid var(--color-border)',
        borderRadius: '14px',
        padding: '1rem 1.25rem',
        marginBottom: '1.75rem',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.75rem',
          marginBottom: '0.85rem',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
          <span
            className={`badge ${adminUser ? 'badge-red' : 'badge-gold'}`}
            style={{ textTransform: 'uppercase', fontWeight: 700 }}
          >
            {portalLabel}
          </span>
          {companyName && (
            <span style={{ fontSize: '0.84rem', color: 'var(--color-text-secondary)' }}>
              Company: <strong style={{ color: 'var(--color-text-primary)' }}>{companyName}</strong>
            </span>
          )}
        </div>

        <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
          Pay-at-Pickup Food Management Workspace
        </span>
      </div>

      <nav
        aria-label="Management portal navigation"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0.6rem',
          alignItems: 'center',
        }}
      >
        <Link
          to="/admin"
          aria-current={isOverviewActive ? 'page' : undefined}
          className={`btn btn-sm ${isOverviewActive ? 'btn-primary' : 'btn-secondary'}`}
        >
          <LayoutDashboard size={15} aria-hidden="true" />
          <span>Overview</span>
        </Link>

        <Link
          to="/admin/food"
          aria-current={isFoodHubActive ? 'page' : undefined}
          className={`btn btn-sm ${isFoodHubActive ? 'btn-primary' : 'btn-secondary'}`}
        >
          <Utensils size={15} aria-hidden="true" />
          <span>Food Management Hub</span>
        </Link>

        {PLANNED_FOOD_MANAGEMENT_MODULES.map((mod) => {
          const IconComponent = MODULE_ICONS[mod.id] || Utensils;
          const isEnabled = enabledSet.has(mod.path);
          const isCurrent = location.pathname === mod.path;

          if (isEnabled) {
            return (
              <Link
                key={mod.id}
                to={mod.path}
                aria-current={isCurrent ? 'page' : undefined}
                className={`btn btn-sm ${isCurrent ? 'btn-primary' : 'btn-secondary'}`}
              >
                <IconComponent size={15} aria-hidden="true" />
                <span>{mod.label}</span>
              </Link>
            );
          }

          return (
            <span
              key={mod.id}
              aria-disabled="true"
              title={`${mod.label} unlocks in ${mod.phase}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.4rem 0.85rem',
                borderRadius: 'var(--radius-md)',
                border: '1px dashed var(--color-border-light)',
                background: 'rgba(255, 255, 255, 0.02)',
                color: 'var(--color-text-muted)',
                fontSize: '0.8rem',
                fontWeight: 500,
              }}
            >
              <Lock size={13} aria-hidden="true" />
              <span>{mod.label}</span>
              <span className="badge badge-gray" style={{ fontSize: '0.65rem', padding: '0.08rem 0.4rem' }}>
                Upcoming
              </span>
            </span>
          );
        })}
      </nav>
    </div>
  );
}
