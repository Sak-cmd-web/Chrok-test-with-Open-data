import { lazy, Suspense, useEffect, useState } from 'react';
import { useSession } from './hooks/useSession';

const loadLoginPage = () => import('./pages/LoginPage/LoginPage').then((module) => ({ default: module.LoginPage }));
const loadMapPage = () => import('./pages/MapPage/MapPage').then((module) => ({ default: module.MapPage }));

/* Always preload the map so users enter the app immediately without a login gate. */
if (typeof window !== 'undefined') {
  void loadMapPage();
}

const LoginPage = lazy(loadLoginPage);
const MapPage = lazy(loadMapPage);

function AppFallback({ label }: { label: string }) {
  const isLight = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
  return (
    <div
      role="status"
      aria-label={label}
      style={{ minHeight: '100dvh', background: isLight ? '#eef3f8' : '#07111e' }}
    />
  );
}

/** Enter directly into the map; login opens on demand from the profile menu. */
export function App() {
  const session = useSession();
  const [authOpen, setAuthOpen] = useState(false);

  useEffect(() => {
    if (session && authOpen) setAuthOpen(false);
  }, [session, authOpen]);

  useEffect(() => {
    /* Drop the login screen's #hash whenever the map is active. */
    if (!authOpen && location.hash) history.replaceState(null, '', location.pathname + location.search);
  }, [authOpen]);

  if (authOpen) {
    return (
      <Suspense fallback={<AppFallback label="Loading sign in" />}>
        <LoginPage onClose={() => setAuthOpen(false)} />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={<AppFallback label="Loading Chrok" />}>
      <MapPage session={session} onOpenLogin={() => setAuthOpen(true)} />
    </Suspense>
  );
}
