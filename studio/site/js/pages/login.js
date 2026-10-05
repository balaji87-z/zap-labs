// /login — the studio subdomain's own sign-in page (P5a). Three modes
// (sign in / create account / magic link) against the studio's own auth
// routes (/api/studio/auth/*). The server does every Supabase call — the
// page only validates, posts, and redirects to the validated ?next= path.
(function () {
  'use strict';

  // Belt-and-braces: some Supabase email templates land ON /login with the
  // session in the URL fragment (implicit flow) — establish the cookie here
  // before any mode is rendered (fragments never reach the server).
  try {
    var h = new URLSearchParams(location.hash.slice(1));
    var at = h.get('access_token');
    var rt = h.get('refresh_token');
    if (at && rt) {
      var p0 = new URLSearchParams(location.search);
      var nx0 = p0.get('next') || '';
      var safeNext0 = (nx0 && nx0.charAt(0) === '/' && nx0.charAt(1) !== '/' && nx0.indexOf('\\') === -1) ? nx0 : '/app';
      fetch('/api/studio/auth/session', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: at, refresh_token: rt, remember: true }),
      }).then(function (r) { return r.ok ? r.json() : {}; }).then(function (j) {
        if (j && j.ok) location.replace(safeNext0);
        else location.replace('/login?error=' + encodeURIComponent('That sign-in link is invalid or expired — request a new one.'));
      }).catch(function () { location.replace('/login?error=' + encodeURIComponent('Network error — try again.')); });
      return; // stop rendering until the redirect resolves
    }
  } catch (e) { /* fall through to the sign-in form */ }
 
  var $ = function (id) { return document.getElementById(id); };
  var errorLine = $('auth-error');
  var errorText = errorLine.querySelector('span');
  var form = $('auth-form');
  var email = $('a-email');
  var password = $('a-password');
  var passwordField = $('a-password-field');
  var passwordLabel = $('a-password-label');
  var passwordHelp = $('a-password-help');
  var submit = $('auth-submit');
  var sent = $('auth-sent');
  var sentTitle = $('auth-sent-title');
  var sentLead = $('auth-sent-lead');
  var sentEmail = $('auth-sent-email');
  var back = $('auth-back');
  var mode = 'signin';

  // ?next= — same-origin path only (mirrors the server's own validation).
  var params = new URLSearchParams(location.search);
  var rawNext = params.get('next') || '';
  var NEXT = (rawNext && rawNext.charAt(0) === '/' && rawNext.charAt(1) !== '/' && rawNext.indexOf('\\') === -1)
    ? rawNext : '/app';

  // ?error= — the auth callback lands here when a link expired or failed.
  var err = params.get('error');
  if (err) {
    errorText.textContent = err;
    errorLine.hidden = false;
  }

  var MODES = {
    signin: { label: 'Password', help: 'Your ZapLabs Studio password.', submit: 'Sign in', autocomplete: 'current-password', minlength: 1 },
    signup: { label: 'Choose a password', help: 'At least 8 characters — a confirmation email follows.', submit: 'Create account', autocomplete: 'new-password', minlength: 8 },
    magic: { label: 'Password (optional)', help: 'Leave empty — we email you a one-tap sign-in link instead.', submit: 'Email me a sign-in link', autocomplete: 'current-password', minlength: 1 },
  };

  function setMode(m) {
    mode = m;
    var cfg = MODES[m];
    document.querySelectorAll('.auth-tabs button').forEach(function (b) {
      var on = b.dataset.mode === m;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    passwordLabel.textContent = cfg.label;
    passwordHelp.textContent = cfg.help;
    password.autocomplete = cfg.autocomplete;
    password.minLength = cfg.minlength;
    submit.textContent = cfg.submit;
    hideError();
    sent.hidden = true;
    form.hidden = false;
  }

  function showError(msg) {
    errorText.textContent = msg;
    errorLine.hidden = false;
  }
  function hideError() {
    errorText.textContent = '';
    errorLine.hidden = true;
  }

  document.querySelectorAll('.auth-tabs button').forEach(function (b) {
    b.addEventListener('click', function () { setMode(b.dataset.mode); });
  });
  back.addEventListener('click', function () { setMode('signin'); });

  var busy = false;
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy) return;
    hideError();
    var em = (email.value || '').trim();
    if (!em || em.indexOf('@') === -1) { showError('Enter a valid email address.'); email.focus(); return; }
    var pw = password.value || '';
    if (mode !== 'magic' && (!pw || pw.length < (mode === 'signup' ? 8 : 1))) {
      showError(mode === 'signup' ? 'Use a password of at least 8 characters.' : 'Enter your password.');
      password.focus();
      return;
    }
    busy = true;
    submit.disabled = true;
    var path = mode === 'signin' ? '/api/studio/auth/signin'
      : mode === 'signup' ? '/api/studio/auth/signup' : '/api/studio/auth/magic';
    var body = mode === 'magic' ? { email: em } : { email: em, password: pw, remember: true };

    fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, j: j }; });
    }).then(function (res) {
      busy = false;
      submit.disabled = false;
      var j = res.j || {};
      if (res.status === 200 && j.ok) {
        if (j.needsConfirmation) {
          sentTitle.textContent = 'Check your email';
          sentEmail.textContent = em;
          sentLead.innerHTML = 'We sent a confirmation link to <strong></strong>. Open it on this device to finish setting up your account.';
          sentLead.querySelector('strong').textContent = em;
          form.hidden = true;
          sent.hidden = false;
          return;
        }
        if (mode === 'magic') {
          sentTitle.textContent = 'Check your email';
          sentEmail.textContent = em;
          sentLead.innerHTML = 'We sent a one-tap sign-in link to <strong></strong>. Open it on this device to sign in.';
          sentLead.querySelector('strong').textContent = em;
          form.hidden = true;
          sent.hidden = false;
          return;
        }
        // Signed in — the app needs a fresh boot, so hard-navigate.
        window.location.href = NEXT;
        return;
      }
      if (res.status === 429) { showError(j.error || 'Too many attempts — try again in a few minutes.'); return; }
      if (res.status === 409) { showError(j.error || 'An account with this email already exists — sign in instead.'); return; }
      showError(j.error || 'Something went wrong — try again.');
    }).catch(function () {
      busy = false;
      submit.disabled = false;
      showError('Network error — check your connection and try again.');
    });
  });

  setMode('signin');
})();
