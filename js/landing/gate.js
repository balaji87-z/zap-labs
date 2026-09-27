// Public gate for the cinematic landing: visitors without a session stay
// and browse; a signed-in session skips straight to the app. Reuses the
// ONE shared Supabase client — no second client, listener, or router.
import { supabase } from '../supabase.js';

const APP_HOME = '/app.html#/dashboard';

try {
  const { data: { session } } = await supabase.auth.getSession();
  if (session) {
    // Upgrade CTAs in place (in case the redirect is ever delayed), then go.
    document.querySelectorAll('[data-app-href]').forEach((a) => {
      a.setAttribute('href', a.dataset.appHref);
    });
    window.location.replace(APP_HOME);
  }
} catch {
  // Offline or client hiccup: landing stays fully usable, CTAs go to login.
}
