/* ZapLabs Studio site — global chrome (header, footer, consent, theme toggle,
   progress ribbon, screen-reader announcer). Plain script, no imports.
   Pages opt in with: <body data-nav="home"> (sets the active nav pad-dot), then
   <div data-chrome="top"></div> before <main> and <div data-chrome="bottom"></div>
   after it, plus <script src="/js/chrome.js" defer></script>.
   Barba later: header/footer sit outside the container and this file's init
   is idempotent (data-mounted attribute), so afterEnter re-init is a no-op. */
(function () {
  'use strict';

  /* P5a: Supabase magic links can land on a public marketing page with the
     session in the URL fragment (Site-URL fallback) — fragments never reach
     the server, so establish the studio session cookie here and carry the
     visitor into the app before any chrome work runs. Expired/burned links
     land with an error fragment instead → surface it via /login?error=…. */
  try {
    var h = new URLSearchParams(location.hash.slice(1));
    var at = h.get('access_token');
    var rt = h.get('refresh_token');
    if (at && rt) {
      fetch('/api/studio/auth/session', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: at, refresh_token: rt, remember: true }),
      }).then(function (r) { return r.ok ? r.json() : {}; }).then(function (j) {
        if (j && j.ok) location.replace('/app');
        else location.replace('/login?error=' + encodeURIComponent('That sign-in link is invalid or expired — request a new one.'));
      }).catch(function () { location.replace('/login'); });
      return; // stop chrome init until the redirect resolves
    }
    var hashErr = h.get('error_description') || h.get('error');
    if (hashErr) {
      location.replace('/login?error=' + encodeURIComponent(
        /expired|denied/i.test(hashErr)
          ? 'That sign-in link has expired or was already used — request a new one.'
          : hashErr.replace(/\+/g, ' ')));
      return;
    }
  } catch (e) { /* non-fatal */ }

  var REDUCED = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ── theme (init runs inline in <head> of each page to avoid FOUC) ─────────
     Place this snippet in <head>: <script>(function(){try{var t=localStorage.getItem('zs-theme');
     if(!t)t=matchMedia('(prefers-color-scheme: dark)').matches?'night':'day';
     document.documentElement.dataset.theme=t;}catch(e){}})();</script> */

  function currentTheme() { return document.documentElement.dataset.theme === 'night' ? 'night' : 'day'; }

  function setTheme(next, sourceEl) {
    var root = document.documentElement;
    var apply = function () {
      root.dataset.theme = next;
      try { localStorage.setItem('zs-theme', next); } catch (e) { /* private mode */ }
      document.querySelectorAll('meta[name=theme-color]').forEach(function (m) {
        m.content = next === 'night' ? '#1C1815' : '#FBF7F2';
      });
    };
    // View-transition circle reveal from the toggle; cross-fade fallback.
    if (document.startViewTransition && !REDUCED() && sourceEl) {
      var r = sourceEl.getBoundingClientRect();
      var x = r.left + r.width / 2, y = r.top + r.height / 2;
      var maxR = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      document.startViewTransition(apply);
      // clip-path animation needs the new snapshot: keyframes on the ::view-transition-new pseudo
      var style = document.createElement('style');
      style.textContent = '::view-transition-old(root){animation:none}' +
        '::view-transition-new(root){animation:zs-circle .5s var(--ease-inout);clip-path:circle(0px at ' + x + 'px ' + y + 'px)}' +
        '@keyframes zs-circle{to{clip-path:circle(' + maxR + 'px at ' + x + 'px ' + y + 'px)}}';
      document.head.appendChild(style);
      setTimeout(function () { style.remove(); }, 700);
    } else {
      apply();
    }
  }

  function toggleTheme(el) { setTheme(currentTheme() === 'night' ? 'day' : 'night', el); }

  /* ── announcer ── */
  function ensureAnnouncer() {
    var a = document.getElementById('sr-announcer');
    if (!a) {
      a = document.createElement('div');
      a.id = 'sr-announcer';
      a.className = 'sr-only';
      a.setAttribute('aria-live', 'polite');
      a.setAttribute('aria-atomic', 'true');
      document.body.appendChild(a);
    }
    return a;
  }
  window.announce = function (msg) {
    var a = ensureAnnouncer();
    a.textContent = '';
    setTimeout(function () { a.textContent = msg; }, 30);
  };

  /* ── progress ribbon (top 2px copper) ── */
  function ribbonOn(on) {
    var el = document.getElementById('progress-ribbon');
    if (!el) return;
    el.classList.toggle('on', on);
    el.style.transform = on ? 'scaleX(1)' : 'scaleX(0)';
  }

  /* ── header ── */
  var HEADER_HTML = [
    '<header class="site-header" id="site-header">',
    '  <div class="bar">',
    '    <a class="wordmark" href="/" aria-label="ZapLabs Studio home">',
    '      <svg viewBox="0 0 100 100" aria-hidden="true"><rect x="4" y="4" width="92" height="92" rx="22" fill="#C2410C"/><path d="M30 30 h40 l-26 40 h26" fill="none" stroke="#FBF7F2" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    '      <span>ZapLabs <span style="color:var(--accent)">Studio</span></span>',
    '    </a>',
    '    <nav class="site-nav" aria-label="Primary">',
    '      <a class="nav-link" href="/" data-nav="home">Home</a>',
    '      <a class="nav-link" href="/projects.html" data-nav="projects">Projects</a>',
    '      <a class="nav-link" href="/journal.html" data-nav="journal">Journal</a>',
    '      <a class="nav-link" href="/tools" data-nav="tools">Tools</a>',
    '      <a class="nav-link" href="/docs" data-nav="docs">Docs</a>',
    '      <a class="nav-link" href="/contact.html" data-nav="contact">Contact</a>',
    '    </nav>',
    '    <div class="header-actions">',
    '      <button class="theme-toggle" type="button" data-theme-toggle aria-label="Toggle night mode">',
    '        <svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    '        <svg class="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>',
    '      </button>',
    '      <a class="btn btn-primary btn-s" href="/app" data-studio-link data-barba-prevent>Open the studio</a>',
    '      <button class="btn btn-ghost btn-icon hamburger" type="button" aria-label="Menu" aria-expanded="false" id="hamburger">',
    '        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
    '      </button>',
    '    </div>',
    '  </div>',
    '</header>',
    '<div class="mobile-menu" id="mobile-menu" aria-label="Menu">',
    '  <button class="btn btn-ghost btn-icon close" type="button" aria-label="Close menu">',
    '    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    '  </button>',
    '  <a class="nav-link" href="/">Home</a>',
    '  <a class="nav-link" href="/projects.html">Projects</a>',
    '  <a class="nav-link" href="/journal.html">Journal</a>',
    '  <a class="nav-link" href="/tools">Tools</a>',
    '  <a class="nav-link" href="/docs">Docs</a>',
    '  <a class="nav-link" href="/contact.html">Contact</a>',
    '  <a class="btn btn-primary btn-l" href="/app" data-studio-link data-barba-prevent>Open the studio →</a>',
    '</div>',
  ].join('\n');

  /* ── footer ── */
  function footerHtml(year) {
    return [
      '<footer class="site-footer">',
      '  <svg class="footer-trace" viewBox="0 0 1200 24" preserveAspectRatio="none" aria-hidden="true"><path d="M0 12 H 420 l 18 -0 M 570 12 l 24 -12 l 12 0 M 900 12 H 1200" fill="none"/></svg>',
      '  <div class="inner">',
      '    <p class="big-mark" aria-hidden="true">ZapLabs<span style="color:var(--accent)">.</span></p>',
      /* Nav/footer only list pages that EXIST right now. Projects P5b;
         Journal P5d; Tools P5e; Docs P5f. */
      '    <div class="cols">',
      '      <div><h4>Product</h4><ul><li><a href="/projects.html">Projects</a></li><li><a href="/journal.html">Journal</a></li><li><a href="/tools">Tools</a></li><li><a href="/docs">Docs</a></li><li><a href="/app" data-studio-link data-barba-prevent data-track="footer_open">Open the studio</a></li><li><a href="/">Home</a></li></ul></div>',
      '      <div><h4>Company</h4><ul><li><a href="/contact.html">Contact</a></li></ul></div>',
      '      <div><h4>Legal</h4><ul><li><a href="/terms.html">Terms</a></li><li><a href="/privacy.html">Privacy</a></li></ul></div>',
      '    </div>',
      '    <div class="legal-row"><span>© ' + year + ' ZapLabs Studio</span><span>Designed at the bench · <a href="https://zaplabs.me" style="color:inherit">zaplabs.me</a></span></div>',
      '  </div>',
      '</footer>',
      '<div class="consent" id="consent" role="status">',
      '  <p><strong>A few cookies.</strong> We use essential cookies for sign-in only. No trackers, no ads. You can change your mind any time.</p>',
      '  <div class="row"><button class="btn btn-ghost btn-s" id="consent-decline" type="button">Decline</button><button class="btn btn-primary btn-s" id="consent-accept" type="button">Accept</button></div>',
      '</div>',
    ].join('\n');
  }

  /* ── behavior: sticky shrink, mobile menu, consent, ribbon ── */
  function initChrome() {
    var top = document.querySelector('[data-chrome="top"]');
    if (top && !top.dataset.mounted) {
      top.outerHTML = HEADER_HTML;
      top.dataset.mounted = '1';
      // sticky shrink + border
      var header = document.getElementById('site-header');
      var onScroll = function () { header.classList.toggle('is-scrolled', window.scrollY > 8); };
      window.addEventListener('scroll', onScroll, { passive: true });
      onScroll();
      // hamburger
      var h = document.getElementById('hamburger');
      var menu = document.getElementById('mobile-menu');
      h.addEventListener('click', function () {
        menu.classList.add('open'); h.setAttribute('aria-expanded', 'true');
      });
      menu.querySelector('.close').addEventListener('click', function () {
        menu.classList.remove('open'); h.setAttribute('aria-expanded', 'false'); h.focus();
      });
      menu.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { menu.classList.remove('open'); h.setAttribute('aria-expanded', 'false'); h.focus(); }
      });
      // active link pad-dot
      var current = document.body.dataset.nav || '';
      document.querySelectorAll('.site-nav .nav-link[data-nav]').forEach(function (a) {
        if (a.dataset.nav === current) a.setAttribute('aria-current', 'page');
      });
      // theme toggle
      document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
        b.addEventListener('click', function () { toggleTheme(b); });
      });
    }

    var bottom = document.querySelector('[data-chrome="bottom"]');
    if (bottom && !bottom.dataset.mounted) {
      bottom.outerHTML = footerHtml(new Date().getFullYear());
      bottom.dataset.mounted = '1';
      var consent = document.getElementById('consent');
      var state = null;
      try { state = localStorage.getItem('zs-consent'); } catch (e) { /* private mode */ }
      if (!state) {
        setTimeout(function () { consent.classList.add('show'); }, 1200);
      }
      consent.querySelector('#consent-accept').addEventListener('click', function () {
        try { localStorage.setItem('zs-consent', 'accept'); } catch (e) {}
        consent.classList.remove('show');
      });
      consent.querySelector('#consent-decline').addEventListener('click', function () {
        try { localStorage.setItem('zs-consent', 'decline'); } catch (e) {}
        consent.classList.remove('show');
      });
    }

    ensureAnnouncer();
  }

  window.ZapChrome = {
    init: initChrome,
    setTheme: setTheme,
    toggleTheme: toggleTheme,
    announce: window.announce,
    ribbonOn: ribbonOn,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initChrome);
  } else {
    initChrome();
  }
})();
