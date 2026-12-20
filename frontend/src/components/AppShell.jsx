import React, { useState } from 'react';
import { LogOut, RotateCcw, Menu, X } from 'lucide-react';
import { useGrobot } from '../context/GrobotContext';

export default function AppShell({
  navItems,
  activeTab,
  onTabChange,
  title,
  subtitle,
  topbarRight,
  onRetrySync,
  children,
}) {
  const { user, cloudState, reviewError, logout, refreshData, shops } = useGrobot();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [desktopCollapsed, setDesktopCollapsed] = useState(false);

  const roleLabels = {
    shopkeeper: 'Store Owner',
    admin: 'Administrator',
    technician: 'Field Technician',
  };

  const currentShop = shops.find((s) => s.shop_id === user?.shopId);
  const initials = (user?.name || 'G').charAt(0).toUpperCase();

  const handleHamburgerClick = () => {
    if (window.innerWidth <= 820) {
      setMobileOpen((prev) => !prev);
    } else {
      setDesktopCollapsed((prev) => !prev);
    }
  };

  const isConnected = cloudState.hasLoadedOnce && !cloudState.error && !cloudState.loading;

  return (
    <div className={`app-shell ${user.role === 'shopkeeper' ? 'shop-scoped' : ''} ${desktopCollapsed ? 'sidebar-collapsed' : ''}`}>
      <aside className={`sidebar ${mobileOpen ? 'open' : ''}`}>
        <div
          className="sidebar-brand"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
          }}
        >
          <div
            className="sidebar-logo-pill"
            style={{
              flex: 1,
              padding: desktopCollapsed ? '6px' : '9px 12px',
            }}
          >
            <img
              src="/grobot-logo.png"
              alt="GROBOT Logo"
              style={{ maxWidth: desktopCollapsed ? '44px' : '196px' }}
            />
          </div>
          <button
            type="button"
            className="mobile-menu-btn"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation"
          >
            <X size={16} />
          </button>
        </div>

        <nav className="sidebar-nav">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`nav-btn ${isActive ? 'active' : ''}`}
                title={item.label}
                onClick={() => {
                  onTabChange(item.id);
                  setMobileOpen(false);
                }}
              >
                <span className="nav-btn-left">
                  <Icon size={18} />
                  {!desktopCollapsed && <span>{item.label}</span>}
                </span>
                {!desktopCollapsed && item.badge > 0 && (
                  <span className="nav-badge">{item.badge}</span>
                )}
              </button>
            );
          })}

        </nav>

        <div className="sidebar-footer">
          {!desktopCollapsed && user.role === 'shopkeeper' && (
            <div style={{ color: 'white', lineHeight: 1.7 }}>
              <strong>{currentShop?.name || user.shop?.name || user.shopId}</strong>
              <div>{user.shopId} · Store owner</div>
              <small>{user.shopId === 'SHOP-001' ? 'ESP32 camera' : 'Simulated store data'}</small>
            </div>
          )}
          {!desktopCollapsed && (user.role !== 'shopkeeper' || cloudState.loading || cloudState.archived || cloudState.error) && (
            <>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '7px',
                  fontSize: '12px',
                  fontWeight: 600,
                  color: cloudState.error
                    ? '#fca5a5'
                    : isConnected
                      ? '#86efac'
                      : 'rgba(255,255,255,0.78)',
                  padding: '2px 2px',
                }}
              >
                <span
                  style={{
                    width: '8px',
                    height: '8px',
                    borderRadius: '50%',
                    background: cloudState.error
                      ? '#ef4444'
                      : isConnected
                        ? '#22c55e'
                        : '#f59e0b',
                    display: 'inline-block',
                    flexShrink: 0,
                  }}
                />
                <span>
                  {cloudState.loading
                    ? 'Loading data...'
                    : cloudState.error
                      ? 'Unable to load data'
                      : isConnected
                        ? (cloudState.archived ? 'Showing saved records' : 'Cloud connected')
                        : 'Connecting...'}
                </span>
              </div>

              {cloudState.lastSyncedAt && !cloudState.error && (
                <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.68)', padding: '0 2px' }}>
                  Last updated: {cloudState.lastSyncedAt}
                </div>
              )}
            </>
          )}

          <div style={{ display: 'flex', gap: '8px', flexDirection: desktopCollapsed ? 'column' : 'row' }}>
            <button
              type="button"
              className="sidebar-footer-btn"
              onClick={refreshData}
              title="Refresh data"
            >
              <RotateCcw size={13} />
              {!desktopCollapsed && <span>Refresh</span>}
            </button>
            <button type="button" className="sidebar-footer-btn" onClick={logout} title="Sign Out">
              <LogOut size={13} />
              {!desktopCollapsed && <span>Sign out</span>}
            </button>
          </div>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleHamburgerClick}
              aria-label="Toggle navigation menu"
              style={{ padding: '7px 9px' }}
            >
              <Menu size={18} />
            </button>
            <div>
              <div className="topbar-title">{title}</div>
              {subtitle && <div className="topbar-subtitle">{subtitle}</div>}
            </div>
          </div>

          <div className="topbar-actions">
            {topbarRight}
            {user.role !== 'shopkeeper' && <div className="user-chip">
              <div className="user-avatar">{initials}</div>
              <div style={{ lineHeight: 1.25 }}>
                <div style={{ fontSize: '13.5px', fontWeight: 700, color: 'var(--text-primary)' }}>
                  {user?.name}
                </div>
                <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                  {roleLabels[user?.role]}
                </div>
              </div>
            </div>}
          </div>
        </header>

        <main className="page-content">
          {reviewError && <p role="alert">{reviewError}</p>}
          {cloudState.partial && <p role="status">Some records could not load. Refresh to retry.</p>}
          {cloudState.error && (
            <div className="fault-banner" style={{ padding: '14px 18px' }}>
              <div className="fault-banner-left">
                <div>
                  <h3>Unable to load data</h3>
                  <p>Could not synchronize with cloud records right now. Please try again.</p>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => (onRetrySync ? onRetrySync() : refreshData())}
              >
                Retry
              </button>
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
