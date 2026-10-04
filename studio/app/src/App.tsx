import { useEffect } from 'react';
import { SessionProvider } from './session';
import { ToastProvider } from './components/Toast';
import { matchRoute, navigate, usePath } from './router';
import Dashboard from './pages/Dashboard';
import Workspace from './pages/Workspace';
import Profile from './pages/Profile';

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

  return (
    <SessionProvider>
      <ToastProvider>
        <RouteView />
      </ToastProvider>
    </SessionProvider>
  );
}
