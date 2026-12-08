import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft, AlertTriangle, CheckCircle2, Shield, Utensils, ShoppingBag, Store, CalendarCheck } from 'lucide-react';
import Navbar from '../../components/layout/Navbar';
import Footer from '../../components/layout/Footer';
import AdminFoodNav from '../../components/admin/food/AdminFoodNav';
import { PLANNED_FOOD_MANAGEMENT_MODULES } from '../../utils/foodManagementHelpers';
import { useAuth } from '../../context/AuthContext';

const MODULE_ICONS = {
  orders: ShoppingBag,
  catalog: Store,
  trips: CalendarCheck,
};

export default function FoodManagementLandingPage({ unavailableSubroute = false }) {
  const { user, isAdmin } = useAuth();
  const location = useLocation();
  const adminUser = isAdmin();
  const companyObj =
    !adminUser && user?.operatorId && typeof user.operatorId === 'object'
      ? user.operatorId
      : null;

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--color-bg-primary)',
      }}
    >
      <Navbar />

      <main className="container" style={{ padding: '2.5rem 1.5rem', flex: 1, maxWidth: '1200px' }}>
        <AdminFoodNav />

        {unavailableSubroute ? (
          <section
            aria-labelledby="food-module-unavailable-heading"
            className="card"
            style={{
              background: 'var(--color-bg-secondary)',
              borderColor: 'rgba(201, 168, 76, 0.4)',
              marginBottom: '1.75rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.75rem' }}>
              <AlertTriangle size={20} color="var(--color-accent-gold)" aria-hidden="true" />
              <h1 id="food-module-unavailable-heading" style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0 }}>
                Food Management Page Not Found
              </h1>
            </div>

            <p style={{ fontSize: '0.92rem', color: 'var(--color-text-secondary)', marginBottom: '1rem' }}>
              The requested Food Management page (<code style={{ color: 'var(--color-text-primary)' }}>{location.pathname}</code>) does not exist. Choose an available management module below.
            </p>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
              <Link to="/admin/food" className="btn btn-primary btn-sm">
                <Utensils size={15} aria-hidden="true" />
                Food Management Hub
              </Link>
              <Link to="/admin" className="btn btn-secondary btn-sm">
                <ArrowLeft size={15} aria-hidden="true" />
                Back to Dashboard Overview
              </Link>
            </div>
          </section>
        ) : null}

        {/* Portal Header & Role Scope Card */}
        <section
          aria-labelledby="food-hub-heading"
          className="card"
          style={{
            background: 'var(--color-bg-secondary)',
            marginBottom: '1.75rem',
          }}
        >
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              gap: '1rem',
              marginBottom: '1rem',
            }}
          >
            <div>
              <span
                style={{
                  fontSize: '0.74rem',
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  color: 'var(--color-text-muted)',
                }}
              >
                RouteWise India · En-Route Food Pre-Order Portal
              </span>
              <h1 id="food-hub-heading" style={{ fontSize: '1.75rem', fontWeight: 700, marginTop: '0.2rem' }}>
                {adminUser
                  ? 'Admin Food Pre-Order Management'
                  : 'Operator Food Pre-Order Management'}
              </h1>
              <p style={{ fontSize: '0.92rem', color: 'var(--color-text-secondary)', marginTop: '0.35rem', maxWidth: '720px' }}>
                {adminUser
                  ? 'Platform administrators govern all route food stops, platform-wide and operator food partners, menus, trip pre-order settings, food order lifecycle operations, and cancellation reconciliation.'
                  : 'Operators manage food stops on routes served by your company, company-owned food partners and menus, pre-order opt-ins on your trips, and pickup settlement for your own partner orders.'}
              </p>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
              <span className={`badge ${adminUser ? 'badge-red' : 'badge-gold'}`}>
                <Shield size={12} aria-hidden="true" />
                Role: {user?.role}
              </span>
              <span className="badge badge-green">
                <CheckCircle2 size={12} aria-hidden="true" />
                Food Management Active (Phases 2B.7.3–2B.7.5)
              </span>
            </div>
          </div>

          <div
            style={{
              padding: '0.85rem 1rem',
              borderRadius: '10px',
              background: 'var(--color-bg-primary)',
              border: '1px solid var(--color-border)',
              fontSize: '0.84rem',
              color: 'var(--color-text-secondary)',
              display: 'flex',
              flexWrap: 'wrap',
              gap: '1rem',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <div>
              {adminUser ? (
                <span>
                  <strong style={{ color: 'var(--color-text-primary)' }}>Access Scope:</strong>{' '}
                  Global platform &amp; all operator companies (pay-at-pickup model only).
                </span>
              ) : (
                <span>
                  <strong style={{ color: 'var(--color-text-primary)' }}>Company Scope:</strong>{' '}
                  {companyObj?.name || 'Operator Company Linked'} · Platform-wide partners remain read-protected for admins only.
                </span>
              )}
            </div>

            <Link to="/admin" className="btn btn-secondary btn-sm">
              <ArrowLeft size={14} aria-hidden="true" />
              Return to {adminUser ? 'Admin Hub' : 'Operator Portal'}
            </Link>
          </div>
        </section>

        {/* Planned Modules Availability Matrix */}
        <section aria-labelledby="food-modules-heading">
          <div style={{ marginBottom: '1rem' }}>
            <h2 id="food-modules-heading" style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: '0.25rem' }}>
              Food Management Modules
            </h2>
            <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', margin: 0 }}>
              All Food Management modules (Food Catalog, Trip Food Configuration, and Food Orders Operations) are active for authorized Admins and Operators.
            </p>
          </div>

          <div className="grid-auto">
            {PLANNED_FOOD_MANAGEMENT_MODULES.map((mod) => {
              const IconComponent = MODULE_ICONS[mod.id] || Utensils;
              const ctaLabel =
                mod.id === 'catalog'
                  ? 'Open Food Catalog'
                  : mod.id === 'trips'
                    ? 'Open Trip Food Config'
                    : 'Open Food Orders';
              return (
                <article
                  key={mod.id}
                  className="card"
                  style={{
                    background: 'var(--color-bg-secondary)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: '1rem',
                    borderColor: 'rgba(20, 184, 166, 0.35)',
                  }}
                >
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '0.5rem',
                        marginBottom: '0.75rem',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <IconComponent size={18} color="var(--color-accent-light)" aria-hidden="true" />
                        <h3 style={{ fontSize: '1.08rem', fontWeight: 700, margin: 0 }}>
                          {mod.label}
                        </h3>
                      </div>

                      <span className="badge badge-emerald">
                        Active · {mod.phase}
                      </span>
                    </div>

                    <p style={{ fontSize: '0.86rem', color: 'var(--color-text-secondary)', margin: 0 }}>
                      {mod.description}
                    </p>
                  </div>

                  <div
                    style={{
                      paddingTop: '0.75rem',
                      borderTop: '1px solid var(--color-border)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      fontSize: '0.78rem',
                      color: 'var(--color-text-muted)',
                      gap: '0.75rem',
                    }}
                  >
                    <Link to={mod.path} className="btn btn-primary btn-sm">
                      {ctaLabel}
                    </Link>
                    <code>{mod.path}</code>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
}
