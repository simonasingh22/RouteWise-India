import { useEffect, useMemo, useState } from 'react';
import { MapPin, Store, UtensilsCrossed } from 'lucide-react';
import Navbar from '../../components/layout/Navbar';
import Footer from '../../components/layout/Footer';
import AdminFoodNav from '../../components/admin/food/AdminFoodNav';
import FoodStopsManager from '../../components/admin/food/FoodStopsManager';
import FoodPartnersManager from '../../components/admin/food/FoodPartnersManager';
import FoodMenuManager from '../../components/admin/food/FoodMenuManager';
import { useAuth } from '../../context/AuthContext';
import { createManagementAsyncCoordinator } from '../../utils/foodManagementController';
import { buildCatalogScopeKey } from '../../utils/foodCatalogController';
import { toIdString } from '../../utils/foodOrderHelpers';

export default function FoodCatalogPage() {
  const { user } = useAuth();
  const scopeKey = buildCatalogScopeKey(user);

  return <FoodCatalogWorkspace key={scopeKey} user={user} scopeKey={scopeKey} />;
}

function FoodCatalogWorkspace({ user, scopeKey }) {
  const coordinator = useMemo(
    () => createManagementAsyncCoordinator(scopeKey),
    [scopeKey]
  );

  const [activatedEpoch, setActivatedEpoch] = useState(0);

  useEffect(() => {
    let active = true;
    const epoch = coordinator.activate(scopeKey);
    Promise.resolve().then(() => {
      if (active) setActivatedEpoch(epoch);
    });
    return () => {
      active = false;
      coordinator.deactivate();
    };
  }, [coordinator, scopeKey]);

  const [activeSection, setActiveSection] = useState('stops'); // 'stops' | 'partners' | 'menu'
  const [selectedMenuPartner, setSelectedMenuPartner] = useState(null);
  const [catalogRefreshSignal, setCatalogRefreshSignal] = useState(0);

  const handleSelectPartnerForMenu = (partner) => {
    setSelectedMenuPartner(partner);
    setActiveSection('menu');
  };

  const sections = [
    { id: 'stops', label: 'Food Stops', icon: MapPin },
    { id: 'partners', label: 'Food Partners', icon: Store },
    {
      id: 'menu',
      label: selectedMenuPartner ? `Menu: ${selectedMenuPartner.name}` : 'Partner Menu',
      icon: UtensilsCrossed,
    },
  ];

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

      <main className="container" style={{ padding: '2.5rem 1.5rem', flex: 1, maxWidth: '1240px' }}>
        <AdminFoodNav />

        <div style={{ marginBottom: '1.5rem' }}>
          <h1
            tabIndex={-1}
            data-dialog-focus-fallback="true"
            style={{ fontSize: '1.75rem', fontWeight: 700, marginBottom: '0.25rem' }}
          >
            Food Catalog Management
          </h1>
          <p style={{ fontSize: '0.9rem', color: 'var(--color-text-secondary)', margin: 0 }}>
            Manage route-grounded food pickup stops, platform or operator food partners, and partner-scoped menus.
          </p>
        </div>

        {/* Catalog Section Tabs */}
        <div
          role="tablist"
          aria-label="Food catalog sections"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '0.65rem',
            borderBottom: '1px solid var(--color-border)',
            paddingBottom: '0.75rem',
            marginBottom: '1.5rem',
          }}
        >
          {sections.map((sec) => {
            const IconComponent = sec.icon;
            const active = activeSection === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveSection(sec.id)}
                className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
              >
                <IconComponent size={15} aria-hidden="true" />
                <span>{sec.label}</span>
              </button>
            );
          })}
        </div>

        {activatedEpoch > 0 && activeSection === 'stops' && (
          <FoodStopsManager
            user={user}
            scopeKey={scopeKey}
            coordinator={coordinator}
            onCatalogUpdated={() => setCatalogRefreshSignal((n) => n + 1)}
          />
        )}

        {activatedEpoch > 0 && activeSection === 'partners' && (
          <FoodPartnersManager
            user={user}
            scopeKey={scopeKey}
            coordinator={coordinator}
            catalogRefreshSignal={catalogRefreshSignal}
            selectedMenuPartnerId={toIdString(selectedMenuPartner?._id)}
            onSelectPartnerForMenu={handleSelectPartnerForMenu}
            onCatalogUpdated={() => setCatalogRefreshSignal((n) => n + 1)}
          />
        )}

        {activatedEpoch > 0 && activeSection === 'menu' && (
          <FoodMenuManager
            key={`${scopeKey}:${toIdString(selectedMenuPartner?._id) || 'none'}`}
            user={user}
            scopeKey={scopeKey}
            coordinator={coordinator}
            selectedPartner={selectedMenuPartner}
            onClearSelectedPartner={() => {
              setSelectedMenuPartner(null);
              setActiveSection('partners');
            }}
          />
        )}
      </main>

      <Footer />
    </div>
  );
}
