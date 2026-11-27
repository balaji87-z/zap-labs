import { lazy, Suspense, useEffect } from 'react';
import { SessionProvider } from './session';
import { ToastProvider } from './components/Toast';
import { matchRoute, navigate, usePath } from './router';
import { useSim } from './canvas/simstore';

// Routes ship as their own chunks (P7d budget pass): the shell — react,
// router, session — stays in the entry chunk, so the app keeps headroom
// against the ~120 kB gz cap as panels land. Each page resolves in one
// local request; reduced-motion users get a static "Loading…", no spinner.
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Workspace = lazy(() => import('./pages/Workspace'));
const Profile = lazy(() => import('./pages/Profile'));

function RouteFallback() {
  return (
    <div className="route-fallback" role="status">Loading…</div>
  );
}

function RouteView() {
  const path = usePath();
  const route = matchRoute(path);

  useEffect(() => {
    if (route.name === 'unknown') navigate('/app');
  }, [route.name]);

  switch (route.name) {
    case 'dashboard':
      return <Dashboard />;
    case 'new':
      return <Dashboard initialPrompt={route.prompt} />;
    case 'workspace':
      return <Workspace id={route.id} key={route.id} />;
    case 'profile':
      return <Profile handle={route.handle} />;
    default:
      return null;
  }
}

export default function App() {
  // Theme continuity with the marketing surface (chrome.js stores zs-theme).
  useEffect(() => {
    try {
      const theme = localStorage.getItem('zs-theme');
      if (theme === 'night' || theme === 'day') document.documentElement.dataset.theme = theme;
    } catch { /* private mode */ }
  }, []);

  // The browser harnesses (scripts/studio-p*-verify.js) read the live sim
  // store through this handle — pin states, serial lines, the run phase.
  useEffect(() => {
    (window as unknown as { __zsSim?: typeof useSim }).__zsSim = useSim;
  }, []);

  return (
    <SessionProvider>
      <ToastProvider>
        <Suspense fallback={<RouteFallback />}>
          <RouteView />
        </Suspense>
      </ToastProvider>
    </SessionProvider>
  );
}
