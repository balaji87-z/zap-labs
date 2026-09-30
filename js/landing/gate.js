// Public gate for the cinematic landing: visitors without a session stay
// and browse; a signed-in session skips straight to the app.
//
// Auth check is the httpOnly cookie session (GET /api/auth/me) — no Supabase
// lib, no tokens in JS. Perf: a single tiny same-origin fetch after first
// paint; anonymous visitors pay nothing extra.
// Auto-include cookies for same-origin fetch (cookie-based auth)
const _originalFetch = window.fetch;
window.fetch = async (url, options = {}) => {
  if (typeof url === 'string' && url.startsWith('/')) {
    options.credentials = 'include';
  }
  return _originalFetch(url, options);
};

const APP_HOME = '/app.html#/dashboard';

function idle() {
  return new Promise((resolve) => {
    if ('requestIdleCallback' in window) requestIdleCallback(() => resolve(), { timeout: 3000 });
    else setTimeout(resolve, 500);
  });
}

try {
  await idle();
  const res = await fetch('/api/auth/me');
  const data = await res.json().catch(() => ({}));
  if (data && data.ok && data.authenticated) {
    // Upgrade CTAs in place (in case the redirect is ever delayed), then go.
    document.querySelectorAll('[data-app-href]').forEach((a) => {
      a.setAttribute('href', a.dataset.appHref);
    });
    window.location.replace(APP_HOME);
  }
} catch {
  // Offline or server hiccup: landing stays fully usable, CTAs go to login.
}
