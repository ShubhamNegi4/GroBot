import React, { lazy, Suspense } from 'react';
import { GrobotProvider, useGrobot } from './context/GrobotContext';
import LoginView from './components/LoginView';

// Keep role-specific charts and tools off the initial sign-in path.
const ShopkeeperPortal = lazy(() => import('./portals/ShopkeeperPortal'));
const AdminPortal = lazy(() => import('./portals/AdminPortal'));
const TechnicianPortal = lazy(() => import('./portals/TechnicianPortal'));

function GrobotRouter() {
  const { user, authChecking, restoreError, logout } = useGrobot();

  if (authChecking) {
    return (
      <div className="login-page">
        <div className="card" style={{ padding: '28px 36px', textAlign: 'center' }}>
          <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--grobot-forest)' }}>
            Verifying secure session...
          </div>
        </div>
      </div>
    );
  }

  if (restoreError) {
    return <main className="shop-login"><section className="card" role="alert">
      <h1>Couldn’t reconnect</h1>
      <p>Your session is still saved. Check your connection and try again.</p>
      <button onClick={() => window.location.reload()}>Retry</button>
      <button onClick={logout}>Sign out</button>
    </section></main>;
  }

  if (!user) {
    return <LoginView />;
  }

  if (user.role === 'admin') {
    return <AdminPortal />;
  }

  if (user.role === 'technician') {
    return <TechnicianPortal />;
  }

  return <ShopkeeperPortal />;
}

export default function App() {
  return (
    <GrobotProvider>
      <Suspense fallback={<main className="shop-login" role="status">Opening your dashboard…</main>}>
        <GrobotRouter />
      </Suspense>
    </GrobotProvider>
  );
}
